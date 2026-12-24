/**
 * Real-Time Auction Socket Client (`/auction` namespace)
 * Handles live matchmaking, private room sync, bidding, and server-authoritative match results.
 */

import { io, type Socket } from 'socket.io-client';
import { getWsUrl } from '../config/api.config';
import type {
  AuctionMode,
  AuctionPlayer,
  AuctionSimulationResult,
  AuctionWonPlayer,
} from '../components/player-auction/auctionTypes';

export interface LiveMatchedPayload {
  sessionId: string;
  mode: AuctionMode;
  yourUserId: string;
  opponent: { userId: string; name: string; avatar: string | null };
  pool: AuctionPlayer[];
  initialBudget: number;
  durationMinutes: number;
}

export interface LiveRoundStartPayload {
  sessionId: string;
  roundIdx: number;
  player: AuctionPlayer;
  basePrice: number;
  minInc: number;
  secondsLeft: number;
  budgets: Record<string, number>;
  squadCounts: Record<string, number>;
}

export interface LiveBidUpdatePayload {
  sessionId: string;
  roundIdx: number;
  currentBid: number;
  highestBidderId: string;
  highestBidderName: string;
  secondsLeft: number;
}

export interface LiveTickPayload {
  sessionId: string;
  roundIdx: number;
  secondsLeft: number;
}

export interface LiveRoundSettledPayload {
  sessionId: string;
  roundIdx: number;
  winnerId: string | null;
  soldPrice: number;
  player: AuctionPlayer;
  budgets: Record<string, number>;
  squads: Record<string, Array<AuctionPlayer & { paidPrice: number }>>;
}

export interface LiveMatchCompletePayload {
  sessionId: string;
  userSquad: AuctionWonPlayer[];
  opponentSquad: AuctionWonPlayer[];
  userBudget: number;
  opponentBudget: number;
  simulation: AuctionSimulationResult;
}

class AuctionSocketClient {
  private socket: Socket | null = null;

  connect(): Socket {
    if (this.socket?.connected) return this.socket;
    if (!this.socket) {
      this.socket = io(`${getWsUrl()}/auction`, {
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: 5,
        reconnectionDelay: 1000,
      });
    } else {
      this.socket.connect();
    }
    return this.socket;
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
  }

  findMatch(params: {
    userId: string;
    name: string;
    avatar: string | null;
    matchId: string;
    fixtureId: number;
    homeTeamId?: number;
    awayTeamId?: number;
    homeName: string;
    awayName: string;
    budgetMillions: number;
    durationMinutes: number;
    lang: 'ar' | 'en';
  }): void {
    const s = this.connect();
    s.emit('auction:find_match', params);
  }

  cancelMatch(): void {
    this.socket?.emit('auction:cancel_match');
  }

  joinRoom(params: {
    roomCode: string;
    userId: string;
    name: string;
    avatar?: string | null;
    homeTeamId?: number;
    awayTeamId?: number;
    homeName?: string;
    awayName?: string;
    budgetMillions?: number;
    durationMinutes?: number;
    lang?: 'ar' | 'en';
  }): void {
    const s = this.connect();
    s.emit('auction:join_room', params);
  }

  sendBid(sessionId: string, roundIdx: number, amount: number): void {
    this.socket?.emit('auction:bid', { sessionId, roundIdx, amount });
  }

  sendPass(sessionId: string, roundIdx: number): void {
    this.socket?.emit('auction:pass', { sessionId, roundIdx });
  }

  on<T>(event: string, cb: (payload: T) => void): () => void {
    const s = this.connect();
    s.on(event, cb as (...args: unknown[]) => void);
    return () => {
      s.off(event, cb as (...args: unknown[]) => void);
    };
  }
}

export const auctionSocket = new AuctionSocketClient();
