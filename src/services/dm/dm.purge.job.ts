import { DM_CONFIG, DM_REDIS_KEYS } from '../../config/dm.config';
import prisma from '../../lib/prisma';
import { getRedisClient, isRedisConnected } from '../../lib/redis';
import { logger } from '../../utils/logger';
import { dmIncr } from './dm.metrics';

/**
 * Scrubs message bodies of soft-deleted DM messages older than DM_CONFIG.deletedRetentionDays (30 days),
 * preserving the row and metadata while removing PII/content once the report review window has passed.
 * Uses a Redis distributed lock so only one replica executes per run when Redis is available.
 */
export async function runDmDeletedMessagePurge(now = new Date()): Promise<number> {
  const redis = getRedisClient();
  const lockKey = DM_REDIS_KEYS.purgeCronLock();
  if (redis && isRedisConnected()) {
    try {
      const acquired = await redis.set(lockKey, '1', 'EX', 300, 'NX');
      if (!acquired) {
        return 0;
      }
    } catch {
      // Proceed even if Redis fails; UPDATE is idempotent
    }
  }

  const cutoff = new Date(now.getTime() - DM_CONFIG.deletedRetentionDays * 24 * 60 * 60 * 1000);
  const result = await prisma.dmMessage.updateMany({
    where: {
      deletedAt: { lte: cutoff },
      purgedAt: null,
    },
    data: {
      text: '',
      purgedAt: now,
    },
  });

  if (result.count > 0) {
    dmIncr('purgedMessages', result.count);
    logger.info('[dm.purge] scrubbed expired soft-deleted DM message bodies', {
      count: result.count,
      cutoff: cutoff.toISOString(),
    });
  }
  return result.count;
}
