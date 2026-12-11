/**
 * Community (المجتمع) — Threads-style feed.
 *
 * Owns every write path so counters, moderation, notifications and caches
 * stay consistent no matter which route triggered the change.
 */

import { Prisma, CommunityContentStatus, ReportType } from '@prisma/client';
import sharp from 'sharp';
import prisma from '../lib/prisma';
import { getRedisClient, isRedisConnected } from '../lib/redis';
import { logger } from '../utils/logger';
import { ensureBackendUserId } from '../utils/ensureBackendUser';
import { redisCacheService } from './redis-cache.service';
import { r2MediaStorage } from './r2-media-storage.service';
import { notifyUser, notifyUsers } from './notify.service';
import { NotificationType } from './notification.service';
import type { PushTemplateKey } from './push-templates.service';
import {
    checkCommunityText,
    enqueueCommunityAiModeration,
    recordBlockedAttempt,
    registerCommunityHideHandler,
    type CommunityContentKind,
} from './community-moderation.service';
import { markCommunitySafetyFlag } from './community-safety-flag';
import { identityFor, loadFeaturedBadges } from './elite-badge.service';
import { classifyCommunityImage, type CommunityImageVerdict } from './community-image-safety';
import {
    consumeCommunityRate,
    MAX_COMMENTS_PER_USER_PER_POST,
    type CommunityAction,
} from './community-rate-limit.service';
import {
    COMMENT_MAX_LENGTH,
    decodeCursor,
    decodeRankedCursor,
    encodeCursor,
    encodeRankedCursor,
    extractHashtags,
    extractMentions,
    mentionsEveryone,
    normalizeCommunityText,
    POST_MAX_LENGTH,
    type RankedFeedSort,
} from './community-text';

// ─── Errors ───────────────────────────────────────────────────────────────

export class CommunityError extends Error {
    constructor(
        public status: number,
        public code: string,
        message: string,
        public extra: Record<string, unknown> = {},
    ) {
        super(message);
    }
}

// ─── Actor resolution ─────────────────────────────────────────────────────

export interface CommunityActor {
    id: string;
    clerkUserId: string | null;
    username: string;
    displayName: string | null;
    avatar: string | null;
    isSuspended: boolean;
    suspendedUntil: Date | null;
}

const actorCache = new Map<string, { actor: CommunityActor; at: number }>();
const ACTOR_TTL_MS = 60_000;

/** Built-in app announcement account(s). Override / extend via COMMUNITY_OFFICIAL_CLERK_IDS. */
const BUILTIN_OFFICIAL_COMMUNITY_CLERK_IDS = ['user_3JC6sq761wD2lubsmIlkE7LzLHx'];

let officialClerkIdsCache: Set<string> | null = null;

function officialCommunityClerkIds(): Set<string> {
    if (!officialClerkIdsCache) {
        const fromEnv = (process.env.COMMUNITY_OFFICIAL_CLERK_IDS ?? '')
            .split(/[,;\s]+/)
            .map((s) => s.trim())
            .filter(Boolean);
        officialClerkIdsCache = new Set([...BUILTIN_OFFICIAL_COMMUNITY_CLERK_IDS, ...fromEnv]);
    }
    return officialClerkIdsCache;
}

/** Test helper — clears cached official-account set after env changes. */
export function resetOfficialCommunityClerkIdsCache(): void {
    officialClerkIdsCache = null;
}

export function isOfficialCommunityAccount(actor: Pick<CommunityActor, 'clerkUserId'>): boolean {
    const clerkId = actor.clerkUserId?.trim();
    return Boolean(clerkId && officialCommunityClerkIds().has(clerkId));
}

const actorSelect = {
    id: true,
    clerkUserId: true,
    username: true,
    displayName: true,
    avatar: true,
    isSuspended: true,
    suspendedUntil: true,
} as const;

export async function resolveActor(clerkUserId: string): Promise<CommunityActor> {
    const hit = actorCache.get(clerkUserId);
    if (hit && Date.now() - hit.at < ACTOR_TTL_MS) return hit.actor;

    let user = await prisma.user.findUnique({ where: { clerkUserId }, select: actorSelect });
    if (!user) {
        const id = await ensureBackendUserId(clerkUserId);
        user = await prisma.user.findUnique({ where: { id }, select: actorSelect });
    }
    if (!user) throw new CommunityError(404, 'USER_NOT_FOUND', 'User not found');

    const actor: CommunityActor = { ...user, clerkUserId: user.clerkUserId ?? clerkUserId };
    actorCache.set(clerkUserId, { actor, at: Date.now() });
    if (actorCache.size > 5000) actorCache.delete(actorCache.keys().next().value as string);
    return actor;
}

function assertCanWrite(actor: CommunityActor): void {
    if (actor.isSuspended && (!actor.suspendedUntil || actor.suspendedUntil > new Date())) {
        throw new CommunityError(403, 'ACCOUNT_SUSPENDED', 'Your account is temporarily restricted from posting.', {
            until: actor.suspendedUntil?.toISOString() ?? null,
        });
    }
}

async function claimRate(action: CommunityAction, userId: string): Promise<void> {
    const verdict = await consumeCommunityRate(action, userId);
    if (!verdict.allowed) {
        const code =
            action === 'post'
                ? 'POST_COOLDOWN'
                : action === 'comment'
                  ? 'COMMENT_COOLDOWN'
                  : action === 'mentionAll'
                    ? 'MENTION_ALL_COOLDOWN'
                    : 'MEDIA_COOLDOWN';
        throw new CommunityError(429, code, action === 'mentionAll' ? 'You can mention everyone again later' : 'Slow down', {
            retryAfterSec: verdict.retryAfterSec,
            reason: verdict.reason,
        });
    }
}

async function moderateOrThrow(userId: string, kind: CommunityContentKind, text: string): Promise<void> {
    const verdict = checkCommunityText(text);
    if (verdict.ok) return;
    void recordBlockedAttempt(userId, kind, verdict);
    throw new CommunityError(422, verdict.code, verdict.code === 'PROFANITY_DETECTED' ? 'Content violates community guidelines' : 'Content looks like spam');
}

function rejectUnsafeImage(userId: string, imageSafety: Extract<CommunityImageVerdict, { safe: false }>): never {
    const cats = imageSafety.categories;
    const scanFailed = cats.some((c) => c === 'SCAN_FAILED' || c === 'SCAN_UNAVAILABLE');
    const offTopic = !scanFailed && cats.every((c) => c === 'OFF_TOPIC');
    const code = scanFailed ? 'IMAGE_SCAN_FAILED' : offTopic ? 'IMAGE_OFF_TOPIC' : 'IMAGE_REJECTED';
    void prisma.moderationLog
        .create({
            data: {
                userId,
                contentType: 'community_media',
                action: 'BLOCKED',
                reason: code,
                detectedWords: cats.slice(0, 10),
                severity: offTopic ? 'low' : 'high',
            },
        })
        .catch(() => undefined);
    if (scanFailed) throw new CommunityError(503, 'IMAGE_SCAN_FAILED', 'Could not verify the image');
    if (offTopic) throw new CommunityError(422, 'IMAGE_OFF_TOPIC', 'Image is not related to football');
    if (cats.some((c) => c === 'SEXUAL' || c === 'GORE')) void markCommunitySafetyFlag(userId, 'NSFW');
    throw new CommunityError(422, 'IMAGE_REJECTED', 'Image violates community guidelines');
}

async function assertImageBufferSafe(userId: string, buffer: Buffer): Promise<void> {
    const imageSafety = await classifyCommunityImage(buffer);
    if (!imageSafety.safe) rejectUnsafeImage(userId, imageSafety);
}

async function assertRemoteImageSafe(userId: string, url: string): Promise<void> {
    let buffer: Buffer;
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
        if (!res.ok) throw new Error(`http ${res.status}`);
        buffer = Buffer.from(await res.arrayBuffer());
    } catch {
        throw new CommunityError(503, 'IMAGE_SCAN_FAILED', 'Could not verify the image');
    }
    await assertImageBufferSafe(userId, buffer);
}

// ─── Blocks ───────────────────────────────────────────────────────────────

const blockCache = new Map<string, { ids: Set<string>; at: number }>();
const BLOCK_TTL_MS = 30_000;

async function blockedPairIds(userId: string): Promise<Set<string>> {
    const hit = blockCache.get(userId);
    if (hit && Date.now() - hit.at < BLOCK_TTL_MS) return hit.ids;
    const rows = await prisma.block.findMany({
        where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
        select: { blockerId: true, blockedId: true },
    });
    const ids = new Set<string>();
    for (const r of rows) ids.add(r.blockerId === userId ? r.blockedId : r.blockerId);
    blockCache.set(userId, { ids, at: Date.now() });
    if (blockCache.size > 5000) blockCache.delete(blockCache.keys().next().value as string);
    return ids;
}

// ─── DTOs ─────────────────────────────────────────────────────────────────

const authorSelect = {
    id: true,
    username: true,
    displayName: true,
    avatar: true,
    isVerified: true,
    isDeveloper: true,
} as const;

const postSelect = {
    id: true,
    userId: true,
    content: true,
    kind: true,
    pollOptionA: true,
    pollOptionB: true,
    pollOptions: true,
    pollVoteCounts: true,
    pollVotesA: true,
    pollVotesB: true,
    imageUrl: true,
    imageStoragePath: true,
    imageWidth: true,
    imageHeight: true,
    imagePlaceholder: true,
    images: true,
    likesCount: true,
    commentsCount: true,
    sharesCount: true,
    createdAt: true,
    user: { select: authorSelect },
} satisfies Prisma.CommunityPostSelect;

/** Max photos attached to one TEXT post (R2 community prefix). */
export const MAX_POST_IMAGES = 3;

type StoredPostImage = {
    url: string;
    storagePath: string;
    width: number;
    height: number;
    placeholder: string | null;
};

function asStoredImages(raw: unknown): StoredPostImage[] {
    if (!Array.isArray(raw)) return [];
    const out: StoredPostImage[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const row = item as Record<string, unknown>;
        const url = typeof row.url === 'string' ? row.url : '';
        const storagePath = typeof row.storagePath === 'string' ? row.storagePath : '';
        if (!url) continue;
        out.push({
            url,
            storagePath,
            width: typeof row.width === 'number' && row.width > 0 ? row.width : 1080,
            height: typeof row.height === 'number' && row.height > 0 ? row.height : 1080,
            placeholder: typeof row.placeholder === 'string' ? row.placeholder : null,
        });
        if (out.length >= MAX_POST_IMAGES) break;
    }
    return out;
}

function postImagesFromRow(row: {
    imageUrl: string | null;
    imageStoragePath?: string | null;
    imageWidth: number | null;
    imageHeight: number | null;
    imagePlaceholder: string | null;
    images?: unknown;
}): StoredPostImage[] {
    const fromJson = asStoredImages(row.images);
    if (fromJson.length) return fromJson;
    if (!row.imageUrl) return [];
    return [
        {
            url: row.imageUrl,
            storagePath: row.imageStoragePath ?? '',
            width: row.imageWidth ?? 1080,
            height: row.imageHeight ?? 1080,
            placeholder: row.imagePlaceholder,
        },
    ];
}

function parseMediaIds(input: { mediaId?: unknown; mediaIds?: unknown }): string[] {
    const ids: string[] = [];
    if (Array.isArray(input.mediaIds)) {
        for (const value of input.mediaIds) {
            if (typeof value !== 'string' || !value) continue;
            if (!ids.includes(value)) ids.push(value);
            if (ids.length >= MAX_POST_IMAGES) break;
        }
    }
    if (typeof input.mediaId === 'string' && input.mediaId && !ids.includes(input.mediaId)) {
        ids.unshift(input.mediaId);
    }
    return ids.slice(0, MAX_POST_IMAGES);
}

type PostRow = Prisma.CommunityPostGetPayload<{ select: typeof postSelect }>;

export interface CommunityAuthorDto {
    id: string;
    username: string;
    displayName: string | null;
    avatar: string | null;
    isVerified: boolean;
    isDeveloper: boolean;
    isFollowing: boolean;
    identity?: {
        isVerified: boolean;
        isDeveloper: boolean;
        badge: { key: string; title: string; accent: string; nameAr: string; nameEn: string } | null;
    };
}

