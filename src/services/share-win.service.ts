/**
 * Share & Win — شارك واربح
 *
 * Referral competition in back-to-back 7-day cycles. Every user gets a unique
 * referral code. Sharing it raises their share count (stats only). Each cycle
 * is ranked by converted referrals (friends who joined via the link) — never
 * by empty share taps, link visits, or XP — and archived independently.
 *
 * ── Invariants this module guarantees ────────────────────────────────────────
 *  • The database is the source of truth. Nothing the client sends can change
 *    a share count, participant count or rank directly.
 *  • Cycle rank is converted participant count, then share count as tie-break.
 *  • A user can be attributed to at most ONE referrer, ever
 *    (`share_win_referrals.referredUserId` is UNIQUE — races lose on the index,
 *    not on a read-then-write check).
 *  • Self-referral, already-attributed users and pre-existing accounts are
 *    rejected before a referral row is written.
 *  • Closing a cycle never deletes anything: standings keep `finalRank` so
 *    "who won cycle N, with how many invited friends" stays answerable forever.
 */

import { Prisma, ShareWinCycleStatus, type ShareWinCycle } from '@prisma/client';

import prisma from '../lib/prisma';
import { logger } from '../utils/logger';
import { SHARE_BASE_URL } from '../config/shareLinks';
import { awardXp, XP_VALUES } from './xp.service';

// ─── Scoring ────────────────────────────────────────────────────────────────

/** Each successful referral conversion is worth +3 cycle points. */
export const SCORE_PER_PARTICIPANT = 3;
/** Share taps do not add points — ranking is by converted friends. */
export const SCORE_PER_SHARE = 0;

/**
 * The one place Share & Win score is defined. Both the live standings and the
 * archived ones are written through this function, so a cycle can always be
 * recomputed from its raw events and land on the same number.
 */
export function computeScore(participantCount: number, shareCount: number): number {
  return participantCount * SCORE_PER_PARTICIPANT + shareCount * SCORE_PER_SHARE;
}

// ─── Anti-abuse limits ──────────────────────────────────────────────────────

/** Ignore share taps fired faster than this — double-taps, retries, replays. */
const SHARE_MIN_INTERVAL_MS = 5_000;
/** Hard ceiling on counted shares per user per day. */
const SHARE_DAILY_LIMIT = 200;
/**
 * A referral only converts if the referred account was created inside this
 * window. This is what stops a long-standing user from pasting a friend's code
 * and being counted as a "new" participant. There is NO window between click
 * and registration — only account age at claim time.
 */
const SHARE_WIN_CLAIM_WINDOW_HOURS = Math.max(
  1,
  Number.parseInt(process.env.SHARE_WIN_CLAIM_WINDOW_HOURS || '48', 10) || 48,
);
export const REFERRAL_ATTRIBUTION_WINDOW_MS =
  SHARE_WIN_CLAIM_WINDOW_HOURS * 60 * 60 * 1000;
export { SHARE_WIN_CLAIM_WINDOW_HOURS };

// ─── Referral codes ─────────────────────────────────────────────────────────

/** Crockford-ish alphabet: no O/0/I/1, so codes survive being read aloud. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const CODE_PATTERN = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

function randomCode(): string {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

export function normalizeReferralCode(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function isValidReferralCode(raw: string): boolean {
  return CODE_PATTERN.test(normalizeReferralCode(raw));
}

/** Code stamped on a Clerk sign-up so the contest counts the new account. */
export function referralCodeFromClerkMetadata(metadata: unknown): string | null {
  return inviteMetaFromClerk(metadata).code;
}

/** Invite stamps from Clerk unsafe/public metadata. */
export function inviteMetaFromClerk(metadata: unknown): {
  code: string | null;
  clickId: string | null;
} {
  if (!metadata || typeof metadata !== 'object') {
    return { code: null, clickId: null };
  }
  const obj = metadata as { referralCode?: unknown; clickId?: unknown };
  let code: string | null = null;
  if (typeof obj.referralCode === 'string') {
    const normalized = normalizeReferralCode(obj.referralCode);
    code = isValidReferralCode(normalized) ? normalized : null;
  }
  let clickId: string | null = null;
  if (typeof obj.clickId === 'string') {
    const raw = obj.clickId.trim();
    if (/^[A-Za-z0-9_-]{8,64}$/.test(raw)) clickId = raw;
  }
  return { code, clickId };
}

/** Public share link for a code. Domain comes from the existing share config. */
export function buildReferralLink(code: string): string {
  return `${SHARE_BASE_URL}/invite/${code}`;
}

