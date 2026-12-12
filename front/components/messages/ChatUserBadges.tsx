import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { ACCENT } from '../../constants/ui';
import BadgeIcon from '../identity/BadgeIcon';
import DeveloperBadge from '../profile/DeveloperBadge';
import VerifiedBadge from '../profile/VerifiedBadge';
import type { DmBadgeDTO } from '../../services/messagesApi';

export interface BadgeUserLike {
  isVerified?: boolean;
  verified?: boolean;
  isDeveloper?: boolean;
  badge?: Pick<DmBadgeDTO, 'key' | 'accent'> | null;
  equippedBadge?: { key: string; accent: string } | null;
}

interface ChatUserBadgesProps {
  user: BadgeUserLike;
  isAr: boolean;
  size?: number;
  /** When true (e.g. inside Profile Quick-Sheet), tapping Verified/Developer opens official info modal */
  interactive?: boolean;
  /** When card is selected (purple background), add subtle white ring for crisp contrast */
  onSelectedCard?: boolean;
}

/**
 * Renders the user's official 90Plus identity badges next to their name:
 * - Blue Verified badge
 * - Developer badge
 * - Any equipped 90Plus hexagonal BadgeIcon (king_game, prediction_accuracy, etc.)
 */
export const ChatUserBadges = memo(function ChatUserBadges({
  user,
  isAr,
  size = 16,
  interactive = false,
  onSelectedCard = false,
}: ChatUserBadgesProps) {
  const isVerified = Boolean(user.isVerified ?? user.verified);
  const equippedBadge = user.badge ?? user.equippedBadge ?? null;
  const hasAny = Boolean(isVerified || user.isDeveloper || equippedBadge);
  if (!hasAny) return null;

  return (
    <View
      style={[
        styles.row,
        { flexDirection: isAr ? 'row-reverse' : 'row' },
      ]}
    >
      {isVerified ? (
        interactive ? (
          <VerifiedBadge size={size} />
        ) : (
          <View
            style={[
              styles.verifiedCircle,
              {
                width: size,
                height: size,
                borderRadius: size / 2,
                borderWidth: onSelectedCard ? 1 : 0,
                borderColor: onSelectedCard ? '#FFFFFF' : 'transparent',
              },
            ]}
          >
            <Ionicons name="checkmark" size={Math.round(size * 0.68)} color="#FFFFFF" />
          </View>
        )
      ) : null}

      {user.isDeveloper ? (
        interactive ? (
          <DeveloperBadge size={size} />
        ) : (
          <View
            style={[
              styles.devCircle,
              {
                width: size,
                height: size,
                borderRadius: size / 2,
                borderColor: onSelectedCard ? '#FFFFFF' : ACCENT,
              },
            ]}
          >
            <Ionicons
              name="person"
              size={Math.round(size * 0.54)}
              color={onSelectedCard ? '#FFFFFF' : ACCENT}
            />
            <Ionicons
              name="star"
              size={Math.round(size * 0.3)}
              color={onSelectedCard ? '#FDE68A' : ACCENT}
              style={styles.devStar}
            />
          </View>
        )
      ) : null}

      {equippedBadge ? (
        <BadgeIcon
          badgeKey={equippedBadge.key}
          accent={equippedBadge.accent}
          size={size + 2}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    alignItems: 'center',
    gap: 4,
  },
  verifiedCircle: {
    backgroundColor: '#3B82F6',
    alignItems: 'center',
    justifyContent: 'center',
  },
  devCircle: {
    backgroundColor: 'rgba(139, 92, 246, 0.22)',
    borderWidth: 1.2,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  devStar: {
    position: 'absolute',
    top: 1,
    right: 1,
  },
});
