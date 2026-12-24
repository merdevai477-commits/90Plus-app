import { ApiFootballService } from '../../services/apiFootball';
import { fetchAuctionMatchPlayers } from '../../services/playerAuction.service';
import {
  INITIAL_BUDGET,
  MIN_BID_INCREMENT,
  SQUAD_TARGET_SIZE,
  type AuctionPlayer,
  type AuctionPositionGroup,
  type AuctionPositionSlot,
  type AuctionSimulationResult,
  type AuctionWonPlayer,
  type SimEvent,
  type SquadBreakdown,
} from './auctionTypes';

const FALLBACK_PLAYERS: AuctionPlayer[] = [
  { id: 'p-1', name: 'Thibaut Courtois', nameAr: 'كورتوا', number: 1, position: 'GK', group: 'GK', rating: 90, basePrice: 25_000, photo: 'https://media.api-sports.io/football/players/730.png' },
  { id: 'p-2', name: 'Marc-Andre ter Stegen', nameAr: 'شتيغن', number: 1, position: 'GK', group: 'GK', rating: 88, basePrice: 22_000, photo: 'https://media.api-sports.io/football/players/127.png' },
  { id: 'p-3', name: 'Dani Carvajal', nameAr: 'كارفخال', number: 2, position: 'RB', group: 'DEF', rating: 86, basePrice: 28_000, photo: 'https://media.api-sports.io/football/players/733.png' },
  { id: 'p-4', name: 'Eder Militao', nameAr: 'أيدير ميليتاو', number: 3, position: 'CB', group: 'DEF', rating: 87, basePrice: 32_000, photo: 'https://media.api-sports.io/football/players/372.png' },
  { id: 'p-5', name: 'Antonio Rudiger', nameAr: 'روديغر', number: 22, position: 'CB', group: 'DEF', rating: 88, basePrice: 34_000, photo: 'https://media.api-sports.io/football/players/2285.png' },
  { id: 'p-6', name: 'Ronald Araujo', nameAr: 'أراوخو', number: 4, position: 'CB', group: 'DEF', rating: 86, basePrice: 30_000, photo: 'https://media.api-sports.io/football/players/101814.png' },
  { id: 'p-7', name: 'Jules Kounde', nameAr: 'كوندي', number: 23, position: 'RB', group: 'DEF', rating: 85, basePrice: 28_000, photo: 'https://media.api-sports.io/football/players/1257.png' },
  { id: 'p-8', name: 'Alejandro Balde', nameAr: 'بالدي', number: 3, position: 'LB', group: 'DEF', rating: 84, basePrice: 26_000, photo: 'https://media.api-sports.io/football/players/161928.png' },
  { id: 'p-9', name: 'Ferland Mendy', nameAr: 'ميندي', number: 23, position: 'LB', group: 'DEF', rating: 84, basePrice: 25_000, photo: 'https://media.api-sports.io/football/players/657.png' },
  { id: 'p-10', name: 'Pau Cubarsi', nameAr: 'كوبارسي', number: 2, position: 'CB', group: 'DEF', rating: 83, basePrice: 24_000, photo: 'https://media.api-sports.io/football/players/396623.png' },
  { id: 'p-11', name: 'Jude Bellingham', nameAr: 'بيلينجهام', number: 5, position: 'CM', group: 'MID', rating: 91, basePrice: 48_000, photo: 'https://media.api-sports.io/football/players/129718.png' },
  { id: 'p-12', name: 'Federico Valverde', nameAr: 'فالفيردي', number: 8, position: 'CM', group: 'MID', rating: 89, basePrice: 42_000, photo: 'https://media.api-sports.io/football/players/756.png' },
  { id: 'p-13', name: 'Pedri', nameAr: 'بيدري', number: 8, position: 'CM', group: 'MID', rating: 89, basePrice: 40_000, photo: 'https://media.api-sports.io/football/players/133609.png' },
  { id: 'p-14', name: 'Luka Modric', nameAr: 'مودريتش', number: 10, position: 'CM', group: 'MID', rating: 86, basePrice: 30_000, photo: 'https://media.api-sports.io/football/players/754.png' },
  { id: 'p-15', name: 'Frenkie de Jong', nameAr: 'دي يونغ', number: 21, position: 'CM', group: 'MID', rating: 87, basePrice: 35_000, photo: 'https://media.api-sports.io/football/players/538.png' },
  { id: 'p-16', name: 'Gavi', nameAr: 'غافي', number: 6, position: 'CM', group: 'MID', rating: 85, basePrice: 32_000, photo: 'https://media.api-sports.io/football/players/296667.png' },
  { id: 'p-17', name: 'Kylian Mbappe', nameAr: 'مبابي', number: 9, position: 'ST', group: 'FWD', rating: 94, basePrice: 55_000, photo: 'https://media.api-sports.io/football/players/278.png' },
  { id: 'p-18', name: 'Vinicius Jr', nameAr: 'فينيسيوس', number: 7, position: 'LW', group: 'FWD', rating: 92, basePrice: 50_000, photo: 'https://media.api-sports.io/football/players/762.png' },
  { id: 'p-19', name: 'Lamine Yamal', nameAr: 'لامين يامال', number: 19, position: 'RW', group: 'FWD', rating: 90, basePrice: 46_000, photo: 'https://media.api-sports.io/football/players/386828.png' },
  { id: 'p-20', name: 'Robert Lewandowski', nameAr: 'ليفاندوفسكي', number: 9, position: 'ST', group: 'FWD', rating: 89, basePrice: 42_000, photo: 'https://media.api-sports.io/football/players/521.png' },
  { id: 'p-21', name: 'Rodrygo', nameAr: 'رودريغو', number: 11, position: 'RW', group: 'FWD', rating: 87, basePrice: 38_000, photo: 'https://media.api-sports.io/football/players/10009.png' },
  { id: 'p-22', name: 'Raphinha', nameAr: 'رافينيا', number: 11, position: 'LW', group: 'FWD', rating: 88, basePrice: 40_000, photo: 'https://media.api-sports.io/football/players/1496.png' },
];

