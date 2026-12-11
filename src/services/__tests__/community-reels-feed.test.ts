const mockPrisma = {
    block: { findMany: jest.fn() },
    communityPost: { findMany: jest.fn() },
    communityPostLike: { findMany: jest.fn() },
    communityPostPollVote: { findMany: jest.fn() },
    follow: { findMany: jest.fn() },
    like: { findMany: jest.fn() },
    reel: { findMany: jest.fn() },
};

const mockRedisCache = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
};

jest.mock('../../lib/prisma', () => ({
    __esModule: true,
    default: mockPrisma,
}));

jest.mock('../redis-cache.service', () => ({
    redisCacheService: mockRedisCache,
}));

jest.mock('../notify.service', () => ({
    notifyUser: jest.fn(),
    notifyUsers: jest.fn(),
}));

jest.mock('../../utils/ensureBackendUser', () => ({
    ensureBackendUserId: jest.fn(),
}));

jest.mock('../elite-badge.service', () => ({
    loadFeaturedBadges: jest.fn().mockResolvedValue(new Map()),
    identityFor: jest.fn((author: { isVerified: boolean; isDeveloper: boolean }) => ({
        isVerified: author.isVerified,
        isDeveloper: author.isDeveloper,
        badge: null,
    })),
}));

jest.mock('../community-moderation.service', () => ({
    checkCommunityText: jest.fn(() => ({ ok: true })),
    enqueueCommunityAiModeration: jest.fn(),
    recordBlockedAttempt: jest.fn(),
    registerCommunityHideHandler: jest.fn(),
}));

import { getFeed, isPlayableReelUrl, peekFeedHead } from '../community.service';

const makeAuthor = (id: string, username: string) => ({
    id,
    username,
    displayName: username.toUpperCase(),
    avatar: `https://cdn.example.com/${username}.png`,
    isVerified: true,
    isDeveloper: false,
});

const makePostRow = (id: string, userId: string, iso: string, content = 'منشور') => ({
    id,
    userId,
    content,
    kind: 'TEXT' as const,
    pollOptionA: null,
    pollOptionB: null,
    pollOptions: null,
    pollVoteCounts: null,
    pollVotesA: 0,
    pollVotesB: 0,
    imageUrl: null,
    imageStoragePath: null,
    imageWidth: null,
    imageHeight: null,
    imagePlaceholder: null,
    images: null,
    likesCount: 4,
    commentsCount: 2,
    sharesCount: 1,
    createdAt: new Date(iso),
    user: makeAuthor(userId, `user_${userId}`),
});

const makeReelRow = (
    id: string,
    userId: string,
    opts: { createdAt: string; publishedAt?: string | null; videoUrl?: string; caption?: string },
) => ({
    id,
    userId,
    videoUrl: opts.videoUrl ?? `https://stream.mux.com/${id}.m3u8`,
    thumbnail: `https://image.mux.com/${id}/thumbnail.jpg`,
    caption: opts.caption ?? 'المنافسة شديدة 🔥',
    views: 150,
    sharesCount: 43,
    publishedAt: opts.publishedAt === undefined ? new Date(opts.createdAt) : opts.publishedAt ? new Date(opts.publishedAt) : null,
    createdAt: new Date(opts.createdAt),
    user: makeAuthor(userId, `user_${userId}`),
    _count: { likes: 2000, comments: 65 },
});

