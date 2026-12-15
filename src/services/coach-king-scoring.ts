/**
 * King of Coaches — pure rules: prices, squad checks, and match points.
 * No I/O, so the budget and the scoring table stay unit-testable.
 */

/** Fresh weekly squad budget. Caps at 100M every gameweek — never grows. Stored in hundredths of a million (100 = 1M, 25 = 0.25M). */
export const CK_START_BALANCE_MILLI = 10000;
export const CK_WEEKLY_BUDGET_MILLI = CK_START_BALANCE_MILLI;
/** @deprecated Points no longer buy budget; kept so old imports compile. */
export const CK_POINT_CASH_MILLI = 0;

export type CkLine = 'GK' | 'DEF' | 'MID' | 'FWD';
export type CkPriceKind = CkLine | 'COACH';

export type CkFormation = '4-3-3' | '4-4-2' | '3-5-2' | '4-2-3-1';

export const CK_FORMATIONS: readonly CkFormation[] = ['4-3-3', '4-4-2', '3-5-2', '4-2-3-1'] as const;

export const CK_DEFAULT_FORMATION: CkFormation = '4-3-3';

export type CkSlotSpec = {
  readonly key: string;
  readonly line: CkLine;
  readonly label: string;
};

/** All pitch slot specs across the 4 supported formations. */
export const COACH_KING_ALL_SLOTS: readonly CkSlotSpec[] = [
  { key: 'lw', line: 'FWD', label: 'LW' },
  { key: 'st', line: 'FWD', label: 'ST' },
  { key: 'st1', line: 'FWD', label: 'ST' },
  { key: 'st2', line: 'FWD', label: 'ST' },
  { key: 'rw', line: 'FWD', label: 'RW' },
  { key: 'am', line: 'MID', label: 'AM' },
  { key: 'lm', line: 'MID', label: 'LM' },
  { key: 'cm1', line: 'MID', label: 'CM' },
  { key: 'cm2', line: 'MID', label: 'CM' },
  { key: 'cm3', line: 'MID', label: 'CM' },
  { key: 'rm', line: 'MID', label: 'RM' },
  { key: 'dm1', line: 'MID', label: 'DM' },
  { key: 'dm2', line: 'MID', label: 'DM' },
  { key: 'lb', line: 'DEF', label: 'LB' },
  { key: 'cb1', line: 'DEF', label: 'CB' },
  { key: 'cb2', line: 'DEF', label: 'CB' },
  { key: 'cb3', line: 'DEF', label: 'CB' },
  { key: 'rb', line: 'DEF', label: 'RB' },
  { key: 'gk', line: 'GK', label: 'GK' },
] as const;

export const CK_FORMATION_KEYS: Record<CkFormation, readonly string[]> = {
  '4-3-3': ['lw', 'st', 'rw', 'cm1', 'cm2', 'cm3', 'lb', 'cb1', 'cb2', 'rb', 'gk'],
  '4-4-2': ['st1', 'st2', 'lm', 'cm1', 'cm2', 'rm', 'lb', 'cb1', 'cb2', 'rb', 'gk'],
  '3-5-2': ['st1', 'st2', 'lm', 'cm1', 'cm2', 'cm3', 'rm', 'cb1', 'cb2', 'cb3', 'gk'],
  '4-2-3-1': ['st', 'lw', 'am', 'rw', 'dm1', 'dm2', 'lb', 'cb1', 'cb2', 'rb', 'gk'],
};

/** Default 4-3-3 slots kept exported for backwards compatibility. */
export const COACH_KING_SLOTS = [
  { key: 'lw', line: 'FWD', label: 'LW' },
  { key: 'st', line: 'FWD', label: 'ST' },
  { key: 'rw', line: 'FWD', label: 'RW' },
  { key: 'cm1', line: 'MID', label: 'CM' },
  { key: 'cm2', line: 'MID', label: 'CM' },
  { key: 'cm3', line: 'MID', label: 'CM' },
  { key: 'lb', line: 'DEF', label: 'LB' },
  { key: 'cb1', line: 'DEF', label: 'CB' },
  { key: 'cb2', line: 'DEF', label: 'CB' },
  { key: 'rb', line: 'DEF', label: 'RB' },
  { key: 'gk', line: 'GK', label: 'GK' },
] as const;

export type CkSlotKey = (typeof COACH_KING_ALL_SLOTS)[number]['key'];

