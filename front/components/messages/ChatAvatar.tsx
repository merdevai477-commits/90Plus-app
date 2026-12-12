import React, { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';

import { useMessagesTheme } from './messagesTheme';

interface Props {
  uri?: string | null;
  initials: string;
  size?: number;
  selected?: boolean;
  isOnline?: boolean;
  ringColor?: string;
  fontFamily?: string;
}

export const ChatAvatar = memo(function ChatAvatar({
  uri,
  initials,
  size = 48,
  selected = false,
  isOnline = false,
  ringColor,
  fontFamily,
}: Props) {
  const { colors, isDark } = useMessagesTheme();
  const radius = size / 2;
  const dotSize = Math.max(10, Math.round(size * 0.25));

  return (
    <View style={{ width: size, height: size }}>
      {uri ? (
        <Image
          source={{ uri }}
          style={{
            width: size,
            height: size,
            borderRadius: radius,
            backgroundColor: colors.primarySoftBg,
          }}
          contentFit="cover"
          cachePolicy="memory-disk"
        />
      ) : (
        <View
          style={[
            styles.fallback,
            {
              width: size,
              height: size,
              borderRadius: radius,
              backgroundColor: selected ? colors.cardSelectedAvatarBg : colors.primarySoftBg,
            },
          ]}
        >
          <Text
            style={[
              styles.initials,
              {
                fontSize: Math.round(size * 0.34),
                color: selected ? '#FFFFFF' : isDark ? colors.primaryLight : colors.primary,
                fontFamily,
              },
            ]}
          >
            {initials}
          </Text>
        </View>
      )}
      {isOnline ? (
        <View
          style={[
            styles.onlineDot,
            {
              width: dotSize,
              height: dotSize,
              borderRadius: dotSize / 2,
              backgroundColor: colors.online,
              borderColor: ringColor ?? colors.card,
            },
          ]}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  fallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  initials: {
    fontWeight: '700',
  },
  onlineDot: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    borderWidth: 2,
  },
});
