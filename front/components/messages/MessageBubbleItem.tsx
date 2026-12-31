import React, { memo, useEffect, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  FadeInDown,
  FadeInUp,
  ZoomIn,
  ZoomOut,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Ban, Check, CheckCheck, Clock, Reply, ShieldCheck } from 'lucide-react-native';

import { ChatAvatar } from './ChatAvatar';
import { useMessagesTheme } from './messagesTheme';
import type { DmMessageStatus, DmParticipantDTO } from '../../services/messagesApi';
import {
  formatIsoBubbleClock,
  getInitials,
  type ClientDmMessage,
} from '../../stores/useMessagesStore';

export const REACTION_EMOJIS = ['❤️', '😂', '😮', '😢', '🔥', '👍'] as const;

const CHAT_IMAGE_PREFIX_RE = /^\[img:(https?:\/\/[^\]]+)\](?:\n([\s\S]*))?$/;

export function parseChatImageMessage(raw?: string | null): {
  imageUrl: string | null;
  caption: string;
} {
  if (!raw) return { imageUrl: null, caption: '' };
  const match = CHAT_IMAGE_PREFIX_RE.exec(raw.trim());
  if (!match) return { imageUrl: null, caption: raw };
  return {
    imageUrl: match[1],
    caption: (match[2] ?? '').trim(),
  };
}

export interface BubbleAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface BubbleProps {
  message: ClientDmMessage;
  status: DmMessageStatus;
  currentUserId: string | null;
  peer: DmParticipantDTO;
  isGroup?: boolean;
  isAr: boolean;
  isSelected: boolean;
  isHighlighted: boolean;
  overlayOpen: boolean;
  showAvatar: boolean;
  isFirstInGroup: boolean;
  isLastInGroup: boolean;
  rootViewRef: React.RefObject<View | null>;
  fonts: { regular: string; medium: string; semibold: string; bold: string };
  onLongPressBubble: (msg: ClientDmMessage, anchor: BubbleAnchor) => void;
  onReply: (msg: ClientDmMessage) => void;
  onQuickReact: (msg: ClientDmMessage, emoji: string) => void;
  onPressReactions?: (msg: ClientDmMessage) => void;
  onRetry: (clientMessageId: string) => void;
  onPressQuote: (replyMessageId: string) => void;
}

interface BubbleCardProps {
  message: ClientDmMessage;
  status: DmMessageStatus;
  currentUserId: string | null;
  isAr: boolean;
  isSelected: boolean;
  isLastInGroup: boolean;
  fonts: { regular: string; medium: string; semibold: string; bold: string };
  onPressQuote?: (replyMessageId: string) => void;
  onQuickReact?: (msg: ClientDmMessage, emoji: string) => void;
  onPressReactions?: (msg: ClientDmMessage) => void;
}