/**
 * Return the user's referral code, generating one on first use.
 * Collisions retry against the unique index rather than pre-checking, so two
 * concurrent callers can never hand out the same code.
 */
export async function ensureReferralCode(userId: string): Promise<string> {
  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: { referralCode: true },
  });
  if (existing?.referralCode) return existing.referralCode;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = randomCode();
    try {
      const updated = await prisma.user.update({
        where: { id: userId },
        data: { referralCode: code },
        select: { referralCode: true },
      });
      return updated.referralCode as string;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // Either the code is taken or another request just assigned this user
        // a code. Re-read: if they now have one, we're done.
        const now = await prisma.user.findUnique({
          where: { id: userId },
          select: { referralCode: true },
        });
        if (now?.referralCode) return now.referralCode;
        continue;
      }
      throw err;
    }
  }

  throw new Error('REFERRAL_CODE_GENERATION_FAILED');
}

// ─── Cycles ─────────────────────────────────────────────────────────────────

export const CYCLE_DAYS = 7;
const CYCLE_MS = CYCLE_DAYS * 86_400_000;
/**
 * Cycles run back to back, 7 days each, the first from 1 Dec 2026 00:00 Cairo
 * (UTC+2). Earlier cycles keep the keys they were saved with ("2026-11-01",
 * "2026-W44").
 */
const FIRST_CYCLE_START_MS = Date.UTC(2026, 10, 30, 22);
const CAIRO_UTC_OFFSET_MS = 2 * 3_600_000;

/** The cycle `date` falls in, keyed by the Cairo date it starts on ("2026-12-01"). */
export function cycleWindow(date: Date): { key: string; startAt: Date; endAt: Date } {
  const index = Math.floor((date.getTime() - FIRST_CYCLE_START_MS) / CYCLE_MS);
  const startAt = new Date(FIRST_CYCLE_START_MS + index * CYCLE_MS);
  return {
    key: new Date(startAt.getTime() + CAIRO_UTC_OFFSET_MS).toISOString().slice(0, 10),
    startAt,
    endAt: new Date(startAt.getTime() + CYCLE_MS),
  };
}

/**
 * The weekly contest replaced 30-day cycles. An open row from that era shares
 * this week's key but still ends a month out — pull its end back to the week.
 * Any other open cycle is closed so two contests never run together.
 */
async function alignOpenCycle(cycle: ShareWinCycle, weekEnd: Date, now: Date): Promise<ShareWinCycle> {
  let current = cycle;
  if (current.status === ShareWinCycleStatus.COMPLETED && current.endAt > now) {
    logger.warn(`[ShareWin] Reopening prematurely closed cycle ${current.weekKey}`);
    current = await prisma.shareWinCycle.update({
      where: { id: current.id },
      data: { status: ShareWinCycleStatus.ACTIVE, closedAt: null },
    });
  }
  if (current.status === ShareWinCycleStatus.ACTIVE && current.endAt.getTime() > weekEnd.getTime()) {
    logger.info(`[ShareWin] Shortening cycle ${current.weekKey} to the weekly end`);
    current = await prisma.shareWinCycle.update({
      where: { id: current.id },
      data: { endAt: weekEnd },
    });
  }
  return current;
}

async function retireOtherActiveCycles(currentKey: string, now: Date): Promise<void> {
  const others = await prisma.shareWinCycle.findMany({
    where: {
      status: ShareWinCycleStatus.ACTIVE,
      weekKey: { not: currentKey },
      endAt: { gt: now },
    },
    select: { id: true, weekKey: true },
  });
  for (const row of others) {
    await prisma.shareWinCycle.update({
      where: { id: row.id },
      data: { endAt: now },
    });
    await closeCycle(row.id, now);
    logger.info(`[ShareWin] Closed overlapping cycle ${row.weekKey}`);
  }
}

export async function ensureCurrentCycle(now = new Date()): Promise<ShareWinCycle> {
  const { key: weekKey, startAt, endAt } = cycleWindow(now);

  const existing = await prisma.shareWinCycle.findUnique({ where: { weekKey } });
  if (existing) {
    const aligned = await alignOpenCycle(existing, endAt, now);
    await retireOtherActiveCycles(weekKey, now);
    return aligned;
  }

  try {
    const created = await prisma.shareWinCycle.create({
      data: { weekKey, startAt, endAt, status: ShareWinCycleStatus.ACTIVE },
    });
    logger.info(`[ShareWin] Opened cycle ${weekKey}`);
    // Any earlier cycle is now over — archive it with final ranks.
    void closeDueCycles(now).catch((err) =>
      logger.error('[ShareWin] closeDueCycles after rollover failed:', err),
    );
    await retireOtherActiveCycles(weekKey, now);
    return created;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      // Concurrent rollover — the other request won the unique index.
      const winner = await prisma.shareWinCycle.findUniqueOrThrow({ where: { weekKey } });
      return alignOpenCycle(winner, endAt, now);
    }
    throw err;
  }
}

