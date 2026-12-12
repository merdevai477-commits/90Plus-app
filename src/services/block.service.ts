import prisma from '../lib/prisma';
import { logger } from '../utils/logger';

export interface BlockRelation {
  blockedByMe: boolean;
  blockedMe: boolean;
}

export type BlockChangeListener = (
  blockerId: string,
  blockedId: string,
  isBlocked: boolean,
) => Promise<void> | void;

let blockChangeListener: BlockChangeListener | null = null;

export function setDmBlockListener(listener: BlockChangeListener | null): void {
  blockChangeListener = listener;
}

export class BlockServiceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: 'VALIDATION' | 'NOT_FOUND' | 'BLOCK_TABLE_MISSING',
    message: string,
  ) {
    super(message);
    this.name = 'BlockServiceError';
  }
}

/**
 * Returns whether viewer blocked target and/or target blocked viewer.
 * Safe when blocks table is missing (returns false/false).
 */
export async function getBlockRelation(
  viewerUserId: string,
  targetUserId: string,
): Promise<BlockRelation> {
  if (!viewerUserId || !targetUserId || viewerUserId === targetUserId) {
    return { blockedByMe: false, blockedMe: false };
  }

  try {
    const rows = await prisma.$queryRaw<{ blockerId: string; blockedId: string }[]>`
      SELECT "blockerId", "blockedId"
      FROM blocks
      WHERE ("blockerId" = ${viewerUserId} AND "blockedId" = ${targetUserId})
         OR ("blockerId" = ${targetUserId} AND "blockedId" = ${viewerUserId})
    `;

    let blockedByMe = false;
    let blockedMe = false;
    for (const row of rows) {
      if (row.blockerId === viewerUserId && row.blockedId === targetUserId) {
        blockedByMe = true;
      }
      if (row.blockerId === targetUserId && row.blockedId === viewerUserId) {
        blockedMe = true;
      }
    }
    return { blockedByMe, blockedMe };
  } catch (error: unknown) {
    const code = (error as { code?: string })?.code;
    if (code === '42P01') {
      return { blockedByMe: false, blockedMe: false };
    }
    throw error;
  }
}

/**
 * Returns the set of userIds that have a block relationship with userId in either direction.
 */
export async function getBlockedPairIds(userId: string): Promise<Set<string>> {
  try {
    const rows = await prisma.$queryRaw<{ blockerId: string; blockedId: string }[]>`
      SELECT "blockerId", "blockedId"
      FROM blocks
      WHERE "blockerId" = ${userId} OR "blockedId" = ${userId}
    `;
    const ids = new Set<string>();
    for (const row of rows) {
      ids.add(row.blockerId === userId ? row.blockedId : row.blockerId);
    }
    return ids;
  } catch (error: unknown) {
    const code = (error as { code?: string })?.code;
    if (code === '42P01') {
      return new Set();
    }
    throw error;
  }
}

/**
 * Shared block action used by both POST /api/users/block/:userId and DM report alsoBlock.
 * Inserts into blocks, deletes follow relationships both ways, and notifies DM sockets.
 */
export async function blockUser(blockerId: string, targetUserId: string): Promise<void> {
  if (blockerId === targetUserId) {
    throw new BlockServiceError(400, 'VALIDATION', 'Cannot block yourself');
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: targetUserId },
    select: { id: true },
  });

  if (!targetUser) {
    throw new BlockServiceError(404, 'NOT_FOUND', 'Target user not found');
  }

  try {
    await prisma.$executeRaw`
      INSERT INTO blocks (id, "blockerId", "blockedId", "createdAt")
      VALUES (gen_random_uuid(), ${blockerId}, ${targetUserId}, NOW())
      ON CONFLICT ("blockerId", "blockedId") DO NOTHING
    `;
  } catch (dbError: unknown) {
    if ((dbError as { code?: string })?.code === '42P01') {
      throw new BlockServiceError(
        503,
        'BLOCK_TABLE_MISSING',
        'Block feature is not available yet. Please run database migration.',
      );
    }
    throw dbError;
  }

  await prisma.follow.deleteMany({
    where: {
      OR: [
        { followerId: blockerId, followingId: targetUserId },
        { followerId: targetUserId, followingId: blockerId },
      ],
    },
  });

  logger.info(`User ${blockerId} blocked user ${targetUserId}`);

  if (blockChangeListener) {
    try {
      await blockChangeListener(blockerId, targetUserId, true);
    } catch (err) {
      logger.warn('[block.service] DM block listener failed (non-fatal):', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * Shared unblock action used by DELETE /api/users/block/:userId.
 */
export async function unblockUser(blockerId: string, targetUserId: string): Promise<void> {
  try {
    await prisma.$executeRaw`
      DELETE FROM blocks
      WHERE "blockerId" = ${blockerId} AND "blockedId" = ${targetUserId}
    `;
  } catch (dbError: unknown) {
    if ((dbError as { code?: string })?.code === '42P01') {
      throw new BlockServiceError(
        503,
        'BLOCK_TABLE_MISSING',
        'Block feature is not available yet. Please run database migration.',
      );
    }
    throw dbError;
  }

  if (blockChangeListener) {
    try {
      await blockChangeListener(blockerId, targetUserId, false);
    } catch (err) {
      logger.warn('[block.service] DM unblock listener failed (non-fatal):', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
