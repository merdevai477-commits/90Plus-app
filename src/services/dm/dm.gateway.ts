import { verifyToken } from '@clerk/backend';
import type { Namespace, Server, Socket } from 'socket.io';
import { DM_CONFIG, dmConvRoom, dmUserRoom } from '../../config/dm.config';
import prisma from '../../lib/prisma';
import { ensureBackendUser } from '../../utils/ensureBackendUser';
import { logger } from '../../utils/logger';
import { setDmBlockListener } from '../block.service';
import { attachRedisAdapter } from '../match-chat/match-chat.adapter';
import { TokenRevocationService } from '../token-revocation.service';
import { dmIncr } from './dm.metrics';
import { isUserSuspendedNow } from './dm.policy';
import {
  getPresenceBatch,
  joinConversationPresence,
  leaveConversationPresence,
  onUserSocketConnect,
  onUserSocketDisconnect,
  refreshPresenceHeartbeat,
  setTypingState,
} from './dm.presence';
import { consumeIpConnectRateLimit, consumeTypingRateLimit } from './dm.rate-limit';
import {
  getActiveMembershipForSocket,
  getDirectConversationParticipantsByPair,
  listConversationMessages,
  updateWatermark,
} from './dm.repository';
import {
  DM_SOCKET_EVENTS,
  DmError,
  type DmErrorCode,
  type DmGroupSettingsDTO,
  type DmMessageDTO,
  type DmParticipantDTO,
  type DmReactionDTO,
  type DmSocketAck,
  type DmSocketUser,
} from './dm.types';
import {
  dmSocketHeartbeatSchema,
  dmSocketJoinSchema,
  dmSocketLeaveSchema,
  dmSocketSeqSchema,
  dmSocketTypingSchema,
} from './dm.validation';

type DmAuthedSocket = Socket & {
  data: {
    user?: DmSocketUser;
    activeConvId?: string | null;
    activePeerIds?: string[];
  };
};

function clientIp(socket: Socket): string {
  const forwarded = socket.handshake.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim().slice(0, 64);
  }
  return (socket.handshake.address || '0.0.0.0').slice(0, 64);
}

function handshakeToken(socket: Socket): string | null {
  const auth = socket.handshake.auth as { token?: unknown } | undefined;
  if (typeof auth?.token === 'string' && auth.token.length > 0) {
    return auth.token;
  }
  const header = socket.handshake.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    return header.slice(7);
  }
  return null;
}

