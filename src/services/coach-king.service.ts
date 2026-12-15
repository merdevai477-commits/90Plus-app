/**
 * King of Coaches — wallet, weekly squad, and the points leaderboard.
 * Scoring reads stored performances only. The pool and the match job live
 * next to this file.
 */

import fs from 'fs';
import path from 'path';
import { Prisma, type CoachKingGameweek } from '@prisma/client';
import prisma from '../lib/prisma';
import { logger } from '../utils/logger';
import {
  CK_DEFAULT_FORMATION,
  CK_FORMATION_KEYS,
  CK_WEEKLY_BUDGET_MILLI,
  COACH_KING_SLOTS,
  coachKingFormationSlots,
  coachKingRemainingMilli,
  coachKingSlot,
  coachKingSlotAccepts,
  formatCoachKingMoney,
  inspectCoachKingSquad,
  isCoachKingFormation,
  normalizeCoachKingFormation,
  type CkFormation,
  type CkLine,
  type CkSquadIssue,
} from './coach-king-scoring';
import { cairoDayKey, cairoDayRange, cairoWeekBounds } from './king-prediction-rules';
import { XP_VALUES } from './xp.service';
import {
  TSF_EUROPE_LEAGUE_KEYS,
  TSF_LEAGUES,
  tsfGameweekWindow,
  tsfPortraitUrl,
} from './top-scorers-five-scoring';
import {
  CK_LIST_CACHE_PREFIX,
  ensureCoachKingPool,
  refreshCoachKingPoolIfStale,
  syncCoachKingPool,
} from './coach-king-pool.service';
import { coachKingTimerVisible } from './coach-king-timer';
import { isSquadEditLocked, lineupsDiffer, nextConfirmedLock, performanceCountsForMember } from './squad-lock';
import { redisCacheService } from './redis-cache.service';

export type CkErrorCode =
  | CkSquadIssue
  | 'USER_NOT_FOUND'
  | 'SQUAD_LOCKED'
  | 'SLOT_LOCKED'
  | 'PLAYER_NOT_FOUND'
  | 'COACH_NOT_FOUND'
  | 'NOT_PLAYING_TODAY'
  | 'BAD_FORMATION';

export class CoachKingError extends Error {
  constructor(public readonly code: CkErrorCode, message: string) {
    super(message);
    this.name = 'CoachKingError';
  }
}

export type CkLanguage = 'ar' | 'en';

const LOGO = (teamId: number) =>
  `https://imagecache.365scores.com/image/upload/f_png,w_68,h_68,c_limit,q_auto:eco,dpr_2/v3/Competitors/${teamId}`;

const MIGRATION_FILE = path.join(process.cwd(), 'prisma/migrations/20261026030000_coach_king/migration.sql');
const SLOT_LOCK_MIGRATION_FILE = path.join(process.cwd(), 'prisma/migrations/20261026160000_coach_king_slot_lock/migration.sql');
const SQUAD_LOCK_MIGRATION_FILE = path.join(process.cwd(), 'prisma/migrations/20261112190000_squad_lock_7_days/migration.sql');
const QUARTER_MILLION_MIGRATION_FILE = path.join(process.cwd(), 'prisma/migrations/20261215220000_coach_king_quarter_million/migration.sql');
const DAILY_FORMATION_MIGRATION_FILE = path.join(process.cwd(), 'prisma/migrations/20261215230000_coach_king_daily_formations/migration.sql');

function migrationStatements(sql: string): string[] {
  const body = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  return body
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((statement) => {
      if (statement.startsWith('CREATE TYPE ')) {
        return `DO $$ BEGIN ${statement}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`;
      }
      if (statement.startsWith('CREATE TABLE ')) {
        return statement.replace('CREATE TABLE ', 'CREATE TABLE IF NOT EXISTS ');
      }
      if (statement.startsWith('CREATE UNIQUE INDEX ')) {
        return statement.replace('CREATE UNIQUE INDEX ', 'CREATE UNIQUE INDEX IF NOT EXISTS ');
      }
      if (statement.startsWith('CREATE INDEX ')) {
        return statement.replace('CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS ');
      }
      if (statement.startsWith('ALTER TABLE ')) {
        return `DO $$ BEGIN ${statement}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`;
      }
      return statement;
    });
}

let schemaReady: Promise<void> | null = null;
/** Skip slot-lock ALTER after a successful presence check (or apply). */
let slotLockColumnsReady = false;

async function ensureSlotLockColumns(): Promise<void> {
  if (slotLockColumnsReady) return;
  const cols = await prisma.$queryRawUnsafe<Array<{ attname: string }>>(
    `SELECT a.attname
     FROM pg_attribute a
     JOIN pg_class c ON c.oid = a.attrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname IN ('coach_king_squads', 'coach_king_squad_slots')
       AND a.attname IN ('coachLockedAt', 'coachPriceMilli', 'priceMilli', 'lockedAt')
       AND a.attnum > 0 AND NOT a.attisdropped`,
  );
  const names = new Set(cols.map((row) => row.attname));
  const present =
    names.has('coachLockedAt')
    && names.has('coachPriceMilli')
    && names.has('priceMilli')
    && names.has('lockedAt');
  if (!present) {
    for (const statement of migrationStatements(fs.readFileSync(SLOT_LOCK_MIGRATION_FILE, 'utf8'))) {
      await prisma.$executeRawUnsafe(statement);
    }
  }
  slotLockColumnsReady = true;
}

let squadLockReady = false;

async function ensureSquadLockColumns(): Promise<void> {
  if (squadLockReady) return;
  const cols = await prisma.$queryRawUnsafe<Array<{ attname: string }>>(
    `SELECT a.attname
     FROM pg_attribute a
     JOIN pg_class c ON c.oid = a.attrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'coach_king_squads'
       AND a.attname = 'unlocksAt'
       AND a.attnum > 0 AND NOT a.attisdropped`,
  );
  if (cols.length === 0) {
    for (const statement of migrationStatements(fs.readFileSync(SQUAD_LOCK_MIGRATION_FILE, 'utf8'))) {
      await prisma.$executeRawUnsafe(statement);
    }
    logger.info('[CoachKing] applied squad lock schema');
  }
  squadLockReady = true;
}

let quarterMillionReady = false;

async function ensureQuarterMillionScale(): Promise<void> {
  if (quarterMillionReady) return;
  const rows = await prisma.$queryRawUnsafe<Array<{ def: string | null }>>(
    `SELECT pg_get_expr(d.adbin, d.adrelid) AS def
     FROM pg_attrdef d
     JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
     JOIN pg_class c ON c.oid = d.adrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'coach_king_wallets'
       AND a.attname = 'balanceMilli'`,
  );
  if (rows[0]?.def !== '10000') {
    await prisma.$executeRawUnsafe(fs.readFileSync(QUARTER_MILLION_MIGRATION_FILE, 'utf8'));
    logger.info('[CoachKing] migrated money scale to 0.25M (hundredths of a million)');
  }
  quarterMillionReady = true;
}

let formationColumnReady = false;

async function ensureFormationColumn(): Promise<void> {
  if (formationColumnReady) return;
  const cols = await prisma.$queryRawUnsafe<Array<{ attname: string }>>(
    `SELECT a.attname
     FROM pg_attribute a
     JOIN pg_class c ON c.oid = a.attrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'coach_king_squads'
       AND a.attname = 'formation'
       AND a.attnum > 0 AND NOT a.attisdropped`,
  );
  if (cols.length === 0) {
    await prisma.$executeRawUnsafe(fs.readFileSync(DAILY_FORMATION_MIGRATION_FILE, 'utf8'));
    logger.info('[CoachKing] added formation column to coach_king_squads');
  }
  formationColumnReady = true;
}

/** Create the fantasy tables when this deploy's migration did not land. */
export function ensureCoachKingSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const rows = await prisma.$queryRawUnsafe<Array<{ reg: string | null }>>(
        `SELECT to_regclass('public.coach_king_players')::text AS reg`,
      );
      if (!rows[0]?.reg) {
        for (const statement of migrationStatements(fs.readFileSync(MIGRATION_FILE, 'utf8'))) {
          await prisma.$executeRawUnsafe(statement);
        }
        logger.info('[CoachKing] created missing fantasy tables');
      }
      await ensureSlotLockColumns();
      await ensureSquadLockColumns();
      await ensureQuarterMillionScale();
      await ensureFormationColumn();
    })().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}

function warmCoachKingPool(): void {
  void ensureCoachKingPool()
    .then(() => refreshCoachKingPoolIfStale())
    .catch((error) => {
      logger.warn(`[CoachKing] pool sync failed: ${(error as Error)?.message}`);
    });
}