export function isCoachKingFormation(value: unknown): value is CkFormation {
  return typeof value === 'string' && (CK_FORMATIONS as readonly string[]).includes(value);
}

export function normalizeCoachKingFormation(value: unknown): CkFormation {
  return isCoachKingFormation(value) ? value : CK_DEFAULT_FORMATION;
}

export function coachKingFormationSlots(formation: CkFormation = CK_DEFAULT_FORMATION): readonly CkSlotSpec[] {
  const keys = CK_FORMATION_KEYS[formation] ?? CK_FORMATION_KEYS[CK_DEFAULT_FORMATION];
  return keys.map((key) => COACH_KING_ALL_SLOTS.find((slot) => slot.key === key)!);
}

/**
 * Positions that may fill each pitch slot. Strikers are stored as CF or ST
 * (SS stays with the 9 so a second striker is still pickable). Midfield slots
 * accept CM/AM/DM (plus LM/RM where available) so every formation is fillable
 * from the daily playing pool.
 */
export const CK_SLOT_POSITIONS: Record<string, readonly string[]> = {
  lw: ['LW'],
  st: ['CF', 'ST', 'SS'],
  st1: ['CF', 'ST', 'SS'],
  st2: ['CF', 'ST', 'SS'],
  rw: ['RW'],
  am: ['AM', 'CM', 'DM'],
  lm: ['LM', 'CM', 'AM', 'DM'],
  cm1: ['CM', 'AM', 'DM'],
  cm2: ['CM', 'AM', 'DM'],
  cm3: ['CM', 'AM', 'DM'],
  rm: ['RM', 'CM', 'AM', 'DM'],
  dm1: ['DM', 'CM', 'AM'],
  dm2: ['DM', 'CM', 'AM'],
  lb: ['LB'],
  cb1: ['CB'],
  cb2: ['CB'],
  cb3: ['CB'],
  rb: ['RB'],
  gk: ['GK'],
};

/** At most this many players from one club in a lineup. */
export const CK_CLUB_LIMIT = 3;

export function coachKingSlot(slotKey: string, formation?: CkFormation): CkSlotSpec | null {
  if (formation) {
    const allowedKeys = CK_FORMATION_KEYS[formation];
    if (!allowedKeys.includes(slotKey)) return null;
  }
  return COACH_KING_ALL_SLOTS.find((slot) => slot.key === slotKey) ?? null;
}

export function coachKingSlotAccepts(slotKey: string, position: string | null | undefined): boolean {
  const allowed = CK_SLOT_POSITIONS[slotKey];
  if (!allowed) return false;
  const code = (position ?? '').trim().toUpperCase();
  return allowed.includes(code);
}

export function formatCoachKingMoney(milli: number): string {
  const rounded = Math.round(milli);
  if (rounded > 0 && rounded < 25) {
    return `${rounded * 10}K`;
  }
  const millions = rounded / 100;
  const text = Number.isInteger(millions) ? String(millions) : String(Number(millions.toFixed(2)));
  return `${text}M`;
}

export function coachKingRemainingMilli(balanceMilli: number, spentMilli: number): number {
  return balanceMilli - spentMilli;
}

/**
 * Each new week the bank resets to 100M. Fantasy points are ranking only —
 * they never raise the budget above the weekly cap.
 */
export function coachKingNextBalanceMilli(_balanceMilli?: number, _points?: number): number {
  return CK_WEEKLY_BUDGET_MILLI;
}

export type CkSquadIssue =
  | 'INCOMPLETE'
  | 'DUPLICATE_PLAYER'
  | 'BAD_SLOT'
  | 'WRONG_LINE'
  | 'BUDGET'
  | 'CLUB_LIMIT'
  | 'MISSING_COACH'
  | 'MATCH_STARTED';

export type CkDraftSlot = {
  slotKey: string;
  playerId: string;
  line: CkLine;
  teamId: number;
  priceMilli: number;
};

