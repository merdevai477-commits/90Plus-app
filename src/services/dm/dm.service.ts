import { randomUUID } from 'crypto';
import prisma from '../../lib/prisma';
import { ensureBackendUserId } from '../../utils/ensureBackendUser';
import { logger } from '../../utils/logger';
import { AdminNotificationService } from '../admin-notification.service';
import { blockUser } from '../block.service';
import { markCommunitySafetyFlag } from '../community-safety-flag';
import { calculateReportPriority } from '../moderation.service';
import { r2MediaStorage } from '../r2-media-storage.service';
import { DmGateway } from './dm.gateway';
import { dmIncr } from './dm.metrics';
import { assertActorActive, resolveReportMapping } from './dm.policy';
import { getPresenceBatch } from './dm.presence';
import { dispatchDmPushNotifications } from './dm.push';
import {
  checkDuplicateMessageFlood,
  consumeMutateRateLimit,
  consumeNewConvRateLimit,
  consumeReactionRateLimit,
  consumeReportRateLimit,
  consumeSendRateLimit,
  recordMessageFlood,
} from './dm.rate-limit';
import {
  captureReportEvidenceContext,
  clearConversationForParticipant,
  createOrGetDirectConversation,
  editMessageTransactional,
  getConversationByIdForActor,
  getSuggestedDmUsers,
  insertMessageTransactional,
  listConversationMessages,
  listInboxConversations,
  listMessagesAroundId,
  softDeleteMessageTransactional,
  toggleReactionTransactional,
  updateParticipantPreferences,
  updateWatermark,
} from './dm.repository';
import {
  addGroupParticipantsTransactional,
  createGroupConversationTransactional,
  disableGroupInviteLink,
  generateGroupInviteLink,
  getGroupInvitePreview,
  joinGroupByInviteCodeTransactional,
  removeOrLeaveGroupParticipantTransactional,
  updateGroupParticipantRoleTransactional,
  updateGroupSettingsTransactional,
} from './dm.group.repository';
import {
  DmError,
  type DmActor,
  type DmInboxFilter,
  type DmReportReasonKey,
} from './dm.types';
import { normalizeAndValidateDmText } from './dm.validation';

export async function resolveDmActor(clerkUserId: string): Promise<DmActor> {
  const select = {
    id: true,
    clerkUserId: true,
    username: true,
    displayName: true,
    avatar: true,
    ageTier: true,
    isDeleted: true,
    isBanned: true,
    isSuspended: true,
    suspendedUntil: true,
  } as const;

  let user = await prisma.user.findUnique({ where: { clerkUserId }, select });
  if (!user) {
    const id = await ensureBackendUserId(clerkUserId);
    user = await prisma.user.findUnique({ where: { id }, select });
  }
  if (!user) {
    throw new DmError(401, 'UNAUTHORIZED', 'User not found');
  }

  const actor: DmActor = {
    ...user,
    clerkUserId: user.clerkUserId ?? clerkUserId,
  };
  assertActorActive(actor);
  return actor;
}

export async function createOrGetConversation(actor: DmActor, targetUserId: string) {
  const result = await createOrGetDirectConversation(actor, targetUserId, () =>
    consumeNewConvRateLimit(actor.id),
  );
  if (result.created) {
    dmIncr('conversationsCreated');
  }
  return result;
}

export async function getConversation(actor: DmActor, conversationId: string) {
  return getConversationByIdForActor(actor, conversationId);
}

export async function getInbox(
  actor: DmActor,
  opts: { filter: DmInboxFilter; cursor?: string; updatedAfter?: string; limit: number },
) {
  return listInboxConversations(actor, opts);
}

export async function getMessages(
  actor: DmActor,
  conversationId: string,
  opts: { before?: number; after?: number; limit: number },
) {
  return listConversationMessages(actor.id, conversationId, opts);
}

export async function getMessagesAround(
  actor: DmActor,
  conversationId: string,
  messageId: string,
  radius: number,
) {
  return listMessagesAroundId(actor.id, conversationId, messageId, radius);
}

