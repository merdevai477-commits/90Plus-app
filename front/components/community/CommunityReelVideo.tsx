import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type AppStateStatus,
} from 'react-native';
import { Image as ExpoImage } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useEvent } from 'expo';
import { useVideoPlayer, VideoView, type VideoSource } from 'expo-video';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@clerk/clerk-expo';

import { getApiUrl } from '../../config/api.config';
import { useCommunityTheme } from '../../hooks/useCommunityTheme';
import type { CommunityReelAttachment } from '../../services/community.api';
import { ReelsService } from '../../src/services/authService';
import { logger } from '../../utils/logger';
import { optimizeReelPlaybackUrl } from '../../utils/reelPlaybackUrl';
import { VideoErrorBoundary } from '../common/VideoErrorBoundary';
import { CI, POST_REEL_HEIGHT, POST_REEL_RADIUS, POST_REEL_WIDTH } from './theme';

export interface CommunityReelVideoProps {
  reel: CommunityReelAttachment;
  maxWidth: number;
  isActive: boolean;
  isMuted: boolean;
  imagePriority?: 'low' | 'normal' | 'high';
  onOpenReel: () => void;
  onToggleMute: () => void;
  onActivateInline: () => void;
}

const viewedInlineReelIds = new Set<string>();

function buildVideoSource(url: string): VideoSource {
  const uri = optimizeReelPlaybackUrl(url);
  const isHls = uri.includes('stream.mux.com') || uri.includes('.m3u8');
  return {
    uri,
    ...(isHls ? { contentType: 'hls' as const } : {}),
    useCaching: !isHls,
  };
}

function isInvalidVideoUrl(url: string | undefined | null): boolean {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim();
  if (!trimmed || (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith('file://'))) return true;
  const lower = trimmed.toLowerCase();
  if (lower.includes('/thumbnails/') || lower.includes('/thumbnail/')) return true;
  if (/\.(jpe?g|png|gif|webp|bmp|svg|avif)(\?|$)/i.test(lower)) return true;
  return false;
}

export function computeCommunityReelFrameSize(maxWidth: number): { width: number; height: number } {
  const width = Math.max(120, Math.min(POST_REEL_WIDTH, Math.floor(maxWidth)));
  const height = Math.round(width * (POST_REEL_HEIGHT / POST_REEL_WIDTH));
  return { width, height };
}

interface ActivePlayerProps {
  reel: CommunityReelAttachment;
  width: number;
  height: number;
  isMuted: boolean;
  imagePriority: 'low' | 'normal' | 'high';
  onOpenReel: () => void;
  onToggleMute: () => void;
}