/**
 * Archive every ACTIVE cycle whose window has passed, stamping `finalRank` on
 * its standings. Idempotent: a cycle already COMPLETED is skipped.
 */
export async function closeDueCycles(now = new Date()): Promise<number> {
  const due = await prisma.shareWinCycle.findMany({
    where: { status: ShareWinCycleStatus.ACTIVE, endAt: { lte: now } },
    select: { id: true, weekKey: true },
  });

  let closed = 0;
  for (const cycle of due) {
    try {
      await closeCycle(cycle.id, now);
      closed += 1;
      logger.info(`[ShareWin] Closed cycle ${cycle.weekKey}`);
    } catch (err) {
      logger.error(`[ShareWin] Failed to close cycle ${cycle.weekKey}:`, err);
    }
  }
  return closed;
}

/**
 * Freeze one cycle's leaderboard. Ranks are assigned by the same ordering the
 * live leaderboard uses, so a user's final rank matches what they last saw.
 */
export async function closeCycle(cycleId: string, now = new Date()): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const cycle = await tx.shareWinCycle.findUnique({
      where: { id: cycleId },
      select: { id: true, status: true },
    });
    if (!cycle || cycle.status === ShareWinCycleStatus.COMPLETED) return;

    // Single UPDATE ... FROM — no per-user round trips regardless of size.
    // Same order as live getLeaderboard / getRankFor, but only users with at
    // least one converted referral can receive a finalRank (so share-only
    // farming cannot take physical prize rank 1).
    await tx.$executeRaw`
      UPDATE "share_win_standings" AS s
      SET "finalRank" = ranked.rank
      FROM (
        SELECT
          "id",
          ROW_NUMBER() OVER (
            ORDER BY
              "participantCount" DESC,
              "shareCount" DESC,
              COALESCE("firstScoredAt", 'infinity'::timestamp) ASC,
              "userId" ASC
          )::int AS rank
        FROM "share_win_standings"
        WHERE "cycleId" = ${cycleId}
          AND "participantCount" > 0
      ) AS ranked
      WHERE s."id" = ranked."id"
    `;

    await tx.shareWinCycle.update({
      where: { id: cycleId },
      data: { status: ShareWinCycleStatus.COMPLETED, closedAt: now },
    });
  });
}

// ─── Standings ──────────────────────────────────────────────────────────────

/**
 * Re-derive one user's standing row for a cycle from its raw events.
 * Counting instead of incrementing keeps the aggregate self-healing: a replayed
 * or rolled-back write can never drift the totals.
 */
async function syncStanding(
  tx: Prisma.TransactionClient,
  cycleId: string,
  userId: string,
  now: Date,
): Promise<{ shareCount: number; participantCount: number; score: number }> {
  const [shareCount, participantCount] = await Promise.all([
    tx.shareWinShareEvent.count({ where: { cycleId, userId } }),
    tx.shareWinReferral.count({ where: { cycleId, referrerId: userId, status: 'CONVERTED' } }),
  ]);

  const score = computeScore(participantCount, shareCount);
  const hasActivity = shareCount > 0 || participantCount > 0;

  await tx.shareWinStanding.upsert({
    where: { cycleId_userId: { cycleId, userId } },
    create: {
      cycleId,
      userId,
      shareCount,
      participantCount,
      score,
      firstScoredAt: hasActivity ? now : null,
      lastScoredAt: hasActivity ? now : null,
    },
    update: {
      shareCount,
      participantCount,
      score,
      lastScoredAt: hasActivity ? now : undefined,
      // firstScoredAt is deliberately untouched here — it is the tie-breaker
      // and must keep its original value once set.
    },
  });

  // Stamp firstScoredAt on first conversion or confirmed share (tie-break clock).
  if (hasActivity) {
    await tx.$executeRaw`
      UPDATE "share_win_standings"
      SET "firstScoredAt" = ${now}
      WHERE "cycleId" = ${cycleId} AND "userId" = ${userId} AND "firstScoredAt" IS NULL
    `;
  }

  return { shareCount, participantCount, score };
}

// ─── Share tracking ─────────────────────────────────────────────────────────

export interface RecordShareResult {
  counted: boolean;
  reason?: 'throttled' | 'daily_limit';
  shareCount: number;
  participantCount: number;
  score: number;
  totalShareCount: number;
}

/**
 * Record one share by the authenticated user. The caller's identity always
 * comes from the auth middleware — never from the request body.
 */
