import { ApiFootballService } from '../../services/apiFootball';
import { fetchAuctionMatchPlayers } from '../../services/playerAuction.service';
import {
  ARAB_LEGENDS_POOL,
  WORLD_LEGENDS_POOL,
  getDerbyMysteryLegends,
} from './auctionCatalog';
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
  { id: 'p-1', name: 'Thibaut Courtois', nameAr: 'كورتوا', number: 1, position: 'GK', group: 'GK', rating: 90, basePrice: 5_000_000, photo: 'https://media.api-sports.io/football/players/730.png' },
  { id: 'p-2', name: 'Marc-Andre ter Stegen', nameAr: 'شتيغن', number: 1, position: 'GK', group: 'GK', rating: 88, basePrice: 4_000_000, photo: 'https://media.api-sports.io/football/players/127.png' },
  { id: 'p-3', name: 'Dani Carvajal', nameAr: 'كارفخال', number: 2, position: 'RB', group: 'DEF', rating: 86, basePrice: 6_000_000, photo: 'https://media.api-sports.io/football/players/733.png' },
  { id: 'p-4', name: 'Eder Militao', nameAr: 'أيدير ميليتاو', number: 3, position: 'CB', group: 'DEF', rating: 87, basePrice: 6_000_000, photo: 'https://media.api-sports.io/football/players/372.png' },
  { id: 'p-5', name: 'Antonio Rudiger', nameAr: 'روديغر', number: 22, position: 'CB', group: 'DEF', rating: 88, basePrice: 7_000_000, photo: 'https://media.api-sports.io/football/players/2285.png' },
  { id: 'p-6', name: 'Ronald Araujo', nameAr: 'أراوخو', number: 4, position: 'CB', group: 'DEF', rating: 86, basePrice: 6_000_000, photo: 'https://media.api-sports.io/football/players/101814.png' },
  { id: 'p-7', name: 'Jules Kounde', nameAr: 'كوندي', number: 23, position: 'RB', group: 'DEF', rating: 85, basePrice: 6_000_000, photo: 'https://media.api-sports.io/football/players/1257.png' },
  { id: 'p-8', name: 'Alejandro Balde', nameAr: 'بالدي', number: 3, position: 'LB', group: 'DEF', rating: 84, basePrice: 5_000_000, photo: 'https://media.api-sports.io/football/players/161928.png' },
  { id: 'p-9', name: 'Ferland Mendy', nameAr: 'ميندي', number: 23, position: 'LB', group: 'DEF', rating: 84, basePrice: 5_000_000, photo: 'https://media.api-sports.io/football/players/657.png' },
  { id: 'p-10', name: 'Pau Cubarsi', nameAr: 'كوبارسي', number: 2, position: 'CB', group: 'DEF', rating: 83, basePrice: 5_000_000, photo: 'https://media.api-sports.io/football/players/396623.png' },
  { id: 'p-11', name: 'Jude Bellingham', nameAr: 'بيلينجهام', number: 5, position: 'CM', group: 'MID', rating: 91, basePrice: 10_000_000, photo: 'https://media.api-sports.io/football/players/129718.png' },
  { id: 'p-12', name: 'Federico Valverde', nameAr: 'فالفيردي', number: 8, position: 'CM', group: 'MID', rating: 89, basePrice: 8_000_000, photo: 'https://media.api-sports.io/football/players/756.png' },
  { id: 'p-13', name: 'Pedri', nameAr: 'بيدري', number: 8, position: 'CM', group: 'MID', rating: 89, basePrice: 8_000_000, photo: 'https://media.api-sports.io/football/players/133609.png' },
  { id: 'p-14', name: 'Luka Modric', nameAr: 'مودريتش', number: 10, position: 'CM', group: 'MID', rating: 86, basePrice: 6_000_000, photo: 'https://media.api-sports.io/football/players/754.png' },
  { id: 'p-15', name: 'Frenkie de Jong', nameAr: 'دي يونغ', number: 21, position: 'CM', group: 'MID', rating: 87, basePrice: 7_000_000, photo: 'https://media.api-sports.io/football/players/538.png' },
  { id: 'p-16', name: 'Gavi', nameAr: 'غافي', number: 6, position: 'CM', group: 'MID', rating: 85, basePrice: 6_000_000, photo: 'https://media.api-sports.io/football/players/296667.png' },
  { id: 'p-17', name: 'Kylian Mbappe', nameAr: 'مبابي', number: 9, position: 'ST', group: 'FWD', rating: 94, basePrice: 11_000_000, photo: 'https://media.api-sports.io/football/players/278.png' },
  { id: 'p-18', name: 'Vinicius Jr', nameAr: 'فينيسيوس', number: 7, position: 'LW', group: 'FWD', rating: 92, basePrice: 10_000_000, photo: 'https://media.api-sports.io/football/players/762.png' },
  { id: 'p-19', name: 'Lamine Yamal', nameAr: 'لامين يامال', number: 19, position: 'RW', group: 'FWD', rating: 90, basePrice: 9_000_000, photo: 'https://media.api-sports.io/football/players/386828.png' },
  { id: 'p-20', name: 'Robert Lewandowski', nameAr: 'ليفاندوفسكي', number: 9, position: 'ST', group: 'FWD', rating: 89, basePrice: 8_000_000, photo: 'https://media.api-sports.io/football/players/521.png' },
  { id: 'p-21', name: 'Rodrygo', nameAr: 'رودريغو', number: 11, position: 'RW', group: 'FWD', rating: 87, basePrice: 8_000_000, photo: 'https://media.api-sports.io/football/players/10009.png' },
  { id: 'p-22', name: 'Raphinha', nameAr: 'رافينيا', number: 11, position: 'LW', group: 'FWD', rating: 88, basePrice: 8_000_000, photo: 'https://media.api-sports.io/football/players/1496.png' },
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