function europeLeagueIds(): number[] {
  return TSF_EUROPE_LEAGUE_KEYS.map((key) => TSF_LEAGUES[key]!.competitionLeagueId);
}

const EUROPE_LEAGUE_KEY_BY_ID = new Map<number, string>(
  TSF_EUROPE_LEAGUE_KEYS.flatMap((key) => {
    const id = TSF_LEAGUES[key]?.competitionLeagueId;
    return id == null ? [] : [[id, key] as const];
  }),
);

function europeLeagueKey(leagueId: number): string | null {
  return EUROPE_LEAGUE_KEY_BY_ID.get(leagueId) ?? null;
}

const USER_SELECT = { id: true, displayName: true, username: true, avatar: true, level: true, isVerified: true, isDeveloper: true } as const;

async function requireUser(clerkUserId: string) {
  const user = await prisma.user.findFirst({
    where: { clerkUserId },
    select: USER_SELECT,
  });
  if (!user) throw new CoachKingError('USER_NOT_FOUND', 'User not found');
  return user;
}

/** Ensure a wallet row exists with a fresh 100M daily budget (unused balance never carries over). */
async function ensureWallet(userId: string) {
  return prisma.coachKingWallet.upsert({
    where: { userId },
    create: { userId, balanceMilli: CK_WEEKLY_BUDGET_MILLI },
    update: { balanceMilli: CK_WEEKLY_BUDGET_MILLI },
  });
}

const INACTIVE_MATCH_STATUSES = ['PST', 'CANC', 'ABD', 'AWD', 'WO'];
const OPEN_MATCH_STATUSES = new Set(['NS', 'TBD']);

/**
 * Daily Round key for Africa/Cairo calendar day (DST-aware via king-prediction-rules).
 * Uses `day-YYYY-MM-DD` so historical weekly rows (`YYYY-Www`) stay untouched.
 */
export function coachKingDailyKey(now: Date = new Date()): string {
  return `day-${cairoDayKey(now)}`;
}

/**
 * Idempotent daily round lookup/creation for the current Africa/Cairo calendar day.
 */
