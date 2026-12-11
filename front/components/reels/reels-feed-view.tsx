import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  Dimensions,
  StyleSheet,
  Animated,
  Easing,
  FlatList,
  ActivityIndicator,
  Alert,
  ViewToken,
  Platform,
  Vibration,
  StatusBar,
  type LayoutChangeEvent,
} from 'react-native';
import * as Network from 'expo-network';
import {
  Heart,
  Eye,
  X,
  ChevronUp,
  ChevronLeft,
  Search,
  Plus,
  Bookmark,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BlurView } from 'expo-blur';
import { useQueryClient } from '@tanstack/react-query';
import ReelPublishFlow from './ReelPublishFlow';

// للـ Gradient
import { LinearGradient } from 'expo-linear-gradient';

// للـ Haptic Feedback
import * as Haptics from 'expo-haptics';

// Import new components and constants
import { ReelItem } from './ReelItem';
import { COLORS } from './constants';
import { useTranslation } from '../../src/i18n';
import { ReelData } from './types';
import { communityPostToSeedReel } from './community-reel-seed';
import {
  removePostEverywhere,
  updateAuthorFollowingEverywhere,
  updatePostEverywhere,
} from '../../hooks/community/communityCache';
import { useVideos } from '../../contexts/VideosContext';
import CommentsModal from '../../components/common/CommentsModal';
import { useAuth } from '@clerk/clerk-expo';
import { ReelsService, ReelFeedItem, FollowService, type ReelsFeedScope } from '../../src/services/authService';
import { useFollowStore } from '../../src/store/useFollowStore';
import { useReelUploadEventsStore } from '../../src/store/useReelUploadEventsStore';
import { router, useLocalSearchParams, useFocusEffect } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
// videoPreloader is now handled by preloadManager
import { cacheService, CACHE_KEYS, CACHE_TTL } from '../../services/cacheService';
import { preloadManager } from '../../services/preloadManager';
import { ReelsCacheData } from '../../hooks/useReelsCache';
import { useReelsAudioManager, markVideoAsLoaded, markVideoAsUnloaded, clearLoadedVideos } from '../../hooks/useReelsAudioManager';
// useVideoReplayLimit is handled in UnifiedVideoPlayer component
import { globalState } from '../../globalState';
import { logger } from '../../utils/logger';
import { prefetchImages } from '../../utils/prefetchImages';
import { addReelsBreadcrumb } from '../../services/sentry.service';
import { SkeletonLoader } from '../../components/common/SkeletonLoader';
import { ErrorDisplay } from '../../components/common/ErrorDisplay';
import { toastManager } from '../../services/toastManager';
import { ReportSystem } from '../../components/common/ReportSystem';
import { useReelReport } from '../../hooks/useReportSystem';
import { useReelEvents } from '../../hooks/useWebSocket';
import { ReelsFeedErrorBoundary } from '../../components/common/ReelsFeedErrorBoundary';
import { navigateUserProfile } from '../../utils/navigateUserProfile';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

/**
 * Keep the next cell's player mounted and paused so a swipe is not a cold HLS
 * start. Only the active cell calls play(). iOS used to mount a single player
 * and tear it down on every swipe, which is why the spinner showed each time.
 */
const REEL_PLAYER_MOUNT_DISTANCE = 1;
/**
 * Fallback only: prefer warming the next AVPlayer when the active reel reports
 * readyToPlay. This short timeout covers cases where ready never fires.
 */
const IOS_NEXT_PLAYER_FALLBACK_MS = 80;
const REEL_LIST_WINDOW_SIZE = 3;
const REEL_INITIAL_RENDER = 2;
const REEL_MAX_BATCH = 2;
const REELS_FEED_MUTED_KEY = '@reels_feed_muted';

function prefetchReelThumbnails(items: Array<{ thumbnail?: string }>, from = 0, count = 6) {
  const urls = items
    .slice(from, from + count)
    .map((r) => r.thumbnail)
    .filter((u): u is string => Boolean(u && u.startsWith('http')));
  if (urls.length === 0) return;
  void prefetchImages(urls);
}

const ANIMATIONS = {
  spring: {
    friction: 4,
    tension: 40,
    useNativeDriver: true
  },
  timing: {
    duration: 200,
    useNativeDriver: true,
    easing: Easing.bezier(0.4, 0, 0.2, 1)
  }
};

// ====== TYPES ======
interface User {
  id: string;
  name: string;
  avatar?: string;
  verified?: boolean;
  followers?: number;
  isFollowing?: boolean;
}

interface Comment {
  id: string;
  user: User;
  text: string;
  timestamp: string;
  likes: number;
  liked: boolean;
  replies?: Comment[];
}

// ====== HOOKS ======
// Custom Hook for Haptic Feedback
const useHaptic = () => {
  const trigger = useCallback((type: 'light' | 'medium' | 'heavy' = 'light') => {
    if (Platform.OS === 'ios') {
      switch (type) {
        case 'light':
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          break;
        case 'medium':
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          break;
        case 'heavy':
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
          break;
      }
    } else {
      Vibration.vibrate(type === 'light' ? 10 : type === 'medium' ? 20 : 30);
    }
  }, []);

  return { trigger };
};

// Track loaded videos - now managed by useReelsAudioManager
// The loadedVideosRef is kept for backward compatibility with VideoPlayer component
const loadedVideosRef = { current: new Set<string>() };

// ====== COMPONENTS ======

// Enhanced Action Button with better animations
const ActionButton: React.FC<{
  icon: React.ReactNode;
  count?: number;
  active?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  color?: string;
  size?: number;
}> = ({ icon, count, active, onPress, accessibilityLabel, accessibilityHint, color = 'white', size = 28 }) => {
  const scaleAnim = useRef(new Animated.Value(1)).current;
  const rotateAnim = useRef(new Animated.Value(0)).current;
  const haptic = useHaptic();

  const handlePress = () => {
    haptic.trigger('light');

    Animated.parallel([
      Animated.sequence([
        Animated.timing(scaleAnim, {
          toValue: 0.8,
          duration: 100,
          useNativeDriver: true,
        }),
        Animated.spring(scaleAnim, {
          toValue: 1,
          friction: 3,
          tension: 40,
          useNativeDriver: true,
        })
      ]),
      active ? Animated.timing(rotateAnim, {
        toValue: 1,
        duration: 300,
        useNativeDriver: true,
        easing: Easing.elastic(1)
      }) : Animated.timing(rotateAnim, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      })
    ]).start();

    onPress();
  };

  const spin = rotateAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg']
  });

  return (
    <TouchableOpacity
      onPress={handlePress}
      style={styles.actionButton}
      accessible={true}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ selected: active }}
      activeOpacity={0.8}
    >
      <Animated.View style={[
        styles.actionIconContainer,
        active && styles.actionIconActive,
        {
          transform: [
            { scale: scaleAnim },
            { rotate: active ? spin : '0deg' }
          ]
        }
      ]}>
        {icon}
      </Animated.View>
      {count !== undefined && (
        <Text style={styles.actionCount}>
          {formatCount(count)}
        </Text>
      )}
    </TouchableOpacity>
  );
};

// Enhanced Double Tap Animation with Confetti
const DoubleTapLikeAnimation: React.FC<{
  visible: boolean;
  position?: { x: number; y: number };
}> = ({ visible, position = { x: SCREEN_WIDTH / 2, y: SCREEN_HEIGHT / 2 } }) => {
  const scaleAnim = useRef(new Animated.Value(0)).current;
  const opacityAnim = useRef(new Animated.Value(0)).current;
  const rotateAnim = useRef(new Animated.Value(0)).current;
  const haptic = useHaptic();

  useEffect(() => {
    if (visible) {
      haptic.trigger('medium');

      Animated.parallel([
        Animated.sequence([
          Animated.spring(scaleAnim, {
            toValue: 1.2,
            friction: 2,
            tension: 40,
            useNativeDriver: true,
          }),
          Animated.timing(scaleAnim, {
            toValue: 0,
            duration: 300,
            useNativeDriver: true,
            easing: Easing.in(Easing.ease)
          })
        ]),
        Animated.sequence([
          Animated.timing(opacityAnim, {
            toValue: 1,
            duration: 200,
            useNativeDriver: true,
          }),
          Animated.timing(opacityAnim, {
            toValue: 0,
            duration: 400,
            delay: 200,
            useNativeDriver: true,
          })
        ]),
        Animated.timing(rotateAnim, {
          toValue: 1,
          duration: 600,
          useNativeDriver: true,
          easing: Easing.elastic(1)
        })
      ]).start();
    }
  }, [visible, haptic]);

  const spin = rotateAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg']
  });

  if (!visible) return null;

  return (
    <Animated.View
      style={[
        styles.doubleTapHeart,
        {
          left: position.x - 50,
          top: position.y - 50,
          transform: [
            { scale: scaleAnim },
            { rotate: spin }
          ],
          opacity: opacityAnim
        }
      ]}
    >
      <Heart size={100} color={COLORS.primary} fill={COLORS.primary} />
    </Animated.View>
  );
};



export interface ReelsFeedViewProps {
  /** Pre-populated reel placed immediately at index 0 for zero-wait playback when opened from Community. */
  seedReel?: ReelData | null;
  /** Target reel ID to open on (falls back to route param `reelId`). */
  initialReelId?: string;
  /** Optional back handler (renders a floating glass Back button in stack mode). */
  onBack?: () => void;
}

export { communityPostToSeedReel };

