import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';

import {
  computeOpponentBid,
  finalizeSquads,
  formatCoins,
  pickCompensationPlayer,
} from './auctionEngine';
import {
  BASE_BUDGET_REFERENCE,
  INITIAL_BUDGET,
  MIN_BID_INCREMENT,
  SQUAD_TARGET_SIZE,
  type AuctionMatchContext,
  type AuctionPlayer,
  type AuctionSimulationResult,
  type AuctionWonPlayer,
} from './auctionTypes';
import { resolveRivalDisplayName } from './auctionRivalPersonas';
import {
  auctionSocket,
  type LiveBidUpdatePayload,
  type LiveMatchCompletePayload,
  type LiveMatchedPayload,
  type LiveRoundSettledPayload,
  type LiveRoundStartPayload,
  type LiveTickPayload,
} from '../../services/auctionSocket';
import {
  AuctionDualPitchView,
  getAuctionSlotCutoutUrl,
  type SlotHighlightKind,
} from './AuctionDualPitchView';
import { AuctionPlayerCard } from './AuctionPlayerCard';

const GAVEL_ICON = require('../../assets/images/auction/gavel.svg');
const COIN_STAR_ICON = require('../../assets/images/auction/coin-star.svg');
const TIMER_ICON = require('../../assets/images/auction/timer.svg');
const STADIUM_ARENA_DARK_BG = require('../../assets/images/king-of-predictions/stadium-game.jpg');
const STADIUM_ARENA_LIGHT_BG = require('../../assets/images/auction/pitch-stadium-bg.jpg');

const ROUND_SECONDS = 30;
const MYSTERY_ROUND_IDX = 5; // Round 6 of 11
const FREEZE_DURATION_SECONDS = 4;
const CASHBACK_RATE = 0.3;

type ReactionKey = 'fire' | 'laugh' | 'shock' | 'clap';

const REACTION_META: ReadonlyArray<{
  key: ReactionKey;
  emoji: string;
  labelAr: string;
  labelEn: string;
  bubbleAr: string;
  bubbleEn: string;
  tint: string;
}> = [
  {
    key: 'fire',
    emoji: '🔥',
    labelAr: 'ولّعت',
    labelEn: 'Heat',
    bubbleAr: '🔥 مزايدة نارية!',
    bubbleEn: '🔥 Heating up!',
    tint: '#EA580C',
  },
  {
    key: 'laugh',
    emoji: '😂',
    labelAr: 'سخرية',
    labelEn: 'Mock',
    bubbleAr: '😂 سعر مبالغ فيه!',
    bubbleEn: '😂 Overpaying!',
    tint: '#CA8A04',
  },
  {
    key: 'shock',
    emoji: '😱',
    labelAr: 'صدمة',
    labelEn: 'Shock',
    bubbleAr: '😱 مزايدة غير متوقعة!',
    bubbleEn: '😱 Unexpected bid!',
    tint: '#9333EA',
  },
  {
    key: 'clap',
    emoji: '👏',
    labelAr: 'احترام',
    labelEn: 'Respect',
    bubbleAr: '👏 برافو عليك!',
    bubbleEn: '👏 Respect!',
    tint: '#059669',
  },
];

const BOT_LINES = {
  bidNormalAr: [
    'اللاعب ده بتاعي! 😎',
    'ارفع أكتر لو تقدر 🔥',
    'صفقة مضمونة ليا 💪',
    'مش هسيبهولك بسهولة!',
  ],
  bidNormalEn: [
    'This player is mine! 😎',
    'Raise higher if you dare 🔥',
    'Easy win for my squad 💪',
    'Not letting this one go!',
  ],
  bidHotAr: [
    'هولّع المزاد ده! 🔥',
    'مفيش تراجع، هدفع اللي يخلصها! 🤑',
    'النجوم تستاهل الفلوس دي 🔥',
  ],
  bidHotEn: [
    'Turning up the heat! 🔥',
    'All in for this star! 🤑',
    'Big players cost big money 🔥',
  ],
  userShockAr: [
    'يا ساتر! كل ده على لاعب واحد؟ 😱',
    'بتحرق ميزانيتك بدري 😂',
    'مزايدة مجنونة بجد! 😱',
  ],
  userShockEn: [
    'Whoa! All that for one player? 😱',
    'Burning your budget early 😂',
    'Crazy jump! 😱',
  ],
  foldAr: [
    'برافو عليك، حلال عليك الصفقة 👏',
    'غالي أوي، سيبتهولك 😅',
    'احترمت جرأتك، خده 👏',
  ],
  foldEn: [
    'Well played, all yours 👏',
    'Too pricey for me 😅',
    'Respect the move, take him 👏',
  ],
  frozenAr: [
    'إيه ده! جمدتني؟! 🥶',
    'حركة ذكية أوي ❄️😱',
    'استنى بس لما أفك التجميد! ❄️',
  ],
  frozenEn: [
    'Hey! You froze me?! 🥶',
    'Smart move with the freeze ❄️😱',
    'Wait till I thaw out! ❄️',
  ],
  mysteryAr: [
    'تفتكر مين جوه الكارت؟ 🤔✨',
    'أنا بحب المغامرة! 🎲✨',
  ],
  mysteryEn: [
    'Who is hiding inside? 🤔✨',
    'I love a mystery gamble! 🎲✨',
  ],
} as const;

function pickRandom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

type FloatingReaction = {
  id: number;
  emoji: string;
  text: string;
  sender: 'user' | 'bot';
  tint: string;
  offsetX: number;
  anim: Animated.Value;
};

interface AuctionBiddingStepProps {
  pool: AuctionPlayer[];
  match?: AuctionMatchContext | null;
  userName?: string;
  userAvatar?: string | null;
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
  match = null,
  userName,
  userAvatar = null,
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
  const { height: windowHeight } = useWindowDimensions();
  const cardWidth = windowHeight < 760 ? 194 : windowHeight < 840 ? 210 : 226;

  const isLive = Boolean(liveSession);
  const { name: rivalDisplayName, persona: rivalPersona } = useMemo(
    () =>
      resolveRivalDisplayName(
        opponentName,
        isAr,
        liveSession?.sessionId ?? match?.matchId ?? opponentName,
      ),
    [opponentName, isAr, liveSession?.sessionId, match?.matchId],
  );
  const myUserId = liveSession?.yourUserId ?? 'user';
  const oppUserId = liveSession?.opponent.userId ?? 'opponent';
  const budgetScale = initialBudget / BASE_BUDGET_REFERENCE;
  const minInc = Math.max(MIN_BID_INCREMENT, Math.round(MIN_BID_INCREMENT * budgetScale));
  const roundSeconds = ROUND_SECONDS;
  const stepUnitM = Math.max(1, Math.round(minInc / 1_000_000));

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
  const [opponentStatus, setOpponentStatus] = useState<
    'waiting' | 'thinking' | 'bidding' | 'folded_to_user' | 'passed'
  >('waiting');
  const [secondsLeft, setSecondsLeft] = useState(roundSeconds);
  const [roundBanner, setRoundBanner] = useState<string | null>(null);
  const [bannerTone, setBannerTone] = useState<'gold' | 'purple' | 'emerald'>('gold');
  const [stageMode, setStageMode] = useState<'intro' | 'bidding' | 'reveal' | 'peek'>('intro');
  const [highlightMap, setHighlightMap] = useState<Record<string, SlotHighlightKind>>({});

  // Signature lightweight features: Mystery round, Magic Cards, Sold stamp, Hot bid, Reactions
  const [mysteryRevealed, setMysteryRevealed] = useState(false);
  const [freezeUsed, setFreezeUsed] = useState(false);
  const [freezeSecondsLeft, setFreezeSecondsLeft] = useState(0);
  const [cashbackUsed, setCashbackUsed] = useState(false);
  const [cashbackArmed, setCashbackArmed] = useState(false);
  const [soldStamp, setSoldStamp] = useState<{ label: string; tone: 'gold' | 'purple' } | null>(null);
  const [rivalSkipToast, setRivalSkipToast] = useState<string | null>(null);
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [botComment, setBotComment] = useState<string | null>(null);
  const [customBidText, setCustomBidText] = useState<string>(() =>
    String(Math.max(1, Math.round(scaledBasePrice / 1_000_000))),
  );

  const scrollViewRef = useRef<ScrollView | null>(null);
  const settlingRef = useRef(false);
  const settledRoundRef = useRef<number>(-1);
  const userSquadRef = useRef<AuctionWonPlayer[]>([]);
  const opponentSquadRef = useRef<AuctionWonPlayer[]>([]);
  const revealTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stampTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const botCommentTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipToastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reactionIdRef = useRef(0);
  const hotTriggeredRoundRef = useRef<number>(-1);
  const cardEnterAnim = useRef(new Animated.Value(0)).current;
  const oppChipScale = useRef(new Animated.Value(1)).current;
  const mysteryFlipAnim = useRef(new Animated.Value(1)).current;
  const soldStampAnim = useRef(new Animated.Value(0)).current;
  const botCommentAnim = useRef(new Animated.Value(0)).current;
  const rivalSkipAnim = useRef(new Animated.Value(0)).current;
  const bidPressScale = useRef(new Animated.Value(1)).current;
  const gavelStrikeAnim = useRef(new Animated.Value(0)).current;

  const hasExplicitMystery = useMemo(() => pool.some((p) => p.isMystery), [pool]);
  const isMysteryRound =
    Boolean(currentPlayer?.isMystery) ||
    (!hasExplicitMystery && roundIdx === MYSTERY_ROUND_IDX && pool.length > MYSTERY_ROUND_IDX);
  const isHotBid = currentBidder !== null && currentBid >= Math.round(scaledBasePrice * 1.5);

  useEffect(() => {
    userSquadRef.current = userSquad;
  }, [userSquad]);

  useEffect(() => {
    opponentSquadRef.current = opponentSquad;
  }, [opponentSquad]);

