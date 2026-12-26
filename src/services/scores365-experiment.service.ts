/**
 * 365Scores live experiment — single-match feed for all users.
 * Maps webws.365scores.com game payload → API-Football shapes the app already consumes.
 */

import prisma from '../lib/prisma';
import { logger } from '../utils/logger';
import {
  isWorldCupHistoricalOnlyMode,
} from '../config/world-cup-only-mode.config';
import { isLmtGloballyDisabled } from '../config/lmt.config';
import { matchCacheService } from './match-cache.service';
import type { FixtureFromAPI } from './match-cache.service';
import {
  buildFallbackStatisticsFromEvents,
  hasApiStatistics,
  hasRichStatistics,
} from '../utils/match-stats-fallback';
import { buildScores365AthletePhotoUrl, buildScores365CoachPhotoUrl } from '../utils/scores365-athlete-photo';
import { findCoachInLineup } from './coach-lookup.service';
import { buildTeamStatisticsFrom365Players } from '../utils/scores365-player-stats';
import {
  buildTeamStatisticsFrom365GameStats,
  type Scores365TeamStatsPayload,
} from '../utils/scores365-team-stats';
import { calendarTodayKey, calendarDateFromKickoff } from '../utils/calendar-day-bounds.util';
import { isNative365FixtureId } from '../utils/native-365-fixture-id';
import { extractScores365CrowdWinPrediction } from '../utils/scores365-crowd-prediction.util';
import {
  map365OfficialNames,
  map365VenueFields,
  pick365BroadcastNames,
} from '../utils/scores365-match-info.util';
import { recordDiscoveredBroadcastChannels } from './broadcast-channels.service';
import { resolveVenueImage } from './stadium-image.service';
import {
  MAX_PLAUSIBLE_STOPPAGE,
  STALE_2H_AGE_MIN,
  STALE_HALFTIME_AGE_MIN,
  coerceAllScoresLiveStatus,
  parseStoppageFromDisplay as parse365StoppageExtra,
  resolve365InPlayHalf,
} from '../utils/scores365-live-identity.util';
import { teamNamesLooselyMatch } from '../utils/team-name-match.util';
import { withSyncLeaderLease } from './football-sync-leader.service';
import {
  SCORES365_LEAGUE_ID_OFFSET,
  scores365CompetitionToLeagueId,
} from '../utils/scores365-league-id.util';

export { SCORES365_LEAGUE_ID_OFFSET, scores365CompetitionToLeagueId };

const SCORES365_GAME_BASE = 'https://webws.365scores.com/web/game/';
const SCORES365_GAME_STATS_BASE = 'https://webws.365scores.com/web/game/stats/';
const SCORES365_FIXTURES_BASE = 'https://webws.365scores.com/web/games/fixtures/';
const SCORES365_WEB_ORIGIN = 'https://webws.365scores.com';

interface Scores365GamePayload {
  ttl?: number;
  game?: Scores365Game;
}

interface Scores365FixturesPayload {
  ttl?: number;
  games?: Scores365Game[];
  paging?: {
    previousPage?: string;
    nextPage?: string;
  };
}

interface Scores365CrowdVoteOption {
  num?: number;
  name?: string;
  vote?: { count?: number; percentage?: number };
}

interface Scores365PromotedPrediction {
  id?: number;
  type?: number;
  title?: string;
  totalVotes?: number;
  options?: Scores365CrowdVoteOption[];
}

export interface Scores365CrowdPrediction {
  homePercent: number;
  drawPercent: number;
  awayPercent: number;
  totalVotes: number;
}

interface Scores365Game {
  id: number;
  sportId: number;
  competitionId: number;
  statusId: number;
  statusGroup: number;
  statusText?: string;
  shortStatusText?: string;
  startTime?: string;
  gameTime?: number;
  gameTimeDisplay?: string;
  competitionDisplayName?: string;
  roundName?: string;
  groupName?: string;
  stageNum?: number;
  roundNum?: number;
  groupNum?: number;
  lineupsStatus?: number;
  lineupsStatusText?: string;
  homeCompetitor?: Scores365Competitor;
  awayCompetitor?: Scores365Competitor;
  events?: Scores365Event[];
  members?: Scores365Member[];
  venue?: {
    id?: number;
    name?: string;
    shortName?: string;
    capacity?: number;
    attendance?: number;
    googlePlaceId?: string;
  };
  officials?: Array<{ id?: number; name?: string; countryId?: number }>;
  tvNetworks?: Array<{ id?: number; name?: string; countryId?: number; type?: number }>;
  hasStats?: boolean;
  promotedPredictions?: { predictions?: Scores365PromotedPrediction[] };
  /** SportRadar embeds (LMT pitch tracker, momentum, …). */
  widgets?: Scores365Widget[];
}

interface Scores365Widget {
  provider?: string;
  partnerId?: string | number;
  widgetUrl?: string;
  widgetRatio?: number;
  widgetType?: string;
}

interface Scores365Competitor {
  id: number;
  name: string;
  score?: number;
  /** Penalty shootout tally when 365 exposes it directly on the competitor. */
  penaltyScore?: number;
  /** Aggregate (two-leg) score when 365 exposes it. */
  aggregatedScore?: number;
  lineups?: {
    status?: string;
    formation?: string;
    /** False when 365 has names only: every `yardFormation.line` is then a placeholder. */
    hasFieldPositions?: boolean;
    members?: Scores365LineupMember[];
  };
  color?: string;
  nameForURL?: string;
}

interface Scores365LineupMember {
  id: number;
  status: number;
  statusText?: string;
  competitorId?: number;
  /** Role on the pitch, e.g. "Centre Back", "Attacking Midfield". */
  formation?: { id?: number; name?: string; shortName?: string };
  /** Coarse position: 1 goalkeeper, 2 defender, 3 midfielder, 4 attacker. */
  position?: { id?: number; name?: string; shortName?: string };
  yardFormation?: { line?: number; fieldPosition?: number; fieldLine?: number; fieldSide?: number };
  ranking?: number;
  stats?: Array<{ type?: number; value?: string }>;
}

interface Scores365Member {
  id: number;
  competitorId: number;
  athleteId?: number;
  name: string;
  shortName?: string;
  jerseyNumber?: number;
  imageVersion?: number;
}

interface Scores365Event {
  competitorId: number;
  gameTime?: number;
  gameTimeDisplay?: string;
  addedTime?: number;
  order?: number;
  num?: number;
  playerId?: number;
  extraPlayers?: number[];
  isMajor?: boolean;
  eventType?: { id: number; name?: string; subTypeName?: string };
}

export interface Scores365ExperimentConfig {
  enabled: boolean;
  gameId: number;
  fixtureId: number;
  leagueId: number;
  season: number;
}

let cachedGameByKey = new Map<string, { fetchedAt: number; game: Scores365Game | null }>();
/** Last successful payload per game+lang — avoids cross-language stale fallback. */
let lastGoodGameByKey = new Map<string, Scores365Game>();
/** Coalesce concurrent upstream calls per game+lang. */
let inFlightGameFetch = new Map<string, Promise<Scores365Game | null>>();

const MAX_365_GAME_CACHE = 300;