const BubbleCard = memo(function BubbleCard({
  message,
  status,
  currentUserId,
  isAr,
  isSelected,
  isLastInGroup,
  fonts,
  onPressQuote,
  onQuickReact,
  onPressReactions,
}: BubbleCardProps) {
  const { colors, isDark } = useMessagesTheme();
  const isMe = Boolean(currentUserId && message.senderId === currentUserId);
  const rowDir = isAr ? ('row-reverse' as const) : ('row' as const);
  const onRightSide = isMe ? !isAr : isAr;
  const cornerRadii = {
    borderTopLeftRadius: 19,
    borderTopRightRadius: 19,
    borderBottomLeftRadius: onRightSide ? 19 : isLastInGroup ? 5 : 14,
    borderBottomRightRadius: onRightSide ? (isLastInGroup ? 5 : 14) : 19,
  };
  const hasReactions = !message.deleted && (message.reactions?.length ?? 0) > 0;

  const bubbleContent = message.deleted ? (
    <View style={[styles.deletedInner, { flexDirection: rowDir }]}>
      <Text
        style={[
          styles.msgText,
          {
            fontFamily: fonts.regular,
            color: isMe ? 'rgba(255,255,255,0.9)' : colors.muted,
            fontStyle: 'italic',
          },
        ]}
      >
        {isAr ? 'تم حذف الرسالة' : 'Message deleted'}
      </Text>
      <View style={[styles.metaInline, { flexDirection: rowDir }]}>
        <Text
          style={[
            styles.msgTime,
            {
              fontFamily: fonts.regular,
              color: isMe ? 'rgba(255,255,255,0.75)' : colors.subtle,
            },
          ]}
        >
          {formatIsoBubbleClock(message.createdAt, isAr)}
        </Text>
        <Ban size={13} color={isMe ? 'rgba(255,255,255,0.85)' : colors.muted} />
      </View>
    </View>
  ) : (
    <View style={styles.bubbleInnerCol}>
      {message.replyTo ? (
        <Pressable
          disabled={!onPressQuote}
          onPress={() => onPressQuote?.(message.replyTo!.id)}
          style={[
            styles.quoteBox,
            {
              backgroundColor: isMe ? colors.quoteOutgoingBg : colors.quoteIncomingBg,
              borderRightWidth: isAr ? 3.5 : 0,
              borderLeftWidth: isAr ? 0 : 3.5,
              borderColor: isMe ? '#E9D5FF' : colors.primary,
            },
          ]}
        >
          <Text
            style={[
              styles.quoteAuthor,
              {
                fontFamily: fonts.bold,
                color: isMe ? '#FFFFFF' : isDark ? colors.primaryLight : colors.primary,
                textAlign: isAr ? 'right' : 'left',
              },
            ]}
            numberOfLines={1}
          >
            {message.replyTo.senderName}
          </Text>
          <Text
            style={[
              styles.quoteBody,
              {
                fontFamily: fonts.regular,
                color: isMe ? 'rgba(255,255,255,0.88)' : colors.muted,
                textAlign: isAr ? 'right' : 'left',
              },
            ]}
            numberOfLines={2}
          >
            {message.replyTo.deleted
              ? isAr
                ? 'تم حذف الرسالة'
                : 'Message deleted'
              : (() => {
                  const parsedReply = parseChatImageMessage(message.replyTo.text);
                  if (!parsedReply.imageUrl) return message.replyTo.text;
                  return parsedReply.caption
                    ? `🖼️ ${parsedReply.caption}`
                    : isAr
                      ? '🖼️ صورة'
                      : '🖼️ Image';
                })()}
          </Text>
        </Pressable>
      ) : null}

      {(() => {
        const { imageUrl, caption } = parseChatImageMessage(message.text);
        if (!imageUrl) return null;
        return (
          <View style={styles.sharedImgWrap}>
            <Image
              source={{ uri: imageUrl }}
              style={styles.sharedImg}
              contentFit="cover"
              cachePolicy="memory-disk"
            />
          </View>
        );
      })()}

      <View style={[styles.msgInner, { flexDirection: rowDir }]}>
        {(() => {
          const { imageUrl, caption } = parseChatImageMessage(message.text);
          const displayBody = imageUrl ? caption : message.text;
          if (!displayBody) return null;
          return (
            <Text
              style={[
                styles.msgText,
                {
                  fontFamily: fonts.medium,
                  color: isMe ? colors.outgoingText : colors.incomingText,
                  textAlign: isAr ? 'right' : 'left',
                },
              ]}
            >
              {displayBody}
            </Text>
          );
        })()}
        <View style={[styles.metaInline, { flexDirection: rowDir }]}>
          <Text
            style={[
              styles.msgTime,
              {
                fontFamily: fonts.regular,
                color: isMe ? 'rgba(255,255,255,0.78)' : colors.subtle,
              },
            ]}
          >
            {message.edited
              ? `${isAr ? 'معدلة · ' : 'edited · '}${formatIsoBubbleClock(message.createdAt, isAr)}`
              : formatIsoBubbleClock(message.createdAt, isAr)}
          </Text>
          {isMe ? (
            status === 'read' ? (
              <CheckCheck size={14.5} color={colors.readReceipt} strokeWidth={2.3} />
            ) : status === 'delivered' ? (
              <CheckCheck size={14.5} color="rgba(255,255,255,0.78)" strokeWidth={2} />
            ) : status === 'sending' ? (
              <Clock size={12.5} color="rgba(255,255,255,0.65)" />
            ) : (
              <Check size={14} color="rgba(255,255,255,0.72)" />
            )
          ) : null}
        </View>
      </View>
    </View>
  );

  return (
    <>
      {isMe ? (
        <LinearGradient
          colors={
            isSelected
              ? [...colors.primaryGradientSelected]
              : [...colors.primaryGradient]
          }
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[styles.bubble, cornerRadii, styles.outgoingShadow]}
        >
          {bubbleContent}
        </LinearGradient>
      ) : (
        <View
          style={[
            styles.bubble,
            cornerRadii,
            {
              backgroundColor: colors.incomingBubble,
              borderColor: isSelected ? colors.primary : colors.cardBorder,
              borderWidth: 1,
            },
            !isDark && styles.incomingShadow,
          ]}
        >
          {bubbleContent}
        </View>
      )}

      {hasReactions ? (
        <Animated.View
          entering={ZoomIn.duration(180)}
          exiting={ZoomOut.duration(130)}
          style={[
            styles.reactionsRow,
            onRightSide ? { right: 10 } : { left: 10 },
            { flexDirection: rowDir },
          ]}
        >
          {message.reactions!.map((r) => {
            const byMe = Boolean(currentUserId && r.userIds.includes(currentUserId));
            return (
              <Pressable
                key={r.emoji}
                disabled={!onPressReactions && !onQuickReact}
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  if (onPressReactions) {
                    onPressReactions(message);
                  } else {
                    onQuickReact?.(message, r.emoji);
                  }
                }}
                style={[
                  styles.reactionPill,
                  {
                    backgroundColor: byMe ? colors.reactionActiveBg : colors.reactionBg,
                    borderColor: byMe ? colors.primary : colors.reactionBorder,
                  },
                ]}
              >
                <Text style={styles.reactionEmoji}>{r.emoji}</Text>
                {r.count > 1 ? (
                  <Text
                    style={[
                      styles.reactionCount,
                      { fontFamily: fonts.bold, color: colors.ink },
                    ]}
                  >
                    {r.count}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </Animated.View>
      ) : null}
    </>
  );
});

/** Crisp unblurred spotlight clone rendered above the blur backdrop during long-press */
export const FocusedBubbleSpotlight = memo(function FocusedBubbleSpotlight({
  message,
  status,
  currentUserId,
  isAr,
  isLastInGroup,
  fonts,
}: {
  message: ClientDmMessage;
  status: DmMessageStatus;
  currentUserId: string | null;
  isAr: boolean;
  isLastInGroup: boolean;
  fonts: { regular: string; medium: string; semibold: string; bold: string };
}) {
  return (
    <View style={styles.bubbleOuter} pointerEvents="none">
      <BubbleCard
        message={message}
        status={status}
        currentUserId={currentUserId}
        isAr={isAr}
        isSelected
        isLastInGroup={isLastInGroup}
        fonts={fonts}
      />
    </View>
  );
});

export const MessageBubbleItem = memo(function MessageBubbleItem({
  message,
  status,
  currentUserId,
  peer,
  isGroup = false,
  isAr,
  isSelected,
  isHighlighted,
  overlayOpen,
  showAvatar,
  isFirstInGroup,
  isLastInGroup,
  rootViewRef,
  fonts,
  onLongPressBubble,
  onReply,
  onQuickReact,
  onPressReactions,
  onRetry,
  onPressQuote,
}: BubbleProps) {
  const { colors, isDark } = useMessagesTheme();

  if (message.kind === 'SYSTEM') {
    return (
      <Animated.View entering={FadeInDown.duration(180)} style={styles.systemWrap}>
        <View
          style={[
            styles.systemCard,
            {
              backgroundColor: isDark ? 'rgba(139, 92, 246, 0.16)' : '#F3EDFF',
              borderColor: isDark ? 'rgba(139, 92, 246, 0.28)' : '#E4D8FF',
            },
          ]}
        >
          <Text
            style={[
              styles.systemText,
              {
                fontFamily: fonts.semibold,
                color: isDark ? colors.primaryLight : colors.primary,
              },
            ]}
          >
            {message.text}
          </Text>
          <Text
            style={[
              styles.systemTime,
              { fontFamily: fonts.regular, color: colors.subtle },
            ]}
          >
            {formatIsoBubbleClock(message.createdAt, isAr)}
          </Text>
        </View>
      </Animated.View>
    );
  }

  const isMe = Boolean(currentUserId && message.senderId === currentUserId);
  const isFailed = isMe && status === 'failed' && !message.deleted;
  const rowDir = isAr ? ('row-reverse' as const) : ('row' as const);
  const bubbleRef = useRef<View>(null);

  const translateX = useSharedValue(0);
  const triggered = useSharedValue(false);
  const pulse = useSharedValue(0);

  useEffect(() => {
    if (isHighlighted) {
      pulse.value = withSequence(
        withTiming(1, { duration: 180 }),
        withTiming(0, { duration: 600 }),
      );
    }
  }, [isHighlighted, pulse]);

  const triggerReplyHaptic = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  };

  const handleReplyAction = () => {
    onReply(message);
  };

  const handleLongPress = () => {
    if (message.deleted) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const node = bubbleRef.current;
    const rootNode = rootViewRef.current;
    if (node && rootNode) {
      node.measureLayout(
        rootNode,
        (x, y, width, height) => {
          onLongPressBubble(message, { x, y, width, height });
        },
        () => {
          onLongPressBubble(message, { x: 24, y: 260, width: 220, height: 56 });
        },
      );
    } else {
      onLongPressBubble(message, { x: 24, y: 260, width: 220, height: 56 });
    }
  };

  const handleDoubleTap = () => {
    if (message.deleted || overlayOpen) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onQuickReact(message, '❤️');
  };

  // Swipe-to-reply is always left-to-right (translationX > 0), matching WhatsApp UX
  const panGesture = Gesture.Pan()
    .enabled(!message.deleted && !overlayOpen)
    .activeOffsetX([-999, 14])
    .failOffsetY([-12, 12])
    .onUpdate((e) => {
      const dx = e.translationX;
      if (dx <= 0) {
        translateX.value = 0;
        return;
      }
      const clamped = Math.min(72, dx * 0.85);
      translateX.value = clamped;
      if (clamped >= 48 && !triggered.value) {
        triggered.value = true;
        runOnJS(triggerReplyHaptic)();
      } else if (clamped < 48 && triggered.value) {
        triggered.value = false;
      }
    })
    .onEnd(() => {
      if (triggered.value) {
        runOnJS(handleReplyAction)();
      }
      triggered.value = false;
      translateX.value = withSpring(0, { damping: 18, stiffness: 260 });
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDelay(230)
    .onEnd((_e, ok) => {
      if (ok) runOnJS(handleDoubleTap)();
    });

  const longPress = Gesture.LongPress()
    .minDuration(240)
    .onStart(() => {
      runOnJS(handleLongPress)();
    });

  const composed = Gesture.Simultaneous(
    panGesture,
    Gesture.Exclusive(longPress, doubleTap),
  );

  const rowAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const replyHintStyle = useAnimatedStyle(() => {
    const progress = Math.min(1, Math.abs(translateX.value) / 48);
    return {
      opacity: progress,
      transform: [{ scale: interpolate(progress, [0, 1], [0.5, 1]) }],
    };
  });

  const highlightOverlayStyle = useAnimatedStyle(() => ({
    opacity: pulse.value * 0.28,
  }));

  const hasReactions = !message.deleted && (message.reactions?.length ?? 0) > 0;

  return (
    <Animated.View
      style={[
        styles.rowWrap,
        {
          marginTop: isFirstInGroup ? 10 : 3,
          marginBottom: hasReactions ? 14 : 0,
        },
      ]}
    >
      {/* Flash highlight overlay when jumping to a quoted message */}
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: colors.primary },
          highlightOverlayStyle,
        ]}
      />

      {/* WhatsApp-style circular Swipe-to-reply indicator on the left edge */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.replyHintIcon,
          { left: 16, backgroundColor: colors.primarySoftBg },
          replyHintStyle,
        ]}
      >
        <Reply size={16} color={colors.primary} />
      </Animated.View>

      <GestureDetector gesture={composed}>
        <Animated.View
          style={[
            styles.msgRow,
            rowAnimStyle,
            {
              flexDirection: isMe ? (isAr ? 'row' : 'row-reverse') : rowDir,
              justifyContent: isMe ? (isAr ? 'flex-start' : 'flex-end') : 'flex-start',
            },
          ]}
        >
          {!isMe ? (
            <View style={styles.avatarSlot}>
              {showAvatar ? (
                <ChatAvatar
                  uri={peer.avatar}
                  initials={getInitials(peer.displayName)}
                  size={30}
                  fontFamily={fonts.bold}
                />
              ) : null}
            </View>
          ) : null}

          <View
            style={[
              styles.bubbleCol,
              {
                alignItems: isMe
                  ? isAr
                    ? 'flex-start'
                    : 'flex-end'
                  : isAr
                    ? 'flex-end'
                    : 'flex-start',
              },
            ]}
          >
            {isGroup && !isMe && isFirstInGroup ? (
              <View style={[styles.groupSenderRow, { flexDirection: rowDir }]}>
                <Text
                  style={[
                    styles.groupSenderName,
                    {
                      fontFamily: fonts.bold,
                      color: isDark ? colors.primaryLight : colors.primary,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {peer.displayName}
                </Text>
                {peer.role === 'OWNER' || peer.role === 'ADMIN' ? (
                  <ShieldCheck
                    size={13}
                    color={isDark ? colors.primaryLight : colors.primary}
                  />
                ) : null}
              </View>
            ) : null}
            <View ref={bubbleRef} collapsable={false} style={styles.bubbleOuter}>
              <BubbleCard
                message={message}
                status={status}
                currentUserId={currentUserId}
                isAr={isAr}
                isSelected={isSelected}
                isLastInGroup={isLastInGroup}
                fonts={fonts}
                onPressQuote={onPressQuote}
                onQuickReact={onQuickReact}
                onPressReactions={onPressReactions}
              />
            </View>

            {isFailed ? (
              <Pressable
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  onRetry(message.clientMessageId);
                }}
                hitSlop={8}
                style={styles.retryBtn}
              >
                <Text
                  style={[
                    styles.retryText,
                    { fontFamily: fonts.semibold, color: colors.danger },
                  ]}
                >
                  {isAr ? 'إعادة المحاولة' : 'Retry'}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  );
});

export const TypingIndicatorBubble = memo(function TypingIndicatorBubble({
  peer,
  isAr,
  fonts,
}: {
  peer: DmParticipantDTO;
  isAr: boolean;
  fonts: { bold: string };
}) {
  const { colors, isDark } = useMessagesTheme();
  const dot1 = useSharedValue(0.35);
  const dot2 = useSharedValue(0.35);
  const dot3 = useSharedValue(0.35);

  useEffect(() => {
    const bounce = () =>
      withRepeat(
        withSequence(
          withTiming(1, { duration: 300 }),
          withTiming(0.35, { duration: 300 }),
        ),
        -1,
        false,
      );
    const t1 = setTimeout(() => {
      dot1.value = bounce();
    }, 0);
    const t2 = setTimeout(() => {
      dot2.value = bounce();
    }, 150);
    const t3 = setTimeout(() => {
      dot3.value = bounce();
    }, 300);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [dot1, dot2, dot3]);

  const s1 = useAnimatedStyle(() => ({
    opacity: dot1.value,
    transform: [{ translateY: interpolate(dot1.value, [0.35, 1], [0, -3]) }],
  }));
  const s2 = useAnimatedStyle(() => ({
    opacity: dot2.value,
    transform: [{ translateY: interpolate(dot2.value, [0.35, 1], [0, -3]) }],
  }));
  const s3 = useAnimatedStyle(() => ({
    opacity: dot3.value,
    transform: [{ translateY: interpolate(dot3.value, [0.35, 1], [0, -3]) }],
  }));

  return (
    <Animated.View
      entering={FadeInDown.duration(180)}
      style={[
        styles.typingRow,
        { flexDirection: isAr ? 'row-reverse' : 'row' },
      ]}
    >
      <ChatAvatar uri={peer.avatar} initials={getInitials(peer.displayName)} size={30} fontFamily={fonts.bold} />
      <View
        style={[
          styles.typingBubble,
          {
            backgroundColor: colors.incomingBubble,
            borderColor: colors.cardBorder,
          },
          !isDark && styles.incomingShadow,
        ]}
      >
        <Animated.View style={[styles.typingDot, { backgroundColor: colors.primary }, s1]} />
        <Animated.View style={[styles.typingDot, { backgroundColor: colors.primary }, s2]} />
        <Animated.View style={[styles.typingDot, { backgroundColor: colors.primary }, s3]} />
      </View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  rowWrap: {
    paddingHorizontal: 14,
    paddingVertical: 2,
    position: 'relative',
  },
  replyHintIcon: {
    position: 'absolute',
    top: '50%',
    marginTop: -15,
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  msgRow: {
    alignItems: 'flex-end',
    gap: 8,
  },
  avatarSlot: {
    width: 30,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  bubbleCol: {
    maxWidth: '78%',
    gap: 4,
  },
  bubbleOuter: {
    position: 'relative',
  },
  bubble: {
    paddingHorizontal: 15,
    paddingVertical: 10,
  },
  outgoingShadow: {
    shadowColor: '#6A2BD9',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.22,
    shadowRadius: 8,
    elevation: 3,
  },
  incomingShadow: {
    shadowColor: '#8B5CF6',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 2,
  },
  bubbleInnerCol: {
    gap: 7,
  },
  quoteBox: {
    borderRadius: 11,
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 2,
  },
  quoteAuthor: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  quoteBody: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  msgInner: {
    alignItems: 'flex-end',
    gap: 10,
    flexWrap: 'wrap',
  },
  deletedInner: {
    alignItems: 'center',
    gap: 10,
  },
  msgText: {
    fontSize: 14.5,
    lineHeight: 21,
    flexShrink: 1,
  },
  metaInline: {
    alignItems: 'center',
    gap: 4,
  },
  msgTime: {
    fontSize: 10,
  },
  reactionsRow: {
    position: 'absolute',
    bottom: -13,
    gap: 4,
    zIndex: 5,
  },
  reactionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 3,
    elevation: 2,
  },
  reactionEmoji: {
    fontSize: 12,
  },
  reactionCount: {
    fontSize: 11,
  },
  retryBtn: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  retryText: {
    fontSize: 12,
    textDecorationLine: 'underline',
  },
  typingRow: {
    paddingHorizontal: 14,
    marginTop: 10,
    alignItems: 'flex-end',
    gap: 8,
  },
  typingBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 15,
    paddingVertical: 13,
    borderRadius: 20,
    borderWidth: 1,
  },
  typingDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  systemWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    marginVertical: 8,
  },
  systemCard: {
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 7,
    alignItems: 'center',
    maxWidth: '88%',
  },
  systemText: {
    fontSize: 12.5,
    textAlign: 'center',
    lineHeight: 18,
  },
  systemTime: {
    fontSize: 10.5,
    marginTop: 2,
  },
  groupSenderRow: {
    alignItems: 'center',
    gap: 4,
    marginBottom: 3,
    paddingHorizontal: 4,
  },
  groupSenderName: {
    fontSize: 12,
  },
  sharedImgWrap: {
    width: 224,
    height: 296,
    borderRadius: 14,
    overflow: 'hidden',
    marginBottom: 6,
    backgroundColor: 'rgba(0,0,0,0.14)',
  },
  sharedImg: {
    width: '100%',
    height: '100%',
  },
});