export async function ensureCoachKingGameweek(now: Date = new Date()): Promise<CoachKingGameweek> {
  const dayKey = cairoDayKey(now);
  const weekKey = `day-${dayKey}`;
  const existing = await prisma.coachKingGameweek.findUnique({ where: { weekKey } });
  if (existing) return existing;

  const { start, end } = cairoDayRange(dayKey);
  try {
    return await prisma.coachKingGameweek.create({
      data: { weekKey, startAt: start, endAt: end, lockAt: end },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return prisma.coachKingGameweek.findUniqueOrThrow({ where: { weekKey } });
    }
    throw error;
  }
}

/**
 * Idempotent server-side daily reset: retires any `isLive` squads from previous
 * days so they stay archived for history/rankings, and resets wallets to 100M.
 * Safe to call repeatedly and on server restart.
 */
let lastRetiredRoundId: string | null = null;
export async function retirePastDailyRounds(todayRound: CoachKingGameweek, _now: Date = new Date()): Promise<number> {
  if (lastRetiredRoundId === todayRound.id) return 0;
  const retired = await prisma.$transaction(async (tx) => {
    const res = await tx.coachKingSquad.updateMany({
      where: { isLive: true, gameweekId: { not: todayRound.id } },
      data: { isLive: false },
    });
    if (res.count > 0) {
      await tx.coachKingWallet.updateMany({
        data: { balanceMilli: CK_WEEKLY_BUDGET_MILLI },
      });
    }
    return res.count;
  });
  lastRetiredRoundId = todayRound.id;
  if (retired > 0) {
    invalidateBoard();
    logger.info(`[CoachKing] daily reset retired=${retired} round=${todayRound.weekKey}`);
  }
  return retired;
}

/**
 * Returns the set of teamIds playing a valid (non-postponed/cancelled) match
 * during `round` (today in Africa/Cairo), and which of those teams' matches
 * have already kicked off.
 */
export async function dailyTeamMatchStatus(
  round: CoachKingGameweek,
  now: Date = new Date(),
): Promise<{ playingTeamIds: Set<number>; startedTeamIds: Set<number> }> {
  const fixtures = await prisma.cachedFixture.findMany({
    where: {
      matchDate: { gte: round.startAt, lt: round.endAt },
      status: { notIn: INACTIVE_MATCH_STATUSES },
    },
    select: { homeTeamId: true, awayTeamId: true, matchDate: true, status: true },
  });
  const playingTeamIds = new Set<number>();
  const startedTeamIds = new Set<number>();
  for (const fx of fixtures) {
    playingTeamIds.add(fx.homeTeamId);
    playingTeamIds.add(fx.awayTeamId);
    const status = (fx.status ?? '').trim().toUpperCase();
    const kickedOff = fx.matchDate.getTime() <= now.getTime() || (status !== '' && !OPEN_MATCH_STATUSES.has(status));
    if (kickedOff) {
      startedTeamIds.add(fx.homeTeamId);
      startedTeamIds.add(fx.awayTeamId);
    }
  }
  return { playingTeamIds, startedTeamIds };
}

function displayName(row: { nameAr: string; nameEn: string | null }, lang: CkLanguage): string {
  return lang === 'en' && row.nameEn ? row.nameEn : row.nameAr;
}

function clubName(row: { clubNameAr: string; clubNameEn: string | null }, lang: CkLanguage): string {
  return lang === 'en' && row.clubNameEn ? row.clubNameEn : row.clubNameAr;
}

type PlayerRow = {
  id: string;
  leagueKey: string;
  nameAr: string;
  nameEn: string | null;
  clubNameAr: string;
  clubNameEn: string | null;
  teamId: number;
  photoUrl: string | null;
  position: string | null;
  line: CkLine;
  shirtNumber: number | null;
  priceMilli: number;
  externalPlayerId: number;
};

function playerDto(row: PlayerRow, lang: CkLanguage) {
  return {
    id: row.id,
    leagueKey: row.leagueKey,
    name: displayName(row, lang),
    nameAr: row.nameAr,
    nameEn: row.nameEn,
    club: clubName(row, lang),
    teamId: row.teamId,
    teamLogo: LOGO(row.teamId),
    photo: row.photoUrl || tsfPortraitUrl(row.externalPlayerId),
    position: row.position,
    line: row.line,
    shirtNumber: row.shirtNumber,
    priceMilli: row.priceMilli,
    priceLabel: formatCoachKingMoney(row.priceMilli),
    externalPlayerId: row.externalPlayerId,
  };
}

function coachDto(row: {
  id: string;
  leagueKey: string;
  nameAr: string;
  nameEn: string | null;
  clubNameAr: string;
  clubNameEn: string | null;
  teamId: number;
  photoUrl: string | null;
  priceMilli: number;
}, lang: CkLanguage) {
  return {
    id: row.id,
    leagueKey: row.leagueKey,
    name: displayName(row, lang),
    club: clubName(row, lang),
    teamId: row.teamId,
    teamLogo: LOGO(row.teamId),
    photo: row.photoUrl,
    priceMilli: row.priceMilli,
    priceLabel: formatCoachKingMoney(row.priceMilli),
  };
}

const LIST_TTL_MS = 2 * 60_000;
const LIST_LIMIT = 1000;

function searchWhere(q: string) {
  return q
    ? {
      OR: [
        { nameAr: { contains: q, mode: 'insensitive' as const } },
        { nameEn: { contains: q, mode: 'insensitive' as const } },
        { clubNameAr: { contains: q, mode: 'insensitive' as const } },
        { clubNameEn: { contains: q, mode: 'insensitive' as const } },
      ],
    }
    : {};
}

async function cachedList<T>(key: string | null, load: () => Promise<T[]>): Promise<T[]> {
  if (!key) return load();
  const hit = await redisCacheService.get<T[]>(key).catch(() => null);
  if (hit?.length) return hit;
  const rows = await load();
  if (rows.length) await redisCacheService.set(key, rows, LIST_TTL_MS).catch(() => undefined);
  return rows;
}

export async function listCoachKingPlayers(line: string, lang: CkLanguage, query: string, now: Date = new Date()) {
  await ensureCoachKingSchema();
  const wanted = line.toUpperCase();
  if (!['GK', 'DEF', 'MID', 'FWD'].includes(wanted)) {
    throw new CoachKingError('BAD_SLOT', 'Line is not available');
  }
  const round = await ensureCoachKingGameweek(now);
  const { playingTeamIds, startedTeamIds } = await dailyTeamMatchStatus(round, now);
  if (playingTeamIds.size === 0) return [];

  const q = query.trim();
  const rows = await cachedList(
    q ? null : `${CK_LIST_CACHE_PREFIX}daily:${round.weekKey}:players:${wanted}:${lang}`,
    async () => {
      if (await prisma.coachKingPlayer.count({ where: { line: wanted as CkLine, active: true } }) === 0) {
        await ensureCoachKingPool().catch((error) => {
          logger.warn(`[CoachKing] pool sync failed: ${(error as Error)?.message}`);
        });
      }
      const list = await prisma.coachKingPlayer.findMany({
        where: {
          active: true,
          line: wanted as CkLine,
          teamId: { in: [...playingTeamIds] },
          ...searchWhere(q),
        },
        orderBy: [{ priceMilli: 'desc' }, { nameAr: 'asc' }],
        take: LIST_LIMIT,
      });
      return list.map((row) => playerDto(row, lang));
    },
  );
  return rows.map((row) => ({ ...row, matchStarted: startedTeamIds.has(row.teamId) }));
}

export async function listCoachKingCoaches(lang: CkLanguage, query: string, now: Date = new Date()) {
  await ensureCoachKingSchema();
  const round = await ensureCoachKingGameweek(now);
  const { playingTeamIds, startedTeamIds } = await dailyTeamMatchStatus(round, now);
  if (playingTeamIds.size === 0) return [];

  const q = query.trim();
  const rows = await cachedList(
    q ? null : `${CK_LIST_CACHE_PREFIX}daily:${round.weekKey}:coaches:${lang}`,
    async () => {
      if (await prisma.coachKingCoach.count({ where: { active: true } }) === 0) {
        await ensureCoachKingPool().catch((error) => {
          logger.warn(`[CoachKing] pool sync failed: ${(error as Error)?.message}`);
        });
      }
      const list = await prisma.coachKingCoach.findMany({
        where: {
          active: true,
          teamId: { in: [...playingTeamIds] },
          ...searchWhere(q),
        },
        orderBy: [{ priceMilli: 'desc' }, { nameAr: 'asc' }],
        take: LIST_LIMIT,
      });
      return list.map((row) => coachDto(row, lang));
    },
  );
  return rows.map((row) => ({ ...row, matchStarted: startedTeamIds.has(row.teamId) }));
}

const SQUAD_INCLUDE = { coach: true, slots: { include: { player: true } } } as const;

type LoadedSquad = Prisma.CoachKingSquadGetPayload<{ include: typeof SQUAD_INCLUDE }>;

function slotCost(slot: { priceMilli: number; player: { priceMilli: number } }): number {
  return slot.priceMilli > 0 ? slot.priceMilli : slot.player.priceMilli;
}

function coachCost(squad: { coachPriceMilli: number; coach: { priceMilli: number } | null }): number {
  if (!squad.coach) return 0;
  return squad.coachPriceMilli > 0 ? squad.coachPriceMilli : squad.coach.priceMilli;
}

function squadCost(squad: LoadedSquad | null): number {
  if (!squad) return 0;
  return squad.slots.reduce((sum, slot) => sum + slotCost(slot), 0) + coachCost(squad);
}

/** Daily competition: each Cairo day starts with a clean empty squad. Past rounds stay in DB for history. */
async function loadSquad(userId: string, gameweek: CoachKingGameweek, _now: Date = new Date()): Promise<LoadedSquad | null> {
  return prisma.coachKingSquad.findUnique({
    where: { userId_gameweekId: { userId, gameweekId: gameweek.id } },
    include: SQUAD_INCLUDE,
  });
}

/** Daily competition never carries over yesterday's squad; retires old live squads idempotently. */
export async function carryOverCoachKingSquads(gameweek: CoachKingGameweek, now: Date = new Date()): Promise<number> {
  return retirePastDailyRounds(gameweek, now);
}

type CkScoreMember = {
  playerId: string | null;
  coachId: string | null;
  teamId?: number | null;
  selectedAt: Date;
  removedAt: Date | null;
  legacyThrough: Date | null;
};

type CkPredPointsResult = { total: number; week: number };

/**
 * Correct King of Predictions ('winner') picks on matches of confirmed Coach King
 * squad players. Each match is counted at most once per user even when multiple
 * players from the same club are in the squad.
 */
async function predictionPointsByUser(
  squads: Array<{ userId: string; gameweekId: string; members: CkScoreMember[] }>,
  current: CoachKingGameweek,
  db: Pick<typeof prisma, 'prediction' | 'cachedFixture'> = prisma,
): Promise<Map<string, CkPredPointsResult>> {
  const result = new Map<string, CkPredPointsResult>();
  if (squads.length === 0) return result;

  const userIds = [...new Set(squads.map((s) => s.userId))];
  const preds = await db.prediction.findMany({
    where: {
      userId: { in: userIds },
      kingMode: 'winner',
      isCorrect: true,
      voidedAt: null,
    },
    select: { userId: true, apiMatchId: true, createdAt: true },
  });
  if (preds.length === 0) return result;

  const matchIds = [...new Set(preds.map((p) => p.apiMatchId))];
  const fixtures = await db.cachedFixture.findMany({
    where: {
      fixtureId: { in: matchIds },
      leagueId: { in: europeLeagueIds() },
    },
    select: { fixtureId: true, homeTeamId: true, awayTeamId: true, matchDate: true },
  });
  const fixtureById = new Map(fixtures.map((f) => [f.fixtureId, f]));
  const predsByUser = new Map<string, typeof preds>();
  for (const p of preds) {
    const list = predsByUser.get(p.userId);
    if (list) list.push(p);
    else predsByUser.set(p.userId, [p]);
  }

  const perCorrect = XP_VALUES.PREDICTION_WINNER;
  for (const squad of squads) {
    const userPreds = predsByUser.get(squad.userId);
    if (!userPreds?.length) continue;
    const playerMembers = squad.members.filter((m) => m.playerId != null && m.teamId != null);
    if (playerMembers.length === 0) continue;

    let total = 0;
    let week = 0;
    const seenMatches = new Set<number>();
    for (const pred of userPreds) {
      if (seenMatches.has(pred.apiMatchId)) continue;
      const fx = fixtureById.get(pred.apiMatchId);
      if (!fx) continue;
      const inCurrentWeek = fx.matchDate >= current.startAt && fx.matchDate < current.endAt;
      const fxGameweekId = inCurrentWeek ? current.id : squad.gameweekId;
      const matched = playerMembers.some(
        (member) =>
          (member.teamId === fx.homeTeamId || member.teamId === fx.awayTeamId)
          && performanceCountsForMember(
            { kickoffAt: fx.matchDate, createdAt: pred.createdAt, gameweekId: fxGameweekId },
            member,
            squad.gameweekId,
          ),
      );
      if (!matched) continue;
      seenMatches.add(pred.apiMatchId);
      total += perCorrect;
      if (inCurrentWeek) week += perCorrect;
    }

    const prev = result.get(squad.userId);
    if (prev) {
      prev.total += total;
      prev.week += week;
    } else {
      result.set(squad.userId, { total, week });
    }
  }
  return result;
}

/** Week points a confirmed membership actually earned. Draft slots score nothing. */
async function pointsByPlayer(gameweekId: string, members: CkScoreMember[]) {
  const playerIds = members.map((member) => member.playerId).filter((id): id is string => id != null);
  const coachIds = members.map((member) => member.coachId).filter((id): id is string => id != null);
  const [playerRows, coachRows] = await Promise.all([
    playerIds.length
      ? prisma.coachKingPerformance.findMany({
        where: { gameweekId, playerId: { in: playerIds } },
        select: { playerId: true, points: true, fixtureDate: true, createdAt: true },
      })
      : Promise.resolve([]),
    coachIds.length
      ? prisma.coachKingCoachScore.findMany({
        where: { gameweekId, coachId: { in: coachIds } },
        select: { coachId: true, points: true, fixtureDate: true, createdAt: true },
      })
      : Promise.resolve([]),
  ]);
  const players = new Map<string, number>();
  for (const row of playerRows) {
    const counted = members.some((member) => member.playerId === row.playerId && performanceCountsForMember(
      { kickoffAt: row.fixtureDate, createdAt: row.createdAt, gameweekId },
      member,
      gameweekId,
    ));
    if (!counted) continue;
    players.set(row.playerId, (players.get(row.playerId) ?? 0) + row.points);
  }
  let coach = 0;
  for (const row of coachRows) {
    const counted = members.some((member) => member.coachId === row.coachId && performanceCountsForMember(
      { kickoffAt: row.fixtureDate, createdAt: row.createdAt, gameweekId },
      member,
      gameweekId,
    ));
    if (counted) coach += row.points;
  }
  return { players, coach };
}

type CkOpenMember = { slotKey: string | null; playerId: string | null; coachId: string | null };

function squadDirty(squad: LoadedSquad, members: CkOpenMember[]): boolean {
  const before = [
    ...members.filter((member) => member.slotKey).map((member) => ({ slotKey: member.slotKey as string, id: member.playerId })),
    { slotKey: 'coach', id: members.find((member) => member.slotKey == null)?.coachId ?? null },
  ];
  const after = [
    ...squad.slots.map((slot) => ({ slotKey: slot.slotKey, id: slot.playerId as string | null })),
    { slotKey: 'coach', id: squad.coachId },
  ];
  return lineupsDiffer(before, after);
}

function squadDto(
  squad: LoadedSquad | null,
  _gameweek: CoachKingGameweek,
  lang: CkLanguage,
  scores: Awaited<ReturnType<typeof pointsByPlayer>>,
  _now: Date = new Date(),
  members: CkOpenMember[] = [],
  predictionPoints = 0,
  startedTeamIds: ReadonlySet<number> = new Set(),
) {
  const formation = normalizeCoachKingFormation(squad?.formation);
  const scoringPlayers = new Set(members.map((member) => member.playerId).filter((id): id is string => id != null));
  const scoringCoach = members.some((member) => member.slotKey == null && member.coachId != null && member.coachId === squad?.coachId);
  const playerPoints = (squad?.slots ?? []).reduce((sum, slot) => {
    if (!scoringPlayers.has(slot.playerId) && squad?.confirmedAt) return sum;
    return sum + (scores.players.get(slot.playerId) ?? 0);
  }, 0);
  const squadBasePoints = squad?.confirmedAt ? playerPoints + (scoringCoach || !squad?.coachId ? (squad?.coachId ? scores.coach : 0) : 0) : 0;
  return {
    formation,
    confirmed: squad?.confirmedAt != null,
    spentMilli: squadCost(squad),
    points: squadBasePoints + (squad?.confirmedAt ? predictionPoints : 0),
    predictionPoints: squad?.confirmedAt ? predictionPoints : 0,
    lockedUntil: null,
    dirty: false,
    readyToEdit: true,
    coach: squad?.coach
      ? {
        ...coachDto(squad.coach, lang),
        pricePaidMilli: coachCost(squad),
        locked: startedTeamIds.has(squad.coach.teamId),
        points: scores.coach,
      }
      : null,
    slots: (squad?.slots ?? []).map((slot) => ({
      slotKey: slot.slotKey,
      label: coachKingSlot(slot.slotKey, formation)?.label ?? slot.slotKey,
      locked: startedTeamIds.has(slot.player.teamId),
      pricePaidMilli: slotCost(slot),
      points: scores.players.get(slot.playerId) ?? 0,
      player: playerDto(slot.player, lang),
    })),
  };
}

export async function getCoachKingHome(clerkUserId: string, lang: CkLanguage, now: Date = new Date()) {
  await ensureCoachKingSchema();
  warmCoachKingPool();
  const user = await requireUser(clerkUserId);
  const [wallet, gameweek] = await Promise.all([
    ensureWallet(user.id),
    ensureCoachKingGameweek(now),
  ]);
  await retirePastDailyRounds(gameweek, now).catch(() => 0);
  const [squad, teamStatus] = await Promise.all([
    loadSquad(user.id, gameweek, now),
    dailyTeamMatchStatus(gameweek, now),
  ]);
  const rawMembers = squad
    ? await prisma.coachKingMembership.findMany({
      where: { squadId: squad.id, removedAt: null },
      select: {
        slotKey: true,
        playerId: true,
        coachId: true,
        selectedAt: true,
        removedAt: true,
        legacyThrough: true,
        player: { select: { teamId: true } },
      },
    })
    : [];
  const members = rawMembers.map((m) => ({
    slotKey: m.slotKey,
    playerId: m.playerId,
    coachId: m.coachId,
    teamId: m.player?.teamId ?? null,
    selectedAt: m.selectedAt,
    removedAt: m.removedAt,
    legacyThrough: m.legacyThrough,
  }));
  const [scores, predMap, board] = await Promise.all([
    pointsByPlayer(gameweek.id, members),
    squad?.confirmedAt
      ? predictionPointsByUser([{ userId: user.id, gameweekId: squad.gameweekId, members }], gameweek)
      : Promise.resolve(new Map<string, CkPredPointsResult>()),
    cachedBoard(now).catch((error) => {
      logger.warn(`[CoachKing] rank skipped: ${(error as Error)?.message}`);
      return null;
    }),
  ]);
  const predictionPoints = predMap.get(user.id)?.week ?? 0;
  const reserved = squadCost(squad);
  const remaining = coachKingRemainingMilli(wallet.balanceMilli, reserved);
  const picksOpen = now < gameweek.endAt;

  return {
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName || user.username,
      avatar: user.avatar,
      level: user.level,
      rank: board?.all.find((row) => row.userId === user.id)?.rank ?? null,
    },
    wallet: {
      balanceMilli: wallet.balanceMilli,
      remainingMilli: remaining,
      balanceLabel: formatCoachKingMoney(wallet.balanceMilli),
      remainingLabel: formatCoachKingMoney(remaining),
    },
    gameweek: {
      id: gameweek.id,
      weekKey: gameweek.weekKey,
      dayKey: cairoDayKey(now),
      startAt: gameweek.startAt.toISOString(),
      endAt: gameweek.endAt.toISOString(),
      status: gameweek.status,
      locked: !picksOpen,
      showTimer: coachKingTimerVisible(picksOpen),
      playingTeamsCount: teamStatus.playingTeamIds.size,
    },
    squad: squadDto(squad, gameweek, lang, scores, now, members, predictionPoints, teamStatus.startedTeamIds),
  };
}

