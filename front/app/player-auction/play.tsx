import React from 'react';
import { Stack, useLocalSearchParams } from 'expo-router';

import { PlayerAuctionGameFlow } from '../../components/player-auction/PlayerAuctionGameFlow';
import type { AuctionMode } from '../../components/player-auction/auctionTypes';

export default function PlayerAuctionPlayRoute() {
  const params = useLocalSearchParams<{
    matchId?: string;
    homeTeamId?: string;
    awayTeamId?: string;
    homeName?: string;
    awayName?: string;
    homeLogo?: string;
    awayLogo?: string;
    timeLabel?: string;
    mode?: string;
    budgetMillions?: string;
    durationMinutes?: string;
    roomCode?: string;
    opponentName?: string;
    skipMatchmaking?: string;
  }>();

  const initialMode: AuctionMode = params.mode === 'ai' ? 'ai' : 'real';
  const homeTeamId = params.homeTeamId ? Number.parseInt(params.homeTeamId, 10) || undefined : undefined;
  const awayTeamId = params.awayTeamId ? Number.parseInt(params.awayTeamId, 10) || undefined : undefined;
  const budgetM = params.budgetMillions ? Number.parseInt(params.budgetMillions, 10) : 0;
  const initialBudget =
    budgetM === 100 || budgetM === 200 || budgetM === 300
      ? budgetM * 1_000_000
      : undefined;
  const durationMin = params.durationMinutes ? Number.parseInt(params.durationMinutes, 10) || 2 : 2;

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <PlayerAuctionGameFlow
        match={{
          matchId: typeof params.matchId === 'string' ? params.matchId : '0',
          homeTeamId,
          awayTeamId,
          homeName: typeof params.homeName === 'string' ? params.homeName : 'برشلونة',
          awayName: typeof params.awayName === 'string' ? params.awayName : 'ريال مدريد',
          homeLogo: typeof params.homeLogo === 'string' ? params.homeLogo : null,
          awayLogo: typeof params.awayLogo === 'string' ? params.awayLogo : null,
          timeLabel: typeof params.timeLabel === 'string' ? params.timeLabel : undefined,
        }}
        initialMode={initialMode}
        initialBudget={initialBudget}
        durationMinutes={durationMin}
        roomCode={typeof params.roomCode === 'string' ? params.roomCode : undefined}
        skipMatchmaking={params.skipMatchmaking === '1'}
        initialOpponentName={typeof params.opponentName === 'string' && params.opponentName ? params.opponentName : undefined}
      />
    </>
  );
}
