import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useAuth } from '@clerk/clerk-expo';
import * as Clipboard from 'expo-clipboard';
import { BlurTargetView, BlurView } from 'expo-blur';
import * as Haptics from 'expo-haptics';
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  FadeOutDown,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Archive,
  ArrowDown,
  BellOff,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Flag,
  MoreVertical,
  Pencil,
  Reply,
  Send,
  Users,
  Shield,
  ShieldBan,
  Smile,
  Trash2,
  Trophy,
  User as UserIcon,
  X,
} from 'lucide-react-native';

import { KeyboardDock } from '../../components/community/KeyboardDock';
import { ChatAvatar } from '../../components/messages/ChatAvatar';
import { ChatUserBadges } from '../../components/messages/ChatUserBadges';
import { ChatWallpaperPattern } from '../../components/messages/ChatWallpaperPattern';
import { ReportChatModal } from '../../components/messages/ReportChatModal';
import {
  FocusedBubbleSpotlight,
  MessageBubbleItem,
  REACTION_EMOJIS,
  TypingIndicatorBubble,
  type BubbleAnchor,
} from '../../components/messages/MessageBubbleItem';
import { useMessagesTheme } from '../../components/messages/messagesTheme';
import { useKeyboardHeight } from '../../hooks/community/useKeyboardHeight';
import { dmSocketClient } from '../../services/dmSocketClient';
import {
  DmApiError,
  type DmReplyRefDTO,
  type DmReportReasonKey,
} from '../../services/messagesApi';
import { toastManager } from '../../services/toastManager';
import { useTranslation } from '../../src/i18n';
import {
  computeMessageStatus,
  formatDayDividerLabel,
  formatPresenceText,
  getCalendarDayKey,
  getInitials,
  getPeerParticipant,
  isConversationBlocked,
  useMessagesStore,
  type ClientDmMessage,
} from '../../stores/useMessagesStore';
import { getAppFont } from '../../utils/fontSetup';
import { isKeyboardControllerActive } from '../../utils/keyboardControllerSafe';

const QUICK_EMOJIS = ['🔥', '👀', '👏', '⚽', '❤️', '😂', '🏆', '💪'];
const REACTION_BAR_HEIGHT = 50;
const ACTION_MENU_ESTIMATED_HEIGHT = 196;
const MAX_MESSAGE_LENGTH = 4000;
const EMPTY_MESSAGES: ClientDmMessage[] = [];

interface MessageContextState {
  message: ClientDmMessage;
  anchor: BubbleAnchor;
}

/** Spring-pop animated emoji button inside the floating reaction bar */
function ReactionEmojiButton({
  emoji,
  active,
  activeBg,
  onSelect,
}: {
  emoji: string;
  active: boolean;
  activeBg: string;
  onSelect: () => void;
}) {
  const scale = useSharedValue(1);
  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const handlePress = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    scale.value = withSpring(1.38, { damping: 9, stiffness: 420 }, () => {
      scale.value = withSpring(1, { damping: 12, stiffness: 320 });
    });
    setTimeout(onSelect, 95);
  };

  return (
    <Animated.View style={animStyle}>
      <Pressable
        onPress={handlePress}
        style={[
          styles.reactionBarItem,
          active && { backgroundColor: activeBg },
        ]}
      >
        <Text style={styles.reactionBarEmoji}>{emoji}</Text>
      </Pressable>
    </Animated.View>
  );
}

