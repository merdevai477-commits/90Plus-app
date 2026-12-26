/**
 * /api/ass — human-review desk for community, reels, badges, and app updates.
 * Auth is a shared username/password session, not Clerk admin.
 */

import { Router, Request, Response } from 'express';
import prisma from '../lib/prisma';
import { logger } from '../utils/logger';
import { requireAssSession } from '../middleware/ass-auth.middleware';
import {
  ASS_COOKIE_NAME,
  ASS_SESSION_TTL_SECONDS,
  consumeLoginAttempt,
  createAssSession,
  credentialsMatch,
  destroyAssSession,
  isAssConfigured,
} from '../services/ass-session.service';
import {
  AssCommunityError,
  assDeleteCommunityComment,
  assDeleteCommunityPost,
  listAssCommunityComments,
  listAssCommunityPosts,
} from '../services/ass-community.service';
import {
  AssReelError,
  assDeleteReel,
  assDeleteReelComment,
  listAssReelComments,
  listAssReels,
} from '../services/ass-reels.service';
import { getAssOverview } from '../services/ass-overview.service';
import {
  EliteBadgeError,
  awardEliteBadge,
  badgeDeskOverview,
  listBadgeDefinitions,
  revokeEliteBadge,
} from '../services/elite-badge.service';
import { listBadgeCandidates, searchBadgeUsers } from '../services/elite-badge-candidates.service';
import { clearAppUpdateNotice, getAppUpdateNotice, publishAppUpdateNotice } from '../services/app-update-notice.service';
import {
  BroadcastChannelError,
  deleteBroadcastChannel,
  getRedirectBannerConfig,
  listBroadcastChannels,
  saveRedirectBannerConfig,
  updateBroadcastChannelUrl,
  upsertBroadcastChannel,
} from '../services/broadcast-channels.service';
import type { EliteAwardDuration } from '../data/elite-badge-catalog';

const router = Router();

function cookieOpts() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: ASS_SESSION_TTL_SECONDS * 1000,
  };
}

function clientIp(req: Request): string {
  const xf = req.headers['x-forwarded-for'];
  if (typeof xf === 'string' && xf.trim()) return xf.split(',')[0].trim();
  return req.ip || 'unknown';
}

router.post('/login', async (req: Request, res: Response): Promise<void> => {
  if (!isAssConfigured()) {
    res.status(503).json({ status: 'ERROR', message: 'AsS desk is not configured' });
    return;
  }
  const ip = clientIp(req);
  if (!consumeLoginAttempt(ip)) {
    res.status(429).json({ status: 'ERROR', message: 'Too many attempts' });
    return;
  }
  const username = typeof req.body?.username === 'string' ? req.body.username : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!credentialsMatch(username, password)) {
    res.status(401).json({ status: 'ERROR', message: 'Invalid credentials' });
    return;
  }
  try {
    const token = await createAssSession();
    res.cookie(ASS_COOKIE_NAME, token, cookieOpts());
    res.json({ status: 'SUCCESS', data: { ok: true } });
  } catch (err: any) {
    logger.error('[AsS] login failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Login failed' });
  }
});

router.post('/logout', async (req: Request, res: Response): Promise<void> => {
  await destroyAssSession(req.cookies?.[ASS_COOKIE_NAME]);
  res.clearCookie(ASS_COOKIE_NAME, { path: '/' });
  res.json({ status: 'SUCCESS' });
});

router.get('/me', requireAssSession, (_req: Request, res: Response): void => {
  res.json({ status: 'SUCCESS', data: { ok: true } });
});

router.get('/overview', requireAssSession, async (_req: Request, res: Response): Promise<void> => {
  try {
    const data = await getAssOverview();
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data });
  } catch (err) {
    logger.error('[AsS] overview failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to load overview' });
  }
});

router.get('/community/posts', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const filterRaw = typeof req.query.filter === 'string' ? req.query.filter : 'all';
    const orderRaw = typeof req.query.order === 'string' ? req.query.order : 'newest';
    const filter = filterRaw === 'reported' || filterRaw === 'ai' ? filterRaw : 'all';
    const order = orderRaw === 'oldest' ? 'oldest' : 'newest';
    const limit = Math.min(Number.parseInt(String(req.query.limit ?? ''), 10) || 80, 200);
    const posts = await listAssCommunityPosts({ filter, order, limit });
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data: posts });
  } catch (err) {
    logger.error('[AsS] list community posts failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to load posts' });
  }
});

