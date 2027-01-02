/**
 * AI Auction ("المزاد الذكي") — Backend Service
 *
 * 1. Selects today's top 10 most important matches (prioritizing major European,
 *    Arab, and international competitions) from 365Scores / cached fixtures.
 * 2. Loads real squads for both teams in a match to produce a balanced 22-player
 *    auction pool (GK, DEF, MID, FWD) with photos, jersey numbers, OVR ratings,
 *    and starting bid prices.
 */

import prisma from '../lib/prisma';
import { logger } from '../utils/logger';
import { generateGeminiText } from './gemini-text.client';
import { redisCacheService } from './redis-cache.service';
import {
  threeSixFiveScoresService,
  type SquadPositionGroup,
  type ThreeSixFiveFixtureItem,
  type ThreeSixFiveSquadPlayer,
} from './threeSixFiveScores.service';

export type AuctionLang = 'ar' | 'en';

export interface AuctionMatchDTO {
  id: string;
  fixtureId: number;
  homeTeamId: number;
  awayTeamId: number;
  homeName: string;
  awayName: string;
  homeLogo: string | null;
  awayLogo: string | null;
  kickoffAt: string;
  leagueId: number;
  leagueName: string;
  status: string;
}

export type AuctionSlot = 'GK' | 'LB' | 'CB' | 'RB' | 'CM' | 'LW' | 'ST' | 'RW';
export type AuctionGroup = 'GK' | 'DEF' | 'MID' | 'FWD';

export interface AuctionPlayerDTO {
  id: string;
  name: string;
  nameAr: string;
  number: number;
  position: AuctionSlot;
  group: AuctionGroup;
  rating: number;
  basePrice: number;
  photo: string | null;
  photoCutout?: string | null;
  teamId: number;
  teamName: string;
}

const MAX_DAILY_MATCHES = 10;

/**
 * Priority weights for major leagues/competitions (both 365Scores IDs and API-Football IDs).
 * Higher score = shown first in today's top 10 auction matches.
 */
const PRIORITY_COMPETITION_WEIGHTS: Record<number, number> = {
  // 365Scores IDs
  572: 100, // UEFA Champions League
  7: 95,    // Premier League
  11: 94,   // La Liga
  17: 90,   // Serie A
  25: 88,   // Bundesliga
  35: 85,   // Ligue 1
  573: 84,  // UEFA Europa League
  552: 83,  // Egyptian Premier League
  649: 82,  // Saudi Pro League
  7000572: 100,
  7000007: 95,
  7000011: 94,
  7000017: 90,
  7000025: 88,
  7000035: 85,
  7000552: 83,
  7000649: 82,
  // API-Football IDs
  2: 100,   // UEFA Champions League
  39: 95,   // Premier League
  140: 94,  // La Liga
  135: 90,  // Serie A
  78: 88,   // Bundesliga
  61: 85,   // Ligue 1
  3: 84,    // UEFA Europa League
  233: 83,  // Egyptian Premier League
  307: 82,  // Saudi Pro League
};

