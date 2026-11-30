/**
 * OpenAI-style tool schemas + executors for Captain AI football agent.
 * Wraps existing football / 365Scores services; returns compact JSON for the model.
 */

import type { ChatCompletionTool } from 'openai/resources/chat/completions';
import { logger } from '../utils/logger';
import { buildScores365AthletePhotoUrl } from '../utils/scores365-athlete-photo';
import { teamNamesLooselyMatch } from '../utils/team-name-match.util';
import type { MessageLanguage } from '../utils/message-language.util';
import { localDateKey } from '../utils/world-cup-campaign.util';
import { resolveFootballSeason } from '../utils/football-season.util';
import { footballService } from './football.service';
import { footballDataCacheService } from './football-data-cache.service';
import { resolveLiveFixturesForClient } from './live-fixture-cache.service';
import { resolveTeamId } from './team-name-resolver.service';
import { fetchTeamDossierContext } from './team-dossier.service';
import {
  detectLeague,
  fetchPlayerStatsRow,
  fetchPlayerUclCareerDossier,
  fetchPlayerWorldCupGoals,
} from './chat-football-tools.service';
import { resolvePlayerName } from './player-name-resolver.service';
import { ensureScores365GameMapping } from './scores365-experiment.service';
import {
  threeSixFiveScoresService,
  type ThreeSixFiveSearchAthlete,
  type ThreeSixFiveSearchCompetition,
  type ThreeSixFiveSearchCompetitor,
  type ThreeSixFiveSearchResults,
} from './threeSixFiveScores.service';
import {
  containsArabicScript,
  foldArabic,
  normalizeName,
  scoreEntityNameMatch,
  scorePlayerMatch,
  transliterateArabicToLatin,
} from './quiz-name-match.util';
import {
  FOOTBALL_SEARCH_INDEX,
  expandSearchQueries,
  isPlayerOrientedBoost,
  normalizeSearchText,
  scoreSearchName,
  stripSearchStopwords,
} from '../utils/football-search-index';

/** Big-club competitorIds from the curated search index — used as a fame prior. */
const FAMOUS_CLUB_IDS = new Set(
  FOOTBALL_SEARCH_INDEX.filter((r) => r.type === 'club').map((r) => r.entityId),
);
import { resolveFootballAlias } from '../utils/football-colloquial.util';
import { buildEncyclopediaPayload, lookupFootballWiki } from './football-wiki.service';


const LIVE_STATUSES = new Set(['1H', '2H', 'HT', 'ET', 'P', 'LIVE', 'BT', 'INT', 'SUSP']);
const FINISHED_STATUSES = new Set(['FT', 'AET', 'PEN']);

const HIGHLIGHT_LEAGUE_SCORE: Record<number, number> = {
  2: 100,
  39: 92,
  140: 90,
  135: 89,
  78: 88,
  61: 87,
  3: 85,
  233: 84,
  307: 80,
  1: 75,
};