router.post('/community/posts/:id/delete', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
    const result = await assDeleteCommunityPost(id, reason);
    res.json({ status: 'SUCCESS', data: result });
  } catch (err: any) {
    if (err instanceof AssCommunityError) {
      res.status(err.status).json({ status: 'ERROR', message: err.message, code: err.code });
      return;
    }
    logger.error('[AsS] delete community post failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to delete post' });
  }
});

router.get('/community/comments', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const filterRaw = typeof req.query.filter === 'string' ? req.query.filter : 'all';
    const orderRaw = typeof req.query.order === 'string' ? req.query.order : 'newest';
    const filter = filterRaw === 'reported' || filterRaw === 'ai' ? filterRaw : 'all';
    const order = orderRaw === 'oldest' ? 'oldest' : 'newest';
    const limit = Math.min(Number.parseInt(String(req.query.limit ?? ''), 10) || 80, 200);
    const comments = await listAssCommunityComments({ filter, order, limit });
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data: comments });
  } catch (err) {
    logger.error('[AsS] list community comments failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to load comments' });
  }
});

function assContentFilter(raw: unknown): 'all' | 'reported' | 'ai' {
  return raw === 'reported' || raw === 'ai' ? raw : 'all';
}

router.get('/reels', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const orderRaw = typeof req.query.order === 'string' ? req.query.order : 'newest';
    const reels = await listAssReels({
      filter: assContentFilter(req.query.filter),
      order: orderRaw === 'oldest' ? 'oldest' : 'newest',
      limit: Math.min(Number.parseInt(String(req.query.limit ?? ''), 10) || 80, 200),
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data: reels });
  } catch (err) {
    logger.error('[AsS] list reels failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to load reels' });
  }
});

router.post('/reels/:id/delete', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
    const result = await assDeleteReel(id, reason);
    res.json({ status: 'SUCCESS', data: result });
  } catch (err: any) {
    if (err instanceof AssReelError) {
      res.status(err.status).json({ status: 'ERROR', message: err.message, code: err.code });
      return;
    }
    logger.error('[AsS] delete reel failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to delete reel' });
  }
});

router.get('/reels/comments', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const orderRaw = typeof req.query.order === 'string' ? req.query.order : 'newest';
    const comments = await listAssReelComments({
      filter: assContentFilter(req.query.filter),
      order: orderRaw === 'oldest' ? 'oldest' : 'newest',
      limit: Math.min(Number.parseInt(String(req.query.limit ?? ''), 10) || 80, 200),
    });
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data: comments });
  } catch (err) {
    logger.error('[AsS] list reel comments failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to load reel comments' });
  }
});

router.post('/reels/comments/:id/delete', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
    const result = await assDeleteReelComment(id, reason);
    res.json({ status: 'SUCCESS', data: result });
  } catch (err: any) {
    if (err instanceof AssReelError) {
      res.status(err.status).json({ status: 'ERROR', message: err.message, code: err.code });
      return;
    }
    logger.error('[AsS] delete reel comment failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to delete reel comment' });
  }
});

router.post('/community/comments/:id/delete', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
    const result = await assDeleteCommunityComment(id, reason);
    res.json({ status: 'SUCCESS', data: result });
  } catch (err: any) {
    if (err instanceof AssCommunityError) {
      res.status(err.status).json({ status: 'ERROR', message: err.message, code: err.code });
      return;
    }
    logger.error('[AsS] delete community comment failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to delete comment' });
  }
});

router.get('/badges/definitions', requireAssSession, async (_req: Request, res: Response): Promise<void> => {
  try {
    const data = await listBadgeDefinitions();
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data });
  } catch (err) {
    logger.error('[AsS] badge definitions failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to load badges' });
  }
});

router.get('/badges/overview', requireAssSession, async (_req: Request, res: Response): Promise<void> => {
  try {
    const data = await badgeDeskOverview();
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data });
  } catch (err) {
    logger.error('[AsS] badge overview failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to load badge overview' });
  }
});

router.get('/badges/users', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const data = await searchBadgeUsers(query);
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data });
  } catch (err) {
    logger.error('[AsS] badge user search failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to search users' });
  }
});

router.get('/badges/candidates', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const category = typeof req.query.category === 'string' ? req.query.category : 'points';
    const period = req.query.period === '7d' || req.query.period === '30d' ? req.query.period : 'all';
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const data = await listBadgeCandidates({ category, period, query });
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data });
  } catch (err) {
    logger.error('[AsS] badge candidates failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to load candidates' });
  }
});

