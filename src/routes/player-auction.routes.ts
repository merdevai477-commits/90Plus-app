/**
 * AI Auction ("المزاد الذكي") — mounted at /api/player-auction
 */

import { Router, type Request, type Response } from 'express';
import { getAuth } from '@clerk/express';
import { ErrorCode, sendError } from '../constants/errors';
import { requireAuth } from '../middleware/clerk.middleware';
import { logger } from '../utils/logger';
import {
  analyzeAuctionSquads,
  createAuctionRoom,
  getAuctionLeaderboard,
  getAuctionMatchPlayers,
  getAuctionRoom,
  getDailyAuctionUsageServer,
  getTodayAuctionMatches,
  joinAuctionRoom,
  recordAuctionMatchResult,
  setAuctionRoomGuestReady,
  startAuctionRoom,
  type AuctionAnalysisInputPlayer,
  type AuctionLang,
} from '../services/player-auction.service';

const router = Router();

function resolveAuthUserId(req: Request): string | undefined {
  try {
    if (typeof req.auth === 'function') {
      const auth = getAuth(req);
      if (auth?.userId) return auth.userId;
    }
  } catch {
    // Fall through to object-style req.auth attached by requireAuth
  }
  if (req.auth && typeof req.auth === 'object' && typeof req.auth.userId === 'string' && req.auth.userId) {
    return req.auth.userId;
  }
  if (req.authContext?.userId) return req.authContext.userId;
  return undefined;
}

function resolveLang(req: Request): AuctionLang {
  const raw = String(req.query.lang ?? req.headers['accept-language'] ?? 'ar').toLowerCase();
  return raw.startsWith('en') ? 'en' : 'ar';
}

router.get('/matches', async (req: Request, res: Response): Promise<void> => {
  try {
    const matches = await getTodayAuctionMatches(resolveLang(req));
    res.json({ success: true, data: { matches, total: matches.length } });
  } catch (err) {
    logger.error('[PlayerAuction] GET /matches failed:', err);
    sendError(req, res, ErrorCode.INTERNAL, 'Failed to load today auction matches');
  }
});

router.get('/matches/:fixtureId/players', async (req: Request, res: Response): Promise<void> => {
  try {
    const rawId = Array.isArray(req.params.fixtureId) ? req.params.fixtureId[0] : req.params.fixtureId;
    const fixtureId = Number.parseInt(rawId, 10) || 0;
    const homeTeamId = Number.parseInt(String(req.query.homeTeamId ?? ''), 10) || undefined;
    const awayTeamId = Number.parseInt(String(req.query.awayTeamId ?? ''), 10) || undefined;
    const homeName = typeof req.query.homeName === 'string' ? req.query.homeName : undefined;
    const awayName = typeof req.query.awayName === 'string' ? req.query.awayName : undefined;

    const players = await getAuctionMatchPlayers({
      fixtureId,
      homeTeamId,
      awayTeamId,
      homeName,
      awayName,
      lang: resolveLang(req),
    });

    res.json({ success: true, data: { players, total: players.length } });
  } catch (err) {
    logger.error('[PlayerAuction] GET /matches/:fixtureId/players failed:', err);
    sendError(req, res, ErrorCode.INTERNAL, 'Failed to load match players');
  }
});

router.post('/analyze', async (req: Request, res: Response): Promise<void> => {
  try {
    const body = (req.body ?? {}) as {
      userPlayers?: AuctionAnalysisInputPlayer[];
      opponentPlayers?: AuctionAnalysisInputPlayer[];
      userScore?: number;
      opponentScore?: number;
      userBudget?: number;
      opponentBudget?: number;
      opponentName?: string;
      lang?: string;
    };

    const lang: AuctionLang =
      String(body.lang ?? resolveLang(req)).toLowerCase().startsWith('en') ? 'en' : 'ar';

    const analysis = await analyzeAuctionSquads({
      userPlayers: Array.isArray(body.userPlayers) ? body.userPlayers : [],
      opponentPlayers: Array.isArray(body.opponentPlayers) ? body.opponentPlayers : [],
      userScore: Number(body.userScore ?? 0),
      opponentScore: Number(body.opponentScore ?? 0),
      userBudget: Number(body.userBudget ?? 0),
      opponentBudget: Number(body.opponentBudget ?? 0),
      opponentName: typeof body.opponentName === 'string' && body.opponentName.trim() ? body.opponentName.trim() : 'AI',
      lang,
    });

    res.json({ success: true, data: analysis });
  } catch (err) {
    logger.error('[PlayerAuction] POST /analyze failed:', err);
    sendError(req, res, ErrorCode.INTERNAL, 'Failed to analyze auction squads');
  }
});

