import { randomBytes, randomUUID } from 'crypto';
import type { DmGroupPermissionMode, DmParticipantRole } from '@prisma/client';
import { DM_CONFIG } from '../../config/dm.config';
import prisma from '../../lib/prisma';
import { getBlockedPairIds } from '../block.service';
import { isUserUnavailable } from './dm.policy';
import {
  CONVERSATION_INCLUDE,
  hydrateConversations,
  MESSAGE_INCLUDE,
  toMessageDTO,
  USER_PROFILE_SELECT,
} from './dm.repository';
import {
  DmError,
  type DmActor,
  type DmConversationDTO,
  type DmMessageDTO,
} from './dm.types';

function generateInviteCode(): string {
  return randomBytes(9).toString('base64url');
}

function actorDisplayName(actor: Pick<DmActor, 'username' | 'displayName'>): string {
  return actor.displayName?.trim() || actor.username;
}

export async function createGroupConversationTransactional(params: {
  actor: DmActor;
  title: string;
  description?: string;
  memberIds: string[];
}): Promise<{
  conversation: DmConversationDTO;
  systemMessage: DmMessageDTO;
  recipientUserIds: string[];
}> {
  const { actor, title, description } = params;
  const uniqueMemberIds = [...new Set(params.memberIds.filter((id) => id && id !== actor.id))];

  if (uniqueMemberIds.length + 1 > DM_CONFIG.maxGroupMembers) {
    throw new DmError(
      400,
      'DM_GROUP_FULL',
      `Group cannot exceed ${DM_CONFIG.maxGroupMembers} members`,
    );
  }

  const [blockedSet, validUsers] = await Promise.all([
    getBlockedPairIds(actor.id),
    uniqueMemberIds.length > 0
      ? prisma.user.findMany({
          where: { id: { in: uniqueMemberIds } },
          select: USER_PROFILE_SELECT,
        })
      : Promise.resolve([]),
  ]);

  const now = new Date();
  const eligibleIds = validUsers
    .filter((u) => !blockedSet.has(u.id) && !isUserUnavailable(u, now) && u.ageTier !== 'BLOCKED')
    .map((u) => u.id);

  const convId = randomUUID();
  const sysMsgId = randomUUID();
  const inviteCode = generateInviteCode();

  const created = await prisma.$transaction(async (tx) => {
    await tx.dmConversation.create({
      data: {
        id: convId,
        type: 'GROUP',
        title,
        description: description ?? null,
        ownerId: actor.id,
        maxMembers: DM_CONFIG.maxGroupMembers,
        inviteCode,
        inviteEnabled: true,
        addMembersMode: 'ADMINS_ONLY',
        editInfoMode: 'ADMINS_ONLY',
        sendMode: 'EVERYONE',
        lastSeq: 1,
        lastMessageAt: now,
      },
    });

    await tx.dmParticipant.createMany({
      data: [
        {
          id: randomUUID(),
          conversationId: convId,
          userId: actor.id,
          role: 'OWNER',
          joinedAtSeq: 1,
        },
        ...eligibleIds.map((uid) => ({
          id: randomUUID(),
          conversationId: convId,
          userId: uid,
          role: 'MEMBER' as const,
          joinedAtSeq: 1,
        })),
      ],
    });

    const sysMsg = await tx.dmMessage.create({
      data: {
        id: sysMsgId,
        conversationId: convId,
        senderId: actor.id,
        clientMessageId: randomUUID(),
        seq: 1,
        kind: 'SYSTEM',
        text: `أنشأ ${actorDisplayName(actor)} المجموعة`,
        createdAt: now,
      },
      include: MESSAGE_INCLUDE,
    });

    const convRow = await tx.dmConversation.findUniqueOrThrow({
      where: { id: convId },
      include: CONVERSATION_INCLUDE,
    });

    return { convRow, sysMsg };
  });

  const [dto] = await hydrateConversations([created.convRow], actor);
  return {
    conversation: dto,
    systemMessage: toMessageDTO(created.sysMsg),
    recipientUserIds: [actor.id, ...eligibleIds],
  };
}