async function openSquad(userId: string, gameweek: CoachKingGameweek, now: Date): Promise<LoadedSquad> {
  const existing = await loadSquad(userId, gameweek, now);
  if (existing) return existing;
  try {
    await prisma.coachKingSquad.create({ data: { userId, gameweekId: gameweek.id, isLive: true } });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
  }
  return prisma.coachKingSquad.findUniqueOrThrow({
    where: { userId_gameweekId: { userId, gameweekId: gameweek.id } },
    include: SQUAD_INCLUDE,
  });
}

function draftOf(squad: LoadedSquad) {
  return squad.slots.map((slot) => ({
    slotKey: slot.slotKey,
    playerId: slot.playerId,
    line: slot.player.line as CkLine,
    teamId: slot.player.teamId,
    priceMilli: slotCost(slot),
  }));
}

/**
 * Switch formation for today's daily squad (4-3-3, 4-4-2, 3-5-2, 4-2-3-1).
 * Slots that don't exist in the new formation are cleared unless their club's
 * match has already kicked off today.
 */
export async function setCoachKingFormation(
  clerkUserId: string,
  formationRaw: string,
  lang: CkLanguage,
  now: Date = new Date(),
) {
  await ensureCoachKingSchema();
  if (!isCoachKingFormation(formationRaw)) {
    throw new CoachKingError('BAD_FORMATION', 'Unsupported formation');
  }
  const formation: CkFormation = formationRaw;
  const user = await requireUser(clerkUserId);
  const gameweek = await ensureCoachKingGameweek(now);
  const [squad, teamStatus] = await Promise.all([
    openSquad(user.id, gameweek, now),
    dailyTeamMatchStatus(gameweek, now),
  ]);
  if (normalizeCoachKingFormation(squad.formation) === formation) {
    return getCoachKingHome(clerkUserId, lang, now);
  }

  const allowedKeys = new Set(CK_FORMATION_KEYS[formation]);
  const toRemove = squad.slots.filter((slot) => !allowedKeys.has(slot.slotKey));
  for (const slot of toRemove) {
    if (teamStatus.startedTeamIds.has(slot.player.teamId)) {
      throw new CoachKingError('MATCH_STARTED', 'Cannot drop a player whose match has already started');
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM "coach_king_squads" WHERE id = ${squad.id} FOR UPDATE`;
    if (toRemove.length > 0) {
      const removeKeys = toRemove.map((s) => s.slotKey);
      await tx.coachKingSquadSlot.deleteMany({
        where: { squadId: squad.id, slotKey: { in: removeKeys } },
      });
      await tx.coachKingMembership.updateMany({
        where: { squadId: squad.id, slotKey: { in: removeKeys }, removedAt: null },
        data: { removedAt: now },
      });
    }
    const keptCost = squad.slots
      .filter((slot) => allowedKeys.has(slot.slotKey))
      .reduce((sum, slot) => sum + slotCost(slot), 0) + coachCost(squad);
    await tx.coachKingSquad.update({
      where: { id: squad.id },
      data: { formation, spentMilli: keptCost },
    });
  });

  invalidateBoard();
  return getCoachKingHome(clerkUserId, lang, now);
}

/** Daily pick: only players playing today before kickoff. Immediately confirmed & locks at kickoff. */
export async function pickCoachKingSlot(
  clerkUserId: string,
  input: { slotKey: string; playerId: string },
  lang: CkLanguage,
  now: Date = new Date(),
) {
  await ensureCoachKingSchema();
  const user = await requireUser(clerkUserId);
  const [wallet, gameweek] = await Promise.all([ensureWallet(user.id), ensureCoachKingGameweek(now)]);
  const [squad, teamStatus] = await Promise.all([
    openSquad(user.id, gameweek, now),
    dailyTeamMatchStatus(gameweek, now),
  ]);
  const formation = normalizeCoachKingFormation(squad.formation);
  const spec = coachKingSlot(input.slotKey, formation);
  if (!spec) throw new CoachKingError('BAD_SLOT', 'Unknown slot for this formation');

  const player = await prisma.coachKingPlayer.findFirst({ where: { id: input.playerId, active: true } });
  if (!player) throw new CoachKingError('PLAYER_NOT_FOUND', 'Player is not in the pool');
  if (player.line !== spec.line || !coachKingSlotAccepts(spec.key, player.position)) {
    throw new CoachKingError('WRONG_LINE', 'Player does not fit this slot');
  }
  if (!teamStatus.playingTeamIds.has(player.teamId)) {
    throw new CoachKingError('NOT_PLAYING_TODAY', 'Player does not have a match today');
  }
  if (teamStatus.startedTeamIds.has(player.teamId)) {
    throw new CoachKingError('MATCH_STARTED', 'Player match has already started');
  }

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM "coach_king_squads" WHERE id = ${squad.id} FOR UPDATE`;
    const lockedRows = await tx.$queryRaw<Array<{
      playerId: string;
      lockedAt: Date | null;
      priceMilli: number;
      teamId: number;
    }>>`
      SELECT s."playerId", s."lockedAt", s."priceMilli", p."teamId"
      FROM "coach_king_squad_slots" s
      JOIN "coach_king_players" p ON p.id = s."playerId"
      WHERE s."squadId" = ${squad.id} AND s."slotKey" = ${spec.key}
      FOR UPDATE OF s
    `;
    const current = lockedRows[0] ?? null;
    if (current && teamStatus.startedTeamIds.has(current.teamId)) {
      throw new CoachKingError('SLOT_LOCKED', 'This slot is locked because the match has started');
    }

    const keepPrice = current?.playerId === player.id;
    const priceMilli = keepPrice && current
      ? (current.priceMilli > 0 ? current.priceMilli : player.priceMilli)
      : player.priceMilli;
    const next = draftOf(squad).filter((slot) => slot.slotKey !== spec.key);
    next.push({ slotKey: spec.key, playerId: player.id, line: player.line as CkLine, teamId: player.teamId, priceMilli });
    const check = inspectCoachKingSquad({
      slots: next,
      formation,
      coachPriceMilli: squad.coach ? coachCost(squad) : null,
      coachTeamId: squad.coach?.teamId ?? null,
      balanceMilli: wallet.balanceMilli,
      startedTeamIds: new Set(),
      requireComplete: false,
    });
    if (!check.ok) throw new CoachKingError(check.code, 'Pick was rejected');

    await tx.coachKingSquadSlot.upsert({
      where: { squadId_slotKey: { squadId: squad.id, slotKey: spec.key } },
      create: { squadId: squad.id, slotKey: spec.key, playerId: player.id, priceMilli, lockedAt: null },
      update: { playerId: player.id, priceMilli, lockedAt: null },
    });
    // Sync scoring membership immediately in daily mode.
    await tx.coachKingMembership.updateMany({
      where: { squadId: squad.id, slotKey: spec.key, removedAt: null, playerId: { not: player.id } },
      data: { removedAt: now },
    });
    const activeMember = await tx.coachKingMembership.findFirst({
      where: { squadId: squad.id, slotKey: spec.key, playerId: player.id, removedAt: null },
      select: { id: true },
    });
    if (!activeMember) {
      await tx.coachKingMembership.create({
        data: {
          squadId: squad.id,
          slotKey: spec.key,
          playerId: player.id,
          selectedAt: now,
          priceMilli,
        },
      });
    }
    await tx.coachKingSquad.update({
      where: { id: squad.id },
      data: {
        spentMilli: check.spentMilli,
        confirmedAt: squad.confirmedAt ?? now,
        unlocksAt: null,
      },
    });
  });
  invalidateBoard();
  return getCoachKingHome(clerkUserId, lang, now);
}

