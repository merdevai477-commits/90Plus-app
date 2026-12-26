const THIRTY_MIN_MS = 30 * 60 * 1000;
const NORMAL_MATCH_DURATION_MS = 110 * 60 * 1000; // 90m + 15m HT + ~5m stoppage
const EXTRA_TIME_MATCH_DURATION_MS = 145 * 60 * 1000; // ET + penalties
const STALE_PREMATCH_CAP_MS = 150 * 60 * 1000;

const BLOCKED_STATUSES = new Set(['PST', 'CANC', 'ABD', 'SUSP', 'AWD', 'WO', 'INT']);
const EXTRA_TIME_FINISHED_STATUSES = new Set(['AET', 'PEN']);

export type BroadcastWindowInput = {
  kickoffTimestampMs: number | null;
  statusShort?: string | null;
  isLive: boolean;
  isFinished: boolean;
  /** Exact local timestamp if the match transitioned to finished while mounted. */
  observedFinishedAtMs?: number | null;
  nowMs?: number;
};

/**
 * Watch button availability window:
 * - Opens 30 minutes before kickoff.
 * - Stays open throughout the entire live match (1H / HT / 2H / ET / PEN).
 * - Locks 30 minutes after the match finishes.
 */
export function isBroadcastWatchWindowOpen(input: BroadcastWindowInput): boolean {
  const status = (input.statusShort ?? '').trim().toUpperCase();
  if (status && BLOCKED_STATUSES.has(status)) {
    return false;
  }

  if (input.isLive) {
    return true;
  }

  const now = input.nowMs ?? Date.now();
  const kickoff = input.kickoffTimestampMs;

  if (input.isFinished) {
    if (input.observedFinishedAtMs != null && Number.isFinite(input.observedFinishedAtMs)) {
      return now <= input.observedFinishedAtMs + THIRTY_MIN_MS;
    }
    if (kickoff == null || !Number.isFinite(kickoff)) {
      return false;
    }
    const duration = EXTRA_TIME_FINISHED_STATUSES.has(status)
      ? EXTRA_TIME_MATCH_DURATION_MS
      : NORMAL_MATCH_DURATION_MS;
    const estimatedEndMs = kickoff + duration;
    return now <= estimatedEndMs + THIRTY_MIN_MS;
  }

  // Pre-match (NS / TBD / etc.)
  if (kickoff == null || !Number.isFinite(kickoff)) {
    return false;
  }
  const openAt = kickoff - THIRTY_MIN_MS;
  const maxPreMatchOpenUntil = kickoff + STALE_PREMATCH_CAP_MS;
  return now >= openAt && now <= maxPreMatchOpenUntil;
}
