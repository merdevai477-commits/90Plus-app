/**
 * King of the Game / King of Results persistence and leaderboard.
 *
 * One row per user, match, and mode. Winner mode stores home/draw/away.
 * Results mode stores the scoreline and derives the winner from it.
 * Each row can be edited until that match kicks off, and saving one mode
 * does not replace the other.
 */

import type { Prediction } from '@prisma/client';
import prisma from '../lib/prisma';
import { calendarTodayKey } from '../utils/calendar-day-bounds.util';
import {
  isBig5LeagueFixture,
  isMajorLeagueId,
  pickMostImportantFixtures,
} from '../utils/fixture-importance';
import { scores365CompetitionToLeagueId } from '../utils/scores365-league-id.util';
import { projectMatchesForListView } from '../utils/matches-list-projection.util';
import { XP_VALUES } from './xp.service';
import { identityFor, loadFeaturedBadges } from './elite-badge.service';
import {
  cairoDayKey,
  cairoDayRange,
  cairoWeekBounds,
  kingWeekWhere,
  lockVerdict,
  resolveServerFixture,
} from './king-prediction-rules';

export type KingMode = 'winner' | 'exact';
export type KingQueryMode = KingMode | 'all';
export type KingPeriod = 'day' | 'week' | 'all';
export type WinnerPick = 'home' | 'draw' | 'away';

const WINNER_XP = XP_VALUES.PREDICTION_WINNER;
const EXACT_XP = XP_VALUES.PREDICTION_EXACT;

export type KingPredictionErrorReason =
  | 'USER_NOT_FOUND'
  | 'DAILY_LIMIT_REACHED'
  | 'MATCH_STARTED'
  | 'ALREADY_RESOLVED'
  | 'KICKOFF_UNKNOWN'
  | 'MATCH_NOT_ELIGIBLE'
  | 'DUPLICATE_FIXTURE';

export class KingPredictionError extends Error {
  constructor(public readonly reason: KingPredictionErrorReason) {
    super(reason);
    this.name = 'KingPredictionError';
  }
}

export function deriveWinner(home: number, away: number): WinnerPick {
  if (home > away) return 'home';
  if (away > home) return 'away';
  return 'draw';
}

export function kickoffHasPassed(matchDate: Date | null | undefined, now = new Date()): boolean {
  if (!matchDate) return false;
  return matchDate.getTime() <= now.getTime();
}

export const KING_DAILY_MATCH_LIMIT = 10;

const KING_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's slate changes with the live score, so the memory copy stays short. */
const KING_LIST_TTL_TODAY_MS = 12_000;
const KING_LIST_TTL_FUTURE_MS = 2 * 60_000;
const KING_LIST_TTL_PAST_MS = 10 * 60_000;
const KING_LIST_TTL_EMPTY_MS = 8_000;
const KING_LIVE_OVERLAY_MS = 700;

type KingListCacheEntry = { at: number; rows: unknown[]; generation: number };

let kingListGeneration = 0;
let kingListTicket = 0;
const kingListCache = new Map<string, KingListCacheEntry>();
const kingListLatestTicket = new Map<string, number>();
const kingListInflight = new Map<string, { generation: number; promise: Promise<unknown[]> }>();

/** Drop a cached King day after an admin slate edit, or every day in tests. */
export function clearKingDailyMatchesCache(day?: string): void {
  kingListGeneration += 1;
  if (day) kingListCache.delete(day);
  else kingListCache.clear();
}

function kingListTtlMs(day: string, count: number): number {
  if (count === 0) return KING_LIST_TTL_EMPTY_MS;
  const today = calendarTodayKey();
  if (day < today) return KING_LIST_TTL_PAST_MS;
  if (day > today) return KING_LIST_TTL_FUTURE_MS;
  return KING_LIST_TTL_TODAY_MS;
}

function withDeadline<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

const SECONDARY_LEAGUE_RE = /women|femenil|feminin|frauen|reserv|youth|primavera|\bU\d{2}\b/i;
const SECONDARY_TEAM_RE = /\(W\)|\bRes\.?$|\bReserves?\b|\bII$|\bB$|\bU\d{2}\b/i;

function isSecondaryFixture(fixture: any): boolean {
  if (SECONDARY_LEAGUE_RE.test(String(fixture?.league?.name ?? ''))) return true;
  const home = String(fixture?.teams?.home?.name ?? '');
  const away = String(fixture?.teams?.away?.name ?? '');
  return SECONDARY_TEAM_RE.test(home) || SECONDARY_TEAM_RE.test(away);
}

function cairoDayDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

function stripHeavyFixtureFields(fixture: any): any {
  const { events: _e, lineups: _l, statistics: _s, players: _p, fullData: _f, ...rest } = fixture ?? {};
  return rest;
}

function fixtureIdOf(row: any): number | null {
  const raw = row?.fixture?.id ?? row?.fixtureId;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** True when an admin curated slate exists for this Cairo day. */
export async function hasKingDailySlate(day: string): Promise<boolean> {
  if (!KING_DATE_RE.test(day)) return false;
  const count = await prisma.kingDailySlate.count({ where: { cairoDay: cairoDayDate(day) } });
  return count > 0;
}

/** Ordered fixture ids for a curated day, or [] when the day uses auto ranking. */
export async function getKingDailySlateIds(day: string): Promise<number[]> {
  if (!KING_DATE_RE.test(day)) return [];
  const rows = await prisma.kingDailySlate.findMany({
    where: { cairoDay: cairoDayDate(day) },
    orderBy: [{ sortOrder: 'asc' }, { apiMatchId: 'asc' }],
    select: { apiMatchId: true },
  });
  return rows.map((row) => row.apiMatchId).slice(0, KING_DAILY_MATCH_LIMIT);
}

export interface SetKingDailySlateResult {
  date: string;
  matchIds: number[];
  source: 'curated';
}

/**
 * Replace the curated King slate for one Cairo day.
 * Empty `matchIds` clears the slate so auto top-10 ranking returns.
 */
export async function setKingDailySlate(
  dateString: string,
  matchIds: number[],
): Promise<SetKingDailySlateResult> {
  if (!KING_DATE_RE.test(dateString)) {
    throw new Error('INVALID_DATE');
  }
  const unique: number[] = [];
  const seen = new Set<number>();
  for (const raw of matchIds) {
    const id = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
    if (unique.length >= KING_DAILY_MATCH_LIMIT) break;
  }

  const day = cairoDayDate(dateString);
  await prisma.$transaction(async (tx) => {
    await tx.kingDailySlate.deleteMany({ where: { cairoDay: day } });
    if (unique.length === 0) return;
    await tx.kingDailySlate.createMany({
      data: unique.map((apiMatchId, index) => ({
        cairoDay: day,
        apiMatchId,
        sortOrder: index + 1,
      })),
    });
  });

  clearKingDailyMatchesCache(dateString);
  return { date: dateString, matchIds: unique, source: 'curated' };
}

const KING_LIST_FIXTURE_SELECT = {
  fixtureId: true,
  matchDate: true,
  matchTimestamp: true,
  status: true,
  statusLong: true,
  elapsed: true,
  leagueId: true,
  leagueName: true,
  leagueCountry: true,
  leagueLogo: true,
  leagueRound: true,
  homeTeamName: true,
  homeTeamLogo: true,
  awayTeamName: true,
  awayTeamLogo: true,
  homeScore: true,
  awayScore: true,
} as const;

type KingListFixtureRow = {
  fixtureId: number;
  matchDate: Date;
  matchTimestamp: number;
  status: string;
  statusLong: string | null;
  elapsed: number | null;
  leagueId: number;
  leagueName: string;
  leagueCountry: string | null;
  leagueLogo: string | null;
  leagueRound: string | null;
  homeTeamName: string;
  homeTeamLogo: string | null;
  awayTeamName: string;
  awayTeamLogo: string | null;
  homeScore: number | null;
  awayScore: number | null;
};

/** List-view fixture from the scalar columns. Skips `fullData`, which carries lineups and events. */
function slimFixtureFromCache(row: KingListFixtureRow): any | null {
  if (!(row.matchDate instanceof Date) || Number.isNaN(row.matchDate.getTime())) return null;
  return {
    fixture: {
      id: row.fixtureId,
      date: row.matchDate.toISOString(),
      timestamp: row.matchTimestamp,
      periods: { first: null, second: null },
      status: {
        short: row.status,
        long: row.statusLong,
        elapsed: row.elapsed,
      },
    },
    league: {
      id: row.leagueId,
      name: row.leagueName,
      country: row.leagueCountry ?? '',
      logo: row.leagueLogo ?? '',
      round: row.leagueRound ?? '',
    },
    teams: {
      home: { name: row.homeTeamName, logo: row.homeTeamLogo ?? '' },
      away: { name: row.awayTeamName, logo: row.awayTeamLogo ?? '' },
    },
    goals: { home: row.homeScore, away: row.awayScore },
  };
}

async function loadFixturesByIds(ids: number[], dayFixtures: any[]): Promise<any[]> {
  const byId = new Map<number, any>();
  for (const row of dayFixtures) {
    const id = fixtureIdOf(row);
    if (id != null) byId.set(id, row);
  }

  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    const rows = await prisma.cachedFixture.findMany({
      where: { fixtureId: { in: missing } },
      select: KING_LIST_FIXTURE_SELECT,
    });
    for (const row of Array.isArray(rows) ? rows : []) {
      const slim = slimFixtureFromCache(row);
      if (slim) byId.set(row.fixtureId, slim);
    }
  }

  return ids.map((id) => byId.get(id)).filter(Boolean);
}

