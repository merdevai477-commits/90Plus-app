import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { StatusBar, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth, useUser } from '@clerk/clerk-expo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useResolvedAppScheme } from '../../hooks/useResolvedAppScheme';
import { useLanguageStore } from '../../src/i18n/store';
import { useAppFont, useScreenFont } from '../../utils/fontSetup';

import {
  recordAuctionCompleteApi,
  recordDailyAuctionPlay,
} from '../../services/playerAuction.service';
import { auctionSocket, type LiveMatchedPayload } from '../../services/auctionSocket';
import { computeSquadBreakdown, loadAuctionPlayerPool, simulateAuctionMatch } from './auctionEngine';
import {
  INITIAL_BUDGET,
  type AuctionMatchContext,
  type AuctionMode,
  type AuctionPlayer,
  type AuctionSimulationResult,
  type AuctionWonPlayer,
} from './auctionTypes';
import { resolveRivalDisplayName } from './auctionRivalPersonas';
import { AuctionMatchmakingStep } from './AuctionMatchmakingStep';
import { AuctionBiddingStep } from './AuctionBiddingStep';
import { AuctionSimulationStep } from './AuctionSimulationStep';
import { AuctionWinnerStep } from './AuctionWinnerStep';
import { AuctionAnalysisStep } from './AuctionAnalysisStep';
import { AuctionFormationStep } from './AuctionFormationStep';

type GamePhase =
  | 'matchmaking'
  | 'bidding'
  | 'simulation'
  | 'winner'
  | 'analysis'
  | 'formation';

interface PlayerAuctionGameFlowProps {
  match: AuctionMatchContext;
  initialMode?: AuctionMode;
  initialBudget?: number;
  durationMinutes?: number;
  roomCode?: string;
  skipMatchmaking?: boolean;
  initialOpponentName?: string;
}

