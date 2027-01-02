import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  RefreshControl,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '@clerk/clerk-expo';

import { useTranslation } from '../../src/i18n';
import { useLanguageStore } from '../../src/i18n/store';
import { useAppFeaturesStore } from '../../src/stores/appFeaturesStore';
import { useAppFont, useScreenFont } from '../../utils/fontSetup';
import {
  DAILY_AUCTION_LIMIT,
  fetchTodayAuctionMatches,
  getDailyAuctionUsage,
} from '../../services/playerAuction.service';
import {
  preloadAuctionInterstitial,
  showAuctionInterstitialBeforeMatch,
} from '../../services/auctionInterstitialAd';
import { toastManager } from '../../services/toastManager';

import {
  SHOW_TODAY_FEATURED_MATCHES,
  TODAY_FEATURED_MATCHES_LIMIT,
  getCuratedAuctionModes,
} from './auctionCatalog';
import { AuctionMatchCard, type AuctionMatchItem } from './AuctionMatchCard';
import { AuctionFloatingTabs, type AuctionTabKey } from './AuctionFloatingTabs';
import { AuctionRankingTab } from './AuctionRankingTab';
import { AuctionInfoTab } from './AuctionInfoTab';
import { AuctionTodayMatchesSection } from './AuctionTodayMatchesSection';

const HERO_BG = require('../../assets/images/auction/hero-bg.png');

type ListRow =
  | { kind: 'header'; id: string; title: string; subtitle: string; count: number }
  | { kind: 'match'; id: string; match: AuctionMatchItem };

