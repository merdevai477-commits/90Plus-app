/**
 * Real-Time Auction Gateway (Socket.IO `/auction` namespace)
 *
 * Handles:
 * 1. Public Matchmaking Queue (`auction:find_match` / `auction:cancel_match`)
 *    - Pairs two real players searching for an auction match.
 *    - Client falls back to Real AI if no opponent is found within timeout.
 * 2. Private Room Live Sync (`auction:join_room`)
 *    - Synchronizes Host and Guest in a real-time server-authoritative auction.
 *    - If one player disconnects mid-game, AI seamlessly takes over their slot.
 * 3. Server-Authoritative Bidding, Simulation, and Ranking (3 / 1 / 0 pts).
 */

import type { Namespace, Server, Socket } from 'socket.io';
import { logger } from '../utils/logger';
import {
  getAuctionMatchPlayers,
  recordAuctionMatchResult,
  type AuctionLang,
  type AuctionPlayerDTO,
} from './player-auction.service';

const SQUAD_TARGET_SIZE = 11;
const BASE_BUDGET_REFERENCE = 100_000_000;
const INITIAL_BUDGET = 300_000_000;
const MIN_BID_INCREMENT = 1_000_000;

interface AuctionParticipant {
  userId: string;
  name: string;
  avatar: string | null;
  socketId: string | null;
  budget: number;
  squad: Array<AuctionPlayerDTO & { paidPrice: number }>;
  isAi: boolean;
}

interface QueueEntry {
  socketId: string;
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
  lang: AuctionLang;
  enqueuedAt: number;
}

interface SimEvent {
  minute: number;
  type: 'goal' | 'save' | 'chance';
  side: 'user' | 'opponent';
  playerName: string;
  text: string;
}

interface LiveAuctionSession {
  sessionId: string;
  roomCode?: string;
  matchTitle: string;
  lang: AuctionLang;
  initialBudget: number;
  roundSeconds: number;
  minInc: number;
  budgetScale: number;
  pool: AuctionPlayerDTO[];
  p1: AuctionParticipant;
  p2: AuctionParticipant | null;
  roundIdx: number;
  currentBid: number;
  highestBidderId: string | null;
  passedUserIds: Set<string>;
  secondsLeft: number;
  status: 'waiting_peer' | 'bidding' | 'finished';
  tickTimer: NodeJS.Timeout | null;
  advanceTimer: NodeJS.Timeout | null;
  peerWaitTimer: NodeJS.Timeout | null;
}

function makeRoomName(sessionId: string): string {
  return `auction:${sessionId}`;
}

function computeServerAiBid(params: {
  player: AuctionPlayerDTO;
  currentBid: number;
  minInc: number;
  aiBudget: number;
  aiSquadCount: number;
  budgetScale: number;
}): number | null {
  if (params.aiSquadCount >= SQUAD_TARGET_SIZE) return null;
  const remainingSlots = Math.max(1, SQUAD_TARGET_SIZE - params.aiSquadCount);
  const reserve = (remainingSlots - 1) * params.minInc;
  const maxAffordable = params.aiBudget - reserve;
  if (maxAffordable < params.currentBid + params.minInc) return null;

  const ratingFactor = Math.max(0.7, (params.player.rating - 68) / 22);
  const fairValue = Math.round(params.player.basePrice * params.budgetScale * (1.15 + ratingFactor * 0.6));
  if (params.currentBid + params.minInc > fairValue) return null;

  // 75% chance to bid if within fair value
  if (Math.random() > 0.78) return null;
  return params.currentBid + params.minInc;
}

