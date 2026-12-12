import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, Line, Path, Pattern, Rect } from 'react-native-svg';

interface ChatWallpaperPatternProps {
  strokeColor: string;
}

/**
 * Subtle repeating football & tactical pitch geometric SVG wallpaper
 * rendered behind the chat message list (Light & Dark aware).
 */
export const ChatWallpaperPattern = memo(function ChatWallpaperPattern({
  strokeColor,
}: ChatWallpaperPatternProps) {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern
            id="footballChatPattern"
            width="96"
            height="96"
            patternUnits="userSpaceOnUse"
          >
            {/* Minimal football crest / ball outline */}
            <Circle
              cx="22"
              cy="22"
              r="10"
              stroke={strokeColor}
              strokeWidth="1.25"
              fill="none"
            />
            <Path
              d="M22 15.5 L26 18.5 L24.5 23.2 L19.5 23.2 L18 18.5 Z"
              stroke={strokeColor}
              strokeWidth="1"
              fill="none"
            />

            {/* Mini tactical pitch rectangle */}
            <Rect
              x="56"
              y="12"
              width="28"
              height="18"
              rx="2.5"
              stroke={strokeColor}
              strokeWidth="1.15"
              fill="none"
            />
            <Line
              x1="70"
              y1="12"
              x2="70"
              y2="30"
              stroke={strokeColor}
              strokeWidth="1"
            />
            <Circle
              cx="70"
              cy="21"
              r="3"
              stroke={strokeColor}
              strokeWidth="1"
              fill="none"
            />

            {/* Subtle shield / trophy outline */}
            <Path
              d="M22 60 L29 63 V70 C29 74.5 25.8 77.6 22 79 C18.2 77.6 15 74.5 15 70 V63 Z"
              stroke={strokeColor}
              strokeWidth="1.15"
              fill="none"
            />

            {/* Diagonal tactical play arrow + dots */}
            <Path
              d="M58 76 Q68 62 80 68"
              stroke={strokeColor}
              strokeWidth="1.15"
              strokeDasharray="3 3"
              fill="none"
            />
            <Path
              d="M77 64.5 L81.5 68.5 L76.5 70.5"
              stroke={strokeColor}
              strokeWidth="1.15"
              fill="none"
            />
            <Circle cx="56" cy="78" r="2" fill={strokeColor} />
            <Circle cx="44" cy="46" r="1.5" fill={strokeColor} />
            <Circle cx="86" cy="48" r="1.5" fill={strokeColor} />
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#footballChatPattern)" />
      </Svg>
    </View>
  );
});
