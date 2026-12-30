import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';

import type { AuctionMatchContext, AuctionMode } from './auctionTypes';
import { pickAuctionRivalPersona, resolveRivalDisplayName } from './auctionRivalPersonas';
import { auctionSocket, type LiveMatchedPayload } from '../../services/auctionSocket';
import { AuctionTopBar } from './AuctionTopBar';

const MATCHMAKING_BG = require('../../assets/images/auction/matchmaking-bg.png');
const PEOPLE_IMG = require('../../assets/images/auction/matchmaking-people.png');
const AI_ROBOT_IMG = require('../../assets/images/auction/matchmaking-ai.png');

interface AuctionMatchmakingStepProps {
  mode: AuctionMode;
  match?: AuctionMatchContext;
  userId?: string;
  userName?: string;
  userAvatar?: string | null;
  budgetMillions?: number;
  durationMinutes?: number;
  onChangeMode: (mode: AuctionMode) => void;
  onMatched: (
    resolvedMode: AuctionMode,
    opponentName: string,
    fallbackToAi: boolean,
    liveSession?: LiveMatchedPayload,
  ) => void;
  onCancel: () => void;
  topInset: number;
  bottomInset: number;
  isDark: boolean;
  isAr: boolean;
  boldFont: string;
  mediumFont: string;
}

