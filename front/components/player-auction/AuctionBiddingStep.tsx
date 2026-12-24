import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';

import {
  computeOpponentBid,
  finalizeSquads,
  formatCoins,
  pickCompensationPlayer,
} from './auctionEngine';
import {
  INITIAL_BUDGET,
  MIN_BID_INCREMENT,
  SQUAD_TARGET_SIZE,
  type AuctionPlayer,
  type AuctionSimulationResult,
  type AuctionWonPlayer,
} from './auctionTypes';
import {
  auctionSocket,
  type LiveBidUpdatePayload,
  type LiveMatchCompletePayload,
  type LiveMatchedPayload,
  type LiveRoundSettledPayload,
  type LiveRoundStartPayload,
  type LiveTickPayload,
} from '../../services/auctionSocket';
import { AuctionTopBar } from './AuctionTopBar';

const GAVEL_ICON = require('../../assets/images/auction/gavel.svg');
const COIN_STAR_ICON = require('../../assets/images/auction/coin-star.svg');
const TIMER_ICON = require('../../assets/images/auction/timer.svg');
const ROBOT_PURPLE = require('../../assets/images/auction/robot-purple.svg');

const ROUND_SECONDS = 8;

interface AuctionBiddingStepProps {
  pool: AuctionPlayer[];
  opponentName: string;
  initialBudget?: number;
  durationMinutes?: number;
  liveSession?: LiveMatchedPayload | null;
  topInset: number;
  bottomInset: number;
  isDark: boolean;
  isAr: boolean;
  boldFont: string;
  semiBoldFont: string;
  mediumFont: string;
  onBack: () => void;
  onComplete: (result: {
    userSquad: AuctionWonPlayer[];
    opponentSquad: AuctionWonPlayer[];
    userBudget: number;
    opponentBudget: number;
    serverSimulation?: AuctionSimulationResult;
  }) => void;
}