  useEffect(() => {
    return () => {
      if (revealTimeoutRef.current) clearTimeout(revealTimeoutRef.current);
      if (stampTimeoutRef.current) clearTimeout(stampTimeoutRef.current);
      if (botCommentTimeoutRef.current) clearTimeout(botCommentTimeoutRef.current);
      if (skipToastTimeoutRef.current) clearTimeout(skipToastTimeoutRef.current);
    };
  }, []);

  // Auto-scroll so the custom bid input & Bid button stay visible above the keyboard
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const sub = Keyboard.addListener(showEvent, () => {
      setTimeout(() => {
        scrollViewRef.current?.scrollToEnd({ animated: true });
      }, 60);
    });
    return () => sub.remove();
  }, []);

  const showBotComment = useCallback(
    (text: string) => {
      if (botCommentTimeoutRef.current) clearTimeout(botCommentTimeoutRef.current);
      setBotComment(text);
      botCommentAnim.setValue(0);
      Animated.spring(botCommentAnim, {
        toValue: 1,
        friction: 6,
        tension: 130,
        useNativeDriver: true,
      }).start();
      botCommentTimeoutRef.current = setTimeout(() => {
        setBotComment(null);
      }, 3600);
    },
    [botCommentAnim],
  );

  // Freeze countdown ticker
  useEffect(() => {
    if (freezeSecondsLeft <= 0) return;
    const id = setTimeout(() => setFreezeSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(id);
  }, [freezeSecondsLeft]);

  // Heavy haptic burst the first time a round becomes a Hot Bid
  useEffect(() => {
    if (!isHotBid || hotTriggeredRoundRef.current === roundIdx) return;
    hotTriggeredRoundRef.current = roundIdx;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
  }, [isHotBid, roundIdx]);

  // Show a crisp 1.1s overlay toast whenever the rival skips or folds to the user
  useEffect(() => {
    if (opponentStatus !== 'folded_to_user' && opponentStatus !== 'passed') return;
    const msg =
      opponentStatus === 'folded_to_user'
        ? isAr
          ? `🏆 ${rivalDisplayName} انسحب وترك اللاعب لك!`
          : `🏆 ${rivalDisplayName} folded — player is yours!`
        : isAr
          ? `✋ ${rivalDisplayName} تخطّى اللاعب وتركه لك!`
          : `✋ ${rivalDisplayName} skipped — claim at base price!`;
    setRivalSkipToast(msg);
    rivalSkipAnim.setValue(0);
    Animated.timing(rivalSkipAnim, {
      toValue: 1,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    if (skipToastTimeoutRef.current) clearTimeout(skipToastTimeoutRef.current);
    skipToastTimeoutRef.current = setTimeout(() => {
      setRivalSkipToast(null);
    }, 1150);
  }, [opponentStatus, rivalSkipAnim, rivalDisplayName, isAr]);

  const spawnReaction = useCallback(
    (key: ReactionKey, sender: 'user' | 'bot' = 'user') => {
      const meta = REACTION_META.find((r) => r.key === key) ?? REACTION_META[0];
      if (sender === 'user') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }
      const id = ++reactionIdRef.current;
      const anim = new Animated.Value(0);
      const offsetX =
        sender === 'bot'
          ? Math.round(-55 + Math.random() * 40)
          : Math.round(15 + Math.random() * 55);
      const text = isAr ? meta.bubbleAr : meta.bubbleEn;
      setReactions((prev) => [
        ...prev.slice(-5),
        { id, emoji: meta.emoji, text, sender, tint: meta.tint, offsetX, anim },
      ]);
      Animated.timing(anim, {
        toValue: 1,
        duration: 1450,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(() => {
        setReactions((prev) => prev.filter((item) => item.id !== id));
      });
    },
    [isAr],
  );

  const triggerMysteryFlip = useCallback(() => {
    if (!isMysteryRound || mysteryRevealed) return;
    Animated.timing(mysteryFlipAnim, {
      toValue: 0,
      duration: 160,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      setMysteryRevealed(true);
      Animated.spring(mysteryFlipAnim, {
        toValue: 1,
        friction: 6,
        tension: 120,
        useNativeDriver: true,
      }).start();
    });
  }, [isMysteryRound, mysteryRevealed, mysteryFlipAnim]);

  const triggerSoldStamp = useCallback(
    (tone: 'gold' | 'purple') => {
      setSoldStamp({ label: isAr ? 'تم البيع 🔨' : 'SOLD 🔨', tone });
      soldStampAnim.setValue(0);
      Animated.spring(soldStampAnim, {
        toValue: 1,
        friction: 5,
        tension: 140,
        useNativeDriver: true,
      }).start();
    },
    [isAr, soldStampAnim],
  );

  const handleUseFreeze = useCallback(() => {
    if (isLive || freezeUsed || freezeSecondsLeft > 0 || settlingRef.current) return;
    setFreezeUsed(true);
    setFreezeSecondsLeft(FREEZE_DURATION_SECONDS);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    spawnReaction('shock', 'bot');
    showBotComment(pickRandom(isAr ? BOT_LINES.frozenAr : BOT_LINES.frozenEn));
  }, [isLive, freezeUsed, freezeSecondsLeft, spawnReaction, showBotComment, isAr]);

  const handleToggleCashback = useCallback(() => {
    if (isLive || cashbackUsed || settlingRef.current) return;
    setCashbackArmed((prev) => !prev);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }, [isLive, cashbackUsed]);

  // Show both empty 4-3-3 pitches briefly when entering the auction, then open round 1 bidding
  useEffect(() => {
    if (stageMode !== 'intro') return;
    const id = setTimeout(() => {
      setStageMode('bidding');
    }, 1500);
    return () => clearTimeout(id);
  }, [stageMode]);

  // Prefetch upcoming players' cutout photos so cards & dual-pitch slots render instantly
  useEffect(() => {
    const upcoming = pool.slice(roundIdx, roundIdx + 4);
    const urls = upcoming
      .map((pl) => getAuctionSlotCutoutUrl(pl))
      .filter((u): u is string => Boolean(u));
    if (urls.length > 0 && typeof Image.prefetch === 'function') {
      Image.prefetch(urls).catch(() => {});
    }
  }, [pool, roundIdx]);

  // Smooth, calm cinematic card entrance whenever round changes or returning to bidding
  useEffect(() => {
    if (stageMode !== 'bidding') return;
    cardEnterAnim.setValue(0);
    Animated.timing(cardEnterAnim, {
      toValue: 1,
      duration: 280,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
    if (!isLive && isMysteryRound) {
      showBotComment(pickRandom(isAr ? BOT_LINES.mysteryAr : BOT_LINES.mysteryEn));
    }
  }, [roundIdx, stageMode, cardEnterAnim, isLive, isMysteryRound, showBotComment, isAr]);

  // Subtle pulse when opponent status changes (bid / folded / passed)
  useEffect(() => {
    if (opponentStatus === 'waiting') return;
    oppChipScale.setValue(0.92);
    Animated.spring(oppChipScale, {
      toValue: 1,
      friction: 5,
      tension: 140,
      useNativeDriver: true,
    }).start();
  }, [opponentStatus, opponentLastBid, oppChipScale]);

  // Reset round state whenever roundIdx changes
  useEffect(() => {
    const next = pool[roundIdx];
    if (!next) return;
    settlingRef.current = false;
    const base = Math.max(minInc, Math.round((next.basePrice * budgetScale) / minInc) * minInc);
    setCurrentBid(base);
    setCurrentBidder(null);
    setOpponentLastBid(null);
    setOpponentStatus(isLive ? 'waiting' : 'thinking');
    setSecondsLeft(roundSeconds);
    setRoundBanner(null);
    setBannerTone('gold');
    setMysteryRevealed(false);
    setSoldStamp(null);
    setFreezeSecondsLeft(0);
    setBotComment(null);
    setCustomBidText(String(Math.max(1, Math.round(base / 1_000_000))));
    mysteryFlipAnim.setValue(1);
  }, [roundIdx, pool, budgetScale, minInc, roundSeconds, isLive, mysteryFlipAnim]);

  // Keep custom bid input synced to at least the minimum valid next bid whenever price rises
  useEffect(() => {
    const minNext = currentBidder === null ? scaledBasePrice : currentBid + minInc;
    const minM = Math.max(1, Math.round(minNext / 1_000_000));
    const parsed = Number.parseInt(customBidText.replace(/[^0-9]/g, ''), 10);
    if (!Number.isFinite(parsed) || parsed < minM) {
      setCustomBidText(String(minM));
    }
  }, [currentBid, currentBidder, scaledBasePrice, minInc]);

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

      const nextPlayer = pool[resolvedIdx];
      const nextBase = nextPlayer
        ? Math.max(minInc, Math.round((nextPlayer.basePrice * budgetScale) / minInc) * minInc)
        : minInc;

      // Reset round clock & bid state BEFORE switching stageMode back to 'bidding'
      // so the countdown effect never sees stale secondsLeft === 0 and double-deducts!
      settlingRef.current = false;
      setSecondsLeft(roundSeconds);
      setCurrentBid(nextBase);
      setCurrentBidder(null);
      setOpponentLastBid(null);
      setOpponentStatus(isLive ? 'waiting' : 'thinking');
      setRoundBanner(null);
      setSoldStamp(null);
      setRivalSkipToast(null);
      setUserSquad(nextUserSquad);
      setOpponentSquad(nextOppSquad);
      setUserBudget(nextUserBudget);
      setOpponentBudget(nextOppBudget);
      setRoundIdx(resolvedIdx);
      setStageMode('bidding');
    },
    [onComplete, pool, budgetScale, minInc, roundSeconds, isLive],
  );

  const settleCurrentRound = useCallback(
    (winnerOverride?: 'user' | 'opponent' | null) => {
      if (settlingRef.current || settledRoundRef.current === roundIdx || !currentPlayer) return;
      settlingRef.current = true;
      settledRoundRef.current = roundIdx;

      const winner = winnerOverride !== undefined ? winnerOverride : currentBidder;
      let nextU = userSquad;
      let nextO = opponentSquad;
      let nextUBud = userBudget;
      let nextOBud = opponentBudget;

      const usedIds = new Set([...userSquad, ...opponentSquad].map((p) => p.id));
      usedIds.add(currentPlayer.id);
      // Strictly draw backup compensation players from the bench tail (index >= 11) so we NEVER
      // steal upcoming primary rounds (GK -> DEF -> MID -> FWD) or Mystery Legend Cards!
      const backupBench = pool.slice(SQUAD_TARGET_SIZE);
      const remainingPool =
        backupBench.length > 0 ? backupBench : pool.slice(roundIdx + 1);

      const nextHighlightMap: Record<string, SlotHighlightKind> = {};
      const prefetchUrls: string[] = [];

      if (winner === 'user' && userSquad.length < SQUAD_TARGET_SIZE) {
        const price = Math.min(userBudget, currentBid);
        const cashbackRefund =
          cashbackArmed && !cashbackUsed && price > 0
            ? Math.round((price * CASHBACK_RATE) / 100_000) * 100_000
            : 0;
        const effectivePaid = Math.max(0, price - cashbackRefund);
        if (cashbackRefund > 0) {
          setCashbackUsed(true);
          setCashbackArmed(false);
        }
        nextU = [...userSquad, { ...currentPlayer, paidPrice: effectivePaid, wonBy: 'user' }];
        nextHighlightMap[currentPlayer.id] = 'won';
        nextUBud = Math.max(0, userBudget - price + cashbackRefund);

        let compName = '';
        // Losing side receives a random lower-value compensation player
        if (opponentSquad.length < SQUAD_TARGET_SIZE) {
          const comp = pickCompensationPlayer({
            wonPlayer: currentPlayer,
            usedIds,
            remainingPool,
          });
          nextO = [...opponentSquad, { ...comp, paidPrice: 0, wonBy: 'opponent' }];
          nextHighlightMap[comp.id] = 'backup';
          compName = isAr ? comp.nameAr : comp.name;
          const compUrl = getAuctionSlotCutoutUrl(comp);
          if (compUrl) prefetchUrls.push(compUrl);
        }

        const aiFolded = opponentStatus === 'folded_to_user' || opponentStatus === 'passed';
        const cashbackNote =
          cashbackRefund > 0
            ? isAr
              ? ` • 💰 كاش باك +${formatCoins(cashbackRefund)}`
              : ` • 💰 Cashback +${formatCoins(cashbackRefund)}`
            : '';
        setBannerTone(aiFolded ? 'emerald' : 'gold');
        setRoundBanner(
          isAr
            ? aiFolded
              ? `تركه المنافس لك! فزت بـ ${currentPlayer.nameAr}${cashbackNote}${compName ? ` • بديل الخصم: ${compName}` : ''}`
              : `مبروك! فزت بـ ${currentPlayer.nameAr}${cashbackNote}${compName ? ` • بديل الخصم: ${compName}` : ''}`
            : aiFolded
              ? `Opponent folded! You won ${currentPlayer.name}${cashbackNote}${compName ? ` • Sub: ${compName}` : ''}`
              : `You won ${currentPlayer.name}!${cashbackNote}${compName ? ` • Opponent sub: ${compName}` : ''}`,
        );
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      } else if (winner === 'opponent' && opponentSquad.length < SQUAD_TARGET_SIZE) {
        const price = Math.min(opponentBudget, currentBid);
        nextO = [...opponentSquad, { ...currentPlayer, paidPrice: price, wonBy: 'opponent' }];
        nextHighlightMap[currentPlayer.id] = 'won';
        nextOBud = Math.max(0, opponentBudget - price);
        setBannerTone('purple');

        // User who lost this bid receives a random lower-value compensation player
        if (userSquad.length < SQUAD_TARGET_SIZE) {
          const comp = pickCompensationPlayer({
            wonPlayer: currentPlayer,
            usedIds,
            remainingPool,
          });
          nextU = [...userSquad, { ...comp, paidPrice: 0, wonBy: 'user' }];
          nextHighlightMap[comp.id] = 'backup';
          const compUrl = getAuctionSlotCutoutUrl(comp);
          if (compUrl) prefetchUrls.push(compUrl);
          setRoundBanner(
            isAr
              ? `فاز ${rivalDisplayName} بـ ${currentPlayer.nameAr} • وانضم ${comp.nameAr} كبديل لك`
              : `${rivalDisplayName} won ${currentPlayer.name} • ${comp.name} joined as backup`,
          );
        } else {
          setRoundBanner(
            isAr
              ? `فاز ${rivalDisplayName} بـ ${currentPlayer.nameAr}`
              : `${rivalDisplayName} won ${currentPlayer.name}`,
          );
        }
      } else {
        setBannerTone('purple');
        setRoundBanner(isAr ? 'تم تخطي اللاعب' : 'Player skipped');
      }

      if (prefetchUrls.length > 0 && typeof Image.prefetch === 'function') {
        Image.prefetch(prefetchUrls).catch(() => {});
      }

      const addedCount = Object.keys(nextHighlightMap).length;
      if (isMysteryRound) {
        triggerMysteryFlip();
      }
      if (winner === 'user' || winner === 'opponent') {
        triggerSoldStamp(winner === 'user' ? 'gold' : 'purple');
      }

      const preRevealDelayMs = winner === 'user' || winner === 'opponent' ? (isMysteryRound ? 850 : 520) : 0;

      if (stampTimeoutRef.current) clearTimeout(stampTimeoutRef.current);
      if (revealTimeoutRef.current) clearTimeout(revealTimeoutRef.current);

      const proceedToReveal = () => {
        setSoldStamp(null);
        if (addedCount > 0) {
          setUserSquad(nextU);
          setOpponentSquad(nextO);
          setUserBudget(nextUBud);
          setOpponentBudget(nextOBud);
          setHighlightMap(nextHighlightMap);
          setStageMode('reveal');
        }
        revealTimeoutRef.current = setTimeout(() => {
          setHighlightMap({});
          advanceOrFinish(nextU, nextO, nextUBud, nextOBud, roundIdx + 1);
        }, addedCount > 0 ? 1850 : 600);
      };

      if (preRevealDelayMs > 0) {
        stampTimeoutRef.current = setTimeout(proceedToReveal, preRevealDelayMs);
      } else {
        proceedToReveal();
      }
    },
    [
      advanceOrFinish,
      cashbackArmed,
      cashbackUsed,
      currentBid,
      currentBidder,
      currentPlayer,
      isAr,
      isMysteryRound,
      opponentBudget,
      opponentName,
      opponentSquad,
      opponentStatus,
      pool,
      roundIdx,
      triggerMysteryFlip,
      triggerSoldStamp,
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
      setHighlightMap({});
      setOpponentStatus('waiting');
      setStageMode('bidding');
      if (typeof p.budgets[myUserId] === 'number') setUserBudget(p.budgets[myUserId]);
      if (typeof p.budgets[oppUserId] === 'number') setOpponentBudget(p.budgets[oppUserId]);
    });

    const offBid = auctionSocket.on<LiveBidUpdatePayload>('auction:bid_update', (p) => {
      if (p.sessionId !== sid) return;
      const isMine = p.highestBidderId === myUserId;
      setCurrentBid(p.currentBid);
      setCurrentBidder(isMine ? 'user' : 'opponent');
      if (!isMine) {
        setOpponentLastBid(p.currentBid);
        setOpponentStatus('bidding');
      } else {
        setOpponentStatus('thinking');
      }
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

      const prevIds = new Set([
        ...userSquadRef.current.map((pl) => pl.id),
        ...opponentSquadRef.current.map((pl) => pl.id),
      ]);
      const mySq = (p.squads[myUserId] ?? []).map((pl) => ({ ...pl, wonBy: 'user' as const }));
      const opSq = (p.squads[oppUserId] ?? []).map((pl) => ({ ...pl, wonBy: 'opponent' as const }));
      const nextMap: Record<string, SlotHighlightKind> = {};
      for (const pl of [...mySq, ...opSq]) {
        if (!prevIds.has(pl.id)) {
          nextMap[pl.id] = pl.id === p.player.id ? 'won' : 'backup';
        }
      }

      setUserSquad(mySq);
      setOpponentSquad(opSq);
      if (Object.keys(nextMap).length > 0) {
        setHighlightMap(nextMap);
        setBannerTone(p.winnerId === myUserId ? 'gold' : 'purple');
        setStageMode('reveal');
      }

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

  // Countdown ticker (AI / offline mode only — paused during intro, reveal, and while settling)
  useEffect(() => {
    if (isLive || !currentPlayer || stageMode !== 'bidding') return;
    if (settlingRef.current || settledRoundRef.current === roundIdx) return;
    if (secondsLeft <= 0) {
      settleCurrentRound();
      return;
    }
    const id = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [isLive, secondsLeft, currentPlayer, settleCurrentRound, stageMode, roundIdx]);

  // AI opponent reactive bidding (AI / offline mode only — paused during intro, reveal, and freeze)
  useEffect(() => {
    if (isLive || !currentPlayer || settlingRef.current || settledRoundRef.current === roundIdx || stageMode !== 'bidding') return;
    if (freezeSecondsLeft > 0) return;
    if (currentBidder === 'opponent') return;
    if (opponentStatus === 'folded_to_user' || opponentStatus === 'passed') return;

    setOpponentStatus('thinking');
    // Calm, human-like deliberation time so the user never feels rushed
    const baseDelay = currentBidder === null ? 1200 : 1100;
    const jitter = Math.floor(Math.random() * 650);
    const delay = baseDelay + jitter;
    const timer = setTimeout(() => {
      if (settlingRef.current) return;
      const userWonCount = userSquad.filter((p) => p.paidPrice > 0).length;
      const opponentWonCount = opponentSquad.filter((p) => p.paidPrice > 0).length;
      const oppBid = computeOpponentBid({
        player: currentPlayer,
        currentBid,
        currentBidder,
        opponentBudget,
        opponentSquadSize: opponentSquad.length,
        opponentSquad,
        userBudget,
        userWonCount,
        opponentWonCount,
        roundIdx,
        initialBudget,
        minIncrement: minInc,
      });
      if (oppBid !== null) {
        setCurrentBid(oppBid);
        setCurrentBidder('opponent');
        setOpponentLastBid(oppBid);
        setOpponentStatus('bidding');
        setSecondsLeft((prev) => Math.max(prev, 8));
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        const isHot = oppBid >= Math.round(scaledBasePrice * 1.5);
        spawnReaction('fire', 'bot');
        showBotComment(
          pickRandom(
            isHot
              ? isAr
                ? BOT_LINES.bidHotAr
                : BOT_LINES.bidHotEn
              : isAr
                ? BOT_LINES.bidNormalAr
                : BOT_LINES.bidNormalEn,
          ),
        );
      } else if (currentBidder === 'user') {
        // AI decided not to outbid the user — clearly announce it folded & give user time to read before settling
        setOpponentStatus('folded_to_user');
        setSecondsLeft((prev) => Math.min(prev, 3));
        spawnReaction('clap', 'bot');
        showBotComment(pickRandom(isAr ? BOT_LINES.foldAr : BOT_LINES.foldEn));
      } else {
        // AI skipped opening bid — immediately announce rival left the player for the user!
        setOpponentStatus('passed');
        showBotComment(pickRandom(isAr ? BOT_LINES.foldAr : BOT_LINES.foldEn));
      }
    }, delay);

    return () => clearTimeout(timer);
  }, [
    isLive,
    currentBidder,
    currentBid,
    currentPlayer,
    opponentBudget,
    opponentSquad,
    opponentSquad.length,
    userBudget,
    roundIdx,
    stageMode,
    opponentStatus,
    initialBudget,
    minInc,
    freezeSecondsLeft,
    scaledBasePrice,
    spawnReaction,
    showBotComment,
    isAr,
  ]);

  const handleUserBidAmount = (targetAmount: number) => {
    if (!currentPlayer || settlingRef.current) return;
    const minRequired = currentBidder === null ? scaledBasePrice : currentBid + minInc;
    const nextAmount = Math.max(minRequired, targetAmount);
    if (nextAmount > userBudget || currentBidder === 'user') return;

    Keyboard.dismiss();
    const jump = currentBidder === null ? nextAmount - scaledBasePrice : nextAmount - currentBid;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});

    // Tactile button bounce + gavel strike animation
    bidPressScale.setValue(0.93);
    Animated.spring(bidPressScale, {
      toValue: 1,
      friction: 4,
      tension: 180,
      useNativeDriver: true,
    }).start();
    gavelStrikeAnim.setValue(0);
    Animated.sequence([
      Animated.timing(gavelStrikeAnim, {
        toValue: 1,
        duration: 120,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.spring(gavelStrikeAnim, {
        toValue: 0,
        friction: 5,
        tension: 160,
        useNativeDriver: true,
      }),
    ]).start();

    if (isLive && liveSession) {
      auctionSocket.sendBid(liveSession.sessionId, roundIdx, nextAmount);
      return;
    }
    setCurrentBid(nextAmount);
    setCurrentBidder('user');
    if (jump >= minInc * 3 || nextAmount >= Math.round(scaledBasePrice * 1.6)) {
      spawnReaction(jump >= minInc * 4 ? 'shock' : 'laugh', 'bot');
      showBotComment(pickRandom(isAr ? BOT_LINES.userShockAr : BOT_LINES.userShockEn));
    }
    if (opponentStatus === 'passed') {
      // Opponent already passed on this player — they fold directly to user
      setOpponentStatus('folded_to_user');
      setSecondsLeft(3);
    } else {
      setOpponentStatus('thinking');
      setSecondsLeft((prev) => Math.max(prev, 8));
    }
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
      const userWonCount = userSquad.filter((p) => p.paidPrice > 0).length;
      const opponentWonCount = opponentSquad.filter((p) => p.paidPrice > 0).length;
      const oppBid = computeOpponentBid({
        player: currentPlayer,
        currentBid: scaledBasePrice,
        currentBidder: null,
        opponentBudget,
        opponentSquadSize: opponentSquad.length,
        opponentSquad,
        userBudget,
        userWonCount,
        opponentWonCount,
        roundIdx,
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

  const resolvedUserName = userName?.trim() || (isAr ? 'أنت' : 'You');

  if (stageMode === 'intro' || stageMode === 'reveal' || stageMode === 'peek') {
    const dualBanner =
      stageMode === 'intro'
        ? isAr
          ? 'تشكيلتك وتشكيلة الخصم • تبدأ المزايدة الآن!'
          : 'Your Squad vs Opponent • Bidding starts now!'
        : stageMode === 'reveal'
          ? roundBanner
          : isAr
            ? `الجولة ${roundIdx + 1} / ${pool.length}`
            : `Round ${roundIdx + 1}/${pool.length}`;

    const dualActionLabel =
      stageMode === 'intro'
        ? isAr
          ? 'ابدأ المزاد الآن'
          : 'Start Bidding'
        : stageMode === 'peek'
          ? isAr
            ? 'العودة للمزايدة'
            : 'Back to Bidding'
          : null;

    return (
      <AuctionDualPitchView
        userName={resolvedUserName}
        userAvatar={userAvatar}
        opponentName={rivalDisplayName}
        opponentAvatar={liveSession?.opponent.avatar ?? null}
        userSquad={userSquad}
        opponentSquad={opponentSquad}
        highlightMap={highlightMap}
        bannerText={dualBanner}
        bannerTone={stageMode === 'reveal' ? bannerTone : 'gold'}
        actionLabel={dualActionLabel}
        onActionPress={dualActionLabel ? () => setStageMode('bidding') : undefined}
        topInset={topInset}
        bottomInset={bottomInset}
        isAr={isAr}
        boldFont={boldFont}
        semiBoldFont={semiBoldFont}
      />
    );
  }

  const ink = isDark ? '#FFFFFF' : '#24104E';
  const muted = isDark ? 'rgba(226, 217, 245, 0.74)' : '#5B4B8A';
  const surfaceBg = isDark ? 'rgba(18, 11, 38, 0.84)' : 'rgba(255, 255, 255, 0.92)';
  const surfaceBorder = isDark ? 'rgba(168, 85, 247, 0.36)' : 'rgba(106, 43, 217, 0.22)';
  const utilityBg = isDark ? 'rgba(15, 10, 34, 0.76)' : 'rgba(255, 255, 255, 0.9)';
  const utilityBorder = isDark ? 'rgba(196, 181, 253, 0.35)' : 'rgba(106, 43, 217, 0.24)';
  const arenaScrim: readonly [string, string, string, string] = isDark
    ? [
        'rgba(10, 5, 24, 0.86)',
        'rgba(18, 9, 42, 0.4)',
        'rgba(12, 6, 28, 0.6)',
        'rgba(7, 4, 16, 0.95)',
      ]
    : [
        'rgba(246, 242, 255, 0.82)',
        'rgba(246, 242, 255, 0.24)',
        'rgba(246, 242, 255, 0.48)',
        'rgba(246, 242, 255, 0.94)',
      ];

  const minNextBid =
    currentBidder === null ? scaledBasePrice : currentBid + minInc;
  const minNextBidM = Math.max(1, Math.round(minNextBid / 1_000_000));
  const maxBudgetM = Math.floor(userBudget / 1_000_000);
  const parsedCustomM = Number.parseInt(customBidText.replace(/[^0-9]/g, ''), 10);
  const effectiveBidM = Number.isFinite(parsedCustomM) ? parsedCustomM : minNextBidM;
  const effectiveBidAmount = effectiveBidM * 1_000_000;
  const isOutOfFundsForMinBid = currentBidder !== 'user' && userBudget < minNextBid;
  const isBidAboveBudget =
    currentBidder !== 'user' && !isOutOfFundsForMinBid && effectiveBidAmount > userBudget;
  const canSubmitCustomBid =
    currentBidder !== 'user' &&
    effectiveBidAmount >= minNextBid &&
    effectiveBidAmount <= userBudget;

  const formattedTimer = `00:${String(Math.max(0, secondsLeft)).padStart(2, '0')}`;
  const timerUrgent = secondsLeft <= 5;
  const timerWarn = !timerUrgent && secondsLeft <= 10;

  const spotlightColor =
    freezeSecondsLeft > 0
      ? isDark
        ? 'rgba(56, 189, 248, 0.4)'
        : 'rgba(14, 165, 233, 0.26)'
      : isHotBid
        ? isDark
          ? 'rgba(249, 115, 22, 0.44)'
          : 'rgba(249, 115, 22, 0.28)'
        : isMysteryRound && !mysteryRevealed
          ? isDark
            ? 'rgba(250, 204, 21, 0.42)'
            : 'rgba(245, 158, 11, 0.3)'
          : isDark
            ? 'rgba(139, 92, 246, 0.36)'
            : 'rgba(124, 58, 237, 0.22)';

  const gavelRotate = gavelStrikeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '-28deg'],
  });

  return (
    <View style={[styles.arenaRoot, { backgroundColor: isDark ? '#090514' : '#F6F2FF' }]}>
      {/* Full-Screen Stadium Pitch Backdrop (Night in Dark Mode, Daylight Stadium in Light Mode) */}
      <Image
        source={isDark ? STADIUM_ARENA_DARK_BG : STADIUM_ARENA_LIGHT_BG}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        cachePolicy="memory-disk"
      />
      <LinearGradient
        colors={arenaScrim}
        locations={[0, 0.32, 0.66, 1]}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />

      <KeyboardAvoidingView
        style={styles.flex1}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
      <ScrollView
        ref={scrollViewRef}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: Math.max(topInset, 12) + 6,
            paddingBottom: Math.max(bottomInset, 14) + 14,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Minimal Top Row: Left-pointing Back Button Only */}
        <View style={styles.floatingTopNav}>
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel={isAr ? 'رجوع' : 'Back'}
            style={[
              styles.floatingBackBtn,
              { backgroundColor: utilityBg, borderColor: utilityBorder },
            ]}
          >
            <Ionicons
              name="chevron-back"
              size={20}
              color={isDark ? '#FFFFFF' : '#4B1FA3'}
            />
          </TouchableOpacity>
        </View>

        {/* Glassmorphic Dual-Rival Arena HUD with BOTH Remaining Budgets */}
        <View
          style={[
            styles.versusCard,
            { backgroundColor: surfaceBg, borderColor: surfaceBorder },
          ]}
        >
          {/* Left: Pro Rival Persona + Budget */}
          <View style={styles.competitorCol}>
            <View style={styles.competitorBadgeRow}>
              <LinearGradient
                colors={[rivalPersona.gradient[0], rivalPersona.gradient[1]]}
                style={[
                  styles.rivalCrestRing,
                  currentBidder === 'opponent' && styles.leaderAvatarRing,
                ]}
              >
                <MaterialCommunityIcons
                  name={rivalPersona.icon}
                  size={15}
                  color={rivalPersona.accent}
                />
              </LinearGradient>
              <View style={styles.nameStack}>
                <Text style={[styles.competitorName, { color: ink, fontFamily: boldFont }]} numberOfLines={1}>
                  {rivalDisplayName}
                </Text>
                <Text style={[styles.squadTinyText, { color: muted, fontFamily: mediumFont }]}>
                  {`${opponentSquad.length}/${SQUAD_TARGET_SIZE}`}
                </Text>
              </View>
            </View>

            <View
              style={[
                styles.budgetPillRival,
                !isDark && styles.budgetPillRivalLight,
              ]}
            >
              <Image source={COIN_STAR_ICON} style={styles.budgetCoinTiny} contentFit="contain" />
              <Text
                style={[
                  styles.budgetPillText,
                  { color: isDark ? '#F5F3FF' : '#4B1FA3', fontFamily: boldFont },
                ]}
              >
                {formatCoins(opponentBudget)}
              </Text>
            </View>

            <Animated.View
              style={[
                styles.oppBidChip,
                {
                  transform: [{ scale: oppChipScale }],
                  backgroundColor:
                    freezeSecondsLeft > 0
                      ? isDark
                        ? 'rgba(56, 189, 248, 0.24)'
                        : 'rgba(14, 165, 233, 0.14)'
                      : opponentStatus === 'folded_to_user'
                        ? isDark
                          ? 'rgba(16, 185, 129, 0.26)'
                          : 'rgba(16, 185, 129, 0.16)'
                        : opponentStatus === 'bidding'
                          ? isDark
                            ? 'rgba(168, 85, 247, 0.28)'
                            : 'rgba(106, 43, 217, 0.12)'
                          : opponentStatus === 'thinking'
                            ? isDark
                              ? 'rgba(250, 204, 21, 0.2)'
                              : 'rgba(245, 158, 11, 0.16)'
                            : isDark
                              ? 'rgba(255, 255, 255, 0.1)'
                              : 'rgba(100, 116, 139, 0.12)',
                },
              ]}
            >
              <Text
                style={[
                  styles.oppBidChipText,
                  {
                    color:
                      freezeSecondsLeft > 0
                        ? isDark
                          ? '#7DD3FC'
                          : '#0369A1'
                        : opponentStatus === 'folded_to_user'
                          ? isDark
                            ? '#6EE7B7'
                            : '#047857'
                          : opponentStatus === 'bidding'
                            ? isDark
                              ? '#E9D5FF'
                              : '#6A2BD9'
                            : opponentStatus === 'thinking'
                              ? isDark
                                ? '#FDE047'
                                : '#B45309'
                              : isDark
                                ? '#CBD5E1'
                                : '#475569',
                    fontFamily: boldFont,
                  },
                ]}
              >
                {freezeSecondsLeft > 0
                  ? isAr
                    ? `❄️ مجمّد (${freezeSecondsLeft}ث)`
                    : `❄️ Frozen (${freezeSecondsLeft}s)`
                  : opponentStatus === 'folded_to_user'
                    ? isAr
                      ? 'انسحب وتركه لك ✓'
                      : 'Folded — Yours! ✓'
                    : opponentStatus === 'bidding' && opponentLastBid !== null
                      ? isAr
                        ? `زايد بـ ${formatCoins(opponentLastBid)}`
                        : `Bid ${formatCoins(opponentLastBid)}`
                      : opponentStatus === 'thinking'
                        ? isAr
                          ? 'يفكر...'
                          : 'Thinking...'
                        : opponentStatus === 'passed'
                          ? isAr
                            ? 'تخطّى اللاعب ✓'
                            : 'Skipped ✓'
                          : isAr
                            ? 'مستعد'
                            : 'Ready'}
              </Text>
            </Animated.View>
          </View>

          {/* Center: Glowing 30s Timer + Round Pill */}
          <View style={styles.timerCenter}>
            <View
              style={[
                styles.timerPill,
                timerUrgent
                  ? styles.timerPillUrgent
                  : timerWarn
                    ? styles.timerPillWarn
                    : null,
              ]}
            >
              <Image source={TIMER_ICON} style={styles.timerIcon} contentFit="contain" />
              <Text style={[styles.timerValue, { fontFamily: boldFont }]}>
                {formattedTimer}
              </Text>
            </View>
            <Text style={[styles.roundLabel, { color: isDark ? '#DDD6FE' : '#4B1FA3', fontFamily: boldFont }]}>
              {isAr
                ? `جولة ${roundIdx + 1}/${Math.min(SQUAD_TARGET_SIZE, pool.length)} • ${currentPlayer.position}`
                : `R${roundIdx + 1}/${Math.min(SQUAD_TARGET_SIZE, pool.length)} • ${currentPlayer.position}`}
            </Text>
          </View>

          {/* Right: You + User Avatar + Your Remaining Budget */}
          <View style={[styles.competitorCol, styles.competitorColRight]}>
            <View style={styles.competitorBadgeRow}>
              <View style={[styles.nameStack, styles.nameStackRight]}>
                <Text style={[styles.competitorName, { color: ink, fontFamily: boldFont }]} numberOfLines={1}>
                  {resolvedUserName}
                </Text>
                <Text style={[styles.squadTinyText, { color: muted, fontFamily: mediumFont }]}>
                  {`${userSquad.length}/${SQUAD_TARGET_SIZE}`}
                </Text>
              </View>
              <View
                style={[
                  styles.userAvatarRing,
                  currentBidder === 'user' && styles.leaderAvatarRing,
                ]}
              >
                {userAvatar ? (
                  <Image
                    source={{ uri: userAvatar }}
                    style={styles.userAvatarImg}
                    contentFit="cover"
                    cachePolicy="memory-disk"
                  />
                ) : (
                  <Ionicons name="person" size={16} color="#FFFFFF" />
                )}
              </View>
            </View>

            <View
              style={[
                styles.budgetPillUser,
                !isDark && styles.budgetPillUserLight,
              ]}
            >
              <Image source={COIN_STAR_ICON} style={styles.budgetCoinTiny} contentFit="contain" />
              <Text
                style={[
                  styles.budgetPillUserText,
                  { color: isDark ? '#FEF08A' : '#B45309', fontFamily: boldFont },
                ]}
              >
                {formatCoins(userBudget)}
              </Text>
            </View>

            <View
              style={[
                styles.oppBidChip,
                {
                  backgroundColor:
                    currentBidder === 'user'
                      ? isDark
                        ? 'rgba(250, 204, 21, 0.22)'
                        : 'rgba(245, 158, 11, 0.16)'
                      : isDark
                        ? 'rgba(255, 255, 255, 0.08)'
                        : 'rgba(106, 43, 217, 0.1)',
                },
              ]}
            >
              <Text
                style={[
                  styles.oppBidChipText,
                  {
                    color:
                      currentBidder === 'user'
                        ? isDark
                          ? '#FDE047'
                          : '#B45309'
                        : isDark
                          ? '#CBD5E1'
                          : '#4B1FA3',
                    fontFamily: boldFont,
                  },
                ]}
              >
                {currentBidder === 'user'
                  ? isAr
                    ? 'أنت المتصدر 👑'
                    : 'Leading 👑'
                  : isAr
                    ? 'دورك للمزايدة'
                    : 'Your turn'}
              </Text>
            </View>
          </View>
        </View>

        {/* Live Pro Rival Speech Bubble */}
        {botComment ? (
          <Animated.View
            style={[
              styles.botSpeechWrap,
              {
                backgroundColor: surfaceBg,
                borderColor: surfaceBorder,
                opacity: botCommentAnim,
                transform: [
                  {
                    translateY: botCommentAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [-8, 0],
                    }),
                  },
                  {
                    scale: botCommentAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.92, 1],
                    }),
                  },
                ],
              },
            ]}
          >
            <MaterialCommunityIcons
              name={rivalPersona.icon}
              size={16}
              color={isDark ? rivalPersona.accent : rivalPersona.gradient[0]}
            />
            <Text
              style={[
                styles.botSpeechName,
                { color: isDark ? rivalPersona.accent : rivalPersona.gradient[0], fontFamily: boldFont },
              ]}
            >
              {`${rivalDisplayName}:`}
            </Text>
            <Text style={[styles.botSpeechText, { color: ink, fontFamily: semiBoldFont }]} numberOfLines={2}>
              {botComment}
            </Text>
          </Animated.View>
        ) : null}

        {/* Prominent First-Look Banner when Rival Skips or Folds */}
        {opponentStatus === 'folded_to_user' || opponentStatus === 'passed' ? (
          <Animated.View
            style={[
              styles.rivalLeftBanner,
              opponentStatus === 'folded_to_user'
                ? styles.rivalLeftBannerFold
                : styles.rivalLeftBannerPass,
              {
                opacity: rivalSkipAnim,
                transform: [
                  {
                    scale: rivalSkipAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.88, 1],
                    }),
                  },
                ],
              },
            ]}
          >
            <MaterialCommunityIcons
              name={opponentStatus === 'folded_to_user' ? 'trophy-award' : 'hand-wave'}
              size={18}
              color="#FEF08A"
            />
            <Text style={[styles.rivalLeftBannerText, { fontFamily: boldFont }]}>
              {opponentStatus === 'folded_to_user'
                ? isAr
                  ? `${rivalDisplayName} انسحب وترك اللاعب لك! 🏆`
                  : `${rivalDisplayName} folded and left this star for you! 🏆`
                : isAr
                  ? `${rivalDisplayName} تخطّى اللاعب وتركه لك! خده بالسعر الافتتاحي`
                  : `${rivalDisplayName} skipped and left him for you! Claim at base price`}
            </Text>
          </Animated.View>
        ) : null}

        {/* Stadium Pitch Stage + Dynamic Spotlight + Cinematic Card Entrance */}
        <Animated.View
          style={[
            styles.playerStage,
            {
              opacity: cardEnterAnim,
              transform: [
                {
                  translateX: cardEnterAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [90, 0],
                  }),
                },
                {
                  rotate: cardEnterAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: ['5deg', '0deg'],
                  }),
                },
                {
                  scale: cardEnterAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.85, 1],
                  }),
                },
              ],
            },
          ]}
        >
          <View style={styles.cardStageWrap}>
            {/* Static Soft Stadium Spotlight behind Player Card (zero background repaint cost) */}
            <View
              pointerEvents="none"
              style={[styles.cardSpotlight, { backgroundColor: spotlightColor }]}
            />

            <Animated.View style={{ transform: [{ scaleX: mysteryFlipAnim }] }}>
              <AuctionPlayerCard
                player={currentPlayer}
                match={match}
                isAr={isAr}
                boldFont={boldFont}
                width={cardWidth}
                mystery={isMysteryRound && !mysteryRevealed}
                isHotBid={isHotBid}
              />
            </Animated.View>

            {/* 1-Second Rival Skip / Fold Center Overlay Toast */}
            {rivalSkipToast && !soldStamp ? (
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.skipOverlayToast,
                  {
                    opacity: rivalSkipAnim,
                    transform: [
                      {
                        scale: rivalSkipAnim.interpolate({
                          inputRange: [0, 1],
                          outputRange: [0.88, 1],
                        }),
                      },
                    ],
                  },
                ]}
              >
                <Text style={[styles.skipOverlayToastText, { fontFamily: boldFont }]}>
                  {rivalSkipToast}
                </Text>
              </Animated.View>
            ) : null}

            {/* Quick SOLD Stamp Overlay */}
            {soldStamp ? (
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.soldStampWrap,
                  soldStamp.tone === 'gold' ? styles.soldStampGold : styles.soldStampPurple,
                  {
                    opacity: soldStampAnim,
                    transform: [
                      { rotate: '-10deg' },
                      {
                        scale: soldStampAnim.interpolate({
                          inputRange: [0, 1],
                          outputRange: [1.5, 1],
                        }),
                      },
                    ],
                  },
                ]}
              >
                <Text style={[styles.soldStampText, { fontFamily: boldFont }]}>
                  {soldStamp.label}
                </Text>
              </Animated.View>
            ) : null}

            {/* Floating Contextual Reaction Pills */}
            {reactions.map((item) => (
              <Animated.View
                key={item.id}
                pointerEvents="none"
                style={[
                  styles.floatingReactionPill,
                  {
                    backgroundColor: item.tint,
                    opacity: item.anim.interpolate({
                      inputRange: [0, 0.15, 0.8, 1],
                      outputRange: [0, 1, 1, 0],
                    }),
                    transform: [
                      { translateX: item.offsetX },
                      {
                        translateY: item.anim.interpolate({
                          inputRange: [0, 1],
                          outputRange: [45, -145],
                        }),
                      },
                      {
                        scale: item.anim.interpolate({
                          inputRange: [0, 0.2, 1],
                          outputRange: [0.65, 1.08, 0.96],
                        }),
                      },
                    ],
                  },
                ]}
              >
                <Text style={[styles.floatingReactionText, { fontFamily: boldFont }]}>
                  {item.text}
                </Text>
              </Animated.View>
            ))}
          </View>

          {/* Contextual Reactions Bar (TouchableOpacity avoids NativeWind Pressable style bug) */}
          <View style={styles.reactionsRow}>
            {REACTION_META.map((item) => (
              <TouchableOpacity
                key={item.key}
                activeOpacity={0.72}
                onPress={() => spawnReaction(item.key, 'user')}
                style={[
                  styles.reactionBtn,
                  { backgroundColor: utilityBg, borderColor: utilityBorder },
                ]}
              >
                <Text style={styles.reactionEmoji}>{item.emoji}</Text>
                <Text
                  style={[
                    styles.reactionLabel,
                    { color: isDark ? '#EDE9FE' : '#2E1065', fontFamily: boldFont },
                  ]}
                >
                  {isAr ? item.labelAr : item.labelEn}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* Compact Current Highest Bid Glass Strip */}
          <View
            style={[
              styles.currentBidBox,
              { backgroundColor: surfaceBg, borderColor: surfaceBorder },
              isHotBid && (isDark ? styles.currentBidBoxHot : styles.currentBidBoxHotLight),
            ]}
          >
            <Text style={[styles.currentBidLabel, { color: muted, fontFamily: mediumFont }]}>
              {currentBidder === 'user'
                ? isAr
                  ? 'أعلى مزايدة (أنت المتصدر)'
                  : 'Highest Bid (You lead)'
                : currentBidder === 'opponent'
                  ? isAr
                    ? `أعلى مزايدة (${rivalDisplayName} المتصدر)`
                    : `Highest Bid (${rivalDisplayName} leads)`
                  : isAr
                    ? 'السعر الافتتاحي'
                    : 'Starting Price'}
            </Text>
            <View style={styles.currentBidRow}>
              <Image source={COIN_STAR_ICON} style={styles.coinBig} contentFit="contain" />
              <Text
                style={[
                  styles.currentBidAmount,
                  { color: isDark ? '#FDE047' : '#6A2BD9', fontFamily: boldFont },
                ]}
              >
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
        </Animated.View>

        {/* Holographic Gradient Magic Cards (Freeze + Cashback 30%) */}
        {!isLive ? (
          <View style={styles.magicCardsRow}>
            <TouchableOpacity
              activeOpacity={0.82}
              disabled={freezeUsed || freezeSecondsLeft > 0}
              onPress={handleUseFreeze}
              style={[
                styles.magicCardOuter,
                (freezeUsed || freezeSecondsLeft > 0) && styles.magicCardUsed,
              ]}
            >
              <LinearGradient
                colors={
                  freezeSecondsLeft > 0
                    ? ['#0284C7', '#0EA5E9', '#0369A1']
                    : isDark
                      ? ['rgba(14, 165, 233, 0.36)', 'rgba(15, 23, 42, 0.9)']
                      : ['#E0F2FE', '#BAE6FD']
                }
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={[
                  styles.magicCardGradient,
                  isDark ? styles.magicCardFreezeBorder : styles.magicCardFreezeBorderLight,
                ]}
              >
                <View
                  style={[
                    styles.magicIconCircleFreeze,
                    !isDark && freezeSecondsLeft <= 0 && styles.magicIconCircleFreezeLight,
                  ]}
                >
                  <MaterialCommunityIcons
                    name="snowflake"
                    size={18}
                    color={isDark || freezeSecondsLeft > 0 ? '#E0F2FE' : '#0284C7'}
                  />
                </View>
                <View style={styles.magicCardCopy}>
                  <Text
                    style={[
                      styles.magicCardTitleFreeze,
                      {
                        color: isDark || freezeSecondsLeft > 0 ? '#E0F2FE' : '#0369A1',
                        fontFamily: boldFont,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {freezeSecondsLeft > 0
                      ? isAr
                        ? `مجمّد (${freezeSecondsLeft}ث)`
                        : `Frozen (${freezeSecondsLeft}s)`
                      : isAr
                        ? 'تجميد (4ث)'
                        : 'Freeze (4s)'}
                  </Text>
                  <Text
                    style={[
                      styles.magicCardSub,
                      {
                        color:
                          isDark || freezeSecondsLeft > 0
                            ? 'rgba(224, 242, 254, 0.82)'
                            : '#0C4A6E',
                        fontFamily: mediumFont,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {freezeUsed
                      ? isAr
                        ? 'تم الاستخدام'
                        : 'Used'
                      : isAr
                        ? 'إيقاف المنافس مؤقتاً'
                        : 'Freeze rival'}
                  </Text>
                </View>
              </LinearGradient>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.82}
              disabled={cashbackUsed}
              onPress={handleToggleCashback}
              style={[
                styles.magicCardOuter,
                cashbackUsed && styles.magicCardUsed,
              ]}
            >
              <LinearGradient
                colors={
                  cashbackArmed
                    ? ['#D97706', '#F59E0B', '#B45309']
                    : isDark
                      ? ['rgba(245, 158, 11, 0.36)', 'rgba(28, 16, 42, 0.9)']
                      : ['#FEF3C7', '#FDE68A']
                }
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={[
                  styles.magicCardGradient,
                  cashbackArmed
                    ? styles.magicCardCashbackArmedBorder
                    : isDark
                      ? styles.magicCardCashbackBorder
                      : styles.magicCardCashbackBorderLight,
                ]}
              >
                <View
                  style={[
                    styles.magicIconCircleCashback,
                    !isDark && !cashbackArmed && styles.magicIconCircleCashbackLight,
                  ]}
                >
                  <MaterialCommunityIcons
                    name="cash-refund"
                    size={18}
                    color={isDark || cashbackArmed ? '#FEF08A' : '#B45309'}
                  />
                </View>
                <View style={styles.magicCardCopy}>
                  <Text
                    style={[
                      styles.magicCardTitleCashback,
                      {
                        color: cashbackArmed
                          ? '#FFFFFF'
                          : isDark
                            ? '#FEF08A'
                            : '#92400E',
                        fontFamily: boldFont,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {cashbackArmed
                      ? isAr
                        ? 'كاش باك مفعّل ✓'
                        : 'Armed ✓'
                      : isAr
                        ? 'كاش باك 30%'
                        : '30% Cashback'}
                  </Text>
                  <Text
                    style={[
                      styles.magicCardSub,
                      {
                        color: cashbackArmed
                          ? '#FEF9C3'
                          : isDark
                            ? 'rgba(254, 243, 199, 0.82)'
                            : '#78350F',
                        fontFamily: mediumFont,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {cashbackUsed
                      ? isAr
                        ? 'تم الاستخدام'
                        : 'Used'
                      : cashbackArmed
                        ? isAr
                          ? 'يُرد 30% لو فزت'
                          : '30% back on win'
                        : isAr
                          ? 'استرداد 30% من السعر'
                          : 'Refund 30%'}
                  </Text>
                </View>
              </LinearGradient>
            </TouchableOpacity>
          </View>
        ) : null}

        {/* Custom Bid Price Input + Stepper */}
        <View
          style={[
            styles.customBidBar,
            { backgroundColor: surfaceBg, borderColor: surfaceBorder },
          ]}
        >
          <TouchableOpacity
            activeOpacity={0.75}
            disabled={effectiveBidM <= minNextBidM}
            onPress={() => setCustomBidText(String(Math.max(minNextBidM, effectiveBidM - stepUnitM)))}
            style={[
              styles.stepperBtn,
              !isDark && styles.stepperBtnLight,
              { opacity: effectiveBidM <= minNextBidM ? 0.35 : 1 },
            ]}
          >
            <Text
              style={[
                styles.stepperBtnText,
                { color: isDark ? '#FFFFFF' : '#6A2BD9', fontFamily: boldFont },
              ]}
            >
              −
            </Text>
          </TouchableOpacity>

          <View style={styles.customBidInputWrap}>
            <Text style={[styles.customBidHint, { color: muted, fontFamily: mediumFont }]}>
              {isAr ? 'اكتب سعرك (بالمليون)' : 'Your Bid (in Millions)'}
            </Text>
            <View style={styles.customBidFieldRow}>
              <TextInput
                value={customBidText}
                onChangeText={(txt) => setCustomBidText(txt.replace(/[^0-9]/g, '').slice(0, 3))}
                keyboardType="number-pad"
                returnKeyType="done"
                maxLength={3}
                style={[styles.customBidInput, { color: ink, fontFamily: boldFont }]}
                placeholder={String(minNextBidM)}
                placeholderTextColor={muted}
              />
              <Text
                style={[
                  styles.customBidSuffix,
                  { color: isDark ? '#FDE047' : '#6A2BD9', fontFamily: boldFont },
                ]}
              >
                M
              </Text>
            </View>
          </View>

          <TouchableOpacity
            activeOpacity={0.75}
            disabled={effectiveBidM + stepUnitM > maxBudgetM}
            onPress={() => setCustomBidText(String(Math.min(maxBudgetM, effectiveBidM + stepUnitM)))}
            style={[
              styles.stepperBtn,
              !isDark && styles.stepperBtnLight,
              { opacity: effectiveBidM + stepUnitM > maxBudgetM ? 0.35 : 1 },
            ]}
          >
            <Text
              style={[
                styles.stepperBtnText,
                { color: isDark ? '#FFFFFF' : '#6A2BD9', fontFamily: boldFont },
              ]}
            >
              +
            </Text>
          </TouchableOpacity>
        </View>

        {/* Primary Animated Bid & Pass Buttons */}
        <View style={styles.actionsRow}>
          <TouchableOpacity
            activeOpacity={0.82}
            onPress={handlePass}
            accessibilityRole="button"
            style={[
              styles.passButton,
              {
                backgroundColor: surfaceBg,
                borderColor: isDark ? 'rgba(196, 181, 253, 0.45)' : '#6A2BD9',
              },
            ]}
          >
            <Text
              style={[
                styles.passButtonText,
                { color: isDark ? '#E9D5FF' : '#6A2BD9', fontFamily: boldFont },
              ]}
            >
              {isAr ? 'تخطي' : 'Pass'}
            </Text>
          </TouchableOpacity>

          <Animated.View style={[styles.bidButtonWrap, { transform: [{ scale: bidPressScale }] }]}>
            <TouchableOpacity
              activeOpacity={0.88}
              disabled={!canSubmitCustomBid}
              onPress={() => handleUserBidAmount(effectiveBidAmount)}
              accessibilityRole="button"
              style={[
                styles.bidButtonTouchable,
                !canSubmitCustomBid && !isOutOfFundsForMinBid && !isBidAboveBudget && styles.disabledBtn,
              ]}
            >
              <LinearGradient
                colors={
                  isOutOfFundsForMinBid || isBidAboveBudget
                    ? ['#991B1B', '#7F1D1D', '#450A0A']
                    : currentBidder === 'user'
                      ? ['#059669', '#047857', '#065F46']
                      : isHotBid
                        ? ['#F97316', '#EA580C', '#9A3412']
                        : ['#9333EA', '#6A2BD9', '#4C1D95']
                }
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.bidButton}
              >
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.74}
                  style={[styles.bidButtonText, { fontFamily: boldFont }]}
                >
                  {isOutOfFundsForMinBid
                    ? isAr
                      ? 'فلوسك قليلة — مش هتقدر تزايد'
                      : 'Low balance — Cannot bid'
                    : isBidAboveBudget
                      ? isAr
                        ? 'المبلغ أكبر من رصيدك المتبقي'
                        : 'Exceeds remaining budget'
                      : currentBidder === 'user'
                        ? isAr
                          ? 'أنت أعلى مزايد ✓'
                          : 'Highest Bidder ✓'
                        : isAr
                          ? `زايد (${formatCoins(effectiveBidAmount)})`
                          : `Bid (${formatCoins(effectiveBidAmount)})`}
                </Text>
                {isOutOfFundsForMinBid || isBidAboveBudget ? (
                  <Ionicons name="wallet-outline" size={18} color="#FECACA" />
                ) : currentBidder === 'user' ? null : (
                  <Animated.View
                    style={[
                      styles.gavelFlip,
                      { transform: [{ scaleX: -1 }, { rotate: gavelRotate }] },
                    ]}
                  >
                    <Image source={GAVEL_ICON} style={styles.gavelIcon} contentFit="contain" />
                  </Animated.View>
                )}
              </LinearGradient>
            </TouchableOpacity>
          </Animated.View>
        </View>

        {/* Mini Won Squad Strip */}
        {userSquad.length > 0 ? (
          <View
            style={[
              styles.rosterCard,
              { backgroundColor: surfaceBg, borderColor: surfaceBorder },
            ]}
          >
            <Text
              style={[
                styles.rosterTitle,
                {
                  color: isDark ? '#E9D5FF' : '#24104E',
                  fontFamily: boldFont,
                  textAlign: isAr ? 'right' : 'left',
                },
              ]}
            >
              {isAr
                ? `تشكيلتك حتى الآن (${userSquad.length}/${SQUAD_TARGET_SIZE})`
                : `Your Squad (${userSquad.length}/${SQUAD_TARGET_SIZE})`}
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rosterList}>
              {userSquad.map((p, idx) => (
                <View
                  key={`${p.id}-${idx}`}
                  style={[styles.rosterPill, !isDark && styles.rosterPillLight]}
                >
                  <Text style={[styles.rosterPillPos, { fontFamily: boldFont }]}>
                    {p.position}
                  </Text>
                  <Text
                    style={[
                      styles.rosterPillName,
                      { color: isDark ? '#FFFFFF' : '#24104E', fontFamily: semiBoldFont },
                    ]}
                  >
                    {isAr ? p.nameAr : p.name}
                  </Text>
                </View>
              ))}
            </ScrollView>
          </View>
        ) : null}
      </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  arenaRoot: {
    flex: 1,
    backgroundColor: '#090514',
  },
  flex1: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 14,
    gap: 10,
  },
  floatingTopNav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  floatingBackBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(15, 10, 34, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(196, 181, 253, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  topUtilityPills: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  arenaUtilityBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(106, 43, 217, 0.58)',
    borderWidth: 1,
    borderColor: 'rgba(216, 180, 254, 0.45)',
  },
  arenaUtilityBtnLight: {
    backgroundColor: '#6A2BD9',
    borderColor: '#7C3AED',
  },
  arenaUtilityBtnMuted: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(15, 10, 34, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(250, 204, 21, 0.4)',
  },
  arenaUtilityText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  arenaUtilityTextGold: {
    color: '#FDE047',
    fontSize: 11,
    fontWeight: '700',
  },
  versusCard: {
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(18, 11, 38, 0.82)',
    borderWidth: 1,
    borderColor: 'rgba(168, 85, 247, 0.35)',
  },
  competitorCol: {
    flex: 1,
    gap: 5,
    alignItems: 'flex-start',
  },
  competitorColRight: {
    alignItems: 'flex-end',
  },
  competitorBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  nameStack: {
    flexShrink: 1,
    alignItems: 'flex-start',
  },
  nameStackRight: {
    alignItems: 'flex-end',
  },
  rivalCrestRing: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.35)',
  },
  userAvatarRing: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#6A2BD9',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: '#C4B5FD',
  },
  leaderAvatarRing: {
    borderColor: '#FACC15',
    borderWidth: 2,
  },
  userAvatarImg: {
    width: '100%',
    height: '100%',
  },
  competitorName: {
    fontSize: 13,
    fontWeight: '800',
  },
  squadTinyText: {
    fontSize: 10,
  },
  budgetPillRival: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(124, 58, 237, 0.3)',
    borderWidth: 1,
    borderColor: 'rgba(196, 181, 253, 0.45)',
  },
  budgetPillRivalLight: {
    backgroundColor: '#F3EDFF',
    borderColor: '#C4B5FD',
  },
  budgetPillUser: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(245, 158, 11, 0.24)',
    borderWidth: 1,
    borderColor: 'rgba(253, 224, 71, 0.55)',
  },
  budgetPillUserLight: {
    backgroundColor: '#FEF3C7',
    borderColor: '#F59E0B',
  },
  budgetCoinTiny: {
    width: 13,
    height: 13,
  },
  budgetPillText: {
    color: '#F5F3FF',
    fontSize: 12,
    fontWeight: '800',
  },
  budgetPillUserText: {
    color: '#FEF08A',
    fontSize: 12,
    fontWeight: '800',
  },
  oppBidChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  oppBidChipText: {
    fontSize: 10,
    fontWeight: '700',
  },
  timerCenter: {
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
  },
  timerPill: {
    backgroundColor: '#5B21B6',
    borderWidth: 1,
    borderColor: 'rgba(216, 180, 254, 0.5)',
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  timerPillWarn: {
    backgroundColor: '#D97706',
    borderColor: '#FDE68A',
  },
  timerPillUrgent: {
    backgroundColor: '#DC2626',
    borderColor: '#FCA5A5',
  },
  timerIcon: {
    width: 14,
    height: 14,
  },
  timerValue: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  roundLabel: {
    fontSize: 10,
    color: '#DDD6FE',
  },
  botSpeechWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    backgroundColor: 'rgba(22, 13, 46, 0.86)',
    borderWidth: 1,
    borderColor: 'rgba(192, 132, 252, 0.4)',
  },
  botSpeechName: {
    fontSize: 12,
    fontWeight: '800',
  },
  botSpeechText: {
    flex: 1,
    fontSize: 12,
    color: '#F8FAFC',
    textAlign: 'right',
  },
  rivalLeftBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 14,
    borderWidth: 1.5,
  },
  rivalLeftBannerFold: {
    backgroundColor: 'rgba(6, 95, 70, 0.9)',
    borderColor: '#FDE047',
  },
  rivalLeftBannerPass: {
    backgroundColor: 'rgba(5, 150, 105, 0.9)',
    borderColor: '#A7F3D0',
  },
  rivalLeftBannerText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
    textAlign: 'center',
    flexShrink: 1,
  },
  playerStage: {
    alignItems: 'center',
    gap: 8,
  },
  cardStageWrap: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
  },
  cardSpotlight: {
    position: 'absolute',
    width: 245,
    height: 245,
    borderRadius: 125,
  },
  soldStampWrap: {
    position: 'absolute',
    zIndex: 20,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 2.5,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.45,
    shadowRadius: 10,
    elevation: 8,
  },
  soldStampGold: {
    backgroundColor: 'rgba(202, 138, 4, 0.95)',
    borderColor: '#FEF08A',
  },
  soldStampPurple: {
    backgroundColor: 'rgba(91, 33, 182, 0.95)',
    borderColor: '#DDD6FE',
  },
  soldStampText: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  skipOverlayToast: {
    position: 'absolute',
    zIndex: 22,
    backgroundColor: 'rgba(6, 95, 70, 0.95)',
    borderWidth: 1.5,
    borderColor: '#FDE047',
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 10,
    maxWidth: '92%',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 8,
    elevation: 8,
  },
  skipOverlayToastText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
    textAlign: 'center',
  },
  floatingReactionPill: {
    position: 'absolute',
    zIndex: 25,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 6,
  },
  floatingReactionText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  reactionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    flexWrap: 'wrap',
  },
  reactionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(18, 11, 38, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(196, 181, 253, 0.32)',
  },
  reactionEmoji: {
    fontSize: 14,
  },
  reactionLabel: {
    fontSize: 11,
    color: '#EDE9FE',
    fontWeight: '700',
  },
  currentBidBox: {
    width: '100%',
    borderRadius: 16,
    borderWidth: 1.2,
    borderColor: 'rgba(192, 132, 252, 0.4)',
    backgroundColor: 'rgba(18, 11, 38, 0.84)',
    paddingVertical: 8,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  currentBidBoxHot: {
    borderColor: '#FB923C',
    backgroundColor: 'rgba(67, 20, 7, 0.86)',
  },
  currentBidBoxHotLight: {
    borderColor: '#F97316',
    backgroundColor: '#FFF7ED',
  },
  currentBidLabel: {
    fontSize: 12,
    color: '#DDD6FE',
  },
  currentBidRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  coinBig: {
    width: 20,
    height: 20,
  },
  currentBidAmount: {
    fontSize: 22,
    color: '#FDE047',
    fontWeight: '800',
  },
  roundBanner: {
    backgroundColor: 'rgba(106, 43, 217, 0.92)',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: 'rgba(233, 213, 255, 0.45)',
  },
  roundBannerText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
  },
  magicCardsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  magicCardOuter: {
    flex: 1,
    borderRadius: 16,
    overflow: 'hidden',
  },
  magicCardGradient: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 9,
    paddingHorizontal: 11,
    borderRadius: 16,
    borderWidth: 1.5,
  },
  magicCardFreezeBorder: {
    borderColor: 'rgba(56, 189, 248, 0.72)',
  },
  magicCardFreezeBorderLight: {
    borderColor: '#38BDF8',
  },
  magicCardCashbackBorder: {
    borderColor: 'rgba(250, 204, 21, 0.72)',
  },
  magicCardCashbackBorderLight: {
    borderColor: '#F59E0B',
  },
  magicCardCashbackArmedBorder: {
    borderColor: '#FEF08A',
    borderWidth: 2,
  },
  magicIconCircleFreeze: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(14, 165, 233, 0.35)',
    borderWidth: 1,
    borderColor: '#7DD3FC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  magicIconCircleFreezeLight: {
    backgroundColor: '#FFFFFF',
    borderColor: '#38BDF8',
  },
  magicIconCircleCashback: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(245, 158, 11, 0.35)',
    borderWidth: 1,
    borderColor: '#FDE047',
    alignItems: 'center',
    justifyContent: 'center',
  },
  magicIconCircleCashbackLight: {
    backgroundColor: '#FFFFFF',
    borderColor: '#F59E0B',
  },
  magicCardCopy: {
    flex: 1,
    gap: 1,
    alignItems: 'flex-end',
  },
  magicCardUsed: {
    opacity: 0.38,
  },
  magicCardTitleFreeze: {
    fontSize: 12,
    fontWeight: '800',
    color: '#E0F2FE',
  },
  magicCardTitleCashback: {
    fontSize: 12,
    fontWeight: '800',
    color: '#FEF08A',
  },
  magicCardSub: {
    fontSize: 10,
    color: 'rgba(226, 232, 240, 0.78)',
  },
  customBidBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderRadius: 16,
    borderWidth: 1.2,
    borderColor: 'rgba(192, 132, 252, 0.42)',
    backgroundColor: 'rgba(18, 11, 38, 0.86)',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  stepperBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(124, 58, 237, 0.32)',
    borderWidth: 1,
    borderColor: 'rgba(196, 181, 253, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperBtnLight: {
    backgroundColor: '#F3EDFF',
    borderColor: '#C4B5FD',
  },
  stepperBtnText: {
    fontSize: 22,
    lineHeight: 24,
    color: '#FFFFFF',
    fontWeight: '800',
  },
  customBidInputWrap: {
    flex: 1,
    alignItems: 'center',
    gap: 1,
  },
  customBidHint: {
    fontSize: 10,
    color: 'rgba(226, 217, 245, 0.72)',
  },
  customBidFieldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  customBidInput: {
    minWidth: 52,
    fontSize: 21,
    color: '#FFFFFF',
    fontWeight: '800',
    textAlign: 'center',
    paddingVertical: 0,
  },
  customBidSuffix: {
    fontSize: 17,
    fontWeight: '800',
    color: '#FDE047',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  passButton: {
    width: 98,
    backgroundColor: 'rgba(18, 11, 38, 0.86)',
    borderWidth: 1.5,
    borderColor: 'rgba(196, 181, 253, 0.45)',
    borderRadius: 16,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  passButtonText: {
    fontSize: 14,
    color: '#E9D5FF',
    fontWeight: '800',
  },
  bidButtonWrap: {
    flex: 1,
    borderRadius: 16,
    shadowColor: '#8B5CF6',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.55,
    shadowRadius: 12,
    elevation: 8,
  },
  bidButtonTouchable: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  bidButton: {
    borderRadius: 16,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: 'rgba(233, 213, 255, 0.5)',
    overflow: 'hidden',
  },
  bidSheen: {
    position: 'absolute',
    top: -10,
    bottom: -10,
    width: 48,
    backgroundColor: 'rgba(255, 255, 255, 0.24)',
  },
  bidButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  gavelFlip: {
    width: 20,
    height: 20,
  },
  gavelIcon: {
    width: 20,
    height: 20,
  },
  disabledBtn: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.82,
  },
  rosterCard: {
    borderRadius: 16,
    padding: 10,
    gap: 7,
    backgroundColor: 'rgba(18, 11, 38, 0.8)',
    borderWidth: 1,
    borderColor: 'rgba(168, 85, 247, 0.3)',
  },
  rosterTitle: {
    fontSize: 12,
    color: '#E9D5FF',
    fontWeight: '700',
  },
  rosterList: {
    gap: 8,
  },
  rosterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(106, 43, 217, 0.35)',
    borderWidth: 1,
    borderColor: 'rgba(196, 181, 253, 0.35)',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  rosterPillLight: {
    backgroundColor: '#F3EDFF',
    borderColor: '#DDD6FE',
  },
  rosterPillPos: {
    fontSize: 10,
    color: '#2E1065',
    backgroundColor: '#FACC15',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    overflow: 'hidden',
  },
  rosterPillName: {
    fontSize: 12,
    color: '#FFFFFF',
  },
});