/** Daily head coach pick: only coaches playing today before kickoff. */
export async function pickCoachKingCoach(clerkUserId: string, coachId: string, lang: CkLanguage, now: Date = new Date()) {
  await ensureCoachKingSchema();
  const user = await requireUser(clerkUserId);
  const [wallet, gameweek] = await Promise.all([ensureWallet(user.id), ensureCoachKingGameweek(now)]);
  const [squad, teamStatus] = await Promise.all([
    openSquad(user.id, gameweek, now),
    dailyTeamMatchStatus(gameweek, now),
  ]);
  const coach = await prisma.coachKingCoach.findFirst({ where: { id: coachId, active: true } });
  if (!coach) throw new CoachKingError('COACH_NOT_FOUND', 'Coach is not in the pool');
  if (!teamStatus.playingTeamIds.has(coach.teamId)) {
    throw new CoachKingError('NOT_PLAYING_TODAY', 'Coach does not have a match today');
  }
  if (teamStatus.startedTeamIds.has(coach.teamId)) {
    throw new CoachKingError('MATCH_STARTED', 'Coach match has already started');
  }
  if (squad.coach && teamStatus.startedTeamIds.has(squad.coach.teamId)) {
    throw new CoachKingError('SLOT_LOCKED', 'Coach is locked because the match has started');
  }

  const formation = normalizeCoachKingFormation(squad.formation);
  const priceMilli = squad.coachId === coach.id ? coachCost(squad) : coach.priceMilli;
  const check = inspectCoachKingSquad({
    slots: draftOf(squad),
    formation,
    coachPriceMilli: priceMilli,
    coachTeamId: coach.teamId,
    balanceMilli: wallet.balanceMilli,
    startedTeamIds: new Set(),
    requireComplete: false,
  });
  if (!check.ok) throw new CoachKingError(check.code, 'Pick was rejected');

  await prisma.$transaction(async (tx) => {
    await tx.coachKingSquad.update({
      where: { id: squad.id },
      data: {
        coachId: coach.id,
        coachPriceMilli: priceMilli,
        coachLockedAt: null,
        spentMilli: check.spentMilli,
        confirmedAt: squad.confirmedAt ?? now,
        unlocksAt: null,
      },
    });
    await tx.coachKingMembership.updateMany({
      where: { squadId: squad.id, slotKey: null, removedAt: null, coachId: { not: coach.id } },
      data: { removedAt: now },
    });
    const activeCoach = await tx.coachKingMembership.findFirst({
      where: { squadId: squad.id, slotKey: null, coachId: coach.id, removedAt: null },
      select: { id: true },
    });
    if (!activeCoach) {
      await tx.coachKingMembership.create({
        data: {
          squadId: squad.id,
          coachId: coach.id,
          selectedAt: now,
          priceMilli,
        },
      });
    }
  });
  invalidateBoard();
  return getCoachKingHome(clerkUserId, lang, now);
}