// ============================================================================
// Private Auction Rooms
// ============================================================================

router.post('/rooms', async (req: Request, res: Response): Promise<void> => {
  try {
    const body = (req.body ?? {}) as {
      hostUserId?: string;
      hostName?: string;
      hostAvatar?: string | null;
      homeTeam?: { id?: number; name?: string; logo?: string | null };
      awayTeam?: { id?: number; name?: string; logo?: string | null };
      budgetMillions?: number;
      durationMinutes?: number;
    };

    const hostUserId = resolveAuthUserId(req) || body.hostUserId || `guest-${Date.now()}`;
    if (!body.homeTeam?.name || !body.awayTeam?.name) {
      sendError(req, res, ErrorCode.VALIDATION, 'Two teams are required to create a room');
      return;
    }

    const room = await createAuctionRoom({
      hostUserId,
      hostName: body.hostName || 'Host',
      hostAvatar: body.hostAvatar ?? null,
      homeTeam: {
        id: Number(body.homeTeam.id || 0),
        name: body.homeTeam.name.trim(),
        logo: body.homeTeam.logo ?? null,
      },
      awayTeam: {
        id: Number(body.awayTeam.id || 0),
        name: body.awayTeam.name.trim(),
        logo: body.awayTeam.logo ?? null,
      },
      budgetMillions: Number(body.budgetMillions || 300),
      durationMinutes: Number(body.durationMinutes || 2),
    });

    res.json({ success: true, data: { room } });
  } catch (err) {
    logger.error('[PlayerAuction] POST /rooms failed:', err);
    sendError(req, res, ErrorCode.INTERNAL, 'Failed to create auction room');
  }
});

router.get('/rooms/:code', async (req: Request, res: Response): Promise<void> => {
  try {
    const rawCode = Array.isArray(req.params.code) ? req.params.code[0] : req.params.code;
    const room = await getAuctionRoom(rawCode);
    if (!room) {
      sendError(req, res, ErrorCode.NOT_FOUND, 'Room not found');
      return;
    }
    res.json({ success: true, data: { room } });
  } catch (err) {
    logger.error('[PlayerAuction] GET /rooms/:code failed:', err);
    sendError(req, res, ErrorCode.INTERNAL, 'Failed to load auction room');
  }
});

router.post('/rooms/:code/join', async (req: Request, res: Response): Promise<void> => {
  try {
    const rawCode = Array.isArray(req.params.code) ? req.params.code[0] : req.params.code;
    const body = (req.body ?? {}) as { userId?: string; name?: string; avatar?: string | null };
    const userId = resolveAuthUserId(req) || body.userId || `guest-${Date.now()}`;
    const room = await joinAuctionRoom(rawCode, {
      userId,
      name: body.name || 'Player',
      avatar: body.avatar ?? null,
    });
    if (!room) {
      sendError(req, res, ErrorCode.NOT_FOUND, 'Room not found');
      return;
    }
    res.json({ success: true, data: { room } });
  } catch (err) {
    logger.error('[PlayerAuction] POST /rooms/:code/join failed:', err);
    sendError(req, res, ErrorCode.INTERNAL, 'Failed to join auction room');
  }
});