function todayDateKey(): string {
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function competitionWeight(leagueId: number, leagueName: string): number {
  if (PRIORITY_COMPETITION_WEIGHTS[leagueId]) {
    return PRIORITY_COMPETITION_WEIGHTS[leagueId];
  }
  const lower = (leagueName || '').toLowerCase();
  if (lower.includes('champions') || lower.includes('أبطال أوروبا')) return 98;
  if (lower.includes('premier league') || lower.includes('الإنجليزي')) return 92;
  if (lower.includes('la liga') || lower.includes('الإسباني')) return 91;
  if (lower.includes('serie a') || lower.includes('الإيطالي')) return 87;
  if (lower.includes('bundesliga') || lower.includes('الألماني')) return 86;
  if (lower.includes('ligue 1') || lower.includes('الفرنسي')) return 84;
  if (lower.includes('egypt') || lower.includes('المصري')) return 82;
  if (lower.includes('saudi') || lower.includes('روشن') || lower.includes('السعودي')) return 81;
  if (lower.includes('world cup') || lower.includes('كأس العالم')) return 99;
  return 20;
}

function competitorLogoUrl(id: number): string | null {
  if (!Number.isFinite(id) || id <= 0) return null;
  return `https://imagecache.365scores.com/image/upload/f_png,w_82,h_82,c_limit,q_auto:eco,dpr_2,d_Competitors:default1.png/v1/Competitors/${id}`;
}

function mapFixtureItem(item: ThreeSixFiveFixtureItem): AuctionMatchDTO {
  const homeId = item.raw?.homeCompetitor?.id ?? 0;
  const awayId = item.raw?.awayCompetitor?.id ?? 0;
  const homeName = item.homeName || item.raw?.homeCompetitor?.name || '';
  const awayName = item.awayName || item.raw?.awayCompetitor?.name || '';
  const leagueId = item.competitionId ?? item.raw?.competitionId ?? 0;
  const leagueName = item.raw?.competitionDisplayName ?? '';

  return {
    id: String(item.gameId),
    fixtureId: item.gameId,
    homeTeamId: homeId,
    awayTeamId: awayId,
    homeName,
    awayName,
    homeLogo: competitorLogoUrl(homeId),
    awayLogo: competitorLogoUrl(awayId),
    kickoffAt: item.startTime || new Date().toISOString(),
    leagueId,
    leagueName,
    status: item.statusText || item.phase,
  };
}

/**
 * Returns today's top 10 most important matches for the AI Auction home screen.
 */
export async function getTodayAuctionMatches(lang: AuctionLang = 'ar'): Promise<AuctionMatchDTO[]> {
  const dateKey = todayDateKey();
  const cacheKey = `auction:today-matches:v1:${dateKey}:${lang}`;
  const cached = await redisCacheService.get<AuctionMatchDTO[]>(cacheKey);
  if (cached && cached.length > 0) return cached;

  let candidates: AuctionMatchDTO[] = [];

  try {
    const scores = await threeSixFiveScoresService.getAllScores(dateKey, dateKey, lang);
    if (scores.data && scores.data.length > 0) {
      candidates = scores.data
        .map(mapFixtureItem)
        .filter((f) => f.homeTeamId > 0 && f.awayTeamId > 0 && f.homeName && f.awayName);
    }
  } catch (err) {
    logger.warn('[PlayerAuction] 365Scores getAllScores failed, falling back to DB:', err);
  }

  if (candidates.length === 0) {
    const start = new Date(`${dateKey}T00:00:00.000Z`);
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
    const dbRows = await prisma.cachedFixture.findMany({
      where: {
        matchDate: { gte: start, lt: end },
      },
      orderBy: { matchDate: 'asc' },
      take: 80,
    });

    candidates = dbRows.map((row) => ({
      id: String(row.fixtureId),
      fixtureId: row.fixtureId,
      homeTeamId: row.homeTeamId,
      awayTeamId: row.awayTeamId,
      homeName: row.homeTeamName,
      awayName: row.awayTeamName,
      homeLogo: row.homeTeamLogo ?? null,
      awayLogo: row.awayTeamLogo ?? null,
      kickoffAt: row.matchDate.toISOString(),
      leagueId: row.leagueId,
      leagueName: row.leagueName,
      status: row.status,
    }));
  }

  // Sort by league importance descending, then upcoming/live first, then kickoff time
  const sorted = [...candidates].sort((a, b) => {
    const weightDiff =
      competitionWeight(b.leagueId, b.leagueName) -
      competitionWeight(a.leagueId, a.leagueName);
    if (weightDiff !== 0) return weightDiff;
    return new Date(a.kickoffAt).getTime() - new Date(b.kickoffAt).getTime();
  });

  const top10 = sorted.slice(0, MAX_DAILY_MATCHES);

  if (top10.length > 0) {
    await redisCacheService.set(cacheKey, top10, 5 * 60 * 1000);
  }
  return top10;
}

function mapRealPosition(
  rawPosition: string | null | undefined,
  group: SquadPositionGroup,
): { position: AuctionSlot; group: AuctionGroup } {
  const text = (rawPosition ?? '').trim().toLowerCase();

  // Goalkeeper
  if (
    group === 'goalkeeper' ||
    text.includes('goalkeeper') ||
    text === 'gk' ||
    text.includes('حارس')
  ) {
    return { position: 'GK', group: 'GK' };
  }

  // Right Back / Right Wing-Back
  if (
    text === 'rb' ||
    text === 'rwb' ||
    text.includes('right back') ||
    text.includes('right-back') ||
    text.includes('right wing-back') ||
    text.includes('right wingback') ||
    text.includes('ظهير أيمن') ||
    text.includes('ظهير ايمن') ||
    text.includes('مدافع أيمن') ||
    text.includes('مدافع ايمن') ||
    text.includes('دفاع أيمن') ||
    (group === 'defender' && (text.includes('right') || text.includes('أيمن') || text.includes('ايمن')))
  ) {
    return { position: 'RB', group: 'DEF' };
  }

  // Left Back / Left Wing-Back
  if (
    text === 'lb' ||
    text === 'lwb' ||
    text.includes('left back') ||
    text.includes('left-back') ||
    text.includes('left wing-back') ||
    text.includes('left wingback') ||
    text.includes('ظهير أيسر') ||
    text.includes('ظهير ايسر') ||
    text.includes('مدافع أيسر') ||
    text.includes('مدافع ايسر') ||
    text.includes('دفاع أيسر') ||
    (group === 'defender' && (text.includes('left') || text.includes('أيسر') || text.includes('ايسر')))
  ) {
    return { position: 'LB', group: 'DEF' };
  }

  // Center Back / Generic Defender (NEVER randomly mislabel a CB as RB/LB!)
  if (
    group === 'defender' ||
    text === 'cb' ||
    text.includes('center back') ||
    text.includes('centre back') ||
    text.includes('central def') ||
    text.includes('defender') ||
    text.includes('قلب دفاع') ||
    text.includes('مدافع') ||
    text.includes('دفاع')
  ) {
    return { position: 'CB', group: 'DEF' };
  }

  // Right Winger / Right Forward
  if (
    text === 'rw' ||
    text === 'rm' ||
    text.includes('right wing') ||
    text.includes('right-wing') ||
    text.includes('right forward') ||
    text.includes('right attack') ||
    text.includes('جناح أيمن') ||
    text.includes('جناح ايمن') ||
    text.includes('مهاجم أيمن') ||
    text.includes('مهاجم ايمن') ||
    (group === 'forward' && (text.includes('right') || text.includes('أيمن') || text.includes('ايمن')))
  ) {
    return { position: 'RW', group: 'FWD' };
  }

  // Left Winger / Left Forward
  if (
    text === 'lw' ||
    text === 'lm' ||
    text.includes('left wing') ||
    text.includes('left-wing') ||
    text.includes('left forward') ||
    text.includes('left attack') ||
    text.includes('جناح أيسر') ||
    text.includes('جناح ايسر') ||
    text.includes('مهاجم أيسر') ||
    text.includes('مهاجم ايسر') ||
    (group === 'forward' && (text.includes('left') || text.includes('أيسر') || text.includes('ايسر')))
  ) {
    return { position: 'LW', group: 'FWD' };
  }

  // Striker / Center Forward
  if (
    group === 'forward' ||
    text === 'st' ||
    text === 'cf' ||
    text.includes('striker') ||
    text.includes('forward') ||
    text.includes('مهاجم') ||
    text.includes('رأس حربة') ||
    text.includes('راس حربة') ||
    text.includes('هجوم')
  ) {
    return { position: 'ST', group: 'FWD' };
  }

  // Midfielder (CM / CDM / CAM)
  return { position: 'CM', group: 'MID' };
}

function buildAthleteCutoutUrl(athleteId: number, existingPhoto?: string | null): string | null {
  if (!Number.isFinite(athleteId) || athleteId <= 0) return null;
  const versionMatch = existingPhoto ? /\/v(\d+)\/Athletes\//.exec(existingPhoto) : null;
  const versionSegment = versionMatch && Number(versionMatch[1]) > 0 ? `v${versionMatch[1]}/` : '';
  return (
    `https://imagecache.365scores.com/image/upload/` +
    `e_background_removal,f_png,w_500,h_500,c_limit,q_auto:eco,dpr_2/` +
    `${versionSegment}Athletes/${athleteId}`
  );
}

function pickBalancedEleven(
  players: ThreeSixFiveSquadPlayer[],
  teamId: number,
  teamName: string,
): AuctionPlayerDTO[] {
  const valid = players.filter((p) => p.athleteId > 0 && p.name && p.name !== '—');
  const gk = valid.filter((p) => p.positionGroup === 'goalkeeper');
  const def = valid.filter((p) => p.positionGroup === 'defender');
  const mid = valid.filter((p) => p.positionGroup === 'midfielder');
  const fwd = valid.filter((p) => p.positionGroup === 'forward');

  // Include full balanced squad (up to 30 players per team) so consecutive auctions
  // have a large enough roster to rotate fresh players without repeating the same XI.
  const picked: ThreeSixFiveSquadPlayer[] = [
    ...gk.slice(0, 4),
    ...def.slice(0, 10),
    ...mid.slice(0, 8),
    ...fwd.slice(0, 8),
  ];

  const pickedIds = new Set(picked.map((p) => p.athleteId));
  for (const p of valid) {
    if (picked.length >= 30) break;
    if (!pickedIds.has(p.athleteId)) {
      picked.push(p);
      pickedIds.add(p.athleteId);
    }
  }

  return picked.slice(0, 30).map((p, idx) => {
    const mapped = mapRealPosition(p.position, p.positionGroup);
    // Deterministic realistic rating (78 - 93) seeded from athleteId + position prominence
    const seed = (p.athleteId * 31 + idx * 17) % 14;
    const rating = Math.min(94, Math.max(77, 79 + seed));
    const basePrice = Math.round(((rating - 62) * 330_000) / 1_000_000) * 1_000_000;

    return {
      id: `365-${p.athleteId}`,
      name: p.shortName || p.name,
      nameAr: p.shortName || p.name,
      number: p.jerseyNumber ?? idx + 1,
      position: mapped.position,
      group: mapped.group,
      rating,
      basePrice: Math.max(4_000_000, Math.min(11_000_000, basePrice)),
      photo: p.photo || null,
      photoCutout: buildAthleteCutoutUrl(p.athleteId, p.photo),
      teamId,
      teamName,
    };
  });
}

const BACKEND_DRAFT_SEQUENCE: ReadonlyArray<{ position: AuctionSlot; group: AuctionGroup }> = [
  { position: 'GK', group: 'GK' },
  { position: 'RB', group: 'DEF' },
  { position: 'LB', group: 'DEF' },
  { position: 'CB', group: 'DEF' },
  { position: 'CB', group: 'DEF' },
  { position: 'CM', group: 'MID' },
  { position: 'CM', group: 'MID' },
  { position: 'CM', group: 'MID' },
  { position: 'ST', group: 'FWD' },
  { position: 'RW', group: 'FWD' },
  { position: 'LW', group: 'FWD' },
];

function orderPlayersForDraftSequence(players: AuctionPlayerDTO[]): AuctionPlayerDTO[] {
  const remaining = [...players];
  const primary: AuctionPlayerDTO[] = [];

  for (const slot of BACKEND_DRAFT_SEQUENCE) {
    const exact = remaining.filter((p) => p.position === slot.position);
    const group = exact.length > 0 ? exact : remaining.filter((p) => p.group === slot.group);
    const pool = group.length > 0 ? group : remaining;
    if (pool.length === 0) break;

    const sorted = [...pool].sort((a, b) => b.rating - a.rating);
    const chosen = sorted[0];
    const idx = remaining.findIndex((p) => p.id === chosen.id);
    if (idx >= 0) remaining.splice(idx, 1);

    // Preserve the player's authentic real position (never falsely relabel a CB as RB!)
    primary.push(chosen);
  }

  return [...primary, ...remaining];
}

/**
 * Loads up to 22 real players (11 home + 11 away) for an auction match.
 */
export async function getAuctionMatchPlayers(params: {
  fixtureId: number;
  homeTeamId?: number;
  awayTeamId?: number;
  homeName?: string;
  awayName?: string;
  lang?: AuctionLang;
}): Promise<AuctionPlayerDTO[]> {
  const lang = params.lang ?? 'ar';
  let homeTeamId = params.homeTeamId ?? 0;
  let awayTeamId = params.awayTeamId ?? 0;
  let homeName = params.homeName ?? '';
  let awayName = params.awayName ?? '';

  if ((!homeTeamId || !awayTeamId) && Number.isFinite(params.fixtureId) && params.fixtureId > 0) {
    const fixture = await prisma.cachedFixture
      .findUnique({ where: { fixtureId: params.fixtureId } })
      .catch(() => null);
    if (fixture) {
      homeTeamId = homeTeamId || fixture.homeTeamId;
      awayTeamId = awayTeamId || fixture.awayTeamId;
      homeName = homeName || fixture.homeTeamName;
      awayName = awayName || fixture.awayTeamName;
    }
  }

  if (!homeTeamId && !awayTeamId) return [];

  const cacheKey = `auction:players:v7:${homeTeamId}:${awayTeamId}:${lang}`;
  const cached = await redisCacheService.get<AuctionPlayerDTO[]>(cacheKey);
  if (cached && cached.length > 0) return cached;

  const [homeSquadRes, awaySquadRes] = await Promise.all([
    homeTeamId ? threeSixFiveScoresService.getCompetitorSquad(homeTeamId, lang) : Promise.resolve({ data: null }),
    awayTeamId ? threeSixFiveScoresService.getCompetitorSquad(awayTeamId, lang) : Promise.resolve({ data: null }),
  ]);

  const homePlayers = homeSquadRes.data?.players
    ? pickBalancedEleven(homeSquadRes.data.players, homeTeamId, homeName)
    : [];
  const awayPlayers = awaySquadRes.data?.players
    ? pickBalancedEleven(awaySquadRes.data.players, awayTeamId, awayName)
    : [];

  const combined = orderPlayersForDraftSequence([...homePlayers, ...awayPlayers]);
  if (combined.length > 0) {
    await redisCacheService.set(cacheKey, combined, 30 * 60 * 1000);
  }
  return combined;
}

export interface AuctionAnalysisInputPlayer {
  name: string;
  position: string;
  group: string;
  rating: number;
}

export interface AuctionAiAnalysisResult {
  summary: string;
  userStrength: string;
  userWeakness: string;
  mvpReason: string;
  userTacticalTag: string;
  opponentTacticalTag: string;
  aiPowered: boolean;
}

function buildDeterministicAnalysis(params: {
  userPlayers: AuctionAnalysisInputPlayer[];
  opponentPlayers: AuctionAnalysisInputPlayer[];
  userScore: number;
  opponentScore: number;
  userBudget: number;
  opponentBudget: number;
  lang: AuctionLang;
}): AuctionAiAnalysisResult {
  const { userPlayers, userScore, opponentScore, userBudget, lang } = params;
  const userWon = userScore >= opponentScore;
  const top = [...userPlayers].sort((a, b) => b.rating - a.rating)[0];
  const topName = top?.name || (lang === 'ar' ? 'نجم الفريق' : 'Star Player');

  if (lang === 'ar') {
    return {
      summary: userWon
        ? `حسم فريقك المواجهة بنتيجة ${userScore} - ${opponentScore} بفضل التفوق في جودة اللاعبين والتوازن بين الخطوط الثلاثة واستغلال الفرص الحاسمة.`
        : `انتهت المواجهة لصالح المنافس (${opponentScore} - ${userScore}) بعد تفوقه في الاستحواذ والفعالية الهجومية رغم المحاولات القوية من تشكيلتك.`,
      userStrength:
        userBudget >= 15_000_000
          ? 'إدارة ذكية للميزانية مع الحفاظ على توازن قوي في خط الهجوم والوسط.'
          : 'تشكيلة مرصعة بالنجوم ذات تقييمات عالية صنعت الفارق في اللحظات الحاسمة.',
      userWeakness:
        'يمكن تعزيز العمق الدفاعي والأطراف في المزادات القادمة لتقليل الفرص المرتدة.',
      mvpReason: `${topName} كان الأكثر تأثيراً في تشكيلتك بفضل تقييمه العالي وحضوره الحاسم.`,
      userTacticalTag: 'توازن هجومي ودفاعي',
      opponentTacticalTag: 'كثافة في وسط الملعب',
      aiPowered: false,
    };
  }

  return {
    summary: userWon
      ? `Your squad won ${userScore} - ${opponentScore} thanks to superior player quality, balanced lines, and clinical finishing.`
      : `The opponent edged the match ${opponentScore} - ${userScore} with stronger midfield control despite solid spells from your XI.`,
    userStrength:
      userBudget >= 15_000_000
        ? 'Smart budget discipline while keeping strong attacking and midfield quality.'
        : 'Star-studded lineup with high-rated match winners in key moments.',
    userWeakness:
      'Adding stronger defensive cover on the flanks would reduce counter-attacking threats.',
    mvpReason: `${topName} stood out as your highest-impact performer on the pitch.`,
    userTacticalTag: 'Balanced Attack & Defense',
    opponentTacticalTag: 'Midfield Density',
    aiPowered: false,
  };
}

/**
 * Generates a real AI tactical analysis comparing both auction squads using Gemini,
 * with a fast deterministic fallback if AI is unavailable or times out.
 */
export async function analyzeAuctionSquads(params: {
  userPlayers: AuctionAnalysisInputPlayer[];
  opponentPlayers: AuctionAnalysisInputPlayer[];
  userScore: number;
  opponentScore: number;
  userBudget: number;
  opponentBudget: number;
  opponentName: string;
  lang: AuctionLang;
}): Promise<AuctionAiAnalysisResult> {
  const fallback = buildDeterministicAnalysis(params);

  const systemPrompt =
    params.lang === 'ar'
      ? 'أنت محلل كرة قدم تكتيكي محترف في تطبيق 90Plus. أعد كائن JSON فقط بالمفاتيح التالية بالعربية الواضحة والمختصرة: summary, userStrength, userWeakness, mvpReason, userTacticalTag, opponentTacticalTag.'
      : 'You are a professional football tactical analyst for 90Plus. Return JSON ONLY with keys: summary, userStrength, userWeakness, mvpReason, userTacticalTag, opponentTacticalTag.';

  const userList = params.userPlayers
    .slice(0, 11)
    .map((p) => `${p.name} (${p.position}, OVR ${p.rating})`)
    .join(', ');
  const oppList = params.opponentPlayers
    .slice(0, 11)
    .map((p) => `${p.name} (${p.position}, OVR ${p.rating})`)
    .join(', ');

  const userPrompt = `Match result: User ${params.userScore} - ${params.opponentScore} ${params.opponentName}
User Squad (remaining budget ${params.userBudget}): ${userList}
Opponent Squad (remaining budget ${params.opponentBudget}): ${oppList}
Provide sharp, realistic tactical analysis referencing actual players from the squads. Keep each field concise (1-2 sentences max, tactical tags 2-4 words).`;

  try {
    const aiPromise = generateGeminiText({
      system: systemPrompt,
      user: userPrompt,
      jsonMode: true,
      temperature: 0.45,
      maxOutputTokens: 600,
    });

    const result = await Promise.race([
      aiPromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 9000)),
    ]);

    if (!result?.content) return fallback;

    const cleaned = result.content.replace(/```json|```/gi, '').trim();
    const parsed = JSON.parse(cleaned) as Partial<AuctionAiAnalysisResult>;

    if (typeof parsed.summary === 'string' && parsed.summary.trim().length > 10) {
      return {
        summary: parsed.summary.trim(),
        userStrength:
          typeof parsed.userStrength === 'string' && parsed.userStrength.trim()
            ? parsed.userStrength.trim()
            : fallback.userStrength,
        userWeakness:
          typeof parsed.userWeakness === 'string' && parsed.userWeakness.trim()
            ? parsed.userWeakness.trim()
            : fallback.userWeakness,
        mvpReason:
          typeof parsed.mvpReason === 'string' && parsed.mvpReason.trim()
            ? parsed.mvpReason.trim()
            : fallback.mvpReason,
        userTacticalTag:
          typeof parsed.userTacticalTag === 'string' && parsed.userTacticalTag.trim()
            ? parsed.userTacticalTag.trim()
            : fallback.userTacticalTag,
        opponentTacticalTag:
          typeof parsed.opponentTacticalTag === 'string' && parsed.opponentTacticalTag.trim()
            ? parsed.opponentTacticalTag.trim()
            : fallback.opponentTacticalTag,
        aiPowered: true,
      };
    }
  } catch (err) {
    logger.warn('[PlayerAuction] Gemini analysis fallback used:', (err as Error)?.message);
  }

  return fallback;
}