export function AuctionBiddingStep({
  pool,
  opponentName,
  initialBudget = INITIAL_BUDGET,
  durationMinutes = 2,
  liveSession = null,
  topInset,
  bottomInset,
  isDark,
  isAr,
  boldFont,
  semiBoldFont,
  mediumFont,
  onBack,
  onComplete,
}: AuctionBiddingStepProps) {
  const isLive = Boolean(liveSession);
  const myUserId = liveSession?.yourUserId ?? 'user';
  const oppUserId = liveSession?.opponent.userId ?? 'opponent';
  const budgetScale = initialBudget / INITIAL_BUDGET;
  const minInc = Math.max(MIN_BID_INCREMENT, Math.round(MIN_BID_INCREMENT * budgetScale));
  const roundSeconds = Math.max(6, Math.min(16, Math.round((durationMinutes * 60) / SQUAD_TARGET_SIZE)));
  const quickSteps = initialBudget >= 10_000_000
    ? [minInc, minInc * 2, minInc * 5]
    : [10_000, 25_000, 50_000];

  const [roundIdx, setRoundIdx] = useState(0);
  const [userBudget, setUserBudget] = useState(initialBudget);
  const [opponentBudget, setOpponentBudget] = useState(initialBudget);
  const [userSquad, setUserSquad] = useState<AuctionWonPlayer[]>([]);
  const [opponentSquad, setOpponentSquad] = useState<AuctionWonPlayer[]>([]);

  const currentPlayer = pool[roundIdx] ?? null;
  const scaledBasePrice = currentPlayer
    ? Math.max(minInc, Math.round((currentPlayer.basePrice * budgetScale) / minInc) * minInc)
    : minInc;

  const [currentBid, setCurrentBid] = useState<number>(scaledBasePrice);
  const [currentBidder, setCurrentBidder] = useState<'user' | 'opponent' | null>(null);
  const [opponentLastBid, setOpponentLastBid] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(roundSeconds);
  const [roundBanner, setRoundBanner] = useState<string | null>(null);

  const settlingRef = useRef(false);

  // Reset round state whenever roundIdx changes
  useEffect(() => {
    const next = pool[roundIdx];
    if (!next) return;
    settlingRef.current = false;
    const base = Math.max(minInc, Math.round((next.basePrice * budgetScale) / minInc) * minInc);
    setCurrentBid(base);
    setCurrentBidder(null);
    setOpponentLastBid(null);
    setSecondsLeft(roundSeconds);
    setRoundBanner(null);
  }, [roundIdx, pool, budgetScale, minInc, roundSeconds]);

  const advanceOrFinish = useCallback(
    (
      nextUserSquad: AuctionWonPlayer[],
      nextOppSquad: AuctionWonPlayer[],
      nextUserBudget: number,
      nextOppBudget: number,
      nextIdx: number,
    ) => {
      const usedAfter = new Set([...nextUserSquad, ...nextOppSquad].map((p) => p.id));
      let resolvedIdx = nextIdx;
      while (resolvedIdx < pool.length && usedAfter.has(pool[resolvedIdx].id)) {
        resolvedIdx += 1;
      }

      const done =
        nextUserSquad.length >= SQUAD_TARGET_SIZE ||
        resolvedIdx >= pool.length ||
        (nextUserSquad.length >= SQUAD_TARGET_SIZE && nextOppSquad.length >= SQUAD_TARGET_SIZE);

      if (done) {
        const finalized = finalizeSquads(
          nextUserSquad,
          nextOppSquad,
          pool.slice(resolvedIdx).filter((p) => !usedAfter.has(p.id)),
          nextUserBudget,
          nextOppBudget,
        );
        onComplete(finalized);
        return;
      }

      setUserSquad(nextUserSquad);
      setOpponentSquad(nextOppSquad);
      setUserBudget(nextUserBudget);
      setOpponentBudget(nextOppBudget);
      setRoundIdx(resolvedIdx);
    },
    [onComplete, pool],
  );

  const settleCurrentRound = useCallback(
    (winnerOverride?: 'user' | 'opponent' | null) => {
      if (settlingRef.current || !currentPlayer) return;
      settlingRef.current = true;

      const winner = winnerOverride !== undefined ? winnerOverride : currentBidder;
      let nextU = userSquad;
      let nextO = opponentSquad;
      let nextUBud = userBudget;
      let nextOBud = opponentBudget;

      const usedIds = new Set([...userSquad, ...opponentSquad].map((p) => p.id));
      usedIds.add(currentPlayer.id);
      const remainingPool = pool.slice(roundIdx + 1);

      if (winner === 'user' && userSquad.length < SQUAD_TARGET_SIZE) {
        const price = Math.min(userBudget, currentBid);
        nextU = [...userSquad, { ...currentPlayer, paidPrice: price, wonBy: 'user' }];
        nextUBud = Math.max(0, userBudget - price);

        // Losing side receives a random lower-value compensation player
        if (opponentSquad.length < SQUAD_TARGET_SIZE) {
          const comp = pickCompensationPlayer({
            wonPlayer: currentPlayer,
            usedIds,
            remainingPool,
          });
          nextO = [...opponentSquad, { ...comp, paidPrice: 0, wonBy: 'opponent' }];
        }

        setRoundBanner(
          isAr
            ? `مبروك! فزت بـ ${currentPlayer.nameAr} (حصل الخصم على بديل أقل قيمة)`
            : `You won ${currentPlayer.name}! (Opponent got lower-value backup)`,
        );
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      } else if (winner === 'opponent' && opponentSquad.length < SQUAD_TARGET_SIZE) {
        const price = Math.min(opponentBudget, currentBid);
        nextO = [...opponentSquad, { ...currentPlayer, paidPrice: price, wonBy: 'opponent' }];
        nextOBud = Math.max(0, opponentBudget - price);

        // User who lost this bid receives a random lower-value compensation player
        if (userSquad.length < SQUAD_TARGET_SIZE) {
          const comp = pickCompensationPlayer({
            wonPlayer: currentPlayer,
            usedIds,
            remainingPool,
          });
          nextU = [...userSquad, { ...comp, paidPrice: 0, wonBy: 'user' }];
          setRoundBanner(
            isAr
              ? `فاز ${opponentName} بـ ${currentPlayer.nameAr} • حصلت على ${comp.nameAr}`
              : `${opponentName} won ${currentPlayer.name} • You got ${comp.name}`,
          );
        } else {
          setRoundBanner(
            isAr
              ? `فاز ${opponentName} بـ ${currentPlayer.nameAr}`
              : `${opponentName} won ${currentPlayer.name}`,
          );
        }
      } else {
        setRoundBanner(isAr ? 'تم تخطي اللاعب' : 'Player skipped');
      }

      setTimeout(() => {
        advanceOrFinish(nextU, nextO, nextUBud, nextOBud, roundIdx + 1);
      }, 650);
    },
    [
      advanceOrFinish,
      currentBid,
      currentBidder,
      currentPlayer,
      isAr,
      opponentBudget,
      opponentName,
      opponentSquad,
      roundIdx,
      userBudget,
      userSquad,
    ],
  );

  // Live multiplayer WebSocket synchronization
  useEffect(() => {
    if (!liveSession) return;
    const sid = liveSession.sessionId;

    const offStart = auctionSocket.on<LiveRoundStartPayload>('auction:round_start', (p) => {
      if (p.sessionId !== sid) return;
      settlingRef.current = false;
      setRoundIdx(p.roundIdx);
      setCurrentBid(p.basePrice);
      setCurrentBidder(null);
      setOpponentLastBid(null);
      setSecondsLeft(p.secondsLeft);
      setRoundBanner(null);
      if (typeof p.budgets[myUserId] === 'number') setUserBudget(p.budgets[myUserId]);
      if (typeof p.budgets[oppUserId] === 'number') setOpponentBudget(p.budgets[oppUserId]);
    });

    const offBid = auctionSocket.on<LiveBidUpdatePayload>('auction:bid_update', (p) => {
      if (p.sessionId !== sid) return;
      const isMine = p.highestBidderId === myUserId;
      setCurrentBid(p.currentBid);
      setCurrentBidder(isMine ? 'user' : 'opponent');
      if (!isMine) setOpponentLastBid(p.currentBid);
      setSecondsLeft(p.secondsLeft);
    });

    const offTick = auctionSocket.on<LiveTickPayload>('auction:tick', (p) => {
      if (p.sessionId !== sid) return;
      setSecondsLeft(p.secondsLeft);
    });

    const offSettled = auctionSocket.on<LiveRoundSettledPayload>('auction:round_settled', (p) => {
      if (p.sessionId !== sid) return;
      settlingRef.current = true;
      if (typeof p.budgets[myUserId] === 'number') setUserBudget(p.budgets[myUserId]);
      if (typeof p.budgets[oppUserId] === 'number') setOpponentBudget(p.budgets[oppUserId]);

      const mySq = (p.squads[myUserId] ?? []).map((pl) => ({ ...pl, wonBy: 'user' as const }));
      const opSq = (p.squads[oppUserId] ?? []).map((pl) => ({ ...pl, wonBy: 'opponent' as const }));
      setUserSquad(mySq);
      setOpponentSquad(opSq);

      if (p.winnerId === myUserId) {
        setRoundBanner(isAr ? `مبروك! فزت بـ ${p.player.nameAr}` : `You won ${p.player.name}!`);
      } else if (p.winnerId === oppUserId) {
        setRoundBanner(
          isAr ? `فاز ${opponentName} بـ ${p.player.nameAr}` : `${opponentName} won ${p.player.name}`,
        );
      } else {
        setRoundBanner(isAr ? 'تم تخطي اللاعب' : 'Player skipped');
      }
    });

    const offComplete = auctionSocket.on<LiveMatchCompletePayload>('auction:match_complete', (p) => {
      if (p.sessionId !== sid) return;
      onComplete({
        userSquad: p.userSquad,
        opponentSquad: p.opponentSquad,
        userBudget: p.userBudget,
        opponentBudget: p.opponentBudget,
        serverSimulation: p.simulation,
      });
    });

    const offAiTakeover = auctionSocket.on<{ sessionId: string }>('auction:opponent_ai_takeover', (p) => {
      if (p.sessionId !== sid) return;
      setRoundBanner(isAr ? 'المنافس غادر • الـ AI يكمل مكانه' : 'Opponent left • AI took over');
    });

    return () => {
      offStart();
      offBid();
      offTick();
      offSettled();
      offComplete();
      offAiTakeover();
    };
  }, [liveSession, myUserId, oppUserId, opponentName, isAr, onComplete]);

  // Countdown ticker (AI / offline mode only)
  useEffect(() => {
    if (isLive || !currentPlayer) return;
    if (secondsLeft <= 0) {
      settleCurrentRound();
      return;
    }
    const id = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [isLive, secondsLeft, currentPlayer, settleCurrentRound]);

  // AI opponent reactive bidding (AI / offline mode only)
  useEffect(() => {
    if (isLive || !currentPlayer || settlingRef.current) return;
    if (currentBidder === 'opponent') return;

    const delay = currentBidder === null ? 1300 : 1100;
    const timer = setTimeout(() => {
      if (settlingRef.current) return;
      const oppBid = computeOpponentBid({
        player: currentPlayer,
        currentBid,
        currentBidder,
        opponentBudget,
        opponentSquadSize: opponentSquad.length,
        initialBudget,
        minIncrement: minInc,
      });
      if (oppBid !== null) {
        setCurrentBid(oppBid);
        setCurrentBidder('opponent');
        setOpponentLastBid(oppBid);
        setSecondsLeft((prev) => Math.max(prev, 5));
      }
    }, delay);

    return () => clearTimeout(timer);
  }, [currentBidder, currentBid, currentPlayer, opponentBudget, opponentSquad.length]);

  const handleUserBid = (increment: number) => {
    if (!currentPlayer || settlingRef.current) return;
    const nextAmount =
      currentBidder === null ? scaledBasePrice : currentBid + increment;
    if (nextAmount > userBudget) return;

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    if (isLive && liveSession) {
      auctionSocket.sendBid(liveSession.sessionId, roundIdx, nextAmount);
      return;
    }
    setCurrentBid(nextAmount);
    setCurrentBidder('user');
    setSecondsLeft((prev) => Math.max(prev, 5));
  };

  const handlePass = () => {
    if (!currentPlayer || settlingRef.current) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (isLive && liveSession) {
      auctionSocket.sendPass(liveSession.sessionId, roundIdx);
      return;
    }
    if (currentBidder === 'opponent') {
      settleCurrentRound('opponent');
    } else if (currentBidder === null) {
      // Let opponent take at base price if they want, else skip
      const oppBid = computeOpponentBid({
        player: currentPlayer,
        currentBid: scaledBasePrice,
        currentBidder: null,
        opponentBudget,
        opponentSquadSize: opponentSquad.length,
        initialBudget,
        minIncrement: minInc,
      });
      if (oppBid !== null) {
        setCurrentBid(oppBid);
        settleCurrentRound('opponent');
      } else {
        settleCurrentRound(null);
      }
    } else {
      settleCurrentRound('user');
    }
  };

  const handleAutoFinish = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    const finalized = finalizeSquads(
      userSquad,
      opponentSquad,
      pool.slice(roundIdx),
      userBudget,
      opponentBudget,
    );
    onComplete(finalized);
  };

  if (!currentPlayer) return null;

  const screenBg = isDark ? '#08060F' : '#F7F5FC';
  const cardBg = isDark ? '#140F24' : '#FFFFFF';
  const ink = isDark ? '#FFFFFF' : '#24104E';
  const muted = isDark ? 'rgba(255,255,255,0.65)' : '#6B7280';

  const minNextBid =
    currentBidder === null ? scaledBasePrice : currentBid + minInc;
  const canAffordMin = userBudget >= minNextBid && currentBidder !== 'user';

  return (
    <View style={[styles.root, { backgroundColor: screenBg }]}>
      <AuctionTopBar
        title={isAr ? 'المزاد' : 'Auction'}
        budget={userBudget}
        topInset={topInset}
        isDark={isDark}
        boldFont={boldFont}
        onBack={onBack}
      />

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(bottomInset, 20) + 12 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Opponent & You Live Status Row */}
        <View style={[styles.versusCard, { backgroundColor: cardBg }]}>
          <View style={styles.competitorCol}>
            <View style={styles.competitorBadgeRow}>
              <Image source={ROBOT_PURPLE} style={styles.smallIcon} contentFit="contain" />
              <Text style={[styles.competitorName, { color: ink, fontFamily: boldFont }]}>
                {opponentName}
              </Text>
            </View>
            <Text style={[styles.competitorSub, { color: muted, fontFamily: mediumFont }]}>
              {`${opponentSquad.length}/${SQUAD_TARGET_SIZE} • ${formatCoins(opponentBudget)}`}
            </Text>
            <View
              style={[
                styles.oppBidChip,
                {
                  backgroundColor:
                    opponentLastBid !== null
                      ? 'rgba(106,43,217,0.14)'
                      : isDark
                        ? 'rgba(255,255,255,0.06)'
                        : '#F3F4F6',
                },
              ]}
            >
              <Text
                style={[
                  styles.oppBidChipText,
                  {
                    color: opponentLastBid !== null ? '#6A2BD9' : muted,
                    fontFamily: boldFont,
                  },
                ]}
              >
                {opponentLastBid !== null
                  ? isAr
                    ? `زايد بـ ${formatCoins(opponentLastBid)}`
                    : `Bid ${formatCoins(opponentLastBid)}`
                  : isAr
                    ? 'لم يزايد بعد'
                    : 'Waiting...'}
              </Text>
            </View>
          </View>

          <View style={styles.timerCenter}>
            <View style={styles.timerPill}>
              <Image source={TIMER_ICON} style={styles.timerIcon} contentFit="contain" />
              <Text style={[styles.timerValue, { fontFamily: boldFont }]}>
                {`00:0${Math.max(0, secondsLeft)}`}
              </Text>
            </View>
            <Text style={[styles.roundLabel, { color: muted, fontFamily: mediumFont }]}>
              {isAr
                ? `جولة ${roundIdx + 1} / ${pool.length}`
                : `Round ${roundIdx + 1}/${pool.length}`}
            </Text>
          </View>

          <View style={[styles.competitorCol, styles.competitorColRight]}>
            <Text style={[styles.competitorName, { color: ink, fontFamily: boldFont }]}>
              {isAr ? 'أنت' : 'You'}
            </Text>
            <Text style={[styles.competitorSub, { color: muted, fontFamily: mediumFont }]}>
              {`${userSquad.length}/${SQUAD_TARGET_SIZE} • ${formatCoins(userBudget)}`}
            </Text>
            <Pressable onPress={handleAutoFinish} style={styles.quickFinishBtn}>
              <Text style={[styles.quickFinishText, { fontFamily: boldFont }]}>
                {isAr ? 'إكمال سريع' : 'Auto Draft'}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* Random Player Card */}
        <LinearGradient
          colors={isDark ? ['#24114A', '#140B29'] : ['#FFFFFF', '#F3EDFF']}
          style={[
            styles.playerCard,
            { borderColor: isDark ? 'rgba(168,85,247,0.35)' : '#D6C3F9' },
          ]}
        >
          <View style={styles.playerTopBadges}>
            <View style={styles.ratingBadge}>
              <Text style={[styles.ratingValue, { fontFamily: boldFont }]}>
                {currentPlayer.rating}
              </Text>
              <Text style={[styles.ratingTag, { fontFamily: semiBoldFont }]}>OVR</Text>
            </View>
            <View style={styles.posBadge}>
              <Text style={[styles.posBadgeText, { fontFamily: boldFont }]}>
                {currentPlayer.position}
              </Text>
            </View>
          </View>

          <View style={styles.avatarRing}>
            {currentPlayer.photo ? (
              <Image
                source={{ uri: currentPlayer.photo }}
                style={styles.playerPhoto}
                contentFit="cover"
                cachePolicy="memory-disk"
              />
            ) : (
              <View style={styles.playerPhotoFallback}>
                <Text style={[styles.playerNumberBig, { fontFamily: boldFont }]}>
                  {currentPlayer.number}
                </Text>
              </View>
            )}
            <View style={styles.jerseyBadge}>
              <Text style={[styles.jerseyText, { fontFamily: boldFont }]}>
                {currentPlayer.number}
              </Text>
            </View>
          </View>

          <Text style={[styles.playerName, { color: ink, fontFamily: boldFont }]}>
            {isAr ? currentPlayer.nameAr : currentPlayer.name}
          </Text>

          {/* Current Highest Bid Box */}
          <View style={[styles.currentBidBox, { backgroundColor: isDark ? '#0D081A' : '#FFFFFF' }]}>
            <Text style={[styles.currentBidLabel, { color: muted, fontFamily: mediumFont }]}>
              {currentBidder === 'user'
                ? isAr
                  ? 'أعلى مزايدة (أنت المتصدر)'
                  : 'Highest Bid (You lead)'
                : currentBidder === 'opponent'
                  ? isAr
                    ? `أعلى مزايدة (${opponentName} المتصدر)`
                    : `Highest Bid (${opponentName} leads)`
                  : isAr
                    ? 'السعر الافتتاحي'
                    : 'Starting Price'}
            </Text>
            <View style={styles.currentBidRow}>
              <Image source={COIN_STAR_ICON} style={styles.coinBig} contentFit="contain" />
              <Text style={[styles.currentBidAmount, { color: '#6A2BD9', fontFamily: boldFont }]}>
                {formatCoins(currentBid)}
              </Text>
            </View>
          </View>

          {roundBanner ? (
            <View style={styles.roundBanner}>
              <Text style={[styles.roundBannerText, { fontFamily: boldFont }]}>
                {roundBanner}
              </Text>
            </View>
          ) : null}
        </LinearGradient>

        {/* Quick Bid Increments */}
        <View style={styles.incrementRow}>
          {quickSteps.map((inc) => {
            const target =
              currentBidder === null ? scaledBasePrice : currentBid + inc;
            const disabled = userBudget < target || currentBidder === 'user';
            return (
              <Pressable
                key={inc}
                disabled={disabled}
                onPress={() => handleUserBid(inc)}
                style={[
                  styles.incChip,
                  {
                    backgroundColor: isDark ? '#19122E' : '#FFFFFF',
                    borderColor: disabled ? 'rgba(107,114,128,0.25)' : '#6A2BD9',
                    opacity: disabled ? 0.45 : 1,
                  },
                ]}
              >
                <Text style={[styles.incChipText, { fontFamily: boldFont }]}>
                  {`+${formatCoins(inc)}`}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Primary Bid & Pass Buttons */}
        <View style={styles.actionsRow}>
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={handlePass}
            accessibilityRole="button"
            style={[
              styles.passButton,
              { backgroundColor: isDark ? '#140F24' : '#FFFFFF' },
            ]}
          >
            <Text style={[styles.passButtonText, { fontFamily: boldFont }]}>
              {isAr ? 'تخطي' : 'Pass'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.85}
            disabled={!canAffordMin}
            onPress={() => handleUserBid(minInc)}
            accessibilityRole="button"
            style={[
              styles.bidButton,
              !canAffordMin && styles.disabledBtn,
            ]}
          >
            <Text style={[styles.bidButtonText, { fontFamily: boldFont }]}>
              {isAr
                ? `زايد (${formatCoins(minNextBid)})`
                : `Bid (${formatCoins(minNextBid)})`}
            </Text>
            <View style={styles.gavelFlip}>
              <Image source={GAVEL_ICON} style={styles.gavelIcon} contentFit="contain" />
            </View>
          </TouchableOpacity>
        </View>

        {/* Mini Won Squad Strip */}
        {userSquad.length > 0 ? (
          <View style={[styles.rosterCard, { backgroundColor: cardBg }]}>
            <Text
              style={[
                styles.rosterTitle,
                { color: ink, fontFamily: boldFont, textAlign: isAr ? 'right' : 'left' },
              ]}
            >
              {isAr
                ? `تشكيلتك حتى الآن (${userSquad.length}/${SQUAD_TARGET_SIZE})`
                : `Your Squad (${userSquad.length}/${SQUAD_TARGET_SIZE})`}
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rosterList}>
              {userSquad.map((p, idx) => (
                <View key={`${p.id}-${idx}`} style={styles.rosterPill}>
                  <Text style={[styles.rosterPillPos, { fontFamily: boldFont }]}>
                    {p.position}
                  </Text>
                  <Text style={[styles.rosterPillName, { color: ink, fontFamily: semiBoldFont }]}>
                    {isAr ? p.nameAr : p.name}
                  </Text>
                </View>
              ))}
            </ScrollView>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 20,
    paddingTop: 14,
    gap: 14,
  },
  versusCard: {
    borderRadius: 18,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    shadowColor: '#D6C3F9',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 2,
  },
  competitorCol: {
    flex: 1,
    gap: 4,
    alignItems: 'flex-start',
  },
  competitorColRight: {
    alignItems: 'flex-end',
  },
  competitorBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  smallIcon: {
    width: 16,
    height: 16,
  },
  competitorName: {
    fontSize: 14,
    fontWeight: '700',
  },
  competitorSub: {
    fontSize: 11,
  },
  oppBidChip: {
    marginTop: 2,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  oppBidChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  timerCenter: {
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
  },
  timerPill: {
    backgroundColor: '#4B1FA3',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  timerIcon: {
    width: 14,
    height: 14,
  },
  timerValue: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  roundLabel: {
    fontSize: 11,
  },
  quickFinishBtn: {
    marginTop: 2,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: '#E9D5FF',
  },
  quickFinishText: {
    fontSize: 11,
    color: '#4B1FA3',
    fontWeight: '700',
  },
  playerCard: {
    borderRadius: 22,
    borderWidth: 1.5,
    padding: 18,
    alignItems: 'center',
    gap: 12,
  },
  playerTopBadges: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  ratingBadge: {
    backgroundColor: '#6A2BD9',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 4,
    alignItems: 'center',
  },
  ratingValue: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '700',
  },
  ratingTag: {
    color: '#E9D5FF',
    fontSize: 10,
  },
  posBadge: {
    backgroundColor: '#F5B301',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 4,
  },
  posBadgeText: {
    color: '#24104E',
    fontSize: 12,
    fontWeight: '700',
  },
  avatarRing: {
    width: 112,
    height: 112,
    borderRadius: 56,
    borderWidth: 3,
    borderColor: '#6A2BD9',
    backgroundColor: '#E9D5FF',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  playerPhoto: {
    width: 106,
    height: 106,
    borderRadius: 53,
  },
  playerPhotoFallback: {
    width: 106,
    height: 106,
    borderRadius: 53,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playerNumberBig: {
    fontSize: 34,
    color: '#4B1FA3',
  },
  jerseyBadge: {
    position: 'absolute',
    bottom: -4,
    right: -4,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#24104E',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  jerseyText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  playerName: {
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
  },
  currentBidBox: {
    width: '100%',
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    gap: 4,
  },
  currentBidLabel: {
    fontSize: 12,
  },
  currentBidRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  coinBig: {
    width: 22,
    height: 22,
  },
  currentBidAmount: {
    fontSize: 26,
    fontWeight: '700',
  },
  roundBanner: {
    backgroundColor: '#6A2BD9',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  roundBannerText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  incrementRow: {
    flexDirection: 'row',
    gap: 10,
  },
  incChip: {
    flex: 1,
    borderWidth: 1.5,
    borderRadius: 14,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  incChipText: {
    fontSize: 14,
    color: '#6A2BD9',
    fontWeight: '700',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  passButton: {
    width: 106,
    borderWidth: 1.5,
    borderColor: '#6A2BD9',
    borderRadius: 16,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  passButtonText: {
    fontSize: 15,
    color: '#6A2BD9',
    fontWeight: '700',
  },
  bidButton: {
    flex: 1,
    backgroundColor: '#6A2BD9',
    borderRadius: 16,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  bidButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  gavelFlip: {
    width: 20,
    height: 20,
    transform: [{ scaleX: -1 }],
  },
  gavelIcon: {
    width: 20,
    height: 20,
  },
  disabledBtn: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.88,
  },
  rosterCard: {
    borderRadius: 16,
    padding: 12,
    gap: 8,
  },
  rosterTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  rosterList: {
    gap: 8,
  },
  rosterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F3EDFF',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  rosterPillPos: {
    fontSize: 10,
    color: '#4B1FA3',
    backgroundColor: '#F5B301',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    overflow: 'hidden',
  },
  rosterPillName: {
    fontSize: 12,
  },
});
