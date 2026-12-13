import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { buildDirectKey, DM_CONFIG } from '../../config/dm.config';
import prisma from '../../lib/prisma';
import { getBlockedPairIds, getBlockRelation, type BlockRelation } from '../block.service';
import { identityFor, loadFeaturedBadges, type FeaturedBadge } from '../elite-badge.service';
import {
  assertAgeTierCompatible,
  assertCanDeleteMessage,
  assertCanEditMessage,
  assertCanWriteToConversation,
  computeSendCapability,
  isUserUnavailable,
} from './dm.policy';
import { getOnlineFlags } from './dm.presence';
import {
  DmError,
  type DmActor,
  type DmConversationDTO,
  type DmInboxFilter,
  type DmMessageDTO,
  type DmParticipantDTO,
  type DmReactionDTO,
  type DmWatermarkDTO,
} from './dm.types';
import { decodeInboxCursor, encodeInboxCursor } from './dm.validation';

export const USER_PROFILE_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatar: true,
  bio: true,
  favoriteTeam: true,
  isVerified: true,
  isDeveloper: true,
  ageTier: true,
  isDeleted: true,
  isBanned: true,
  isSuspended: true,
  suspendedUntil: true,
  dmLastSeenAt: true,
} as const;

type UserProfileRow = Prisma.UserGetPayload<{ select: typeof USER_PROFILE_SELECT }>;

export const MESSAGE_INCLUDE = {
  replyTo: {
    select: {
      id: true,
      seq: true,
      senderId: true,
      text: true,
      deletedAt: true,
      sender: { select: { username: true, displayName: true } },
    },
  },
  reactions: {
    select: {
      userId: true,
      emoji: true,
    },
  },
} as const;

type MessageWithRelations = Prisma.DmMessageGetPayload<{ include: typeof MESSAGE_INCLUDE }>;

export const CONVERSATION_INCLUDE = {
  participants: {
    where: { leftAtSeq: null },
    include: { user: { select: USER_PROFILE_SELECT } },
    orderBy: { createdAt: 'asc' as const },
  },
} as const;

export type ConversationWithParticipants = Prisma.DmConversationGetPayload<{ include: typeof CONVERSATION_INCLUDE }>;

export function aggregateReactions(rows: Array<{ userId: string; emoji: string }>): DmReactionDTO[] {
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const list = map.get(row.emoji);
    if (list) list.push(row.userId);
    else map.set(row.emoji, [row.userId]);
  }
  return Array.from(map.entries()).map(([emoji, userIds]) => ({
    emoji,
    count: userIds.length,
    userIds,
  }));
}

export function toMessageDTO(row: MessageWithRelations): DmMessageDTO {
  const deleted = row.deletedAt !== null;
  let replyTo: DmMessageDTO['replyTo'] = null;

  if (!deleted && row.replyTo) {
    const replyDeleted = row.replyTo.deletedAt !== null;
    replyTo = {
      id: row.replyTo.id,
      seq: row.replyTo.seq,
      senderId: row.replyTo.senderId,
      senderName:
        row.replyTo.sender?.displayName?.trim() ||
        row.replyTo.sender?.username ||
        '[Deleted User]',
      text: replyDeleted ? null : row.replyTo.text,
      deleted: replyDeleted,
    };
  }

  return {
    id: row.id,
    conversationId: row.conversationId,
    clientMessageId: row.clientMessageId,
    seq: row.seq,
    kind: row.kind,
    senderId: row.senderId,
    text: deleted ? null : row.text,
    deleted,
    edited: !deleted && row.editedAt !== null,
    editedAt: !deleted && row.editedAt ? row.editedAt.toISOString() : null,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    replyTo,
    reactions: deleted ? [] : aggregateReactions(row.reactions),
    createdAt: row.createdAt.toISOString(),
  };
}

function buildParticipantDTO(
  p: ConversationWithParticipants['participants'][number],
  badges: Map<string, FeaturedBadge>,
  onlineFlags: Map<string, boolean>,
  isBlockedPair: boolean,
  now: Date,
): DmParticipantDTO {
  const u: UserProfileRow | null = p.user;
  const unavailable = isUserUnavailable(u, now);

  if (!u) {
    return {
      userId: null,
      role: p.role,
      username: 'deleted_user',
      displayName: '[Deleted User]',
      avatar: null,
      bio: null,
      favoriteTeam: null,
      isVerified: false,
      isDeveloper: false,
      badge: null,
      isOnline: false,
      lastSeenAt: null,
      deliveredUpToSeq: p.deliveredUpToSeq,
      readUpToSeq: p.readUpToSeq,
      isUnavailable: true,
    };
  }

  const identity = identityFor(u, badges);
  const hidePresence = isBlockedPair || unavailable;
  const isOnline = hidePresence ? false : (onlineFlags.get(u.id) ?? false);
  const lastSeenAt = hidePresence || isOnline
    ? null
    : u.dmLastSeenAt
      ? u.dmLastSeenAt.toISOString()
      : null;

  return {
    userId: u.id,
    role: p.role,
    username: u.username,
    displayName: u.displayName?.trim() || u.username,
    avatar: u.avatar,
    bio: u.bio,
    favoriteTeam: u.favoriteTeam,
    isVerified: identity.isVerified,
    isDeveloper: identity.isDeveloper,
    badge: identity.badge,
    isOnline,
    lastSeenAt,
    deliveredUpToSeq: p.deliveredUpToSeq,
    readUpToSeq: p.readUpToSeq,
    isUnavailable: unavailable,
  };
}

async function loadBlockStateForActor(actorUserId: string): Promise<{
  blockedSet: Set<string>;
  relationWith: (peerId: string) => BlockRelation;
}> {
  try {
    const rows = await prisma.$queryRaw<{ blockerId: string; blockedId: string }[]>`
      SELECT "blockerId", "blockedId"
      FROM blocks
      WHERE "blockerId" = ${actorUserId} OR "blockedId" = ${actorUserId}
    `;
    const blockedByMeSet = new Set<string>();
    const blockedMeSet = new Set<string>();
    const blockedSet = new Set<string>();
    for (const r of rows) {
      if (r.blockerId === actorUserId) {
        blockedByMeSet.add(r.blockedId);
        blockedSet.add(r.blockedId);
      } else {
        blockedMeSet.add(r.blockerId);
        blockedSet.add(r.blockerId);
      }
    }
    return {
      blockedSet,
      relationWith: (peerId: string) => ({
        blockedByMe: blockedByMeSet.has(peerId),
        blockedMe: blockedMeSet.has(peerId),
      }),
    };
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '42P01') {
      return {
        blockedSet: new Set(),
        relationWith: () => ({ blockedByMe: false, blockedMe: false }),
      };
    }
    throw err;
  }
}