// ============================================================================
// Private Auction Rooms (Create -> Invite -> Guest Joins & Ready -> Host Starts)
// ============================================================================

export type AuctionRoomStatus = 'waiting' | 'ready' | 'started';

export interface AuctionRoomTeam {
  id: number;
  name: string;
  logo: string | null;
}

export interface AuctionRoomParticipant {
  userId: string;
  name: string;
  avatar: string | null;
  ready: boolean;
}

export interface AuctionRoomDTO {
  code: string;
  status: AuctionRoomStatus;
  homeTeam: AuctionRoomTeam;
  awayTeam: AuctionRoomTeam;
  /** Budget in millions (100, 200, or 300) */
  budgetMillions: 100 | 200 | 300;
  /** Duration in minutes (1, 2, or 3) */
  durationMinutes: 1 | 2 | 3;
  host: AuctionRoomParticipant;
  guest: AuctionRoomParticipant | null;
  createdAt: string;
}

const ROOM_TTL_MS = 30 * 60 * 1000;
const memoryRooms = new Map<string, { room: AuctionRoomDTO; expiresAt: number }>();

function roomCacheKey(code: string): string {
  return `auction:room:v1:${code.toUpperCase()}`;
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

async function saveRoom(room: AuctionRoomDTO): Promise<void> {
  const key = roomCacheKey(room.code);
  memoryRooms.set(key, { room, expiresAt: Date.now() + ROOM_TTL_MS });
  await redisCacheService.set(key, room, ROOM_TTL_MS).catch(() => {});
}

export async function getAuctionRoom(rawCode: string): Promise<AuctionRoomDTO | null> {
  const code = rawCode.replace(/^#/, '').trim().toUpperCase();
  if (!code) return null;
  const key = roomCacheKey(code);

  const cached = await redisCacheService.get<AuctionRoomDTO>(key).catch(() => null);
  if (cached) return cached;

  const mem = memoryRooms.get(key);
  if (mem && mem.expiresAt > Date.now()) return mem.room;
  if (mem) memoryRooms.delete(key);
  return null;
}

export async function createAuctionRoom(params: {
  hostUserId: string;
  hostName: string;
  hostAvatar?: string | null;
  homeTeam: AuctionRoomTeam;
  awayTeam: AuctionRoomTeam;
  budgetMillions: number;
  durationMinutes: number;
}): Promise<AuctionRoomDTO> {
  const budget: 100 | 200 | 300 =
    params.budgetMillions === 100
      ? 100
      : params.budgetMillions === 200
        ? 200
        : 300;
  const duration: 1 | 2 | 3 =
    params.durationMinutes === 1
      ? 1
      : params.durationMinutes === 3
        ? 3
        : 2;

  let code = generateRoomCode();
  for (let i = 0; i < 5; i += 1) {
    const existing = await getAuctionRoom(code);
    if (!existing) break;
    code = generateRoomCode();
  }

  const room: AuctionRoomDTO = {
    code,
    status: 'waiting',
    homeTeam: params.homeTeam,
    awayTeam: params.awayTeam,
    budgetMillions: budget,
    durationMinutes: duration,
    host: {
      userId: params.hostUserId,
      name: params.hostName || 'Host',
      avatar: params.hostAvatar ?? null,
      ready: true,
    },
    guest: null,
    createdAt: new Date().toISOString(),
  };

  await saveRoom(room);
  return room;
}

export async function joinAuctionRoom(
  rawCode: string,
  guest: { userId: string; name: string; avatar?: string | null },
): Promise<AuctionRoomDTO | null> {
  const room = await getAuctionRoom(rawCode);
  if (!room) return null;

  if (room.host.userId === guest.userId) return room;

  if (!room.guest || room.guest.userId === guest.userId) {
    const updated: AuctionRoomDTO = {
      ...room,
      guest: {
        userId: guest.userId,
        name: guest.name || 'Player',
        avatar: guest.avatar ?? null,
        ready: room.guest?.ready ?? false,
      },
    };
    await saveRoom(updated);
    return updated;
  }

  return room;
}

export async function setAuctionRoomGuestReady(
  rawCode: string,
  userId: string,
): Promise<AuctionRoomDTO | null> {
  const room = await getAuctionRoom(rawCode);
  if (!room) return null;
  if (!room.guest || room.guest.userId !== userId) return room;

  const updated: AuctionRoomDTO = {
    ...room,
    status: room.status === 'started' ? 'started' : 'ready',
    guest: { ...room.guest, ready: true },
  };
  await saveRoom(updated);
  return updated;
}

export async function startAuctionRoom(
  rawCode: string,
  hostUserId: string,
): Promise<{ room: AuctionRoomDTO | null; error?: string }> {
  const room = await getAuctionRoom(rawCode);
  if (!room) return { room: null, error: 'ROOM_NOT_FOUND' };
  if (room.host.userId !== hostUserId) return { room, error: 'NOT_HOST' };
  if (!room.guest || !room.guest.ready) return { room, error: 'GUEST_NOT_READY' };

  const updated: AuctionRoomDTO = { ...room, status: 'started' };
  await saveRoom(updated);
  return { room: updated };
}

// ============================================================================
// Auction Ranking (Win = 3 pts, Draw = 1 pt, Loss = 0 pts)
// ============================================================================

export type AuctionMatchOutcome = 'win' | 'draw' | 'loss';

export interface AuctionLeaderboardEntryDTO {
  rank: number;
  userId: string;
  displayName: string;
  avatar: string | null;
  points: number;
  wins: number;
  draws: number;
  losses: number;
  matchesPlayed: number;
  remainingMatches?: number;
  goalsFor: number;
  goalsAgainst: number;
}

export interface AuctionLeaderboardResponseDTO {
  entries: AuctionLeaderboardEntryDTO[];
  me: AuctionLeaderboardEntryDTO | null;
}

let ensureTablesPromise: Promise<void> | null = null;

async function ensureAuctionTables(): Promise<void> {
  if (!ensureTablesPromise) {
    ensureTablesPromise = (async () => {
      try {
        await prisma.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS "auction_player_stats" (
            "id" TEXT NOT NULL,
            "userId" TEXT NOT NULL,
            "displayName" TEXT NOT NULL DEFAULT 'Player',
            "avatar" TEXT,
            "points" INTEGER NOT NULL DEFAULT 0,
            "wins" INTEGER NOT NULL DEFAULT 0,
            "draws" INTEGER NOT NULL DEFAULT 0,
            "losses" INTEGER NOT NULL DEFAULT 0,
            "matchesPlayed" INTEGER NOT NULL DEFAULT 0,
            "goalsFor" INTEGER NOT NULL DEFAULT 0,
            "goalsAgainst" INTEGER NOT NULL DEFAULT 0,
            "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
            "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT "auction_player_stats_pkey" PRIMARY KEY ("id")
          );
        `);
        await prisma.$executeRawUnsafe(`
          CREATE UNIQUE INDEX IF NOT EXISTS "auction_player_stats_userId_key"
          ON "auction_player_stats"("userId");
        `);
        await prisma.$executeRawUnsafe(`
          CREATE INDEX IF NOT EXISTS "auction_player_stats_points_wins_idx"
          ON "auction_player_stats"("points" DESC, "wins" DESC);
        `);
        await prisma.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS "auction_match_records" (
            "id" TEXT NOT NULL,
            "sessionId" TEXT NOT NULL,
            "userId" TEXT NOT NULL,
            "opponentId" TEXT NOT NULL,
            "opponentName" TEXT NOT NULL,
            "opponentType" TEXT NOT NULL DEFAULT 'ai',
            "userScore" INTEGER NOT NULL,
            "opponentScore" INTEGER NOT NULL,
            "outcome" TEXT NOT NULL,
            "pointsAwarded" INTEGER NOT NULL,
            "matchTitle" TEXT,
            "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT "auction_match_records_pkey" PRIMARY KEY ("id")
          );
        `);
        await prisma.$executeRawUnsafe(`
          CREATE UNIQUE INDEX IF NOT EXISTS "auction_match_records_sessionId_userId_key"
          ON "auction_match_records"("sessionId", "userId");
        `);
        await prisma.$executeRawUnsafe(`
          CREATE INDEX IF NOT EXISTS "auction_match_records_userId_createdAt_idx"
          ON "auction_match_records"("userId", "createdAt" DESC);
        `);
      } catch (err) {
        logger.warn('[PlayerAuction] ensureAuctionTables warning:', (err as Error)?.message);
        ensureTablesPromise = null;
      }
    })();
  }
  return ensureTablesPromise;
}

export const MAX_DAILY_AUCTION_PLAYS = 30;

function startOfTodayUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
}

