import { DM_CONFIG } from '../../../config/dm.config';
import {
  assertActorActive,
  assertAgeTierCompatible,
  assertCanDeleteMessage,
  assertCanEditMessage,
  assertCanWriteToConversation,
  computeSendCapability,
  resolveReportMapping,
} from '../dm.policy';
import {
  checkDuplicateMessageFlood,
  consumeSendRateLimit,
  recordMessageFlood,
  resetLocalDmRateLimitersForTest,
} from '../dm.rate-limit';
import { DmError, type DmActor } from '../dm.types';
import {
  decodeInboxCursor,
  encodeInboxCursor,
  messagesQuerySchema,
  normalizeAndValidateDmText,
  reactionBodySchema,
} from '../dm.validation';

function makeActor(overrides: Partial<DmActor> = {}): DmActor {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    clerkUserId: 'user_clerk_1',
    username: 'omar',
    displayName: 'Omar',
    avatar: null,
    ageTier: 'ADULT',
    isDeleted: false,
    isBanned: false,
    isSuspended: false,
    suspendedUntil: null,
    ...overrides,
  };
}

describe('DM Validation', () => {
  test('strips NUL bytes and trims text', () => {
    expect(normalizeAndValidateDmText('  hello\u0000 world  ')).toBe('hello world');
  });

  test('rejects empty/whitespace-only message with DM_MESSAGE_EMPTY', () => {
    expect(() => normalizeAndValidateDmText('  \u0000 \n ')).toThrow(DmError);
    try {
      normalizeAndValidateDmText('   ');
    } catch (err) {
      expect((err as DmError).code).toBe('DM_MESSAGE_EMPTY');
      expect((err as DmError).status).toBe(400);
    }
  });

  test('enforces max 4000 characters', () => {
    const ok = 'a'.repeat(DM_CONFIG.maxMessageLength);
    expect(normalizeAndValidateDmText(ok)).toHaveLength(DM_CONFIG.maxMessageLength);

    const tooLong = 'a'.repeat(DM_CONFIG.maxMessageLength + 1);
    try {
      normalizeAndValidateDmText(tooLong);
      fail('Expected DM_MESSAGE_TOO_LONG');
    } catch (err) {
      expect((err as DmError).code).toBe('DM_MESSAGE_TOO_LONG');
    }
  });

  test('rejects unsupported reaction emojis and accepts the 6 allowed emojis', () => {
    for (const emoji of ['❤️', '😂', '😮', '😢', '🔥', '👍']) {
      expect(reactionBodySchema.safeParse({ emoji }).success).toBe(true);
    }
    expect(reactionBodySchema.safeParse({ emoji: '💩' }).success).toBe(false);
  });

  test('rejects mutually exclusive before and after query params', () => {
    expect(messagesQuerySchema.safeParse({ before: 10, after: 5 }).success).toBe(false);
    expect(messagesQuerySchema.safeParse({ before: 10 }).success).toBe(true);
    expect(messagesQuerySchema.safeParse({ after: 0 }).success).toBe(true);
  });

  test('round-trips inbox cursor and rejects tampered cursor', () => {
    const raw = encodeInboxCursor({
      sortAt: '2026-12-12T10:00:00.000Z',
      id: '11111111-1111-4111-8111-111111111111',
    });
    expect(decodeInboxCursor(raw)).toEqual({
      sortAt: '2026-12-12T10:00:00.000Z',
      id: '11111111-1111-4111-8111-111111111111',
    });
    expect(() => decodeInboxCursor('not-valid-cursor')).toThrow(DmError);
  });
});