function mapPosToSlot(rawPos?: string | null, index = 0): { position: AuctionPositionSlot; group: AuctionPositionGroup } {
  const p = (rawPos ?? '').toUpperCase();
  if (p.startsWith('G')) return { position: 'GK', group: 'GK' };
  if (p.startsWith('D')) {
    const slots: AuctionPositionSlot[] = ['LB', 'CB', 'CB', 'RB'];
    return { position: slots[index % slots.length], group: 'DEF' };
  }
  if (p.startsWith('M')) return { position: 'CM', group: 'MID' };
  const fwdSlots: AuctionPositionSlot[] = ['LW', 'ST', 'RW'];
  return { position: fwdSlots[index % fwdSlots.length], group: 'FWD' };
}

function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Loads players for the selected match (tries real fixture lineups first,
 * then fills/falls back to the curated star pool so the auction always has 22 players).
 */
export async function loadAuctionPlayerPool(
  matchId?: string,
  options?: {
    homeTeamId?: number;
    awayTeamId?: number;
    homeName?: string;
    awayName?: string;
    lang?: 'ar' | 'en';
  },
): Promise<AuctionPlayer[]> {
  const collected: AuctionPlayer[] = [];

  // 1. Primary: dedicated backend /api/player-auction/matches/:fixtureId/players (real squads of both teams)
  if (matchId || options?.homeTeamId || options?.awayTeamId) {
    try {
      const fromBackend = await fetchAuctionMatchPlayers({
        fixtureId: matchId ?? '0',
        homeTeamId: options?.homeTeamId,
        awayTeamId: options?.awayTeamId,
        homeName: options?.homeName,
        awayName: options?.awayName,
        lang: options?.lang ?? 'ar',
      });
      if (fromBackend.length > 0) {
        collected.push(...fromBackend);
      }
    } catch {
      // Continue to secondary sources
    }
  }

  const parsedId = matchId ? Number.parseInt(matchId, 10) : Number.NaN;

  if (collected.length < 22 && Number.isFinite(parsedId) && parsedId > 0) {
    try {
      const lineups = await ApiFootballService.getFixtureLineups(parsedId);
      let idx = 0;
      for (const teamLineup of lineups ?? []) {
        const teamName = teamLineup?.team?.name ?? '';
        const xi = Array.isArray(teamLineup?.startXI) ? teamLineup.startXI : [];
        for (const entry of xi) {
          const pl = entry?.player;
          if (!pl?.name) continue;
          const mapped = mapPosToSlot(pl.pos, idx);
          const rating = 78 + ((pl.id ?? idx * 7) % 15);
          const basePrice = Math.round((rating - 60) * 1_500 / 1_000) * 1_000;
          collected.push({
            id: `api-${pl.id ?? idx}`,
            name: pl.name,
            nameAr: pl.name,
            number: pl.number ?? ((idx % 25) + 1),
            position: mapped.position,
            group: mapped.group,
            rating,
            basePrice: Math.max(15_000, Math.min(55_000, basePrice)),
            photo: pl.id ? `https://media.api-sports.io/football/players/${pl.id}.png` : null,
            teamName,
          });
          idx += 1;
        }
      }
    } catch {
      // Fallback gracefully to curated pool below
    }
  }

  if (collected.length >= 22) {
    return shuffle(collected);
  }

  // If we got real players for this match (even < 22), keep the pool 100% from those teams
  if (collected.length > 0) {
    return shuffle(collected);
  }

  // Only when no real match players could be loaded at all, fall back to curated star pool
  return shuffle([...FALLBACK_PLAYERS]);
}

