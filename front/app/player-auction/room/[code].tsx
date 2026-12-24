import React from 'react';
import { Stack, useLocalSearchParams } from 'expo-router';

import { CreateAuctionRoomScreen } from '../../../components/player-auction/CreateAuctionRoomScreen';

export default function JoinAuctionRoomRoute() {
  const { code } = useLocalSearchParams<{ code?: string }>();
  const roomCode = typeof code === 'string' ? code : '';

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <CreateAuctionRoomScreen joinCode={roomCode} />
    </>
  );
}