export async function sendMessage(params: {
  actor: DmActor;
  conversationId: string;
  clientMessageId: string;
  rawText: string;
  replyToMessageId?: string;
}) {
  const cleanText = normalizeAndValidateDmText(params.rawText);

  await consumeSendRateLimit(params.actor.id);
  await checkDuplicateMessageFlood(params.actor.id, params.conversationId, cleanText);

  const result = await insertMessageTransactional({
    actor: params.actor,
    conversationId: params.conversationId,
    clientMessageId: params.clientMessageId,
    text: cleanText,
    replyToMessageId: params.replyToMessageId,
  });

  if (result.deduplicated) {
    dmIncr('messagesDeduplicated');
    return { deduplicated: true, message: result.message };
  }

  dmIncr('messagesSent');
  void recordMessageFlood(params.actor.id, params.conversationId, cleanText);

  DmGateway.emitTypingStopped(params.conversationId, params.actor.id);
  DmGateway.emitMessageNew({
    conversationId: params.conversationId,
    message: result.message,
    recipientUserIds: result.recipientUserIds,
    unarchivedForUserIds: result.unarchivedUserIds,
  });

  void dispatchDmPushNotifications({
    conversationId: params.conversationId,
    messageId: result.message.id,
    seq: result.message.seq,
    text: cleanText,
    sender: {
      id: params.actor.id,
      username: params.actor.username,
      displayName: params.actor.displayName,
    },
    recipientIds: result.recipientUserIds,
  });

  return { deduplicated: false, message: result.message };
}

export async function editMessage(
  actor: DmActor,
  messageId: string,
  rawText: string,
) {
  const cleanText = normalizeAndValidateDmText(rawText);
  await consumeMutateRateLimit(actor.id);

  const result = await editMessageTransactional(actor, messageId, cleanText);
  if (result.changed) {
    dmIncr('messagesEdited');
    DmGateway.emitMessageEdited({
      conversationId: result.message.conversationId,
      messageId: result.message.id,
      seq: result.message.seq,
      text: result.message.text ?? cleanText,
      editedAt: result.message.editedAt ?? new Date().toISOString(),
      actorUserId: actor.id,
      participantUserIds: result.participantUserIds,
    });
  }
  return { message: result.message };
}

export async function deleteMessage(actor: DmActor, messageId: string) {
  await consumeMutateRateLimit(actor.id);

  const result = await softDeleteMessageTransactional(actor, messageId);
  if (!result.alreadyDeleted) {
    dmIncr('messagesDeleted');
    DmGateway.emitMessageDeleted({
      conversationId: result.message.conversationId,
      messageId: result.message.id,
      seq: result.message.seq,
      deletedAt: result.message.deletedAt ?? new Date().toISOString(),
      actorUserId: actor.id,
      participantUserIds: result.participantUserIds,
    });
  }
  return { message: result.message };
}

export async function toggleReaction(actor: DmActor, messageId: string, emoji: string) {
  await consumeReactionRateLimit(actor.id);

  const result = await toggleReactionTransactional(actor, messageId, emoji);
  dmIncr('reactionsToggled');
  DmGateway.emitReactionUpdated({
    conversationId: result.conversationId,
    messageId,
    seq: result.seq,
    reactions: result.reactions,
    actorUserId: actor.id,
  });

  return {
    messageId,
    action: result.action,
    reactions: result.reactions,
  };
}

export async function markConversationRead(
  actor: DmActor,
  conversationId: string,
  seq: number,
) {
  const res = await updateWatermark({
    actorUserId: actor.id,
    conversationId,
    seq,
    mode: 'read',
  });

  DmGateway.emitReadReceipt({
    conversationId,
    actorUserId: actor.id,
    readUpToSeq: res.readUpToSeq,
    readAt: res.readAt,
    suppressPeerBroadcast: res.isBlockedPair,
  });

  return {
    conversationId,
    readUpToSeq: res.readUpToSeq,
    deliveredUpToSeq: res.deliveredUpToSeq,
    unreadCount: res.unreadCount,
  };
}