/**
 * Decides whether the human-like AI opponent raises the current bid for a player.
 * Adapts to custom room budgets (500K, 100M, 200M, 300M), preserves budget for
 * remaining slots, values stars aggressively, and occasionally bluffs or folds.
 */
export function computeOpponentBid(params: {
  player: AuctionPlayer;
  currentBid: number;
  currentBidder: 'user' | 'opponent' | null;
  opponentBudget: number;
  opponentSquadSize: number;
  initialBudget?: number;
  minIncrement?: number;
}): number | null {
  const {
    player,
    currentBid,
    currentBidder,
    opponentBudget,
    opponentSquadSize,
    initialBudget = INITIAL_BUDGET,
    minIncrement = MIN_BID_INCREMENT,
  } = params;
  if (opponentSquadSize >= SQUAD_TARGET_SIZE) return null;
  if (currentBidder === 'opponent') return null;

  const remainingSlots = Math.max(1, SQUAD_TARGET_SIZE - opponentSquadSize);
  const reservePerSlot = Math.round(initialBudget * 0.03);
  const maxAffordable = opponentBudget - (remainingSlots - 1) * reservePerSlot;
  if (maxAffordable <= 0) return null;

  const budgetScale = initialBudget / INITIAL_BUDGET;
  const scaledBase = Math.max(minIncrement, Math.round(player.basePrice * budgetScale));

  // Star players (OVR >= 89) attract more aggressive human-like competition
  const ratingFactor = Math.max(0.65, (player.rating - 72) / 20);
  const targetMax = Math.round((scaledBase * (1.2 + ratingFactor * 0.95)) / minIncrement) * minIncrement;
  const cap = Math.min(maxAffordable, targetMax);

  // Occasionally jump by 2x increment on elite stars like a competitive human bidder
  const step =
    currentBidder !== null && player.rating >= 90 && Math.random() < 0.35
      ? minIncrement * 2
      : minIncrement;

  const nextBid =
    currentBidder === null
      ? scaledBase
      : currentBid + step;

  if (nextBid > cap) {
    // Try single increment if double jump overshot cap
    const singleBid = currentBidder === null ? scaledBase : currentBid + minIncrement;
    if (singleBid <= cap) return singleBid;
    return null;
  }

  // Human-like fold probability when price gets steep
  if (nextBid > scaledBase * 1.5 && Math.random() < 0.25) {
    return null;
  }

  return nextBid;
}