// Main Reels Feed Component
const ReelsFeed: React.FC<ReelsFeedViewProps> = ({ seedReel = null, initialReelId, onBack }) => {
  const params = useLocalSearchParams<{ reelId?: string; commentId?: string; highlightReplyId?: string; autoOpenComments?: string; startFrom?: string }>();
  const targetReelId = initialReelId ?? params.reelId;
  const seedReelRef = useRef<ReelData | null>(seedReel);
  const qc = useQueryClient();
  const [currentIndex, setCurrentIndex] = useState(0);
  const [showComments, setShowComments] = useState(false);
  const [selectedReelId, setSelectedReelId] = useState<string>('');
  const [highlightCommentId, setHighlightCommentId] = useState<string | null>(null);
  const [highlightReplyId, setHighlightReplyId] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Network & Error States (Requirements: Critical Priority #1, #2, #3)
  const [networkError, setNetworkError] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  // Hashtag filtering
  const [selectedHashtag, setSelectedHashtag] = useState<string | null>(null);

  // For You / Following feed scope (Figma header toggle)
  const [feedScope, setFeedScope] = useState<ReelsFeedScope>('for_you');
  const feedScopeRef = useRef<ReelsFeedScope>('for_you');
  const [showPublishFlow, setShowPublishFlow] = useState(false);
  const insets = useSafeAreaInsets();

  // Backend integration state - now managed by useReelsCache
  const [backendReels, setBackendReels] = useState<ReelData[]>(() => (seedReel ? [seedReel] : []));
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isInitialLoading, setIsInitialLoading] = useState(() => !seedReel);
  const [noReelsMessage, setNoReelsMessage] = useState(false);
  const hasLoadedRef = useRef(false);
  const backendReelsLengthRef = useRef(0);
  // Abort controller to cancel in-flight retries when component re-focuses
  const retryAbortRef = useRef<AbortController | null>(null);
  const viewedReelsRef = useRef<Set<string>>(new Set());
  const deepLinkFetchRef = useRef<string | null>(null);
  const deepLinkScrollDoneRef = useRef<string | null>(null);
  const deepLinkScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startFromDoneRef = useRef<string | null>(null);
  const startFromTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // In-flight dedupe: prevents a flicker between two adjacent reels from
  // firing two concurrent /view calls for the same reel.
  const pendingViewsRef = useRef<Set<string>>(new Set());
  const VIEWED_REELS_STORAGE_KEY = '@viewed_reels';
  const MAX_VIEWED_REELS_STORED = 500; // Cap to prevent unbounded AsyncStorage growth
  // Debounce disk persistence of the viewed-set so fast scrolling doesn't
  // JSON.stringify + write the whole array on every single view (caused hitches).
  const persistViewedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const videoRefs = useRef<Map<string, any>>(new Map());
  const reelsRef = useRef<ReelData[]>([]);
  const activeReelIdRef = useRef<string | null>(null);
  const flatListRef = useRef<FlatList>(null);
  /** Unmount native players when leaving the reels tab (prevents iOS AVPlayer crash on quick return). */
  const [isReelsScreenFocused, setIsReelsScreenFocused] = useState(true);
  const [playerGeneration, setPlayerGeneration] = useState(0);
  const [feedMuted, setFeedMuted] = useState(false);
  const wasPlayingBeforeCommentsRef = useRef(false);
  const [safePlayerIndex, setSafePlayerIndex] = useState(0);
  /** Index whose next cell is allowed to mount a paused player. -1 until the delay elapses on iOS. */
  const [nextPlayerReadyIndex, setNextPlayerReadyIndex] = useState(-1);
  const currentIndexRef = useRef(0);
  /** Measured feed height — must match item height or the next reel peeks through */
  const [viewportHeight, setViewportHeight] = useState(() => Math.round(SCREEN_HEIGHT));
  const haptic = useHaptic();
  const { t } = useTranslation();
  const { getToken } = useAuth();
  const { uploadedVideos, userVideoData, likedReelIds, toggleReelLike } = useVideos();

  const ownReelIds = useMemo(
    () => new Set(uploadedVideos.map((v) => v.id)),
    [uploadedVideos],
  );

  // Unified report system for reels
  const {
    isVisible: isReportVisible,
    reportConfig,
    reportReel,
    closeReport,
    handleSuccess,
    getToken: reportGetToken,
  } = useReelReport({
    onSuccess: () => {
      toastManager.showReportSuccess();
    }
  });

  // ✅ FIX: Memoize callbacks to prevent infinite focus/unfocus loop
  const handlePauseAll = useCallback(() => {
    logger.debug('[ReelsFeed] All videos paused');
  }, []);

  const handleResumeActive = useCallback((index: number) => {
    logger.debug(`[ReelsFeed] Resumed video at index ${index}`);
  }, []);

  // Use Reels Audio Manager for navigation and app state audio cleanup
  // Requirements 16.1, 16.2, 16.3: Stop audio on navigation, pause on background, resume on return
  const { pauseAllVideos, resumeActiveVideo, markVideoLoaded, markVideoUnloaded } = useReelsAudioManager({
    videoRefs,
    currentIndex,
    activeReelIdRef,
    onPauseAll: handlePauseAll,
    onResumeActive: handleResumeActive,
  });

  // Import useReelsCache for cache-first loading (Requirements 3.1, 3.5, 3.6)
  // Note: The hook is available but we're keeping the existing implementation
  // to maintain backward compatibility. The hook can be fully integrated in a future refactor.

  // Transform backend reels to ReelData format with strong validation
  // Requirement: Critical Priority #4 - Fix handling of reels without videoUrl
  // ✅ FIX 6: Convert likedReelIds array to Set for O(1) lookup (declared here so transformBackendReel can use it)
  const likedReelIdsSet = useMemo(() => new Set(likedReelIds), [likedReelIds]);

  const transformBackendReel = useCallback((reel: ReelFeedItem): ReelData | null => {
    const followState = useFollowStore.getState();

    // Strong validation: Reject reels without valid videoUrl
    if (!reel.videoUrl || reel.videoUrl.trim() === '') {
      logger.warn('[ReelsFeed] Skipping reel with missing videoUrl', {
        reelId: reel.id,
        userId: reel.user?.id,
        caption: reel.caption?.substring(0, 50)
      });
      return null; // Return null for invalid reels
    }

    // Validate video URL format (basic check)
    try {
      new URL(reel.videoUrl);
    } catch (e) {
      logger.warn('[ReelsFeed] Skipping reel with invalid videoUrl format', {
        reelId: reel.id,
        videoUrl: reel.videoUrl.substring(0, 50)
      });
      return null;
    }

    return {
      id: reel.id || '',
      user: {
        id: reel.user?.id || '',
        username: reel.user?.username || 'user',
        name: reel.user?.displayName || reel.user?.username || 'User',
        avatar: reel.user?.avatar || 'https://ui-avatars.com/api/?name=User&background=0D8ABC&color=fff',
        verified: reel.user?.isVerified || reel.user?.identity?.isVerified || false,
        developer: reel.user?.isDeveloper || reel.user?.identity?.isDeveloper || false,
        identity: reel.user?.identity || null,
        followers: 0,
        isFollowing:
          reel.user?.isFollowing === true ||
          (reel.user?.id ? followState.isFollowing(reel.user.id) : false),
      },
      videoUrl: reel.videoUrl, // Now guaranteed to be valid
      thumbnail: reel.thumbnail || '',
      duration: 0,
      likes: typeof reel.likesCount === 'number' ? reel.likesCount : 0,
      views: typeof reel.views === 'number' ? reel.views : 0,
      comments: typeof reel.commentsCount === 'number' ? reel.commentsCount : 0,
      shares: typeof reel.sharesCount === 'number' ? reel.sharesCount : 0,
      liked: reel.isLiked || (reel.id ? likedReelIdsSet.has(reel.id) : false),
      saved: reel.isSaved || false,
      muted: false,
      description: reel.caption || '',
      hashtags: reel.hashtags || [],
      mentions: reel.mentions || [],
      createdAt: reel.createdAt ? new Date(reel.createdAt) : new Date()
    };
  }, [likedReelIdsSet]);

  // Load reels from backend with cache-first pattern and retry mechanism
  // Requirements: 3.1, 3.4, 3.5 (cache), Critical Priority #1 (retry), #2 (network check)
  const loadReelsFromBackend = useCallback(async (
    cursor?: string,
    skipCache = false,
    attemptNumber = 0
  ) => {
    const MAX_RETRIES = 3;
    const RETRY_DELAYS = [500, 1000, 2000]; // Reduced delays for faster retry

    try {
      const scope = feedScopeRef.current;
      const feedCacheKey =
        scope === 'following'
          ? `${CACHE_KEYS.REELS_FEED}_following`
          : CACHE_KEYS.REELS_FEED;

      // Use Promise.all for parallel loading of network state and cache
      const [networkState, cachedData] = await Promise.all([
        Network.getNetworkStateAsync(),
        !cursor && !skipCache && !selectedHashtag
          ? cacheService.get<ReelsCacheData>(feedCacheKey)
          : Promise.resolve(null)
      ]);

      // Check network connectivity (Critical Priority #2)
      // isInternetReachable is null on iOS while connected — treat as online
      if (!networkState.isConnected || networkState.isInternetReachable === false) {
        setIsOffline(true);
        setNetworkError(true);
        setLoadError(t.reels.offline);

        // Display cached data immediately if available (offline mode)
        if (cachedData?.reels && cachedData.reels.length > 0) {
          logger.debug('[ReelsFeed] Using cached reels (offline)');
          const restoredReels = cachedData.reels.map(reel => ({
            ...reel,
            createdAt: new Date(reel.createdAt),
            liked: likedReelIdsSet.has(reel.id) || reel.liked
          }));
          setBackendReels(restoredReels);
          setNextCursor(cachedData.nextCursor);
          setHasMore(false);
          setNoReelsMessage(restoredReels.length === 0);
          setIsInitialLoading(false);
        }
        return;
      }

      // Clear offline/error states if connection is good
      setIsOffline(false);
      setNetworkError(false);
      setLoadError(null);

      const token = await getToken();
      if (!token) {
        setLoadError(t.reels.authFailed);
        return;
      }

      // Display cached data immediately before fetching fresh data (skip when pinned seedReel is active)
      if (cachedData?.reels && cachedData.reels.length > 0 && !cursor && !seedReelRef.current) {
        logger.debug('[ReelsFeed] Displaying cached reels immediately');
        const restoredReels = cachedData.reels.map(reel => ({
          ...reel,
          createdAt: new Date(reel.createdAt),
          liked: likedReelIdsSet.has(reel.id) || reel.liked
        }));
        setBackendReels(restoredReels);
        setNextCursor(cachedData.nextCursor);
        setHasMore(cachedData.hasMore);
        setIsInitialLoading(false);
      }

      logger.debug('[ReelsFeed] Fetching fresh reels', { cursor, skipCache, attemptNumber });

      // Fetch fresh data
      let result;
      if (selectedHashtag && scope === 'for_you') {
        result = await ReelsService.getByHashtag(token, selectedHashtag, cursor);
      } else {
        result = await ReelsService.getFeed(token, cursor, scope);
      }

      if (result) {
        // Transform reels in parallel
        const transformPromises = result.reels.map(reel =>
          Promise.resolve(transformBackendReel(reel))
        );
        const transformed = (await Promise.all(transformPromises))
          .filter((reel): reel is ReelData => reel !== null);

        // Log filtered reels
        const filteredCount = result.reels.length - transformed.length;
        if (filteredCount > 0) {
          logger.warn('[ReelsFeed] Filtered invalid reels', {
            total: result.reels.length,
            filtered: filteredCount,
            valid: transformed.length
          });
        }

        // Update reels state
        const pinned = seedReelRef.current;
        if (cursor) {
          setBackendReels(prev => {
            const existingIds = new Set(prev.map(r => r.id));
            const newReels = transformed.filter(r => !existingIds.has(r.id));
            return [...prev, ...newReels];
          });
        } else if (pinned && !selectedHashtag && scope === 'for_you') {
          const freshPinned = transformed.find(r => r.id === pinned.id);
          const head: ReelData = freshPinned
            ? {
                ...freshPinned,
                likes: Math.max(freshPinned.likes, pinned.likes),
                comments: Math.max(freshPinned.comments, pinned.comments),
                shares: Math.max(freshPinned.shares, pinned.shares),
              }
            : pinned;
          const rest = transformed.filter(r => r.id !== pinned.id);
          setBackendReels([head, ...rest]);
        } else {
          setBackendReels(transformed);
        }

        setNextCursor(result.nextCursor);
        setHasMore(result.hasMore);
        setNoReelsMessage(transformed.length === 0 && !cursor && !pinned);

        // Save to cache asynchronously without waiting (skip when custom seedReel ordering is pinned)
        if (!cursor && !selectedHashtag && !pinned) {
          const cacheData: ReelsCacheData = {
            reels: transformed,
            nextCursor: result.nextCursor,
            hasMore: result.hasMore,
            cachedAt: Date.now(),
          };
          cacheService.set(feedCacheKey, cacheData, CACHE_TTL.REELS)
            .catch(err => logger.warn('[ReelsFeed] Cache save failed:', err));
        }

        // Auto-preload first videos + warm thumbnails for instant paint
        if (!cursor && transformed.length > 0) {
          prefetchReelThumbnails(transformed, 0, 8);
          preloadManager.preloadNextReelVideos(transformed, 0);
        }
      }
    } catch (error) {
      logger.error('[ReelsFeed] Error loading reels:', error);

      // Retry mechanism with faster delays (Critical Priority #1)
      if (attemptNumber < MAX_RETRIES) {
        const delay = RETRY_DELAYS[attemptNumber];
        logger.debug(`[ReelsFeed] Retrying in ${delay}ms (${attemptNumber + 1}/${MAX_RETRIES})`);

        // Cancel any previous retry chain before starting a new one
        if (retryAbortRef.current) retryAbortRef.current.abort();
        const controller = new AbortController();
        retryAbortRef.current = controller;

        setTimeout(() => {
          // Don't retry if this chain was cancelled
          if (controller.signal.aborted) return;
          loadReelsFromBackend(cursor, skipCache, attemptNumber + 1);
        }, delay);

        setLoadError(
          t.reels.retryingAttempt
            .replace('{current}', String(attemptNumber + 1))
            .replace('{max}', String(MAX_RETRIES))
        );
      } else {
        // Max retries reached
        setLoadError(t.reels.feedLoadFailed);
        setNetworkError(true);
        setRetryCount(attemptNumber);
      }
    }
  }, [getToken, selectedHashtag, transformBackendReel, likedReelIdsSet, feedScope]);

  useEffect(() => {
    backendReelsLengthRef.current = backendReels.length;
  }, [backendReels.length]);

  useEffect(() => {
    return () => {
      retryAbortRef.current?.abort();
      retryAbortRef.current = null;
    };
  }, []);

  // Initial load
  useEffect(() => {
    if (!hasLoadedRef.current) {
      hasLoadedRef.current = true;
      loadReelsFromBackend().finally(() => setIsInitialLoading(false));
    }
  }, []);

  // ✅ FIX: Throttle focus refresh to prevent infinite loop
  const lastFocusRefreshRef = useRef<number>(0);
  const FOCUS_REFRESH_THROTTLE = 10000; // 10 seconds instead of 30
  const isRefreshingRef = useRef(false);

  const scheduleSafePlayerMount = useCallback((index: number, reason = 'scroll') => {
    setSafePlayerIndex(index);
    if (Platform.OS !== 'ios') return;
    const reel = reelsRef.current[index];
    if (reel?.id) {
      addReelsBreadcrumb('reel_active', {
        reelId: reel.id,
        index,
        player: 'ios-warm-next',
        reason,
      });
    }
  }, []);

  // On iOS, warm the next AVPlayer once the active reel is ready (or after a
  // short fallback). Android mounts the next cell on the same frame.
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    if (safePlayerIndex < 0) {
      setNextPlayerReadyIndex(-1);
      return;
    }
    const timer = setTimeout(() => {
      setNextPlayerReadyIndex((prev) => (prev === safePlayerIndex ? prev : safePlayerIndex));
    }, IOS_NEXT_PLAYER_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [safePlayerIndex]);

  const handleActivePlayerReady = useCallback((index: number) => {
    if (Platform.OS !== 'ios') return;
    setNextPlayerReadyIndex((prev) => (prev === index ? prev : index));
  }, []);

  // Pause + unmount players on blur. Do NOT bump playerGeneration — remounting
  // via isReelsScreenFocused already creates a fresh expo-video player, and
  // bumping forced a second cold HLS handshake on every tab return.
  useFocusEffect(
    useCallback(() => {
      setIsReelsScreenFocused(true);
      scheduleSafePlayerMount(currentIndexRef.current, 'tab-focus');

      return () => {
        setIsReelsScreenFocused(false);
        setSafePlayerIndex(-1);
        setNextPlayerReadyIndex(-1);
        deepLinkScrollDoneRef.current = null;
        pauseAllVideos();
        videoRefs.current.clear();
        clearLoadedVideos();
      };
    }, [pauseAllVideos, scheduleSafePlayerMount]),
  );

  // Reload when screen comes into focus (e.g., after uploading a reel)
  useFocusEffect(
    useCallback(() => {
      // ✅ Skip if already refreshing
      if (isRefreshingRef.current) {
        return;
      }

      // ✅ Throttle: Don't refresh if we just did recently
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < FOCUS_REFRESH_THROTTLE) {
        return;
      }

      // Only reload if we've already loaded once (to avoid double loading on initial mount)
      if (hasLoadedRef.current && backendReelsLengthRef.current > 0) {
        // ✅ Don't clear existing reels - just refresh in background
        lastFocusRefreshRef.current = now;
        isRefreshingRef.current = true;

        // Small delay to ensure navigation is complete
        const timer = setTimeout(() => {
          logger.debug('[ReelsFeed] Screen focused, refreshing reels in background...');
          // ✅ Don't clear backendReels - keep existing content visible
          loadReelsFromBackend(undefined, true).finally(() => {
            isRefreshingRef.current = false;
          });
        }, 500);

        return () => {
          clearTimeout(timer);
          isRefreshingRef.current = false;
        };
      }
    }, []) // ✅ Empty deps - use refs to avoid re-creating callback
  );

  // ✅ Listen for cross-screen reel-ready events: when the profile screen
  // detects a freshly uploaded reel finished Mux processing, it bumps the
  // store's `readyTick`. We invalidate the feed cache and refetch so the new
  // reel appears immediately without waiting for tab focus / pull-to-refresh.
  const readyTick = useReelUploadEventsStore(s => s.readyTick);
  useEffect(() => {
    if (readyTick === 0) return; // initial value, not a real event
    (async () => {
      try {
        await Promise.all([
          cacheService.invalidate(CACHE_KEYS.REELS_FEED).catch(() => {}),
          cacheService.invalidate(`${CACHE_KEYS.REELS_FEED}_following`).catch(() => {}),
        ]);
        await loadReelsFromBackend(undefined, true);
      } catch (err) {
        logger.warn('[ReelsFeed] Failed to refresh after reel ready event:', err);
      }
    })();
    // loadReelsFromBackend captures stable refs; watching only the tick is correct.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyTick]);

  // Reload when hashtag or feed scope changes
  useEffect(() => {
    feedScopeRef.current = feedScope;
    if (hasLoadedRef.current) {
      setIsInitialLoading(true);
      setBackendReels([]);
      setReels([]);
      setNextCursor(null);
      setHasMore(true);
      setNoReelsMessage(false);
      setCurrentIndex(0);
      loadReelsFromBackend(undefined, true).finally(() => setIsInitialLoading(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedHashtag, feedScope]);

  const handleFeedScopeChange = useCallback((scope: ReelsFeedScope) => {
    if (scope === feedScope) return;
    haptic.trigger('light');
    if (scope === 'following' && selectedHashtag) {
      setSelectedHashtag(null);
    }
    setFeedScope(scope);
  }, [feedScope, selectedHashtag, haptic]);

  // Reels state - ONLY backend reels (no local videos in global feed)
  const [reels, setReels] = useState<ReelData[]>(() => (seedReel ? [seedReel] : []));

  // ✅ FIX 6: Derive merged reels with useMemo instead of useEffect + manual ref guards
  // This avoids the O(n) includes() on every render and eliminates the string-join comparison overhead
  const mergedBackendReels = useMemo(() => {
    if (!backendReels || backendReels.length === 0) return backendReels;
    return backendReels.map(reel => ({
      ...reel,
      liked: Boolean(reel.liked) || likedReelIdsSet.has(reel.id),
    }));
  }, [backendReels, likedReelIdsSet]);

  // Sync merged reels into state — preserve optimistic local patches (views, comments, likes)
  useEffect(() => {
    if (!mergedBackendReels || mergedBackendReels.length === 0) {
      if (backendReels.length === 0 && !isInitialLoading) {
        setReels([]);
      }
      return;
    }
    setReels((prev) => {
      const prevById = new Map(prev.map((r) => [r.id, r]));
      return mergedBackendReels.map((reel) => {
        const local = prevById.get(reel.id);
        if (!local) return reel;
        return {
          ...reel,
          views: Math.max(local.views ?? 0, reel.views ?? 0),
          comments: Math.max(local.comments ?? 0, reel.comments ?? 0),
          likes: Math.max(local.likes ?? 0, reel.likes ?? 0),
          shares: local.shares ?? reel.shares,
          saved: local.saved ?? reel.saved,
        };
      });
    });
  }, [mergedBackendReels, backendReels.length, isInitialLoading]);

  // Handle deep link navigation to specific reel and comment
  useEffect(() => {
    if (!targetReelId) return;

    const reelIndex = reels.findIndex(r => r.id === targetReelId);
    if (reelIndex >= 0) {
      if (deepLinkScrollDoneRef.current === targetReelId) return;
      deepLinkScrollDoneRef.current = targetReelId;

      if (reelIndex === 0 && !params.commentId) {
        setCurrentIndex(0);
        setSelectedReelId(targetReelId);
        return;
      }

      if (deepLinkScrollTimerRef.current) clearTimeout(deepLinkScrollTimerRef.current);
      deepLinkScrollTimerRef.current = setTimeout(() => {
        flatListRef.current?.scrollToIndex({ index: reelIndex, animated: true });
        setCurrentIndex(reelIndex);
        setSelectedReelId(targetReelId);

        if (params.commentId && params.autoOpenComments === 'true') {
          setHighlightCommentId(params.commentId);
          setHighlightReplyId(params.highlightReplyId ?? null);
          setShowComments(true);
        }
      }, 500);

      return () => {
        if (deepLinkScrollTimerRef.current) {
          clearTimeout(deepLinkScrollTimerRef.current);
          deepLinkScrollTimerRef.current = null;
        }
      };
    }

    if (isInitialLoading) return;
    if (deepLinkFetchRef.current === targetReelId) return;
    deepLinkFetchRef.current = targetReelId;

    let cancelled = false;
    (async () => {
      try {
        const token = await getToken();
        if (cancelled) return;
        const item = await ReelsService.getReelById(token, targetReelId);
        if (cancelled) return;
        if (!item) {
          toastManager.showError(t.reels.reelNotFound, t.reels.reelNotFoundDetail);
          return;
        }
        const transformed = transformBackendReel(item);
        if (!transformed) {
          toastManager.showError(t.reels.reelNotFound, t.reels.reelNotFoundDetail);
          return;
        }
        setBackendReels(prev => {
          if (prev.some(r => r.id === transformed.id)) return prev;
          return [transformed, ...prev];
        });
        setReels(prev => {
          if (prev.some(r => r.id === transformed.id)) return prev;
          return [transformed, ...prev];
        });
      } catch (err) {
        if (cancelled) return;
        logger.error('[ReelsFeed] Deep link fetch failed:', err);
        toastManager.showError(t.reels.reelNotFound, t.reels.reelNotFoundDetail);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    targetReelId,
    params.commentId,
    params.highlightReplyId,
    params.autoOpenComments,
    reels,
    isInitialLoading,
    getToken,
    transformBackendReel,
    t.reels.reelNotFound,
    t.reels.reelNotFoundDetail,
  ]);

  // Handle startFrom param: scroll to a specific reel when navigating from Home screen
  useEffect(() => {
    if (!params.startFrom || reels.length === 0) return;

    const reelIndex = reels.findIndex(r => r.id === params.startFrom);
    if (reelIndex < 0) return;
    if (startFromDoneRef.current === params.startFrom) return;
    startFromDoneRef.current = params.startFrom;

    if (startFromTimerRef.current) clearTimeout(startFromTimerRef.current);
    startFromTimerRef.current = setTimeout(() => {
      flatListRef.current?.scrollToIndex({ index: reelIndex, animated: false });
      setCurrentIndex(reelIndex);
    }, 300);

    return () => {
      if (startFromTimerRef.current) {
        clearTimeout(startFromTimerRef.current);
        startFromTimerRef.current = null;
      }
    };
  }, [params.startFrom, reels]);

  // Debounced persistence of the viewed-set. Flushes ~1.2s after the last view
  // so a burst of scrolls collapses into a single disk write.
  const persistViewedReels = useCallback(() => {
    if (persistViewedTimerRef.current) clearTimeout(persistViewedTimerRef.current);
    persistViewedTimerRef.current = setTimeout(() => {
      persistViewedTimerRef.current = null;
      try {
        const viewedArray = Array.from(viewedReelsRef.current);
        AsyncStorage.setItem(VIEWED_REELS_STORAGE_KEY, JSON.stringify(viewedArray)).catch(
          (e) => logger.error('Error saving viewed reels:', e),
        );
      } catch (e) {
        logger.error('Error saving viewed reels:', e);
      }
    }, 1200);
  }, []);

  // Load viewed reels from AsyncStorage on mount; flush any pending write on unmount.
  useEffect(() => {
    const loadViewedReels = async () => {
      try {
        const stored = await AsyncStorage.getItem(VIEWED_REELS_STORAGE_KEY);
        if (stored) {
          const viewedIds = JSON.parse(stored) as string[];
          viewedReelsRef.current = new Set(viewedIds);
        }
      } catch (error) {
        logger.error('Error loading viewed reels:', error);
      }
    };
    loadViewedReels();
    return () => {
      // Flush immediately so a debounced write isn't lost on unmount.
      if (persistViewedTimerRef.current) {
        clearTimeout(persistViewedTimerRef.current);
        persistViewedTimerRef.current = null;
        const viewedArray = Array.from(viewedReelsRef.current);
        AsyncStorage.setItem(VIEWED_REELS_STORAGE_KEY, JSON.stringify(viewedArray)).catch(
          () => {},
        );
      }
    };
  }, []);

  // Restore feed-level mute preference
  useEffect(() => {
    AsyncStorage.getItem(REELS_FEED_MUTED_KEY)
      .then((value) => {
        if (value === 'true') setFeedMuted(true);
      })
      .catch((error) => logger.warn('[ReelsFeed] Failed to load mute preference:', error));
  }, []);

  // Pause active video while comments modal is open; resume if it was playing
  useEffect(() => {
    if (showComments) {
      const activeId = activeReelIdRef.current;
      const player = activeId ? videoRefs.current.get(activeId) : undefined;
      wasPlayingBeforeCommentsRef.current = Boolean(player?.playing);
      pauseAllVideos();
      return;
    }
    if (wasPlayingBeforeCommentsRef.current) {
      resumeActiveVideo();
    }
    wasPlayingBeforeCommentsRef.current = false;
  }, [showComments, pauseAllVideos, resumeActiveVideo]);

  // Record view when reel becomes active.
  //
  // Contract:
  //  - Do nothing if the reel is already locally marked as viewed.
  //  - Dedupe concurrent in-flight calls with `pendingViewsRef`.
  //  - Only mark as viewed (in-memory + AsyncStorage) AFTER a successful
  //    server response — failures (network/5xx) are retried on the next
  //    playback because we never marked the reel locally.
  //  - When the server reports `counted: true`, bump the displayed view
  //    count optimistically so the UI reflects the increment without a
  //    full feed refetch. For `owner` / `duplicate` / `not_found` we do
  //    not bump the UI; we still mark as viewed locally so we don't keep
  //    re-pinging the API for non-counting reels.
  const recordReelView = useCallback(async (reelId: string) => {
    if (viewedReelsRef.current.has(reelId)) return;
    if (pendingViewsRef.current.has(reelId)) return;
    pendingViewsRef.current.add(reelId);

    try {
      const token = await getToken();
      if (!token) {
        logger.warn('[ReelView] No auth token — will retry on next playback');
        return;
      }

      const result = await ReelsService.recordView(token, reelId);

      // ok=false means network/5xx — leave reelId unmarked so the next
      // playback retries automatically.
      if (!result.ok) {
        logger.warn('[ReelView] Record failed; will retry on next playback', { reelId });
        return;
      }

      // Mark as viewed locally (success or accepted skip) so we don't
      // keep hitting the API for the same reel.
      viewedReelsRef.current.add(reelId);

      // Cap the set to prevent unbounded growth.
      if (viewedReelsRef.current.size > MAX_VIEWED_REELS_STORED) {
        const entries = Array.from(viewedReelsRef.current);
        const toRemove = Math.ceil(MAX_VIEWED_REELS_STORED * 0.2);
        for (let i = 0; i < toRemove; i++) {
          viewedReelsRef.current.delete(entries[i]);
        }
      }

      // Persist the (possibly trimmed) viewed set — debounced so rapid scrolling
      // coalesces many writes into one.
      persistViewedReels();

      // Optimistic view bump is deferred: mutating the full feed arrays while
      // the user is swiping re-renders every visible ReelItem on iPhone.
      // The next natural feed refresh/WS merge will pick up the new count.
      if (result.counted && typeof result.views === 'number') {
        logger.debug('[ReelView] counted', { reelId, views: result.views });
      }
    } catch (error) {
      logger.warn('[ReelView] Unexpected error; will retry on next playback', {
        reelId,
        error,
      });
    } finally {
      pendingViewsRef.current.delete(reelId);
    }
  }, [getToken, persistViewedReels]);

  // Load more reels when reaching end
  const loadMoreReels = useCallback(async () => {
    if (!hasMore || isLoadingMore || !nextCursor) return;

    setIsLoadingMore(true);
    await loadReelsFromBackend(nextCursor);
    setIsLoadingMore(false);
  }, [hasMore, isLoadingMore, nextCursor, loadReelsFromBackend]);

  // When hashtag filter is active the API already returns matching reels
  const filteredReels = reels;

  const activeReelId = filteredReels[currentIndex]?.id;
  activeReelIdRef.current = activeReelId ?? null;
  currentIndexRef.current = currentIndex;

  // Mount/play the native player for the visible reel. The next cell stays
  // paused and buffered so the following swipe does not cold-start HLS.
  useEffect(() => {
    scheduleSafePlayerMount(currentIndex, 'scroll');
  }, [currentIndex, scheduleSafePlayerMount]);

  const handleWsLike = useCallback((payload: { reelId: string; likesCount: number }) => {
    setReels((prev) =>
      prev.map((r) =>
        r.id === payload.reelId ? { ...r, likes: payload.likesCount } : r,
      ),
    );
    setBackendReels((prev) =>
      prev.map((r) =>
        r.id === payload.reelId ? { ...r, likes: payload.likesCount } : r,
      ),
    );
  }, []);

  const handleWsComment = useCallback((payload: { reelId: string }) => {
    setReels((prev) =>
      prev.map((r) =>
        r.id === payload.reelId ? { ...r, comments: (r.comments ?? 0) + 1 } : r,
      ),
    );
    setBackendReels((prev) =>
      prev.map((r) =>
        r.id === payload.reelId ? { ...r, comments: (r.comments ?? 0) + 1 } : r,
      ),
    );
  }, []);

  useReelEvents(activeReelId, { onLike: handleWsLike, onComment: handleWsComment });

  // Video Ref Management — prune stale entries to prevent memory leak
  const handleVideoRef = useCallback((ref: any, id: string) => {
    if (ref) {
      videoRefs.current.set(id, ref);
    } else {
      videoRefs.current.delete(id);
    }
    // Prune: keep only refs for reels currently in the window (max 10)
    // This prevents unbounded growth during long scroll sessions
    if (videoRefs.current.size > 10) {
      const keys = Array.from(videoRefs.current.keys());
      const toRemove = keys.slice(0, keys.length - 10);
      for (const key of toRemove) {
        videoRefs.current.delete(key);
      }
    }
  }, []);

  const likeTimeoutRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const pendingLikeRef = useRef<Map<string, boolean>>(new Map());

  // Cleanup videos on unmount - now handled by useReelsAudioManager
  // The hook automatically pauses all videos and clears tracking on unmount
  // This effect is kept for backward compatibility with loadedVideosRef
  useEffect(() => {
    return () => {
      // Clear local loaded videos tracking (for backward compatibility)
      loadedVideosRef.current.clear();
      // Also clear the audio manager's tracking
      clearLoadedVideos();
      likeTimeoutRef.current.forEach(clearTimeout);
      likeTimeoutRef.current.clear();
    };
  }, []);

  // Optimistic like + debounced API sync (allows rapid taps; one request with final state)
  const handleLike = useCallback((reelId: string) => {
    haptic.trigger('medium');

    const currentReel = reelsRef.current.find(r => r.id === reelId);
    if (!currentReel) return;

    const wasLiked = currentReel.liked ?? false;
    const prevLikes = currentReel.likes ?? 0;
    const nextLiked = !wasLiked;
    const nextLikes = nextLiked ? prevLikes + 1 : Math.max(0, prevLikes - 1);

    pendingLikeRef.current.set(reelId, nextLiked);
    toggleReelLike(reelId);

    const applyLikeState = (liked: boolean, likes: number) => {
      setReels(prev => prev.map(reel =>
        reel.id === reelId ? { ...reel, liked, likes } : reel
      ));
      setBackendReels(prev => prev.map(reel =>
        reel.id === reelId ? { ...reel, liked, likes } : reel
      ));
      updatePostEverywhere(qc, `reel:${reelId}`, (p) => ({
        ...p,
        likedByMe: liked,
        likesCount: likes,
      }));
    };
    applyLikeState(nextLiked, nextLikes);

    const existingTimeout = likeTimeoutRef.current.get(reelId);
    if (existingTimeout) clearTimeout(existingTimeout);

    likeTimeoutRef.current.set(reelId, setTimeout(async () => {
      likeTimeoutRef.current.delete(reelId);
      const targetLiked = pendingLikeRef.current.get(reelId);
      pendingLikeRef.current.delete(reelId);
      if (targetLiked === undefined) return;

      try {
        const token = await getToken();
        if (!token) throw new Error('No auth token');
        const result = targetLiked
          ? await ReelsService.likeReel(token, reelId)
          : await ReelsService.unlikeReel(token, reelId);
        if (!result.success) {
          throw new Error('Like sync failed');
        }
        if (result.likesCount !== undefined) {
          applyLikeState(targetLiked, result.likesCount);
        }
      } catch (error) {
        logger.error('Error syncing like, rolling back:', error);
        if (targetLiked !== wasLiked) {
          toggleReelLike(reelId);
        }
        applyLikeState(wasLiked, prevLikes);
      }
    }, 300));
  }, [toggleReelLike, haptic, getToken, qc]);


  // Global feed mute (persisted)
  const handleToggleMute = useCallback(() => {
    haptic.trigger('light');
    setFeedMuted((prev) => {
      const next = !prev;
      AsyncStorage.setItem(REELS_FEED_MUTED_KEY, String(next)).catch((error) =>
        logger.warn('[ReelsFeed] Failed to save mute preference:', error),
      );
      return next;
    });
  }, [haptic]);

  // Handle Save - with Backend sync
  const handleSave = useCallback(async (reelId: string) => {
    haptic.trigger('light');

    let wasSaved = false;
    let nextSaved = false;
    setReels((prev) => {
      wasSaved = prev.find((r) => r.id === reelId)?.saved ?? false;
      nextSaved = !wasSaved;
      return prev.map((reel) =>
        reel.id === reelId ? { ...reel, saved: nextSaved } : reel,
      );
    });
    setBackendReels((prev) =>
      prev.map((reel) => (reel.id === reelId ? { ...reel, saved: nextSaved } : reel)),
    );

    if (wasSaved) {
      toastManager.showInfo(t.reels.unsaved, '');
    } else {
      toastManager.showSuccess(t.reels.saved, '');
    }

    try {
      const token = await getToken();
      if (token) {
        if (wasSaved) {
          await ReelsService.unsaveReel(token, reelId);
        } else {
          await ReelsService.saveReel(token, reelId);
        }
      }
    } catch (error) {
      logger.error('Error syncing save, rolling back:', error);
      setReels((prev) =>
        prev.map((reel) => (reel.id === reelId ? { ...reel, saved: wasSaved } : reel)),
      );
      setBackendReels((prev) =>
        prev.map((reel) => (reel.id === reelId ? { ...reel, saved: wasSaved } : reel)),
      );
    }
  }, [haptic, getToken, t.reels.unsaved, t.reels.saved]);

  // Handle Hashtag Press
  const handleHashtagPress = useCallback((tag: string) => {
    haptic.trigger('light');
    setSelectedHashtag(tag);
    // Scroll to top
    flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, [haptic]);

  // Clear Hashtag Filter
  const handleClearHashtag = useCallback(() => {
    haptic.trigger('light');
    setSelectedHashtag(null);
  }, [haptic]);

  // Record share count only (ReelItem already opened WhatsApp/FB/copy — no second sheet)
  const recordReelShare = useCallback(async (reelId: string, activityType = 'unknown') => {
    try {
      const token = await getToken();
      if (!token) return;
      const shareResult = await ReelsService.recordShare(token, reelId, activityType);
      if (shareResult.success && shareResult.sharesCount !== undefined) {
        setReels(prev => prev.map(r =>
          r.id === reelId ? { ...r, shares: shareResult.sharesCount! } : r
        ));
        setBackendReels(prev => prev.map(r =>
          r.id === reelId ? { ...r, shares: shareResult.sharesCount! } : r
        ));
        updatePostEverywhere(qc, `reel:${reelId}`, (p) => ({
          ...p,
          sharesCount: shareResult.sharesCount!,
        }));
      }
    } catch (error) {
      logger.error('Error recording share:', error);
    }
  }, [getToken, qc]);

  // Open Comments
  const openComments = useCallback((reelId: string) => {
    haptic.trigger('light');
    setSelectedReelId(reelId);
    setShowComments(true);
  }, [haptic]);

  // Open Report
  const openReport = useCallback((reelId: string) => {
    haptic.trigger('light');
    setSelectedReelId(reelId); // keep for context in UI if needed
    reportReel(reelId);
  }, [haptic]);

  // Handle Delete Reel (own reels only)
  const handleDeleteReel = useCallback(async (reelId: string) => {
    try {
      const token = await getToken();
      if (!token) return;

      const result = await ReelsService.deleteReel(token, reelId);
      if (result.success) {
        removePostEverywhere(qc, `reel:${reelId}`);
        let remaining = 0;
        setReels(prev => {
          const next = prev.filter(r => r.id !== reelId);
          remaining = next.length;
          setCurrentIndex(i => Math.min(i, Math.max(0, next.length - 1)));
          return next;
        });
        setBackendReels(prev => prev.filter(r => r.id !== reelId));
        toastManager.showSuccess(t.reels.deleteSuccess, result.message || t.reels.deleteSuccessDetail);
        if (onBack && remaining === 0) onBack();
      } else {
        Alert.alert(t.common.error, result.message || t.reels.deleteFailed);
      }
    } catch (error) {
      logger.error('Error deleting reel:', error);
      Alert.alert(t.common.error, t.reels.deleteFailed);
    }
  }, [getToken, qc, onBack, t.reels.deleteSuccess, t.reels.deleteSuccessDetail, t.reels.deleteFailed, t.common.error]);

  // Handle Edit Reel caption & hashtags (own reels only)
  const handleEditReel = useCallback(async (reelId: string, caption: string, hashtags: string[]) => {
    try {
      const token = await getToken();
      if (!token) return;

      const result = await ReelsService.editReel(token, reelId, { caption, hashtags });
      if (result.success) {
        // Update local state immediately (optimistic)
        const updateReel = (r: ReelData) =>
          r.id === reelId ? { ...r, description: caption, hashtags } : r;
        setReels(prev => prev.map(updateReel));
        setBackendReels(prev => prev.map(updateReel));
        updatePostEverywhere(qc, `reel:${reelId}`, (p) => ({ ...p, content: caption }));
        toastManager.showSuccess(t.reels.editSuccess, t.reels.editSuccessDetail);
      } else {
        Alert.alert(t.common.error, result.message || t.reels.editFailed);
      }
    } catch (error) {
      logger.error('Error editing reel:', error);
      Alert.alert(t.common.error, t.reels.editFailed);
    }
  }, [getToken, qc, t.reels.editSuccess, t.reels.editSuccessDetail, t.reels.editFailed, t.common.error]);

  // Handle Refresh - reload from backend (skip cache for fresh data)
  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    haptic.trigger('light');

    // Reset pagination
    setNextCursor(null);
    setHasMore(true);
    viewedReelsRef.current.clear();

    // Reload from backend, skip cache for fresh data
    await loadReelsFromBackend(undefined, true);

    setIsRefreshing(false);
  }, [haptic, loadReelsFromBackend]);

  // ✅ FIX: Use refs for stable callbacks to prevent "Changing onViewableItemsChanged on the fly" warning
  const recordReelViewRef = useRef(recordReelView);

  // Keep refs updated
  useEffect(() => {
    reelsRef.current = reels;
  }, [reels]);

  useEffect(() => {
    recordReelViewRef.current = recordReelView;
  }, [recordReelView]);

  // ✅ FIX: viewabilityConfig must be stable - use useRef
  const viewabilityConfig = useRef({
    itemVisiblePercentThreshold: 50
  }).current;

  // ✅ FIX: onViewableItemsChanged must be stable - use useRef with callback
  // This prevents "Changing onViewableItemsChanged on the fly is not supported" warning
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    if (viewableItems.length > 0 && viewableItems[0].index !== null) {
      const newIndex = viewableItems[0].index;
      setCurrentIndex(newIndex);

      // Record view for the current reel (use ref for latest function)
      const currentReel = viewableItems[0].item as ReelData;
      if (currentReel?.id) {
        recordReelViewRef.current(currentReel.id);
      }

      // Preload next videos + thumbnails for smooth scrolling
      if (reelsRef.current.length > 0) {
        prefetchReelThumbnails(reelsRef.current, newIndex, 5);
        preloadManager.preloadNextReelVideos(reelsRef.current, newIndex);
      }
    }
  }).current;

  // Navigate to user profile (own reel/author → profile tab)
  const handleUserPress = useCallback((username: string) => {
    haptic.trigger('light');
    navigateUserProfile(router, username);
  }, [haptic]);

  // Navigate to user profile from mention
  const handleMentionPress = useCallback((username: string) => {
    haptic.trigger('light');
    navigateUserProfile(router, username);
  }, [haptic]);

  // Use global follow store
  const { follow, unfollow } = useFollowStore();

  // Helper to update local reels state when follow state changes
  const updateReelsFollowState = useCallback((userId: string, isFollowing: boolean) => {
    setReels(prev => prev.map(reel =>
      reel.user.id === userId
        ? { ...reel, user: { ...reel.user, isFollowing } }
        : reel
    ));
    setBackendReels(prev => prev.map(reel =>
      reel.user.id === userId
        ? { ...reel, user: { ...reel.user, isFollowing } }
        : reel
    ));
    updateAuthorFollowingEverywhere(qc, userId, isFollowing);
  }, [qc]);

  // Handle follow from reel - Ultra Fast with Rollback (Requirements 18.3, 18.5)
  const handleFollow = useCallback(async (username: string, userId: string) => {
    haptic.trigger('medium');

    // Optimistic UI update - INSTANT (0ms) - Requirement 18.3
    follow(userId); // Update global store
    updateReelsFollowState(userId, true); // Update local state

    // Sync with backend in background (fire and forget with rollback) - Requirement 18.5
    try {
      const token = await getToken();
      if (token) {
        await FollowService.followUser(token, username);
      }
    } catch (error) {
      // ROLLBACK on failure
      logger.error('Error following user, rolling back:', error);
      unfollow(userId);
      updateReelsFollowState(userId, false);
    }
  }, [haptic, getToken, follow, unfollow, updateReelsFollowState]);

  // Handle unfollow from reel - Ultra Fast with Rollback (Requirements 18.3, 18.5)
  const handleUnfollow = useCallback(async (username: string, userId: string) => {
    haptic.trigger('medium');

    // Optimistic UI update - INSTANT (0ms) - Requirement 18.3
    unfollow(userId); // Update global store
    updateReelsFollowState(userId, false); // Update local state

    // Sync with backend in background (fire and forget with rollback) - Requirement 18.5
    try {
      const token = await getToken();
      if (token) {
        await FollowService.unfollowUser(token, username);
      }
    } catch (error) {
      // ROLLBACK on failure
      logger.error('Error unfollowing user, rolling back:', error);
      follow(userId);
      updateReelsFollowState(userId, true);
    }
  }, [haptic, getToken, follow, unfollow, updateReelsFollowState]);

  const currentUserId = globalState.userProfile?.id;
  const currentUsername = globalState.userProfile?.username?.toLowerCase();

  const resolveIsOwnReel = useCallback(
    (item: ReelData): boolean => {
      if (ownReelIds.has(item.id)) return true;
      if (currentUserId && item.user?.id && String(currentUserId) === String(item.user.id)) {
        return true;
      }
      const reelUsername = item.user?.username?.toLowerCase();
      if (currentUsername && reelUsername && currentUsername === reelUsername) return true;
      return false;
    },
    [ownReelIds, currentUserId, currentUsername],
  );

  const renderItem = useCallback(({ item, index }: { item: ReelData; index: number }) => {
    const isActiveCell = index === safePlayerIndex;
    const warmNext = Platform.OS !== 'ios' || nextPlayerReadyIndex === safePlayerIndex;
    const shouldMount =
      isReelsScreenFocused &&
      safePlayerIndex >= 0 &&
      (index === safePlayerIndex ||
        (warmNext &&
          REEL_PLAYER_MOUNT_DISTANCE > 0 &&
          index === safePlayerIndex + 1));
    return (
    <ReelItem
      reel={item}
      isActive={isActiveCell}
      itemHeight={viewportHeight}
      hideTabClearance={Boolean(onBack)}
      shouldMountPlayer={shouldMount}
      playerGeneration={playerGeneration}
      feedMuted={feedMuted}
      isOwnReel={resolveIsOwnReel(item)}
      onLike={() => handleLike(item.id)}
      onToggleMute={handleToggleMute}
      onComment={() => openComments(item.id)}
      onReport={() => openReport(item.id)}
      onRecordShare={(platform) => { void recordReelShare(item.id, platform); }}
      onSave={() => handleSave(item.id)}
      onUserPress={() => handleUserPress(item.user.username)}
      onFollow={() => handleFollow(item.user.username, item.user.id)}
      onUnfollow={() => handleUnfollow(item.user.username, item.user.id)}
      onHashtagPress={handleHashtagPress}
      onMentionPress={handleMentionPress}
      onVideoRef={handleVideoRef}
      onDeleteReel={handleDeleteReel}
      onEditReel={handleEditReel}
      onPlayerReadyToPlay={
        isActiveCell ? () => handleActivePlayerReady(index) : undefined
      }
    />
  );
  }, [safePlayerIndex, nextPlayerReadyIndex, viewportHeight, onBack, isReelsScreenFocused, playerGeneration, feedMuted, resolveIsOwnReel, handleLike, handleToggleMute, openComments, openReport, recordReelShare, handleSave, handleVideoRef, handleHashtagPress, handleUserPress, handleMentionPress, handleFollow, handleUnfollow, handleDeleteReel, handleEditReel, handleActivePlayerReady]);

  const handleScrollToIndexFailed = useCallback((info: { index: number; averageItemLength: number }) => {
    flatListRef.current?.scrollToOffset({
      offset: Math.max(0, viewportHeight * info.index),
      animated: true,
    });
    setCurrentIndex(info.index);
  }, [viewportHeight]);

  const getItemLayout = useCallback((_: any, index: number) => ({
    length: viewportHeight,
    offset: viewportHeight * index,
    index,
  }), [viewportHeight]);

  const keyExtractor = useCallback((item: ReelData) => item.id, []);

  const onFeedLayout = useCallback((e: LayoutChangeEvent) => {
    const h = Math.round(e.nativeEvent.layout.height);
    if (h > 0 && Math.abs(h - viewportHeight) > 1) {
      setViewportHeight(h);
    }
  }, [viewportHeight]);

  return (
    <View style={styles.container} onLayout={onFeedLayout}>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent />

      {/* Header — search / create + For You | Following */}
      <View
        style={[styles.reelsHeader, { paddingTop: Math.max(insets.top, 12) + 8 }]}
        pointerEvents="box-none"
      >
        <View style={styles.reelsHeaderRow}>
          <View style={styles.reelsHeaderActions}>
            {onBack ? (
              <TouchableOpacity
                style={styles.headerGlassBtn}
                onPress={() => {
                  haptic.trigger('light');
                  onBack();
                }}
                accessibilityRole="button"
                accessibilityLabel="Back"
                activeOpacity={0.85}
              >
                {Platform.OS === 'ios' ? (
                  <View style={styles.headerGlassFill} />
                ) : (
                  <BlurView intensity={18} tint="dark" style={StyleSheet.absoluteFill} />
                )}
                <ChevronLeft size={24} color={COLORS.white} strokeWidth={2.3} />
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              style={styles.headerGlassBtn}
              onPress={() => {
                haptic.trigger('light');
                router.push('/search' as any);
              }}
              accessibilityLabel={t.reels?.forYouTab ? 'Search' : 'Search'}
              activeOpacity={0.85}
            >
              {Platform.OS === 'ios' ? (
                <View style={styles.headerGlassFill} />
              ) : (
                <BlurView intensity={18} tint="dark" style={StyleSheet.absoluteFill} />
              )}
              <Search size={22} color={COLORS.white} strokeWidth={2.2} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.headerGlassBtn}
              onPress={() => {
                haptic.trigger('light');
                setShowPublishFlow(true);
              }}
              accessibilityLabel="Create reel"
              activeOpacity={0.85}
            >
              {Platform.OS === 'ios' ? (
                <View style={styles.headerGlassFill} />
              ) : (
                <BlurView intensity={18} tint="dark" style={StyleSheet.absoluteFill} />
              )}
              <Plus size={22} color={COLORS.white} strokeWidth={2.2} />
            </TouchableOpacity>
          </View>

          <View style={styles.scopeToggle}>
            {Platform.OS === 'ios' ? (
              <View style={styles.scopeToggleFill} />
            ) : (
              <BlurView intensity={16} tint="dark" style={StyleSheet.absoluteFill} />
            )}
            <TouchableOpacity
              style={[
                styles.scopeSegment,
                styles.scopeSegmentWide,
                feedScope === 'following' && styles.scopeSegmentActive,
              ]}
              onPress={() => handleFeedScopeChange('following')}
              activeOpacity={0.85}
            >
              <Text
                style={[
                  styles.scopeSegmentText,
                  feedScope === 'following' && styles.scopeSegmentTextActive,
                ]}
                numberOfLines={1}
              >
                {t.reels.followingTab}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.scopeSegment,
                styles.scopeSegmentNarrow,
                feedScope === 'for_you' && styles.scopeSegmentActive,
              ]}
              onPress={() => handleFeedScopeChange('for_you')}
              activeOpacity={0.85}
            >
              <Text
                style={[
                  styles.scopeSegmentText,
                  feedScope === 'for_you' && styles.scopeSegmentTextActive,
                ]}
                numberOfLines={1}
              >
                {t.reels.forYouTab}
              </Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={[styles.headerGlassBtn, styles.headerSavedBtn]}
            onPress={() => {
              haptic.trigger('light');
              router.push('/saved-reels' as any);
            }}
            accessibilityLabel={t.reels.savedScreenTitle}
            activeOpacity={0.85}
          >
            {Platform.OS === 'ios' ? (
              <View style={styles.headerGlassFill} />
            ) : (
              <BlurView intensity={18} tint="dark" style={StyleSheet.absoluteFill} />
            )}
            <Bookmark size={20} color={COLORS.white} strokeWidth={2.2} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Hashtag Filter Bar */}
      {selectedHashtag && feedScope === 'for_you' && (
        <View style={[styles.hashtagFilterBar, { top: Math.max(insets.top, 12) + 56 }]}>
          <Text style={styles.hashtagFilterText}>
            #{selectedHashtag}
          </Text>
          <TouchableOpacity onPress={handleClearHashtag} style={styles.clearFilterButton}>
            <X size={20} color={COLORS.textPrimary} />
          </TouchableOpacity>
        </View>
      )}

      {/* Initial Loading with Skeleton (Medium Priority #7) */}
      {isInitialLoading && !loadError && (
        <SkeletonLoader variant="reel" />
      )}

      {/* Error Display (Critical Priority #3) */}
      {loadError && !isInitialLoading && (
        <ErrorDisplay
          type={isOffline ? 'offline' : networkError ? 'network' : 'server'}
          message={loadError}
          showRetry={true}
          onRetry={() => {
            setLoadError(null);
            setNetworkError(false);
            setIsInitialLoading(true);
            loadReelsFromBackend().finally(() => setIsInitialLoading(false));
          }}
          showRefresh={!isOffline}
          onRefresh={handleRefresh}
        />
      )}

      {/* No Reels Message - Improved empty state with guidance (Requirement 3.2) */}
      {!isInitialLoading && noReelsMessage && reels.length === 0 && (
        <View style={styles.noReelsContainer}>
          <LinearGradient
            colors={['rgba(106,43,217,0.22)', 'rgba(59,130,246,0.08)', 'transparent']}
            style={styles.noReelsGlow}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
          />
          <View style={styles.noReelsIconContainer}>
            <Eye size={56} color={COLORS.secondary} />
          </View>
          <Text style={styles.noReelsTitle}>
            {feedScope === 'following'
              ? t.reels.noFollowingVideosTitle
              : t.reels.noVideosTitle}
          </Text>
          <Text style={styles.noReelsSubtitle}>
            {feedScope === 'following'
              ? t.reels.noFollowingVideosSubtitle
              : t.reels.noVideosSubtitle}
          </Text>
          <TouchableOpacity
            style={styles.noReelsButton}
            onPress={() => {
              haptic.trigger('light');
              if (feedScope === 'following') {
                handleFeedScopeChange('for_you');
              } else {
                router.push('/(tabs)/rank');
              }
            }}
            activeOpacity={0.85}
          >
            <LinearGradient
              colors={[COLORS.figmaPrimary || '#6a2bd9', COLORS.brandPurpleDark]}
              style={styles.noReelsButtonGradient}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
            >
              <Text style={styles.noReelsButtonText}>
                {feedScope === 'following'
                  ? t.reels.switchToForYou
                  : t.reels.noVideosCallToAction}
              </Text>
            </LinearGradient>
          </TouchableOpacity>
        </View>
      )}

      {/* Reels List — height snap must equal measured viewport (no next-reel peek) */}
      {!isInitialLoading && reels.length > 0 && (
        <FlatList
          ref={flatListRef}
          data={filteredReels}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          style={styles.feedList}
          contentContainerStyle={styles.feedListContent}
          pagingEnabled
          showsVerticalScrollIndicator={false}
          snapToInterval={viewportHeight}
          snapToAlignment="start"
          disableIntervalMomentum
          decelerationRate="fast"
          bounces={false}
          overScrollMode="never"
          onViewableItemsChanged={onViewableItemsChanged}
          viewabilityConfig={viewabilityConfig}
          getItemLayout={getItemLayout}
          onScrollToIndexFailed={handleScrollToIndexFailed}
          windowSize={REEL_LIST_WINDOW_SIZE}
          initialNumToRender={REEL_INITIAL_RENDER}
          maxToRenderPerBatch={REEL_MAX_BATCH}
          updateCellsBatchingPeriod={50}
          // Android: clip off-screen cells. iOS: keep false — clipping can blank VideoView.
          removeClippedSubviews={Platform.OS === 'android'}
          onRefresh={handleRefresh}
          refreshing={isRefreshing}
          onEndReached={loadMoreReels}
          onEndReachedThreshold={0.5}
          accessible={true}
          accessibilityLabel={t.reels.a11yVideoList}
          accessibilityHint={t.reels.a11yVideoHint}
        />
      )}

      {/* Footer overlays — never inside FlatList (breaks page height snap) */}
      {isLoadingMore ? (
        <View style={styles.loadingMoreOverlay} pointerEvents="none">
          <ActivityIndicator size="small" color={COLORS.primary} />
          <Text style={styles.loadingMoreText}>{t.reels.loadingMore}</Text>
        </View>
      ) : null}

      {/* Swipe Hint */}
      {currentIndex === 0 && (
        <Animated.View style={styles.swipeHint}>
          <ChevronUp size={20} color="rgba(255,255,255,0.8)" />
          <Text style={styles.swipeHintText}>{t.reels.swipeUp}</Text>
        </Animated.View>
      )}

      {/* Comments Modal */}
      <CommentsModal
        visible={showComments}
        onClose={() => {
          setShowComments(false);
          setHighlightCommentId(null);
          setHighlightReplyId(null);
        }}
        reelId={selectedReelId}
        canModerate={reels.find((reel) => reel.id === selectedReelId)?.user.id === currentUserId}
        onAddComment={() => {
          setReels((prev) => prev.map((reel) => (
            reel.id === selectedReelId ? { ...reel, comments: reel.comments + 1 } : reel
          )));
          if (selectedReelId) {
            updatePostEverywhere(qc, `reel:${selectedReelId}`, (p) => ({
              ...p,
              commentsCount: p.commentsCount + 1,
            }));
          }
        }}
        onRemoved={() => {
          setReels((prev) => prev.map((reel) => (
            reel.id === selectedReelId ? { ...reel, comments: Math.max(0, reel.comments - 1) } : reel
          )));
          if (selectedReelId) {
            updatePostEverywhere(qc, `reel:${selectedReelId}`, (p) => ({
              ...p,
              commentsCount: Math.max(0, p.commentsCount - 1),
            }));
          }
        }}
        highlightCommentId={highlightCommentId}
        highlightReplyId={highlightReplyId}
      />

      {/* Unified Report System */}
      {reportConfig && (
        <ReportSystem
          visible={isReportVisible}
          onClose={closeReport}
          contentType={reportConfig.contentType}
          contentId={reportConfig.contentId}
          getToken={reportGetToken}
          onSuccess={handleSuccess}
        />
      )}

      <ReelPublishFlow
        visible={showPublishFlow}
        onClose={() => setShowPublishFlow(false)}
        onWatchReel={(reelId) => {
          router.setParams({ reelId } as any);
          void loadReelsFromBackend(undefined, true);
        }}
      />
    </View>
  );
};

// Helper Functions
const formatCount = (count?: number): string => {
  if (count === undefined || count === null || isNaN(count)) return '0';
  if (count >= 1000000) {
    return `${(count / 1000000).toFixed(1)}M`;
  } else if (count >= 1000) {
    return `${(count / 1000).toFixed(1)}K`;
  }
  return count.toString();
};

// Styles
const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
    overflow: 'hidden',
  },
  feedList: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  feedListContent: {
    flexGrow: 0,
  },
  // Loading & Empty States
  initialLoadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.background,
  },
  initialLoadingText: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 16,
    marginTop: 16,
  },
  noReelsContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.background,
    paddingHorizontal: 40,
  },
  noReelsGlow: {
    position: 'absolute',
    top: '18%',
    left: 24,
    right: 24,
    height: 220,
    borderRadius: 32,
  },
  noReelsIconContainer: {
    width: 112,
    height: 112,
    borderRadius: 56,
    backgroundColor: 'rgba(124,58,237,0.12)',
    borderWidth: 1,
    borderColor: COLORS.glassBorder,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
  },
  noReelsTitle: {
    color: COLORS.textPrimary,
    fontSize: 22,
    fontWeight: 'bold',
    marginTop: 20,
    marginBottom: 8,
  },
  noReelsSubtitle: {
    color: COLORS.textSecondary,
    fontSize: 15,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 24,
  },
  noReelsButton: {
    borderRadius: 24,
    overflow: 'hidden',
    shadowColor: COLORS.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 10,
    elevation: 6,
  },
  noReelsButtonGradient: {
    paddingHorizontal: 32,
    paddingVertical: 14,
  },
  noReelsButtonText: {
    color: COLORS.white,
    fontSize: 16,
    fontWeight: '700',
  },
  loadingMoreOverlay: {
    position: 'absolute',
    bottom: 100,
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 10,
    zIndex: 20,
  },
  loadingMoreText: {
    color: COLORS.textSecondary,
    fontSize: 14,
    fontWeight: '600',
  },
  header: {
    position: 'absolute',
    top: 50,
    left: 0,
    right: 0,
    zIndex: 100,
    alignItems: 'center',
  },
  reelsHeader: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 100,
    paddingHorizontal: 14,
  },
  reelsHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  reelsHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerSavedBtn: {
    marginLeft: 'auto',
  },
  headerGlassBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(34,32,39,0.67)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  headerGlassFill: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(34,32,39,0.67)',
  },
  scopeToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 40,
    borderRadius: 20,
    overflow: 'hidden',
    paddingHorizontal: 4,
    backgroundColor: 'rgba(32,32,39,0.66)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    gap: 4,
  },
  scopeToggleFill: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(32,32,39,0.66)',
  },
  scopeSegment: {
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  scopeSegmentWide: {
    minWidth: 80,
  },
  scopeSegmentNarrow: {
    minWidth: 59,
  },
  scopeSegmentActive: {
    backgroundColor: '#6a2bd9',
  },
  scopeSegmentText: {
    color: '#cfcdda',
    fontSize: 15,
    fontWeight: '500',
    textAlign: 'center',
  },
  scopeSegmentTextActive: {
    color: '#f2f2f7',
    fontSize: 16,
    fontWeight: '600',
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: 'bold',
    color: 'white',
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 4,
  },
  progressContainer: {
    position: 'absolute',
    top: 95,
    right: 16,
    zIndex: 100,
    gap: 4,
  },
  progressBar: {
    width: 4,
    height: 30,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.3)',
    marginBottom: 4,
  },
  progressBarActive: {
    backgroundColor: COLORS.primary,
    shadowColor: COLORS.primary,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8,
    shadowRadius: 4,
    elevation: 5,
  },
  progressBarCompleted: {
    backgroundColor: 'rgba(255,215,0,0.6)',
  },
  reelContainer: {
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT,
    backgroundColor: COLORS.background,
  },
  videoWrapper: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  videoContainer: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  video: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  loadingContainer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  loadingText: {
    color: 'white',
    marginTop: 10,
    fontSize: 14,
  },
  errorContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.background,
  },
  errorText: {
    color: 'white',
    fontSize: 16,
    marginBottom: 16,
  },
  retryButton: {
    paddingHorizontal: 24,
    paddingVertical: 12,
    backgroundColor: COLORS.primary,
    borderRadius: 24,
  },
  retryText: {
    color: COLORS.background,
    fontWeight: '600',
  },
  // Replay overlay styles (Requirement 17.2)
  replayOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  replayButton: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.3)',
  },
  replayText: {
    color: 'white',
    fontSize: 16,
    fontWeight: '600',
    marginTop: 12,
    textShadowColor: 'rgba(0,0,0,0.8)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  doubleTapHeart: {
    position: 'absolute',
    zIndex: 999,
    pointerEvents: 'none',
  },
  topGradient: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 180,
    zIndex: 5,
  },
  bottomGradient: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 200,
    zIndex: 5,
  },
  userInfoContainer: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 110 : 100,
    left: 16,
    right: 80,
    zIndex: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  userInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  userAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.3)',
  },
  userDetails: {
    flex: 1,
  },
  userNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  userName: {
    color: 'white',
    fontSize: 16,
    fontWeight: '600',
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  userFollowers: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: 13,
    marginTop: 2,
  },
  followButton: {
    paddingHorizontal: 16,
    paddingVertical: 6,
    backgroundColor: COLORS.primary,
    borderRadius: 16,
  },
  followButtonText: {
    color: COLORS.background,
    fontSize: 13,
    fontWeight: '600',
  },
  descriptionContainer: {
    position: 'absolute',
    bottom: 100,
    left: 16,
    right: 80,
    zIndex: 10,
  },
  description: {
    color: 'white',
    fontSize: 14,
    lineHeight: 20,
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  hashtagsContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 8,
  },
  hashtag: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: '500',
  },
  statsContainer: {
    position: 'absolute',
    bottom: 60,
    left: 16,
    flexDirection: 'row',
    gap: 24,
    zIndex: 10,
    alignItems: 'center',
  },
  statItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statText: {
    color: 'white',
    fontSize: 13,
    fontWeight: '500',
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  location: {
    color: 'rgba(255,255,255,0.8)',
    fontSize: 13,
  },
  actionsColumn: {
    position: 'absolute',
    right: 12,
    bottom: 100,
    gap: 4,
    zIndex: 100,
  },
  actionButton: {
    alignItems: 'center',
    marginBottom: 16,
  },
  actionIconContainer: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(255,255,255,0.1)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 4,
    backdropFilter: 'blur(10px)',
  },
  actionIconActive: {
    backgroundColor: 'rgba(255,215,0,0.15)',
    borderWidth: 1.5,
    borderColor: COLORS.primary,
  },
  actionCount: {
    color: 'white',
    fontSize: 12,
    fontWeight: '600',
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  moreButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(255,255,255,0.1)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  swipeHint: {
    position: 'absolute',
    // Below the caption/actions, above the floating tab bar
    bottom: 88,
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 10,
  },
  swipeHintText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    marginTop: 4,
    fontWeight: '600',
    textShadowColor: 'rgba(5,1,13,0.8)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'transparent',
  },
  modalBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  dragHandle: {
    width: 40,
    height: 4,
    backgroundColor: '#ccc',
    borderRadius: 2,
    alignSelf: 'center',
    marginTop: 8,
    marginBottom: 16,
  },
  commentsContainer: {
    backgroundColor: 'white',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: SCREEN_HEIGHT * 0.85,
    paddingBottom: 20,
  },
  commentsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#f0f0f0',
  },
  commentsTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#000',
  },
  closeButton: {
    padding: 8,
    backgroundColor: '#f5f5f5',
    borderRadius: 20,
  },
  commentsList: {
    paddingHorizontal: 20,
    paddingVertical: 16,
  },
  commentItem: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 20,
  },
  commentAvatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#f0f0f0',
  },
  commentContent: {
    flex: 1,
  },
  commentHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  commentUserInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  commentUsername: {
    fontSize: 14,
    fontWeight: '600',
    color: '#000',
  },
  commentTimestamp: {
    fontSize: 12,
    color: '#999',
  },
  commentText: {
    fontSize: 14,
    color: '#333',
    lineHeight: 20,
    marginBottom: 8,
  },
  commentLike: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  commentLikeCount: {
    fontSize: 12,
    color: '#999',
  },
  commentLikeCountActive: {
    color: COLORS.error,
    fontWeight: '600',
  },
  commentInputContainer: {
    flexDirection: 'row',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: '#f0f0f0',
    backgroundColor: 'white',
    gap: 12,
  },
  commentTextInput: {
    flex: 1,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: '#e0e0e0',
    borderRadius: 24,
    fontSize: 14,
    backgroundColor: '#f8f8f8',
    maxHeight: 100,
    color: '#000',
  },
  sendButton: {
    width: 44,
    height: 44,
    backgroundColor: COLORS.primary,
    borderRadius: 22,
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: COLORS.primary,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
    elevation: 5,
  },
  sendButtonDisabled: {
    backgroundColor: '#ccc',
    shadowOpacity: 0,
    elevation: 0,
  },
  reportContainer: {
    backgroundColor: 'white',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingBottom: 30,
    maxHeight: SCREEN_HEIGHT * 0.8,
  },
  reportTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#000',
    marginBottom: 8,
  },
  reportSubtitle: {
    fontSize: 14,
    color: '#666',
    marginBottom: 24,
  },
  reasonsList: {
    maxHeight: 300,
    marginBottom: 24,
  },
  reasonItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderRadius: 12,
    marginBottom: 12,
    backgroundColor: '#f8f8f8',
    gap: 12,
  },
  reasonItemSelected: {
    backgroundColor: '#ffebeb',
    borderWidth: 1,
    borderColor: COLORS.error,
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: '#ccc',
    justifyContent: 'center',
    alignItems: 'center',
  },
  radioSelected: {
    borderColor: COLORS.error,
  },
  radioInner: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: COLORS.error,
  },
  reasonText: {
    fontSize: 15,
    color: '#333',
    flex: 1,
  },
  reasonTextSelected: {
    color: COLORS.error,
    fontWeight: '500',
  },
  customReasonInput: {
    borderWidth: 1,
    borderColor: '#e0e0e0',
    borderRadius: 12,
    padding: 12,
    fontSize: 14,
    color: '#000',
    backgroundColor: 'white',
    marginTop: 12,
    minHeight: 80,
    textAlignVertical: 'top',
  },
  reportButtons: {
    flexDirection: 'row',
    gap: 12,
  },
  reportButton: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 24,
    alignItems: 'center',
  },
  cancelButton: {
    backgroundColor: '#f0f0f0',
  },
  cancelButtonText: {
    color: '#666',
    fontSize: 15,
    fontWeight: '600',
  },
  submitButton: {
    backgroundColor: COLORS.error,
    shadowColor: COLORS.error,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
    elevation: 5,
  },
  submitButtonDisabled: {
    backgroundColor: '#ccc',
    shadowOpacity: 0,
    elevation: 0,
  },
  submitButtonText: {
    color: 'white',
    fontSize: 15,
    fontWeight: '600',
  },
  reportSuccess: {
    alignItems: 'center',
    paddingVertical: 40,
  },
  successIcon: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: '#e8f5e9',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 20,
  },
  successTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#000',
    marginBottom: 8,
  },
  successMessage: {
    fontSize: 14,
    color: '#666',
    textAlign: 'center',
    paddingHorizontal: 40,
  },
  hashtagFilterBar: {
    position: 'absolute',
    top: 50,
    left: 16,
    right: 16,
    zIndex: 99,
    backgroundColor: COLORS.backgroundCard,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.glassBorder,
  },
  hashtagFilterText: {
    color: COLORS.secondary,
    fontSize: 16,
    fontWeight: '700',
  },
  clearFilterButton: {
    padding: 6,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
});

export function ReelsFeedView(props: ReelsFeedViewProps) {
  const { t } = useTranslation();
  const retryKeyRef = useRef(0);

  return (
    <ReelsFeedErrorBoundary
      labels={{
        title: t.reels.feedErrorTitle,
        repeatedTitle: t.reels.feedErrorRepeated,
        repeatedHint: t.reels.feedErrorRepeatedHint,
        retry: t.reels.feedErrorRetry,
        hint: t.reels.feedErrorHint,
      }}
      onRetry={() => {
        retryKeyRef.current += 1;
      }}
    >
      <ReelsFeed key={retryKeyRef.current} {...props} />
    </ReelsFeedErrorBoundary>
  );
}

export default ReelsFeedView;