describe('Community + Reels unified chronological feed', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockPrisma.block.findMany.mockResolvedValue([]);
        mockPrisma.communityPostLike.findMany.mockResolvedValue([]);
        mockPrisma.communityPostPollVote.findMany.mockResolvedValue([]);
        mockPrisma.follow.findMany.mockResolvedValue([]);
        mockPrisma.like.findMany.mockResolvedValue([]);
        mockRedisCache.get.mockResolvedValue(null);
    });

    describe('isPlayableReelUrl', () => {
        it('accepts valid Mux HLS and HTTPS video URLs', () => {
            expect(isPlayableReelUrl('https://stream.mux.com/abc123.m3u8')).toBe(true);
            expect(isPlayableReelUrl('https://cdn.90plus.pro/videos/clip.mp4')).toBe(true);
        });

        it('rejects empty, non-http, thumbnail paths, and static image URLs', () => {
            expect(isPlayableReelUrl('')).toBe(false);
            expect(isPlayableReelUrl(null)).toBe(false);
            expect(isPlayableReelUrl('file:///local.mp4')).toBe(false);
            expect(isPlayableReelUrl('https://cdn.90plus.pro/thumbnails/1.mp4')).toBe(false);
            expect(isPlayableReelUrl('https://cdn.90plus.pro/frame.jpg?sig=1')).toBe(false);
            expect(isPlayableReelUrl('https://cdn.90plus.pro/frame.webp')).toBe(false);
        });
    });

    it('keeps legacy clients posts-only when includeReels is omitted', async () => {
        mockPrisma.communityPost.findMany.mockResolvedValue([
            makePostRow('11111111-1111-1111-1111-111111111111', 'u1', '2026-12-11T12:00:00.000Z'),
        ]);

        const page = await getFeed('viewer_1', null, 15);
        expect(mockPrisma.reel.findMany).not.toHaveBeenCalled();
        expect(page.items).toHaveLength(1);
        expect(page.items[0].kind).toBe('TEXT');
    });

    it('merges READY playable reels chronologically amidst posts and hydrates likes/follows', async () => {
        const postOlder = makePostRow('11111111-1111-1111-1111-111111111111', 'u1', '2026-12-11T10:00:00.000Z', 'بوست قديم');
        const postNewest = makePostRow('22222222-2222-2222-2222-222222222222', 'u2', '2026-12-11T14:00:00.000Z', 'بوست جديد');
        const reelMiddle = makeReelRow('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'u3', {
            createdAt: '2026-12-11T09:00:00.000Z',
            publishedAt: '2026-12-11T12:00:00.000Z',
        });
        const reelInvalidImg = makeReelRow('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'u3', {
            createdAt: '2026-12-11T13:00:00.000Z',
            publishedAt: '2026-12-11T13:00:00.000Z',
            videoUrl: 'https://cdn.example.com/thumbnails/not-video.jpg',
        });
        const legacyReel = makeReelRow('cccccccc-cccc-cccc-cccc-cccccccccccc', 'u4', {
            createdAt: '2026-12-11T11:00:00.000Z',
            publishedAt: null,
        });

        mockPrisma.communityPost.findMany.mockResolvedValue([postNewest, postOlder]);
        mockPrisma.reel.findMany
            .mockResolvedValueOnce([reelInvalidImg, reelMiddle]) // publishedAt != null
            .mockResolvedValueOnce([legacyReel]); // publishedAt == null

        mockPrisma.like.findMany.mockResolvedValue([{ reelId: reelMiddle.id }]);
        mockPrisma.follow.findMany.mockResolvedValue([{ followingId: 'u3' }]);

        const page = await getFeed('viewer_99', null, 10, { includeReels: true });

        expect(page.items.map((i) => i.id)).toEqual([
            postNewest.id,
            `reel:${reelMiddle.id}`,
            `reel:${legacyReel.id}`,
            postOlder.id,
        ]);

        const mergedReel = page.items[1];
        expect(mergedReel.kind).toBe('REEL');
        expect(mergedReel.reel).toEqual({
            id: reelMiddle.id,
            videoUrl: reelMiddle.videoUrl,
            thumbnail: reelMiddle.thumbnail,
            views: 150,
        });
        expect(mergedReel.likesCount).toBe(2000);
        expect(mergedReel.commentsCount).toBe(65);
        expect(mergedReel.sharesCount).toBe(43);
        expect(mergedReel.likedByMe).toBe(true);
        expect(mergedReel.author.isFollowing).toBe(true);
    });

    it('paginates cleanly across mixed pages with identical timestamps and filters blocked users', async () => {
        const sameTime = '2026-12-11T12:00:00.000Z';
        const reelA = makeReelRow('dddddddd-dddd-dddd-dddd-dddddddddddd', 'u_ok', {
            createdAt: sameTime,
            publishedAt: sameTime,
        });
        const postA = makePostRow('99999999-9999-9999-9999-999999999999', 'u_ok', sameTime);
        const blockedReel = makeReelRow('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'u_blocked', {
            createdAt: '2026-12-11T11:00:00.000Z',
            publishedAt: '2026-12-11T11:00:00.000Z',
        });

        mockPrisma.block.findMany.mockResolvedValue([{ blockerId: 'viewer_block_test', blockedId: 'u_blocked' }]);

        // Page 1 (limit = 1): both reelA and postA exist at sameTime; reel:* sorts before UUID [0-9a-f]*
        mockPrisma.communityPost.findMany.mockResolvedValueOnce([postA]);
        mockPrisma.reel.findMany.mockResolvedValueOnce([reelA, blockedReel]).mockResolvedValueOnce([]);

        const page1 = await getFeed('viewer_block_test', null, 1, { includeReels: true });
        expect(page1.items.map((i) => i.id)).toEqual([`reel:${reelA.id}`]);
        expect(page1.nextCursor).toBeTruthy();

        // Page 2 using page1.nextCursor: postA at sameTime is still included while blockedReel is filtered out
        mockPrisma.communityPost.findMany.mockResolvedValueOnce([postA]);
        mockPrisma.reel.findMany.mockResolvedValueOnce([blockedReel]).mockResolvedValueOnce([]);

        const page2 = await getFeed('viewer_block_test', page1.nextCursor, 2, { includeReels: true });
        expect(page2.items.map((i) => i.id)).toEqual([postA.id]);
    });

    it('returns reel:<id> from peekFeedHead when a newly ready reel is newer than the latest post', async () => {
        mockPrisma.communityPost.findMany.mockResolvedValue([
            { id: '11111111-1111-1111-1111-111111111111', createdAt: new Date('2026-12-11T10:00:00.000Z'), userId: 'u1' },
        ]);
        mockPrisma.reel.findMany
            .mockResolvedValueOnce([
                {
                    id: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
                    userId: 'u2',
                    videoUrl: 'https://stream.mux.com/new.m3u8',
                    publishedAt: new Date('2026-12-11T15:00:00.000Z'),
                    createdAt: new Date('2026-12-11T14:59:00.000Z'),
                },
            ])
            .mockResolvedValueOnce([]);

        const head = await peekFeedHead('viewer_1', { includeReels: true });
        expect(head).toEqual({
            id: 'reel:ffffffff-ffff-ffff-ffff-ffffffffffff',
            createdAt: '2026-12-11T15:00:00.000Z',
            isMine: false,
        });
    });
});