async function computeUnreadCounts(
  rows: Array<{ conversationId: string; lastSeq: number; readUpToSeq: number; clearedAtSeq: number; joinedAtSeq: number }>,
  actorUserId: string,
): Promise<Map<string, number>> {
  const unreadMap = new Map<string, number>();
  const needingCount = rows.filter((r) => r.lastSeq > Math.max(r.readUpToSeq, r.clearedAtSeq));
  for (const r of rows) {
    if (r.lastSeq <= Math.max(r.readUpToSeq, r.clearedAtSeq)) {
      unreadMap.set(r.conversationId, 0);
    }
  }
  if (needingCount.length === 0) return unreadMap;

  const convIds = needingCount.map((r) => r.conversationId);
  const grouped = await prisma.$queryRaw<Array<{ conversationId: string; cnt: number }>>`
    SELECT m."conversationId", COUNT(*)::int AS cnt
    FROM dm_messages m
    INNER JOIN dm_participants p
      ON p."conversationId" = m."conversationId"
     AND p."userId" = ${actorUserId}
     AND p."leftAtSeq" IS NULL
    WHERE m."conversationId" = ANY(${convIds}::text[])
      AND m.seq > GREATEST(p."readUpToSeq", p."clearedAtSeq", p."joinedAtSeq" - 1)
      AND (m."senderId" IS NULL OR m."senderId" <> ${actorUserId})
    GROUP BY m."conversationId"
  `;

  for (const cid of convIds) unreadMap.set(cid, 0);
  for (const g of grouped) unreadMap.set(g.conversationId, g.cnt);
  return unreadMap;
}

