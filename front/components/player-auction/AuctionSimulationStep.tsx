import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';

import type { AuctionSimulationResult, SimEvent } from './auctionTypes';
import { AuctionTopBar } from './AuctionTopBar';

const PITCH_BG = require('../../assets/images/auction/pitch-stadium-bg.png');
const USER_PURPLE = require('../../assets/images/auction/user-purple.svg');
const TIMER_ICON = require('../../assets/images/auction/timer.svg');
const CLEATS_ICON = require('../../assets/images/auction/cleats.svg');
const WHISTLE_ICON = require('../../assets/images/auction/whistle.svg');

interface AuctionSimulationStepProps {
  simulation: AuctionSimulationResult;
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

interface PitchPoint {
  /** Normalized 0..1 across pitch container width */
  x: number;
  /** Normalized 0..1 across pitch container height */
  y: number;
}

/**
 * 12 player markers calibrated directly to the green pitch geometry of `pitch-stadium-bg.png`
 * matching Figma `2802:7116` (100% inside the grass, cleanly spaced, never in the stands):
 * - Top goal net:    y = 0.495
 * - Center circle:   y = 0.615
 * - Bottom goal net: y = 0.815
 */
const USER_PLAYERS: PitchPoint[] = [
  { x: 0.15, y: 0.72 }, // 0: LB
  { x: 0.30, y: 0.68 }, // 1: CB
  { x: 0.18, y: 0.64 }, // 2: LM
  { x: 0.30, y: 0.60 }, // 3: CM
  { x: 0.22, y: 0.56 }, // 4: LW
  { x: 0.49, y: 0.56 }, // 5: ST
];

const OPP_PLAYERS: PitchPoint[] = [
  { x: 0.77, y: 0.56 }, // 0: RW
  { x: 0.63, y: 0.60 }, // 1: RM
  { x: 0.79, y: 0.64 }, // 2: RB
  { x: 0.49, y: 0.67 }, // 3: CDM
  { x: 0.63, y: 0.68 }, // 4: CB
  { x: 0.82, y: 0.72 }, // 5: RWB
];

const CENTER_SPOT: PitchPoint = { x: 0.50, y: 0.615 };
const TOP_GOAL: PitchPoint = { x: 0.50, y: 0.495 };
const BOTTOM_GOAL: PitchPoint = { x: 0.50, y: 0.815 };

export function AuctionSimulationStep({
  simulation,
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
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const stageReady = stageSize.width > 0 && stageSize.height > 0;
  const [minute, setMinute] = useState(0);
  const [userScore, setUserScore] = useState(0);
  const [oppScore, setOppScore] = useState(0);
  const [activeEvent, setActiveEvent] = useState<SimEvent | null>(null);
  const [goalFlashSide, setGoalFlashSide] = useState<'user' | 'opponent' | null>(null);
  const [fullTime, setFullTime] = useState(false);

  const ballX = useRef(new Animated.Value(0.5 * 390)).current;
  const ballY = useRef(new Animated.Value(0.55 * 680)).current;
  const ballScale = useRef(new Animated.Value(1)).current;
  const playerShift = useRef(new Animated.Value(0)).current;
  const scorePop = useRef(new Animated.Value(1)).current;
  const goalPulse = useRef(new Animated.Value(0)).current;

  const sequenceStartedRef = useRef(false);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;

  const handleStageLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setStageSize({ width, height });
    }
  };