/**
 * Picks a random LOWER-VALUE compensation player for the bidder who lost the round,
 * so both teams build 11 players together while winning bids yields higher-value stars.
 */
export function pickCompensationPlayer(params: {
  wonPlayer: AuctionPlayer;
  usedIds: Set<string>;
  remainingPool: AuctionPlayer[];
}): AuctionPlayer {
  const { wonPlayer, usedIds, remainingPool } = params;
  // Strictly pick from remainingPool (same match teams) when available
  const poolCandidates = remainingPool.filter(
    (p) => !usedIds.has(p.id) && p.id !== wonPlayer.id,
  );
  const usingFallback = poolCandidates.length === 0 && wonPlayer.id.startsWith('p-');
  const allCandidates = usingFallback
    ? FALLBACK_PLAYERS.filter((p) => !usedIds.has(p.id) && p.id !== wonPlayer.id)
    : poolCandidates;

  // 1. Strictly match the same position group (e.g. GK -> GK, DEF -> DEF, MID -> MID, FWD -> FWD)
  const sameGroup = allCandidates.filter((p) => p.group === wonPlayer.group);
  const sameGroupLower = sameGroup.filter((p) => p.rating < wonPlayer.rating);
  const lowerRated = allCandidates.filter((p) => p.rating < wonPlayer.rating);
  const bucket =
    sameGroupLower.length > 0
      ? sameGroupLower
      : sameGroup.length > 0
        ? sameGroup
        : lowerRated.length > 0
          ? lowerRated
          : allCandidates;

  if (bucket.length > 0) {
    const picked = bucket[Math.floor(Math.random() * bucket.length)];
    const lowerRating = Math.max(72, Math.min(picked.rating, wonPlayer.rating - 4));
    return {
      ...picked,
      rating: lowerRating,
      basePrice: Math.max(10_000, Math.round(picked.basePrice * 0.65)),
    };
  }

  // Guaranteed fallback lower-value player
  return {
    id: `comp-${wonPlayer.id}-${Date.now()}`,
    name: `Academy ${wonPlayer.position}`,
    nameAr: `بديل ${wonPlayer.position}`,
    number: ((wonPlayer.number + 12) % 35) + 1,
    position: wonPlayer.position,
    group: wonPlayer.group,
    rating: Math.max(72, wonPlayer.rating - 7),
    basePrice: 12_000,
    photo: null,
  };
}

/**
 * Auto-fills any missing squad slots up to 11 from remaining unpicked pool players
 * so the formation (4-3-3) and match simulation always have full squads.
 */
export function finalizeSquads(
  userSquad: AuctionWonPlayer[],
  opponentSquad: AuctionWonPlayer[],
  remainingPool: AuctionPlayer[],
  userBudget: number,
  opponentBudget: number,
): {
  userSquad: AuctionWonPlayer[];
  opponentSquad: AuctionWonPlayer[];
  userBudget: number;
  opponentBudget: number;
} {
  const u = [...userSquad];
  const o = [...opponentSquad];
  let uBud = userBudget;
  let oBud = opponentBudget;
  const hasRealMatchPlayers =
    [...u, ...o, ...remainingPool].some((p) => !p.id.startsWith('p-'));
  const extras = hasRealMatchPlayers ? [...remainingPool] : [...remainingPool, ...FALLBACK_PLAYERS];
  const used = new Set([...u, ...o].map((p) => p.id));

  for (const candidate of extras) {
    if (u.length >= SQUAD_TARGET_SIZE && o.length >= SQUAD_TARGET_SIZE) break;
    if (used.has(candidate.id)) continue;
    used.add(candidate.id);
    const price = Math.min(candidate.basePrice, 20_000);
    if (u.length < SQUAD_TARGET_SIZE) {
      u.push({ ...candidate, paidPrice: Math.min(uBud, price), wonBy: 'user' });
      uBud = Math.max(0, uBud - price);
    } else if (o.length < SQUAD_TARGET_SIZE) {
      o.push({ ...candidate, paidPrice: Math.min(oBud, price), wonBy: 'opponent' });
      oBud = Math.max(0, oBud - price);
    }
  }

  return { userSquad: u, opponentSquad: o, userBudget: uBud, opponentBudget: oBud };
}