export default function PlayerAuctionHomeScreen() {
  useScreenFont();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { getToken } = useAuth();
  const { width: screenWidth } = useWindowDimensions();
  const { t } = useTranslation();
  const language = useLanguageStore((s) => s.language);
  const isAr = language === 'ar';

  const boldFont = useAppFont(700);
  const semiBoldFont = useAppFont(600);
  const mediumFont = useAppFont(500);
  const regularFont = useAppFont(400);

  const [activeTab, setActiveTab] = useState<AuctionTabKey>('auction');
  const [refreshing, setRefreshing] = useState(false);
  const [remainingToday, setRemainingToday] = useState<number | null>(null);
  const [todayMatches, setTodayMatches] = useState<AuctionMatchItem[]>([]);
  const startingMatchRef = useRef(false);
  const adsEnabled = useAppFeaturesStore((s) => s.adsEnabled);

  // Preload interstitial ad whenever the auction hub is focused & remote ads flag is on
  useFocusEffect(
    useCallback(() => {
      if (adsEnabled) {
        preloadAuctionInterstitial();
      }
    }, [adsEnabled]),
  );

  // Refresh remaining daily matches each time the hub is focused
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void (async () => {
        const token = await getToken().catch(() => null);
        const usage = await getDailyAuctionUsage(token).catch(() => null);
        if (active && usage) setRemainingToday(usage.remaining);
      })();
      return () => {
        active = false;
      };
    }, [getToken]),
  );

  // Today's featured matches rail (hidden until SHOW_TODAY_FEATURED_MATCHES is enabled)
  useFocusEffect(
    useCallback(() => {
      if (!SHOW_TODAY_FEATURED_MATCHES) return undefined;
      let active = true;
      void fetchTodayAuctionMatches(isAr ? 'ar' : 'en')
        .then((rows) => {
          if (!active) return;
          const mapped: AuctionMatchItem[] = rows
            .slice(0, TODAY_FEATURED_MATCHES_LIMIT)
            .map((m) => ({
              id: String(m.id),
              category: 'derby',
              badgeText: m.leagueName,
              homeTeamId: m.homeTeamId,
              awayTeamId: m.awayTeamId,
              homeName: m.homeName,
              homeLogo: m.homeLogo,
              awayName: m.awayName,
              awayLogo: m.awayLogo,
              timeLabel: new Date(m.kickoffAt).toLocaleTimeString(isAr ? 'ar-EG' : 'en-US', {
                hour: '2-digit',
                minute: '2-digit',
              }),
            }));
          setTodayMatches(mapped);
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    }, [isAr]),
  );

  // Proportional hero height matching Figma 430x445
  const heroHeight = useMemo(
    () => Math.round(Math.max(380, Math.min(450, screenWidth * (430 / 430)))),
    [screenWidth],
  );

  const auctionMatches = useMemo<AuctionMatchItem[]>(() => getCuratedAuctionModes(isAr), [isAr]);

  const rows = useMemo<ListRow[]>(() => {
    const legends = auctionMatches.filter((m) => m.category === 'legends');
    const derbies = auctionMatches.filter((m) => m.category !== 'legends');
    const out: ListRow[] = [];
    if (legends.length > 0) {
      out.push({
        kind: 'header',
        id: 'hdr-legends',
        title: isAr ? 'أساطير كرة القدم' : 'Football Legends',
        subtitle: isAr ? 'ابنِ تشكيلة أحلامك من عمالقة اللعبة' : 'Build your dream XI from the greats',
        count: legends.length,
      });
      legends.forEach((m) => out.push({ kind: 'match', id: m.id, match: m }));
    }
    if (derbies.length > 0) {
      out.push({
        kind: 'header',
        id: 'hdr-derbies',
        title: isAr ? 'الديربيات والقمم' : 'Derbies & Big Clashes',
        subtitle: isAr ? 'أقوى مواجهات الأندية في العالم' : 'The biggest club rivalries on the planet',
        count: derbies.length,
      });
      derbies.forEach((m) => out.push({ kind: 'match', id: m.id, match: m }));
    }
    return out;
  }, [auctionMatches, isAr]);

  const loadMatches = useCallback(async (isPull = false) => {
    if (!isPull) return;
    setRefreshing(true);
    setTimeout(() => setRefreshing(false), 350);
  }, []);

  const openAuctionForMatch = useCallback(
    (match: AuctionMatchItem, mode: 'real' | 'ai' = 'real') => {
      router.push({
        pathname: '/player-auction/play',
        params: {
          matchId: match.id,
          homeTeamId: match.homeTeamId ? String(match.homeTeamId) : '',
          awayTeamId: match.awayTeamId ? String(match.awayTeamId) : '',
          homeName: match.homeName,
          awayName: match.awayName,
          homeLogo: match.homeLogo ?? '',
          awayLogo: match.awayLogo ?? '',
          timeLabel: match.timeLabel,
          mode,
        },
      } as never);
    },
    [router],
  );

  const handleCreateRoom = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    router.push('/player-auction/create-room' as never);
  }, [router]);

  const handleBidMatch = useCallback(
    async (match: AuctionMatchItem) => {
      if (startingMatchRef.current) return;
      startingMatchRef.current = true;
      try {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        const token = await getToken().catch(() => null);
        const usage = await getDailyAuctionUsage(token);
        setRemainingToday(usage.remaining);
        if (usage.remaining <= 0) {
          toastManager.showInfo(
            isAr ? 'الحد اليومي للمزاد' : 'Daily Auction Limit',
            isAr
              ? 'خلصت الـ 30 مباراة بتوع النهارده — تعالى بكرة!'
              : 'You finished all 30 matches for today — come back tomorrow!',
          );
          return;
        }
        await showAuctionInterstitialBeforeMatch();
        openAuctionForMatch(match, 'real');
      } finally {
        startingMatchRef.current = false;
      }
    },
    [getToken, isAr, openAuctionForMatch],
  );

  const handleSelectTab = useCallback((tab: AuctionTabKey) => {
    Haptics.selectionAsync().catch(() => {});
    setActiveTab(tab);
  }, []);

  const renderHeroAndHeader = useCallback(() => {
    return (
      <View>
        <View style={[styles.heroContainer, { height: heroHeight }]}>
          <Image source={HERO_BG} style={styles.heroImage} contentFit="cover" />
          <LinearGradient
            colors={['rgba(18, 6, 42, 0.5)', 'rgba(18, 6, 42, 0.32)', 'rgba(18, 6, 42, 0.5)']}
            locations={[0, 0.5, 1]}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          <LinearGradient
            colors={['rgba(247,245,252,0)', '#F7F5FC']}
            locations={[0.66, 1]}
            style={styles.heroGradient}
          />

          <View
            style={[
              styles.heroTitleBlock,
              { top: Math.max(insets.top + 44, Math.round(heroHeight * 0.24)) },
            ]}
          >
            <View style={styles.heroTextStack}>
              <View style={styles.heroTitleRow}>
                <MaterialCommunityIcons name="gavel" size={26} color="#FDE047" />
                <Text style={[styles.heroTitle, { fontFamily: boldFont }]}>
                  {t.playerAuction.heroTitle}
                </Text>
              </View>
              <Text style={[styles.heroSubtitle, { fontFamily: semiBoldFont }]}>
                {t.playerAuction.heroSubtitle}
              </Text>
            </View>
          </View>

          <View style={[styles.heroBottomBlock, { bottom: Math.round(heroHeight * 0.04) }]}>
            {remainingToday !== null ? (
              <View style={styles.remainingChip}>
                <MaterialCommunityIcons name="lightning-bolt" size={14} color="#FDE047" />
                <Text style={[styles.remainingText, { fontFamily: boldFont }]}>
                  {isAr
                    ? `متبقي لك ${remainingToday} من ${DAILY_AUCTION_LIMIT} مباراة اليوم`
                    : `${remainingToday} of ${DAILY_AUCTION_LIMIT} matches left today`}
                </Text>
              </View>
            ) : null}

            <TouchableOpacity
              activeOpacity={0.88}
              onPress={handleCreateRoom}
              accessibilityRole="button"
              accessibilityLabel={t.playerAuction.createRoom}
            >
              <LinearGradient
                colors={['#8B3DFF', '#6A2BD9', '#4C1D95']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.createRoomButton}
              >
                <View style={styles.createRoomPlus}>
                  <Ionicons name="add" size={20} color="#4C1D95" />
                </View>
                <Text style={[styles.createRoomText, { fontFamily: boldFont }]}>
                  {t.playerAuction.createRoom}
                </Text>
              </LinearGradient>
            </TouchableOpacity>
          </View>
        </View>

        {SHOW_TODAY_FEATURED_MATCHES && todayMatches.length > 0 ? (
          <AuctionTodayMatchesSection
            matches={todayMatches}
            title={t.playerAuction.todaysMatches}
            subtitle={isAr ? 'أبرز 3 مباريات جماهيرية اليوم' : "Today's top 3 crowd favorites"}
            bidLabel={t.playerAuction.bidNow}
            isAr={isAr}
            boldFont={boldFont}
            mediumFont={mediumFont}
            onPressBid={handleBidMatch}
          />
        ) : null}
      </View>
    );
  }, [
    boldFont,
    handleBidMatch,
    handleCreateRoom,
    heroHeight,
    insets.top,
    isAr,
    mediumFont,
    remainingToday,
    semiBoldFont,
    t.playerAuction.bidNow,
    t.playerAuction.createRoom,
    t.playerAuction.heroSubtitle,
    t.playerAuction.heroTitle,
    t.playerAuction.todaysMatches,
    todayMatches,
  ]);

  const renderRow = useCallback(
    ({ item }: { item: ListRow }) => {
      if (item.kind === 'header') {
        return (
          <View style={[styles.sectionHeader, { alignItems: isAr ? 'flex-end' : 'flex-start' }]}>
            <View style={[styles.sectionTitleRow, isAr ? null : styles.sectionTitleRowLtr]}>
              <Text style={[styles.sectionTitle, { fontFamily: boldFont }]}>{item.title}</Text>
              <View style={styles.sectionCountPill}>
                <Text style={[styles.sectionCountText, { fontFamily: boldFont }]}>
                  {item.count}
                </Text>
              </View>
              <View style={styles.sectionAccent} />
            </View>
            <Text style={[styles.sectionSubtitle, { fontFamily: mediumFont }]}>{item.subtitle}</Text>
          </View>
        );
      }
      return (
        <View style={styles.cardRow}>
          <AuctionMatchCard
            match={item.match}
            bidLabel={t.playerAuction.bidNow}
            disabledByDailyLimit={remainingToday !== null && remainingToday <= 0}
            boldFont={boldFont}
            mediumFont={mediumFont}
            onPressBid={handleBidMatch}
          />
        </View>
      );
    },
    [boldFont, handleBidMatch, isAr, mediumFont, remainingToday, t.playerAuction.bidNow],
  );

  return (
    <View style={styles.root}>
      <StatusBar
        barStyle={activeTab === 'auction' ? 'light-content' : 'dark-content'}
        translucent={activeTab === 'auction'}
        backgroundColor="transparent"
      />

      {activeTab === 'ranking' ? (
        <AuctionRankingTab
          topInset={insets.top}
          bottomInset={insets.bottom}
          isDark={false}
          isAr={isAr}
          boldFont={boldFont}
          semiBoldFont={semiBoldFont}
          mediumFont={mediumFont}
          regularFont={regularFont}
          onBackToAuction={() => setActiveTab('auction')}
        />
      ) : activeTab === 'info' ? (
        <AuctionInfoTab
          topInset={insets.top}
          bottomInset={insets.bottom}
          isAr={isAr}
          boldFont={boldFont}
          semiBoldFont={semiBoldFont}
          mediumFont={mediumFont}
          onStartAuction={() => setActiveTab('auction')}
        />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(item) => item.id}
          renderItem={renderRow}
          ListHeaderComponent={renderHeroAndHeader}
          initialNumToRender={5}
          maxToRenderPerBatch={5}
          windowSize={5}
          contentContainerStyle={[
            styles.listContent,
            { paddingBottom: Math.max(insets.bottom, 10) + 90 },
          ]}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => loadMatches(true)}
              tintColor="#6A2BD9"
              colors={['#6A2BD9']}
            />
          }
        />
      )}

      <AuctionFloatingTabs
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        labels={{
          info: t.playerAuction.tabInfo,
          ranking: t.playerAuction.tabRanking,
          auction: t.playerAuction.tabAuction,
        }}
        isDark={false}
        semiBoldFont={semiBoldFont}
        bottomOffset={Math.max(insets.bottom, 10)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#F7F5FC',
  },
  listContent: {
    flexGrow: 1,
  },
  heroContainer: {
    width: '100%',
    position: 'relative',
    overflow: 'hidden',
  },
  heroImage: {
    ...StyleSheet.absoluteFillObject,
  },
  heroGradient: {
    ...StyleSheet.absoluteFillObject,
  },
  heroTitleBlock: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  heroTextStack: {
    width: 310,
    alignItems: 'center',
    gap: 10,
  },
  heroTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  heroTitle: {
    fontSize: 34,
    lineHeight: 42,
    fontWeight: '800',
    color: '#FFFFFF',
    textAlign: 'center',
    textShadowColor: 'rgba(18, 6, 42, 0.9)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 14,
  },
  heroSubtitle: {
    fontSize: 15,
    lineHeight: 23,
    fontWeight: '600',
    color: 'rgba(255, 255, 255, 0.96)',
    textAlign: 'center',
    textShadowColor: 'rgba(18, 6, 42, 0.9)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 10,
  },
  heroBottomBlock: {
    position: 'absolute',
    left: 20,
    right: 20,
    zIndex: 5,
    gap: 10,
    alignItems: 'stretch',
  },
  remainingChip: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(18, 8, 42, 0.62)',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: 'rgba(253, 224, 71, 0.42)',
  },
  remainingText: {
    color: '#FDE68A',
    fontSize: 12,
    fontWeight: '700',
  },
  createRoomButton: {
    width: '100%',
    height: 52,
    borderRadius: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: 'rgba(233, 213, 255, 0.45)',
    shadowColor: '#4B1FA3',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.4,
    shadowRadius: 10,
    elevation: 6,
  },
  createRoomPlus: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#FDE68A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  createRoomText: {
    fontSize: 16,
    fontWeight: '800',
    color: '#FFFFFF',
    textAlign: 'center',
  },
  sectionHeader: {
    paddingHorizontal: 20,
    marginTop: 14,
    marginBottom: 12,
    gap: 3,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sectionTitleRowLtr: {
    flexDirection: 'row-reverse',
  },
  sectionAccent: {
    width: 4,
    height: 22,
    borderRadius: 2,
    backgroundColor: '#F5B301',
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#24104E',
  },
  sectionCountPill: {
    minWidth: 24,
    height: 22,
    paddingHorizontal: 7,
    borderRadius: 11,
    backgroundColor: '#EDE4FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionCountText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#6A2BD9',
  },
  sectionSubtitle: {
    fontSize: 12.5,
    color: '#7C6FA0',
  },
  cardRow: {
    paddingHorizontal: 20,
    marginBottom: 14,
  },
});