export async function getDailyAuctionUsageServer(userId: string): Promise<{
  played: number;
  remaining: number;
  limit: number;
}> {
  if (!userId || userId.startsWith('guest-') || userId === 'local-user') {
    return { played: 0, remaining: MAX_DAILY_AUCTION_PLAYS, limit: MAX_DAILY_AUCTION_PLAYS };
  }
  await ensureAuctionTables();
  const playedToday = await prisma.auctionMatchRecord.count({
    where: {
      userId,
      createdAt: { gte: startOfTodayUtc() },
    },
  });
  const played = Math.min(MAX_DAILY_AUCTION_PLAYS, playedToday);
  return {
    played,
    remaining: Math.max(0, MAX_DAILY_AUCTION_PLAYS - played),
    limit: MAX_DAILY_AUCTION_PLAYS,
  };
}

export function computeAuctionOutcomeAndPoints(
  userScore: number,
  opponentScore: number,
): { outcome: AuctionMatchOutcome; pointsAwarded: number; xpAwarded: number; coinsAwarded: number } {
  if (userScore > opponentScore) {
    return { outcome: 'win', pointsAwarded: 3, xpAwarded: 50, coinsAwarded: 25 };
  }
  if (userScore === opponentScore) {
    return { outcome: 'draw', pointsAwarded: 1, xpAwarded: 20, coinsAwarded: 10 };
  }
  return { outcome: 'loss', pointsAwarded: 0, xpAwarded: 10, coinsAwarded: 0 };
}

