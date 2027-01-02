import React, { memo } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import type { AuctionMatchItem } from './AuctionMatchCard';

interface AuctionTodayMatchesSectionProps {
  matches: AuctionMatchItem[];
  title: string;
  subtitle?: string;
  bidLabel: string;
  isAr: boolean;
  boldFont: string;
  mediumFont: string;
  onPressBid: (match: AuctionMatchItem) => void;
}

const CARD_WIDTH = 268;

const TodayMatchCard = memo(function TodayMatchCard({
  match,
  bidLabel,
  boldFont,
  mediumFont,
  onPressBid,
}: {
  match: AuctionMatchItem;
  bidLabel: string;
  boldFont: string;
  mediumFont: string;
  onPressBid: (match: AuctionMatchItem) => void;
}) {
  return (
    <LinearGradient
      colors={['#2B1268', '#1B0B3F']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={styles.card}
    >
      <View style={styles.liveRow}>
        <View style={styles.hotPill}>
          <MaterialCommunityIcons name="fire" size={12} color="#FDE047" />
          <Text style={[styles.hotText, { fontFamily: boldFont }]} numberOfLines={1}>
            {match.badgeText || ''}
          </Text>
        </View>
        <Text style={[styles.timeText, { fontFamily: mediumFont }]} numberOfLines={1}>
          {match.timeLabel}
        </Text>
      </View>

      <View style={styles.teamsRow}>
        <View style={styles.teamCol}>
          <View style={styles.crestBubble}>
            {match.awayLogo ? (
              <Image source={{ uri: match.awayLogo }} style={styles.crest} contentFit="contain" />
            ) : null}
          </View>
          <Text style={[styles.teamName, { fontFamily: boldFont }]} numberOfLines={1}>
            {match.awayName}
          </Text>
        </View>

        <Text style={[styles.vsText, { fontFamily: boldFont }]}>VS</Text>

        <View style={styles.teamCol}>
          <View style={styles.crestBubble}>
            {match.homeLogo ? (
              <Image source={{ uri: match.homeLogo }} style={styles.crest} contentFit="contain" />
            ) : null}
          </View>
          <Text style={[styles.teamName, { fontFamily: boldFont }]} numberOfLines={1}>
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
          colors={['#FDE68A', '#FACC15', '#F59E0B']}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.cta}
        >
          <Text style={[styles.ctaText, { fontFamily: boldFont }]}>{bidLabel}</Text>
          <View style={styles.gavelWrap}>
            <MaterialCommunityIcons name="gavel" size={17} color="#2E1065" />
          </View>
        </LinearGradient>
      </TouchableOpacity>
    </LinearGradient>
  );
});

/**
 * "Today's featured matches" rail (up to 3 popular fixtures).
 * Built and ready, but only rendered when SHOW_TODAY_FEATURED_MATCHES is enabled in auctionCatalog.
 */
export const AuctionTodayMatchesSection = memo(function AuctionTodayMatchesSection({
  matches,
  title,
  subtitle,
  bidLabel,
  isAr,
  boldFont,
  mediumFont,
  onPressBid,
}: AuctionTodayMatchesSectionProps) {
  if (matches.length === 0) return null;

  return (
    <View style={styles.section}>
      <View style={[styles.header, { alignItems: isAr ? 'flex-end' : 'flex-start' }]}>
        <View style={styles.titleRow}>
          <Text style={[styles.title, { fontFamily: boldFont }]}>{title}</Text>
          <View style={styles.accentBar} />
        </View>
        {subtitle ? (
          <Text style={[styles.subtitle, { fontFamily: mediumFont }]}>{subtitle}</Text>
        ) : null}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.rail}
        decelerationRate="fast"
        snapToInterval={CARD_WIDTH + 12}
      >
        {matches.map((m) => (
          <TodayMatchCard
            key={m.id}
            match={m}
            bidLabel={bidLabel}
            boldFont={boldFont}
            mediumFont={mediumFont}
            onPressBid={onPressBid}
          />
        ))}
      </ScrollView>
    </View>
  );
});

const styles = StyleSheet.create({
  section: {
    marginBottom: 6,
  },
  header: {
    paddingHorizontal: 20,
    marginBottom: 10,
    gap: 2,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  accentBar: {
    width: 4,
    height: 20,
    borderRadius: 2,
    backgroundColor: '#F5B301',
  },
  title: {
    fontSize: 19,
    fontWeight: '800',
    color: '#24104E',
  },
  subtitle: {
    fontSize: 12,
    color: '#7C6FA0',
  },
  rail: {
    paddingHorizontal: 20,
    gap: 12,
  },
  card: {
    width: CARD_WIDTH,
    borderRadius: 20,
    padding: 14,
    gap: 12,
    borderWidth: 1,
    borderColor: 'rgba(196, 181, 253, 0.3)',
  },
  liveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  hotPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(253, 224, 71, 0.14)',
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
    maxWidth: '60%',
  },
  hotText: {
    color: '#FDE68A',
    fontSize: 10.5,
    fontWeight: '800',
  },
  timeText: {
    color: 'rgba(226, 217, 245, 0.85)',
    fontSize: 11,
    flexShrink: 1,
  },
  teamsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  teamCol: {
    flex: 1,
    alignItems: 'center',
    gap: 5,
  },
  crestBubble: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'rgba(253, 224, 71, 0.85)',
  },
  crest: {
    width: 30,
    height: 30,
  },
  teamName: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '800',
    textAlign: 'center',
  },
  vsText: {
    color: '#FDE68A',
    fontSize: 12,
    fontWeight: '900',
    marginHorizontal: 4,
  },
  cta: {
    height: 40,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  ctaText: {
    color: '#2E1065',
    fontSize: 14,
    fontWeight: '800',
  },
  gavelWrap: {
    transform: [{ scaleX: -1 }],
  },
});