export async function updateGroupSettingsTransactional(params: {
  actor: DmActor;
  conversationId: string;
  updates: {
    title?: string;
    description?: string | null;
    avatar?: string | null;
    addMembersMode?: DmGroupPermissionMode;
    editInfoMode?: DmGroupPermissionMode;
    sendMode?: DmGroupPermissionMode;
    inviteEnabled?: boolean;
  };
}): Promise<{
  conversation: DmConversationDTO;
  systemMessages: DmMessageDTO[];
  recipientUserIds: string[];
}> {
  const { actor, conversationId, updates } = params;

  const result = await prisma.$transaction(async (tx) => {
    const conv = await tx.dmConversation.findUnique({
      where: { id: conversationId },
      include: CONVERSATION_INCLUDE,
    });
    if (!conv || conv.type !== 'GROUP') {
      throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Group not found');
    }

    const me = conv.participants.find((p) => p.userId === actor.id && p.leftAtSeq === null);
    if (!me) {
      throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Group not found');
    }

    const isAdmin = me.role === 'OWNER' || me.role === 'ADMIN';
    const isPermissionChange =
      updates.addMembersMode !== undefined ||
      updates.editInfoMode !== undefined ||
      updates.sendMode !== undefined ||
      updates.inviteEnabled !== undefined;

    if (isPermissionChange && !isAdmin) {
      throw new DmError(403, 'DM_FORBIDDEN', 'Only group admins can change group permissions');
    }

    const isInfoChange =
      updates.title !== undefined ||
      updates.description !== undefined ||
      updates.avatar !== undefined;

    if (isInfoChange && conv.editInfoMode === 'ADMINS_ONLY' && !isAdmin) {
      throw new DmError(403, 'DM_FORBIDDEN', 'Only group admins can edit group info');
    }

    let nextSeq = conv.lastSeq;
    const now = new Date();
    const systemTexts: string[] = [];

    if (updates.title !== undefined && updates.title !== conv.title) {
      systemTexts.push(`غيّر ${actorDisplayName(actor)} اسم المجموعة إلى "${updates.title}"`);
    }
    if (updates.avatar !== undefined && updates.avatar !== conv.avatar) {
      systemTexts.push(`حدّث ${actorDisplayName(actor)} صورة المجموعة`);
    }

    const createdSysMsgs = [];
    for (const txt of systemTexts) {
      nextSeq += 1;
      const msg = await tx.dmMessage.create({
        data: {
          id: randomUUID(),
          conversationId,
          senderId: actor.id,
          clientMessageId: randomUUID(),
          seq: nextSeq,
          kind: 'SYSTEM',
          text: txt,
          createdAt: now,
        },
        include: MESSAGE_INCLUDE,
      });
      createdSysMsgs.push(msg);
    }

    const updatedConv = await tx.dmConversation.update({
      where: { id: conversationId },
      data: {
        ...(updates.title !== undefined ? { title: updates.title } : {}),
        ...(updates.description !== undefined ? { description: updates.description } : {}),
        ...(updates.avatar !== undefined ? { avatar: updates.avatar } : {}),
        ...(updates.addMembersMode !== undefined ? { addMembersMode: updates.addMembersMode } : {}),
        ...(updates.editInfoMode !== undefined ? { editInfoMode: updates.editInfoMode } : {}),
        ...(updates.sendMode !== undefined ? { sendMode: updates.sendMode } : {}),
        ...(updates.inviteEnabled !== undefined ? { inviteEnabled: updates.inviteEnabled } : {}),
        ...(createdSysMsgs.length > 0 ? { lastSeq: nextSeq, lastMessageAt: now } : {}),
      },
      include: CONVERSATION_INCLUDE,
    });

    return { updatedConv, createdSysMsgs };
  });

  const [dto] = await hydrateConversations([result.updatedConv], actor);
  const recipientUserIds = result.updatedConv.participants
    .map((p) => p.userId)
    .filter((id): id is string => Boolean(id));

  return {
    conversation: dto,
    systemMessages: result.createdSysMsgs.map(toMessageDTO),
    recipientUserIds,
  };
}

