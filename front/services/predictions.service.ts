/**
 * Predictions Service
 * خدمة التوقعات - للتعامل مع APIs التوقعات
 */

import { logger } from '../utils/logger';
import { getApiUrl } from '../config/api.config';
import type { GetTokenFn } from '../utils/clerkAuthToken';

const API_URL = getApiUrl(); // Already includes /api

/** Bearer string or Clerk getToken — getToken enables a single 401→skipCache retry (GK-5). */
export type PredictionAuth = string | GetTokenFn;

async function authFetch(
  auth: PredictionAuth,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const getToken = typeof auth === 'function' ? auth : null;
  let token: string | null | undefined = getToken
    ? await getToken()
    : typeof auth === 'string'
      ? auth
      : null;
  if (!token) {
    throw new PredictionApiError('E002', 'Unauthorized', 401);
  }

  const build = (bearer: string): RequestInit => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${bearer}`);
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return { ...init, headers };
  };

  let response = await fetch(url, build(token));
  if (response.status === 401 && getToken) {
    const fresh = await getToken({ skipCache: true }).catch(() => null);
    if (fresh) {
      response = await fetch(url, build(fresh));
    }
  }
  return response;
}

// ─── In-flight deduplication ──────────────────────────────────────────────────
// Multiple screens (Home, Matches, Rank) call getRemainingPredictions and
// getUserPredictions on mount at the same time. Without dedup, that's 3+
// concurrent requests to the same endpoint which burns rate-limit quota.
let _inFlightRemaining: Promise<PredictionRemaining> | null = null;
let _inFlightUserPreds: Promise<any> | null = null;
let _inFlightPublicPreds = new Map<string, Promise<PublicUserPredictionsPayload>>();

export interface PublicUserPredictionsPayload {
  stats: {
    total: number;
    correct: number;
    incorrect: number;
    pending: number;
    accuracy: number;
    resolved: number;
    totalCoinsWon: number;
  };
  predictions: Prediction[];
}

export interface PredictionType {
  type: 'home' | 'draw' | 'away';
}

export interface Prediction {
  id: string;
  apiMatchId: string;
  predictionType: 'home' | 'draw' | 'away';
  coinsSpent: number;
  coinsWon?: number | null;
  isCorrect?: boolean | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
  homeTeamLogo?: string | null;
  awayTeamLogo?: string | null;
  matchDate?: string | null;
  leagueName?: string | null;
  predictedHomeScore?: number | null;
  predictedAwayScore?: number | null;
  createdAt: string;
}

export type KingMode = 'winner' | 'exact' | 'all';
export type KingPeriod = 'day' | 'week' | 'all';

export interface KingLeaderboardEntry {
  rank: number;
  userId: string;
  username: string | null;
  displayName: string | null;
  avatar: string | null;
  isVerified?: boolean;
  isDeveloper?: boolean;
  xp: number;
  identity?: {
    isVerified: boolean;
    isDeveloper: boolean;
    badge: { key: string; title: string; accent: string; nameAr: string; nameEn: string } | null;
  };
}

export interface KingLeaderboard {
  mode: KingMode;
  period: KingPeriod;
  entries: KingLeaderboardEntry[];
  me: { rank: number | null; xp: number; userId: string } | null;
}

export type KingHistoryStatus = 'all' | 'correct' | 'wrong' | 'pending';

export interface KingHistoryItem {
  id: string;
  apiMatchId: number;
  predictionType: 'home' | 'draw' | 'away';
  predictedHomeScore: number | null;
  predictedAwayScore: number | null;
  homeTeam: string | null;
  awayTeam: string | null;
  homeTeamLogo: string | null;
  awayTeamLogo: string | null;
  matchDate: string | null;
  leagueName: string | null;
  isCorrect: boolean | null;
  finalHomeScore: number | null;
  finalAwayScore: number | null;
  matchStatus: string | null;
  /** Cancelled/abandoned match; neither pending nor judged. Missing on older servers. */
  voided?: boolean;
}

export interface KingHistory {
  items: KingHistoryItem[];
  counts: Record<KingHistoryStatus, number> & { void?: number };
  hasMore: boolean;
}

export interface PredictionRemaining {
  remaining: number;
  total: number;
  used: number;
  coins: number;
  predictionCost: number;
  /**
   * False when the value is a fallback because the request failed or returned
   * an unexpected shape. Callers must NOT overwrite a known-good ticket count
   * with an `ok: false` result (avoids showing phantom tickets).
   */
  ok?: boolean;
}

/**
 * Strongly-typed prediction API error. The frontend matches on `code` (a
 * stable identifier from the backend, e.g. 'E005') rather than the human
 * `message`, so localization or wording changes never break branching logic.
 */
export class PredictionApiError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;

  constructor(code: string, message: string, status: number, details?: Record<string, unknown>) {
    super(message);
    this.name = 'PredictionApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const PredictionsService = {
  /**
   * Best-effort error parsing for non-OK responses.
   * Handles JSON and non-JSON bodies (e.g., 502 HTML). Returns a typed
   * PredictionApiError so callers can branch on the error code instead of
   * substring-matching the message.
   */
  _parseError: async (response: Response): Promise<PredictionApiError> => {
    const contentType = response.headers.get('content-type') || '';
    try {
      if (contentType.includes('application/json')) {
        const data: any = await response.json();
        const code = typeof data?.error === 'string' ? data.error : 'E010';
        const message = data?.message || data?.error || response.statusText || `HTTP ${response.status}`;
        const details = data?.details && typeof data.details === 'object' ? data.details as Record<string, unknown> : undefined;
        return new PredictionApiError(code, String(message), response.status, details);
      }
      const text = await response.text();
      const snippet = text ? text.slice(0, 500) : (response.statusText || `HTTP ${response.status}`);
      return new PredictionApiError('E010', snippet, response.status);
    } catch {
      return new PredictionApiError('E010', response.statusText || `HTTP ${response.status}`, response.status);
    }
  },

  /**
   * Get remaining daily predictions
   */
  getRemainingPredictions: async (token: PredictionAuth): Promise<PredictionRemaining> => {
    // Collapse concurrent calls — multiple screens call this on mount.
    if (_inFlightRemaining) return _inFlightRemaining;

    _inFlightRemaining = (async () => {
      try {
        const response = await authFetch(token, `${API_URL}/predictions/remaining`);

        if (!response.ok) {
          throw await PredictionsService._parseError(response);
        }

        const result = await response.json();
        if (result.success && result.data) return { ...result.data, ok: true } as PredictionRemaining;
        // Unexpected shape — flag as not-ok so callers keep their cached value
        // instead of showing a fabricated ticket count.
        logger.warn('Predictions remaining: invalid response format, using defaults');
        return { remaining: 0, total: 0, used: 0, coins: 0, predictionCost: 5, ok: false };
      } catch (error) {
        logger.error('Error getting remaining predictions:', error);
        return { remaining: 0, total: 0, used: 0, coins: 0, predictionCost: 5, ok: false };
      } finally {
        _inFlightRemaining = null;
      }
    })();

    return _inFlightRemaining;
  },

  /**
   * Submit a prediction
   */
  submitPrediction: async (
    token: PredictionAuth,
    matchData: {
      apiMatchId: string;
      predictionType: 'home' | 'draw' | 'away';
      homeTeam: string;
      awayTeam: string;
      homeTeamLogo?: string;
      awayTeamLogo?: string;
      matchDate: string;
      leagueName?: string;
      predictedHomeScore?: number;
      predictedAwayScore?: number;
      replaceOtherMode?: boolean;
    }
  ): Promise<{ prediction: Prediction; remaining?: number; updated?: boolean }> => {
    try {
      const response = await authFetch(token, `${API_URL}/predictions`, {
        method: 'POST',
        body: JSON.stringify(matchData),
      });

      if (!response.ok) {
        throw await PredictionsService._parseError(response);
      }

      const result = await response.json();

      if (result.success && result.data) {
        return result.data;
      }

      throw new PredictionApiError('E010', 'Invalid response format', response.status);
    } catch (error) {
      logger.error('Error submitting prediction:', error);
      throw error;
    }
  },

  /**
   * The user's picks for the given matches only. Throws on failure so callers
   * keep the picks they already show instead of treating them as gone.
   */
  getPredictionsForMatches: async (
    token: PredictionAuth,
    matchIds: (string | number)[],
    mode?: 'winner' | 'exact',
  ): Promise<Record<string, unknown>> => {
    if (matchIds.length === 0) return {};
    const query = encodeURIComponent(matchIds.join(','));
    const modeQuery = mode ? `&mode=${mode}` : '';
    const response = await authFetch(token, `${API_URL}/predictions/user?matchIds=${query}${modeQuery}`);
    if (!response.ok) {
      throw await PredictionsService._parseError(response);
    }
    const result = await response.json();
    if (!result.success || !result.data) {
      throw new PredictionApiError('E010', 'Invalid response format', response.status);
    }
    return result.data.predictionsMap ?? {};
  },

  /**
   * Get user predictions
   */
  getUserPredictions: async (token: PredictionAuth): Promise<{ predictions: Prediction[]; predictionsMap: Record<string, Prediction & { prediction: { type: 'home' | 'draw' | 'away' } }> }> => {
    // Collapse concurrent calls.
    if (_inFlightUserPreds) return _inFlightUserPreds;

    _inFlightUserPreds = (async () => {
      try {
        const response = await authFetch(token, `${API_URL}/predictions/user`);

        if (!response.ok) {
          throw await PredictionsService._parseError(response);
        }

        const result = await response.json();
        if (result.success && result.data) return result.data;
        // Return empty defaults instead of crashing
        logger.warn('User predictions: invalid response format, using empty defaults');
        return { predictions: [], predictionsMap: {} };
      } catch (error) {
        logger.error('Error getting user predictions:', error);
        // Return empty defaults when backend is unreachable
        return { predictions: [], predictionsMap: {} };
      } finally {
        _inFlightUserPreds = null;
      }
    })();

    return _inFlightUserPreds;
  },

  /**
   * Public prediction analytics for another user's profile
   */
  getPublicUserPredictions: async (
    username: string,
    token?: string | null,
  ): Promise<PublicUserPredictionsPayload> => {
    const key = username.trim().toLowerCase();
    const inflight = _inFlightPublicPreds.get(key);
    if (inflight) return inflight;

    const flight = (async () => {
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;

        const response = await fetch(`${API_URL}/predictions/public/${encodeURIComponent(key)}`, {
          headers,
        });

        if (!response.ok) {
          throw await PredictionsService._parseError(response);
        }

        const result = await response.json();
        if (result.success && result.data) {
          return {
            stats: result.data.stats ?? {
              total: 0,
              correct: 0,
              incorrect: 0,
              pending: 0,
              accuracy: 0,
              resolved: 0,
              totalCoinsWon: 0,
            },
            predictions: result.data.predictions ?? [],
          };
        }
        return { stats: { total: 0, correct: 0, incorrect: 0, pending: 0, accuracy: 0, resolved: 0, totalCoinsWon: 0 }, predictions: [] };
      } catch (error) {
        logger.error('Error getting public user predictions:', error);
        throw error;
      } finally {
        _inFlightPublicPreds.delete(key);
      }
    })();

    _inFlightPublicPreds.set(key, flight);
    return flight;
  },

  /**
   * Get prediction count for a specific match
   */
  getMatchPredictionCount: async (token: PredictionAuth, matchId: string): Promise<{
    home: number;
    draw: number;
    away: number;
    total: number;
  }> => {
    try {
      const response = await authFetch(token, `${API_URL}/predictions/match/${matchId}/count`);

      if (!response.ok) {
        throw await PredictionsService._parseError(response);
      }

      const result = await response.json();

      if (result.success && result.data) {
        return result.data;
      }

      throw new PredictionApiError('E010', 'Invalid response format', response.status);
    } catch (error) {
      logger.error('Error getting match prediction count:', error);
      throw error;
    }
  },

  /**
   * King of the Game (winner) / King of Results (exact) board.
   * `mode=winner|exact` keeps the legacy accuracy leaderboard untouched.
   */
  getKingLeaderboard: async (
    token: PredictionAuth,
    mode: KingMode,
    period: KingPeriod,
    limit = 50,
  ): Promise<KingLeaderboard> => {
    const response = await authFetch(
      token,
      `${API_URL}/predictions/leaderboard?mode=${mode}&period=${period}&limit=${limit}`,
    );
    if (!response.ok) {
      throw await PredictionsService._parseError(response);
    }
    const result = await response.json();
    if (!result?.success || !result.data) {
      throw new PredictionApiError('E010', 'Invalid response format', response.status);
    }
    return result.data as KingLeaderboard;
  },

  /** Raw list-view fixtures for the day's top 10 King matches, plus the server's Cairo calendar. */
  getKingMatches: async (
    date: string,
    options?: { fresh?: boolean },
  ): Promise<{ fixtures: unknown[]; calendar: { today: string; days: string[] } | null }> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const fresh = options?.fresh ? '&fresh=1' : '';
    let response: Response;
    try {
      response = await fetch(
        `${API_URL}/predictions/king/matches?date=${encodeURIComponent(date)}${fresh}`,
        { headers: { 'Content-Type': 'application/json' }, signal: controller.signal },
      );
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      throw await PredictionsService._parseError(response);
    }
    const result = await response.json();
    if (!result?.success || !Array.isArray(result.data)) {
      throw new PredictionApiError('E010', 'Invalid response format', response.status);
    }
    const days = result.weekBounds?.days;
    const calendar =
      typeof result.serverDayCairo === 'string' && Array.isArray(days) && days.length === 7
        ? { today: result.serverDayCairo as string, days: days as string[] }
        : null;
    return { fixtures: result.data, calendar };
  },

  /** The signed-in user's King predictions for one mode, 20 per page. */
  getKingHistory: async (
    token: PredictionAuth,
    mode: KingMode,
    status: KingHistoryStatus,
    page: number,
  ): Promise<KingHistory> => {
    const response = await authFetch(
      token,
      `${API_URL}/predictions/king/history?mode=${mode}&status=${status}&page=${page}`,
    );
    if (!response.ok) {
      throw await PredictionsService._parseError(response);
    }
    const result = await response.json();
    if (!result?.success || !result.data) {
      throw new PredictionApiError('E010', 'Invalid response format', response.status);
    }
    return result.data as KingHistory;
  },
};
