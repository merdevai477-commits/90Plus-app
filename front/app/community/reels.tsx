import React, { useCallback, useMemo } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';

import {
  ReelsFeedView,
  communityPostToSeedReel,
} from '../../components/reels/reels-feed-view';
import { findPost } from '../../hooks/community/communityCache';

export default function CommunityReelsViewerScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const { reelId: rawReelId } = useLocalSearchParams<{ reelId?: string }>();
  const reelId = typeof rawReelId === 'string' && rawReelId.trim() ? rawReelId.trim() : undefined;

  const seedReel = useMemo(() => {
    if (!reelId) return null;
    const post = findPost(qc, `reel:${reelId}`);
    return communityPostToSeedReel(post);
  }, [qc, reelId]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/community');
    }
  }, [router]);

  return <ReelsFeedView initialReelId={reelId} seedReel={seedReel} onBack={handleBack} />;
}