export async function recordShare(
  userId: string,
  channel: string,
  now = new Date(),
): Promise<RecordShareResult> {
  const cycle = await ensureCurrentCycle(now);
  const safeChannel = String(channel ?? 'system').trim().slice(0, 32) || 'system';

  const lastShare = await prisma.shareWinShareEvent.findFirst({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });

  const throttled =
    lastShare != null && now.getTime() - lastShare.createdAt.getTime() < SHARE_MIN_INTERVAL_MS;

  const dayStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const sharesToday = await prisma.shareWinShareEvent.count({
    where: { userId, createdAt: { gte: dayStart } },
  });
  const overLimit = sharesToday >= SHARE_DAILY_LIMIT;

  if (throttled || overLimit) {
    const [standing, totalShareCount] = await Promise.all([
      prisma.shareWinStanding.findUnique({
        where: { cycleId_userId: { cycleId: cycle.id, userId } },
        select: { shareCount: true, participantCount: true, score: true },
      }),
      prisma.shareWinShareEvent.count({ where: { userId } }),
    ]);
    return {
      counted: false,
      reason: throttled ? 'throttled' : 'daily_limit',
      shareCount: standing?.shareCount ?? 0,
      participantCount: standing?.participantCount ?? 0,
      score: standing?.score ?? 0,
      totalShareCount,
    };
  }

  const totals = await prisma.$transaction(async (tx) => {
    await tx.shareWinShareEvent.create({
      data: { userId, cycleId: cycle.id, channel: safeChannel, createdAt: now },
    });
    return syncStanding(tx, cycle.id, userId, now);
  });

  const totalShareCount = await prisma.shareWinShareEvent.count({ where: { userId } });

  return { counted: true, ...totals, totalShareCount };
}

// ─── Referral attribution ───────────────────────────────────────────────────

export type ReferralClaimReason =
  | 'attributed'
  | 'invalid_code'
  | 'unknown_code'
  | 'self_referral'
  | 'already_attributed'
  | 'not_a_new_user'
  | 'invalid_click'
  | 'referrer_inactive'
  | 'error';

export type ReferralClaimSource =
  | 'deferred'
  | 'deeplink'
  | 'webhook'
  | 'web'
  | 'manual';

export interface ReferralClaimResult {
  attributed: boolean;
  reason: ReferralClaimReason;
}

export interface ClaimReferralParams {
  referredUserId: string;
  code?: string | null;
  clickId?: string | null;
  source?: ReferralClaimSource;
  appVersion?: string | null;
  platform?: string | null;
  now?: Date;
}

async function writeClaimAttempt(input: {
  userId: string | null;
  code: string | null;
  clickId: string | null;
  source: string;
  result: ReferralClaimReason | 'credited';
  reasonDetail?: string | null;
  appVersion?: string | null;
  platform?: string | null;
}): Promise<void> {
  const resultMap: Record<string, string> = {
    attributed: 'credited',
    credited: 'credited',
    already_attributed: 'already_attributed',
    not_a_new_user: 'not_a_new_user',
    self_referral: 'self_referral',
    invalid_code: 'invalid_code',
    invalid_click: 'invalid_click',
    referrer_inactive: 'referrer_inactive',
    unknown_code: 'referrer_inactive',
    error: 'error',
  };
  const mapped = resultMap[input.result] ?? 'error';
  try {
    await prisma.shareWinClaimAttempt.create({
      data: {
        userId: input.userId,
        code: input.code,
        clickId: input.clickId,
        source: input.source,
        result: mapped as any,
        reasonDetail: input.reasonDetail ?? null,
        appVersion: input.appVersion?.slice(0, 64) ?? null,
        platform: input.platform?.slice(0, 32) ?? null,
      },
    });
  } catch (err) {
    logger.error('[ShareWin] claim_attempts write failed:', err);
  }
}

/**
 * Attribute a freshly registered user to a referral.
 *
 * Resolution: valid click_id → that click's referral_code; else use code.
 * One referred user can convert once. Idempotent repeats return already_attributed
 * (or attributed if replaying the same success).
 */