function setBoundedMapEntry<V>(map: Map<string, V>, key: string, value: V): void {
  if (!map.has(key) && map.size >= MAX_365_GAME_CACHE) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

export function getScores365InProcessCacheSizes(): {
  cachedGameByKey: number;
  lastGoodGameByKey: number;
} {
  return {
    cachedGameByKey: cachedGameByKey.size,
    lastGoodGameByKey: lastGoodGameByKey.size,
  };
}

let cachedFixturesByLang = new Map<number, { fetchedAt: number; games: Scores365Game[] }>();
let inFlightFixturesFetch = new Map<number, Promise<Scores365Game[]>>();

/** fixtureId → 365Scores gameId (built from fixtures list sync). */
const fixtureToGameId = new Map<number, number>();
/** 365Scores gameId → API-Football fixtureId (reverse of fixtureToGameId). */
const gameIdToFixtureId = new Map<number, number>();
/** 365 gameIds with no persisted mapping → retry-after epoch ms. */
const unmappedScores365GameIds = new Map<number, number>();
const UNMAPPED_GAME_ID_TTL_MS = 10 * 60_000;
const UNMAPPED_GAME_ID_MAX = 5_000;
const NATIVE_365_FIXTURE_ID_MIN = 4_000_000;

let cachedWorldCupDbRows: {
  leagueId: number;
  season: number;
  fetchedAt: number;
  rows: Awaited<ReturnType<typeof prisma.cachedFixture.findMany>>;
} | null = null;

export function isScores365ExperimentEnabled(): boolean {
  const raw = process.env.SCORES365_EXPERIMENT_ENABLED?.trim();
  return raw === 'true' || raw === '1';
}

/**
 * Emergency-only hotfix: force fresh 365 lineups/events/stats (bypass caches).
 * Defaults OFF. Requires an explicit opt-in value (`emergency`) so leftover
 * WC_STORE_HOTFIX=true from the store-launch era does not keep bypassing caches.
 */
export function is365StoreDetailsHotfix(): boolean {
  const raw = process.env.WC_STORE_HOTFIX?.trim()?.toLowerCase();
  return raw === 'emergency';
}

let storeHotfixLogged = false;
export function log365StoreHotfixStartup(): void {
  if (!is365StoreDetailsHotfix() || storeHotfixLogged) return;
  storeHotfixLogged = true;
  logger.info(
    '[Scores365] WC store hotfix ON (WC_STORE_HOTFIX=emergency) - forcing fresh 365 details',
  );
}

export function getScores365ExperimentConfig(): Scores365ExperimentConfig {
  const cfg = {
    enabled: isScores365ExperimentEnabled(),
    gameId: parseInt(process.env.SCORES365_EXPERIMENT_GAME_ID || '4627937', 10),
    fixtureId: parseInt(process.env.SCORES365_EXPERIMENT_FIXTURE_ID || '1489387', 10),
    leagueId: parseInt(process.env.WORLD_CUP_LEAGUE_ID || '1', 10),
    season: parseInt(process.env.WORLD_CUP_SEASON || '2026', 10),
  };
  if (cfg.enabled) {
    registerScores365FixtureMapping(cfg.fixtureId, cfg.gameId);
  }
  return cfg;
}

export function isScores365ForceEnglish(): boolean {
  const raw = process.env.SCORES365_FORCE_ENGLISH?.trim();
  // Default OFF: 365Scores upstream is queried in the user's language (langId 27
  // for Arabic, 1 for English). Per-language caching is keyed by langId, so this
  // does not cause cross-language collisions. Set SCORES365_FORCE_ENGLISH=true to
  // force English everywhere (e.g. for debugging or legacy clients).
  return raw === 'true' || raw === '1';
}

/** Language passed into 365Scores upstream (forced EN when isScores365ForceEnglish). */
export function resolveScores365AppLanguage(appLanguage?: string | null): 'ar' | 'en' {
  if (isScores365ForceEnglish()) return 'en';
  const lang = (appLanguage || process.env.SCORES365_DEFAULT_LANG || 'ar').trim().toLowerCase();
  return lang.startsWith('en') ? 'en' : 'ar';
}

export function resolveScores365LangId(appLanguage?: string | null): number {
  if (isScores365ForceEnglish()) {
    return parseInt(process.env.SCORES365_LANG_ID_EN || '1', 10);
  }
  const lang = (appLanguage || process.env.SCORES365_DEFAULT_LANG || 'ar').trim().toLowerCase();
  if (lang.startsWith('en')) {
    return parseInt(process.env.SCORES365_LANG_ID_EN || '1', 10);
  }
  return parseInt(process.env.SCORES365_LANG_ID_AR || process.env.SCORES365_LANG_ID || '27', 10);
}

/** True when the query contains Arabic script (365 search needs langId 27 for these). */
export function queryLooksArabic(query: string): boolean {
  return /[\u0600-\u06FF]/.test(query);
}

/**
 * Lang id for /web/search/ only — ignores SCORES365_FORCE_ENGLISH so Arabic names resolve.
 */
export function resolveScores365SearchLangId(query: string, appLanguage?: string | null): number {
  const langAr = parseInt(process.env.SCORES365_LANG_ID_AR || process.env.SCORES365_LANG_ID || '27', 10);
  const langEn = parseInt(process.env.SCORES365_LANG_ID_EN || '1', 10);
  if (queryLooksArabic(query)) return langAr;
  const lang = (appLanguage || process.env.SCORES365_DEFAULT_LANG || 'ar').trim().toLowerCase();
  return lang.startsWith('en') ? langEn : langAr;
}

export function getScores365CompetitionId(): number {
  return parseInt(process.env.SCORES365_COMPETITION_ID || '5930', 10);
}

export function registerScores365FixtureMapping(fixtureId: number, gameId: number): void {
  fixtureToGameId.set(fixtureId, gameId);
  gameIdToFixtureId.set(gameId, fixtureId);
  unmappedScores365GameIds.delete(gameId);
}

export function readPersistedScores365GameId(fullData: unknown): number | null {
  if (!fullData || typeof fullData !== 'object') return null;
  const raw = (fullData as { _scores365GameId?: unknown })._scores365GameId;
  const gameId = typeof raw === 'number' ? raw : Number(raw);
  return Number.isInteger(gameId) && gameId > 0 ? gameId : null;
}

export type Scores365FixtureMetadataMapping = {
  fixtureId: number;
  game: Scores365Game;
};

/**
 * Merge provider identity and LMT metadata into the durable fixture JSON.
 * Scalar/full fixture data is preserved so reconciliation cannot erase details.
 */
export async function persistScores365FixtureMetadata(
  mappings: Scores365FixtureMetadataMapping[],
): Promise<number> {
  const byFixtureId = new Map(
    mappings
      .filter(({ fixtureId, game }) => fixtureId > 0 && Number.isInteger(game?.id))
      .map((mapping) => [mapping.fixtureId, mapping]),
  );
  if (!byFixtureId.size) return 0;

  const rows = await prisma.cachedFixture.findMany({
    where: { fixtureId: { in: [...byFixtureId.keys()] } },
    select: { fixtureId: true, fullData: true },
  });
  let updated = 0;
  await Promise.all(
    rows.map(async (row) => {
      const mapping = byFixtureId.get(row.fixtureId);
      if (!mapping) return;
      const existing = (row.fullData as Record<string, unknown> | null) ?? {};
      const widget = pickLmtWidget(mapping.game);
      const partnerId = widget ? partnerIdFromWidget(widget) : null;
      const existingLmt =
        existing._lmt && typeof existing._lmt === 'object'
          ? (existing._lmt as Record<string, unknown>)
          : {};
      const next = {
        ...existing,
        _scores365GameId: mapping.game.id,
        ...(partnerId
          ? {
              _lmt: {
                ...existingLmt,
                partnerId,
                provider: widget?.provider ?? null,
                widgetType: widget?.widgetType ?? 'LMT',
                widgetRatio:
                  typeof widget?.widgetRatio === 'number' ? widget.widgetRatio : null,
                sourceUrl: widget?.widgetUrl ?? null,
              },
            }
          : {}),
      };
      const alreadyCurrent =
        readPersistedScores365GameId(existing) === mapping.game.id &&
        (!partnerId || String(existingLmt.partnerId ?? '') === partnerId);
      if (alreadyCurrent) return;
      await prisma.cachedFixture.update({
        where: { fixtureId: row.fixtureId },
        data: { fullData: next as never },
      });
      registerScores365FixtureMapping(row.fixtureId, mapping.game.id);
      updated += 1;
    }),
  );
  if (updated > 0) cachedWorldCupDbRows = null;
  return updated;
}

/**
 * Resolve a 365Scores gameId to the API-Football fixtureId used in our DB/cache.
 * Returns null when the game is unknown or only exists as a synthetic 365-only row.
 */
export async function resolveApiFixtureIdFor365GameId(gameId: number): Promise<number | null> {
  if (!isScores365ExperimentEnabled()) return null;

  const cfg = getScores365ExperimentConfig();
  if (gameId === cfg.gameId) return cfg.fixtureId;

  const fromReverse = gameIdToFixtureId.get(gameId);
  if (fromReverse != null) return fromReverse;

  for (const [fixtureId, mappedGameId] of fixtureToGameId.entries()) {
    if (mappedGameId === gameId) {
      gameIdToFixtureId.set(gameId, fixtureId);
      return fixtureId;
    }
  }

  const wcRows = await loadWorldCupDbFixtures(cfg.leagueId, cfg.season);
  for (const row of wcRows) {
    const mapped =
      getScores365GameIdForFixture(row.fixtureId) ??
      readPersistedScores365GameId(row.fullData);
    if (mapped === gameId) {
      registerScores365FixtureMapping(row.fixtureId, gameId);
      return row.fixtureId;
    }
  }

  const unmappedUntil = unmappedScores365GameIds.get(gameId);
  if (unmappedUntil != null) {
    if (unmappedUntil > Date.now()) return null;
    unmappedScores365GameIds.delete(gameId);
  }

  // fullData has no index: without the fixtureId range this is a full-table scan
  // of cached_fixtures (~650 ms, ~90k buffers) on every unmapped native game.
  const persistedMapping = await prisma.cachedFixture.findFirst({
    where: {
      fixtureId: { lt: NATIVE_365_FIXTURE_ID_MIN },
      fullData: {
        path: ['_scores365GameId'],
        equals: gameId,
      },
    },
    select: { fixtureId: true },
  });
  if (persistedMapping) {
    registerScores365FixtureMapping(persistedMapping.fixtureId, gameId);
    return persistedMapping.fixtureId;
  }

  const dbRow = await prisma.cachedFixture.findUnique({
    where: { fixtureId: gameId },
    select: { leagueId: true, fullData: true },
  });
  if (
    dbRow &&
    (dbRow.leagueId >= SCORES365_LEAGUE_ID_OFFSET || readPersistedScores365GameId(dbRow.fullData) === gameId)
  ) {
    registerScores365FixtureMapping(gameId, gameId);
    return gameId;
  }

  if (unmappedScores365GameIds.size >= UNMAPPED_GAME_ID_MAX) {
    const oldest = unmappedScores365GameIds.keys().next().value;
    if (oldest !== undefined) unmappedScores365GameIds.delete(oldest);
  }
  unmappedScores365GameIds.set(gameId, Date.now() + UNMAPPED_GAME_ID_TTL_MS);
  return null;
}

export function getScores365GameIdForFixture(fixtureId: number): number | null {
  const cfg = getScores365ExperimentConfig();
  if (fixtureId === cfg.fixtureId) return cfg.gameId;
  const mapped = fixtureToGameId.get(fixtureId);
  if (mapped) return mapped;
  if (isNative365FixtureId(fixtureId)) return fixtureId;
  return null;
}

export { isNative365FixtureId } from '../utils/native-365-fixture-id';

export function isScores365ExperimentFixture(fixtureId: number): boolean {
  if (!isScores365ExperimentEnabled()) return false;
  return getScores365GameIdForFixture(fixtureId) != null;
}

const ON_DEMAND_REFRESH_MIN_INTERVAL_MS = 30_000;
const ON_DEMAND_DAY_MAP_MIN_INTERVAL_MS = 12_000;
let lastOnDemandRefresh = 0;
let lastOnDemandDayMap = 0;

/**
 * Find a 365 gameId for an API-Football (or cached) row via team names + kickoff.
 */
function find365GameIdForDbRow(
  row: {
    fixtureId: number;
    homeTeamName: string;
    awayTeamName: string;
    matchDate: Date;
    matchTimestamp: number | null;
  },
  games: Scores365Game[],
): number | null {
  const rowMs = row.matchTimestamp ? row.matchTimestamp * 1000 : row.matchDate.getTime();
  const maxDeltaMs = 3 * 60 * 60 * 1000;
  type Candidate = { gameId: number; delta: number; teamHits: number };
  const candidates: Candidate[] = [];

  for (const game of games) {
    if (typeof game?.id !== 'number') continue;
    const gameMs = kickoffMs(game.startTime);
    if (gameMs == null) continue;
    const delta = Math.abs(rowMs - gameMs);
    if (delta > maxDeltaMs) continue;
    const { direct, swapped } = scoreDbRowTeamsFor365Game(game, row);
    const teamHits = Math.max(direct, swapped);
    if (teamHits < 2) continue;
    candidates.push({ gameId: game.id, delta, teamHits });
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => a.delta - b.delta || b.teamHits - a.teamHits);
  const best = candidates[0];
  const tied = candidates.filter(
    (c) => c.delta === best.delta && c.teamHits === best.teamHits,
  );
  if (tied.length > 1) return null;
  return best.gameId;
}

/**
 * Map unmapped API fixtureIds by pulling that calendar day's /allscores/ feed
 * (cached) and fuzzy-matching team + kickoff. Works for NS/FT — not only live.
 */
async function tryMapFixtureViaDayAllScores(
  fixtureId: number,
  dbRow: {
    homeTeamName: string;
    awayTeamName: string;
    matchDate: Date;
    matchTimestamp: number | null;
  } | null,
): Promise<number | null> {
  if (!dbRow) return null;

  const dateKey =
    calendarDateFromKickoff(dbRow.matchDate.toISOString()) ??
    dbRow.matchDate.toISOString().slice(0, 10);

  const now = Date.now();
  const rateLimited = now - lastOnDemandDayMap < ON_DEMAND_DAY_MAP_MIN_INTERVAL_MS;

  try {
    const { threeSixFiveScoresService } = await import('./threeSixFiveScores.service');
    // Prefer cache when rate-limited; otherwise allow a fresh day pull.
    const result = await threeSixFiveScoresService.getAllScores(dateKey, dateKey, 'en', {
      force: !rateLimited,
    });
    if (!rateLimited) lastOnDemandDayMap = now;

    const mappedAfterPersist = getScores365GameIdForFixture(fixtureId);
    if (mappedAfterPersist) return mappedAfterPersist;

    const games = (result.data ?? [])
      .map((item) => item.raw)
      .filter((g): g is Scores365Game => !!g && typeof g.id === 'number');
    if (!games.length) return null;

    const gameId = find365GameIdForDbRow({ fixtureId, ...dbRow }, games);
    if (gameId) {
      registerScores365FixtureMapping(fixtureId, gameId);
      logger.info(
        `[Scores365] on-demand day map fixtureId=${fixtureId} → gameId=${gameId} (${dateKey})`,
      );
      return gameId;
    }
  } catch (err: unknown) {
    logger.debug(
      `[Scores365] day allscores map failed for fixture ${fixtureId}:`,
      (err as Error)?.message,
    );
  }
  return null;
}

/** Lazy map API-Football fixtureId → 365 gameId (passive check + rate-limited live fallback). */
export async function ensureScores365GameMapping(fixtureId: number): Promise<number | null> {
  const existing = getScores365GameIdForFixture(fixtureId);
  if (existing) return existing;
  if (isNative365FixtureId(fixtureId)) {
    registerScores365FixtureMapping(fixtureId, fixtureId);
    return fixtureId;
  }
  if (!isScores365ExperimentEnabled()) return null;

  logger.debug(`[Scores365] fixtureId=${fixtureId} not yet in map — checking if on-demand refresh is warranted`);

  const dbRow = await prisma.cachedFixture.findUnique({
    where: { fixtureId },
    select: {
      status: true,
      leagueId: true,
      homeTeamName: true,
      awayTeamName: true,
      matchDate: true,
      matchTimestamp: true,
      fullData: true,
    },
  });

  const persistedGameId = readPersistedScores365GameId(dbRow?.fullData);
  if (persistedGameId) {
    registerScores365FixtureMapping(fixtureId, persistedGameId);
    return persistedGameId;
  }
  if (
    isWorldCupHistoricalOnlyMode() &&
    dbRow &&
    dbRow.leagueId === getScores365ExperimentConfig().leagueId &&
    (['FT', 'AET', 'PEN', 'CANC', 'ABD', 'AWD', 'WO'].includes(dbRow.status) ||
      dbRow.matchDate.getTime() < Date.now())
  ) {
    return null;
  }

  // 365 gameIds stored as fixtureId (>= 4M) — resolve directly without waiting for bulk sync.
  if (fixtureId >= 4_000_000) {
    const direct = await fetchScores365GameById(fixtureId, { language: 'en' });
    if (direct?.id) {
      registerScores365FixtureMapping(fixtureId, direct.id);
      return direct.id;
    }
  }

  // Non-WC synthetic 365 fixtures store the 365 gameId AS the fixtureId and use
  // a namespaced leagueId (>= SCORES365_LEAGUE_ID_OFFSET). The fixture↔game map
  // is only built inside the sync worker process, so the web process never has
  // it — resolve directly here so events/lineups/stats work for every league.
  if (dbRow && dbRow.leagueId >= SCORES365_LEAGUE_ID_OFFSET) {
    registerScores365FixtureMapping(fixtureId, fixtureId);
    return fixtureId;
  }

  // Form-tab / deep links may pass a 365 gameId instead of API-Football fixtureId.
  const apiFixtureId = await resolveApiFixtureIdFor365GameId(fixtureId);
  if (apiFixtureId != null) {
    registerScores365FixtureMapping(apiFixtureId, fixtureId);
    return fixtureId;
  }

  const directGame = await fetchScores365GameById(fixtureId, { language: 'en' });
  if (directGame?.id) {
    registerScores365FixtureMapping(fixtureId, directGame.id);
    return directGame.id;
  }

  const cfg = getScores365ExperimentConfig();
  if (dbRow && dbRow.leagueId === cfg.leagueId) {
    const wcRows = await loadWorldCupDbFixtures(cfg.leagueId, cfg.season);
    const games = await fetchScores365WorldCupFixtures({ language: 'en' });
    for (const game of games) {
      const mapped = resolveDbFixtureFor365Game(game, wcRows);
      if (mapped?.fixtureId === fixtureId) {
        registerScores365FixtureMapping(fixtureId, game.id);
        return game.id;
      }
    }
  }

  // Any status (NS / live / FT): try calendar-day allscores fuzzy map so opening
  // match details on lower-tier API fixtures can still use 365 lineups/stats.
  const dayMapped = await tryMapFixtureViaDayAllScores(fixtureId, dbRow);
  if (dayMapped) return dayMapped;

  const LIVE_STATUSES = new Set(['1H', '2H', 'HT', 'ET', 'BT', 'P', 'LIVE', 'INT', 'SUSP']);
  const isPlausiblyLive = !!dbRow && LIVE_STATUSES.has(dbRow.status);

  if (!isPlausiblyLive) {
    logger.debug(
      `[Scores365] fixtureId=${fixtureId} reason=not_live_waiting_bulk status=${dbRow?.status ?? 'unknown'}`,
    );
    return null;
  }

  if (Date.now() - lastOnDemandRefresh < ON_DEMAND_REFRESH_MIN_INTERVAL_MS) {
    logger.warn(
      `[Scores365] fixtureId=${fixtureId} reason=rate_skip status=LIVE missing_map`,
    );
    return null;
  }

  // WC-only bulk remap — never run for generic non-WC live fixtures (use day allscores above).
  const cfgLeagueId = cfg.leagueId;
  if (dbRow && dbRow.leagueId === cfgLeagueId) {
    logger.warn(
      `[Scores365] fixtureId=${fixtureId} is LIVE WC but missing from map — triggering WC bulk refresh`,
    );
    lastOnDemandRefresh = Date.now();
    const { runBulkFixtureSyncTick } = await import('../workers/worldCupSync.service');
    await runBulkFixtureSyncTick();
    return getScores365GameIdForFixture(fixtureId);
  }

  logger.warn(
    `[Scores365] fixtureId=${fixtureId} reason=unmapped status=LIVE leagueId=${dbRow?.leagueId ?? 'n/a'} (day allscores miss; skipped WC bulk)`,
  );
  return null;
}

/**
 * Map every WC fixture in DB to its 365 gameId via competitions=5930 fixtures feed.
 * Events + structured lineups come from GET /web/game/?gameId=…;
 * named lineups/photos from GET /web/athletes/games/lineups?gameId=…
 */
export async function syncScores365FixtureMappingsFromFixturesList(
  options?: { force?: boolean },
): Promise<number> {
  if (!isScores365ExperimentEnabled()) return 0;

  const cfg = getScores365ExperimentConfig();
  const dbRows = await loadWorldCupDbFixtures(cfg.leagueId, cfg.season);
  if (!dbRows.length) return 0;

  const games = await fetchScores365WorldCupFixtures({
    language: 'en',
    force: options?.force === true,
  });

  let mapped = 0;
  const durableMappings: Scores365FixtureMetadataMapping[] = [];
  for (const game of games) {
    const row = resolveDbFixtureFor365Game(game, dbRows);
    if (!row) continue;
    registerScores365FixtureMapping(row.fixtureId, game.id);
    durableMappings.push({ fixtureId: row.fixtureId, game });
    mapped += 1;
  }
  await persistScores365FixtureMetadata(durableMappings);

  const coverageRatio = dbRows.length > 0 ? mapped / dbRows.length : 1;
  const logMsg = `[Scores365] fixture↔game sync: ${mapped}/${games.length} games mapped (${dbRows.length} DB fixtures)`;

  if (coverageRatio < 0.8) {
    logger.warn(`⚠️ ${logMsg} — coverage is suspiciously low (${(coverageRatio * 100).toFixed(1)}%). Upstream feed may have changed or missing DB matches.`);
  } else {
    logger.info(`✅ ${logMsg}`);
  }

  return mapped;
}

/** Audit/backfill durable WC fixture↔365 and LMT metadata coverage. */
export async function auditAndBackfillWorldCup365Metadata(
  options?: { force?: boolean },
): Promise<{ fixtures: number; games: number; mapped: number; updated: number; missing: number }> {
  const cfg = getScores365ExperimentConfig();
  const dbRows = await loadWorldCupDbFixtures(cfg.leagueId, cfg.season);
  const games = await fetchScores365WorldCupFixtures({
    language: 'en',
    force: options?.force === true,
  });
  const mappings: Scores365FixtureMetadataMapping[] = [];
  for (const game of games) {
    const row = resolveDbFixtureFor365Game(game, dbRows);
    if (!row) continue;
    mappings.push({ fixtureId: row.fixtureId, game });
  }
  const updated = await persistScores365FixtureMetadata(mappings);
  return {
    fixtures: dbRows.length,
    games: games.length,
    mapped: mappings.length,
    updated,
    missing: Math.max(0, dbRows.length - mappings.length),
  };
}

function is365FinishedGame(game: Scores365Game): boolean {
  const homeRaw = game.homeCompetitor?.score;
  const awayRaw = game.awayCompetitor?.score;
  if (homeRaw === -1 || awayRaw === -1) return false;
  const text = (game.statusText ?? '').toLowerCase();
  return (
    text.includes('انته') ||
    text.includes('ended') ||
    text.includes('finish') ||
    (game.shortStatusText ?? '').toLowerCase() === 'ft'
  );
}

function scores365CommonParams(langId: number): string {
  const tz = encodeURIComponent(process.env.SCORES365_TIMEZONE || 'Africa/Cairo');
  const countryId = process.env.SCORES365_USER_COUNTRY_ID || '131';
  return `appTypeId=5&langId=${langId}&timezoneName=${tz}&userCountryId=${countryId}`;
}

function scores365GameUrl(gameId: number, langId: number): string {
  return `${SCORES365_GAME_BASE}?${scores365CommonParams(langId)}&gameId=${gameId}`;
}

/** Team-level match stats (corners, attacks, possession, cards…). Uses `games=` (plural). */
function scores365GameStatsUrl(gameId: number, langId: number): string {
  return `${SCORES365_GAME_STATS_BASE}?${scores365CommonParams(langId)}&games=${gameId}`;
}

let cachedTeamStatsByKey = new Map<string, { fetchedAt: number; payload: Scores365TeamStatsPayload | null }>();
const TEAM_STATS_TTL_MS = 20_000;
/** Keep a stale team-stats payload servable this long while refreshes fail. */
const TEAM_STATS_STALE_KEEP_MS = 6 * 60 * 60 * 1000;
let inFlightTeamStatsFetch = new Map<string, Promise<Scores365TeamStatsPayload | null>>();

async function fetchScores365GameTeamStatsOnce(
  gameId: number,
  langId: number,
  timeoutMs: number,
): Promise<Scores365TeamStatsPayload | null> {
  const key = `${gameId}:${langId}`;
  const cached = cachedTeamStatsByKey.get(key);
  try {
    const res = await fetch(scores365GameStatsUrl(gameId, langId), {
      headers: scores365FetchHeaders(langId),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      logger.warn(`[Scores365Stats] HTTP ${res.status} for game ${gameId}`);
      return cached?.payload ?? null;
    }
    const payload = (await res.json()) as Scores365TeamStatsPayload;
    if (!payload || !Array.isArray(payload.statistics)) {
      return cached?.payload ?? null;
    }
    setBoundedMapEntry(cachedTeamStatsByKey, key, { fetchedAt: Date.now(), payload });
    return payload;
  } catch (err) {
    logger.warn(
      `[Scores365Stats] fetch failed game=${gameId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return cached?.payload ?? null;
  }
}

/**
 * Team-level 365 stats with stale-while-revalidate: once a payload exists, callers
 * get it immediately and the refresh runs out of band. Only a cold key waits on 365,
 * and background (`force`) callers always wait for the real answer.
 */
export async function fetchScores365GameTeamStats(
  gameId: number,
  langId: number,
  force = false,
): Promise<Scores365TeamStatsPayload | null> {
  const key = `${gameId}:${langId}`;
  const cached = cachedTeamStatsByKey.get(key);
  const ageMs = cached ? Date.now() - cached.fetchedAt : Infinity;
  if (!force && cached && ageMs < TEAM_STATS_TTL_MS) {
    return cached.payload;
  }

  let refresh = inFlightTeamStatsFetch.get(key);
  if (!refresh) {
    refresh = fetchScores365GameTeamStatsOnce(
      gameId,
      langId,
      force ? GAME_FETCH_TIMEOUT_BACKGROUND_MS : GAME_FETCH_TIMEOUT_REQUEST_MS,
    ).finally(() => {
      inFlightTeamStatsFetch.delete(key);
    });
    inFlightTeamStatsFetch.set(key, refresh);
  }

  if (force) return refresh;
  if (cached?.payload && ageMs < TEAM_STATS_STALE_KEEP_MS) return cached.payload;
  return refresh;
}

/** Map 365 home/away competitor ids onto fixture home/away after optional swap. */
function fixtureOriented365CompetitorIds(
  game: Scores365Game,
  alignment: Scores365TeamAlignment,
): { home: number; away: number } | null {
  const home365 = game.homeCompetitor?.id;
  const away365 = game.awayCompetitor?.id;
  if (typeof home365 !== 'number' || typeof away365 !== 'number') return null;
  if (alignment.swapped) return { home: away365, away: home365 };
  return { home: home365, away: away365 };
}

function scores365FixturesUrl(langId: number): string {
  const competitionId = getScores365CompetitionId();
  return `${SCORES365_FIXTURES_BASE}?${scores365CommonParams(langId)}&competitions=${competitionId}&showOdds=true`;
}

function scores365FetchHeaders(langId: number): Record<string, string> {
  const enId = parseInt(process.env.SCORES365_LANG_ID_EN || '1', 10);
  const preferEn = langId === enId;
  return {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': preferEn ? 'en,ar;q=0.9' : 'ar,en;q=0.9',
    'User-Agent':
      process.env.SCORES365_USER_AGENT?.trim() ||
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: 'https://www.365scores.com/',
    Origin: 'https://www.365scores.com',
  };
}

/** Force langId on pagination paths returned by 365Scores (may carry a stale langId). */
function rewriteScores365PagingPath(path: string, langId: number): string {
  try {
    const url = new URL(path.startsWith('http') ? path : `${SCORES365_WEB_ORIGIN}${path}`);
    url.searchParams.set('langId', String(langId));
    return `${url.pathname}${url.search}`;
  } catch {
    return path;
  }
}

function lastGoodGameKey(gameId: number, langId: number): string {
  return `${gameId}:${langId}`;
}

function gameCacheKey(gameId: number, langId: number): string {
  return `${gameId}:${langId}`;
}

function isEnded365Game(game: Scores365Game | null | undefined): boolean {
  if (!game) return false;
  if (game.statusGroup === 4) return true;
  const text = `${game.statusText ?? ''} ${game.shortStatusText ?? ''}`.toLowerCase();
  return /\b(ended|ft|aet|pen)\b/.test(text) || text.includes('انته');
}

function resolveGameMemoryTtlMs(game: Scores365Game | null | undefined): number {
  const envLive = Math.max(2_000, parseInt(process.env.SCORES365_CACHE_MS || '8000', 10) || 8_000);
  if (isEnded365Game(game)) return 30 * 60 * 1000;
  if (game?.statusGroup === 2) return 60_000;
  return envLive;
}

export function interpretScores365GameFetch(
  httpStatus: number,
  game: unknown | null,
): 'ok' | 'gone' | 'transient' {
  if (httpStatus === 404) return 'gone';
  if (httpStatus === 200 && (game == null || typeof game !== 'object')) return 'gone';
  if (httpStatus === 200) return 'ok';
  return 'transient';
}

function positiveEnvMs(name: string, fallback: number): number {
  const raw = parseInt(process.env[name] || '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

/**
 * Request-path budget for a cold 365 game fetch (no last-good payload yet). Past it
 * the caller gets `null` and the fetch keeps running into the cache for the next read.
 */
const GAME_REQUEST_BUDGET_MS = positiveEnvMs('SCORES365_GAME_REQUEST_BUDGET_MS', 4_000);
/** Socket timeout for request-path fetches; anything slower is a throttled upstream. */
const GAME_FETCH_TIMEOUT_REQUEST_MS = positiveEnvMs('SCORES365_GAME_FETCH_TIMEOUT_MS', 6_000);
/** Background warmers/ingestors can afford to wait longer for a slow 365 answer. */
const GAME_FETCH_TIMEOUT_BACKGROUND_MS = positiveEnvMs(
  'SCORES365_GAME_FETCH_TIMEOUT_BACKGROUND_MS',
  12_000,
);

const GAME_BUDGET_LAPSED = Symbol('scores365-game-budget-lapsed');

/** Resolve with `fallback` once `budgetMs` passes; the underlying promise keeps running. */
async function settleWithinBudget<T>(
  promise: Promise<T>,
  budgetMs: number,
  fallback: T,
): Promise<{ value: T; lapsed: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lapsed = new Promise<typeof GAME_BUDGET_LAPSED>((resolve) => {
    timer = setTimeout(() => resolve(GAME_BUDGET_LAPSED), budgetMs);
    timer.unref?.();
  });
  try {
    const settled = await Promise.race([promise.catch(() => fallback), lapsed]);
    if (settled === GAME_BUDGET_LAPSED) return { value: fallback, lapsed: true };
    return { value: settled as T, lapsed: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchScores365GameOnce(
  gameId: number,
  langId: number,
  timeoutMs: number = GAME_FETCH_TIMEOUT_BACKGROUND_MS,
): Promise<Scores365Game | null> {
  const staleKey = lastGoodGameKey(gameId, langId);
  const lastGood = lastGoodGameByKey.get(staleKey) ?? null;
  try {
    const res = await fetch(scores365GameUrl(gameId, langId), {
      headers: scores365FetchHeaders(langId),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (interpretScores365GameFetch(res.status, res.ok ? {} : null) === 'gone' && !res.ok) {
      lastGoodGameByKey.delete(staleKey);
      setBoundedMapEntry(cachedGameByKey, gameCacheKey(gameId, langId), {
        fetchedAt: Date.now(),
        game: null,
      });
      logger.info(`[Scores365Experiment] game ${gameId} gone from 365 (HTTP ${res.status})`);
      return null;
    }
    if (!res.ok) {
      logger.warn(`[Scores365Experiment] HTTP ${res.status} for game ${gameId} lang=${langId}`);
      return lastGood;
    }
    const payload = (await res.json()) as Scores365GamePayload;
    const game = payload?.game ?? null;
    if (interpretScores365GameFetch(res.status, game) === 'gone') {
      lastGoodGameByKey.delete(staleKey);
      setBoundedMapEntry(cachedGameByKey, gameCacheKey(gameId, langId), {
        fetchedAt: Date.now(),
        game: null,
      });
      logger.info(
        `[Scores365Experiment] game ${gameId} empty payload — treating as retired`,
      );
      return null;
    }
    if (game) {
      void import('../utils/match-status-diag.util').then(({ diag365RawStatus }) => {
        diag365RawStatus(gameId, game, 'fetchScores365GameOnce');
      });
      setBoundedMapEntry(lastGoodGameByKey, staleKey, game);
      setBoundedMapEntry(cachedGameByKey, gameCacheKey(gameId, langId), {
        fetchedAt: Date.now(),
        game,
      });
      logger.debug(
        `[Scores365Experiment] game ${gameId} lang=${langId}: ${game.homeCompetitor?.name} ${normalize365Score(game.homeCompetitor?.score)}-${normalize365Score(game.awayCompetitor?.score)} ${game.awayCompetitor?.name} (${game.gameTimeDisplay ?? game.statusText}) events=${game.events?.length ?? 0}`,
      );
    }
    return game ?? lastGood;
  } catch (err: any) {
    logger.warn(`[Scores365Experiment] fetch failed for game ${gameId} lang=${langId}:`, err?.message);
    return lastGood;
  }
}

export async function fetchScores365GameById(
  gameId: number,
  options?: { force?: boolean; language?: string | null },
): Promise<Scores365Game | null> {
  if (!isScores365ExperimentEnabled() && !isNative365FixtureId(gameId)) return null;

  const langId = resolveScores365LangId(options?.language);
  const force = options?.force === true;
  const key = gameCacheKey(gameId, langId);
  const cached = cachedGameByKey.get(key);
  const lastGood = lastGoodGameByKey.get(lastGoodGameKey(gameId, langId)) ?? null;
  const ttlMs = resolveGameMemoryTtlMs(cached?.game ?? lastGood);

  if (cached && Date.now() - cached.fetchedAt >= 6 * 60 * 60 * 1000) {
    cachedGameByKey.delete(key);
  } else if (!force && cached && Date.now() - cached.fetchedAt < ttlMs) {
    return cached.game ?? lastGood;
  }

  // Finished matches do not need another 365 round-trip; the last good payload is stable.
  if (!force && lastGood && isEnded365Game(lastGood)) {
    return lastGood;
  }

  if (isWorldCupHistoricalOnlyMode()) {
    const durable = await prisma.cachedFixture.findFirst({
      where: {
        fullData: {
          path: ['_scores365GameId'],
          equals: gameId,
        },
      },
      select: { status: true, matchDate: true, leagueId: true },
    });
    const isHistorical =
      !!durable &&
      durable.leagueId === getScores365ExperimentConfig().leagueId &&
      (['FT', 'AET', 'PEN', 'CANC', 'ABD', 'AWD', 'WO'].includes(durable.status) ||
        durable.matchDate.getTime() < Date.now());
    if (isHistorical) return null;
  }

  let refresh = inFlightGameFetch.get(key);
  if (!refresh) {
    refresh = fetchScores365GameOnce(
      gameId,
      langId,
      force ? GAME_FETCH_TIMEOUT_BACKGROUND_MS : GAME_FETCH_TIMEOUT_REQUEST_MS,
    ).finally(() => {
      inFlightGameFetch.delete(key);
    });
    inFlightGameFetch.set(key, refresh);
  }

  // Background callers (warmers, ingestors) asked for fresh data and can wait for it.
  if (force) return refresh;

  // Stale-while-revalidate: a request-path caller never waits on 365 once any good
  // payload exists. The refresh above lands in cache for the next read.
  if (lastGood) return lastGood;

  // Cold miss: wait a bounded time so a throttled upstream cannot hold the HTTP
  // response hostage; the fetch keeps running into the cache regardless.
  const { value, lapsed } = await settleWithinBudget(refresh, GAME_REQUEST_BUDGET_MS, null);
  if (lapsed) {
    logger.warn(
      `[Scores365Experiment] game ${gameId} lang=${langId} reason=request_budget_exceeded budgetMs=${GAME_REQUEST_BUDGET_MS}`,
    );
  }
  return value;
}

/** Back-compat: default experiment gameId. */
export async function fetchScores365Game(
  force = false,
  language?: string | null,
): Promise<Scores365Game | null> {
  const gameId = getScores365ExperimentConfig().gameId;
  return fetchScores365GameById(gameId, { force, language });
}

async function fetchScores365FixturesPage(pathOrUrl: string, langId: number): Promise<Scores365FixturesPayload> {
  const normalized = rewriteScores365PagingPath(pathOrUrl, langId);
  const url = normalized.startsWith('http')
    ? normalized
    : `${SCORES365_WEB_ORIGIN}${normalized}`;
  const res = await fetch(url, {
    headers: scores365FetchHeaders(langId),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`365Scores fixtures HTTP ${res.status}`);
  }
  return (await res.json()) as Scores365FixturesPayload;
}

async function paginateScores365Fixtures(langId: number): Promise<Scores365Game[]> {
  const seen = new Set<number>();
  const all: Scores365Game[] = [];
  const add = (games?: Scores365Game[]) => {
    for (const g of games ?? []) {
      if (!seen.has(g.id)) {
        seen.add(g.id);
        all.push(g);
      }
    }
  };

  const first = await fetchScores365FixturesPage(scores365FixturesUrl(langId), langId);
  add(first.games);

  let prev = first.paging?.previousPage;
  for (let step = 0; prev && step < 40; step++) {
    const page = await fetchScores365FixturesPage(prev, langId);
    const before = all.length;
    add(page.games);
    if (all.length === before && !(page.games?.length)) break;
    prev = page.paging?.previousPage;
  }

  let next = first.paging?.nextPage;
  for (let step = 0; next && step < 40; step++) {
    const page = await fetchScores365FixturesPage(next, langId);
    const before = all.length;
    add(page.games);
    if (all.length === before && !(page.games?.length)) break;
    next = page.paging?.nextPage;
  }

  return all;
}

export async function fetchScores365WorldCupFixtures(
  options?: { force?: boolean; language?: string | null; liveRefresh?: boolean },
): Promise<Scores365Game[]> {
  if (!isScores365ExperimentEnabled()) return [];

  const langId = resolveScores365LangId(options?.language);
  const ttlMs = options?.liveRefresh
    ? Math.max(4_000, parseInt(process.env.SCORES365_FIXTURES_LIVE_CACHE_MS || '8000', 10) || 8_000)
    : Math.max(30_000, parseInt(process.env.SCORES365_FIXTURES_CACHE_MS || '60000', 10) || 60_000);
  const cached = cachedFixturesByLang.get(langId);
  if (!options?.force && cached && Date.now() - cached.fetchedAt < ttlMs) {
    return cached.games;
  }

  const inFlight = inFlightFixturesFetch.get(langId);
  if (inFlight) return inFlight;

  const promise = (async () => {
    try {
      const games = await paginateScores365Fixtures(langId);
      cachedFixturesByLang.set(langId, { fetchedAt: Date.now(), games });
      logger.info(`[Scores365Experiment] fixtures list lang=${langId}: ${games.length} games`);
      return games;
    } catch (err: any) {
      logger.warn('[Scores365Experiment] fixtures pagination failed:', err?.message);
      return cached?.games ?? [];
    } finally {
      inFlightFixturesFetch.delete(langId);
    }
  })();

  inFlightFixturesFetch.set(langId, promise);
  return promise;
}

function normalize365Score(score?: number): number | null {
  if (score == null || score < 0) return null;
  return score;
}

/** Round label from 365 (group stage vs knockout). Never reuse stale DB round when 365 omits groupName. */
export function resolve365FixtureRound(game: Scores365Game): string {
  if (game.groupName?.trim()) {
    return [game.roundName, game.groupName].filter(Boolean).join(' - ').trim();
  }
  if (game.roundName?.trim()) return game.roundName.trim();
  const display = game.competitionDisplayName ?? '';
  for (const sep of [' - ', ' – ', ' — ']) {
    if (!display.includes(sep)) continue;
    const tail = display.split(sep).pop()?.trim();
    if (tail && tail !== display.trim()) return tail;
  }
  return '';
}

/** Prefer live 365 competition label (includes knockout round names). */
export function resolve365LeagueDisplayName(game: Scores365Game, fallback?: string): string {
  const display = game.competitionDisplayName?.trim();
  if (display) return display;
  const round = resolve365FixtureRound(game);
  const base = fallback?.trim() || 'FIFA World Cup';
  return round ? `${base} - ${round}` : base;
}

async function map365GameToFixture(
  game: Scores365Game,
  dbRows: Awaited<ReturnType<typeof loadWorldCupDbFixtures>>,
  language?: string | null,
  options?: { refreshIfLive?: boolean },
): Promise<any | null> {
  let gameForMap = game;
  if (options?.refreshIfLive && is365Live(game)) {
    const fresh = await fetchScores365GameById(game.id, {
      language: resolveScores365AppLanguage(language),
    });
    if (fresh) gameForMap = fresh;
  }
  const dbRow = resolveDbFixtureFor365Game(gameForMap, dbRows);
  const base = dbRow ? matchCacheService.convertDbMatchToApiFormat(dbRow) : null;
  return mapScores365ToApiFootballFixture(
    gameForMap,
    base,
    dbRow?.fixtureId ?? game.id,
  );
}

/** Status rules validated against 365Scores feed (statusGroup, score -1, statusText). */
export function classifyScores365MatchStatus(
  game: Scores365Game,
): { short: string; long: string; elapsed: number | null; extra: number | null } {
  const homeRaw = game.homeCompetitor?.score;
  const awayRaw = game.awayCompetitor?.score;
  const text = (game.statusText ?? '').toLowerCase();
  const shortCode = (game.shortStatusText ?? '').trim().toLowerCase();
  const displayRaw = (game.gameTimeDisplay ?? '').trim();
  const display = displayRaw.toLowerCase();
  const minuteRaw = game.gameTime;
  const minute =
    minuteRaw != null && minuteRaw >= 0 ? Math.floor(minuteRaw) : null;
  const statusGroup = game.statusGroup;
  const stoppageFromDisplay = parse365StoppageExtra(displayRaw, minute);

  // Combined haystack across all textual status hints (365 forces EN upstream by
  // default, so English matches are primary; Arabic kept as best-effort).
  const hay = `${text} ${shortCode} ${display}`;
  const has = (...subs: string[]): boolean => subs.some((s) => hay.includes(s));

  const withExtra = (
    short: string,
    long: string,
    elapsed: number | null,
    extra: number | null = null,
  ) => ({ short, long, elapsed, extra });

  // ── Special match states — detected BEFORE the score/-1/statusGroup rules,
  //    because these carry score -1 (cancelled/postponed) or statusGroup 4
  //    (after ET/penalties) and would otherwise be mislabelled NS/FT. ──

  // Cancelled — terminal, never played to a result.
  if (has('cancel', 'ملغا', 'ألغيت', 'الغيت') || shortCode === 'canc' || shortCode === 'cnc') {
    return withExtra('CANC', 'Match Cancelled', null);
  }

  // Postponed — rescheduled to a later date.
  if (
    has('postpon', 'مؤجل', 'أجلت', 'اجلت') ||
    shortCode === 'pp' ||
    shortCode === 'postp' ||
    shortCode === 'pst'
  ) {
    return withExtra('PST', 'Match Postponed', null);
  }

  // Abandoned — started but not resumed (distinct from cancelled).
  if (has('abandon', 'walkover', 'awarded', 'بالانسحاب') || shortCode === 'abd' || shortCode === 'wo') {
    const short = has('walkover', 'awarded', 'بالانسحاب') ? 'WO' : 'ABD';
    return withExtra(short, short === 'WO' ? 'Walkover' : 'Match Abandoned', null);
  }

  // Penalty shootout — must be checked before the generic finished/live rules.
  const mentionsPenalties =
    has('penalt', 'ترجيح', 'shootout', 'pso') ||
    shortCode === 'pen' ||
    shortCode === 'ap' ||
    shortCode === 'pens';
  if (mentionsPenalties) {
    // Finished after penalties vs. shootout currently in progress.
    if (statusGroup === 4 || has('after', 'ended', 'انته', 'full')) {
      return withExtra('PEN', 'Penalty Shootout - Finished', 120);
    }
    return withExtra('P', 'Penalty Shootout', 120);
  }

  // Extra time (live) / after extra time (finished) / break before ET.
  const mentionsExtraTime =
    has('extra time', 'extra-time', 'e.t.', 'after extra', 'after et', 'إضاف', 'اضاف', 'وقت اضافي') ||
    shortCode === 'et' ||
    shortCode === 'aet' ||
    shortCode === 'et1' ||
    shortCode === 'et2' ||
    shortCode === 'aet1' ||
    shortCode === 'aet2';
  if (mentionsExtraTime) {
    if (statusGroup === 4 || has('after extra', 'after et', 'ended', 'انته', 'full time')) {
      return withExtra('AET', 'After Extra Time', 120);
    }
    if (has('break', 'استراح', 'فاصل')) {
      return withExtra('BT', 'Extra Time Break', 105);
    }
    const el = minute != null ? Math.min(Math.max(minute, 91), 120) : 91;
    return withExtra('ET', 'Extra Time', el, stoppageFromDisplay);
  }

  // Interrupted — temporarily halted, expected to resume (kept live so the
  // client keeps polling and shows the last minute).
  if (has('interrupt', 'انقطع', 'انقطاع') || shortCode === 'int') {
    return withExtra('INT', 'Match Interrupted', minute, stoppageFromDisplay);
  }

  // Suspended — halted, may resume later (also kept polling).
  if (
    has('suspend', 'معلق', 'موقوف', 'to be resumed') ||
    shortCode === 'susp' ||
    shortCode === 'sus'
  ) {
    return withExtra('SUSP', 'Match Suspended', minute, stoppageFromDisplay);
  }

  // 365 statusGroup: 2 = scheduled, 3 = live, 4 = finished (verified on allscores).
  // Score placeholders of -1 are common for scheduled games and right at kickoff.
  // Only force NS when statusGroup is actually scheduled (2). For live (3) or
  // finished (4), fall through so statusGroup / text rules can classify correctly —
  // otherwise a finished game with a momentary score=-1 glitch gets written as NS.
  if ((homeRaw === -1 || awayRaw === -1) && statusGroup !== 2) {
    logger.warn(
      `[365Status] score=-1 with statusGroup=${statusGroup} for game ${game.id} — potential upstream lag, not forcing NS`,
    );
  }
  if ((homeRaw === -1 || awayRaw === -1) && statusGroup === 2) {
    return withExtra('NS', 'Not Started', null);
  }

  if (statusGroup === 2) {
    return withExtra('NS', 'Not Started', null);
  }

  if (statusGroup === 4) {
    return withExtra('FT', 'Match Finished', 90, null);
  }

  if (
    text.includes('schedul') ||
    text.includes('postpon') ||
    shortCode === 'ns' ||
    shortCode === 'sched'
  ) {
    return withExtra('NS', 'Not Started', null);
  }

  const isFinishedText =
    text.includes('انته') ||
    text.includes('ended') ||
    text.includes('finish') ||
    text.includes('after pen') ||
    text.includes('full time') ||
    text.includes('fulltime') ||
    shortCode === 'ft' ||
    shortCode === 'aet' ||
    shortCode === 'pen' ||
    shortCode.includes('ended') ||
    display === 'ft' ||
    display.includes('ended');

  if (isFinishedText) {
    return withExtra('FT', 'Match Finished', 90, null);
  }

  // 365 may keep statusGroup=3 with a stuck `90+N` / `2nd Half` after full time.
  // Only clocks past any real stoppage (90+20) count as FT — a 90+12 can still
  // produce goals.
  const maxSecondHalfMinute = 90 + MAX_PLAUSIBLE_STOPPAGE;
  if (
    statusGroup === 3 &&
    ((minute != null && minute >= maxSecondHalfMinute) ||
      (minute != null &&
        minute >= 90 &&
        stoppageFromDisplay != null &&
        stoppageFromDisplay >= MAX_PLAUSIBLE_STOPPAGE))
  ) {
    return withExtra('FT', 'Match Finished', 90, null);
  }

  const kickoffMs = game.startTime ? Date.parse(game.startTime) : NaN;
  if (
    statusGroup === 3 &&
    Number.isFinite(kickoffMs) &&
    Date.now() - kickoffMs >= STALE_2H_AGE_MIN * 60 * 1000 &&
    minute != null &&
    minute >= 90
  ) {
    return withExtra('FT', 'Match Finished', 90, null);
  }

  // Stale/high clocks — finished matches sometimes keep gameTime > 90 without FT text.
  if (minute != null && minute > 120) {
    return withExtra('FT', 'Match Finished', 90);
  }
  if (statusGroup !== 3 && minute != null && minute >= 90) {
    return withExtra('FT', 'Match Finished', 90);
  }
  if (minute != null && minute >= maxSecondHalfMinute) {
    return withExtra('FT', 'Match Finished', 90);
  }

  if (
    text.includes('استراح') ||
    text.includes('halftime') ||
    text.includes('half time') ||
    text.includes('half-time') ||
    shortCode === 'ht'
  ) {
    // 365 can keep a match suspended at the break on HT for the rest of the day.
    if (
      Number.isFinite(kickoffMs) &&
      Date.now() - kickoffMs >= STALE_HALFTIME_AGE_MIN * 60 * 1000
    ) {
      return withExtra('SUSP', 'Match Suspended', 45);
    }
    return withExtra('HT', 'Halftime', 45);
  }

  // Period text / `45+N` display decide the half before the raw clock, so
  // first-half stoppage (gameTime 46–50) is not mistaken for the second half.
  // The clock alone only counts for live statusGroup.
  const half = resolve365InPlayHalf({
    text: `${text} ${shortCode}`,
    display: displayRaw,
    minute,
    startTime: game.startTime,
    allowClock: statusGroup === 3,
  });

  if (half === '2H') {
    const elapsed =
      minute != null ? Math.min(Math.max(minute, 46), maxSecondHalfMinute) : 46;
    // When clock is still at 90 but display is `90+4`, keep elapsed at 90 and set extra.
    const pinnedExtra =
      elapsed === 90 && stoppageFromDisplay != null
        ? stoppageFromDisplay
        : elapsed > 90
          ? null
          : stoppageFromDisplay;
    const displayElapsed =
      elapsed === 90 && pinnedExtra != null ? 90 : elapsed;
    return withExtra('2H', 'Second Half', displayElapsed, pinnedExtra);
  }

  if (half === '1H') {
    const elapsed = minute;
    const pinnedExtra =
      elapsed === 45 && stoppageFromDisplay != null
        ? stoppageFromDisplay
        : elapsed != null && elapsed > 45
          ? null
          : stoppageFromDisplay;
    return withExtra('1H', 'First Half', elapsed, pinnedExtra);
  }

  if (statusGroup === 3) {
    return withExtra(
      'LIVE',
      'In Progress',
      minute != null ? Math.min(minute, maxSecondHalfMinute) : null,
      stoppageFromDisplay,
    );
  }

  return withExtra('NS', 'Not Started', null);
}

function map365Status(
  game: Scores365Game,
): { short: string; long: string; elapsed: number | null; extra: number | null } {
  return classifyScores365MatchStatus(game);
}

function is365Live(game: Scores365Game): boolean {
  const status = classifyScores365MatchStatus(game);
  // INT/SUSP resume later — keep them in the live set so the client keeps
  // polling and picks up the restart without waiting for a bulk sync.
  return ['1H', '2H', 'HT', 'ET', 'BT', 'P', 'LIVE', 'INT', 'SUSP'].includes(status.short);
}

function calendarDateFromStart(
  startTime?: string,
  timezone = process.env.SCORES365_TIMEZONE || 'Africa/Cairo',
): string | null {
  if (!startTime) return null;
  const d = new Date(startTime);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

async function loadBaseFixture(fixtureId: number): Promise<FixtureFromAPI | null> {
  const dbRow = await prisma.cachedFixture.findUnique({ where: { fixtureId } });
  if (dbRow) {
    return matchCacheService.convertDbMatchToApiFormat(dbRow);
  }
  return null;
}

/** 365Scores competitor (national team) crest URL. */
function build365CompetitorLogo(competitorId?: number): string {
  if (!competitorId) return '';
  return `https://imagecache.365scores.com/image/upload/f_png,w_68,h_68,c_limit,q_auto:eco,dpr_2/v3/Competitors/${competitorId}`;
}

/** Stable 365 competition logo (v2 path resolves for most competitions). */
function build365CompetitionLogo(competitionId?: number | null): string {
  if (!competitionId || competitionId <= 0) return '';
  return `https://imagecache.365scores.com/image/upload/f_png,w_68,h_68,c_limit,q_auto:eco,dpr_2/v2/Competitions/${competitionId}`;
}

function getScores365WorldCupCompetitionId(): number {
  return getScores365CompetitionId();
}

/**
 * League identity for a 365 game. Non-WC competitions must NEVER fall through to
 * WORLD_CUP_LEAGUE_ID (1) — that makes the app show the World Cup trophy logo.
 */
function resolveLeagueOverridesFrom365Game(
  game: Scores365Game,
  existing?: SynthesizeBaseOverrides | null,
): SynthesizeBaseOverrides {
  const cfg = getScores365ExperimentConfig();
  const competitionId = game.competitionId ?? null;
  const wcCompetitionId = getScores365WorldCupCompetitionId();
  const isWcCompetition = competitionId != null && competitionId === wcCompetitionId;

  if (competitionId != null && competitionId > 0 && !isWcCompetition) {
    const syntheticId = scores365CompetitionToLeagueId(competitionId);
    return {
      leagueId: syntheticId,
      season: existing?.season ?? cfg.season,
      leagueName:
        existing?.leagueName ??
        resolve365LeagueDisplayName(game, game.competitionDisplayName ?? 'League'),
      country: existing?.country && existing.country !== 'World' ? existing.country : existing?.country,
      leagueLogo:
        (existing?.leagueLogo && existing.leagueLogo.trim()) ||
        build365CompetitionLogo(competitionId),
    };
  }

  // WC competition (or missing competitionId on a known WC base): keep WC league id.
  if (isWcCompetition || existing?.leagueId === cfg.leagueId) {
    return {
      leagueId: cfg.leagueId,
      season: existing?.season ?? cfg.season,
      leagueName: existing?.leagueName ?? resolve365LeagueDisplayName(game, 'FIFA World Cup'),
      country: existing?.country ?? 'World',
      leagueLogo: existing?.leagueLogo ?? '',
    };
  }

  // Unknown competition and no WC base — still prefer synthetic id when we have competitionId.
  if (competitionId != null && competitionId > 0) {
    return {
      leagueId: scores365CompetitionToLeagueId(competitionId),
      season: existing?.season ?? cfg.season,
      leagueName:
        existing?.leagueName ??
        resolve365LeagueDisplayName(game, game.competitionDisplayName ?? 'League'),
      country: existing?.country,
      leagueLogo:
        (existing?.leagueLogo && existing.leagueLogo.trim()) ||
        build365CompetitionLogo(competitionId),
    };
  }

  return {
    leagueId: existing?.leagueId ?? cfg.leagueId,
    season: existing?.season ?? cfg.season,
    leagueName: existing?.leagueName,
    country: existing?.country,
    leagueLogo: existing?.leagueLogo,
  };
}

/**
 * Offset applied to a 365Scores competitionId to derive a synthetic `leagueId`
 * for non-WC leagues. Keeps 365's ID space from colliding with API-Football
 * leagueIds (which are well below this offset) while staying internally
 * consistent for calendar grouping and per-league endpoints.
 * (Implementation: ../utils/scores365-league-id.util.ts — re-exported at module top.)
 */

/** Optional league overrides for non-WC synthetic fixtures (defaults to WC). */
export interface SynthesizeBaseOverrides {
  leagueId?: number;
  season?: number;
  leagueName?: string;
  country?: string;
  leagueLogo?: string;
}

/**
 * Build a FixtureFromAPI base directly from a 365Scores game when no API-Football
 * cachedFixture row exists. Teams come straight from game.homeCompetitor/awayCompetitor
 * (so detect365TeamAlignment resolves to non-swapped). League defaults to the WC
 * league/season; pass `overrides` to synthesize non-WC leagues (allscores path).
 */
export function synthesizeBaseFrom365Game(
  game: Scores365Game,
  fixtureId: number,
  overrides?: SynthesizeBaseOverrides,
): FixtureFromAPI {
  const cfg = getScores365ExperimentConfig();
  const league = resolveLeagueOverridesFrom365Game(game, overrides ?? null);
  const status = map365Status(game);
  // Guard against missing/malformed 365 startTime: an invalid kickoff string
  // propagates to clients where `new Date(...).toISOString()` throws
  // `RangeError: Date value out of bounds` under Hermes.
  const kickoff = (() => {
    if (game.startTime) {
      const parsed = new Date(game.startTime);
      if (!Number.isNaN(parsed.getTime())) return game.startTime;
    }
    return new Date().toISOString();
  })();
  const home = game.homeCompetitor;
  const away = game.awayCompetitor;
  const homeScore = normalize365Score(home?.score);
  const awayScore = normalize365Score(away?.score);
  const round = resolve365FixtureRound(game);
  const venue = map365VenueFields(game.venue);
  const officials = map365OfficialNames(game.officials);
  const preferredTvCountry = parseInt(process.env.SCORES365_USER_COUNTRY_ID || '131', 10);
  const tvNetworks = pick365BroadcastNames(
    game.tvNetworks,
    Number.isFinite(preferredTvCountry) ? preferredTvCountry : 131,
  );
  recordDiscoveredBroadcastChannels(tvNetworks);
  // Synthetic base is always non-swapped (teams taken straight from the 365 game).
  const { extratime, penalty } = resolve365ExtraAndPenalty(
    game,
    { swapped: false },
    status.short,
    { home: homeScore, away: awayScore },
  );

  return {
    fixture: {
      id: fixtureId,
      referee: officials[0] ?? null,
      timezone: 'UTC',
      date: kickoff,
      timestamp: Math.floor(new Date(kickoff).getTime() / 1000),
      periods: { first: null, second: null },
      venue: {
        id: venue.id,
        name: venue.name,
        city: venue.city,
        capacity: venue.capacity,
        attendance: venue.attendance,
        image: venue.image,
      },
      status: {
        long: status.long,
        short: status.short,
        elapsed: status.elapsed,
        extra: status.extra ?? null,
      },
    },
    league: {
      id: league.leagueId ?? cfg.leagueId,
      name:
        league.leagueName ??
        resolve365LeagueDisplayName(game, overrides?.leagueName ?? 'FIFA World Cup'),
      country: league.country ?? overrides?.country ?? 'World',
      logo: league.leagueLogo ?? overrides?.leagueLogo ?? '',
      flag: null,
      season: league.season ?? overrides?.season ?? cfg.season,
      round,
    },
    teams: {
      home: {
        id: home?.id ?? 0,
        name: home?.name ?? 'Home',
        logo: build365CompetitorLogo(home?.id),
        winner: null,
      },
      away: {
        id: away?.id ?? 0,
        name: away?.name ?? 'Away',
        logo: build365CompetitorLogo(away?.id),
        winner: null,
      },
    },
    goals: { home: homeScore, away: awayScore },
    score: {
      halftime: { home: null, away: null },
      fulltime: { home: homeScore, away: awayScore },
      extratime: extratime ?? { home: null, away: null },
      penalty: penalty ?? { home: null, away: null },
    },
    ...(officials.length ? { _officials: officials } : {}),
    ...(tvNetworks.length ? { _tvNetworks: tvNetworks } : {}),
  } as unknown as FixtureFromAPI;
}

export async function loadWorldCupDbFixtures(leagueId: number, season: number) {
  const ttlMs = 5 * 60_000;
  if (
    cachedWorldCupDbRows &&
    cachedWorldCupDbRows.leagueId === leagueId &&
    cachedWorldCupDbRows.season === season &&
    Date.now() - cachedWorldCupDbRows.fetchedAt < ttlMs
  ) {
    return cachedWorldCupDbRows.rows;
  }

  const rows = await prisma.cachedFixture.findMany({
    where: { leagueId, leagueSeason: season },
    orderBy: { matchDate: 'asc' },
  });
  cachedWorldCupDbRows = { leagueId, season, fetchedAt: Date.now(), rows };
  return rows;
}

function kickoffMs(iso?: string): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? null : ms;
}

const teamNamesMatch = teamNamesLooselyMatch;

type Scores365TeamAlignment = { swapped: boolean };

function synthesizeOverridesFromBase(
  base: FixtureFromAPI | null | undefined,
): SynthesizeBaseOverrides | undefined {
  if (!base?.league) return undefined;
  return {
    leagueId: base.league.id,
    season: base.league.season,
    leagueName: base.league.name,
    country: base.league.country,
    leagueLogo: base.league.logo,
  };
}

/**
 * Resolve the API-football base row + home/away alignment for a 365 game.
 * When a cached DB row exists but team labels differ from 365 (AR vs EN,
 * stale API-Football names), fall back to a synthetic base built from 365.
 */
async function resolve365BaseAndAlignment(
  game: Scores365Game,
  fixtureId: number,
  baseInput?: FixtureFromAPI | null,
): Promise<{ base: FixtureFromAPI; alignment: Scores365TeamAlignment } | null> {
  let base =
    baseInput ?? (await loadBaseFixture(fixtureId)) ?? null;
  let alignment = base ? detect365TeamAlignment(game, base) : null;

  if (!alignment) {
    const overrides = resolveLeagueOverridesFrom365Game(
      game,
      synthesizeOverridesFromBase(base),
    );
    base = synthesizeBaseFrom365Game(game, fixtureId, overrides);
    alignment = detect365TeamAlignment(game, base);
  }

  if (!alignment || !base) return null;
  return { base, alignment };
}

function scoreDbRowTeamsFor365Game(
  game: Scores365Game,
  row: { homeTeamName: string; awayTeamName: string },
): { direct: number; swapped: number } {
  const h365 = game.homeCompetitor?.name;
  const a365 = game.awayCompetitor?.name;
  let direct = 0;
  let swapped = 0;
  if (teamNamesMatch(h365, row.homeTeamName)) direct++;
  if (teamNamesMatch(a365, row.awayTeamName)) direct++;
  if (teamNamesMatch(h365, row.awayTeamName)) swapped++;
  if (teamNamesMatch(a365, row.homeTeamName)) swapped++;
  return { direct, swapped };
}

function detect365TeamAlignment(
  game: Scores365Game,
  base: FixtureFromAPI,
): Scores365TeamAlignment | null {
  const h365Id = game.homeCompetitor?.id;
  const a365Id = game.awayCompetitor?.id;
  const homeId = base.teams.home?.id;
  const awayId = base.teams.away?.id;

  if (h365Id && a365Id && homeId && awayId) {
    if (h365Id === homeId && a365Id === awayId) return { swapped: false };
    if (h365Id === awayId && a365Id === homeId) return { swapped: true };
  }

  const h365 = game.homeCompetitor?.name;
  const a365 = game.awayCompetitor?.name;
  const dbHome = base.teams.home?.name;
  const dbAway = base.teams.away?.name;

  const direct =
    (teamNamesMatch(h365, dbHome) ? 1 : 0) + (teamNamesMatch(a365, dbAway) ? 1 : 0);
  const swapped =
    (teamNamesMatch(h365, dbAway) ? 1 : 0) + (teamNamesMatch(a365, dbHome) ? 1 : 0);

  if (direct >= 2) return { swapped: false };
  if (swapped >= 2) return { swapped: true };
  if (direct === 1 && swapped === 0) return { swapped: false };
  if (swapped === 1 && direct === 0) return { swapped: true };
  return null;
}

/**
 * Fetch 365 game for structural mapping (always EN) plus optional localized
 * payload for display-name overlay when the app language is Arabic.
 */
async function fetch365GamePair(
  gameId: number,
  appLang: 'ar' | 'en',
  force = false,
): Promise<{ structural: Scores365Game | null; localized: Scores365Game | null }> {
  if (appLang === 'en') {
    const structural = await fetchScores365GameById(gameId, { language: 'en', force });
    return { structural, localized: null };
  }
  const [structural, localized] = await Promise.all([
    fetchScores365GameById(gameId, { language: 'en', force }),
    fetchScores365GameById(gameId, { language: appLang, force }),
  ]);
  return { structural, localized };
}

/** Shared EN-structural resolve used by bundle, events, and fixture mappers. */
async function resolve365ExperimentCore(
  fixtureId: number,
  gameId: number,
  language?: string | null,
  options?: { force?: boolean },
): Promise<{
  game: Scores365Game;
  gameLocalized: Scores365Game | null;
  base: FixtureFromAPI;
  alignment: Scores365TeamAlignment;
} | null> {
  const force = options?.force === true;
  const appLang = resolveScores365AppLanguage(language);
  const { structural, localized } = await fetch365GamePair(gameId, appLang, force);
  if (!structural) return null;

  const resolved = await resolve365BaseAndAlignment(structural, fixtureId);
  if (!resolved) return null;

  return {
    game: structural,
    gameLocalized: localized,
    base: resolved.base,
    alignment: resolved.alignment,
  };
}

function validate365MappedEvents(
  fixtureId: number,
  game: Scores365Game,
  base: FixtureFromAPI,
  alignment: Scores365TeamAlignment,
  events: any[],
  expectedHome: number | null,
  expectedAway: number | null,
): any[] {
  const homeId = base.teams.home?.id;
  const awayId = base.teams.away?.id;
  if (
    !homeId ||
    !awayId ||
    eventsMatch365ScoreLine(events, homeId, awayId, expectedHome, expectedAway)
  ) {
    return events;
  }
  if (shouldServe365EventsDespiteMismatch(game, events)) {
    logger.warn(
      `[Scores365Experiment] fixture ${fixtureId}: events/score tally mismatch — serving ${events.length} events anyway`,
    );
    return events;
  }
  logger.warn(
    `[Scores365Experiment] drop events for fixture ${fixtureId}: tally ${JSON.stringify(tallyGoalsFromMappedEvents(events, homeId, awayId))} ≠ 365 score ${expectedHome}-${expectedAway}`,
  );
  return [];
}

export function resolveDbFixtureFor365Game(
  game: Scores365Game,
  dbRows: Awaited<ReturnType<typeof loadWorldCupDbFixtures>>,
) {
  const gameMs = kickoffMs(game.startTime);
  if (gameMs == null) return null;

  const maxDeltaMs = 3 * 60 * 60 * 1000;
  type Candidate = {
    row: (typeof dbRows)[number];
    delta: number;
    teamHits: number;
    swapped: boolean;
  };
  const candidates: Candidate[] = [];

  for (const row of dbRows) {
    const rowMs = row.matchTimestamp
      ? row.matchTimestamp * 1000
      : row.matchDate.getTime();
    const delta = Math.abs(rowMs - gameMs);
    if (delta > maxDeltaMs) continue;

    const { direct, swapped } = scoreDbRowTeamsFor365Game(game, row);
    const teamHits = Math.max(direct, swapped);
    if (teamHits < 2) continue;

    candidates.push({
      row,
      delta,
      teamHits,
      swapped: swapped > direct,
    });
  }

  if (!candidates.length) {
    // Expected now: callers fall back to a synthetic base built from 365 data.
    logger.debug(
      `[Scores365Experiment] no API-Football row for 365 game ${game.id} (${game.homeCompetitor?.name} vs ${game.awayCompetitor?.name}) — using synthetic fixture`,
    );
    return null;
  }

  candidates.sort((a, b) => a.delta - b.delta || b.teamHits - a.teamHits);
  const best = candidates[0];
  const tied = candidates.filter(
    (c) => c.delta === best.delta && c.teamHits === best.teamHits,
  );
  if (tied.length > 1) {
    logger.warn(
      `[Scores365Experiment] ambiguous DB mapping for 365 game ${game.id}: ${tied.map((c) => c.row.fixtureId).join(', ')}`,
    );
    return null;
  }

  return best.row;
}

function map365CompetitorToBaseTeam(
  competitorId: number,
  game: Scores365Game,
  base: FixtureFromAPI,
  alignment: Scores365TeamAlignment,
): FixtureFromAPI['teams']['home'] {
  const is365Home = competitorId === game.homeCompetitor?.id;
  const is365Away = competitorId === game.awayCompetitor?.id;
  const mapsToDbHome = alignment.swapped ? is365Away : is365Home;
  return mapsToDbHome ? base.teams.home : base.teams.away;
}

function resolve365Scores(
  game: Scores365Game,
  alignment: Scores365TeamAlignment,
): { home: number | null; away: number | null } {
  const home365 = normalize365Score(game.homeCompetitor?.score);
  const away365 = normalize365Score(game.awayCompetitor?.score);
  return alignment.swapped
    ? { home: away365, away: home365 }
    : { home: home365, away: away365 };
}

type ScorePair = { home: number | null; away: number | null };

/** Read a direct penalty-shootout tally from a 365 competitor when present. */
function readCompetitorPenaltyScore(competitor?: Scores365Competitor): number | null {
  const raw = competitor?.penaltyScore;
  if (typeof raw === 'number' && raw >= 0) return raw;
  return null;
}

/**
 * Count shootout penalties per team from the raw 365 events.
 * Only used while the match is in a shootout (P) or finished after penalties
 * (PEN); guarded to `gameTime >= 120` so in-play / extra-time penalties are not
 * mistaken for shootout kicks. "Missed"/"saved" kicks are not counted as scored.
 */
function tallyShootoutFromRawEvents(
  game: Scores365Game,
  alignment: Scores365TeamAlignment,
): ScorePair | null {
  const events = game.events ?? [];
  if (!events.length) return null;

  let home365 = 0;
  let away365 = 0;
  let found = false;
  for (const ev of events) {
    const name = `${ev.eventType?.name ?? ''} ${ev.eventType?.subTypeName ?? ''}`.toLowerCase();
    const isPenaltyKick = /penalt/.test(name) || /shootout/.test(name);
    if (!isPenaltyKick) continue;
    const gt = ev.gameTime ?? 0;
    if (gt < 120) continue; // exclude normal-time / extra-time penalties
    found = true;
    const scored = !/miss|saved|fail/.test(name);
    if (!scored) continue;
    if (ev.competitorId === game.homeCompetitor?.id) home365 += 1;
    else if (ev.competitorId === game.awayCompetitor?.id) away365 += 1;
  }
  if (!found) return null;
  return alignment.swapped
    ? { home: away365, away: home365 }
    : { home: home365, away: away365 };
}

/**
 * Resolve extra-time and penalty-shootout score lines for a 365 game.
 * - extratime: total goals after ET (365 does not split the 90' vs ET score,
 *   so we surface the aggregate goals which is what the app displays).
 * - penalty: from a direct competitor field if 365 exposes one, else tallied
 *   from shootout events. Only populated for ET/AET/P/PEN states.
 */
function resolve365ExtraAndPenalty(
  game: Scores365Game,
  alignment: Scores365TeamAlignment,
  statusShort: string,
  goals: ScorePair,
): { extratime: ScorePair | null; penalty: ScorePair | null } {
  const isExtraTime = statusShort === 'ET' || statusShort === 'AET' || statusShort === 'BT';
  const isShootout = statusShort === 'P' || statusShort === 'PEN';

  const extratime: ScorePair | null =
    isExtraTime || isShootout
      ? { home: goals.home, away: goals.away }
      : null;

  let penalty: ScorePair | null = null;
  if (isShootout) {
    const homeDirect = readCompetitorPenaltyScore(game.homeCompetitor);
    const awayDirect = readCompetitorPenaltyScore(game.awayCompetitor);
    if (homeDirect != null || awayDirect != null) {
      penalty = alignment.swapped
        ? { home: awayDirect, away: homeDirect }
        : { home: homeDirect, away: awayDirect };
    } else {
      penalty = tallyShootoutFromRawEvents(game, alignment);
    }
  }

  return { extratime, penalty };
}

export type Scores365SettlementSnapshot = {
  status: string;
  homeScore: number | null;
  awayScore: number | null;
  penaltyHome: number | null;
  penaltyAway: number | null;
  /** Names in the same orientation as the returned scores (the base fixture's sides). */
  homeTeamName: string | null;
  awayTeamName: string | null;
};

/**
 * Settlement view of a 365 game (A2, A4): same classifier, home/away alignment
 * and shootout tally the fixture writer uses. Terminal statuses require
 * statusGroup 4 — the display classifier may infer FT from a stuck 90+ clock.
 */
export async function settlementSnapshotFrom365Game(
  game: Scores365Game,
  fixtureId: number,
): Promise<Scores365SettlementSnapshot | null> {
  // A mapped (non-native) fixture must align against its stored teams; the
  // synthetic-base fallback would silently assume "not swapped".
  let alignment: Scores365TeamAlignment | null;
  let homeTeamName: string | null = null;
  let awayTeamName: string | null = null;
  if (isNative365FixtureId(fixtureId)) {
    const resolved = await resolve365BaseAndAlignment(game, fixtureId);
    alignment = resolved?.alignment ?? null;
    homeTeamName = resolved?.base.teams.home.name ?? null;
    awayTeamName = resolved?.base.teams.away.name ?? null;
  } else {
    const base = await loadBaseFixture(fixtureId);
    alignment = base ? detect365TeamAlignment(game, base) : null;
    homeTeamName = base?.teams.home.name ?? null;
    awayTeamName = base?.teams.away.name ?? null;
  }
  if (!alignment) return null;
  const classified = classifyScores365MatchStatus(game).short;
  const terminal = classified === 'FT' || classified === 'AET' || classified === 'PEN';
  const status = terminal && game.statusGroup !== 4 ? 'LIVE' : classified;
  const goals = resolve365Scores(game, alignment);
  const { penalty } = resolve365ExtraAndPenalty(game, alignment, status, goals);
  return {
    status,
    homeScore: goals.home,
    awayScore: goals.away,
    penaltyHome: penalty?.home ?? null,
    penaltyAway: penalty?.away ?? null,
    homeTeamName,
    awayTeamName,
  };
}

function tallyGoalsFromMappedEvents(
  events: Array<{ type?: string; detail?: string; team?: { id?: number } }>,
  homeId: number,
  awayId: number,
): { home: number; away: number } {
  let home = 0;
  let away = 0;
  for (const e of events) {
    if (e.type !== 'Goal') continue;
    const detail = (e.detail || '').toLowerCase();
    if (detail.includes('missed')) continue;
    const isOwn = detail.includes('own');
    const teamId = e.team?.id;
    if (teamId === homeId) {
      if (isOwn) away++;
      else home++;
    } else if (teamId === awayId) {
      if (isOwn) home++;
      else away++;
    }
  }
  return { home, away };
}

function eventsMatch365ScoreLine(
  events: Array<{ type?: string; detail?: string; team?: { id?: number } }>,
  homeId: number,
  awayId: number,
  expectedHome: number | null,
  expectedAway: number | null,
): boolean {
  // Many 365 leagues publish score but no event timeline — empty events are valid.
  if (!events.length) return true;
  if (expectedHome == null || expectedAway == null) return true;
  const tallied = tallyGoalsFromMappedEvents(events, homeId, awayId);
  const expectedTotal = expectedHome + expectedAway;
  const talliedTotal = tallied.home + tallied.away;
  if (talliedTotal === expectedTotal) return true;
  // Per-team exact match (strict)
  return tallied.home === expectedHome && tallied.away === expectedAway;
}

function shouldServe365EventsDespiteMismatch(
  game: Scores365Game,
  events: Array<{ type?: string }>,
): boolean {
  if (!events.length) return false;
  if (!is365FinishedGame(game)) return true;
  return true;
}

function normaliseNameKey(s?: string): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();
}

interface MemberLookup {
  byId: Map<number, Scores365Member>;
  byNormName: Map<string, Scores365Member>;
}

function memberNameLookup(game: Scores365Game): Map<number, Scores365Member> {
  const map = new Map<number, Scores365Member>();
  for (const m of game.members ?? []) {
    map.set(m.id, m);
  }
  return map;
}

/** Extended lookup used in mapScores365Lineups — id + normalised name/shortName. */
function buildMemberLookup(game: Scores365Game): MemberLookup {
  const byId = new Map<number, Scores365Member>();
  const byNormName = new Map<string, Scores365Member>();
  for (const m of game.members ?? []) {
    byId.set(m.id, m);
    const nName = normaliseNameKey(m.name);
    const nShort = normaliseNameKey(m.shortName);
    if (nName) byNormName.set(nName, m);
    if (nShort && nShort !== nName) byNormName.set(nShort, m);
  }
  return { byId, byNormName };
}

function lookupMember(lookup: MemberLookup, id: number, rawName?: string): Scores365Member | undefined {
  return lookup.byId.get(id) ?? (rawName ? lookup.byNormName.get(normaliseNameKey(rawName)) : undefined);
}

/**
 * `competitor.lineups.members[].id` is a per-game roster row id, not an athlete id.
 * Career, match report, and headshot endpoints only accept `game.members[].athleteId`.
 */
function resolveLineupAthleteId(
  game: Scores365Game,
  sideLabel: string,
  memberId: number,
  meta: Scores365Member | undefined,
): number {
  const athleteId = meta?.athleteId;
  if (athleteId != null && athleteId > 0) return athleteId;
  logger.warn(
    `[Scores365Lineups] game ${game.id} ${sideLabel}: member id=${memberId} name="${meta?.name ?? '?'}" has no athleteId in game.members — player screens will be unavailable`,
  );
  return memberId;
}

export function posFrom365(shortName?: string | null): string | null {
  if (!shortName) return null;
  const s = shortName.toLowerCase();
  if (s.includes('goalkeeper') || s.includes('keeper') || s.includes('حارس')) return 'G';
  // "Defensive Midfield" is a midfielder, so the midfield check runs before the defence one.
  if (s.includes('mid') || s.includes('وسط')) return 'M';
  if (s.includes('back') || s.includes('defen') || s.includes('دفاع') || s.includes('مداف')) return 'D';
  if (
    s.includes('forward') ||
    s.includes('attack') ||
    s.includes('striker') ||
    s.includes('wing') ||
    s.includes('هجوم') ||
    s.includes('مهاج')
  ) {
    return 'F';
  }
  return null;
}

const POSITION_ID_TO_POS: Record<number, string> = { 1: 'G', 2: 'D', 3: 'M', 4: 'F' };

/** Coarse position id from 365 beats parsing the role label; the label is the fallback. */
function posFrom365Member(member: Scores365LineupMember): string | null {
  const byId = member.position?.id != null ? POSITION_ID_TO_POS[member.position.id] : undefined;
  if (byId) return byId;
  return (
    posFrom365(member.position?.name ?? member.position?.shortName) ??
    posFrom365(member.formation?.shortName ?? member.formation?.name)
  );
}

const POS_SORT_ORDER: Record<string, number> = { G: 0, D: 1, M: 2, F: 3 };

/**
 * True when the starters' `yardFormation` describes real pitch rows. 365 marks
 * name-only lineups with `hasFieldPositions: false` and parks everyone on line 1,
 * which would otherwise render eleven players in a single row.
 */
export function lineupHasFieldPositions(
  lineups: { hasFieldPositions?: boolean } | null | undefined,
  starters: Array<{ yardFormation?: { line?: number } }>,
): boolean {
  if (lineups?.hasFieldPositions === true) return true;
  const lines = new Set<number>();
  for (const m of starters) {
    if (typeof m.yardFormation?.line === 'number') lines.add(m.yardFormation.line);
  }
  return lines.size >= 2;
}

/**
 * Build a formation label such as `3-5-2` from coarse positions when 365 sends an
 * empty `formation`. Returns null unless exactly one goalkeeper and every other
 * starter has a known outfield position.
 */
export function deriveFormationFromPositions(
  positions: Array<string | null | undefined>,
): string | null {
  if (positions.length < 7) return null;
  const counts = { G: 0, D: 0, M: 0, F: 0 };
  for (const pos of positions) {
    if (pos !== 'G' && pos !== 'D' && pos !== 'M' && pos !== 'F') return null;
    counts[pos] += 1;
  }
  if (counts.G !== 1) return null;
  const segments = [counts.D, counts.M, counts.F].filter((n) => n > 0);
  if (segments.length < 2) return null;
  return segments.join('-');
}

const STAT_GOALS = 27;
const STAT_ASSISTS = 26;
const STAT_MINUTES = 30;

function parse365StatInt(stats: Scores365LineupMember['stats'], typeId: number): number {
  for (const row of stats ?? []) {
    if (row.type !== typeId) continue;
    const m = String(row.value ?? '').match(/\d+/);
    if (m) return Number(m[0]) || 0;
  }
  return 0;
}

function parse365StatText(stats: Scores365LineupMember['stats'], typeId: number): string | null {
  for (const row of stats ?? []) {
    if (row.type === typeId && row.value) return String(row.value);
  }
  return null;
}

function memberMatchStatsFromLineup(m: Scores365LineupMember): {
  rating: number | null;
  goals: number;
  assists: number;
  minutes: string | null;
} {
  const rating = typeof m.ranking === 'number' && m.ranking > 0 ? m.ranking : null;
  return {
    rating,
    goals: parse365StatInt(m.stats, STAT_GOALS),
    assists: parse365StatInt(m.stats, STAT_ASSISTS),
    minutes: parse365StatText(m.stats, STAT_MINUTES),
  };
}

function resolve365GoalDetail(subTypeName?: string): string {
  const sub = (subTypeName ?? 'Normal Goal').trim();
  if (/own\s*goal/i.test(sub)) return 'Own Goal';
  if (/penalty/i.test(sub)) return 'Penalty';
  if (/field\s*goal/i.test(sub)) return 'Normal Goal';
  if (/header/i.test(sub)) return 'Header';
  return sub || 'Normal Goal';
}

function resolve365EventType(ev: Scores365Event): { type: string; detail: string } {
  const typeId = ev.eventType?.id;
  const typeName = ev.eventType?.name ?? 'Event';
  if (typeId === 1) {
    return { type: 'Goal', detail: resolve365GoalDetail(ev.eventType?.subTypeName) };
  }
  if (typeId === 2) {
    return { type: 'Card', detail: 'Yellow Card' };
  }
  if (typeId === 3) {
    return { type: 'Card', detail: 'Red Card' };
  }
  if (typeId === 1000 || typeId === 4 || /subst/i.test(typeName)) {
    return { type: 'subst', detail: 'Substitution 1' };
  }
  if (/var|video\s*assist/i.test(typeName)) {
    return { type: 'Var', detail: typeName };
  }
  return { type: 'Var', detail: typeName };
}

export function mapScores365Events(
  game: Scores365Game,
  base: FixtureFromAPI,
  alignment?: Scores365TeamAlignment | null,
): any[] {
  const resolvedAlignment = alignment ?? detect365TeamAlignment(game, base);
  if (!resolvedAlignment) {
    logger.warn(
      `[Scores365Experiment] skip events for game ${game.id}: teams do not match fixture ${base.fixture.id}`,
    );
    return [];
  }

  const members = memberNameLookup(game);

  const sortedEvents = [...(game.events ?? [])].sort((a, b) => {
    const orderA = a.order ?? a.num ?? a.gameTime ?? 0;
    const orderB = b.order ?? b.num ?? b.gameTime ?? 0;
    if (orderA !== orderB) return orderA - orderB;
    return (a.gameTime ?? 0) - (b.gameTime ?? 0);
  });

  return sortedEvents.map((ev) => {
    const primaryMember = ev.playerId ? members.get(ev.playerId) : undefined;
    const extraMemberId = ev.extraPlayers?.[0];
    const extraMember = extraMemberId ? members.get(extraMemberId) : undefined;
    const elapsed = Math.floor(ev.gameTime ?? 0);
    const extra = ev.addedTime != null && ev.addedTime > 0 ? ev.addedTime : null;
    const { type, detail } = resolve365EventType(ev);

    const isOwnGoal = (detail || '').toLowerCase().includes('own');
    // 365 uses competitorId = benefiting team on own goals; API-Football uses scorer's team.
    let teamCompetitorId = ev.competitorId;
    if (isOwnGoal) {
      if (primaryMember?.competitorId != null) {
        teamCompetitorId = primaryMember.competitorId;
      } else if (ev.competitorId === game.homeCompetitor?.id) {
        teamCompetitorId = game.awayCompetitor?.id ?? ev.competitorId;
      } else if (ev.competitorId === game.awayCompetitor?.id) {
        teamCompetitorId = game.homeCompetitor?.id ?? ev.competitorId;
      }
    }

    const team = map365CompetitorToBaseTeam(teamCompetitorId, game, base, resolvedAlignment);

    // Substitution: playerId = player coming IN; extraPlayers[0] = player going OUT
    // (365 / sportsapipro). Map to API-Football shape: player = IN, assist = OUT.
    // Goals: player = scorer, extraPlayers[0] = assister.
    const isSubstitution = type === 'subst';
    const playerId = ev.playerId ?? 0;
    const playerName = primaryMember?.shortName || primaryMember?.name || '—';
    const assistId =
      isSubstitution || (type === 'Goal' && extraMember) ? (extraMemberId ?? null) : null;
    const assistName =
      isSubstitution || (type === 'Goal' && extraMember)
        ? extraMember?.shortName || extraMember?.name || null
        : null;
    const photoMember = primaryMember;
    const photoAthleteId = photoMember?.athleteId;
    const photo =
      photoAthleteId != null && photoAthleteId > 0
        ? buildScores365AthletePhotoUrl(photoAthleteId, 160, photoMember?.imageVersion ?? null)
        : undefined;

    return {
      time: { elapsed, extra },
      team: {
        id: team.id,
        name: team.name,
        logo: team.logo,
      },
      player: {
        id: playerId,
        name: playerName,
        ...(photo ? { photo } : {}),
      },
      assist: { id: assistId, name: assistName },
      type,
      detail,
      comments: null,
      _source: 'scores365-experiment',
    };
  });
}

/** Status values recognised as confirmed starters in the 365Scores lineups array. */
const STARTER_STATUSES = new Set([1, 0]); // 1 = confirmed starter; 0 = used for GK in some feeds
/** 2 = bench/sub, 3 = missing/injured, 4 = coach/management — excluded from starter XI, not errors. */
const KNOWN_LINEUP_SKIP_STATUSES = new Set([2, 3, 4]);

export function mapScores365Lineups(
  game: Scores365Game,
  base: FixtureFromAPI,
  alignment?: Scores365TeamAlignment | null,
): any[] {
  const resolvedAlignment = alignment ?? detect365TeamAlignment(game, base);
  if (!resolvedAlignment) return [];

  const lookup = buildMemberLookup(game);
  const lineupsConfirmed =
    game.lineupsStatus === 1 ||
    (game.lineupsStatusText ?? '').toLowerCase().includes('confirm') ||
    (game.lineupsStatusText ?? '').toLowerCase().includes('مؤك');

  const mapSide = (
    side: Scores365Competitor | undefined,
    team: FixtureFromAPI['teams']['home'],
    displayName?: string,
    sideLabel = 'unknown',
  ) => {
    if (!side?.lineups?.members?.length) {
      logger.debug(
        `[Scores365Lineups] game ${game.id} ${sideLabel}: no lineup members in payload`,
      );
      return null;
    }

    const allMembers = side.lineups.members;

    // Log every non-starter for full auditability.
    const dropped = allMembers.filter(
      (m) => !STARTER_STATUSES.has(m.status) && !KNOWN_LINEUP_SKIP_STATUSES.has(m.status),
    );
    for (const d of dropped) {
      const meta = lookup.byId.get(d.id);
      logger.debug(
        `[Scores365Lineups] game ${game.id} ${sideLabel}: member id=${d.id} name="${meta?.name ?? '?'}" skipped — status=${d.status}`,
      );
    }

    const coachLineup =
      findCoachInLineup(allMembers as Parameters<typeof findCoachInLineup>[0])?.member ??
      allMembers.find((m) => m.status === 4);
    const coachMeta = coachLineup ? lookup.byId.get(coachLineup.id) : undefined;
    const coachAthleteId = coachMeta?.athleteId ?? null;
    const coachPhoto =
      coachAthleteId != null
        ? coachMeta?.imageVersion != null
          ? `https://imagecache.365scores.com/image/upload/f_png,w_80,h_80,c_limit,q_auto:eco,dpr_2/v${coachMeta.imageVersion}/Athletes/${coachAthleteId}`
          : buildScores365CoachPhotoUrl(coachAthleteId, 80)
        : null;

    const starterMembers = allMembers.filter((m) => STARTER_STATUSES.has(m.status));
    const fieldPositions = lineupHasFieldPositions(side.lineups, starterMembers);
    const starters = starterMembers.sort((a, b) => {
      if (fieldPositions) {
        const al = a.yardFormation?.line ?? 99;
        const bl = b.yardFormation?.line ?? 99;
        if (al !== bl) return al - bl;
        return (a.yardFormation?.fieldPosition ?? 0) - (b.yardFormation?.fieldPosition ?? 0);
      }
      // Name-only lineups: order by coarse position so GK → DEF → MID → FWD reads naturally.
      const ap = POS_SORT_ORDER[posFrom365Member(a) ?? ''] ?? 9;
      const bp = POS_SORT_ORDER[posFrom365Member(b) ?? ''] ?? 9;
      if (ap !== bp) return ap - bp;
      return (a.yardFormation?.fieldPosition ?? 0) - (b.yardFormation?.fieldPosition ?? 0);
    });
    const explicitFormation = side.lineups.formation?.trim() || null;
    const formation =
      explicitFormation ?? deriveFormationFromPositions(starters.map((m) => posFrom365Member(m)));

    // Completeness warning — fire BEFORE returning so it always appears in logs.
    if (lineupsConfirmed && starters.length < 11) {
      logger.warn(
        `[Scores365Lineups] game ${game.id} ${sideLabel}: confirmed lineup but only ${starters.length}/11 starters resolved — potential partial data`,
        {
          gameId: game.id,
          side: sideLabel,
          starterCount: starters.length,
          totalMembers: allMembers.length,
          memberStatuses: allMembers.map((m) => ({ id: m.id, status: m.status })),
        },
      );
    }

    return {
      team: { id: team.id, name: displayName ?? team.name, logo: team.logo, colors: null },
      coach: {
        id: coachAthleteId ?? coachLineup?.id ?? null,
        name: coachMeta?.name ?? coachMeta?.shortName ?? null,
        photo: coachPhoto,
      },
      formation,
      /** False when the pitch rows are inferred from positions rather than 365 field data. */
      _hasFieldPositions: fieldPositions,
      _formationDerived: explicitFormation == null && formation != null,
      startXI: starters.map((m) => {
        const meta = lookupMember(lookup, m.id);
        const matchStats = memberMatchStatsFromLineup(m);
        const athleteId = resolveLineupAthleteId(game, sideLabel, m.id, meta);
        // A grid string for every starter on "line 1" is not a layout; leave it null so
        // the client falls back to position-based rows.
        const grid =
          fieldPositions && m.yardFormation?.line != null && m.yardFormation?.fieldPosition != null
            ? `${m.yardFormation.line}:${m.yardFormation.fieldPosition}`
            : null;
        // Use raw name from lineup member if metadata lookup missed — never '—' here.
        const resolvedName = meta?.name ?? meta?.shortName ?? null;
        if (!resolvedName) {
          logger.warn(
            `[Scores365Lineups] game ${game.id} ${sideLabel}: member id=${m.id} has no name in game.members — rendering without name`,
          );
        }
        return {
          player: {
            id: athleteId,
            athleteId,
            scores365MemberId: m.id,
            name: resolvedName ?? `#${m.id}`,
            number: meta?.jerseyNumber ?? 0,
            pos: posFrom365Member(m),
            grid,
            fieldLine: m.yardFormation?.fieldLine ?? null,
            fieldSide: m.yardFormation?.fieldSide ?? null,
            photo: buildScores365AthletePhotoUrl(athleteId, 80, meta?.imageVersion ?? null),
            rating: matchStats.rating,
            goals: matchStats.goals,
            assists: matchStats.assists,
            minutes: matchStats.minutes,
            _stats365: m.stats ?? null,
          },
        };
      }),
      substitutes: allMembers
        .filter((m) => m.status === 2)
        .map((m) => {
          const meta = lookupMember(lookup, m.id);
          const matchStats = memberMatchStatsFromLineup(m);
          const athleteId = resolveLineupAthleteId(game, sideLabel, m.id, meta);
          return {
            player: {
              id: athleteId,
              athleteId,
              scores365MemberId: m.id,
              name: meta?.name ?? meta?.shortName ?? `#${m.id}`,
              number: meta?.jerseyNumber ?? 0,
              pos: posFrom365Member(m),
              grid: null,
              photo: buildScores365AthletePhotoUrl(athleteId, 80, meta?.imageVersion ?? null),
              rating: matchStats.rating,
              goals: matchStats.goals,
              assists: matchStats.assists,
              minutes: matchStats.minutes,
              _stats365: m.stats ?? null,
            },
          };
        }),
      _source: 'scores365-experiment',
      _starterCount: starters.length,
      _lineupsConfirmed: lineupsConfirmed,
    };
  };

  const home365 = game.homeCompetitor;
  const away365 = game.awayCompetitor;
  const home = resolvedAlignment.swapped
    ? mapSide(away365, base.teams.home, away365?.name, 'away-as-home')
    : mapSide(home365, base.teams.home, home365?.name, 'home');
  const away = resolvedAlignment.swapped
    ? mapSide(home365, base.teams.away, home365?.name, 'home-as-away')
    : mapSide(away365, base.teams.away, away365?.name, 'away');
  return [home, away].filter(Boolean);
}

export async function mapScores365ToApiFootballFixture(
  game: Scores365Game,
  baseInput?: FixtureFromAPI | null,
  fixtureIdOverride?: number,
): Promise<FixtureFromAPI | null> {
  const fixtureId =
    fixtureIdOverride ?? baseInput?.fixture?.id ?? getScores365ExperimentConfig().fixtureId;
  const resolved = await resolve365BaseAndAlignment(game, fixtureId, baseInput);
  if (!resolved) {
    logger.warn(
      `[Scores365Experiment] refuse fixture map game ${game.id} → ${fixtureId}: team names mismatch (${game.homeCompetitor?.name}/${game.awayCompetitor?.name})`,
    );
    return null;
  }
  const { base, alignment } = resolved;

  registerScores365FixtureMapping(fixtureId, game.id);

  const status = map365Status(game);
  void import('../utils/match-status-diag.util').then(({ diag365MappedStatus }) => {
    diag365MappedStatus(fixtureId, status, 'mapScores365ToApiFootballFixture');
  });
  const scores = resolve365Scores(game, alignment);
  const homeScore = scores.home;
  const awayScore = scores.away;
  const { extratime, penalty } = resolve365ExtraAndPenalty(
    game,
    alignment,
    status.short,
    scores,
  );
  const kickoff = (() => {
    const raw = game.startTime ?? base.fixture.date;
    if (raw) {
      const parsed = new Date(raw);
      if (!Number.isNaN(parsed.getTime())) return raw;
    }
    return new Date().toISOString();
  })();
  const home365 = game.homeCompetitor;
  const away365 = game.awayCompetitor;
  const homeCompetitor = alignment.swapped ? away365 : home365;
  const awayCompetitor = alignment.swapped ? home365 : away365;
  const homeDisplay = homeCompetitor?.name;
  const awayDisplay = awayCompetitor?.name;
  const homeCompetitorId = homeCompetitor?.id ?? base.teams.home.id;
  const awayCompetitorId = awayCompetitor?.id ?? base.teams.away.id;
  const crowdPrediction = extractScores365CrowdWinPrediction(game, {
    swapped: alignment.swapped,
  });
  const lmtWidget = pickLmtWidget(game);
  const lmtPartnerId = lmtWidget ? partnerIdFromWidget(lmtWidget) : null;
  const mappedVenue = map365VenueFields(game.venue);
  const officials = map365OfficialNames(game.officials);
  const preferredTvCountry = parseInt(process.env.SCORES365_USER_COUNTRY_ID || '131', 10);
  const tvNetworks = pick365BroadcastNames(
    game.tvNetworks,
    Number.isFinite(preferredTvCountry) ? preferredTvCountry : 131,
  );
  const officialsFromBase = Array.isArray((base as { _officials?: string[] })._officials)
    ? ((base as { _officials?: string[] })._officials as string[])
    : [];
  const tvFromBase = Array.isArray((base as { _tvNetworks?: string[] })._tvNetworks)
    ? ((base as { _tvNetworks?: string[] })._tvNetworks as string[])
    : [];
  const nextOfficials = officials.length ? officials : officialsFromBase;
  const nextTvNetworks = tvNetworks.length ? tvNetworks : tvFromBase;
  recordDiscoveredBroadcastChannels(nextTvNetworks);

  return {
    ...base,
    score: {
      halftime: base.score?.halftime ?? { home: null, away: null },
      fulltime: { home: homeScore, away: awayScore },
      extratime: extratime ?? base.score?.extratime ?? { home: null, away: null },
      penalty: penalty ?? base.score?.penalty ?? { home: null, away: null },
    },
    fixture: {
      ...base.fixture,
      id: fixtureId,
      referee: officials[0] ?? base.fixture.referee ?? null,
      timezone: base.fixture.timezone,
      date: kickoff,
      timestamp: Math.floor(new Date(kickoff).getTime() / 1000),
      periods: base.fixture.periods,
      status: {
        long: status.long,
        short: status.short,
        elapsed: status.elapsed,
        extra: status.extra ?? null,
      },
      venue: {
        id: mappedVenue.id ?? base.fixture.venue?.id ?? null,
        name: mappedVenue.name ?? base.fixture.venue?.name ?? null,
        city: mappedVenue.city ?? base.fixture.venue?.city ?? null,
        capacity: mappedVenue.capacity ?? (base.fixture.venue as { capacity?: number | null } | undefined)?.capacity ?? null,
        attendance:
          mappedVenue.attendance ??
          (base.fixture.venue as { attendance?: number | null } | undefined)?.attendance ??
          null,
        image: mappedVenue.image ?? (base.fixture.venue as { image?: string | null } | undefined)?.image ?? null,
      },
    },
    goals: {
      home: homeScore,
      away: awayScore,
    },
    teams: {
      home: {
        ...base.teams.home,
        // Prefer 365 competitorId so team-profile / display maps hit Al Ahly (8200)
        // instead of an API-Football leftover (e.g. 1015) or National Bank (50527).
        id: homeCompetitorId,
        name: homeDisplay ?? base.teams.home.name,
        logo:
          (homeCompetitorId ? build365CompetitorLogo(homeCompetitorId) : '') ||
          base.teams.home.logo ||
          '',
        winner:
          status.short === 'FT' && homeScore != null && awayScore != null
            ? homeScore > awayScore
              ? true
              : homeScore < awayScore
                ? false
                : null
            : null,
      },
      away: {
        ...base.teams.away,
        id: awayCompetitorId,
        name: awayDisplay ?? base.teams.away.name,
        logo:
          (awayCompetitorId ? build365CompetitorLogo(awayCompetitorId) : '') ||
          base.teams.away.logo ||
          '',
        winner:
          status.short === 'FT' && homeScore != null && awayScore != null
            ? awayScore > homeScore
              ? true
              : awayScore < homeScore
                ? false
                : null
            : null,
      },
    },
    league: {
      ...base.league,
      ...(() => {
        const corrected = resolveLeagueOverridesFrom365Game(
          game,
          synthesizeOverridesFromBase(base),
        );
        return {
          id: corrected.leagueId ?? base.league.id,
          country: corrected.country ?? base.league.country,
          logo:
            (corrected.leagueLogo && corrected.leagueLogo.trim()) ||
            base.league.logo ||
            '',
          season: corrected.season ?? base.league.season,
        };
      })(),
      name: resolve365LeagueDisplayName(game, base.league.name),
      round: resolve365FixtureRound(game) || base.league.round || '',
    },
    _scores365GameId: game.id,
    _scores365TeamsSwapped: alignment.swapped,
    _experiment: 'scores365',
    ...(lmtWidget && lmtPartnerId
      ? {
          _lmt: {
            partnerId: lmtPartnerId,
            provider: lmtWidget.provider ?? null,
            widgetType: lmtWidget.widgetType ?? 'LMT',
            widgetRatio:
              typeof lmtWidget.widgetRatio === 'number' ? lmtWidget.widgetRatio : null,
            sourceUrl: lmtWidget.widgetUrl ?? null,
          },
        }
      : {}),
    ...(crowdPrediction ? { _crowdPrediction: crowdPrediction } : {}),
    ...(nextOfficials.length ? { _officials: nextOfficials } : {}),
    ...(nextTvNetworks.length ? { _tvNetworks: nextTvNetworks } : {}),
  } as unknown as FixtureFromAPI;
}

export async function getScores365ExperimentEvents(
  fixtureId: number,
  force = false,
  language?: string | null,
): Promise<any[]> {
  const gameId = (await ensureScores365GameMapping(fixtureId)) ?? getScores365GameIdForFixture(fixtureId);
  if (!gameId) {
    logger.warn(`[365Events] fixture=${fixtureId} reason=unmapped`);
    return [];
  }

  const core = await resolve365ExperimentCore(fixtureId, gameId, language, { force });
  if (!core) {
    logger.warn(`[365Events] fixture=${fixtureId} reason=upstream_empty gameId=${gameId}`);
    return [];
  }

  const { game, gameLocalized, base, alignment } = core;
  const namedBase = gameLocalized
    ? overlay365LocalizedFixtureNames(base, gameLocalized, alignment)
    : base;
  const events = mapScores365Events(game, namedBase, alignment);
  const scores = resolve365Scores(game, alignment);
  const validated = validate365MappedEvents(
    fixtureId,
    game,
    namedBase,
    alignment,
    events,
    scores.home,
    scores.away,
  );
  if (!validated.length && !(game.events?.length)) {
    logger.debug(
      `[365Events] fixture=${fixtureId} reason=upstream_empty gameId=${gameId} rawEvents=0`,
    );
  }
  const merged = await withSyntheticGoals(fixtureId, validated, namedBase, scores);
  return (
    overlay365LocalizedRosterNames(
      { events: merged },
      gameLocalized,
      namedBase.teams,
    ).events ?? merged
  );
}

/**
 * Leagues without a 365 event feed still show a score; fill the goals in from the
 * score-delta log so the events tab is not empty while the board says 2-1.
 */
async function withSyntheticGoals(
  fixtureId: number,
  events: any[],
  base: FixtureFromAPI,
  scores: { home: number | null; away: number | null },
): Promise<any[]> {
  const totalGoals = (scores.home ?? 0) + (scores.away ?? 0);
  if (totalGoals <= 0) return events;
  const homeId = base.teams.home?.id;
  const awayId = base.teams.away?.id;
  if (!homeId || !awayId) return events;
  try {
    const { mergeSyntheticGoalsIntoEvents } = await import('./synthetic-goals.service');
    const merged = await mergeSyntheticGoalsIntoEvents(
      fixtureId,
      events,
      {
        home: { id: homeId, name: base.teams.home.name, logo: (base.teams.home as any).logo ?? '' },
        away: { id: awayId, name: base.teams.away.name, logo: (base.teams.away as any).logo ?? '' },
      },
      scores,
    );
    if (merged.synthesized > 0) {
      logger.debug(
        `[365Events] fixture=${fixtureId} synthesized=${merged.synthesized} goals from score deltas`,
      );
    }
    return merged.events;
  } catch (err) {
    logger.debug(`[365Events] fixture=${fixtureId} synthetic merge skipped: ${(err as Error)?.message}`);
    return events;
  }
}

export async function getScores365ExperimentFixture(
  fixtureId: number,
  language?: string | null,
): Promise<FixtureFromAPI | null> {
  const gameId =
    (await ensureScores365GameMapping(fixtureId)) ?? getScores365GameIdForFixture(fixtureId);
  if (!gameId) return null;

  const core = await resolve365ExperimentCore(fixtureId, gameId, language);
  if (!core) return null;

  let fixture = await mapScores365ToApiFootballFixture(
    core.game,
    core.base,
    fixtureId,
  );
  if (!fixture) return null;

  if (core.gameLocalized) {
    fixture = overlay365LocalizedFixtureNames(fixture, core.gameLocalized, core.alignment);
  }
  return fixture;
}

/**
 * Preferred statistics source for 365 fixtures: team-level `/web/game/stats`
 * (includes Corner Kicks, Attacks, cards, possession). Falls back to player
 * aggregation then events-derived stats.
 */
export async function getScores365ExperimentStatistics(
  fixtureId: number,
  options?: { force?: boolean; language?: string | null },
): Promise<any[]> {
  const gameId =
    (await ensureScores365GameMapping(fixtureId)) ?? getScores365GameIdForFixture(fixtureId);
  if (!gameId) return [];

  const core = await resolve365ExperimentCore(fixtureId, gameId, options?.language, {
    force: options?.force === true,
  });
  if (!core) return [];

  const { game, gameLocalized, base, alignment } = core;
  const namedBase = gameLocalized
    ? overlay365LocalizedFixtureNames(base, gameLocalized, alignment)
    : base;
  const teamRefs = {
    home: {
      id: namedBase.teams.home?.id ?? 0,
      name: namedBase.teams.home?.name ?? 'Home',
      logo: (namedBase.teams.home as any)?.logo ?? '',
    },
    away: {
      id: namedBase.teams.away?.id ?? 0,
      name: namedBase.teams.away?.name ?? 'Away',
      logo: (namedBase.teams.away as any)?.logo ?? '',
    },
  };

  const competitorIds = fixtureOriented365CompetitorIds(game, alignment);
  if (competitorIds) {
    const langId = resolveScores365LangId(resolveScores365AppLanguage(options?.language));
    const payload = await fetchScores365GameTeamStats(gameId, langId, options?.force === true);
    const fromTeam = buildTeamStatisticsFrom365GameStats(payload, teamRefs, competitorIds);
    if (hasApiStatistics(fromTeam)) return fromTeam as any[];
  }

  const lineupData = mapScores365Lineups(game, namedBase, alignment);
  const playersWithSide = [
    ...(lineupData[0]?.startXI ?? []).map((l: any) => ({ side: 'home' as const, stats: l.player._stats365 })),
    ...(lineupData[0]?.substitutes ?? []).map((l: any) => ({ side: 'home' as const, stats: l.player._stats365 })),
    ...(lineupData[1]?.startXI ?? []).map((l: any) => ({ side: 'away' as const, stats: l.player._stats365 })),
    ...(lineupData[1]?.substitutes ?? []).map((l: any) => ({ side: 'away' as const, stats: l.player._stats365 })),
  ];
  const fromPlayers = buildTeamStatisticsFrom365Players(playersWithSide, teamRefs);
  if (hasApiStatistics(fromPlayers)) return fromPlayers as any[];

  const events = mapScores365Events(game, namedBase, alignment);
  if (events.length > 0 && namedBase.teams && (namedBase as any).goals) {
    return buildFallbackStatisticsFromEvents(
      { teams: namedBase.teams as any, goals: (namedBase as any).goals },
      events,
    ) as any[];
  }
  return [];
}

function overlay365LocalizedFixtureNames(
  fixture: FixtureFromAPI,
  localized: Scores365Game,
  alignment: Scores365TeamAlignment,
): FixtureFromAPI {
  const home365 = localized.homeCompetitor;
  const away365 = localized.awayCompetitor;
  const homeDisplay = alignment.swapped ? away365?.name : home365?.name;
  const awayDisplay = alignment.swapped ? home365?.name : away365?.name;
  return {
    ...fixture,
    teams: {
      home: {
        ...fixture.teams.home,
        name: homeDisplay ?? fixture.teams.home.name,
      },
      away: {
        ...fixture.teams.away,
        name: awayDisplay ?? fixture.teams.away.name,
      },
    },
    league: {
      ...fixture.league,
      name: resolve365LeagueDisplayName(localized, fixture.league.name),
    },
  };
}

function localizedPersonName(member: {
  name?: string | null;
  shortName?: string | null;
}): string | undefined {
  const full = member.name?.trim();
  const short = member.shortName?.trim();
  return full || short || undefined;
}

function indexLocalized365People(localized: Scores365Game): {
  byMemberId: Map<number, string>;
  byAthleteId: Map<number, string>;
} {
  const byMemberId = new Map<number, string>();
  const byAthleteId = new Map<number, string>();
  const ingest = (m: {
    id?: number;
    athleteId?: number;
    name?: string;
    shortName?: string;
  } | undefined) => {
    if (!m) return;
    const name = localizedPersonName(m);
    if (!name) return;
    if (m.id != null && m.id > 0) byMemberId.set(m.id, name);
    if (m.athleteId != null && m.athleteId > 0) byAthleteId.set(m.athleteId, name);
  };
  for (const m of localized.members ?? []) ingest(m);
  return { byMemberId, byAthleteId };
}

function pickLocalized365Name(
  index: { byMemberId: Map<number, string>; byAthleteId: Map<number, string> },
  ...ids: Array<number | null | undefined>
): string | undefined {
  for (const id of ids) {
    if (id == null || id <= 0) continue;
    const fromMember = index.byMemberId.get(id);
    if (fromMember) return fromMember;
    const fromAthlete = index.byAthleteId.get(id);
    if (fromAthlete) return fromAthlete;
  }
  return undefined;
}

export type Overlay365Teams = {
  home?: { id?: number; name?: string } | null;
  away?: { id?: number; name?: string } | null;
};

function teamNameByApiId(teams?: Overlay365Teams | null): Map<number, string> {
  const map = new Map<number, string>();
  const homeName = teams?.home?.name?.trim();
  const awayName = teams?.away?.name?.trim();
  if (teams?.home?.id != null && homeName) map.set(teams.home.id, homeName);
  if (teams?.away?.id != null && awayName) map.set(teams.away.id, awayName);
  return map;
}

/**
 * Overlay Arabic (or other langId) person/team names from the localized 365
 * game onto events, lineups, and stats. Structural mapping stays on the EN game.
 */
export function overlay365LocalizedRosterNames<
  T extends { events?: any[]; lineups?: any[]; statistics?: any[] },
>(
  payload: T,
  localized: Scores365Game | null | undefined,
  teams?: Overlay365Teams | null,
): T {
  if (!localized) return payload;
  const people = indexLocalized365People(localized);
  const teamNames = teamNameByApiId(teams);

  const overlayTeam = (team: any) => {
    if (!team) return team;
    const next = team.id != null ? teamNames.get(team.id) : undefined;
    return next && next !== team.name ? { ...team, name: next } : team;
  };

  const overlayPerson = (person: any) => {
    if (!person) return person;
    const next = pickLocalized365Name(
      people,
      person.id,
      person.athleteId,
      person.scores365MemberId,
    );
    return next && next !== person.name ? { ...person, name: next } : person;
  };

  const events = payload.events?.map((ev) => ({
    ...ev,
    team: overlayTeam(ev.team),
    player: overlayPerson(ev.player),
    assist: overlayPerson(ev.assist),
  }));

  const lineups = payload.lineups?.map((side) => ({
    ...side,
    team: overlayTeam(side.team),
    coach: overlayPerson(side.coach),
    startXI: (side.startXI ?? []).map((row: any) => ({
      ...row,
      player: overlayPerson(row?.player),
    })),
    substitutes: (side.substitutes ?? []).map((row: any) => ({
      ...row,
      player: overlayPerson(row?.player),
    })),
  }));

  const statistics = payload.statistics?.map((row) => ({
    ...row,
    team: overlayTeam(row.team),
  }));

  return {
    ...payload,
    ...(events ? { events } : {}),
    ...(lineups ? { lineups } : {}),
    ...(statistics ? { statistics } : {}),
  };
}

export async function getScores365ExperimentBundle(
  fixtureId: number,
  language?: string | null,
  options?: { force?: boolean; skipTeamStats?: boolean },
): Promise<{
  fixture: FixtureFromAPI | null;
  lineups: any[];
  statistics: any[];
  events: any[];
  venue: any | null;
  /** True once at least one side has a usable starting XI from 365. */
  lineupsAvailable: boolean;
  /** Raw 365 lineups status text (e.g. "Confirmed", "Probable") when present. */
  lineupsStatus: string | null;
  /**
   * `true` when 365 publishes events for this match, `false` when goals exist but the
   * provider has no event feed (events are then score-delta goals), `null` at 0-0.
   */
  eventsFeedAvailable: boolean | null;
  source: 'scores365-experiment';
} | null> {
  const gameId = (await ensureScores365GameMapping(fixtureId)) ?? getScores365GameIdForFixture(fixtureId);
  if (!gameId) return null;

  const force = options?.force === true;
  const langId = resolveScores365LangId(resolveScores365AppLanguage(language));
  // Team stats only need the gameId, so they ride alongside the game fetch instead of
  // after it — rich possession/shots land in the bundle without adding latency.
  const teamStatsPromise: Promise<Scores365TeamStatsPayload | null> =
    options?.skipTeamStats === true
      ? Promise.resolve(null)
      : fetchScores365GameTeamStats(gameId, langId, force).catch(() => null);
  const core = await resolve365ExperimentCore(fixtureId, gameId, language, { force });
  if (!core) return null;

  const { game, gameLocalized, base, alignment } = core;

  let fixture = await mapScores365ToApiFootballFixture(game, base, fixtureId);
  if (!fixture) return null;

  if (gameLocalized) {
    fixture = overlay365LocalizedFixtureNames(fixture, gameLocalized, alignment);
  }

  let events = mapScores365Events(game, fixture, alignment);
  events = validate365MappedEvents(
    fixtureId,
    game,
    fixture,
    alignment,
    events,
    fixture.goals.home,
    fixture.goals.away,
  );
  const eventsFeedAvailable = events.length > 0
    ? true
    : (fixture.goals.home ?? 0) + (fixture.goals.away ?? 0) > 0
      ? false
      : null;
  events = await withSyntheticGoals(fixtureId, events, fixture, {
    home: fixture.goals.home,
    away: fixture.goals.away,
  });

  let lineupData = mapScores365Lineups(game, fixture, alignment);
  if (gameLocalized) {
    const overlayed = overlay365LocalizedRosterNames(
      { events, lineups: lineupData },
      gameLocalized,
      fixture.teams,
    );
    events = overlayed.events ?? events;
    lineupData = overlayed.lineups ?? lineupData;
  }

  let statistics = (base as any).statistics ?? [];
  // Events-only stats from an older row are a placeholder; the team endpoint beats them.
  if (!hasRichStatistics(statistics)) {
    const teamRefs = {
      home: { id: fixture.teams.home?.id ?? 0, name: fixture.teams.home?.name ?? 'Home', logo: (fixture.teams.home as any)?.logo ?? '' },
      away: { id: fixture.teams.away?.id ?? 0, name: fixture.teams.away?.name ?? 'Away', logo: (fixture.teams.away as any)?.logo ?? '' },
    };
    const competitorIds = fixtureOriented365CompetitorIds(game, alignment);
    if (competitorIds && options?.skipTeamStats !== true) {
      const teamStatsPayload = await teamStatsPromise;
      const fromTeamEndpoint = buildTeamStatisticsFrom365GameStats(
        teamStatsPayload,
        teamRefs,
        competitorIds,
      );
      if (hasApiStatistics(fromTeamEndpoint)) {
        statistics = fromTeamEndpoint;
      }
    }
    // Fallback: aggregate from player-level lineup stats (no corners on that path).
    if (!hasApiStatistics(statistics)) {
      const playersWithSide = [
        ...(lineupData[0]?.startXI ?? []).map((l: any) => ({ side: 'home' as const, stats: l.player._stats365 })),
        ...(lineupData[0]?.substitutes ?? []).map((l: any) => ({ side: 'home' as const, stats: l.player._stats365 })),
        ...(lineupData[1]?.startXI ?? []).map((l: any) => ({ side: 'away' as const, stats: l.player._stats365 })),
        ...(lineupData[1]?.substitutes ?? []).map((l: any) => ({ side: 'away' as const, stats: l.player._stats365 })),
      ];
      const playerStats = buildTeamStatisticsFrom365Players(playersWithSide, teamRefs);
      if (playerStats.length > 0) {
        statistics = playerStats;
      } else if (events.length > 0) {
        statistics = buildFallbackStatisticsFromEvents(fixture, events);
      }
    }
  }

  if (gameLocalized && statistics.length > 0) {
    statistics =
      overlay365LocalizedRosterNames(
        { statistics },
        gameLocalized,
        fixture.teams,
      ).statistics ?? statistics;
  }

  const lineupsAvailable = lineupData.some(
    (side: any) => Array.isArray(side?.startXI) && side.startXI.length > 0,
  );

  const venue = fixture.fixture.venue as
    | { id?: number | null; name?: string | null; image?: string | null }
    | null
    | undefined;
  if (venue) {
    const resolved = await resolveVenueImage({
      venueId: venue.id,
      venueName: venue.name,
      country: fixture.league?.country ?? null,
      fast: true,
    });
    venue.image = resolved.imageUrl;
  }

  return {
    fixture,
    lineups: lineupData,
    events,
    statistics,
    venue: fixture.fixture.venue ?? null,
    lineupsAvailable,
    lineupsStatus: game.lineupsStatusText ?? null,
    eventsFeedAvailable,
    source: 'scores365-experiment',
  };
}

/**
 * World Cup calendar day from 365Scores fixtures feed (paginated, all 72 matches).
 * Team/status names follow `language` (ar → langId 27, en → langId 1).
 */
export async function getScores365MatchesForDate(
  dateString: string,
  leagueId: number,
  season: number,
  language?: string | null,
): Promise<any[]> {
  if (!isScores365ExperimentEnabled()) return [];

  const dbRows = await loadWorldCupDbFixtures(leagueId, season);

  const todayKey = calendarTodayKey();
  const isToday = dateString === todayKey;
  const lang = resolveScores365AppLanguage(language);
  const games = await fetchScores365WorldCupFixtures({ language, liveRefresh: isToday });
  if (!games.length) return [];

  const dayGames = games.filter((game) => {
    const matchDate = calendarDateFromStart(game.startTime);
    const live = is365Live(game);
    return dateString === matchDate || (live && isToday);
  });

  // List endpoint: fixtures list already refreshed for today — skip per-game
  // HTTP (was sequential and made /cached/world-cup/:date >1s).
  const mapped = (
    await Promise.all(
      dayGames.map((game) => map365GameToFixture(game, dbRows, lang, { refreshIfLive: false })),
    )
  ).filter(Boolean) as any[];

  mapped.sort((a, b) => (a.fixture?.timestamp ?? 0) - (b.fixture?.timestamp ?? 0));

  if (mapped.length > 0) {
    logger.info(
      `[Scores365Experiment] ${mapped.length} fixtures on ${dateString} (lang=${resolveScores365LangId(language)} liveRefresh=${isToday})`,
    );
  }

  const { enrichFixturesWithCrowdPredictions } = await import(
    './scores365-crowd-prediction.service'
  );
  return enrichFixturesWithCrowdPredictions(mapped, lang);
}

export type Scores365WorldCupPhaseFilter = 'upcoming' | 'live' | 'finished' | 'all';

/**
 * All World Cup fixtures from the paginated 365 list, optionally filtered by phase.
 * Used for the Upcoming tab (all knockout rounds ahead) without day-by-day gaps.
 */
export async function getScores365WorldCupPhaseFixtures(
  language?: string | null,
  phase: Scores365WorldCupPhaseFilter = 'all',
): Promise<any[]> {
  if (!isScores365ExperimentEnabled()) return [];

  const cfg = getScores365ExperimentConfig();
  const dbRows = await loadWorldCupDbFixtures(cfg.leagueId, cfg.season);
  const lang = resolveScores365AppLanguage(language);
  const games = await fetchScores365WorldCupFixtures({ language, liveRefresh: true });
  if (!games.length) return [];

  const filtered = games.filter((game) => {
    const gamePhase =
      game.statusGroup === 3 || is365Live(game)
        ? 'live'
        : game.statusGroup === 4
          ? 'finished'
          : 'upcoming';
    return phase === 'all' || gamePhase === phase;
  });

  // Parallel map; only refresh individual live games for the live phase tab.
  const mapped = (
    await Promise.all(
      filtered.map((game) =>
        map365GameToFixture(game, dbRows, lang, {
          refreshIfLive: phase === 'live',
        }),
      ),
    )
  ).filter(Boolean) as any[];

  mapped.sort((a, b) => (a.fixture?.timestamp ?? 0) - (b.fixture?.timestamp ?? 0));
  return mapped;
}

/** Overlay 365Scores live data on a World Cup day list. */
export async function applyScores365ExperimentToWorldCupList(
  matches: any[],
  dateString: string,
  language?: string | null,
): Promise<any[]> {
  if (!isScores365ExperimentEnabled()) return matches;

  const fromList = await getScores365MatchesForDate(
    dateString,
    getScores365ExperimentConfig().leagueId,
    getScores365ExperimentConfig().season,
    language,
  );
  if (fromList.length > 0) {
    const ids = new Set(fromList.map((m) => m?.fixture?.id));
    const rest = matches.filter((m) => !ids.has(m?.fixture?.id));
    return [...fromList, ...rest];
  }

  const gameId = getScores365ExperimentConfig().gameId;
  const game = await fetchScores365GameById(gameId, { language });
  if (!game) return matches;

  const dbRow = resolveDbFixtureFor365Game(
    game,
    await loadWorldCupDbFixtures(
      getScores365ExperimentConfig().leagueId,
      getScores365ExperimentConfig().season,
    ),
  );
  const base = dbRow ? matchCacheService.convertDbMatchToApiFormat(dbRow) : null;
  const fixture = await mapScores365ToApiFootballFixture(
    game,
    base,
    dbRow?.fixtureId ?? getScores365ExperimentConfig().fixtureId,
  );
  if (!fixture) return matches;

  const matchDate = calendarDateFromStart(game.startTime);
  const todayKey = calendarTodayKey();
  const live = is365Live(game);
  const shouldShow = dateString === matchDate || (live && dateString === todayKey);
  if (!shouldShow) return matches;

  const id = fixture.fixture.id;
  const without = matches.filter((m) => m?.fixture?.id !== id);
  return [{ ...fixture, _experiment: 'scores365' }, ...without];
}

const SYNTHETIC_LIVE_STATUSES = ['1H', '2H', 'HT', 'ET', 'BT', 'P', 'LIVE', 'INT', 'SUSP'] as const;
const SYNTHETIC_LIVE_BATCH = (() => {
  const raw = parseInt(process.env.SCORES365_SYNTHETIC_LIVE_BATCH || '80', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 80;
})();
const LIVE_DETAIL_MAX = (() => {
  // Raise default so major-league LIVE matches get lineups/events/stats warm, not only top-5.
  const raw = parseInt(process.env.SCORES365_LIVE_DETAIL_MAX || '12', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 12;
})();
const SYNTHETIC_LIVE_CONCURRENCY = (() => {
  const raw = parseInt(process.env.SCORES365_SYNTHETIC_LIVE_CONCURRENCY || '4', 10);
  return Number.isFinite(raw) && raw > 0 ? Math.min(raw, 12) : 4;
})();
const liveDetailWarms = new Map<number, Promise<void>>();
/** Last successful detail warm per fixture; the loop skips anything warmed more recently. */
const liveDetailWarmedAt = new Map<number, number>();
const LIVE_DETAIL_WARM_MIN_INTERVAL_MS = (() => {
  const raw = parseInt(process.env.SCORES365_LIVE_DETAIL_WARM_INTERVAL_MS || '15000', 10);
  return Number.isFinite(raw) && raw >= 0 ? raw : 15_000;
})();

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        results[index] = await worker(items[index], index);
      }
    }),
  );
  return results;
}