export async function recordAuctionMatchResult(params: {
  sessionId: string;
  userId: string;
  displayName?: string;
  avatar?: string | null;
  opponentId: string;
  opponentName: string;
  opponentType: 'ai' | 'real';
  userScore: number;
  opponentScore: number;
  matchTitle?: string;
}): Promise<{
  outcome: AuctionMatchOutcome;
  pointsAwarded: number;
  xpAwarded: number;
  coinsAwarded: number;
  alreadyRecorded: boolean;
  stats: AuctionLeaderboardEntryDTO | null;
}> {
  const { outcome, pointsAwarded, xpAwarded, coinsAwarded } = computeAuctionOutcomeAndPoints(
    params.userScore,
    params.opponentScore,
  );

  if (!params.userId || params.userId.startsWith('guest-') || params.userId === 'local-user') {
    return {
      outcome,
      pointsAwarded,
      xpAwarded: 0,
      coinsAwarded: 0,
      alreadyRecorded: false,
      stats: null,
    };
  }

  await ensureAuctionTables();

  const existing = await prisma.auctionMatchRecord.findUnique({
    where: {
      sessionId_userId: {
        sessionId: params.sessionId,
        userId: params.userId,
      },
    },
  });

  if (existing) {
    const current = await prisma.auctionPlayerStats.findUnique({
      where: { userId: params.userId },
    });
    return {
      outcome: existing.outcome as AuctionMatchOutcome,
      pointsAwarded: existing.pointsAwarded,
      xpAwarded: 0,
      coinsAwarded: 0,
      alreadyRecorded: true,
      stats: current
        ? {
            rank: 0,
            userId: current.userId,
            displayName: current.displayName,
            avatar: current.avatar,
            points: current.points,
            wins: current.wins,
            draws: current.draws,
            losses: current.losses,
            matchesPlayed: current.matchesPlayed,
            remainingMatches: Math.max(0, MAX_DAILY_AUCTION_PLAYS - Math.min(MAX_DAILY_AUCTION_PLAYS, current.matchesPlayed)),
            goalsFor: current.goalsFor,
            goalsAgainst: current.goalsAgainst,
          }
        : null,
    };
  }

  // Enforce the true 30-match DAILY cap (resets at 00:00 UTC each day)
  const dailyUsage = await getDailyAuctionUsageServer(params.userId);
  if (dailyUsage.remaining <= 0) {
    const currentStats = await prisma.auctionPlayerStats.findUnique({
      where: { userId: params.userId },
    });
    return {
      outcome,
      pointsAwarded: 0,
      xpAwarded: 0,
      coinsAwarded: 0,
      alreadyRecorded: true,
      stats: currentStats
        ? {
            rank: 0,
            userId: currentStats.userId,
            displayName: currentStats.displayName,
            avatar: currentStats.avatar,
            points: currentStats.points,
            wins: currentStats.wins,
            draws: currentStats.draws,
            losses: currentStats.losses,
            matchesPlayed: currentStats.matchesPlayed,
            remainingMatches: 0,
            goalsFor: currentStats.goalsFor,
            goalsAgainst: currentStats.goalsAgainst,
          }
        : null,
    };
  }

  // Resolve nicer displayName / avatar from User table if available
  let resolvedName = (params.displayName || '').trim() || 'Player';
  let resolvedAvatar = params.avatar ?? null;
  try {
    const dbUser = await prisma.user.findFirst({
      where: { OR: [{ id: params.userId }, { clerkUserId: params.userId }] },
      select: { displayName: true, username: true, avatar: true },
    });
    if (dbUser) {
      resolvedName = dbUser.displayName || dbUser.username || resolvedName;
      resolvedAvatar = dbUser.avatar || resolvedAvatar;
    }
  } catch {
    // Non-fatal
  }

  const updatedStats = await prisma.$transaction(async (tx) => {
    await tx.auctionMatchRecord.create({
      data: {
        sessionId: params.sessionId,
        userId: params.userId,
        opponentId: params.opponentId,
        opponentName: params.opponentName,
        opponentType: params.opponentType,
        userScore: params.userScore,
        opponentScore: params.opponentScore,
        outcome,
        pointsAwarded,
        matchTitle: params.matchTitle ?? null,
      },
    });

    return tx.auctionPlayerStats.upsert({
      where: { userId: params.userId },
      create: {
        userId: params.userId,
        displayName: resolvedName,
        avatar: resolvedAvatar,
        points: pointsAwarded,
        wins: outcome === 'win' ? 1 : 0,
        draws: outcome === 'draw' ? 1 : 0,
        losses: outcome === 'loss' ? 1 : 0,
        matchesPlayed: 1,
        goalsFor: params.userScore,
        goalsAgainst: params.opponentScore,
      },
      update: {
        displayName: resolvedName,
        ...(resolvedAvatar ? { avatar: resolvedAvatar } : {}),
        points: { increment: pointsAwarded },
        wins: { increment: outcome === 'win' ? 1 : 0 },
        draws: { increment: outcome === 'draw' ? 1 : 0 },
        losses: { increment: outcome === 'loss' ? 1 : 0 },
        matchesPlayed: { increment: 1 },
        goalsFor: { increment: params.userScore },
        goalsAgainst: { increment: params.opponentScore },
      },
    });
  });

  // Award global XP & Coins to the user account
  try {
    await prisma.user.updateMany({
      where: { OR: [{ id: params.userId }, { clerkUserId: params.userId }] },
      data: {
        xp: { increment: xpAwarded },
        coins: { increment: coinsAwarded },
      },
    });
  } catch (err) {
    logger.warn('[PlayerAuction] Global XP/Coins update warning:', (err as Error)?.message);
  }

  return {
    outcome,
    pointsAwarded,
    xpAwarded,
    coinsAwarded,
    alreadyRecorded: false,
    stats: {
      rank: 0,
      userId: updatedStats.userId,
      displayName: updatedStats.displayName,
      avatar: updatedStats.avatar,
      points: updatedStats.points,
      wins: updatedStats.wins,
      draws: updatedStats.draws,
      losses: updatedStats.losses,
      matchesPlayed: updatedStats.matchesPlayed,
      goalsFor: updatedStats.goalsFor,
      goalsAgainst: updatedStats.goalsAgainst,
    },
  };
}