export type CommunityPostKindDto = 'TEXT' | 'TEAM_POLL' | 'REEL';
export type CommunityPollChoiceDto = 'A' | 'B';

export interface CommunityPollOptionDto {
    index: number;
    label: string;
    votes: number;
}

export interface CommunityTeamPollDto {
    optionA: string;
    optionB: string;
    votesA: number;
    votesB: number;
    votedByMe: CommunityPollChoiceDto | null;
    options: CommunityPollOptionDto[];
    votedIndex: number | null;
    totalVotes: number;
}

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 6;

function asLabelList(value: unknown): string[] | null {
    if (!Array.isArray(value)) return null;
    const labels = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    return labels.length >= POLL_MIN_OPTIONS ? labels : null;
}

function asCountList(value: unknown, length: number): number[] | null {
    if (!Array.isArray(value) || value.length !== length) return null;
    if (!value.every((item) => typeof item === 'number' && Number.isFinite(item))) return null;
    return value.map((item) => Math.max(0, Math.floor(item)));
}

function pollLabels(row: {
    pollOptionA: string | null;
    pollOptionB: string | null;
    pollOptions?: unknown;
}): string[] {
    return asLabelList(row.pollOptions) ?? (row.pollOptionA && row.pollOptionB ? [row.pollOptionA, row.pollOptionB] : []);
}

function pollCounts(
    row: { pollVotesA: number; pollVotesB: number; pollVoteCounts?: unknown },
    length: number,
): number[] {
    const stored = asCountList(row.pollVoteCounts, length);
    if (stored) return stored;
    return Array.from({ length }, (_, index) => {
        if (index === 0) return Math.max(0, row.pollVotesA);
        if (index === 1) return Math.max(0, row.pollVotesB);
        return 0;
    });
}

function choiceForIndex(index: number): CommunityPollChoiceDto | null {
    if (index === 0) return 'A';
    if (index === 1) return 'B';
    return null;
}

function indexFromVote(vote: { optionIndex: number | null; choice: CommunityPollChoiceDto | null }): number | null {
    if (typeof vote.optionIndex === 'number' && vote.optionIndex >= 0) return vote.optionIndex;
    if (vote.choice === 'A') return 0;
    if (vote.choice === 'B') return 1;
    return null;
}

function toPollDto(
    row: {
        pollOptionA: string | null;
        pollOptionB: string | null;
        pollOptions?: unknown;
        pollVotesA: number;
        pollVotesB: number;
        pollVoteCounts?: unknown;
    },
    votedIndex: number | null,
): CommunityTeamPollDto | null {
    const labels = pollLabels(row);
    if (labels.length < POLL_MIN_OPTIONS) return null;
    const counts = pollCounts(row, labels.length);
    const options = labels.map((label, index) => ({ index, label, votes: counts[index] ?? 0 }));
    return {
        optionA: labels[0],
        optionB: labels[1] ?? labels[0],
        votesA: counts[0] ?? 0,
        votesB: counts[1] ?? 0,
        votedByMe: votedIndex === 0 ? 'A' : votedIndex === 1 ? 'B' : null,
        options,
        votedIndex,
        totalVotes: counts.reduce((sum, count) => sum + count, 0),
    };
}

export interface CommunityPostImageDto {
    url: string;
    width: number;
    height: number;
    placeholder: string | null;
}

export interface CommunityPostReelDto {
    id: string;
    videoUrl: string;
    thumbnail: string | null;
    views: number;
}

export interface CommunityPostDto {
    id: string;
    content: string;
    kind: CommunityPostKindDto;
    createdAt: string;
    /** First photo — kept for older clients. */
    image: CommunityPostImageDto | null;
    /** All photos on the post (1–3). */
    images: CommunityPostImageDto[];
    poll: CommunityTeamPollDto | null;
    reel?: CommunityPostReelDto | null;
    author: CommunityAuthorDto;
    likesCount: number;
    commentsCount: number;
    sharesCount: number;
    likedByMe: boolean;
    isMine: boolean;
}

function toPostDto(
    row: PostRow,
    viewerId: string,
    liked: Set<string>,
    following: Set<string>,
    myPollVotes: Map<string, number>,
): CommunityPostDto {
    const kind: CommunityPostKindDto = row.kind === 'TEAM_POLL' ? 'TEAM_POLL' : 'TEXT';
    const stored = postImagesFromRow(row);
    const images: CommunityPostImageDto[] = stored.map(({ url, width, height, placeholder }) => ({
        url,
        width,
        height,
        placeholder,
    }));
    return {
        id: row.id,
        content: row.content,
        kind,
        createdAt: row.createdAt.toISOString(),
        image: images[0] ?? null,
        images,
        poll: kind === 'TEAM_POLL' ? toPollDto(row, myPollVotes.get(row.id) ?? null) : null,
        author: { ...row.user, isFollowing: following.has(row.userId) },
        likesCount: row.likesCount,
        commentsCount: row.commentsCount,
        sharesCount: row.sharesCount,
        likedByMe: liked.has(row.id),
        isMine: row.userId === viewerId,
    };
}

const commentSelect = {
    id: true,
    postId: true,
    userId: true,
    parentId: true,
    content: true,
    likesCount: true,
    repliesCount: true,
    createdAt: true,
    user: { select: authorSelect },
} satisfies Prisma.CommunityCommentSelect;

type CommentRow = Prisma.CommunityCommentGetPayload<{ select: typeof commentSelect }>;

export interface CommunityCommentDto {
    id: string;
    postId: string;
    parentId: string | null;
    content: string;
    createdAt: string;
    author: CommunityAuthorDto;
    likesCount: number;
    repliesCount: number;
    likedByMe: boolean;
    isMine: boolean;
    replies?: CommunityCommentDto[];
}

async function stampPostAuthors(items: CommunityPostDto[]): Promise<CommunityPostDto[]> {
    const badges = await loadFeaturedBadges(items.map((item) => item.author.id));
    return items.map((item) => ({
        ...item,
        author: { ...item.author, identity: identityFor(item.author, badges) },
    }));
}

async function stampCommentAuthors(items: CommunityCommentDto[]): Promise<CommunityCommentDto[]> {
    const ids = items.flatMap((item) => [item.author.id, ...(item.replies || []).map((reply) => reply.author.id)]);
    const badges = await loadFeaturedBadges(ids);
    const stamp = (item: CommunityCommentDto): CommunityCommentDto => ({
        ...item,
        author: { ...item.author, identity: identityFor(item.author, badges) },
        replies: item.replies?.map(stamp),
    });
    return items.map(stamp);
}

function toCommentDto(row: CommentRow, viewerId: string, liked: Set<string>): CommunityCommentDto {
    return {
        id: row.id,
        postId: row.postId,
        parentId: row.parentId,
        content: row.content,
        createdAt: row.createdAt.toISOString(),
        author: { ...row.user, isFollowing: false },
        likesCount: row.likesCount,
        repliesCount: row.repliesCount,
        likedByMe: liked.has(row.id),
        isMine: row.userId === viewerId,
    };
}

async function likedPostIds(viewerId: string, postIds: string[]): Promise<Set<string>> {
    if (!postIds.length) return new Set();
    const rows = await prisma.communityPostLike.findMany({
        where: { userId: viewerId, postId: { in: postIds } },
        select: { postId: true },
    });
    return new Set(rows.map((r) => r.postId));
}

async function followingAuthorIds(viewerId: string, authorIds: string[]): Promise<Set<string>> {
    const ids = [...new Set(authorIds.filter((id) => id && id !== viewerId))];
    if (!ids.length) return new Set();
    const rows = await prisma.follow.findMany({
        where: { followerId: viewerId, followingId: { in: ids } },
        select: { followingId: true },
    });
    return new Set(rows.map((r) => r.followingId));
}

async function myPollVotes(viewerId: string, postIds: string[]): Promise<Map<string, number>> {
    if (!postIds.length) return new Map();
    const rows = await prisma.communityPostPollVote.findMany({
        where: { userId: viewerId, postId: { in: postIds } },
        select: { postId: true, choice: true, optionIndex: true },
    });
    const map = new Map<string, number>();
    for (const row of rows) {
        const index = indexFromVote({
            optionIndex: row.optionIndex,
            choice: row.choice === 'A' || row.choice === 'B' ? row.choice : null,
        });
        if (index != null) map.set(row.postId, index);
    }
    return map;
}

async function likedCommentIds(viewerId: string, commentIds: string[]): Promise<Set<string>> {
    if (!commentIds.length) return new Set();
    const rows = await prisma.communityCommentLike.findMany({
        where: { userId: viewerId, commentId: { in: commentIds } },
        select: { commentId: true },
    });
    return new Set(rows.map((r) => r.commentId));
}

// ─── Feed ─────────────────────────────────────────────────────────────────

export const FEED_PAGE_SIZE = 15;
const FIRST_PAGE_CACHE_KEY = 'community:feed:first:v3';
const FIRST_PAGE_REELS_CACHE_KEY = 'community:feed:first:reels:v1';
const FIRST_PAGE_TTL_MS = 45_000;
export const POLL_OPTION_MAX_LENGTH = 40;

export interface FeedPage<T> {
    items: T[];
    nextCursor: string | null;
}

const communityReelSelect = {
    id: true,
    userId: true,
    videoUrl: true,
    thumbnail: true,
    caption: true,
    views: true,
    sharesCount: true,
    publishedAt: true,
    createdAt: true,
    user: { select: authorSelect },
    _count: {
        select: {
            likes: true,
            comments: { where: { isDeleted: false } },
        },
    },
} satisfies Prisma.ReelSelect;

type CommunityReelRow = Prisma.ReelGetPayload<{ select: typeof communityReelSelect }>;

