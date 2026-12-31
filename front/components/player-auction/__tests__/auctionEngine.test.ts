jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
}));

jest.mock('../../../services/apiFootball', () => ({
  ApiFootballService: {
    getFixtureLineups: jest.fn(() => Promise.resolve([])),
  },
}));

jest.mock('../../../services/playerAuction.service', () => ({
  fetchAuctionMatchPlayers: jest.fn(() => Promise.resolve([])),
}));

import {
  arrangeFormation433,
  computeOpponentBid,
  finalizeSquads,
  loadAuctionPlayerPool,
  simulateAuctionMatch,
} from '../auctionEngine';
import { INITIAL_BUDGET, SQUAD_TARGET_SIZE, type AuctionPlayer } from '../auctionTypes';

describe('auctionEngine', () => {
  it('loads a 22-player pool ordered from GK to LW for the 11 primary rounds', async () => {
    const pool = await loadAuctionPlayerPool('999');
    expect(pool).toHaveLength(22);
    expect(pool.slice(0, 11).map((p) => p.position)).toEqual([
      'GK',
      'RB',
      'LB',
      'CB',
      'CB',
      'CM',
      'CM',
      'CM',
      'ST',
      'RW',
      'LW',
    ]);
  });

  it('rotates players across consecutive auctions so the same XI does not repeat', async () => {
    const first = await loadAuctionPlayerPool('world-legends');
    const second = await loadAuctionPlayerPool('world-legends');
    const firstIds = new Set(first.slice(0, 11).map((p) => p.id));
    const secondIds = second.slice(0, 11).map((p) => p.id);
    const overlap = secondIds.filter((id) => firstIds.has(id));
    expect(overlap.length).toBeLessThan(3);
  });

  it('computes opponent bid within 300M budget and folds when bid exceeds cap', () => {
    expect(INITIAL_BUDGET).toBe(300_000_000);

    const player: AuctionPlayer = {
      id: 'p-17',
      name: 'Kylian Mbappe',
      nameAr: 'مبابي',
      number: 9,
      position: 'ST',
      group: 'FWD',
      rating: 94,
      basePrice: 11_000_000,
      photo: null,
    };

    const opening = computeOpponentBid({
      player,
      currentBid: 33_000_000,
      currentBidder: null,
      opponentBudget: INITIAL_BUDGET,
      opponentSquadSize: 0,
      minIncrement: 3_000_000,
    });
    expect(opening).toBe(33_000_000);

    const tooExpensive = computeOpponentBid({
      player,
      currentBid: 290_000_000,
      currentBidder: 'user',
      opponentBudget: INITIAL_BUDGET,
      opponentSquadSize: 0,
      minIncrement: 3_000_000,
    });
    expect(tooExpensive).toBeNull();
  });

  it('finalizes both squads to 11 players and arranges 4-3-3 properly', async () => {
    const pool = await loadAuctionPlayerPool();
    const res = finalizeSquads([], [], pool, INITIAL_BUDGET, INITIAL_BUDGET);

    expect(res.userSquad).toHaveLength(SQUAD_TARGET_SIZE);
    expect(res.opponentSquad).toHaveLength(SQUAD_TARGET_SIZE);

    const arranged = arrangeFormation433(res.userSquad);
    expect(arranged.forwards).toHaveLength(3);
    expect(arranged.midfielders).toHaveLength(3);
    expect(arranged.defenders).toHaveLength(4);
    expect(arranged.goalkeeper).not.toBeNull();
  });

  it('awards victory to the higher-rated squad even when opponent hoards leftover budget', () => {
    const makeSquad = (rating: number): AuctionPlayer[] =>
      Array.from({ length: 11 }, (_, i) => ({
        id: `pl-${rating}-${i}`,
        name: `Player ${i}`,
        nameAr: `لاعب ${i}`,
        number: i + 1,
        position: i === 0 ? 'GK' : i <= 4 ? 'CB' : i <= 7 ? 'CM' : 'ST',
        group: i === 0 ? 'GK' : i <= 4 ? 'DEF' : i <= 7 ? 'MID' : 'FWD',
        rating,
        basePrice: 30_000,
        photo: null,
      }));

    // User built a much better squad (89 vs 82) even with 0M left while AI hoarded 250M
    const userWins = simulateAuctionMatch(makeSquad(89), makeSquad(82), true, {
      userBudget: 0,
      opponentBudget: 250_000_000,
      initialBudget: INITIAL_BUDGET,
    });
    expect(userWins.winner).toBe('user');
    expect(userWins.userScore).toBeGreaterThan(userWins.opponentScore);

    const oppWins = simulateAuctionMatch(makeSquad(76), makeSquad(90), true, {
      userBudget: 250_000_000,
      opponentBudget: 0,
      initialBudget: INITIAL_BUDGET,
    });
    expect(oppWins.winner).toBe('opponent');
    expect(oppWins.opponentScore).toBeGreaterThan(oppWins.userScore);
  });
});