export function compareAuctionLeaderboardRows(
  a: {
    points: number;
    matchesPlayed: number;
    goalsFor: number;
    goalsAgainst: number;
    wins: number;
    updatedAt: Date;
  },
  b: {
    points: number;
    matchesPlayed: number;
    goalsFor: number;
    goalsAgainst: number;
    wins: number;
    updatedAt: Date;
  },
): number {
  // Real football league table order:
  // 1. Points (Win=3, Draw=1, Loss=0)
  // 2. Matches Played (rewards active competitors — e.g. 10 matches & 2 pts stays ranked ahead of fewer matches on equal pts)
  // 3. Goal Difference
  // 4. Wins
  // 5. Goals For
  // 6. Earlier achievement timestamp
  if (b.points !== a.points) return b.points - a.points;
  if (b.matchesPlayed !== a.matchesPlayed) return b.matchesPlayed - a.matchesPlayed;
  const gdDiff = (b.goalsFor - b.goalsAgainst) - (a.goalsFor - a.goalsAgainst);
  if (gdDiff !== 0) return gdDiff;
  if (b.wins !== a.wins) return b.wins - a.wins;
  if (b.goalsFor !== a.goalsFor) return b.goalsFor - a.goalsFor;
  return a.updatedAt.getTime() - b.updatedAt.getTime();
}