export const AGENT_TOOLS: ChatCompletionTool[] = [
  {
    type: 'function',
    function: {
      name: 'search_football',
      description:
        'PRIMARY entity resolver — the same ranked 365Scores search as the in-app football search. Finds clubs, national teams, players, coaches, and competitions from Arabic or English names (typos/aliases OK). When confident, hydrates the best match with profile/team/league facts so you can answer immediately. Use FIRST when the name could be a club vs player vs league vs coach, for any team/coach/competition, or when search_player/get_team_info/get_standings fail. If this returns details/quickFacts, answer from them and do NOT call another lookup.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Name or fragment as the user said it (e.g. الأهلي, ميسي, عموتا, الدوري المصري)',
          },
          entity_type: {
            type: 'string',
            enum: ['auto', 'player', 'club', 'national_team', 'coach', 'competition'],
            description:
              "Optional hint. 'auto' (default) uses ranked search. Pass 'club' for teams, 'player' for athletes, 'competition' for leagues/cups, 'coach' for a named coach.",
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_player',
      description:
        'Player profile via 365Scores (same data as the in-app player profile). Returns current club, age, jersey, latest season stats, and trophy counts. Use for clear player questions. Prefer athlete_id from search_football when you already resolved the player.',
      parameters: {
        type: 'object',
        properties: {
          player_name: {
            type: 'string',
            description: 'Player name as the user said it (e.g. مبابي, Mohamed Salah, ديبوريم)',
          },
          athlete_id: {
            type: 'number',
            description: 'Optional 365Scores athleteId from search_football — skips name search',
          },
        },
        required: ['player_name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_today_matches',
      description:
        "Football matches grouped by status. when='today' (default) returns today's fixtures split into live (with minute), finished (with score), and upcoming (with kickoff). when='upcoming' returns the most important fixtures over the next few days. Optionally filter by league (e.g. الدوري المصري, Premier League). Use for \"مباريات النهاردة\", \"اي اللي لعب/جاي في الدوري\", or \"أهم المباريات الجاية\".",
      parameters: {
        type: 'object',
        properties: {
          league: {
            type: 'string',
            description:
              'Optional league filter in Arabic or English (e.g. الدوري المصري, Premier League, البريمير ليج, الدوري البوليفي)',
          },
          when: {
            type: 'string',
            enum: ['today', 'upcoming'],
            description:
              "'today' (default) for today's matches grouped by status; 'upcoming' for the most important matches in the next few days.",
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_live_matches',
      description:
        'List matches currently being played live (minute + score). Use for "مين بيلعب دلوقتي" / live scores. Always call fresh — do not invent live scores.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'resolve_match',
      description:
        'Find a specific match by team name(s) and return its fixtureId. Prefer this before get_match_details when the user names a team/match but not an id.',
      parameters: {
        type: 'object',
        properties: {
          team_name: {
            type: 'string',
            description: 'One team involved (e.g. الأهلي, Real Madrid)',
          },
          home_team: { type: 'string', description: 'Optional home team name' },
          away_team: { type: 'string', description: 'Optional away team name' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_match_details',
      description:
        'Get live/finished match details by fixtureId: score, minute, status, recent events, lineups summary, and key stats. Always call fresh for live questions.',
      parameters: {
        type: 'object',
        properties: {
          fixture_id: { type: 'number', description: 'API-Football / app fixtureId' },
        },
        required: ['fixture_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_match_lineup',
      description: 'Get starting XI and substitutes for a match by fixtureId.',
      parameters: {
        type: 'object',
        properties: {
          fixture_id: { type: 'number' },
        },
        required: ['fixture_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_standings',
      description:
        'Get league table / standings (top rows). Pass league name in Arabic or English. Works for well-known leagues and for names found via in-app 365 search.',
      parameters: {
        type: 'object',
        properties: {
          league: {
            type: 'string',
            description: 'e.g. Premier League, الدوري المصري, Champions League',
          },
          season: { type: 'number', description: 'Optional season start year' },
        },
        required: ['league'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_top_scorers',
      description: 'Get top scorers for a league/competition.',
      parameters: {
        type: 'object',
        properties: {
          league: { type: 'string' },
          season: { type: 'number' },
        },
        required: ['league'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_team_info',
      description:
        'Team/national-team dossier: current head COACH (مدرب), recent form, league position, and African/continental titles. Use for CAF trophy counts and when search_football did not hydrate a club. Works for clubs and national teams (منتخب مصر = Egypt). Returns coach + cafChampionsLeagueWins — use those values only, never invent.',
      parameters: {
        type: 'object',
        properties: {
          team_name: { type: 'string' },
          competitor_id: {
            type: 'number',
            description: 'Optional 365Scores competitorId from search_football',
          },
        },
        required: ['team_name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_team_squad',
      description:
        'Current squad/roster for a club or national team (same 365 data as the in-app team sheet): players grouped by position, jersey numbers. Use for "تشكيلة", "مين في الفريق", "اللاعبين". Pass competitor_id from search_football when you have it, or team_name (e.g. الأهلي المصري).',
      parameters: {
        type: 'object',
        properties: {
          team_name: { type: 'string' },
          competitor_id: { type: 'number', description: '365Scores competitorId' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_team_scorers',
      description:
        'Team goal/assist leaders in their current competition (365 club stats). Use for "هداف الفريق", "مين هداف الأهلي", "صنّاع اللعب". Pass competitor_id when known.',
      parameters: {
        type: 'object',
        properties: {
          team_name: { type: 'string' },
          competitor_id: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_team_match',
      description:
        'Last finished (default), live, or next match for a club — score, events/goals, lineups, key stats. Use for "تفاصيل الماتش اللي خلص", "آخر مباراة", "النتيجة", "مين سجل". Pass competitor_id or team_name from the chat focus club. Optional opponent name.',
      parameters: {
        type: 'object',
        properties: {
          team_name: { type: 'string' },
          competitor_id: { type: 'number' },
          when: {
            type: 'string',
            enum: ['last_finished', 'live', 'next'],
            description: "'last_finished' (default) for the most recent completed match.",
          },
          opponent: { type: 'string', description: 'Optional opponent name to pick a specific match' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_player_career',
      description:
        'Full 365Scores player career profile: trophies (World Cup / UCL / CAF), World Cup GOALS (worldCupGoals), recent seasons, clubs. ALWAYS use for "كام كاس عالم" / أهداف في كأس العالم / titles / ألقاب / career history. Prefer numbers from this tool over memory. Pass athlete_id from search_football when you have it.',
      parameters: {
        type: 'object',
        properties: {
          player_name: { type: 'string' },
          athlete_id: {
            type: 'number',
            description: 'Optional 365Scores athleteId from search_football — skips name search',
          },
        },
        required: ['player_name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_player_match_report',
      description:
        'Per-player stats inside a specific match (minutes, goals, rating). Needs athleteId from search_player and fixtureId.',
      parameters: {
        type: 'object',
        properties: {
          athlete_id: { type: 'number', description: '365Scores athleteId' },
          fixture_id: { type: 'number' },
        },
        required: ['athlete_id', 'fixture_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_head_to_head',
      description: 'Recent head-to-head form for the two teams in a fixture.',
      parameters: {
        type: 'object',
        properties: {
          fixture_id: { type: 'number' },
        },
        required: ['fixture_id'],
      },
    },
  },
];

function scoreFixtureImportance(fixture: any): number {
  const leagueId = fixture?.league?.id ?? 0;
  let score = HIGHLIGHT_LEAGUE_SCORE[leagueId] ?? 8;
  const status = fixture?.fixture?.status?.short ?? '';
  if (LIVE_STATUSES.has(status)) score += 65;
  if (status === 'FT' || status === 'AET' || status === 'PEN') score += 18;
  return score;
}

function compactFixture(f: any) {
  return {
    fixtureId: f?.fixture?.id ?? null,
    league: f?.league?.name ?? null,
    home: f?.teams?.home?.name ?? null,
    away: f?.teams?.away?.name ?? null,
    score: {
      home: f?.goals?.home ?? null,
      away: f?.goals?.away ?? null,
    },
    status: f?.fixture?.status?.short ?? null,
    minute: f?.fixture?.status?.elapsed ?? null,
    kickoff: f?.fixture?.date ?? null,
  };
}

function compactLineups(lineups: any[]) {
  return (lineups ?? []).slice(0, 2).map((side) => ({
    team: side?.team?.name ?? null,
    formation: side?.formation ?? null,
    coach: side?.coach?.name ?? null,
    startXI: (side?.startXI ?? [])
      .slice(0, 11)
      .map((r: any) => r?.player?.name ?? r?.name)
      .filter(Boolean),
    substitutes: (side?.substitutes ?? [])
      .slice(0, 8)
      .map((r: any) => r?.player?.name ?? r?.name)
      .filter(Boolean),
  }));
}

function compactEvents(events: any[]) {
  return (events ?? [])
    .slice(-15)
    .map((e) => ({
      minute: e?.time?.elapsed ?? null,
      type: e?.type ?? null,
      detail: e?.detail ?? null,
      team: e?.team?.name ?? null,
      player: e?.player?.name ?? null,
      assist: e?.assist?.name ?? null,
    }));
}

function jsonCap(value: unknown, maxChars = 9000): string {
  const raw = JSON.stringify(value);
  if (raw.length <= maxChars) return raw;
  return JSON.stringify({
    truncated: true,
    preview: raw.slice(0, maxChars - 80),
    note: 'Result truncated for size — ask a more specific follow-up if needed.',
  });
}

/** 365 wraps names: "نادي (الأهلي)", "Club (Manchester City)", "منتخب (الأرجنتين)", "National team (Norway)". */
function cleanClubName(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  const wrapped = s.match(/^(نادي|club|منتخب|national\s+team)\s*\((.+?)\)?\s*$/iu);
  if (wrapped) {
    const kind = wrapped[1].toLowerCase();
    const name = wrapped[2].trim();
    if (kind === 'منتخب') return `منتخب ${name}`;
    if (kind.startsWith('national')) return `${name} national team`;
    return name || null;
  }
  return s.replace(/^نادي\s+/u, '').trim() || null;
}

function compactHighlights(highlights: any[] | undefined) {
  return (highlights ?? []).slice(0, 6).map((comp) => ({
    competition: comp.competitionName ?? null,
    stats: (comp.stats ?? []).slice(0, 8).map((s: any) => ({
      k: s.shortName ?? s.name ?? null,
      v: s.value ?? null,
      top: !!s.isTop,
    })),
  }));
}

function buildSeasonStats(season: any | null) {
  if (!season) return null;
  return {
    label: season.label ?? null,
    seasonKey: season.seasonKey ?? null,
    goals: season.goals ?? 0,
    assists: season.assists ?? 0,
    appearances: season.appearances ?? 0,
    minutes: season.minutes ?? null,
    competitions: Array.isArray(season.competitions)
      ? season.competitions.slice(0, 8).map((c: any) => ({
          competitionName: c.competitionName ?? null,
          teamName: cleanClubName(c.teamName),
          goals: c.goals ?? null,
          assists: c.assists ?? null,
          appearances: c.appearances ?? null,
          minutes: c.minutes ?? null,
          yellowCards: c.yellowCards ?? null,
          redCards: c.redCards ?? null,
          rating: c.rating ?? null,
        }))
      : [],
  };
}

const WORLD_CUP_COMP_RE = /(fifa\s*)?world\s*cup|كأس\s*العالم|كاس\s*العالم|مونديال/i;
const WORLD_CUP_EXCLUDE_RE =
  /club|أندية|انديه|u-?\d|تحت\s*\d|youth|شباب|ناشئ|qualif|تصفيات|women|سيدات|beach|شاطئ|futsal|صالات|intercontinental/i;

/**
 * Sum a player's FIFA World Cup goals from the 365 career competition rows
 * (across all seasons). Excludes qualifiers, youth, club, women, beach/futsal.
 * Returns null when no genuine World Cup row is present (never invents).
 */
function aggregateWorldCup365(seasons: any[]): {
  source: string;
  total: number;
  apps: number;
  editions: Array<{ season: string | null; team: string | null; goals: number; apps: number }>;
} | null {
  const editions: Array<{ season: string | null; team: string | null; goals: number; apps: number }> = [];
  for (const s of seasons ?? []) {
    for (const c of s?.competitions ?? []) {
      const name = String(c?.competitionName ?? '');
      if (!WORLD_CUP_COMP_RE.test(name) || WORLD_CUP_EXCLUDE_RE.test(name)) continue;
      const goals = Number(c?.goals ?? 0) || 0;
      const apps = Number(c?.appearances ?? 0) || 0;
      if (goals === 0 && apps === 0) continue;
      editions.push({
        season: s?.label ?? s?.seasonKey ?? null,
        team: cleanClubName(c?.teamName),
        goals,
        apps,
      });
    }
  }
  if (!editions.length) return null;
  return {
    source: '365scores',
    total: editions.reduce((a, e) => a + e.goals, 0),
    apps: editions.reduce((a, e) => a + e.apps, 0),
    editions,
  };
}

function compactPlayerLastMatch(matches: unknown): {
  opponent: string;
  competition: string | null;
  kickoff: string | null;
  rating: number | null;
  gameId: number | null;
} | null {
  if (!Array.isArray(matches)) return null;
  const played = matches.find((row) => {
    const match = row as { played?: boolean; opponentName?: string };
    return match?.played !== false && typeof match?.opponentName === 'string' && match.opponentName.trim();
  }) as { opponentName?: string; competitionName?: string | null; startTime?: string | null; rating?: number | null; gameId?: number | null } | undefined;
  const opponent = played?.opponentName?.trim();
  if (!opponent) return null;
  return {
    opponent,
    competition: played?.competitionName ?? null,
    kickoff: played?.startTime ?? null,
    rating: played?.rating ?? null,
    gameId: played?.gameId ?? null,
  };
}

/**
 * Same 365 profile/career bundle the in-app player profile uses.
 * Profile-first payload so the agent answers from live data, not memory.
 */
function build365ProfilePayload(
  player: any,
  rawName: string,
  resolvedAs: string,
  opts?: { includeApiFbWc?: boolean; apiFb?: Awaited<ReturnType<typeof enrichApiFootballTrophies>> },
) {
  const info = player.info as any;
  const career = player.career as any;
  const profile = career?.profile ?? {};
  const seasons: any[] = Array.isArray(career?.seasons) ? career.seasons : [];
  const season = seasons[0] ?? null;
  const seasonStats = buildSeasonStats(season);
  const worldCupGoals = aggregateWorldCup365(seasons);
  const club =
    seasonStats?.competitions?.[0]?.teamName ||
    cleanClubName(profile.clubName) ||
    cleanClubName(info?.clubName) ||
    cleanClubName(player.clubName);
  const trophySummary = summarizeTrophies(career?.trophies ?? []);
  const wcCount =
    opts?.apiFb?.fifaWorldCupCount ??
    trophySummary.fifaWorldCup[0]?.count ??
    0;
  const uclCount = trophySummary.championsLeague[0]?.count ?? 0;

  const quickFacts = {
    currentClub: club,
    age: profile.age ?? info?.age ?? null,
    position: profile.position ?? info?.positionName ?? info?.position ?? null,
    nationality: profile.nationality ?? info?.nationalityName ?? info?.nationality ?? null,
    jerseyNumber: profile.jerseyNumber ?? null,
    latestSeasonLine: seasonStats
      ? `${seasonStats.label}: ${seasonStats.goals}G / ${seasonStats.assists}A / ${seasonStats.appearances} apps`
      : null,
    worldCupTitles: wcCount,
    championsLeagueTitles: uclCount,
  };

  const nextGame = info?.nextGame
    ? {
        competition: info.nextGame.competitionName ?? info.nextGame.competition ?? null,
        home: info.nextGame.homeCompetitorName ?? info.nextGame.home ?? null,
        away: info.nextGame.awayCompetitorName ?? info.nextGame.away ?? null,
        kickoff: info.nextGame.startTime ?? info.nextGame.kickoff ?? null,
      }
    : null;

  const clubIdFromSeason = Number(seasonStats?.competitions?.[0]?.teamId);
  const clubIdRaw = Number(
    player.clubId ??
      info?.teamId ??
      info?.clubId ??
      info?.raw?.clubId ??
      (Number.isFinite(clubIdFromSeason) && clubIdFromSeason > 0 ? clubIdFromSeason : null),
  );
  const clubId = Number.isFinite(clubIdRaw) && clubIdRaw > 0 ? clubIdRaw : null;
  const clubLogo =
    typeof profile.clubLogo === 'string' && /^https?:\/\//i.test(profile.clubLogo)
      ? profile.clubLogo
      : clubId
        ? `https://imagecache.365scores.com/image/upload/f_png,w_80,h_80,c_limit,q_auto:eco,dpr_2/v1/Competitors/${clubId}`
        : null;
  const athleteId = Number(player.athleteId);
  const imageVersion = Number(profile.imageVersion ?? player.imageVersion);
  const imageUrl =
    (Number.isFinite(athleteId) && athleteId > 0
      ? buildScores365AthletePhotoUrl(
          athleteId,
          80,
          Number.isFinite(imageVersion) && imageVersion > 0 ? imageVersion : null,
        )
      : null) ||
    profile.imageUrl ||
    player.imageUrl ||
    null;

  return {
    source: '365scores_profile',
    query: rawName,
    resolvedAs,
    athleteId: player.athleteId,
    name: player.name || profile.name || player.shortName,
    club,
    clubId,
    clubLogo,
    teamId: clubId,
    imageUrl,
    clubRaw: cleanClubName(profile.clubName ?? player.clubName),
    quickFacts,
    profile: {
      age: quickFacts.age,
      position: quickFacts.position,
      nationality: quickFacts.nationality,
      jerseyNumber: quickFacts.jerseyNumber,
      imageUrl,
    },
    seasonStats,
    currentSeasonHighlights: compactHighlights(career?.currentSeasonHighlights),
    recentSeasons: seasons.slice(0, 6).map((s: any) => ({
      label: s.label,
      seasonKey: s.seasonKey,
      goals: s.goals,
      assists: s.assists,
      appearances: s.appearances,
      minutes: s.minutes ?? null,
      clubs: Array.from(
        new Set(
          (s.competitions ?? [])
            .map((c: any) => cleanClubName(c.teamName))
            .filter(Boolean),
        ),
      ).slice(0, 3),
    })),
    trend: Array.isArray(career?.trend) ? career.trend.slice(0, 6) : [],
    ...trophySummary,
    apiFootballWorldCup: opts?.apiFb
      ? { count: opts.apiFb.fifaWorldCupCount, wins: opts.apiFb.fifaWorldCupWins }
      : null,
    worldCupGoals,
    nextGame,
    lastMatch: compactPlayerLastMatch(career?.lastMatches),
    answerHint: seasonStats
      ? `Latest season ${seasonStats.label}: ${seasonStats.goals} goals, ${seasonStats.assists} assists, ${seasonStats.appearances} apps at ${club ?? '—'}.`
      : `Current club: ${club ?? 'unknown'}.`,
    answerRules:
      'STRICT: Use ONLY the numbers/club in this payload (quickFacts / seasonStats / trophies). The current club is `club` / quickFacts.currentClub — state it EXACTLY as written and never name an old or remembered club. Trophy counts come only from quickFacts.worldCupTitles / quickFacts.championsLeagueTitles (if a count is 1 say 1, if 0 say 0). If worldCupTitles>=1 the player HAS won it — never say "hasn\'t won" or reason from his age. For World Cup GOALS use worldCupGoals.total ONLY; if worldCupGoals is null say you have no confirmed World Cup goal data for this player (do NOT guess a number). NEVER add a World Cup/Champions League year, national team, club, or tournament edition that is not explicitly listed here (only apiFootballWorldCup.wins may contain years). Do NOT add historical narrative. Do NOT say data is missing when seasonStats or quickFacts.latestSeasonLine is present.',
  };
}

function summarizeTrophies(trophies: Array<{ name?: string; displayName?: string; count?: number }>) {
  const list = (trophies ?? []).map((t) => ({
    name: t.displayName ?? t.name ?? '—',
    count: t.count ?? 1,
  }));
  const fifaWorldCup = list.filter(
    (t) =>
      /fifa\s*world\s*cup|^world\s*cup|كأس\s*العالم/i.test(t.name) &&
      !/club|u20|u-20|تحت|youth|أندية|انديه/i.test(t.name),
  );
  const championsLeague = list.filter((t) =>
    /uefa\s*champions|دوري\s*أبطال\s*اوروبا|دوري\s*ابطال\s*اوروبا|شامبيونز/i.test(t.name),
  );
  const cafChampions = list.filter((t) =>
    /caf\s*champions|أبطال\s*أفريقيا|ابطال\s*افريقيا|دوري\s*أبطال\s*أفريقيا/i.test(t.name),
  );
  return { trophies: list.slice(0, 20), fifaWorldCup, championsLeague, cafChampions };
}

async function enrichApiFootballTrophies(playerName: string, existingAthleteId?: number) {
  if (!footballService.isConfigured()) return null;
  try {
    const row = await fetchPlayerStatsRow(playerName);
    const apiPlayerId = row?.apiPlayerId;
    if (!apiPlayerId) return null;
    const trophies = await footballService.getPlayerTrophies(apiPlayerId);
    const rows = (trophies ?? []).map((t: any) => ({
      league: String(t.league ?? t.name ?? '—'),
      country: t.country ?? null,
      season: t.season ?? null,
      place: t.place ?? null,
    }));
    const worldCupWins = rows.filter(
      (t) =>
        /world\s*cup|كأس\s*العالم/i.test(t.league) &&
        !/club|u20|under-?20|youth/i.test(t.league) &&
        /winner|بطل|champion/i.test(String(t.place ?? '')),
    );
    return {
      apiPlayerId,
      athleteIdHint: existingAthleteId ?? null,
      trophyRows: rows.slice(0, 40),
      fifaWorldCupWins: worldCupWins,
      fifaWorldCupCount: worldCupWins.length,
    };
  } catch (err) {
    logger.warn('[chat-agent] API-FB trophies failed:', (err as Error)?.message);
    return null;
  }
}

interface PlayerCandidate {
  athleteId: number;
  name: string;
  shortName?: string;
  clubName?: string | null;
  clubId?: number | null;
  imageUrl?: string | null;
}

interface PlayerSuggestion {
  athleteId: number;
  name: string;
  club: string | null;
  clubId: number | null;
  imageUrl: string | null;
}

interface Best365Resolution {
  best: PlayerCandidate | null;
  bestScore: number;
  /** High confidence — answer directly from this player. */
  confident: boolean;
  /** Medium confidence with rivals — ask the user to confirm ("قصدك ...؟"). */
  ambiguous: boolean;
  /** Top few real 365 hits for a "did you mean" prompt (never invented). */
  suggestions: PlayerSuggestion[];
}

/** "رافينيا (برشلونة)" / "Raphinha (Barcelona)" → club hint for ranking. */
function extractClubHint(query: string): string | null {
  const m = (query ?? '').match(/\(([^)]+)\)\s*$/);
  const club = m?.[1]?.trim();
  return club && club.length >= 2 ? club : null;
}

function stripClubHint(query: string): string {
  return (query ?? '').replace(/\s*\([^)]+\)\s*$/, '').trim();
}

function playerFameBoost(a: PlayerCandidate): number {
  if (a.clubId && FAMOUS_CLUB_IDS.has(a.clubId)) return 0.14;
  if (!a.clubName) return 0;
  const clubNorm = normalizeSearchText(a.clubName);
  if (!clubNorm) return 0;
  for (const rec of FOOTBALL_SEARCH_INDEX) {
    if (rec.type !== 'club') continue;
    const aliases = [rec.canonicalName, ...rec.aliases].map(normalizeSearchText);
    if (aliases.some((al) => al && (clubNorm.includes(al) || al.includes(clubNorm)))) {
      return 0.12;
    }
  }
  return 0;
}

/** Arabic «رافينيا» → rafynya matches "Rafinha" better than "Raphinha"; soften ph↔f. */
function softFootballLatin(s: string): string {
  return (s ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ph/g, 'f');
}

function scorePlayerNameSoft(
  query: string,
  candidateName: string,
  shortName?: string | null,
): number {
  let score = Math.max(
    scoreEntityNameMatch(query, candidateName),
    shortName ? scoreEntityNameMatch(query, shortName) : 0,
  );
  const qSoft = softFootballLatin(query);
  const nSoft = softFootballLatin(candidateName);
  if (qSoft && nSoft) {
    score = Math.max(score, scoreEntityNameMatch(qSoft, nSoft));
  }
  if (shortName) {
    const sSoft = softFootballLatin(shortName);
    if (qSoft && sSoft) score = Math.max(score, scoreEntityNameMatch(qSoft, sSoft));
  }
  return score;
}

function toPlayerSuggestion(a: PlayerCandidate): PlayerSuggestion {
  return {
    athleteId: a.athleteId,
    name: a.name,
    club: a.clubName ?? null,
    clubId: a.clubId ?? null,
    imageUrl:
      a.imageUrl ??
      (a.athleteId > 0 ? buildScores365AthletePhotoUrl(a.athleteId, 80) : null),
  };
}

/** Fold Arabic orthographic variants so 365 search matches typos/spelling. */
const normalizeArabicQuery = foldArabic;

const PLAYER_CONFIDENT_SCORE = 0.82;
const PLAYER_AMBIGUOUS_SCORE = 0.5;

/**
 * Resolve the best 365Scores athlete for a (possibly misspelled / medium-fame /
 * Arabic) name. Unlike the old `limit: 1` behavior, this normalizes the query,
 * pulls several candidates, and re-ranks them with the shared fuzzy matcher so
 * the correct player at rank 2+ is not dropped. Returns confidence + real
 * suggestions for a "did you mean" clarification.
 */
async function resolveBest365Player(
  rawName: string,
  language: MessageLanguage,
): Promise<Best365Resolution> {
  const empty: Best365Resolution = {
    best: null,
    bestScore: 0,
    confident: false,
    ambiguous: false,
    suggestions: [],
  };

  const clubHint = extractClubHint(rawName);
  const bareName = stripClubHint(rawName) || rawName;

  const mapping = await resolvePlayerName(bareName);
  const expansion = expandSearchQueries(bareName);
  const canonical =
    mapping?.english && mapping.resolvedBy && mapping.resolvedBy !== 'raw'
      ? mapping.english
      : expansion.queries.find((q) => /^[a-z]/i.test(q) && q !== bareName) ?? null;
  const normalized = normalizeArabicQuery(bareName);
  const translit = containsArabicScript(bareName) ? transliterateArabicToLatin(bareName) : null;
  const boostedIds = expansion.boostedEntityIds;

  // Merge alias-expanded queries (رافينيا → Raphinha) so the famous athlete
  // is actually present in the candidate set — not only the obscure homonym.
  const queries = Array.from(
    new Set(
      [canonical, normalized, bareName, translit, ...expansion.queries].filter(
        (q): q is string => !!q && q.length >= 2,
      ),
    ),
  );

  let athletes: PlayerCandidate[] = [];
  const byId = new Map<number, PlayerCandidate>();
  // Parallel athlete lookups — sequential round-trips were the main pre-stream delay.
  const searchResults = await Promise.all(
    queries.slice(0, 4).map(async (q) => {
      try {
        return await threeSixFiveScoresService.searchAthletes(q, language);
      } catch (err) {
        logger.warn('[chat-agent] searchAthletes failed:', (err as Error)?.message);
        return null;
      }
    }),
  );
  for (const search of searchResults) {
    for (const a of (search?.data ?? []) as PlayerCandidate[]) {
      if (a?.athleteId && !byId.has(a.athleteId)) byId.set(a.athleteId, a);
    }
  }
  athletes = [...byId.values()];

  let scored = rankPlayerCandidates(
    bareName,
    normalized,
    canonical,
    athletes,
    clubHint,
    boostedIds,
  );
  let best = scored[0];
  let confident = isConfidentPlayerScore(scored);

  // App-ranked entity search as a fallback when athlete search is empty/weak.
  if ((!confident || (boostedIds.size > 0 && ![...boostedIds].some((id) => byId.has(id)))) &&
    bareName.length >= 2
  ) {
    try {
      const all = await threeSixFiveScoresService.searchEntities(bareName, language);
      const extra = (all.data?.players ?? []) as PlayerCandidate[];
      if (extra.length) {
        for (const a of extra) {
          if (a?.athleteId) byId.set(a.athleteId, a);
        }
        athletes = [...byId.values()];
        scored = rankPlayerCandidates(
          bareName,
          normalized,
          canonical,
          athletes,
          clubHint,
          boostedIds,
        );
        best = scored[0];
        confident = isConfidentPlayerScore(scored);
      }
    } catch (err) {
      logger.warn('[chat-agent] searchEntities player fallback failed:', (err as Error)?.message);
    }
  }
  if (!best) return empty;

  // Alias-indexed star present → prefer them over obscure same-name fuzzy hits.
  if (boostedIds.size && best.a.athleteId && boostedIds.has(best.a.athleteId)) {
    confident = true;
  }

  // Same short name with several real hits → show the famous top-3 picker
  // unless one candidate is an overwhelming winner (or the user already
  // pinned a club via "Name (Club)").
  const strongHits = scored.filter((s) => s.score >= 0.5);
  const gap = best.score - (scored[1]?.score ?? 0);
  if (strongHits.length >= 2 && gap < 0.22 && !clubHint && !boostedIds.has(best.a.athleteId)) {
    confident = false;
  } else if (clubHint && gap >= 0.08 && best.score >= 0.55) {
    // User already picked from the choice UI — trust the club-qualified hit.
    confident = true;
  }

  const ambiguous = !confident && best.score >= PLAYER_AMBIGUOUS_SCORE;

  // Surface the most famous matches first (alias star → big club → name score).
  const suggestions = [...scored]
    .filter((s) => s.score >= 0.4)
    .sort((x, y) => {
      const aliasDiff =
        (boostedIds.has(y.a.athleteId) ? 1 : 0) - (boostedIds.has(x.a.athleteId) ? 1 : 0);
      if (aliasDiff) return aliasDiff;
      const fameDiff = playerFameBoost(y.a) - playerFameBoost(x.a);
      if (Math.abs(fameDiff) >= 0.01) return fameDiff;
      return y.score - x.score;
    })
    .slice(0, 3)
    .map((s) => toPlayerSuggestion(s.a));

  return { best: best.a, bestScore: best.score, confident, ambiguous, suggestions };
}

function rankPlayerCandidates(
  rawName: string,
  normalized: string,
  canonical: string | null,
  athletes: PlayerCandidate[],
  clubHint: string | null = null,
  boostedIds: Set<number> = new Set(),
) {
  const targetNames = Array.from(
    new Set(
      [normalizeName(normalized), normalizeName(rawName), canonical ? normalizeName(canonical) : '']
        .filter(Boolean),
    ),
  );
  const translit = containsArabicScript(rawName) ? transliterateArabicToLatin(rawName) : null;
  return athletes
    .map((a) => {
      let score = scorePlayerMatch(rawName, targetNames, { name: a.name, lastname: a.shortName });
      score = Math.max(score, scorePlayerNameSoft(rawName, a.name, a.shortName));
      score = Math.max(score, scorePlayerNameSoft(normalized, a.name, a.shortName));
      if (canonical) score = Math.max(score, scorePlayerNameSoft(canonical, a.name, a.shortName));
      if (translit) score = Math.max(score, scorePlayerNameSoft(translit, a.name, a.shortName));
      if (boostedIds.has(a.athleteId)) score += 0.45;
      score += playerFameBoost(a);
      if (clubHint && a.clubName) {
        const clubScore = scoreEntityNameMatch(clubHint, a.clubName);
        if (clubScore >= 0.55) score += 0.28 * clubScore;
      }
      return { a, score };
    })
    .sort((x, y) => y.score - x.score);
}

function isConfidentPlayerScore(scored: Array<{ score: number }>): boolean {
  const best = scored[0];
  if (!best) return false;
  const gap = best.score - (scored[1]?.score ?? 0);
  return (
    best.score >= PLAYER_CONFIDENT_SCORE ||
    (best.score >= 0.6 && (scored.length === 1 || gap >= 0.2))
  );
}

function buildSuggestionHint(
  suggestions: Array<{ name: string; club: string | null }>,
  language: MessageLanguage,
): string {
  const names = suggestions
    .map((s) => (s.club ? `${s.name} (${s.club})` : s.name))
    .join(language === 'en' ? ' or ' : ' ولا ');
  return language === 'en'
    ? `Not sure who is meant. Ask the user to confirm: did you mean ${names}? Do NOT invent a player or stats.`
    : `مش متأكد تقصد مين بالظبط. اسأل المستخدم للتأكيد: قصدك ${names}؟ وممنوع تخترع لاعب أو أرقام.`;
}

function wantsTrophyEnrichment(q: string): boolean {
  return /كاس|كأس|ألقاب|القاب|افريق|أفريق|شامبيونز|مونديال|trophy|world\s*cup|caf|ucl|champions|titles?/i.test(
    q,
  );
}

function wantsMatchContext(q: string): boolean {
  return /مبار|ماتش|لعب|جاي|القادم|لايف|مباشر|fixture|match|next\s*game/i.test(q);
}

/** Chat answers should not sit on a week-old career row from the profile cache. */
const CHAT_CAREER_MAX_AGE_MS = 6 * 60 * 60 * 1000;

const CHAT_PLAYER_LOOKUP = {
  includeInfo: true as const,
  includeCareer: true as const,
  careerMaxAgeMs: CHAT_CAREER_MAX_AGE_MS,
};

async function load365PlayerProfile(
  athleteId: number,
  query: string,
  resolvedAs: string,
  language: MessageLanguage,
  userMessage?: string,
) {
  const from365 = await footballDataCacheService.lookup365Player(resolvedAs || query, language, {
    athleteId,
    ...CHAT_PLAYER_LOOKUP,
  });
  const player = from365.data?.players?.[0];
  if (!player) return null;
  // API-Football trophy lookup is a slow extra hop — only when the user asked
  // about titles. 365 career already has club + season stats.
  const hint = `${userMessage ?? ''} ${query}`;
  const apiFb = wantsTrophyEnrichment(hint)
    ? await enrichApiFootballTrophies(player.name || resolvedAs, player.athleteId ?? athleteId)
    : null;
  return build365ProfilePayload(player, query, player.name || resolvedAs, {
    includeApiFbWc: !!apiFb,
    apiFb,
  });
}

async function toolSearchPlayer(
  args: Record<string, unknown>,
  language: MessageLanguage,
  userMessage?: string,
) {
  const rawName = String(args.player_name ?? '').trim();
  const athleteId = Number(args.athlete_id);
  if (Number.isFinite(athleteId) && athleteId > 0) {
    try {
      const profile = await load365PlayerProfile(
        athleteId,
        rawName || String(athleteId),
        rawName,
        language,
        userMessage,
      );
      if (profile) return profile;
    } catch (err) {
      logger.warn('[chat-agent] search_player by athlete_id failed:', (err as Error)?.message);
    }
  }
  if (rawName.length < 2) return { error: 'player_name required' };

  const resolution = await resolveBest365Player(rawName, language);

  if (resolution.confident && resolution.best) {
    try {
      const profile = await load365PlayerProfile(
        resolution.best.athleteId,
        rawName,
        resolution.best.name,
        language,
        userMessage,
      );
      if (profile) return profile;
    } catch (err) {
      logger.warn('[chat-agent] search_player 365 failed:', (err as Error)?.message);
    }
  }

  // Medium confidence with rivals → let the agent confirm instead of guessing.
  if (resolution.ambiguous && resolution.suggestions.length) {
    return {
      status: 'need_clarification',
      query: rawName,
      suggestions: resolution.suggestions,
      answerHint: buildSuggestionHint(resolution.suggestions, language),
    };
  }

  // Low/no 365 match → API-Football fallback (handles its own transliteration).
  const fallbackName = resolution.best?.name ?? (normalizeArabicQuery(rawName) || rawName);
  const row = await fetchPlayerStatsRow(fallbackName);
  if (!row) {
    return {
      error: 'player_not_found',
      query: rawName,
      resolvedAs: fallbackName,
      suggestions: resolution.suggestions,
      answerHint: resolution.suggestions.length
        ? buildSuggestionHint(resolution.suggestions, language)
        : language === 'en'
          ? 'Not in the live-data feed. If this is a well-known (often retired) football figure you clearly recognise, answer from established general knowledge (position, clubs, national team, famous titles) without precise numbers you are unsure of. Only if the name is genuinely unclear, ask for the full name or club. Never invent stats.'
          : 'مش موجود في قاعدة البيانات اللحظية. لو ده شخصية كروية معروفة (غالبًا معتزل) وانت عارفه كويس، جاوب من المعلومات العامة الثابتة (المركز، النوادي، المنتخب، أشهر البطولات) من غير أرقام دقيقة مش متأكد منها. اطلب الاسم الكامل أو النادي بس لو الاسم فعلًا غامض. ممنوع تخترع أرقام.',
    };
  }
  const apiFb = row.apiPlayerId ? await enrichApiFootballTrophies(fallbackName) : null;
  return {
    source: 'api-football',
    query: rawName,
    resolvedAs: fallbackName,
    apiPlayerId: row.apiPlayerId ?? null,
    summary: row.aiResponse,
    aliases: row.aliases ?? [],
    apiFootballWorldCup: apiFb
      ? { count: apiFb.fifaWorldCupCount, wins: apiFb.fifaWorldCupWins }
      : null,
  };
}

type SearchHitKind = 'player' | 'club' | 'national_team' | 'coach' | 'competition';

interface FootballSearchHit {
  type: SearchHitKind;
  id: number;
  name: string;
  club?: string | null;
  country?: string | null;
}

const SEARCH_NAME_EXACT = 780;

/** Same short name, different countries — ask instead of guessing (أهلي مصر vs أهلي جدة). */
const SHARED_CLUB_FAMILIES: Array<{
  match: RegExp;
  members: Array<{
    entityId: number;
    labelAr: string;
    labelEn: string;
    countryHint: RegExp;
    countryAr: string;
    countryEn: string;
  }>;
}> = [
  {
    match: /^(ال)?أ?اهلي$|^al[-\s]?ahl[yi]$/i,
    members: [
      {
        entityId: 8200,
        labelAr: 'الأهلي المصري',
        labelEn: 'Al Ahly (Egypt)',
        countryHint: /مصر|مصري|egypt/i,
        countryAr: 'مصر',
        countryEn: 'Egypt',
      },
      {
        entityId: 8946,
        labelAr: 'الأهلي السعودي',
        labelEn: 'Al Ahli (Saudi)',
        countryHint: /سعود|جدة|jeddah|saudi/i,
        countryAr: 'السعودية',
        countryEn: 'Saudi Arabia',
      },
    ],
  },
];

function clubLabel(club: { name: string; country?: string | null }, language: MessageLanguage): string {
  const country = String(club.country ?? '');
  if (/egypt|مصر/i.test(country)) {
    return language === 'en' ? `${club.name} (Egypt)` : `${club.name} المصري`;
  }
  if (/saudi|سعود/i.test(country)) {
    return language === 'en' ? `${club.name} (Saudi)` : `${club.name} السعودي`;
  }
  if (country) return language === 'en' ? `${club.name} (${country})` : `${club.name} (${country})`;
  return club.name;
}

function detectSharedClubFamily(query: string) {
  if (/بنك|bank/i.test(query)) return null;
  const tokens = stripSearchStopwords(normalizeSearchText(query)).split(/\s+/).filter(Boolean);
  const raw = query.trim();
  return SHARED_CLUB_FAMILIES.find(
    (f) => f.match.test(raw) || tokens.some((token) => f.match.test(token)),
  );
}

function countryHintPicksFamilyMember(
  query: string,
  family: (typeof SHARED_CLUB_FAMILIES)[number],
) {
  return family.members.find((m) => m.countryHint.test(query)) ?? null;
}

function emptySearchBuckets(): ThreeSixFiveSearchResults {
  return { clubs: [], nationalTeams: [], players: [], coaches: [], competitions: [] };
}

function compactSearchHits(data: ThreeSixFiveSearchResults, limit = 4) {
  const club = (c: ThreeSixFiveSearchCompetitor) => ({
    competitorId: c.competitorId,
    name: c.name,
    country: c.country ?? null,
    isNationalTeam: !!c.isNationalTeam,
  });
  const athlete = (a: ThreeSixFiveSearchAthlete) => ({
    athleteId: a.athleteId,
    name: a.name,
    club: a.clubName ?? null,
  });
  const competition = (c: ThreeSixFiveSearchCompetition) => ({
    competitionId: c.competitionId,
    name: c.name,
    country: c.country ?? null,
  });
  return {
    clubs: (data.clubs ?? []).slice(0, limit).map(club),
    nationalTeams: (data.nationalTeams ?? []).slice(0, limit).map(club),
    players: (data.players ?? []).slice(0, limit).map(athlete),
    coaches: (data.coaches ?? []).slice(0, limit).map(athlete),
    competitions: (data.competitions ?? []).slice(0, limit).map(competition),
  };
}

function searchHitCount(hits: ReturnType<typeof compactSearchHits>): number {
  return (
    hits.clubs.length +
    hits.nationalTeams.length +
    hits.players.length +
    hits.coaches.length +
    hits.competitions.length
  );
}

function parseEntityTypeHint(raw: unknown): SearchHitKind | 'auto' {
  const v = String(raw ?? 'auto').trim().toLowerCase().replace(/-/g, '_');
  if (v === 'player' || v === 'club' || v === 'national_team' || v === 'coach' || v === 'competition') {
    return v;
  }
  return 'auto';
}

function inferEntityTypeHint(query: string): SearchHitKind | 'auto' {
  if (/\b(دوري|كأس|كاس|بطولة|جدول|ترتيب|league|cup|standings)\b/i.test(query)) return 'competition';
  if (/\b(منتخب|national\s*team)\b/i.test(query)) return 'national_team';
  if (
    /\b(مدرب|مدير\s*فني|coach|manager)\b/i.test(query) &&
    /\b(أهلي|اهلي|زمالك|مصر|نادي|فريق|منتخب|ريال|برشلون)\b/i.test(query)
  ) {
    return 'club';
  }
  if (/\b(مدرب|مدير\s*فني|coach|manager)\b/i.test(query) && !/\b(مين|من هو|who)\b/i.test(query)) {
    return 'coach';
  }
  if (/\b(نادي|club)\b/i.test(query)) return 'club';
  return 'auto';
}

function flattenSearchHits(data: ThreeSixFiveSearchResults): FootballSearchHit[] {
  return [
    ...(data.clubs ?? []).map((c) => ({
      type: 'club' as const,
      id: c.competitorId,
      name: c.name,
      country: c.country ?? null,
    })),
    ...(data.nationalTeams ?? []).map((c) => ({
      type: 'national_team' as const,
      id: c.competitorId,
      name: c.name,
      country: c.country ?? null,
    })),
    ...(data.players ?? []).map((a) => ({
      type: 'player' as const,
      id: a.athleteId,
      name: a.name,
      club: a.clubName ?? null,
    })),
    ...(data.coaches ?? []).map((a) => ({
      type: 'coach' as const,
      id: a.athleteId,
      name: a.name,
      club: a.clubName ?? null,
    })),
    ...(data.competitions ?? []).map((c) => ({
      type: 'competition' as const,
      id: c.competitionId,
      name: c.name,
      country: c.country ?? null,
    })),
  ];
}

function firstHitOfType(data: ThreeSixFiveSearchResults, type: SearchHitKind): FootballSearchHit | null {
  return flattenSearchHits(data).find((h) => h.type === type) ?? null;
}

function pickBestSearchHit(
  query: string,
  data: ThreeSixFiveSearchResults,
  typeHint: SearchHitKind | 'auto',
): FootballSearchHit | null {
  if (typeHint !== 'auto') return firstHitOfType(data, typeHint);

  const expansion = expandSearchQueries(query);
  const all = flattenSearchHits(data);
  if (!all.length) return null;

  const boostedHits = all.filter((h) => expansion.boostedEntityIds.has(h.id));
  if (boostedHits.length === 1) return boostedHits[0];
  if (isPlayerOrientedBoost(expansion.boostedEntityIds)) {
    return firstHitOfType(data, 'player') ?? firstHitOfType(data, 'coach');
  }
  if (boostedHits[0]) return boostedHits[0];

  const populated = (['club', 'national_team', 'player', 'coach', 'competition'] as SearchHitKind[]).filter(
    (t) => firstHitOfType(data, t),
  );
  if (populated.length === 1) return firstHitOfType(data, populated[0]);

  const queryNorm = normalizeSearchText(query);
  const scored = all
    .map((hit) => ({ hit, score: scoreSearchName(queryNorm, hit.name, [hit.club, hit.country]) }))
    .sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (!top) return null;
  const runner = scored[1];
  if (
    top.score >= SEARCH_NAME_EXACT &&
    (!runner || top.score - runner.score >= 80 || top.hit.type === runner.hit.type)
  ) {
    return top.hit;
  }
  return null;
}

function buildSearchClarificationHint(
  hits: ReturnType<typeof compactSearchHits>,
  language: MessageLanguage,
): string {
  const labels: string[] = [];
  const push = (label: string, names: string[]) => {
    if (names.length) labels.push(`${label}: ${names.join(language === 'en' ? ', ' : '، ')}`);
  };
  push(language === 'en' ? 'clubs' : 'أندية', hits.clubs.map((c) => c.name));
  push(language === 'en' ? 'national teams' : 'منتخبات', hits.nationalTeams.map((c) => c.name));
  push(
    language === 'en' ? 'players' : 'لاعبين',
    hits.players.map((p) => (p.club ? `${p.name} (${p.club})` : p.name)),
  );
  push(language === 'en' ? 'coaches' : 'مدربين', hits.coaches.map((p) => p.name));
  push(language === 'en' ? 'competitions' : 'بطولات', hits.competitions.map((c) => c.name));
  const listed = labels.join(language === 'en' ? ' | ' : ' | ');
  return language === 'en'
    ? `Not sure which entity is meant. Ask the user to confirm. Options: ${listed}. Do NOT invent facts.`
    : `مش متأكد تقصد إيه بالظبط. اسأل المستخدم للتأكيد. الاختيارات: ${listed}. وممنوع تخترع بيانات.`;
}

async function hydrateFootballSearchHit(
  hit: FootballSearchHit,
  query: string,
  language: MessageLanguage,
  userMessage?: string,
): Promise<Record<string, unknown> | null> {
  const hint = `${userMessage ?? ''} ${query}`;
  if (hit.type === 'player') {
    return load365PlayerProfile(hit.id, query, hit.name, language, userMessage);
  }
  if (hit.type === 'coach') {
    const profile = await footballDataCacheService.getCached365AthleteProfile(hit.id, language);
    const coach = profile?.data;
    if (!coach) return null;
    return {
      source: '365scores_coach',
      athleteId: coach.athleteId,
      name: coach.name,
      teamName: coach.teamName ?? null,
      nationality: coach.nationality ?? null,
      age: coach.age ?? null,
      role: coach.role,
      trophies: (coach.trophies ?? []).slice(0, 8).map((t: any) => ({
        name: t?.name ?? t?.competitionName ?? null,
        season: t?.season ?? null,
      })),
      quickFacts: {
        currentClub: coach.teamName ?? null,
        coach: coach.name,
      },
      answerHint:
        language === 'en'
          ? `This is coach ${coach.name} (${coach.teamName ?? 'team unknown'}). Use only these fields.`
          : `ده المدرب ${coach.name} (${coach.teamName ?? 'الفريق مش متاح'}). استخدم الحقول دي بس.`,
    };
  }
  if (hit.type === 'club' || hit.type === 'national_team') {
    // Always pull dossier in parallel (Redis ~3h). Club name lookups need a
    // full profile (form / standing / notables), not just coach+stadium.
    const wantTrophies = wantsTrophyEnrichment(hint);
    const [infoRes, coachRes, matchesRes, dossier] = await Promise.all([
      Promise.resolve(footballDataCacheService.getCached365CompetitorInfo(hit.id, language)).catch(
        () => ({ data: null }),
      ),
      Promise.resolve(footballDataCacheService.getCached365CompetitorCoach(hit.id, language)).catch(
        () => ({ data: null }),
      ),
      Promise.resolve(footballDataCacheService.getCached365CompetitorMatches(hit.id, language)).catch(
        () => ({ data: null }),
      ),
      Promise.resolve(fetchTeamDossierContext(hit.name, { allowSearch: true })).catch(() => null),
    ]);
    const info = infoRes?.data;
    const coach = coachRes?.data;
    const matches = matchesRes?.data;
    const coachName = coach?.name ?? dossier?.coach?.name ?? null;
    const live = (matches?.live ?? []).slice(0, 2).map(compactFixture);
    const upcoming = (matches?.upcoming ?? []).slice(0, 3).map(compactFixture);
    const finished = (matches?.finished ?? []).slice(0, 5).map(compactFixture);
    const nextMatch = live[0] ?? upcoming[0] ?? null;
    const lastMatch = finished[0] ?? null;
    const form =
      Array.isArray(dossier?.form) && dossier.form.length
        ? dossier.form
        : finished.slice(0, 5).map((m: any) => ({
            result: '?',
            opponent: [m.home, m.away].filter(Boolean).join(' vs ') || '—',
            score:
              m.score?.home != null && m.score?.away != null
                ? `${m.score.home}-${m.score.away}`
                : '—',
          }));

    let cafCount: number | null = null;
    if (dossier?.apiTeamId) {
      try {
        const trophies = (await footballDataCacheService.getTeamTrophies(dossier.apiTeamId)) ?? [];
        const cafWins = trophies.filter(
          (t: { league?: string; place?: string }) =>
            /caf\s*champions|أبطال\s*أفريقيا|ابطال\s*افريقيا|african\s*champions/i.test(
              String(t.league ?? ''),
            ) && /winner|بطل|champion/i.test(String(t.place ?? '')),
        );
        if (cafWins.length) cafCount = cafWins.length;
      } catch {
        cafCount = null;
      }
      const CURATED_CAF_CL: Record<number, number> = { 1015: 12, 1016: 5 };
      if (cafCount == null && CURATED_CAF_CL[dossier.apiTeamId] != null) {
        cafCount = CURATED_CAF_CL[dossier.apiTeamId];
      }
    }

    const competitions = (info?.competitions ?? []).slice(0, 6).map((c: { id: number; name: string }) => ({
      id: c.id,
      name: c.name,
    }));
    const leaguePosition = dossier?.leaguePosition ?? null;
    const notablePlayers = Array.isArray(dossier?.notablePlayers)
      ? dossier.notablePlayers.slice(0, 8)
      : [];

    return {
      source: '365scores_team',
      competitorId: hit.id,
      teamId: dossier?.apiTeamId ?? null,
      teamName: info?.name ?? hit.name,
      country: info?.country ?? hit.country ?? null,
      isNationalTeam: hit.type === 'national_team' || !!info?.isNationalTeam,
      founded: info?.founded ?? null,
      stadium: info?.stadium ?? null,
      competitions,
      coach: coachName,
      coachNationality: coach?.nationality ?? dossier?.coach?.nationality ?? null,
      cafChampionsLeagueWins: cafCount,
      form,
      leaguePosition,
      notablePlayers,
      recentMatches: {
        live,
        upcoming,
        finished,
      },
      dossierSummary: dossier?.block ?? null,
      quickFacts: {
        ...(coachName ? { coach: coachName } : {}),
        ...(cafCount != null ? { cafChampionsLeagueWins: cafCount } : {}),
        ...(info?.stadium ? { stadium: info.stadium } : {}),
        ...(info?.founded ? { founded: info.founded } : {}),
        ...(nextMatch ? { nextMatch } : {}),
        ...(lastMatch ? { lastMatch } : {}),
        ...(leaguePosition ? { leaguePosition } : {}),
      },
      answerHint: [
        'Write a clear club profile from these fields: coach, country, stadium, founded, competitions, leaguePosition, form, notablePlayers, cafChampionsLeagueWins, next/last match.',
        coachName
          ? `The current head coach is exactly "${coachName}" — do not name a former coach.`
          : 'Head coach unavailable — do not invent a name.',
        cafCount != null
          ? `African Champions League titles = exactly ${cafCount}.`
          : wantTrophies
            ? 'CAF title count unavailable from this payload — do not invent a number.'
            : 'CAF titles optional unless asked.',
        'Do not invent standings, scores, or players missing from this payload.',
      ].join(' '),
    };
  }

  const standings = await Promise.resolve(
    footballDataCacheService.getStandingsParsedFrom365(hit.id, language),
  ).catch(() => ({ flat: [] as any[] }));
  const top = (standings.flat ?? []).slice(0, 10).map((row: any, i: number) => ({
    rank: row.rank ?? i + 1,
    team: row.team?.name ?? null,
    played: row.all?.played ?? null,
    points: row.points ?? null,
    gd: row.goalsDiff ?? null,
  }));
  return {
    source: '365scores_competition',
    competitionId: hit.id,
    league: hit.name,
    country: hit.country ?? null,
    standings: top,
    answerHint:
      language === 'en'
        ? 'Use only these standings/competition fields. Do not invent a table.'
        : 'استخدم جدول الترتيب ده بس. ممنوع تخترع ترتيب.',
  };
}

async function toolSearchFootball(
  args: Record<string, unknown>,
  language: MessageLanguage,
  userMessage?: string,
) {
  const query = String(args.query ?? args.q ?? args.name ?? '').trim();
  if (query.length < 2) return { error: 'query required' };

  const requested = parseEntityTypeHint(args.entity_type);
  const typeHint = requested === 'auto' ? inferEntityTypeHint(query) : requested;
  const family = detectSharedClubFamily(query);
  const hinted = family ? countryHintPicksFamilyMember(`${userMessage ?? ''} ${query}`, family) : null;

  if (family && !hinted) {
    const suggestions = familyClubSuggestions(family, language);
    return {
      status: 'need_clarification',
      reason: 'same_name_clubs',
      query,
      suggestions,
      hits: emptySearchBuckets(),
      answerHint:
        language === 'en'
          ? `Ask which club: ${suggestions.map((s) => s.label).join(' or ')}. Do not pick one.`
          : `اسأل المستخدم: قصدك ${suggestions.map((s) => s.label).join(' ولا ')}؟ وممنوع تختار نيابة عنه.`,
    };
  }

  if (hinted) {
    const forced: FootballSearchHit = {
      type: 'club',
      id: hinted.entityId,
      name: language === 'en' ? hinted.labelEn : hinted.labelAr,
      country: null,
    };
    let details: Record<string, unknown> | null = null;
    try {
      details = await hydrateFootballSearchHit(forced, query, language, userMessage);
    } catch (err) {
      logger.warn('[chat-agent] search_football family hydrate failed:', (err as Error)?.message);
    }
    return {
      status: 'ok',
      query,
      best: forced,
      hits: compactSearchHits(emptySearchBuckets()),
      ...(details ?? {}),
      answerHint:
        language === 'en'
          ? 'Write a clear club profile from these fields only (coach, stadium, competitions, form, standing, notables, CAF if present). Tell the user they can open the full club page below. Do not mention a player photo.'
          : 'اكتب بروفايل نادي واضح من الحقول دي بس (مدرب، ملعب، بطولات، فورم، ترتيب، نجوم، ألقاب أفريقيا لو موجودة)، وقول إنه يقدر يفتح صفحة النادي كاملة من الزر تحت. ممنوع تذكر صورة لاعب.',
    };
  }

  let data: ThreeSixFiveSearchResults = emptySearchBuckets();
  try {
    const search = await threeSixFiveScoresService.searchEntities(query, language);
    data = search.data ?? emptySearchBuckets();
  } catch (err) {
    logger.warn('[chat-agent] search_football failed:', (err as Error)?.message);
    return { error: 'search_failed', query };
  }

  const hits = compactSearchHits(data);

  if (!searchHitCount(hits)) {
    return {
      error: 'not_found',
      query,
      hits,
      answerHint:
        language === 'en'
          ? 'Not in the live-data feed. If this is a well-known (often retired) football figure you clearly recognise, answer from established general knowledge (position, clubs, national team, famous titles) without precise numbers you are unsure of. Only if the name is genuinely unclear, ask for the full name or club. Never invent stats.'
          : 'مش موجود في قاعدة البيانات اللحظية. لو ده شخصية كروية معروفة (غالبًا معتزل) وانت عارفه كويس، جاوب من المعلومات العامة الثابتة (المركز، النوادي، المنتخب، أشهر البطولات) من غير أرقام دقيقة مش متأكد منها. اطلب الاسم الكامل أو النادي بس لو الاسم فعلًا غامض. ممنوع تخترع أرقام.',
    };
  }

  const best = pickBestSearchHit(query, data, typeHint);
  if (!best) {
    return {
      status: 'need_clarification',
      query,
      hits,
      answerHint: buildSearchClarificationHint(hits, language),
    };
  }

  let details: Record<string, unknown> | null = null;
  try {
    details = await hydrateFootballSearchHit(best, query, language, userMessage);
  } catch (err) {
    logger.warn('[chat-agent] search_football hydrate failed:', (err as Error)?.message);
  }

  return {
    status: 'ok',
    query,
    best,
    hits,
    ...(details ?? {}),
    next:
      details == null
        ? best.type === 'player'
          ? { tool: 'search_player', athlete_id: best.id, player_name: best.name }
          : best.type === 'club' || best.type === 'national_team'
            ? { tool: 'get_team_info', team_name: best.name }
            : best.type === 'competition'
              ? { tool: 'get_standings', league: best.name }
              : null
        : null,
    answerHint:
      (details as { answerHint?: string } | null)?.answerHint ??
      (language === 'en'
        ? 'Answer from best + details only. Do not invent stats.'
        : 'جاوب من best و details بس. ممنوع تخترع أرقام.'),
  };
}

/** Filter a day's fixtures down to a league (id first, then name/country tokens). */
function filterFixturesByLeague(
  fixtures: any[],
  league: { id: number; label: string } | null,
  leagueText: string,
): any[] {
  if (league) {
    const byId = fixtures.filter((f: any) => f?.league?.id === league.id);
    if (byId.length) return byId;
    return fixtures.filter((f: any) => {
      const name = String(f?.league?.name ?? '').toLowerCase();
      const country = String(f?.league?.country ?? '').toLowerCase();
      const blob = `${name} ${country}`;
      // Prefer country/label tokens — never match a generic first word like "Division".
      if (league.id === 344) return /bolivia|boliv|بوليفي/i.test(blob);
      if (league.id === 12) return /caf|africa|أفريق|افريق/i.test(blob);
      const tokens = league.label
        .toLowerCase()
        .split(/[\s\-–,]+/)
        .filter((t) => t.length >= 4 && !/^(division|league|profesional|professional)$/i.test(t));
      return tokens.some((t) => blob.includes(t));
    });
  }
  if (leagueText) {
    const needle = leagueText.toLowerCase();
    return fixtures.filter((f: any) => {
      const name = String(f?.league?.name ?? '').toLowerCase();
      const country = String(f?.league?.country ?? '').toLowerCase();
      return (
        name.includes(needle) ||
        country.includes(needle) ||
        (/بوليفي|bolivia/i.test(leagueText) && /bolivia|boliv/i.test(`${name} ${country}`)) ||
        (/افريق|أفريق|africa|caf/i.test(leagueText) && /caf|africa|أفريق/i.test(`${name} ${country}`))
      );
    });
  }
  return fixtures;
}

/** Bucket fixtures (importance-ranked) into live / finished / upcoming, capped. */
function groupFixturesByStatus(fixtures: any[], perBucket = 15) {
  const ranked = [...fixtures]
    .map((f) => ({ f, score: scoreFixtureImportance(f) }))
    .sort((a, b) => b.score - a.score);

  const live: any[] = [];
  const finished: any[] = [];
  const upcoming: any[] = [];
  for (const { f } of ranked) {
    const cf = compactFixture(f);
    const st = String(cf.status ?? '');
    if (LIVE_STATUSES.has(st)) {
      if (live.length < perBucket) live.push(cf);
    } else if (FINISHED_STATUSES.has(st)) {
      if (finished.length < perBucket) finished.push(cf);
    } else if (upcoming.length < perBucket) {
      upcoming.push(cf);
    }
  }
  // Show today's upcoming in kickoff order (nicer "later today" list).
  upcoming.sort((a, b) => String(a.kickoff ?? '').localeCompare(String(b.kickoff ?? '')));
  return { live, finished, upcoming };
}

function buildMatchesAnswerHint(grouped: {
  live: any[];
  finished: any[];
  upcoming: any[];
}): string {
  return (
    `Render a friendly reply: first any LIVE matches (bold minute + score), then FINISHED (final score), ` +
    `then UPCOMING (kickoff time). Use a compact Markdown table when there are 3+ rows. ` +
    `live=${grouped.live.length}, finished=${grouped.finished.length}, upcoming=${grouped.upcoming.length}. ` +
    `Use ONLY these fixtures/scores/minutes — never invent a match, score, or time.`
  );
}

function addDaysToDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Most important fixtures over the next few days (ranked, optionally league-filtered). */
async function toolUpcomingMatches(
  league: { id: number; label: string } | null,
  leagueText: string,
) {
  const today = localDateKey();
  const HORIZON_DAYS = league ? 10 : 4;
  const collected: any[] = [];
  for (let i = 0; i <= HORIZON_DAYS; i += 1) {
    const dateKey = addDaysToDateKey(today, i);
    let dayFixtures: any[] = [];
    try {
      dayFixtures = await footballDataCacheService.getMatchesByDate(dateKey);
    } catch (err) {
      logger.warn('[chat-agent] upcoming getMatchesByDate failed:', (err as Error)?.message);
      continue;
    }
    const pool = filterFixturesByLeague(dayFixtures, league, leagueText);
    for (const f of pool) {
      const st = String(f?.fixture?.status?.short ?? '');
      // Only genuinely upcoming (not yet started / not finished).
      if (LIVE_STATUSES.has(st) || FINISHED_STATUSES.has(st)) continue;
      collected.push(f);
    }
    if (!league && collected.length >= 40) break;
  }

  const top = collected
    .map((f) => ({ f, score: scoreFixtureImportance(f) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(a.f?.fixture?.date ?? '').localeCompare(String(b.f?.fixture?.date ?? ''));
    })
    .slice(0, league ? 15 : 12)
    .map((r) => compactFixture(r.f));

  return {
    when: 'upcoming' as const,
    from: today,
    horizonDays: HORIZON_DAYS,
    leagueFilter: league ? { id: league.id, label: league.label, query: leagueText } : null,
    count: top.length,
    matches: top,
    upcoming: top,
    answerHint:
      `These are the most important UPCOMING fixtures (next ${HORIZON_DAYS} days), ranked by importance then kickoff. ` +
      `Lead with the biggest one, list the rest as short bullets or a compact table with kickoff times. ` +
      `Use ONLY these fixtures/times — never invent a match or date.`,
    note: top.length
      ? undefined
      : league
        ? `No upcoming fixtures found for ${league.label} in the next ${HORIZON_DAYS} days.`
        : 'No upcoming fixtures found.',
  };
}

async function toolTodayMatches(args: Record<string, unknown> = {}) {
  const leagueText = String(args.league ?? '').trim();
  const league = leagueText ? detectLeague(leagueText) : null;
  const when = String(args.when ?? 'today').toLowerCase() === 'upcoming' ? 'upcoming' : 'today';

  if (when === 'upcoming') {
    return toolUpcomingMatches(league, leagueText);
  }

  const date = localDateKey();
  const fixtures = await footballDataCacheService.getMatchesByDate(date);
  if (!fixtures.length) {
    return { date, when, matches: [], live: [], finished: [], upcoming: [], note: 'No fixtures scheduled today' };
  }

  const pool = filterFixturesByLeague(fixtures, league, leagueText);
  const grouped = groupFixturesByStatus(pool, league ? 20 : 12);
  const matches = [...grouped.live, ...grouped.upcoming, ...grouped.finished];

  return {
    date,
    when,
    leagueFilter: league ? { id: league.id, label: league.label, query: leagueText } : null,
    totalToday: fixtures.length,
    matchedInLeague: league ? pool.length : undefined,
    live: grouped.live,
    finished: grouped.finished,
    upcoming: grouped.upcoming,
    matches,
    answerHint: buildMatchesAnswerHint(grouped),
    note: league
      ? pool.length
        ? `Showing ${matches.length} of ${pool.length} matches in ${league.label} today (live ${grouped.live.length} / finished ${grouped.finished.length} / upcoming ${grouped.upcoming.length}).`
        : `No matches found for ${league.label} today.`
      : fixtures.length > matches.length
        ? `Showing top ${matches.length} of ${fixtures.length}. User can open Matches tab for the rest.`
        : undefined,
  };
}

async function toolLiveMatches(language: MessageLanguage) {
  const { fixtures } = await resolveLiveFixturesForClient(language);
  let list = fixtures;
  if (!list.length && footballService.isConfigured()) {
    list = await footballService.getLiveFixtures();
  }
  return {
    count: list.length,
    matches: list.slice(0, 15).map(compactFixture),
    note: list.length === 0 ? 'No live matches right now' : undefined,
  };
}

function teamNamesMatch(a: string, b: string): boolean {
  return teamNamesLooselyMatch(a, b);
}

async function toolResolveMatch(args: Record<string, unknown>) {
  const teamName = String(args.team_name ?? '').trim();
  const homeTeam = String(args.home_team ?? '').trim();
  const awayTeam = String(args.away_team ?? '').trim();
  const query = teamName || homeTeam || awayTeam;
  if (!query) return { error: 'team_name or home/away required' };

  let resolved = await resolveTeamId(query, { allowSearch: true });
  if (!resolved) {
    try {
      const search = await threeSixFiveScoresService.searchEntities(query, 'en');
      const resolvedName =
        search.data?.clubs?.[0]?.name ?? search.data?.nationalTeams?.[0]?.name ?? null;
      if (resolvedName) resolved = await resolveTeamId(resolvedName, { allowSearch: true });
    } catch (err) {
      logger.warn('[chat-agent] resolve_match search fallback failed:', (err as Error)?.message);
    }
  }
  if (!resolved) return { error: 'team_not_found', query };

  const pack = await footballDataCacheService.getTeamMatches(resolved.apiTeamId, 8);
  const candidates = [
    ...pack.live.map((f) => ({ f, rank: 3 })),
    ...pack.upcoming.map((f) => ({ f, rank: 2 })),
    ...pack.finished.map((f) => ({ f, rank: 1 })),
  ];

  let best = candidates[0]?.f ?? null;
  if (homeTeam && awayTeam) {
    const both = candidates.find(({ f }) => {
      const h = f?.teams?.home?.name ?? '';
      const a = f?.teams?.away?.name ?? '';
      return (
        (teamNamesMatch(h, homeTeam) && teamNamesMatch(a, awayTeam)) ||
        (teamNamesMatch(h, awayTeam) && teamNamesMatch(a, homeTeam))
      );
    });
    if (both) best = both.f;
  }

  if (!best) {
    const today = await footballDataCacheService.getMatchesByDate(localDateKey());
    const hit = today.find((f) => {
      const h = f?.teams?.home?.name ?? '';
      const a = f?.teams?.away?.name ?? '';
      return (
        teamNamesMatch(h, resolved.englishName) ||
        teamNamesMatch(a, resolved.englishName) ||
        teamNamesMatch(h, query) ||
        teamNamesMatch(a, query)
      );
    });
    best = hit ?? null;
  }

  if (!best) return { error: 'match_not_found', team: resolved.englishName, teamId: resolved.apiTeamId };
  return {
    team: resolved.englishName,
    teamId: resolved.apiTeamId,
    match: compactFixture(best),
  };
}

async function toolMatchDetails(args: Record<string, unknown>, language: MessageLanguage) {
  const fixtureId = Number(args.fixture_id);
  if (!Number.isFinite(fixtureId)) return { error: 'fixture_id required' };
  const bundle = await footballDataCacheService.getFixtureDetailsBundle(fixtureId, {
    language,
    forceRefresh: true,
  });
  if (!bundle.fixture) return { error: 'fixture_not_found', fixtureId };
  return {
    match: compactFixture(bundle.fixture),
    events: compactEvents(bundle.events),
    lineups: compactLineups(bundle.lineups),
    lineupsAvailable: bundle.lineupsAvailable ?? false,
    stats: (bundle.statistics ?? []).slice(0, 2).map((s: any) => ({
      team: s?.team?.name,
      statistics: (s?.statistics ?? []).slice(0, 12),
    })),
  };
}

async function toolMatchLineup(args: Record<string, unknown>, language: MessageLanguage) {
  const fixtureId = Number(args.fixture_id);
  if (!Number.isFinite(fixtureId)) return { error: 'fixture_id required' };
  const lineups = await footballDataCacheService.getMatchLineups(fixtureId, { language });
  if (!lineups?.length) return { error: 'lineups_unavailable', fixtureId };
  return { fixtureId, lineups: compactLineups(lineups) };
}

function compactStandingRows(flat: any[] | undefined) {
  return (flat ?? []).slice(0, 10).map((row: any, i: number) => ({
    rank: row.rank ?? i + 1,
    team: row.team?.name ?? null,
    played: row.all?.played ?? null,
    points: row.points ?? null,
    gd: row.goalsDiff ?? null,
  }));
}

async function toolStandings(args: Record<string, unknown>, language: MessageLanguage) {
  const leagueText = String(args.league ?? '').trim();
  if (!leagueText) return { error: 'league required' };
  const league = detectLeague(leagueText);
  const season = Number(args.season) || resolveFootballSeason();
  if (league) {
    const { flat } = await footballDataCacheService.getStandingsParsed(league.id, season);
    return { league: league.label, season, standings: compactStandingRows(flat) };
  }

  try {
    const search = await threeSixFiveScoresService.searchEntities(leagueText, language);
    const hit = firstHitOfType(search.data ?? emptySearchBuckets(), 'competition');
    if (hit) {
      const parsed = await footballDataCacheService.getStandingsParsedFrom365(hit.id, language);
      const standings = compactStandingRows(parsed?.flat);
      if (standings.length) {
        return {
          league: hit.name,
          competitionId: hit.id,
          source: '365search',
          season,
          standings,
        };
      }
    }
  } catch (err) {
    logger.warn('[chat-agent] standings search fallback failed:', (err as Error)?.message);
  }
  return { error: 'league_not_recognized', league: leagueText };
}

async function toolTopScorers(args: Record<string, unknown>) {
  const leagueText = String(args.league ?? '').trim();
  if (!leagueText) return { error: 'league required' };
  const league = detectLeague(leagueText);
  if (!league) return { error: 'league_not_recognized', league: leagueText };
  const season = Number(args.season) || resolveFootballSeason();
  const scorers = await footballDataCacheService.getTopScorers(league.id, season);
  return {
    league: league.label,
    season,
    topScorers: (scorers ?? []).slice(0, 10).map((p: any, i: number) => {
      const st = p.statistics?.[0] ?? {};
      return {
        rank: i + 1,
        player: p.player?.name ?? null,
        team: st.team?.name ?? null,
        goals: st.goals?.total ?? 0,
        assists: st.goals?.assists ?? 0,
      };
    }),
  };
}

async function toolTeamInfo(
  args: Record<string, unknown>,
  language: MessageLanguage,
  userMessage?: string,
) {
  const teamName = String(args.team_name ?? '').trim();
  if (!teamName) return { error: 'team_name required' };
  const dossier = await fetchTeamDossierContext(teamName, { allowSearch: true });
  if (!dossier) {
    try {
      const search = await threeSixFiveScoresService.searchEntities(teamName, language);
      const data = search.data ?? emptySearchBuckets();
      const hint = inferEntityTypeHint(teamName);
      const hit =
        pickBestSearchHit(teamName, data, hint === 'national_team' ? 'national_team' : 'club') ??
        firstHitOfType(data, 'club') ??
        firstHitOfType(data, 'national_team');
      if (hit) {
        const hydrated = await hydrateFootballSearchHit(hit, teamName, language, userMessage);
        if (hydrated) return { status: 'ok', best: hit, ...hydrated };
      }
    } catch (err) {
      logger.warn('[chat-agent] get_team_info search fallback failed:', (err as Error)?.message);
    }
    return { error: 'team_not_found', teamName };
  }

  let trophies: Array<{ league?: string; country?: string; season?: string; place?: string }> = [];
  let cafChampionsWins: typeof trophies = [];
  try {
    trophies = (await footballDataCacheService.getTeamTrophies(dossier.apiTeamId)) ?? [];
    cafChampionsWins = trophies.filter(
      (t) =>
        /caf\s*champions|أبطال\s*أفريقيا|ابطال\s*افريقيا|african\s*champions/i.test(
          String(t.league ?? ''),
        ) && /winner|بطل|champion/i.test(String(t.place ?? '')),
    );
  } catch (err) {
    logger.warn('[chat-agent] team trophies failed:', (err as Error)?.message);
  }

  // Curated fallback when API-Football trophies are unavailable (e.g. suspended).
  const CURATED_CAF_CL: Record<number, { wins: number; note: string }> = {
    1015: {
      wins: 12,
      note: 'Al Ahly record CAF Champions League titles (through 2024). 2025 Pyramids, 2026 Sundowns.',
    },
    1016: {
      wins: 5,
      note: 'Zamalek CAF Champions League titles (through 2002).',
    },
  };
  const curated = CURATED_CAF_CL[dossier.apiTeamId];
  const cafCount = cafChampionsWins.length > 0 ? cafChampionsWins.length : curated?.wins ?? null;

  const coachName = dossier.coach?.name ?? null;
  const form = Array.isArray(dossier.form) ? dossier.form : [];
  const leaguePosition = dossier.leaguePosition ?? null;
  const notablePlayers = Array.isArray(dossier.notablePlayers)
    ? dossier.notablePlayers.slice(0, 8)
    : [];

  return {
    teamId: dossier.apiTeamId,
    teamName: teamName,
    source: dossier.source,
    summary: dossier.block,
    coach: coachName,
    coachNationality: dossier.coach?.nationality ?? null,
    form,
    leaguePosition,
    notablePlayers,
    cafChampionsLeagueWins: cafCount,
    cafChampionsLeagueSeasons: cafChampionsWins.map((t) => t.season).filter(Boolean).slice(0, 20),
    cafSource: cafChampionsWins.length > 0 ? 'api-football' : curated ? 'curated' : null,
    quickFacts: {
      ...(cafCount != null ? { cafChampionsLeagueWins: cafCount } : {}),
      ...(coachName ? { coach: coachName } : {}),
      ...(leaguePosition ? { leaguePosition } : {}),
    },
    answerHint: [
      'Write a clear club profile covering coach, league position, recent form, notable players, and CAF titles when present.',
      coachName
        ? `The current head coach is exactly "${coachName}" — use this name; do not name a former or remembered coach.`
        : 'Head coach unavailable — say it is unavailable; do not invent a name.',
      cafCount != null
        ? `African Champions League titles = exactly ${cafCount}. Do not invent another number.`
        : 'CAF title count unavailable — do not invent a number.',
    ].join(' '),
    note:
      cafCount != null
        ? `For African Champions League titles use cafChampionsLeagueWins=${cafCount} (${cafChampionsWins.length > 0 ? 'API winners' : curated?.note}).`
        : 'CAF title count unavailable — do not invent a number.',
  };
}

function familyClubSuggestions(
  family: (typeof SHARED_CLUB_FAMILIES)[number],
  language: MessageLanguage,
) {
  return family.members.map((m) => ({
    competitorId: m.entityId,
    name: language === 'en' ? m.labelEn : m.labelAr,
    country: language === 'en' ? m.countryEn : m.countryAr,
    label: language === 'en' ? m.labelEn : m.labelAr,
    logo: `https://imagecache.365scores.com/image/upload/f_png,w_80,h_80,c_limit,q_auto:eco,dpr_2/v1/Competitors/${m.entityId}`,
  }));
}

async function resolveCompetitorForTool(
  args: Record<string, unknown>,
  language: MessageLanguage,
): Promise<
  | { error: string; teamName?: string }
  | {
      status: 'need_clarification';
      query: string;
      suggestions: ReturnType<typeof familyClubSuggestions>;
      answerHint: string;
    }
  | { competitorId: number; teamName: string; info: any }
> {
  const competitorIdArg = Number(args.competitor_id);
  const teamName = String(args.team_name ?? args.query ?? '').trim();
  if (Number.isFinite(competitorIdArg) && competitorIdArg > 0) {
    const infoRes = await Promise.resolve(
      footballDataCacheService.getCached365CompetitorInfo(competitorIdArg, language),
    ).catch(() => ({ data: null }));
    return {
      competitorId: competitorIdArg,
      teamName: infoRes?.data?.name ?? teamName,
      info: infoRes?.data ?? null,
    };
  }
  if (teamName.length < 2) return { error: 'team_name or competitor_id required' };

  const family = detectSharedClubFamily(teamName);
  const hinted = family ? countryHintPicksFamilyMember(teamName, family) : null;
  if (family && !hinted) {
    const suggestions = familyClubSuggestions(family, language);
    return {
      status: 'need_clarification',
      query: teamName,
      suggestions,
      answerHint:
        language === 'en'
          ? `Ask which club: ${suggestions.map((s) => s.label).join(' or ')}.`
          : `اسأل المستخدم: قصدك ${suggestions.map((s) => s.label).join(' ولا ')}؟`,
    };
  }

  let competitorId = hinted?.entityId ?? 0;
  let resolvedName = hinted ? (language === 'en' ? hinted.labelEn : hinted.labelAr) : teamName;
  if (!competitorId) {
    try {
      const search = await threeSixFiveScoresService.searchEntities(teamName, language);
      const data = search.data ?? emptySearchBuckets();
      const hit =
        pickBestSearchHit(teamName, data, 'club') ??
        firstHitOfType(data, 'club') ??
        firstHitOfType(data, 'national_team');
      if (!hit) return { error: 'team_not_found', teamName };
      competitorId = hit.id;
      resolvedName = hit.name;
    } catch (err) {
      logger.warn('[chat-agent] resolveCompetitor search failed:', (err as Error)?.message);
      return { error: 'team_not_found', teamName };
    }
  }

  const infoRes = await Promise.resolve(
    footballDataCacheService.getCached365CompetitorInfo(competitorId, language),
  ).catch(() => ({ data: null }));
  return {
    competitorId,
    teamName: infoRes?.data?.name ?? resolvedName,
    info: infoRes?.data ?? null,
  };
}

function compactSquadPlayer(p: {
  athleteId: number;
  name: string;
  position: string | null;
  jerseyNumber: number | null;
  age?: number | null;
}) {
  return {
    athleteId: p.athleteId,
    name: p.name,
    position: p.position,
    jersey: p.jerseyNumber,
    age: p.age ?? null,
  };
}

async function toolTeamSquad(args: Record<string, unknown>, language: MessageLanguage) {
  const resolved = await resolveCompetitorForTool(args, language);
  if ('error' in resolved) return resolved;
  if ('status' in resolved) return resolved;

  const squadRes = await Promise.resolve(
    footballDataCacheService.getCached365CompetitorSquad(resolved.competitorId, language),
  ).catch(() => ({ data: null }));
  const squad = squadRes?.data;
  if (!squad?.players?.length) {
    return { error: 'squad_unavailable', ...resolved };
  }

  const take = (group: 'goalkeeper' | 'defender' | 'midfielder' | 'forward') =>
    (squad.groups?.[group] ?? []).slice(0, 8).map(compactSquadPlayer);

  return {
    source: '365scores_squad',
    competitorId: resolved.competitorId,
    teamName: resolved.teamName,
    playerCount: squad.players.length,
    goalkeepers: take('goalkeeper'),
    defenders: take('defender'),
    midfielders: take('midfielder'),
    forwards: take('forward'),
    answerHint:
      language === 'en'
        ? `List only these squad players for ${resolved.teamName}. Do not invent names.`
        : `اعرض لاعبين ${resolved.teamName} دول بس. ممنوع تخترع أسماء.`,
  };
}

async function toolTeamScorers(args: Record<string, unknown>, language: MessageLanguage) {
  const resolved = await resolveCompetitorForTool(args, language);
  if ('error' in resolved) return resolved;
  if ('status' in resolved) return resolved;

  const competitionId =
    resolved.info?.mainCompetitionId ?? resolved.info?.competitions?.[0]?.id ?? null;
  if (!competitionId) {
    return { error: 'competition_unavailable', ...resolved };
  }

  const statsRes = await Promise.resolve(
    footballDataCacheService.getCached365CompetitorStats(
      resolved.competitorId,
      competitionId,
      language,
    ),
  ).catch(() => ({ data: null }));
  const boards = statsRes?.data?.leaderboards ?? [];
  const pickBoard = (re: RegExp) =>
    boards.find((b: { name?: string }) => re.test(String(b.name ?? ''))) ?? null;

  const goalsBoard = pickBoard(/goal|هداف|أهداف|اهداف|scor/i);
  const assistsBoard = pickBoard(/assist|صناع|تمرير/i);

  const mapRows = (board: { rows?: Array<any> } | null) =>
    (board?.rows ?? [])
      .filter((r) => !r.leftClub)
      .slice(0, 8)
      .map((r: any) => ({
        rank: r.rank,
        athleteId: r.athleteId,
        name: r.name,
        value: r.value,
        position: r.positionName ?? null,
      }));

  const topScorers = mapRows(goalsBoard);
  if (!topScorers.length) {
    return { error: 'scorers_unavailable', competitorId: resolved.competitorId, teamName: resolved.teamName };
  }

  return {
    source: '365scores_team_stats',
    competitorId: resolved.competitorId,
    teamName: resolved.teamName,
    competitionId,
    competitionName: resolved.info?.competitions?.find((c: any) => c.id === competitionId)?.name ?? null,
    topScorers,
    topAssists: mapRows(assistsBoard),
    answerHint:
      language === 'en'
        ? `The top scorer is exactly row 1 of topScorers. Use only these values.`
        : `هدّاف الفريق هو أول صف في topScorers. استخدم الأرقام دي بس.`,
  };
}

function compactMatchDetailEvents(events: any[]) {
  const mapped = (events ?? []).map((e) => ({
    minute: e?.time?.elapsed ?? null,
    type: e?.type ?? null,
    detail: e?.detail ?? null,
    team: e?.team?.name ?? null,
    player: e?.player?.name ?? null,
    assist: e?.assist?.name ?? null,
  }));
  const isGoal = (e: { type?: string | null; detail?: string | null }) => {
    const t = String(e.type ?? '');
    const d = String(e.detail ?? '');
    if (/missed/i.test(d)) return false;
    return /goal/i.test(t) || /goal/i.test(d);
  };
  const goals = mapped.filter(isGoal);
  const rest = mapped.filter((e) => !isGoal(e)).slice(-8);
  return [...goals.slice(0, 12), ...rest].slice(0, 18);
}

function pickTeamFixture(
  pack: { live?: any[]; upcoming?: any[]; finished?: any[] } | null,
  when: 'last_finished' | 'live' | 'next',
  opponent?: string,
) {
  const pool =
    when === 'live'
      ? pack?.live ?? []
      : when === 'next'
        ? pack?.upcoming ?? []
        : pack?.finished ?? [];
  if (!pool.length) return null;
  if (opponent) {
    const hit = pool.find((f) => {
      const h = f?.teams?.home?.name ?? '';
      const a = f?.teams?.away?.name ?? '';
      return teamNamesMatch(h, opponent) || teamNamesMatch(a, opponent);
    });
    if (hit) return hit;
  }
  return pool[0] ?? null;
}

async function toolTeamMatch(args: Record<string, unknown>, language: MessageLanguage) {
  const resolved = await resolveCompetitorForTool(args, language);
  if ('error' in resolved) return resolved;
  if ('status' in resolved) return resolved;

  const whenRaw = String(args.when ?? 'last_finished').toLowerCase();
  const when: 'last_finished' | 'live' | 'next' =
    whenRaw === 'live' || whenRaw === 'next' ? whenRaw : 'last_finished';
  const opponent = String(args.opponent ?? '').trim();

  const matchesRes = await Promise.resolve(
    footballDataCacheService.getCached365CompetitorMatches(resolved.competitorId, language),
  ).catch(() => ({ data: null }));
  const picked = pickTeamFixture(matchesRes?.data ?? null, when, opponent || undefined);
  if (!picked) {
    return {
      error: 'match_not_found',
      competitorId: resolved.competitorId,
      teamName: resolved.teamName,
      when,
    };
  }

  const match = compactFixture(picked);
  const fixtureId = Number(match.fixtureId);
  let details: Record<string, unknown> = {};
  if (Number.isFinite(fixtureId) && fixtureId > 0) {
    try {
      const bundle = await footballDataCacheService.getFixtureDetailsBundle(fixtureId, {
        language,
        forceRefresh: when === 'live',
      });
      if (bundle?.fixture) {
        details = {
          match: compactFixture(bundle.fixture),
          events: compactMatchDetailEvents(bundle.events),
          lineups: compactLineups(bundle.lineups),
          lineupsAvailable: bundle.lineupsAvailable ?? false,
          stats: (bundle.statistics ?? []).slice(0, 2).map((s: any) => ({
            team: s?.team?.name,
            statistics: (s?.statistics ?? []).slice(0, 8),
          })),
        };
      }
    } catch (err) {
      logger.warn('[chat-agent] get_team_match details failed:', (err as Error)?.message);
    }
  }

  return {
    source: '365scores_team_match',
    competitorId: resolved.competitorId,
    teamName: resolved.teamName,
    when,
    match: (details.match as ReturnType<typeof compactFixture> | undefined) ?? match,
    events: details.events ?? [],
    lineups: details.lineups ?? [],
    lineupsAvailable: details.lineupsAvailable ?? false,
    stats: details.stats ?? [],
    answerHint:
      language === 'en'
        ? `Report ONLY this match score/events/lineups. Do not invent goals or a different fixture.`
        : `جاوب عن هذه المباراة فقط: النتيجة والأحداث والتشكيل. ممنوع تخترع أهداف أو ماتش تاني.`,
  };
}

async function toolPlayerCareer(args: Record<string, unknown>, language: MessageLanguage) {
  const rawName = String(args.player_name ?? '').trim();
  const athleteIdArg = Number(args.athlete_id);
  if (Number.isFinite(athleteIdArg) && athleteIdArg > 0) {
    const from365 = await footballDataCacheService.lookup365Player(rawName || String(athleteIdArg), language, {
      athleteId: athleteIdArg,
      ...CHAT_PLAYER_LOOKUP,
    });
    const player = from365.data?.players?.[0];
    if (player) {
      const name = player.name || rawName;
      const apiFb = await enrichApiFootballTrophies(name, player.athleteId);
      const dossier = await fetchPlayerUclCareerDossier(name, language);
      const profile = build365ProfilePayload(player, rawName, name, {
        includeApiFbWc: true,
        apiFb,
      });
      let worldCupGoals = profile.worldCupGoals as unknown;
      if (!worldCupGoals) {
        worldCupGoals = (await fetchPlayerWorldCupGoals(name)) ?? null;
      }
      return {
        ...profile,
        worldCupGoals,
        uclSummary: dossier ?? null,
        guidance:
          'Authoritative 365 profile+career (same as app player profile). For FIFA World Cup TITLES prefer apiFootballWorldCup.wins when present else fifaWorldCup/quickFacts.worldCupTitles. For World Cup GOALS use worldCupGoals.total ONLY (null = no confirmed data; do NOT guess). For UCL use championsLeague/quickFacts.championsLeagueTitles. State the current club exactly as `club`/quickFacts.currentClub. If a trophy count is >=1 the player HAS won it (never say "hasn\'t won" or reason from age); if 1 say 1. NEVER invent or add title years, national teams, clubs, or tournament editions that are not explicitly present here.',
      };
    }
  }
  if (!rawName) return { error: 'player_name required' };

  const resolution = await resolveBest365Player(rawName, language);

  // Medium confidence with rivals → confirm before answering trophies/career.
  if (!resolution.confident && resolution.ambiguous && resolution.suggestions.length) {
    return {
      status: 'need_clarification',
      query: rawName,
      suggestions: resolution.suggestions,
      answerHint: buildSuggestionHint(resolution.suggestions, language),
    };
  }

  const name = resolution.best?.name ?? (normalizeArabicQuery(rawName) || rawName);

  const from365 =
    resolution.confident && resolution.best
      ? await footballDataCacheService.lookup365Player(name, language, {
          athleteId: resolution.best.athleteId,
          ...CHAT_PLAYER_LOOKUP,
        })
      : await footballDataCacheService.lookup365Player(name, language, {
          limit: 1,
          ...CHAT_PLAYER_LOOKUP,
        });
  const player = from365.data?.players?.[0];
  const apiFb = await enrichApiFootballTrophies(name, player?.athleteId);
  const dossier = await fetchPlayerUclCareerDossier(name, language);

  if (!player && !dossier && !apiFb) {
    return {
      error: 'player_not_found',
      query: rawName,
      resolvedAs: name,
      suggestions: resolution.suggestions,
      answerHint: resolution.suggestions.length
        ? buildSuggestionHint(resolution.suggestions, language)
        : undefined,
    };
  }

  if (player) {
    const profile = build365ProfilePayload(player, rawName, name, {
      includeApiFbWc: true,
      apiFb,
    });
    // World Cup goals: prefer 365 aggregation; fall back to API-Football editions.
    let worldCupGoals = profile.worldCupGoals as unknown;
    if (!worldCupGoals) {
      worldCupGoals = (await fetchPlayerWorldCupGoals(name)) ?? null;
    }
    return {
      ...profile,
      worldCupGoals,
      uclSummary: dossier ?? null,
      guidance:
        'Authoritative 365 profile+career (same as app player profile). For FIFA World Cup TITLES prefer apiFootballWorldCup.wins when present else fifaWorldCup/quickFacts.worldCupTitles. For World Cup GOALS use worldCupGoals.total ONLY (null = no confirmed data; do NOT guess). For UCL use championsLeague/quickFacts.championsLeagueTitles. State the current club exactly as `club`/quickFacts.currentClub. If a trophy count is >=1 the player HAS won it (never say "hasn\'t won" or reason from age); if 1 say 1. NEVER invent or add title years, national teams, clubs, or tournament editions that are not explicitly present here.',
    };
  }

  return {
    source: dossier ? 'ucl_dossier' : 'api-football',
    query: rawName,
    resolvedAs: name,
    name,
    club: null,
    trophies: [],
    fifaWorldCup: [],
    championsLeague: [],
    cafChampions: [],
    apiFootballWorldCup: apiFb
      ? { count: apiFb.fifaWorldCupCount, wins: apiFb.fifaWorldCupWins }
      : null,
    uclSummary: dossier ?? null,
    guidance:
      'For FIFA World Cup: prefer apiFootballWorldCup.wins when present. Do NOT invent extra titles.',
  };
}

async function toolPlayerMatchReport(args: Record<string, unknown>, language: MessageLanguage) {
  const athleteId = Number(args.athlete_id);
  const fixtureId = Number(args.fixture_id);
  if (!Number.isFinite(athleteId) || !Number.isFinite(fixtureId)) {
    return { error: 'athlete_id and fixture_id required' };
  }
  const gameId = await ensureScores365GameMapping(fixtureId);
  if (!gameId) return { error: 'scores365_game_not_mapped', fixtureId };
  const report = await threeSixFiveScoresService.getPlayerMatchReport(athleteId, gameId, language);
  if (!report.data) return { error: 'report_unavailable', athleteId, fixtureId, gameId };
  return { fixtureId, gameId, athleteId, report: report.data };
}

async function toolHeadToHead(args: Record<string, unknown>, language: MessageLanguage) {
  const fixtureId = Number(args.fixture_id);
  if (!Number.isFinite(fixtureId)) return { error: 'fixture_id required' };
  const gameId = await ensureScores365GameMapping(fixtureId);
  if (!gameId) return { error: 'scores365_game_not_mapped', fixtureId };
  const h2h = await threeSixFiveScoresService.getHeadToHeadForm(gameId, language);
  if (!h2h?.data) return { error: 'h2h_unavailable', fixtureId, gameId };
  return { fixtureId, gameId, headToHead: h2h.data };
}

const ENCYCLOPEDIA_TOOLS = new Set(['search_football', 'search_player', 'get_player_career']);
const CLOSE_CANDIDATE_SCORE = 0.8;

function candidateNames(r: any): string[] {
  const names: string[] = [];
  for (const s of r?.suggestions ?? []) if (s?.name) names.push(String(s.name));
  const hits = r?.hits ?? {};
  for (const bucket of ['players', 'coaches', 'clubs', 'nationalTeams', 'competitions']) {
    for (const h of hits[bucket] ?? []) if (h?.name) names.push(String(h.name));
  }
  return names;
}

/**
 * Live feeds only index active athletes; for retired legends / historical
 * figures fall back to the encyclopedia instead of answering "مفيش نتيجة".
 * A clarification is kept when one of its candidates is already a close match.
 */
async function withEncyclopediaFallback(
  args: Record<string, unknown>,
  result: unknown,
  language: MessageLanguage,
): Promise<unknown> {
  const r = result as any;
  if (!r || typeof r !== 'object') return result;
  const notFound = r.error === 'not_found' || r.error === 'player_not_found';
  const clarify = r.status === 'need_clarification' && r.reason !== 'same_name_clubs';
  if (!notFound && !clarify) return result;

  const query = String(args.query ?? args.player_name ?? args.name ?? '').trim();
  if (query.length < 3) return result;
  if (clarify) {
    const close = candidateNames(r).some((n) => scoreEntityNameMatch(query, n) >= CLOSE_CANDIDATE_SCORE);
    if (close) return result;
  }

  try {
    const entry = await lookupFootballWiki(query, language);
    return entry ? buildEncyclopediaPayload(query, entry, language) : result;
  } catch (err) {
    logger.warn('[chat-agent] encyclopedia fallback failed:', (err as Error)?.message ?? err);
    return result;
  }
}

export async function executeAgentTool(
  name: string,
  argsJson: string,
  opts: { language: MessageLanguage; userMessage?: string },
): Promise<string> {
  let args: Record<string, unknown> = {};
  try {
    args = argsJson ? (JSON.parse(argsJson) as Record<string, unknown>) : {};
  } catch {
    return jsonCap({ error: 'invalid_tool_arguments', raw: argsJson.slice(0, 200) });
  }

  for (const key of ['query', 'player_name', 'team_name'] as const) {
    if (typeof args[key] === 'string') args[key] = resolveFootballAlias(args[key] as string);
  }

  try {
    let result: unknown;
    switch (name) {
      case 'search_football':
        result = await toolSearchFootball(args, opts.language, opts.userMessage);
        break;
      case 'search_player':
        result = await toolSearchPlayer(args, opts.language, opts.userMessage);
        break;
      case 'get_today_matches':
        result = await toolTodayMatches(args);
        break;
      case 'get_live_matches':
        result = await toolLiveMatches(opts.language);
        break;
      case 'resolve_match':
        result = await toolResolveMatch(args);
        break;
      case 'get_match_details':
        result = await toolMatchDetails(args, opts.language);
        break;
      case 'get_match_lineup':
        result = await toolMatchLineup(args, opts.language);
        break;
      case 'get_standings':
        result = await toolStandings(args, opts.language);
        break;
      case 'get_top_scorers':
        result = await toolTopScorers(args);
        break;
      case 'get_team_info':
        result = await toolTeamInfo(args, opts.language, opts.userMessage);
        break;
      case 'get_team_squad':
        result = await toolTeamSquad(args, opts.language);
        break;
      case 'get_team_scorers':
        result = await toolTeamScorers(args, opts.language);
        break;
      case 'get_team_match':
        result = await toolTeamMatch(args, opts.language);
        break;
      case 'get_player_career':
        result = await toolPlayerCareer(args, opts.language);
        break;
      case 'get_player_match_report':
        result = await toolPlayerMatchReport(args, opts.language);
        break;
      case 'get_head_to_head':
        result = await toolHeadToHead(args, opts.language);
        break;
      default:
        result = { error: 'unknown_tool', name };
    }
    if (ENCYCLOPEDIA_TOOLS.has(name)) {
      result = await withEncyclopediaFallback(args, result, opts.language);
    }
    return jsonCap(result);
  } catch (err) {
    logger.warn(`[chat-agent] tool ${name} failed:`, (err as Error)?.message ?? err);
    return jsonCap({ error: 'tool_execution_failed', name, message: (err as Error)?.message });
  }
}

export function isChatAgentConfigured(): boolean {
  const enabled = (process.env.CHAT_AGENT_ENABLED ?? 'true').trim().toLowerCase();
  if (enabled === 'false' || enabled === '0' || enabled === 'off') return false;
  const key = process.env.OPENROUTER_API_KEY ?? process.env.AI_API_KEY ?? '';
  return key.length > 0;
}

export function resolveAgentModel(): string {
  return (
    process.env.OPENROUTER_AGENT_MODEL ??
    process.env.OPENROUTER_CHAT_MODEL ??
    'qwen/qwen3.7-flash'
  );
}