async function verifyClerkSocketToken(token: string): Promise<string | null> {
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey || !token) return null;
  try {
    const payload = await verifyToken(token, { secretKey });
    return typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : null;
  } catch (err) {
    logger.debug('[dm] Clerk token verify failed', {
      message: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

async function loadDmSocketUser(
  clerkUserId: string,
): Promise<{ ok: true; user: DmSocketUser } | { ok: false; code: DmErrorCode }> {
  const select = {
    id: true,
    username: true,
    displayName: true,
    isDeleted: true,
    isBanned: true,
    isSuspended: true,
    suspendedUntil: true,
    ageTier: true,
  } as const;

  let row = await prisma.user.findUnique({ where: { clerkUserId }, select });
  if (!row) {
    await ensureBackendUser(clerkUserId);
    row = await prisma.user.findUnique({ where: { clerkUserId }, select });
  }

  if (!row || row.isDeleted) return { ok: false, code: 'ACCOUNT_DELETED' };
  if (row.isBanned) return { ok: false, code: 'ACCOUNT_BANNED' };
  if (isUserSuspendedNow(row)) return { ok: false, code: 'ACCOUNT_SUSPENDED' };
  if (row.ageTier === 'BLOCKED') return { ok: false, code: 'AGE_TIER_BLOCKED' };

  return {
    ok: true,
    user: {
      userId: row.id,
      clerkUserId,
      username: row.username,
      displayName: row.displayName,
      ageTier: row.ageTier,
    },
  };
}

async function authMiddleware(socket: Socket, next: (err?: Error) => void): Promise<void> {
  try {
    const ipOk = await consumeIpConnectRateLimit(clientIp(socket));
    if (!ipOk) {
      dmIncr('rateLimited');
      next(new Error('DM_RATE_LIMITED'));
      return;
    }

    const token = handshakeToken(socket);
    if (!token) {
      dmIncr('unauthorized');
      next(new Error('UNAUTHORIZED'));
      return;
    }

    if (TokenRevocationService.isTokenRevoked(token)) {
      dmIncr('unauthorized');
      next(new Error('TOKEN_REVOKED'));
      return;
    }

    const clerkUserId = await verifyClerkSocketToken(token);
    if (!clerkUserId) {
      dmIncr('unauthorized');
      next(new Error('UNAUTHORIZED'));
      return;
    }

    const loaded = await loadDmSocketUser(clerkUserId);
    if (!loaded.ok) {
      dmIncr('unauthorized');
      next(new Error(loaded.code));
      return;
    }

    (socket as DmAuthedSocket).data.user = loaded.user;
    (socket as DmAuthedSocket).data.activeConvId = null;
    (socket as DmAuthedSocket).data.activePeerIds = [];
    next();
  } catch (err) {
    logger.warn('[dm] socket auth middleware error', {
      message: err instanceof Error ? err.message : String(err),
    });
    next(new Error('UNAUTHORIZED'));
  }
}

function respondAck<T>(
  socket: Socket,
  ack: unknown,
  payload: DmSocketAck<T>,
): void {
  if (typeof ack === 'function') {
    (ack as (res: DmSocketAck<T>) => void)(payload);
    return;
  }
  if (!payload.ok) {
    socket.emit(DM_SOCKET_EVENTS.error, {
      code: payload.code,
      message: payload.message,
      ...(payload.retryAfterSec !== undefined ? { retryAfterSec: payload.retryAfterSec } : {}),
    });
  }
}

function failAck(socket: Socket, ack: unknown, err: unknown): void {
  if (err instanceof DmError) {
    respondAck(socket, ack, {
      ok: false,
      code: err.code,
      message: err.message,
      ...(err.retryAfterSec !== undefined ? { retryAfterSec: err.retryAfterSec } : {}),
    });
    return;
  }
  respondAck(socket, ack, {
    ok: false,
    code: 'INTERNAL_ERROR',
    message: 'Internal error',
  });
}

export class DmGateway {
  private static nsp: Namespace | null = null;

  static attach(io: Server): Namespace {
    if (this.nsp) return this.nsp;

    void attachRedisAdapter(io);

    this.nsp = io.of(DM_CONFIG.namespace);
    this.nsp.use((socket, next) => {
      void authMiddleware(socket, next);
    });

    this.nsp.on('connection', (socket) => {
      void this.onConnection(socket as DmAuthedSocket);
    });

    setDmBlockListener((blockerId, blockedId, isBlocked) =>
      this.notifyBlockChange(blockerId, blockedId, isBlocked),
    );

    logger.info('[dm] namespace attached', { namespace: DM_CONFIG.namespace });
    return this.nsp;
  }

  private static async onConnection(socket: DmAuthedSocket): Promise<void> {
    const user = socket.data.user;
    if (!user) {
      socket.disconnect(true);
      return;
    }

    await socket.join(dmUserRoom(user.userId));

    const connectInfo = await onUserSocketConnect(user.userId, socket.id);
    if (connectInfo.transitionedOnline && connectInfo.watchedConvIds.length > 0) {
      await Promise.allSettled(
        connectInfo.watchedConvIds.map(async (convId) => {
          const membership = await getActiveMembershipForSocket(user.userId, convId);
          if (!membership || membership.isBlockedPair) return;
          this.nsp?.to(dmConvRoom(convId)).emit(DM_SOCKET_EVENTS.presence, {
            conversationId: convId,
            actorUserId: user.userId,
            isOnline: true,
            lastSeenAt: null,
          });
        }),
      );
    }

    socket.on(DM_SOCKET_EVENTS.convJoin, (payload: unknown, ack?: unknown) => {
      void this.handleJoin(socket, payload, ack);
    });
    socket.on(DM_SOCKET_EVENTS.convLeave, (payload: unknown, ack?: unknown) => {
      void this.handleLeave(socket, payload, ack);
    });
    socket.on(DM_SOCKET_EVENTS.typingStart, (payload: unknown, ack?: unknown) => {
      void this.handleTyping(socket, payload, true, ack);
    });
    socket.on(DM_SOCKET_EVENTS.typingStop, (payload: unknown, ack?: unknown) => {
      void this.handleTyping(socket, payload, false, ack);
    });
    socket.on(DM_SOCKET_EVENTS.read, (payload: unknown, ack?: unknown) => {
      void this.handleWatermark(socket, payload, 'read', ack);
    });
    socket.on(DM_SOCKET_EVENTS.delivered, (payload: unknown, ack?: unknown) => {
      void this.handleWatermark(socket, payload, 'delivered', ack);
    });
    socket.on(DM_SOCKET_EVENTS.presenceHeartbeat, (payload: unknown, ack?: unknown) => {
      void this.handleHeartbeat(socket, payload, ack);
    });

    socket.on('disconnect', () => {
      void this.handleDisconnect(socket);
    });
  }

  private static async handleDisconnect(socket: DmAuthedSocket): Promise<void> {
    const user = socket.data.user;
    if (!user) return;
    const prevConv = socket.data.activeConvId;
    if (prevConv) {
      await setTypingState(prevConv, user.userId, false);
      socket.to(dmConvRoom(prevConv)).emit(DM_SOCKET_EVENTS.typing, {
        conversationId: prevConv,
        actorUserId: user.userId,
        isTyping: false,
      });
    }

    const disc = await onUserSocketDisconnect(user.userId, socket.id, prevConv);
    if (disc.transitionedOffline && disc.watchedConvIds.length > 0 && disc.lastSeenAt) {
      const lastSeenIso = disc.lastSeenAt.toISOString();
      await Promise.allSettled(
        disc.watchedConvIds.map(async (convId) => {
          const membership = await getActiveMembershipForSocket(user.userId, convId);
          if (!membership || membership.isBlockedPair) return;
          this.nsp?.to(dmConvRoom(convId)).emit(DM_SOCKET_EVENTS.presence, {
            conversationId: convId,
            actorUserId: user.userId,
            isOnline: false,
            lastSeenAt: lastSeenIso,
          });
        }),
      );
    }
  }

  private static async handleJoin(
    socket: DmAuthedSocket,
    payload: unknown,
    ack: unknown,
  ): Promise<void> {
    const user = socket.data.user;
    if (!user) return;
    const parsed = dmSocketJoinSchema.safeParse(payload);
    if (!parsed.success) {
      respondAck(socket, ack, { ok: false, code: 'DM_VALIDATION_ERROR', message: 'Invalid join payload' });
      return;
    }

    try {
      const { conversationId, afterSeq } = parsed.data;
      const membership = await getActiveMembershipForSocket(user.userId, conversationId);
      if (!membership) {
        respondAck(socket, ack, { ok: false, code: 'DM_CONVERSATION_NOT_FOUND', message: 'Conversation not found' });
        return;
      }

      const prevConv = socket.data.activeConvId;
      if (prevConv && prevConv !== conversationId) {
        await socket.leave(dmConvRoom(prevConv));
        await leaveConversationPresence(user.userId, socket.id, prevConv);
      }

      const peerIds = membership.participantIds.filter((id) => id !== user.userId);
      socket.data.activeConvId = conversationId;
      socket.data.activePeerIds = peerIds;
      await socket.join(dmConvRoom(conversationId));
      await joinConversationPresence(user.userId, socket.id, conversationId, peerIds);

      const presence = await getPresenceBatch(user.userId, membership.participantIds);
      for (const peerId of peerIds) {
        const p = presence[peerId];
        if (p) {
          socket.emit(DM_SOCKET_EVENTS.presence, {
            conversationId,
            actorUserId: peerId,
            isOnline: p.isOnline,
            lastSeenAt: p.lastSeenAt,
          });
        }
      }

      let missedMessages: DmMessageDTO[] | undefined;
      let hasMoreAfter: boolean | undefined;
      if (afterSeq !== undefined) {
        const sync = await listConversationMessages(user.userId, conversationId, {
          after: afterSeq,
          limit: DM_CONFIG.maxMessagesPageSize,
        });
        missedMessages = sync.messages;
        hasMoreAfter = sync.hasMoreAfter;
      }

      respondAck(socket, ack, {
        ok: true,
        data: {
          conversationId,
          lastSeq: membership.lastSeq,
          presence,
          ...(missedMessages !== undefined ? { missedMessages, hasMoreAfter } : {}),
        },
      });
    } catch (err) {
      failAck(socket, ack, err);
    }
  }

  private static async handleLeave(
    socket: DmAuthedSocket,
    payload: unknown,
    ack: unknown,
  ): Promise<void> {
    const user = socket.data.user;
    if (!user) return;
    const parsed = dmSocketLeaveSchema.safeParse(payload);
    if (!parsed.success) {
      respondAck(socket, ack, { ok: false, code: 'DM_VALIDATION_ERROR', message: 'Invalid leave payload' });
      return;
    }
    const { conversationId } = parsed.data;
    await socket.leave(dmConvRoom(conversationId));
    await leaveConversationPresence(user.userId, socket.id, conversationId);
    await setTypingState(conversationId, user.userId, false);
    socket.to(dmConvRoom(conversationId)).emit(DM_SOCKET_EVENTS.typing, {
      conversationId,
      actorUserId: user.userId,
      isTyping: false,
    });

    if (socket.data.activeConvId === conversationId) {
      socket.data.activeConvId = null;
      socket.data.activePeerIds = [];
    }
    respondAck(socket, ack, { ok: true });
  }

  private static async handleTyping(
    socket: DmAuthedSocket,
    payload: unknown,
    isTyping: boolean,
    ack: unknown,
  ): Promise<void> {
    const user = socket.data.user;
    if (!user) return;
    const parsed = dmSocketTypingSchema.safeParse(payload);
    if (!parsed.success) {
      respondAck(socket, ack, { ok: false, code: 'DM_VALIDATION_ERROR', message: 'Invalid typing payload' });
      return;
    }

    const { conversationId } = parsed.data;
    const membership = await getActiveMembershipForSocket(user.userId, conversationId);
    if (!membership) {
      respondAck(socket, ack, { ok: false, code: 'DM_CONVERSATION_NOT_FOUND', message: 'Conversation not found' });
      return;
    }
    if (membership.isBlockedPair) {
      respondAck(socket, ack, { ok: false, code: 'DM_BLOCKED', message: 'Messaging is blocked' });
      return;
    }
    if (!membership.peerAgeTierValid) {
      respondAck(socket, ack, { ok: false, code: 'DM_AGE_TIER_MISMATCH', message: 'Messaging restricted for this conversation' });
      return;
    }

    if (isTyping) {
      const allowed = await consumeTypingRateLimit(user.userId, conversationId);
      if (!allowed) {
        respondAck(socket, ack, { ok: true, data: { throttled: true } });
        return;
      }
      await setTypingState(conversationId, user.userId, true);
      const expiresAt = new Date(Date.now() + DM_CONFIG.typingTtlSec * 1000).toISOString();
      socket.to(dmConvRoom(conversationId)).emit(DM_SOCKET_EVENTS.typing, {
        conversationId,
        actorUserId: user.userId,
        isTyping: true,
        expiresAt,
      });
    } else {
      await setTypingState(conversationId, user.userId, false);
      socket.to(dmConvRoom(conversationId)).emit(DM_SOCKET_EVENTS.typing, {
        conversationId,
        actorUserId: user.userId,
        isTyping: false,
      });
    }

    respondAck(socket, ack, { ok: true });
  }

  private static async handleWatermark(
    socket: DmAuthedSocket,
    payload: unknown,
    mode: 'read' | 'delivered',
    ack: unknown,
  ): Promise<void> {
    const user = socket.data.user;
    if (!user) return;
    const parsed = dmSocketSeqSchema.safeParse(payload);
    if (!parsed.success) {
      respondAck(socket, ack, { ok: false, code: 'DM_VALIDATION_ERROR', message: 'Invalid watermark payload' });
      return;
    }

    try {
      const { conversationId, seq } = parsed.data;
      const result = await updateWatermark({ actorUserId: user.userId, conversationId, seq, mode });

      if (mode === 'read') {
        this.emitReadReceipt({
          conversationId,
          actorUserId: user.userId,
          readUpToSeq: result.readUpToSeq,
          readAt: result.readAt,
          suppressPeerBroadcast: result.isBlockedPair,
        });
      } else if (!result.isBlockedPair) {
        this.emitDeliveryReceipt({
          conversationId,
          actorUserId: user.userId,
          deliveredUpToSeq: result.deliveredUpToSeq,
          deliveredAt: result.readAt,
        });
      }

      respondAck(socket, ack, {
        ok: true,
        data: {
          readUpToSeq: result.readUpToSeq,
          deliveredUpToSeq: result.deliveredUpToSeq,
          unreadCount: result.unreadCount,
        },
      });
    } catch (err) {
      failAck(socket, ack, err);
    }
  }

  private static async handleHeartbeat(
    socket: DmAuthedSocket,
    payload: unknown,
    ack: unknown,
  ): Promise<void> {
    const user = socket.data.user;
    if (!user) return;
    const parsed = dmSocketHeartbeatSchema.safeParse(payload ?? {});
    if (!parsed.success) {
      respondAck(socket, ack, { ok: false, code: 'DM_VALIDATION_ERROR', message: 'Invalid heartbeat' });
      return;
    }
    const activeConv = parsed.data.activeConversationId ?? socket.data.activeConvId;
    await refreshPresenceHeartbeat(
      user.userId,
      socket.id,
      activeConv,
      socket.data.activePeerIds ?? [],
    );
    respondAck(socket, ack, { ok: true });
  }

  // ── Public Emitters (used by dm.service.ts, block.service.ts, and lifecycle hooks) ──

  static emitMessageNew(params: {
    conversationId: string;
    message: DmMessageDTO;
    recipientUserIds: string[];
    unarchivedForUserIds: string[];
  }): void {
    if (!this.nsp || params.recipientUserIds.length === 0) return;
    const rooms = params.recipientUserIds.map(dmUserRoom);
    this.nsp.to(rooms).emit(DM_SOCKET_EVENTS.messageNew, {
      conversationId: params.conversationId,
      message: params.message,
      unarchivedForUserIds: params.unarchivedForUserIds,
    });
  }

  static emitTypingStopped(conversationId: string, actorUserId: string): void {
    void setTypingState(conversationId, actorUserId, false);
    this.nsp?.to(dmConvRoom(conversationId)).emit(DM_SOCKET_EVENTS.typing, {
      conversationId,
      actorUserId,
      isTyping: false,
    });
  }

  static emitMessageEdited(params: {
    conversationId: string;
    messageId: string;
    seq: number;
    text: string;
    editedAt: string;
    actorUserId: string;
    participantUserIds: string[];
  }): void {
    if (!this.nsp) return;
    const rooms = [dmConvRoom(params.conversationId), ...params.participantUserIds.map(dmUserRoom)];
    this.nsp.to(rooms).emit(DM_SOCKET_EVENTS.messageEdited, {
      conversationId: params.conversationId,
      messageId: params.messageId,
      seq: params.seq,
      text: params.text,
      editedAt: params.editedAt,
      actorUserId: params.actorUserId,
    });
  }

  static emitMessageDeleted(params: {
    conversationId: string;
    messageId: string;
    seq: number;
    deletedAt: string;
    actorUserId: string;
    participantUserIds: string[];
  }): void {
    if (!this.nsp) return;
    const rooms = [dmConvRoom(params.conversationId), ...params.participantUserIds.map(dmUserRoom)];
    this.nsp.to(rooms).emit(DM_SOCKET_EVENTS.messageDeleted, {
      conversationId: params.conversationId,
      messageId: params.messageId,
      seq: params.seq,
      deletedAt: params.deletedAt,
      actorUserId: params.actorUserId,
    });
  }

  static emitReactionUpdated(params: {
    conversationId: string;
    messageId: string;
    seq: number;
    reactions: DmReactionDTO[];
    actorUserId: string;
  }): void {
    this.nsp?.to(dmConvRoom(params.conversationId)).emit(DM_SOCKET_EVENTS.reactionUpdated, params);
  }

  static emitReadReceipt(params: {
    conversationId: string;
    actorUserId: string;
    readUpToSeq: number;
    readAt: string;
    suppressPeerBroadcast: boolean;
  }): void {
    if (!this.nsp) return;
    const rooms = params.suppressPeerBroadcast
      ? [dmUserRoom(params.actorUserId)]
      : [dmConvRoom(params.conversationId), dmUserRoom(params.actorUserId)];

    this.nsp.to(rooms).emit(DM_SOCKET_EVENTS.readReceipt, {
      conversationId: params.conversationId,
      actorUserId: params.actorUserId,
      readUpToSeq: params.readUpToSeq,
      readAt: params.readAt,
    });
  }

  static emitDeliveryReceipt(params: {
    conversationId: string;
    actorUserId: string;
    deliveredUpToSeq: number;
    deliveredAt: string;
  }): void {
    this.nsp?.to(dmConvRoom(params.conversationId)).emit(DM_SOCKET_EVENTS.deliveryReceipt, params);
  }

  static emitConversationUpdated(params: {
    conversationId: string;
    actorUserId: string;
    targetUserIds: string[];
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
  }): void {
    if (!this.nsp || params.targetUserIds.length === 0) return;
    this.nsp.to(params.targetUserIds.map(dmUserRoom)).emit(DM_SOCKET_EVENTS.conversationUpdated, {
      conversationId: params.conversationId,
      actorUserId: params.actorUserId,
      changes: params.changes,
    });
  }

  static emitParticipantJoined(params: {
    conversationId: string;
    actorUserId: string;
    targetUserIds: string[];
    participants: DmParticipantDTO[];
    memberCount: number;
  }): void {
    if (!this.nsp) return;
    const rooms = [
      dmConvRoom(params.conversationId),
      ...params.targetUserIds.map(dmUserRoom),
    ];
    this.nsp.to(rooms).emit(DM_SOCKET_EVENTS.participantJoined, {
      conversationId: params.conversationId,
      actorUserId: params.actorUserId,
      participants: params.participants,
      memberCount: params.memberCount,
    });
  }

  static emitParticipantLeft(params: {
    conversationId: string;
    actorUserId: string;
    targetUserId: string;
    targetUserIds: string[];
    memberCount: number;
  }): void {
    if (!this.nsp) return;
    const rooms = [
      dmConvRoom(params.conversationId),
      ...params.targetUserIds.map(dmUserRoom),
    ];
    this.nsp.to(rooms).emit(DM_SOCKET_EVENTS.participantLeft, {
      conversationId: params.conversationId,
      actorUserId: params.actorUserId,
      targetUserId: params.targetUserId,
      memberCount: params.memberCount,
    });
  }

  static emitParticipantRoleChanged(params: {
    conversationId: string;
    actorUserId: string;
    targetUserId: string;
    role: 'OWNER' | 'ADMIN' | 'MEMBER';
    targetUserIds: string[];
  }): void {
    if (!this.nsp) return;
    const rooms = [
      dmConvRoom(params.conversationId),
      ...params.targetUserIds.map(dmUserRoom),
    ];
    this.nsp.to(rooms).emit(DM_SOCKET_EVENTS.participantRoleChanged, {
      conversationId: params.conversationId,
      actorUserId: params.actorUserId,
      targetUserId: params.targetUserId,
      role: params.role,
    });
  }

  static async notifyBlockChange(
    blockerId: string,
    blockedId: string,
    isBlocked: boolean,
  ): Promise<void> {
    if (!this.nsp) return;
    const conv = await getDirectConversationParticipantsByPair(blockerId, blockedId);
    if (!conv) return;

    this.emitConversationUpdated({
      conversationId: conv.id,
      actorUserId: blockerId,
      targetUserIds: [blockerId, blockedId],
      changes: { blockStateChanged: true },
    });

    if (isBlocked) {
      const convRoom = dmConvRoom(conv.id);
      for (const uid of [blockerId, blockedId]) {
        this.nsp.to(convRoom).emit(DM_SOCKET_EVENTS.presence, {
          conversationId: conv.id,
          actorUserId: uid,
          isOnline: false,
          lastSeenAt: null,
        });
        void setTypingState(conv.id, uid, false);
        this.nsp.to(convRoom).emit(DM_SOCKET_EVENTS.typing, {
          conversationId: conv.id,
          actorUserId: uid,
          isTyping: false,
        });
      }
    }
  }

  static disconnectUser(
    userId: string,
    reason: 'BANNED' | 'SUSPENDED' | 'DELETED' | 'TOKEN_REVOKED',
  ): void {
    if (!this.nsp) return;
    const room = dmUserRoom(userId);
    this.nsp.to(room).emit(DM_SOCKET_EVENTS.sessionRevoked, { reason });
    this.nsp.in(room).disconnectSockets(true);
  }
}