export async function getAuctionLeaderboard(
  currentUserId?: string,
  limit = 50,
): Promise<AuctionLeaderboardResponseDTO> {
  await ensureAuctionTables();

  // Include every user who has played at least 1 match (even with 0 or 2 points, like a real league table)
  const rows = await prisma.auctionPlayerStats.findMany({
    where: { matchesPlayed: { gt: 0 } },
    orderBy: [
      { points: 'desc' },
      { matchesPlayed: 'desc' },
      { wins: 'desc' },
      { goalsFor: 'desc' },
      { updatedAt: 'asc' },
    ],
    take: Math.max(limit * 4, 200),
  });

  const allSorted = [...rows].sort(compareAuctionLeaderboardRows);
  const topRows = allSorted.slice(0, limit);

  // Compute today's played count per user so `remainingMatches` reflects today's 30-match daily quota
  const todayCountsMap = new Map<string, number>();
  try {
    const userIdsToCount = topRows.map((r) => r.userId);
    if (userIdsToCount.length > 0 && typeof prisma.auctionMatchRecord.groupBy === 'function') {
      const grouped = await prisma.auctionMatchRecord.groupBy({
        by: ['userId'],
        where: {
          userId: { in: userIdsToCount },
          createdAt: { gte: startOfTodayUtc() },
        },
        _count: { _all: true },
      });
      for (const g of grouped) {
        todayCountsMap.set(g.userId, g._count._all);
      }
    }
  } catch {
    // Non-fatal fallback
  }

  const toEntry = (
    row: (typeof rows)[number],
    rank: number,
    playedTodayOverride?: number,
  ): AuctionLeaderboardEntryDTO => {
    const playedToday = playedTodayOverride ?? todayCountsMap.get(row.userId) ?? 0;
    return {
      rank,
      userId: row.userId,
      displayName: row.displayName,
      avatar: row.avatar,
      points: row.points,
      wins: row.wins,
      draws: row.draws,
      losses: row.losses,
      matchesPlayed: row.matchesPlayed,
      remainingMatches: Math.max(0, MAX_DAILY_AUCTION_PLAYS - Math.min(MAX_DAILY_AUCTION_PLAYS, playedToday)),
      goalsFor: row.goalsFor,
      goalsAgainst: row.goalsAgainst,
    };
  };

  const entries: AuctionLeaderboardEntryDTO[] = topRows.map((row, idx) => toEntry(row, idx + 1));

  let me: AuctionLeaderboardEntryDTO | null = null;
  if (currentUserId) {
    const candidateIds = new Set<string>([currentUserId]);
    try {
      const dbUser = await prisma.user.findFirst({
        where: { OR: [{ id: currentUserId }, { clerkUserId: currentUserId }] },
        select: { id: true, clerkUserId: true },
      });
      if (dbUser?.id) candidateIds.add(dbUser.id);
      if (dbUser?.clerkUserId) candidateIds.add(dbUser.clerkUserId);
    } catch {
      // Non-fatal
    }

    const foundIdx = allSorted.findIndex((r) => candidateIds.has(r.userId));
    if (foundIdx >= 0) {
      me = toEntry(allSorted[foundIdx], foundIdx + 1);
    } else {
      const myRow = await prisma.auctionPlayerStats.findFirst({
        where: { userId: { in: [...candidateIds] } },
      });
      if (myRow && myRow.matchesPlayed > 0) {
        const ahead = await prisma.auctionPlayerStats.count({
          where: {
            matchesPlayed: { gt: 0 },
            OR: [
              { points: { gt: myRow.points } },
              { points: myRow.points, matchesPlayed: { gt: myRow.matchesPlayed } },
              {
                points: myRow.points,
                matchesPlayed: myRow.matchesPlayed,
                wins: { gt: myRow.wins },
              },
              {
                points: myRow.points,
                matchesPlayed: myRow.matchesPlayed,
                wins: myRow.wins,
                goalsFor: { gt: myRow.goalsFor },
              },
            ],
          },
        });
        me = toEntry(myRow, ahead + 1);
      }
    }
  }

  return { entries, me };
}
