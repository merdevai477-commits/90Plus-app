/**
 * Dedicated Socket.IO client for the `/dm` namespace.
 * - Uses websocket-only transport (no sticky sessions required).
 * - Supplies a fresh Clerk JWT via `auth` callback on EVERY connect/reconnect.
 * - Runs a 25s presence heartbeat while connected and app is foregrounded.
 */

import { AppState, type AppStateStatus } from 'react-native';
import { io, type Socket } from 'socket.io-client';
import { getWsUrl } from '../config/api.config';
import { getClerkBearerToken, type GetTokenFn } from '../utils/clerkAuthToken';
import type {
  DmGroupSettingsDTO,
  DmMessageDTO,
  DmParticipantDTO,
  DmParticipantRole,
  DmPresenceDTO,
  DmReactionDTO,
} from './messagesApi';

export interface DmSocketHandlers {
  onConnect?: () => void;
  onMessageNew?: (payload: {
    conversationId: string;
    message: DmMessageDTO;
    unarchivedForUserIds: string[];
  }) => void;
  onMessageEdited?: (payload: {
    conversationId: string;
    messageId: string;
    seq: number;
    text: string;
    editedAt: string;
    actorUserId: string;
  }) => void;
  onMessageDeleted?: (payload: {
    conversationId: string;
    messageId: string;
    seq: number;
    deletedAt: string;
    actorUserId: string;
  }) => void;
  onReactionUpdated?: (payload: {
    conversationId: string;
    messageId: string;
    seq: number;
    reactions: DmReactionDTO[];
    actorUserId: string;
  }) => void;
  onReadReceipt?: (payload: {
    conversationId: string;
    actorUserId: string;
    readUpToSeq: number;
    readAt: string;
  }) => void;
  onDeliveryReceipt?: (payload: {
    conversationId: string;
    actorUserId: string;
    deliveredUpToSeq: number;
    deliveredAt: string;
  }) => void;
  onTyping?: (payload: {
    conversationId: string;
    actorUserId: string;
    isTyping: boolean;
    expiresAt?: string;
  }) => void;
  onPresence?: (payload: {
    conversationId: string;
    actorUserId: string;
    isOnline: boolean;
    lastSeenAt: string | null;
  }) => void;
  onConversationUpdated?: (payload: {
    conversationId: string;
    actorUserId: string;
    changes: {
      muted?: boolean;
      archived?: boolean;
      clearedAtSeq?: number;
      blockStateChanged?: boolean;
      title?: string | null;
      avatar?: string | null;
      description?: string | null;
      groupSettings?: DmGroupSettingsDTO;
      inviteCode?: string | null;
      groupCreated?: boolean;
    };
  }) => void;
  onParticipantJoined?: (payload: {
    conversationId: string;
    actorUserId: string;
    participants: DmParticipantDTO[];
    memberCount: number;
  }) => void;
  onParticipantLeft?: (payload: {
    conversationId: string;
    actorUserId: string;
    targetUserId: string;
    memberCount: number;
  }) => void;
  onParticipantRoleChanged?: (payload: {
    conversationId: string;
    actorUserId: string;
    targetUserId: string;
    role: DmParticipantRole;
  }) => void;
  onSessionRevoked?: (payload: { reason: string }) => void;
}

class DmSocketClient {
  private socket: Socket | null = null;
  private getToken: GetTokenFn | null = null;
  private handlers: DmSocketHandlers = {};
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private appStateSub: { remove: () => void } | null = null;
  private activeConversationId: string | null = null;

