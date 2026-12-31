import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';

import { arrangeFormation433 } from './auctionEngine';
import { getAuctionSlotCutoutUrl } from './AuctionDualPitchView';
import type { AuctionPlayer, AuctionSimulationResult, SimEvent } from './auctionTypes';
import { AuctionTopBar } from './AuctionTopBar';

const USER_PURPLE = require('../../assets/images/auction/user-purple.svg');
const TIMER_ICON = require('../../assets/images/auction/timer.svg');
const CLEATS_ICON = require('../../assets/images/auction/cleats.svg');
const WHISTLE_ICON = require('../../assets/images/auction/whistle.svg');

interface AuctionSimulationStepProps {
  simulation: AuctionSimulationResult;
  userSquad?: AuctionPlayer[];
  opponentSquad?: AuctionPlayer[];
  opponentName: string;
  userAvatar?: string | null;
  budget: number;
  topInset: number;
  bottomInset: number;
  isDark: boolean;
  isAr: boolean;
  boldFont: string;
  mediumFont: string;
  onBack: () => void;
  onFinished: () => void;
}

interface HorizontalSpot {
  /** Base kickoff/midfield normalized X (0..1 left-to-right) & Y (0..1 top-to-bottom) */
  baseX: number;
  baseY: number;
  /** Shift when USER attacks RIGHT (phase = +1) */
  userAtkX: number;
  userAtkY: number;
  /** Shift when OPPONENT attacks LEFT (phase = -1) */
  oppAtkX: number;
  oppAtkY: number;
}

/**
 * 11 players per team in exact 4-3-3 horizontal layout:
 * Index order: [0: GK, 1: LB, 2: CB1, 3: CB2, 4: RB, 5: CM1, 6: CM2, 7: CM3, 8: LW, 9: ST, 10: RW]
 * - User defends LEFT goal (x=0.02) and attacks RIGHT goal (x=0.98)
 * - Opponent defends RIGHT goal (x=0.98) and attacks LEFT goal (x=0.02)
 */
const USER_433_SPOTS: HorizontalSpot[] = [
  // 0: GK
  { baseX: 0.06, baseY: 0.50, userAtkX: 0.10, userAtkY: 0.50, oppAtkX: 0.05, oppAtkY: 0.50 },
  // 1..4: DEF (LB, CB, CB, RB)
  { baseX: 0.17, baseY: 0.15, userAtkX: 0.34, userAtkY: 0.14, oppAtkX: 0.13, oppAtkY: 0.18 },
  { baseX: 0.15, baseY: 0.38, userAtkX: 0.30, userAtkY: 0.38, oppAtkX: 0.12, oppAtkY: 0.40 },
  { baseX: 0.15, baseY: 0.62, userAtkX: 0.30, userAtkY: 0.62, oppAtkX: 0.12, oppAtkY: 0.60 },
  { baseX: 0.17, baseY: 0.85, userAtkX: 0.34, userAtkY: 0.86, oppAtkX: 0.13, oppAtkY: 0.82 },
  // 5..7: MID (CM, CM, CM)
  { baseX: 0.30, baseY: 0.24, userAtkX: 0.55, userAtkY: 0.22, oppAtkX: 0.22, oppAtkY: 0.27 },
  { baseX: 0.28, baseY: 0.50, userAtkX: 0.52, userAtkY: 0.50, oppAtkX: 0.21, oppAtkY: 0.50 },
  { baseX: 0.30, baseY: 0.76, userAtkX: 0.55, userAtkY: 0.78, oppAtkX: 0.22, oppAtkY: 0.73 },
  // 8..10: FWD (LW, ST, RW) — offset ST slightly vertically from opponent ST so they never overlap
  { baseX: 0.43, baseY: 0.17, userAtkX: 0.74, userAtkY: 0.18, oppAtkX: 0.34, oppAtkY: 0.22 },
  { baseX: 0.44, baseY: 0.46, userAtkX: 0.80, userAtkY: 0.47, oppAtkX: 0.36, oppAtkY: 0.46 },
  { baseX: 0.43, baseY: 0.83, userAtkX: 0.74, userAtkY: 0.82, oppAtkX: 0.34, oppAtkY: 0.78 },
];

const OPP_433_SPOTS: HorizontalSpot[] = USER_433_SPOTS.map((s) => ({
  baseX: 1 - s.baseX,
  baseY: 1 - s.baseY,
  // When user attacks right (+1), opponent drops back right
  userAtkX: 1 - s.oppAtkX,
  userAtkY: 1 - s.oppAtkY,
  // When opponent attacks left (-1), opponent surges left
  oppAtkX: 1 - s.userAtkX,
  oppAtkY: 1 - s.userAtkY,
}));

const CENTER_SPOT = { x: 0.5, y: 0.5 };
const RIGHT_GOAL_TOP = { x: 0.975, y: 0.44 };
const RIGHT_GOAL_BOT = { x: 0.975, y: 0.56 };
const LEFT_GOAL_TOP = { x: 0.025, y: 0.44 };
const LEFT_GOAL_BOT = { x: 0.025, y: 0.56 };

function buildElevenIn433Order(squad: AuctionPlayer[]): Array<AuctionPlayer | null> {
  if (!squad || squad.length === 0) return Array(11).fill(null);
  const arranged = arrangeFormation433(squad);
  return [
    arranged.goalkeeper,
    arranged.defenders[0] ?? null,
    arranged.defenders[1] ?? null,
    arranged.defenders[2] ?? null,
    arranged.defenders[3] ?? null,
    arranged.midfielders[0] ?? null,
    arranged.midfielders[1] ?? null,
    arranged.midfielders[2] ?? null,
    arranged.forwards[0] ?? null,
    arranged.forwards[1] ?? null,
    arranged.forwards[2] ?? null,
  ];
}