export function isPlayableReelUrl(url: string | null | undefined): boolean {
    if (!url || typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!trimmed || !/^https?:\/\//i.test(trimmed)) return false;
    const lower = trimmed.toLowerCase();
    if (lower.includes('/thumbnails/') || lower.includes('/thumbnail/')) return false;
    if (/\.(jpe?g|png|gif|webp|bmp|svg|avif)(\?|$)/i.test(lower)) return false;
    return true;
}

function toReelPostDto(
    row: CommunityReelRow,
    viewerId: string,
    likedReels: Set<string>,
    following: Set<string>,
): CommunityPostDto {
    const effectiveAt = row.publishedAt ?? row.createdAt;
    return {
        id: `reel:${row.id}`,
        content: row.caption ?? '',
        kind: 'REEL',
        createdAt: effectiveAt.toISOString(),
        image: null,
        images: [],
        poll: null,
        reel: {
            id: row.id,
            videoUrl: row.videoUrl,
            thumbnail: row.thumbnail ?? null,
            views: row.views ?? 0,
        },
        author: { ...row.user, isFollowing: following.has(row.userId) },
        likesCount: row._count.likes,
        commentsCount: row._count.comments,
        sharesCount: row.sharesCount ?? 0,
        likedByMe: likedReels.has(row.id),
        isMine: row.userId === viewerId,
    };
}

async function likedReelIdsForViewer(viewerId: string, reelIds: string[]): Promise<Set<string>> {
    if (!reelIds.length) return new Set();
    const rows = await prisma.like.findMany({
        where: { userId: viewerId, reelId: { in: reelIds } },
        select: { reelId: true },
    });
    return new Set(rows.map((r) => r.reelId));
}

function cursorWhere(cursorRaw: unknown): Prisma.CommunityPostWhereInput {
    const cursor = decodeCursor(cursorRaw);
    if (!cursor) return {};
    // Any UUID starts with [0-9a-f] < 'r', so at equal timestamps all posts sort after `reel:*`.
    if (cursor.id.startsWith('reel:')) {
        return { createdAt: { lte: cursor.createdAt } };
    }
    return {
        OR: [
            { createdAt: { lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { lt: cursor.id } },
        ],
    };
}

type MergedFeedEntry =
    | { source: 'post'; sortAt: Date; sortId: string; row: PostRow }
    | { source: 'reel'; sortAt: Date; sortId: string; row: CommunityReelRow };

function compareMergedEntriesDesc(
    a: { sortAt: Date; sortId: string },
    b: { sortAt: Date; sortId: string },
): number {
    const diff = b.sortAt.getTime() - a.sortAt.getTime();
    if (diff !== 0) return diff;
    return a.sortId < b.sortId ? 1 : a.sortId > b.sortId ? -1 : 0;
}

async function queryPlayableReelsBeforeCursor(cursorRaw: unknown, take: number): Promise<CommunityReelRow[]> {
    const cursor = decodeCursor(cursorRaw);
    const rawReelCursorId = cursor?.id.startsWith('reel:') ? cursor.id.slice(5) : null;
    const baseWhere: Prisma.ReelWhereInput = {
        isDeleted: false,
        status: 'READY',
        videoUrl: { not: '' },
        user: { isDeleted: false },
    };

    const publishedWhere: Prisma.ReelWhereInput = !cursor
        ? { ...baseWhere, publishedAt: { not: null } }
        : rawReelCursorId !== null
          ? {
                ...baseWhere,
                OR: [
                    { publishedAt: { not: null, lt: cursor.createdAt } },
                    { publishedAt: cursor.createdAt, id: { lt: rawReelCursorId } },
                ],
            }
          : { ...baseWhere, publishedAt: { not: null, lt: cursor.createdAt } };

    const legacyWhere: Prisma.ReelWhereInput = !cursor
        ? { ...baseWhere, publishedAt: null }
        : rawReelCursorId !== null
          ? {
                ...baseWhere,
                publishedAt: null,
                OR: [
                    { createdAt: { lt: cursor.createdAt } },
                    { createdAt: cursor.createdAt, id: { lt: rawReelCursorId } },
                ],
            }
          : { ...baseWhere, publishedAt: null, createdAt: { lt: cursor.createdAt } };

    // Over-fetch slightly so filtering out legacy non-playable URLs doesn't starve the page.
    const fetchTake = take + 6;
    const [publishedRows, legacyRows] = await Promise.all([
        prisma.reel.findMany({
            where: publishedWhere,
            orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
            take: fetchTake,
            select: communityReelSelect,
        }),
        prisma.reel.findMany({
            where: legacyWhere,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: fetchTake,
            select: communityReelSelect,
        }),
    ]);

    const seen = new Set<string>();
    const playable: CommunityReelRow[] = [];
    for (const row of [...publishedRows, ...legacyRows]) {
        if (seen.has(row.id) || !isPlayableReelUrl(row.videoUrl)) continue;
        seen.add(row.id);
        playable.push(row);
    }
    playable.sort((a, b) =>
        compareMergedEntriesDesc(
            { sortAt: a.publishedAt ?? a.createdAt, sortId: `reel:${a.id}` },
            { sortAt: b.publishedAt ?? b.createdAt, sortId: `reel:${b.id}` },
        ),
    );
    return playable.slice(0, take);
}

async function queryMergedFeedEntries(
    cursorRaw: unknown,
    limit: number,
): Promise<{ entries: MergedFeedEntry[]; nextCursor: string | null }> {
    const [postRows, reelRows] = await Promise.all([
        prisma.communityPost.findMany({
            where: { status: 'ACTIVE', user: { isDeleted: false }, ...cursorWhere(cursorRaw) },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: limit + 1,
            select: postSelect,
        }),
        queryPlayableReelsBeforeCursor(cursorRaw, limit + 1),
    ]);

    const combined: MergedFeedEntry[] = [
        ...postRows.map((row): MergedFeedEntry => ({
            source: 'post',
            sortAt: row.createdAt,
            sortId: row.id,
            row,
        })),
        ...reelRows.map((row): MergedFeedEntry => ({
            source: 'reel',
            sortAt: row.publishedAt ?? row.createdAt,
            sortId: `reel:${row.id}`,
            row,
        })),
    ];
    combined.sort(compareMergedEntriesDesc);

    const hasMore = combined.length > limit;
    const page = hasMore ? combined.slice(0, limit) : combined;
    const last = page[page.length - 1];
    return {
        entries: page,
        nextCursor: hasMore && last ? encodeCursor({ createdAt: last.sortAt, id: last.sortId }) : null,
    };
}

async function finishMergedFeedPage(
    entries: MergedFeedEntry[],
    viewerId: string,
    nextCursor: string | null,
): Promise<FeedPage<CommunityPostDto>> {
    const blocked = await blockedPairIds(viewerId);
    const visible = blocked.size ? entries.filter((e) => !blocked.has(e.row.userId)) : entries;

    const postIds: string[] = [];
    const reelIds: string[] = [];
    const authorIds: string[] = [];
    for (const entry of visible) {
        authorIds.push(entry.row.userId);
        if (entry.source === 'post') postIds.push(entry.row.id);
        else reelIds.push(entry.row.id);
    }

    const [likedPosts, likedReels, following, pollVotes] = await Promise.all([
        likedPostIds(viewerId, postIds),
        likedReelIdsForViewer(viewerId, reelIds),
        followingAuthorIds(viewerId, authorIds),
        myPollVotes(viewerId, postIds),
    ]);

    const dtos = visible.map((entry) =>
        entry.source === 'post'
            ? toPostDto(entry.row, viewerId, likedPosts, following, pollVotes)
            : toReelPostDto(entry.row, viewerId, likedReels, following),
    );
    return {
        items: await stampPostAuthors(dtos),
        nextCursor,
    };
}

async function queryPosts(where: Prisma.CommunityPostWhereInput, limit: number): Promise<{ rows: PostRow[]; nextCursor: string | null }> {
    const rows = await prisma.communityPost.findMany({
        where: { status: 'ACTIVE', user: { isDeleted: false }, ...where },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        select: postSelect,
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return { rows: page, nextCursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null };
}

async function finishPostPage(rows: PostRow[], viewerId: string, nextCursor: string | null): Promise<FeedPage<CommunityPostDto>> {
    const blocked = await blockedPairIds(viewerId);
    const visible = blocked.size ? rows.filter((r) => !blocked.has(r.userId)) : rows;
    const postIds = visible.map((r) => r.id);
    const [liked, following, pollVotes] = await Promise.all([
        likedPostIds(viewerId, postIds),
        followingAuthorIds(
            viewerId,
            visible.map((r) => r.userId),
        ),
        myPollVotes(viewerId, postIds),
    ]);
    return {
        items: await stampPostAuthors(visible.map((r) => toPostDto(r, viewerId, liked, following, pollVotes))),
        nextCursor,
    };
}

interface CachedFirstPage {
    rows: (Omit<PostRow, 'createdAt'> & { createdAt: string })[];
    nextCursor: string | null;
}

type SerializedMergedEntry =
    | { source: 'post'; row: Omit<PostRow, 'createdAt'> & { createdAt: string } }
    | {
          source: 'reel';
          row: Omit<CommunityReelRow, 'createdAt' | 'publishedAt'> & {
              createdAt: string;
              publishedAt: string | null;
          };
      };

interface CachedMergedFirstPage {
    entries: SerializedMergedEntry[];
    nextCursor: string | null;
}

export async function getFeed(
    viewerId: string,
    cursor: unknown,
    limit = FEED_PAGE_SIZE,
    opts?: { includeReels?: boolean },
): Promise<FeedPage<CommunityPostDto>> {
    const includeReels = Boolean(opts?.includeReels);
    const isFirstPage = !decodeCursor(cursor) && limit === FEED_PAGE_SIZE;

    if (includeReels) {
        if (isFirstPage) {
            const cached = await redisCacheService
                .get<CachedMergedFirstPage>(FIRST_PAGE_REELS_CACHE_KEY)
                .catch(() => null);
            if (cached) {
                const entries: MergedFeedEntry[] = cached.entries.map((e) => {
                    if (e.source === 'post') {
                        const row: PostRow = { ...e.row, createdAt: new Date(e.row.createdAt) };
                        return { source: 'post', sortAt: row.createdAt, sortId: row.id, row };
                    }
                    const row: CommunityReelRow = {
                        ...e.row,
                        createdAt: new Date(e.row.createdAt),
                        publishedAt: e.row.publishedAt ? new Date(e.row.publishedAt) : null,
                    };
                    return {
                        source: 'reel',
                        sortAt: row.publishedAt ?? row.createdAt,
                        sortId: `reel:${row.id}`,
                        row,
                    };
                });
                return finishMergedFeedPage(entries, viewerId, cached.nextCursor);
            }
        }
        const { entries, nextCursor } = await queryMergedFeedEntries(cursor, limit);
        if (isFirstPage) {
            const toCache: CachedMergedFirstPage = {
                entries: entries.map((e) =>
                    e.source === 'post'
                        ? { source: 'post', row: { ...e.row, createdAt: e.row.createdAt.toISOString() } }
                        : {
                              source: 'reel',
                              row: {
                                  ...e.row,
                                  createdAt: e.row.createdAt.toISOString(),
                                  publishedAt: e.row.publishedAt ? e.row.publishedAt.toISOString() : null,
                              },
                          },
                ),
                nextCursor,
            };
            void redisCacheService.set(FIRST_PAGE_REELS_CACHE_KEY, toCache, FIRST_PAGE_TTL_MS).catch(() => undefined);
        }
        return finishMergedFeedPage(entries, viewerId, nextCursor);
    }

    if (isFirstPage) {
        const cached = await redisCacheService.get<CachedFirstPage>(FIRST_PAGE_CACHE_KEY).catch(() => null);
        if (cached) {
            const rows = cached.rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt) }));
            return finishPostPage(rows, viewerId, cached.nextCursor);
        }
    }
    const { rows, nextCursor } = await queryPosts(cursorWhere(cursor), limit);
    if (isFirstPage) {
        const toCache: CachedFirstPage = {
            rows: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
            nextCursor,
        };
        void redisCacheService.set(FIRST_PAGE_CACHE_KEY, toCache, FIRST_PAGE_TTL_MS).catch(() => undefined);
    }
    return finishPostPage(rows, viewerId, nextCursor);
}

const RANKED_SCORE_SQL: Record<RankedFeedSort, Prisma.Sql> = {
    top: Prisma.sql`(p."likesCount" + p."pollVotesA" + p."pollVotesB" + 2 * p."commentsCount" + 3 * p."sharesCount")`,
    likes: Prisma.sql`p."likesCount"`,
    comments: Prisma.sql`p."commentsCount"`,
};

/** All-time ranking; ties fall back to newest first. Keyset on (score, createdAt, id) so pages never overlap. */
export async function getRankedFeed(
    viewerId: string,
    sort: RankedFeedSort,
    cursorRaw: unknown,
    limit = FEED_PAGE_SIZE,
): Promise<FeedPage<CommunityPostDto>> {
    const score = RANKED_SCORE_SQL[sort];
    const cursor = decodeRankedCursor(sort, cursorRaw);
    // createdAt is `timestamp without time zone` holding UTC; casting the ISO text keeps the wall time as-is.
    const after = cursor
        ? Prisma.sql`AND (${score}, p."createdAt", p.id) < (${cursor.score}, ${cursor.createdAt.toISOString()}::timestamp, ${cursor.id})`
        : Prisma.empty;
    const ranked = await prisma.$queryRaw<{ id: string; score: number; createdAt: Date }[]>`
        SELECT p.id, ${score} AS score, p."createdAt"
        FROM community_posts p
        JOIN users u ON u.id = p."userId"
        WHERE p.status = 'ACTIVE' AND u."isDeleted" = false ${after}
        ORDER BY ${score} DESC, p."createdAt" DESC, p.id DESC
        LIMIT ${limit + 1}
    `;
    const hasMore = ranked.length > limit;
    const page = hasMore ? ranked.slice(0, limit) : ranked;
    const rows = page.length
        ? await prisma.communityPost.findMany({
              where: { id: { in: page.map((r) => r.id) }, status: 'ACTIVE' },
              select: postSelect,
          })
        : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const ordered = page.flatMap((r) => byId.get(r.id) ?? []);
    const last = page[page.length - 1];
    const nextCursor =
        hasMore && last
            ? encodeRankedCursor(sort, { score: Number(last.score), createdAt: last.createdAt, id: last.id })
            : null;
    return finishPostPage(ordered, viewerId, nextCursor);
}

