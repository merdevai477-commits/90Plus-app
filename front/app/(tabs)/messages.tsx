import React, { useCallback, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';
import { useRouter } from 'expo-router';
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
  X,
} from 'lucide-react-native';

import { ChatAvatar } from '../../components/messages/ChatAvatar';
import { ChatUserBadges } from '../../components/messages/ChatUserBadges';
import { useMessagesTheme } from '../../components/messages/messagesTheme';
import {
  MOCK_SUGGESTED_USERS,
  useMockMessagesStore,
  type MockChatUser,
  type MockConversation,
} from '../../components/messages/mockMessagesStore';
import { ReportChatModal } from '../../components/messages/ReportChatModal';
import { SwipeableConversationCard } from '../../components/messages/SwipeableConversationCard';
import { TAB_BAR_HEIGHT } from '../../components/navigation/liquidGlassTabBar.constants';
import { toastManager } from '../../services/toastManager';
import { useTranslation } from '../../src/i18n';
import { getAppFont } from '../../utils/fontSetup';

type FilterKind = 'all' | 'unread' | 'archived' | 'blocked';

export default function MessagesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { language } = useTranslation();
  const isAr = language === 'ar';
  const { colors, isDark } = useMessagesTheme();

  const conversations = useMockMessagesStore((s) => s.conversations);
  const typingByConversation = useMockMessagesStore((s) => s.typingByConversation);
  const draftsByConversation = useMockMessagesStore((s) => s.draftsByConversation);
  const toggleMute = useMockMessagesStore((s) => s.toggleMute);
  const toggleArchive = useMockMessagesStore((s) => s.toggleArchive);
  const toggleBlock = useMockMessagesStore((s) => s.toggleBlock);
  const deleteConversation = useMockMessagesStore((s) => s.deleteConversation);
  const startOrOpenConversation = useMockMessagesStore((s) => s.startOrOpenConversation);
  const markRead = useMockMessagesStore((s) => s.markRead);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterKind>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [reportTargetId, setReportTargetId] = useState<string | null>(null);

  const fonts = useMemo(
    () => ({
      regular: getAppFont(400, language),
      medium: getAppFont(500, language),
      semibold: getAppFont(600, language),
      bold: getAppFont(700, language),
    }),
    [language],
  );

  const archivedCount = useMemo(
    () => conversations.filter((c) => c.archived && !c.blocked).length,
    [conversations],
  );

  const blockedCount = useMemo(
    () => conversations.filter((c) => c.blocked).length,
    [conversations],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return conversations.filter((c) => {
      if (filter === 'blocked') {
        if (!c.blocked) return false;
      } else if (filter === 'archived') {
        if (!c.archived || c.blocked) return false;
      } else if (filter === 'unread') {
        if (c.archived || c.blocked || c.unreadCount === 0) return false;
      } else {
        if (c.archived || c.blocked) return false;
      }
      if (!q) return true;
      return (
        c.user.name.toLowerCase().includes(q) ||
        c.lastMessage.toLowerCase().includes(q)
      );
    });
  }, [conversations, filter, query]);

  const matchedNewUsers = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const shownUserIds = new Set(filtered.map((c) => c.user.id));
    return MOCK_SUGGESTED_USERS.filter(
      (u) => !shownUserIds.has(u.id) && u.name.toLowerCase().includes(q),
    );
  }, [filtered, query]);

  const handleStartUserChat = useCallback(
    (user: MockChatUser) => {
      setSelectedId(null);
      setQuery('');
      const conversationId = startOrOpenConversation(user);
      router.push({ pathname: '/messages/[id]', params: { id: conversationId } });
    },
    [router, startOrOpenConversation],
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
    (item: MockConversation) => {
      if (selectedId) {
        setSelectedId((prev) => (prev === item.id ? null : item.id));
        return;
      }
      markRead(item.id);
      router.push({ pathname: '/messages/[id]', params: { id: item.id } });
    },
    [markRead, router, selectedId],
  );

  const handleCardLongPress = useCallback((item: MockConversation) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setSelectedId((prev) => (prev === item.id ? null : item.id));
  }, []);

  const handleMuteSelected = useCallback(() => {
    if (!selectedId) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    toggleMute(selectedId);
    setSelectedId(null);
  }, [selectedId, toggleMute]);

  const handleArchiveSelected = useCallback(() => {
    const targetId = deleteTargetId ?? selectedId;
    if (!targetId) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    toggleArchive(targetId);
    setSelectedId(null);
    setDeleteTargetId(null);
  }, [deleteTargetId, selectedId, toggleArchive]);

  const handleBlockSelected = useCallback(() => {
    if (!selectedId) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    toggleBlock(selectedId);
    setSelectedId(null);
  }, [selectedId, toggleBlock]);

  const handleConfirmDelete = useCallback(() => {
    const targetId = deleteTargetId ?? selectedId;
    if (!targetId) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    deleteConversation(targetId);
    setSelectedId(null);
    setDeleteTargetId(null);
  }, [deleteConversation, deleteTargetId, selectedId]);

  const filterChips = useMemo(() => {
    const base: { key: FilterKind; label: string; count?: number }[] = [
      { key: 'all', label: isAr ? 'الكل' : 'All' },
      { key: 'unread', label: isAr ? 'غير مقروءة' : 'Unread' },
      { key: 'archived', label: isAr ? 'المؤرشفة' : 'Archived', count: archivedCount },
    ];
    if (blockedCount > 0) {
      base.push({ key: 'blocked', label: isAr ? 'المحظورين' : 'Blocked', count: blockedCount });
    }
    return base;
  }, [archivedCount, blockedCount, isAr]);

  const renderItem = useCallback(
    ({ item, index }: { item: MockConversation; index: number }) => (
      <SwipeableConversationCard
        item={item}
        index={index}
        isAr={isAr}
        isSelected={item.id === selectedId}
        selectionActive={Boolean(selectedId)}
        isTyping={Boolean(typingByConversation[item.id])}
        draftText={draftsByConversation[item.id] ?? ''}
        fonts={fonts}
        onPress={handleCardPress}
        onLongPress={handleCardLongPress}
        onMute={toggleMute}
        onArchive={toggleArchive}
        onDelete={(id) => setDeleteTargetId(id)}
      />
    ),
    [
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
              <Pressable
                onPress={handleBlockSelected}
                style={[styles.circleAction, { backgroundColor: colors.dangerSoftBg }]}
                accessibilityLabel={
                  selectedConversation.blocked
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
          <View style={[styles.headerNormal, { flexDirection: rowDir }]}>
            <Text style={[styles.headerTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
              {isAr ? 'الرسائل' : 'Messages'}
            </Text>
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
        itemLayoutAnimation={LinearTransition.springify().damping(18).stiffness(220)}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 6,
          paddingBottom: insets.bottom + TAB_BAR_HEIGHT + 28,
          gap: 11,
        }}
        showsVerticalScrollIndicator={false}
        ListFooterComponent={
          matchedNewUsers.length > 0 ? (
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
                {isAr ? 'بدء محادثة جديدة' : 'Start a new chat'}
              </Text>
              {matchedNewUsers.map((user) => (
                <Pressable
                  key={user.id}
                  onPress={() => handleStartUserChat(user)}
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
                    initials={user.initials}
                    size={46}
                    isOnline={user.isOnline}
                    ringColor={colors.card}
                    fontFamily={fonts.bold}
                  />
                  <View style={[styles.userResultMeta, { alignItems: isAr ? 'flex-end' : 'flex-start' }]}>
                    <View style={[styles.userResultNameRow, { flexDirection: rowDir }]}>
                      <Text style={[styles.userResultName, { fontFamily: fonts.bold, color: colors.ink }]}>
                        {user.name}
                      </Text>
                      <ChatUserBadges user={user} isAr={isAr} size={15} />
                    </View>
                    <Text style={[styles.userResultStatus, { fontFamily: fonts.regular, color: colors.muted }]}>
                      {isAr ? user.statusTextAr : user.statusTextEn}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </View>
          ) : null
        }
        ListEmptyComponent={
          matchedNewUsers.length > 0 ? null : (
            <View style={styles.empty}>
              <Text style={[styles.emptyText, { fontFamily: fonts.medium, color: colors.muted }]}>
                {filter === 'blocked'
                  ? isAr
                    ? 'لا يوجد مستخدمون محظورون'
                    : 'No blocked users'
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
          userName={reportConversation.user.name}
          isAlreadyBlocked={reportConversation.blocked}
          isAr={isAr}
          fonts={fonts}
          onClose={() => setReportTargetId(null)}
          onSubmit={(_reasonKey, alsoBlock) => {
            const targetId = reportConversation.id;
            const wasBlocked = reportConversation.blocked;
            setReportTargetId(null);
            if (alsoBlock && !wasBlocked) {
              toggleBlock(targetId);
            }
            toastManager.showSuccess(
              isAr ? 'تم إرسال البلاغ' : 'Report submitted',
              isAr ? 'شكراً لمساعدتنا في الحفاظ على أمان المجتمع' : 'Thanks for keeping the community safe',
            );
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
