/**
 * Direct Messages REST API client (`/api/dm/*`) + Clerk user search helper.
 * Uses `fetchWithClerkAuth` so every request carries a fresh Clerk Bearer JWT.
 */

import { getApiUrl } from '../config/api.config';
import { fetchWithClerkAuth, type GetTokenFn } from '../utils/clerkAuthToken';

export type DmConversationType = 'DIRECT' | 'GROUP';
export type DmMessageKind = 'TEXT' | 'SYSTEM';
export type DmParticipantRole = 'OWNER' | 'ADMIN' | 'MEMBER';
export type DmGroupPermissionMode = 'ADMINS_ONLY' | 'EVERYONE';
export type DmInboxFilter = 'all' | 'unread' | 'archived' | 'blocked';
export type DmSendDisabledReason = 'BLOCKED' | 'AGE_TIER_MISMATCH' | 'TARGET_UNAVAILABLE' | 'ADMINS_ONLY' | null;
export type DmReportReasonKey = 'harassment' | 'spam' | 'impersonation' | 'scam';
export type DmMessageStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed';

export interface DmGroupSettingsDTO {
  addMembersMode: DmGroupPermissionMode;
  editInfoMode: DmGroupPermissionMode;
  sendMode: DmGroupPermissionMode;
  inviteEnabled: boolean;
}

export interface DmGroupInvitePreviewDTO {
  conversationId: string;
  title: string;
  avatar: string | null;
  description: string | null;
  memberCount: number;
  maxMembers: number;
  alreadyMember: boolean;
}

export interface DmBadgeDTO {
  key: string;
  title: string;
  accent: string;
  nameAr: string;
  nameEn: string;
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
  badge: DmBadgeDTO | null;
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
  senderName?: string | null;
  text: string | null;
  deleted: boolean;
  edited: boolean;
  createdAt: string;
}

export interface DmConversationDTO {
  id: string;
  type: DmConversationType;
  title: string | null;
  avatar: string | null;
  description?: string | null;
  ownerId?: string | null;
  maxMembers?: number;
  memberCount?: number;
  inviteCode?: string | null;
  groupSettings?: DmGroupSettingsDTO | null;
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

export interface DmPresenceDTO {
  isOnline: boolean;
  lastSeenAt: string | null;
}

export interface ClerkSearchUserDTO {
  id: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  bio: string | null;
  isVerified: boolean;
  isDeveloper: boolean;
  favoriteTeam: string | null;
}

export interface DmSuggestedUserDTO {
  id: string;
  username: string;
  displayName: string;
  avatar: string | null;
  bio: string | null;
  favoriteTeam: string | null;
  isVerified: boolean;
  isDeveloper: boolean;
  badge: DmBadgeDTO | null;
  isOnline: boolean;
  lastSeenAt: string | null;
  relation: 'mutual' | 'following' | 'follower';
}

export class DmApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'DmApiError';
  }
}

async function dmRequest<T>(
  getToken: GetTokenFn,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const url = `${getApiUrl()}${path}`;
  const response = await fetchWithClerkAuth(getToken, url, init);
  if (!response) {
    throw new DmApiError(401, 'UNAUTHORIZED', 'Authentication token unavailable');
  }

  let json: any = null;
  try {
    json = await response.json();
  } catch {
    // non-json response
  }

  if (!response.ok || json?.status === 'ERROR') {
    const retryHeader = response.headers.get('Retry-After');
    const retryAfterSec =
      typeof json?.retryAfterSec === 'number'
        ? json.retryAfterSec
        : retryHeader
          ? Number.parseInt(retryHeader, 10) || undefined
          : undefined;

    throw new DmApiError(
      response.status,
      typeof json?.code === 'string' ? json.code : 'INTERNAL_ERROR',
      typeof json?.message === 'string' ? json.message : `Request failed (${response.status})`,
      retryAfterSec,
    );
  }

  return json.data as T;
}

