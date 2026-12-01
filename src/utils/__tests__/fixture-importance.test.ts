import { pickMostImportantFixtures, pickTopFixtures } from '../fixture-importance';

function fixture(opts: {
  id: number;
  leagueId: number;
  leagueName: string;
  country?: string;
  home: string;
  away: string;
  status?: string;
  hour?: number;
}) {
  const hour = String(opts.hour ?? 15).padStart(2, '0');
  return {
    fixture: {
      id: opts.id,
      date: `2026-12-01T${hour}:00:00.000Z`,
      status: { short: opts.status ?? 'NS' },
    },
    league: {
      id: opts.leagueId,
      name: opts.leagueName,
      country: opts.country ?? 'England',
      round: 'Regular Season - 15',
    },
    teams: {
      home: { name: opts.home },
      away: { name: opts.away },
    },
  };
}

describe('pickMostImportantFixtures', () => {
  it('keeps the ten most important matches across leagues, including more than two from one league', () => {
    const big5 = [
      ...[1, 2, 3].map((id) =>
        fixture({
          id,
          leagueId: 39,
          leagueName: 'Premier League',
          home: `Home ${id}`,
          away: `Away ${id}`,
          hour: 12 + id,
        }),
      ),
      ...[4, 5].map((id) =>
        fixture({
          id,
          leagueId: 140,
          leagueName: 'La Liga',
          country: 'Spain',
          home: `Home ${id}`,
          away: `Away ${id}`,
        }),
      ),
      ...[6, 7].map((id) =>
        fixture({
          id,
          leagueId: 135,
          leagueName: 'Serie A',
          country: 'Italy',
          home: `Home ${id}`,
          away: `Away ${id}`,
        }),
      ),
      ...[8, 9].map((id) =>
        fixture({
          id,
          leagueId: 78,
          leagueName: 'Bundesliga',
          country: 'Germany',
          home: `Home ${id}`,
          away: `Away ${id}`,
        }),
      ),
      ...[10, 11].map((id) =>
        fixture({
          id,
          leagueId: 61,
          leagueName: 'Ligue 1',
          country: 'France',
          home: `Home ${id}`,
          away: `Away ${id}`,
        }),
      ),
    ];
    const champions = fixture({
      id: 50,
      leagueId: 2,
      leagueName: 'UEFA Champions League',
      country: 'World',
      home: 'Real Madrid',
      away: 'Bayern Munich',
      hour: 20,
    });
    const lower = fixture({
      id: 90,
      leagueId: 999,
      leagueName: 'Regional Cup',
      country: 'Wales',
      home: 'Town',
      away: 'United',
      hour: 13,
    });
    const day = [...big5, champions, lower];

    const ids = pickMostImportantFixtures(day, 10).map((row) => row.fixture.id);

    expect(ids).toHaveLength(10);
    expect(ids).toContain(50);
    expect(ids.filter((id) => id >= 1 && id <= 3)).toHaveLength(3);
    expect(ids).not.toContain(90);
    // The older pool still fills from the Big 5 before a Champions League match.
    expect(pickTopFixtures(day, 10).map((row) => row.fixture.id)).not.toContain(50);
  });

  it('ranks a marquee clash above a mid-table game in the same league', () => {
    const midtable = fixture({
      id: 1,
      leagueId: 39,
      leagueName: 'Premier League',
      home: 'Brentford',
      away: 'Wolves',
      hour: 12,
    });
    const clasico = fixture({
      id: 2,
      leagueId: 39,
      leagueName: 'Premier League',
      home: 'Manchester City',
      away: 'Liverpool',
      hour: 20,
    });

    const [first] = pickMostImportantFixtures([midtable, clasico], 10);
    expect(first.fixture.id).toBe(2);
  });

  it('caps the slate at 10 and skips matches that already started', () => {
    const rows = Array.from({ length: 12 }, (_, index) =>
      fixture({
        id: index + 1,
        leagueId: 39,
        leagueName: 'Premier League',
        home: `Home ${index}`,
        away: `Away ${index}`,
        hour: 10 + (index % 8),
        status: index === 0 ? 'FT' : 'NS',
      }),
    );

    const picked = pickMostImportantFixtures(rows, 10);
    expect(picked).toHaveLength(10);
    expect(picked.map((row) => row.fixture.id)).not.toContain(1);
  });
});