export function AuctionMatchmakingStep({
  mode,
  match,
  userId = 'local-user',
  userName = 'Player',
  userAvatar = null,
  budgetMillions = 100,
  durationMinutes = 2,
  onChangeMode,
  onMatched,
  onCancel,
  topInset,
  bottomInset,
  isDark,
  isAr,
  boldFont,
  mediumFont,
}: AuctionMatchmakingStepProps) {
  const pulse = useRef(new Animated.Value(1)).current;
  const [fallbackNotice, setFallbackNotice] = useState(false);

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1.05,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.96,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  useEffect(() => {
    setFallbackNotice(false);

    if (mode === 'ai') {
      auctionSocket.cancelMatch();
      const timer = setTimeout(() => {
        const rival = pickAuctionRivalPersona();
        onMatched('ai', isAr ? rival.nameAr : rival.nameEn, false);
      }, 1500);
      return () => clearTimeout(timer);
    }

    // Real player mode: search on /auction WebSocket queue; if no real player joins within 3.8s, fall back to AI
    let settled = false;
    const offMatched = auctionSocket.on<LiveMatchedPayload>('auction:matched', (payload) => {
      if (settled) return;
      settled = true;
      const oppName =
        payload.mode === 'ai'
          ? resolveRivalDisplayName(payload.opponent.name, isAr, payload.sessionId).name
          : payload.opponent.name;
      onMatched(payload.mode, oppName, payload.mode === 'ai', payload);
    });

    if (match) {
      auctionSocket.findMatch({
        userId,
        name: userName,
        avatar: userAvatar,
        matchId: match.matchId,
        fixtureId: Number.parseInt(match.matchId, 10) || 0,
        homeTeamId: match.homeTeamId,
        awayTeamId: match.awayTeamId,
        homeName: match.homeName,
        awayName: match.awayName,
        budgetMillions,
        durationMinutes,
        lang: isAr ? 'ar' : 'en',
      });
    }

    const fallbackTimer = setTimeout(() => {
      if (settled) return;
      setFallbackNotice(true);
      auctionSocket.cancelMatch();
    }, 3600);

    const startTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      auctionSocket.cancelMatch();
      const rival = pickAuctionRivalPersona();
      onMatched('ai', isAr ? rival.nameAr : rival.nameEn, true);
    }, 4800);

    return () => {
      settled = true;
      offMatched();
      auctionSocket.cancelMatch();
      clearTimeout(fallbackTimer);
      clearTimeout(startTimer);
    };
  }, [
    mode,
    match,
    userId,
    userName,
    userAvatar,
    budgetMillions,
    durationMinutes,
    isAr,
    onMatched,
  ]);

  const isAi = mode === 'ai';
  const screenBg = isDark ? '#08060F' : '#F7F5FC';
  const ink = isDark ? '#FFFFFF' : '#24104E';
  const muted = isDark ? 'rgba(255,255,255,0.65)' : '#6B7280';

  const headerTitle = isAi ? 'AI' : isAr ? 'لاعب حقيقي' : 'Real Player';
  const mainStatus = fallbackNotice
    ? isAr
      ? 'لم يُعثر على لاعب.. جارٍ الدخول مع AI'
      : 'No player found.. matching with AI'
    : isAi
      ? isAr
        ? 'جارٍ البدأ مع نموذج AI'
        : 'Starting with AI Model'
      : isAr
        ? 'جارٍ البحث عن منافس حقيقي'
        : 'Searching for a real opponent';

  const subStatus = isAr ? 'قد يستغرق بضع ثوانٍ' : 'May take a few seconds';
  const cancelLabel = isAi
    ? isAr
      ? 'مغادرة'
      : 'Leave'
    : isAr
      ? 'الغاء البحث'
      : 'Cancel Search';

  const handleToggle = (next: AuctionMode) => {
    if (next === mode) return;
    Haptics.selectionAsync().catch(() => {});
    onChangeMode(next);
  };

  return (
    <View style={[styles.root, { backgroundColor: screenBg }]}>
      <Image
        source={MATCHMAKING_BG}
        style={[styles.bgPattern, { opacity: isDark ? 0.14 : 0.5 }]}
        contentFit="cover"
      />

      <AuctionTopBar
        title={headerTitle}
        topInset={topInset}
        isDark={isDark}
        boldFont={boldFont}
        onBack={onCancel}
      />

      <View style={styles.content}>
        <View style={styles.toggleRow}>
          <Pressable
            onPress={() => handleToggle('ai')}
            accessibilityRole="button"
            style={[
              styles.togglePill,
              styles.togglePillFlex,
              {
                backgroundColor: isAi ? '#6A2BD9' : isDark ? '#18112B' : '#FFFFFF',
              },
            ]}
          >
            <Text
              style={[
                styles.toggleText,
                { color: isAi ? '#FFFFFF' : '#6A2BD9', fontFamily: boldFont },
              ]}
            >
              {isAr ? 'مع AI' : 'With AI'}
            </Text>
            <MaterialCommunityIcons
              name="robot-outline"
              size={22}
              color={isAi ? '#FFFFFF' : '#6A2BD9'}
            />
          </Pressable>

          <Pressable
            onPress={() => handleToggle('real')}
            accessibilityRole="button"
            style={[
              styles.togglePill,
              styles.togglePillReal,
              {
                backgroundColor: !isAi ? '#6A2BD9' : isDark ? '#18112B' : '#FFFFFF',
              },
            ]}
          >
            <Text
              style={[
                styles.toggleText,
                { color: !isAi ? '#FFFFFF' : '#6A2BD9', fontFamily: boldFont },
              ]}
            >
              {isAr ? 'مع لاعب حقيقي' : 'Real Player'}
            </Text>
            <Ionicons
              name="person"
              size={20}
              color={!isAi ? '#FFFFFF' : '#6A2BD9'}
            />
          </Pressable>
        </View>

        <View style={styles.centerBlock}>
          <Animated.View style={{ transform: [{ scale: pulse }] }}>
            <Image
              source={isAi || fallbackNotice ? AI_ROBOT_IMG : PEOPLE_IMG}
              style={styles.heroArtwork}
              contentFit="contain"
            />
          </Animated.View>

          <View style={styles.statusTextWrap}>
            <Text style={[styles.statusTitle, { color: ink, fontFamily: boldFont }]}>
              {mainStatus}
            </Text>
            <Text style={[styles.statusSub, { color: muted, fontFamily: mediumFont }]}>
              {subStatus}
            </Text>
          </View>
        </View>

        <TouchableOpacity
          activeOpacity={0.85}
          onPress={onCancel}
          accessibilityRole="button"
          style={[
            styles.cancelButton,
            {
              backgroundColor: isDark ? '#140F24' : '#FFFFFF',
              marginBottom: Math.max(bottomInset, 20),
            },
          ]}
        >
          <Text style={[styles.cancelText, { fontFamily: boldFont }]}>{cancelLabel}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  bgPattern: {
    ...StyleSheet.absoluteFillObject,
  },
  content: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 28,
    justifyContent: 'space-between',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  togglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 13,
    borderRadius: 999,
  },
  togglePillFlex: {
    flex: 1,
    paddingHorizontal: 20,
  },
  togglePillReal: {
    paddingHorizontal: 20,
  },
  toggleText: {
    fontSize: 15,
    fontWeight: '700',
  },
  toggleIcon: {
    width: 24,
    height: 24,
  },
  centerBlock: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 36,
  },
  heroArtwork: {
    width: 270,
    height: 270,
  },
  statusTextWrap: {
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
  },
  statusTitle: {
    fontSize: 23,
    fontWeight: '700',
    textAlign: 'center',
  },
  statusSub: {
    fontSize: 15,
    fontWeight: '500',
    textAlign: 'center',
  },
  cancelButton: {
    borderWidth: 1,
    borderColor: '#6A2BD9',
    borderRadius: 16,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#6A2BD9',
  },
  pressed: {
    opacity: 0.85,
  },
});
