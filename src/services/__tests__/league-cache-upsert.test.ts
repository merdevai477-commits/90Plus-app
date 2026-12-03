import prisma from '../../lib/prisma';
import { leagueCacheService } from '../league-cache.service';

jest.mock('../../lib/prisma', () => ({
  __esModule: true,
  default: { cachedLeague: { upsert: jest.fn(async () => ({})) } },
}));

jest.mock('../football.service', () => ({ footballService: {} }));

const upsert = (prisma as unknown as { cachedLeague: { upsert: jest.Mock } }).cachedLeague.upsert;

function league(leagueId: number, name: string) {
  return { leagueId, name, country: 'Spain', logo: null, hasStandings: true };
}

describe('365 league cache writes', () => {
  beforeEach(() => {
    upsert.mockClear();
  });

  it('writes each league once and skips unchanged payloads on later batches', async () => {
    const batch = [league(7_000_011, 'LaLiga'), league(7_000_012, 'Serie A')];

    await leagueCacheService.upsertScores365Leagues(batch);
    await leagueCacheService.upsertScores365Leagues(batch);

    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it('rewrites a league whose metadata changed', async () => {
    await leagueCacheService.upsertScores365Leagues([league(7_000_021, 'Liga')]);
    await leagueCacheService.upsertScores365Leagues([league(7_000_021, 'LaLiga EA Sports')]);

    expect(upsert).toHaveBeenCalledTimes(2);
    expect(upsert.mock.calls[1][0].update.name).toBe('LaLiga EA Sports');
  });

  it('retries a league whose previous write failed', async () => {
    upsert.mockRejectedValueOnce(new Error('pool timeout'));

    await expect(
      leagueCacheService.upsertScores365Leagues([league(7_000_031, 'Ligue 1')]),
    ).rejects.toThrow('pool timeout');
    await leagueCacheService.upsertScores365Leagues([league(7_000_031, 'Ligue 1')]);

    expect(upsert).toHaveBeenCalledTimes(2);
  });
});
