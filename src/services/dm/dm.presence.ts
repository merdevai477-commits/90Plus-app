import { DM_CONFIG, DM_REDIS_KEYS } from '../../config/dm.config';
import prisma from '../../lib/prisma';
import { getRedisClient, isRedisConnected } from '../../lib/redis';
import { logger } from '../../utils/logger';
import { getBlockedPairIds } from '../block.service';
import { isUserUnavailable } from './dm.policy';
import type { DmPresenceDTO } from './dm.types';

function activeRedis() {
  const redis = getRedisClient();
  return redis && isRedisConnected() ? redis : null;
}

export async function onUserSocketConnect(
  userId: string,
  socketId: string,
  now = Date.now(),
): Promise<{ transitionedOnline: boolean; watchedConvIds: string[] }> {
  const redis = activeRedis();
  if (!redis) return { transitionedOnline: false, watchedConvIds: [] };

  try {
    const userKey = DM_REDIS_KEYS.presenceUser(userId);
    const watchKey = `dm:presence:watch:${userId}`;
    const expiresAt = now + DM_CONFIG.presenceTtlMs;

    const tx = redis.pipeline();
    tx.zremrangebyscore(userKey, '-inf', String(now));
    tx.zcard(userKey);
    tx.zadd(userKey, String(expiresAt), socketId);
    tx.expire(userKey, DM_CONFIG.presenceKeyTtlSec);
    tx.zremrangebyscore(watchKey, '-inf', String(now));
    tx.zrangebyscore(watchKey, String(now), '+inf');
    const results = await tx.exec();

    const prevCount = Number(results?.[1]?.[1] ?? 0);
    const watchedConvIds = Array.isArray(results?.[5]?.[1]) ? (results[5][1] as string[]) : [];
    return {
      transitionedOnline: prevCount === 0,
      watchedConvIds,
    };
  } catch (err) {
    logger.debug('[dm.presence] connect error', { message: err instanceof Error ? err.message : String(err) });
    return { transitionedOnline: false, watchedConvIds: [] };
  }
}

export async function onUserSocketDisconnect(
  userId: string,
  socketId: string,
  activeConvId: string | null | undefined,
  now = Date.now(),
): Promise<{ transitionedOffline: boolean; lastSeenAt: Date | null; watchedConvIds: string[] }> {
  const redis = activeRedis();
  if (activeConvId && redis) {
    await leaveConversationPresence(userId, socketId, activeConvId);
  }

  if (!redis) {
    return { transitionedOffline: false, lastSeenAt: null, watchedConvIds: [] };
  }

  try {
    const userKey = DM_REDIS_KEYS.presenceUser(userId);
    const watchKey = `dm:presence:watch:${userId}`;

    const tx = redis.pipeline();
    tx.zrem(userKey, socketId);
    tx.zremrangebyscore(userKey, '-inf', String(now));
    tx.zcard(userKey);
    tx.zremrangebyscore(watchKey, '-inf', String(now));
    tx.zrangebyscore(watchKey, String(now), '+inf');
    const results = await tx.exec();

    const remaining = Number(results?.[2]?.[1] ?? 0);
    const watchedConvIds = Array.isArray(results?.[4]?.[1]) ? (results[4][1] as string[]) : [];

    if (remaining > 0) {
      return { transitionedOffline: false, lastSeenAt: null, watchedConvIds: [] };
    }

    const lastSeen = new Date(now);
    const throttleKey = DM_REDIS_KEYS.lastSeenThrottle(userId);
    const acquired = await redis.set(throttleKey, '1', 'EX', DM_CONFIG.lastSeenThrottleSec, 'NX');
    if (acquired) {
      await prisma.user
        .update({
          where: { id: userId },
          data: { dmLastSeenAt: lastSeen },
        })
        .catch((err) => {
          logger.debug('[dm.presence] persist dmLastSeenAt failed', {
            userId,
            message: err instanceof Error ? err.message : String(err),
          });
        });
    }

    return {
      transitionedOffline: true,
      lastSeenAt: lastSeen,
      watchedConvIds,
    };
  } catch (err) {
    logger.debug('[dm.presence] disconnect error', { message: err instanceof Error ? err.message : String(err) });
    return { transitionedOffline: false, lastSeenAt: null, watchedConvIds: [] };
  }
}

export async function joinConversationPresence(
  userId: string,
  socketId: string,
  conversationId: string,
  peerUserIds: string[],
  now = Date.now(),
): Promise<void> {
  const redis = activeRedis();
  if (!redis) return;
  try {
    const convKey = DM_REDIS_KEYS.presenceConv(conversationId);
    const expiresAt = now + DM_CONFIG.presenceTtlMs;
    const tx = redis.pipeline();
    tx.zremrangebyscore(convKey, '-inf', String(now));
    tx.zadd(convKey, String(expiresAt), `${userId}:${socketId}`);
    tx.expire(convKey, DM_CONFIG.presenceKeyTtlSec);

    const watchExpires = now + DM_CONFIG.presenceKeyTtlSec * 1000;
    for (const peerId of peerUserIds) {
      if (peerId === userId) continue;
      const watchKey = `dm:presence:watch:${peerId}`;
      tx.zadd(watchKey, String(watchExpires), conversationId);
      tx.expire(watchKey, DM_CONFIG.presenceKeyTtlSec);
    }
    await tx.exec();
  } catch (err) {
    logger.debug('[dm.presence] joinConv error', { message: err instanceof Error ? err.message : String(err) });
  }
}

