import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import type { Socket } from 'socket.io';

jest.mock('../../../middleware/clerk.middleware', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    if (req.headers['x-test-clerk-id']) {
      req.auth = { userId: String(req.headers['x-test-clerk-id']) };
    }
    next();
  },
}));

const mockResolveDmActor = jest.fn();
const mockSendMessage = jest.fn();
const mockGetMessages = jest.fn();

jest.mock('../dm.service', () => ({
  resolveDmActor: (...args: any[]) => mockResolveDmActor(...args),
  sendMessage: (...args: any[]) => mockSendMessage(...args),
  getMessages: (...args: any[]) => mockGetMessages(...args),
  createOrGetConversation: jest.fn(),
  getInbox: jest.fn(),
  getConversation: jest.fn(),
  getMessagesAround: jest.fn(),
  editMessage: jest.fn(),
  deleteMessage: jest.fn(),
  toggleReaction: jest.fn(),
  markConversationRead: jest.fn(),
  markConversationDelivered: jest.fn(),
  updatePreferences: jest.fn(),
  deleteConversationForMe: jest.fn(),
  reportMessage: jest.fn(),
  batchPresence: jest.fn(),
}));

const mockSendNotification = jest.fn(async () => true);
jest.mock('../../push-notification.service', () => ({
  PushNotificationService: {
    sendNotification: (...args: any[]) => (mockSendNotification as any)(...args),
  },
}));

const mockGetUserPushTokens = jest.fn(async () => ['ExponentPushToken[abc]']);
jest.mock('../../user-push-devices.service', () => ({
  getUserPushTokens: (...args: any[]) => (mockGetUserPushTokens as any)(...args),
}));

const mockGetBlockedPairIds = jest.fn(async () => new Set<string>());
jest.mock('../../block.service', () => ({
  getBlockedPairIds: (...args: any[]) => (mockGetBlockedPairIds as any)(...args),
  getBlockRelation: jest.fn(async () => ({ blockedByMe: false, blockedMe: false })),
  setDmBlockListener: jest.fn(),
}));

const mockIsViewing = jest.fn(async () => false);
jest.mock('../dm.presence', () => ({
  isUserViewingConversation: (...args: any[]) => (mockIsViewing as any)(...args),
  getOnlineFlags: jest.fn(async () => new Map()),
  getPresenceBatch: jest.fn(async () => ({})),
  onUserSocketConnect: jest.fn(async () => ({ transitionedOnline: false, watchedConvIds: [] })),
  onUserSocketDisconnect: jest.fn(async () => ({ transitionedOffline: false, lastSeenAt: null, watchedConvIds: [] })),
  joinConversationPresence: jest.fn(async () => {}),
  leaveConversationPresence: jest.fn(async () => {}),
  refreshPresenceHeartbeat: jest.fn(async () => {}),
  setTypingState: jest.fn(async () => {}),
}));

const mockPrismaUserFindMany = jest.fn();
const mockPrismaPrefFindMany = jest.fn();
const mockPrismaParticipantFindMany = jest.fn();
jest.mock('../../../lib/prisma', () => ({
  __esModule: true,
  default: {
    user: { findMany: (...args: any[]) => mockPrismaUserFindMany(...args) },
    notificationPreferences: { findMany: (...args: any[]) => mockPrismaPrefFindMany(...args) },
    dmParticipant: { findMany: (...args: any[]) => mockPrismaParticipantFindMany(...args) },
  },
}));

import dmRoutes from '../../../routes/dm.routes';
import { DmError } from '../dm.types';
import { dispatchDmPushNotifications } from '../dm.push';
import { WebSocketService } from '../../websocket.service';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/dm', dmRoutes);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  jest.clearAllMocks();
  mockResolveDmActor.mockResolvedValue({
    id: '11111111-1111-4111-8111-111111111111',
    clerkUserId: 'clerk_1',
    username: 'omar',
    displayName: 'Omar',
    avatar: null,
    ageTier: 'ADULT',
    isDeleted: false,
    isBanned: false,
    isSuspended: false,
    suspendedUntil: null,
  });
});