/**
 * Scores for the ten King matches only. A slow live read must not hold the list:
 * the database row is already enough to open the screen.
 */
async function overlayKingLive(fixtures: any[]): Promise<any[]> {
  if (fixtures.length === 0) return fixtures;
  try {
    const mod = await import('./football-data-cache.service');
    if (
      typeof mod.mergeLiveWithoutRevivingFinished !== 'function'
      || typeof mod.mergeFixtureProviders !== 'function'
    ) {
      return fixtures;
    }
    const liveMod = await import('./live-fixture-cache.service');
    const ids = fixtures.map(fixtureIdOf).filter((id): id is number => id != null);
    const [liveRows, terminals] = await withDeadline(
      Promise.all([
        liveMod.readLiveFixturesList().catch(() => null),
        liveMod.readTerminalFixturesForIds(ids).catch(() => [] as any[]),
      ]),
      KING_LIVE_OVERLAY_MS,
      [null, []] as [any[] | null, any[]],
    );
    let merged = liveRows?.length ? mod.mergeLiveWithoutRevivingFinished(fixtures, liveRows) : fixtures;
    if (terminals.length) merged = mod.mergeFixtureProviders(merged, terminals);
    return merged;
  } catch {
    return fixtures;
  }
}

const KING_IMPORTANT_SCORES365_IDS = new Set<number>([
  // Raw + synthetic Scores365 ids for Egypt, Saudi, UCL, UEL, Conference, CAF CL
  552, 649, 572, 573, 624, 7, 11, 17, 25, 35,
  scores365CompetitionToLeagueId(552),
  scores365CompetitionToLeagueId(649),
  scores365CompetitionToLeagueId(572),
  scores365CompetitionToLeagueId(573),
  scores365CompetitionToLeagueId(624),
]);

const KING_FINAL_RE = /\bfinal\b|نهائي/i;
const KING_NOT_FINAL_RE = /semi|quarter|1\/4|1\/8|eighth|play-?off|نصف|ربع/i;

function isImportantKingFixture(fixture: any): boolean {
  if (isBig5LeagueFixture(fixture)) return true;
  const leagueId = Number(fixture?.league?.id ?? 0);
  if (isMajorLeagueId(leagueId) || KING_IMPORTANT_SCORES365_IDS.has(leagueId)) return true;

  const name = String(fixture?.league?.name ?? '');
  const round = String(fixture?.league?.round ?? '');
  if (
    /uefa champions league|europa league|conference league|world cup|euro\b|copa america|afcon|africa cup|caf champions|egyptian premier|saudi pro|الدوري المصري|الدوري السعودي|دوري أبطال/i.test(
      name,
    )
  ) {
    return true;
  }
  if (round && KING_FINAL_RE.test(round) && !KING_NOT_FINAL_RE.test(round)) return true;
  return false;
}

/**
 * Rank the day's fixtures as if none have kicked off, so a match that is live
 * or finished does not fall out of the ten. Women's, reserve and youth sides
 * stay out, and only genuinely important competitions (Big 5, UCL/UEL, major
 * international & regional leagues, finals) are selected when available.
 */
