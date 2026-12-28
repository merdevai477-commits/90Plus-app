const MINUTE_MS = 60 * 1000;
const PRE_KICKOFF_OPEN_MS = 30 * MINUTE_MS;
const POST_FINISH_OPEN_MS = 30 * MINUTE_MS;
const ESTIMATED_REGULAR_MATCH_MS = 110 * MINUTE_MS;
const ESTIMATED_EXTRA_TIME_MATCH_MS = 145 * MINUTE_MS;
const STALE_NS_MAX_AFTER_KICKOFF_MS = 4 * 60 * MINUTE_MS;

const CLOSED_STATUSES = new Set(['PST', 'CANC', 'ABD', 'AWD', 'WO', 'SUSP', 'TBD']);
const EXTRA_TIME_STATUSES = new Set(['AET', 'PEN']);

export type WatchWindowInput = {
  kickoffMs: number | null;
  statusShort?: string | null;
  isLive: boolean;
  isFinished: boolean;
  /** Timestamp (ms) recorded if the match transitioned to finished while on screen. */
  observedFinishedAtMs?: number | null;
  nowMs?: number;
};

/**
 * Watch/channel button is open from 30 minutes before kickoff until
 * 30 minutes after the match finishes.
 */
export function isBroadcastWatchWindowOpen(input: WatchWindowInput): boolean {
  const short = (input.statusShort ?? '').trim().toUpperCase();
  if (short && CLOSED_STATUSES.has(short)) {
    return false;
  }

  if (input.isLive) {
    return true;
  }

  const now = input.nowMs ?? Date.now();
  const kickoff = input.kickoffMs;

  if (input.isFinished) {
    if (input.observedFinishedAtMs != null && Number.isFinite(input.observedFinishedAtMs)) {
      return now <= input.observedFinishedAtMs + POST_FINISH_OPEN_MS;
    }
    if (kickoff == null || !Number.isFinite(kickoff)) {
      return false;
    }
    const durationMs = EXTRA_TIME_STATUSES.has(short)
      ? ESTIMATED_EXTRA_TIME_MATCH_MS
      : ESTIMATED_REGULAR_MATCH_MS;
    const estimatedEndMs = kickoff + durationMs;
    return now <= estimatedEndMs + POST_FINISH_OPEN_MS;
  }

  // Pre-match (not started yet)
  if (kickoff == null || !Number.isFinite(kickoff)) {
    return false;
  }

  const openAtMs = kickoff - PRE_KICKOFF_OPEN_MS;
  const maxStaleMs = kickoff + STALE_NS_MAX_AFTER_KICKOFF_MS;
  return now >= openAtMs && now <= maxStaleMs;
}

const MAX_SCHEDULE_DELAY_MS = 6 * 60 * 60 * 1000; // 6 hours cap for safe JS setTimeout

/**
 * Computes the exact milliseconds until `isBroadcastWatchWindowOpen` next changes state,
 * or `null` if no timer is needed (e.g. live match, permanently closed, or > 6h away).
 */
export function nextBroadcastWatchTransitionMs(input: WatchWindowInput): number | null {
  const short = (input.statusShort ?? '').trim().toUpperCase();
  if (short && CLOSED_STATUSES.has(short)) return null;
  if (input.isLive) return null;

  const now = input.nowMs ?? Date.now();
  const kickoff = input.kickoffMs;

  if (input.isFinished) {
    let closeAtMs: number | null = null;
    if (input.observedFinishedAtMs != null && Number.isFinite(input.observedFinishedAtMs)) {
      closeAtMs = input.observedFinishedAtMs + POST_FINISH_OPEN_MS;
    } else if (kickoff != null && Number.isFinite(kickoff)) {
      const durationMs = EXTRA_TIME_STATUSES.has(short)
        ? ESTIMATED_EXTRA_TIME_MATCH_MS
        : ESTIMATED_REGULAR_MATCH_MS;
      closeAtMs = kickoff + durationMs + POST_FINISH_OPEN_MS;
    }
    if (closeAtMs == null || now > closeAtMs) return null;
    return Math.max(1000, Math.min(closeAtMs - now + 250, MAX_SCHEDULE_DELAY_MS));
  }

  if (kickoff == null || !Number.isFinite(kickoff)) return null;
  const openAtMs = kickoff - PRE_KICKOFF_OPEN_MS;
  if (now < openAtMs) {
    const delta = openAtMs - now;
    if (delta > MAX_SCHEDULE_DELAY_MS) return null;
    return Math.max(1000, delta + 250);
  }

  const maxStaleMs = kickoff + STALE_NS_MAX_AFTER_KICKOFF_MS;
  if (now <= maxStaleMs) {
    const delta = maxStaleMs - now;
    return Math.max(1000, Math.min(delta + 250, MAX_SCHEDULE_DELAY_MS));
  }

  return null;
}