export async function claimReferral(
  referredUserIdOrParams: string | ClaimReferralParams,
  rawCode?: string,
  nowArg?: Date,
): Promise<ReferralClaimResult> {
  // Backward-compatible overload: claimReferral(userId, code, now?)
  const params: ClaimReferralParams =
    typeof referredUserIdOrParams === 'string'
      ? {
          referredUserId: referredUserIdOrParams,
          code: rawCode,
          now: nowArg,
          source: 'manual',
        }
      : referredUserIdOrParams;

  const now = params.now ?? new Date();
  const source = params.source ?? 'manual';
  const referredUserId = params.referredUserId;
  let clickId =
    typeof params.clickId === 'string' && params.clickId.trim()
      ? params.clickId.trim()
      : null;
  let code = params.code ? normalizeReferralCode(params.code) : '';

  const finish = async (
    result: ReferralClaimResult,
    detail?: string,
  ): Promise<ReferralClaimResult> => {
    await writeClaimAttempt({
      userId: referredUserId,
      code: code || null,
      clickId,
      source,
      result: result.attributed ? 'credited' : result.reason,
      reasonDetail: detail ?? null,
      appVersion: params.appVersion,
      platform: params.platform,
    });
    return result;
  };

  try {
    // Prefer click_id when present.
    if (clickId) {
      const click = await prisma.shareWinInviteClick.findUnique({
        where: { clickId },
      });
      if (!click) {
        // Fall back to code if provided (old clients / partial payloads).
        if (!code || !isValidReferralCode(code)) {
          return finish({ attributed: false, reason: 'invalid_click' }, 'click_not_found');
        }
        clickId = null;
      } else if (click.referredUserId && click.referredUserId === referredUserId) {
        return finish({ attributed: true, reason: 'attributed' }, 'idempotent_click');
      } else if (click.referredUserId && click.referredUserId !== referredUserId) {
        return finish({ attributed: false, reason: 'invalid_click' }, 'click_already_used');
      } else {
        code = normalizeReferralCode(click.referralCode);
      }
    }

    if (!isValidReferralCode(code)) {
      return finish({ attributed: false, reason: 'invalid_code' });
    }

    const [referrer, referred, alreadyAttributed] = await Promise.all([
      prisma.user.findUnique({
        where: { referralCode: code },
        select: { id: true, isDeleted: true, isBanned: true },
      }),
      prisma.user.findUnique({
        where: { id: referredUserId },
        select: { id: true, createdAt: true },
      }),
      prisma.shareWinReferral.findUnique({
        where: { referredUserId },
        select: { id: true, referralCode: true, clickId: true },
      }),
    ]);

    if (alreadyAttributed) {
      // Idempotent success when replaying the same attribution.
      if (
        alreadyAttributed.referralCode === code ||
        (clickId && alreadyAttributed.clickId === clickId)
      ) {
        return finish({ attributed: true, reason: 'attributed' }, 'idempotent_referral');
      }
      return finish({ attributed: false, reason: 'already_attributed' });
    }

    if (!referrer) {
      return finish({ attributed: false, reason: 'unknown_code' }, 'referrer_missing');
    }
    if (referrer.isDeleted || referrer.isBanned) {
      return finish({ attributed: false, reason: 'referrer_inactive' });
    }
    if (!referred) {
      return finish({ attributed: false, reason: 'not_a_new_user' }, 'user_row_missing');
    }
    if (referrer.id === referredUserId) {
      return finish({ attributed: false, reason: 'self_referral' });
    }
    if (now.getTime() - referred.createdAt.getTime() > REFERRAL_ATTRIBUTION_WINDOW_MS) {
      return finish(
        { attributed: false, reason: 'not_a_new_user' },
        `account_older_than_${SHARE_WIN_CLAIM_WINDOW_HOURS}h`,
      );
    }

    const cycle = await ensureCurrentCycle(now);

    try {
      await prisma.$transaction(async (tx) => {
        if (clickId) {
          const locked = await tx.shareWinInviteClick.findUnique({
            where: { clickId },
          });
          if (!locked) throw new Error('CLICK_GONE');
          if (locked.referredUserId && locked.referredUserId !== referredUserId) {
            throw new Error('CLICK_USED');
          }
        }

        await tx.shareWinReferral.create({
          data: {
            referrerId: referrer.id,
            referredUserId,
            referralCode: code,
            cycleId: cycle.id,
            convertedAt: now,
            clickId: clickId ?? undefined,
          },
        });

        if (clickId) {
          await tx.shareWinInviteClick.update({
            where: { clickId },
            data: {
              registeredAt: now,
              referredUserId,
              claimSource: source as any,
              appVersion: params.appVersion?.slice(0, 64) ?? undefined,
            },
          });
        }

        await syncStanding(tx, cycle.id, referrer.id, now);
      });
    } catch (err) {
      if (err instanceof Error && (err.message === 'CLICK_GONE' || err.message === 'CLICK_USED')) {
        return finish({ attributed: false, reason: 'invalid_click' }, err.message);
      }
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return finish({ attributed: false, reason: 'already_attributed' }, 'unique_race');
      }
      throw err;
    }

    await awardXp({
      userId: referrer.id,
      action: 'REFERRAL_CONVERSION',
      amount: XP_VALUES.REFERRAL_CONVERSION,
      timezone: 'UTC',
      idempotencyKey: `share-win-referral:${referredUserId}`,
      metadata: {
        source: 'share_win',
        cycleId: cycle.id,
        referralCode: code,
        clickId,
      },
    }).catch((err) => logger.error('[ShareWin] referral XP award failed:', err));

    return finish({ attributed: true, reason: 'attributed' });
  } catch (err) {
    logger.error('[ShareWin] claimReferral failed:', {
      referredUserId,
      code,
      clickId,
      source,
      err,
    });
    await writeClaimAttempt({
      userId: referredUserId,
      code: code || null,
      clickId,
      source,
      result: 'error',
      reasonDetail: err instanceof Error ? err.message : 'unknown',
      appVersion: params.appVersion,
      platform: params.platform,
    });
    return { attributed: false, reason: 'error' };
  }
}

