import type {
  AgeTier,
  DmConversationType,
  DmGroupPermissionMode,
  DmParticipantRole,
  ReportType,
} from '@prisma/client';
import { DM_CONFIG } from '../../config/dm.config';
import type { BlockRelation } from '../block.service';
import {
  DmError,
  type DmActor,
  type DmReportReasonKey,
  type DmSendDisabledReason,
} from './dm.types';

export interface PolicyUserSnapshot {
  id: string;
  ageTier: AgeTier | null;
  isDeleted: boolean;
  isBanned: boolean;
  isSuspended: boolean;
  suspendedUntil: Date | null;
}

export interface PolicyConversationContext {
  type: DmConversationType;
  sendMode?: DmGroupPermissionMode;
  participants: Array<{
    userId: string | null;
    role?: DmParticipantRole;
    leftAtSeq: number | null;
    user: PolicyUserSnapshot | null;
  }>;
  blockStatus: BlockRelation;
}

export function isUserSuspendedNow(user: Pick<PolicyUserSnapshot, 'isSuspended' | 'suspendedUntil'>, now = new Date()): boolean {
  if (!user.isSuspended) return false;
  if (!user.suspendedUntil) return true;
  return user.suspendedUntil.getTime() > now.getTime();
}

export function isUserUnavailable(user: PolicyUserSnapshot | null, now = new Date()): boolean {
  if (!user) return true;
  return user.isDeleted || user.isBanned || isUserSuspendedNow(user, now);
}

/**
 * Validates that an authenticated user is eligible to use DM endpoints/sockets.
 */
export function assertActorActive(actor: DmActor, now = new Date()): void {
  if (actor.isDeleted) {
    throw new DmError(403, 'ACCOUNT_DELETED', 'Account has been deleted');
  }
  if (actor.isBanned) {
    throw new DmError(403, 'ACCOUNT_BANNED', 'Account is banned');
  }
  if (isUserSuspendedNow(actor, now)) {
    throw new DmError(403, 'ACCOUNT_SUSPENDED', 'Account is temporarily suspended');
  }
  if (actor.ageTier === 'BLOCKED') {
    throw new DmError(403, 'AGE_TIER_BLOCKED', 'Messaging is unavailable for your age tier');
  }
}

/**
 * Enforces TEEN <-> TEEN isolation while allowing legacy (null) and ADULT accounts to message each other.
 */
export function assertAgeTierCompatible(actorTier: AgeTier | null, peerTier: AgeTier | null): void {
  if (actorTier === 'BLOCKED' || peerTier === 'BLOCKED') {
    throw new DmError(403, 'AGE_TIER_BLOCKED', 'Messaging is unavailable for this account');
  }
  if ((actorTier === 'TEEN' || peerTier === 'TEEN') && actorTier !== peerTier) {
    throw new DmError(403, 'DM_AGE_TIER_MISMATCH', 'Direct messaging is restricted between teens and adults');
  }
}

export function getDirectPeer(
  conversation: PolicyConversationContext,
  actorUserId: string,
): PolicyUserSnapshot | null {
  const peerParticipant = conversation.participants.find(
    (p) => p.leftAtSeq === null && p.userId !== actorUserId,
  );
  return peerParticipant?.user ?? null;
}

/**
 * Computes read-only capability summary for ConversationDTO (dispatched by conversation.type).
 */
export function computeSendCapability(
  conversation: PolicyConversationContext,
  actor: Pick<DmActor, 'id' | 'ageTier'>,
  now = new Date(),
): { canSend: boolean; sendDisabledReason: DmSendDisabledReason } {
  if (conversation.type === 'DIRECT') {
    if (conversation.blockStatus.blockedByMe || conversation.blockStatus.blockedMe) {
      return { canSend: false, sendDisabledReason: 'BLOCKED' };
    }
    const peer = getDirectPeer(conversation, actor.id);
    if (isUserUnavailable(peer, now)) {
      return { canSend: false, sendDisabledReason: 'TARGET_UNAVAILABLE' };
    }
    if (
      actor.ageTier === 'BLOCKED' ||
      peer?.ageTier === 'BLOCKED' ||
      ((actor.ageTier === 'TEEN' || peer?.ageTier === 'TEEN') && actor.ageTier !== peer?.ageTier)
    ) {
      return { canSend: false, sendDisabledReason: 'AGE_TIER_MISMATCH' };
    }
    return { canSend: true, sendDisabledReason: null };
  }

  if (conversation.type === 'GROUP') {
    const me = conversation.participants.find((p) => p.leftAtSeq === null && p.userId === actor.id);
    if (!me) {
      return { canSend: false, sendDisabledReason: 'TARGET_UNAVAILABLE' };
    }
    if (
      conversation.sendMode === 'ADMINS_ONLY' &&
      me.role !== 'OWNER' &&
      me.role !== 'ADMIN'
    ) {
      return { canSend: false, sendDisabledReason: 'ADMINS_ONLY' };
    }
    return { canSend: true, sendDisabledReason: null };
  }

  return { canSend: false, sendDisabledReason: 'TARGET_UNAVAILABLE' };
}