export function inspectCoachKingSquad(input: {
  slots: CkDraftSlot[];
  formation?: CkFormation;
  coachPriceMilli: number | null;
  coachTeamId: number | null;
  balanceMilli: number;
  startedTeamIds: ReadonlySet<number>;
  /** Draft saves may be short of 11. Confirm requires the full XI and a coach. */
  requireComplete: boolean;
}): { ok: true; spentMilli: number } | { ok: false; code: CkSquadIssue } {
  const formation = normalizeCoachKingFormation(input.formation);
  const expectedSlots = coachKingFormationSlots(formation);
  if (input.requireComplete && (input.coachPriceMilli == null || input.coachTeamId == null)) {
    return { ok: false, code: 'MISSING_COACH' };
  }
  if (input.requireComplete && input.slots.length !== expectedSlots.length) {
    return { ok: false, code: 'INCOMPLETE' };
  }

  const seenSlots = new Set<string>();
  const seenPlayers = new Set<string>();
  const perClub = new Map<number, number>();
  let spent = input.coachPriceMilli ?? 0;

  for (const slot of input.slots) {
    const spec = coachKingSlot(slot.slotKey, formation);
    if (!spec || seenSlots.has(slot.slotKey)) return { ok: false, code: 'BAD_SLOT' };
    seenSlots.add(slot.slotKey);
    if (slot.line !== spec.line) return { ok: false, code: 'WRONG_LINE' };
    if (seenPlayers.has(slot.playerId)) return { ok: false, code: 'DUPLICATE_PLAYER' };
    seenPlayers.add(slot.playerId);
    const fromClub = (perClub.get(slot.teamId) ?? 0) + 1;
    if (fromClub > CK_CLUB_LIMIT) return { ok: false, code: 'CLUB_LIMIT' };
    perClub.set(slot.teamId, fromClub);
    if (input.startedTeamIds.has(slot.teamId)) return { ok: false, code: 'MATCH_STARTED' };
    spent += slot.priceMilli;
  }

  if (input.requireComplete && seenSlots.size !== expectedSlots.length) {
    return { ok: false, code: 'INCOMPLETE' };
  }
  if (input.coachTeamId != null && input.startedTeamIds.has(input.coachTeamId)) {
    return { ok: false, code: 'MATCH_STARTED' };
  }
  if (spent > input.balanceMilli) return { ok: false, code: 'BUDGET' };
  return { ok: true, spentMilli: spent };
}

export type CkStatLine = {
  minutes: number;
  goals: number;
  assists: number;
  yellows: number;
  reds: number;
  ownGoals: number;
  teamConceded: number | null;
};

export function computeCoachKingPoints(line: CkLine, stats: CkStatLine): { points: number; cleanSheet: boolean } {
  const cleanSheet = (line === 'DEF' || line === 'GK') && stats.minutes >= 60 && stats.teamConceded === 0;
  const goalValue = line === 'FWD' ? 4 : line === 'MID' ? 5 : 6;
  let points = 0;
  if (stats.minutes > 0) points += 1;
  if (stats.minutes >= 60) points += 1;
  points += stats.goals * goalValue;
  points += stats.assists * 3;
  if (cleanSheet) points += 4;
  points -= stats.yellows;
  points -= stats.reds * 3;
  points -= stats.ownGoals * 2;
  return { points, cleanSheet };
}

export type CkMatchResult = 'WIN' | 'DRAW' | 'LOSS';

export function coachKingResultPoints(result: CkMatchResult): number {
  if (result === 'WIN') return 3;
  if (result === 'DRAW') return 1;
  return 0;
}

export function coachKingMatchResult(teamGoals: number, conceded: number): CkMatchResult {
  if (teamGoals > conceded) return 'WIN';
  if (teamGoals === conceded) return 'DRAW';
  return 'LOSS';
}

type CkEvent = {
  playerId?: number | null;
  extraPlayers?: number[] | null;
  eventType?: { id?: number | null; subTypeName?: string | null } | null;
};

type CkMember = {
  id: number;
  athleteId?: number | null;
  stats?: Array<{ type?: number | null; value?: string | number | null }> | null;
};

type CkLineupMember = { id: number; status?: number | null; stats?: CkMember['stats'] };

export type CkScorableGame = {
  members?: CkMember[] | null;
  events?: CkEvent[] | null;
  homeCompetitor?: { id?: number; score?: number | null; lineups?: { members?: CkLineupMember[] | null } | null } | null;
  awayCompetitor?: { id?: number; score?: number | null; lineups?: { members?: CkLineupMember[] | null } | null } | null;
};

const GOAL = 1;
const YELLOW = 2;
const RED = 3;
const MINUTES_STAT = 30;
const STARTER = new Set([0, 1]);