/** Commit the draft. An identical lineup does not start a new 7-day lock. */
export async function confirmCoachKingSquad(clerkUserId: string, lang: CkLanguage, now: Date = new Date()) {
  await ensureCoachKingSchema();
  const user = await requireUser(clerkUserId);
  const [wallet, gameweek] = await Promise.all([ensureWallet(user.id), ensureCoachKingGameweek(now)]);
  const squad = await openSquad(user.id, gameweek, now);
  const members = await prisma.coachKingMembership.findMany({
    where: { squadId: squad.id, removedAt: null },
    select: { id: true, slotKey: true, playerId: true, coachId: true, priceMilli: true },
  });
  const before = [
    ...members.filter((member) => member.slotKey).map((member) => ({ slotKey: member.slotKey as string, id: member.playerId })),
    { slotKey: 'coach', id: members.find((member) => member.slotKey == null)?.coachId ?? null },
  ];
  const after = [
    ...squad.slots.map((slot) => ({ slotKey: slot.slotKey, id: slot.playerId as string | null })),
    { slotKey: 'coach', id: squad.coachId },
  ];
  const changed = lineupsDiffer(before, after);
  if (!changed) return getCoachKingHome(clerkUserId, lang, now);
  if (isSquadEditLocked(squad.unlocksAt, now)) throw new CoachKingError('SQUAD_LOCKED', 'Your squad is locked');
  const next = nextConfirmedLock(
    { confirmedAt: squad.confirmedAt, unlocksAt: squad.unlocksAt, version: squad.version },
    changed,
    now,
  );
  if (!next.ok) throw new CoachKingError('SQUAD_LOCKED', 'Your squad is locked');
  if (changed) {
    const check = inspectCoachKingSquad({
      slots: draftOf(squad),
      coachPriceMilli: squad.coach ? coachCost(squad) : null,
      coachTeamId: squad.coach?.teamId ?? null,
      balanceMilli: wallet.balanceMilli,
      startedTeamIds: new Set(),
      requireComplete: false,
    });
    if (!check.ok) throw new CoachKingError(check.code, 'Pick was rejected');
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.coachKingSquad.updateMany({
        where: { id: squad.id, version: squad.version },
        data: { version: next.version, confirmedAt: next.confirmedAt, unlocksAt: next.unlocksAt, spentMilli: check.spentMilli },
      });
      if (claimed.count === 0) {
        logger.info('[fantasy.confirm.conflict] mode=coach-king');
        throw new CoachKingError('SQUAD_LOCKED', 'Your squad changed. Try again');
      }
      const keep = new Map(squad.slots.map((slot) => [slot.slotKey, slot]));
      for (const member of members) {
        if (member.slotKey == null) {
          if (member.coachId === squad.coachId) continue;
        } else if (keep.get(member.slotKey)?.playerId === member.playerId) {
          keep.delete(member.slotKey);
          continue;
        }
        await tx.coachKingMembership.update({ where: { id: member.id }, data: { removedAt: now } });
      }
      for (const slot of keep.values()) {
        await tx.coachKingMembership.create({
          data: {
            squadId: squad.id,
            slotKey: slot.slotKey,
            playerId: slot.playerId,
            selectedAt: now,
            priceMilli: slotCost(slot),
          },
        });
      }
      const coachMember = members.find((member) => member.slotKey == null);
      if (squad.coachId && coachMember?.coachId !== squad.coachId) {
        await tx.coachKingMembership.create({
          data: {
            squadId: squad.id,
            coachId: squad.coachId,
            selectedAt: now,
            priceMilli: coachCost(squad),
          },
        });
      }
    });
  }
  invalidateBoard();
  return getCoachKingHome(clerkUserId, lang, now);
}

/** Anyone's lineup for the ranking: this week, or their last confirmed one. */
export async function getCoachKingUserSquad(userId: string, lang: CkLanguage, now: Date = new Date()) {
  await ensureCoachKingSchema();
  const user = await prisma.user.findUnique({ where: { id: userId }, select: USER_SELECT });
  if (!user) throw new CoachKingError('USER_NOT_FOUND', 'User not found');
  const gameweek = await ensureCoachKingGameweek(now);
  const squad = await prisma.coachKingSquad.findFirst({
    where: { userId, isLive: true },
    include: {
      ...SQUAD_INCLUDE,
      gameweek: true,
      memberships: { where: { removedAt: null }, include: { player: { select: { teamId: true } } } },
    },
  });
  const scoreMembers = (squad?.memberships ?? []).map((m) => ({
    slotKey: m.slotKey,
    playerId: m.playerId,
    coachId: m.coachId,
    teamId: m.player?.teamId ?? null,
    selectedAt: m.selectedAt,
    removedAt: m.removedAt,
    legacyThrough: m.legacyThrough,
  }));
  const [scores, predMap, board] = await Promise.all([
    squad
      ? pointsByPlayer(gameweek.id, scoreMembers)
      : Promise.resolve({ players: new Map<string, number>(), coach: 0 }),
    squad?.confirmedAt
      ? predictionPointsByUser([{ userId: user.id, gameweekId: squad.gameweekId, members: scoreMembers }], gameweek)
      : Promise.resolve(new Map<string, CkPredPointsResult>()),
    cachedBoard(now).catch(() => null),
  ]);
  const predictionPoints = predMap.get(user.id)?.week ?? 0;
  const overall = board?.all.find((row) => row.userId === user.id) ?? null;
  return {
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName || user.username,
      avatar: user.avatar,
      level: user.level,
      rank: overall?.rank ?? null,
      points: overall?.points ?? 0,
      weekPoints: overall?.weekPoints ?? 0,
    },
    gameweek: squad ? { id: squad.gameweek.id, weekKey: squad.gameweek.weekKey, current: squad.gameweekId === gameweek.id } : null,
    squad: squad ? squadDto(squad, squad.gameweek, lang, scores, now, scoreMembers, predictionPoints) : null,
  };
}

/**
 * True when `apiMatchId` is a fixture in the current Coach King gameweek
 * involving at least one club from the user's completed 11-player squad.
 * Used by King of Predictions to allow predicting squad matches outside the top-10 slate.
 */
export async function isUserCoachKingSquadFixture(
  userId: string,
  apiMatchId: number,
  now: Date = new Date(),
): Promise<boolean> {
  await ensureCoachKingSchema();
  const gameweek = await ensureCoachKingGameweek(now);
  const squad = await loadSquad(userId, gameweek, now);
  if (!squad || squad.slots.length < COACH_KING_SLOTS.length) return false;

  const teamIds = [...new Set(squad.slots.map((slot) => slot.player.teamId))];
  if (teamIds.length === 0) return false;

  const match = await prisma.cachedFixture.findFirst({
    where: {
      fixtureId: apiMatchId,
      matchDate: { gte: gameweek.startAt, lt: gameweek.endAt },
      OR: [{ homeTeamId: { in: teamIds } }, { awayTeamId: { in: teamIds } }],
    },
    select: { fixtureId: true },
  });
  return match != null;
}

export async function listCoachKingFixtures(clerkUserId: string, _lang: CkLanguage, now: Date = new Date()) {
  const user = await requireUser(clerkUserId);
  const gameweek = await ensureCoachKingGameweek(now);
  const squad = await loadSquad(user.id, gameweek, now);
  // Fixtures are only shown once the user has completed their 11-player daily squad,
  // and only for clubs represented by those 11 selected players today.
  if (!squad || squad.slots.length < COACH_KING_SLOTS.length) return [];

  const teamIds = [...new Set(squad.slots.map((slot) => slot.player.teamId))];
  if (teamIds.length === 0) return [];

  const rows = await prisma.cachedFixture.findMany({
    where: {
      matchDate: { gte: gameweek.startAt, lt: gameweek.endAt },
      OR: [{ homeTeamId: { in: teamIds } }, { awayTeamId: { in: teamIds } }],
    },
    orderBy: { matchDate: 'asc' },
    take: 40,
  });
  const scored = await prisma.coachKingFixture.findMany({
    where: { gameweekId: gameweek.id, fixtureId: { in: rows.map((row) => row.fixtureId) } },
  });
  const scoredById = new Map(scored.map((row) => [row.fixtureId, row]));

  return rows.map((row) => {
    const done = scoredById.get(row.fixtureId);
    return {
      fixtureId: row.fixtureId,
      kickoffAt: row.matchDate.toISOString(),
      status: done?.status ?? row.status,
      elapsed: row.elapsed ?? null,
      homeTeamId: row.homeTeamId,
      awayTeamId: row.awayTeamId,
      homeName: done?.homeTeamName || row.homeTeamName,
      awayName: done?.awayTeamName || row.awayTeamName,
      homeLogo: row.homeTeamLogo || LOGO(row.homeTeamId),
      awayLogo: row.awayTeamLogo || LOGO(row.awayTeamId),
      homeScore: done?.homeScore ?? row.homeScore ?? null,
      awayScore: done?.awayScore ?? row.awayScore ?? null,
      leagueKey: europeLeagueKey(row.leagueId),
      leagueName: row.leagueName ?? null,
    };
  });
}