  connect(getToken: GetTokenFn, handlers: DmSocketHandlers): void {
    this.getToken = getToken;
    this.handlers = handlers;

    if (this.socket) {
      if (!this.socket.connected) {
        this.socket.connect();
      }
      return;
    }

    const baseWs = getWsUrl().replace(/\/+$/, '');
    this.socket = io(`${baseWs}/dm`, {
      transports: ['websocket'],
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 15000,
      timeout: 20000,
      auth: (cb) => {
        const getter = this.getToken;
        if (!getter) {
          cb({ token: '' });
          return;
        }
        getClerkBearerToken(getter, { retries: 4, baseDelayMs: 200 })
          .then((token) => cb({ token: token ?? '' }))
          .catch(() => cb({ token: '' }));
      },
    });

    this.socket.on('connect', () => {
      this.startHeartbeat();
      this.handlers.onConnect?.();
    });

    this.socket.on('disconnect', () => {
      this.stopHeartbeat();
    });

    this.socket.on('dm:message:new', (p) => this.handlers.onMessageNew?.(p));
    this.socket.on('dm:message:edited', (p) => this.handlers.onMessageEdited?.(p));
    this.socket.on('dm:message:deleted', (p) => this.handlers.onMessageDeleted?.(p));
    this.socket.on('dm:reaction:updated', (p) => this.handlers.onReactionUpdated?.(p));
    this.socket.on('dm:read_receipt', (p) => this.handlers.onReadReceipt?.(p));
    this.socket.on('dm:delivery_receipt', (p) => this.handlers.onDeliveryReceipt?.(p));
    this.socket.on('dm:typing', (p) => this.handlers.onTyping?.(p));
    this.socket.on('dm:presence', (p) => this.handlers.onPresence?.(p));
    this.socket.on('dm:conversation:updated', (p) => this.handlers.onConversationUpdated?.(p));
    this.socket.on('dm:participant:joined', (p) => this.handlers.onParticipantJoined?.(p));
    this.socket.on('dm:participant:left', (p) => this.handlers.onParticipantLeft?.(p));
    this.socket.on('dm:participant:role_changed', (p) => this.handlers.onParticipantRoleChanged?.(p));
    this.socket.on('dm:session:revoked', (p) => {
      this.handlers.onSessionRevoked?.(p);
      this.disconnect();
    });

    this.appStateSub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') {
        if (this.socket && !this.socket.connected) {
          this.socket.connect();
        }
        this.startHeartbeat();
      } else {
        this.stopHeartbeat();
      }
    });
  }

  disconnect(): void {
    this.stopHeartbeat();
    this.appStateSub?.remove();
    this.appStateSub = null;
    this.activeConversationId = null;
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
  }

  isConnected(): boolean {
    return Boolean(this.socket?.connected);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.socket?.connected) return;
      this.socket.emit('dm:presence:heartbeat', {
        ...(this.activeConversationId ? { activeConversationId: this.activeConversationId } : {}),
      });
    }, 25_000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  joinConversation(
    conversationId: string,
    afterSeq?: number,
  ): Promise<{
    ok: boolean;
    data?: {
      conversationId: string;
      lastSeq: number;
      presence: Record<string, DmPresenceDTO>;
      missedMessages?: DmMessageDTO[];
      hasMoreAfter?: boolean;
    };
  }> {
    this.activeConversationId = conversationId;
    return new Promise((resolve) => {
      if (!this.socket?.connected) {
        resolve({ ok: false });
        return;
      }
      this.socket.emit(
        'dm:conv:join',
        { conversationId, ...(afterSeq !== undefined ? { afterSeq } : {}) },
        (res: any) => resolve(res ?? { ok: false }),
      );
    });
  }

  leaveConversation(conversationId: string): void {
    if (this.activeConversationId === conversationId) {
      this.activeConversationId = null;
    }
    if (!this.socket?.connected) return;
    this.socket.emit('dm:conv:leave', { conversationId });
  }

  emitTypingStart(conversationId: string): void {
    if (!this.socket?.connected) return;
    this.socket.emit('dm:typing:start', { conversationId });
  }

  emitTypingStop(conversationId: string): void {
    if (!this.socket?.connected) return;
    this.socket.emit('dm:typing:stop', { conversationId });
  }

  emitRead(conversationId: string, seq: number): void {
    if (!this.socket?.connected) return;
    this.socket.emit('dm:read', { conversationId, seq });
  }

  emitDelivered(conversationId: string, seq: number): void {
    if (!this.socket?.connected) return;
    this.socket.emit('dm:delivered', { conversationId, seq });
  }
}

export const dmSocketClient = new DmSocketClient();