export async function addGroupParticipantsTransactional(params: {
  actor: DmActor;
  conversationId: string;
  userIds: string[];
}): Promise<{
  addedUserIds: string[];
  conversation: DmConversationDTO;
  systemMessages: DmMessageDTO[];
  recipientUserIds: string[];
}> {
  const { actor, conversationId, userIds } = params;
  const candidateIds = [...new Set(userIds.filter((id) => id && id !== actor.id))];
  if (candidateIds.length === 0) {
    throw new DmError(400, 'DM_VALIDATION_ERROR', 'No valid users to add');
  }

  const targetUsers = await prisma.user.findMany({
    where: { id: { in: candidateIds } },
    select: USER_PROFILE_SELECT,
  });
  const now = new Date();
  const validTargets = targetUsers.filter((u) => !isUserUnavailable(u, now) && u.ageTier !== 'BLOCKED');

  const result = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM dm_conversations WHERE id = ${conversationId} FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Group not found');
    }

    const conv = await tx.dmConversation.findUniqueOrThrow({
      where: { id: conversationId },
      include: { participants: true },
    });
    if (conv.type !== 'GROUP') {
      throw new DmError(400, 'DM_VALIDATION_ERROR', 'Cannot add members to a direct chat');
    }

    const activeParticipants = conv.participants.filter((p) => p.leftAtSeq === null);
    const me = activeParticipants.find((p) => p.userId === actor.id);
    if (!me) {
      throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Group not found');
    }

    const isAdmin = me.role === 'OWNER' || me.role === 'ADMIN';
    if (conv.addMembersMode === 'ADMINS_ONLY' && !isAdmin) {
      throw new DmError(403, 'DM_FORBIDDEN', 'Only group admins can add members');
    }

    const activeSet = new Set(activeParticipants.map((p) => p.userId).filter(Boolean));
    const toAdd = validTargets.filter((u) => !activeSet.has(u.id));
    if (toAdd.length === 0) {
      const fullConv = await tx.dmConversation.findUniqueOrThrow({
        where: { id: conversationId },
        include: CONVERSATION_INCLUDE,
      });
      return { addedUserIds: [], convRow: fullConv, createdSysMsgs: [] };
    }

    if (activeParticipants.length + toAdd.length > conv.maxMembers) {
      throw new DmError(
        400,
        'DM_GROUP_FULL',
        `Group member limit (${conv.maxMembers}) reached`,
      );
    }

    let nextSeq = conv.lastSeq;
    const createdSysMsgs = [];
    for (const target of toAdd) {
      nextSeq += 1;
      const existingRow = conv.participants.find((p) => p.userId === target.id);
      if (existingRow) {
        await tx.dmParticipant.update({
          where: { id: existingRow.id },
          data: {
            role: 'MEMBER',
            joinedAtSeq: nextSeq,
            leftAtSeq: null,
            clearedAtSeq: nextSeq - 1,
            archived: false,
          },
        });
      } else {
        await tx.dmParticipant.create({
          data: {
            id: randomUUID(),
            conversationId,
            userId: target.id,
            role: 'MEMBER',
            joinedAtSeq: nextSeq,
            clearedAtSeq: nextSeq - 1,
          },
        });
      }

      const targetName = target.displayName?.trim() || target.username;
      const msg = await tx.dmMessage.create({
        data: {
          id: randomUUID(),
          conversationId,
          senderId: actor.id,
          clientMessageId: randomUUID(),
          seq: nextSeq,
          kind: 'SYSTEM',
          text: `أضاف ${actorDisplayName(actor)} ${targetName}`,
          createdAt: now,
        },
        include: MESSAGE_INCLUDE,
      });
      createdSysMsgs.push(msg);
    }

    const updatedConv = await tx.dmConversation.update({
      where: { id: conversationId },
      data: { lastSeq: nextSeq, lastMessageAt: now, updatedAt: now },
      include: CONVERSATION_INCLUDE,
    });

    return {
      addedUserIds: toAdd.map((u) => u.id),
      convRow: updatedConv,
      createdSysMsgs,
    };
  });

  const [dto] = await hydrateConversations([result.convRow], actor);
  const recipientUserIds = result.convRow.participants
    .map((p) => p.userId)
    .filter((id): id is string => Boolean(id));

  return {
    addedUserIds: result.addedUserIds,
    conversation: dto,
    systemMessages: result.createdSysMsgs.map(toMessageDTO),
    recipientUserIds,
  };
}