router.post('/badges/awards', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const duration: EliteAwardDuration =
      req.body?.duration === '7' || req.body?.duration === '30' ? req.body.duration : 'permanent';
    const result = await awardEliteBadge({
      userId: String(req.body?.userId || ''),
      badgeKey: String(req.body?.badgeKey || ''),
      customTitle: String(req.body?.customTitle || ''),
      description: typeof req.body?.description === 'string' ? req.body.description : null,
      duration,
      actor: 'ass',
    });
    res.json({ status: 'SUCCESS', data: result });
  } catch (err: any) {
    if (err instanceof EliteBadgeError) {
      res.status(err.status).json({ status: 'ERROR', message: err.message, code: err.code });
      return;
    }
    logger.error('[AsS] award badge failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to award badge' });
  }
});

router.post('/badges/awards/:id/revoke', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const result = await revokeEliteBadge(id, 'ass');
    res.json({ status: 'SUCCESS', data: result });
  } catch (err: any) {
    if (err instanceof EliteBadgeError) {
      res.status(err.status).json({ status: 'ERROR', message: err.message, code: err.code });
      return;
    }
    logger.error('[AsS] revoke badge failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to revoke badge' });
  }
});

router.get('/app-update', requireAssSession, async (_req: Request, res: Response): Promise<void> => {
  const notice = await getAppUpdateNotice();
  res.json({ status: 'SUCCESS', data: notice });
});

router.post('/app-update', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (message.length < 2 || message.length > 280) {
    res.status(400).json({ status: 'ERROR', message: 'اكتب رسالة التحديث (من حرفين إلى 280)' });
    return;
  }
  const notice = await publishAppUpdateNotice(message);
  res.json({ status: 'SUCCESS', data: notice });
});

router.post('/app-update/clear', requireAssSession, async (_req: Request, res: Response): Promise<void> => {
  await clearAppUpdateNotice();
  res.json({ status: 'SUCCESS' });
});

/**
 * GET /api/ass/xp/seed-target
 * Profile + XP + Share & Win friends for the locked seed account.
 */
router.get('/xp/seed-target', requireAssSession, async (_req: Request, res: Response): Promise<void> => {
  try {
    const { getSeedAccountBundle } = await import('../services/seed-account-adjust.service');
    const data = await getSeedAccountBundle();
    if (!data) {
      res.status(404).json({ status: 'ERROR', message: 'Seed target account not found' });
      return;
    }
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data });
  } catch (err) {
    logger.error('[AsS] seed XP target failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to load seed XP target' });
  }
});

/**
 * POST /api/ass/xp/friends/adjust
 * Body: { delta: number } — raises/lowers converted friends and mirrors XP on profile.
 */
router.post('/xp/friends/adjust', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const { adjustSeedFriends } = await import('../services/seed-account-adjust.service');
    const rawDelta = req.body?.delta;
    const delta = typeof rawDelta === 'number' ? rawDelta : Number(rawDelta);
    const data = await adjustSeedFriends(delta);
    res.json({ status: 'SUCCESS', data });
  } catch (err: any) {
    const status = typeof err?.status === 'number' ? err.status : 500;
    if (status < 500) {
      res.status(status).json({ status: 'ERROR', message: err.message || 'Bad request' });
      return;
    }
    logger.error('[AsS] friends adjust failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to adjust friends' });
  }
});

/**
 * POST /api/ass/xp/adjust
 * Body: { delta: number } — positive awards, negative penalizes.
 * Locked to the seed Clerk account only.
 */
