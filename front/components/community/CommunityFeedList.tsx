import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions, type ViewToken } from 'react-native';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useRouter } from 'expo-router';
import { ArrowUp, MessagesSquare, RefreshCw } from 'lucide-react-native';

import ImageViewerModal from '../common/ImageViewerModal';
import { communityApi, isReelCommunityPost, postImages, type CommunityPost } from '../../services/community.api';
import { useTranslation } from '../../src/i18n';
import { useReelUploadEventsStore } from '../../src/store/useReelUploadEventsStore';
import { getAppFont } from '../../utils/fontSetup';
import { prefetchImages } from '../../utils/prefetchImages';
import { useCommunityPosts, useCommunityToken, type CommunityFeedSource } from '../../hooks/community/useCommunityFeed';
import { REPORT_REASONS, usePostActions } from '../../hooks/community/usePostActions';
import { discardPending, retryPending, usePublishStore, type PendingPost } from '../../hooks/community/publishQueue';
import { communityKeys, findPost, updatePostEverywhere } from '../../hooks/community/communityCache';
import { ActionMenu, type ActionMenuItem } from './ActionMenu';
import { ConfirmSheet } from './ConfirmSheet';
import { CommentsSheet } from './CommentsSheet';
import { ReelCommentsSheet } from '../reels/ReelCommentsSheet';
import { FeedSkeleton } from './FeedSkeleton';
import { GhostPostCard } from './GhostPostCard';
import { PostCard } from './PostCard';
import { communityErrorMessage, formatRelativeTime, isContentRejection, isImageRejected } from './format';
import { useCommunityTheme } from '../../hooks/useCommunityTheme';

type Row = { type: 'ghost'; key: string; pending: PendingPost } | { type: 'post'; key: string; post: CommunityPost };

const CARD_PADDING = 24;
const MAX_CARD_WIDTH = 600;

/** Gutters scale with the screen and cards stop growing on tablets. */
export function useFeedMetrics() {
  const { width } = useWindowDimensions();
  return useMemo(() => {
    const gutter = Math.round(Math.min(24, Math.max(12, width * 0.045)));
    const cardWidth = Math.min(width - gutter * 2, MAX_CARD_WIDTH);
    const sidePad = Math.round((width - cardWidth) / 2);
    const contentWidth = Math.floor(cardWidth - CARD_PADDING * 2);
    return { width, sidePad, cardWidth, contentWidth, imageHeight: Math.round(contentWidth * 1.6) };
  }, [width]);
}

interface Props {
  source: CommunityFeedSource;
  header?: React.ReactElement | null;
  showPending?: boolean;
  topPadding?: number;
  bottomPadding?: number;
  onPostsCount?: (count: number | undefined) => void;
}