export async function removeOrLeaveGroupParticipantTransactional(params: {
  actor: DmActor;
  conversationId: string;
  targetUserId: string;
}): Promise<{
  removedUserId: string;
  isLeave: boolean;
  systemMessage: DmMessageDTO;
  recipientUserIds: string[];
}> {
  const { actor, conversationId, targetUserId } = params;
  const isLeave = actor.id === targetUserId;

  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM dm_conversations WHERE id = ${conversationId} FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Group not found');
    }

    const conv = await tx.dmConversation.findUniqueOrThrow({
      where: { id: conversationId },
      include: CONVERSATION_INCLUDE,
    });
    if (conv.type !== 'GROUP') {
      throw new DmError(400, 'DM_VALIDATION_ERROR', 'Operation only valid for groups');
    }

    const me = conv.participants.find((p) => p.userId === actor.id && p.leftAtSeq === null);
    if (!me) {
      throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Group not found');
    }

    const target = conv.participants.find((p) => p.userId === targetUserId && p.leftAtSeq === null);
    if (!target) {
      throw new DmError(404, 'DM_TARGET_UNAVAILABLE', 'Member not in group');
    }

    if (!isLeave) {
      if (me.role === 'MEMBER') {
        throw new DmError(403, 'DM_FORBIDDEN', 'Only admins can remove members');
      }
      if (target.role === 'OWNER') {
        throw new DmError(403, 'DM_FORBIDDEN', 'Cannot remove the group owner');
      }
      if (me.role === 'ADMIN' && target.role === 'ADMIN') {
        throw new DmError(403, 'DM_FORBIDDEN', 'Only the primary owner can remove another admin');
      }
    }

    const now = new Date();
    const nextSeq = conv.lastSeq + 1;

    await tx.dmParticipant.update({
      where: { id: target.id },
      data: { leftAtSeq: nextSeq, role: 'MEMBER', updatedAt: now },
    });

    // If owner left and others remain, transfer ownership to longest-tenured ADMIN or MEMBER
    let nextOwnerId = conv.ownerId;
    const remaining = conv.participants.filter((p) => p.userId !== targetUserId && p.leftAtSeq === null);
    if (target.role === 'OWNER' && remaining.length > 0) {
      const successor =
        remaining.find((p) => p.role === 'ADMIN') ?? remaining[0];
      if (successor?.userId) {
        nextOwnerId = successor.userId;
        await tx.dmParticipant.update({
          where: { id: successor.id },
          data: { role: 'OWNER' },
        });
      }
    }

    const targetName = target.user?.displayName?.trim() || target.user?.username || 'Member';
    const sysText = isLeave
      ? `غادر ${targetName} المجموعة`
      : `أزال ${actorDisplayName(actor)} ${targetName}`;

    const sysMsg = await tx.dmMessage.create({
      data: {
        id: randomUUID(),
        conversationId,
        senderId: actor.id,
        clientMessageId: randomUUID(),
        seq: nextSeq,
        kind: 'SYSTEM',
        text: sysText,
        createdAt: now,
      },
      include: MESSAGE_INCLUDE,
    });

    await tx.dmConversation.update({
      where: { id: conversationId },
      data: {
        ownerId: nextOwnerId,
        lastSeq: nextSeq,
        lastMessageAt: now,
        updatedAt: now,
      },
    });

    const recipientUserIds = [
      targetUserId,
      ...remaining.map((p) => p.userId).filter((id): id is string => Boolean(id)),
    ];

    return {
      removedUserId: targetUserId,
      isLeave,
      systemMessage: toMessageDTO(sysMsg),
      recipientUserIds,
    };
  });
}