export async function hydrateConversations(
  conversations: ConversationWithParticipants[],
  actor: Pick<DmActor, 'id' | 'ageTier'>,
  preloadedBlockedSet?: Set<string>,
): Promise<DmConversationDTO[]> {
  if (conversations.length === 0) return [];

  const allUserIds: string[] = [];
  const convIdsNeedingLastMsg: string[] = [];
  for (const c of conversations) {
    for (const p of c.participants) {
      if (p.userId) allUserIds.push(p.userId);
    }
    const me = c.participants.find((p) => p.userId === actor.id);
    if (me && c.lastSeq > 0 && c.lastSeq > me.clearedAtSeq && c.lastSeq >= me.joinedAtSeq) {
      convIdsNeedingLastMsg.push(c.id);
    }
  }

  const unreadRows = conversations
    .map((c) => {
      const me = c.participants.find((p) => p.userId === actor.id);
      return me
        ? {
            conversationId: c.id,
            lastSeq: c.lastSeq,
            readUpToSeq: me.readUpToSeq,
            clearedAtSeq: me.clearedAtSeq,
            joinedAtSeq: me.joinedAtSeq,
          }
        : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const [badges, onlineFlags, blockState, latestMsgRows, unreadMap] = await Promise.all([
    loadFeaturedBadges(allUserIds),
    getOnlineFlags(allUserIds),
    loadBlockStateForActor(actor.id),
    convIdsNeedingLastMsg.length > 0
      ? prisma.$queryRaw<
          Array<{
            id: string;
            conversationId: string;
            seq: number;
            kind: 'TEXT' | 'SYSTEM';
            senderId: string | null;
            text: string;
            editedAt: Date | null;
            deletedAt: Date | null;
            createdAt: Date;
          }>
        >`
          SELECT m.id, m."conversationId", m.seq, m.kind, m."senderId", m.text, m."editedAt", m."deletedAt", m."createdAt"
          FROM dm_messages m
          INNER JOIN dm_conversations c
            ON c.id = m."conversationId" AND m.seq = c."lastSeq"
          WHERE m."conversationId" = ANY(${convIdsNeedingLastMsg}::text[])
        `
      : Promise.resolve([]),
    computeUnreadCounts(unreadRows, actor.id),
  ]);

  const blockedPairs = preloadedBlockedSet ?? blockState.blockedSet;
  const latestMsgMap = new Map(latestMsgRows.map((m) => [m.conversationId, m]));
  const now = new Date();

  return conversations
    .map((c): DmConversationDTO | null => {
      const me = c.participants.find((p) => p.userId === actor.id);
      if (!me) return null;

      const peer = c.type === 'DIRECT' ? c.participants.find((p) => p.userId && p.userId !== actor.id) : undefined;
      const blockStatus = peer?.userId ? blockState.relationWith(peer.userId) : { blockedByMe: false, blockedMe: false };
      const isBlockedPair =
        blockStatus.blockedByMe ||
        blockStatus.blockedMe ||
        c.participants.some((p) => p.userId && p.userId !== actor.id && blockedPairs.has(p.userId));

      const capability = computeSendCapability(
        { type: c.type, sendMode: c.sendMode, participants: c.participants, blockStatus },
        actor,
        now,
      );

      const lastMsg = latestMsgMap.get(c.id) ?? null;
      const lastMsgSender = lastMsg?.senderId
        ? c.participants.find((p) => p.userId === lastMsg.senderId)?.user
        : null;
      const lastMsgSenderName = lastMsgSender
        ? (lastMsgSender.displayName?.trim() || lastMsgSender.username)
        : null;

      const isAdmin = me.role === 'OWNER' || me.role === 'ADMIN';

      return {
        id: c.id,
        type: c.type,
        title: c.title,
        avatar: c.avatar,
        description: c.description ?? null,
        ownerId: c.ownerId ?? null,
        maxMembers: c.maxMembers ?? DM_CONFIG.maxGroupMembers,
        memberCount: c.participants.length,
        inviteCode: c.type === 'GROUP' && isAdmin && c.inviteEnabled ? (c.inviteCode ?? null) : null,
        groupSettings:
          c.type === 'GROUP'
            ? {
                addMembersMode: c.addMembersMode,
                editInfoMode: c.editInfoMode,
                sendMode: c.sendMode,
                inviteEnabled: c.inviteEnabled,
              }
            : null,
        lastSeq: c.lastSeq,
        lastMessageAt: c.lastMessageAt ? c.lastMessageAt.toISOString() : null,
        lastMessage: lastMsg
          ? {
              id: lastMsg.id,
              seq: lastMsg.seq,
              kind: lastMsg.kind,
              senderId: lastMsg.senderId,
              senderName: lastMsgSenderName,
              text: lastMsg.deletedAt ? null : lastMsg.text,
              deleted: lastMsg.deletedAt !== null,
              edited: lastMsg.deletedAt === null && lastMsg.editedAt !== null,
              createdAt: lastMsg.createdAt.toISOString(),
            }
          : null,
        unreadCount: unreadMap.get(c.id) ?? 0,
        myState: {
          role: me.role,
          joinedAtSeq: me.joinedAtSeq,
          clearedAtSeq: me.clearedAtSeq,
          deliveredUpToSeq: me.deliveredUpToSeq,
          readUpToSeq: me.readUpToSeq,
          muted: me.muted,
          archived: me.archived,
        },
        blockStatus,
        canSend: capability.canSend,
        sendDisabledReason: capability.sendDisabledReason,
        participants: c.participants.map((p) =>
          buildParticipantDTO(p, badges, onlineFlags, isBlockedPair, now),
        ),
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
      };
    })
    .filter((x): x is DmConversationDTO => x !== null);
}

export async function createOrGetDirectConversation(
  actor: DmActor,
  targetUserId: string,
  checkNewConvRateLimit: () => Promise<void>,
): Promise<{ created: boolean; conversation: DmConversationDTO }> {
  if (targetUserId === actor.id) {
    throw new DmError(400, 'DM_SELF_CHAT_FORBIDDEN', 'Cannot start a conversation with yourself');
  }

  const [targetUser, blockRel] = await Promise.all([
    prisma.user.findUnique({ where: { id: targetUserId }, select: USER_PROFILE_SELECT }),
    getBlockRelation(actor.id, targetUserId),
  ]);

  const directKey = buildDirectKey(actor.id, targetUserId);
  const existing = await prisma.dmConversation.findUnique({
    where: { directKey },
    include: CONVERSATION_INCLUDE,
  });

  if (existing) {
    const [dto] = await hydrateConversations([existing], actor);
    if (!dto) throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Conversation not found');
    return { created: false, conversation: dto };
  }

  if (isUserUnavailable(targetUser)) {
    throw new DmError(404, 'DM_TARGET_UNAVAILABLE', 'Target user is unavailable');
  }

  if (blockRel.blockedByMe || blockRel.blockedMe) {
    throw new DmError(403, 'DM_BLOCKED', 'Messaging is blocked between these users');
  }

  assertAgeTierCompatible(actor.ageTier, targetUser!.ageTier);
  await checkNewConvRateLimit();

  const createdResult = await prisma.$transaction(async (tx) => {
    const convId = randomUUID();
    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO dm_conversations (id, type, "directKey", "lastSeq", "createdAt", "updatedAt")
      VALUES (${convId}, 'DIRECT'::"DmConversationType", ${directKey}, 0, NOW(), NOW())
      ON CONFLICT ("directKey") DO NOTHING
      RETURNING id
    `;

    const wasCreated = inserted.length > 0;
    const finalId = wasCreated
      ? inserted[0].id
      : (
          await tx.dmConversation.findUniqueOrThrow({
            where: { directKey },
            select: { id: true },
          })
        ).id;

    if (wasCreated) {
      await tx.dmParticipant.createMany({
        data: [
          {
            id: randomUUID(),
            conversationId: finalId,
            userId: actor.id,
            role: 'MEMBER',
          },
          {
            id: randomUUID(),
            conversationId: finalId,
            userId: targetUserId,
            role: 'MEMBER',
          },
        ],
        skipDuplicates: true,
      });
    }

    const row = await tx.dmConversation.findUniqueOrThrow({
      where: { id: finalId },
      include: CONVERSATION_INCLUDE,
    });

    return { created: wasCreated, row };
  });

  const [dto] = await hydrateConversations([createdResult.row], actor);
  return { created: createdResult.created, conversation: dto };
}

export async function getConversationByIdForActor(
  actor: Pick<DmActor, 'id' | 'ageTier'>,
  conversationId: string,
): Promise<DmConversationDTO> {
  const row = await prisma.dmConversation.findFirst({
    where: {
      id: conversationId,
      participants: { some: { userId: actor.id, leftAtSeq: null } },
    },
    include: CONVERSATION_INCLUDE,
  });

  if (!row) {
    throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Conversation not found');
  }

  const [dto] = await hydrateConversations([row], actor);
  if (!dto) {
    throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Conversation not found');
  }
  return dto;
}

export async function listInboxConversations(
  actor: Pick<DmActor, 'id' | 'ageTier'>,
  opts: {
    filter: DmInboxFilter;
    cursor?: string;
    updatedAfter?: string;
    limit: number;
  },
): Promise<{
  conversations: DmConversationDTO[];
  nextCursor: string | null;
  hasMore: boolean;
  counts: {
    unreadConversations: number;
    archivedConversations: number;
    blockedConversations: number;
  };
  serverTime: string;
}> {
  const serverTime = new Date().toISOString();
  const blockedSet = await getBlockedPairIds(actor.id);

  // Incremental reconnect sync mode
  if (opts.updatedAfter) {
    const afterDate = new Date(opts.updatedAfter);
    const updatedConvs = await prisma.dmConversation.findMany({
      where: {
        participants: { some: { userId: actor.id, leftAtSeq: null } },
        OR: [
          { updatedAt: { gt: afterDate } },
          { participants: { some: { userId: actor.id, leftAtSeq: null, updatedAt: { gt: afterDate } } } },
        ],
      },
      include: CONVERSATION_INCLUDE,
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: opts.limit + 1,
    });

    const hasMore = updatedConvs.length > opts.limit;
    const sliced = hasMore ? updatedConvs.slice(0, opts.limit) : updatedConvs;
    const hydrated = await hydrateConversations(sliced, actor, blockedSet);
    const counts = await computeInboxCounts(actor.id, blockedSet);

    return {
      conversations: hydrated,
      nextCursor: null,
      hasMore,
      counts,
      serverTime,
    };
  }

  // Standard keyset-paginated inbox mode using COALESCE(lastMessageAt, createdAt) DESC, id DESC
  const decoded = opts.cursor ? decodeInboxCursor(opts.cursor) : null;
  const cursorSortAt = decoded ? new Date(decoded.sortAt) : null;
  const cursorId = decoded ? decoded.id : null;
  const blockedArray = Array.from(blockedSet);

  const filterClause = (() => {
    switch (opts.filter) {
      case 'archived':
        return Prisma.sql`AND p.archived = true AND NOT EXISTS (
          SELECT 1 FROM dm_participants p2
          WHERE p2."conversationId" = c.id AND p2."leftAtSeq" IS NULL
            AND p2."userId" = ANY(${blockedArray}::text[])
        )`;
      case 'blocked':
        return blockedArray.length > 0
          ? Prisma.sql`AND EXISTS (
              SELECT 1 FROM dm_participants p2
              WHERE p2."conversationId" = c.id AND p2."leftAtSeq" IS NULL
                AND p2."userId" = ANY(${blockedArray}::text[])
            )`
          : Prisma.sql`AND FALSE`;
      case 'unread':
        return Prisma.sql`AND p.archived = false
          AND NOT EXISTS (
            SELECT 1 FROM dm_participants p2
            WHERE p2."conversationId" = c.id AND p2."leftAtSeq" IS NULL
              AND p2."userId" = ANY(${blockedArray}::text[])
          )
          AND c."lastSeq" > GREATEST(p."readUpToSeq", p."clearedAtSeq")
          AND EXISTS (
            SELECT 1 FROM dm_messages m
            WHERE m."conversationId" = c.id
              AND m.seq > GREATEST(p."readUpToSeq", p."clearedAtSeq", p."joinedAtSeq" - 1)
              AND (m."senderId" IS NULL OR m."senderId" <> ${actor.id})
          )`;
      case 'all':
      default:
        return Prisma.sql`AND p.archived = false AND NOT EXISTS (
          SELECT 1 FROM dm_participants p2
          WHERE p2."conversationId" = c.id AND p2."leftAtSeq" IS NULL
            AND p2."userId" = ANY(${blockedArray}::text[])
        )`;
    }
  })();

  const cursorClause =
    cursorSortAt && cursorId
      ? Prisma.sql`AND (COALESCE(c."lastMessageAt", c."createdAt"), c.id) < (${cursorSortAt}, ${cursorId})`
      : Prisma.empty;

  const idRows = await prisma.$queryRaw<{ id: string; sortAt: Date }[]>`
    SELECT c.id, COALESCE(c."lastMessageAt", c."createdAt") AS "sortAt"
    FROM dm_conversations c
    INNER JOIN dm_participants p
      ON p."conversationId" = c.id
     AND p."userId" = ${actor.id}
     AND p."leftAtSeq" IS NULL
    WHERE c."lastSeq" > p."clearedAtSeq"
      ${filterClause}
      ${cursorClause}
    ORDER BY COALESCE(c."lastMessageAt", c."createdAt") DESC, c.id DESC
    LIMIT ${opts.limit + 1}
  `;

  const hasMore = idRows.length > opts.limit;
  const pageIds = (hasMore ? idRows.slice(0, opts.limit) : idRows).map((r) => r.id);

  const [rows, counts] = await Promise.all([
    pageIds.length > 0
      ? prisma.dmConversation.findMany({
          where: { id: { in: pageIds } },
          include: CONVERSATION_INCLUDE,
        })
      : Promise.resolve([]),
    computeInboxCounts(actor.id, blockedSet),
  ]);

  const rowMap = new Map(rows.map((r) => [r.id, r]));
  const ordered = pageIds.map((id) => rowMap.get(id)).filter((r): r is ConversationWithParticipants => Boolean(r));
  const conversations = await hydrateConversations(ordered, actor, blockedSet);

  const lastRow = hasMore ? idRows[opts.limit - 1] : null;
  const nextCursor = lastRow
    ? encodeInboxCursor({ sortAt: lastRow.sortAt.toISOString(), id: lastRow.id })
    : null;

  return {
    conversations,
    nextCursor,
    hasMore,
    counts,
    serverTime,
  };
}

async function computeInboxCounts(
  actorUserId: string,
  blockedSet: Set<string>,
): Promise<{
  unreadConversations: number;
  archivedConversations: number;
  blockedConversations: number;
}> {
  const blockedArray = Array.from(blockedSet);
  const rows = await prisma.$queryRaw<
    Array<{ archived: boolean; isBlocked: boolean; unreadCount: number }>
  >`
    SELECT
      p.archived AS archived,
      EXISTS (
        SELECT 1 FROM dm_participants p2
        WHERE p2."conversationId" = c.id AND p2."leftAtSeq" IS NULL
          AND p2."userId" = ANY(${blockedArray}::text[])
      ) AS "isBlocked",
      CASE
        WHEN c."lastSeq" <= GREATEST(p."readUpToSeq", p."clearedAtSeq") THEN 0
        ELSE (
          SELECT COUNT(*)::int
          FROM dm_messages m
          WHERE m."conversationId" = c.id
            AND m.seq > GREATEST(p."readUpToSeq", p."clearedAtSeq", p."joinedAtSeq" - 1)
            AND (m."senderId" IS NULL OR m."senderId" <> ${actorUserId})
        )
      END AS "unreadCount"
    FROM dm_conversations c
    INNER JOIN dm_participants p
      ON p."conversationId" = c.id
     AND p."userId" = ${actorUserId}
     AND p."leftAtSeq" IS NULL
    WHERE c."lastSeq" > p."clearedAtSeq"
  `;

  let unreadConversations = 0;
  let archivedConversations = 0;
  let blockedConversations = 0;

  for (const r of rows) {
    if (r.isBlocked) {
      blockedConversations += 1;
      continue;
    }
    if (r.archived) {
      archivedConversations += 1;
      continue;
    }
    if (r.unreadCount > 0) {
      unreadConversations += 1;
    }
  }

  return { unreadConversations, archivedConversations, blockedConversations };
}

export async function listConversationMessages(
  actorUserId: string,
  conversationId: string,
  opts: { before?: number; after?: number; limit: number },
): Promise<{
  conversationId: string;
  messages: DmMessageDTO[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  lastSeq: number;
  watermarks: DmWatermarkDTO[];
}> {
  const conv = await prisma.dmConversation.findFirst({
    where: {
      id: conversationId,
      participants: { some: { userId: actorUserId, leftAtSeq: null } },
    },
    include: {
      participants: {
        where: { leftAtSeq: null },
        select: { userId: true, clearedAtSeq: true, joinedAtSeq: true, deliveredUpToSeq: true, readUpToSeq: true },
      },
    },
  });

  if (!conv) {
    throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Conversation not found');
  }

  const me = conv.participants.find((p) => p.userId === actorUserId)!;
  const visibleFloor = Math.max(me.clearedAtSeq, me.joinedAtSeq - 1);

  const watermarks: DmWatermarkDTO[] = conv.participants.map((p) => ({
    userId: p.userId,
    deliveredUpToSeq: p.deliveredUpToSeq,
    readUpToSeq: p.readUpToSeq,
  }));

  if (opts.after !== undefined) {
    const effectiveAfter = Math.max(opts.after, visibleFloor);
    const rows = await prisma.dmMessage.findMany({
      where: {
        conversationId,
        seq: { gt: effectiveAfter },
      },
      include: MESSAGE_INCLUDE,
      orderBy: { seq: 'asc' },
      take: opts.limit + 1,
    });

    const hasMoreAfter = rows.length > opts.limit;
    const sliced = hasMoreAfter ? rows.slice(0, opts.limit) : rows;
    const firstSeq = sliced[0]?.seq;
    const hasMoreBefore = firstSeq ? firstSeq > visibleFloor + 1 : false;

    return {
      conversationId,
      messages: sliced.map(toMessageDTO),
      hasMoreBefore,
      hasMoreAfter,
      lastSeq: conv.lastSeq,
      watermarks,
    };
  }

  const whereSeq: Prisma.IntFilter =
    opts.before !== undefined
      ? { gt: visibleFloor, lt: opts.before }
      : { gt: visibleFloor };

  const rowsDesc = await prisma.dmMessage.findMany({
    where: { conversationId, seq: whereSeq },
    include: MESSAGE_INCLUDE,
    orderBy: { seq: 'desc' },
    take: opts.limit + 1,
  });

  const hasMoreBefore = rowsDesc.length > opts.limit;
  const slicedAsc = (hasMoreBefore ? rowsDesc.slice(0, opts.limit) : rowsDesc).reverse();
  const maxLoadedSeq = slicedAsc[slicedAsc.length - 1]?.seq ?? 0;
  const hasMoreAfter = opts.before !== undefined && maxLoadedSeq < conv.lastSeq;

  return {
    conversationId,
    messages: slicedAsc.map(toMessageDTO),
    hasMoreBefore,
    hasMoreAfter,
    lastSeq: conv.lastSeq,
    watermarks,
  };
}

export async function listMessagesAroundId(
  actorUserId: string,
  conversationId: string,
  messageId: string,
  radius: number,
): Promise<{
  conversationId: string;
  targetSeq: number;
  messages: DmMessageDTO[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  lastSeq: number;
  watermarks: DmWatermarkDTO[];
}> {
  const conv = await prisma.dmConversation.findFirst({
    where: {
      id: conversationId,
      participants: { some: { userId: actorUserId, leftAtSeq: null } },
    },
    include: {
      participants: {
        where: { leftAtSeq: null },
        select: { userId: true, clearedAtSeq: true, joinedAtSeq: true, deliveredUpToSeq: true, readUpToSeq: true },
      },
    },
  });

  if (!conv) {
    throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Conversation not found');
  }

  const me = conv.participants.find((p) => p.userId === actorUserId)!;
  const visibleFloor = Math.max(me.clearedAtSeq, me.joinedAtSeq - 1);

  const target = await prisma.dmMessage.findFirst({
    where: { id: messageId, conversationId, seq: { gt: visibleFloor } },
    include: MESSAGE_INCLUDE,
  });

  if (!target) {
    throw new DmError(404, 'DM_MESSAGE_NOT_FOUND', 'Message not found');
  }

  const [beforeDesc, afterAsc] = await Promise.all([
    prisma.dmMessage.findMany({
      where: { conversationId, seq: { gt: visibleFloor, lt: target.seq } },
      include: MESSAGE_INCLUDE,
      orderBy: { seq: 'desc' },
      take: radius + 1,
    }),
    prisma.dmMessage.findMany({
      where: { conversationId, seq: { gt: target.seq } },
      include: MESSAGE_INCLUDE,
      orderBy: { seq: 'asc' },
      take: radius + 1,
    }),
  ]);

  const hasMoreBefore = beforeDesc.length > radius;
  const hasMoreAfter = afterAsc.length > radius;
  const beforeAsc = (hasMoreBefore ? beforeDesc.slice(0, radius) : beforeDesc).reverse();
  const afterTrimmed = hasMoreAfter ? afterAsc.slice(0, radius) : afterAsc;

  return {
    conversationId,
    targetSeq: target.seq,
    messages: [...beforeAsc, target, ...afterTrimmed].map(toMessageDTO),
    hasMoreBefore,
    hasMoreAfter,
    lastSeq: conv.lastSeq,
    watermarks: conv.participants.map((p) => ({
      userId: p.userId,
      deliveredUpToSeq: p.deliveredUpToSeq,
      readUpToSeq: p.readUpToSeq,
    })),
  };
}

export async function insertMessageTransactional(params: {
  actor: DmActor;
  conversationId: string;
  clientMessageId: string;
  text: string;
  replyToMessageId?: string;
}): Promise<{
  deduplicated: boolean;
  message: DmMessageDTO;
  recipientUserIds: string[];
  unarchivedUserIds: string[];
}> {
  const { actor, conversationId, clientMessageId, text, replyToMessageId } = params;

  // Fast pre-check outside lock for idempotent replay
  const preExisting = await prisma.dmMessage.findUnique({
    where: { senderId_clientMessageId: { senderId: actor.id, clientMessageId } },
    include: MESSAGE_INCLUDE,
  });
  if (preExisting) {
    if (preExisting.conversationId !== conversationId) {
      throw new DmError(400, 'DM_VALIDATION_ERROR', 'clientMessageId already used in another conversation');
    }
    const members = await prisma.dmParticipant.findMany({
      where: { conversationId, leftAtSeq: null },
      select: { userId: true },
    });
    return {
      deduplicated: true,
      message: toMessageDTO(preExisting),
      recipientUserIds: members.map((m) => m.userId).filter((id): id is string => Boolean(id)),
      unarchivedUserIds: [],
    };
  }

  return prisma.$transaction(async (tx) => {
    // 1. Lock conversation row FIRST to guarantee gapless sequential seq and deadlock freedom
    const locked = await tx.$queryRaw<
      { id: string; type: 'DIRECT' | 'GROUP'; lastSeq: number; sendMode: 'ADMINS_ONLY' | 'EVERYONE' }[]
    >`
      SELECT id, type, "lastSeq", "sendMode"
      FROM dm_conversations
      WHERE id = ${conversationId}
      FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Conversation not found');
    }
    const conv = locked[0];

    // 2. Load active participants
    const participants = await tx.dmParticipant.findMany({
      where: { conversationId, leftAtSeq: null },
      include: { user: { select: USER_PROFILE_SELECT } },
    });

    const me = participants.find((p) => p.userId === actor.id);
    if (!me) {
      throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Conversation not found');
    }

    const peer = participants.find((p) => p.userId && p.userId !== actor.id);
    const blockStatus =
      conv.type === 'DIRECT' && peer?.userId
        ? await getBlockRelation(actor.id, peer.userId)
        : { blockedByMe: false, blockedMe: false };

    // 3. Enforce block + age-tier + active peer / group sendMode policy
    assertCanWriteToConversation(
      { type: conv.type, sendMode: conv.sendMode, participants, blockStatus },
      actor,
    );

    // 4. Validate optional reply target inside same conversation & visibility window
    const visibleFloor = Math.max(me.clearedAtSeq, me.joinedAtSeq - 1);
    if (replyToMessageId) {
      const target = await tx.dmMessage.findFirst({
        where: { id: replyToMessageId, conversationId, seq: { gt: visibleFloor } },
        select: { id: true, deletedAt: true },
      });
      if (!target) {
        throw new DmError(400, 'DM_INVALID_REPLY_TARGET', 'Reply target message not found in conversation');
      }
      if (target.deletedAt !== null) {
        throw new DmError(409, 'DM_MESSAGE_DELETED', 'Cannot reply to a deleted message');
      }
    }

    // 5. Re-check idempotency inside lock (handles concurrent identical clientMessageId)
    const existingLocked = await tx.dmMessage.findUnique({
      where: { senderId_clientMessageId: { senderId: actor.id, clientMessageId } },
      include: MESSAGE_INCLUDE,
    });
    if (existingLocked) {
      if (existingLocked.conversationId !== conversationId) {
        throw new DmError(400, 'DM_VALIDATION_ERROR', 'clientMessageId already used in another conversation');
      }
      return {
        deduplicated: true,
        message: toMessageDTO(existingLocked),
        recipientUserIds: participants.map((p) => p.userId).filter((id): id is string => Boolean(id)),
        unarchivedUserIds: [],
      };
    }

    // 6. Assign next seq & insert
    const nextSeq = conv.lastSeq + 1;
    const now = new Date();
    const messageId = randomUUID();

    const inserted = await tx.dmMessage.create({
      data: {
        id: messageId,
        conversationId,
        senderId: actor.id,
        clientMessageId,
        seq: nextSeq,
        kind: 'TEXT',
        text,
        replyToMessageId: replyToMessageId ?? null,
        createdAt: now,
      },
      include: MESSAGE_INCLUDE,
    });

    await tx.dmConversation.update({
      where: { id: conversationId },
      data: { lastSeq: nextSeq, lastMessageAt: now, updatedAt: now },
    });

    const unarchivedIds = participants
      .filter((p) => p.archived && p.userId)
      .map((p) => p.userId!);

    if (unarchivedIds.length > 0) {
      await tx.dmParticipant.updateMany({
        where: { conversationId, leftAtSeq: null, archived: true },
        data: { archived: false, updatedAt: now },
      });
    }

    return {
      deduplicated: false,
      message: toMessageDTO(inserted),
      recipientUserIds: participants.map((p) => p.userId).filter((id): id is string => Boolean(id)),
      unarchivedUserIds: unarchivedIds,
    };
  });
}

export async function editMessageTransactional(
  actor: DmActor,
  messageId: string,
  newText: string,
): Promise<{
  changed: boolean;
  message: DmMessageDTO;
  participantUserIds: string[];
}> {
  return prisma.$transaction(async (tx) => {
    const msg = await tx.dmMessage.findUnique({
      where: { id: messageId },
      include: {
        ...MESSAGE_INCLUDE,
        conversation: { include: CONVERSATION_INCLUDE },
      },
    });
    if (!msg) throw new DmError(404, 'DM_MESSAGE_NOT_FOUND', 'Message not found');

    const me = msg.conversation.participants.find((p) => p.userId === actor.id);
    if (!me) throw new DmError(404, 'DM_MESSAGE_NOT_FOUND', 'Message not found');

    assertCanEditMessage({ message: msg, actorId: actor.id });

    const peer = msg.conversation.participants.find((p) => p.userId && p.userId !== actor.id);
    const blockStatus =
      msg.conversation.type === 'DIRECT' && peer?.userId
        ? await getBlockRelation(actor.id, peer.userId)
        : { blockedByMe: false, blockedMe: false };

    assertCanWriteToConversation(
      {
        type: msg.conversation.type,
        sendMode: msg.conversation.sendMode,
        participants: msg.conversation.participants,
        blockStatus,
      },
      actor,
    );

    const participantUserIds = msg.conversation.participants
      .map((p) => p.userId)
      .filter((id): id is string => Boolean(id));

    if (msg.text === newText) {
      return { changed: false, message: toMessageDTO(msg), participantUserIds };
    }

    const now = new Date();
    const updated = await tx.dmMessage.update({
      where: { id: messageId },
      data: { text: newText, editedAt: now },
      include: MESSAGE_INCLUDE,
    });

    await tx.dmConversation.update({
      where: { id: msg.conversationId },
      data: { updatedAt: now },
    });

    return { changed: true, message: toMessageDTO(updated), participantUserIds };
  });
}

export async function softDeleteMessageTransactional(
  actor: DmActor,
  messageId: string,
): Promise<{
  alreadyDeleted: boolean;
  message: DmMessageDTO;
  participantUserIds: string[];
}> {
  return prisma.$transaction(async (tx) => {
    const msg = await tx.dmMessage.findUnique({
      where: { id: messageId },
      include: {
        ...MESSAGE_INCLUDE,
        conversation: { include: CONVERSATION_INCLUDE },
      },
    });
    if (!msg) throw new DmError(404, 'DM_MESSAGE_NOT_FOUND', 'Message not found');

    const me = msg.conversation.participants.find((p) => p.userId === actor.id);
    if (!me) throw new DmError(404, 'DM_MESSAGE_NOT_FOUND', 'Message not found');

    const status = assertCanDeleteMessage({ message: msg, actorId: actor.id });
    const participantUserIds = msg.conversation.participants
      .map((p) => p.userId)
      .filter((id): id is string => Boolean(id));

    if (status === 'already_deleted') {
      return { alreadyDeleted: true, message: toMessageDTO(msg), participantUserIds };
    }

    const now = new Date();
    await tx.dmReaction.deleteMany({ where: { messageId } });
    // Preserve msg.text in DB for 30 days for report review; never returned to clients.
    const updated = await tx.dmMessage.update({
      where: { id: messageId },
      data: { deletedAt: now, deletedById: actor.id },
      include: MESSAGE_INCLUDE,
    });
    await tx.dmConversation.update({
      where: { id: msg.conversationId },
      data: { updatedAt: now },
    });

    return { alreadyDeleted: false, message: toMessageDTO(updated), participantUserIds };
  });
}

export async function toggleReactionTransactional(
  actor: DmActor,
  messageId: string,
  emoji: string,
): Promise<{
  conversationId: string;
  seq: number;
  action: 'added' | 'removed' | 'replaced';
  reactions: DmReactionDTO[];
}> {
  return prisma.$transaction(async (tx) => {
    const msg = await tx.dmMessage.findUnique({
      where: { id: messageId },
      include: {
        conversation: { include: CONVERSATION_INCLUDE },
      },
    });
    if (!msg) throw new DmError(404, 'DM_MESSAGE_NOT_FOUND', 'Message not found');

    const me = msg.conversation.participants.find((p) => p.userId === actor.id);
    if (!me || msg.seq <= Math.max(me.clearedAtSeq, me.joinedAtSeq - 1)) {
      throw new DmError(404, 'DM_MESSAGE_NOT_FOUND', 'Message not found');
    }
    if (msg.deletedAt !== null) {
      throw new DmError(409, 'DM_MESSAGE_DELETED', 'Cannot react to a deleted message');
    }

    const peer = msg.conversation.participants.find((p) => p.userId && p.userId !== actor.id);
    const blockStatus =
      msg.conversation.type === 'DIRECT' && peer?.userId
        ? await getBlockRelation(actor.id, peer.userId)
        : { blockedByMe: false, blockedMe: false };

    assertCanWriteToConversation(
      {
        type: msg.conversation.type,
        sendMode: msg.conversation.sendMode,
        participants: msg.conversation.participants,
        blockStatus,
      },
      actor,
    );

    const existing = await tx.dmReaction.findUnique({
      where: { messageId_userId: { messageId, userId: actor.id } },
    });

    let action: 'added' | 'removed' | 'replaced';
    if (!existing) {
      await tx.dmReaction.create({
        data: { id: randomUUID(), messageId, userId: actor.id, emoji },
      });
      action = 'added';
    } else if (existing.emoji === emoji) {
      await tx.dmReaction.delete({ where: { id: existing.id } });
      action = 'removed';
    } else {
      await tx.dmReaction.update({ where: { id: existing.id }, data: { emoji } });
      action = 'replaced';
    }

    const rows = await tx.dmReaction.findMany({
      where: { messageId },
      select: { userId: true, emoji: true },
      orderBy: { createdAt: 'asc' },
    });

    return {
      conversationId: msg.conversationId,
      seq: msg.seq,
      action,
      reactions: aggregateReactions(rows),
    };
  });
}

export async function updateWatermark(params: {
  actorUserId: string;
  conversationId: string;
  seq: number;
  mode: 'read' | 'delivered';
}): Promise<{
  readUpToSeq: number;
  deliveredUpToSeq: number;
  unreadCount: number;
  isBlockedPair: boolean;
  readAt: string;
}> {
  const { actorUserId, conversationId, seq, mode } = params;

  const result = await prisma.$transaction(async (tx) => {
    const conv = await tx.dmConversation.findFirst({
      where: {
        id: conversationId,
        participants: { some: { userId: actorUserId, leftAtSeq: null } },
      },
      include: {
        participants: {
          where: { leftAtSeq: null },
          select: { id: true, userId: true, clearedAtSeq: true, joinedAtSeq: true, readUpToSeq: true, deliveredUpToSeq: true },
        },
      },
    });
    if (!conv) throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Conversation not found');

    const me = conv.participants.find((p) => p.userId === actorUserId)!;
    const clampedSeq = Math.min(seq, conv.lastSeq);
    const nextDelivered = Math.max(me.deliveredUpToSeq, clampedSeq);
    const nextRead = mode === 'read' ? Math.max(me.readUpToSeq, clampedSeq) : me.readUpToSeq;
    const now = new Date();

    if (nextDelivered !== me.deliveredUpToSeq || nextRead !== me.readUpToSeq) {
      await tx.dmParticipant.update({
        where: { id: me.id },
        data: {
          deliveredUpToSeq: nextDelivered,
          readUpToSeq: nextRead,
          updatedAt: now,
        },
      });
    }

    const floor = Math.max(nextRead, me.clearedAtSeq, me.joinedAtSeq - 1);
    const unreadCount =
      conv.lastSeq <= Math.max(nextRead, me.clearedAtSeq)
        ? 0
        : await tx.dmMessage.count({
            where: {
              conversationId,
              seq: { gt: floor },
              OR: [{ senderId: null }, { senderId: { not: actorUserId } }],
            },
          });

    const peerIds = conv.participants.map((p) => p.userId).filter((id): id is string => Boolean(id && id !== actorUserId));
    return {
      readUpToSeq: nextRead,
      deliveredUpToSeq: nextDelivered,
      unreadCount,
      peerIds,
      readAt: now.toISOString(),
    };
  });

  const blocked = await getBlockedPairIds(actorUserId);
  const isBlockedPair = result.peerIds.some((id) => blocked.has(id));

  return {
    readUpToSeq: result.readUpToSeq,
    deliveredUpToSeq: result.deliveredUpToSeq,
    unreadCount: result.unreadCount,
    isBlockedPair,
    readAt: result.readAt,
  };
}

export async function updateParticipantPreferences(
  actorUserId: string,
  conversationId: string,
  prefs: { muted?: boolean; archived?: boolean },
): Promise<{ muted: boolean; archived: boolean }> {
  const existing = await prisma.dmParticipant.findFirst({
    where: { conversationId, userId: actorUserId, leftAtSeq: null },
    select: { id: true, muted: true, archived: true },
  });
  if (!existing) throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Conversation not found');

  const updated = await prisma.dmParticipant.update({
    where: { id: existing.id },
    data: {
      ...(prefs.muted !== undefined ? { muted: prefs.muted } : {}),
      ...(prefs.archived !== undefined ? { archived: prefs.archived } : {}),
    },
    select: { muted: true, archived: true },
  });
  return updated;
}

export async function clearConversationForParticipant(
  actorUserId: string,
  conversationId: string,
): Promise<{ clearedAtSeq: number }> {
  return prisma.$transaction(async (tx) => {
    const conv = await tx.dmConversation.findFirst({
      where: {
        id: conversationId,
        participants: { some: { userId: actorUserId, leftAtSeq: null } },
      },
      include: {
        participants: {
          where: { userId: actorUserId, leftAtSeq: null },
          select: { id: true, readUpToSeq: true, deliveredUpToSeq: true },
        },
      },
    });
    if (!conv || conv.participants.length === 0) {
      throw new DmError(404, 'DM_CONVERSATION_NOT_FOUND', 'Conversation not found');
    }
    const me = conv.participants[0];
    await tx.dmParticipant.update({
      where: { id: me.id },
      data: {
        clearedAtSeq: conv.lastSeq,
        readUpToSeq: Math.max(me.readUpToSeq, conv.lastSeq),
        deliveredUpToSeq: Math.max(me.deliveredUpToSeq, conv.lastSeq),
        archived: false,
      },
    });
    return { clearedAtSeq: conv.lastSeq };
  });
}

export async function getActiveMembershipForSocket(
  userId: string,
  conversationId: string,
): Promise<{
  type: 'DIRECT' | 'GROUP';
  lastSeq: number;
  participantIds: string[];
  isBlockedPair: boolean;
  peerAgeTierValid: boolean;
} | null> {
  const conv = await prisma.dmConversation.findFirst({
    where: {
      id: conversationId,
      participants: { some: { userId, leftAtSeq: null } },
    },
    include: {
      participants: {
        where: { leftAtSeq: null },
        include: {
          user: {
            select: {
              id: true,
              ageTier: true,
              isDeleted: true,
              isBanned: true,
              isSuspended: true,
              suspendedUntil: true,
            },
          },
        },
      },
    },
  });
  if (!conv) return null;

  const participantIds = conv.participants
    .map((p) => p.userId)
    .filter((id): id is string => Boolean(id));

  const me = conv.participants.find((p) => p.userId === userId);
  const peer = conv.participants.find((p) => p.userId && p.userId !== userId);
  const blocked =
    conv.type === 'DIRECT' && peer?.userId
      ? await getBlockRelation(userId, peer.userId)
      : { blockedByMe: false, blockedMe: false };

  const peerAgeTierValid =
    conv.type === 'GROUP'
      ? true
      : Boolean(
          me?.user &&
            peer?.user &&
            me.user.ageTier !== 'BLOCKED' &&
            peer.user.ageTier !== 'BLOCKED' &&
            !((me.user.ageTier === 'TEEN' || peer.user.ageTier === 'TEEN') && me.user.ageTier !== peer.user.ageTier) &&
            !isUserUnavailable(peer.user),
        );

  return {
    type: conv.type,
    lastSeq: conv.lastSeq,
    participantIds,
    isBlockedPair: blocked.blockedByMe || blocked.blockedMe,
    peerAgeTierValid,
  };
}

export async function getDirectConversationParticipantsByPair(
  userA: string,
  userB: string,
): Promise<{ id: string } | null> {
  const directKey = buildDirectKey(userA, userB);
  return prisma.dmConversation.findUnique({
    where: { directKey },
    select: { id: true },
  });
}

export async function getSuggestedDmUsers(
  actor: Pick<DmActor, 'id' | 'ageTier'>,
  limit = 20,
): Promise<
  Array<{
    id: string;
    username: string;
    displayName: string;
    avatar: string | null;
    bio: string | null;
    favoriteTeam: string | null;
    isVerified: boolean;
    isDeveloper: boolean;
    badge: FeaturedBadge | null;
    isOnline: boolean;
    lastSeenAt: string | null;
    relation: 'mutual' | 'following' | 'follower';
  }>
> {
  const [follows, blockedSet] = await Promise.all([
    prisma.follow.findMany({
      where: {
        OR: [{ followerId: actor.id }, { followingId: actor.id }],
      },
      select: { followerId: true, followingId: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    getBlockedPairIds(actor.id),
  ]);

  const followingSet = new Set<string>();
  const followerSet = new Set<string>();
  const orderedIds: string[] = [];
  const seen = new Set<string>();

  for (const f of follows) {
    if (f.followerId === actor.id && f.followingId !== actor.id) {
      followingSet.add(f.followingId);
      if (!seen.has(f.followingId)) {
        seen.add(f.followingId);
        orderedIds.push(f.followingId);
      }
    } else if (f.followingId === actor.id && f.followerId !== actor.id) {
      followerSet.add(f.followerId);
      if (!seen.has(f.followerId)) {
        seen.add(f.followerId);
        orderedIds.push(f.followerId);
      }
    }
  }

  const candidateIds = orderedIds.filter((id) => !blockedSet.has(id));
  if (candidateIds.length === 0) return [];

  const users = await prisma.user.findMany({
    where: {
      id: { in: candidateIds },
      isDeleted: false,
      isBanned: false,
      ...(actor.ageTier === 'TEEN'
        ? { ageTier: 'TEEN' }
        : { OR: [{ ageTier: 'ADULT' }, { ageTier: null }] }),
    },
    select: USER_PROFILE_SELECT,
  });

  const now = new Date();
  const eligible = users.filter((u) => !isUserUnavailable(u, now));
  const userMap = new Map(eligible.map((u) => [u.id, u]));

  // Sort mutuals first, then following, then followers
  const sortedUsers = candidateIds
    .map((id) => userMap.get(id))
    .filter((u): u is UserProfileRow => Boolean(u))
    .sort((a, b) => {
      const score = (id: string) =>
        followingSet.has(id) && followerSet.has(id) ? 3 : followingSet.has(id) ? 2 : 1;
      return score(b.id) - score(a.id);
    })
    .slice(0, limit);

  const ids = sortedUsers.map((u) => u.id);
  const [badges, onlineFlags] = await Promise.all([
    loadFeaturedBadges(ids),
    getOnlineFlags(ids),
  ]);

  return sortedUsers.map((u) => {
    const idn = identityFor(u, badges);
    const isOnline = onlineFlags.get(u.id) ?? false;
    const isFollowing = followingSet.has(u.id);
    const isFollower = followerSet.has(u.id);
    return {
      id: u.id,
      username: u.username,
      displayName: u.displayName?.trim() || u.username,
      avatar: u.avatar,
      bio: u.bio,
      favoriteTeam: u.favoriteTeam,
      isVerified: idn.isVerified,
      isDeveloper: idn.isDeveloper,
      badge: idn.badge,
      isOnline,
      lastSeenAt: isOnline ? null : u.dmLastSeenAt ? u.dmLastSeenAt.toISOString() : null,
      relation: isFollowing && isFollower ? 'mutual' : isFollowing ? 'following' : 'follower',
    };
  });
}

export async function captureReportEvidenceContext(
  actorUserId: string,
  messageId: string,
): Promise<{
  conversationId: string;
  reportedMessageId: string;
  reportedUserId: string;
  snapshot: Array<{
    id: string;
    seq: number;
    senderId: string | null;
    text: string;
    deletedAt: string | null;
    createdAt: string;
  }>;
}> {
  const target = await prisma.dmMessage.findUnique({
    where: { id: messageId },
    include: {
      conversation: {
        include: {
          participants: {
            where: { userId: actorUserId, leftAtSeq: null },
            select: { clearedAtSeq: true, joinedAtSeq: true },
          },
        },
      },
    },
  });

  if (!target || target.conversation.participants.length === 0) {
    throw new DmError(404, 'DM_MESSAGE_NOT_FOUND', 'Message not found');
  }

  const me = target.conversation.participants[0];
  const visibleFloor = Math.max(me.clearedAtSeq, me.joinedAtSeq - 1);
  if (target.seq <= visibleFloor) {
    throw new DmError(404, 'DM_MESSAGE_NOT_FOUND', 'Message not found');
  }
  if (!target.senderId || target.senderId === actorUserId) {
    throw new DmError(400, 'DM_CANNOT_REPORT_SELF', 'You cannot report your own message');
  }

  const existingEvidence = await prisma.dmReportEvidence.findFirst({
    where: {
      reportedMessageId: messageId,
      report: { reporterId: actorUserId },
    },
    select: { id: true },
  });
  if (existingEvidence) {
    throw new DmError(409, 'DM_ALREADY_REPORTED', 'You have already reported this message');
  }

  const [beforeDesc, afterAsc] = await Promise.all([
    prisma.dmMessage.findMany({
      where: { conversationId: target.conversationId, seq: { gt: visibleFloor, lt: target.seq } },
      orderBy: { seq: 'desc' },
      take: 5,
    }),
    prisma.dmMessage.findMany({
      where: { conversationId: target.conversationId, seq: { gt: target.seq } },
      orderBy: { seq: 'asc' },
      take: 5,
    }),
  ]);

  const windowRows = [...beforeDesc.reverse(), target, ...afterAsc];

  return {
    conversationId: target.conversationId,
    reportedMessageId: target.id,
    reportedUserId: target.senderId,
    snapshot: windowRows.map((m) => ({
      id: m.id,
      seq: m.seq,
      senderId: m.senderId,
      text: m.text,
      deletedAt: m.deletedAt ? m.deletedAt.toISOString() : null,
      createdAt: m.createdAt.toISOString(),
    })),
  };
}
