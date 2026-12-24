import React, { memo } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';

export interface AuctionMatchItem {
  id: string;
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
  const cardBg = '#FFFFFF';
  const inkColor = '#24104E';
  const mutedColor = '#6B7280';

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: cardBg,
          shadowColor: '#D6C3F9',
        },
      ]}
    >
      <View style={styles.matchMeta}>
        <View style={styles.teamsRow}>
          <View style={styles.leftTeam}>
            {match.awayLogo ? (
              <Image
                source={{ uri: match.awayLogo }}
                style={styles.awayCrest}
                contentFit="contain"
                cachePolicy="memory-disk"
              />
            ) : (
              <View style={[styles.crestFallback, { backgroundColor: '#EFE9FB' }]} />
            )}
            <Text
              numberOfLines={1}
              style={[styles.teamName, { color: inkColor, fontFamily: boldFont }]}
            >
              {match.awayName}
            </Text>
          </View>

          <Text style={[styles.vsText, { fontFamily: boldFont }]}>VS</Text>

          <View style={styles.rightTeam}>
            <Text
              numberOfLines={1}
              style={[styles.teamName, { color: inkColor, fontFamily: boldFont }]}
            >
              {match.homeName}
            </Text>
            {match.homeLogo ? (
              <Image
                source={{ uri: match.homeLogo }}
                style={styles.homeCrest}
                contentFit="contain"
                cachePolicy="memory-disk"
              />
            ) : (
              <View style={[styles.crestFallback, { backgroundColor: '#EFE9FB' }]} />
            )}
          </View>
        </View>

        <View style={styles.timeRow}>
          <Text style={[styles.timeText, { color: mutedColor, fontFamily: mediumFont }]}>
            {match.timeLabel}
          </Text>
          <Ionicons name="time-outline" size={16} color={mutedColor} />
        </View>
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
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    paddingHorizontal: 21,
    paddingVertical: 14,
    gap: 12,
    width: '100%',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.35,
    shadowRadius: 4,
    elevation: 2,
  },
  matchMeta: {
    width: '100%',
    alignItems: 'center',
    gap: 8,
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
    gap: 12,
  },
  rightTeam: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 12,
  },
  awayCrest: {
    width: 24,
    height: 29,
  },
  homeCrest: {
    width: 26,
    height: 26,
  },
  crestFallback: {
    width: 26,
    height: 26,
    borderRadius: 13,
  },
  teamName: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  vsText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#6A2BD9',
    textAlign: 'center',
    paddingHorizontal: 8,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  timeText: {
    fontSize: 12,
    fontWeight: '500',
    textAlign: 'center',
  },
  timeIcon: {
    width: 16,
    height: 16,
  },
  bidButton: {
    backgroundColor: '#6A2BD9',
    borderRadius: 16,
    height: 44,
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  bidButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
    textAlign: 'center',
  },
  gavelWrap: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    transform: [{ scaleX: -1 }],
  },
});