function simulateServerMatch(
  p1Squad: Array<AuctionPlayerDTO & { paidPrice: number }>,
  p2Squad: Array<AuctionPlayerDTO & { paidPrice: number }>,
  lang: AuctionLang,
  p1Budget: number,
  p2Budget: number,
  initialBudget: number,
): {
  p1Score: number;
  p2Score: number;
  winnerSide: 'p1' | 'p2' | 'draw';
  p1Strength: number;
  p2Strength: number;
  events: SimEvent[];
} {
  const avg = (list: AuctionPlayerDTO[], fallback = 74) =>
    list.length > 0 ? list.reduce((s, p) => s + p.rating, 0) / list.length : fallback;

  const computePower = (squad: AuctionPlayerDTO[], budget: number) => {
    const overall = avg(squad, 74);
    const attack = avg(squad.filter((p) => p.group === 'FWD'), overall);
    const midfield = avg(squad.filter((p) => p.group === 'MID'), overall);
    const defense = avg(squad.filter((p) => p.group === 'DEF' || p.group === 'GK'), overall);
    const budgetBonus = Math.min(0.6, (Math.max(0, budget) / Math.max(1, initialBudget)) * 0.6);
    return overall * 0.55 + attack * 0.2 + midfield * 0.15 + defense * 0.1 + budgetBonus;
  };

  const p1Power = computePower(p1Squad, p1Budget);
  const p2Power = computePower(p2Squad, p2Budget);

  const p1Strength = Math.max(52, Math.min(96, Math.round(p1Power)));
  const p2Strength = Math.max(52, Math.min(96, Math.round(p2Power)));

  // Stronger squad takes priority: small match-day variance only affects nearly equal squads
  const rawDiff = p1Power - p2Power;
  const swing = (Math.random() - 0.5) * 1.2;
  const diff = Math.abs(rawDiff) >= 1.5 ? rawDiff : rawDiff + swing;

  const pickOne = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
  let p1Score: number;
  let p2Score: number;

  if (Math.abs(diff) < 0.85) {
    const tied = pickOne([0, 1, 1, 2, 2] as const);
    p1Score = tied;
    p2Score = tied;
  } else {
    const absDiff = Math.abs(diff);
    const winnerGoals =
      absDiff >= 8
        ? pickOne([3, 3, 4] as const)
        : absDiff >= 4
          ? pickOne([2, 3, 3] as const)
          : pickOne([1, 2, 2, 3] as const);
    const loserGoals =
      absDiff >= 7
        ? pickOne([0, 0, 1] as const)
        : absDiff >= 3.5
          ? pickOne([0, 1, 1] as const)
          : winnerGoals >= 3
            ? pickOne([1, 2] as const)
            : winnerGoals === 2
              ? pickOne([0, 1] as const)
              : 0;

    if (diff > 0) {
      p1Score = winnerGoals;
      p2Score = Math.min(loserGoals, winnerGoals - 1);
    } else {
      p2Score = winnerGoals;
      p1Score = Math.min(loserGoals, winnerGoals - 1);
    }
  }

  const winnerSide: 'p1' | 'p2' | 'draw' =
    p1Score > p2Score ? 'p1' : p2Score > p1Score ? 'p2' : 'draw';

  const events: SimEvent[] = [];
  const pickName = (squad: AuctionPlayerDTO[], fallback: string) => {
    const attackers = squad.filter((p) => p.group === 'FWD' || p.group === 'MID');
    const src = attackers.length > 0 ? attackers : squad;
    if (src.length === 0) return fallback;
    const p = src[Math.floor(Math.random() * src.length)];
    return lang === 'ar' ? p.nameAr : p.name;
  };

  for (let i = 0; i < p1Score; i += 1) {
    const name = pickName(p1Squad, 'Player');
    events.push({
      minute: 12 + Math.floor(Math.random() * 75),
      type: 'goal',
      side: 'user',
      playerName: name,
      text: lang === 'ar' ? `هدف! ${name} يسجل` : `GOAL! ${name} scores`,
    });
  }
  for (let i = 0; i < p2Score; i += 1) {
    const name = pickName(p2Squad, 'Opponent');
    events.push({
      minute: 12 + Math.floor(Math.random() * 75),
      type: 'goal',
      side: 'opponent',
      playerName: name,
      text: lang === 'ar' ? `هدف! ${name} يسجل` : `GOAL! ${name} scores`,
    });
  }
  events.sort((a, b) => a.minute - b.minute);

  return { p1Score, p2Score, winnerSide, p1Strength, p2Strength, events };
}

export class AuctionGateway {
  private static nsp: Namespace | null = null;
  private static queue: QueueEntry[] = [];
  private static sessions = new Map<string, LiveAuctionSession>();
  private static socketToSession = new Map<string, string>();