export async function leaveConversationPresence(
  userId: string,
  socketId: string,
  conversationId: string,
): Promise<void> {
  const redis = activeRedis();
  if (!redis) return;
  try {
    await redis.zrem(DM_REDIS_KEYS.presenceConv(conversationId), `${userId}:${socketId}`);
  } catch {
    // non-fatal
  }
}

export async function refreshPresenceHeartbeat(
  userId: string,
  socketId: string,
  activeConversationId: string | null | undefined,
  peerUserIds: string[],
  now = Date.now(),
): Promise<void> {
  const redis = activeRedis();
  if (!redis) return;
  try {
    const expiresAt = now + DM_CONFIG.presenceTtlMs;
    const userKey = DM_REDIS_KEYS.presenceUser(userId);
    const tx = redis.pipeline();
    tx.zadd(userKey, String(expiresAt), socketId);
    tx.expire(userKey, DM_CONFIG.presenceKeyTtlSec);

    if (activeConversationId) {
      const convKey = DM_REDIS_KEYS.presenceConv(activeConversationId);
      tx.zadd(convKey, String(expiresAt), `${userId}:${socketId}`);
      tx.expire(convKey, DM_CONFIG.presenceKeyTtlSec);

      const watchExpires = now + DM_CONFIG.presenceKeyTtlSec * 1000;
      for (const peerId of peerUserIds) {
        if (peerId === userId) continue;
        const watchKey = `dm:presence:watch:${peerId}`;
        tx.zadd(watchKey, String(watchExpires), activeConversationId);
        tx.expire(watchKey, DM_CONFIG.presenceKeyTtlSec);
      }
    }
    await tx.exec();
  } catch {
    // non-fatal
  }
}

export async function isUserViewingConversation(
  userId: string,
  conversationId: string,
  now = Date.now(),
): Promise<boolean> {
  const redis = activeRedis();
  if (!redis) return false;
  try {
    const convKey = DM_REDIS_KEYS.presenceConv(conversationId);
    const members = await redis.zrangebyscore(convKey, String(now), '+inf');
    const prefix = `${userId}:`;
    return members.some((m) => m.startsWith(prefix));
  } catch {
    return false;
  }
}

export async function setTypingState(
  conversationId: string,
  userId: string,
  isTyping: boolean,
): Promise<void> {
  const redis = activeRedis();
  if (!redis) return;
  try {
    const key = DM_REDIS_KEYS.typingState(conversationId, userId);
    if (isTyping) {
      await redis.setex(key, DM_CONFIG.typingTtlSec, '1');
    } else {
      await redis.del(key);
    }
  } catch {
    // non-fatal
  }
}

export async function getOnlineFlags(userIds: string[], now = Date.now()): Promise<Map<string, boolean>> {
  const unique = [...new Set(userIds.filter(Boolean))];
  const map = new Map<string, boolean>();
  for (const id of unique) map.set(id, false);
  if (unique.length === 0) return map;

  const redis = activeRedis();
  if (!redis) return map;

  try {
    const tx = redis.pipeline();
    for (const id of unique) {
      tx.zcount(DM_REDIS_KEYS.presenceUser(id), String(now), '+inf');
    }
    const results = await tx.exec();
    unique.forEach((id, idx) => {
      const count = Number(results?.[idx]?.[1] ?? 0);
      map.set(id, count > 0);
    });
  } catch {
    // degraded -> all false
  }
  return map;
}

export async function getPresenceBatch(
  viewerUserId: string,
  targetUserIds: string[],
): Promise<Record<string, DmPresenceDTO>> {
  const uniqueIds = [...new Set(targetUserIds)].slice(0, DM_CONFIG.maxPresenceBatchSize);
  const result: Record<string, DmPresenceDTO> = {};
  if (uniqueIds.length === 0) return result;

  const [blockedSet, users, onlineMap] = await Promise.all([
    getBlockedPairIds(viewerUserId),
    prisma.user.findMany({
      where: { id: { in: uniqueIds } },
      select: {
        id: true,
        ageTier: true,
        isDeleted: true,
        isBanned: true,
        isSuspended: true,
        suspendedUntil: true,
        dmLastSeenAt: true,
      },
    }),
    getOnlineFlags(uniqueIds),
  ]);

  const userMap = new Map(users.map((u) => [u.id, u]));
  const now = new Date();

  for (const uid of uniqueIds) {
    const user = userMap.get(uid) ?? null;
    if (!user || blockedSet.has(uid) || isUserUnavailable(user, now)) {
      result[uid] = { isOnline: false, lastSeenAt: null };
      continue;
    }
    const isOnline = onlineMap.get(uid) ?? false;
    result[uid] = {
      isOnline,
      lastSeenAt: isOnline ? null : user.dmLastSeenAt ? user.dmLastSeenAt.toISOString() : null,
    };
  }

  return result;
}