export async function markConversationDelivered(
  actor: DmActor,
  conversationId: string,
  seq: number,
) {
  const res = await updateWatermark({
    actorUserId: actor.id,
    conversationId,
    seq,
    mode: 'delivered',
  });

  if (!res.isBlockedPair) {
    DmGateway.emitDeliveryReceipt({
      conversationId,
      actorUserId: actor.id,
      deliveredUpToSeq: res.deliveredUpToSeq,
      deliveredAt: res.readAt,
    });
  }

  return {
    conversationId,
    deliveredUpToSeq: res.deliveredUpToSeq,
  };
}

export async function updatePreferences(
  actor: DmActor,
  conversationId: string,
  prefs: { muted?: boolean; archived?: boolean },
) {
  const updated = await updateParticipantPreferences(actor.id, conversationId, prefs);
  DmGateway.emitConversationUpdated({
    conversationId,
    actorUserId: actor.id,
    targetUserIds: [actor.id],
    changes: prefs,
  });
  return { conversationId, ...updated };
}

export async function deleteConversationForMe(actor: DmActor, conversationId: string) {
  const res = await clearConversationForParticipant(actor.id, conversationId);
  DmGateway.emitConversationUpdated({
    conversationId,
    actorUserId: actor.id,
    targetUserIds: [actor.id],
    changes: { clearedAtSeq: res.clearedAtSeq },
  });
  return { conversationId, clearedAtSeq: res.clearedAtSeq };
}