function rankKingFixtureIds(fixtures: any[]): number[] {
  const nonSecondary = fixtures.filter((f) => !isSecondaryFixture(f));
  const importantPool = nonSecondary.filter(isImportantKingFixture);
  const eligible = importantPool.length > 0 ? importantPool : nonSecondary;

  const asUpcoming = eligible.map((original) => ({
    ...original,
    fixture: {
      ...original?.fixture,
      status: { ...original?.fixture?.status, short: 'NS' },
    },
    __original: original,
  }));

  return pickMostImportantFixtures(asUpcoming, KING_DAILY_MATCH_LIMIT)
    .map((row: any) => row.__original)
    .sort((a: any, b: any) => {
      const left = Date.parse(a?.fixture?.date ?? '') || 0;
      const right = Date.parse(b?.fixture?.date ?? '') || 0;
      return left - right;
    })
    .map((row: any) => fixtureIdOf(row))
    .filter((id: number | null): id is number => id != null);
}

/**
 * The day's match ids. An admin slate is left as it was saved. The first read
 * of a day with no slate pins the auto ranking, under a lock, so a later
 * request cannot swap the ten matches.
 */
async function ensureKingDailySlate(day: string, fixtures: any[]): Promise<number[]> {
  const existing = await getKingDailySlateIds(day);
  if (existing.length > 0) return existing;

  const ranked = rankKingFixtureIds(fixtures);
  if (ranked.length === 0) return [];

  const dayDate = cairoDayDate(day);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`king-slate:${day}`}))`;
    const rows = await tx.kingDailySlate.findMany({
      where: { cairoDay: dayDate },
      orderBy: [{ sortOrder: 'asc' }, { apiMatchId: 'asc' }],
      select: { apiMatchId: true },
    });
    if (rows.length > 0) return rows.map((row) => row.apiMatchId);
    await tx.kingDailySlate.createMany({
      data: ranked.map((apiMatchId, index) => ({
        cairoDay: dayDate,
        apiMatchId,
        sortOrder: index + 1,
      })),
    });
    return ranked;
  });
}

async function buildKingDailyMatches(day: string): Promise<unknown[]> {
  const slateIds = await getKingDailySlateIds(day);
  // The slate is already pinned: read those rows only. The full day list is the
  // slow path, and it is only needed the first time a day is ranked.
  if (slateIds.length > 0) {
    try {
      const direct = await loadFixturesByIds(slateIds, []);
      if (direct.length === slateIds.length) {
        const live = await overlayKingLive(direct);
        return projectMatchesForListView(live.map(stripHeavyFixtureFields));
      }
    } catch {
      // Missing rows fall through to the day list below.
    }
  }

  const { footballDataCacheService } = await import('./football-data-cache.service');
  const fixtures: any[] = await footballDataCacheService.getMatchesByDate(day);
  const pinned = await ensureKingDailySlate(day, fixtures);
  if (pinned.length === 0) return [];
  const curated = await loadFixturesByIds(pinned, fixtures);
  return projectMatchesForListView(curated.map(stripHeavyFixtureFields));
}

/**
 * The day's King matches, in slate order. A match that has kicked off stays
 * in the list; only the prediction button closes.
 * `fresh` skips the short memory copy (pull to refresh) and still uses the slate read.
 */
function capKingDailyRows(rows: unknown[]): unknown[] {
  return rows.slice(0, KING_DAILY_MATCH_LIMIT);
}

export async function getKingDailyMatches(
  dateString?: string,
  options?: { fresh?: boolean },
): Promise<unknown[]> {
  const day = dateString && KING_DATE_RE.test(dateString) ? dateString : calendarTodayKey();
  const generation = kingListGeneration;
  if (!options?.fresh) {
    const hit = kingListCache.get(day);
    if (
      hit
      && hit.generation === generation
      && Date.now() - hit.at < kingListTtlMs(day, hit.rows.length)
    ) {
      return capKingDailyRows(hit.rows);
    }
    const pending = kingListInflight.get(day);
    if (pending && pending.generation === generation) {
      return pending.promise.then(capKingDailyRows);
    }
  }

  const ticket = ++kingListTicket;
  kingListLatestTicket.set(day, ticket);
  const promise = buildKingDailyMatches(day)
    .then((rows) => {
      const capped = capKingDailyRows(rows);
      if (kingListGeneration === generation && kingListLatestTicket.get(day) === ticket) {
        kingListCache.set(day, { at: Date.now(), rows: capped, generation });
      }
      return capped;
    })
    .finally(() => {
      const current = kingListInflight.get(day);
      if (current?.promise === promise) kingListInflight.delete(day);
    });
  kingListInflight.set(day, { generation, promise });
  return promise;
}

export interface UpsertKingPredictionInput {
  clerkUserId: string;
  apiMatchId: number;
  mode: KingMode;
  predictionType?: WinnerPick;
  homeScore?: number;
  awayScore?: number;
  homeTeam?: string | null;
  awayTeam?: string | null;
  homeTeamLogo?: string | null;
  awayTeamLogo?: string | null;
  matchDate?: string | null;
  leagueName?: string | null;
  dailyLimit: number;
  coinsSpent: number;
  /** Unified popup: when switching between winner and exact before kickoff, replace the other mode row without burning a second daily slot. */
  replaceOtherMode?: boolean;
}

export interface UpsertKingPredictionResult {
  prediction: Prediction;
  remaining: number;
  updated: boolean;
  coins: number;
}

export async function upsertKingPrediction(
  input: UpsertKingPredictionInput,
): Promise<UpsertKingPredictionResult> {
  const user = await prisma.user.findFirst({
    where: { clerkUserId: input.clerkUserId },
    select: { id: true, coins: true },
  });
  if (!user) throw new KingPredictionError('USER_NOT_FOUND');

  const predictionType: WinnerPick =
    input.mode === 'exact'
      ? deriveWinner(input.homeScore ?? 0, input.awayScore ?? 0)
      : (input.predictionType as WinnerPick);

  // Kickoff, eligibility and identity are server truth; the client matchDate is ignored (B1, B2).
  const fixture = await resolveServerFixture(input.apiMatchId);
  const dayKey = cairoDayKey();
  const now = new Date();

  // When a curated slate exists for today, only those fixtures accept new/updated picks.
  if (fixture?.kickoff) {
    const slateDay = cairoDayKey(fixture.kickoff);
    const slateIds = await getKingDailySlateIds(slateDay);
    if (slateIds.length > 0 && !slateIds.includes(input.apiMatchId)) {
      throw new KingPredictionError('MATCH_NOT_ELIGIBLE');
    }
  }

  // Concurrent first-create on (userId, apiMatchId, kingMode) can lose with P2002; retry once as update (GK-6).
  let racedCreate = false;
  for (;;) {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.prediction.findUnique({
          where: {
            userId_apiMatchId_kingMode: {
              userId: user.id,
              apiMatchId: input.apiMatchId,
              kingMode: input.mode,
            },
          },
        });

        if (existing) {
          if (existing.isCorrect !== null) {
            throw new KingPredictionError('ALREADY_RESOLVED');
          }
          // Edits to this mode close at kickoff. The other mode is its own row (B4, Q4, Q6).
          const verdict = lockVerdict(fixture, { isNew: false }, now);
          if (verdict !== 'OPEN') throw new KingPredictionError(verdict);

          const prediction = await tx.prediction.update({
            where: { id: existing.id },
            data: {
              predictionType,
              kingMode: input.mode,
              predictedHomeScore: input.mode === 'exact' ? input.homeScore : null,
              predictedAwayScore: input.mode === 'exact' ? input.awayScore : null,
              homeTeam: input.homeTeam ?? existing.homeTeam,
              awayTeam: input.awayTeam ?? existing.awayTeam,
              homeTeamLogo: input.homeTeamLogo ?? existing.homeTeamLogo,
              awayTeamLogo: input.awayTeamLogo ?? existing.awayTeamLogo,
              matchDate: fixture!.kickoff,
              leagueName: input.leagueName ?? existing.leagueName,
              canonicalFixtureKey: existing.canonicalFixtureKey ?? fixture!.canonicalKey,
            },
          });

          const used = await readDailyCount(tx, user.id, dayKey);
          return {
            prediction,
            remaining: Math.max(0, input.dailyLimit - used),
            updated: true,
            coins: user.coins,
          };
        }

        const verdict = lockVerdict(fixture, { isNew: true }, now);
        if (verdict !== 'OPEN') throw new KingPredictionError(verdict);

        let reusedSlotFromOtherMode = false;
        if (input.replaceOtherMode) {
          const otherMode: KingMode = input.mode === 'exact' ? 'winner' : 'exact';
          const other = await tx.prediction.findUnique({
            where: {
              userId_apiMatchId_kingMode: {
                userId: user.id,
                apiMatchId: input.apiMatchId,
                kingMode: otherMode,
              },
            },
          });
          if (other) {
            if (other.isCorrect !== null) {
              throw new KingPredictionError('ALREADY_RESOLVED');
            }
            await tx.prediction.delete({ where: { id: other.id } });
            reusedSlotFromOtherMode = true;
          }
        }

        const used = reusedSlotFromOtherMode
          ? await readDailyCount(tx, user.id, dayKey)
          : await claimDailySlot(tx, user.id, dayKey, input.dailyLimit);
        if (used == null) throw new KingPredictionError('DAILY_LIMIT_REACHED');

        const prediction = await tx.prediction.create({
          data: {
            userId: user.id,
            apiMatchId: input.apiMatchId,
            predictionType,
            kingMode: input.mode,
            coinsSpent: input.coinsSpent,
            isCorrect: null,
            predictedHomeScore: input.mode === 'exact' ? input.homeScore : null,
            predictedAwayScore: input.mode === 'exact' ? input.awayScore : null,
            homeTeam: input.homeTeam ?? null,
            awayTeam: input.awayTeam ?? null,
            homeTeamLogo: input.homeTeamLogo ?? null,
            awayTeamLogo: input.awayTeamLogo ?? null,
            matchDate: fixture!.kickoff,
            leagueName: input.leagueName ?? null,
            canonicalFixtureKey: fixture!.canonicalKey,
          },
        });

        return {
          prediction,
          remaining: Math.max(0, input.dailyLimit - used),
          updated: reusedSlotFromOtherMode,
          coins: user.coins,
        };
      });
    } catch (err: any) {
      if (err instanceof KingPredictionError) throw err;
      if (err?.code === 'P2002') {
        const target = String(err?.meta?.target ?? '');
        if (target.includes('canonicalFixtureKey')) {
          throw new KingPredictionError('DUPLICATE_FIXTURE');
        }
        if (!racedCreate && target.includes('apiMatchId')) {
          racedCreate = true;
          continue;
        }
      }
      throw err;
    }
  }
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Seeds today's counter from rows created before the counter existed, then
 * takes one slot atomically. Returns the new count, or null when full (B3).
 */
export async function claimDailySlot(
  tx: Tx,
  userId: string,
  dayKey: string,
  limit: number,
): Promise<number | null> {
  const { start, end } = cairoDayRange(dayKey);
  await tx.$executeRaw`
    INSERT INTO "prediction_daily_counters" ("userId", "cairoDay", "count", "updatedAt")
    VALUES (
      ${userId}, ${dayKey}::date,
      (SELECT count(*)::int FROM "predictions" WHERE "userId" = ${userId} AND "createdAt" >= ${start} AND "createdAt" < ${end}),
      now()
    )
    ON CONFLICT ("userId", "cairoDay") DO NOTHING`;
  const rows = await tx.$queryRaw<Array<{ count: number }>>`
    UPDATE "prediction_daily_counters"
    SET "count" = "count" + 1, "updatedAt" = now()
    WHERE "userId" = ${userId} AND "cairoDay" = ${dayKey}::date AND "count" < ${limit}
    RETURNING "count"`;
  return rows.length ? Number(rows[0].count) : null;
}

async function readDailyCount(tx: Tx, userId: string, dayKey: string): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ count: number }>>`
    SELECT "count" FROM "prediction_daily_counters"
    WHERE "userId" = ${userId} AND "cairoDay" = ${dayKey}::date`;
  if (rows.length) return Number(rows[0].count);
  const { start, end } = cairoDayRange(dayKey);
  return tx.prediction.count({ where: { userId, createdAt: { gte: start, lt: end } } });
}

/** Today's used King slots (Africa/Cairo day) for the /remaining endpoint (C1). */
export async function getDailyPredictionsUsed(userId: string, now: Date = new Date()): Promise<number> {
  return readDailyCount(prisma as unknown as Tx, userId, cairoDayKey(now));
}

export interface KingLeaderboardEntry {
  rank: number;
  userId: string;
  username: string | null;
  displayName: string | null;
  avatar: string | null;
  isVerified: boolean;
  isDeveloper: boolean;
  xp: number;
  identity: {
    isVerified: boolean;
    isDeveloper: boolean;
    badge: { key: string; title: string; accent: string; nameAr: string; nameEn: string } | null;
  };
}

export interface KingLeaderboardResult {
  mode: KingQueryMode;
  period: KingPeriod;
  entries: KingLeaderboardEntry[];
  me: { rank: number | null; xp: number; userId: string } | null;
}

export async function getKingLeaderboard(params: {
  clerkUserId: string;
  mode: KingQueryMode;
  period: KingPeriod;
  limit: number;
}): Promise<KingLeaderboardResult> {
  const me = await prisma.user.findFirst({
    where: { clerkUserId: params.clerkUserId },
    select: { id: true },
  });

  const periodBounds =
    params.period === 'day'
      ? cairoDayRange(cairoDayKey())
      : params.period === 'week'
        ? cairoWeekBounds()
        : null;
  const predictions = await prisma.prediction.findMany({
    where: {
      isCorrect: true,
      ...modeWhere(params.mode),
      ...(periodBounds ? kingWeekWhere(periodBounds) : {}),
    },
    select: {
      id: true,
      userId: true,
      apiMatchId: true,
      kingMode: true,
      predictedHomeScore: true,
      predictedAwayScore: true,
      settledHomeScore: true,
      settledAwayScore: true,
    },
  });

  // Exact rows that matched the exact scoreline earn EXACT_XP (3); exact rows
  // that missed the scoreline but got the winner/outcome right earn WINNER_XP (1).
  const finalScoreByMatch = new Map<number, { home: number | null; away: number | null }>();
  const exactRowsNeedingScore = predictions.filter(
    (p) => (p.kingMode === 'exact' || params.mode === 'exact') && (p.settledHomeScore == null || p.settledAwayScore == null),
  );
  if (exactRowsNeedingScore.length > 0) {
    const fixtures = await prisma.cachedFixture.findMany({
      where: { fixtureId: { in: [...new Set(exactRowsNeedingScore.map((p) => p.apiMatchId))] } },
      select: { fixtureId: true, homeScore: true, awayScore: true },
    });
    for (const f of fixtures) {
      finalScoreByMatch.set(f.fixtureId, { home: f.homeScore, away: f.awayScore });
    }
  }

  const xpByUser = new Map<string, number>();
  // When mode='all', legacy users who submitted both a winner and an exact row
  // for the same match should only earn the higher score for that match once.
  const bestByUserMatch = params.mode === 'all' ? new Map<string, number>() : null;
  for (const row of predictions) {
    const isExactRow = params.mode === 'exact' || row.kingMode === 'exact';
    let points = WINNER_XP;
    if (isExactRow) {
      const final =
        row.settledHomeScore != null && row.settledAwayScore != null
          ? { home: row.settledHomeScore, away: row.settledAwayScore }
          : finalScoreByMatch.get(row.apiMatchId);
      const hitExact =
        !final ||
        final.home == null ||
        final.away == null ||
        (final.home === row.predictedHomeScore && final.away === row.predictedAwayScore);
      points = hitExact ? EXACT_XP : WINNER_XP;
    }
    if (bestByUserMatch) {
      const key = `${row.userId}:${row.apiMatchId}`;
      const prev = bestByUserMatch.get(key) ?? 0;
      if (points > prev) {
        bestByUserMatch.set(key, points);
        xpByUser.set(row.userId, (xpByUser.get(row.userId) ?? 0) + (points - prev));
      }
    } else {
      xpByUser.set(row.userId, (xpByUser.get(row.userId) ?? 0) + points);
    }
  }

  const ranked = [...xpByUser.entries()]
    .map(([userId, xp]) => ({ userId, xp }))
    .sort((a, b) => b.xp - a.xp || a.userId.localeCompare(b.userId));

  const meXp = me ? (xpByUser.get(me.id) ?? 0) : 0;
  const meRank = me && meXp > 0 ? ranked.findIndex((row) => row.userId === me.id) + 1 : null;

  const top = ranked.slice(0, params.limit);
  const users = await prisma.user.findMany({
    where: { id: { in: top.map((row) => row.userId) } },
    select: { id: true, username: true, displayName: true, avatar: true, isVerified: true, isDeveloper: true },
  });
  const usersById = new Map(users.map((user) => [user.id, user]));
  const badges = await loadFeaturedBadges(users.map((user) => user.id));

  const entries: KingLeaderboardEntry[] = top.flatMap((row, index) => {
    const user = usersById.get(row.userId);
    if (!user) return [];
    return [{
      rank: index + 1,
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      avatar: user.avatar,
      isVerified: user.isVerified,
      isDeveloper: user.isDeveloper,
      xp: row.xp,
      identity: identityFor(user, badges),
    }];
  });

  return {
    mode: params.mode,
    period: params.period,
    entries,
    me: me
      ? { rank: meRank, xp: meXp, userId: me.id }
      : null,
  };
}

export type KingHistoryStatus = 'all' | 'correct' | 'wrong' | 'pending';

export interface KingHistoryItem {
  id: string;
  apiMatchId: number;
  predictionType: string;
  predictedHomeScore: number | null;
  predictedAwayScore: number | null;
  homeTeam: string | null;
  awayTeam: string | null;
  homeTeamLogo: string | null;
  awayTeamLogo: string | null;
  matchDate: string | null;
  leagueName: string | null;
  isCorrect: boolean | null;
  finalHomeScore: number | null;
  finalAwayScore: number | null;
  matchStatus: string | null;
  voided: boolean;
}

export interface KingHistoryResult {
  items: KingHistoryItem[];
  counts: Record<KingHistoryStatus | 'void', number>;
  hasMore: boolean;
}

function modeWhere(mode: KingQueryMode) {
  return mode === 'all' ? {} : { kingMode: mode };
}

const STATUS_WHERE: Record<Exclude<KingHistoryStatus, 'all'>, object> = {
  correct: { isCorrect: true },
  wrong: { isCorrect: false },
  pending: { isCorrect: null, voidedAt: null },
};

export async function getKingHistory(params: {
  clerkUserId: string;
  mode: KingQueryMode;
  status: KingHistoryStatus;
  page: number;
  limit: number;
}): Promise<KingHistoryResult> {
  const empty: KingHistoryResult = {
    items: [],
    counts: { all: 0, correct: 0, wrong: 0, pending: 0, void: 0 },
    hasMore: false,
  };
  const user = await prisma.user.findFirst({
    where: { clerkUserId: params.clerkUserId },
    select: { id: true },
  });
  if (!user) return empty;

  // Full history for this mode — never week-scoped. Weekly wipe was only a
  // filter; rows stay in the DB. The weekly leaderboard still uses cairoWeekBounds.
  const base = {
    userId: user.id,
    ...modeWhere(params.mode),
  };
  const where = params.status === 'all' ? base : { ...base, ...STATUS_WHERE[params.status] };

  const [rows, grouped, voided] = await Promise.all([
    prisma.prediction.findMany({
      where,
      orderBy: [{ matchDate: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      skip: params.page * params.limit,
      take: params.limit + 1,
    }),
    prisma.prediction.groupBy({ by: ['isCorrect'], where: base, _count: true }),
    prisma.prediction.count({ where: { ...base, isCorrect: null, voidedAt: { not: null } } }),
  ]);

  const counts = { ...empty.counts, void: voided };
  for (const row of grouped) {
    const n = row._count as number;
    counts.all += n;
    if (row.isCorrect === true) counts.correct += n;
    else if (row.isCorrect === false) counts.wrong += n;
    else counts.pending += n;
  }
  counts.pending = Math.max(0, counts.pending - voided);

  const page = rows.slice(0, params.limit);
  const needLive = page.filter((row) => row.settledHomeScore == null || row.settledAwayScore == null);
  const fixtures = needLive.length
    ? await prisma.cachedFixture.findMany({
        where: { fixtureId: { in: needLive.map((row) => row.apiMatchId) } },
        select: { fixtureId: true, homeScore: true, awayScore: true, status: true },
      })
    : [];
  const fixtureById = new Map(fixtures.map((f) => [f.fixtureId, f]));

  return {
    items: page.map((row) => {
      const fixture = fixtureById.get(row.apiMatchId);
      // Settled rows show the score they were judged on, not whatever the cache says now (E10).
      const snapshotted = row.settledHomeScore != null && row.settledAwayScore != null;
      return {
        id: row.id,
        apiMatchId: row.apiMatchId,
        predictionType: row.predictionType,
        predictedHomeScore: row.predictedHomeScore,
        predictedAwayScore: row.predictedAwayScore,
        homeTeam: row.homeTeam,
        awayTeam: row.awayTeam,
        homeTeamLogo: row.homeTeamLogo,
        awayTeamLogo: row.awayTeamLogo,
        matchDate: row.matchDate?.toISOString() ?? null,
        leagueName: row.leagueName,
        isCorrect: row.isCorrect,
        finalHomeScore: snapshotted ? row.settledHomeScore : (fixture?.homeScore ?? null),
        finalAwayScore: snapshotted ? row.settledAwayScore : (fixture?.awayScore ?? null),
        matchStatus: row.settledStatus ?? row.voidReason ?? fixture?.status ?? null,
        voided: row.voidedAt != null,
      };
    }),
    counts,
    hasMore: rows.length > params.limit,
  };
}

export { EXACT_XP, WINNER_XP };
