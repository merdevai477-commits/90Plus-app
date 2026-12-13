import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '@clerk/clerk-expo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import {
  Archive,
  BellOff,
  ChevronLeft,
  ChevronRight,
  Flag,
  Search,
  ShieldBan,
  Trash2,
  Users,
  X,
} from 'lucide-react-native';

import { ChatAvatar } from '../../components/messages/ChatAvatar';
import { ChatUserBadges } from '../../components/messages/ChatUserBadges';
import { useMessagesTheme } from '../../components/messages/messagesTheme';
import { ReportChatModal } from '../../components/messages/ReportChatModal';
import { SwipeableConversationCard } from '../../components/messages/SwipeableConversationCard';
import { TAB_BAR_HEIGHT } from '../../components/navigation/liquidGlassTabBar.constants';
import {
  DmApiError,
  MessagesApi,
  type ClerkSearchUserDTO,
  type DmConversationDTO,
  type DmInboxFilter,
  type DmReportReasonKey,
} from '../../services/messagesApi';
import { toastManager } from '../../services/toastManager';
import { useTranslation } from '../../src/i18n';
import {
  getInitials,
  getPeerParticipant,
  isConversationBlocked,
  useMessagesStore,
} from '../../stores/useMessagesStore';
import { getAppFont } from '../../utils/fontSetup';

type FilterKind = DmInboxFilter | 'groups';