function getShortName(player: AuctionPlayer | null, isAr: boolean): string {
  if (!player) return '';
  const raw = (isAr ? player.nameAr : player.name).trim();
  const parts = raw.split(' ');
  return parts.length > 1 ? parts[parts.length - 1] : raw;
}

const HorizontalPitchSvg = React.memo(function HorizontalPitchSvg({ width, height }: { width: number; height: number }) {
  const pad = 8;
  const pw = width - pad * 2;
  const ph = height - pad * 2;
  const stripeCount = 10;
  const stripeW = pw / stripeCount;
  const midX = width / 2;
  const midY = height / 2;
  const penW = pw * 0.155;
  const penH = ph * 0.54;
  const sixW = pw * 0.055;
  const sixH = ph * 0.26;
  const goalH = ph * 0.18;
  const circleR = Math.min(pw, ph) * 0.155;

  return (
    <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
      {/* Mowed emerald grass stripes */}
      {Array.from({ length: stripeCount }).map((_, i) => (
        <Rect
          key={i}
          x={pad + i * stripeW}
          y={pad}
          width={stripeW + 0.5}
          height={ph}
          fill={i % 2 === 0 ? '#1F8E3B' : '#197D32'}
        />
      ))}

      {/* Outer Touchlines */}
      <Rect
        x={pad}
        y={pad}
        width={pw}
        height={ph}
        fill="none"
        stroke="rgba(255,255,255,0.75)"
        strokeWidth={1.6}
        rx={4}
      />

      {/* Halfway Line & Center Circle */}
      <Line
        x1={midX}
        y1={pad}
        x2={midX}
        y2={pad + ph}
        stroke="rgba(255,255,255,0.72)"
        strokeWidth={1.4}
      />
      <Circle
        cx={midX}
        cy={midY}
        r={circleR}
        fill="none"
        stroke="rgba(255,255,255,0.72)"
        strokeWidth={1.4}
      />
      <Circle cx={midX} cy={midY} r={3} fill="rgba(255,255,255,0.85)" />

      {/* Left Penalty Box & 6-Yard Box (User Goal) */}
      <Rect
        x={pad}
        y={midY - penH / 2}
        width={penW}
        height={penH}
        fill="none"
        stroke="rgba(255,255,255,0.72)"
        strokeWidth={1.4}
      />
      <Rect
        x={pad}
        y={midY - sixH / 2}
        width={sixW}
        height={sixH}
        fill="none"
        stroke="rgba(255,255,255,0.68)"
        strokeWidth={1.2}
      />
      <Circle cx={pad + penW * 0.7} cy={midY} r={2.2} fill="rgba(255,255,255,0.8)" />
      {/* Left Goal Net */}
      <Rect
        x={1}
        y={midY - goalH / 2}
        width={pad - 1}
        height={goalH}
        fill="rgba(255,255,255,0.18)"
        stroke="rgba(255,255,255,0.9)"
        strokeWidth={1.4}
      />

      {/* Right Penalty Box & 6-Yard Box (Opponent Goal) */}
      <Rect
        x={pad + pw - penW}
        y={midY - penH / 2}
        width={penW}
        height={penH}
        fill="none"
        stroke="rgba(255,255,255,0.72)"
        strokeWidth={1.4}
      />
      <Rect
        x={pad + pw - sixW}
        y={midY - sixH / 2}
        width={sixW}
        height={sixH}
        fill="none"
        stroke="rgba(255,255,255,0.68)"
        strokeWidth={1.2}
      />
      <Circle cx={pad + pw - penW * 0.7} cy={midY} r={2.2} fill="rgba(255,255,255,0.8)" />
      {/* Right Goal Net */}
      <Rect
        x={pad + pw}
        y={midY - goalH / 2}
        width={pad - 1}
        height={goalH}
        fill="rgba(255,255,255,0.18)"
        stroke="rgba(255,255,255,0.9)"
        strokeWidth={1.4}
      />

      {/* Penalty Arcs */}
      <Path
        d={`M ${pad + penW} ${midY - 18} A 22 22 0 0 1 ${pad + penW} ${midY + 18}`}
        fill="none"
        stroke="rgba(255,255,255,0.68)"
        strokeWidth={1.3}
      />
      <Path
        d={`M ${pad + pw - penW} ${midY - 18} A 22 22 0 0 0 ${pad + pw - penW} ${midY + 18}`}
        fill="none"
        stroke="rgba(255,255,255,0.68)"
        strokeWidth={1.3}
      />
    </Svg>
  );
});

