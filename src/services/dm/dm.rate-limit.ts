import { createHash } from 'crypto';
import { DM_CONFIG, DM_REDIS_KEYS } from '../../config/dm.config';
import { getRedisClient, isRedisConnected } from '../../lib/redis';
import { dmIncr } from './dm.metrics';
import { DmError } from './dm.types';

interface LocalWindowEntry {
  count: number;
  resetAt: number;
}

const LOCAL_MAP_CAP = 2000;
const localCounters = new Map<string, LocalWindowEntry>();
const localFlood = new Map<string, { hash: string; expiresAt: number }>();

function setBounded<K, V>(map: Map<K, V>, key: K, val: V): void {
  if (!map.has(key) && map.size >= LOCAL_MAP_CAP) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

const FIXED_WINDOW_LUA = `
local c = tonumber(redis.call('INCR', KEYS[1]))
if c == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
local ttl = tonumber(redis.call('TTL', KEYS[1]))
if ttl < 1 then ttl = tonumber(ARGV[1]) end
return {c, ttl}
`;

async function consumeWindow(
  key: string,
  limit: number,
  windowSec: number,
  now = Date.now(),
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const redis = getRedisClient();
  if (redis && isRedisConnected()) {
    try {
      const res = (await redis.eval(FIXED_WINDOW_LUA, 1, key, String(windowSec))) as [number, number];
      const count = Number(res?.[0] ?? 0);
      const ttl = Math.max(1, Number(res?.[1] ?? windowSec));
      return { allowed: count <= limit, retryAfterSec: ttl };
    } catch {
      // Fall back to bounded per-instance map when Redis errors
    }
  }

  const existing = localCounters.get(key);
  if (!existing || existing.resetAt <= now) {
    setBounded(localCounters, key, { count: 1, resetAt: now + windowSec * 1000 });
    return { allowed: true, retryAfterSec: 0 };
  }

  existing.count += 1;
  if (existing.count > limit) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export async function consumeSendRateLimit(userId: string): Promise<void> {
  const burst = await consumeWindow(
    DM_REDIS_KEYS.rlSendBurst(userId),
    DM_CONFIG.sendBurstCount,
    DM_CONFIG.sendBurstWindowSec,
  );
  if (!burst.allowed) {
    dmIncr('rateLimited');
    throw new DmError(429, 'DM_RATE_LIMITED', 'Sending messages too quickly', burst.retryAfterSec);
  }

  const minute = await consumeWindow(
    DM_REDIS_KEYS.rlSendMin(userId),
    DM_CONFIG.sendPerMin,
    60,
  );
  if (!minute.allowed) {
    dmIncr('rateLimited');
    throw new DmError(429, 'DM_RATE_LIMITED', 'Message rate limit exceeded', minute.retryAfterSec);
  }
}

export async function consumeNewConvRateLimit(userId: string): Promise<void> {
  const res = await consumeWindow(DM_REDIS_KEYS.rlNewConv(userId), DM_CONFIG.newConvPerHour, 3600);
  if (!res.allowed) {
    dmIncr('rateLimited');
    throw new DmError(429, 'DM_RATE_LIMITED', 'Too many new conversations started', res.retryAfterSec);
  }
}

export async function consumeReactionRateLimit(userId: string): Promise<void> {
  const res = await consumeWindow(DM_REDIS_KEYS.rlReact(userId), DM_CONFIG.reactPerMin, 60);
  if (!res.allowed) {
    dmIncr('rateLimited');
    throw new DmError(429, 'DM_RATE_LIMITED', 'Reaction rate limit exceeded', res.retryAfterSec);
  }
}

export async function consumeMutateRateLimit(userId: string): Promise<void> {
  const res = await consumeWindow(DM_REDIS_KEYS.rlMutate(userId), DM_CONFIG.mutatePerMin, 60);
  if (!res.allowed) {
    dmIncr('rateLimited');
    throw new DmError(429, 'DM_RATE_LIMITED', 'Too many message updates', res.retryAfterSec);
  }
}

export async function consumeReportRateLimit(userId: string): Promise<void> {
  const res = await consumeWindow(DM_REDIS_KEYS.rlReport(userId), DM_CONFIG.reportPerHour, 3600);
  if (!res.allowed) {
    dmIncr('rateLimited');
    throw new DmError(429, 'DM_RATE_LIMITED', 'Report rate limit exceeded', res.retryAfterSec);
  }
}

export async function consumeIpConnectRateLimit(ip: string): Promise<boolean> {
  const res = await consumeWindow(DM_REDIS_KEYS.rlIpConnect(ip), DM_CONFIG.ipConnectPerMin, 60);
  return res.allowed;
}

export async function consumeTypingRateLimit(userId: string, convId: string, now = Date.now()): Promise<boolean> {
  const redis = getRedisClient();
  const cooldownKey = DM_REDIS_KEYS.rlTypingCooldown(userId, convId);
  if (redis && isRedisConnected()) {
    try {
      const setOk = await redis.set(
        cooldownKey,
        '1',
        'PX',
        DM_CONFIG.typingMinIntervalMs,
        'NX',
      );
      if (!setOk) return false;
      const minRes = await consumeWindow(DM_REDIS_KEYS.rlTypingMin(userId), DM_CONFIG.typingPerMin, 60, now);
      return minRes.allowed;
    } catch {
      // Fallback below
    }
  }

  const prev = localCounters.get(cooldownKey);
  if (prev && prev.resetAt > now) {
    return false;
  }
  setBounded(localCounters, cooldownKey, { count: 1, resetAt: now + DM_CONFIG.typingMinIntervalMs });
  const minRes = await consumeWindow(DM_REDIS_KEYS.rlTypingMin(userId), DM_CONFIG.typingPerMin, 60, now);
  return minRes.allowed;
}

export function hashNormalizedText(text: string): string {
  return createHash('sha256').update(text.toLowerCase()).digest('hex');
}

export async function checkDuplicateMessageFlood(userId: string, convId: string, text: string, now = Date.now()): Promise<void> {
  const hash = hashNormalizedText(text);
  const key = DM_REDIS_KEYS.rlFlood(userId, convId);
  const redis = getRedisClient();

  if (redis && isRedisConnected()) {
    try {
      const existing = await redis.get(key);
      if (existing === hash) {
        const ttl = Math.max(1, await redis.ttl(key));
        dmIncr('rateLimited');
        throw new DmError(429, 'DM_DUPLICATE_FLOOD', 'Identical message sent too recently', ttl);
      }
      return;
    } catch (err) {
      if (err instanceof DmError) throw err;
    }
  }

  const entry = localFlood.get(key);
  if (entry && entry.expiresAt > now && entry.hash === hash) {
    const ttl = Math.max(1, Math.ceil((entry.expiresAt - now) / 1000));
    dmIncr('rateLimited');
    throw new DmError(429, 'DM_DUPLICATE_FLOOD', 'Identical message sent too recently', ttl);
  }
}

export async function recordMessageFlood(userId: string, convId: string, text: string, now = Date.now()): Promise<void> {
  const hash = hashNormalizedText(text);
  const key = DM_REDIS_KEYS.rlFlood(userId, convId);
  const redis = getRedisClient();
  if (redis && isRedisConnected()) {
    try {
      await redis.setex(key, DM_CONFIG.duplicateFloodSec, hash);
      return;
    } catch {
      // fallback
    }
  }
  setBounded(localFlood, key, { hash, expiresAt: now + DM_CONFIG.duplicateFloodSec * 1000 });
}

export function resetLocalDmRateLimitersForTest(): void {
  localCounters.clear();
  localFlood.clear();
}