describe('DM REST Router & Envelopes', () => {
  test('returns 401 UNAUTHORIZED envelope when Clerk auth is missing', async () => {
    const res = await fetch(`${baseUrl}/api/dm/conversations/22222222-2222-4222-8222-222222222222/messages`);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      status: 'ERROR',
      code: 'UNAUTHORIZED',
      message: 'Unauthorized',
    });
  });

  test('returns 400 DM_INVALID_CURSOR when both before and after are passed', async () => {
    const res = await fetch(
      `${baseUrl}/api/dm/conversations/22222222-2222-4222-8222-222222222222/messages?before=10&after=2`,
      { headers: { 'x-test-clerk-id': 'clerk_1' } },
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { status: string; code: string };
    expect(body.status).toBe('ERROR');
    expect(body.code).toBe('DM_INVALID_CURSOR');
  });

  test('returns 201 on new message send and 200 on idempotent replay', async () => {
    const convId = '22222222-2222-4222-8222-222222222222';
    const clientMessageId = '33333333-3333-4333-8333-333333333333';
    const fakeMsg = { id: 'm1', conversationId: convId, clientMessageId, seq: 1, text: 'hi' };

    mockSendMessage.mockResolvedValueOnce({ deduplicated: false, message: fakeMsg });
    const res1 = await fetch(`${baseUrl}/api/dm/conversations/${convId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-clerk-id': 'clerk_1' },
      body: JSON.stringify({ clientMessageId, text: 'hi' }),
    });
    expect(res1.status).toBe(201);
    expect(await res1.json()).toEqual({ status: 'SUCCESS', data: { deduplicated: false, message: fakeMsg } });

    mockSendMessage.mockResolvedValueOnce({ deduplicated: true, message: fakeMsg });
    const res2 = await fetch(`${baseUrl}/api/dm/conversations/${convId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-clerk-id': 'clerk_1' },
      body: JSON.stringify({ clientMessageId, text: 'hi' }),
    });
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({ status: 'SUCCESS', data: { deduplicated: true, message: fakeMsg } });
  });

  test('sets Retry-After header and retryAfterSec on 429 DM_RATE_LIMITED', async () => {
    const convId = '22222222-2222-4222-8222-222222222222';
    mockSendMessage.mockRejectedValueOnce(new DmError(429, 'DM_RATE_LIMITED', 'Slow down', 12));

    const res = await fetch(`${baseUrl}/api/dm/conversations/${convId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-clerk-id': 'clerk_1' },
      body: JSON.stringify({
        clientMessageId: '33333333-3333-4333-8333-333333333333',
        text: 'hi',
      }),
    });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('12');
    expect(await res.json()).toEqual({
      status: 'ERROR',
      code: 'DM_RATE_LIMITED',
      message: 'Slow down',
      retryAfterSec: 12,
    });
  });
});

describe('DM Push Notification Suppression & Dispatch', () => {
  const baseInput = {
    conversationId: 'conv-1',
    messageId: 'msg-1',
    seq: 5,
    text: 'Goal!',
    sender: { id: 'sender-1', username: 'omar', displayName: 'Omar H.' },
    recipientIds: ['sender-1', 'rcpt-1'],
  };

  beforeEach(() => {
    mockPrismaUserFindMany.mockResolvedValue([
      { id: 'rcpt-1', ageTier: 'ADULT', isDeleted: false, isBanned: false, isSuspended: false, suspendedUntil: null },
    ]);
    mockPrismaPrefFindMany.mockResolvedValue([{ userId: 'rcpt-1', dmMessage: true }]);
    mockPrismaParticipantFindMany.mockResolvedValue([{ userId: 'rcpt-1', muted: false }]);
    mockGetBlockedPairIds.mockResolvedValue(new Set());
    mockIsViewing.mockResolvedValue(false);
  });

  test('sends push with channelId dm and threadId conversationId when eligible', async () => {
    await dispatchDmPushNotifications(baseInput);
    expect(mockSendNotification).toHaveBeenCalledTimes(1);
    expect(mockSendNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ExponentPushToken[abc]',
        title: 'Omar H.',
        body: 'Goal!',
        channelId: 'dm',
        threadId: 'conv-1',
      }),
    );
  });

  test('suppresses push when muted, blocked, dmMessage=false, or viewing room', async () => {
    mockPrismaParticipantFindMany.mockResolvedValueOnce([{ userId: 'rcpt-1', muted: true }]);
    await dispatchDmPushNotifications(baseInput);
    expect(mockSendNotification).not.toHaveBeenCalled();

    mockGetBlockedPairIds.mockResolvedValueOnce(new Set(['rcpt-1']));
    await dispatchDmPushNotifications(baseInput);
    expect(mockSendNotification).not.toHaveBeenCalled();

    mockPrismaPrefFindMany.mockResolvedValueOnce([{ userId: 'rcpt-1', dmMessage: false }]);
    await dispatchDmPushNotifications(baseInput);
    expect(mockSendNotification).not.toHaveBeenCalled();

    mockIsViewing.mockResolvedValueOnce(true);
    await dispatchDmPushNotifications(baseInput);
    expect(mockSendNotification).not.toHaveBeenCalled();
  });
});

describe('Legacy Socket Room Guard', () => {
  test('blocks legacy subscribe from joining dm-* or match-chat-* rooms', () => {
    const join = jest.fn();
    const emit = jest.fn();
    const fakeSocket = { id: 's1', join, emit } as unknown as Socket;

    WebSocketService.handleRoomSubscribe(fakeSocket, 'dm-conv:123');
    WebSocketService.handleRoomSubscribe(fakeSocket, 'dm-user:123');
    WebSocketService.handleRoomSubscribe(fakeSocket, 'match-chat-user:123');
    expect(join).not.toHaveBeenCalled();

    WebSocketService.handleRoomSubscribe(fakeSocket, 'match:99');
    expect(join).toHaveBeenCalledWith('match:99');
  });
});
