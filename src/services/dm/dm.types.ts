import type {
  AgeTier,
  DmConversationType,
  DmGroupPermissionMode,
  DmMessageKind,
  DmParticipantRole,
} from '@prisma/client';
import type { PublicIdentity } from '../elite-badge.service';

export type DmErrorCode =
  | 'DM_VALIDATION_ERROR'
  | 'DM_INVALID_CURSOR'
  | 'DM_MESSAGE_EMPTY'
  | 'DM_MESSAGE_TOO_LONG'
  | 'DM_INVALID_REACTION'
  | 'DM_SELF_CHAT_FORBIDDEN'
  | 'DM_CANNOT_REPORT_SELF'
  | 'DM_INVALID_REPLY_TARGET'
  | 'UNAUTHORIZED'
  | 'TOKEN_REVOKED'
  | 'ACCOUNT_DELETED'
  | 'ACCOUNT_BANNED'
  | 'ACCOUNT_SUSPENDED'
  | 'AGE_TIER_BLOCKED'
  | 'DM_AGE_TIER_UNVERIFIED'
  | 'DM_AGE_TIER_MISMATCH'
  | 'DM_BLOCKED'
  | 'DM_FORBIDDEN'
  | 'DM_EDIT_WINDOW_EXPIRED'
  | 'DM_DELETE_WINDOW_EXPIRED'
  | 'DM_CONVERSATION_NOT_FOUND'
  | 'DM_MESSAGE_NOT_FOUND'
  | 'DM_TARGET_UNAVAILABLE'
  | 'DM_MESSAGE_DELETED'
  | 'DM_ALREADY_REPORTED'
  | 'DM_RATE_LIMITED'
  | 'DM_DUPLICATE_FLOOD'
  | 'DM_GROUP_FULL'
  | 'DM_GROUP_ADMIN_LIMIT'
  | 'DM_INVITE_INVALID'
  | 'DM_INVITE_DISABLED'
  | 'INTERNAL_ERROR';

export class DmError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: DmErrorCode,
    message: string,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'DmError';
  }
}

export interface DmActor {
  id: string;
  clerkUserId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  ageTier: AgeTier | null;
  isDeleted: boolean;
  isBanned: boolean;
  isSuspended: boolean;
  suspendedUntil: Date | null;
}

export interface DmPresenceDTO {
  isOnline: boolean;
  lastSeenAt: string | null;
}

export interface DmParticipantDTO {
  userId: string | null;
  role: DmParticipantRole;
  username: string;
  displayName: string;
  avatar: string | null;
  bio: string | null;
  favoriteTeam: string | null;
  isVerified: boolean;
  isDeveloper: boolean;
  badge: PublicIdentity['badge'];
  isOnline: boolean;
  lastSeenAt: string | null;
  deliveredUpToSeq: number;
  readUpToSeq: number;
  isUnavailable: boolean;
}

export interface DmReplyRefDTO {
  id: string;
  seq: number;
  senderId: string | null;
  senderName: string;
  text: string | null;
  deleted: boolean;
}

export interface DmReactionDTO {
  emoji: string;
  count: number;
  userIds: string[];
}

export interface DmMessageDTO {
  id: string;
  conversationId: string;
  clientMessageId: string;
  seq: number;
  kind: DmMessageKind;
  senderId: string | null;
  text: string | null;
  deleted: boolean;
  edited: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  replyTo: DmReplyRefDTO | null;
  reactions: DmReactionDTO[];
  createdAt: string;
}

export interface DmLastMessageDTO {
  id: string;
  seq: number;
  kind: DmMessageKind;
  senderId: string | null;
  senderName: string | null;
  text: string | null;
  deleted: boolean;
  edited: boolean;
  createdAt: string;
}

export type DmSendDisabledReason =
  | 'BLOCKED'
  | 'AGE_TIER_MISMATCH'
  | 'TARGET_UNAVAILABLE'
  | 'ADMINS_ONLY'
  | null;

export interface DmGroupSettingsDTO {
  addMembersMode: DmGroupPermissionMode;
  editInfoMode: DmGroupPermissionMode;
  sendMode: DmGroupPermissionMode;
  inviteEnabled: boolean;
}

export interface DmConversationDTO {
  id: string;
  type: DmConversationType;
  title: string | null;
  avatar: string | null;
  description: string | null;
  ownerId: string | null;
  maxMembers: number;
  memberCount: number;
  inviteCode: string | null;
  groupSettings: DmGroupSettingsDTO | null;
  lastSeq: number;
  lastMessageAt: string | null;
  lastMessage: DmLastMessageDTO | null;
  unreadCount: number;
  myState: {
    role: DmParticipantRole;
    joinedAtSeq: number;
    clearedAtSeq: number;
    deliveredUpToSeq: number;
    readUpToSeq: number;
    muted: boolean;
    archived: boolean;
  };
  blockStatus: {
    blockedByMe: boolean;
    blockedMe: boolean;
  };
  canSend: boolean;
  sendDisabledReason: DmSendDisabledReason;
  participants: DmParticipantDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface DmWatermarkDTO {
  userId: string | null;
  deliveredUpToSeq: number;
  readUpToSeq: number;
}

export type DmInboxFilter = 'all' | 'unread' | 'archived' | 'blocked';
export type DmReportReasonKey = 'harassment' | 'spam' | 'impersonation' | 'scam';

export interface DmSocketUser {
  userId: string;
  clerkUserId: string;
  username: string;
  displayName: string | null;
  ageTier: AgeTier | null;
}

export type DmSocketAck<T = unknown> =
  | { ok: true; data?: T }
  | { ok: false; code: DmErrorCode; message: string; retryAfterSec?: number };

export const DM_SOCKET_EVENTS = {
  // client -> server
  convJoin: 'dm:conv:join',
  convLeave: 'dm:conv:leave',
  typingStart: 'dm:typing:start',
  typingStop: 'dm:typing:stop',
  read: 'dm:read',
  delivered: 'dm:delivered',
  presenceHeartbeat: 'dm:presence:heartbeat',

  // server -> client
  messageNew: 'dm:message:new',
  messageEdited: 'dm:message:edited',
  messageDeleted: 'dm:message:deleted',
  reactionUpdated: 'dm:reaction:updated',
  readReceipt: 'dm:read_receipt',
  deliveryReceipt: 'dm:delivery_receipt',
  typing: 'dm:typing',
  presence: 'dm:presence',
  conversationUpdated: 'dm:conversation:updated',
  participantJoined: 'dm:participant:joined',
  participantLeft: 'dm:participant:left',
  participantRoleChanged: 'dm:participant:role_changed',
  sessionRevoked: 'dm:session:revoked',
  error: 'dm:error',
} as const;
