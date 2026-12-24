import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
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
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useAuth } from '@clerk/clerk-expo';

import { useTranslation } from '../../src/i18n';
import { useLanguageStore } from '../../src/i18n/store';
import { useAppFont, useScreenFont } from '../../utils/fontSetup';
import { fetchMatchesByDate } from '../Matches/leagueApiUtils';
import type { Match } from '../Matches/matchCardUtils';
import {
  prefetchFootballTranslations,
  useFootballTranslationStore,
} from '../../src/stores/footballTranslationStore';
import {
  fetchTodayAuctionMatches,
  getDailyAuctionUsage,
  type BackendAuctionMatch,
} from '../../services/playerAuction.service';
import { toastManager } from '../../services/toastManager';

import { AuctionMatchCard, type AuctionMatchItem } from './AuctionMatchCard';
import { AuctionFloatingTabs, type AuctionTabKey } from './AuctionFloatingTabs';
import { AuctionRankingTab } from './AuctionRankingTab';
import { AuctionInfoTab } from './AuctionInfoTab';

const HERO_BG = require('../../assets/images/auction/hero-bg.png');

const PRIORITY_LEAGUE_IDS = new Set([
  2, 3, 39, 140, 135, 78, 61, 233, 307, 572, 573, 7, 11, 17, 25, 35, 552, 649,
]);

function rankFallbackMatch(m: Match): number {
  const id = m.league?.id ?? 0;
  if (PRIORITY_LEAGUE_IDS.has(id)) return 100;
  const name = (m.league?.name ?? '').toLowerCase();
  if (name.includes('champions') || name.includes('أبطال')) return 98;
  if (name.includes('premier') || name.includes('الإنجليزي')) return 92;
  if (name.includes('la liga') || name.includes('الإسباني')) return 91;
  if (name.includes('serie a') || name.includes('الإيطالي')) return 88;
  if (name.includes('bundesliga') || name.includes('الألماني')) return 86;
  if (name.includes('ligue 1') || name.includes('الفرنسي')) return 84;
  if (name.includes('egypt') || name.includes('المصري')) return 82;
  if (name.includes('saudi') || name.includes('روشن') || name.includes('السعودي')) return 81;
  return 10;
}