export function PlayerAuctionGameFlow({
  match,
  initialMode = 'real',
  initialBudget = INITIAL_BUDGET,
  durationMinutes = 2,
  roomCode,
  skipMatchmaking = false,
  initialOpponentName,
}: PlayerAuctionGameFlowProps) {
  useScreenFont();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { getToken } = useAuth();
  const { user } = useUser();
  const language = useLanguageStore((s) => s.language);
  const isAr = language === 'ar';
  const { isDark } = useResolvedAppScheme();

  const boldFont = useAppFont(700);
  const semiBoldFont = useAppFont(600);
  const mediumFont = useAppFont(500);

  const [phase, setPhase] = useState<GamePhase>(skipMatchmaking && !roomCode ? 'bidding' : 'matchmaking');
  const [mode, setMode] = useState<AuctionMode>(initialMode);
  const [opponentName, setOpponentName] = useState(
    () => resolveRivalDisplayName(initialOpponentName, isAr, match.matchId).name,
  );
  const [liveSession, setLiveSession] = useState<LiveMatchedPayload | null>(null);
  const [pool, setPool] = useState<AuctionPlayer[]>([]);
  const [userSquad, setUserSquad] = useState<AuctionWonPlayer[]>([]);
  const [opponentSquad, setOpponentSquad] = useState<AuctionWonPlayer[]>([]);
  const [userBudget, setUserBudget] = useState(initialBudget);
  const [opponentBudget, setOpponentBudget] = useState(initialBudget);
  const [simulation, setSimulation] = useState<AuctionSimulationResult | null>(null);

  // Preload match player pool immediately while user is in matchmaking
  useEffect(() => {
    let active = true;
    loadAuctionPlayerPool(match.matchId, {
      homeTeamId: match.homeTeamId,
      awayTeamId: match.awayTeamId,
      homeName: match.homeName,
      awayName: match.awayName,
      lang: isAr ? 'ar' : 'en',
    }).then((loaded) => {
      if (active) setPool(loaded);
    });
    return () => {
      active = false;
    };
  }, [match.matchId, match.homeTeamId, match.awayTeamId, match.homeName, match.awayName, isAr]);

  // Private Room live sync: join room socket and wait for matched event
  useEffect(() => {
    if (!roomCode) return;
    let active = true;
    const myId = user?.id || `guest-${Date.now()}`;
    const myName = user?.fullName || user?.username || (isAr ? 'أنت' : 'You');
    const budgetMillions = Math.round(initialBudget / 1_000_000);

    const offMatched = auctionSocket.on<LiveMatchedPayload>('auction:matched', (payload) => {
      if (!active) return;
      setLiveSession(payload);
      setMode(payload.mode);
      setOpponentName(payload.opponent.name);
      if (Array.isArray(payload.pool) && payload.pool.length > 0) {
        setPool(payload.pool);
      }
      setPhase('bidding');
    });

    auctionSocket.joinRoom({
      roomCode,
      userId: myId,
      name: myName,
      avatar: user?.imageUrl ?? null,
      homeTeamId: match.homeTeamId,
      awayTeamId: match.awayTeamId,
      homeName: match.homeName,
      awayName: match.awayName,
      budgetMillions: budgetMillions === 100 || budgetMillions === 200 || budgetMillions === 300 ? budgetMillions : 100,
      durationMinutes,
      lang: isAr ? 'ar' : 'en',
    });

    return () => {
      active = false;
      offMatched();
    };
  }, [
    roomCode,
    user?.id,
    user?.fullName,
    user?.username,
    user?.imageUrl,
    initialBudget,
    durationMinutes,
    match.homeTeamId,
    match.awayTeamId,
    match.homeName,
    match.awayName,
    isAr,
  ]);

  // Disconnect auction socket when leaving flow
  useEffect(() => {
    return () => {
      auctionSocket.disconnect();
    };
  }, []);

  const goHome = useCallback(() => {
    auctionSocket.disconnect();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/player-auction' as never);
    }
  }, [router]);

  const handleMatched = useCallback(
    async (
      resolvedMode: AuctionMode,
      oppName: string,
      _fallbackToAi: boolean,
      matchedSession?: LiveMatchedPayload,
    ) => {
      setMode(resolvedMode);
      setOpponentName(
        resolvedMode === 'ai'
          ? resolveRivalDisplayName(oppName, isAr, matchedSession?.sessionId ?? match.matchId).name
          : oppName,
      );
      if (matchedSession) {
        setLiveSession(matchedSession);
        if (Array.isArray(matchedSession.pool) && matchedSession.pool.length > 0) {
          setPool(matchedSession.pool);
          setPhase('bidding');
          return;
        }
      }
      if (pool.length === 0) {
        const loaded = await loadAuctionPlayerPool(match.matchId, {
          homeTeamId: match.homeTeamId,
          awayTeamId: match.awayTeamId,
          homeName: match.homeName,
          awayName: match.awayName,
          lang: isAr ? 'ar' : 'en',
        });
        setPool(loaded);
      }
      setPhase('bidding');
    },
    [match.matchId, match.homeTeamId, match.awayTeamId, match.homeName, match.awayName, isAr, pool.length],
  );

  const handleBiddingComplete = useCallback(
    (res: {
      userSquad: AuctionWonPlayer[];
      opponentSquad: AuctionWonPlayer[];
      userBudget: number;
      opponentBudget: number;
      serverSimulation?: AuctionSimulationResult;
    }) => {
      setUserSquad(res.userSquad);
      setOpponentSquad(res.opponentSquad);
      setUserBudget(res.userBudget);
      setOpponentBudget(res.opponentBudget);

      let sim: AuctionSimulationResult;
      if (res.serverSimulation) {
        sim = {
          ...res.serverSimulation,
          userBreakdown: computeSquadBreakdown(res.userSquad, true),
          opponentBreakdown: computeSquadBreakdown(res.opponentSquad, false),
        };
      } else {
        sim = simulateAuctionMatch(res.userSquad, res.opponentSquad, isAr, {
          userBudget: res.userBudget,
          opponentBudget: res.opponentBudget,
          initialBudget,
        });
        if (user?.id) {
          void getToken()
            .then((token) =>
              recordAuctionCompleteApi(
                {
                  displayName: user.fullName || user.username || undefined,
                  avatar: user.imageUrl ?? null,
                  opponentName,
                  opponentType: 'ai',
                  userScore: sim.userScore,
                  opponentScore: sim.opponentScore,
                  matchTitle: `${match.homeName} VS ${match.awayName}`,
                },
                token,
              ),
            )
            .catch(() => {});
        }
      }

      setSimulation(sim);
      void recordDailyAuctionPlay();
      setPhase('simulation');
    },
    [initialBudget, isAr, user?.id, user?.fullName, user?.username, user?.imageUrl, opponentName, match.homeName, match.awayName],
  );

  const matchTitle = useMemo(
    () => `${match.homeName} VS ${match.awayName}`,
    [match.homeName, match.awayName],
  );

  const userAvatar = user?.imageUrl ?? null;

  return (
    <View style={styles.root}>
      <StatusBar
        barStyle={
          phase === 'winner'
            ? 'light-content'
            : isDark
              ? 'light-content'
              : 'dark-content'
        }
      />

      {phase === 'matchmaking' ? (
        <AuctionMatchmakingStep
          mode={mode}
          match={match}
          userId={user?.id || 'local-user'}
          userName={user?.fullName || user?.username || (isAr ? 'أنت' : 'You')}
          userAvatar={userAvatar}
          budgetMillions={Math.round(initialBudget / 1_000_000)}
          durationMinutes={durationMinutes}
          onChangeMode={setMode}
          onMatched={handleMatched}
          onCancel={goHome}
          topInset={insets.top}
          bottomInset={insets.bottom}
          isDark={isDark}
          isAr={isAr}
          boldFont={boldFont}
          mediumFont={mediumFont}
        />
      ) : null}

      {phase === 'bidding' ? (
        <AuctionBiddingStep
          pool={pool}
          match={match}
          userName={user?.fullName || user?.username || (isAr ? 'أنت' : 'You')}
          userAvatar={userAvatar}
          opponentName={opponentName}
          initialBudget={liveSession?.initialBudget ?? initialBudget}
          durationMinutes={durationMinutes}
          liveSession={liveSession}
          topInset={insets.top}
          bottomInset={insets.bottom}
          isDark={isDark}
          isAr={isAr}
          boldFont={boldFont}
          semiBoldFont={semiBoldFont}
          mediumFont={mediumFont}
          onBack={goHome}
          onComplete={handleBiddingComplete}
        />
      ) : null}

      {phase === 'simulation' && simulation ? (
        <AuctionSimulationStep
          simulation={simulation}
          userSquad={userSquad}
          opponentSquad={opponentSquad}
          opponentName={opponentName}
          userAvatar={userAvatar}
          budget={userBudget}
          topInset={insets.top}
          bottomInset={insets.bottom}
          isDark={isDark}
          isAr={isAr}
          boldFont={boldFont}
          mediumFont={mediumFont}
          onBack={goHome}
          onFinished={() => setPhase('winner')}
        />
      ) : null}

      {phase === 'winner' && simulation ? (
        <AuctionWinnerStep
          simulation={simulation}
          userSquad={userSquad}
          opponentSquad={opponentSquad}
          opponentName={opponentName}
          userAvatar={userAvatar}
          topInset={insets.top}
          bottomInset={insets.bottom}
          isAr={isAr}
          boldFont={boldFont}
          onViewAnalysis={() => setPhase('analysis')}
          onGoHome={goHome}
        />
      ) : null}

      {phase === 'analysis' && simulation ? (
        <AuctionAnalysisStep
          simulation={simulation}
          userSquad={userSquad}
          opponentSquad={opponentSquad}
          opponentName={opponentName}
          userBudget={userBudget}
          opponentBudget={opponentBudget}
          topInset={insets.top}
          bottomInset={insets.bottom}
          isDark={false}
          isAr={isAr}
          boldFont={boldFont}
          semiBoldFont={semiBoldFont}
          mediumFont={mediumFont}
          onBack={() => setPhase('winner')}
          onViewFormation={() => setPhase('formation')}
          onGoHome={goHome}
        />
      ) : null}

      {phase === 'formation' ? (
        <AuctionFormationStep
          squad={userSquad}
          matchTitle={matchTitle}
          scoreLabel={
            simulation ? `${simulation.userScore} - ${simulation.opponentScore}` : '0 - 0'
          }
          budget={userBudget}
          topInset={insets.top}
          bottomInset={insets.bottom}
          isDark={isDark}
          isAr={isAr}
          boldFont={boldFont}
          semiBoldFont={semiBoldFont}
          mediumFont={mediumFont}
          onBack={() => setPhase('analysis')}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