function ActiveInlineReelPlayer({
  reel,
  width,
  height,
  isMuted,
  imagePriority,
  onOpenReel,
  onToggleMute,
}: ActivePlayerProps) {
  const { isDark } = useCommunityTheme();
  const { getToken } = useAuth();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const mountedRef = useRef(true);
  const signedRefreshAttempts = useRef(0);
  const viewRecordedForId = useRef<string | null>(null);

  const [activeUrl, setActiveUrl] = useState(reel.videoUrl);
  const [hasEnded, setHasEnded] = useState(false);
  const [showSpinner, setShowSpinner] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setActiveUrl(reel.videoUrl);
    setHasEnded(false);
    signedRefreshAttempts.current = 0;
  }, [reel.id, reel.videoUrl]);

  const invalidSource = isInvalidVideoUrl(activeUrl);

  const player = useVideoPlayer(invalidSource ? null : buildVideoSource(activeUrl), (p) => {
    try {
      p.muted = isMuted;
      p.loop = false;
      p.timeUpdateEventInterval = 0;
      p.audioMixingMode = 'auto';
      Object.assign(p, {
        bufferOptions:
          Platform.OS === 'ios'
            ? {
                preferredForwardBufferDuration: 2,
                waitsToMinimizeStalling: false,
              }
            : {
                preferredForwardBufferDuration: 4,
                waitsToMinimizeStalling: false,
                minBufferForPlayback: 0.4,
              },
      });
    } catch (e) {
      logger.debug('[CommunityReelVideo] player init warning:', e);
    }
  });

  useEffect(() => {
    try {
      player.muted = isMuted;
    } catch {
      /* player releasing */
    }
  }, [player, isMuted]);

  const { status } = useEvent(player, 'statusChange', {
    status: player.status,
    error: undefined as { message: string } | undefined,
  });

  const isReady = status === 'readyToPlay';
  const isLoading = !invalidSource && (status === 'loading' || status === 'idle');
  const hasError = !invalidSource && status === 'error';

  useEffect(() => {
    if (!player) return;
    const sub = player.addListener('playToEnd', () => {
      if (!mountedRef.current) return;
      setHasEnded(true);
      try {
        player.pause();
      } catch {
        /* ignore */
      }
    });
    return () => {
      sub?.remove?.();
    };
  }, [player]);

  const attemptPlay = useCallback(() => {
    if (!player || invalidSource || hasEnded) return;
    try {
      if (status !== 'readyToPlay') {
        if (player.playing) player.pause();
        return;
      }
      if (!player.playing) player.play();
    } catch {
      /* ignore transient release races */
    }
  }, [player, invalidSource, hasEnded, status]);

  useEffect(() => {
    attemptPlay();
  }, [attemptPlay]);

  useEffect(() => {
    if (invalidSource || hasEnded) return;
    const timer = setTimeout(() => attemptPlay(), Platform.OS === 'ios' ? 180 : 200);
    return () => clearTimeout(timer);
  }, [attemptPlay, invalidSource, hasEnded, reel.id]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'active') {
        setTimeout(() => attemptPlay(), 120);
      } else {
        try {
          if (player.playing) player.pause();
        } catch {
          /* ignore */
        }
      }
    });
    return () => sub.remove();
  }, [attemptPlay, player]);

  useEffect(() => {
    return () => {
      try {
        if (player.playing) player.pause();
      } catch {
        /* already released */
      }
    };
  }, [player]);

  // Refresh expired R2 signed URLs if needed
  useEffect(() => {
    if (!hasError) return;
    const isMux = activeUrl.includes('stream.mux.com') || activeUrl.includes('.m3u8');
    const isSigned = activeUrl.includes('X-Amz-Signature');
    if (!reel.id || isMux || !isSigned || signedRefreshAttempts.current >= 1) return;
    signedRefreshAttempts.current += 1;

    (async () => {
      try {
        const token = await getTokenRef.current();
        if (!token || !mountedRef.current) return;
        const res = await fetch(`${getApiUrl()}/reels/${reel.id}/signed-url`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok || !mountedRef.current) return;
        const json = await res.json();
        const nextUrl: string | undefined = json?.data?.signedUrl;
        if (nextUrl && !isInvalidVideoUrl(nextUrl) && mountedRef.current) {
          setActiveUrl(nextUrl);
          player.replace(buildVideoSource(nextUrl));
        }
      } catch {
        /* fallback poster stays clickable */
      }
    })();
  }, [hasError, activeUrl, player, reel.id]);

  // Record view once when inline playback starts
  useEffect(() => {
    if (!isReady || hasEnded || !reel.id) return;
    if (viewedInlineReelIds.has(reel.id) || viewRecordedForId.current === reel.id) return;
    viewRecordedForId.current = reel.id;
    (async () => {
      try {
        const token = await getTokenRef.current();
        if (!token) return;
        const res = await ReelsService.recordView(token, reel.id);
        if (res.ok) viewedInlineReelIds.add(reel.id);
      } catch {
        /* non-critical */
      }
    })();
  }, [isReady, hasEnded, reel.id]);

  useEffect(() => {
    if (!isLoading || isReady || hasEnded) {
      setShowSpinner(false);
      return;
    }
    const timer = setTimeout(() => setShowSpinner(true), 500);
    return () => clearTimeout(timer);
  }, [isLoading, isReady, hasEnded]);

  const handleReplay = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setHasEnded(false);
    try {
      player.currentTime = 0;
      player.play();
    } catch {
      /* ignore */
    }
  }, [player]);

  const handleMutePress = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onToggleMute();
  }, [onToggleMute]);

  const showPoster = Boolean(reel.thumbnail) && (!isReady || hasError || invalidSource);
  const frameBorderStyle = isDark ? styles.frameBorderDark : styles.frameBorderLight;

  return (
    <View style={[styles.frame, frameBorderStyle, { width, height }]}>
      {reel.thumbnail ? (
        <ExpoImage
          source={{ uri: reel.thumbnail }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          cachePolicy="memory-disk"
          priority={imagePriority}
          transition={0}
          pointerEvents="none"
        />
      ) : null}

      {!invalidSource && !hasError ? (
        <VideoView
          style={[StyleSheet.absoluteFill, showPoster ? styles.hiddenVideo : null]}
          player={player}
          contentFit="cover"
          nativeControls={false}
          allowsPictureInPicture={false}
        />
      ) : null}

      <LinearGradient
        colors={['rgba(0,0,0,0)', hasEnded ? 'rgba(0,0,0,0.88)' : 'rgba(0,0,0,0.42)']}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />

      {/* Tap video body -> open full-screen Reels feed starting at this Reel */}
      <Pressable
        onPress={onOpenReel}
        style={StyleSheet.absoluteFill}
        accessibilityRole="button"
        accessibilityLabel="Open reel"
      />

      {showSpinner && !hasEnded && !hasError ? (
        <View style={styles.centerOverlay} pointerEvents="none">
          <View style={styles.spinnerBadge}>
            <ActivityIndicator size="small" color="#FFFFFF" />
          </View>
        </View>
      ) : null}

      {hasEnded ? (
        <View style={styles.centerOverlay} pointerEvents="box-none">
          <Pressable
            onPress={handleReplay}
            hitSlop={10}
            style={styles.centerSurfaceBtn}
            accessibilityRole="button"
            accessibilityLabel="Replay video"
          >
            <ExpoImage source={CI.videoReplay} style={styles.iconReplay} contentFit="contain" />
          </Pressable>
        </View>
      ) : (
        <Pressable
          onPress={handleMutePress}
          hitSlop={10}
          style={styles.muteSurfaceBtn}
          accessibilityRole="button"
          accessibilityLabel={isMuted ? 'Unmute video' : 'Mute video'}
        >
          <ExpoImage
            source={isMuted ? CI.videoSoundOff : CI.videoSoundOn}
            style={styles.iconSound}
            contentFit="contain"
          />
        </Pressable>
      )}
    </View>
  );
}