export function CommunityFeedList({ source, header, showPending = false, topPadding = 0, bottomPadding = 24, onPostsCount }: Props) {
  const { t, language } = useTranslation();
  const s = t.community;
  const isAr = language === 'ar';
  const { colors } = useCommunityTheme();
  const router = useRouter();
  const qc = useQueryClient();
  const getToken = useCommunityToken();
  const metrics = useFeedMetrics();
  const actions = usePostActions();
  const listRef = useRef<FlashListRef<Row>>(null);

  const feed = useCommunityPosts(source);
  const pending = usePublishStore((st) => st.pending);
  const [menuPost, setMenuPost] = useState<CommunityPost | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CommunityPost | null>(null);
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);
  const [sheetPostId, setSheetPostId] = useState<string | null>(null);
  const [reelCommentsPostId, setReelCommentsPostId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [isFeedFocused, setIsFeedFocused] = useState(true);
  const [activeReelPostId, setActiveReelPostId] = useState<string | null>(null);
  const [feedMuted, setFeedMuted] = useState(true);

  useEffect(() => {
    onPostsCount?.(feed.postsCount);
  }, [feed.postsCount, onPostsCount]);

  // Warm images and reel thumbnails for the first cards.
  useEffect(() => {
    const urls = feed.posts
      .slice(0, 6)
      .flatMap((p) => {
        const imgs = postImages(p).map((img) => img.url);
        if (p.reel?.thumbnail) imgs.push(p.reel.thumbnail);
        return imgs;
      })
      .filter((u): u is string => !!u);
    if (urls.length) void prefetchImages(urls);
  }, [feed.posts]);

  // Refresh community feed when a newly uploaded reel finishes Mux processing.
  const readyTick = useReelUploadEventsStore((st) => st.readyTick);
  useEffect(() => {
    if (readyTick === 0 || source.kind !== 'feed') return;
    void qc.invalidateQueries({ queryKey: communityKeys.feed });
  }, [qc, readyTick, source.kind]);

  useFocusEffect(
    useCallback(() => {
      setIsFeedFocused(true);
      return () => {
        setIsFeedFocused(false);
        setSheetPostId(null);
        setReelCommentsPostId(null);
        setViewerUrl(null);
      };
    }, []),
  );

  const viewabilityConfig = useRef({
    itemVisiblePercentThreshold: 60,
    minimumViewTime: 80,
  }).current;

  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<Row>[] }) => {
      const visibleReel = viewableItems.find(
        (v) => v.isViewable && v.item?.type === 'post' && isReelCommunityPost(v.item.post),
      );
      const nextId = visibleReel?.item?.type === 'post' ? visibleReel.item.post.id : null;
      setActiveReelPostId((prev) => (prev === nextId ? prev : nextId));
    },
    [],
  );

  const fonts = useMemo(
    () => ({ regular: getAppFont(400, language), medium: getAppFont(500, language), semibold: getAppFont(600, language) }),
    [language],
  );

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    if (showPending) for (const p of pending) out.push({ type: 'ghost', key: `g:${p.clientId}`, pending: p });
    for (const p of feed.posts) out.push({ type: 'post', key: p.id, post: p });
    return out;
  }, [feed.posts, pending, showPending]);

  const feedSort = source.kind === 'feed' ? (source.sort ?? 'latest') : null;
  // Ranked feeds don't start with the newest post, so the "new posts" check only makes sense on latest.
  const isLatestFeed = feedSort === 'latest';
  const newest = feed.posts[0];
  const peek = useQuery({
    queryKey: ['community', 'peek'],
    queryFn: () => communityApi.feedPeek(getToken),
    enabled: isLatestFeed && !!newest,
    refetchInterval: 45_000,
    refetchIntervalInBackground: false,
    staleTime: 40_000,
  });
  const hasNewPosts = useMemo(() => {
    const top = peek.data;
    if (!isLatestFeed || !top || !newest || top.id === newest.id || top.isMine) return false;
    return new Date(top.createdAt).getTime() > new Date(newest.createdAt).getTime();
  }, [isLatestFeed, newest, peek.data]);

  const showNewPosts = useCallback(async () => {
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
    await qc.resetQueries({ queryKey: ['community', 'feed'], exact: true });
  }, [qc]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (feedSort) await qc.resetQueries({ queryKey: communityKeys.feedSorted(feedSort), exact: true });
      else await feed.refetch();
    } finally {
      setRefreshing(false);
    }
  }, [feed, feedSort, qc]);

  const onEndReached = useCallback(() => {
    if (feed.hasNextPage && !feed.isFetchingNextPage && !feed.isError) void feed.fetchNextPage();
  }, [feed]);

  const onOpenImage = useCallback((p: CommunityPost, imageUrl?: string) => {
    const url = imageUrl ?? p.image?.url;
    if (url) setViewerUrl(url);
  }, []);
  const onComment = useCallback((p: CommunityPost) => {
    if (isReelCommunityPost(p)) setReelCommentsPostId(p.id);
    else setSheetPostId(p.id);
  }, []);
  const onMenu = useCallback((p: CommunityPost) => setMenuPost(p), []);
  const onShare = useCallback((p: CommunityPost) => void actions.share(p), [actions]);
  const onToggleReelMute = useCallback(() => setFeedMuted((prev) => !prev), []);
  const onActivateReel = useCallback((p: CommunityPost) => setActiveReelPostId(p.id), []);

  const ghostLabels = useMemo(
    () => ({ publishing: s.ghostUploading, failed: s.failedToPost, retry: s.retry, edit: s.edit, discard: s.discard }),
    [s],
  );

  const postCardLabels = useMemo(
    () => ({
      follow: s.follow,
      following: s.following,
      like: s.likeLabel,
      comment: s.commentLabel,
      share: s.shareLabel,
    }),
    [s],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: Row; index: number }) => {
      if (item.type === 'ghost') {
        const p = item.pending;
        const err = p.status === 'failed' ? p.error : null;
        const rejected = isContentRejection(err);
        return (
          <GhostPostCard
            pending={p}
            contentWidth={metrics.contentWidth}
            isAr={isAr}
            fonts={fonts}
            labels={ghostLabels}
            errorTitle={isImageRejected(err) ? s.imageRejectedTitle : null}
            errorText={err ? communityErrorMessage(err, s) : null}
            canRetry={!rejected}
            onRetry={() => retryPending(p.clientId)}
            onEdit={() => router.push({ pathname: '/community/compose', params: { restore: p.clientId } })}
            onDiscard={() => discardPending(p.clientId)}
          />
        );
      }
      const isReel = isReelCommunityPost(item.post);
      const canPlayInline =
        isReel &&
        isFeedFocused &&
        !sheetPostId &&
        !reelCommentsPostId &&
        !viewerUrl &&
        activeReelPostId === item.post.id;
      return (
        <PostCard
          post={item.post}
          contentWidth={metrics.contentWidth}
          isAr={isAr}
          timeLabel={formatRelativeTime(item.post.createdAt, s)}
          fonts={fonts}
          seeMore={s.seeMore}
          seeLess={s.seeLess}
          labels={postCardLabels}
          imagePriority={index < 3 ? 'high' : index < 8 ? 'normal' : 'low'}
          isReelActive={canPlayInline}
          isReelMuted={feedMuted}
          onLike={actions.toggleLike}
          onDoubleTapLike={actions.likeOnce}
          onComment={onComment}
          onShare={onShare}
          onMenu={onMenu}
          onOpenImage={onOpenImage}
          onProfile={actions.openProfile}
          onHashtag={actions.openHashtag}
          onMention={actions.openProfile}
          onFollow={actions.toggleFollow}
          onVote={actions.votePoll}
          onOpenReel={actions.openReel}
          onToggleReelMute={onToggleReelMute}
          onActivateReel={onActivateReel}
        />
      );
    },
    [
      actions,
      activeReelPostId,
      feedMuted,
      fonts,
      ghostLabels,
      isAr,
      isFeedFocused,
      metrics.contentWidth,
      onActivateReel,
      onComment,
      onMenu,
      onOpenImage,
      onShare,
      onToggleReelMute,
      postCardLabels,
      reelCommentsPostId,
      router,
      s,
      sheetPostId,
      viewerUrl,
    ],
  );

  const menuItems = useMemo<ActionMenuItem[]>(() => {
    const p = menuPost;
    if (!p) return [];
    const items: ActionMenuItem[] = [];
    const isReel = isReelCommunityPost(p);
    if (p.isMine) {
      if (!isReel) {
        items.push({
          key: 'edit',
          label: s.editText,
          onPress: () => router.push({ pathname: '/community/compose', params: { edit: p.id } }),
        });
        items.push({
          key: 'photo',
          label: p.image ? s.changePhoto : s.addPhoto,
          onPress: () => router.push({ pathname: '/community/compose', params: { edit: p.id, photo: '1' } }),
        });
      }
      if (p.content) items.push({ key: 'copy', label: s.copyText, onPress: () => void actions.copyText(p.content) });
      items.push({ key: 'delete', label: s.delete, destructive: true, onPress: () => setDeleteTarget(p) });
    } else {
      if (p.content) items.push({ key: 'copy', label: s.copyText, onPress: () => void actions.copyText(p.content) });
      items.push({
        key: 'report',
        label: s.reportPost,
        destructive: true,
        onPress: () => actions.askReport(isReel ? 'reel' : 'post', p.id),
      });
    }
    return items;
  }, [actions, menuPost, router, s]);

  const sheetPost = sheetPostId ? (feed.posts.find((p) => p.id === sheetPostId) ?? findPost(qc, sheetPostId) ?? null) : null;
  const reelSheetPost = reelCommentsPostId
    ? (feed.posts.find((p) => p.id === reelCommentsPostId) ?? findPost(qc, reelCommentsPostId) ?? null)
    : null;

  const listHeader = useMemo(
    () => (
      <View>
        {header}
        {feed.isLoading && <FeedSkeleton isAr={isAr} imageHeight={metrics.imageHeight} />}
      </View>
    ),
    [feed.isLoading, header, isAr, metrics.imageHeight],
  );

  const empty =
    feed.isLoading ? null : feed.isError ? (
      <View style={styles.state}>
        <RefreshCw size={36} color={colors.accentDeep} />
        <Text style={[styles.stateTitle, { fontFamily: fonts.semibold, color: colors.textStrong }]}>{s.errorTitle}</Text>
        <Text style={[styles.stateBody, { fontFamily: fonts.regular, color: colors.muted }]}>
          {communityErrorMessage(feed.error, s)}
        </Text>
        <Pressable onPress={() => void feed.refetch()} style={[styles.stateBtn, { backgroundColor: colors.accent }]}>
          <Text style={[styles.stateBtnText, { fontFamily: fonts.semibold }]}>{s.tryAgain}</Text>
        </Pressable>
      </View>
    ) : (
      <View style={styles.state}>
        <MessagesSquare size={40} color={colors.accentDeep} />
        <Text style={[styles.stateTitle, { fontFamily: fonts.semibold, color: colors.textStrong }]}>{s.emptyTitle}</Text>
        <Text style={[styles.stateBody, { fontFamily: fonts.regular, color: colors.muted }]}>{s.emptyBody}</Text>
      </View>
    );

  return (
    <View style={styles.root}>
      <FlashList
        ref={listRef}
        data={rows}
        renderItem={renderItem}
        keyExtractor={(r) => r.key}
        getItemType={(r) =>
          r.type === 'ghost'
            ? 'ghost'
            : isReelCommunityPost(r.post)
              ? 'post-reel'
              : r.post.kind === 'TEAM_POLL'
                ? 'post-poll'
                : postImages(r.post).length
                  ? 'post-image'
                  : 'post-text'
        }
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={viewabilityConfig}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={empty}
        ListFooterComponent={
          feed.isFetchingNextPage ? (
            <ActivityIndicator style={{ marginVertical: 22 }} color={colors.accentSoft} />
          ) : feed.isError && rows.length > 0 ? (
            <Pressable
              onPress={() => void feed.fetchNextPage()}
              style={[styles.stateBtn, { alignSelf: 'center', marginVertical: 18, backgroundColor: colors.accent }]}
            >
              <Text style={[styles.stateBtnText, { fontFamily: fonts.semibold }]}>{s.tryAgain}</Text>
            </Pressable>
          ) : null
        }
        ItemSeparatorComponent={Separator}
        contentContainerStyle={{ paddingHorizontal: metrics.sidePad, paddingTop: topPadding, paddingBottom: bottomPadding }}
        onEndReached={onEndReached}
        onEndReachedThreshold={1.2}
        refreshing={refreshing}
        onRefresh={onRefresh}
        maintainVisibleContentPosition={{ autoscrollToTopThreshold: 120 }}
        drawDistance={metrics.imageHeight * 2}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      />

      {hasNewPosts && (
        <Animated.View entering={FadeInUp.springify().damping(16)} exiting={FadeOutUp.duration(160)} style={styles.pillWrap} pointerEvents="box-none">
          <Pressable
            onPress={() => void showNewPosts()}
            style={[styles.pill, { backgroundColor: colors.accent, shadowColor: colors.accent }]}
            accessibilityRole="button"
          >
            <ArrowUp size={16} color="#FFF" />
            <Text style={[styles.pillText, { fontFamily: fonts.semibold }]}>{s.newPosts}</Text>
          </Pressable>
        </Animated.View>
      )}

      <ActionMenu visible={!!menuPost} items={menuItems} cancelLabel={s.cancel} onClose={() => setMenuPost(null)} fontFamily={fonts.semibold} />
      <ActionMenu
        visible={!!actions.reportPrompt}
        title={s.reportTitle}
        items={REPORT_REASONS.map((reason) => ({
          key: reason,
          label: s.reportReasons[reason],
          destructive: reason === 'HARASSMENT' || reason === 'INAPPROPRIATE',
          onPress: () => actions.pickReportReason(reason),
        }))}
        cancelLabel={s.cancel}
        onClose={actions.closeReport}
        fontFamily={fonts.semibold}
      />
      <ConfirmSheet
        visible={!!deleteTarget}
        title={s.deletePostTitle}
        body={s.deleteBody}
        confirmLabel={s.delete}
        cancelLabel={s.cancel}
        fontFamily={fonts.semibold}
        onConfirm={() => {
          if (deleteTarget) void actions.performDelete(deleteTarget);
        }}
        onClose={() => setDeleteTarget(null)}
      />
      <ImageViewerModal visible={!!viewerUrl} imageUrl={viewerUrl ?? ''} onClose={() => setViewerUrl(null)} />
      <CommentsSheet post={sheetPost} onClose={() => setSheetPostId(null)} />
      <ReelCommentsSheet
        reelId={reelSheetPost?.reel?.id ?? null}
        canModerate={reelSheetPost?.isMine}
        onClose={() => setReelCommentsPostId(null)}
        onAdded={() => {
          if (reelSheetPost) {
            updatePostEverywhere(qc, reelSheetPost.id, (p) => ({ ...p, commentsCount: p.commentsCount + 1 }));
          }
        }}
        onRemoved={() => {
          if (reelSheetPost) {
            updatePostEverywhere(qc, reelSheetPost.id, (p) => ({
              ...p,
              commentsCount: Math.max(0, p.commentsCount - 1),
            }));
          }
        }}
      />
    </View>
  );
}

function Separator() {
  const { isDark } = useCommunityTheme();
  return <View style={{ height: isDark ? 14 : 16 }} />;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  state: {
    alignItems: 'center',
    paddingHorizontal: 28,
    paddingTop: 56,
    gap: 10,
  },
  stateTitle: {
    fontSize: 17,
    fontWeight: '600',
    textAlign: 'center',
  },
  stateBody: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  stateBtn: {
    marginTop: 8,
    paddingHorizontal: 22,
    paddingVertical: 10,
    borderRadius: 999,
  },
  stateBtnText: {
    color: '#FFF',
    fontSize: 14,
    fontWeight: '600',
  },
  pillWrap: {
    position: 'absolute',
    top: 12,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 999,
    shadowOpacity: 0.5,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  pillText: {
    color: '#FFF',
    fontSize: 13,
    fontWeight: '600',
  },
});
