jest.mock('../../lib/prisma', () => ({
  __esModule: true,
  default: {
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    auctionMatchRecord: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    auctionPlayerStats: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      upsert: jest.fn(),
    },
    user: {
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        auctionMatchRecord: { create: jest.fn().mockResolvedValue({}) },
        auctionPlayerStats: {
          upsert: jest.fn().mockResolvedValue({
            userId: 'user_1',
            displayName: 'Ahmed',
            avatar: null,
            points: 3,
            wins: 1,
            draws: 0,
            losses: 0,
            matchesPlayed: 1,
            goalsFor: 2,
            goalsAgainst: 0,
          }),
        },
      }),
    ),
  },
}));

jest.mock('../threeSixFiveScores.service', () => ({
  threeSixFiveScoresService: {},
}));

jest.mock('../redis-cache.service', () => ({
  redisCacheService: {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
  },
}));

import {
  computeAuctionOutcomeAndPoints,
  recordAuctionMatchResult,
} from '../player-auction.service';

describe('player-auction.service ranking', () => {
  it('awards 3 points for a win, 1 point for a draw, and 0 points for a loss', () => {
    expect(computeAuctionOutcomeAndPoints(3, 1)).toEqual({
      outcome: 'win',
      pointsAwarded: 3,
      xpAwarded: 50,
      coinsAwarded: 25,
    });
    expect(computeAuctionOutcomeAndPoints(2, 2)).toEqual({
      outcome: 'draw',
      pointsAwarded: 1,
      xpAwarded: 20,
      coinsAwarded: 10,
    });
    expect(computeAuctionOutcomeAndPoints(0, 2)).toEqual({
      outcome: 'loss',
      pointsAwarded: 0,
      xpAwarded: 10,
      coinsAwarded: 0,
    });
  });

  it('records match result and awards points, XP, and coins for authenticated users', async () => {
    const res = await recordAuctionMatchResult({
      sessionId: 'sess-1',
      userId: 'user_1',
      displayName: 'Ahmed',
      opponentId: 'ai-bot',
      opponentName: 'AI Bot',
      opponentType: 'ai',
      userScore: 2,
      opponentScore: 0,
      matchTitle: 'Barcelona VS Real Madrid',
    });

    expect(res.outcome).toBe('win');
    expect(res.pointsAwarded).toBe(3);
    expect(res.xpAwarded).toBe(50);
    expect(res.coinsAwarded).toBe(25);
    expect(res.stats?.points).toBe(3);
    expect(res.stats?.wins).toBe(1);
  });
});