/** Past daily rounds for the current user so historical performance is always preserved and viewable. */
export async function getCoachKingHistory(
  clerkUserId: string,
  _lang: CkLanguage,
  limit = 14,
  now: Date = new Date(),
) {
  await ensureCoachKingSchema();
  const user = await requireUser(clerkUserId);
  const today = await ensureCoachKingGameweek(now);
  const squads = await prisma.coachKingSquad.findMany({
    where: { userId: user.id, confirmedAt: { not: null } },
    orderBy: { createdAt: 'desc' },
    take: Math.min(30, Math.max(1, limit)),
    include: {
      gameweek: true,
      slots: { include: { player: { select: { id: true, teamId: true } } } },
    },
  });
  if (squads.length === 0) return [];

  const gwIds = squads.map((s) => s.gameweekId);
  const [perfs, coachScores, preds] = await Promise.all([
    prisma.coachKingPerformance.groupBy({
      by: ['gameweekId', 'playerId'],
      where: { gameweekId: { in: gwIds } },
      _sum: { points: true },
    }),
    prisma.coachKingCoachScore.groupBy({
      by: ['gameweekId', 'coachId'],
      where: { gameweekId: { in: gwIds } },
      _sum: { points: true },
    }),
    prisma.prediction.findMany({
      where: { userId: user.id, kingMode: 'winner', isCorrect: true, voidedAt: null },
      select: { apiMatchId: true, matchDate: true },
    }),
  ]);
  const perfMap = new Map(perfs.map((r) => [`${r.gameweekId}:${r.playerId}`, r._sum.points ?? 0]));
  const coachMap = new Map(coachScores.map((r) => [`${r.gameweekId}:${r.coachId}`, r._sum.points ?? 0]));

  const predMatchIds = [...new Set(preds.map((p) => p.apiMatchId))];
  const predFixtures = predMatchIds.length
    ? await prisma.cachedFixture.findMany({
      where: { fixtureId: { in: predMatchIds } },
      select: { fixtureId: true, homeTeamId: true, awayTeamId: true, matchDate: true },
    })
    : [];
  const fxById = new Map(predFixtures.map((f) => [f.fixtureId, f]));

  return squads.map((squad) => {
    let playerPoints = 0;
    const teamIds = new Set<number>();
    for (const slot of squad.slots) {
      playerPoints += perfMap.get(`${squad.gameweekId}:${slot.playerId}`) ?? 0;
      teamIds.add(slot.player.teamId);
    }
    const coachPoints = squad.coachId ? coachMap.get(`${squad.gameweekId}:${squad.coachId}`) ?? 0 : 0;
    let predictionPoints = 0;
    const seenPred = new Set<number>();
    for (const pred of preds) {
      if (seenPred.has(pred.apiMatchId)) continue;
      const fx = fxById.get(pred.apiMatchId);
      if (!fx) continue;
      if (fx.matchDate < squad.gameweek.startAt || fx.matchDate >= squad.gameweek.endAt) continue;
      if (!teamIds.has(fx.homeTeamId) && !teamIds.has(fx.awayTeamId)) continue;
      seenPred.add(pred.apiMatchId);
      predictionPoints += XP_VALUES.PREDICTION_WINNER;
    }
    const dayKey = squad.gameweek.weekKey.startsWith('day-')
      ? squad.gameweek.weekKey.slice(4)
      : squad.gameweek.weekKey;
    return {
      roundId: squad.gameweekId,
      weekKey: squad.gameweek.weekKey,
      dayKey,
      isToday: squad.gameweekId === today.id,
      formation: normalizeCoachKingFormation(squad.formation),
      playersCount: squad.slots.length,
      playerPoints,
      coachPoints,
      predictionPoints,
      totalPoints: playerPoints + coachPoints + predictionPoints,
      status: squad.gameweek.status,
      startAt: squad.gameweek.startAt.toISOString(),
      endAt: squad.gameweek.endAt.toISOString(),
    };
  });
}

type BoardRow = {
  userId: string;
  username: string;
  name: string;
  avatar: string | null;
  level: number;
  points: number;
  weekPoints: number;
  dayPoints: number;
  inWeek: boolean;
  inDay: boolean;
  confirmedAt: Date;
};

export type CoachKingBoardEntry = Omit<BoardRow, 'inWeek' | 'inDay' | 'confirmedAt'> & { rank: number };
export type CoachKingBoardPeriod = 'day' | 'week' | 'all';

const BOARD_TTL_MS = 60_000;
let boardCache: {
  at: number;
  value: Promise<{ all: CoachKingBoardEntry[]; week: CoachKingBoardEntry[]; day: CoachKingBoardEntry[] }>;
} | null = null;

export function invalidateBoard(): void {
  boardCache = null;
}

function cachedBoard(now: Date = new Date()) {
  if (!boardCache || Date.now() - boardCache.at > BOARD_TTL_MS) {
    const value = buildBoard(now);
    boardCache = { at: Date.now(), value };
    value.catch(() => {
      if (boardCache?.value === value) boardCache = null;
    });
  }
  return boardCache.value;
}

export async function coachKingLeaderboard(period: CoachKingBoardPeriod, limit = 50, now: Date = new Date()) {
  const board = await cachedBoard(now);
  const rows = (period === 'day' ? board.day : period === 'week' ? board.week : board.all).slice(0, limit);
  const { identityFor, loadFeaturedBadges } = await import('./elite-badge.service');
  const flags = await prisma.user.findMany({
    where: { id: { in: rows.map((row) => row.userId) } },
    select: { id: true, isVerified: true, isDeveloper: true },
  });
  const byId = new Map(flags.map((row) => [row.id, row]));
  const badges = await loadFeaturedBadges(rows.map((row) => row.userId));
  return rows.map((row) => {
    const user = byId.get(row.userId);
    return {
      ...row,
      isVerified: !!user?.isVerified,
      isDeveloper: !!user?.isDeveloper,
      identity: identityFor({ id: row.userId, isVerified: user?.isVerified, isDeveloper: user?.isDeveloper }, badges),
    };
  });
}

/** Global rank for a user even when they fall outside the public leaderboard slice. */
export async function coachKingUserStanding(
  userId: string,
  period: CoachKingBoardPeriod = 'week',
  now: Date = new Date(),
): Promise<{ rank: number | null; points: number }> {
  const board = await cachedBoard(now);
  const rows = period === 'day' ? board.day : period === 'week' ? board.week : board.all;
  const idx = rows.findIndex((row) => row.userId === userId);
  if (idx < 0) return { rank: null, points: 0 };
  const row = rows[idx]!;
  return {
    rank: idx + 1,
    points: period === 'day' ? row.dayPoints : period === 'week' ? row.weekPoints : row.points,
  };
}