// ─── Ranking ────────────────────────────────────────────────────────────────

/**
 * A single user's rank, without loading the leaderboard.
 *
 * Counts only the rows that strictly outrank them, using the same tuple the
 * leaderboard sorts by: shares ↓, earliest confirmed share ↑, id ↑.
 *
 * The user's own row is joined in rather than passed as parameters. That is
 * deliberate: binding `firstScoredAt` as a parameter makes the driver send a
 * `timestamptz`, and casting that back to the column's naive `timestamp` runs
 * it through the session timezone — which silently broke the tie-break. Column
 * against column, both sides are the same type and no conversion happens.
 *
 * Returns null when the user has no standing row yet; the caller ranks them at
 * the tail instead.
 */
async function getRankFor(cycleId: string, userId: string): Promise<number | null> {
  const rows = await prisma.$queryRaw<Array<{ ahead: number }>>`
    SELECT COUNT(*)::int AS ahead
    FROM "share_win_standings" s
    JOIN "share_win_standings" me
      ON me."cycleId" = s."cycleId" AND me."userId" = ${userId}
    WHERE s."cycleId" = ${cycleId}
      AND (
        -s."participantCount",
        -s."shareCount",
        COALESCE(s."firstScoredAt", 'infinity'::timestamp),
        s."userId"
      ) < (
        -me."participantCount",
        -me."shareCount",
        COALESCE(me."firstScoredAt", 'infinity'::timestamp),
        me."userId"
      )
  `;
  if (rows.length === 0) return null;
  return (rows[0]?.ahead ?? 0) + 1;
}

/** Rank for a user with no standing row — immediately after everyone scoring. */
async function tailRank(cycleId: string): Promise<number> {
  return (await prisma.shareWinStanding.count({ where: { cycleId } })) + 1;
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
  isVerified?: boolean;
  isDeveloper?: boolean;
  participants: number;
  shares: number;
  score: number;
  identity?: {
    isVerified: boolean;
    isDeveloper: boolean;
    badge: { key: string; title: string; accent: string; nameAr: string; nameEn: string } | null;
  };
}

/**
 * The caller's own position in a cycle, for pinning/highlighting in the full
 * leaderboard without paging until their row happens to load.
 */
export async function getMyStanding(
  cycleId: string,
  userId: string,
): Promise<LeaderboardRow | null> {
  const standing = await prisma.shareWinStanding.findUnique({
    where: { cycleId_userId: { cycleId, userId } },
    select: {
      userId: true,
      shareCount: true,
      participantCount: true,
      score: true,
      user: { select: { username: true, displayName: true, avatar: true } },
    },
  });

  const rank = standing ? await getRankFor(cycleId, userId) : null;

  if (!standing) {
    // Not on the board yet — still report a real tail rank, never a blank.
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, displayName: true, avatar: true },
    });
    if (!user) return null;
    return {
      rank: await tailRank(cycleId),
      userId,
      username: user.username,
      displayName: user.displayName,
      avatar: user.avatar,
      participants: 0,
      shares: 0,
      score: 0,
    };
  }

  return {
    rank: rank ?? (await tailRank(cycleId)),
    userId,
    username: standing.user.username,
    displayName: standing.user.displayName,
    avatar: standing.user.avatar,
    participants: standing.participantCount,
    shares: standing.shareCount,
    score: standing.score,
  };
}

/**
 * Ranked slice of a cycle. One indexed query plus one batched user lookup —
 * no N+1.
 */