/**
 * Policy check for sending, editing, or reacting inside a conversation.
 */
export function assertCanWriteToConversation(
  conversation: PolicyConversationContext,
  actor: DmActor,
  now = new Date(),
): void {
  assertActorActive(actor, now);

  if (conversation.type === 'DIRECT') {
    if (conversation.blockStatus.blockedByMe || conversation.blockStatus.blockedMe) {
      throw new DmError(403, 'DM_BLOCKED', 'Messaging is blocked between these users');
    }
    const peer = getDirectPeer(conversation, actor.id);
    if (isUserUnavailable(peer, now)) {
      throw new DmError(404, 'DM_TARGET_UNAVAILABLE', 'Recipient is no longer available');
    }
    assertAgeTierCompatible(actor.ageTier, peer!.ageTier);
    return;
  }

  if (conversation.type === 'GROUP') {
    const me = conversation.participants.find((p) => p.leftAtSeq === null && p.userId === actor.id);
    if (!me) {
      throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Conversation not found');
    }
    if (
      conversation.sendMode === 'ADMINS_ONLY' &&
      me.role !== 'OWNER' &&
      me.role !== 'ADMIN'
    ) {
      throw new DmError(403, 'DM_FORBIDDEN', 'Only group admins can send messages');
    }
    return;
  }

  throw new DmError(403, 'DM_FORBIDDEN', 'Conversation type not supported');
}

export function assertCanEditMessage(params: {
  message: { senderId: string | null; kind: string; deletedAt: Date | null; createdAt: Date };
  actorId: string;
  now?: Date;
}): void {
  const now = params.now ?? new Date();
  if (params.message.senderId !== params.actorId) {
    throw new DmError(403, 'DM_FORBIDDEN', 'You can only edit your own messages');
  }
  if (params.message.deletedAt !== null) {
    throw new DmError(409, 'DM_MESSAGE_DELETED', 'Cannot edit a deleted message');
  }
  if (params.message.kind !== 'TEXT') {
    throw new DmError(403, 'DM_FORBIDDEN', 'Only text messages can be edited');
  }
  if (now.getTime() - params.message.createdAt.getTime() > DM_CONFIG.editWindowMs) {
    throw new DmError(403, 'DM_EDIT_WINDOW_EXPIRED', 'Edit window has expired');
  }
}

export function assertCanDeleteMessage(params: {
  message: { senderId: string | null; deletedAt: Date | null; createdAt: Date };
  actorId: string;
  now?: Date;
}): 'already_deleted' | 'allowed' {
  const now = params.now ?? new Date();
  if (params.message.senderId !== params.actorId) {
    throw new DmError(403, 'DM_FORBIDDEN', 'You can only delete your own messages');
  }
  if (params.message.deletedAt !== null) {
    return 'already_deleted';
  }
  if (now.getTime() - params.message.createdAt.getTime() > DM_CONFIG.deleteWindowMs) {
    throw new DmError(403, 'DM_DELETE_WINDOW_EXPIRED', 'Delete window has expired');
  }
  return 'allowed';
}

export function resolveReportMapping(reasonKey: DmReportReasonKey, additionalInfo?: string): {
  type: ReportType;
  reasonText: string;
} {
  const typeMap: Record<DmReportReasonKey, ReportType> = {
    harassment: 'HARASSMENT',
    spam: 'SPAM',
    impersonation: 'OTHER',
    scam: 'OTHER',
  };
  const reasonText = additionalInfo && additionalInfo.length > 0
    ? `${reasonKey}: ${additionalInfo}`
    : reasonKey;
  return {
    type: typeMap[reasonKey],
    reasonText,
  };
}
