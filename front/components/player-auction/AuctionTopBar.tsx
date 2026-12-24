import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';

import { formatCoins } from './auctionEngine';

const COIN_STAR_ICON = require('../../assets/images/auction/coin-star.svg');
const BACK_CIRCLE_ICON = require('../../assets/images/auction/back-circle.svg');

interface AuctionTopBarProps {
  title: string;
  budget?: number | null;
  topInset: number;
  isDark: boolean;
  boldFont: string;
  onBack: () => void;
}

export const AuctionTopBar = memo(function AuctionTopBar({
  title,
  budget,
  topInset,
  isDark,
  boldFont,
  onBack,
}: AuctionTopBarProps) {
  const bg = isDark ? '#120C21' : '#FFFFFF';
  const ink = isDark ? '#FFFFFF' : '#24104E';

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: bg,
          paddingTop: Math.max(topInset, 10),
          shadowColor: '#000000',
        },
      ]}
    >
      <View style={styles.bar}>
        <View style={styles.sideLeft}>
          {typeof budget === 'number' ? (
            <View
              style={[
                styles.budgetPill,
                {
                  backgroundColor: isDark ? 'rgba(106,43,217,0.28)' : '#E9D5FF',
                  borderColor: isDark ? 'rgba(168,85,247,0.4)' : '#EAD8FE',
                },
              ]}
            >
              <Image source={COIN_STAR_ICON} style={styles.coinIcon} contentFit="contain" />
              <Text
                style={[
                  styles.budgetText,
                  { color: isDark ? '#E9D5FF' : '#4B1FA3', fontFamily: boldFont },
                ]}
              >
                {formatCoins(budget)}
              </Text>
            </View>
          ) : null}
        </View>

        <Text numberOfLines={1} style={[styles.title, { color: ink, fontFamily: boldFont }]}>
          {title}
        </Text>

        <Pressable
          onPress={onBack}
          hitSlop={10}
          accessibilityRole="button"
          style={styles.sideRight}
        >
          <View style={styles.backIconFlip}>
            <Image source={BACK_CIRCLE_ICON} style={styles.backIcon} contentFit="contain" />
          </View>
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    width: '100%',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.14,
    shadowRadius: 2,
    elevation: 4,
    zIndex: 10,
  },
  bar: {
    height: 66,
    paddingHorizontal: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sideLeft: {
    width: 106,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  sideRight: {
    width: 106,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  budgetPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 24,
    borderWidth: 1,
  },
  coinIcon: {
    width: 16,
    height: 16,
  },
  budgetText: {
    fontSize: 13,
    fontWeight: '700',
  },
  title: {
    flex: 1,
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
  },
  backIconFlip: {
    width: 32,
    height: 32,
    transform: [{ scaleX: -1 }],
  },
  backIcon: {
    width: 32,
    height: 32,
  },
});
