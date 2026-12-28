import {
  isBroadcastWatchWindowOpen,
  nextBroadcastWatchTransitionMs,
} from '../broadcastWatchWindow';

const MIN = 60 * 1000;

describe('isBroadcastWatchWindowOpen', () => {
  const kickoff = Date.UTC(2026, 11, 27, 20, 0, 0); // 20:00 UTC

  it('is closed more than 30 minutes before kickoff', () => {
    expect(
      isBroadcastWatchWindowOpen({
        kickoffMs: kickoff,
        statusShort: 'NS',
        isLive: false,
        isFinished: false,
        nowMs: kickoff - 31 * MIN,
      }),
    ).toBe(false);
  });

  it('opens exactly 30 minutes before kickoff', () => {
    expect(
      isBroadcastWatchWindowOpen({
        kickoffMs: kickoff,
        statusShort: 'NS',
        isLive: false,
        isFinished: false,
        nowMs: kickoff - 30 * MIN,
      }),
    ).toBe(true);
  });

  it('stays open while match is live', () => {
    expect(
      isBroadcastWatchWindowOpen({
        kickoffMs: kickoff,
        statusShort: '2H',
        isLive: true,
        isFinished: false,
        nowMs: kickoff + 75 * MIN,
      }),
    ).toBe(true);
  });

  it('stays open within 30 minutes after match finishes (observed)', () => {
    const finishedAt = kickoff + 112 * MIN;
    expect(
      isBroadcastWatchWindowOpen({
        kickoffMs: kickoff,
        statusShort: 'FT',
        isLive: false,
        isFinished: true,
        observedFinishedAtMs: finishedAt,
        nowMs: finishedAt + 29 * MIN,
      }),
    ).toBe(true);
    expect(
      isBroadcastWatchWindowOpen({
        kickoffMs: kickoff,
        statusShort: 'FT',
        isLive: false,
        isFinished: true,
        observedFinishedAtMs: finishedAt,
        nowMs: finishedAt + 31 * MIN,
      }),
    ).toBe(false);
  });

  it('closes 30 minutes after estimated end for regular FT matches', () => {
    // 110 min regular match + 30 min grace = 140 min
    expect(
      isBroadcastWatchWindowOpen({
        kickoffMs: kickoff,
        statusShort: 'FT',
        isLive: false,
        isFinished: true,
        nowMs: kickoff + 139 * MIN,
      }),
    ).toBe(true);
    expect(
      isBroadcastWatchWindowOpen({
        kickoffMs: kickoff,
        statusShort: 'FT',
        isLive: false,
        isFinished: true,
        nowMs: kickoff + 141 * MIN,
      }),
    ).toBe(false);
  });

  it('is closed for postponed or cancelled matches', () => {
    expect(
      isBroadcastWatchWindowOpen({
        kickoffMs: kickoff,
        statusShort: 'PST',
        isLive: false,
        isFinished: false,
        nowMs: kickoff - 10 * MIN,
      }),
    ).toBe(false);
  });
});

describe('nextBroadcastWatchTransitionMs', () => {
  const kickoff = Date.UTC(2026, 11, 27, 20, 0, 0);

  it('returns null while match is live (zero timers needed)', () => {
    expect(
      nextBroadcastWatchTransitionMs({
        kickoffMs: kickoff,
        statusShort: '1H',
        isLive: true,
        isFinished: false,
        nowMs: kickoff + 20 * MIN,
      }),
    ).toBeNull();
  });

  it('schedules exact delay until kickoff - 30m when upcoming within 6 hours', () => {
    const delay = nextBroadcastWatchTransitionMs({
      kickoffMs: kickoff,
      statusShort: 'NS',
      isLive: false,
      isFinished: false,
      nowMs: kickoff - 45 * MIN,
    });
    expect(delay).toBe(15 * MIN + 250);
  });

  it('returns null when match finished more than 30m ago', () => {
    expect(
      nextBroadcastWatchTransitionMs({
        kickoffMs: kickoff,
        statusShort: 'FT',
        isLive: false,
        isFinished: true,
        nowMs: kickoff + 150 * MIN,
      }),
    ).toBeNull();
  });
});
