import React from 'react';
import { Stack } from 'expo-router';

import { CreateAuctionRoomScreen } from '../../components/player-auction/CreateAuctionRoomScreen';

export default function CreateAuctionRoomRoute() {
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <CreateAuctionRoomScreen />
    </>
  );
}