const PitchPlayerNode = React.memo(function PitchPlayerNode({
  player,
  side,
  spot,
  isGk,
  isActive,
  pitchWidth,
  pitchHeight,
  attackPhase,
  idleSway,
  gkDiveY,
  isAr,
  boldFont,
}: {
  player: AuctionPlayer | null;
  side: 'user' | 'opponent';
  spot: HorizontalSpot;
  isGk: boolean;
  isActive: boolean;
  pitchWidth: number;
  pitchHeight: number;
  attackPhase: Animated.Value;
  idleSway: Animated.Value;
  gkDiveY: Animated.Value;
  isAr: boolean;
  boldFont: string;
}) {
  const activeScale = useRef(new Animated.Value(1)).current;
  const photoUrl = useMemo(
    () => (player ? getAuctionSlotCutoutUrl(player) ?? player.photo : null),
    [player],
  );
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    Animated.spring(activeScale, {
      toValue: isActive ? 1.32 : 1,
      friction: 5,
      tension: 140,
      useNativeDriver: true,
    }).start();
  }, [isActive, activeScale]);

  const isUser = side === 'user';
  const shortName = getShortName(player, isAr);

  const tacticalX = attackPhase.interpolate({
    inputRange: [-1, 0, 1],
    outputRange: [
      (spot.oppAtkX - spot.baseX) * pitchWidth,
      0,
      (spot.userAtkX - spot.baseX) * pitchWidth,
    ],
  });

  const tacticalY = attackPhase.interpolate({
    inputRange: [-1, 0, 1],
    outputRange: [
      (spot.oppAtkY - spot.baseY) * pitchHeight,
      0,
      (spot.userAtkY - spot.baseY) * pitchHeight,
    ],
  });

  const swayY = idleSway.interpolate({
    inputRange: [-1, 1],
    outputRange: [isGk ? -1.5 : isUser ? -2.5 : 2.5, isGk ? 1.5 : isUser ? 2.5 : -2.5],
  });

  const totalY = isGk
    ? Animated.add(Animated.add(tacticalY, swayY), gkDiveY)
    : Animated.add(tacticalY, swayY);

  return (
    <Animated.View
      style={[
        styles.nodeWrap,
        {
          left: spot.baseX * pitchWidth - 15,
          top: spot.baseY * pitchHeight - 15,
          zIndex: isActive ? 14 : 4,
          transform: [
            { translateX: tacticalX },
            { translateY: totalY },
            { scale: activeScale },
          ],
        },
      ]}
    >
      {isActive ? <View style={styles.activeHalo} /> : null}

      <View
        style={[
          styles.nodeAvatarRing,
          isUser ? styles.nodeRingUser : styles.nodeRingOpp,
          isGk && styles.nodeRingGk,
          isActive && styles.nodeRingActive,
        ]}
      >
        {photoUrl && !imgFailed ? (
          <Image
            source={{ uri: photoUrl }}
            style={styles.nodeAvatarImg}
            contentFit="cover"
            contentPosition="top"
            cachePolicy="memory-disk"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <Text style={[styles.nodeNumText, { fontFamily: boldFont }]}>
            {player?.number ?? (isGk ? '1' : isUser ? '9' : '10')}
          </Text>
        )}
      </View>

      {/* Show crisp name pill for active ball carrier (keeps 11v11 super clean & legible) */}
      {isActive && shortName ? (
        <View style={styles.activeNamePill}>
          <Text numberOfLines={1} style={[styles.activeNameText, { fontFamily: boldFont }]}>
            {shortName}
          </Text>
        </View>
      ) : null}
    </Animated.View>
  );
});