  static attach(io: Server): void {
    if (this.nsp) return;
    this.nsp = io.of('/auction');

    this.nsp.on('connection', (socket: Socket) => {
      logger.debug(`[AuctionWS] Client connected: ${socket.id}`);

      socket.on('auction:find_match', (payload: Omit<QueueEntry, 'socketId' | 'enqueuedAt'>) => {
        void this.handleFindMatch(socket, payload);
      });

      socket.on('auction:cancel_match', () => {
        this.removeFromQueue(socket.id);
      });

      socket.on(
        'auction:join_room',
        (payload: {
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
          lang?: AuctionLang;
        }) => {
          void this.handleJoinRoom(socket, payload);
        },
      );

      socket.on('auction:bid', (payload: { sessionId: string; roundIdx: number; amount: number }) => {
        this.handleBid(socket, payload);
      });

      socket.on('auction:pass', (payload: { sessionId: string; roundIdx: number }) => {
        this.handlePass(socket, payload);
      });

      socket.on('disconnect', () => {
        this.handleDisconnect(socket);
      });
    });

    logger.info('✅ AuctionGateway attached at /auction');
  }

  private static removeFromQueue(socketId: string): void {
    this.queue = this.queue.filter((q) => q.socketId !== socketId);
  }

  private static async handleFindMatch(
    socket: Socket,
    payload: Omit<QueueEntry, 'socketId' | 'enqueuedAt'>,
  ): Promise<void> {
    if (!payload?.userId) return;
    this.removeFromQueue(socket.id);

    // Prefer matching on the same matchId, else pair with any waiting real player
    const peerIdx = this.queue.findIndex(
      (q) => q.userId !== payload.userId && q.socketId !== socket.id && q.matchId === payload.matchId,
    );
    const anyIdx =
      peerIdx >= 0
        ? peerIdx
        : this.queue.findIndex((q) => q.userId !== payload.userId && q.socketId !== socket.id);

    if (anyIdx < 0) {
      this.queue.push({
        ...payload,
        socketId: socket.id,
        enqueuedAt: Date.now(),
      });
      socket.emit('auction:searching', { queued: true });
      return;
    }

    const peer = this.queue.splice(anyIdx, 1)[0];
    const peerSocket = this.nsp?.sockets.get(peer.socketId);
    if (!peerSocket) {
      // Peer disconnected; enqueue current player
      this.queue.push({
        ...payload,
        socketId: socket.id,
        enqueuedAt: Date.now(),
      });
      return;
    }

    const sessionId = `mm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const budgetM = payload.budgetMillions || 300;
    const durationMin = payload.durationMinutes || 2;
    const initialBudget =
      budgetM === 100 || budgetM === 200 || budgetM === 300 ? budgetM * 1_000_000 : INITIAL_BUDGET;
    const budgetScale = initialBudget / BASE_BUDGET_REFERENCE;
    const minInc = Math.max(MIN_BID_INCREMENT, Math.round(MIN_BID_INCREMENT * budgetScale));
    const roundSeconds = Math.max(6, Math.min(16, Math.round((durationMin * 60) / SQUAD_TARGET_SIZE)));

    const pool = await getAuctionMatchPlayers({
      fixtureId: peer.fixtureId || payload.fixtureId || 0,
      homeTeamId: peer.homeTeamId ?? payload.homeTeamId,
      awayTeamId: peer.awayTeamId ?? payload.awayTeamId,
      homeName: peer.homeName || payload.homeName,
      awayName: peer.awayName || payload.awayName,
      lang: peer.lang || payload.lang || 'ar',
    });

    const session: LiveAuctionSession = {
      sessionId,
      matchTitle: `${peer.homeName} VS ${peer.awayName}`,
      lang: peer.lang || 'ar',
      initialBudget,
      roundSeconds,
      minInc,
      budgetScale,
      pool,
      p1: {
        userId: peer.userId,
        name: peer.name,
        avatar: peer.avatar ?? null,
        socketId: peer.socketId,
        budget: initialBudget,
        squad: [],
        isAi: false,
      },
      p2: {
        userId: payload.userId,
        name: payload.name,
        avatar: payload.avatar ?? null,
        socketId: socket.id,
        budget: initialBudget,
        squad: [],
        isAi: false,
      },
      roundIdx: 0,
      currentBid: 0,
      highestBidderId: null,
      passedUserIds: new Set(),
      secondsLeft: roundSeconds,
      status: 'bidding',
      tickTimer: null,
      advanceTimer: null,
      peerWaitTimer: null,
    };

    this.sessions.set(sessionId, session);
    this.socketToSession.set(peer.socketId, sessionId);
    this.socketToSession.set(socket.id, sessionId);

    const roomName = makeRoomName(sessionId);
    await peerSocket.join(roomName);
    await socket.join(roomName);

    peerSocket.emit('auction:matched', {
      sessionId,
      mode: 'real',
      yourUserId: peer.userId,
      opponent: { userId: payload.userId, name: payload.name, avatar: payload.avatar ?? null },
      pool,
      initialBudget,
      durationMinutes: durationMin,
    });

    socket.emit('auction:matched', {
      sessionId,
      mode: 'real',
      yourUserId: payload.userId,
      opponent: { userId: peer.userId, name: peer.name, avatar: peer.avatar ?? null },
      pool,
      initialBudget,
      durationMinutes: durationMin,
    });

    setTimeout(() => {
      this.startRound(sessionId);
    }, 600);
  }

  private static async handleJoinRoom(
    socket: Socket,
    payload: {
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
      lang?: AuctionLang;
    },
  ): Promise<void> {
    const code = (payload.roomCode || '').replace(/^#/, '').trim().toUpperCase();
    if (!code || !payload.userId) return;

    const sessionId = `room-${code}`;
    const roomName = makeRoomName(sessionId);
    await socket.join(roomName);
    this.socketToSession.set(socket.id, sessionId);

    let session = this.sessions.get(sessionId);
    if (!session) {
      const budgetM = payload.budgetMillions || 300;
      const durationMin = payload.durationMinutes || 2;
      const initialBudget =
        budgetM === 100 || budgetM === 200 || budgetM === 300 ? budgetM * 1_000_000 : INITIAL_BUDGET;
      const budgetScale = initialBudget / BASE_BUDGET_REFERENCE;
      const minInc = Math.max(MIN_BID_INCREMENT, Math.round(MIN_BID_INCREMENT * budgetScale));
      const roundSeconds = Math.max(6, Math.min(16, Math.round((durationMin * 60) / SQUAD_TARGET_SIZE)));

      const pool = await getAuctionMatchPlayers({
        fixtureId: 0,
        homeTeamId: payload.homeTeamId,
        awayTeamId: payload.awayTeamId,
        homeName: payload.homeName,
        awayName: payload.awayName,
        lang: payload.lang || 'ar',
      });

      session = {
        sessionId,
        roomCode: code,
        matchTitle: `${payload.homeName || 'Team A'} VS ${payload.awayName || 'Team B'}`,
        lang: payload.lang || 'ar',
        initialBudget,
        roundSeconds,
        minInc,
        budgetScale,
        pool,
        p1: {
          userId: payload.userId,
          name: payload.name || 'Player 1',
          avatar: payload.avatar ?? null,
          socketId: socket.id,
          budget: initialBudget,
          squad: [],
          isAi: false,
        },
        p2: null,
        roundIdx: 0,
        currentBid: 0,
        highestBidderId: null,
        passedUserIds: new Set(),
        secondsLeft: roundSeconds,
        status: 'waiting_peer',
        tickTimer: null,
        advanceTimer: null,
        peerWaitTimer: null,
      };
      this.sessions.set(sessionId, session);

      // If second player doesn't connect within 6s, start with AI taking p2 slot
      session.peerWaitTimer = setTimeout(() => {
        const s = this.sessions.get(sessionId);
        if (!s || s.status !== 'waiting_peer') return;
        const fallbackRivalNames = ['المايسترو 90', 'القناص VIP', 'الكابيتانو', 'البروفيسور', 'الأسطورة X', 'الفيلسوف'];
        const rivalName = fallbackRivalNames[Math.floor(Math.random() * fallbackRivalNames.length)];
        s.p2 = {
          userId: 'ai-bot',
          name: rivalName,
          avatar: null,
          socketId: null,
          budget: s.initialBudget,
          squad: [],
          isAi: true,
        };
        s.status = 'bidding';
        this.nsp?.to(roomName).emit('auction:matched', {
          sessionId,
          mode: 'ai',
          yourUserId: s.p1.userId,
          opponent: { userId: 'ai-bot', name: rivalName, avatar: null },
          pool: s.pool,
          initialBudget: s.initialBudget,
          durationMinutes: Math.round((s.roundSeconds * SQUAD_TARGET_SIZE) / 60) || 2,
        });
        this.startRound(sessionId);
      }, 6000);
      return;
    }

    // Reconnect or second player joining
    if (session.p1.userId === payload.userId) {
      session.p1.socketId = socket.id;
      session.p1.isAi = false;
    } else if (!session.p2 || session.p2.userId === payload.userId) {
      if (session.peerWaitTimer) {
        clearTimeout(session.peerWaitTimer);
        session.peerWaitTimer = null;
      }
      session.p2 = {
        userId: payload.userId,
        name: payload.name || 'Player 2',
        avatar: payload.avatar ?? null,
        socketId: socket.id,
        budget: session.initialBudget,
        squad: [],
        isAi: false,
      };

      if (session.status === 'waiting_peer') {
        session.status = 'bidding';
        const p1Sock = session.p1.socketId ? this.nsp?.sockets.get(session.p1.socketId) : null;
        p1Sock?.emit('auction:matched', {
          sessionId,
          mode: 'real',
          yourUserId: session.p1.userId,
          opponent: { userId: session.p2.userId, name: session.p2.name, avatar: session.p2.avatar },
          pool: session.pool,
          initialBudget: session.initialBudget,
          durationMinutes: Math.round((session.roundSeconds * SQUAD_TARGET_SIZE) / 60) || 2,
        });
        socket.emit('auction:matched', {
          sessionId,
          mode: 'real',
          yourUserId: session.p2.userId,
          opponent: { userId: session.p1.userId, name: session.p1.name, avatar: session.p1.avatar },
          pool: session.pool,
          initialBudget: session.initialBudget,
          durationMinutes: Math.round((session.roundSeconds * SQUAD_TARGET_SIZE) / 60) || 2,
        });
        setTimeout(() => {
          this.startRound(sessionId);
        }, 600);
      }
    }
  }

  private static startRound(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'bidding' || !session.p2) return;

    if (
      session.roundIdx >= session.pool.length ||
      (session.p1.squad.length >= SQUAD_TARGET_SIZE && session.p2.squad.length >= SQUAD_TARGET_SIZE)
    ) {
      void this.finishSession(sessionId);
      return;
    }

    const player = session.pool[session.roundIdx];
    const basePrice = Math.max(
      session.minInc,
      Math.round((player.basePrice * session.budgetScale) / session.minInc) * session.minInc,
    );

    session.currentBid = basePrice;
    session.highestBidderId = null;
    session.passedUserIds.clear();
    session.secondsLeft = session.roundSeconds;

    this.nsp?.to(makeRoomName(sessionId)).emit('auction:round_start', {
      sessionId,
      roundIdx: session.roundIdx,
      player,
      basePrice,
      minInc: session.minInc,
      secondsLeft: session.secondsLeft,
      budgets: {
        [session.p1.userId]: session.p1.budget,
        [session.p2.userId]: session.p2.budget,
      },
      squadCounts: {
        [session.p1.userId]: session.p1.squad.length,
        [session.p2.userId]: session.p2.squad.length,
      },
    });

    if (session.tickTimer) clearInterval(session.tickTimer);
    session.tickTimer = setInterval(() => {
      const s = this.sessions.get(sessionId);
      if (!s || s.status !== 'bidding' || !s.p2) return;

      // If either participant is AI-controlled (e.g. disconnected peer), run AI bid check
      for (const participant of [s.p1, s.p2]) {
        if (participant.isAi && s.highestBidderId !== participant.userId && s.secondsLeft > 1) {
          const aiBid = computeServerAiBid({
            player: s.pool[s.roundIdx],
            currentBid: s.currentBid,
            minInc: s.minInc,
            aiBudget: participant.budget,
            aiSquadCount: participant.squad.length,
            budgetScale: s.budgetScale,
          });
          if (aiBid !== null && aiBid > s.currentBid) {
            s.currentBid = aiBid;
            s.highestBidderId = participant.userId;
            if (s.secondsLeft < 3) s.secondsLeft = 3;
            this.nsp?.to(makeRoomName(sessionId)).emit('auction:bid_update', {
              sessionId,
              roundIdx: s.roundIdx,
              currentBid: s.currentBid,
              highestBidderId: participant.userId,
              highestBidderName: participant.name,
              secondsLeft: s.secondsLeft,
            });
          }
        }
      }

      s.secondsLeft -= 1;
      if (s.secondsLeft <= 0) {
        this.settleCurrentRound(sessionId);
      } else {
        this.nsp?.to(makeRoomName(sessionId)).emit('auction:tick', {
          sessionId,
          roundIdx: s.roundIdx,
          secondsLeft: s.secondsLeft,
        });
      }
    }, 1000);
  }

  private static handleBid(
    socket: Socket,
    payload: { sessionId: string; roundIdx: number; amount: number },
  ): void {
    const session = this.sessions.get(payload.sessionId);
    if (!session || session.status !== 'bidding' || !session.p2) return;
    if (payload.roundIdx !== session.roundIdx) return;

    const actor =
      session.p1.socketId === socket.id
        ? session.p1
        : session.p2.socketId === socket.id
          ? session.p2
          : null;
    if (!actor || actor.squad.length >= SQUAD_TARGET_SIZE) return;

    const minAllowed = session.highestBidderId ? session.currentBid + session.minInc : session.currentBid;
    const bidAmount = Math.round(Number(payload.amount));
    if (!Number.isFinite(bidAmount) || bidAmount < minAllowed || bidAmount > actor.budget) return;

    session.currentBid = bidAmount;
    session.highestBidderId = actor.userId;
    session.passedUserIds.delete(actor.userId);
    if (session.secondsLeft < 3) {
      session.secondsLeft = 3;
    }

    this.nsp?.to(makeRoomName(session.sessionId)).emit('auction:bid_update', {
      sessionId: session.sessionId,
      roundIdx: session.roundIdx,
      currentBid: session.currentBid,
      highestBidderId: actor.userId,
      highestBidderName: actor.name,
      secondsLeft: session.secondsLeft,
    });
  }

  private static handlePass(
    socket: Socket,
    payload: { sessionId: string; roundIdx: number },
  ): void {
    const session = this.sessions.get(payload.sessionId);
    if (!session || session.status !== 'bidding' || !session.p2) return;
    if (payload.roundIdx !== session.roundIdx) return;

    const actor =
      session.p1.socketId === socket.id
        ? session.p1
        : session.p2.socketId === socket.id
          ? session.p2
          : null;
    if (!actor) return;

    session.passedUserIds.add(actor.userId);
    const other = actor.userId === session.p1.userId ? session.p2 : session.p1;

    // Settle early if both passed OR the non-highest bidder passed while someone already bid
    if (
      (session.passedUserIds.has(session.p1.userId) && session.passedUserIds.has(session.p2.userId)) ||
      (session.highestBidderId === other.userId && session.passedUserIds.has(actor.userId))
    ) {
      this.settleCurrentRound(session.sessionId);
    }
  }

  private static settleCurrentRound(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'bidding' || !session.p2) return;

    if (session.tickTimer) {
      clearInterval(session.tickTimer);
      session.tickTimer = null;
    }

    const player = session.pool[session.roundIdx];
    let winnerId: string | null = session.highestBidderId;
    let soldPrice = 0;

    if (winnerId === session.p1.userId && session.p1.squad.length < SQUAD_TARGET_SIZE) {
      soldPrice = Math.min(session.p1.budget, session.currentBid);
      session.p1.budget -= soldPrice;
      session.p1.squad.push({ ...player, paidPrice: soldPrice });
    } else if (winnerId === session.p2.userId && session.p2.squad.length < SQUAD_TARGET_SIZE) {
      soldPrice = Math.min(session.p2.budget, session.currentBid);
      session.p2.budget -= soldPrice;
      session.p2.squad.push({ ...player, paidPrice: soldPrice });
    } else {
      winnerId = null;
    }

    this.nsp?.to(makeRoomName(sessionId)).emit('auction:round_settled', {
      sessionId,
      roundIdx: session.roundIdx,
      winnerId,
      soldPrice,
      player,
      budgets: {
        [session.p1.userId]: session.p1.budget,
        [session.p2.userId]: session.p2.budget,
      },
      squads: {
        [session.p1.userId]: session.p1.squad,
        [session.p2.userId]: session.p2.squad,
      },
    });

    session.roundIdx += 1;
    session.advanceTimer = setTimeout(() => {
      this.startRound(sessionId);
    }, 900);
  }

  private static async finishSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.status === 'finished' || !session.p2) return;
    session.status = 'finished';

    if (session.tickTimer) clearInterval(session.tickTimer);
    if (session.advanceTimer) clearTimeout(session.advanceTimer);

    const sim = simulateServerMatch(
      session.p1.squad,
      session.p2.squad,
      session.lang,
      session.p1.budget,
      session.p2.budget,
      session.initialBudget,
    );

    // Record ranking points (Win = 3, Draw = 1, Loss = 0) for both real players
    await Promise.allSettled([
      recordAuctionMatchResult({
        sessionId: session.sessionId,
        userId: session.p1.userId,
        displayName: session.p1.name,
        avatar: session.p1.avatar,
        opponentId: session.p2.userId,
        opponentName: session.p2.name,
        opponentType: session.p2.isAi ? 'ai' : 'real',
        userScore: sim.p1Score,
        opponentScore: sim.p2Score,
        matchTitle: session.matchTitle,
      }),
      !session.p2.isAi
        ? recordAuctionMatchResult({
            sessionId: session.sessionId,
            userId: session.p2.userId,
            displayName: session.p2.name,
            avatar: session.p2.avatar,
            opponentId: session.p1.userId,
            opponentName: session.p1.name,
            opponentType: 'real',
            userScore: sim.p2Score,
            opponentScore: sim.p1Score,
            matchTitle: session.matchTitle,
          })
        : Promise.resolve(),
    ]);

    const sendToParticipant = (
      me: AuctionParticipant,
      opp: AuctionParticipant,
      myScore: number,
      oppScore: number,
      perspective: 'p1' | 'p2',
    ) => {
      if (!me.socketId) return;
      const sock = this.nsp?.sockets.get(me.socketId);
      if (!sock) return;
      const winner: 'user' | 'opponent' | 'draw' =
        myScore > oppScore ? 'user' : oppScore > myScore ? 'opponent' : 'draw';
      const events: SimEvent[] = sim.events.map((ev) => ({
        ...ev,
        side:
          perspective === 'p1'
            ? ev.side
            : ev.side === 'user'
              ? 'opponent'
              : 'user',
      }));
      sock.emit('auction:match_complete', {
        sessionId,
        userSquad: me.squad,
        opponentSquad: opp.squad,
        userBudget: me.budget,
        opponentBudget: opp.budget,
        simulation: {
          userScore: myScore,
          opponentScore: oppScore,
          winner,
          userStrength: perspective === 'p1' ? sim.p1Strength : sim.p2Strength,
          opponentStrength: perspective === 'p1' ? sim.p2Strength : sim.p1Strength,
          events,
        },
      });
    };

    sendToParticipant(session.p1, session.p2, sim.p1Score, sim.p2Score, 'p1');
    sendToParticipant(session.p2, session.p1, sim.p2Score, sim.p1Score, 'p2');

    // Cleanup session after 1 minute
    setTimeout(() => {
      this.sessions.delete(sessionId);
    }, 60_000);
  }

  private static handleDisconnect(socket: Socket): void {
    this.removeFromQueue(socket.id);
    const sessionId = this.socketToSession.get(socket.id);
    this.socketToSession.delete(socket.id);
    if (!sessionId) return;

    const session = this.sessions.get(sessionId);
    if (!session || session.status === 'finished') return;

    if (session.p1.socketId === socket.id) {
      session.p1.socketId = null;
      session.p1.isAi = true;
    } else if (session.p2 && session.p2.socketId === socket.id) {
      session.p2.socketId = null;
      session.p2.isAi = true;
    }

    this.nsp?.to(makeRoomName(sessionId)).emit('auction:opponent_ai_takeover', { sessionId });
  }
}