/**
 * Refresh non-WC 365 synthetic fixtures from GET /web/game/ — accurate minutes/scores
 * plus a prioritized warm of lineups/stats for live matches.
 * Targets Redis live IDs from the allscores REPLACE tick (not DB LIVE rows).
 */
type SyntheticLiveRefreshOptions = {
  language?: string | null;
  gameIds?: number[];
  favoritedOnly?: boolean;
};

async function sync365SyntheticLiveSnapshotsAsLeader(
  options?: SyntheticLiveRefreshOptions,
  signal?: AbortSignal,
): Promise<number> {
  if (!isScores365ExperimentEnabled()) return 0;
  signal?.throwIfAborted();

  const lang = resolveScores365AppLanguage(options?.language ?? null);
  const liveSet = new Set<string>(SYNTHETIC_LIVE_STATUSES);

  let targetIds: number[];
  if (options?.gameIds?.length) {
    targetIds = [...new Set(options.gameIds)].slice(0, SYNTHETIC_LIVE_BATCH);
  } else if (options?.favoritedOnly) {
    // Start from live rows: notifiedEnd=false favorites include hundreds of long-finished matches.
    const liveRows = await prisma.cachedFixture.findMany({
      where: {
        leagueId: { gte: SCORES365_LEAGUE_ID_OFFSET },
        status: { in: [...SYNTHETIC_LIVE_STATUSES] },
      },
      select: { fixtureId: true },
      orderBy: { updatedAt: 'asc' },
    });
    if (!liveRows.length) return 0;
    const favorites = await prisma.favoriteMatch.findMany({
      where: { apiMatchId: { in: liveRows.map((row) => row.fixtureId) }, notifiedEnd: false },
      select: { apiMatchId: true },
      distinct: ['apiMatchId'],
    });
    const favoritedIds = new Set(favorites.map((row) => row.apiMatchId));
    targetIds = liveRows
      .map((row) => row.fixtureId)
      .filter((id) => favoritedIds.has(id))
      .slice(0, SYNTHETIC_LIVE_BATCH);
  } else {
    const { read365LiveFixtureIds } = await import('./live-fixture-cache.service');
    targetIds = (await read365LiveFixtureIds()).slice(0, SYNTHETIC_LIVE_BATCH);
  }

  if (!targetIds.length) return 0;
  signal?.throwIfAborted();

  const dbRows = await prisma.cachedFixture.findMany({
    where: { fixtureId: { in: targetIds } },
  });
  const dbByFixtureId = new Map(dbRows.map((row) => [row.fixtureId, row]));
  const refreshedLive: FixtureFromAPI[] = [];
  const detailCandidates: number[] = [];
  const mappedResults = await mapWithConcurrency(
    targetIds,
    SYNTHETIC_LIVE_CONCURRENCY,
    async (fixtureId): Promise<FixtureFromAPI | null> => {
      try {
        const game = await fetchScores365GameById(fixtureId, { force: true, language: lang });
        if (!game) {
          // 404, an empty 200, and a cold timeout/network miss all arrive here as
          // null. None of them is an authoritative finished status, so this tick
          // must not synthesize FT, latch, or broadcast. The last live row stays
          // until a real payload or the allscores absence grace says otherwise.
          return null;
        }
        const dbRow = dbByFixtureId.get(fixtureId);
        const base = dbRow ? matchCacheService.convertDbMatchToApiFormat(dbRow) : null;
        const mapped = await mapScores365ToApiFootballFixture(game, base, fixtureId);
        return mapped ? coerceAllScoresLiveStatus(mapped, game) : null;
      } catch (err: unknown) {
        logger.warn(`[365Live] refresh fixture ${fixtureId} failed:`, (err as Error)?.message);
        return null;
      }
    },
  );
  const mappedFixtures = mappedResults.filter((fixture): fixture is FixtureFromAPI => fixture != null);
  signal?.throwIfAborted();
  if (mappedFixtures.length > 0) {
    await matchCacheService.upsertFixtures(mappedFixtures, { preserveFullData: true });
  }
  signal?.throwIfAborted();

  const changedIds = mappedFixtures
    .filter((mapped) => {
      const previous = dbByFixtureId.get(mapped.fixture.id);
      return (
        !previous ||
        previous.homeScore !== mapped.goals.home ||
        previous.awayScore !== mapped.goals.away ||
        previous.status !== mapped.fixture.status.short
      );
    })
    .map((mapped) => mapped.fixture.id);

  // Score moved since the durable row was written: record score-delta goals so
  // fixtures without a 365 event feed still list their goals. Idempotent per goal.
  const scoreMoved = mappedFixtures.filter((mapped) => {
    const previous = dbByFixtureId.get(mapped.fixture.id);
    if (!previous) return false;
    const short = mapped.fixture?.status?.short ?? '';
    if (!liveSet.has(short)) return false;
    return (
      (previous.homeScore ?? 0) !== (mapped.goals.home ?? 0) ||
      (previous.awayScore ?? 0) !== (mapped.goals.away ?? 0)
    );
  });
  if (scoreMoved.length > 0) {
    void import('./synthetic-goals.service')
      .then(async ({ reconcileSyntheticGoals }) => {
        for (const mapped of scoreMoved) {
          const previous = dbByFixtureId.get(mapped.fixture.id)!;
          await reconcileSyntheticGoals(
            mapped.fixture.id,
            { home: previous.homeScore ?? 0, away: previous.awayScore ?? 0 },
            { home: mapped.goals.home, away: mapped.goals.away },
            mapped.fixture.status.elapsed ?? null,
            mapped.fixture.status.extra ?? null,
          );
        }
      })
      .catch(() => undefined);
  }
  if (changedIds.length > 0) {
    const favorites = await prisma.favoriteMatch.findMany({
      where: { apiMatchId: { in: changedIds }, notifiedEnd: false },
      select: { apiMatchId: true },
      distinct: ['apiMatchId'],
    });
    if (favorites.length > 0) {
      const { default: LiveMatchIngestorService } = await import('./live-match-ingestor.service');
      for (const favorite of favorites) {
        LiveMatchIngestorService.triggerFixtureIngest(favorite.apiMatchId);
      }
    }
  }
  for (const mapped of mappedFixtures) {
    const short = mapped.fixture?.status?.short ?? '';
    if (liveSet.has(short)) {
      refreshedLive.push(mapped);
      detailCandidates.push(mapped.fixture.id);
    }
  }
  const updated = mappedFixtures.length;

  if (mappedFixtures.length > 0) {
    const { mergeLiveFixturesIntoRedisSnapshot } = await import('./live-fixture-cache.service');
    // Include terminal transitions so only the 365-owned snapshot drops those ids.
    await mergeLiveFixturesIntoRedisSnapshot(mappedFixtures);
  }

  // Prioritize favorites + major leagues for the warm budget.
  let favoritedDetail = new Set<number>();
  try {
    const favRows = await prisma.favoriteMatch.findMany({
      where: { apiMatchId: { in: detailCandidates }, notifiedEnd: false },
      select: { apiMatchId: true },
      distinct: ['apiMatchId'],
    });
    favoritedDetail = new Set(favRows.map((f) => f.apiMatchId));
  } catch {
    // optional
  }
  const { isMajorLeagueId } = await import('../utils/fixture-importance');
  detailCandidates.sort((a, b) => {
    const score = (id: number) => {
      const row = dbByFixtureId.get(id);
      return (
        (favoritedDetail.has(id) ? 1000 : 0) +
        (isMajorLeagueId(row?.leagueId) ? 100 : 0)
      );
    };
    return score(b) - score(a);
  });

  // The refresh loop runs every few seconds; details warmed moments ago are still fresh
  // and the request path is stale-while-revalidate anyway, so skip them.
  const warmCutoff = Date.now() - LIVE_DETAIL_WARM_MIN_INTERVAL_MS;
  const detailIds = detailCandidates
    .filter((id) => (liveDetailWarmedAt.get(id) ?? 0) < warmCutoff)
    .slice(0, LIVE_DETAIL_MAX);
  if (detailIds.length > 0) {
    try {
      const { footballDataCacheService } = await import('./football-data-cache.service');
      await mapWithConcurrency(detailIds, SYNTHETIC_LIVE_CONCURRENCY, async (fixtureId) => {
        const existing = liveDetailWarms.get(fixtureId);
        if (existing) return existing;
        const warm = Promise.allSettled([
          footballDataCacheService.getMatchLineups(fixtureId),
          footballDataCacheService.getMatchStatistics(fixtureId),
          // Not forced: the game payload was just refreshed by this very loop.
          footballDataCacheService.getMatchEvents(fixtureId, { language: lang }),
        ]).then(() => undefined);
        liveDetailWarms.set(fixtureId, warm);
        try {
          await warm;
          liveDetailWarmedAt.set(fixtureId, Date.now());
        } finally {
          if (liveDetailWarms.get(fixtureId) === warm) liveDetailWarms.delete(fixtureId);
        }
      });
      for (const [id, at] of liveDetailWarmedAt) {
        if (at < Date.now() - 6 * 60 * 60 * 1000) liveDetailWarmedAt.delete(id);
      }
      logger.debug(
        `[365Live] warmed lineups/stats/events for ${detailIds.length} live synthetic fixtures`,
      );
    } catch (err: unknown) {
      logger.warn(`[365Live] detail warm batch failed:`, (err as Error)?.message);
    }
  }

  if (updated > 0) {
    logger.info(
      `[365Live] refreshed ${updated} synthetic fixtures (${refreshedLive.length} live in Redis overlay)`,
    );
  }

  return updated;
}

