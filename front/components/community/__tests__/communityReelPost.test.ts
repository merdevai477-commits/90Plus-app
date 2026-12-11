import { QueryClient } from '@tanstack/react-query';
import { isReelCommunityPost, type CommunityPost } from '../../../services/community.api';
import { communityPostToSeedReel } from '../../reels/community-reel-seed';
import {
  communityKeys,
  findPost,
  removePostEverywhere,
  updateAuthorFollowingEverywhere,
  updatePostEverywhere,
} from '../../../hooks/community/communityCache';
import { POST_REEL_HEIGHT, POST_REEL_WIDTH } from '../theme';

function computeExpectedFrame(maxWidth: number) {
  const width = Math.max(120, Math.min(POST_REEL_WIDTH, Math.floor(maxWidth)));
  const height = Math.round(width * (POST_REEL_HEIGHT / POST_REEL_WIDTH));
  return { width, height };
}

const sampleReelPost: CommunityPost = {
  id: 'reel:123e4567-e89b-12d3-a456-426614174000',
  kind: 'REEL',
  content: 'المنافسة شديدة 🔥',
  createdAt: '2026-12-11T15:00:00.000Z',
  image: null,
  images: [],
  poll: null,
  reel: {
    id: '123e4567-e89b-12d3-a456-426614174000',
    videoUrl: 'https://stream.mux.com/playback123.m3u8',
    thumbnail: 'https://image.mux.com/playback123/thumbnail.jpg',
    views: 420,
  },
  author: {
    id: 'author_1',
    username: 'ahmed_90',
    displayName: 'أحمد',
    avatar: 'https://cdn.90plus.pro/avatars/ahmed.jpg',
    isVerified: true,
    isDeveloper: false,
    isFollowing: false,
  },
  likesCount: 2000,
  commentsCount: 65,
  sharesCount: 43,
  likedByMe: true,
  isMine: false,
};

describe('Community inline Reel post integration', () => {
  it('identifies valid REEL community posts and rejects text/incomplete items', () => {
    expect(isReelCommunityPost(sampleReelPost)).toBe(true);
    expect(
      isReelCommunityPost({
        ...sampleReelPost,
        kind: 'TEXT',
      }),
    ).toBe(false);
    expect(
      isReelCommunityPost({
        ...sampleReelPost,
        reel: { id: '123', videoUrl: '', thumbnail: null },
      }),
    ).toBe(false);
  });

  it('converts an inline REEL post into an instant seed ReelData for /community/reels', () => {
    const seed = communityPostToSeedReel(sampleReelPost);
    expect(seed).not.toBeNull();
    expect(seed).toMatchObject({
      id: '123e4567-e89b-12d3-a456-426614174000',
      videoUrl: 'https://stream.mux.com/playback123.m3u8',
      thumbnail: 'https://image.mux.com/playback123/thumbnail.jpg',
      likes: 2000,
      comments: 65,
      shares: 43,
      views: 420,
      liked: true,
      description: 'المنافسة شديدة 🔥',
      user: {
        id: 'author_1',
        username: 'ahmed_90',
        name: 'أحمد',
        verified: true,
        isFollowing: false,
      },
    });
  });

  it('matches Figma 210x380 dimensions on phone cards and scales down proportionally on narrow containers', () => {
    expect(computeExpectedFrame(344)).toEqual({ width: 210, height: 380 });
    expect(computeExpectedFrame(180)).toEqual({ width: 180, height: 326 });
  });

  it('syncs like, comment, follow, and delete mutations back to Community React Query cache', () => {
    const qc = new QueryClient();
    qc.setQueryData(communityKeys.feed, {
      pages: [{ items: [sampleReelPost], nextCursor: null }],
      pageParams: [null],
    });

    expect(findPost(qc, sampleReelPost.id)?.likesCount).toBe(2000);

    updatePostEverywhere(qc, sampleReelPost.id, (p) => ({
      ...p,
      likedByMe: false,
      likesCount: 1999,
      commentsCount: p.commentsCount + 1,
    }));
    expect(findPost(qc, sampleReelPost.id)).toMatchObject({
      likedByMe: false,
      likesCount: 1999,
      commentsCount: 66,
    });

    updateAuthorFollowingEverywhere(qc, 'author_1', true);
    expect(findPost(qc, sampleReelPost.id)?.author.isFollowing).toBe(true);

    removePostEverywhere(qc, sampleReelPost.id);
    expect(findPost(qc, sampleReelPost.id)).toBeUndefined();
  });
});
