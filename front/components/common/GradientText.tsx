/**
 * Gradient-filled text using MaskedView + LinearGradient on iOS and solid
 * fallback color on Android to avoid Fabric MaskedView unmount crashes.
 */

import MaskedView from '@react-native-masked-view/masked-view';
import { LinearGradient } from 'expo-linear-gradient';
import React from 'react';
import { Platform, Text, View, type StyleProp, type TextStyle } from 'react-native';

export function GradientText({
  children,
  colors,
  style,
  numberOfLines,
  adjustsFontSizeToFit,
  minimumFontScale,
}: {
  children: string;
  colors: readonly [string, string];
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  adjustsFontSizeToFit?: boolean;
  minimumFontScale?: number;
}) {
  const textProps = { numberOfLines, adjustsFontSizeToFit, minimumFontScale };

  if (Platform.OS === 'android') {
    return (
      <Text style={[style, { color: colors[0] }]} {...textProps}>
        {children}
      </Text>
    );
  }

  const label = (
    <Text style={style} {...textProps}>
      {children}
    </Text>
  );
  return (
    <View collapsable={false}>
      <MaskedView maskElement={label} androidRenderingMode="software">
        <LinearGradient colors={[...colors]} start={{ x: 0, y: 0 }} end={{ x: 0, y: 1 }}>
          <Text style={[style, { opacity: 0 }]} {...textProps}>
            {children}
          </Text>
        </LinearGradient>
      </MaskedView>
    </View>
  );
}