export const MessagesApi = {
  createOrGetConversation(getToken: GetTokenFn, targetUserId: string) {
    return dmRequest<{ created: boolean; conversation: DmConversationDTO }>(
      getToken,
      '/dm/conversations',
      {
        method: 'POST',
        body: JSON.stringify({ targetUserId }),
      },
    );
  },

  listConversations(
    getToken: GetTokenFn,
    params: {
      filter?: DmInboxFilter;
      cursor?: string;
      updatedAfter?: string;
      limit?: number;
    } = {},
  ) {
    const qs = new URLSearchParams();
    if (params.filter) qs.set('filter', params.filter);
    if (params.cursor) qs.set('cursor', params.cursor);
    if (params.updatedAfter) qs.set('updatedAfter', params.updatedAfter);
    if (params.limit) qs.set('limit', String(params.limit));
    const queryStr = qs.toString();
    return dmRequest<{
      conversations: DmConversationDTO[];
      nextCursor: string | null;
      hasMore: boolean;
      counts: {
        unreadConversations: number;
        archivedConversations: number;
        blockedConversations: number;
      };
      serverTime: string;
    }>(getToken, `/dm/conversations${queryStr ? `?${queryStr}` : ''}`);
  },

  getConversation(getToken: GetTokenFn, conversationId: string) {
    return dmRequest<{ conversation: DmConversationDTO }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}`,
    );
  },

  listMessages(
    getToken: GetTokenFn,
    conversationId: string,
    params: { before?: number; after?: number; limit?: number } = {},
  ) {
    const qs = new URLSearchParams();
    if (params.before !== undefined) qs.set('before', String(params.before));
    if (params.after !== undefined) qs.set('after', String(params.after));
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    const queryStr = qs.toString();
    return dmRequest<{
      conversationId: string;
      messages: DmMessageDTO[];
      hasMoreBefore: boolean;
      hasMoreAfter: boolean;
      lastSeq: number;
      watermarks: DmWatermarkDTO[];
    }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}/messages${queryStr ? `?${queryStr}` : ''}`,
    );
  },

  getMessagesAround(
    getToken: GetTokenFn,
    conversationId: string,
    messageId: string,
    radius = 15,
  ) {
    return dmRequest<{
      conversationId: string;
      targetSeq: number;
      messages: DmMessageDTO[];
      hasMoreBefore: boolean;
      hasMoreAfter: boolean;
      lastSeq: number;
      watermarks: DmWatermarkDTO[];
    }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}/messages/around/${encodeURIComponent(messageId)}?radius=${radius}`,
    );
  },

  sendMessage(
    getToken: GetTokenFn,
    conversationId: string,
    body: { clientMessageId: string; text: string; replyToMessageId?: string },
  ) {
    return dmRequest<{ deduplicated: boolean; message: DmMessageDTO }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },

  editMessage(getToken: GetTokenFn, messageId: string, text: string) {
    return dmRequest<{ message: DmMessageDTO }>(
      getToken,
      `/dm/messages/${encodeURIComponent(messageId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ text }),
      },
    );
  },

  deleteMessage(getToken: GetTokenFn, messageId: string) {
    return dmRequest<{ message: DmMessageDTO }>(
      getToken,
      `/dm/messages/${encodeURIComponent(messageId)}`,
      { method: 'DELETE' },
    );
  },

  toggleReaction(getToken: GetTokenFn, messageId: string, emoji: string) {
    return dmRequest<{
      messageId: string;
      action: 'added' | 'removed' | 'replaced';
      reactions: DmReactionDTO[];
    }>(getToken, `/dm/messages/${encodeURIComponent(messageId)}/reaction`, {
      method: 'PUT',
      body: JSON.stringify({ emoji }),
    });
  },

  markRead(getToken: GetTokenFn, conversationId: string, seq: number) {
    return dmRequest<{
      conversationId: string;
      readUpToSeq: number;
      deliveredUpToSeq: number;
      unreadCount: number;
    }>(getToken, `/dm/conversations/${encodeURIComponent(conversationId)}/read`, {
      method: 'POST',
      body: JSON.stringify({ seq }),
    });
  },

  markDelivered(getToken: GetTokenFn, conversationId: string, seq: number) {
    return dmRequest<{ conversationId: string; deliveredUpToSeq: number }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}/delivered`,
      {
        method: 'POST',
        body: JSON.stringify({ seq }),
      },
    );
  },

  updatePreferences(
    getToken: GetTokenFn,
    conversationId: string,
    prefs: { muted?: boolean; archived?: boolean },
  ) {
    return dmRequest<{ conversationId: string; muted: boolean; archived: boolean }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}/preferences`,
      {
        method: 'PATCH',
        body: JSON.stringify(prefs),
      },
    );
  },

  deleteConversationForMe(getToken: GetTokenFn, conversationId: string) {
    return dmRequest<{ conversationId: string; clearedAtSeq: number }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}`,
      { method: 'DELETE' },
    );
  },

  reportMessage(
    getToken: GetTokenFn,
    messageId: string,
    body: { reason: DmReportReasonKey; additionalInfo?: string; alsoBlock?: boolean },
  ) {
    return dmRequest<{ reportId: string; blocked: boolean }>(
      getToken,
      `/dm/messages/${encodeURIComponent(messageId)}/report`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },

  batchPresence(getToken: GetTokenFn, userIds: string[]) {
    return dmRequest<{ presence: Record<string, DmPresenceDTO> }>(
      getToken,
      '/dm/presence/batch',
      {
        method: 'POST',
        body: JSON.stringify({ userIds }),
      },
    );
  },

  getSuggestions(getToken: GetTokenFn, limit = 20) {
    return dmRequest<{ users: DmSuggestedUserDTO[] }>(
      getToken,
      `/dm/suggestions?limit=${limit}`,
    );
  },

  createGroup(
    getToken: GetTokenFn,
    body: { title: string; description?: string; memberIds: string[] },
  ) {
    return dmRequest<{ conversation: DmConversationDTO }>(
      getToken,
      '/dm/conversations/group',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },

  updateGroup(
    getToken: GetTokenFn,
    conversationId: string,
    updates: {
      title?: string;
      description?: string | null;
      avatar?: string | null;
      addMembersMode?: DmGroupPermissionMode;
      editInfoMode?: DmGroupPermissionMode;
      sendMode?: DmGroupPermissionMode;
      inviteEnabled?: boolean;
    },
  ) {
    return dmRequest<{ conversation: DmConversationDTO }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}/group`,
      {
        method: 'PATCH',
        body: JSON.stringify(updates),
      },
    );
  },

  async uploadGroupAvatar(
    getToken: GetTokenFn,
    conversationId: string,
    file: { uri: string; name?: string; type?: string },
  ): Promise<{ conversation: DmConversationDTO }> {
    const formData = new FormData();
    formData.append('avatar', {
      uri: file.uri,
      name: file.name || 'group-avatar.jpg',
      type: file.type || 'image/jpeg',
    } as any);

    const url = `${getApiUrl()}/dm/conversations/${encodeURIComponent(conversationId)}/group/avatar`;
    const response = await fetchWithClerkAuth(getToken, url, {
      method: 'POST',
      body: formData,
    });
    if (!response) {
      throw new DmApiError(401, 'UNAUTHORIZED', 'Authentication token unavailable');
    }
    const json = await response.json().catch(() => null);
    if (!response.ok || json?.status === 'ERROR') {
      throw new DmApiError(
        response.status,
        typeof json?.code === 'string' ? json.code : 'INTERNAL_ERROR',
        typeof json?.message === 'string' ? json.message : `Upload failed (${response.status})`,
      );
    }
    return json.data as { conversation: DmConversationDTO };
  },

  addGroupParticipants(getToken: GetTokenFn, conversationId: string, userIds: string[]) {
    return dmRequest<{ addedUserIds: string[]; conversation: DmConversationDTO }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}/participants`,
      {
        method: 'POST',
        body: JSON.stringify({ userIds }),
      },
    );
  },

  removeOrLeaveGroup(getToken: GetTokenFn, conversationId: string, userId: string) {
    return dmRequest<{ removedUserId: string; isLeave: boolean }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}/participants/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    );
  },

  updateGroupRole(
    getToken: GetTokenFn,
    conversationId: string,
    userId: string,
    role: 'ADMIN' | 'MEMBER',
  ) {
    return dmRequest<{ targetUserId: string; role: 'ADMIN' | 'MEMBER' }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}/participants/${encodeURIComponent(userId)}/role`,
      {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      },
    );
  },

  generateGroupInviteLink(getToken: GetTokenFn, conversationId: string, regenerate = false) {
    return dmRequest<{ inviteCode: string; inviteUrl: string; inviteEnabled: boolean }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}/invite-link`,
      {
        method: 'POST',
        body: JSON.stringify({ regenerate }),
      },
    );
  },

  disableGroupInviteLink(getToken: GetTokenFn, conversationId: string) {
    return dmRequest<{ inviteEnabled: boolean }>(
      getToken,
      `/dm/conversations/${encodeURIComponent(conversationId)}/invite-link`,
      { method: 'DELETE' },
    );
  },

  previewGroupInvite(getToken: GetTokenFn, inviteCode: string) {
    return dmRequest<DmGroupInvitePreviewDTO>(
      getToken,
      `/dm/invites/${encodeURIComponent(inviteCode)}`,
    );
  },

  joinGroupByInvite(getToken: GetTokenFn, inviteCode: string) {
    return dmRequest<{ alreadyMember: boolean; conversation: DmConversationDTO }>(
      getToken,
      `/dm/invites/${encodeURIComponent(inviteCode)}/join`,
      { method: 'POST' },
    );
  },

  async fetchCurrentBackendUserId(getToken: GetTokenFn): Promise<string | null> {
    try {
      const response = await fetchWithClerkAuth(getToken, `${getApiUrl()}/clerk/user`);
      if (!response || !response.ok) return null;
      const json = await response.json();
      return json?.data?.user?.id ?? json?.user?.id ?? json?.id ?? null;
    } catch {
      return null;
    }
  },

  async searchUsers(getToken: GetTokenFn, query: string, limit = 10): Promise<ClerkSearchUserDTO[]> {
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];
    const qs = new URLSearchParams({ q: trimmed, limit: String(limit) });
    const response = await fetchWithClerkAuth(getToken, `${getApiUrl()}/clerk/search?${qs.toString()}`);
    if (!response || !response.ok) return [];
    const json = await response.json();
    const users = json?.data?.users;
    return Array.isArray(users) ? (users as ClerkSearchUserDTO[]) : [];
  },
};
