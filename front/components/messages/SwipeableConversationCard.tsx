import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  FadeInDown,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import {
  Archive,
  BellOff,
  Check,
  CheckCheck,
  ShieldBan,
  Trash2,
} from 'lucide-react-native';

import { ChatAvatar } from './ChatAvatar';
import { ChatUserBadges } from './ChatUserBadges';
import { useMessagesTheme } from './messagesTheme';
import type { DmConversationDTO } from '../../services/messagesApi';
import {
  formatIsoChatTime,
  getInitials,
  getPeerParticipant,
  isConversationBlocked,
} from '../../stores/useMessagesStore';

const ACTIONS_WIDTH = 174;
const SNAP_THRESHOLD = 64;

interface SwipeableConversationCardProps {
  item: DmConversationDTO;
  currentUserId: string | null;
  index: number;
  isAr: boolean;
  isSelected: boolean;
  selectionActive: boolean;
  isTyping: boolean;
  draftText: string;
  fonts: { regular: string; medium: string; semibold: string; bold: string };
  onPress: (item: DmConversationDTO) => void;
  onLongPress: (item: DmConversationDTO) => void;
  onMute: (id: string) => void;
  onArchive: (id: string) => void;
  onDelete: (id: string) => void;
}

export const SwipeableConversationCard = memo(function SwipeableConversationCard({
  item,
  currentUserId,
  index,
  isAr,
  isSelected,
  selectionActive,
  isTyping,
  draftText,
  fonts,
  onPress,
  onLongPress,
  onMute,
  onArchive,
  onDelete,
}: SwipeableConversationCardProps) {
  const { colors, isDark } = useMessagesTheme();
  const rowDir = isAr ? ('row-reverse' as const) : ('row' as const);
  const translateX = useSharedValue(0);
  const startX = useSharedValue(0);

  const closeSwipe = () => {
    translateX.value = withSpring(0, { damping: 20, stiffness: 260 });
  };

  // Swipe left to reveal Mute / Archive / Delete actions
  const panGesture = Gesture.Pan()
    .enabled(!selectionActive)
    .activeOffsetX([-16, 16])
    .failOffsetY([-12, 12])
    .onStart(() => {
      startX.value = translateX.value;
    })
    .onUpdate((e) => {
      const next = startX.value + e.translationX;
      if (next > 0) {
        translateX.value = next * 0.12;
      } else if (next < -ACTIONS_WIDTH) {
        translateX.value = -ACTIONS_WIDTH - Math.min(20, (-next - ACTIONS_WIDTH) * 0.25);
      } else {
        translateX.value = next;
      }
    })
    .onEnd((e) => {
      const shouldOpen = translateX.value < -SNAP_THRESHOLD || e.velocityX < -500;
      translateX.value = withSpring(shouldOpen ? -ACTIONS_WIDTH : 0, {
        damping: 20,
        stiffness: 260,
      });
    });

  const cardAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const bgColor = isSelected ? colors.cardSelected : colors.card;
  const borderColor = isSelected ? colors.cardSelected : colors.cardBorder;
  const peer = getPeerParticipant(item, currentUserId);
  const blocked = isConversationBlocked(item);
  const muted = item.myState.muted;
  const lastMsgObj = item.lastMessage;
  const hasDraft = Boolean(draftText.trim()) && !blocked;
  const isLastFromMe = Boolean(currentUserId && lastMsgObj?.senderId === currentUserId);
  const showReadTick =
    !isTyping &&
    !hasDraft &&
    !blocked &&
    isLastFromMe &&
    !lastMsgObj?.deleted;
  const lastSeq = lastMsgObj?.seq ?? 0;
  const isLastRead = lastSeq > 0 && peer.readUpToSeq >= lastSeq;
  const isLastDelivered = lastSeq > 0 && peer.deliveredUpToSeq >= lastSeq;

  return (
    <Animated.View
      entering={FadeInDown.duration(220).delay(Math.min(index * 35, 180))}
      layout={LinearTransition.springify().damping(18).stiffness(220)}
      style={styles.swipeWrap}
    >
      {/* Revealed Swipe Action Buttons on the right edge */}
      <View style={styles.actionsTray}>
        <Pressable
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            closeSwipe();
            onMute(item.id);
          }}
          style={[styles.swipeBtn, { backgroundColor: colors.swipeMute }]}
          accessibilityLabel={isAr ? 'كتم' : 'Mute'}
        >
          <BellOff size={18} color="#FFFFFF" />
        </Pressable>

        <Pressable
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            closeSwipe();
            onArchive(item.id);
          }}
          style={[styles.swipeBtn, { backgroundColor: colors.swipeArchive }]}
          accessibilityLabel={isAr ? 'أرشفة' : 'Archive'}
        >
          <Archive size={18} color="#FFFFFF" />
        </Pressable>

        <Pressable
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            closeSwipe();
            onDelete(item.id);
          }}
          style={[styles.swipeBtn, { backgroundColor: colors.swipeDelete }]}
          accessibilityLabel={isAr ? 'حذف' : 'Delete'}
        >
          <Trash2 size={18} color="#FFFFFF" />
        </Pressable>
      </View>

      <GestureDetector gesture={panGesture}>
        <Animated.View style={cardAnimStyle}>
          <Pressable
            onPress={() => {
              if (translateX.value < -10) {
                closeSwipe();
                return;
              }
              onPress(item);
            }}
            onLongPress={() => {
              closeSwipe();
              onLongPress(item);
            }}
            delayLongPress={240}
            style={[
              styles.card,
              {
                flexDirection: rowDir,
                backgroundColor: bgColor,
                borderColor,
              },
              !isDark && !isSelected && styles.cardShadowLight,
            ]}
          >
            <ChatAvatar
              uri={peer.avatar}
              initials={getInitials(peer.displayName)}
              size={50}
              selected={isSelected}
              isOnline={peer.isOnline && !blocked}
              ringColor={bgColor}
              fontFamily={fonts.bold}
            />

            <View style={[styles.cardContent, { alignItems: isAr ? 'flex-end' : 'flex-start' }]}>
              <View style={[styles.cardTopRow, { flexDirection: rowDir }]}>
                <Text
                  style={[
                    styles.userName,
                    {
                      fontFamily: fonts.bold,
                      color: isSelected ? '#FFFFFF' : colors.ink,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {peer.displayName}
                </Text>
                <ChatUserBadges
                  user={peer}
                  isAr={isAr}
                  size={15}
                  onSelectedCard={isSelected}
                />
                <Text
                  style={[
                    styles.timeText,
                    {
                      fontFamily: fonts.regular,
                      color: isSelected ? 'rgba(255,255,255,0.82)' : colors.subtle,
                    },
                  ]}
                >
                  {formatIsoChatTime(item.lastMessageAt || item.createdAt, isAr)}
                </Text>
              </View>

              {/* Live Subtitle: Typing / Draft / Last Message + Read Receipt */}
              <View style={[styles.subtitleRow, { flexDirection: rowDir }]}>
                {showReadTick ? (
                  isLastRead ? (
                    <CheckCheck
                      size={14}
                      color={isSelected ? '#FFFFFF' : colors.readReceiptCard}
                      strokeWidth={2.3}
                    />
                  ) : isLastDelivered ? (
                    <CheckCheck
                      size={14}
                      color={isSelected ? 'rgba(255,255,255,0.82)' : colors.subtle}
                      strokeWidth={2}
                    />
                  ) : (
                    <Check
                      size={14}
                      color={isSelected ? 'rgba(255,255,255,0.8)' : colors.subtle}
                    />
                  )
                ) : null}

                {isTyping && !blocked ? (
                  <Text
                    style={[
                      styles.lastMsg,
                      {
                        fontFamily: fonts.semibold,
                        color: isSelected
                          ? '#FFFFFF'
                          : isDark
                            ? colors.primaryLight
                            : colors.primary,
                        textAlign: isAr ? 'right' : 'left',
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {isAr ? 'يكتب الآن...' : 'Typing...'}
                  </Text>
                ) : hasDraft ? (
                  <Text
                    style={[
                      styles.lastMsg,
                      {
                        fontFamily: fonts.regular,
                        color: isSelected ? 'rgba(255,255,255,0.92)' : colors.muted,
                        textAlign: isAr ? 'right' : 'left',
                      },
                    ]}
                    numberOfLines={1}
                  >
                    <Text
                      style={{
                        fontFamily: fonts.bold,
                        color: isSelected ? '#FDE68A' : colors.draftBadge,
                      }}
                    >
                      {isAr ? 'مسودة: ' : 'Draft: '}
                    </Text>
                    {draftText.trim()}
                  </Text>
                ) : (
                  <Text
                    style={[
                      styles.lastMsg,
                      {
                        fontFamily: fonts.regular,
                        color: isSelected ? 'rgba(255,255,255,0.92)' : colors.muted,
                        textAlign: isAr ? 'right' : 'left',
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {blocked
                      ? isAr
                        ? 'تم حظر هذا المستخدم'
                        : 'User blocked'
                      : lastMsgObj?.deleted
                        ? isAr
                          ? 'تم حذف الرسالة'
                          : 'Message deleted'
                        : lastMsgObj?.text || (isAr ? 'ابدأ المحادثة الآن...' : 'Start chatting...')}
                  </Text>
                )}
              </View>
            </View>

            <View style={[styles.cardTrailing, { flexDirection: rowDir }]}>
              {muted ? (
                <BellOff
                  size={16}
                  color={isSelected ? 'rgba(255,255,255,0.85)' : colors.primary}
                />
              ) : null}
              {blocked ? (
                <ShieldBan
                  size={16}
                  color={isSelected ? '#FFFFFF' : colors.danger}
                />
              ) : null}
              {item.unreadCount > 0 && !blocked ? (
                <View
                  style={[
                    styles.unreadBadge,
                    {
                      backgroundColor: isSelected ? colors.cardSelectedAvatarBg : colors.primary,
                    },
                  ]}
                >
                  <Text style={[styles.unreadText, { fontFamily: fonts.bold }]}>
                    {item.unreadCount}
                  </Text>
                </View>
              ) : null}
            </View>
          </Pressable>
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  swipeWrap: {
    position: 'relative',
    justifyContent: 'center',
  },
  actionsTray: {
    position: 'absolute',
    right: 2,
    top: 4,
    bottom: 4,
    width: ACTIONS_WIDTH - 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
  },
  swipeBtn: {
    width: 48,
    height: '100%',
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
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
  subtitleRow: {
    alignItems: 'center',
    gap: 5,
    maxWidth: '100%',
  },
  lastMsg: {
    fontSize: 13,
    flexShrink: 1,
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
});