async function buildBoard(
  now: Date,
): Promise<{ all: CoachKingBoardEntry[]; week: CoachKingBoardEntry[]; day: CoachKingBoardEntry[] }> {
  await ensureCoachKingSchema();
  const current = await ensureCoachKingGameweek(now);
  const cairoWeek = cairoWeekBounds(now);

  const allSquads = await prisma.coachKingSquad.findMany({
    where: { confirmedAt: { not: null } },
    include: {
      gameweek: { select: { id: true, startAt: true, endAt: true } },
      slots: { include: { player: { select: { id: true, teamId: true } } } },
      user: { select: USER_SELECT },
    },
  });
  if (allSquads.length === 0) return { all: [], week: [], day: [] };

  const gameweekIds = [...new Set(allSquads.map((squad) => squad.gameweekId))];
  const userIds = [...new Set(allSquads.map((squad) => squad.userId))];

  const [performances, coachScores, preds] = await Promise.all([
    prisma.coachKingPerformance.groupBy({
      by: ['gameweekId', 'playerId'],
      where: { gameweekId: { in: gameweekIds } },
      _sum: { points: true },
    }),
    prisma.coachKingCoachScore.groupBy({
      by: ['gameweekId', 'coachId'],
      where: { gameweekId: { in: gameweekIds } },
      _sum: { points: true },
    }),
    prisma.prediction.findMany({
      where: {
        userId: { in: userIds },
        kingMode: 'winner',
        isCorrect: true,
        voidedAt: null,
      },
      select: { userId: true, apiMatchId: true },
    }),
  ]);

  const playerPoints = new Map(performances.map((row) => [`${row.gameweekId}:${row.playerId}`, row._sum.points ?? 0]));
  const coachPoints = new Map(coachScores.map((row) => [`${row.gameweekId}:${row.coachId}`, row._sum.points ?? 0]));

  const predMatchIds = [...new Set(preds.map((p) => p.apiMatchId))];
  const predFixtures = predMatchIds.length
    ? await prisma.cachedFixture.findMany({
      where: { fixtureId: { in: predMatchIds } },
      select: { fixtureId: true, homeTeamId: true, awayTeamId: true, matchDate: true },
    })
    : [];
  const fxById = new Map(predFixtures.map((f) => [f.fixtureId, f]));
  const predsByUser = new Map<string, number[]>();
  for (const p of preds) {
    const list = predsByUser.get(p.userId);
    if (list) list.push(p.apiMatchId);
    else predsByUser.set(p.userId, [p.apiMatchId]);
  }

  const byUser = new Map<string, BoardRow>();
  for (const squad of allSquads) {
    let points = squad.coachId ? coachPoints.get(`${squad.gameweekId}:${squad.coachId}`) ?? 0 : 0;
    const teamIds = new Set<number>();
    for (const slot of squad.slots) {
      points += playerPoints.get(`${squad.gameweekId}:${slot.playerId}`) ?? 0;
      teamIds.add(slot.player.teamId);
    }

    // Add correct squad-match prediction points for this round (at most once per match).
    const userPredIds = predsByUser.get(squad.userId);
    if (userPredIds?.length && teamIds.size > 0) {
      const seenPred = new Set<number>();
      for (const matchId of userPredIds) {
        if (seenPred.has(matchId)) continue;
        const fx = fxById.get(matchId);
        if (!fx) continue;
        if (fx.matchDate < squad.gameweek.startAt || fx.matchDate >= squad.gameweek.endAt) continue;
        if (!teamIds.has(fx.homeTeamId) && !teamIds.has(fx.awayTeamId)) continue;
        seenPred.add(matchId);
        points += XP_VALUES.PREDICTION_WINNER;
      }
    }

    const confirmedAt = squad.confirmedAt ?? squad.createdAt;
    const isToday = squad.gameweekId === current.id;
    const isThisWeek =
      isToday || (squad.gameweek.startAt >= cairoWeek.start && squad.gameweek.startAt < cairoWeek.end);

    const prev = byUser.get(squad.userId);
    if (!prev) {
      byUser.set(squad.userId, {
        userId: squad.userId,
        username: squad.user.username,
        name: squad.user.displayName || squad.user.username,
        avatar: squad.user.avatar,
        level: squad.user.level,
        points,
        weekPoints: isThisWeek ? points : 0,
        dayPoints: isToday ? points : 0,
        inWeek: isThisWeek,
        inDay: isToday,
        confirmedAt,
      });
    } else {
      prev.points += points;
      if (isThisWeek) {
        prev.weekPoints += points;
        prev.inWeek = true;
      }
      if (isToday) {
        prev.dayPoints += points;
        prev.inDay = true;
      }
      if (confirmedAt < prev.confirmedAt) prev.confirmedAt = confirmedAt;
    }
  }

  const rows = [...byUser.values()];
  const ranked = (list: BoardRow[], score: (row: BoardRow) => number): CoachKingBoardEntry[] => list
    .sort((a, b) => score(b) - score(a) || a.confirmedAt.getTime() - b.confirmedAt.getTime())
    .map(({ inWeek: _inWeek, inDay: _inDay, confirmedAt: _at, ...row }, index) => ({ ...row, rank: index + 1 }));
  return {
    all: ranked([...rows], (row) => row.points),
    week: ranked(rows.filter((row) => row.inWeek), (row) => row.weekPoints),
    day: ranked(rows.filter((row) => row.inDay), (row) => row.dayPoints),
  };
}

/**
 * Full competition restart: wipe squads / scores / weeks, reset wallets to 100M,
 * reprice the pool on the 5/8/13 ladder, and open a fresh gameweek.
 */
export async function resetCoachKingCompetition(now: Date = new Date()): Promise<{
  gameweekId: string;
  weekKey: string;
  wallets: number;
  pool: { players: number; coaches: number };
}> {
  await ensureCoachKingSchema();

  await prisma.$transaction(async (tx) => {
    await tx.coachKingPerformance.deleteMany();
    await tx.coachKingCoachScore.deleteMany();
    await tx.coachKingWeekPayout.deleteMany();
    await tx.coachKingMembership.deleteMany();
    await tx.coachKingSquadSlot.deleteMany();
    await tx.coachKingSquad.deleteMany();
    await tx.coachKingFixture.deleteMany();
    await tx.coachKingGameweek.deleteMany();
    await tx.coachKingWallet.updateMany({ data: { balanceMilli: CK_WEEKLY_BUDGET_MILLI } });
  });

  invalidateBoard();
  await redisCacheService.delPattern(`${CK_LIST_CACHE_PREFIX}*`).catch(() => undefined);

  const pool = await syncCoachKingPool();
  const gameweek = await ensureCoachKingGameweek(now);
  // Keep the fresh season OPEN for building squads; clubs that already played
  // this window are still blocked per pick via MATCH_STARTED.
  await prisma.coachKingGameweek.update({
    where: { id: gameweek.id },
    data: {
      status: 'OPEN',
      settledAt: null,
      completedAt: null,
      lockAt: gameweek.endAt,
    },
  });

  const wallets = await prisma.coachKingWallet.count();
  logger.info(
    `[CoachKing] competition reset week=${gameweek.weekKey} wallets=${wallets} players=${pool.players} coaches=${pool.coaches}`,
  );
  return {
    gameweekId: gameweek.id,
    weekKey: gameweek.weekKey,
    wallets,
    pool,
  };
}

/**
 * Close the week: record fantasy points for the board, then renew every wallet
 * to a fresh 100M for the next gameweek (points never raise the budget).
 */
export async function settleCoachKingGameweek(gameweekId: string, now: Date = new Date()): Promise<number> {
  try {
    return await settleCoachKingGameweekOnce(gameweekId, now);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      logger.info(`[fantasy.settle.duplicate] gameweekId=${gameweekId}`);
      return 0;
    }
    throw error;
  }
}

async function settleCoachKingGameweekOnce(gameweekId: string, now: Date): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const gameweek = await tx.coachKingGameweek.findUnique({ where: { id: gameweekId } });
    if (!gameweek || gameweek.status !== 'COMPLETED' || gameweek.settledAt) return 0;

    const squads = await tx.coachKingSquad.findMany({
      where: { isLive: true, confirmedAt: { not: null } },
      include: { memberships: { include: { player: { select: { teamId: true } } } } },
    });
    const already = new Set(
      (await tx.coachKingWeekPayout.findMany({ where: { gameweekId }, select: { userId: true } })).map((row) => row.userId),
    );
    const [performances, coachScores, predPointsMap] = await Promise.all([
      tx.coachKingPerformance.findMany({
        where: { gameweekId },
        select: { playerId: true, fixtureId: true, points: true, fixtureDate: true, createdAt: true },
      }),
      tx.coachKingCoachScore.findMany({
        where: { gameweekId },
        select: { coachId: true, fixtureId: true, points: true, fixtureDate: true, createdAt: true },
      }),
      predictionPointsByUser(
        squads.map((squad) => ({
          userId: squad.userId,
          gameweekId: squad.gameweekId,
          members: squad.memberships.map((m) => ({
            playerId: m.playerId,
            coachId: m.coachId,
            teamId: m.player?.teamId ?? null,
            selectedAt: m.selectedAt,
            removedAt: m.removedAt,
            legacyThrough: m.legacyThrough,
          })),
        })),
        gameweek,
        tx,
      ),
    ]);

    for (const squad of squads) {
      if (already.has(squad.userId)) continue;
      let points = 0;
      const seen = new Set<string>();
      for (const member of squad.memberships) {
        if (member.playerId) {
          for (const row of performances) {
            if (row.playerId !== member.playerId) continue;
            const key = `p:${row.fixtureId}:${row.playerId}`;
            if (seen.has(key)) continue;
            if (!performanceCountsForMember(
              { kickoffAt: row.fixtureDate, createdAt: row.createdAt, gameweekId },
              member,
              squad.gameweekId,
            )) continue;
            seen.add(key);
            points += row.points;
          }
        }
        if (member.coachId) {
          for (const row of coachScores) {
            if (row.coachId !== member.coachId) continue;
            const key = `c:${row.fixtureId}:${row.coachId}`;
            if (seen.has(key)) continue;
            if (!performanceCountsForMember(
              { kickoffAt: row.fixtureDate, createdAt: row.createdAt, gameweekId },
              member,
              squad.gameweekId,
            )) continue;
            seen.add(key);
            points += row.points;
          }
        }
      }
      points += predPointsMap.get(squad.userId)?.week ?? 0;
      await tx.coachKingWallet.upsert({
        where: { userId: squad.userId },
        create: { userId: squad.userId, balanceMilli: CK_WEEKLY_BUDGET_MILLI },
        update: { balanceMilli: CK_WEEKLY_BUDGET_MILLI },
      });
      await tx.coachKingWeekPayout.create({
        data: { userId: squad.userId, gameweekId, points, settledAt: now },
      });
      await tx.coachKingSquad.update({
        where: { id: squad.id },
        data: { payoutMilli: points },
      });
    }
    await tx.coachKingGameweek.update({ where: { id: gameweekId }, data: { settledAt: now } });
    return squads.length;
  });
}