export async function updateGroupParticipantRoleTransactional(params: {
  actor: DmActor;
  conversationId: string;
  targetUserId: string;
  role: 'ADMIN' | 'MEMBER';
}): Promise<{
  targetUserId: string;
  role: DmParticipantRole;
  systemMessage: DmMessageDTO;
  recipientUserIds: string[];
}> {
  const { actor, conversationId, targetUserId, role } = params;
  if (actor.id === targetUserId) {
    throw new DmError(400, 'DM_VALIDATION_ERROR', 'Owner cannot change own role');
  }

  return prisma.$transaction(async (tx) => {
    const conv = await tx.dmConversation.findUnique({
      where: { id: conversationId },
      include: CONVERSATION_INCLUDE,
    });
    if (!conv || conv.type !== 'GROUP') {
      throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Group not found');
    }

    const me = conv.participants.find((p) => p.userId === actor.id && p.leftAtSeq === null);
    if (!me || me.role !== 'OWNER') {
      throw new DmError(403, 'DM_FORBIDDEN', 'Only the primary group owner can manage admins');
    }

    const target = conv.participants.find((p) => p.userId === targetUserId && p.leftAtSeq === null);
    if (!target) {
      throw new DmError(404, 'DM_TARGET_UNAVAILABLE', 'Member not in group');
    }

    if (role === 'ADMIN' && target.role !== 'ADMIN') {
      const currentAdminCount = conv.participants.filter(
        (p) => p.leftAtSeq === null && (p.role === 'OWNER' || p.role === 'ADMIN'),
      ).length;
      if (currentAdminCount >= DM_CONFIG.maxGroupAdmins) {
        throw new DmError(
          400,
          'DM_GROUP_ADMIN_LIMIT',
          `Maximum of ${DM_CONFIG.maxGroupAdmins} admins allowed per group`,
        );
      }
    }

    const now = new Date();
    const nextSeq = conv.lastSeq + 1;

    await tx.dmParticipant.update({
      where: { id: target.id },
      data: { role, updatedAt: now },
    });

    const targetName = target.user?.displayName?.trim() || target.user?.username || 'Member';
    const sysText =
      role === 'ADMIN'
        ? `قام ${actorDisplayName(actor)} بترقية ${targetName} إلى مشرف`
        : `قام ${actorDisplayName(actor)} بإلغاء إشراف ${targetName}`;

    const sysMsg = await tx.dmMessage.create({
      data: {
        id: randomUUID(),
        conversationId,
        senderId: actor.id,
        clientMessageId: randomUUID(),
        seq: nextSeq,
        kind: 'SYSTEM',
        text: sysText,
        createdAt: now,
      },
      include: MESSAGE_INCLUDE,
    });

    await tx.dmConversation.update({
      where: { id: conversationId },
      data: { lastSeq: nextSeq, lastMessageAt: now, updatedAt: now },
    });

    return {
      targetUserId,
      role,
      systemMessage: toMessageDTO(sysMsg),
      recipientUserIds: conv.participants
        .map((p) => p.userId)
        .filter((id): id is string => Boolean(id)),
    };
  });
}

export async function generateGroupInviteLink(
  actor: DmActor,
  conversationId: string,
  regenerate = false,
): Promise<{ inviteCode: string; inviteUrl: string; inviteEnabled: boolean }> {
  const conv = await prisma.dmConversation.findUnique({
    where: { id: conversationId },
    include: {
      participants: { where: { userId: actor.id, leftAtSeq: null } },
    },
  });
  if (!conv || conv.type !== 'GROUP' || conv.participants.length === 0) {
    throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Group not found');
  }
  const me = conv.participants[0];
  if (me.role !== 'OWNER' && me.role !== 'ADMIN') {
    throw new DmError(403, 'DM_FORBIDDEN', 'Only admins can manage the invite link');
  }

  const code = !regenerate && conv.inviteCode && conv.inviteEnabled ? conv.inviteCode : generateInviteCode();
  await prisma.dmConversation.update({
    where: { id: conversationId },
    data: { inviteCode: code, inviteEnabled: true },
  });

  return {
    inviteCode: code,
    inviteUrl: `${DM_CONFIG.inviteLinkPrefix}${code}`,
    inviteEnabled: true,
  };
}

export async function disableGroupInviteLink(
  actor: DmActor,
  conversationId: string,
): Promise<{ inviteEnabled: boolean }> {
  const conv = await prisma.dmConversation.findUnique({
    where: { id: conversationId },
    include: {
      participants: { where: { userId: actor.id, leftAtSeq: null } },
    },
  });
  if (!conv || conv.type !== 'GROUP' || conv.participants.length === 0) {
    throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Group not found');
  }
  const me = conv.participants[0];
  if (me.role !== 'OWNER' && me.role !== 'ADMIN') {
    throw new DmError(403, 'DM_FORBIDDEN', 'Only admins can disable the invite link');
  }

  await prisma.dmConversation.update({
    where: { id: conversationId },
    data: { inviteEnabled: false, inviteCode: null },
  });
  return { inviteEnabled: false };
}

