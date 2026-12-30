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
  boldFont: string;
  mediumFont: string;
  onPressBid: (match: AuctionMatchItem) => void;
}

export const AuctionMatchCard = memo(function AuctionMatchCard({
  match,
  bidLabel,
  boldFont,
  mediumFont,
  onPressBid,
}: AuctionMatchCardProps) {
  if (match.category === 'legends') {
    const gradient = match.themeGradient ?? (['#3B0764', '#6D28D9', '#B45309'] as const);
    return (
      <View style={styles.legendsCardWrap}>
        {match.bannerImage ? (
          <Image
            source={match.bannerImage}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            cachePolicy="memory-disk"
          />
        ) : null}
        <LinearGradient
          colors={
            match.bannerImage
              ? ['rgba(12, 6, 28, 0.48)', 'rgba(12, 6, 28, 0.68)', 'rgba(10, 5, 22, 0.92)']
              : [gradient[0], gradient[1], gradient[2]]
          }
          start={{ x: 0, y: 0 }}
          end={{ x: 0, y: 1 }}
          style={styles.legendsCardInner}
        >
          <View style={styles.legendsHeaderRow}>
            <View style={styles.legendsIconCircle}>
              <MaterialCommunityIcons
                name={match.id === 'world-legends' ? 'crown' : 'star-four-points'}
                size={22}
                color="#FEF08A"
              />
            </View>
            <View style={styles.legendsCopy}>
              <Text style={[styles.legendsTitle, { fontFamily: boldFont }]}>
                {match.badgeText || match.homeName}
              </Text>
              {match.subtitle ? (
                <Text style={[styles.legendsSubtitle, { fontFamily: mediumFont }]} numberOfLines={2}>
                  {match.subtitle}
                </Text>
              ) : null}
            </View>
          </View>

          <View style={styles.legendsMetaPill}>
            <MaterialCommunityIcons name="lightning-bolt" size={14} color="#FEF08A" />
            <Text style={[styles.legendsMetaText, { fontFamily: boldFont }]}>
              {match.timeLabel}
            </Text>
          </View>

          <TouchableOpacity
            activeOpacity={0.86}
            onPress={() => onPressBid(match)}
            accessibilityRole="button"
            accessibilityLabel={`${bidLabel} ${match.homeName}`}
            style={styles.legendsBidButton}
          >
            <Text style={[styles.legendsBidText, { fontFamily: boldFont }]}>{bidLabel}</Text>
            <View style={styles.gavelWrap}>
              <MaterialCommunityIcons name="gavel" size={20} color="#2E1065" />
            </View>
          </TouchableOpacity>
        </LinearGradient>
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
      ) : null}
      <LinearGradient
        colors={
          match.bannerImage
            ? ['rgba(10, 6, 22, 0.45)', 'rgba(10, 6, 22, 0.72)', 'rgba(8, 4, 18, 0.92)']
            : ['#FFFFFF', '#F7F5FC', '#F3EDFF']
        }
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={styles.derbyCardInner}
      >
        {match.badgeText ? (
          <View style={styles.derbyBadgePill}>
            <Text style={[styles.derbyBadgeText, { fontFamily: boldFont }]}>
              {match.badgeText}
            </Text>
          </View>
        ) : null}

        <View style={styles.matchMeta}>
          <View style={styles.teamsRow}>
            <View style={styles.leftTeam}>
              <View style={styles.crestBadgeCircle}>
                {match.awayLogo ? (
                  <Image
                    source={{ uri: match.awayLogo }}
                    style={styles.clubCrest}
                    contentFit="contain"
                    cachePolicy="memory-disk"
                  />
                ) : (
                  <View style={styles.crestFallback} />
                )}
              </View>
              <Text numberOfLines={1} style={[styles.teamName, { fontFamily: boldFont }]}>
                {match.awayName}
              </Text>
            </View>

            <View style={styles.vsBadge}>
              <Text style={[styles.vsText, { fontFamily: boldFont }]}>VS</Text>
            </View>

            <View style={styles.rightTeam}>
              <Text numberOfLines={1} style={[styles.teamName, { fontFamily: boldFont }]}>
                {match.homeName}
              </Text>
              <View style={styles.crestBadgeCircle}>
                {match.homeLogo ? (
                  <Image
                    source={{ uri: match.homeLogo }}
                    style={styles.clubCrest}
                    contentFit="contain"
                    cachePolicy="memory-disk"
                  />
                ) : (
                  <View style={styles.crestFallback} />
                )}
              </View>
            </View>
          </View>

          <Text style={[styles.timeText, { fontFamily: mediumFont }]}>
            {match.timeLabel}
          </Text>
        </View>

        <TouchableOpacity
          activeOpacity={0.85}
          onPress={() => onPressBid(match)}
          accessibilityRole="button"
          accessibilityLabel={`${bidLabel} ${match.homeName} vs ${match.awayName}`}
          style={styles.bidButton}
        >
          <Text style={[styles.bidButtonText, { fontFamily: boldFont }]}>{bidLabel}</Text>
          <View style={styles.gavelWrap}>
            <MaterialCommunityIcons name="gavel" size={20} color="#FFFFFF" />
          </View>
        </TouchableOpacity>
      </LinearGradient>
    </View>
  );
});