/**
 * Maps an 11-player squad into exact 4-3-3 visual rows matching Figma 2803:8174:
 * [3 Forwards (LW, ST, RW), 3 Midfielders (CM, CM, CM), 4 Defenders (LB, CB, CB, RB), 1 GK]
 */
export function arrangeFormation433(squad: AuctionPlayer[]): {
  forwards: Array<AuctionPlayer & { displayPos: AuctionPositionSlot }>;
  midfielders: Array<AuctionPlayer & { displayPos: AuctionPositionSlot }>;
  defenders: Array<AuctionPlayer & { displayPos: AuctionPositionSlot }>;
  goalkeeper: (AuctionPlayer & { displayPos: AuctionPositionSlot }) | null;
} {
  const pool = [...squad].slice(0, 11);
  const pick = (preferredGroup: AuctionPositionGroup): AuctionPlayer | undefined => {
    const idx = pool.findIndex((p) => p.group === preferredGroup);
    if (idx >= 0) return pool.splice(idx, 1)[0];
    return pool.shift();
  };

  const gkRaw = pick('GK');
  const fwdSlots: AuctionPositionSlot[] = ['LW', 'ST', 'RW'];
  const midSlots: AuctionPositionSlot[] = ['CM', 'CM', 'CM'];
  const defSlots: AuctionPositionSlot[] = ['LB', 'CB', 'CB', 'RB'];

  const forwards = fwdSlots
    .map((slot) => {
      const p = pick('FWD');
      return p ? { ...p, displayPos: slot } : null;
    })
    .filter(Boolean) as Array<AuctionPlayer & { displayPos: AuctionPositionSlot }>;

  const midfielders = midSlots
    .map((slot) => {
      const p = pick('MID');
      return p ? { ...p, displayPos: slot } : null;
    })
    .filter(Boolean) as Array<AuctionPlayer & { displayPos: AuctionPositionSlot }>;

  const defenders = defSlots
    .map((slot) => {
      const p = pick('DEF');
      return p ? { ...p, displayPos: slot } : null;
    })
    .filter(Boolean) as Array<AuctionPlayer & { displayPos: AuctionPositionSlot }>;

  const goalkeeper = gkRaw ? { ...gkRaw, displayPos: 'GK' as const } : null;

  return { forwards, midfielders, defenders, goalkeeper };
}

export function computeSquadBreakdown(squad: AuctionPlayer[], isUser: boolean): SquadBreakdown {
  if (squad.length === 0) {
    return {
      overall: 75,
      attack: 75,
      midfield: 75,
      defense: 75,
      formation: isUser ? '4-3-3' : '4-2-2',
      tacticalTagAr: isUser ? 'توازن هجومي ودفاعي' : 'كثافة في وسط الملعب',
      tacticalTagEn: isUser ? 'Balanced Attack & Defense' : 'Midfield Density',
      topPlayers: [],
    };
  }

  const avg = (arr: AuctionPlayer[], fallback: number) =>
    arr.length > 0
      ? Math.round(arr.reduce((s, p) => s + p.rating, 0) / arr.length)
      : fallback;

  const overall = avg(squad, 80);
  const attack = avg(squad.filter((p) => p.group === 'FWD'), overall);
  const midfield = avg(squad.filter((p) => p.group === 'MID'), overall);
  const defense = avg(squad.filter((p) => p.group === 'DEF' || p.group === 'GK'), overall);

  const topPlayers = [...squad].sort((a, b) => b.rating - a.rating).slice(0, 3);

  return {
    overall,
    attack,
    midfield,
    defense,
    formation: isUser ? '4-3-3' : '4-2-2',
    tacticalTagAr:
      attack >= defense ? 'توازن هجومي ودفاعي' : 'صلابة دفاعية عالية',
    tacticalTagEn:
      attack >= defense ? 'Balanced Attack & Defense' : 'Solid Defensive Shape',
    topPlayers,
  };
}

