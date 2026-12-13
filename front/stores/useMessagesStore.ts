/**
 * Real Zustand store for 1:1 Direct Messages backed by `/api/dm/*` and `/dm` Socket.IO.
 * Replaces `useMockMessagesStore`.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { BlockService } from '../services/blockService';
import { dmSocketClient } from '../services/dmSocketClient';
import {
  DmApiError,
  MessagesApi,
  type DmConversationDTO,
  type DmGroupPermissionMode,
  type DmInboxFilter,
  type DmMessageDTO,
  type DmMessageStatus,
  type DmParticipantDTO,
  type DmReactionDTO,
  type DmReplyRefDTO,
  type DmReportReasonKey,
  type DmSuggestedUserDTO,
} from '../services/messagesApi';
import { ReportService } from '../services/reportService';
import { getClerkBearerToken, type GetTokenFn } from '../utils/clerkAuthToken';

const DRAFTS_STORAGE_KEY = '@dm_drafts_v1';
const UID_STORAGE_KEY = '@dm_uid_v1';

export interface ClientDmMessage extends DmMessageDTO {
  /** Optimistic / server-derived delivery status */
  status: DmMessageStatus;
}

export function generateUuidV4(): string {
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function getInitials(name: string): string {
  const trimmed = (name || 'U').trim();
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function getPeerParticipant(
  conv: Pick<DmConversationDTO, 'participants'>,
  myUserId: string | null,
): DmParticipantDTO {
  const peer =
    (myUserId ? conv.participants.find((p) => p.userId !== myUserId) : undefined) ??
    conv.participants[1] ??
    conv.participants[0];

  return (
    peer ?? {
      userId: null,
      role: 'MEMBER',
      username: 'deleted_user',
      displayName: '[Deleted User]',
      avatar: null,
      bio: null,
      favoriteTeam: null,
      isVerified: false,
      isDeveloper: false,
      badge: null,
      isOnline: false,
      lastSeenAt: null,
      deliveredUpToSeq: 0,
      readUpToSeq: 0,
      isUnavailable: true,
    }
  );
}

export function isConversationBlocked(conv: Pick<DmConversationDTO, 'blockStatus'>): boolean {
  return Boolean(conv.blockStatus?.blockedByMe || conv.blockStatus?.blockedMe);
}

export function computeMessageStatus(
  msg: Pick<ClientDmMessage, 'seq' | 'senderId' | 'status'>,
  conv: Pick<DmConversationDTO, 'participants'> | undefined,
  myUserId: string | null,
): DmMessageStatus {
  if (msg.status === 'sending' || msg.status === 'failed') return msg.status;
  if (!conv || !myUserId || msg.senderId !== myUserId) return 'read';
  const others = conv.participants.filter((p) => p.userId !== myUserId);
  if (others.some((p) => p.readUpToSeq >= msg.seq)) return 'read';
  if (others.some((p) => p.deliveredUpToSeq >= msg.seq)) return 'delivered';
  return 'sent';
}

export function formatIsoChatTime(iso: string | null | undefined, isAr: boolean): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    let h = date.getHours();
    const m = date.getMinutes().toString().padStart(2, '0');
    const isPm = h >= 12;
    h = h % 12 || 12;
    const suffix = isAr ? (isPm ? 'م' : 'ص') : isPm ? 'PM' : 'AM';
    return `${h}:${m} ${suffix}`;
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();

  if (isYesterday) return isAr ? 'أمس' : 'Yesterday';

  try {
    return date.toLocaleDateString(isAr ? 'ar-EG' : 'en-US', {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatIsoBubbleClock(iso: string | null | undefined, isAr: boolean): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  let h = date.getHours();
  const m = date.getMinutes().toString().padStart(2, '0');
  const isPm = h >= 12;
  h = h % 12 || 12;
  const suffix = isAr ? (isPm ? 'م' : 'ص') : isPm ? 'PM' : 'AM';
  return `${h}:${m} ${suffix}`;
}

export function getCalendarDayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function formatDayDividerLabel(iso: string, isAr: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (getCalendarDayKey(iso) === getCalendarDayKey(now.toISOString())) {
    return isAr ? 'اليوم' : 'Today';
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (getCalendarDayKey(iso) === getCalendarDayKey(yesterday.toISOString())) {
    return isAr ? 'أمس' : 'Yesterday';
  }
  try {
    return date.toLocaleDateString(isAr ? 'ar-EG' : 'en-US', {
      month: 'short',
      day: 'numeric',
      ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
    });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatPresenceText(
  peer: Pick<DmParticipantDTO, 'isOnline' | 'lastSeenAt' | 'isUnavailable'>,
  isBlocked: boolean,
  isAr: boolean,
): string {
  if (isBlocked) return isAr ? 'محظور' : 'Blocked';
  if (peer.isUnavailable) return isAr ? 'الحساب غير متاح' : 'Account unavailable';
  if (peer.isOnline) return isAr ? 'متصل الآن' : 'Online now';
  if (!peer.lastSeenAt) return isAr ? 'غير متصل' : 'Offline';

  const diffMs = Math.max(0, Date.now() - new Date(peer.lastSeenAt).getTime());
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return isAr ? 'آخر ظهور منذ لحظات' : 'Last seen just now';
  if (mins < 60) return isAr ? `آخر ظهور منذ ${mins} د` : `Last seen ${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return isAr ? `آخر ظهور منذ ${hours} س` : `Last seen ${hours}h ago`;
  const days = Math.floor(hours / 24);
  return isAr ? `آخر ظهور منذ ${days} ي` : `Last seen ${days}d ago`;
}

function sortConversations(list: DmConversationDTO[]): DmConversationDTO[] {
  return [...list].sort((a, b) => {
    const tA = new Date(a.lastMessageAt || a.createdAt).getTime();
    const tB = new Date(b.lastMessageAt || b.createdAt).getTime();
    if (tB !== tA) return tB - tA;
    return b.id.localeCompare(a.id);
  });
}

function upsertConversation(
  list: DmConversationDTO[],
  conv: DmConversationDTO,
): DmConversationDTO[] {
  return [conv, ...list.filter((c) => c.id !== conv.id)];
}

function mergeMessages(existing: ClientDmMessage[], incoming: ClientDmMessage[]): ClientDmMessage[] {
  const byKey = new Map<string, ClientDmMessage>();
  for (const m of existing) {
    const key = m.seq > 0 ? `seq:${m.seq}` : `cid:${m.clientMessageId}`;
    byKey.set(key, m);
  }
  for (const m of incoming) {
    // Remove matching optimistic entry when confirmed server message arrives
    if (m.seq > 0) {
      byKey.delete(`cid:${m.clientMessageId}`);
      byKey.set(`seq:${m.seq}`, m);
    } else {
      byKey.set(`cid:${m.clientMessageId}`, m);
    }
  }
  return Array.from(byKey.values()).sort((a, b) => {
    if (a.seq > 0 && b.seq > 0) return a.seq - b.seq;
    if (a.seq > 0) return -1;
    if (b.seq > 0) return 1;
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  });
}

let activeTokenGetter: GetTokenFn | null = null;
const typingExpiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

interface MessagesStoreState {
  currentUserId: string | null;
  conversations: DmConversationDTO[];
  suggestedUsers: DmSuggestedUserDTO[];
  loadingSuggestions: boolean;
  messagesByConversation: Record<string, ClientDmMessage[]>;
  hasMoreBeforeByConv: Record<string, boolean>;
  hasMoreAfterByConv: Record<string, boolean>;
  loadingMessagesByConv: Record<string, boolean>;
  typingByConversation: Record<string, boolean>;
  draftsByConversation: Record<string, string>;
  inboxCounts: {
    unreadConversations: number;
    archivedConversations: number;
    blockedConversations: number;
  };
  nextInboxCursor: string | null;
  hasMoreInbox: boolean;
  lastServerTime: string | null;
  loadingInbox: boolean;
  activeFilter: DmInboxFilter;
  activeRoomId: string | null;

  // Lifecycle
  initSession: (getToken: GetTokenFn) => Promise<void>;
  disconnectSession: () => void;
  reset: () => void;
  loadPersistedDrafts: () => Promise<void>;

  // Inbox
  loadInbox: (filter?: DmInboxFilter) => Promise<void>;
  loadMoreInbox: () => Promise<void>;
  loadSuggestions: () => Promise<void>;
  syncInboxAfterReconnect: () => Promise<void>;
  refreshInboxPresence: () => Promise<void>;

  // Conversation & messages
  openOrCreateConversation: (targetUserId: string) => Promise<string>;
  ensureConversationLoaded: (conversationId: string) => Promise<DmConversationDTO | null>;
  enterRoom: (conversationId: string) => Promise<void>;
  leaveRoom: (conversationId: string) => void;
  loadOlderMessages: (conversationId: string) => Promise<void>;
  loadMessagesAround: (conversationId: string, messageId: string) => Promise<boolean>;

  // Mutations
  setDraft: (conversationId: string, text: string) => void;
  sendMessage: (
    conversationId: string,
    text: string,
    replyTo?: DmReplyRefDTO | null,
  ) => Promise<void>;
  retryMessage: (conversationId: string, clientMessageId: string) => Promise<void>;
  editMessage: (conversationId: string, messageId: string, text: string) => Promise<void>;
  deleteMessage: (conversationId: string, messageId: string) => Promise<void>;
  toggleReaction: (conversationId: string, messageId: string, emoji: string) => Promise<void>;
  markRead: (conversationId: string, seq?: number) => Promise<void>;
  toggleMute: (conversationId: string) => Promise<void>;
  toggleArchive: (conversationId: string) => Promise<void>;
  deleteConversation: (conversationId: string) => Promise<void>;
  toggleBlock: (conversationId: string) => Promise<boolean>;
  reportConversation: (
    conversationId: string,
    reason: DmReportReasonKey,
    alsoBlock: boolean,
    targetMessageId?: string,
  ) => Promise<void>;

  // Group Chat Actions
  createGroupConversation: (title: string, memberIds: string[], description?: string) => Promise<string>;
  updateGroupSettings: (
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
  ) => Promise<DmConversationDTO>;
  uploadGroupAvatar: (
    conversationId: string,
    file: { uri: string; name?: string; type?: string },
  ) => Promise<DmConversationDTO>;
  addGroupParticipants: (conversationId: string, userIds: string[]) => Promise<string[]>;
  removeOrLeaveGroup: (conversationId: string, userId: string) => Promise<{ isLeave: boolean }>;
  updateGroupRole: (conversationId: string, userId: string, role: 'ADMIN' | 'MEMBER') => Promise<void>;
  generateGroupInviteLink: (
    conversationId: string,
    regenerate?: boolean,
  ) => Promise<{ inviteCode: string; inviteUrl: string; inviteEnabled: boolean }>;
  disableGroupInviteLink: (conversationId: string) => Promise<void>;
  joinGroupByInvite: (inviteCode: string) => Promise<string>;
}

function requireGetter(): GetTokenFn {
  if (!activeTokenGetter) {
    throw new DmApiError(401, 'UNAUTHORIZED', 'Not authenticated');
  }
  return activeTokenGetter;
}

const INITIAL_COUNTS = {
  unreadConversations: 0,
  archivedConversations: 0,
  blockedConversations: 0,
};

export const useMessagesStore = create<MessagesStoreState>((set, get) => ({
  currentUserId: null,
  conversations: [],
  suggestedUsers: [],
  loadingSuggestions: false,
  messagesByConversation: {},
  hasMoreBeforeByConv: {},
  hasMoreAfterByConv: {},
  loadingMessagesByConv: {},
  typingByConversation: {},
  draftsByConversation: {},
  inboxCounts: INITIAL_COUNTS,
  nextInboxCursor: null,
  hasMoreInbox: false,
  lastServerTime: null,
  loadingInbox: false,
  activeFilter: 'all',
  activeRoomId: null,

  loadPersistedDrafts: async () => {
    try {
      const raw = await AsyncStorage.getItem(DRAFTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          set({ draftsByConversation: parsed });
        }
      }
    } catch {
      // ignore
    }
  },

  initSession: async (getToken: GetTokenFn) => {
    activeTokenGetter = getToken;
    void get().loadPersistedDrafts();

    // Non-blocking userId resolution: load from AsyncStorage immediately, refresh from API in background
    if (!get().currentUserId) {
      void AsyncStorage.getItem(UID_STORAGE_KEY)
        .then((cached) => {
          if (cached && !get().currentUserId) set({ currentUserId: cached });
        })
        .catch(() => undefined);

      void MessagesApi.fetchCurrentBackendUserId(getToken).then((uid) => {
        if (uid) {
          set({ currentUserId: uid });
          void AsyncStorage.setItem(UID_STORAGE_KEY, uid).catch(() => undefined);
        }
      });
    }

    dmSocketClient.connect(getToken, {
      onConnect: () => {
        if (get().lastServerTime) {
          void get().syncInboxAfterReconnect();
        }
        const activeRoom = get().activeRoomId;
        if (activeRoom) {
          const loaded = get().messagesByConversation[activeRoom] ?? [];
          const maxSeq = loaded.reduce((acc, m) => Math.max(acc, m.seq), 0);
          void dmSocketClient.joinConversation(activeRoom, maxSeq).then((res) => {
            if (res.ok && res.data?.missedMessages?.length) {
              const incoming: ClientDmMessage[] = res.data.missedMessages.map((m) => ({
                ...m,
                status: 'sent',
              }));
              set((s) => ({
                messagesByConversation: {
                  ...s.messagesByConversation,
                  [activeRoom]: mergeMessages(s.messagesByConversation[activeRoom] ?? [], incoming),
                },
                hasMoreAfterByConv: {
                  ...s.hasMoreAfterByConv,
                  [activeRoom]: Boolean(res.data?.hasMoreAfter),
                },
              }));
            }
          });
        }
      },

      onMessageNew: ({ conversationId, message, unarchivedForUserIds }) => {
        const state = get();
        const myId = state.currentUserId;
        const incoming: ClientDmMessage = { ...message, status: 'sent' };
        const existingMsgs = state.messagesByConversation[conversationId] ?? [];
        const highestSeq = existingMsgs.reduce((acc, m) => Math.max(acc, m.seq), 0);

        // Gap detection: if server seq jumped by more than 1, pull missing range
        if (highestSeq > 0 && message.seq > highestSeq + 1 && activeTokenGetter) {
          void MessagesApi.listMessages(activeTokenGetter, conversationId, {
            after: highestSeq,
            limit: 50,
          }).then((syncRes) => {
            set((s) => ({
              messagesByConversation: {
                ...s.messagesByConversation,
                [conversationId]: mergeMessages(
                  s.messagesByConversation[conversationId] ?? [],
                  syncRes.messages.map((m) => ({ ...m, status: 'sent' })),
                ),
              },
            }));
          }).catch(() => undefined);
        }

        const isFromOther = Boolean(myId && message.senderId !== myId);
        const isInRoom = state.activeRoomId === conversationId;
        if (isFromOther) {
          if (isInRoom) {
            dmSocketClient.emitRead(conversationId, message.seq);
          } else {
            dmSocketClient.emitDelivered(conversationId, message.seq);
          }
        }

        const existsInList = state.conversations.some((c) => c.id === conversationId);
        if (!existsInList && activeTokenGetter) {
          void get().ensureConversationLoaded(conversationId);
        }

        set((s) => {
          const updatedConvs = s.conversations.map((c) => {
            if (c.id !== conversationId) return c;
            const unarchivedMe = Boolean(myId && unarchivedForUserIds.includes(myId));
            return {
              ...c,
              lastSeq: Math.max(c.lastSeq, message.seq),
              lastMessageAt: message.createdAt,
              lastMessage: {
                id: message.id,
                seq: message.seq,
                kind: message.kind,
                senderId: message.senderId,
                text: message.text,
                deleted: message.deleted,
                edited: message.edited,
                createdAt: message.createdAt,
              },
              unreadCount: isFromOther && !isInRoom ? c.unreadCount + 1 : c.unreadCount,
              myState: {
                ...c.myState,
                archived: unarchivedMe ? false : c.myState.archived,
                readUpToSeq: isInRoom ? Math.max(c.myState.readUpToSeq, message.seq) : c.myState.readUpToSeq,
              },
            };
          });

          return {
            conversations: sortConversations(updatedConvs),
            messagesByConversation: {
              ...s.messagesByConversation,
              [conversationId]: mergeMessages(s.messagesByConversation[conversationId] ?? [], [incoming]),
            },
            typingByConversation: {
              ...s.typingByConversation,
              [conversationId]: false,
            },
          };
        });
      },

      onMessageEdited: ({ conversationId, messageId, text, editedAt }) => {
        set((s) => ({
          messagesByConversation: {
            ...s.messagesByConversation,
            [conversationId]: (s.messagesByConversation[conversationId] ?? []).map((m) =>
              m.id === messageId ? { ...m, text, edited: true, editedAt } : m,
            ),
          },
          conversations: s.conversations.map((c) =>
            c.id === conversationId && c.lastMessage?.id === messageId
              ? { ...c, lastMessage: { ...c.lastMessage, text, edited: true } }
              : c,
          ),
        }));
      },

      onMessageDeleted: ({ conversationId, messageId, deletedAt }) => {
        set((s) => ({
          messagesByConversation: {
            ...s.messagesByConversation,
            [conversationId]: (s.messagesByConversation[conversationId] ?? []).map((m) =>
              m.id === messageId
                ? { ...m, deleted: true, text: null, deletedAt, reactions: [], replyTo: null, edited: false }
                : m,
            ),
          },
          conversations: s.conversations.map((c) =>
            c.id === conversationId && c.lastMessage?.id === messageId
              ? { ...c, lastMessage: { ...c.lastMessage, deleted: true, text: null } }
              : c,
          ),
        }));
      },

      onReactionUpdated: ({ conversationId, messageId, reactions }) => {
        set((s) => ({
          messagesByConversation: {
            ...s.messagesByConversation,
            [conversationId]: (s.messagesByConversation[conversationId] ?? []).map((m) =>
              m.id === messageId ? { ...m, reactions } : m,
            ),
          },
        }));
      },

      onReadReceipt: ({ conversationId, actorUserId, readUpToSeq }) => {
        const myId = get().currentUserId;
        set((s) => ({
          conversations: s.conversations.map((c) => {
            if (c.id !== conversationId) return c;
            const isMe = actorUserId === myId;
            return {
              ...c,
              unreadCount: isMe ? 0 : c.unreadCount,
              myState: isMe
                ? {
                    ...c.myState,
                    readUpToSeq: Math.max(c.myState.readUpToSeq, readUpToSeq),
                    deliveredUpToSeq: Math.max(c.myState.deliveredUpToSeq, readUpToSeq),
                  }
                : c.myState,
              participants: c.participants.map((p) =>
                p.userId === actorUserId
                  ? {
                      ...p,
                      readUpToSeq: Math.max(p.readUpToSeq, readUpToSeq),
                      deliveredUpToSeq: Math.max(p.deliveredUpToSeq, readUpToSeq),
                    }
                  : p,
              ),
            };
          }),
        }));
      },

      onDeliveryReceipt: ({ conversationId, actorUserId, deliveredUpToSeq }) => {
        set((s) => ({
          conversations: s.conversations.map((c) =>
            c.id !== conversationId
              ? c
              : {
                  ...c,
                  participants: c.participants.map((p) =>
                    p.userId === actorUserId
                      ? { ...p, deliveredUpToSeq: Math.max(p.deliveredUpToSeq, deliveredUpToSeq) }
                      : p,
                  ),
                },
          ),
        }));
      },

      onTyping: ({ conversationId, actorUserId, isTyping, expiresAt }) => {
        if (actorUserId === get().currentUserId) return;
        const prevTimer = typingExpiryTimers.get(conversationId);
        if (prevTimer) clearTimeout(prevTimer);

        set((s) => ({
          typingByConversation: { ...s.typingByConversation, [conversationId]: isTyping },
        }));

        if (isTyping) {
          const delay = expiresAt
            ? Math.max(1000, new Date(expiresAt).getTime() - Date.now())
            : 5000;
          const timer = setTimeout(() => {
            set((s) => ({
              typingByConversation: { ...s.typingByConversation, [conversationId]: false },
            }));
          }, delay);
          typingExpiryTimers.set(conversationId, timer);
        }
      },

      onPresence: ({ conversationId, actorUserId, isOnline, lastSeenAt }) => {
        set((s) => ({
          conversations: s.conversations.map((c) =>
            c.id !== conversationId
              ? c
              : {
                  ...c,
                  participants: c.participants.map((p) =>
                    p.userId === actorUserId ? { ...p, isOnline, lastSeenAt } : p,
                  ),
                },
          ),
        }));
      },

      onConversationUpdated: ({ conversationId, changes }) => {
        if (changes.blockStateChanged || changes.groupCreated) {
          void get().ensureConversationLoaded(conversationId);
          return;
        }
        set((s) => ({
          conversations: s.conversations
            .map((c) => {
              if (c.id !== conversationId) return c;
              const nextSettings = changes.groupSettings ?? c.groupSettings;
              const nextRole = c.myState.role;
              const nextCanSend =
                c.type === 'GROUP' && nextSettings?.sendMode === 'ADMINS_ONLY'
                  ? nextRole === 'OWNER' || nextRole === 'ADMIN'
                  : c.canSend;
              const nextReason =
                c.type === 'GROUP' && nextSettings?.sendMode === 'ADMINS_ONLY' && !nextCanSend
                  ? 'ADMINS_ONLY'
                  : c.type === 'GROUP' && nextSettings?.sendMode === 'EVERYONE' && c.sendDisabledReason === 'ADMINS_ONLY'
                    ? null
                    : c.sendDisabledReason;

              return {
                ...c,
                ...(changes.title !== undefined ? { title: changes.title } : {}),
                ...(changes.avatar !== undefined ? { avatar: changes.avatar } : {}),
                ...(changes.description !== undefined ? { description: changes.description } : {}),
                ...(changes.groupSettings !== undefined ? { groupSettings: changes.groupSettings } : {}),
                ...(changes.inviteCode !== undefined ? { inviteCode: changes.inviteCode } : {}),
                canSend: nextCanSend,
                sendDisabledReason: nextReason,
                myState: {
                  ...c.myState,
                  ...(changes.muted !== undefined ? { muted: changes.muted } : {}),
                  ...(changes.archived !== undefined ? { archived: changes.archived } : {}),
                  ...(changes.clearedAtSeq !== undefined ? { clearedAtSeq: changes.clearedAtSeq } : {}),
                },
              };
            })
            .filter((c) => !(c.id === conversationId && changes.clearedAtSeq !== undefined && c.lastSeq <= changes.clearedAtSeq)),
        }));
      },

      onParticipantJoined: ({ conversationId, participants, memberCount }) => {
        const exists = get().conversations.some((c) => c.id === conversationId);
        if (!exists) {
          void get().ensureConversationLoaded(conversationId);
          return;
        }
        set((s) => ({
          conversations: s.conversations.map((c) => {
            if (c.id !== conversationId) return c;
            const existingIds = new Set(c.participants.map((p) => p.userId));
            const merged = [...c.participants, ...participants.filter((p) => !existingIds.has(p.userId))];
            return { ...c, participants: merged, memberCount };
          }),
        }));
      },

      onParticipantLeft: ({ conversationId, targetUserId, memberCount }) => {
        const myId = get().currentUserId;
        if (myId && targetUserId === myId) {
          set((s) => {
            const nextMsgs = { ...s.messagesByConversation };
            delete nextMsgs[conversationId];
            return {
              conversations: s.conversations.filter((c) => c.id !== conversationId),
              messagesByConversation: nextMsgs,
            };
          });
          return;
        }
        set((s) => ({
          conversations: s.conversations.map((c) =>
            c.id !== conversationId
              ? c
              : {
                  ...c,
                  memberCount,
                  participants: c.participants.filter((p) => p.userId !== targetUserId),
                },
          ),
        }));
      },

      onParticipantRoleChanged: ({ conversationId, targetUserId, role }) => {
        const myId = get().currentUserId;
        set((s) => ({
          conversations: s.conversations.map((c) => {
            if (c.id !== conversationId) return c;
            const isMe = myId === targetUserId;
            const nextMyRole = isMe ? role : c.myState.role;
            const sendMode = c.groupSettings?.sendMode;
            const nextCanSend =
              c.type === 'GROUP' && sendMode === 'ADMINS_ONLY'
                ? nextMyRole === 'OWNER' || nextMyRole === 'ADMIN'
                : c.canSend;
            const nextReason =
              c.type === 'GROUP' && sendMode === 'ADMINS_ONLY'
                ? nextCanSend
                  ? null
                  : 'ADMINS_ONLY'
                : c.sendDisabledReason;

            return {
              ...c,
              canSend: nextCanSend,
              sendDisabledReason: nextReason,
              myState: isMe ? { ...c.myState, role } : c.myState,
              participants: c.participants.map((p) => (p.userId === targetUserId ? { ...p, role } : p)),
            };
          }),
        }));
      },

      onSessionRevoked: () => {
        get().reset();
      },
    });
  },

  disconnectSession: () => {
    dmSocketClient.disconnect();
  },

  reset: () => {
    dmSocketClient.disconnect();
    activeTokenGetter = null;
    for (const t of typingExpiryTimers.values()) clearTimeout(t);
    typingExpiryTimers.clear();
    void AsyncStorage.removeItem(DRAFTS_STORAGE_KEY).catch(() => undefined);
    void AsyncStorage.removeItem(UID_STORAGE_KEY).catch(() => undefined);
    set({
      currentUserId: null,
      conversations: [],
      suggestedUsers: [],
      loadingSuggestions: false,
      messagesByConversation: {},
      hasMoreBeforeByConv: {},
      hasMoreAfterByConv: {},
      loadingMessagesByConv: {},
      typingByConversation: {},
      draftsByConversation: {},
      inboxCounts: INITIAL_COUNTS,
      nextInboxCursor: null,
      hasMoreInbox: false,
      lastServerTime: null,
      loadingInbox: false,
      activeFilter: 'all',
      activeRoomId: null,
    });
  },

  loadInbox: async (filter) => {
    const getToken = activeTokenGetter;
    if (!getToken) return;
    const targetFilter = filter ?? get().activeFilter;
    if (get().loadingInbox && get().activeFilter === targetFilter) return;
    set({ loadingInbox: true, activeFilter: targetFilter });
    try {
      const res = await MessagesApi.listConversations(getToken, {
        filter: targetFilter,
        limit: 20,
      });
      set({
        conversations: sortConversations(res.conversations),
        nextInboxCursor: res.nextCursor,
        hasMoreInbox: res.hasMore,
        inboxCounts: res.counts,
        lastServerTime: res.serverTime,
        loadingInbox: false,
      });
    } catch {
      set({ loadingInbox: false });
    }
  },

  loadSuggestions: async () => {
    const getToken = activeTokenGetter;
    if (!getToken || get().loadingSuggestions) return;
    set({ loadingSuggestions: true });
    try {
      const { users } = await MessagesApi.getSuggestions(getToken, 20);
      set({ suggestedUsers: users, loadingSuggestions: false });
    } catch {
      set({ loadingSuggestions: false });
    }
  },

  loadMoreInbox: async () => {
    const getToken = activeTokenGetter;
    const { hasMoreInbox, nextInboxCursor, loadingInbox, activeFilter } = get();
    if (!getToken || !hasMoreInbox || !nextInboxCursor || loadingInbox) return;
    set({ loadingInbox: true });
    try {
      const res = await MessagesApi.listConversations(getToken, {
        filter: activeFilter,
        cursor: nextInboxCursor,
        limit: 20,
      });
      set((s) => {
        const merged = new Map<string, DmConversationDTO>();
        for (const c of s.conversations) merged.set(c.id, c);
        for (const c of res.conversations) merged.set(c.id, c);
        return {
          conversations: sortConversations(Array.from(merged.values())),
          nextInboxCursor: res.nextCursor,
          hasMoreInbox: res.hasMore,
          inboxCounts: res.counts,
          lastServerTime: res.serverTime,
          loadingInbox: false,
        };
      });
    } catch {
      set({ loadingInbox: false });
    }
  },

  syncInboxAfterReconnect: async () => {
    const getToken = activeTokenGetter;
    const { lastServerTime } = get();
    if (!getToken || !lastServerTime) return;
    try {
      const res = await MessagesApi.listConversations(getToken, {
        updatedAfter: lastServerTime,
        limit: 50,
      });
      if (res.hasMore) {
        await get().loadInbox(get().activeFilter);
        return;
      }
      set((s) => {
        const merged = new Map<string, DmConversationDTO>();
        for (const c of s.conversations) merged.set(c.id, c);
        for (const c of res.conversations) {
          if (c.lastSeq <= c.myState.clearedAtSeq) {
            merged.delete(c.id);
          } else {
            merged.set(c.id, c);
          }
        }
        return {
          conversations: sortConversations(Array.from(merged.values())),
          inboxCounts: res.counts,
          lastServerTime: res.serverTime,
        };
      });
    } catch {
      // non-fatal
    }
  },

  refreshInboxPresence: async () => {
    const getToken = activeTokenGetter;
    const myId = get().currentUserId;
    if (!getToken) return;
    const peerIds = get()
      .conversations.map((c) => getPeerParticipant(c, myId).userId)
      .filter((id): id is string => Boolean(id));
    if (peerIds.length === 0) return;

    try {
      const { presence } = await MessagesApi.batchPresence(getToken, peerIds.slice(0, 50));
      set((s) => ({
        conversations: s.conversations.map((c) => ({
          ...c,
          participants: c.participants.map((p) =>
            p.userId && presence[p.userId]
              ? {
                  ...p,
                  isOnline: presence[p.userId].isOnline,
                  lastSeenAt: presence[p.userId].lastSeenAt,
                }
              : p,
          ),
        })),
      }));
    } catch {
      // non-fatal
    }
  },

  openOrCreateConversation: async (targetUserId: string) => {
    const existing = get().conversations.find(
      (c) => c.type === 'DIRECT' && c.participants.some((p) => p.userId === targetUserId),
    );
    if (existing) {
      return existing.id;
    }

    const getToken = requireGetter();
    const { conversation } = await MessagesApi.createOrGetConversation(getToken, targetUserId);
    set((s) => {
      const filtered = s.conversations.filter((c) => c.id !== conversation.id);
      return { conversations: sortConversations([conversation, ...filtered]) };
    });
    return conversation.id;
  },

  ensureConversationLoaded: async (conversationId: string) => {
    const getToken = activeTokenGetter;
    if (!getToken) return null;
    try {
      const { conversation } = await MessagesApi.getConversation(getToken, conversationId);
      set((s) => {
        const filtered = s.conversations.filter((c) => c.id !== conversation.id);
        return { conversations: sortConversations([conversation, ...filtered]) };
      });
      return conversation;
    } catch {
      return null;
    }
  },

  enterRoom: async (conversationId: string) => {
    const getToken = activeTokenGetter;
    set({ activeRoomId: conversationId });
    if (!getToken) return;

    const existingConv = get().conversations.find((c) => c.id === conversationId);
    const hasCachedMsgs = (get().messagesByConversation[conversationId]?.length ?? 0) > 0;

    // Fast path: brand-new conversation with 0 messages already in store -> skip GET /messages
    if (existingConv && existingConv.lastSeq === 0 && !hasCachedMsgs) {
      void dmSocketClient.joinConversation(conversationId, 0);
      return;
    }

    if (!hasCachedMsgs) {
      set((s) => ({
        loadingMessagesByConv: { ...s.loadingMessagesByConv, [conversationId]: true },
      }));
    }

    try {
      const [, res] = await Promise.all([
        existingConv ? Promise.resolve(existingConv) : get().ensureConversationLoaded(conversationId),
        MessagesApi.listMessages(getToken, conversationId, { limit: 30 }),
      ]);
      const msgs: ClientDmMessage[] = res.messages.map((m) => ({ ...m, status: 'sent' }));

      set((s) => ({
        messagesByConversation: {
          ...s.messagesByConversation,
          [conversationId]: mergeMessages(s.messagesByConversation[conversationId] ?? [], msgs),
        },
        hasMoreBeforeByConv: { ...s.hasMoreBeforeByConv, [conversationId]: res.hasMoreBefore },
        hasMoreAfterByConv: { ...s.hasMoreAfterByConv, [conversationId]: res.hasMoreAfter },
        loadingMessagesByConv: { ...s.loadingMessagesByConv, [conversationId]: false },
        conversations: s.conversations.map((c) =>
          c.id !== conversationId
            ? c
            : {
                ...c,
                lastSeq: res.lastSeq,
                participants: c.participants.map((p) => {
                  const wm = res.watermarks.find((w) => w.userId === p.userId);
                  return wm
                    ? { ...p, deliveredUpToSeq: wm.deliveredUpToSeq, readUpToSeq: wm.readUpToSeq }
                    : p;
                }),
              },
        ),
      }));

      void dmSocketClient.joinConversation(conversationId, res.lastSeq);
      if (res.lastSeq > 0) {
        void get().markRead(conversationId, res.lastSeq);
      }
    } catch {
      set((s) => ({
        loadingMessagesByConv: { ...s.loadingMessagesByConv, [conversationId]: false },
      }));
    }
  },

  leaveRoom: (conversationId: string) => {
    dmSocketClient.leaveConversation(conversationId);
    if (get().activeRoomId === conversationId) {
      set({ activeRoomId: null });
    }
  },

  loadOlderMessages: async (conversationId: string) => {
    const getToken = activeTokenGetter;
    const { hasMoreBeforeByConv, loadingMessagesByConv, messagesByConversation } = get();
    if (!getToken || !hasMoreBeforeByConv[conversationId] || loadingMessagesByConv[conversationId]) {
      return;
    }
    const existing = messagesByConversation[conversationId] ?? [];
    const oldestSeq = existing.find((m) => m.seq > 0)?.seq;
    if (!oldestSeq) return;

    set((s) => ({
      loadingMessagesByConv: { ...s.loadingMessagesByConv, [conversationId]: true },
    }));
    try {
      const res = await MessagesApi.listMessages(getToken, conversationId, {
        before: oldestSeq,
        limit: 30,
      });
      set((s) => ({
        messagesByConversation: {
          ...s.messagesByConversation,
          [conversationId]: mergeMessages(
            res.messages.map((m) => ({ ...m, status: 'sent' })),
            s.messagesByConversation[conversationId] ?? [],
          ),
        },
        hasMoreBeforeByConv: { ...s.hasMoreBeforeByConv, [conversationId]: res.hasMoreBefore },
        loadingMessagesByConv: { ...s.loadingMessagesByConv, [conversationId]: false },
      }));
    } catch {
      set((s) => ({
        loadingMessagesByConv: { ...s.loadingMessagesByConv, [conversationId]: false },
      }));
    }
  },

  loadMessagesAround: async (conversationId: string, messageId: string) => {
    const getToken = activeTokenGetter;
    if (!getToken) return false;
    try {
      const res = await MessagesApi.getMessagesAround(getToken, conversationId, messageId, 15);
      set((s) => ({
        messagesByConversation: {
          ...s.messagesByConversation,
          [conversationId]: mergeMessages(
            s.messagesByConversation[conversationId] ?? [],
            res.messages.map((m) => ({ ...m, status: 'sent' })),
          ),
        },
        hasMoreBeforeByConv: { ...s.hasMoreBeforeByConv, [conversationId]: res.hasMoreBefore },
        hasMoreAfterByConv: { ...s.hasMoreAfterByConv, [conversationId]: res.hasMoreAfter },
      }));
      return true;
    } catch {
      return false;
    }
  },

  setDraft: (conversationId: string, text: string) => {
    set((s) => {
      if ((s.draftsByConversation[conversationId] ?? '') === text) return s;
      const next = { ...s.draftsByConversation };
      if (!text) delete next[conversationId];
      else next[conversationId] = text;
      void AsyncStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(next)).catch(() => undefined);
      return { draftsByConversation: next };
    });
  },

  sendMessage: async (conversationId, text, replyTo) => {
    const getToken = requireGetter();
    const trimmed = text.replace(/\u0000/g, '').trim();
    if (!trimmed) return;

    const clientMessageId = generateUuidV4();
    const myId = get().currentUserId;
    const nowIso = new Date().toISOString();

    const optimistic: ClientDmMessage = {
      id: clientMessageId,
      conversationId,
      clientMessageId,
      seq: 0,
      kind: 'TEXT',
      senderId: myId,
      text: trimmed,
      deleted: false,
      edited: false,
      editedAt: null,
      deletedAt: null,
      replyTo: replyTo ?? null,
      reactions: [],
      createdAt: nowIso,
      status: 'sending',
    };

    set((s) => ({
      messagesByConversation: {
        ...s.messagesByConversation,
        [conversationId]: mergeMessages(s.messagesByConversation[conversationId] ?? [], [optimistic]),
      },
    }));

    try {
      const { message } = await MessagesApi.sendMessage(getToken, conversationId, {
        clientMessageId,
        text: trimmed,
        replyToMessageId: replyTo?.id,
      });

      const confirmed: ClientDmMessage = { ...message, status: 'sent' };
      set((s) => ({
        messagesByConversation: {
          ...s.messagesByConversation,
          [conversationId]: mergeMessages(s.messagesByConversation[conversationId] ?? [], [confirmed]),
        },
        conversations: sortConversations(
          s.conversations.map((c) =>
            c.id !== conversationId
              ? c
              : {
                  ...c,
                  lastSeq: Math.max(c.lastSeq, message.seq),
                  lastMessageAt: message.createdAt,
                  lastMessage: {
                    id: message.id,
                    seq: message.seq,
                    kind: message.kind,
                    senderId: message.senderId,
                    text: message.text,
                    deleted: message.deleted,
                    edited: message.edited,
                    createdAt: message.createdAt,
                  },
                },
          ),
        ),
      }));
    } catch (err) {
      set((s) => ({
        messagesByConversation: {
          ...s.messagesByConversation,
          [conversationId]: (s.messagesByConversation[conversationId] ?? []).map((m) =>
            m.clientMessageId === clientMessageId ? { ...m, status: 'failed' } : m,
          ),
        },
      }));
      throw err;
    }
  },

  retryMessage: async (conversationId, clientMessageId) => {
    const getToken = requireGetter();
    const failed = (get().messagesByConversation[conversationId] ?? []).find(
      (m) => m.clientMessageId === clientMessageId,
    );
    if (!failed || !failed.text) return;

    set((s) => ({
      messagesByConversation: {
        ...s.messagesByConversation,
        [conversationId]: (s.messagesByConversation[conversationId] ?? []).map((m) =>
          m.clientMessageId === clientMessageId ? { ...m, status: 'sending' } : m,
        ),
      },
    }));

    try {
      const { message } = await MessagesApi.sendMessage(getToken, conversationId, {
        clientMessageId: failed.clientMessageId,
        text: failed.text,
        replyToMessageId: failed.replyTo?.id,
      });
      set((s) => ({
        messagesByConversation: {
          ...s.messagesByConversation,
          [conversationId]: mergeMessages(s.messagesByConversation[conversationId] ?? [], [
            { ...message, status: 'sent' },
          ]),
        },
      }));
    } catch (err) {
      set((s) => ({
        messagesByConversation: {
          ...s.messagesByConversation,
          [conversationId]: (s.messagesByConversation[conversationId] ?? []).map((m) =>
            m.clientMessageId === clientMessageId ? { ...m, status: 'failed' } : m,
          ),
        },
      }));
      throw err;
    }
  },

  editMessage: async (conversationId, messageId, text) => {
    const getToken = requireGetter();
    const { message } = await MessagesApi.editMessage(getToken, messageId, text);
    set((s) => ({
      messagesByConversation: {
        ...s.messagesByConversation,
        [conversationId]: (s.messagesByConversation[conversationId] ?? []).map((m) =>
          m.id === messageId ? { ...m, ...message, status: m.status } : m,
        ),
      },
      conversations: s.conversations.map((c) =>
        c.id === conversationId && c.lastMessage?.id === messageId
          ? { ...c, lastMessage: { ...c.lastMessage, text: message.text, edited: true } }
          : c,
      ),
    }));
  },

  deleteMessage: async (conversationId, messageId) => {
    const getToken = requireGetter();
    const { message } = await MessagesApi.deleteMessage(getToken, messageId);
    set((s) => ({
      messagesByConversation: {
        ...s.messagesByConversation,
        [conversationId]: (s.messagesByConversation[conversationId] ?? []).map((m) =>
          m.id === messageId ? { ...m, ...message, status: m.status } : m,
        ),
      },
      conversations: s.conversations.map((c) =>
        c.id === conversationId && c.lastMessage?.id === messageId
          ? { ...c, lastMessage: { ...c.lastMessage, deleted: true, text: null } }
          : c,
      ),
    }));
  },

  toggleReaction: async (conversationId, messageId, emoji) => {
    const getToken = requireGetter();
    const { reactions } = await MessagesApi.toggleReaction(getToken, messageId, emoji);
    set((s) => ({
      messagesByConversation: {
        ...s.messagesByConversation,
        [conversationId]: (s.messagesByConversation[conversationId] ?? []).map((m) =>
          m.id === messageId ? { ...m, reactions } : m,
        ),
      },
    }));
  },

  markRead: async (conversationId, seq) => {
    const getToken = activeTokenGetter;
    if (!getToken) return;
    const conv = get().conversations.find((c) => c.id === conversationId);
    const targetSeq = seq ?? conv?.lastSeq ?? 0;
    if (targetSeq <= 0) return;

    set((s) => ({
      conversations: s.conversations.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              unreadCount: 0,
              myState: {
                ...c.myState,
                readUpToSeq: Math.max(c.myState.readUpToSeq, targetSeq),
                deliveredUpToSeq: Math.max(c.myState.deliveredUpToSeq, targetSeq),
              },
            }
          : c,
      ),
    }));

    if (dmSocketClient.isConnected()) {
      dmSocketClient.emitRead(conversationId, targetSeq);
    } else {
      await MessagesApi.markRead(getToken, conversationId, targetSeq).catch(() => undefined);
    }
  },

  toggleMute: async (conversationId) => {
    const getToken = requireGetter();
    const conv = get().conversations.find((c) => c.id === conversationId);
    if (!conv) return;
    const nextMuted = !conv.myState.muted;
    const res = await MessagesApi.updatePreferences(getToken, conversationId, { muted: nextMuted });
    set((s) => ({
      conversations: s.conversations.map((c) =>
        c.id === conversationId
          ? { ...c, myState: { ...c.myState, muted: res.muted, archived: res.archived } }
          : c,
      ),
    }));
  },

  toggleArchive: async (conversationId) => {
    const getToken = requireGetter();
    const conv = get().conversations.find((c) => c.id === conversationId);
    if (!conv) return;
    const nextArchived = !conv.myState.archived;
    const res = await MessagesApi.updatePreferences(getToken, conversationId, { archived: nextArchived });
    set((s) => ({
      conversations: s.conversations.map((c) =>
        c.id === conversationId
          ? { ...c, myState: { ...c.myState, muted: res.muted, archived: res.archived } }
          : c,
      ),
    }));
    void get().loadInbox(get().activeFilter);
  },

  deleteConversation: async (conversationId) => {
    const getToken = requireGetter();
    await MessagesApi.deleteConversationForMe(getToken, conversationId);
    set((s) => {
      const nextMsgs = { ...s.messagesByConversation };
      delete nextMsgs[conversationId];
      return {
        conversations: s.conversations.filter((c) => c.id !== conversationId),
        messagesByConversation: nextMsgs,
      };
    });
  },

  toggleBlock: async (conversationId) => {
    const getToken = requireGetter();
    const conv = get().conversations.find((c) => c.id === conversationId);
    if (!conv) return false;
    const peer = getPeerParticipant(conv, get().currentUserId);
    if (!peer.userId) return false;

    const token = await getClerkBearerToken(getToken);
    if (!token) throw new DmApiError(401, 'UNAUTHORIZED', 'Not authenticated');

    const willBlock = !conv.blockStatus.blockedByMe;
    if (willBlock) {
      await BlockService.blockUser(peer.userId, token);
    } else {
      await BlockService.unblockUser(peer.userId, token);
    }

    await get().ensureConversationLoaded(conversationId);
    return willBlock;
  },

  reportConversation: async (conversationId, reason, alsoBlock, targetMessageId) => {
    const getToken = requireGetter();
    const myId = get().currentUserId;
    const conv = get().conversations.find((c) => c.id === conversationId);
    const msgs = get().messagesByConversation[conversationId] ?? [];

    // Prefer DM message report endpoint (captures 11-message DmReportEvidence + server-side alsoBlock)
    const msgToReport =
      targetMessageId ??
      [...msgs].reverse().find((m) => m.senderId && m.senderId !== myId && m.seq > 0)?.id ??
      (conv?.lastMessage && conv.lastMessage.senderId && conv.lastMessage.senderId !== myId
        ? conv.lastMessage.id
        : undefined);

    if (msgToReport) {
      await MessagesApi.reportMessage(getToken, msgToReport, { reason, alsoBlock });
      if (alsoBlock) {
        await get().ensureConversationLoaded(conversationId);
      }
      return;
    }

    // Fallback when conversation has no peer messages yet: use Clerk-authenticated ReportService.reportUser
    if (!conv) return;
    const peer = getPeerParticipant(conv, myId);
    if (!peer.userId) return;
    const token = await getClerkBearerToken(getToken);
    await ReportService.reportUser(peer.userId, reason, undefined, token);
    if (alsoBlock && token) {
      await BlockService.blockUser(peer.userId, token);
      await get().ensureConversationLoaded(conversationId);
    }
  },

  createGroupConversation: async (title, memberIds, description) => {
    const getToken = requireGetter();
    const { conversation } = await MessagesApi.createGroup(getToken, {
      title,
      memberIds,
      ...(description ? { description } : {}),
    });
    set((s) => ({
      conversations: sortConversations(upsertConversation(s.conversations, conversation)),
    }));
    return conversation.id;
  },

  updateGroupSettings: async (conversationId, updates) => {
    const getToken = requireGetter();
    const { conversation } = await MessagesApi.updateGroup(getToken, conversationId, updates);
    set((s) => ({
      conversations: sortConversations(upsertConversation(s.conversations, conversation)),
    }));
    return conversation;
  },

  uploadGroupAvatar: async (conversationId, file) => {
    const getToken = requireGetter();
    const { conversation } = await MessagesApi.uploadGroupAvatar(getToken, conversationId, file);
    set((s) => ({
      conversations: sortConversations(upsertConversation(s.conversations, conversation)),
    }));
    return conversation;
  },

  addGroupParticipants: async (conversationId, userIds) => {
    const getToken = requireGetter();
    const { addedUserIds, conversation } = await MessagesApi.addGroupParticipants(
      getToken,
      conversationId,
      userIds,
    );
    set((s) => ({
      conversations: sortConversations(upsertConversation(s.conversations, conversation)),
    }));
    return addedUserIds;
  },

  removeOrLeaveGroup: async (conversationId, userId) => {
    const getToken = requireGetter();
    const res = await MessagesApi.removeOrLeaveGroup(getToken, conversationId, userId);
    if (res.isLeave) {
      set((s) => {
        const nextMsgs = { ...s.messagesByConversation };
        delete nextMsgs[conversationId];
        return {
          conversations: s.conversations.filter((c) => c.id !== conversationId),
          messagesByConversation: nextMsgs,
        };
      });
    } else {
      await get().ensureConversationLoaded(conversationId);
    }
    return { isLeave: res.isLeave };
  },

  updateGroupRole: async (conversationId, userId, role) => {
    const getToken = requireGetter();
    await MessagesApi.updateGroupRole(getToken, conversationId, userId, role);
    await get().ensureConversationLoaded(conversationId);
  },

  generateGroupInviteLink: async (conversationId, regenerate = false) => {
    const getToken = requireGetter();
    const res = await MessagesApi.generateGroupInviteLink(getToken, conversationId, regenerate);
    set((s) => ({
      conversations: s.conversations.map((c) =>
        c.id !== conversationId
          ? c
          : {
              ...c,
              inviteCode: res.inviteCode,
              groupSettings: c.groupSettings
                ? { ...c.groupSettings, inviteEnabled: res.inviteEnabled }
                : undefined,
            },
      ),
    }));
    return res;
  },

  disableGroupInviteLink: async (conversationId) => {
    const getToken = requireGetter();
    await MessagesApi.disableGroupInviteLink(getToken, conversationId);
    set((s) => ({
      conversations: s.conversations.map((c) =>
        c.id !== conversationId
          ? c
          : {
              ...c,
              groupSettings: c.groupSettings ? { ...c.groupSettings, inviteEnabled: false } : undefined,
            },
      ),
    }));
  },

  joinGroupByInvite: async (inviteCode) => {
    const getToken = requireGetter();
    const { conversation } = await MessagesApi.joinGroupByInvite(getToken, inviteCode);
    set((s) => ({
      conversations: sortConversations(upsertConversation(s.conversations, conversation)),
    }));
    return conversation.id;
  },
}));