export default function ChatRoomScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { getToken, isLoaded, isSignedIn } = useAuth();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const { id: rawId } = useLocalSearchParams<{ id?: string }>();
  const conversationId = typeof rawId === 'string' ? rawId : '';
  const { language } = useTranslation();
  const isAr = language === 'ar';
  const { colors, isDark } = useMessagesTheme();
  const keyboardHeight = useKeyboardHeight(true);

  const currentUserId = useMessagesStore((s) => s.currentUserId);
  const conversation = useMessagesStore((s) =>
    s.conversations.find((c) => c.id === conversationId),
  );
  const messages = useMessagesStore(
    (s) => s.messagesByConversation[conversationId] ?? EMPTY_MESSAGES,
  );
  const hasMoreBefore = useMessagesStore((s) => Boolean(s.hasMoreBeforeByConv[conversationId]));
  const loadingMessages = useMessagesStore((s) => Boolean(s.loadingMessagesByConv[conversationId]));
  const isTyping = useMessagesStore((s) => Boolean(s.typingByConversation[conversationId]));
  const savedDraft = useMessagesStore((s) => s.draftsByConversation[conversationId] ?? '');
  const initSession = useMessagesStore((s) => s.initSession);
  const enterRoom = useMessagesStore((s) => s.enterRoom);
  const leaveRoom = useMessagesStore((s) => s.leaveRoom);
  const loadOlderMessages = useMessagesStore((s) => s.loadOlderMessages);
  const loadMessagesAround = useMessagesStore((s) => s.loadMessagesAround);
  const setStoreDraft = useMessagesStore((s) => s.setDraft);
  const sendMessage = useMessagesStore((s) => s.sendMessage);
  const retryMessage = useMessagesStore((s) => s.retryMessage);
  const editMessage = useMessagesStore((s) => s.editMessage);
  const deleteMessage = useMessagesStore((s) => s.deleteMessage);
  const toggleReaction = useMessagesStore((s) => s.toggleReaction);
  const toggleMute = useMessagesStore((s) => s.toggleMute);
  const toggleArchive = useMessagesStore((s) => s.toggleArchive);
  const toggleBlock = useMessagesStore((s) => s.toggleBlock);
  const reportConversation = useMessagesStore((s) => s.reportConversation);

  const [draft, setDraft] = useState(savedDraft);
  const [contextTarget, setContextTarget] = useState<MessageContextState | null>(null);
  const [editingTarget, setEditingTarget] = useState<{
    message: ClientDmMessage;
    isLastInGroup: boolean;
  } | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editEmojiOpen, setEditEmojiOpen] = useState(false);
  const [replyTarget, setReplyTarget] = useState<DmReplyRefDTO | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileSheetOpen, setProfileSheetOpen] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reactionDetailMsgId, setReactionDetailMsgId] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [composerHeight, setComposerHeight] = useState(68);
  const [initialUnreadCount] = useState(() => conversation?.unreadCount ?? 0);
  const lastTypingSentAt = useRef(0);
  const typingStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const getTokenRef = useRef(getToken);
  useEffect(() => {
    getTokenRef.current = getToken;
  }, [getToken]);

  useEffect(() => {
    if (!conversationId || !isLoaded || !isSignedIn) return;
    void initSession((opts) => getTokenRef.current(opts));
    void enterRoom(conversationId);
    return () => {
      if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
      dmSocketClient.emitTypingStop(conversationId);
      leaveRoom(conversationId);
    };
  }, [conversationId, enterRoom, initSession, isLoaded, isSignedIn, leaveRoom]);

  useEffect(() => {
    if (!conversationId) return;
    setStoreDraft(conversationId, draft);
  }, [conversationId, draft, setStoreDraft]);

  const handleDraftChange = useCallback(
    (text: string) => {
      setDraft(text);
      if (!conversationId || !conversation?.canSend) return;
      if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
      if (!text.trim()) {
        dmSocketClient.emitTypingStop(conversationId);
        return;
      }
      const now = Date.now();
      if (now - lastTypingSentAt.current >= 1500) {
        lastTypingSentAt.current = now;
        dmSocketClient.emitTypingStart(conversationId);
      }
      typingStopTimer.current = setTimeout(() => {
        dmSocketClient.emitTypingStop(conversationId);
      }, 3000);
    },
    [conversation?.canSend, conversationId],
  );

  const rootRef = useRef<View>(null);
  const blurTargetRef = useRef<View>(null);
  const listRef = useRef<FlatList<ClientDmMessage>>(null);
  const inputRef = useRef<TextInput>(null);
  const editInputRef = useRef<TextInput>(null);
  const sendScale = useSharedValue(1);

  const fonts = useMemo(
    () => ({
      regular: getAppFont(400, language),
      medium: getAppFont(500, language),
      semibold: getAppFont(600, language),
      bold: getAppFont(700, language),
    }),
    [language],
  );

  const peer = useMemo(
    () => (conversation ? getPeerParticipant(conversation, currentUserId) : null),
    [conversation, currentUserId],
  );
  const blocked = conversation ? isConversationBlocked(conversation) : false;

  const scrollToBottom = useCallback((animated = true) => {
    requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({ animated });
    });
  }, []);

  // Keep latest messages pinned above the keyboard when it opens
  useEffect(() => {
    if (keyboardHeight > 0) {
      const t1 = setTimeout(() => scrollToBottom(true), 60);
      const t2 = setTimeout(() => scrollToBottom(true), 220);
      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
      };
    }
  }, [keyboardHeight, scrollToBottom]);

  useEffect(() => {
    if (isTyping) scrollToBottom(true);
  }, [isTyping, scrollToBottom]);

  const contextInfo = useMemo(() => {
    if (!contextTarget) return null;
    const idx = messages.findIndex((m) => m.id === contextTarget.message.id);
    if (idx < 0) return null;
    const message = messages[idx];
    const next = messages[idx + 1];
    return {
      message,
      isLastInGroup: !next || next.senderId !== message.senderId,
    };
  }, [contextTarget, messages]);
  const contextMessage = contextInfo?.message ?? null;
  const reactionDetailMsg = useMemo(() => {
    if (!reactionDetailMsgId) return null;
    return messages.find((m) => m.id === reactionDetailMsgId) ?? null;
  }, [messages, reactionDetailMsgId]);

  const unreadDividerIndex = useMemo(() => {
    if (initialUnreadCount <= 0) return -1;
    const total = messages.length;
    if (total === 0) return -1;
    return Math.max(0, total - initialUnreadCount);
  }, [initialUnreadCount, messages.length]);

  const rowDir = isAr ? ('row-reverse' as const) : ('row' as const);
  const BackIcon = isAr ? ChevronRight : ChevronLeft;

  const handleBack = useCallback(() => {
    if (editingTarget) {
      setEditingTarget(null);
      setEditDraft('');
      setEditEmojiOpen(false);
      Keyboard.dismiss();
      return;
    }
    if (contextTarget) {
      setContextTarget(null);
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/messages');
  }, [contextTarget, editingTarget, router]);

  const pulseSendButton = useCallback(() => {
    sendScale.value = withSpring(0.84, { damping: 10, stiffness: 360 }, () => {
      sendScale.value = withSpring(1, { damping: 12, stiffness: 320 });
    });
  }, [sendScale]);

  const sendBtnStyle = useAnimatedStyle(() => ({
    transform: [{ scale: sendScale.value }],
  }));

  const handleSend = useCallback(() => {
    const trimmed = draft.trim();
    if (!trimmed || !conversationId || !conversation?.canSend) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    pulseSendButton();
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    dmSocketClient.emitTypingStop(conversationId);

    const currentReply = replyTarget;
    setReplyTarget(null);
    setDraft('');
    setEmojiOpen(false);
    setTimeout(() => scrollToBottom(true), 80);

    void sendMessage(conversationId, trimmed, currentReply).catch((err: unknown) => {
      if (err instanceof DmApiError && err.status === 429) {
        const sec = err.retryAfterSec ?? 10;
        toastManager.showError(
          isAr ? 'تم تجاوز الحد' : 'Rate limited',
          isAr ? `حاول مرة أخرى بعد ${sec} ثانية` : `Please wait ${sec}s before sending again`,
        );
      } else if (err instanceof DmApiError) {
        toastManager.showError(isAr ? 'تعذر الإرسال' : 'Failed to send', err.message);
      }
    });
  }, [
    conversation?.canSend,
    conversationId,
    draft,
    isAr,
    pulseSendButton,
    replyTarget,
    scrollToBottom,
    sendMessage,
  ]);

  const handleReplyFromMessage = useCallback(
    (msg: ClientDmMessage) => {
      if (!conversation || !peer || msg.deleted || !conversation.canSend) return;
      const isMe = Boolean(currentUserId && msg.senderId === currentUserId);
      setContextTarget(null);
      setReplyTarget({
        id: msg.id,
        seq: msg.seq,
        senderId: msg.senderId,
        senderName: isMe ? (isAr ? 'أنت' : 'You') : peer.displayName,
        text: msg.text,
        deleted: false,
      });
      setTimeout(() => inputRef.current?.focus(), 80);
    },
    [conversation, currentUserId, isAr, peer],
  );

  const handleStartEdit = useCallback(
    (msg: ClientDmMessage) => {
      const isMe = Boolean(currentUserId && msg.senderId === currentUserId);
      if (!isMe || msg.deleted || !conversation || msg.seq === 0) return;
      const idx = messages.findIndex((m) => m.id === msg.id);
      const next = idx >= 0 ? messages[idx + 1] : undefined;
      const isLastInGroup = !next || next.senderId !== msg.senderId;
      setReplyTarget(null);
      setContextTarget(null);
      setEditEmojiOpen(false);
      setEditingTarget({ message: msg, isLastInGroup });
      setEditDraft(msg.text ?? '');
      setTimeout(() => editInputRef.current?.focus(), 90);
    },
    [conversation, currentUserId, messages],
  );

  const handleCancelEdit = useCallback(() => {
    setEditingTarget(null);
    setEditDraft('');
    setEditEmojiOpen(false);
    Keyboard.dismiss();
  }, []);

  const handleSaveEdit = useCallback(() => {
    if (!editingTarget || !conversationId) return;
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const targetMsgId = editingTarget.message.id;
    setEditingTarget(null);
    setEditDraft('');
    setEditEmojiOpen(false);
    Keyboard.dismiss();
    void editMessage(conversationId, targetMsgId, trimmed).catch((err: unknown) => {
      const msg =
        err instanceof DmApiError && err.code === 'DM_EDIT_WINDOW_EXPIRED'
          ? isAr
            ? 'انتهى وقت تعديل الرسالة (15 دقيقة)'
            : 'Edit window expired (15 min)'
          : isAr
            ? 'فشل تعديل الرسالة'
            : 'Failed to edit message';
      toastManager.showError(isAr ? 'خطأ' : 'Error', msg);
    });
  }, [conversationId, editDraft, editMessage, editingTarget, isAr]);

  const handleConfirmDeleteMsg = useCallback(() => {
    if (!deleteConfirmId || !conversationId) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    const targetMsgId = deleteConfirmId;
    setDeleteConfirmId(null);
    setContextTarget(null);
    void deleteMessage(conversationId, targetMsgId).catch((err: unknown) => {
      const msg =
        err instanceof DmApiError && err.code === 'DM_DELETE_WINDOW_EXPIRED'
          ? isAr
            ? 'انتهى وقت حذف الرسالة (ساعة واحدة)'
            : 'Delete window expired (1 hour)'
          : isAr
            ? 'فشل حذف الرسالة'
            : 'Failed to delete message';
      toastManager.showError(isAr ? 'خطأ' : 'Error', msg);
    });
  }, [conversationId, deleteConfirmId, deleteMessage, isAr]);

  const handleCopyMessage = useCallback(
    async (msg: ClientDmMessage) => {
      if (msg.deleted || !msg.text) return;
      await Clipboard.setStringAsync(msg.text);
      setContextTarget(null);
      toastManager.showSuccess(isAr ? 'تم النسخ' : 'Copied', '');
    },
    [isAr],
  );

  const handleQuickReact = useCallback(
    (msg: ClientDmMessage, emoji: string) => {
      if (!conversationId || msg.seq === 0) return;
      setContextTarget(null);
      void toggleReaction(conversationId, msg.id, emoji).catch(() => {
        toastManager.showError(isAr ? 'خطأ' : 'Error', isAr ? 'فشل التفاعل' : 'Failed to react');
      });
    },
    [conversationId, isAr, toggleReaction],
  );

  const handleJumpToQuote = useCallback(
    async (targetId: string) => {
      if (!conversationId) return;
      let idx = messages.findIndex((m) => m.id === targetId);
      if (idx < 0) {
        const loaded = await loadMessagesAround(conversationId, targetId);
        if (!loaded) return;
        const latest = useMessagesStore.getState().messagesByConversation[conversationId] ?? [];
        idx = latest.findIndex((m) => m.id === targetId);
        if (idx < 0) return;
      }
      listRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.45 });
      setHighlightedMsgId(targetId);
      setTimeout(() => setHighlightedMsgId(null), 900);
    },
    [conversationId, loadMessagesAround, messages],
  );

  const handleListScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      const distanceFromBottom =
        contentSize.height - (contentOffset.y + layoutMeasurement.height);
      setShowScrollBottom(distanceFromBottom > 160);
      if (contentOffset.y < 120 && hasMoreBefore && !loadingMessages && conversationId) {
        void loadOlderMessages(conversationId);
      }
    },
    [conversationId, hasMoreBefore, loadOlderMessages, loadingMessages],
  );

  const handleLongPressBubble = useCallback(
    (message: ClientDmMessage, anchor: BubbleAnchor) => {
      Keyboard.dismiss();
      setContextTarget({ message, anchor });
    },
    [],
  );

  // Compute clamped floating positions for WhatsApp-style Reaction Pill & Action Menu
  const floatingLayout = useMemo(() => {
    if (!contextTarget) return null;
    const { anchor, message } = contextTarget;
    const isMe = Boolean(currentUserId && message.senderId === currentUserId);
    const onRightSide = isMe ? !isAr : isAr;

    const minTop = insets.top + 68;
    const maxBottom = screenHeight - insets.bottom - keyboardHeight - 16;

    // Try placing reaction bar smoothly above the bubble; if too close to header, place below
    const idealReactionTop = anchor.y - REACTION_BAR_HEIGHT - 10;
    const reactionTop =
      idealReactionTop >= minTop
        ? idealReactionTop
        : Math.min(maxBottom - REACTION_BAR_HEIGHT, anchor.y + anchor.height + 10);

    // Try placing action menu smoothly below the bubble; if too low, stack above reaction bar
    const idealMenuTop = anchor.y + anchor.height + 10;
    const menuTop =
      idealMenuTop + ACTION_MENU_ESTIMATED_HEIGHT <= maxBottom
        ? Math.max(reactionTop + (idealReactionTop < minTop ? REACTION_BAR_HEIGHT + 8 : 0), idealMenuTop)
        : Math.max(minTop, reactionTop - ACTION_MENU_ESTIMATED_HEIGHT - 8);

    const alignProps = onRightSide ? { right: 16 } : { left: 16 };

    return {
      reactionTop,
      menuTop,
      alignProps,
      maxReactionWidth: screenWidth - 32,
    };
  }, [contextTarget, insets.bottom, insets.top, isAr, keyboardHeight, screenHeight, screenWidth]);

  if (!conversation || !peer) {
    return (
      <View style={[styles.root, styles.missingWrap, { backgroundColor: colors.bg }]}>
        <StatusBar barStyle={colors.statusBar} />
        {loadingMessages ? (
          <ActivityIndicator color={colors.primary} />
        ) : (
          <>
            <Text style={{ color: colors.muted, fontFamily: fonts.medium, fontSize: 15 }}>
              {isAr ? 'المحادثة غير موجودة' : 'Conversation not found'}
            </Text>
            <Pressable
              onPress={() => router.replace('/(tabs)/messages')}
              style={[styles.backFallbackBtn, { backgroundColor: colors.primary }]}
            >
              <Text style={{ color: '#FFFFFF', fontFamily: fonts.bold }}>
                {isAr ? 'الرجوع للرسائل' : 'Back to Messages'}
              </Text>
            </Pressable>
          </>
        )}
      </View>
    );
  }

  const presenceText = formatPresenceText(peer, blocked, isAr);

  const listBottomPadding =
    18 + (isKeyboardControllerActive && keyboardHeight > 0 ? keyboardHeight + composerHeight * 0.25 : 0);

  return (
    <View ref={rootRef} collapsable={false} style={[styles.root, { backgroundColor: colors.chatBg }]}>
      <StatusBar barStyle={colors.statusBar} />

      <BlurTargetView ref={blurTargetRef} collapsable={false} style={styles.root}>
        {/* Header — Always stable height, zero jumping */}
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + 10,
            flexDirection: rowDir,
            backgroundColor: colors.headerBg,
            borderBottomColor: colors.headerBorder,
          },
        ]}
      >
        <View style={[styles.headerLeft, { flexDirection: rowDir }]}>
          <Pressable onPress={handleBack} hitSlop={10} style={styles.backHit}>
            <BackIcon size={24} color={colors.ink} />
          </Pressable>
          <Pressable
            onPress={() => {
              Keyboard.dismiss();
              if (conversation.type === 'GROUP') {
                router.push({
                  pathname: '/messages/group/[id]',
                  params: { id: conversation.id },
                });
              } else {
                setProfileSheetOpen(true);
              }
            }}
            style={[styles.headerProfileTrigger, { flexDirection: rowDir }]}
          >
            {conversation.type === 'GROUP' && !conversation.avatar ? (
              <View
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 21,
                  backgroundColor: isDark ? 'rgba(139, 92, 246, 0.2)' : '#F3EDFF',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Users size={20} color={colors.primary} />
              </View>
            ) : (
              <ChatAvatar
                uri={conversation.type === 'GROUP' ? conversation.avatar : peer.avatar}
                initials={getInitials(
                  conversation.type === 'GROUP'
                    ? conversation.title || (isAr ? 'مجموعة' : 'Group')
                    : peer.displayName,
                )}
                size={42}
                isOnline={conversation.type !== 'GROUP' && peer.isOnline && !blocked}
                ringColor={colors.headerBg}
                fontFamily={fonts.bold}
              />
            )}
            <View style={{ alignItems: isAr ? 'flex-end' : 'flex-start', gap: 2 }}>
              <View style={[styles.headerTitleRow, { flexDirection: rowDir }]}>
                <Text style={[styles.headerName, { fontFamily: fonts.bold, color: colors.ink }]} numberOfLines={1}>
                  {conversation.type === 'GROUP'
                    ? conversation.title || (isAr ? 'مجموعة' : 'Group')
                    : peer.displayName}
                </Text>
                {conversation.type !== 'GROUP' ? (
                  <ChatUserBadges user={peer} isAr={isAr} size={16} />
                ) : null}
              </View>
              <Text
                style={[
                  styles.headerStatus,
                  {
                    fontFamily: fonts.regular,
                    color:
                      conversation.type === 'GROUP'
                        ? isTyping
                          ? colors.primary
                          : colors.muted
                        : blocked
                          ? colors.danger
                          : isTyping
                            ? colors.primary
                            : peer.isOnline
                              ? colors.online
                              : colors.muted,
                  },
                ]}
              >
                {conversation.type === 'GROUP'
                  ? isTyping
                    ? isAr
                      ? 'يكتب الآن...'
                      : 'Typing...'
                    : `${conversation.memberCount ?? conversation.participants.length} ${isAr ? 'أعضاء' : 'members'}`
                  : blocked
                    ? isAr
                      ? 'محظور'
                      : 'Blocked'
                    : isTyping
                      ? isAr
                        ? 'يكتب الآن...'
                        : 'Typing...'
                      : presenceText}
              </Text>
            </View>
          </Pressable>
        </View>

        <Pressable
          onPress={() => {
            Keyboard.dismiss();
            setMenuOpen(true);
          }}
          hitSlop={10}
          style={styles.moreBtn}
          accessibilityLabel="Options"
        >
          <MoreVertical size={20} color={colors.muted} />
        </Pressable>
      </View>

      {/* Messages List with Subtle Football Pattern Wallpaper */}
      <View style={styles.listWrap}>
        <ChatWallpaperPattern strokeColor={colors.patternStroke} />
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(item) => (item.seq > 0 ? item.id : item.clientMessageId)}
          initialNumToRender={16}
          maxToRenderPerBatch={12}
          windowSize={9}
          removeClippedSubviews={Platform.OS === 'android'}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          onScroll={handleListScroll}
          scrollEventThrottle={80}
          onScrollToIndexFailed={(info) => {
            listRef.current?.scrollToOffset({
              offset: Math.max(0, info.averageItemLength * info.index),
              animated: true,
            });
          }}
          contentContainerStyle={[
            styles.listContent,
            { paddingBottom: listBottomPadding },
          ]}
          showsVerticalScrollIndicator={false}
          ListHeaderComponent={
            hasMoreBefore ? (
              <View style={{ paddingVertical: 10, alignItems: 'center' }}>
                {loadingMessages ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Pressable onPress={() => void loadOlderMessages(conversationId)}>
                    <Text style={{ fontFamily: fonts.semibold, color: colors.primary, fontSize: 13 }}>
                      {isAr ? 'تحميل رسائل أقدم' : 'Load older messages'}
                    </Text>
                  </Pressable>
                )}
              </View>
            ) : null
          }
          ListFooterComponent={
            isTyping ? (
              <TypingIndicatorBubble
                peer={peer}
                isAr={isAr}
                fonts={{ bold: fonts.bold }}
              />
            ) : null
          }
          ListEmptyComponent={
            loadingMessages ? (
              <View style={styles.emptyChat}>
                <ActivityIndicator color={colors.primary} />
              </View>
            ) : (
              <View style={styles.emptyChat}>
                <Text style={[styles.emptyChatText, { fontFamily: fonts.regular, color: colors.muted }]}>
                  {conversation.type === 'GROUP'
                    ? isAr
                      ? 'ابدأ المحادثة في المجموعة 👋'
                      : 'Start the group chat 👋'
                    : isAr
                      ? `ابدأ المحادثة مع ${peer.displayName} 👋`
                      : `Start chatting with ${peer.displayName} 👋`}
                </Text>
              </View>
            )
          }
          renderItem={({ item, index }) => {
            const prev = messages[index - 1];
            const next = messages[index + 1];
            const itemDay = getCalendarDayKey(item.createdAt);
            const prevDay = prev ? getCalendarDayKey(prev.createdAt) : null;
            const showDayDivider = index === 0 || itemDay !== prevDay;
            const showUnreadDivider = index === unreadDividerIndex && initialUnreadCount > 0;
            const isFirstInGroup = !prev || prev.senderId !== item.senderId || showDayDivider;
            const isLastInGroup =
              !next || next.senderId !== item.senderId || getCalendarDayKey(next.createdAt) !== itemDay;
            const dayLabel = formatDayDividerLabel(item.createdAt, isAr);
            const isMe = Boolean(currentUserId && item.senderId === currentUserId);
            const computedStatus = computeMessageStatus(item, conversation, currentUserId);
            const isGroup = conversation.type === 'GROUP';
            const msgSender = isGroup
              ? (conversation.participants.find((p) => p.userId === item.senderId) ?? peer)
              : peer;
            return (
              <View>
                {showDayDivider ? (
                  <View style={styles.dayDivider}>
                    <View style={[styles.dayPill, { backgroundColor: colors.dayPillBg }]}>
                      <Text style={[styles.dayText, { fontFamily: fonts.semibold, color: colors.muted }]}>
                        {dayLabel}
                      </Text>
                    </View>
                  </View>
                ) : null}
                {showUnreadDivider ? (
                  <View style={styles.unreadDividerRow}>
                    <View style={[styles.unreadDividerLine, { backgroundColor: colors.headerBorder }]} />
                    <View style={[styles.unreadDividerPill, { backgroundColor: colors.unreadDividerBg }]}>
                      <Text
                        style={[
                          styles.unreadDividerText,
                          {
                            fontFamily: fonts.semibold,
                            color: isDark ? colors.primaryLight : colors.primary,
                          },
                        ]}
                      >
                        {isAr ? 'رسائل جديدة' : 'Unread messages'}
                      </Text>
                    </View>
                    <View style={[styles.unreadDividerLine, { backgroundColor: colors.headerBorder }]} />
                  </View>
                ) : null}
                <MessageBubbleItem
                  message={item}
                  status={computedStatus}
                  currentUserId={currentUserId}
                  peer={msgSender}
                  isGroup={isGroup}
                  isAr={isAr}
                  isSelected={contextMessage?.id === item.id}
                  isHighlighted={item.id === highlightedMsgId}
                  overlayOpen={Boolean(contextTarget)}
                  showAvatar={!isMe && isLastInGroup}
                  isFirstInGroup={isFirstInGroup}
                  isLastInGroup={isLastInGroup}
                  rootViewRef={rootRef}
                  fonts={fonts}
                  onLongPressBubble={handleLongPressBubble}
                  onReply={handleReplyFromMessage}
                  onQuickReact={handleQuickReact}
                  onPressReactions={(msg) => setReactionDetailMsgId(msg.id)}
                  onRetry={(clientMsgId) => {
                    void retryMessage(conversation.id, clientMsgId);
                  }}
                  onPressQuote={(replyId) => {
                    void handleJumpToQuote(replyId);
                  }}
                />
              </View>
            );
          }}
        />

        {/* Scroll-to-bottom floating pill */}
        {showScrollBottom ? (
          <Animated.View
            entering={FadeIn.duration(160)}
            exiting={FadeOut.duration(140)}
            style={[
              styles.scrollBottomWrap,
              isAr ? { left: 16 } : { right: 16 },
              {
                bottom:
                  14 +
                  (isKeyboardControllerActive && keyboardHeight > 0 ? keyboardHeight : 0),
              },
            ]}
          >
            <Pressable
              onPress={() => scrollToBottom(true)}
              style={[
                styles.scrollBottomBtn,
                {
                  backgroundColor: colors.modalBg,
                  borderColor: colors.headerBorder,
                },
              ]}
            >
              <ArrowDown size={18} color={colors.primary} />
            </Pressable>
          </Animated.View>
        ) : null}
      </View>

      {/* Bottom Dock — WhatsApp-style Reply Card + Composer */}
      {!conversation.canSend ? (
        <View
          style={[
            styles.blockedDock,
            {
              backgroundColor: colors.composerBg,
              borderTopColor: colors.headerBorder,
              paddingBottom: Math.max(insets.bottom, 14),
            },
          ]}
        >
          <Text style={[styles.blockedText, { fontFamily: fonts.medium, color: colors.muted }]}>
            {conversation.blockStatus.blockedByMe
              ? isAr
                ? `لقد قمت بحظر ${peer.displayName}. قم بإلغاء الحظر لإرسال رسائل.`
                : `You blocked ${peer.displayName}. Unblock to send messages.`
              : conversation.blockStatus.blockedMe
                ? isAr
                  ? 'لا يمكنك إرسال رسائل في هذه المحادثة.'
                  : 'You cannot send messages in this conversation.'
                : conversation.sendDisabledReason === 'ADMINS_ONLY'
                  ? isAr
                    ? 'الإرسال متاح للمشرفين فقط في هذه المجموعة.'
                    : 'Only group admins can send messages.'
                  : conversation.sendDisabledReason === 'AGE_TIER_MISMATCH'
                  ? isAr
                    ? 'المراسلة غير متاحة بين الفئات العمرية المختلفة.'
                    : 'Direct messaging is restricted between teens and adults.'
                  : isAr
                    ? 'هذا الحساب غير متاح حالياً.'
                    : 'This account is no longer available.'}
          </Text>
          {conversation.blockStatus.blockedByMe ? (
            <Pressable
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                void toggleBlock(conversation.id);
              }}
              style={[styles.unblockBtn, { backgroundColor: colors.primarySoftBg }]}
            >
              <Text
                style={[
                  styles.unblockText,
                  { fontFamily: fonts.bold, color: isDark ? colors.primaryLight : colors.primary },
                ]}
              >
                {isAr ? 'إلغاء الحظر' : 'Unblock'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        (() => {
          const composerArea = (
            <View
              onLayout={(e) => setComposerHeight(Math.round(e.nativeEvent.layout.height))}
              style={{ backgroundColor: colors.composerBg }}
            >
              {/* WhatsApp-style Reply Preview Card inside Composer */}
              {replyTarget ? (
                <Animated.View
                  entering={FadeInDown.duration(170)}
                  exiting={FadeOutDown.duration(120)}
                  style={[
                    styles.replyDockWrap,
                    { borderTopColor: colors.headerBorder },
                  ]}
                >
                  <View
                    style={[
                      styles.replyCard,
                      {
                        flexDirection: rowDir,
                        backgroundColor: colors.quoteIncomingBg,
                        borderRightWidth: isAr ? 4 : 0,
                        borderLeftWidth: isAr ? 0 : 4,
                        borderColor: colors.primary,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.replyCardMeta,
                        { alignItems: isAr ? 'flex-end' : 'flex-start' },
                      ]}
                    >
                      <Text
                        style={[
                          styles.replyCardAuthor,
                          {
                            fontFamily: fonts.bold,
                            color: isDark ? colors.primaryLight : colors.primary,
                          },
                        ]}
                        numberOfLines={1}
                      >
                        {replyTarget.senderName}
                      </Text>
                      <Text
                        style={[
                          styles.replyCardText,
                          { fontFamily: fonts.regular, color: colors.muted },
                        ]}
                        numberOfLines={2}
                      >
                        {replyTarget.text}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => setReplyTarget(null)}
                      hitSlop={10}
                      style={[styles.replyCloseBtn, { backgroundColor: colors.composerBg }]}
                    >
                      <X size={15} color={colors.muted} />
                    </Pressable>
                  </View>
                </Animated.View>
              ) : null}

              {/* Quick Emoji Row */}
              {emojiOpen ? (
                <View
                  style={[
                    styles.emojiBar,
                    {
                      backgroundColor: colors.composerBg,
                      borderTopColor: colors.headerBorder,
                    },
                  ]}
                >
                  {QUICK_EMOJIS.map((emoji) => (
                    <Pressable
                      key={emoji}
                      onPress={() => setDraft((prev) => `${prev}${emoji}`)}
                      style={styles.emojiBtn}
                    >
                      <Text style={styles.emojiGlyph}>{emoji}</Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}

              {/* Main Composer Bar */}
              <View
                style={[
                  styles.composer,
                  {
                    flexDirection: rowDir,
                    paddingBottom: insets.bottom + 10,
                    backgroundColor: colors.composerBg,
                    borderTopColor: replyTarget ? 'transparent' : colors.headerBorder,
                  },
                ]}
              >
                <View
                  style={[
                    styles.inputPill,
                    {
                      flexDirection: rowDir,
                      backgroundColor: colors.composerInputBg,
                    },
                  ]}
                >
                  <TextInput
                    ref={inputRef}
                    value={draft}
                    onChangeText={handleDraftChange}
                    onFocus={() => setTimeout(() => scrollToBottom(true), 120)}
                    multiline
                    maxLength={MAX_MESSAGE_LENGTH}
                    placeholder={isAr ? 'اكتب رسالة...' : 'Write a message...'}
                    placeholderTextColor={colors.subtle}
                    style={[
                      styles.input,
                      styles.composerMultiline,
                      {
                        fontFamily: fonts.regular,
                        color: colors.ink,
                        textAlign: isAr ? 'right' : 'left',
                      },
                    ]}
                  />
                  <Pressable onPress={() => setEmojiOpen((v) => !v)} hitSlop={8}>
                    <Smile size={20} color={emojiOpen ? colors.primary : colors.muted} />
                  </Pressable>
                </View>

                <Animated.View style={sendBtnStyle}>
                  <Pressable
                    onPress={handleSend}
                    style={[
                      styles.sendBtn,
                      {
                        backgroundColor: colors.primary,
                        opacity: draft.trim() ? 1 : 0.72,
                      },
                    ]}
                    accessibilityLabel={isAr ? 'إرسال' : 'Send'}
                  >
                    <Send size={19} color="#FFFFFF" />
                  </Pressable>
                </Animated.View>
              </View>
            </View>
          );

          return editingTarget ? (
            composerArea
          ) : (
            <KeyboardDock bottomInset={insets.bottom}>{composerArea}</KeyboardDock>
          );
        })()
      )}
      </BlurTargetView>

      {/* Blurred Backdrop + Crisp Spotlight Bubble + Floating Reaction Pill & Action Menu */}
      {contextMessage && contextInfo && floatingLayout && contextTarget ? (
        <Animated.View
          entering={FadeIn.duration(150)}
          exiting={FadeOut.duration(120)}
          style={styles.contextOverlay}
        >
          <BlurView
            blurTarget={blurTargetRef}
            blurMethod="dimezisBlurView"
            blurReductionFactor={3}
            intensity={isDark ? 60 : 55}
            tint={isDark ? 'dark' : 'light'}
            style={StyleSheet.absoluteFill}
          />
          <Pressable
            style={[
              styles.contextBackdrop,
              {
                backgroundColor: isDark
                  ? 'rgba(6, 4, 14, 0.28)'
                  : 'rgba(18, 12, 36, 0.14)',
              },
            ]}
            onPress={() => setContextTarget(null)}
          />

          {/* Crisp unblurred message preview floating at exact measured position */}
          <Animated.View
            pointerEvents="none"
            entering={FadeIn.duration(110)}
            style={[
              styles.spotlightWrap,
              {
                left: contextTarget.anchor.x,
                top: contextTarget.anchor.y,
                width: contextTarget.anchor.width,
              },
            ]}
          >
            <FocusedBubbleSpotlight
              message={contextMessage}
              status={computeMessageStatus(contextMessage, conversation, currentUserId)}
              currentUserId={currentUserId}
              isAr={isAr}
              isLastInGroup={contextInfo.isLastInGroup}
              fonts={fonts}
            />
          </Animated.View>

          {/* Floating Reaction Bar right above/below the tapped bubble */}
          <Animated.View
            entering={FadeInDown.duration(170)}
            style={[
              styles.floatingReactionBar,
              floatingLayout.alignProps,
              {
                top: floatingLayout.reactionTop,
                maxWidth: floatingLayout.maxReactionWidth,
                backgroundColor: colors.modalBg,
                borderColor: colors.headerBorder,
              },
            ]}
          >
            {REACTION_EMOJIS.map((emoji) => {
              const active = Boolean(
                currentUserId &&
                  contextMessage.reactions?.some(
                    (r) => r.emoji === emoji && r.userIds.includes(currentUserId),
                  ),
              );
              return (
                <ReactionEmojiButton
                  key={emoji}
                  emoji={emoji}
                  active={active}
                  activeBg={colors.primarySoftBg}
                  onSelect={() => handleQuickReact(contextMessage, emoji)}
                />
              );
            })}
          </Animated.View>

          {/* WhatsApp-style Floating Action Menu */}
          <Animated.View
            entering={FadeInDown.duration(180).delay(25)}
            style={[
              styles.floatingActionCard,
              floatingLayout.alignProps,
              {
                top: floatingLayout.menuTop,
                backgroundColor: colors.modalBg,
                borderColor: colors.headerBorder,
              },
            ]}
          >
            <Pressable
              onPress={() => handleReplyFromMessage(contextMessage)}
              style={[styles.floatingActionRow, { flexDirection: rowDir }]}
            >
              <Reply size={18} color={colors.primary} />
              <Text style={[styles.floatingActionText, { fontFamily: fonts.semibold, color: colors.ink }]}>
                {isAr ? 'رد' : 'Reply'}
              </Text>
            </Pressable>

            <View style={[styles.floatingDivider, { backgroundColor: colors.headerBorder }]} />

            <Pressable
              onPress={() => void handleCopyMessage(contextMessage)}
              style={[styles.floatingActionRow, { flexDirection: rowDir }]}
            >
              <Copy size={18} color={colors.ink} />
              <Text style={[styles.floatingActionText, { fontFamily: fonts.semibold, color: colors.ink }]}>
                {isAr ? 'نسخ' : 'Copy'}
              </Text>
            </Pressable>

            {Boolean(currentUserId && contextMessage.senderId === currentUserId) ? (
              <>
                <View style={[styles.floatingDivider, { backgroundColor: colors.headerBorder }]} />
                <Pressable
                  onPress={() => handleStartEdit(contextMessage)}
                  style={[styles.floatingActionRow, { flexDirection: rowDir }]}
                >
                  <Pencil size={18} color={colors.ink} />
                  <Text style={[styles.floatingActionText, { fontFamily: fonts.semibold, color: colors.ink }]}>
                    {isAr ? 'تعديل' : 'Edit'}
                  </Text>
                </Pressable>
                <View style={[styles.floatingDivider, { backgroundColor: colors.headerBorder }]} />
                <Pressable
                  onPress={() => {
                    const targetId = contextMessage.id;
                    setContextTarget(null);
                    setDeleteConfirmId(targetId);
                  }}
                  style={[styles.floatingActionRow, { flexDirection: rowDir }]}
                >
                  <Trash2 size={18} color={colors.danger} />
                  <Text style={[styles.floatingActionText, { fontFamily: fonts.semibold, color: colors.danger }]}>
                    {isAr ? 'حذف' : 'Delete'}
                  </Text>
                </Pressable>
              </>
            ) : null}
          </Animated.View>
        </Animated.View>
      ) : null}

      {/* WhatsApp-style Blurred Edit Message Overlay */}
      {editingTarget ? (
        <Animated.View
          entering={FadeIn.duration(160)}
          exiting={FadeOut.duration(120)}
          style={styles.editOverlay}
        >
          <BlurView
            blurTarget={blurTargetRef}
            blurMethod="dimezisBlurView"
            blurReductionFactor={3}
            intensity={isDark ? 60 : 55}
            tint={isDark ? 'dark' : 'light'}
            style={StyleSheet.absoluteFill}
          />
          <Pressable
            style={[
              styles.contextBackdrop,
              {
                backgroundColor: isDark
                  ? 'rgba(6, 4, 14, 0.34)'
                  : 'rgba(18, 12, 36, 0.16)',
              },
            ]}
            onPress={handleCancelEdit}
          />

          {/* Top Floating Edit Header Pill + Close Button */}
          <View
            pointerEvents="box-none"
            style={[styles.editTopBar, { paddingTop: insets.top + 12, flexDirection: rowDir }]}
          >
            <View
              style={[
                styles.editHeaderPill,
                {
                  flexDirection: rowDir,
                  backgroundColor: colors.modalBg,
                  borderColor: colors.headerBorder,
                },
              ]}
            >
              <Pencil size={14} color={colors.primary} />
              <Text style={[styles.editHeaderTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
                {isAr ? 'تعديل الرسالة' : 'Edit message'}
              </Text>
            </View>
            <Pressable
              onPress={handleCancelEdit}
              style={[
                styles.editCloseBtn,
                { backgroundColor: colors.modalBg, borderColor: colors.headerBorder },
              ]}
              accessibilityLabel={isAr ? 'إلغاء التعديل' : 'Cancel edit'}
            >
              <X size={18} color={colors.ink} />
            </Pressable>
          </View>

          <View style={styles.editSpacer} pointerEvents="none" />

          {/* Bottom Docked Live Message Preview + WhatsApp Edit Bar */}
          <KeyboardDock bottomInset={insets.bottom}>
            <View pointerEvents="box-none">
              <Animated.View
                entering={FadeInDown.duration(170)}
                style={[
                  styles.editPreviewWrap,
                  { alignItems: isAr ? 'flex-start' : 'flex-end' },
                ]}
                pointerEvents="none"
              >
                <View style={styles.editPreviewBubbleBox}>
                  <FocusedBubbleSpotlight
                    message={{
                      ...editingTarget.message,
                      text: editDraft.trim() ? editDraft : editingTarget.message.text,
                      edited: true,
                    }}
                    status={computeMessageStatus(editingTarget.message, conversation, currentUserId)}
                    currentUserId={currentUserId}
                    isAr={isAr}
                    isLastInGroup={editingTarget.isLastInGroup}
                    fonts={fonts}
                  />
                </View>
              </Animated.View>

              {editEmojiOpen ? (
                <View
                  style={[
                    styles.emojiBar,
                    {
                      backgroundColor: colors.composerBg,
                      borderTopColor: colors.headerBorder,
                    },
                  ]}
                >
                  {QUICK_EMOJIS.map((emoji) => (
                    <Pressable
                      key={emoji}
                      onPress={() => setEditDraft((prev) => `${prev}${emoji}`)}
                      style={styles.emojiBtn}
                    >
                      <Text style={styles.emojiGlyph}>{emoji}</Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}

              <View
                style={[
                  styles.composer,
                  {
                    flexDirection: rowDir,
                    paddingBottom: insets.bottom + 10,
                    backgroundColor: colors.composerBg,
                    borderTopColor: colors.headerBorder,
                  },
                ]}
              >
                <View
                  style={[
                    styles.inputPill,
                    {
                      flexDirection: rowDir,
                      backgroundColor: colors.composerInputBg,
                    },
                  ]}
                >
                  <TextInput
                    ref={editInputRef}
                    value={editDraft}
                    onChangeText={setEditDraft}
                    multiline
                    maxLength={MAX_MESSAGE_LENGTH}
                    autoFocus
                    placeholder={isAr ? 'عدّل رسالتك...' : 'Edit your message...'}
                    placeholderTextColor={colors.subtle}
                    style={[
                      styles.input,
                      styles.editMultilineInput,
                      {
                        fontFamily: fonts.regular,
                        color: colors.ink,
                        textAlign: isAr ? 'right' : 'left',
                      },
                    ]}
                  />
                  <Pressable onPress={() => setEditEmojiOpen((v) => !v)} hitSlop={8}>
                    <Smile size={20} color={editEmojiOpen ? colors.primary : colors.muted} />
                  </Pressable>
                </View>

                <Pressable
                  onPress={handleSaveEdit}
                  disabled={!editDraft.trim()}
                  style={[
                    styles.sendBtn,
                    {
                      backgroundColor: colors.primary,
                      opacity: editDraft.trim() ? 1 : 0.45,
                    },
                  ]}
                  accessibilityLabel={isAr ? 'حفظ التعديل' : 'Save edit'}
                >
                  <Check size={21} color="#FFFFFF" strokeWidth={2.5} />
                </Pressable>
              </View>
            </View>
          </KeyboardDock>
        </Animated.View>
      ) : null}

      {/* Delete Message Confirmation Modal */}
      <Modal
        visible={Boolean(deleteConfirmId)}
        transparent
        animationType="fade"
        onRequestClose={() => setDeleteConfirmId(null)}
      >
        <View style={[styles.modalOverlay, { backgroundColor: colors.modalBackdrop }]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setDeleteConfirmId(null)}
          />
          <View style={[styles.modalCard, { backgroundColor: colors.modalBg }]}>
            <View style={[styles.modalIconWrap, { backgroundColor: colors.dangerSoftBg }]}>
              <Trash2 size={26} color={colors.danger} />
            </View>
            <Text style={[styles.modalTitle, { fontFamily: fonts.bold, color: colors.ink }]}>
              {isAr ? 'هل تريد حذف هذه الرسالة؟' : 'Delete this message?'}
            </Text>
            <Text style={[styles.modalBody, { fontFamily: fonts.regular, color: colors.muted }]}>
              {isAr
                ? 'سيتم استبدالها بـ "تم حذف الرسالة".'
                : 'It will be replaced with "Message deleted".'}
            </Text>
            <View style={[styles.modalButtons, { flexDirection: rowDir }]}>
              <Pressable
                onPress={handleConfirmDeleteMsg}
                style={[styles.modalBtnDanger, { backgroundColor: colors.dangerSoftBg }]}
              >
                <Text style={[styles.modalBtnText, { fontFamily: fonts.bold, color: colors.danger }]}>
                  {isAr ? 'حذف' : 'Delete'}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setDeleteConfirmId(null)}
                style={[styles.modalBtnCancel, { backgroundColor: colors.chipIdleBg }]}
              >
                <Text style={[styles.modalBtnText, { fontFamily: fonts.bold, color: colors.chipIdleText }]}>
                  {isAr ? 'إلغاء' : 'Cancel'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* 90Plus User Profile Quick-Sheet */}
      <Modal
        visible={profileSheetOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setProfileSheetOpen(false)}
      >
        <Pressable
          style={[styles.menuBackdrop, { backgroundColor: colors.modalBackdrop }]}
          onPress={() => setProfileSheetOpen(false)}
        >
          <Pressable
            onPress={() => {}}
            style={[
              styles.profileSheet,
              {
                backgroundColor: colors.modalBg,
                paddingBottom: Math.max(insets.bottom, 22),
              },
            ]}
          >
            <View style={[styles.sheetHandle, { backgroundColor: colors.headerBorder }]} />
            <ChatAvatar
              uri={peer.avatar}
              initials={getInitials(peer.displayName)}
              size={74}
              isOnline={peer.isOnline && !blocked}
              ringColor={colors.modalBg}
              fontFamily={fonts.bold}
            />
            <View style={[styles.profileNameRow, { flexDirection: rowDir }]}>
              <Text style={[styles.profileName, { fontFamily: fonts.bold, color: colors.ink }]}>
                {peer.displayName}
              </Text>
              <ChatUserBadges user={peer} isAr={isAr} size={19} interactive />
            </View>
            <Text style={[styles.profileStatus, { fontFamily: fonts.regular, color: colors.muted }]}>
              {presenceText}
            </Text>

            <View style={[styles.profileBadgesRow, { flexDirection: rowDir }]}>
              {peer.favoriteTeam ? (
                <View style={[styles.profilePill, { flexDirection: rowDir, backgroundColor: colors.primarySoftBg }]}>
                  <Shield size={13} color={isDark ? colors.primaryLight : colors.primary} />
                  <Text
                    style={[
                      styles.profilePillText,
                      {
                        fontFamily: fonts.semibold,
                        color: isDark ? colors.primaryLight : colors.primary,
                      },
                    ]}
                  >
                    {peer.favoriteTeam}
                  </Text>
                </View>
              ) : null}
              {peer.badge ? (
                <View style={[styles.profilePill, { flexDirection: rowDir, backgroundColor: colors.dayPillBg }]}>
                  <Trophy size={13} color={isDark ? colors.primaryLight : colors.primary} />
                  <Text style={[styles.profilePillText, { fontFamily: fonts.semibold, color: colors.ink }]}>
                    {peer.badge.title || (isAr ? peer.badge.nameAr : peer.badge.nameEn)}
                  </Text>
                </View>
              ) : null}
            </View>

            {peer.bio ? (
              <Text style={[styles.profileBio, { fontFamily: fonts.regular, color: colors.muted }]}>
                {peer.bio}
              </Text>
            ) : null}

            {!peer.isUnavailable && peer.username && peer.username !== 'deleted_user' ? (
              <Pressable
                onPress={() => {
                  setProfileSheetOpen(false);
                  router.push({
                    pathname: '/user/[username]',
                    params: { username: peer.username },
                  });
                }}
                style={[
                  styles.viewProfileBtn,
                  { flexDirection: rowDir, backgroundColor: colors.primary },
                ]}
              >
                <UserIcon size={18} color="#FFFFFF" />
                <Text style={[styles.viewProfileBtnText, { fontFamily: fonts.bold }]}>
                  {isAr ? 'عرض البروفايل' : 'View Profile'}
                </Text>
              </Pressable>
            ) : null}

            <View style={[styles.profileActionsRow, { flexDirection: rowDir }]}>
              <Pressable
                onPress={() => {
                  void toggleMute(conversation.id);
                  setProfileSheetOpen(false);
                }}
                style={[styles.profileActionBtn, { backgroundColor: colors.primarySoftBg }]}
              >
                <BellOff size={18} color={isDark ? colors.primaryLight : colors.primary} />
                <Text
                  style={[
                    styles.profileActionText,
                    {
                      fontFamily: fonts.semibold,
                      color: isDark ? colors.primaryLight : colors.primary,
                    },
                  ]}
                >
                  {conversation.myState.muted
                    ? isAr
                      ? 'إلغاء الكتم'
                      : 'Unmute'
                    : isAr
                      ? 'كتم'
                      : 'Mute'}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  void toggleBlock(conversation.id);
                  setProfileSheetOpen(false);
                }}
                style={[styles.profileActionBtn, { backgroundColor: colors.dangerSoftBg }]}
              >
                <ShieldBan size={18} color={colors.danger} />
                <Text style={[styles.profileActionText, { fontFamily: fonts.semibold, color: colors.danger }]}>
                  {conversation.blockStatus.blockedByMe
                    ? isAr
                      ? 'إلغاء الحظر'
                      : 'Unblock'
                    : isAr
                      ? 'حظر'
                      : 'Block'}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  setProfileSheetOpen(false);
                  setReportModalOpen(true);
                }}
                style={[styles.profileActionBtn, { backgroundColor: colors.dangerSoftBg }]}
              >
                <Flag size={18} color={colors.danger} />
                <Text style={[styles.profileActionText, { fontFamily: fonts.semibold, color: colors.danger }]}>
                  {isAr ? 'إبلاغ' : 'Report'}
                </Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Reactions Details Bottom Sheet */}
      <Modal
        visible={Boolean(reactionDetailMsg)}
        transparent
        animationType="fade"
        onRequestClose={() => setReactionDetailMsgId(null)}
      >
        <Pressable
          style={[styles.menuBackdrop, { backgroundColor: colors.modalBackdrop }]}
          onPress={() => setReactionDetailMsgId(null)}
        >
          <Pressable
            onPress={() => {}}
            style={[
              styles.menuSheet,
              {
                backgroundColor: colors.modalBg,
                paddingBottom: Math.max(insets.bottom, 20),
              },
            ]}
          >
            <View style={[styles.sheetHandle, { backgroundColor: colors.headerBorder }]} />
            <Text
              style={[
                styles.reactionSheetTitle,
                { fontFamily: fonts.bold, color: colors.ink, textAlign: isAr ? 'right' : 'left' },
              ]}
            >
              {isAr ? 'التفاعلات' : 'Reactions'}
            </Text>
            {reactionDetailMsg?.reactions?.map((r) => {
              const byMe = Boolean(currentUserId && r.userIds.includes(currentUserId));
              const othersCount = r.count - (byMe ? 1 : 0);
              return (
                <View key={r.emoji}>
                  {byMe ? (
                    <Pressable
                      onPress={() => {
                        void toggleReaction(conversation.id, reactionDetailMsg.id, r.emoji);
                        if ((reactionDetailMsg.reactions?.length ?? 0) <= 1 && r.count <= 1) {
                          setReactionDetailMsgId(null);
                        }
                      }}
                      style={[styles.reactionSheetRow, { flexDirection: rowDir }]}
                    >
                      <View style={{ alignItems: isAr ? 'flex-end' : 'flex-start', flex: 1 }}>
                        <Text style={[styles.reactionSheetName, { fontFamily: fonts.bold, color: colors.ink }]}>
                          {isAr ? 'أنت' : 'You'}
                        </Text>
                        <Text style={[styles.reactionSheetHint, { fontFamily: fonts.regular, color: colors.muted }]}>
                          {isAr ? 'اضغط للإزالة' : 'Tap to remove'}
                        </Text>
                      </View>
                      <Text style={styles.reactionSheetEmoji}>{r.emoji}</Text>
                    </Pressable>
                  ) : null}
                  {othersCount > 0 ? (
                    <View style={[styles.reactionSheetRow, { flexDirection: rowDir }]}>
                      <ChatAvatar
                        uri={peer.avatar}
                        initials={getInitials(peer.displayName)}
                        size={34}
                        fontFamily={fonts.bold}
                      />
                      <Text
                        style={[
                          styles.reactionSheetName,
                          {
                            fontFamily: fonts.semibold,
                            color: colors.ink,
                            flex: 1,
                            textAlign: isAr ? 'right' : 'left',
                          },
                        ]}
                      >
                        {peer.displayName}
                      </Text>
                      <Text style={styles.reactionSheetEmoji}>{r.emoji}</Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Overflow Menu Modal */}
      <Modal
        visible={menuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuOpen(false)}
      >
        <Pressable
          style={[styles.menuBackdrop, { backgroundColor: colors.modalBackdrop }]}
          onPress={() => setMenuOpen(false)}
        >
          <View
            style={[
              styles.menuSheet,
              {
                backgroundColor: colors.modalBg,
                paddingBottom: Math.max(insets.bottom, 18),
              },
            ]}
          >
            <Pressable
              onPress={() => {
                setMenuOpen(false);
                if (!peer.isUnavailable && peer.username && peer.username !== 'deleted_user') {
                  router.push({
                    pathname: '/user/[username]',
                    params: { username: peer.username },
                  });
                }
              }}
              style={[styles.menuItem, { flexDirection: rowDir }]}
            >
              <UserIcon size={20} color={colors.primary} />
              <Text style={[styles.menuItemText, { fontFamily: fonts.semibold, color: colors.ink }]}>
                {isAr ? 'عرض البروفايل' : 'View Profile'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                void toggleMute(conversation.id);
                setMenuOpen(false);
              }}
              style={[styles.menuItem, { flexDirection: rowDir }]}
            >
              <BellOff size={20} color={colors.primary} />
              <Text style={[styles.menuItemText, { fontFamily: fonts.semibold, color: colors.ink }]}>
                {conversation.myState.muted
                  ? isAr
                    ? 'إلغاء كتم الإشعارات'
                    : 'Unmute notifications'
                  : isAr
                    ? 'كتم الإشعارات'
                    : 'Mute notifications'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                void toggleArchive(conversation.id);
                setMenuOpen(false);
                handleBack();
              }}
              style={[styles.menuItem, { flexDirection: rowDir }]}
            >
              <Archive size={20} color={colors.primary} />
              <Text style={[styles.menuItemText, { fontFamily: fonts.semibold, color: colors.ink }]}>
                {conversation.myState.archived
                  ? isAr
                    ? 'إلغاء الأرشفة'
                    : 'Unarchive chat'
                  : isAr
                    ? 'أرشفة المحادثة'
                    : 'Archive chat'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                void toggleBlock(conversation.id);
                setMenuOpen(false);
              }}
              style={[styles.menuItem, { flexDirection: rowDir }]}
            >
              <ShieldBan size={20} color={colors.danger} />
              <Text style={[styles.menuItemText, { fontFamily: fonts.semibold, color: colors.danger }]}>
                {conversation.blockStatus.blockedByMe
                  ? isAr
                    ? 'إلغاء حظر المستخدم'
                    : 'Unblock user'
                  : isAr
                    ? 'حظر المستخدم'
                    : 'Block user'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                setMenuOpen(false);
                setReportModalOpen(true);
              }}
              style={[styles.menuItem, { flexDirection: rowDir }]}
            >
              <Flag size={20} color={colors.danger} />
              <Text style={[styles.menuItemText, { fontFamily: fonts.semibold, color: colors.danger }]}>
                {isAr ? 'إبلاغ عن المستخدم' : 'Report user'}
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>

      {/* Report User Modal */}
      <ReportChatModal
        visible={reportModalOpen}
        userName={peer.displayName}
        isAlreadyBlocked={blocked}
        isAr={isAr}
        fonts={fonts}
        onClose={() => setReportModalOpen(false)}
        onSubmit={(reasonKey, alsoBlock) => {
          setReportModalOpen(false);
          void reportConversation(
            conversation.id,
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
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  missingWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  backFallbackBtn: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 999,
  },
  header: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    zIndex: 10,
  },
  headerLeft: {
    alignItems: 'center',
    gap: 10,
  },
  headerProfileTrigger: {
    alignItems: 'center',
    gap: 10,
  },
  backHit: {
    width: 32,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleRow: {
    alignItems: 'center',
    gap: 6,
  },
  headerName: {
    fontSize: 16,
    fontWeight: '700',
  },
  headerStatus: {
    fontSize: 12,
  },
  moreBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listWrap: {
    flex: 1,
    position: 'relative',
  },
  listContent: {
    paddingTop: 14,
  },
  dayDivider: {
    alignItems: 'center',
    marginTop: 10,
    marginBottom: 8,
  },
  dayPill: {
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderRadius: 999,
  },
  dayText: {
    fontSize: 11.5,
  },
  unreadDividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 18,
    marginVertical: 10,
  },
  unreadDividerLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
  unreadDividerPill: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 999,
  },
  unreadDividerText: {
    fontSize: 11.5,
  },
  emptyChat: {
    paddingTop: 72,
    alignItems: 'center',
  },
  emptyChatText: {
    fontSize: 14,
  },
  scrollBottomWrap: {
    position: 'absolute',
    zIndex: 15,
  },
  scrollBottomBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.14,
    shadowRadius: 6,
    elevation: 4,
  },
  blockedDock: {
    paddingHorizontal: 18,
    paddingTop: 14,
    borderTopWidth: 1,
    alignItems: 'center',
    gap: 10,
  },
  blockedText: {
    fontSize: 13,
    textAlign: 'center',
  },
  unblockBtn: {
    paddingHorizontal: 20,
    paddingVertical: 9,
    borderRadius: 999,
  },
  unblockText: {
    fontSize: 13,
  },
  replyDockWrap: {
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 2,
    borderTopWidth: 1,
  },
  replyCard: {
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
    alignItems: 'center',
    gap: 10,
  },
  replyCardMeta: {
    flex: 1,
    gap: 2,
  },
  replyCardAuthor: {
    fontSize: 12.5,
  },
  replyCardText: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  replyCloseBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editBanner: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  editBannerText: {
    fontSize: 13,
  },
  emojiBar: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderTopWidth: 1,
  },
  emojiBtn: {
    padding: 4,
  },
  emojiGlyph: {
    fontSize: 22,
  },
  composer: {
    paddingHorizontal: 14,
    paddingTop: 10,
    alignItems: 'center',
    gap: 10,
    borderTopWidth: 1,
  },
  inputPill: {
    flex: 1,
    minHeight: 44,
    borderRadius: 22,
    paddingHorizontal: 14,
    alignItems: 'center',
    gap: 8,
  },
  input: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 8,
  },
  composerMultiline: {
    maxHeight: 112,
  },
  editMultilineInput: {
    maxHeight: 108,
  },
  sendBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 65,
    justifyContent: 'flex-end',
  },
  editTopBar: {
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'space-between',
    zIndex: 3,
  },
  editHeaderPill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.14,
    shadowRadius: 8,
    elevation: 6,
  },
  editHeaderTitle: {
    fontSize: 13.5,
  },
  editCloseBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.14,
    shadowRadius: 8,
    elevation: 6,
  },
  editSpacer: {
    flex: 1,
  },
  editPreviewWrap: {
    paddingHorizontal: 18,
    paddingBottom: 14,
    zIndex: 3,
  },
  editPreviewBubbleBox: {
    maxWidth: '82%',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.2,
    shadowRadius: 16,
    elevation: 8,
  },
  contextOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 60,
  },
  contextBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  spotlightWrap: {
    position: 'absolute',
    zIndex: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.22,
    shadowRadius: 18,
    elevation: 10,
  },
  floatingReactionBar: {
    position: 'absolute',
    zIndex: 4,
    height: REACTION_BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.2,
    shadowRadius: 14,
    elevation: 10,
  },
  reactionBarItem: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reactionBarEmoji: {
    fontSize: 21,
  },
  floatingActionCard: {
    position: 'absolute',
    zIndex: 4,
    minWidth: 190,
    borderRadius: 18,
    borderWidth: 1,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.22,
    shadowRadius: 16,
    elevation: 12,
  },
  floatingActionRow: {
    paddingHorizontal: 16,
    paddingVertical: 13,
    alignItems: 'center',
    gap: 12,
  },
  floatingActionText: {
    fontSize: 14.5,
  },
  floatingDivider: {
    height: StyleSheet.hairlineWidth,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 340,
    borderRadius: 26,
    paddingHorizontal: 22,
    paddingVertical: 24,
    alignItems: 'center',
    gap: 8,
  },
  modalIconWrap: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  modalTitle: {
    fontSize: 17,
    textAlign: 'center',
  },
  modalBody: {
    fontSize: 13,
    textAlign: 'center',
    marginBottom: 8,
  },
  modalButtons: {
    width: '100%',
    gap: 10,
  },
  modalBtnDanger: {
    flex: 1,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBtnCancel: {
    flex: 1,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBtnText: {
    fontSize: 14,
  },
  menuBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  menuSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 16,
    gap: 4,
  },
  menuItem: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
  },
  menuItemText: {
    fontSize: 15,
  },
  sheetHandle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 10,
  },
  profileSheet: {
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 22,
    paddingTop: 12,
    alignItems: 'center',
    gap: 8,
  },
  profileNameRow: {
    alignItems: 'center',
    gap: 6,
    marginTop: 4,
  },
  profileName: {
    fontSize: 19,
  },
  profileStatus: {
    fontSize: 12.5,
  },
  profileBadgesRow: {
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 4,
  },
  profilePill: {
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  profilePillText: {
    fontSize: 12.5,
  },
  profileBio: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    marginTop: 4,
    paddingHorizontal: 8,
  },
  profileActionsRow: {
    width: '100%',
    gap: 10,
    marginTop: 10,
  },
  viewProfileBtn: {
    width: '100%',
    height: 46,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 10,
  },
  viewProfileBtnText: {
    color: '#FFFFFF',
    fontSize: 14.5,
  },
  profileActionBtn: {
    flex: 1,
    height: 46,
    borderRadius: 15,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  profileActionText: {
    fontSize: 14,
  },
  reactionSheetTitle: {
    fontSize: 16,
    marginBottom: 6,
  },
  reactionSheetRow: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
  },
  reactionSheetName: {
    fontSize: 14.5,
  },
  reactionSheetHint: {
    fontSize: 11.5,
  },
  reactionSheetEmoji: {
    fontSize: 22,
  },
});