/**
 * Generates the short match simulation where goals are driven by:
 * 1. Squad player value / ratings (75% weight)
 * 2. Remaining coins efficiency vs initial budget (25% weight)
 */
export function simulateAuctionMatch(
  userSquad: AuctionPlayer[],
  opponentSquad: AuctionPlayer[],
  isAr: boolean,
  budgets?: { userBudget: number; opponentBudget: number; initialBudget?: number },
): AuctionSimulationResult {
  const userBreakdown = computeSquadBreakdown(userSquad, true);
  const opponentBreakdown = computeSquadBreakdown(opponentSquad, false);

  const initBud = Math.max(1, budgets?.initialBudget ?? INITIAL_BUDGET);
  const userCoinBonus = budgets ? Math.min(1, Math.max(0, budgets.userBudget / initBud)) * 12 : 0;
  const oppCoinBonus = budgets ? Math.min(1, Math.max(0, budgets.opponentBudget / initBud)) * 12 : 0;

  const userTotalPower = userBreakdown.overall + userCoinBonus;
  const oppTotalPower = opponentBreakdown.overall + oppCoinBonus;
  const diff = userTotalPower - oppTotalPower;
  const isDraw = Math.abs(diff) < 1.25;
  const userWins = diff >= 1.25;

  let userScore: number;
  let opponentScore: number;
  if (isDraw) {
    userScore = 1;
    opponentScore = 1;
  } else if (userWins) {
    userScore = diff >= 8 ? 3 : 2;
    opponentScore = diff >= 10 ? 0 : 1;
  } else {
    opponentScore = Math.abs(diff) >= 8 ? 3 : 2;
    userScore = Math.abs(diff) >= 10 ? 0 : 1;
  }

  const events: SimEvent[] = [
    {
      minute: 18,
      title: isAr ? 'بداية قوية وسيطرة في الوسط!' : 'Strong start & midfield control!',
      subtitle: isAr ? 'بناء هجمة منظمة...' : 'Building a structured attack...',
    },
    {
      minute: 35,
      title: isAr ? 'هجمة خطيرة من فريقك!' : 'Dangerous attack from your squad!',
      subtitle: isAr ? 'فرصة للتسجيل...' : 'Chance to score...',
      isGoal: true,
      scorerSide: isDraw ? 'user' : userWins ? 'user' : 'opponent',
    },
    {
      minute: 58,
      title: isAr ? 'رد سريع من المنافس!' : 'Quick counter from the opponent!',
      subtitle: isAr ? 'تسديدة قوية نحو المرمى...' : 'Powerful strike on target...',
      isGoal: true,
      scorerSide: isDraw ? 'opponent' : userWins ? 'opponent' : 'user',
    },
  ];

  if (!isDraw) {
    events.push({
      minute: 79,
      title: isAr
        ? userWins
          ? 'هدف حاسم لفريقك!'
          : 'هدف التقدم للمنافس!'
        : userWins
          ? 'Decisive goal for your squad!'
          : 'Opponent takes the lead!',
      subtitle: isAr ? 'الـ AI يحسم التفوق التكتيكي!' : 'AI confirms tactical edge!',
      isGoal: true,
      scorerSide: userWins ? 'user' : 'opponent',
    });
  }

  if (Math.max(userScore, opponentScore) === 3) {
    events.push({
      minute: 87,
      title: isAr ? 'هدف ثالث يؤكد التفوق!' : 'Third goal seals the victory!',
      subtitle: isAr ? 'سيطرة كاملة حتى النهاية...' : 'Total dominance to the end...',
      isGoal: true,
      scorerSide: userWins ? 'user' : 'opponent',
    });
  }

  return {
    userScore,
    opponentScore,
    winner: isDraw ? 'draw' : userWins ? 'user' : 'opponent',
    events,
    userBreakdown,
    opponentBreakdown,
  };
}

export function formatCoins(amount: number): string {
  const val = Math.max(0, Math.round(amount));
  if (val >= 1_000_000) {
    const m = val / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`;
  }
  return val.toLocaleString('en-US');
}

export { INITIAL_BUDGET };