/** Tiny head check for the "new posts" pill — no viewer hydration, no full DTO. */
export async function peekFeedHead(
    viewerId: string,
    opts?: { includeReels?: boolean },
): Promise<{ id: string; createdAt: string; isMine: boolean } | null> {
    const blocked = await blockedPairIds(viewerId);
    const take = blocked.size ? 8 : 1;

    const postPromise = prisma.communityPost.findMany({
        where: { status: 'ACTIVE', user: { isDeleted: false } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take,
        select: { id: true, createdAt: true, userId: true },
    });

    if (!opts?.includeReels) {
        const rows = await postPromise;
        const top = rows.find((r) => !blocked.has(r.userId)) ?? null;
        return top
            ? { id: top.id, createdAt: top.createdAt.toISOString(), isMine: top.userId === viewerId }
            : null;
    }

    const reelBaseWhere: Prisma.ReelWhereInput = {
        isDeleted: false,
        status: 'READY',
        videoUrl: { not: '' },
        user: { isDeleted: false },
    };
    const reelTake = (blocked.size ? 8 : 2) + 4;
    const [posts, pubReels, legacyReels] = await Promise.all([
        postPromise,
        prisma.reel.findMany({
            where: { ...reelBaseWhere, publishedAt: { not: null } },
            orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
            take: reelTake,
            select: { id: true, userId: true, videoUrl: true, publishedAt: true, createdAt: true },
        }),
        prisma.reel.findMany({
            where: { ...reelBaseWhere, publishedAt: null },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: reelTake,
            select: { id: true, userId: true, videoUrl: true, publishedAt: true, createdAt: true },
        }),
    ]);

    const candidates: { id: string; sortAt: Date; userId: string }[] = [];
    const topPost = posts.find((r) => !blocked.has(r.userId));
    if (topPost) candidates.push({ id: topPost.id, sortAt: topPost.createdAt, userId: topPost.userId });

    for (const r of [...pubReels, ...legacyReels]) {
        if (blocked.has(r.userId) || !isPlayableReelUrl(r.videoUrl)) continue;
        candidates.push({ id: `reel:${r.id}`, sortAt: r.publishedAt ?? r.createdAt, userId: r.userId });
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => compareMergedEntriesDesc({ sortAt: a.sortAt, sortId: a.id }, { sortAt: b.sortAt, sortId: b.id }));
    const winner = candidates[0];
    return {
        id: winner.id,
        createdAt: winner.sortAt.toISOString(),
        isMine: winner.userId === viewerId,
    };
}

export async function invalidateFeedCache(): Promise<void> {
    await Promise.allSettled([
        redisCacheService.del(FIRST_PAGE_CACHE_KEY),
        redisCacheService.del(FIRST_PAGE_REELS_CACHE_KEY),
    ]);
}

export async function getUserPosts(viewerId: string, username: string, cursor: unknown): Promise<FeedPage<CommunityPostDto> & { author: CommunityAuthorDto | null }> {
    const author = await prisma.user.findFirst({
        where: { username: { equals: username, mode: 'insensitive' } },
        select: authorSelect,
    });
    if (!author) return { items: [], nextCursor: null, author: null };
    const blocked = await blockedPairIds(viewerId);
    const following = await followingAuthorIds(viewerId, [author.id]);
    const authorDto: CommunityAuthorDto = { ...author, isFollowing: following.has(author.id) };
    if (blocked.has(author.id)) return { items: [], nextCursor: null, author: authorDto };
    const { rows, nextCursor } = await queryPosts({ userId: author.id, ...cursorWhere(cursor) }, FEED_PAGE_SIZE);
    const page = await finishPostPage(rows, viewerId, nextCursor);
    return { ...page, author: authorDto };
}

export async function getHashtagPosts(viewerId: string, tagRaw: string, cursor: unknown): Promise<FeedPage<CommunityPostDto> & { tag: string; postsCount: number }> {
    const tag = tagRaw.replace(/^#/, '').trim().toLowerCase();
    if (!tag) return { items: [], nextCursor: null, tag, postsCount: 0 };
    const hashtag = await prisma.hashtag.findUnique({ where: { name: tag }, select: { id: true } });
    if (!hashtag) return { items: [], nextCursor: null, tag, postsCount: 0 };
    const [{ rows, nextCursor }, postsCount] = await Promise.all([
        queryPosts({ hashtags: { some: { hashtagId: hashtag.id } }, ...cursorWhere(cursor) }, FEED_PAGE_SIZE),
        prisma.communityPostHashtag.count({ where: { hashtagId: hashtag.id, post: { status: 'ACTIVE' } } }),
    ]);
    const page = await finishPostPage(rows, viewerId, nextCursor);
    return { ...page, tag, postsCount };
}

const TRENDING_CACHE_KEY = 'community:trending:v1';

export async function getTrendingHashtags(): Promise<{ tag: string; count: number }[]> {
    const cached = await redisCacheService.get<{ tag: string; count: number }[]>(TRENDING_CACHE_KEY).catch(() => null);
    if (cached) return cached;
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const groups = await prisma.communityPostHashtag.groupBy({
        by: ['hashtagId'],
        where: { createdAt: { gte: since }, post: { status: 'ACTIVE' } },
        _count: { hashtagId: true },
        orderBy: { _count: { hashtagId: 'desc' } },
        take: 12,
    });
    const tags = await prisma.hashtag.findMany({
        where: { id: { in: groups.map((g) => g.hashtagId) } },
        select: { id: true, name: true },
    });
    const byId = new Map(tags.map((t) => [t.id, t.name]));
    const result = groups
        .map((g) => ({ tag: byId.get(g.hashtagId) ?? '', count: g._count.hashtagId }))
        .filter((t) => t.tag);
    void redisCacheService.set(TRENDING_CACHE_KEY, result, 5 * 60_000).catch(() => undefined);
    return result;
}

export interface CommunityHashtagSearchDto {
    id: string;
    name: string;
    postsCount: number;
}

export async function searchCommunity(
    viewerId: string,
    qRaw: string,
    type: 'all' | 'posts' | 'hashtags' = 'all',
    limit = 10,
): Promise<{ posts: CommunityPostDto[]; hashtags: CommunityHashtagSearchDto[] }> {
    const q = qRaw.replace(/^#/, '').trim();
    const take = Math.min(Math.max(limit, 1), 20);
    if (q.length < 2) return { posts: [], hashtags: [] };

    const blocked = await blockedPairIds(viewerId);
    const blockedList = [...blocked];
    const tagQ = q.toLowerCase();
    const out: { posts: CommunityPostDto[]; hashtags: CommunityHashtagSearchDto[] } = { posts: [], hashtags: [] };

    if (type === 'all' || type === 'posts') {
        const rows = await prisma.communityPost.findMany({
            where: {
                status: 'ACTIVE',
                user: { isDeleted: false },
                ...(blockedList.length ? { userId: { notIn: blockedList } } : {}),
                OR: [
                    { content: { contains: q, mode: 'insensitive' } },
                    {
                        hashtags: {
                            some: {
                                hashtag: { name: { contains: tagQ, mode: 'insensitive' } },
                            },
                        },
                    },
                    {
                        user: {
                            OR: [
                                { username: { contains: q, mode: 'insensitive' } },
                                { displayName: { contains: q, mode: 'insensitive' } },
                            ],
                        },
                    },
                ],
            },
            take,
            orderBy: [{ likesCount: 'desc' }, { createdAt: 'desc' }],
            select: postSelect,
        });
        const ids = rows.map((r) => r.id);
        const [liked, following, pollVotes] = await Promise.all([
            likedPostIds(viewerId, ids),
            followingAuthorIds(viewerId, rows.map((r) => r.userId)),
            myPollVotes(viewerId, ids),
        ]);
        out.posts = await stampPostAuthors(rows.map((r) => toPostDto(r, viewerId, liked, following, pollVotes)));
    }

    if (type === 'all' || type === 'hashtags') {
        const tags = await prisma.hashtag.findMany({
            where: {
                name: { contains: tagQ, mode: 'insensitive' },
                communityPosts: { some: { post: { status: 'ACTIVE' } } },
            },
            take: 10,
            select: {
                id: true,
                name: true,
                _count: {
                    select: {
                        communityPosts: { where: { post: { status: 'ACTIVE' } } },
                    },
                },
            },
        });
        out.hashtags = tags
            .map((t) => ({ id: t.id, name: t.name, postsCount: t._count.communityPosts }))
            .sort((a, b) => b.postsCount - a.postsCount);
    }

    return out;
}

export async function getPost(viewerId: string, postId: string): Promise<CommunityPostDto> {
    const row = await prisma.communityPost.findFirst({
        where: { id: postId, status: 'ACTIVE', user: { isDeleted: false } },
        select: postSelect,
    });
    if (!row) throw new CommunityError(404, 'POST_NOT_FOUND', 'Post not found');
    const blocked = await blockedPairIds(viewerId);
    if (blocked.has(row.userId)) throw new CommunityError(404, 'POST_NOT_FOUND', 'Post not found');
    const [liked, following, pollVotes] = await Promise.all([
        likedPostIds(viewerId, [row.id]),
        followingAuthorIds(viewerId, [row.userId]),
        myPollVotes(viewerId, [row.id]),
    ]);
    const [post] = await stampPostAuthors([toPostDto(row, viewerId, liked, following, pollVotes)]);
    return post;
}

// ─── Media ────────────────────────────────────────────────────────────────

/** Long-edge cap for community photos — keeps R2 usage light for multi-image posts. */
const MEDIA_MAX_EDGE = 1200;
const MEDIA_WEBP_QUALITY = 72;

export interface CommunityMediaDto {
    id: string;
    url: string;
    width: number;
    height: number;
    placeholder: string | null;
}

export async function uploadMedia(actor: CommunityActor, file: { buffer: Buffer; originalname: string }): Promise<CommunityMediaDto> {
    assertCanWrite(actor);
    await claimRate('media', actor.id);

    let output: { data: Buffer; info: sharp.OutputInfo };
    let placeholder: string | null = null;
    try {
        const pipeline = sharp(file.buffer, { failOn: 'error' }).rotate();
        output = await pipeline
            .clone()
            .resize(MEDIA_MAX_EDGE, MEDIA_MAX_EDGE, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: MEDIA_WEBP_QUALITY, effort: 4 })
            .toBuffer({ resolveWithObject: true });
        const tiny = await sharp(output.data).resize(16, 16, { fit: 'inside' }).webp({ quality: 28 }).toBuffer();
        placeholder = `data:image/webp;base64,${tiny.toString('base64')}`;
    } catch (err: any) {
        throw new CommunityError(400, 'INVALID_IMAGE', 'Image is corrupted or unsupported', { detail: err?.message });
    }

    await assertImageBufferSafe(actor.id, output.data);

    const baseName = (file.originalname || 'image').replace(/\.[^.]+$/, '').slice(0, 40) || 'image';
    const result = await r2MediaStorage.uploadPublic('community', actor.id, output.data, `${baseName}.webp`, 'image/webp');
    if (!result.success || !result.url || !result.key) {
        throw new CommunityError(502, 'STORAGE_UPLOAD_FAILED', result.error || 'Upload failed');
    }

    const media = await prisma.communityMedia.create({
        data: {
            userId: actor.id,
            url: result.url,
            storagePath: result.key,
            width: output.info.width,
            height: output.info.height,
            placeholder,
            sizeBytes: output.data.length,
        },
        select: { id: true, url: true, width: true, height: true, placeholder: true },
    });
    return media;
}

/** Deletes images that were uploaded but never attached to a post. */
export async function sweepOrphanMedia(): Promise<number> {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const stale = await prisma.communityMedia.findMany({
        where: { attachedAt: null, createdAt: { lt: cutoff } },
        select: { id: true, storagePath: true },
        take: 200,
    });
    for (const m of stale) {
        await r2MediaStorage.deleteObject(m.storagePath).catch(() => false);
    }
    if (stale.length) {
        await prisma.communityMedia.deleteMany({ where: { id: { in: stale.map((m) => m.id) } } });
    }
    return stale.length;
}

let janitor: NodeJS.Timeout | null = null;

export function startCommunityJanitor(): void {
    if (janitor) return;
    janitor = setInterval(() => {
        sweepOrphanMedia().catch((err) => logger.warn('[community] orphan sweep failed:', err?.message));
    }, 60 * 60 * 1000);
    janitor.unref?.();
}

// ─── Hashtags / mentions ──────────────────────────────────────────────────

async function resolveMentionedUsers(text: string, excludeUserId: string): Promise<{ id: string; username: string }[]> {
    const names = extractMentions(text);
    if (!names.length) return [];
    const users = await prisma.user.findMany({
        where: { OR: names.map((n) => ({ username: { equals: n, mode: 'insensitive' as const } })) },
        select: { id: true, username: true },
        take: names.length,
    });
    return users.filter((u) => u.id !== excludeUserId);
}

async function upsertHashtagIds(tx: Prisma.TransactionClient, tags: string[]): Promise<string[]> {
    if (!tags.length) return [];
    await tx.hashtag.createMany({ data: tags.map((name) => ({ name })), skipDuplicates: true });
    const rows = await tx.hashtag.findMany({ where: { name: { in: tags } }, select: { id: true } });
    return rows.map((r) => r.id);
}

export async function searchMentionUsers(viewerId: string, qRaw: string): Promise<CommunityAuthorDto[]> {
    const q = qRaw.replace(/^@/, '').trim();
    if (!q) return [];
    const blocked = await blockedPairIds(viewerId);
    const users = await prisma.user.findMany({
        where: {
            isBanned: false,
            OR: [
                { username: { startsWith: q, mode: 'insensitive' } },
                { displayName: { contains: q, mode: 'insensitive' } },
            ],
        },
        select: authorSelect,
        orderBy: [{ isVerified: 'desc' }, { username: 'asc' }],
        take: 12,
    });
    return users
        .filter((u) => u.id !== viewerId && !blocked.has(u.id))
        .slice(0, 8)
        .map((u) => ({ ...u, isFollowing: false }));
}

// ─── Notifications ────────────────────────────────────────────────────────

type CommunityNotifType = 'LIKE' | 'COMMENT' | 'REPLY' | 'COMMENT_LIKE' | 'SHARE' | 'MENTION';

interface CommunityNotifyInput {
    recipientId: string;
    actor: CommunityActor;
    type: CommunityNotifType;
    target: string;
    titleKey: PushTemplateKey;
    bodyKey: PushTemplateKey;
    postId: string;
    commentId?: string;
    snippet?: string;
}

function snippetOf(text: string, max = 80): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

async function notifyCommunity(input: CommunityNotifyInput): Promise<void> {
    if (input.recipientId === input.actor.id) return;
    try {
        const blocked = await blockedPairIds(input.recipientId);
        if (blocked.has(input.actor.id)) return;
        await notifyUser({
            userId: input.recipientId,
            type: input.type,
            titleKey: input.titleKey,
            bodyKey: input.bodyKey,
            vars: {
                user: input.actor.displayName || input.actor.username,
                content: input.snippet ?? '',
            },
            data: {
                kind: 'community',
                screen: '/community/post/[id]',
                postId: input.postId,
                ...(input.commentId ? { commentId: input.commentId } : {}),
                entityId: input.postId,
                actorId: input.actor.id,
            },
            idempotencyKey: `community:${input.type}:${input.target}:${input.actor.id}`,
            actor: {
                id: input.actor.id,
                username: input.actor.username,
                displayName: input.actor.displayName,
                avatar: input.actor.avatar,
            },
        });
    } catch (err: any) {
        logger.warn('[community] notify failed', { type: input.type, err: err?.message });
    }
}

const OFFICIAL_BROADCAST_PAGE = 500;

/**
 * Fan-out push + inbox to every user when the app's official community
 * account publishes a post or poll. Never throws — publish must succeed.
 */
async function broadcastOfficialCommunityPost(input: {
    actor: CommunityActor;
    postId: string;
    kind: CommunityPostKindDto;
    content: string;
    pollOptionA?: string;
    pollOptionB?: string;
}): Promise<void> {
    const isPoll = input.kind === 'TEAM_POLL';
    const authorName = input.actor.displayName || input.actor.username || '90Plus';
    const snippet = snippetOf(input.content);
    const titleKey: PushTemplateKey = isPoll
        ? 'communityOfficialPollTitle'
        : 'communityOfficialPostTitle';
    const bodyKey: PushTemplateKey = isPoll
        ? 'communityOfficialPollBody'
        : snippet
          ? 'communityOfficialPostBody'
          : 'communityOfficialPostBodyFallback';

    let cursor: string | undefined;
    let delivered = 0;
    let suppressed = 0;
    let failed = 0;
    let scanned = 0;

    for (;;) {
        const page = await prisma.user.findMany({
            where: { id: { not: input.actor.id } },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: OFFICIAL_BROADCAST_PAGE,
            ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        });
        if (!page.length) break;
        scanned += page.length;
        cursor = page[page.length - 1]?.id;

        const result = await notifyUsers(
            page.map((u) => ({
                userId: u.id,
                type: NotificationType.GENERAL,
                titleKey,
                bodyKey,
                vars: {
                    user: authorName,
                    content: snippet,
                    a: input.pollOptionA ?? '',
                    b: input.pollOptionB ?? '',
                },
                data: {
                    kind: 'community',
                    screen: '/community/post/[id]',
                    postId: input.postId,
                    entityId: input.postId,
                    actorId: input.actor.id,
                    official: true,
                },
                idempotencyKey: `community:official:${input.postId}:${u.id}`,
                bypassPreferences: true,
                actor: {
                    id: input.actor.id,
                    username: input.actor.username,
                    displayName: input.actor.displayName,
                    avatar: input.actor.avatar,
                },
            })),
            { concurrency: 20 },
        );
        delivered += result.delivered;
        suppressed += result.suppressed;
        failed += result.failed;
    }

    logger.info('[community] official broadcast complete', {
        postId: input.postId,
        kind: input.kind,
        scanned,
        delivered,
        suppressed,
        failed,
    });
}

const MENTION_ALL_PAGE = 500;

/**
 * `@all` in a comment notifies every other account so the event shows up
 * in their inbox. Runs in the background; a failure must not undo the comment.
 */
async function broadcastMentionAll(input: {
    actor: CommunityActor;
    postId: string;
    commentId: string;
    snippet: string;
    skip: Set<string>;
}): Promise<void> {
    let cursor: string | undefined;
    let delivered = 0;
    const authorName = input.actor.displayName || input.actor.username || '90Plus';

    for (;;) {
        const page = await prisma.user.findMany({
            where: { isBanned: false, id: { notIn: [...input.skip] } },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: MENTION_ALL_PAGE,
            ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        });
        if (!page.length) break;
        cursor = page[page.length - 1]?.id;
        const result = await notifyUsers(
            page.map((u) => ({
                userId: u.id,
                type: NotificationType.MENTION,
                titleKey: 'communityMentionAllTitle' as const,
                bodyKey: 'communityMentionAllBody' as const,
                vars: { user: authorName, content: input.snippet },
                data: {
                    kind: 'community',
                    screen: '/community/post/[id]',
                    postId: input.postId,
                    commentId: input.commentId,
                    entityId: input.postId,
                    actorId: input.actor.id,
                    mentionAll: true,
                },
                idempotencyKey: `community:all:${input.commentId}:${u.id}`,
                actor: {
                    id: input.actor.id,
                    username: input.actor.username,
                    displayName: input.actor.displayName,
                    avatar: input.actor.avatar,
                },
            })),
            { concurrency: 20 },
        );
        delivered += result.delivered;
        if (page.length < MENTION_ALL_PAGE) break;
    }
    logger.info('[community] @all broadcast complete', { commentId: input.commentId, delivered });
}

function fireAndForget(task: () => Promise<unknown>): void {
    setImmediate(() => {
        task().catch((err) => logger.warn('[community] background task failed:', err?.message));
    });
}

// ─── Posts ────────────────────────────────────────────────────────────────

const CLIENT_ID_TTL_SEC = 10 * 60;

async function rememberedClientPost(userId: string, clientId: string | undefined): Promise<string | null> {
    if (!clientId || !isRedisConnected()) return null;
    try {
        return (await getRedisClient()?.get(`community:client:${userId}:${clientId}`)) ?? null;
    } catch {
        return null;
    }
}

async function rememberClientPost(userId: string, clientId: string | undefined, id: string): Promise<void> {
    if (!clientId || !isRedisConnected()) return;
    try {
        await getRedisClient()?.set(`community:client:${userId}:${clientId}`, id, 'EX', CLIENT_ID_TTL_SEC);
    } catch {
        /* best effort */
    }
}

function cleanClientId(raw: unknown): string | undefined {
    return typeof raw === 'string' && /^[\w-]{6,64}$/.test(raw) ? raw : undefined;
}

function parsePostKind(raw: unknown): 'TEXT' | 'TEAM_POLL' {
    return raw === 'TEAM_POLL' ? 'TEAM_POLL' : 'TEXT';
}

function cleanPollOption(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw.replace(/\s+/g, ' ').trim().slice(0, POLL_OPTION_MAX_LENGTH);
}

function parsePollOptions(input: { pollOptions?: unknown; pollOptionA?: unknown; pollOptionB?: unknown }): string[] {
    const fromList = Array.isArray(input.pollOptions) ? input.pollOptions.map(cleanPollOption).filter(Boolean) : [];
    const options = fromList.length
        ? fromList
        : [cleanPollOption(input.pollOptionA), cleanPollOption(input.pollOptionB)].filter(Boolean);
    if (options.length < POLL_MIN_OPTIONS) {
        throw new CommunityError(400, 'POLL_OPTIONS_REQUIRED', 'Add at least two options');
    }
    if (options.length > POLL_MAX_OPTIONS) {
        throw new CommunityError(400, 'POLL_OPTIONS_LIMIT', `Polls allow up to ${POLL_MAX_OPTIONS} options`);
    }
    const seen = new Set<string>();
    for (const option of options) {
        const key = option.toLowerCase();
        if (seen.has(key)) throw new CommunityError(400, 'POLL_OPTIONS_SAME', 'Options must be different');
        seen.add(key);
    }
    return options;
}

function parseVoteIndex(choiceRaw: unknown, optionIndexRaw: unknown, optionCount: number): number {
    const numeric = typeof optionIndexRaw === 'number' ? optionIndexRaw : Number(optionIndexRaw);
    if (Number.isInteger(numeric) && numeric >= 0 && numeric < optionCount) return numeric;
    if (choiceRaw === 'A' && optionCount > 0) return 0;
    if (choiceRaw === 'B' && optionCount > 1) return 1;
    throw new CommunityError(400, 'INVALID_VOTE', 'Pick one of the options');
}

export async function createPost(
    actor: CommunityActor,
    input: {
        content?: unknown;
        mediaId?: unknown;
        mediaIds?: unknown;
        clientId?: unknown;
        kind?: unknown;
        pollOptionA?: unknown;
        pollOptionB?: unknown;
        pollOptions?: unknown;
    },
): Promise<CommunityPostDto> {
    assertCanWrite(actor);
    const clientId = cleanClientId(input.clientId);
    const existingId = await rememberedClientPost(actor.id, clientId);
    if (existingId) return getPost(actor.id, existingId);

    const kind = parsePostKind(input.kind);
    const content = normalizeCommunityText(input.content);
    const mediaIds = parseMediaIds(input);
    const pollOptions = kind === 'TEAM_POLL' ? parsePollOptions(input) : [];
    const pollOptionA = pollOptions[0] ?? '';
    const pollOptionB = pollOptions[1] ?? '';

    if (kind === 'TEAM_POLL') {
        if (mediaIds.length) throw new CommunityError(400, 'POLL_NO_MEDIA', 'Poll posts cannot include a photo');
        if (content.length > POST_MAX_LENGTH) {
            throw new CommunityError(400, 'POST_TOO_LONG', `Posts are limited to ${POST_MAX_LENGTH} characters`, {
                max: POST_MAX_LENGTH,
            });
        }
        if (content) await moderateOrThrow(actor.id, 'post', content);
        for (const option of pollOptions) await moderateOrThrow(actor.id, 'post', option);
    } else {
        if (!content && mediaIds.length === 0) throw new CommunityError(400, 'EMPTY_POST', 'Write something or add a photo');
        if (content.length > POST_MAX_LENGTH) {
            throw new CommunityError(400, 'POST_TOO_LONG', `Posts are limited to ${POST_MAX_LENGTH} characters`, {
                max: POST_MAX_LENGTH,
            });
        }
        if (content) await moderateOrThrow(actor.id, 'post', content);
    }

    const mediaRows =
        kind === 'TEXT' && mediaIds.length
            ? await prisma.communityMedia.findMany({
                  where: { id: { in: mediaIds }, userId: actor.id, attachedAt: null },
                  select: { id: true, url: true, storagePath: true, width: true, height: true, placeholder: true },
              })
            : [];
    const mediaById = new Map(mediaRows.map((row) => [row.id, row]));
    const orderedMedia = mediaIds.map((id) => mediaById.get(id)).filter(Boolean) as Array<{
        id: string;
        url: string;
        storagePath: string;
        width: number;
        height: number;
        placeholder: string | null;
    }>;
    if (kind === 'TEXT' && mediaIds.length && orderedMedia.length !== mediaIds.length) {
        throw new CommunityError(400, 'MEDIA_NOT_FOUND', 'Image expired, please upload it again');
    }
    for (const media of orderedMedia) await assertRemoteImageSafe(actor.id, media.url);

    const storedImages: StoredPostImage[] = orderedMedia.map((media) => ({
        url: media.url,
        storagePath: media.storagePath,
        width: media.width,
        height: media.height,
        placeholder: media.placeholder,
    }));
    const primary = storedImages[0] ?? null;

    await claimRate('post', actor.id);

    const tags = extractHashtags(content);
    const mentioned = await resolveMentionedUsers(content, actor.id);

    const post = await prisma.$transaction(async (tx) => {
        const created = await tx.communityPost.create({
            data: {
                userId: actor.id,
                content,
                kind,
                pollOptionA: kind === 'TEAM_POLL' ? pollOptionA : null,
                pollOptionB: kind === 'TEAM_POLL' ? pollOptionB : null,
                pollOptions: kind === 'TEAM_POLL' ? pollOptions : undefined,
                pollVoteCounts: kind === 'TEAM_POLL' ? pollOptions.map(() => 0) : undefined,
                imageUrl: primary?.url ?? null,
                imageStoragePath: primary?.storagePath ?? null,
                imageWidth: primary?.width ?? null,
                imageHeight: primary?.height ?? null,
                imagePlaceholder: primary?.placeholder ?? null,
                images: storedImages.length ? storedImages : undefined,
            },
            select: postSelect,
        });
        if (orderedMedia.length) {
            await tx.communityMedia.updateMany({
                where: { id: { in: orderedMedia.map((row) => row.id) } },
                data: { attachedAt: new Date() },
            });
        }
        const hashtagIds = await upsertHashtagIds(tx, tags);
        if (hashtagIds.length) {
            await tx.communityPostHashtag.createMany({
                data: hashtagIds.map((hashtagId) => ({ postId: created.id, hashtagId })),
                skipDuplicates: true,
            });
        }
        if (mentioned.length) {
            await tx.communityMention.createMany({
                data: mentioned.map((u) => ({ postId: created.id, mentionedUserId: u.id })),
            });
        }
        return created;
    });

    await rememberClientPost(actor.id, clientId, post.id);
    void invalidateFeedCache();
    void enqueueCommunityAiModeration({
        kind: 'post',
        id: post.id,
        userId: actor.id,
        text: kind === 'TEAM_POLL' ? [content, ...pollOptions].filter(Boolean).join('\n') : content,
        imageUrl: post.imageUrl,
    });

    fireAndForget(async () => {
        if (isOfficialCommunityAccount(actor)) {
            // Official app account: one announcement push to every user.
            // Skip per-mention fan-out so recipients are not double-notified.
            await broadcastOfficialCommunityPost({
                actor,
                postId: post.id,
                kind,
                content,
                pollOptionA: kind === 'TEAM_POLL' ? pollOptionA : undefined,
                pollOptionB: kind === 'TEAM_POLL' ? pollOptionB : undefined,
            });
            return;
        }
        await Promise.all(
            mentioned.map((u) =>
                notifyCommunity({
                    recipientId: u.id,
                    actor,
                    type: 'MENTION',
                    target: post.id,
                    titleKey: 'communityMentionTitle',
                    bodyKey: 'communityMentionPostBody',
                    postId: post.id,
                }),
            ),
        );
    });

    return getPost(actor.id, post.id);
}

/** Cast or switch a single vote on a TEAM_POLL post. */
export async function votePoll(
    actor: CommunityActor,
    postId: string,
    choiceRaw: unknown,
    optionIndexRaw?: unknown,
): Promise<CommunityTeamPollDto> {
    const post = await prisma.communityPost.findFirst({
        where: { id: postId, status: 'ACTIVE', kind: 'TEAM_POLL' },
        select: {
            id: true,
            pollOptionA: true,
            pollOptionB: true,
            pollOptions: true,
            pollVotesA: true,
            pollVotesB: true,
            pollVoteCounts: true,
        },
    });
    const labels = post ? pollLabels(post) : [];
    if (!post || labels.length < POLL_MIN_OPTIONS) throw new CommunityError(404, 'POST_NOT_FOUND', 'Poll not found');

    const index = parseVoteIndex(choiceRaw, optionIndexRaw, labels.length);
    const blocked = await blockedPairIds(actor.id);
    const owner = await prisma.communityPost.findUnique({ where: { id: postId }, select: { userId: true } });
    if (owner && blocked.has(owner.userId)) throw new CommunityError(404, 'POST_NOT_FOUND', 'Poll not found');

    const current = await prisma.$transaction(async (tx) => {
        const existing = await tx.communityPostPollVote.findUnique({
            where: { userId_postId: { userId: actor.id, postId } },
            select: { choice: true, optionIndex: true },
        });
        const previous = existing
            ? indexFromVote({
                  optionIndex: existing.optionIndex,
                  choice: existing.choice === 'A' || existing.choice === 'B' ? existing.choice : null,
              })
            : null;
        if (previous !== index) {
            const choice = choiceForIndex(index);
            if (!existing) {
                await tx.communityPostPollVote.create({
                    data: { userId: actor.id, postId, choice, optionIndex: index },
                });
            } else {
                await tx.communityPostPollVote.update({
                    where: { userId_postId: { userId: actor.id, postId } },
                    data: { choice, optionIndex: index },
                });
            }
            const grouped = await tx.communityPostPollVote.groupBy({
                by: ['optionIndex'],
                where: { postId },
                _count: { _all: true },
            });
            const counts = labels.map((_, option) => grouped.find((row) => row.optionIndex === option)?._count._all ?? 0);
            return tx.communityPost.update({
                where: { id: postId },
                data: {
                    pollVotesA: counts[0] ?? 0,
                    pollVotesB: counts[1] ?? 0,
                    pollVoteCounts: counts,
                    pollOptions: labels,
                },
                select: {
                    pollOptionA: true,
                    pollOptionB: true,
                    pollOptions: true,
                    pollVotesA: true,
                    pollVotesB: true,
                    pollVoteCounts: true,
                },
            });
        }
        return tx.communityPost.findUniqueOrThrow({
            where: { id: postId },
            select: {
                pollOptionA: true,
                pollOptionB: true,
                pollOptions: true,
                pollVotesA: true,
                pollVotesB: true,
                pollVoteCounts: true,
            },
        });
    });

    void invalidateFeedCache();
    const dto = toPollDto(current, index);
    if (!dto) throw new CommunityError(404, 'POST_NOT_FOUND', 'Poll not found');
    return dto;
}

/** Who voted for one option. Visible to every reader, including the publisher. */
export async function listPollVoters(
    viewerId: string,
    postId: string,
    optionRaw: unknown,
    cursorRaw: unknown,
): Promise<FeedPage<CommunityAuthorDto>> {
    await activePostOrThrow(postId);
    const optionIndex = typeof optionRaw === 'number' ? optionRaw : Number(optionRaw);
    if (!Number.isInteger(optionIndex) || optionIndex < 0) {
        throw new CommunityError(400, 'INVALID_VOTE', 'Pick one of the options');
    }
    const cursor = decodeCursor(cursorRaw);
    const blocked = await blockedPairIds(viewerId);
    const blockedIds = [...blocked];
    const rows = await prisma.communityPostPollVote.findMany({
        where: {
            postId,
            ...(blockedIds.length ? { userId: { notIn: blockedIds } } : {}),
            AND: [
                {
                    OR: [
                        { optionIndex },
                        ...(optionIndex === 0 ? [{ optionIndex: null, choice: 'A' as const }] : []),
                        ...(optionIndex === 1 ? [{ optionIndex: null, choice: 'B' as const }] : []),
                    ],
                },
                ...(cursor
                    ? [{
                          OR: [
                              { createdAt: { lt: cursor.createdAt } },
                              { createdAt: cursor.createdAt, id: { lt: cursor.id } },
                          ],
                      }]
                    : []),
            ],
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: LIKERS_PAGE_SIZE + 1,
        select: { id: true, createdAt: true, user: { select: authorSelect } },
    });
    const hasMore = rows.length > LIKERS_PAGE_SIZE;
    const page = hasMore ? rows.slice(0, LIKERS_PAGE_SIZE) : rows;
    const last = page[page.length - 1];
    return {
        items: page.map((row) => ({ ...row.user, isFollowing: false })),
        nextCursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
    };
}

export async function deletePost(actor: CommunityActor, postId: string): Promise<void> {
    const post = await prisma.communityPost.findUnique({
        where: { id: postId },
        select: { userId: true, status: true, imageStoragePath: true, images: true },
    });
    if (!post || post.status === 'DELETED') throw new CommunityError(404, 'POST_NOT_FOUND', 'Post not found');
    if (post.userId !== actor.id) throw new CommunityError(403, 'FORBIDDEN', 'You can only delete your own posts');
    const uniqueKeys = [
        ...new Set(
            [
                ...asStoredImages(post.images).map((img) => img.storagePath),
                post.imageStoragePath ?? '',
            ].filter(Boolean),
        ),
    ];
    await prisma.$transaction(async (tx) => {
        await tx.communityPost.update({
            where: { id: postId },
            data: {
                status: 'DELETED',
                imageUrl: null,
                imageStoragePath: null,
                imageWidth: null,
                imageHeight: null,
                imagePlaceholder: null,
                images: Prisma.DbNull,
            },
        });
        if (uniqueKeys.length) {
            await tx.communityMedia.deleteMany({ where: { userId: actor.id, storagePath: { in: uniqueKeys } } });
        }
    });
    void invalidateFeedCache();
    for (const key of uniqueKeys) {
        fireAndForget(() => r2MediaStorage.deleteObject(key));
    }
}

/** Owner-only edit: change text and/or replace photos (max 3). */
export async function updatePost(
    actor: CommunityActor,
    postId: string,
    input: { content?: unknown; mediaId?: unknown; mediaIds?: unknown; removeImage?: unknown },
): Promise<CommunityPostDto> {
    assertCanWrite(actor);
    const existing = await prisma.communityPost.findUnique({
        where: { id: postId },
        select: {
            id: true,
            userId: true,
            status: true,
            kind: true,
            content: true,
            pollOptionA: true,
            pollOptionB: true,
            imageUrl: true,
            imageStoragePath: true,
            imageWidth: true,
            imageHeight: true,
            imagePlaceholder: true,
            images: true,
        },
    });
    if (!existing || existing.status === 'DELETED') throw new CommunityError(404, 'POST_NOT_FOUND', 'Post not found');
    if (existing.userId !== actor.id) throw new CommunityError(403, 'FORBIDDEN', 'You can only edit your own posts');

    const isPoll = existing.kind === 'TEAM_POLL';
    const hasContent = Object.prototype.hasOwnProperty.call(input, 'content');
    const content = hasContent ? normalizeCommunityText(input.content) : existing.content;
    const mediaIds = parseMediaIds(input);
    const removeImage = input.removeImage === true || input.removeImage === 'true';
    if (isPoll && mediaIds.length) throw new CommunityError(400, 'POLL_NO_MEDIA', 'Poll posts cannot include a photo');

    if (hasContent) {
        if (content.length > POST_MAX_LENGTH) {
            throw new CommunityError(400, 'POST_TOO_LONG', `Posts are limited to ${POST_MAX_LENGTH} characters`, {
                max: POST_MAX_LENGTH,
            });
        }
        if (content) await moderateOrThrow(actor.id, 'post', content);
    }

    const mediaRows =
        !isPoll && mediaIds.length
            ? await prisma.communityMedia.findMany({
                  where: { id: { in: mediaIds }, userId: actor.id, attachedAt: null },
                  select: { id: true, url: true, storagePath: true, width: true, height: true, placeholder: true },
              })
            : [];
    const mediaById = new Map(mediaRows.map((row) => [row.id, row]));
    const orderedMedia = mediaIds.map((id) => mediaById.get(id)).filter(Boolean) as Array<{
        id: string;
        url: string;
        storagePath: string;
        width: number;
        height: number;
        placeholder: string | null;
    }>;
    if (mediaIds.length && orderedMedia.length !== mediaIds.length) {
        throw new CommunityError(400, 'MEDIA_NOT_FOUND', 'Image expired, please upload it again');
    }
    for (const media of orderedMedia) await assertRemoteImageSafe(actor.id, media.url);

    const storedImages: StoredPostImage[] = orderedMedia.map((media) => ({
        url: media.url,
        storagePath: media.storagePath,
        width: media.width,
        height: media.height,
        placeholder: media.placeholder,
    }));
    const primary = storedImages[0] ?? null;
    const clearImage = !isPoll && removeImage && storedImages.length === 0;
    const existingImages = postImagesFromRow(existing);
    if (!isPoll && !content && storedImages.length === 0 && (clearImage || existingImages.length === 0)) {
        throw new CommunityError(400, 'EMPTY_POST', 'Write something or add a photo');
    }
    if (isPoll && !existing.pollOptionA) {
        throw new CommunityError(400, 'POLL_OPTIONS_REQUIRED', 'Enter both team names');
    }

    const oldKeys = storedImages.length || clearImage
        ? existingImages.map((img) => img.storagePath).filter(Boolean)
        : [];
    const tags = extractHashtags(content);
    const mentioned = await resolveMentionedUsers(content, actor.id);

    const post = await prisma.$transaction(async (tx) => {
        const updated = await tx.communityPost.update({
            where: { id: postId },
            data: {
                content,
                ...(storedImages.length
                    ? {
                          imageUrl: primary!.url,
                          imageStoragePath: primary!.storagePath,
                          imageWidth: primary!.width,
                          imageHeight: primary!.height,
                          imagePlaceholder: primary!.placeholder,
                          images: storedImages,
                      }
                    : clearImage
                      ? {
                            imageUrl: null,
                            imageStoragePath: null,
                            imageWidth: null,
                            imageHeight: null,
                            imagePlaceholder: null,
                            images: Prisma.DbNull,
                        }
                      : {}),
            },
            select: postSelect,
        });
        if (orderedMedia.length) {
            await tx.communityMedia.updateMany({
                where: { id: { in: orderedMedia.map((row) => row.id) } },
                data: { attachedAt: new Date() },
            });
        }
        if (hasContent) {
            await tx.communityPostHashtag.deleteMany({ where: { postId } });
            await tx.communityMention.deleteMany({ where: { postId } });
            const hashtagIds = await upsertHashtagIds(tx, tags);
            if (hashtagIds.length) {
                await tx.communityPostHashtag.createMany({
                    data: hashtagIds.map((hashtagId) => ({ postId, hashtagId })),
                    skipDuplicates: true,
                });
            }
            if (mentioned.length) {
                await tx.communityMention.createMany({
                    data: mentioned.map((u) => ({ postId, mentionedUserId: u.id })),
                });
            }
        }
        return updated;
    });

    void invalidateFeedCache();
    const keep = new Set(storedImages.map((img) => img.storagePath).filter(Boolean));
    for (const key of oldKeys) {
        if (key && !keep.has(key)) fireAndForget(() => r2MediaStorage.deleteObject(key));
    }
    if (hasContent || storedImages.length) {
        void enqueueCommunityAiModeration({
            kind: 'post',
            id: post.id,
            userId: actor.id,
            text: post.content,
            imageUrl: post.imageUrl,
        });
    }
    return getPost(actor.id, post.id);
}

async function hidePost(postId: string): Promise<boolean> {
    const res = await prisma.communityPost.updateMany({
        where: { id: postId, status: 'ACTIVE' },
        data: { status: 'HIDDEN' },
    });
    if (res.count) await invalidateFeedCache();
    return res.count > 0;
}

async function activePostOrThrow(postId: string): Promise<{ id: string; userId: string; content: string }> {
    const post = await prisma.communityPost.findFirst({
        where: { id: postId, status: 'ACTIVE' },
        select: { id: true, userId: true, content: true },
    });
    if (!post) throw new CommunityError(404, 'POST_NOT_FOUND', 'Post not found');
    return post;
}

function isUniqueViolation(err: unknown): boolean {
    return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

export async function likePost(actor: CommunityActor, postId: string): Promise<{ likesCount: number; liked: true }> {
    const post = await activePostOrThrow(postId);
    let created = false;
    try {
        await prisma.$transaction([
            prisma.communityPostLike.create({ data: { userId: actor.id, postId } }),
            prisma.communityPost.update({ where: { id: postId }, data: { likesCount: { increment: 1 } } }),
        ]);
        created = true;
    } catch (err) {
        if (!isUniqueViolation(err)) throw err;
    }
    const { likesCount } = await prisma.communityPost.findUniqueOrThrow({ where: { id: postId }, select: { likesCount: true } });
    if (created) {
        fireAndForget(() =>
            notifyCommunity({
                recipientId: post.userId,
                actor,
                type: 'LIKE',
                target: postId,
                titleKey: 'communityLikeTitle',
                bodyKey: 'communityLikeBody',
                postId,
            }),
        );
    }
    return { likesCount, liked: true };
}

export async function unlikePost(actor: CommunityActor, postId: string): Promise<{ likesCount: number; liked: false }> {
    const removed = await prisma.communityPostLike.deleteMany({ where: { userId: actor.id, postId } });
    if (removed.count) {
        await prisma.communityPost.updateMany({
            where: { id: postId, likesCount: { gt: 0 } },
            data: { likesCount: { decrement: 1 } },
        });
    }
    const row = await prisma.communityPost.findUnique({ where: { id: postId }, select: { likesCount: true } });
    return { likesCount: row?.likesCount ?? 0, liked: false };
}

const LIKERS_PAGE_SIZE = 30;

/** People who liked a post, newest first. Blocked accounts are omitted. */
export async function listPostLikes(
    viewerId: string,
    postId: string,
    cursorRaw: unknown,
): Promise<FeedPage<CommunityAuthorDto>> {
    await activePostOrThrow(postId);
    const cursor = decodeCursor(cursorRaw);
    const blocked = await blockedPairIds(viewerId);
    const blockedIds = [...blocked];
    const rows = await prisma.communityPostLike.findMany({
        where: {
            postId,
            ...(blockedIds.length ? { userId: { notIn: blockedIds } } : {}),
            ...(cursor
                ? {
                      OR: [
                          { createdAt: { lt: cursor.createdAt } },
                          { createdAt: cursor.createdAt, id: { lt: cursor.id } },
                      ],
                  }
                : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: LIKERS_PAGE_SIZE + 1,
        select: { id: true, createdAt: true, user: { select: authorSelect } },
    });
    const hasMore = rows.length > LIKERS_PAGE_SIZE;
    const page = hasMore ? rows.slice(0, LIKERS_PAGE_SIZE) : rows;
    const last = page[page.length - 1];
    return {
        items: page.map((row) => ({ ...row.user, isFollowing: false })),
        nextCursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
    };
}

const SHARE_DEDUPE_MS = 10 * 60 * 1000;

export async function sharePost(actor: CommunityActor, postId: string, platformRaw: unknown): Promise<{ sharesCount: number }> {
    const post = await activePostOrThrow(postId);
    const platform = typeof platformRaw === 'string' ? platformRaw.slice(0, 30) : null;
    const recent = await prisma.communityShare.findFirst({
        where: { userId: actor.id, postId, createdAt: { gte: new Date(Date.now() - SHARE_DEDUPE_MS) } },
        select: { id: true },
    });
    if (!recent) {
        await prisma.$transaction([
            prisma.communityShare.create({ data: { userId: actor.id, postId, platform } }),
            prisma.communityPost.update({ where: { id: postId }, data: { sharesCount: { increment: 1 } } }),
        ]);
        fireAndForget(() =>
            notifyCommunity({
                recipientId: post.userId,
                actor,
                type: 'SHARE',
                target: postId,
                titleKey: 'communityShareTitle',
                bodyKey: 'communityShareBody',
                postId,
            }),
        );
    }
    const row = await prisma.communityPost.findUniqueOrThrow({ where: { id: postId }, select: { sharesCount: true } });
    return { sharesCount: row.sharesCount };
}

// ─── Comments ─────────────────────────────────────────────────────────────

export const COMMENTS_PAGE_SIZE = 20;
const REPLIES_PREVIEW = 2;

function commentCursorWhere(cursorRaw: unknown, direction: 'asc' | 'desc'): Prisma.CommunityCommentWhereInput {
    const cursor = decodeCursor(cursorRaw);
    if (!cursor) return {};
    const op = direction === 'desc' ? 'lt' : 'gt';
    return {
        OR: [
            { createdAt: { [op]: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { [op]: cursor.id } },
        ],
    };
}

export async function getComments(viewerId: string, postId: string, cursor: unknown): Promise<FeedPage<CommunityCommentDto>> {
    await activePostOrThrow(postId);
    const blocked = await blockedPairIds(viewerId);
    const blockedIds = [...blocked];
    const rows = await prisma.communityComment.findMany({
        where: {
            postId,
            parentId: null,
            status: 'ACTIVE',
            ...(blockedIds.length ? { userId: { notIn: blockedIds } } : {}),
            ...commentCursorWhere(cursor, 'desc'),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: COMMENTS_PAGE_SIZE + 1,
        select: {
            ...commentSelect,
            replies: {
                where: { status: 'ACTIVE', ...(blockedIds.length ? { userId: { notIn: blockedIds } } : {}) },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take: REPLIES_PREVIEW,
                select: commentSelect,
            },
        },
    });
    const hasMore = rows.length > COMMENTS_PAGE_SIZE;
    const page = hasMore ? rows.slice(0, COMMENTS_PAGE_SIZE) : rows;
    const allIds = page.flatMap((c) => [c.id, ...c.replies.map((r) => r.id)]);
    const liked = await likedCommentIds(viewerId, allIds);
    const last = page[page.length - 1];
    return {
        items: await stampCommentAuthors(page.map(({ replies, ...c }) => ({
            ...toCommentDto(c, viewerId, liked),
            replies: replies.map((r) => toCommentDto(r, viewerId, liked)),
        }))),
        nextCursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
    };
}

export async function getReplies(viewerId: string, commentId: string, cursor: unknown): Promise<FeedPage<CommunityCommentDto>> {
    const blocked = await blockedPairIds(viewerId);
    const blockedIds = [...blocked];
    const rows = await prisma.communityComment.findMany({
        where: {
            parentId: commentId,
            status: 'ACTIVE',
            ...(blockedIds.length ? { userId: { notIn: blockedIds } } : {}),
            ...commentCursorWhere(cursor, 'asc'),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: COMMENTS_PAGE_SIZE + 1,
        select: commentSelect,
    });
    const hasMore = rows.length > COMMENTS_PAGE_SIZE;
    const page = hasMore ? rows.slice(0, COMMENTS_PAGE_SIZE) : rows;
    const liked = await likedCommentIds(viewerId, page.map((r) => r.id));
    const last = page[page.length - 1];
    return {
        items: await stampCommentAuthors(page.map((r) => toCommentDto(r, viewerId, liked))),
        nextCursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
    };
}

export async function createComment(
    actor: CommunityActor,
    postId: string,
    input: { content?: unknown; parentId?: unknown },
): Promise<CommunityCommentDto> {
    assertCanWrite(actor);
    const content = normalizeCommunityText(input.content);
    if (!content) throw new CommunityError(400, 'EMPTY_COMMENT', 'Comment cannot be empty');
    if (content.length > COMMENT_MAX_LENGTH) {
        throw new CommunityError(400, 'COMMENT_TOO_LONG', `Comments are limited to ${COMMENT_MAX_LENGTH} characters`, { max: COMMENT_MAX_LENGTH });
    }
    await moderateOrThrow(actor.id, 'comment', content);

    const post = await activePostOrThrow(postId);
    const blocked = await blockedPairIds(actor.id);
    if (blocked.has(post.userId)) throw new CommunityError(403, 'BLOCKED', 'You cannot comment on this post');

    let parent: { id: string; userId: string } | null = null;
    if (typeof input.parentId === 'string' && input.parentId) {
        const target = await prisma.communityComment.findFirst({
            where: { id: input.parentId, postId, status: 'ACTIVE' },
            select: { id: true, userId: true, parentId: true },
        });
        if (!target) throw new CommunityError(404, 'COMMENT_NOT_FOUND', 'The comment you replied to was removed');
        // Threads are one level deep: replying to a reply attaches to its root.
        const rootId = target.parentId ?? target.id;
        parent = { id: rootId, userId: target.userId };
    }

    const perPost = await prisma.communityComment.count({ where: { postId, userId: actor.id, status: { not: 'DELETED' } } });
    if (perPost >= MAX_COMMENTS_PER_USER_PER_POST) {
        throw new CommunityError(429, 'COMMENT_LIMIT_PER_POST', 'You reached the comment limit for this post', { retryAfterSec: 0 });
    }
    const everyone = mentionsEveryone(content);
    if (everyone) await claimRate('mentionAll', actor.id);
    await claimRate('comment', actor.id);

    const mentioned = await resolveMentionedUsers(content, actor.id);

    const comment = await prisma.$transaction(async (tx) => {
        const created = await tx.communityComment.create({
            data: { postId, userId: actor.id, parentId: parent?.id ?? null, content },
            select: commentSelect,
        });
        await tx.communityPost.update({ where: { id: postId }, data: { commentsCount: { increment: 1 } } });
        if (parent) {
            await tx.communityComment.update({ where: { id: parent.id }, data: { repliesCount: { increment: 1 } } });
        }
        if (mentioned.length) {
            await tx.communityMention.createMany({
                data: mentioned.map((u) => ({ commentId: created.id, postId, mentionedUserId: u.id })),
            });
        }
        return created;
    });

    void invalidateFeedCache();
    void enqueueCommunityAiModeration({ kind: 'comment', id: comment.id, userId: actor.id, text: content });

    fireAndForget(async () => {
        const snippet = snippetOf(content);
        const notified = new Set<string>([actor.id]);
        if (parent && !notified.has(parent.userId)) {
            notified.add(parent.userId);
            await notifyCommunity({
                recipientId: parent.userId,
                actor,
                type: 'REPLY',
                target: comment.id,
                titleKey: 'communityReplyTitle',
                bodyKey: 'communityReplyBody',
                postId,
                commentId: comment.id,
                snippet,
            });
        }
        if (!notified.has(post.userId)) {
            notified.add(post.userId);
            await notifyCommunity({
                recipientId: post.userId,
                actor,
                type: 'COMMENT',
                target: comment.id,
                titleKey: 'communityCommentTitle',
                bodyKey: 'communityCommentBody',
                postId,
                commentId: comment.id,
                snippet,
            });
        }
        await Promise.all(
            mentioned
                .filter((u) => !notified.has(u.id))
                .map((u) => {
                    notified.add(u.id);
                    return notifyCommunity({
                        recipientId: u.id,
                        actor,
                        type: 'MENTION',
                        target: comment.id,
                        titleKey: 'communityMentionTitle',
                        bodyKey: 'communityMentionCommentBody',
                        postId,
                        commentId: comment.id,
                    });
                }),
        );
        if (everyone) {
            await broadcastMentionAll({
                actor,
                postId,
                commentId: comment.id,
                snippet,
                skip: notified,
            });
        }
    });

    return { ...toCommentDto(comment, actor.id, new Set()), replies: [] };
}

export async function updateComment(
    actor: CommunityActor,
    commentId: string,
    input: { content?: unknown },
): Promise<CommunityCommentDto> {
    assertCanWrite(actor);
    const content = normalizeCommunityText(input.content);
    if (!content) throw new CommunityError(400, 'EMPTY_COMMENT', 'Comment cannot be empty');
    if (content.length > COMMENT_MAX_LENGTH) {
        throw new CommunityError(400, 'COMMENT_TOO_LONG', `Comments are limited to ${COMMENT_MAX_LENGTH} characters`, { max: COMMENT_MAX_LENGTH });
    }
    await moderateOrThrow(actor.id, 'comment', content);
    const existing = await prisma.communityComment.findUnique({
        where: { id: commentId },
        select: { id: true, userId: true, status: true, postId: true },
    });
    if (!existing || existing.status !== 'ACTIVE') throw new CommunityError(404, 'COMMENT_NOT_FOUND', 'Comment not found');
    if (existing.userId !== actor.id) throw new CommunityError(403, 'FORBIDDEN', 'You can only edit your own comments');
    const comment = await prisma.communityComment.update({
        where: { id: commentId },
        data: { content },
        select: commentSelect,
    });
    void enqueueCommunityAiModeration({ kind: 'comment', id: comment.id, userId: actor.id, text: content });
    void invalidateFeedCache();
    return { ...toCommentDto(comment, actor.id, new Set()), replies: [] };
}

/** Takes a comment out of circulation and keeps every counter in sync. */
async function removeComment(commentId: string, status: Exclude<CommunityContentStatus, 'ACTIVE'>): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
        const c = await tx.communityComment.findUnique({
            where: { id: commentId },
            select: { id: true, postId: true, parentId: true, status: true, repliesCount: true },
        });
        if (!c || c.status !== 'ACTIVE') return false;
        await tx.communityComment.update({ where: { id: commentId }, data: { status } });
        const removedFromPost = 1 + (c.parentId ? 0 : c.repliesCount);
        await tx.$executeRaw`UPDATE community_posts SET "commentsCount" = GREATEST("commentsCount" - ${removedFromPost}, 0) WHERE id = ${c.postId}`;
        if (c.parentId) {
            await tx.$executeRaw`UPDATE community_comments SET "repliesCount" = GREATEST("repliesCount" - 1, 0) WHERE id = ${c.parentId}`;
        }
        return true;
    });
}

export async function deleteComment(actor: CommunityActor, commentId: string): Promise<void> {
    const c = await prisma.communityComment.findUnique({
        where: { id: commentId },
        select: { userId: true, status: true, post: { select: { userId: true } } },
    });
    if (!c || c.status !== 'ACTIVE') throw new CommunityError(404, 'COMMENT_NOT_FOUND', 'Comment not found');
    if (c.userId !== actor.id && c.post.userId !== actor.id) {
        throw new CommunityError(403, 'FORBIDDEN', 'You cannot delete this comment');
    }
    await removeComment(commentId, 'DELETED');
    void invalidateFeedCache();
}

export async function likeComment(actor: CommunityActor, commentId: string): Promise<{ likesCount: number; liked: true }> {
    const c = await prisma.communityComment.findFirst({
        where: { id: commentId, status: 'ACTIVE' },
        select: { userId: true, postId: true },
    });
    if (!c) throw new CommunityError(404, 'COMMENT_NOT_FOUND', 'Comment not found');
    let created = false;
    try {
        await prisma.$transaction([
            prisma.communityCommentLike.create({ data: { userId: actor.id, commentId } }),
            prisma.communityComment.update({ where: { id: commentId }, data: { likesCount: { increment: 1 } } }),
        ]);
        created = true;
    } catch (err) {
        if (!isUniqueViolation(err)) throw err;
    }
    const { likesCount } = await prisma.communityComment.findUniqueOrThrow({ where: { id: commentId }, select: { likesCount: true } });
    if (created) {
        fireAndForget(() =>
            notifyCommunity({
                recipientId: c.userId,
                actor,
                type: 'COMMENT_LIKE',
                target: commentId,
                titleKey: 'communityCommentLikeTitle',
                bodyKey: 'communityCommentLikeBody',
                postId: c.postId,
                commentId,
            }),
        );
    }
    return { likesCount, liked: true };
}

export async function unlikeComment(actor: CommunityActor, commentId: string): Promise<{ likesCount: number; liked: false }> {
    const removed = await prisma.communityCommentLike.deleteMany({ where: { userId: actor.id, commentId } });
    if (removed.count) {
        await prisma.communityComment.updateMany({
            where: { id: commentId, likesCount: { gt: 0 } },
            data: { likesCount: { decrement: 1 } },
        });
    }
    const row = await prisma.communityComment.findUnique({ where: { id: commentId }, select: { likesCount: true } });
    return { likesCount: row?.likesCount ?? 0, liked: false };
}

// ─── Reports ──────────────────────────────────────────────────────────────

/** Unique reporters needed to auto-hide content pending review. */
export const AUTO_HIDE_REPORTS = 3;

const REPORT_TYPES = new Set<string>(Object.values(ReportType));

function parseReportType(raw: unknown): ReportType {
    const v = typeof raw === 'string' ? raw.toUpperCase() : '';
    return REPORT_TYPES.has(v) ? (v as ReportType) : 'INAPPROPRIATE';
}

export async function reportContent(
    actor: CommunityActor,
    kind: CommunityContentKind,
    id: string,
    input: { type?: unknown; reason?: unknown },
): Promise<{ reported: true; hidden: boolean }> {
    const reason = typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim().slice(0, 500) : 'Reported from Community';
    const type = parseReportType(input.type);

    const target =
        kind === 'post'
            ? await prisma.communityPost.findUnique({ where: { id }, select: { userId: true, status: true } })
            : await prisma.communityComment.findUnique({ where: { id }, select: { userId: true, status: true } });
    if (!target || target.status === 'DELETED') throw new CommunityError(404, 'NOT_FOUND', 'Content not found');
    if (target.userId === actor.id) throw new CommunityError(400, 'SELF_REPORT', 'You cannot report your own content');

    const where: Prisma.ReportWhereInput =
        kind === 'post'
            ? { reporterId: actor.id, reportedCommunityPostId: id }
            : { reporterId: actor.id, reportedCommunityCommentId: id };
    const existing = await prisma.report.findFirst({ where, select: { id: true } });
    if (existing) return { reported: true, hidden: target.status === 'HIDDEN' };

    await prisma.report.create({
        data: {
            reporterId: actor.id,
            reportedUserId: target.userId,
            type,
            reason,
            priority: type === 'HARASSMENT' || type === 'INAPPROPRIATE' ? 'HIGH' : 'MEDIUM',
            ...(kind === 'post' ? { reportedCommunityPostId: id } : { reportedCommunityCommentId: id }),
        },
    });
    void markCommunitySafetyFlag(target.userId, 'REPORTED');

    const reportsCount =
        kind === 'post'
            ? (await prisma.communityPost.update({ where: { id }, data: { reportsCount: { increment: 1 } }, select: { reportsCount: true } })).reportsCount
            : (await prisma.communityComment.update({ where: { id }, data: { reportsCount: { increment: 1 } }, select: { reportsCount: true } })).reportsCount;

    let hidden = target.status === 'HIDDEN';
    if (!hidden && reportsCount >= AUTO_HIDE_REPORTS) {
        hidden = kind === 'post' ? await hidePost(id) : await removeComment(id, 'HIDDEN');
        if (hidden) {
            await prisma.moderationLog
                .create({
                    data: {
                        userId: target.userId,
                        contentType: `community_${kind}`,
                        contentId: id,
                        action: 'FLAGGED',
                        reason: `Auto-hidden after ${reportsCount} reports`,
                        severity: 'medium',
                    },
                })
                .catch(() => undefined);
        }
    }
    return { reported: true, hidden };
}

registerCommunityHideHandler(async (kind, id) => {
    if (kind === 'reel_comment') {
        const hidden = await prisma.comment.updateMany({
            where: { id, isDeleted: false },
            data: { isDeleted: true, deletedAt: new Date(), content: '[removed]' },
        });
        return hidden.count > 0;
    }
    if (kind === 'post') return hidePost(id);
    const hidden = await removeComment(id, 'HIDDEN');
    if (hidden) await invalidateFeedCache();
    return hidden;
});