function formatIsoKickoff(isoOrTime: string | undefined, amLabel: string, pmLabel: string): string {
  if (!isoOrTime) return '--:--';
  let hours: number | null = null;
  let minutes: number | null = null;

  const parsed = new Date(isoOrTime);
  if (!Number.isNaN(parsed.getTime())) {
    hours = parsed.getHours();
    minutes = parsed.getMinutes();
  } else {
    const parts = isoOrTime.match(/(\d{1,2}):(\d{2})/);
    if (parts) {
      hours = Number.parseInt(parts[1], 10);
      minutes = Number.parseInt(parts[2], 10);
    }
  }

  if (hours === null || minutes === null || Number.isNaN(hours) || Number.isNaN(minutes)) {
    return isoOrTime;
  }

  const period = hours >= 12 ? pmLabel : amLabel;
  const h12 = hours % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${String(minutes).padStart(2, '0')} ${period}`;
}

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
  const [backendMatches, setBackendMatches] = useState<BackendAuctionMatch[]>([]);
  const [fallbackMatches, setFallbackMatches] = useState<Match[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const translations = useFootballTranslationStore((s) => s.cache);

  // Proportional hero height matching Figma 430x445 exactly
  const heroHeight = useMemo(
    () => Math.round(Math.max(390, Math.min(470, screenWidth * (445 / 430)))),
    [screenWidth],
  );

  const loadMatches = useCallback(
    async (isPull = false) => {
      if (isPull) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        // Primary: dedicated backend endpoint returning today's top 10 most important matches
        const fromBackend = await fetchTodayAuctionMatches(isAr ? 'ar' : 'en');
        if (fromBackend.length > 0) {
          setBackendMatches(fromBackend);
          setFallbackMatches([]);
          return;
        }

        // Fallback: local matches calendar endpoint sorted by major league priority (top 10)
        const list = await fetchMatchesByDate(
          new Date(),
          isPull ? { fresh: true, pull: true } : undefined,
        );
        const top10 = [...list]
          .sort((a, b) => rankFallbackMatch(b) - rankFallbackMatch(a))
          .slice(0, 10);
        setFallbackMatches(top10);
        setBackendMatches([]);

        if (isAr && top10.length > 0) {
          const names: string[] = [];
          for (const m of top10) {
            if (m.homeTeam?.name) names.push(m.homeTeam.name);
            if (m.awayTeam?.name) names.push(m.awayTeam.name);
          }
          prefetchFootballTranslations(names, 'ar');
        }
      } catch {
        // Keep previous matches on error
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isAr],
  );

  useEffect(() => {
    loadMatches(false);
  }, [loadMatches]);

  const auctionMatches = useMemo<AuctionMatchItem[]>(() => {
    if (backendMatches.length > 0) {
      return backendMatches.map((m) => ({
        id: String(m.fixtureId || m.id),
        homeTeamId: m.homeTeamId,
        awayTeamId: m.awayTeamId,
        homeName: m.homeName.trim(),
        homeLogo: m.homeLogo || null,
        awayName: m.awayName.trim(),
        awayLogo: m.awayLogo || null,
        timeLabel: formatIsoKickoff(m.kickoffAt, t.playerAuction.am, t.playerAuction.pm),
      }));
    }

    const tr = isAr ? translations : {};
    return fallbackMatches.map((m) => {
      const homeRaw = m.homeTeam?.name ?? '';
      const awayRaw = m.awayTeam?.name ?? '';
      return {
        id: String(m.id),
        homeName: (tr[homeRaw] || homeRaw).trim(),
        homeLogo: m.homeTeam?.logo || null,
        awayName: (tr[awayRaw] || awayRaw).trim(),
        awayLogo: m.awayTeam?.logo || null,
        timeLabel: formatIsoKickoff(m.fixtureDate ?? m.time, t.playerAuction.am, t.playerAuction.pm),
      };
    });
  }, [backendMatches, fallbackMatches, isAr, translations, t.playerAuction.am, t.playerAuction.pm]);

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
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      const token = await getToken().catch(() => null);
      const usage = await getDailyAuctionUsage(token);
      if (usage.remaining <= 0) {
        toastManager.showInfo(
          isAr ? 'الحد اليومي للمزاد' : 'Daily Auction Limit',
          isAr
            ? 'لقد لعبت 10 مباريات اليوم (الحد الأقصى اليومي). نراك غداً!'
            : 'You have played all 10 daily auction matches. Come back tomorrow!',
        );
        return;
      }
      openAuctionForMatch(match, 'real');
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
          <View style={styles.heroScrim} />
          <LinearGradient
            colors={['rgba(247,245,252,0)', '#F7F5FC']}
            locations={[0.63, 1]}
            style={styles.heroGradient}
          />

          <View style={[styles.heroTitleBlock, { top: Math.max(insets.top + 56, Math.round(heroHeight * 0.27)) }]}>
            <View style={styles.heroTextStack}>
              <Text style={[styles.heroTitle, { fontFamily: boldFont }]}>
                {t.playerAuction.heroTitle}
              </Text>
              <Text style={[styles.heroSubtitle, { fontFamily: semiBoldFont }]}>
                {t.playerAuction.heroSubtitle}
              </Text>
            </View>
          </View>

          <View style={[styles.createRoomWrap, { bottom: Math.round(heroHeight * 0.045) }]}>
            <TouchableOpacity
              activeOpacity={0.86}
              onPress={handleCreateRoom}
              accessibilityRole="button"
              accessibilityLabel={t.playerAuction.createRoom}
              style={styles.createRoomButton}
            >
              <Text style={[styles.createRoomText, { fontFamily: boldFont }]}>
                {t.playerAuction.createRoom}
              </Text>
              <Ionicons name="add" size={24} color="#FFFFFF" />
            </TouchableOpacity>
          </View>
        </View>

        <View
          style={[
            styles.sectionHeader,
            { justifyContent: isAr ? 'flex-end' : 'flex-start' },
          ]}
        >
          {isAr ? (
            <>
              <Text style={[styles.sectionCount, { fontFamily: boldFont }]}>
                {`( ${auctionMatches.length} )`}
              </Text>
              <Text style={[styles.sectionTitle, { fontFamily: boldFont }]}>
                {t.playerAuction.todaysMatches}
              </Text>
            </>
          ) : (
            <>
              <Text style={[styles.sectionTitle, { fontFamily: boldFont }]}>
                {t.playerAuction.todaysMatches}
              </Text>
              <Text style={[styles.sectionCount, { fontFamily: boldFont }]}>
                {`( ${auctionMatches.length} )`}
              </Text>
            </>
          )}
        </View>
      </View>
    );
  }, [
    auctionMatches.length,
    boldFont,
    handleCreateRoom,
    heroHeight,
    insets.top,
    isAr,
    semiBoldFont,
    t.playerAuction.createRoom,
    t.playerAuction.heroSubtitle,
    t.playerAuction.heroTitle,
    t.playerAuction.todaysMatches,
  ]);

  const renderMatchItem = useCallback(
    ({ item }: { item: AuctionMatchItem }) => (
      <View style={styles.cardRow}>
        <AuctionMatchCard
          match={item}
          bidLabel={t.playerAuction.bidNow}
          boldFont={boldFont}
          mediumFont={mediumFont}
          onPressBid={handleBidMatch}
        />
      </View>
    ),
    [boldFont, handleBidMatch, mediumFont, t.playerAuction.bidNow],
  );

  const renderEmpty = useCallback(() => {
    if (loading) {
      return (
        <View style={styles.loaderWrap}>
          <ActivityIndicator size="small" color="#6A2BD9" />
        </View>
      );
    }

    return (
      <View style={styles.tabCardWrap}>
        <View style={styles.emptyCard}>
          <Text style={[styles.emptyText, { fontFamily: semiBoldFont }]}>
            {t.playerAuction.emptyMatches}
          </Text>
        </View>
      </View>
    );
  }, [loading, semiBoldFont, t.playerAuction.emptyMatches]);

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
          data={auctionMatches}
          keyExtractor={(item) => item.id}
          renderItem={renderMatchItem}
          ListHeaderComponent={renderHeroAndHeader}
          ListEmptyComponent={renderEmpty}
          contentContainerStyle={[
            styles.listContent,
            { paddingBottom: Math.max(insets.bottom, 10) + 78 },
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
  heroScrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.4)',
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
  titleGlow: {
    position: 'absolute',
    top: -40,
    width: 380,
    height: 170,
  },
  heroTextStack: {
    width: 294,
    alignItems: 'center',
    gap: 12,
    paddingTop: 14,
  },
  heroTitle: {
    fontSize: 32,
    lineHeight: 40,
    fontWeight: '700',
    color: '#FFFFFF',
    textAlign: 'center',
    textShadowColor: 'rgba(18, 6, 42, 0.85)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 14,
  },
  heroSubtitle: {
    fontSize: 16,
    lineHeight: 24,
    fontWeight: '600',
    color: '#FFFFFF',
    textAlign: 'center',
    textShadowColor: 'rgba(18, 6, 42, 0.85)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 10,
  },
  createRoomWrap: {
    position: 'absolute',
    left: 20,
    right: 20,
    zIndex: 5,
  },
  createRoomButton: {
    width: '100%',
    height: 48,
    backgroundColor: '#6A2BD9',
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    shadowColor: '#4B1FA3',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  createRoomText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#FFFFFF',
    textAlign: 'center',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    marginTop: 2,
    marginBottom: 10,
    gap: 8,
  },
  sectionCount: {
    fontSize: 15,
    fontWeight: '700',
    color: '#24104E',
    textAlign: 'center',
  },
  sectionTitle: {
    fontSize: 24,
    fontWeight: '700',
    color: '#24104E',
    textAlign: 'center',
  },
  cardRow: {
    paddingHorizontal: 20,
    marginBottom: 8,
  },
  loaderWrap: {
    paddingVertical: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabCardWrap: {
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
  },
  emptyText: {
    fontSize: 14,
    color: '#6B7280',
    textAlign: 'center',
    paddingVertical: 12,
  },
});
