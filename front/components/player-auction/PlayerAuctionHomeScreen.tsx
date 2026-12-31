import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '@clerk/clerk-expo';

import { useTranslation } from '../../src/i18n';
import { useLanguageStore } from '../../src/i18n/store';
import { useAppFeaturesStore } from '../../src/stores/appFeaturesStore';
import { useAppFont, useScreenFont } from '../../utils/fontSetup';
import { getDailyAuctionUsage } from '../../services/playerAuction.service';
import {
  preloadAuctionInterstitial,
  showAuctionInterstitialBeforeMatch,
} from '../../services/auctionInterstitialAd';
import { toastManager } from '../../services/toastManager';

import { getCuratedAuctionModes } from './auctionCatalog';
import { AuctionMatchCard, type AuctionMatchItem } from './AuctionMatchCard';
import { AuctionFloatingTabs, type AuctionTabKey } from './AuctionFloatingTabs';
import { AuctionRankingTab } from './AuctionRankingTab';
import { AuctionInfoTab } from './AuctionInfoTab';

const HERO_BG = require('../../assets/images/auction/hero-bg.png');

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

  // Proportional hero height matching Figma 430x445 exactly
  const heroHeight = useMemo(
    () => Math.round(Math.max(390, Math.min(470, screenWidth * (445 / 430)))),
    [screenWidth],
  );

  const auctionMatches = useMemo<AuctionMatchItem[]>(
    () => getCuratedAuctionModes(isAr),
    [isAr],
  );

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
        if (usage.remaining <= 0) {
          toastManager.showInfo(
            isAr ? 'الحد اليومي للمزاد' : 'Daily Auction Limit',
            isAr
              ? 'لقد لعبت 30 مباراة اليوم (الحد الأقصى اليومي). نراك غداً!'
              : 'You have played all 30 daily auction matches. Come back tomorrow!',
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
                اختر نوع المزاد
              </Text>
            </>
          ) : (
            <>
              <Text style={[styles.sectionTitle, { fontFamily: boldFont }]}>
                Auction Modes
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

  const renderEmpty = useCallback(() => null, []);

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
          initialNumToRender={5}
          maxToRenderPerBatch={5}
          windowSize={5}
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