export default function MessagesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { language } = useTranslation();
  const isAr = language === 'ar';
  const { colors, isDark } = useMessagesTheme();

  const currentUserId = useMessagesStore((s) => s.currentUserId);
  const conversations = useMessagesStore((s) => s.conversations);
  const suggestedUsers = useMessagesStore((s) => s.suggestedUsers);
  const inboxCounts = useMessagesStore((s) => s.inboxCounts);
  const loadingInbox = useMessagesStore((s) => s.loadingInbox);
  const typingByConversation = useMessagesStore((s) => s.typingByConversation);
  const draftsByConversation = useMessagesStore((s) => s.draftsByConversation);
  const initSession = useMessagesStore((s) => s.initSession);
  const loadInbox = useMessagesStore((s) => s.loadInbox);
  const loadMoreInbox = useMessagesStore((s) => s.loadMoreInbox);
  const loadSuggestions = useMessagesStore((s) => s.loadSuggestions);
  const refreshInboxPresence = useMessagesStore((s) => s.refreshInboxPresence);
  const toggleMute = useMessagesStore((s) => s.toggleMute);
  const toggleArchive = useMessagesStore((s) => s.toggleArchive);
  const toggleBlock = useMessagesStore((s) => s.toggleBlock);
  const deleteConversation = useMessagesStore((s) => s.deleteConversation);
  const openOrCreateConversation = useMessagesStore((s) => s.openOrCreateConversation);
  const reportConversationAction = useMessagesStore((s) => s.reportConversation);
  const markRead = useMessagesStore((s) => s.markRead);

  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ClerkSearchUserDTO[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openingUserId, setOpeningUserId] = useState<string | null>(null);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [reportTargetId, setReportTargetId] = useState<string | null>(null);

  const getTokenRef = useRef(getToken);
  useEffect(() => {
    getTokenRef.current = getToken;
  }, [getToken]);

  useFocusEffect(
    useCallback(() => {
      if (!isLoaded || !isSignedIn) return;
      void initSession((opts) => getTokenRef.current(opts));
      void loadInbox(filter === 'groups' ? 'all' : filter);
      void loadSuggestions();
    }, [filter, initSession, isLoaded, isSignedIn, loadInbox, loadSuggestions]),
  );

  useEffect(() => {
    const trimmed = query.trim();
    if (!isSignedIn || trimmed.length < 2) {
      setSearchResults([]);
      setSearchingUsers(false);
      return;
    }
    let cancelled = false;
    setSearchingUsers(true);
    const timer = setTimeout(() => {
      void MessagesApi.searchUsers((opts) => getTokenRef.current(opts), trimmed, 10)
        .then((users) => {
          if (!cancelled) {
            setSearchResults(users.filter((u) => u.id !== currentUserId));
          }
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingUsers(false);
        });
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [currentUserId, isSignedIn, query]);

  const fonts = useMemo(
    () => ({
      regular: getAppFont(400, language),
      medium: getAppFont(500, language),
      semibold: getAppFont(600, language),
      bold: getAppFont(700, language),
    }),
    [language],
  );

  const archivedCount = inboxCounts.archivedConversations;
  const blockedCount = inboxCounts.blockedConversations;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return conversations.filter((c) => {
      const blocked = isConversationBlocked(c);
      const archived = c.myState.archived;
      if (filter === 'blocked') {
        if (!blocked) return false;
      } else if (filter === 'archived') {
        if (!archived || blocked) return false;
      } else if (filter === 'unread') {
        if (archived || blocked || c.unreadCount === 0) return false;
      } else if (filter === 'groups') {
        if (archived || blocked || c.type !== 'GROUP') return false;
      } else {
        if (archived || blocked) return false;
      }
      if (!q) return true;
      const peer = getPeerParticipant(c, currentUserId);
      return (
        (c.title ?? '').toLowerCase().includes(q) ||
        peer.displayName.toLowerCase().includes(q) ||
        peer.username.toLowerCase().includes(q) ||
        (c.lastMessage?.text ?? '').toLowerCase().includes(q)
      );
    });
  }, [conversations, currentUserId, filter, query]);

  const matchedNewUsers = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shownUserIds = new Set(
      filtered.map((c) => getPeerParticipant(c, currentUserId).userId).filter(Boolean),
    );

    if (!q) {
      // Show followers & following suggestions when on 'all' filter
      if (filter !== 'all') return [];
      return suggestedUsers
        .filter((u) => !shownUserIds.has(u.id))
        .slice(0, 12)
        .map((u) => ({
          id: u.id,
          username: u.username,
          displayName: u.displayName,
          avatar: u.avatar,
          bio: u.bio,
          isVerified: u.isVerified,
          isDeveloper: u.isDeveloper,
          favoriteTeam: u.favoriteTeam,
          badge: u.badge,
          isOnline: u.isOnline,
          relation: u.relation,
        }));
    }

    // When searching, match both local followers/following (works even for 1 char) + backend /clerk/search results
    const localSuggested = suggestedUsers
      .filter(
        (u) =>
          !shownUserIds.has(u.id) &&
          (u.displayName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q)),
      )
      .map((u) => ({
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        avatar: u.avatar,
        bio: u.bio,
        isVerified: u.isVerified,
        isDeveloper: u.isDeveloper,
        favoriteTeam: u.favoriteTeam,
        badge: u.badge,
        isOnline: u.isOnline,
        relation: u.relation,
      }));

    const seen = new Set(localSuggested.map((u) => u.id));
    const combined: Array<
      ClerkSearchUserDTO & {
        badge?: { key: string; accent: string } | null;
        isOnline?: boolean;
        relation?: 'mutual' | 'following' | 'follower';
      }
    > = [...localSuggested];

    for (const u of searchResults) {
      if (!shownUserIds.has(u.id) && !seen.has(u.id)) {
        seen.add(u.id);
        combined.push(u);
      }
    }
    return combined;
  }, [currentUserId, filter, filtered, query, searchResults, suggestedUsers]);

  const handleStartUserChat = useCallback(
    async (user: ClerkSearchUserDTO) => {
      if (openingUserId) return;
      setSelectedId(null);
      setOpeningUserId(user.id);
      try {
        const conversationId = await openOrCreateConversation(user.id);
        setQuery('');
        router.push({ pathname: '/messages/[id]', params: { id: conversationId } });
      } catch (err: unknown) {
        const msg =
          err instanceof DmApiError && err.code === 'DM_BLOCKED'
            ? isAr
              ? 'لا يمكن مراسلة هذا المستخدم'
              : 'Cannot message this user'
            : err instanceof DmApiError && err.code === 'DM_AGE_TIER_MISMATCH'
              ? isAr
                ? 'المراسلة غير متاحة بين الفئات العمرية المختلفة'
                : 'Messaging is restricted between different age tiers'
              : err instanceof DmApiError
                ? err.message
                : isAr
                  ? 'تعذر فتح المحادثة'
                  : 'Failed to start conversation';
        toastManager.showError(isAr ? 'خطأ' : 'Error', msg);
      } finally {
        setOpeningUserId(null);
      }
    },
    [isAr, openOrCreateConversation, openingUserId, router],
  );

  const selectedConversation = useMemo(
    () => conversations.find((c) => c.id === selectedId) ?? null,
    [conversations, selectedId],
  );
  const reportConversation = useMemo(
    () => conversations.find((c) => c.id === reportTargetId) ?? null,
    [conversations, reportTargetId],
  );

  const rowDir = isAr ? ('row-reverse' as const) : ('row' as const);
  const BackIcon = isAr ? ChevronRight : ChevronLeft;

  const handleCardPress = useCallback(
    (item: DmConversationDTO) => {
      if (selectedId) {
        setSelectedId((prev) => (prev === item.id ? null : item.id));
        return;
      }
      void markRead(item.id, item.lastSeq);
      router.push({ pathname: '/messages/[id]', params: { id: item.id } });
    },
    [markRead, router, selectedId],
  );

  const handleCardLongPress = useCallback((item: DmConversationDTO) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setSelectedId((prev) => (prev === item.id ? null : item.id));
  }, []);

  const handleMuteSelected = useCallback(() => {
    if (!selectedId) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    void toggleMute(selectedId).catch(() =>
      toastManager.showError(isAr ? 'خطأ' : 'Error', isAr ? 'فشل تحديث الكتم' : 'Failed to update mute'),
    );
    setSelectedId(null);
  }, [isAr, selectedId, toggleMute]);

  const handleArchiveSelected = useCallback(() => {
    const targetId = deleteTargetId ?? selectedId;
    if (!targetId) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    void toggleArchive(targetId).catch(() =>
      toastManager.showError(isAr ? 'خطأ' : 'Error', isAr ? 'فشل الأرشفة' : 'Failed to update archive'),
    );
    setSelectedId(null);
    setDeleteTargetId(null);
  }, [deleteTargetId, isAr, selectedId, toggleArchive]);

  const handleBlockSelected = useCallback(() => {
    if (!selectedId) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    void toggleBlock(selectedId).catch(() =>
      toastManager.showError(isAr ? 'خطأ' : 'Error', isAr ? 'فشل تحديث الحظر' : 'Failed to update block'),
    );
    setSelectedId(null);
  }, [isAr, selectedId, toggleBlock]);

  const handleConfirmDelete = useCallback(() => {
    const targetId = deleteTargetId ?? selectedId;
    if (!targetId) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    void deleteConversation(targetId).catch(() =>
      toastManager.showError(isAr ? 'خطأ' : 'Error', isAr ? 'فشل حذف المحادثة' : 'Failed to delete conversation'),
    );
    setSelectedId(null);
    setDeleteTargetId(null);
  }, [deleteConversation, deleteTargetId, isAr, selectedId]);

  const filterChips = useMemo(() => {
    const base: { key: FilterKind; label: string; count?: number }[] = [
      { key: 'all', label: isAr ? 'الكل' : 'All' },
      { key: 'unread', label: isAr ? 'غير مقروءة' : 'Unread', count: inboxCounts.unreadConversations },
      { key: 'groups', label: isAr ? 'الجروبات' : 'Groups' },
      { key: 'archived', label: isAr ? 'المؤرشفة' : 'Archived', count: archivedCount },
    ];
    if (blockedCount > 0) {
      base.push({ key: 'blocked', label: isAr ? 'المحظورين' : 'Blocked', count: blockedCount });
    }
    return base;
  }, [archivedCount, blockedCount, inboxCounts.unreadConversations, isAr]);

  const renderItem = useCallback(
    ({ item, index }: { item: DmConversationDTO; index: number }) => (
      <SwipeableConversationCard
        item={item}
        currentUserId={currentUserId}
        index={index}
        isAr={isAr}
        isSelected={item.id === selectedId}
        selectionActive={Boolean(selectedId)}
        isTyping={Boolean(typingByConversation[item.id])}
        draftText={draftsByConversation[item.id] ?? ''}
        fonts={fonts}
        onPress={handleCardPress}
        onLongPress={handleCardLongPress}
        onMute={(id) => {
          void toggleMute(id);
        }}
        onArchive={(id) => {
          void toggleArchive(id);
        }}
        onDelete={(id) => setDeleteTargetId(id)}
      />
    ),
    [
      currentUserId,
      draftsByConversation,
      fonts,
      handleCardLongPress,
      handleCardPress,
      isAr,
      selectedId,
      toggleArchive,
      toggleMute,
      typingByConversation,
    ],
  );

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle={colors.statusBar} />

      {/* Top Header — Clean title (no notification bell) or Selection Mode */}
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + 10,
            flexDirection: rowDir,
            backgroundColor: colors.bg,
          },
        ]}
      >
        {selectedConversation ? (
          <>
            <Pressable
              onPress={() => setSelectedId(null)}
              style={[styles.selectionBack, { flexDirection: rowDir }]}
              hitSlop={10}
            >
              <BackIcon size={24} color={colors.ink} />
              <Text style={[styles.selectionCount, { fontFamily: fonts.bold, color: colors.ink }]}>
                1
              </Text>
            </Pressable>

            <View style={[styles.selectionActions, { flexDirection: rowDir }]}>
              <Pressable
                onPress={handleMuteSelected}
                style={[styles.circleAction, { backgroundColor: colors.primarySoftBg }]}
                accessibilityLabel={isAr ? 'كتم' : 'Mute'}
              >
                <BellOff size={19} color={colors.primary} />
              </Pressable>
              <Pressable
                onPress={handleArchiveSelected}
                style={[styles.circleAction, { backgroundColor: colors.primarySoftBg }]}
                accessibilityLabel={isAr ? 'أرشفة' : 'Archive'}
              >
                <Archive size={19} color={colors.primary} />
              </Pressable>
              {selectedConversation.type !== 'GROUP' ? (
                <Pressable
                  onPress={handleBlockSelected}
                  style={[styles.circleAction, { backgroundColor: colors.dangerSoftBg }]}
                  accessibilityLabel={
                    isConversationBlocked(selectedConversation)
                      ? isAr
                        ? 'إلغاء الحظر'
                        : 'Unblock'
                      : isAr
                        ? 'حظر'
                        : 'Block'
                  }
                >
                  <ShieldBan size={19} color={colors.danger} />
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => {
                  setReportTargetId(selectedConversation.id);
                  setSelectedId(null);
                }}
                style={[styles.circleAction, { backgroundColor: colors.dangerSoftBg }]}
                accessibilityLabel={isAr ? 'إبلاغ' : 'Report'}
              >
                <Flag size={18} color={colors.danger} />
              </Pressable>
              <Pressable
                onPress={() => setDeleteTargetId(selectedId)}
                style={[styles.circleAction, { backgroundColor: colors.dangerSoftBg }]}
                accessibilityLabel={isAr ? 'حذف' : 'Delete'}
              >
                <Trash2 size={19} color={colors.danger} />
              </Pressable>
            </View>
          </>
        ) : (
          <View style={[styles.headerNormal, { flexDirection: rowDir, justifyContent: 'space-between', alignItems: 'center' }]}>
            <Text style={[styles.headerTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
              {isAr ? 'الرسائل' : 'Messages'}
            </Text>
            <Pressable
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                router.push('/messages/new-group');
              }}
              style={[styles.circleAction, { backgroundColor: colors.primarySoftBg }]}
              accessibilityLabel={isAr ? 'مجموعة جديدة' : 'New Group'}
            >
              <Users size={19} color={colors.primary} />
            </Pressable>
          </View>
        )}
      </View>

      {/* Search Bar */}
      <View style={styles.searchWrap}>
        <View
          style={[
            styles.searchBox,
            {
              flexDirection: rowDir,
              backgroundColor: colors.searchBg,
              borderColor: colors.cardBorder,
            },
            !isDark && styles.cardShadowLight,
          ]}
        >
          <Search size={18} color={colors.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={isAr ? 'ابحث عن مستخدم...' : 'Search user...'}
            placeholderTextColor={colors.subtle}
            style={[
              styles.searchInput,
              {
                fontFamily: fonts.regular,
                color: colors.ink,
                textAlign: isAr ? 'right' : 'left',
              },
            ]}
          />
          {query.length > 0 ? (
            <Pressable onPress={() => setQuery('')} hitSlop={8}>
              <X size={16} color={colors.muted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* Filter Chips */}
      <View style={[styles.filtersRow, { flexDirection: rowDir }]}>
        {filterChips.map((tab) => {
          const active = filter === tab.key;
          return (
            <Pressable
              key={tab.key}
              onPress={() => {
                setSelectedId(null);
                setFilter(tab.key);
              }}
              style={[
                styles.chip,
                {
                  flexDirection: rowDir,
                  backgroundColor: active ? colors.chipActiveBg : colors.chipIdleBg,
                },
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  {
                    fontFamily: fonts.semibold,
                    color: active ? colors.chipActiveText : colors.chipIdleText,
                  },
                ]}
              >
                {tab.label}
              </Text>
              {typeof tab.count === 'number' && tab.count > 0 ? (
                <View
                  style={[
                    styles.chipBadge,
                    {
                      backgroundColor: active ? 'rgba(255,255,255,0.24)' : colors.primary,
                    },
                  ]}
                >
                  <Text style={[styles.chipBadgeText, { fontFamily: fonts.bold }]}>
                    {tab.count}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </View>

      {/* Conversations List */}
      <Animated.FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={7}
        onEndReached={() => {
          void loadMoreInbox();
        }}
        onEndReachedThreshold={0.4}
        itemLayoutAnimation={LinearTransition.springify().damping(18).stiffness(220)}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 6,
          paddingBottom: insets.bottom + TAB_BAR_HEIGHT + 28,
          gap: 11,
        }}
        showsVerticalScrollIndicator={false}
        ListFooterComponent={
          searchingUsers ? (
            <View style={styles.empty}>
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : matchedNewUsers.length > 0 ? (
            <View style={styles.searchUsersSection}>
              <Text
                style={[
                  styles.searchUsersTitle,
                  {
                    fontFamily: fonts.bold,
                    color: colors.muted,
                    textAlign: isAr ? 'right' : 'left',
                  },
                ]}
              >
                {query.trim().length > 0
                  ? isAr
                    ? 'بدء محادثة جديدة'
                    : 'Start a new chat'
                  : isAr
                    ? 'اقتراحات للمحادثة'
                    : 'Suggested to chat'}
              </Text>
              {matchedNewUsers.map((user) => {
                const displayName = (user.displayName || user.username || 'User').trim();
                const relationLabel =
                  user.relation === 'mutual'
                    ? isAr
                      ? 'متابعة متبادلة'
                      : 'Mutual'
                    : user.relation === 'following'
                      ? isAr
                        ? 'تتابعه'
                        : 'Following'
                      : user.relation === 'follower'
                        ? isAr
                          ? 'يتابعك'
                          : 'Follows you'
                        : null;
                return (
                  <Pressable
                    key={user.id}
                    onPress={() => void handleStartUserChat(user)}
                    style={[
                      styles.userResultCard,
                      {
                        flexDirection: rowDir,
                        backgroundColor: colors.card,
                        borderColor: colors.cardBorder,
                      },
                      !isDark && styles.cardShadowLight,
                    ]}
                  >
                    <ChatAvatar
                      uri={user.avatar}
                      initials={getInitials(displayName)}
                      size={46}
                      isOnline={Boolean(user.isOnline)}
                      ringColor={colors.card}
                      fontFamily={fonts.bold}
                    />
                    <View style={[styles.userResultMeta, { alignItems: isAr ? 'flex-end' : 'flex-start' }]}>
                      <View style={[styles.userResultNameRow, { flexDirection: rowDir }]}>
                        <Text style={[styles.userResultName, { fontFamily: fonts.bold, color: colors.ink }]}>
                          {displayName}
                        </Text>
                        <ChatUserBadges user={user} isAr={isAr} size={15} />
                      </View>
                      <Text style={[styles.userResultStatus, { fontFamily: fonts.regular, color: colors.muted }]}>
                        {relationLabel ? `@${user.username} · ${relationLabel}` : `@${user.username}`}
                      </Text>
                    </View>
                    {openingUserId === user.id ? (
                      <ActivityIndicator size="small" color={colors.primary} />
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          ) : null
        }
        ListEmptyComponent={
          loadingInbox && conversations.length === 0 ? (
            <View style={styles.empty}>
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : matchedNewUsers.length > 0 ? null : (
            <View style={styles.empty}>
              <Text style={[styles.emptyText, { fontFamily: fonts.medium, color: colors.muted }]}>
                {filter === 'blocked'
                  ? isAr
                    ? 'لا يوجد مستخدمون محظورون'
                    : 'No blocked users'
                  : filter === 'groups'
                    ? isAr
                      ? 'لا توجد مجموعات بعد'
                      : 'No groups yet'
                    : filter === 'archived'
                    ? isAr
                      ? 'لا توجد محادثات مؤرشفة'
                      : 'No archived conversations'
                    : filter === 'unread'
                      ? isAr
                        ? 'كل المحادثات مقروءة'
                        : 'All conversations read'
                      : isAr
                        ? 'لا توجد محادثات مطابقة'
                        : 'No matching conversations'}
              </Text>
            </View>
          )
        }
      />

      {/* Delete Confirmation Modal */}
      <Modal
        visible={Boolean(deleteTargetId)}
        transparent
        animationType="fade"
        onRequestClose={() => setDeleteTargetId(null)}
      >
        <View style={[styles.modalOverlay, { backgroundColor: colors.modalBackdrop }]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setDeleteTargetId(null)}
          />
          <View style={[styles.modalCard, { backgroundColor: colors.modalBg }]}>
            <View style={[styles.modalIconWrap, { backgroundColor: colors.primarySoftBg }]}>
              <Trash2 size={30} color={colors.primary} />
            </View>
            <Text style={[styles.modalTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
              {isAr ? 'هل تريد حذف المحادثة؟' : 'Delete conversation?'}
            </Text>
            <Text style={[styles.modalBody, { fontFamily: fonts.regular, color: colors.muted }]}>
              {isAr
                ? 'بمجرد التأكيد، سيتم حذف المحادثة نهائيا.'
                : 'Once confirmed, this conversation will be permanently deleted.'}
            </Text>

            <View style={[styles.modalButtons, { flexDirection: rowDir }]}>
              <Pressable
                onPress={handleConfirmDelete}
                style={[styles.modalBtnPrimary, { backgroundColor: colors.dangerSoftBg }]}
              >
                <Trash2 size={16} color={colors.danger} />
                <Text style={[styles.modalBtnText, { fontFamily: fonts.bold, color: colors.danger }]}>
                  {isAr ? 'حذف' : 'Delete'}
                </Text>
              </Pressable>

              <Pressable
                onPress={handleArchiveSelected}
                style={[styles.modalBtnSecondary, { backgroundColor: colors.chipIdleBg }]}
              >
                <Archive size={16} color={colors.chipIdleText} />
                <Text style={[styles.modalBtnText, { fontFamily: fonts.bold, color: colors.chipIdleText }]}>
                  {isAr ? 'أرشفه' : 'Archive'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Report User Modal */}
      {reportConversation ? (
        <ReportChatModal
          visible={Boolean(reportConversation)}
          userName={getPeerParticipant(reportConversation, currentUserId).displayName}
          isAlreadyBlocked={isConversationBlocked(reportConversation)}
          isAr={isAr}
          fonts={fonts}
          onClose={() => setReportTargetId(null)}
          onSubmit={(reasonKey, alsoBlock) => {
            const targetId = reportConversation.id;
            setReportTargetId(null);
            void reportConversationAction(
              targetId,
              reasonKey as DmReportReasonKey,
              alsoBlock,
            )
              .then(() => {
                toastManager.showSuccess(
                  isAr ? 'تم إرسال البلاغ' : 'Report submitted',
                  isAr ? 'شكراً لمساعدتنا في الحفاظ على أمان المجتمع' : 'Thanks for keeping the community safe',
                );
              })
              .catch(() => {
                toastManager.showError(
                  isAr ? 'خطأ' : 'Error',
                  isAr ? 'فشل إرسال البلاغ' : 'Failed to submit report',
                );
              });
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    paddingHorizontal: 20,
    paddingBottom: 14,
    minHeight: 56,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerNormal: {
    flex: 1,
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: 28,
    fontWeight: '700',
  },
  selectionBack: {
    alignItems: 'center',
    gap: 10,
  },
  selectionCount: {
    fontSize: 20,
    fontWeight: '700',
  },
  selectionActions: {
    alignItems: 'center',
    gap: 8,
  },
  circleAction: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchWrap: {
    paddingHorizontal: 16,
    marginBottom: 14,
  },
  searchBox: {
    height: 48,
    borderRadius: 24,
    paddingHorizontal: 16,
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 0,
  },
  filtersRow: {
    paddingHorizontal: 16,
    marginBottom: 12,
    gap: 8,
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  chip: {
    paddingHorizontal: 15,
    paddingVertical: 8,
    borderRadius: 999,
    alignItems: 'center',
    gap: 6,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  chipBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipBadgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  card: {
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 14,
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
  },
  cardShadowLight: {
    shadowColor: '#8B5CF6',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 2,
  },
  cardContent: {
    flex: 1,
    gap: 4,
  },
  cardTopRow: {
    alignItems: 'center',
    gap: 6,
  },
  userName: {
    fontSize: 15,
    fontWeight: '700',
  },
  timeText: {
    fontSize: 11,
  },
  lastMsg: {
    fontSize: 13,
  },
  cardTrailing: {
    alignItems: 'center',
    gap: 8,
  },
  unreadBadge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  empty: {
    paddingTop: 64,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 15,
  },
  searchUsersSection: {
    marginTop: 6,
    gap: 10,
  },
  searchUsersTitle: {
    fontSize: 13,
    paddingHorizontal: 4,
  },
  userResultCard: {
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 13,
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
  },
  userResultMeta: {
    flex: 1,
    gap: 3,
  },
  userResultNameRow: {
    alignItems: 'center',
    gap: 6,
  },
  userResultName: {
    fontSize: 15,
  },
  userResultStatus: {
    fontSize: 12,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 28,
    paddingHorizontal: 22,
    paddingVertical: 26,
    alignItems: 'center',
    gap: 10,
  },
  modalIconWrap: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
  },
  modalBody: {
    fontSize: 13,
    textAlign: 'center',
    marginBottom: 10,
  },
  modalButtons: {
    width: '100%',
    gap: 10,
    marginTop: 4,
  },
  modalBtnPrimary: {
    flex: 1.4,
    height: 46,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  modalBtnSecondary: {
    flex: 1,
    height: 46,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  modalBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
});