type SyntheticRefreshState = {
  pendingGameIds: Set<number>;
  fullScanPending: boolean;
  favoriteScanPending: boolean;
  inFlight: Promise<number> | null;
};
const syntheticRefreshByLanguage = new Map<string, SyntheticRefreshState>();

export function getSyntheticLiveRefreshCoordinatorState(
  language?: string | null,
): { pendingGameIds: number[]; fullScanPending: boolean; favoriteScanPending: boolean; inFlight: boolean } {
  const resolved = resolveScores365AppLanguage(language ?? null);
  const state = syntheticRefreshByLanguage.get(resolved);
  return {
    pendingGameIds: state ? [...state.pendingGameIds] : [],
    fullScanPending: state?.fullScanPending ?? false,
    favoriteScanPending: state?.favoriteScanPending ?? false,
    inFlight: state?.inFlight != null,
  };
}

/**
 * Coalesce refreshes per language. IDs arriving during an active run are
 * unioned and drained by that same promise instead of being silently dropped.
 */
export function sync365SyntheticLiveSnapshots(
  options?: SyntheticLiveRefreshOptions,
): Promise<number> {
  const language = resolveScores365AppLanguage(options?.language ?? null);
  let state = syntheticRefreshByLanguage.get(language);
  if (!state) {
    state = {
      pendingGameIds: new Set<number>(),
      fullScanPending: false,
      favoriteScanPending: false,
      inFlight: null,
    };
    syntheticRefreshByLanguage.set(language, state);
  }
  if (options?.gameIds?.length) {
    for (const id of options.gameIds) {
      if (Number.isFinite(id) && id > 0) state.pendingGameIds.add(id);
    }
  } else if (options?.favoritedOnly) {
    state.favoriteScanPending = true;
  } else {
    state.fullScanPending = true;
  }
  if (state.inFlight) return state.inFlight;

  const currentState = state;
  const running = withSyncLeaderLease(
    `365-synthetic-live:${language}`,
    async ({ signal }) => {
      let total = 0;
      for (;;) {
        signal.throwIfAborted();
        const queuedGameIds = [...currentState.pendingGameIds];
        currentState.pendingGameIds.clear();
        const gameIds = queuedGameIds.slice(0, SYNTHETIC_LIVE_BATCH);
        for (const id of queuedGameIds.slice(SYNTHETIC_LIVE_BATCH)) {
          currentState.pendingGameIds.add(id);
        }
        const fullScan = currentState.fullScanPending;
        currentState.fullScanPending = false;
        const favoritedOnly = !fullScan && currentState.favoriteScanPending;
        currentState.favoriteScanPending = false;
        if (gameIds.length && fullScan) currentState.fullScanPending = true;
        if (gameIds.length && favoritedOnly) currentState.favoriteScanPending = true;

        if (!gameIds.length && !fullScan && !favoritedOnly) break;
        total += await sync365SyntheticLiveSnapshotsAsLeader(
          {
            language,
            ...(gameIds.length ? { gameIds } : {}),
            ...(!gameIds.length && favoritedOnly ? { favoritedOnly: true } : {}),
          },
          signal,
        );
      }
      return total;
    },
    { ttlSec: 60 },
  )
    .then((result) => result.value ?? 0)
    .finally(() => {
      if (currentState.inFlight === running) currentState.inFlight = null;
    });
  currentState.inFlight = running;
  return running;
}

