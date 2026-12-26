import { isBroadcastWatchWindowOpen } from '../broadcastWindow';

const MIN = 60 * 1000;

describe('isBroadcastWatchWindowOpen', () => {
  const kickoff = Date.UTC(2026, 11, 27, 20, 0, 0);

  it('stays closed more than 30 minutes before kickoff', () => {
    expect(
      isBroadcastWatchWindowOpen({
        kickoffTimestampMs: kickoff,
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
        kickoffTimestampMs: kickoff,
        statusShort: 'NS',
        isLive: false,
        isFinished: false,
        nowMs: kickoff - 30 * MIN,
      }),
    ).toBe(true);
  });

  it('stays open throughout the entire live match', () => {
    expect(
      isBroadcastWatchWindowOpen({
        kickoffTimestampMs: kickoff,
        statusShort: '2H',
        isLive: true,
        isFinished: false,
        nowMs: kickoff + 180 * MIN,
      }),
    ).toBe(true);
  });

  it('stays open within 30 minutes after finish and locks after 30 minutes', () => {
    const finishedAt = kickoff + 112 * MIN;
    expect(
      isBroadcastWatchWindowOpen({
        kickoffTimestampMs: kickoff,
        statusShort: 'FT',
        isLive: false,
        isFinished: true,
        observedFinishedAtMs: finishedAt,
        nowMs: finishedAt + 29 * MIN,
      }),
    ).toBe(true);

    expect(
      isBroadcastWatchWindowOpen({
        kickoffTimestampMs: kickoff,
        statusShort: 'FT',
        isLive: false,
        isFinished: true,
        observedFinishedAtMs: finishedAt,
        nowMs: finishedAt + 31 * MIN,
      }),
    ).toBe(false);
  });

  it('locks postponed or cancelled matches', () => {
    expect(
      isBroadcastWatchWindowOpen({
        kickoffTimestampMs: kickoff,
        statusShort: 'PST',
        isLive: false,
        isFinished: false,
        nowMs: kickoff - 10 * MIN,
      }),
    ).toBe(false);
  });
});