function readMinutes(stats: CkMember['stats']): number | null {
  for (const row of stats ?? []) {
    if (row?.type !== MINUTES_STAT) continue;
    const match = String(row.value ?? '').match(/\d+/);
    if (match) return Number(match[0]) || 0;
  }
  return null;
}

function blank(): CkStatLine {
  return { minutes: 0, goals: 0, assists: 0, yellows: 0, reds: 0, ownGoals: 0, teamConceded: null };
}

/**
 * Per-athlete line from one 365 game. Own goals are not goals. Missing minutes
 * fall back to 90 for a starter and 1 for a substitute who actually came on.
 */
export function extractCoachKingStats(game: CkScorableGame): Map<number, CkStatLine> {
  const athleteByMember = new Map<number, number>();
  for (const member of game.members ?? []) {
    if (member.athleteId != null && member.athleteId > 0) athleteByMember.set(member.id, member.athleteId);
  }

  const sideOfMember = new Map<number, 'home' | 'away'>();
  const minutesOfMember = new Map<number, number | null>();
  const roleOfMember = new Map<number, 'STARTED' | 'BENCH' | 'OTHER'>();

  const takeSide = (side: 'home' | 'away', members: CkLineupMember[] | null | undefined) => {
    for (const member of members ?? []) {
      sideOfMember.set(member.id, side);
      const mins = readMinutes(member.stats);
      if (mins != null) minutesOfMember.set(member.id, mins);
      const status = member.status ?? -1;
      if (STARTER.has(status)) roleOfMember.set(member.id, 'STARTED');
      else if (status === 2) roleOfMember.set(member.id, 'BENCH');
      else roleOfMember.set(member.id, 'OTHER');
    }
  };
  takeSide('home', game.homeCompetitor?.lineups?.members);
  takeSide('away', game.awayCompetitor?.lineups?.members);

  for (const member of game.members ?? []) {
    if (minutesOfMember.has(member.id)) continue;
    const mins = readMinutes(member.stats);
    if (mins != null) minutesOfMember.set(member.id, mins);
  }

  const involved = new Set<number>();
  const stats = new Map<number, CkStatLine>();
  const lineFor = (athleteId: number) => {
    const current = stats.get(athleteId);
    if (current) return current;
    const created = blank();
    stats.set(athleteId, created);
    return created;
  };

  for (const event of game.events ?? []) {
    const typeId = event.eventType?.id ?? null;
    const ownGoal = typeId === GOAL && /own\s*goal/i.test(event.eventType?.subTypeName ?? '');
    const memberIds = [event.playerId, ...(event.extraPlayers ?? [])].filter((id): id is number => id != null);
    if (typeId === 4 || typeId === 1000) {
      for (const id of memberIds) involved.add(id);
    }

    const athlete = event.playerId != null ? athleteByMember.get(event.playerId) : undefined;
    if (athlete == null) continue;
    const line = lineFor(athlete);
    if (typeId === GOAL && ownGoal) line.ownGoals += 1;
    else if (typeId === GOAL) line.goals += 1;
    else if (typeId === YELLOW) line.yellows += 1;
    else if (typeId === RED) line.reds += 1;

    if (typeId === GOAL && !ownGoal) {
      const assistMember = event.extraPlayers?.[0];
      const assister = assistMember != null ? athleteByMember.get(assistMember) : undefined;
      if (assister != null && assister !== athlete) lineFor(assister).assists += 1;
    }
  }

  const homeScore = game.homeCompetitor?.score;
  const awayScore = game.awayCompetitor?.score;
  const concededFor = (side: 'home' | 'away'): number | null => {
    if (typeof homeScore !== 'number' || typeof awayScore !== 'number') return null;
    return side === 'home' ? awayScore : homeScore;
  };

  const seen = new Set<number>();
  for (const [memberId, athleteId] of athleteByMember) {
    if (seen.has(athleteId)) continue;
    const role = roleOfMember.get(memberId);
    const cameOn = role === 'BENCH' && involved.has(memberId);
    if (role !== 'STARTED' && !cameOn && !stats.has(athleteId)) continue;
    seen.add(athleteId);
    const line = lineFor(athleteId);
    const parsed = minutesOfMember.get(memberId);
    if (parsed != null) line.minutes = parsed;
    else if (role === 'STARTED') line.minutes = 90;
    else if (cameOn) line.minutes = 1;
    const side = sideOfMember.get(memberId);
    line.teamConceded = side ? concededFor(side) : null;
  }

  return stats;
}