const SCORES365_LMT_WIDGET_BASE = 'https://lmtsrcf.365scores.com/api/SportRadarLMT/GetWidget';

export type Scores365LmtWidgetInfo = {
  gameId: number;
  fixtureId: number | null;
  partnerId: string;
  langId: number;
  sportTypeId: number;
  widgetUrl: string;
  widgetType: string;
  widgetRatio: number | null;
  provider: string | null;
  homeName: string | null;
  awayName: string | null;
  statusText: string | null;
};

/** LMT widget from game.widgets — partnerId is NOT gameId. */
function pickLmtWidget(game: Scores365Game): Scores365Widget | null {
  const widgets = Array.isArray(game.widgets) ? game.widgets : [];
  const byType = widgets.find((w) => String(w.widgetType ?? '') === 'LMT');
  if (byType) return byType;
  return (
    widgets.find(
      (w) =>
        String(w.widgetType ?? '').toUpperCase() === 'LMT' ||
        String(w.provider ?? '').toLowerCase().includes('sportradarlmt'),
    ) ??
    widgets.find((w) => w.partnerId != null || w.widgetUrl) ??
    null
  );
}

function partnerIdFromWidget(widget: Scores365Widget): string | null {
  if (widget.partnerId != null && String(widget.partnerId).trim()) {
    return String(widget.partnerId).trim();
  }
  const url = widget.widgetUrl ?? '';
  try {
    const fromUrl = new URL(url).searchParams.get('partnerid');
    if (fromUrl) return fromUrl;
  } catch {
    const match = url.match(/[?&]partnerid=([^&]+)/i);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return null;
}

/** Official 365scores GetWidget URL. */
export function buildScores365LmtWidgetUrl(partnerId: string, langId: number, sportTypeId = 1): string {
  const params = new URLSearchParams({
    partnerid: String(partnerId),
    lang: String(langId),
    sportTypeId: String(sportTypeId),
  });
  return `${SCORES365_LMT_WIDGET_BASE}?${params.toString()}`;
}

/**
 * Resolve SportRadar Live Match Tracker widget for a 365 gameId.
 * partnerId comes from game.widgets — it is NOT the gameId.
 */
export async function getScores365LmtWidgetForGameId(
  gameId: number,
  options?: { language?: string | null; force?: boolean },
): Promise<Scores365LmtWidgetInfo | null> {
  if (isLmtGloballyDisabled()) return null;
  if (!isScores365ExperimentEnabled()) return null;

  const language = options?.language ?? 'ar';
  const langId = resolveScores365LangId(language);
  const game = await fetchScores365GameById(gameId, {
    language,
    force: options?.force === true,
  });
  if (!game?.id) return null;

  const widget = pickLmtWidget(game);
  if (!widget) {
    logger.debug(`[Scores365LMT] game ${gameId} has no LMT widget/partnerId`);
    return null;
  }

  const partnerId = partnerIdFromWidget(widget);
  if (!partnerId) return null;

  // Canonical GetWidget URL — partnerId from widgets, never gameId.
  const sportTypeId = 1;
  const widgetUrl = buildScores365LmtWidgetUrl(partnerId, langId, sportTypeId);

  const mappedFixture =
    (await resolveApiFixtureIdFor365GameId(gameId)) ??
    (gameId >= 4_000_000 ? gameId : null);

  return {
    gameId: game.id,
    fixtureId: mappedFixture,
    partnerId,
    langId,
    sportTypeId,
    widgetUrl,
    widgetType: widget.widgetType ?? 'LMT',
    widgetRatio: typeof widget.widgetRatio === 'number' ? widget.widgetRatio : null,
    provider: widget.provider ?? null,
    homeName: game.homeCompetitor?.name ?? null,
    awayName: game.awayCompetitor?.name ?? null,
    statusText: game.statusText ?? game.shortStatusText ?? null,
  };
}

/** Resolve LMT widget via API-Football / synthetic fixtureId → 365 gameId map. */
export async function getScores365LmtWidgetForFixtureId(
  fixtureId: number,
  options?: { language?: string | null; force?: boolean },
): Promise<Scores365LmtWidgetInfo | null> {
  if (isLmtGloballyDisabled()) return null;
  const durable = await prisma.cachedFixture.findUnique({
    where: { fixtureId },
    select: { fullData: true },
  });
  const fullData = durable?.fullData as {
    _scores365GameId?: unknown;
    _lmt?: {
      partnerId?: unknown;
      provider?: string | null;
      widgetType?: string;
      widgetRatio?: number | null;
    };
    teams?: { home?: { name?: string }; away?: { name?: string } };
    fixture?: { status?: { long?: string } };
  } | null;
  const persistedGameId = readPersistedScores365GameId(fullData);
  const persistedPartnerId = fullData?._lmt?.partnerId;
  if (
    persistedGameId &&
    persistedPartnerId != null &&
    String(persistedPartnerId).trim()
  ) {
    const langId = resolveScores365LangId(options?.language);
    const partnerId = String(persistedPartnerId).trim();
    return {
      gameId: persistedGameId,
      fixtureId,
      partnerId,
      langId,
      sportTypeId: 1,
      widgetUrl: buildScores365LmtWidgetUrl(partnerId, langId, 1),
      widgetType: fullData?._lmt?.widgetType ?? 'LMT',
      widgetRatio: fullData?._lmt?.widgetRatio ?? null,
      provider: fullData?._lmt?.provider ?? null,
      homeName: fullData?.teams?.home?.name ?? null,
      awayName: fullData?.teams?.away?.name ?? null,
      statusText: fullData?.fixture?.status?.long ?? null,
    };
  }

  const gameId =
    (await ensureScores365GameMapping(fixtureId)) ?? getScores365GameIdForFixture(fixtureId);
  if (!gameId) return null;
  const info = await getScores365LmtWidgetForGameId(gameId, options);
  if (!info) return null;
  return { ...info, fixtureId };
}

/** Proxy upstream LMT HTML (for WebView / embedding without hitting 365 directly). */
export async function fetchScores365LmtWidgetHtml(
  partnerId: string,
  langId: number,
  sportTypeId = 1,
): Promise<string | null> {
  const url = buildScores365LmtWidgetUrl(partnerId, langId, sportTypeId);
  try {
    const res = await fetch(url, {
      headers: scores365FetchHeaders(langId),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      logger.warn(`[Scores365LMT] GetWidget HTTP ${res.status} partnerId=${partnerId}`);
      return null;
    }
    return await res.text();
  } catch (err: unknown) {
    logger.warn(`[Scores365LMT] GetWidget failed:`, (err as Error)?.message);
    return null;
  }
}

export function getScores365ExperimentFeatureState(): {
  enabled: boolean;
  fixtureId: number;
  gameId: number;
  label: string;
} {
  const cfg = getScores365ExperimentConfig();
  return {
    enabled: cfg.enabled,
    fixtureId: cfg.fixtureId,
    gameId: cfg.gameId,
    label: '365Scores Live Experiment',
  };
}