function StaticPosterCard({
  reel,
  width,
  height,
  imagePriority,
  onOpenReel,
  onActivateInline,
}: {
  reel: CommunityReelAttachment;
  width: number;
  height: number;
  imagePriority: 'low' | 'normal' | 'high';
  onOpenReel: () => void;
  onActivateInline: () => void;
}) {
  const { isDark } = useCommunityTheme();
  const handlePlayInline = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onActivateInline();
  }, [onActivateInline]);

  return (
    <View style={[styles.frame, isDark ? styles.frameBorderDark : styles.frameBorderLight, { width, height }]}>
      {reel.thumbnail ? (
        <ExpoImage
          source={{ uri: reel.thumbnail }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          cachePolicy="memory-disk"
          priority={imagePriority}
          transition={100}
          recyclingKey={`reel-thumb-${reel.id}`}
          pointerEvents="none"
        />
      ) : null}

      <LinearGradient
        colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.88)']}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />

      <Pressable
        onPress={onOpenReel}
        style={StyleSheet.absoluteFill}
        accessibilityRole="button"
        accessibilityLabel="Open reel"
      />

      <View style={styles.centerOverlay} pointerEvents="box-none">
        <Pressable
          onPress={handlePlayInline}
          hitSlop={10}
          style={styles.centerSurfaceBtn}
          accessibilityRole="button"
          accessibilityLabel="Play video"
        >
          <ExpoImage source={CI.videoPlay} style={styles.iconPlay} contentFit="contain" />
        </Pressable>
      </View>
    </View>
  );
}

function CommunityReelVideoBase({
  reel,
  maxWidth,
  isActive,
  isMuted,
  imagePriority = 'normal',
  onOpenReel,
  onToggleMute,
  onActivateInline,
}: CommunityReelVideoProps) {
  const { width, height } = computeCommunityReelFrameSize(maxWidth);
  const [playerCrashed, setPlayerCrashed] = useState(false);

  useEffect(() => {
    setPlayerCrashed(false);
  }, [reel.id]);

  if (!isActive || playerCrashed) {
    return (
      <StaticPosterCard
        reel={reel}
        width={width}
        height={height}
        imagePriority={imagePriority}
        onOpenReel={onOpenReel}
        onActivateInline={onActivateInline}
      />
    );
  }

  return (
    <VideoErrorBoundary
      onError={(err) => {
        logger.warn('[CommunityReelVideo] Boundary caught player error:', err.message);
        setPlayerCrashed(true);
      }}
    >
      <ActiveInlineReelPlayer
        reel={reel}
        width={width}
        height={height}
        isMuted={isMuted}
        imagePriority={imagePriority}
        onOpenReel={onOpenReel}
        onToggleMute={onToggleMute}
      />
    </VideoErrorBoundary>
  );
}

export const CommunityReelVideo = memo(CommunityReelVideoBase);

const styles = StyleSheet.create({
  frame: {
    borderRadius: POST_REEL_RADIUS,
    overflow: 'hidden',
    backgroundColor: '#120A22',
    alignSelf: 'center',
  },
  frameBorderLight: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(75, 31, 163, 0.14)',
  },
  frameBorderDark: {
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.28)',
  },
  hiddenVideo: {
    opacity: 0.01,
  },
  centerOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerSurfaceBtn: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: 'rgba(9, 7, 19, 0.64)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  muteSurfaceBtn: {
    position: 'absolute',
    bottom: 12,
    right: 12,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(9, 7, 19, 0.64)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  spinnerBadge: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(9, 7, 19, 0.68)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconPlay: {
    width: 26,
    height: 26,
  },
  iconReplay: {
    width: 24,
    height: 24,
  },
  iconSound: {
    width: 22,
    height: 18,
  },
});
