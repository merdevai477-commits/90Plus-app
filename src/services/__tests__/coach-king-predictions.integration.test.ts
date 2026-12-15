/**
 * Coach King ↔ King of Predictions integration tests:
 * - Squad fixtures outside the daily top-10 slate are accepted when the user has
 *   a completed Coach King squad playing in that fixture.
 * - Non-squad fixtures outside the slate remain MATCH_NOT_ELIGIBLE.
 * - Server kickoff lock still closes predictions at kickoff.
 */

const mockResolveFixture = jest.fn();
const mockUserFind = jest.fn();
const mockSlateFind = jest.fn();
const mockIsSquadFixture = jest.fn();
const mockTx = {
  prediction: { findUnique: jest.fn(), update: jest.fn(), create: jest.fn(), count: jest.fn() },
  $executeRaw: jest.fn(),
  $queryRaw: jest.fn(),
};

jest.mock('../../lib/prisma', () => ({
  __esModule: true,
  default: {
    user: { findFirst: (...a: unknown[]) => mockUserFind(...a) },
    kingDailySlate: { findMany: (...a: unknown[]) => mockSlateFind(...a) },
    $transaction: (fn: (tx: unknown) => unknown) => fn(mockTx),
  },
}));

jest.mock('../king-prediction-rules', () => {
  const actual = jest.requireActual('../king-prediction-rules');
  return { ...actual, resolveServerFixture: (...a: unknown[]) => mockResolveFixture(...a) };
});

jest.mock('../coach-king.service', () => ({
  isUserCoachKingSquadFixture: (...a: unknown[]) => mockIsSquadFixture(...a),
}));

jest.mock('../xp.service', () => ({ XP_VALUES: { PREDICTION_WINNER: 1, PREDICTION_EXACT: 1 } }));

import { KingPredictionError, upsertKingPrediction } from '../king-prediction.service';

const FUTURE = new Date(Date.now() + 3600_000);
const PAST = new Date(Date.now() - 60_000);

function input(over: Record<string, unknown> = {}) {
  return {
    clerkUserId: 'clerk_ck',
    apiMatchId: 9900123,
    mode: 'winner' as const,
    predictionType: 'home' as const,
    dailyLimit: 10,
    coinsSpent: 0,
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockUserFind.mockResolvedValue({ id: 'u_ck', coins: 0 });
  mockResolveFixture.mockResolvedValue({ kickoff: FUTURE, status: 'NS', canonicalKey: '365:9900123' });
  mockSlateFind.mockResolvedValue([{ apiMatchId: 1111111 }, { apiMatchId: 2222222 }]);
  mockIsSquadFixture.mockResolvedValue(false);
  mockTx.prediction.findUnique.mockResolvedValue(null);
  mockTx.prediction.create.mockImplementation(async ({ data }: any) => ({ id: 'p_ck', ...data }));
  mockTx.prediction.update.mockImplementation(async ({ data }: any) => ({ id: 'p_ck', ...data }));
  mockTx.$executeRaw.mockResolvedValue(1);
  mockTx.$queryRaw.mockResolvedValue([{ count: 1 }]);
});

describe('Coach King squad fixture eligibility in King of Predictions', () => {
  it('allows predicting a match outside the curated slate when it belongs to the user Coach King squad', async () => {
    mockIsSquadFixture.mockResolvedValue(true);
    const saved = await upsertKingPrediction(input());
    expect(mockIsSquadFixture).toHaveBeenCalledWith('u_ck', 9900123, expect.any(Date));
    expect(saved.prediction.apiMatchId).toBe(9900123);
    expect(saved.prediction.predictionType).toBe('home');
    expect(saved.prediction.kingMode).toBe('winner');
  });

  it('rejects a match outside both the curated slate and the user Coach King squad', async () => {
    mockIsSquadFixture.mockResolvedValue(false);
    await expect(upsertKingPrediction(input())).rejects.toThrow(KingPredictionError);
    await expect(upsertKingPrediction(input())).rejects.toMatchObject({ reason: 'MATCH_NOT_ELIGIBLE' });
  });

  it('still blocks Coach King squad predictions after kickoff', async () => {
    mockIsSquadFixture.mockResolvedValue(true);
    mockResolveFixture.mockResolvedValue({ kickoff: PAST, status: 'LIVE', canonicalKey: '365:9900123' });
    await expect(upsertKingPrediction(input())).rejects.toMatchObject({ reason: 'MATCH_STARTED' });
  });
});
