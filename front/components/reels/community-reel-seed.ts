import { isReelCommunityPost, type CommunityPost } from '../../services/community.api';
import type { ReelData } from './types';

/**
 * Converts an inline Community `REEL` card into a `ReelData` item so the
 * full-screen `/community/reels` viewer renders frame 1 synchronously without
 * waiting on a network roundtrip.
 */
export function communityPostToSeedReel(post: CommunityPost | null | undefined): ReelData | null {
  if (!post || !isReelCommunityPost(post)) return null;
  return {
    id: post.reel.id,
    user: {
      id: post.author.id,
      username: post.author.username,
      name: post.author.displayName || post.author.username,
      avatar:
        post.author.avatar ||
        'https://ui-avatars.com/api/?name=User&background=0D8ABC&color=fff',
      verified: Boolean(post.author.isVerified || post.author.identity?.isVerified),
      developer: Boolean(post.author.isDeveloper || post.author.identity?.isDeveloper),
      identity: post.author.identity
        ? {
            isVerified: post.author.identity.isVerified,
            isDeveloper: post.author.identity.isDeveloper,
            badge: post.author.identity.badge
              ? {
                  key: post.author.identity.badge.key,
                  title: post.author.identity.badge.title,
                  accent: post.author.identity.badge.accent,
                }
              : null,
          }
        : null,
      followers: 0,
      isFollowing: post.author.isFollowing,
    },
    videoUrl: post.reel.videoUrl,
    thumbnail: post.reel.thumbnail || '',
    duration: 0,
    likes: post.likesCount,
    views: post.reel.views ?? 0,
    comments: post.commentsCount,
    shares: post.sharesCount,
    liked: post.likedByMe,
    saved: false,
    muted: false,
    description: post.content || '',
    hashtags: [],
    mentions: [],
    createdAt: new Date(post.createdAt),
  };
}