describe('DM Policy (Age Tiers, Blocks, Edit/Delete Windows, Report Mapping)', () => {
  test('rejects deleted, banned, suspended, and blocked-tier actors, while allowing legacy null ageTier', () => {
    expect(() => assertActorActive(makeActor({ isDeleted: true }))).toThrow('Account has been deleted');
    expect(() => assertActorActive(makeActor({ isBanned: true }))).toThrow('Account is banned');
    expect(() =>
      assertActorActive(
        makeActor({ isSuspended: true, suspendedUntil: new Date(Date.now() + 60_000) }),
      ),
    ).toThrow('Account is temporarily suspended');
    // Expired suspension is allowed
    expect(() =>
      assertActorActive(
        makeActor({ isSuspended: true, suspendedUntil: new Date(Date.now() - 60_000) }),
      ),
    ).not.toThrow();
    expect(() => assertActorActive(makeActor({ ageTier: 'BLOCKED' }))).toThrow(DmError);
    expect(() => assertActorActive(makeActor({ ageTier: null }))).not.toThrow();
  });

  test('enforces TEEN<->TEEN isolation and allows ADULT/null legacy accounts', () => {
    expect(() => assertAgeTierCompatible('TEEN', 'TEEN')).not.toThrow();
    expect(() => assertAgeTierCompatible('ADULT', 'ADULT')).not.toThrow();
    expect(() => assertAgeTierCompatible('ADULT', null)).not.toThrow();
    expect(() => assertAgeTierCompatible(null, null)).not.toThrow();
    expect(() => assertAgeTierCompatible('TEEN', 'ADULT')).toThrow(DmError);
    expect(() => assertAgeTierCompatible('ADULT', 'TEEN')).toThrow(DmError);
    expect(() => assertAgeTierCompatible('TEEN', null)).toThrow(DmError);
  });

  test('computes send capability & write guard for block and age-tier mismatch', () => {
    const actor = makeActor({ id: 'u1', ageTier: 'ADULT' });
    const teenPeer = makeActor({ id: 'u2', ageTier: 'TEEN' });

    const capBlocked = computeSendCapability(
      {
        type: 'DIRECT',
        participants: [
          { userId: 'u1', leftAtSeq: null, user: actor },
          { userId: 'u2', leftAtSeq: null, user: makeActor({ id: 'u2', ageTier: 'ADULT' }) },
        ],
        blockStatus: { blockedByMe: true, blockedMe: false },
      },
      actor,
    );
    expect(capBlocked).toEqual({ canSend: false, sendDisabledReason: 'BLOCKED' });

    const capMismatch = computeSendCapability(
      {
        type: 'DIRECT',
        participants: [
          { userId: 'u1', leftAtSeq: null, user: actor },
          { userId: 'u2', leftAtSeq: null, user: teenPeer },
        ],
        blockStatus: { blockedByMe: false, blockedMe: false },
      },
      actor,
    );
    expect(capMismatch).toEqual({ canSend: false, sendDisabledReason: 'AGE_TIER_MISMATCH' });

    expect(() =>
      assertCanWriteToConversation(
        {
          type: 'DIRECT',
          participants: [
            { userId: 'u1', leftAtSeq: null, user: actor },
            { userId: 'u2', leftAtSeq: null, user: teenPeer },
          ],
          blockStatus: { blockedByMe: false, blockedMe: false },
        },
        actor,
      ),
    ).toThrow(DmError);
  });

  test('enforces 15-min edit window and 1-hour delete window', () => {
    const now = new Date('2026-12-12T12:00:00.000Z');
    const within15m = new Date('2026-12-12T11:46:00.000Z');
    const over15m = new Date('2026-12-12T11:44:00.000Z');
    const over60m = new Date('2026-12-12T10:59:00.000Z');

    expect(() =>
      assertCanEditMessage({
        message: { senderId: 'u1', kind: 'TEXT', deletedAt: null, createdAt: within15m },
        actorId: 'u1',
        now,
      }),
    ).not.toThrow();

    expect(() =>
      assertCanEditMessage({
        message: { senderId: 'u1', kind: 'TEXT', deletedAt: null, createdAt: over15m },
        actorId: 'u1',
        now,
      }),
    ).toThrow(DmError);

    expect(
      assertCanDeleteMessage({
        message: { senderId: 'u1', deletedAt: null, createdAt: over15m },
        actorId: 'u1',
        now,
      }),
    ).toBe('allowed');

    expect(() =>
      assertCanDeleteMessage({
        message: { senderId: 'u1', deletedAt: null, createdAt: over60m },
        actorId: 'u1',
        now,
      }),
    ).toThrow(DmError);
  });

  test('maps DM report reasons to ReportType while preserving exact reason key', () => {
    expect(resolveReportMapping('harassment')).toEqual({ type: 'HARASSMENT', reasonText: 'harassment' });
    expect(resolveReportMapping('spam')).toEqual({ type: 'SPAM', reasonText: 'spam' });
    expect(resolveReportMapping('impersonation', 'fake account')).toEqual({
      type: 'OTHER',
      reasonText: 'impersonation: fake account',
    });
    expect(resolveReportMapping('scam')).toEqual({ type: 'OTHER', reasonText: 'scam' });
  });
});

describe('DM Rate Limiter & Flood Guard (Redis-down fallback)', () => {
  beforeEach(() => {
    resetLocalDmRateLimitersForTest();
  });

  test('enforces burst send limit in local fallback mode with retryAfterSec', async () => {
    const uid = 'u-rate-test';
    for (let i = 0; i < DM_CONFIG.sendBurstCount; i++) {
      await consumeSendRateLimit(uid);
    }
    try {
      await consumeSendRateLimit(uid);
      fail('Expected DM_RATE_LIMITED');
    } catch (err) {
      expect(err).toBeInstanceOf(DmError);
      expect((err as DmError).status).toBe(429);
      expect((err as DmError).code).toBe('DM_RATE_LIMITED');
      expect((err as DmError).retryAfterSec).toBeGreaterThan(0);
    }
  });

  test('blocks identical message flood within 30s', async () => {
    await recordMessageFlood('u1', 'c1', 'Spam message');
    await expect(checkDuplicateMessageFlood('u1', 'c1', 'spam message')).rejects.toThrow(DmError);
    await expect(checkDuplicateMessageFlood('u1', 'c1', 'Different message')).resolves.toBeUndefined();
  });
});