router.post('/xp/adjust', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const { SEED_XP_ADJUST_MAX_ABS, SEED_XP_TARGET_CLERK_ID } = await import(
      '../constants/seed-xp-target'
    );
    const rawDelta = req.body?.delta;
    const delta = typeof rawDelta === 'number' ? rawDelta : Number(rawDelta);

    if (!Number.isFinite(delta) || !Number.isInteger(delta) || delta === 0) {
      res.status(400).json({ status: 'ERROR', message: 'delta must be a non-zero integer' });
      return;
    }
    if (Math.abs(delta) > SEED_XP_ADJUST_MAX_ABS) {
      res.status(400).json({
        status: 'ERROR',
        message: `delta abs must be ≤ ${SEED_XP_ADJUST_MAX_ABS}`,
      });
      return;
    }

    const target = await prisma.user.findUnique({
      where: { clerkUserId: SEED_XP_TARGET_CLERK_ID },
      select: { id: true, username: true, xp: true, level: true },
    });
    if (!target) {
      res.status(404).json({ status: 'ERROR', message: 'Seed target account not found' });
      return;
    }

    const { awardXp, penalizeXp } = await import('../services/xp.service');
    const idempotencyKey = `ass.xp.adjust.${Date.now()}.${Math.random().toString(36).slice(2, 10)}`;
    const metadata = {
      actor: 'ass',
      seedClerkUserId: SEED_XP_TARGET_CLERK_ID,
      requestedDelta: delta,
    };

    const result =
      delta > 0
        ? await awardXp({
            userId: target.id,
            action: 'ADMIN_ADJUSTMENT',
            amount: delta,
            timezone: 'Africa/Cairo',
            idempotencyKey,
            metadata,
          })
        : await penalizeXp({
            userId: target.id,
            action: 'ADMIN_ADJUSTMENT',
            amount: Math.abs(delta),
            idempotencyKey,
            metadata,
          });

    logger.info('[AsS] XP adjust', {
      targetId: target.id,
      delta,
      awarded: result.awarded,
      newXp: result.newXp,
    });

    res.json({
      status: 'SUCCESS',
      data: {
        username: target.username,
        delta,
        awarded: result.awarded,
        xp: result.newXp,
        level: result.newLevel,
        previousXp: target.xp,
        previousLevel: target.level,
        reason: result.reason ?? 'ok',
      },
    });
  } catch (err) {
    logger.error('[AsS] XP adjust failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'Failed to adjust XP' });
  }
});

// ---------------------------------------------------------------------------
// Broadcast Channels Links Management
// ---------------------------------------------------------------------------

router.get('/broadcast-channels/banner', requireAssSession, async (_req: Request, res: Response): Promise<void> => {
  try {
    const data = await getRedirectBannerConfig();
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data });
  } catch (err) {
    logger.error('[AsS] get redirect banner failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'تعذر تحميل إعدادات البانر' });
  }
});

router.put('/broadcast-channels/banner', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const data = await saveRedirectBannerConfig({
      enabled: req.body?.enabled,
      mode: req.body?.mode,
      htmlCode: req.body?.htmlCode,
      imageUrl: req.body?.imageUrl,
      clickUrl: req.body?.clickUrl,
    });
    res.json({ status: 'SUCCESS', data });
  } catch (err) {
    if (err instanceof BroadcastChannelError) {
      res.status(err.status).json({ status: 'ERROR', message: err.message });
      return;
    }
    logger.error('[AsS] save redirect banner failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'تعذر حفظ إعدادات البانر' });
  }
});

router.get('/broadcast-channels', requireAssSession, async (_req: Request, res: Response): Promise<void> => {
  try {
    const data = await listBroadcastChannels();
    res.set('Cache-Control', 'private, no-store');
    res.json({ status: 'SUCCESS', data });
  } catch (err) {
    logger.error('[AsS] list broadcast channels failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'تعذر تحميل القنوات' });
  }
});

router.post('/broadcast-channels', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const row = await upsertBroadcastChannel(req.body?.name, req.body?.url);
    res.json({ status: 'SUCCESS', data: row });
  } catch (err) {
    if (err instanceof BroadcastChannelError) {
      res.status(err.status).json({ status: 'ERROR', message: err.message });
      return;
    }
    logger.error('[AsS] upsert broadcast channel failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'تعذر حفظ القناة' });
  }
});

router.put('/broadcast-channels/:id', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = String(req.params.id ?? '');
    const row = await updateBroadcastChannelUrl(id, req.body?.url);
    res.json({ status: 'SUCCESS', data: row });
  } catch (err) {
    if (err instanceof BroadcastChannelError) {
      res.status(err.status).json({ status: 'ERROR', message: err.message });
      return;
    }
    logger.error('[AsS] update broadcast channel failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'تعذر تحديث رابط القناة' });
  }
});

router.delete('/broadcast-channels/:id', requireAssSession, async (req: Request, res: Response): Promise<void> => {
  try {
    const id = String(req.params.id ?? '');
    await deleteBroadcastChannel(id);
    res.json({ status: 'SUCCESS' });
  } catch (err) {
    if (err instanceof BroadcastChannelError) {
      res.status(err.status).json({ status: 'ERROR', message: err.message });
      return;
    }
    logger.error('[AsS] delete broadcast channel failed:', err);
    res.status(500).json({ status: 'ERROR', message: 'تعذر حذف القناة' });
  }
});

export default router;
