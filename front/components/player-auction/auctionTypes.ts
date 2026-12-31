export type AuctionMode = 'real' | 'ai';

export type AuctionPositionSlot =
  | 'GK'
  | 'LB'
  | 'CB'
  | 'RB'
  | 'CM'
  | 'LW'
  | 'ST'
  | 'RW';

export type AuctionPositionGroup = 'GK' | 'DEF' | 'MID' | 'FWD';

export interface AuctionPlayer {
  id: string;
  name: string;
  nameAr: string;
  number: number;
  position: AuctionPositionSlot;
  group: AuctionPositionGroup;
  rating: number; // 70 - 96
  basePrice: number;
  photo: string | null;
  photoCutout?: string | null;
  teamId?: number;
  teamName?: string;
  teamLogo?: string | null;
  isMystery?: boolean;
  mysteryLabelAr?: string;
  mysteryLabelEn?: string;
}

export interface AuctionWonPlayer extends AuctionPlayer {
  paidPrice: number;
  wonBy: 'user' | 'opponent';
}

export interface AuctionMatchContext {
  matchId: string;
  homeTeamId?: number;
  awayTeamId?: number;
  homeName: string;
  awayName: string;
  homeLogo?: string | null;
  awayLogo?: string | null;
  timeLabel?: string;
}

export interface SimEvent {
  minute: number;
  title: string;
  subtitle: string;
  isGoal?: boolean;
  scorerSide?: 'user' | 'opponent';
}

export interface SquadBreakdown {
  overall: number; // 0 - 100
  attack: number;
  midfield: number;
  defense: number;
  formation: string;
  tacticalTagAr: string;
  tacticalTagEn: string;
  topPlayers: AuctionPlayer[];
}

export interface AuctionSimulationResult {
  userScore: number;
  opponentScore: number;
  winner: 'user' | 'opponent' | 'draw';
  events: SimEvent[];
  userBreakdown: SquadBreakdown;
  opponentBreakdown: SquadBreakdown;
}

export const BASE_BUDGET_REFERENCE = 100_000_000;
export const INITIAL_BUDGET = 300_000_000;
export const SQUAD_TARGET_SIZE = 11;
export const MIN_BID_INCREMENT = 1_000_000;