export async function getLeaderboard(
  cycleId: string,
  limit = 5,
  offset = 0,
): Promise<LeaderboardRow[]> {
  const standings = await prisma.shareWinStanding.findMany({
    where: { cycleId },
    orderBy: [
      { participantCount: 'desc' },
      { shareCount: 'desc' },
      { firstScoredAt: 'asc' },
      { userId: 'asc' },
    ],
    skip: Math.max(0, offset),
    take: Math.min(Math.max(1, limit), 100),
    select: {
      userId: true,
      shareCount: true,
      participantCount: true,
      score: true,
      user: {
        select: { username: true, displayName: true, avatar: true, isDeleted: true, isVerified: true, isDeveloper: true },
      },
    },
  });

  const { identityFor, loadFeaturedBadges } = await import('./elite-badge.service');
  const badges = await loadFeaturedBadges(standings.map((row) => row.userId));
  return standings.map((row, index) => ({
    rank: offset + index + 1,
    userId: row.userId,
    username: row.user.isDeleted ? 'deleted_user' : row.user.username,
    displayName: row.user.isDeleted ? null : row.user.displayName,
    avatar: row.user.isDeleted ? null : row.user.avatar,
    isVerified: row.user.isDeleted ? false : row.user.isVerified,
    isDeveloper: row.user.isDeleted ? false : row.user.isDeveloper,
    participants: row.participantCount,
    shares: row.shareCount,
    score: row.score,
    identity: identityFor(
      { id: row.userId, isVerified: row.user.isVerified, isDeveloper: row.user.isDeveloper },
      badges,
    ),
  }));
}

// ─── Prizes ─────────────────────────────────────────────────────────────────

export interface SharePrize {
  id: string;
  title: string;
  titleEn: string;
  subtitle: string;
  subtitleEn: string;
  /** Remote override; the app falls back to its bundled art when null. */
  imageUrl: string | null;
}

/**
 * Prize line-up for a cycle. Stored per cycle so each cycle can differ and past
 * cycles keep the prizes they actually ran with. Falls back to the default
 * line-up when a cycle has none configured.
 */
export const DEFAULT_PRIZES: SharePrize[] = [
  {
    id: 'jersey',
    title: 'تيشيرت',
    titleEn: 'Football shirt',
    subtitle: 'تيشيرت كرة قدم للفائز بالمركز الأول',
    subtitleEn: 'A football shirt for first place',
    imageUrl: null,
  },
  {
    id: 'jersey-2',
    title: 'قميص فريقك المفضل',
    titleEn: 'Your favorite team shirt',
    subtitle: 'للمركز الثاني والثالث',
    subtitleEn: 'For 2nd and 3rd place',
    imageUrl: null,
  },
];

function isPlayStationPrize(item: { id?: unknown; title?: unknown; titleEn?: unknown }): boolean {
  const blob = `${item.id ?? ''} ${item.title ?? ''} ${item.titleEn ?? ''}`.toLowerCase();
  return /ps5|playstation|بلايستيشن|بلاي\s*ستيشن/.test(blob);
}

function resolvePrizes(raw: Prisma.JsonValue | null): SharePrize[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_PRIZES;
  const hasPlayStation = raw.some(
    (item) => !!item && typeof item === 'object' && !Array.isArray(item) && isPlayStationPrize(item),
  );
  if (hasPlayStation) return DEFAULT_PRIZES;
  return raw
    .filter((item): item is Prisma.JsonObject => !!item && typeof item === 'object' && !Array.isArray(item))
    .map((item, index) => ({
      id: String(item.id ?? `prize-${index}`),
      title: String(item.title ?? ''),
      titleEn: String(item.titleEn ?? item.title ?? ''),
      subtitle: String(item.subtitle ?? ''),
      subtitleEn: String(item.subtitleEn ?? item.subtitle ?? ''),
      imageUrl: item.imageUrl ? String(item.imageUrl) : null,
    }));
}

// ─── Screen payload ─────────────────────────────────────────────────────────

export interface ShareWinOverview {
  referralCode: string;
  referralLink: string;
  shareCount: number;
  participants: number;
  score: number;
  rank: number;
  totalShareCount: number;
  cycle: {
    id: string;
    weekKey: string;
    startAt: string;
    endAt: string;
    status: ShareWinCycleStatus;
    endsInMs: number;
  };
  leaderboard: LeaderboardRow[];
  prizes: SharePrize[];
  lastWinner: {
    userId: string;
    username: string;
    displayName: string | null;
    avatar: string | null;
    participants: number;
    score: number;
    rank: number;
    weekKey: string;
    closedAt: string | null;
  } | null;
  scoring: {
    perParticipant: number;
    perShare: number;
  };
}

/**
 * Everything the Share & Win screen renders, in one round trip.
 * A brand-new user gets a fully valid payload (zeros + their rank at the tail),
 * so the screen never has to invent numbers.
 */