export async function reportMessage(params: {
  actor: DmActor;
  messageId: string;
  reason: DmReportReasonKey;
  additionalInfo?: string;
  alsoBlock: boolean;
}) {
  await consumeReportRateLimit(params.actor.id);

  const evidenceCtx = await captureReportEvidenceContext(params.actor.id, params.messageId);
  const { type: reportType, reasonText } = resolveReportMapping(params.reason, params.additionalInfo);
  const priority = await calculateReportPriority({
    reportType,
    reportedUserId: evidenceCtx.reportedUserId,
  });

  const report = await prisma.$transaction(async (tx) => {
    const createdReport = await tx.report.create({
      data: {
        id: randomUUID(),
        reporterId: params.actor.id,
        reportedUserId: evidenceCtx.reportedUserId,
        type: reportType,
        reason: reasonText,
        status: 'PENDING',
        priority,
      },
    });

    await tx.dmReportEvidence.create({
      data: {
        id: randomUUID(),
        reportId: createdReport.id,
        conversationId: evidenceCtx.conversationId,
        reportedMessageId: evidenceCtx.reportedMessageId,
        snapshot: evidenceCtx.snapshot,
      },
    });

    return createdReport;
  });

  dmIncr('reportsSubmitted');
  void markCommunitySafetyFlag(evidenceCtx.reportedUserId, 'REPORTED');

  const reportedUser = await prisma.user.findUnique({
    where: { id: evidenceCtx.reportedUserId },
    select: { username: true },
  });

  void AdminNotificationService.notifyUserReport({
    reportId: report.id,
    reporterUsername: params.actor.username,
    reportedUsername: reportedUser?.username ?? evidenceCtx.reportedUserId,
    reportType,
    reason: reasonText,
  });

  let blocked = false;
  if (params.alsoBlock) {
    try {
      await blockUser(params.actor.id, evidenceCtx.reportedUserId);
      blocked = true;
    } catch (err) {
      logger.warn('[dm.service] alsoBlock failed after report (non-fatal)', {
        reportId: report.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { reportId: report.id, blocked };
}

export async function batchPresence(actor: DmActor, userIds: string[]) {
  const presence = await getPresenceBatch(actor.id, userIds);
  return { presence };
}

export async function getSuggestions(actor: DmActor, limit = 20) {
  const users = await getSuggestedDmUsers(actor, limit);
  return { users };
}

export async function createGroupConversation(params: {
  actor: DmActor;
  title: string;
  description?: string;
  memberIds: string[];
}) {
  assertActorActive(params.actor);
  await consumeNewConvRateLimit(params.actor.id);

  const result = await createGroupConversationTransactional(params);
  dmIncr('conversationsCreated');

  DmGateway.emitConversationUpdated({
    conversationId: result.conversation.id,
    actorUserId: params.actor.id,
    targetUserIds: result.recipientUserIds,
    changes: {
      groupCreated: true,
      title: result.conversation.title,
      avatar: result.conversation.avatar,
      description: result.conversation.description,
      groupSettings: result.conversation.groupSettings ?? undefined,
    },
  });

  DmGateway.emitMessageNew({
    conversationId: result.conversation.id,
    message: result.systemMessage,
    recipientUserIds: result.recipientUserIds,
    unarchivedForUserIds: [],
  });

  return { conversation: result.conversation };
}

export async function updateGroupSettings(params: {
  actor: DmActor;
  conversationId: string;
  updates: {
    title?: string;
    description?: string | null;
    avatar?: string | null;
    addMembersMode?: 'ADMINS_ONLY' | 'EVERYONE';
    editInfoMode?: 'ADMINS_ONLY' | 'EVERYONE';
    sendMode?: 'ADMINS_ONLY' | 'EVERYONE';
    inviteEnabled?: boolean;
  };
}) {
  assertActorActive(params.actor);
  await consumeMutateRateLimit(params.actor.id);

  const result = await updateGroupSettingsTransactional(params);

  DmGateway.emitConversationUpdated({
    conversationId: params.conversationId,
    actorUserId: params.actor.id,
    targetUserIds: result.recipientUserIds,
    changes: {
      title: result.conversation.title,
      avatar: result.conversation.avatar,
      description: result.conversation.description,
      groupSettings: result.conversation.groupSettings ?? undefined,
    },
  });

  for (const sysMsg of result.systemMessages) {
    DmGateway.emitMessageNew({
      conversationId: params.conversationId,
      message: sysMsg,
      recipientUserIds: result.recipientUserIds,
      unarchivedForUserIds: [],
    });
  }

  return { conversation: result.conversation };
}

export async function uploadGroupAvatar(params: {
  actor: DmActor;
  conversationId: string;
  file: {
    buffer: Buffer;
    originalname: string;
    mimetype: string;
  };
}) {
  assertActorActive(params.actor);
  await consumeMutateRateLimit(params.actor.id);

  if (!params.file.mimetype.startsWith('image/')) {
    throw new DmError(400, 'DM_VALIDATION_ERROR', 'Group avatar must be an image');
  }

  const uploadRes = await r2MediaStorage.uploadPublic(
    'avatars',
    params.actor.id,
    params.file.buffer,
    params.file.originalname || 'group-avatar.jpg',
    params.file.mimetype,
  );

  if (!uploadRes.success || !uploadRes.url) {
    throw new Error(uploadRes.error || 'Failed to upload group avatar');
  }

  return updateGroupSettings({
    actor: params.actor,
    conversationId: params.conversationId,
    updates: { avatar: uploadRes.url },
  });
}

export async function addGroupParticipants(params: {
  actor: DmActor;
  conversationId: string;
  userIds: string[];
}) {
  assertActorActive(params.actor);
  await consumeMutateRateLimit(params.actor.id);

  const result = await addGroupParticipantsTransactional(params);
  const allMemberIds = result.conversation.participants
    .map((p) => p.userId)
    .filter((id): id is string => Boolean(id));
  const addedParticipants = result.conversation.participants.filter(
    (p) => Boolean(p.userId) && result.addedUserIds.includes(p.userId as string),
  );

  if (addedParticipants.length > 0) {
    DmGateway.emitParticipantJoined({
      conversationId: params.conversationId,
      actorUserId: params.actor.id,
      targetUserIds: allMemberIds,
      participants: addedParticipants,
      memberCount: result.conversation.memberCount,
    });
  }

  for (const sysMsg of result.systemMessages) {
    DmGateway.emitMessageNew({
      conversationId: params.conversationId,
      message: sysMsg,
      recipientUserIds: allMemberIds,
      unarchivedForUserIds: [],
    });
  }

  return {
    addedUserIds: result.addedUserIds,
    conversation: result.conversation,
  };
}

export async function removeOrLeaveGroupParticipant(params: {
  actor: DmActor;
  conversationId: string;
  targetUserId: string;
}) {
  assertActorActive(params.actor);
  await consumeMutateRateLimit(params.actor.id);

  const result = await removeOrLeaveGroupParticipantTransactional(params);
  const remainingCount = Math.max(0, result.recipientUserIds.length - 1);

  DmGateway.emitParticipantLeft({
    conversationId: params.conversationId,
    actorUserId: params.actor.id,
    targetUserId: result.removedUserId,
    targetUserIds: result.recipientUserIds,
    memberCount: remainingCount,
  });

  DmGateway.emitMessageNew({
    conversationId: params.conversationId,
    message: result.systemMessage,
    recipientUserIds: result.recipientUserIds.filter((id) => id !== result.removedUserId),
    unarchivedForUserIds: [],
  });

  return {
    removedUserId: result.removedUserId,
    isLeave: result.isLeave,
  };
}

export async function updateGroupParticipantRole(params: {
  actor: DmActor;
  conversationId: string;
  targetUserId: string;
  role: 'ADMIN' | 'MEMBER';
}) {
  assertActorActive(params.actor);
  await consumeMutateRateLimit(params.actor.id);

  const result = await updateGroupParticipantRoleTransactional(params);

  DmGateway.emitParticipantRoleChanged({
    conversationId: params.conversationId,
    actorUserId: params.actor.id,
    targetUserId: result.targetUserId,
    role: result.role,
    targetUserIds: result.recipientUserIds,
  });

  DmGateway.emitMessageNew({
    conversationId: params.conversationId,
    message: result.systemMessage,
    recipientUserIds: result.recipientUserIds,
    unarchivedForUserIds: [],
  });

  return {
    targetUserId: result.targetUserId,
    role: result.role,
  };
}

export async function createOrRegenerateGroupInviteLink(
  actor: DmActor,
  conversationId: string,
  regenerate = false,
) {
  assertActorActive(actor);
  await consumeMutateRateLimit(actor.id);
  return generateGroupInviteLink(actor, conversationId, regenerate);
}

export async function revokeGroupInviteLink(actor: DmActor, conversationId: string) {
  assertActorActive(actor);
  await consumeMutateRateLimit(actor.id);
  return disableGroupInviteLink(actor, conversationId);
}

export async function previewGroupInvite(actor: DmActor, inviteCode: string) {
  assertActorActive(actor);
  return getGroupInvitePreview(actor, inviteCode);
}

export async function joinGroupViaInvite(actor: DmActor, inviteCode: string) {
  assertActorActive(actor);
  await consumeMutateRateLimit(actor.id);

  const result = await joinGroupByInviteCodeTransactional(actor, inviteCode);
  if (!result.alreadyMember) {
    const actorParticipant = result.conversation.participants.filter(
      (p) => p.userId === actor.id,
    );
    DmGateway.emitParticipantJoined({
      conversationId: result.conversation.id,
      actorUserId: actor.id,
      targetUserIds: result.recipientUserIds,
      participants: actorParticipant,
      memberCount: result.conversation.memberCount,
    });

    if (result.systemMessage) {
      DmGateway.emitMessageNew({
        conversationId: result.conversation.id,
        message: result.systemMessage,
        recipientUserIds: result.recipientUserIds,
        unarchivedForUserIds: [],
      });
    }
  }

  return {
    alreadyMember: result.alreadyMember,
    conversation: result.conversation,
  };
}
