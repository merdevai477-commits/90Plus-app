import React, { memo } from 'react';
import { StyleSheet, Text, TouchableOpacity, View, type ImageSourcePropType } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { MaterialCommunityIcons } from '@expo/vector-icons';

export interface AuctionMatchItem {
  id: string;
  category?: 'legends' | 'derby';
  bannerImage?: ImageSourcePropType;
  badgeText?: string;
  subtitle?: string;
  themeGradient?: readonly [string, string, string];
  homeTeamId?: number;
  awayTeamId?: number;
  homeName: string;
  homeLogo: string | null;
  awayName: string;
  awayLogo: string | null;
  timeLabel: string;
}

interface AuctionMatchCardProps {
  match: AuctionMatchItem;
  bidLabel: string;
  isDark?: boolean;
  disabledByDailyLimit?: boolean;
  boldFont: string;
  mediumFont: string;
  onPressBid: (match: AuctionMatchItem) => void;
}

const GOLD_GRADIENT = ['#FDE68A', '#FACC15', '#F59E0B'] as const;
const PURPLE_GRADIENT = ['#8B3DFF', '#6A2BD9', '#4C1D95'] as const;
const DISABLED_GRADIENT = ['#9CA3AF', '#6B7280', '#4B5563'] as const;

function CrestBubble({ uri }: { uri: string | null }) {
  return (
    <View style={styles.crestRing}>
      <View style={styles.crestBubble}>
        {uri ? (
          <Image
            source={{ uri }}
            style={styles.clubCrest}
            contentFit="contain"
            cachePolicy="memory-disk"
          />
        ) : (
          <View style={styles.crestFallback} />
        )}
      </View>
    </View>
  );
}