  // Subtle organic movement of players shifting with possession
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(playerShift, {
          toValue: 1,
          duration: 950,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(playerShift, {
          toValue: -1,
          duration: 950,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [playerShift]);

  // Build ordered goal scripts based on the deterministic simulation result
  const goalSequence = useMemo<Array<'user' | 'opponent'>>(() => {
    const list: Array<'user' | 'opponent'> = [];
    const total = simulation.userScore + simulation.opponentScore;
    let uLeft = simulation.userScore;
    let oLeft = simulation.opponentScore;
    for (let i = 0; i < total; i += 1) {
      // Interleave goals so the match feels dramatic and ends with the decisive or equalizing goal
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

  // Choreographed passing + shooting + goal celebration engine
  useEffect(() => {
    if (!stageReady || sequenceStartedRef.current) return;
    sequenceStartedRef.current = true;

    let cancelled = false;
    const timeouts: ReturnType<typeof setTimeout>[] = [];

    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        timeouts.push(t);
      });

    const moveBall = (pt: PitchPoint, duration: number, isShot = false) =>
      new Promise<void>((resolve) => {
        if (cancelled) {
          resolve();
          return;
        }
        const px = pt.x * stageSize.width;
        const py = pt.y * stageSize.height;
        Animated.parallel([
          Animated.timing(ballX, {
            toValue: px,
            duration,
            easing: isShot ? Easing.out(Easing.cubic) : Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(ballY, {
            toValue: py,
            duration,
            easing: isShot ? Easing.out(Easing.cubic) : Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.sequence([
            Animated.timing(ballScale, {
              toValue: isShot ? 1.38 : 1.15,
              duration: duration * 0.45,
              useNativeDriver: true,
            }),
            Animated.timing(ballScale, {
              toValue: 1,
              duration: duration * 0.55,
              useNativeDriver: true,
            }),
          ]),
        ]).start(() => resolve());
      });

    const triggerGoalCelebration = (side: 'user' | 'opponent') => {
      if (cancelled) return;
      setGoalFlashSide(side);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

      if (side === 'user') {
        setUserScore((s) => Math.min(simulation.userScore, s + 1));
      } else {
        setOppScore((s) => Math.min(simulation.opponentScore, s + 1));
      }

      Animated.sequence([
        Animated.timing(scorePop, { toValue: 1.24, duration: 140, useNativeDriver: true }),
        Animated.spring(scorePop, { toValue: 1, friction: 4, useNativeDriver: true }),
      ]).start();

      goalPulse.setValue(0);
      Animated.timing(goalPulse, {
        toValue: 1,
        duration: 650,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }).start();
    };

    // Clock ticker synchronized to ~6.5s total play time
    const clockInterval = setInterval(() => {
      setMinute((prev) => {
        if (prev >= 90) {
          clearInterval(clockInterval);
          return 90;
        }
        return Math.min(90, prev + 2);
      });
    }, 140);

    const runMatch = async () => {
      // Kickoff from center spot
      ballX.setValue(CENTER_SPOT.x * stageSize.width);
      ballY.setValue(CENTER_SPOT.y * stageSize.height);
      await wait(300);

      for (let gIdx = 0; gIdx < goalSequence.length; gIdx += 1) {
        if (cancelled) return;
        const side = goalSequence[gIdx];
        const isUserAttack = side === 'user';

        // Reset ball at midfield before each build-up
        await moveBall(CENTER_SPOT, 220);

        setActiveEvent({
          minute: Math.min(88, (gIdx + 1) * 24),
          title: isUserAttack
            ? isAr
              ? 'هجمة خطيرة من فريقك!'
              : 'Dangerous attack from your squad!'
            : isAr
              ? `هجمة مرتدة من ${opponentName}!`
              : `Counter-attack by ${opponentName}!`,
          subtitle: isAr ? 'تمريرات سريعة نحو المرمى...' : 'Quick passes toward goal...',
        });

        // Realistic 4-pass chain between teammates on the green pitch
        const passChain: PitchPoint[] = isUserAttack
          ? [
              USER_PLAYERS[1],
              USER_PLAYERS[3],
              gIdx % 2 === 0 ? USER_PLAYERS[4] : USER_PLAYERS[2],
              USER_PLAYERS[5],
            ]
          : [
              OPP_PLAYERS[0],
              OPP_PLAYERS[1],
              gIdx % 2 === 0 ? OPP_PLAYERS[4] : OPP_PLAYERS[2],
              OPP_PLAYERS[3],
            ];

        for (const target of passChain) {
          if (cancelled) return;
          await moveBall(target, 290);
        }

        // Strike into the net!
        setActiveEvent({
          minute: Math.min(89, (gIdx + 1) * 26),
          title: isUserAttack
            ? isAr
              ? 'جوووول! هدف رائع لفريقك!'
              : 'GOAL! Brilliant finish by your squad!'
            : isAr
              ? `هدف لصالح ${opponentName}!`
              : `Goal for ${opponentName}!`,
          subtitle: isAr ? 'تسديدة متقنة تسكن الشباك!' : 'Clinical strike into the net!',
          isGoal: true,
          scorerSide: side,
        });

        await moveBall(isUserAttack ? TOP_GOAL : BOTTOM_GOAL, 340, true);
        triggerGoalCelebration(side);
        await wait(700);
        setGoalFlashSide(null);
      }

      if (cancelled) return;
      clearInterval(clockInterval);
      setMinute(90);
      setUserScore(simulation.userScore);
      setOppScore(simulation.opponentScore);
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
      clearInterval(clockInterval);
      for (const t of timeouts) clearTimeout(t);
    };
  }, [
    ballScale,
    ballX,
    ballY,
    goalPulse,
    goalSequence,
    isAr,
    opponentName,
    scorePop,
    simulation.opponentScore,
    simulation.userScore,
    stageReady,
    stageSize.height,
    stageSize.width,
  ]);

  const clockLabel = `${String(minute).padStart(2, '0')}:${minute >= 90 ? '00' : String((minute * 7) % 60).padStart(2, '0')}`;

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

      <View style={styles.pitchStage} onLayout={handleStageLayout}>
        <Image source={PITCH_BG} style={styles.pitchBg} contentFit="cover" />

        {/* Scoreboard Bar (Figma 2819:9058) */}
        <View style={styles.scoreboardWrap}>
          <LinearGradient
            colors={['#4B1FA3', '#6A2BD9', '#4B1FA3']}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={styles.scoreboardBar}
          >
            <View style={styles.sidePlayer}>
              <View style={styles.oppAvatarCircle}>
                <Image source={USER_PURPLE} style={styles.oppAvatarIcon} contentFit="contain" />
              </View>
              <Text numberOfLines={1} style={[styles.sideName, { fontFamily: boldFont }]}>
                {opponentName}
              </Text>
            </View>

            <Animated.View style={[styles.scoreCenterPill, { transform: [{ scale: scorePop }] }]}>
              <Text style={[styles.scoreDigits, { fontFamily: boldFont }]}>
                {`${oppScore} - ${userScore}`}
              </Text>
            </Animated.View>

            <View style={[styles.sidePlayer, styles.sidePlayerRight]}>
              <Text numberOfLines={1} style={[styles.sideName, { fontFamily: boldFont }]}>
                {isAr ? 'أنت' : 'You'}
              </Text>
              <View style={styles.userAvatarCircle}>
                {userAvatar ? (
                  <Image source={{ uri: userAvatar }} style={styles.userAvatarImg} contentFit="cover" />
                ) : (
                  <Image source={USER_PURPLE} style={styles.oppAvatarIcon} contentFit="contain" />
                )}
              </View>
            </View>
          </LinearGradient>

          <View style={styles.clockPill}>
            <Image source={TIMER_ICON} style={styles.clockIcon} contentFit="contain" />
            <Text style={[styles.clockText, { fontFamily: boldFont }]}>{clockLabel}</Text>
          </View>
        </View>

        {/* User Team Players (Dark Purple — exact Figma oval discs inside grass) */}
        {stageReady && USER_PLAYERS.map((pt, idx) => {
          const tx = playerShift.interpolate({
            inputRange: [-1, 1],
            outputRange: [idx % 2 === 0 ? -4 : 4, idx % 2 === 0 ? 4 : -4],
          });
          const ty = playerShift.interpolate({
            inputRange: [-1, 1],
            outputRange: [-3, 3],
          });
          return (
            <Animated.View
              key={`u-${idx}`}
              style={[
                styles.pitchDot,
                styles.userDot,
                {
                  left: pt.x * stageSize.width - 11,
                  top: pt.y * stageSize.height - 6,
                  transform: [{ translateX: tx }, { translateY: ty }],
                },
              ]}
            />
          );
        })}

        {/* Opponent Team Players (Lavender — exact Figma oval discs inside grass) */}
        {stageReady && OPP_PLAYERS.map((pt, idx) => {
          const tx = playerShift.interpolate({
            inputRange: [-1, 1],
            outputRange: [idx % 2 === 0 ? 4 : -4, idx % 2 === 0 ? -4 : 4],
          });
          const ty = playerShift.interpolate({
            inputRange: [-1, 1],
            outputRange: [3, -3],
          });
          return (
            <Animated.View
              key={`o-${idx}`}
              style={[
                styles.pitchDot,
                styles.oppDot,
                {
                  left: pt.x * stageSize.width - 11,
                  top: pt.y * stageSize.height - 6,
                  transform: [{ translateX: tx }, { translateY: ty }],
                },
              ]}
            />
          );
        })}

        {/* Goal Net Celebration Ripple */}
        {goalFlashSide ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.goalRipple,
              {
                left: stageSize.width * 0.5 - 42,
                top: (goalFlashSide === 'user' ? TOP_GOAL.y : BOTTOM_GOAL.y) * stageSize.height - 42,
                opacity: goalPulse.interpolate({ inputRange: [0, 1], outputRange: [0.95, 0] }),
                transform: [
                  {
                    scale: goalPulse.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1.8] }),
                  },
                ],
              },
            ]}
          />
        ) : null}

        {/* Live Animated Football Passing Between Players & Into Goal */}
        {stageReady && !fullTime ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.ballContainer,
              {
                transform: [
                  { translateX: Animated.subtract(ballX, 13) },
                  { translateY: Animated.subtract(ballY, 13) },
                  { scale: ballScale },
                ],
              },
            ]}
          >
            <View style={styles.ballCircle}>
              <Ionicons name="football" size={22} color="#1E103B" />
            </View>
          </Animated.View>
        ) : null}

        {/* Final Whistle Modal Card (Figma 2803:7434) */}
        {fullTime ? (
          <View style={styles.whistleOverlay}>
            <LinearGradient
              colors={['#6A2BD9', '#4D1F9D']}
              style={styles.whistleCard}
            >
              <Image source={WHISTLE_ICON} style={styles.whistleIcon} contentFit="contain" />
              <Text style={[styles.whistleTitle, { fontFamily: boldFont }]}>
                {isAr ? 'صافرة الانتهاء' : 'Full Time'}
              </Text>
            </LinearGradient>
          </View>
        ) : null}

        {/* Live Match Event Banner (Figma 2802:7116) */}
        {activeEvent && !fullTime ? (
          <View style={[styles.eventWrap, { bottom: Math.max(bottomInset, 22) }]}>
            <LinearGradient
              colors={activeEvent.isGoal ? ['#F5B301', '#6A2BD9'] : ['#3A147D', '#6A2BD9']}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={styles.eventBanner}
            >
              <View style={styles.eventTextCol}>
                <Text style={[styles.eventTitle, { fontFamily: boldFont }]}>
                  {activeEvent.title}
                </Text>
                <Text style={[styles.eventSub, { fontFamily: mediumFont }]}>
                  {activeEvent.subtitle}
                </Text>
              </View>
              <Image source={CLEATS_ICON} style={styles.cleatsIcon} contentFit="contain" />
            </LinearGradient>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#F7F5FC',
  },
  pitchStage: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
  },
  pitchBg: {
    ...StyleSheet.absoluteFillObject,
  },
  scoreboardWrap: {
    marginTop: 22,
    paddingHorizontal: 18,
    alignItems: 'center',
    gap: 12,
    zIndex: 5,
  },
  scoreboardBar: {
    width: '100%',
    height: 54,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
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
  oppAvatarCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#E9D5FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  oppAvatarIcon: {
    width: 24,
    height: 24,
  },
  userAvatarCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#E9D5FF',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  userAvatarImg: {
    width: 48,
    height: 48,
  },
  sideName: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
    flexShrink: 1,
  },
  scoreCenterPill: {
    backgroundColor: 'rgba(36,16,78,0.55)',
    borderRadius: 14,
    paddingHorizontal: 18,
    paddingVertical: 6,
  },
  scoreDigits: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '700',
  },
  clockPill: {
    backgroundColor: '#4B1FA3',
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  clockIcon: {
    width: 16,
    height: 16,
  },
  clockText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  pitchDot: {
    position: 'absolute',
    width: 22,
    height: 14,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    shadowColor: '#24104E',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.45,
    shadowRadius: 3,
    elevation: 3,
  },
  userDot: {
    backgroundColor: '#6A2BD9',
  },
  oppDot: {
    backgroundColor: '#C084FC',
  },
  ballContainer: {
    position: 'absolute',
    top: 0,
    left: 0,
    zIndex: 7,
  },
  ballCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.45,
    shadowRadius: 4,
    elevation: 6,
  },
  goalRipple: {
    position: 'absolute',
    width: 84,
    height: 84,
    borderRadius: 42,
    borderWidth: 4,
    borderColor: '#F5B301',
    backgroundColor: 'rgba(245, 179, 1, 0.28)',
    zIndex: 6,
  },
  whistleOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    zIndex: 10,
  },
  whistleCard: {
    width: '100%',
    borderRadius: 26,
    paddingVertical: 44,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
    shadowColor: '#24104E',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.4,
    shadowRadius: 16,
    elevation: 8,
  },
  whistleIcon: {
    width: 68,
    height: 68,
  },
  whistleTitle: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '700',
  },
  eventWrap: {
    position: 'absolute',
    left: 20,
    right: 20,
    zIndex: 8,
  },
  eventBanner: {
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.45)',
    paddingHorizontal: 22,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 14,
  },
  eventTextCol: {
    flex: 1,
    alignItems: 'flex-end',
    gap: 2,
  },
  eventTitle: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'right',
  },
  eventSub: {
    color: 'rgba(255,255,255,0.86)',
    fontSize: 13,
    textAlign: 'right',
  },
  cleatsIcon: {
    width: 34,
    height: 34,
  },
});