router.post('/rooms/:code/ready', async (req: Request, res: Response): Promise<void> => {
  try {
    const rawCode = Array.isArray(req.params.code) ? req.params.code[0] : req.params.code;
    const body = (req.body ?? {}) as { userId?: string };
    const userId = resolveAuthUserId(req) || body.userId || '';
    const room = await setAuctionRoomGuestReady(rawCode, userId);
    if (!room) {
      sendError(req, res, ErrorCode.NOT_FOUND, 'Room not found');
      return;
    }
    res.json({ success: true, data: { room } });
  } catch (err) {
    logger.error('[PlayerAuction] POST /rooms/:code/ready failed:', err);
    sendError(req, res, ErrorCode.INTERNAL, 'Failed to set ready state');
  }
});

router.post('/rooms/:code/start', async (req: Request, res: Response): Promise<void> => {
  try {
    const rawCode = Array.isArray(req.params.code) ? req.params.code[0] : req.params.code;
    const body = (req.body ?? {}) as { userId?: string };
    const userId = resolveAuthUserId(req) || body.userId || '';
    const { room, error } = await startAuctionRoom(rawCode, userId);
    if (!room) {
      sendError(req, res, ErrorCode.NOT_FOUND, 'Room not found');
      return;
    }
    if (error) {
      sendError(req, res, ErrorCode.VALIDATION, error);
      return;
    }
    res.json({ success: true, data: { room } });
  } catch (err) {
    logger.error('[PlayerAuction] POST /rooms/:code/start failed:', err);
    sendError(req, res, ErrorCode.INTERNAL, 'Failed to start auction room');
  }
});

// ============================================================================
// Leaderboard & Match Completion (Win = 3 pts, Draw = 1 pt, Loss = 0 pts)
// ============================================================================

router.get('/leaderboard', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = resolveAuthUserId(req) || (typeof req.query.userId === 'string' ? req.query.userId : undefined);
    const limit = Math.min(100, Math.max(10, Number.parseInt(String(req.query.limit ?? '50'), 10) || 50));
    const data = await getAuctionLeaderboard(userId, limit);
    res.json({ success: true, data });
  } catch (err) {
    logger.error('[PlayerAuction] GET /leaderboard failed:', err);
    sendError(req, res, ErrorCode.INTERNAL, 'Failed to load auction leaderboard');
  }
});

router.get('/daily-usage', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = resolveAuthUserId(req) || (typeof req.query.userId === 'string' ? req.query.userId : '');
    const usage = await getDailyAuctionUsageServer(userId);
    res.json({ success: true, data: usage });
  } catch (err) {
    logger.error('[PlayerAuction] GET /daily-usage failed:', err);
    sendError(req, res, ErrorCode.INTERNAL, 'Failed to load daily auction usage');
  }
});

router.post('/complete', requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const body = (req.body ?? {}) as {
      sessionId?: string;
      displayName?: string;
      avatar?: string | null;
      opponentId?: string;
      opponentName?: string;
      opponentType?: 'ai' | 'real';
      userScore?: number;
      opponentScore?: number;
      matchTitle?: string;
    };

    const userId = resolveAuthUserId(req);
    if (!userId) {
      sendError(req, res, ErrorCode.AUTHENTICATION, 'Authentication required to record auction result');
      return;
    }

    const usage = await getDailyAuctionUsageServer(userId);
    if (usage.remaining <= 0) {
      sendError(req, res, ErrorCode.RATE_LIMIT, 'Daily auction limit (30 matches) reached');
      return;
    }

    const sessionId = (body.sessionId || `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`).slice(0, 120);
    const userScore = Math.max(0, Math.min(20, Math.round(Number(body.userScore ?? 0))));
    const opponentScore = Math.max(0, Math.min(20, Math.round(Number(body.opponentScore ?? 0))));

    const result = await recordAuctionMatchResult({
      sessionId,
      userId,
      displayName: body.displayName,
      avatar: body.avatar ?? null,
      opponentId: body.opponentId || 'ai-bot',
      opponentName: body.opponentName || 'AI Bot',
      opponentType: body.opponentType === 'real' ? 'real' : 'ai',
      userScore,
      opponentScore,
      matchTitle: body.matchTitle,
    });

    res.json({ success: true, data: result });
  } catch (err) {
    logger.error('[PlayerAuction] POST /complete failed:', err);
    sendError(req, res, ErrorCode.INTERNAL, 'Failed to record auction match result');
  }
});

export default router;