export async function getShareWinOverview(
  userId: string,
  options: { leaderboardLimit?: number; now?: Date } = {},
): Promise<ShareWinOverview> {
  // `now` is injectable so verification can run in an isolated cycle instead of
  // competing with whatever the live cycle contains.
  const now = options.now ?? new Date();
  const [cycle, referralCode] = await Promise.all([
    ensureCurrentCycle(now),
    ensureReferralCode(userId),
  ]);

  const [standing, leaderboard, totalShareCount, lastWinner] = await Promise.all([
    prisma.shareWinStanding.findUnique({
      where: { cycleId_userId: { cycleId: cycle.id, userId } },
      select: { shareCount: true, participantCount: true, score: true, firstScoredAt: true },
    }),
    getLeaderboard(cycle.id, options.leaderboardLimit ?? 5),
    prisma.shareWinShareEvent.count({ where: { userId } }),
    getLastWinner(),
  ]);

  const participants = standing?.participantCount ?? 0;
  const score = standing?.score ?? 0;
  const rank = standing
    ? ((await getRankFor(cycle.id, userId)) ?? (await tailRank(cycle.id)))
    : await tailRank(cycle.id);

  return {
    referralCode,
    referralLink: buildReferralLink(referralCode),
    shareCount: standing?.shareCount ?? 0,
    participants,
    score,
    rank,
    totalShareCount,
    cycle: {
      id: cycle.id,
      weekKey: cycle.weekKey,
      startAt: cycle.startAt.toISOString(),
      endAt: cycle.endAt.toISOString(),
      status: cycle.status,
      endsInMs: Math.max(0, cycle.endAt.getTime() - now.getTime()),
    },
    leaderboard,
    prizes: resolvePrizes(cycle.prizes),
    lastWinner,
    scoring: { perParticipant: SCORE_PER_PARTICIPANT, perShare: SCORE_PER_SHARE },
  };
}

/** Rank-1 standing of the most recently closed cycle, or null before the first one ends. */
export async function getLastWinner(): Promise<ShareWinOverview['lastWinner']> {
  const cycle = await prisma.shareWinCycle.findFirst({
    where: { status: ShareWinCycleStatus.COMPLETED },
    orderBy: { endAt: 'desc' },
    select: { id: true, weekKey: true, closedAt: true },
  });
  if (!cycle) return null;

  const winner = await prisma.shareWinStanding.findFirst({
    where: { cycleId: cycle.id, finalRank: 1 },
    select: {
      userId: true,
      participantCount: true,
      score: true,
      finalRank: true,
      user: { select: { username: true, displayName: true, avatar: true, isDeleted: true } },
    },
  });
  if (!winner || winner.user.isDeleted) return null;

  return {
    userId: winner.userId,
    username: winner.user.username,
    displayName: winner.user.displayName,
    avatar: winner.user.avatar,
    participants: winner.participantCount,
    score: winner.score,
    rank: winner.finalRank ?? 1,
    weekKey: cycle.weekKey,
    closedAt: cycle.closedAt?.toISOString() ?? null,
  };
}

// ─── History ────────────────────────────────────────────────────────────────

export interface CycleSummary {
  id: string;
  weekKey: string;
  startAt: string;
  endAt: string;
  status: ShareWinCycleStatus;
  winner: { userId: string; username: string; participants: number; score: number } | null;
}

/** Past and present cycles, newest first. Nothing is ever deleted. */
export async function getCycleHistory(limit = 12): Promise<CycleSummary[]> {
  const cycles = await prisma.shareWinCycle.findMany({
    orderBy: { startAt: 'desc' },
    take: Math.min(Math.max(1, limit), 52),
    select: {
      id: true,
      weekKey: true,
      startAt: true,
      endAt: true,
      status: true,
      standings: {
        where: { finalRank: 1 },
        take: 1,
        select: {
          userId: true,
          participantCount: true,
          score: true,
          user: { select: { username: true } },
        },
      },
    },
  });

  return cycles.map((cycle) => {
    const top = cycle.standings[0];
    return {
      id: cycle.id,
      weekKey: cycle.weekKey,
      startAt: cycle.startAt.toISOString(),
      endAt: cycle.endAt.toISOString(),
      status: cycle.status,
      winner: top
        ? {
            userId: top.userId,
            username: top.user.username,
            participants: top.participantCount,
            score: top.score,
          }
        : null,
    };
  });
}

/** Resolve a cycle by its key ("2026-12-01", or an older monthly / ISO-week key) for historical queries. */
export async function getCycleByWeekKey(weekKey: string) {
  return prisma.shareWinCycle.findUnique({ where: { weekKey } });
}