export function AuctionSimulationStep({
  simulation,
  userSquad = [],
  opponentSquad = [],
  opponentName,
  userAvatar,
  budget,
  topInset,
  bottomInset,
  isDark,
  isAr,
  boldFont,
  mediumFont,
  onBack,
  onFinished,
}: AuctionSimulationStepProps) {
  const [pitchSize, setPitchSize] = useState({ width: 0, height: 0 });
  const pitchReady = pitchSize.width > 0 && pitchSize.height > 0;
  const [minute, setMinute] = useState(0);
  const [userScore, setUserScore] = useState(0);
  const [oppScore, setOppScore] = useState(0);
  const [userShots, setUserShots] = useState(0);
  const [oppShots, setOppShots] = useState(0);
  const [userPossession, setUserPossession] = useState(50);
  const [activeEvent, setActiveEvent] = useState<SimEvent | null>(null);
  const [activeCarrier, setActiveCarrier] = useState<{
    side: 'user' | 'opponent';
    idx: number;
  } | null>(null);
  const [goalCelebration, setGoalCelebration] = useState<{
    side: 'user' | 'opponent';
    scorer: AuctionPlayer | null;
  } | null>(null);
  const [fullTime, setFullTime] = useState(false);

  const userEleven = useMemo(() => buildElevenIn433Order(userSquad), [userSquad]);
  const oppEleven = useMemo(() => buildElevenIn433Order(opponentSquad), [opponentSquad]);

  useEffect(() => {
    const urls = [...userEleven, ...oppEleven]
      .map((p) => (p ? getAuctionSlotCutoutUrl(p) ?? p.photo : null))
      .filter((u): u is string => Boolean(u));
    if (urls.length > 0 && typeof Image.prefetch === 'function') {
      Image.prefetch(urls).catch(() => {});
    }
  }, [userEleven, oppEleven]);

  const ballX = useRef(new Animated.Value(0)).current;
  const ballY = useRef(new Animated.Value(0)).current;
  const ballScale = useRef(new Animated.Value(1)).current;
  const attackPhase = useRef(new Animated.Value(0)).current;
  const idleSway = useRef(new Animated.Value(0)).current;
  const userGkDiveY = useRef(new Animated.Value(0)).current;
  const oppGkDiveY = useRef(new Animated.Value(0)).current;
  const scorePop = useRef(new Animated.Value(1)).current;
  const goalPulse = useRef(new Animated.Value(0)).current;
  const goalCardScale = useRef(new Animated.Value(0.72)).current;

  const sequenceStartedRef = useRef(false);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;
  const pitchSizeRef = useRef(pitchSize);
  pitchSizeRef.current = pitchSize;
  const userElevenRef = useRef(userEleven);
  userElevenRef.current = userEleven;
  const oppElevenRef = useRef(oppEleven);
  oppElevenRef.current = oppEleven;
  const simRef = useRef(simulation);
  simRef.current = simulation;
  const isArRef = useRef(isAr);
  isArRef.current = isAr;
  const oppNameRef = useRef(opponentName);
  oppNameRef.current = opponentName;

  const handlePitchLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      pitchSizeRef.current = { width, height };
      setPitchSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height },
      );
    }
  };

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(idleSway, {
          toValue: 1,
          duration: 1050,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(idleSway, {
          toValue: -1,
          duration: 1050,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [idleSway]);

  const goalSequence = useMemo<Array<'user' | 'opponent'>>(() => {
    const list: Array<'user' | 'opponent'> = [];
    const total = simulation.userScore + simulation.opponentScore;
    let uLeft = simulation.userScore;
    let oLeft = simulation.opponentScore;
    for (let i = 0; i < total; i += 1) {
      if (i === total - 1) {
        const lastSide: 'user' | 'opponent' =
          simulation.winner === 'draw'
            ? oLeft > 0
              ? 'opponent'
              : 'user'
            : simulation.winner;
        list.push(lastSide);
        if (lastSide === 'user') uLeft -= 1;
        else oLeft -= 1;
      } else if (simulation.winner === 'user') {
        if (i % 2 === 0 && uLeft > 1) {
          list.push('user');
          uLeft -= 1;
        } else if (oLeft > 0) {
          list.push('opponent');
          oLeft -= 1;
        } else if (uLeft > 0) {
          list.push('user');
          uLeft -= 1;
        }
      } else {
        if (i % 2 === 0 && oLeft > 1) {
          list.push('opponent');
          oLeft -= 1;
        } else if (uLeft > 0) {
          list.push('user');
          uLeft -= 1;
        } else if (oLeft > 0) {
          list.push('opponent');
          oLeft -= 1;
        }
      }
    }
    return list;
  }, [simulation.opponentScore, simulation.userScore, simulation.winner]);

  const goalSequenceRef = useRef(goalSequence);
  goalSequenceRef.current = goalSequence;

  useEffect(() => {
    if (!pitchReady || sequenceStartedRef.current) return;
    sequenceStartedRef.current = true;

    let cancelled = false;
    const timeouts: ReturnType<typeof setTimeout>[] = [];

    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        timeouts.push(t);
      });

    const shiftTeams = (targetPhase: number, duration: number) =>
      Animated.timing(attackPhase, {
        toValue: targetPhase,
        duration,
        easing: Easing.inOut(Easing.cubic),
        useNativeDriver: true,
      }).start();

    const resolveSpotCoords = (spot: HorizontalSpot, phase: number) => {
      if (phase >= 0) {
        return {
          x: spot.baseX + (spot.userAtkX - spot.baseX) * phase,
          y: spot.baseY + (spot.userAtkY - spot.baseY) * phase,
        };
      }
      const p = Math.abs(phase);
      return {
        x: spot.baseX + (spot.oppAtkX - spot.baseX) * p,
        y: spot.baseY + (spot.oppAtkY - spot.baseY) * p,
      };
    };

    const moveBall = (
      pt: { x: number; y: number },
      duration: number,
      opts?: { isShot?: boolean; offsetSide?: 'user' | 'opponent' },
    ) =>
      new Promise<void>((resolve) => {
        if (cancelled) {
          resolve();
          return;
        }
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const safety = setTimeout(done, duration + 140);
        timeouts.push(safety);

        const curSize = pitchSizeRef.current;
        const dx = opts?.offsetSide === 'user' ? 9 : opts?.offsetSide === 'opponent' ? -9 : 0;
        const dy = opts?.offsetSide ? 7 : 0;
        const px = pt.x * curSize.width + dx;
        const py = pt.y * curSize.height + dy;
        Animated.parallel([
          Animated.timing(ballX, {
            toValue: px,
            duration,
            easing: opts?.isShot ? Easing.out(Easing.cubic) : Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(ballY, {
            toValue: py,
            duration,
            easing: opts?.isShot ? Easing.out(Easing.cubic) : Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.sequence([
            Animated.timing(ballScale, {
              toValue: opts?.isShot ? 1.55 : 1.25,
              duration: duration * 0.45,
              useNativeDriver: true,
            }),
            Animated.timing(ballScale, {
              toValue: 1,
              duration: duration * 0.55,
              useNativeDriver: true,
            }),
          ]),
        ]).start(done);
      });

    const triggerGoalCelebration = (
      side: 'user' | 'opponent',
      scorer: AuctionPlayer | null,
    ) => {
      if (cancelled) return;
      const sim = simRef.current;
      setGoalCelebration({ side, scorer });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

      if (side === 'user') {
        setUserScore((s) => Math.min(sim.userScore, s + 1));
      } else {
        setOppScore((s) => Math.min(sim.opponentScore, s + 1));
      }

      Animated.sequence([
        Animated.timing(scorePop, { toValue: 1.28, duration: 140, useNativeDriver: true }),
        Animated.spring(scorePop, { toValue: 1, friction: 4, useNativeDriver: true }),
      ]).start();

      goalPulse.setValue(0);
      goalCardScale.setValue(0.72);
      Animated.parallel([
        Animated.timing(goalPulse, {
          toValue: 1,
          duration: 720,
          easing: Easing.out(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.spring(goalCardScale, {
          toValue: 1,
          friction: 5,
          tension: 120,
          useNativeDriver: true,
        }),
      ]).start();
    };

    const clockInterval = setInterval(() => {
      setMinute((prev) => {
        if (prev >= 90) {
          clearInterval(clockInterval);
          return 90;
        }
        return Math.min(90, prev + 2);
      });
    }, 165);

    const runMatch = async () => {
      const initSize = pitchSizeRef.current;
      const ar = isArRef.current;
      const oppLabel = oppNameRef.current;
      const goals = goalSequenceRef.current;
      const u11 = userElevenRef.current;
      const o11 = oppElevenRef.current;

      ballX.setValue(CENTER_SPOT.x * initSize.width);
      ballY.setValue(CENTER_SPOT.y * initSize.height);
      attackPhase.setValue(0);
      await wait(340);

      for (let gIdx = 0; gIdx < goals.length; gIdx += 1) {
        if (cancelled) return;
        const side = goals[gIdx];
        const isUserAttack = side === 'user';
        const spots = isUserAttack ? USER_433_SPOTS : OPP_433_SPOTS;
        const teamPlayers = isUserAttack ? u11 : o11;

        setActiveCarrier(null);
        userGkDiveY.setValue(0);
        oppGkDiveY.setValue(0);
        shiftTeams(0, 320);
        await moveBall(CENTER_SPOT, 240);

        setUserPossession(isUserAttack ? 58 : 42);

        // Realistic 4-3-3 build-up: DEF -> CM -> Winger (LW/RW) -> Striker (ST)
        const topFlank = gIdx % 2 === 0;
        const passPlan: Array<{ idx: number; phase: number }> = [
          { idx: topFlank ? 1 : 4, phase: isUserAttack ? 0.25 : -0.25 }, // LB or RB
          { idx: topFlank ? 5 : 7, phase: isUserAttack ? 0.58 : -0.58 }, // CM
          { idx: topFlank ? 8 : 10, phase: isUserAttack ? 0.88 : -0.88 }, // LW or RW
          { idx: 9, phase: isUserAttack ? 1.0 : -1.0 }, // ST
        ];

        for (let step = 0; step < passPlan.length; step += 1) {
          if (cancelled) return;
          const { idx, phase } = passPlan[step];
          const carrier = teamPlayers[idx] ?? null;
          const carrierName = getShortName(carrier, ar);

          setActiveCarrier({ side, idx });
          shiftTeams(phase, 360);

          setActiveEvent({
            minute: Math.min(88, (gIdx + 1) * 22 + step * 2),
            title: isUserAttack
              ? ar
                ? carrierName
                  ? `هجمة منظمة بقيادة ${carrierName}!`
                  : 'هجمة خطيرة من فريقك!'
                : carrierName
                  ? `Attacking surge by ${carrierName}!`
                  : 'Dangerous attack from your squad!'
              : ar
                ? carrierName
                  ? `هجمة مرتدة من ${carrierName}!`
                  : `هجمة مرتدة من ${oppLabel}!`
                : carrierName
                  ? `Counter-attack led by ${carrierName}!`
                  : `Counter-attack by ${oppLabel}!`,
            subtitle:
              step === passPlan.length - 1
                ? ar
                  ? 'انفراد بالمرمى وتسديدة صاروخية...'
                  : 'Through on goal — winding up the strike...'
                : ar
                  ? 'تمريرات سريعة وتقدم بخطة 4-3-3...'
                  : 'Crisp 4-3-3 passing & team movement...',
          });

          const targetPt = resolveSpotCoords(spots[idx], phase);
          await moveBall(targetPt, 350, { offsetSide: side });
        }

        // Shot into top/bottom corner + defending GK dive!
        if (isUserAttack) setUserShots((s) => s + 1);
        else setOppShots((s) => s + 1);

        const scorer = teamPlayers[9] ?? null;
        const scorerName = getShortName(scorer, ar);
        const shootTopCorner = gIdx % 2 === 0;
        const goalTarget = isUserAttack
          ? shootTopCorner
            ? RIGHT_GOAL_TOP
            : RIGHT_GOAL_BOT
          : shootTopCorner
            ? LEFT_GOAL_TOP
            : LEFT_GOAL_BOT;

        const defendingGk = isUserAttack ? oppGkDiveY : userGkDiveY;
        Animated.timing(defendingGk, {
          toValue: shootTopCorner ? 18 : -18,
          duration: 300,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }).start();

        setActiveEvent({
          minute: Math.min(89, (gIdx + 1) * 26),
          title: isUserAttack
            ? ar
              ? scorerName
                ? `جوووول! ${scorerName} يسجل لفريقك!`
                : 'جوووول! هدف رائع لفريقك!'
              : scorerName
                ? `GOAL! ${scorerName} scores for you!`
                : 'GOAL! Brilliant finish!'
            : ar
              ? scorerName
                ? `هدف من ${scorerName} لصالح ${oppLabel}!`
                : `هدف لصالح ${oppLabel}!`
              : scorerName
                ? `Goal by ${scorerName} for ${oppLabel}!`
                : `Goal for ${oppLabel}!`,
          subtitle: ar ? 'تسديدة متقنة تسكن الشباك!' : 'Clinical finish into the net!',
          isGoal: true,
          scorerSide: side,
        });

        await moveBall(goalTarget, 320, { isShot: true });
        triggerGoalCelebration(side, scorer);
        await wait(980);
        setGoalCelebration(null);
      }

      if (cancelled) return;
      const finalSim = simRef.current;
      clearInterval(clockInterval);
      setMinute(90);
      setUserScore(finalSim.userScore);
      setOppScore(finalSim.opponentScore);
      setActiveCarrier(null);
      setActiveEvent(null);
      setFullTime(true);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      await wait(1200);
      if (!cancelled) {
        onFinishedRef.current();
      }
    };

    void runMatch();

    return () => {
      cancelled = true;
      sequenceStartedRef.current = false;
      clearInterval(clockInterval);
      for (const t of timeouts) clearTimeout(t);
    };
  }, [
    attackPhase,
    ballScale,
    ballX,
    ballY,
    goalCardScale,
    goalPulse,
    oppGkDiveY,
    pitchReady,
    scorePop,
    userGkDiveY,
  ]);

  const clockLabel = `${String(minute).padStart(2, '0')}'`;
  const progressPct = `${Math.min(100, Math.round((minute / 90) * 100))}%` as `${number}%`;
  const celebrationPhoto = goalCelebration?.scorer
    ? getAuctionSlotCutoutUrl(goalCelebration.scorer) ?? goalCelebration.scorer.photo
    : null;

  return (
    <View style={styles.root}>
      <AuctionTopBar
        title={isAr ? 'المباراة' : 'Match'}
        budget={budget}
        topInset={topInset}
        isDark={isDark}
        boldFont={boldFont}
        onBack={onBack}
      />

      <LinearGradient
        colors={['#12062B', '#1F0C47', '#12062B']}
        style={[styles.stageContainer, { paddingBottom: Math.max(bottomInset, 16) }]}
      >
        {/* Top Broadcast Scoreboard (Left = You, Right = Opponent — matches pitch sides!) */}
        <View style={styles.scoreboardSection}>
          <LinearGradient
            colors={['#3A1480', '#5E24D6', '#3A1480']}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={styles.scoreboardBar}
          >
            {/* Left Side: User (Gold ring — attacks right) */}
            <View style={styles.sidePlayer}>
              <View style={styles.userAvatarCircle}>
                {userAvatar ? (
                  <Image source={{ uri: userAvatar }} style={styles.avatarImg} contentFit="cover" />
                ) : (
                  <Image source={USER_PURPLE} style={styles.avatarIcon} contentFit="contain" />
                )}
              </View>
              <View style={styles.sideTextCol}>
                <Text numberOfLines={1} style={[styles.sideName, { fontFamily: boldFont }]}>
                  {isAr ? 'أنت' : 'You'}
                </Text>
                <Text style={[styles.sideTagGold, { fontFamily: mediumFont }]}>4-3-3</Text>
              </View>
            </View>

            {/* Center Score + Minute */}
            <View style={styles.scoreCenter}>
              <Animated.View style={[styles.scorePill, { transform: [{ scale: scorePop }] }]}>
                <Text style={[styles.scoreDigits, { fontFamily: boldFont }]}>
                  {`${userScore} - ${oppScore}`}
                </Text>
              </Animated.View>
              <View style={styles.clockMiniRow}>
                <Image source={TIMER_ICON} style={styles.clockMiniIcon} contentFit="contain" />
                <Text style={[styles.clockMiniText, { fontFamily: boldFont }]}>{clockLabel}</Text>
              </View>
            </View>

            {/* Right Side: Opponent (Cyan ring — attacks left) */}
            <View style={[styles.sidePlayer, styles.sidePlayerRight]}>
              <View style={[styles.sideTextCol, styles.sideTextColRight]}>
                <Text numberOfLines={1} style={[styles.sideName, { fontFamily: boldFont }]}>
                  {opponentName}
                </Text>
                <Text style={[styles.sideTagCyan, { fontFamily: mediumFont }]}>4-3-3</Text>
              </View>
              <View style={styles.oppAvatarCircle}>
                <Image source={USER_PURPLE} style={styles.avatarIcon} contentFit="contain" />
              </View>
            </View>
          </LinearGradient>

          {/* 90-Minute Match Timeline Bar */}
          <View style={styles.timelineTrack}>
            <LinearGradient
              colors={['#F5B301', '#A855F7']}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={[styles.timelineFill, { width: progressPct }]}
            />
          </View>
        </View>

        {/* Horizontal 11v11 Stadium Pitch */}
        <View style={styles.pitchOuterFrame}>
          {/* Top LED Perimeter Board */}
          <View style={styles.ledBoard}>
            <Text style={[styles.ledText, { fontFamily: boldFont }]}>
              90PLUS  •  AI AUCTION  •  11 vs 11 LIVE
            </Text>
          </View>

          <View style={styles.pitchBox} onLayout={handlePitchLayout}>
            {pitchReady ? (
              <HorizontalPitchSvg width={pitchSize.width} height={pitchSize.height} />
            ) : null}

            {/* User 11 Players (4-3-3 Left -> Right) */}
            {pitchReady &&
              USER_433_SPOTS.map((spot, idx) => (
                <PitchPlayerNode
                  key={`u-${idx}`}
                  player={userEleven[idx] ?? null}
                  side="user"
                  spot={spot}
                  isGk={idx === 0}
                  isActive={activeCarrier?.side === 'user' && activeCarrier.idx === idx}
                  pitchWidth={pitchSize.width}
                  pitchHeight={pitchSize.height}
                  attackPhase={attackPhase}
                  idleSway={idleSway}
                  gkDiveY={userGkDiveY}
                  isAr={isAr}
                  boldFont={boldFont}
                />
              ))}

            {/* Opponent 11 Players (4-3-3 Right -> Left) */}
            {pitchReady &&
              OPP_433_SPOTS.map((spot, idx) => (
                <PitchPlayerNode
                  key={`o-${idx}`}
                  player={oppEleven[idx] ?? null}
                  side="opponent"
                  spot={spot}
                  isGk={idx === 0}
                  isActive={activeCarrier?.side === 'opponent' && activeCarrier.idx === idx}
                  pitchWidth={pitchSize.width}
                  pitchHeight={pitchSize.height}
                  attackPhase={attackPhase}
                  idleSway={idleSway}
                  gkDiveY={oppGkDiveY}
                  isAr={isAr}
                  boldFont={boldFont}
                />
              ))}

            {/* Goal Net Ripple */}
            {goalCelebration && pitchReady ? (
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.goalRipple,
                  {
                    left:
                      (goalCelebration.side === 'user' ? 0.96 : 0.04) * pitchSize.width - 36,
                    top: pitchSize.height * 0.5 - 36,
                    opacity: goalPulse.interpolate({ inputRange: [0, 1], outputRange: [0.95, 0] }),
                    transform: [
                      {
                        scale: goalPulse.interpolate({ inputRange: [0, 1], outputRange: [0.4, 2.0] }),
                      },
                    ],
                  },
                ]}
              />
            ) : null}

            {/* Animated Football */}
            {pitchReady && !fullTime ? (
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.ballWrap,
                  {
                    transform: [
                      { translateX: Animated.subtract(ballX, 9) },
                      { translateY: Animated.subtract(ballY, 9) },
                      { scale: ballScale },
                    ],
                  },
                ]}
              >
                <View style={styles.ballCircle}>
                  <Ionicons name="football" size={15} color="#1E103B" />
                </View>
              </Animated.View>
            ) : null}

            {/* GOAL Scorer Broadcast Spotlight */}
            {goalCelebration && !fullTime ? (
              <View pointerEvents="none" style={styles.goalOverlay}>
                <Animated.View style={{ transform: [{ scale: goalCardScale }] }}>
                  <LinearGradient
                    colors={
                      goalCelebration.side === 'user'
                        ? ['#F5B301', '#6A2BD9']
                        : ['#0284C7', '#3B1485']
                    }
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={styles.goalSpotlightCard}
                  >
                    {celebrationPhoto ? (
                      <View style={styles.goalScorerAvatar}>
                        <Image
                          source={{ uri: celebrationPhoto }}
                          style={styles.goalScorerImg}
                          contentFit="contain"
                          contentPosition="bottom"
                          cachePolicy="memory-disk"
                        />
                      </View>
                    ) : null}
                    <View style={styles.goalTextCol}>
                      <Text style={[styles.goalHeadline, { fontFamily: boldFont }]}>
                        {isAr ? 'جوووول! ⚽' : 'GOAL! ⚽'}
                      </Text>
                      <Text numberOfLines={1} style={[styles.goalScorerName, { fontFamily: boldFont }]}>
                        {goalCelebration.scorer
                          ? isAr
                            ? goalCelebration.scorer.nameAr
                            : goalCelebration.scorer.name
                          : goalCelebration.side === 'user'
                            ? isAr
                              ? 'فريقك'
                              : 'Your Squad'
                            : opponentName}
                      </Text>
                    </View>
                  </LinearGradient>
                </Animated.View>
              </View>
            ) : null}
          </View>

          {/* Bottom Legend Bar (Gold = You, Cyan = Opponent) */}
          <View style={styles.legendRow}>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: '#F5C842' }]} />
              <Text style={[styles.legendText, { fontFamily: mediumFont }]}>
                {isAr ? 'فريقك (يهاجم يميناً →)' : 'You (Attacking →)'}
              </Text>
            </View>
            <View style={styles.legendItem}>
              <Text style={[styles.legendText, { fontFamily: mediumFont }]}>
                {isAr ? `(← يهاجم يساراً) ${opponentName}` : `(← Attacking) ${opponentName}`}
              </Text>
              <View style={[styles.legendDot, { backgroundColor: '#38BDF8' }]} />
            </View>
          </View>
        </View>

        {/* Live Match Mini Stats (Possession + Shots) */}
        <View style={styles.statsCard}>
          <View style={styles.statsHeaderRow}>
            <Text style={[styles.statValGold, { fontFamily: boldFont }]}>{`${userPossession}%`}</Text>
            <Text style={[styles.statLabel, { fontFamily: mediumFont }]}>
              {isAr ? 'الاستحواذ' : 'Possession'}
            </Text>
            <Text style={[styles.statValCyan, { fontFamily: boldFont }]}>{`${100 - userPossession}%`}</Text>
          </View>
          <View style={styles.momentumTrack}>
            <View style={[styles.momentumUser, { width: `${userPossession}%` }]} />
            <View style={[styles.momentumOpp, { width: `${100 - userPossession}%` }]} />
          </View>
          <View style={styles.shotsRow}>
            <Text style={[styles.statValGold, { fontFamily: boldFont }]}>{userShots}</Text>
            <Text style={[styles.statLabel, { fontFamily: mediumFont }]}>
              {isAr ? 'التسديدات على المرمى' : 'Shots on Target'}
            </Text>
            <Text style={[styles.statValCyan, { fontFamily: boldFont }]}>{oppShots}</Text>
          </View>
        </View>

        {/* Bottom Live Commentary Banner */}
        {activeEvent && !fullTime ? (
          <LinearGradient
            colors={activeEvent.isGoal ? ['#F5B301', '#6A2BD9'] : ['#2D1268', '#5B21CE']}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={styles.eventBanner}
          >
            <View style={styles.eventTextCol}>
              <Text numberOfLines={1} style={[styles.eventTitle, { fontFamily: boldFont }]}>
                {activeEvent.title}
              </Text>
              <Text numberOfLines={1} style={[styles.eventSub, { fontFamily: mediumFont }]}>
                {activeEvent.subtitle}
              </Text>
            </View>
            <Image source={CLEATS_ICON} style={styles.cleatsIcon} contentFit="contain" />
          </LinearGradient>
        ) : (
          <View style={styles.eventPlaceholder} />
        )}

        {/* Full Time Modal */}
        {fullTime ? (
          <View style={styles.whistleOverlay}>
            <LinearGradient colors={['#6A2BD9', '#3A147A']} style={styles.whistleCard}>
              <Image source={WHISTLE_ICON} style={styles.whistleIcon} contentFit="contain" />
              <Text style={[styles.whistleTitle, { fontFamily: boldFont }]}>
                {isAr ? 'صافرة الانتهاء' : 'Full Time'}
              </Text>
              <Text style={[styles.whistleScore, { fontFamily: boldFont }]}>
                {`${userScore} - ${oppScore}`}
              </Text>
            </LinearGradient>
          </View>
        ) : null}
      </LinearGradient>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#12062B',
  },
  stageContainer: {
    flex: 1,
    paddingHorizontal: 14,
    paddingTop: 12,
    justifyContent: 'space-between',
    gap: 10,
  },
  scoreboardSection: {
    gap: 8,
  },
  scoreboardBar: {
    height: 58,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    flexDirection: 'row',
    direction: 'ltr',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
  },
  sidePlayer: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sidePlayerRight: {
    justifyContent: 'flex-end',
  },
  sideTextCol: {
    flexShrink: 1,
    alignItems: 'flex-start',
  },
  sideTextColRight: {
    alignItems: 'flex-end',
  },
  sideName: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  sideTagGold: {
    color: '#F5C842',
    fontSize: 10,
  },
  sideTagCyan: {
    color: '#7DD3FC',
    fontSize: 10,
  },
  userAvatarCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 2,
    borderColor: '#F5C842',
    backgroundColor: '#2E1065',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  oppAvatarCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 2,
    borderColor: '#38BDF8',
    backgroundColor: '#1E293B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImg: {
    width: '100%',
    height: '100%',
  },
  avatarIcon: {
    width: 20,
    height: 20,
  },
  scoreCenter: {
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 6,
  },
  scorePill: {
    backgroundColor: 'rgba(15, 5, 36, 0.72)',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 3,
  },
  scoreDigits: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
  },
  clockMiniRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  clockMiniIcon: {
    width: 11,
    height: 11,
  },
  clockMiniText: {
    color: '#F5C842',
    fontSize: 11,
    fontWeight: '700',
  },
  timelineTrack: {
    height: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.14)',
    overflow: 'hidden',
  },
  timelineFill: {
    height: '100%',
    borderRadius: 999,
  },
  pitchOuterFrame: {
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: 'rgba(168, 85, 247, 0.45)',
    backgroundColor: '#14532D',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.45,
    shadowRadius: 12,
    elevation: 6,
  },
  ledBoard: {
    backgroundColor: '#2B0D66',
    paddingVertical: 4,
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(245, 200, 66, 0.45)',
  },
  ledText: {
    color: '#F5C842',
    fontSize: 10,
    letterSpacing: 1.4,
    fontWeight: '800',
  },
  pitchBox: {
    width: '100%',
    height: 292,
    position: 'relative',
    overflow: 'hidden',
    direction: 'ltr',
  },
  legendRow: {
    backgroundColor: '#1B0940',
    paddingHorizontal: 12,
    paddingVertical: 6,
    flexDirection: 'row',
    direction: 'ltr',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  legendText: {
    color: 'rgba(255,255,255,0.82)',
    fontSize: 10,
  },
  nodeWrap: {
    position: 'absolute',
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activeHalo: {
    position: 'absolute',
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 2,
    borderColor: '#F5B301',
    backgroundColor: 'rgba(245, 179, 1, 0.28)',
  },
  nodeAvatarRing: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.45,
    shadowRadius: 3,
    elevation: 4,
  },
  nodeRingUser: {
    borderColor: '#F5C842',
    backgroundColor: '#2E1065',
  },
  nodeRingOpp: {
    borderColor: '#38BDF8',
    backgroundColor: '#0F172A',
  },
  nodeRingGk: {
    borderColor: '#34D399',
  },
  nodeRingActive: {
    borderColor: '#FFFFFF',
    borderWidth: 2.2,
  },
  nodeAvatarImg: {
    width: '100%',
    height: '100%',
  },
  nodeNumText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
  },
  activeNamePill: {
    position: 'absolute',
    bottom: -14,
    backgroundColor: '#F5B301',
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 1,
    minWidth: 40,
    maxWidth: 64,
    alignItems: 'center',
  },
  activeNameText: {
    color: '#1E0E45',
    fontSize: 8,
    fontWeight: '800',
  },
  ballWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    zIndex: 16,
  },
  ballCircle: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#F5B301',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.75,
    shadowRadius: 4,
    elevation: 7,
  },
  goalRipple: {
    position: 'absolute',
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 3.5,
    borderColor: '#F5B301',
    backgroundColor: 'rgba(245, 179, 1, 0.32)',
    zIndex: 15,
  },
  goalOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 18,
  },
  goalSpotlightCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 20,
    paddingVertical: 8,
    paddingHorizontal: 16,
    gap: 10,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.7)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.5,
    shadowRadius: 12,
    elevation: 10,
  },
  goalScorerAvatar: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    overflow: 'hidden',
  },
  goalScorerImg: {
    width: '100%',
    height: '100%',
  },
  goalTextCol: {
    alignItems: 'flex-end',
  },
  goalHeadline: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '900',
  },
  goalScorerName: {
    color: 'rgba(255,255,255,0.94)',
    fontSize: 14,
    fontWeight: '700',
  },
  statsCard: {
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 6,
  },
  statsHeaderRow: {
    flexDirection: 'row',
    direction: 'ltr',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  shotsRow: {
    flexDirection: 'row',
    direction: 'ltr',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  statValGold: {
    color: '#F5C842',
    fontSize: 13,
    fontWeight: '800',
  },
  statValCyan: {
    color: '#38BDF8',
    fontSize: 13,
    fontWeight: '800',
  },
  statLabel: {
    color: 'rgba(255,255,255,0.78)',
    fontSize: 11,
  },
  momentumTrack: {
    height: 6,
    borderRadius: 999,
    flexDirection: 'row',
    direction: 'ltr',
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  momentumUser: {
    height: '100%',
    backgroundColor: '#F5B301',
  },
  momentumOpp: {
    height: '100%',
    backgroundColor: '#38BDF8',
  },
  eventBanner: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    paddingHorizontal: 16,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  eventPlaceholder: {
    height: 58,
  },
  eventTextCol: {
    flex: 1,
    alignItems: 'flex-end',
    gap: 2,
  },
  eventTitle: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'right',
  },
  eventSub: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 11,
    textAlign: 'right',
  },
  cleatsIcon: {
    width: 28,
    height: 28,
  },
  whistleOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(12, 4, 30, 0.65)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    zIndex: 25,
  },
  whistleCard: {
    width: '100%',
    borderRadius: 24,
    paddingVertical: 36,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.28)',
  },
  whistleIcon: {
    width: 60,
    height: 60,
  },
  whistleTitle: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '800',
  },
  whistleScore: {
    color: '#F5C842',
    fontSize: 28,
    fontWeight: '900',
  },
});