export const AuctionMatchCard = memo(function AuctionMatchCard({
  match,
  bidLabel,
  disabledByDailyLimit = false,
  boldFont,
  mediumFont,
  onPressBid,
}: AuctionMatchCardProps) {
  if (match.category === 'legends') {
    const gradient = match.themeGradient ?? (['#3B0764', '#6D28D9', '#B45309'] as const);
    const isWorld = match.id === 'world-legends';

    return (
      <View style={styles.legendsCardWrap}>
        {match.bannerImage ? (
          <Image
            source={match.bannerImage}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            cachePolicy="memory-disk"
          />
        ) : (
          <LinearGradient
            colors={[gradient[0], gradient[1], gradient[2]]}
            style={StyleSheet.absoluteFill}
          />
        )}

        {/* Scrim: light at the top so the banner art shines, deep at the bottom for text/CTA legibility */}
        <LinearGradient
          colors={['rgba(14, 6, 32, 0.18)', 'rgba(14, 6, 32, 0.62)', 'rgba(10, 4, 24, 0.95)']}
          locations={[0, 0.5, 1]}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />

        <View style={styles.legendsInner}>
          <View style={styles.legendsTopRow}>
            <View style={styles.legendsMetaPill}>
              <MaterialCommunityIcons name="lightning-bolt" size={13} color="#FDE047" />
              <Text style={[styles.legendsMetaText, { fontFamily: boldFont }]} numberOfLines={1}>
                {match.timeLabel}
              </Text>
            </View>

            <LinearGradient colors={GOLD_GRADIENT} style={styles.legendsIconRing}>
              <View style={styles.legendsIconCore}>
                <MaterialCommunityIcons
                  name={isWorld ? 'crown' : 'star-four-points'}
                  size={20}
                  color="#FDE047"
                />
              </View>
            </LinearGradient>
          </View>

          <View style={styles.legendsCopy}>
            <Text style={[styles.legendsTitle, { fontFamily: boldFont }]} numberOfLines={1}>
              {match.badgeText || match.homeName}
            </Text>
            {match.subtitle ? (
              <Text style={[styles.legendsSubtitle, { fontFamily: mediumFont }]} numberOfLines={2}>
                {match.subtitle}
              </Text>
            ) : null}
          </View>

          <TouchableOpacity
            activeOpacity={0.88}
            onPress={() => onPressBid(match)}
            accessibilityRole="button"
            accessibilityLabel={`${bidLabel} ${match.homeName}`}
          >
            <LinearGradient
              colors={disabledByDailyLimit ? DISABLED_GRADIENT : GOLD_GRADIENT}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={[
                styles.legendsBidButton,
                disabledByDailyLimit && styles.disabledBidButton,
              ]}
            >
              <Text
                style={[
                  styles.legendsBidText,
                  { fontFamily: boldFont },
                  disabledByDailyLimit && styles.disabledBidText,
                ]}
              >
                {bidLabel}
              </Text>
              <View style={styles.gavelWrap}>
                <MaterialCommunityIcons
                  name="gavel"
                  size={20}
                  color={disabledByDailyLimit ? '#E5E7EB' : '#2E1065'}
                />
              </View>
            </LinearGradient>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.derbyCardWrap}>
      {match.bannerImage ? (
        <Image
          source={match.bannerImage}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          cachePolicy="memory-disk"
        />
      ) : (
        <LinearGradient colors={['#2A1060', '#1B0B3F']} style={StyleSheet.absoluteFill} />
      )}

      <LinearGradient
        colors={['rgba(12, 6, 28, 0.42)', 'rgba(12, 6, 28, 0.74)', 'rgba(8, 4, 20, 0.94)']}
        locations={[0, 0.55, 1]}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />

      <View style={styles.derbyInner}>
        <View style={styles.derbyTopRow}>
          <Text style={[styles.derbyTimeText, { fontFamily: mediumFont }]} numberOfLines={1}>
            {match.timeLabel}
          </Text>
          {match.badgeText ? (
            <View style={styles.derbyBadgePill}>
              <Text style={[styles.derbyBadgeText, { fontFamily: boldFont }]} numberOfLines={1}>
                {match.badgeText}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={styles.teamsRow}>
          <View style={styles.teamCol}>
            <CrestBubble uri={match.awayLogo} />
            <Text numberOfLines={1} style={[styles.teamName, { fontFamily: boldFont }]}>
              {match.awayName}
            </Text>
          </View>

          <View style={styles.vsBadge}>
            <Text style={[styles.vsText, { fontFamily: boldFont }]}>VS</Text>
          </View>

          <View style={styles.teamCol}>
            <CrestBubble uri={match.homeLogo} />
            <Text numberOfLines={1} style={[styles.teamName, { fontFamily: boldFont }]}>
              {match.homeName}
            </Text>
          </View>
        </View>

        <TouchableOpacity
          activeOpacity={0.88}
          onPress={() => onPressBid(match)}
          accessibilityRole="button"
          accessibilityLabel={`${bidLabel} ${match.homeName} vs ${match.awayName}`}
        >
          <LinearGradient
            colors={disabledByDailyLimit ? DISABLED_GRADIENT : PURPLE_GRADIENT}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={[
              styles.bidButton,
              disabledByDailyLimit && styles.disabledBidButton,
            ]}
          >
            <Text
              style={[
                styles.bidButtonText,
                { fontFamily: boldFont },
                disabledByDailyLimit && styles.disabledBidText,
              ]}
            >
              {bidLabel}
            </Text>
            <View style={styles.gavelWrap}>
              <MaterialCommunityIcons
                name="gavel"
                size={19}
                color={disabledByDailyLimit ? '#E5E7EB' : '#FFFFFF'}
              />
            </View>
          </LinearGradient>
        </TouchableOpacity>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  /* ───────── Legends (hero-style featured cards) ───────── */
  legendsCardWrap: {
    borderRadius: 22,
    overflow: 'hidden',
    width: '100%',
    minHeight: 188,
    borderWidth: 1.2,
    borderColor: 'rgba(253, 224, 71, 0.55)',
    backgroundColor: '#1B0B3F',
    shadowColor: '#4C1D95',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.32,
    shadowRadius: 14,
    elevation: 7,
  },
  legendsInner: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 14,
    justifyContent: 'space-between',
    gap: 10,
  },
  legendsTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  legendsIconRing: {
    width: 44,
    height: 44,
    borderRadius: 22,
    padding: 1.8,
  },
  legendsIconCore: {
    flex: 1,
    borderRadius: 22,
    backgroundColor: 'rgba(22, 10, 48, 0.92)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  legendsMetaPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(12, 6, 28, 0.62)',
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: 'rgba(253, 224, 71, 0.42)',
    maxWidth: '72%',
  },
  legendsMetaText: {
    color: '#FDE68A',
    fontSize: 11,
    fontWeight: '700',
  },
  legendsCopy: {
    alignItems: 'flex-end',
    gap: 3,
  },
  legendsTitle: {
    color: '#FFFFFF',
    fontSize: 21,
    lineHeight: 28,
    fontWeight: '800',
    textAlign: 'right',
    textShadowColor: 'rgba(0, 0, 0, 0.7)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 6,
  },
  legendsSubtitle: {
    color: 'rgba(241, 236, 255, 0.9)',
    fontSize: 12.5,
    lineHeight: 18,
    textAlign: 'right',
  },
  legendsBidButton: {
    width: '100%',
    height: 46,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    shadowColor: '#F59E0B',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 8,
    elevation: 4,
  },
  legendsBidText: {
    fontSize: 15.5,
    fontWeight: '800',
    color: '#2E1065',
  },

  /* ───────── Derby cards (compact, crest-focused) ───────── */
  derbyCardWrap: {
    borderRadius: 20,
    overflow: 'hidden',
    width: '100%',
    borderWidth: 1,
    borderColor: 'rgba(196, 181, 253, 0.35)',
    backgroundColor: '#1B0B3F',
    shadowColor: '#3B0764',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.28,
    shadowRadius: 10,
    elevation: 5,
  },
  derbyInner: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 14,
    gap: 12,
  },
  derbyTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  derbyBadgePill: {
    backgroundColor: 'rgba(15, 10, 34, 0.62)',
    borderWidth: 1,
    borderColor: 'rgba(216, 180, 254, 0.45)',
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 4,
    maxWidth: '62%',
  },
  derbyBadgeText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '800',
  },
  derbyTimeText: {
    flexShrink: 1,
    fontSize: 11,
    color: 'rgba(226, 217, 245, 0.85)',
  },
  teamsRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  teamCol: {
    flex: 1,
    alignItems: 'center',
    gap: 6,
  },
  crestRing: {
    width: 56,
    height: 56,
    borderRadius: 28,
    padding: 2,
    backgroundColor: 'rgba(253, 224, 71, 0.85)',
  },
  crestBubble: {
    flex: 1,
    borderRadius: 26,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  clubCrest: {
    width: 36,
    height: 36,
  },
  crestFallback: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#E9D5FF',
  },
  teamName: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#FFFFFF',
    textAlign: 'center',
    textShadowColor: 'rgba(0, 0, 0, 0.7)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  vsBadge: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(106, 43, 217, 0.85)',
    borderWidth: 1.5,
    borderColor: 'rgba(253, 224, 71, 0.75)',
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 6,
  },
  vsText: {
    fontSize: 12,
    fontWeight: '900',
    color: '#FDE68A',
  },
  bidButton: {
    width: '100%',
    height: 44,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(216, 180, 254, 0.5)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  bidButtonText: {
    fontSize: 15,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  disabledBidButton: {
    borderColor: 'rgba(209, 213, 219, 0.35)',
    shadowOpacity: 0,
    elevation: 0,
  },
  disabledBidText: {
    color: '#F3F4F6',
  },
  gavelWrap: {
    transform: [{ scaleX: -1 }],
  },
});