export const AUCTION_DRAFT_SEQUENCE: ReadonlyArray<{
  position: AuctionPositionSlot;
  group: AuctionPositionGroup;
}> = [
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

/**
 * Orders a match player pool so the 11 primary auction rounds follow the exact
 * tactical progression: GK -> RB -> LB -> CB -> CB -> CM -> CM -> CM -> ST -> RW -> LW.
 * Remaining players are appended after index 10 as backup/compensation candidates.
 */
export function orderPoolByPositionSequence(players: AuctionPlayer[]): AuctionPlayer[] {
  const remaining = shuffle([...players]);
  const primary: AuctionPlayer[] = [];

  for (const slot of AUCTION_DRAFT_SEQUENCE) {
    // Prefer exact position match (highest rated among matches), else same position group
    const exactCandidates = remaining.filter((p) => p.position === slot.position);
    const groupCandidates =
      exactCandidates.length > 0
        ? exactCandidates
        : remaining.filter((p) => p.group === slot.group);
    const pool = groupCandidates.length > 0 ? groupCandidates : remaining;
    if (pool.length === 0) break;

    // Pick among the top 6 highest-rated candidates for this slot so stars headline each round with variety
    const sorted = [...pool].sort((a, b) => b.rating - a.rating);
    const chosen = sorted[Math.floor(Math.random() * Math.min(6, sorted.length))];
    const idx = remaining.findIndex((p) => p.id === chosen.id);
    if (idx >= 0) remaining.splice(idx, 1);

    // Keep the player's authentic real position (never falsely relabel a CB as RB or ST as LW)
    primary.push(chosen);
  }

  return [...primary, ...remaining];
}

/**
 * Injects 2 mystery legend cards into the ordered 11-round auction pool while strictly
 * preserving tactical position order (GK -> DEF -> MID -> FWD):
 * - In Derby modes: picks 1 random Home-club legend (out of 2) + 1 random Away-club legend (out of 2)
 *   and places each into a round slot matching their exact real position/group.
 * - In World/Arab Legends & other competitions: marks 2 headline rounds (MID & FWD) as mystery cards.
 */
function injectMysteryCards(
  orderedPool: AuctionPlayer[],
  matchId?: string,
  homeTeamId?: number,
  awayTeamId?: number,
): AuctionPlayer[] {
  const result = [...orderedPool];
  const primaryCount = Math.min(SQUAD_TARGET_SIZE, result.length);
  if (primaryCount < 6) return result;

  const derbyLegends = getDerbyMysteryLegends(matchId, homeTeamId, awayTeamId);
  if (derbyLegends && derbyLegends.homeLegends.length > 0 && derbyLegends.awayLegends.length > 0) {
    const pickedHome =
      derbyLegends.homeLegends[Math.floor(Math.random() * derbyLegends.homeLegends.length)];
    const pickedAway =
      derbyLegends.awayLegends[Math.floor(Math.random() * derbyLegends.awayLegends.length)];
    const usedIndices = new Set<number>();

    const placeLegendInMatchingSlot = (legend: AuctionPlayer) => {
      // Remove duplicate if already present anywhere in pool
      const dupIdx = result.findIndex((p) => p.id === legend.id);
      if (dupIdx >= 0 && dupIdx >= primaryCount) {
        result.splice(dupIdx, 1);
      }

      // 1. Prefer exact position match within the 11 primary rounds
      let targetIdx = -1;
      for (let i = 0; i < primaryCount; i += 1) {
        if (usedIndices.has(i)) continue;
        if (AUCTION_DRAFT_SEQUENCE[i]?.position === legend.position) {
          targetIdx = i;
          break;
        }
      }
      // 2. Fallback: exact position group match (GK / DEF / MID / FWD) so GK->DEF->MID->FWD never breaks
      if (targetIdx === -1) {
        for (let i = 0; i < primaryCount; i += 1) {
          if (usedIndices.has(i)) continue;
          if (AUCTION_DRAFT_SEQUENCE[i]?.group === legend.group) {
            targetIdx = i;
            break;
          }
        }
      }
      if (targetIdx >= 0) {
        const displaced = result[targetIdx];
        result[targetIdx] = legend;
        usedIndices.add(targetIdx);
        if (displaced && !result.slice(primaryCount).some((p) => p.id === displaced.id)) {
          result.push(displaced);
        }
      }
    };

    placeLegendInMatchingSlot(pickedHome);
    placeLegendInMatchingSlot(pickedAway);
    return result;
  }

  // Non-derby modes (World Legends, Arab Legends, regular matches): 2 mystery cards in MID (R6) & FWD (R9)
  const defaultMysteryIndices = [5, 8];
  for (const idx of defaultMysteryIndices) {
    if (idx < primaryCount && result[idx]) {
      result[idx] = {
        ...result[idx],
        isMystery: true,
        mysteryLabelAr:
          matchId === 'arab-legends'
            ? 'أسطورة عربية مخفية ✨'
            : matchId === 'world-legends'
              ? 'أسطورة عالمية مخفية ✨'
              : 'نجم مخفي ✨',
        mysteryLabelEn:
          matchId === 'arab-legends'
            ? 'Mystery Arab Legend ✨'
            : matchId === 'world-legends'
              ? 'Mystery World Legend ✨'
              : 'Mystery Star ✨',
      };
    }
  }
  return result;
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
  // Instant curated Legends pools (World Legends / Arab Legends)
  if (matchId === 'world-legends') {
    return injectMysteryCards(
      orderPoolByPositionSequence([...WORLD_LEGENDS_POOL]),
      matchId,
    );
  }
  if (matchId === 'arab-legends') {
    return injectMysteryCards(
      orderPoolByPositionSequence([...ARAB_LEGENDS_POOL]),
      matchId,
    );
  }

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
          const basePrice = Math.round(((rating - 60) * 300_000) / 1_000_000) * 1_000_000;
          collected.push({
            id: `api-${pl.id ?? idx}`,
            name: pl.name,
            nameAr: pl.name,
            number: pl.number ?? ((idx % 25) + 1),
            position: mapped.position,
            group: mapped.group,
            rating,
            basePrice: Math.max(3_000_000, Math.min(11_000_000, basePrice)),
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
    return injectMysteryCards(
      orderPoolByPositionSequence(collected),
      matchId,
      options?.homeTeamId,
      options?.awayTeamId,
    );
  }

  // If we got real players for this match (even < 22), keep the pool 100% from those teams
  if (collected.length > 0) {
    return injectMysteryCards(
      orderPoolByPositionSequence(collected),
      matchId,
      options?.homeTeamId,
      options?.awayTeamId,
    );
  }

  // Only when no real match players could be loaded at all, fall back to curated star pool
  return injectMysteryCards(
    orderPoolByPositionSequence([...FALLBACK_PLAYERS]),
    matchId,
    options?.homeTeamId,
    options?.awayTeamId,
  );
}

const GROUP_QUOTA: Record<AuctionPositionGroup, number> = {
  GK: 1,
  DEF: 4,
  MID: 3,
  FWD: 3,
};

/**
 * Human-like strategic AI bidder:
 * - Evaluates positional need (fights hard for needed GK/ST/etc., folds if group is full)
 * - Adapts to budget advantage/deficit vs the user and saves coins for late attackers
 * - Uses realistic valuation curves, occasional star double-jumps, and natural fold thresholds
 */
export function computeOpponentBid(params: {
  player: AuctionPlayer;
  currentBid: number;
  currentBidder: 'user' | 'opponent' | null;
  opponentBudget: number;
  opponentSquadSize: number;
  opponentSquad?: AuctionPlayer[];
  userBudget?: number;
  roundIdx?: number;
  initialBudget?: number;
  minIncrement?: number;
}): number | null {
  const {
    player,
    currentBid,
    currentBidder,
    opponentBudget,
    opponentSquadSize,
    opponentSquad,
    userBudget,
    roundIdx = 0,
    initialBudget = INITIAL_BUDGET,
    minIncrement = MIN_BID_INCREMENT,
  } = params;
  if (opponentSquadSize >= SQUAD_TARGET_SIZE) return null;
  if (currentBidder === 'opponent') return null;

  const remainingSlots = Math.max(1, SQUAD_TARGET_SIZE - opponentSquadSize);
  // Reserve enough budget for remaining slots so rival manages its 100M realistically
  const reservePerSlot = Math.max(minIncrement * 4, Math.round(initialBudget * 0.045));
  const maxAffordable = opponentBudget - (remainingSlots - 1) * reservePerSlot;
  if (maxAffordable <= 0) return null;

  const budgetScale = initialBudget / INITIAL_BUDGET;
  const scaledBase = Math.max(minIncrement, Math.round(player.basePrice * budgetScale));

  // 1. Realistic positional value ceilings (out of 100M budget, scaled by initialBudget):
  //    GK: 8–14M, DEF: 7–15M, MID: 9–20M, FWD: 11–26M
  const posCeilingBase: Record<AuctionPositionGroup, number> = {
    GK: 12_000_000,
    DEF: 13_000_000,
    MID: 17_000_000,
    FWD: 22_000_000,
  };
  const ratingBonusM = Math.max(-3, Math.min(6, (player.rating - 84) * 0.9));
  let fairCeiling = Math.round(((posCeilingBase[player.group] + ratingBonusM * 1_000_000) * budgetScale) / minIncrement) * minIncrement;

  // 2. Positional need adjustment
  let needMultiplier = 1.0;
  if (opponentSquad) {
    const ownedInGroup = opponentSquad.filter((p) => p.group === player.group).length;
    const quota = GROUP_QUOTA[player.group] ?? 3;
    const needed = quota - ownedInGroup;
    if (needed <= 0) {
      needMultiplier = 0.55; // Already filled this line — let user overpay
    } else if (player.group === 'GK' && ownedInGroup === 0) {
      needMultiplier = 1.08;
    } else if (player.position === 'ST' && needed > 0) {
      needMultiplier = 1.12;
    }
  }

  // 3. Budget awareness vs user (pressures gently when richer; disciplined when poorer)
  let pressureMultiplier = 1.0;
  if (typeof userBudget === 'number' && userBudget > 0) {
    if (opponentBudget > userBudget * 1.2) {
      pressureMultiplier = 1.08;
    } else if (opponentBudget < userBudget * 0.8) {
      pressureMultiplier = 0.88;
    }
  }

  // Deterministic per-player taste variance (+/- 7%) so rival feels human & strategic
  const tasteSeed = ((player.rating * 13 + player.number * 7) % 15) / 100 - 0.07;
  const targetMax =
    Math.round((fairCeiling * needMultiplier * pressureMultiplier * (1 + tasteSeed)) / minIncrement) *
    minIncrement;

  // Never spend more than 28% of remaining budget on one player unless final 2 slots
  const singlePlayerShareCap =
    remainingSlots <= 2
      ? maxAffordable
      : Math.round((opponentBudget * (player.rating >= 90 ? 0.28 : 0.22)) / minIncrement) * minIncrement;

  const cap = Math.min(maxAffordable, Math.max(scaledBase, Math.min(targetMax, singlePlayerShareCap)));

  // Selective opening pass on lower-rated or already-filled positions
  if (currentBidder === null && (player.rating <= 82 || needMultiplier < 0.8) && Math.random() < 0.28) {
    return null;
  }

  // Calm, disciplined +1M increments (rare +2M only on 91+ superstars well below cap)
  const shouldDoubleJump =
    currentBidder !== null &&
    player.rating >= 91 &&
    currentBid + minIncrement * 2 <= cap * 0.72 &&
    Math.random() < 0.22;
  const step = shouldDoubleJump ? minIncrement * 2 : minIncrement;

  const nextBid = currentBidder === null ? scaledBase : currentBid + step;

  if (nextBid > cap) {
    const singleBid = currentBidder === null ? scaledBase : currentBid + minIncrement;
    if (singleBid <= cap) return singleBid;
    return null;
  }

  // Logical fold curve when user pushes price near rival's fair valuation ceiling
  const ratio = nextBid / Math.max(1, cap);
  if (currentBidder !== null && ratio > 0.84) {
    const foldChance = Math.min(0.55, (ratio - 0.8) * 1.8);
    if (Math.random() < foldChance) {
      return null;
    }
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
  // Never steal a Mystery Legend Card as a backup compensation player
  const poolCandidates = remainingPool.filter(
    (p) => !usedIds.has(p.id) && p.id !== wonPlayer.id && !p.isMystery,
  );
  const usingFallback = poolCandidates.length === 0 && wonPlayer.id.startsWith('p-');
  const allCandidates = usingFallback
    ? FALLBACK_PLAYERS.filter((p) => !usedIds.has(p.id) && p.id !== wonPlayer.id)
    : poolCandidates;

  // 1. Strictly match the same position group (e.g. GK -> GK, DEF -> DEF, MID -> MID, FWD -> FWD)
  const sameGroup = allCandidates.filter((p) => p.group === wonPlayer.group);
  const sameGroupLower = sameGroup
    .filter((p) => p.rating < wonPlayer.rating)
    .sort((a, b) => a.rating - b.rating);
  const lowerRated = allCandidates
    .filter((p) => p.rating < wonPlayer.rating)
    .sort((a, b) => a.rating - b.rating);
  const bucket =
    sameGroupLower.length > 0
      ? sameGroupLower
      : sameGroup.length > 0
        ? [...sameGroup].sort((a, b) => a.rating - b.rating)
        : lowerRated.length > 0
          ? lowerRated
          : allCandidates;

  if (bucket.length > 0) {
    // Pick from the lower-rated end of the bucket so upcoming star rounds remain intact
    const picked = bucket[Math.floor(Math.random() * Math.min(2, bucket.length))];
    const lowerRating = Math.max(72, Math.min(picked.rating, wonPlayer.rating - 4));
    return {
      ...picked,
      rating: lowerRating,
      basePrice: Math.max(2_000_000, Math.round((picked.basePrice * 0.65) / 1_000_000) * 1_000_000),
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
    basePrice: 2_000_000,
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
    const price = Math.min(candidate.basePrice, 4_000_000);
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

export interface AuctionDealAwards {
  smartestDeal: AuctionWonPlayer | null;
  mostExpensiveDeal: AuctionWonPlayer | null;
}

export function computeAuctionDealAwards(
  userSquad: AuctionWonPlayer[],
  opponentSquad: AuctionWonPlayer[],
): AuctionDealAwards {
  const paid = [...userSquad, ...opponentSquad].filter((p) => p.paidPrice > 0);
  if (paid.length === 0) {
    return { smartestDeal: null, mostExpensiveDeal: null };
  }

  let smartestDeal = paid[0];
  let bestRatio = smartestDeal.rating / Math.max(0.5, smartestDeal.paidPrice / 1_000_000);

  let mostExpensiveDeal = paid[0];

  for (let i = 1; i < paid.length; i += 1) {
    const p = paid[i];
    const ratio = p.rating / Math.max(0.5, p.paidPrice / 1_000_000);
    if (ratio > bestRatio || (ratio === bestRatio && p.rating > smartestDeal.rating)) {
      bestRatio = ratio;
      smartestDeal = p;
    }
    if (
      p.paidPrice > mostExpensiveDeal.paidPrice ||
      (p.paidPrice === mostExpensiveDeal.paidPrice && p.rating > mostExpensiveDeal.rating)
    ) {
      mostExpensiveDeal = p;
    }
  }

  return { smartestDeal, mostExpensiveDeal };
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