export async function getGroupInvitePreview(actor: DmActor, inviteCode: string) {
  const conv = await prisma.dmConversation.findUnique({
    where: { inviteCode },
    include: {
      participants: {
        where: { leftAtSeq: null },
        select: { userId: true },
      },
    },
  });

  if (!conv || conv.type !== 'GROUP') {
    throw new DmError(404, 'DM_INVITE_INVALID', 'Invite link is invalid or expired');
  }
  if (!conv.inviteEnabled) {
    throw new DmError(403, 'DM_INVITE_DISABLED', 'Invite link is disabled');
  }

  const isAlreadyMember = conv.participants.some((p) => p.userId === actor.id);
  return {
    conversationId: conv.id,
    title: conv.title ?? 'Group',
    avatar: conv.avatar,
    description: conv.description,
    memberCount: conv.participants.length,
    maxMembers: conv.maxMembers,
    isAlreadyMember,
  };
}

export async function joinGroupByInviteCodeTransactional(
  actor: DmActor,
  inviteCode: string,
): Promise<{
  alreadyMember: boolean;
  conversation: DmConversationDTO;
  systemMessage: DmMessageDTO | null;
  recipientUserIds: string[];
}> {
  const result = await prisma.$transaction(async (tx) => {
    const convTarget = await tx.dmConversation.findUnique({
      where: { inviteCode },
      select: { id: true },
    });
    if (!convTarget) {
      throw new DmError(404, 'DM_INVITE_INVALID', 'Invite link is invalid or expired');
    }

    await tx.$queryRaw`SELECT id FROM dm_conversations WHERE id = ${convTarget.id} FOR UPDATE`;

    const conv = await tx.dmConversation.findUniqueOrThrow({
      where: { id: convTarget.id },
      include: { participants: true },
    });

    if (conv.type !== 'GROUP' || !conv.inviteEnabled) {
      throw new DmError(403, 'DM_INVITE_DISABLED', 'Invite link is disabled');
    }

    const activeParticipants = conv.participants.filter((p) => p.leftAtSeq === null);
    const existingActive = activeParticipants.find((p) => p.userId === actor.id);

    if (existingActive) {
      const fullConv = await tx.dmConversation.findUniqueOrThrow({
        where: { id: conv.id },
        include: CONVERSATION_INCLUDE,
      });
      return { alreadyMember: true, convRow: fullConv, sysMsg: null };
    }

    if (activeParticipants.length >= conv.maxMembers) {
      throw new DmError(
        400,
        'DM_GROUP_FULL',
        `This group has reached its maximum limit of ${conv.maxMembers} members`,
      );
    }

    const now = new Date();
    const nextSeq = conv.lastSeq + 1;
    const prevRow = conv.participants.find((p) => p.userId === actor.id);

    if (prevRow) {
      await tx.dmParticipant.update({
        where: { id: prevRow.id },
        data: {
          role: 'MEMBER',
          joinedAtSeq: nextSeq,
          leftAtSeq: null,
          clearedAtSeq: nextSeq - 1,
          archived: false,
        },
      });
    } else {
      await tx.dmParticipant.create({
        data: {
          id: randomUUID(),
          conversationId: conv.id,
          userId: actor.id,
          role: 'MEMBER',
          joinedAtSeq: nextSeq,
          clearedAtSeq: nextSeq - 1,
        },
      });
    }

    const sysMsg = await tx.dmMessage.create({
      data: {
        id: randomUUID(),
        conversationId: conv.id,
        senderId: actor.id,
        clientMessageId: randomUUID(),
        seq: nextSeq,
        kind: 'SYSTEM',
        text: `انضم ${actorDisplayName(actor)} إلى المجموعة`,
        createdAt: now,
      },
      include: MESSAGE_INCLUDE,
    });

    const updatedConv = await tx.dmConversation.update({
      where: { id: conv.id },
      data: { lastSeq: nextSeq, lastMessageAt: now, updatedAt: now },
      include: CONVERSATION_INCLUDE,
    });

    return { alreadyMember: false, convRow: updatedConv, sysMsg };
  });

  const [dto] = await hydrateConversations([result.convRow], actor);
  const recipientUserIds = result.convRow.participants
    .map((p) => p.userId)
    .filter((id): id is string => Boolean(id));

  return {
    alreadyMember: result.alreadyMember,
    conversation: dto,
    systemMessage: result.sysMsg ? toMessageDTO(result.sysMsg) : null,
    recipientUserIds,
  };
}