const styles = StyleSheet.create({
  legendsCardWrap: {
    borderRadius: 20,
    overflow: 'hidden',
    width: '100%',
    borderWidth: 1.5,
    borderColor: 'rgba(253, 224, 71, 0.65)',
    shadowColor: '#4C1D95',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 8,
    elevation: 5,
  },
  legendsCardInner: {
    paddingHorizontal: 18,
    paddingVertical: 16,
    gap: 11,
    width: '100%',
  },
  legendsHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  legendsIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(15, 10, 34, 0.55)',
    borderWidth: 1.5,
    borderColor: 'rgba(254, 240, 138, 0.78)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  legendsCopy: {
    flex: 1,
    alignItems: 'flex-end',
    gap: 3,
  },
  legendsTitle: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'right',
    textShadowColor: 'rgba(0, 0, 0, 0.65)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  legendsSubtitle: {
    color: 'rgba(248, 250, 252, 0.92)',
    fontSize: 12,
    lineHeight: 17,
    textAlign: 'right',
  },
  legendsMetaPill: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(10, 5, 24, 0.62)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: 'rgba(254, 240, 138, 0.48)',
  },
  legendsMetaText: {
    color: '#FEF08A',
    fontSize: 11,
    fontWeight: '700',
  },
  legendsBidButton: {
    width: '100%',
    height: 44,
    borderRadius: 13,
    backgroundColor: '#FDE047',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  legendsBidText: {
    fontSize: 15,
    fontWeight: '800',
    color: '#2E1065',
  },
  derbyCardWrap: {
    borderRadius: 18,
    overflow: 'hidden',
    width: '100%',
    borderWidth: 1,
    borderColor: 'rgba(196, 181, 253, 0.4)',
    shadowColor: '#3B0764',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.28,
    shadowRadius: 6,
    elevation: 4,
  },
  derbyCardInner: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 10,
    width: '100%',
  },
  derbyBadgePill: {
    alignSelf: 'center',
    backgroundColor: 'rgba(15, 10, 34, 0.68)',
    borderWidth: 1,
    borderColor: 'rgba(216, 180, 254, 0.5)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 3,
  },
  derbyBadgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  matchMeta: {
    width: '100%',
    alignItems: 'center',
    gap: 6,
  },
  teamsRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  leftTeam: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  rightTeam: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
  },
  crestBadgeCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 4,
  },
  clubCrest: {
    width: 26,
    height: 26,
  },
  crestFallback: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#E9D5FF',
  },
  teamName: {
    fontSize: 14,
    fontWeight: '800',
    color: '#FFFFFF',
    flexShrink: 1,
    textShadowColor: 'rgba(0, 0, 0, 0.65)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  vsBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(106, 43, 217, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(233, 213, 255, 0.5)',
    marginHorizontal: 6,
  },
  vsText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#FEF08A',
  },
  timeText: {
    fontSize: 11,
    color: 'rgba(226, 217, 245, 0.88)',
  },
  bidButton: {
    width: '100%',
    height: 44,
    borderRadius: 13,
    backgroundColor: '#6A2BD9',
    borderWidth: 1,
    borderColor: 'rgba(216, 180, 254, 0.45)',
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
  gavelWrap: {
    transform: [{ scaleX: -1 }],
  },
});
