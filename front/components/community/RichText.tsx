import React, { memo, useMemo, useState } from 'react';
import { Linking, Text, type StyleProp, type TextStyle } from 'react-native';
import { useRouter } from 'expo-router';

import { useCommunityTheme } from '../../hooks/useCommunityTheme';
import { isArabicText, parseRichText } from './richTextParse';

interface Props {
  text: string;
  style?: StyleProp<TextStyle>;
  onHashtag: (tag: string) => void;
  onMention: (username: string) => void;
  /** Collapse long text behind a "See more" toggle. */
  collapseAfterLines?: number;
  seeMoreLabel?: string;
  seeLessLabel?: string;
  onLongPress?: () => void;
  /**
   * Force alignment (e.g. comments sheet follows app locale so emoji-only
   * bodies still sit on the avatar side — Figma 1474:4347).
   */
  align?: 'left' | 'right';
}

export const RichText = memo(function RichText({
  text,
  style,
  onHashtag,
  onMention,
  collapseAfterLines,
  seeMoreLabel,
  seeLessLabel,
  onLongPress,
  align,
}: Props) {
  const router = useRouter();
  const { colors, isDark } = useCommunityTheme();
  const segments = useMemo(() => parseRichText(text), [text]);
  const detectedRtl = useMemo(() => isArabicText(text), [text]);
  // `align` only pins the block edge (e.g. under a left-side reel avatar);
  // writing direction still follows the actual caption language.
  const textAlign = align ?? (detectedRtl ? 'right' : 'left');
  const writingRtl = detectedRtl;
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const collapsible = !!collapseAfterLines;

  return (
    <>
      <Text
        style={[
          style,
          { textAlign, writingDirection: writingRtl ? 'rtl' : 'ltr' },
        ]}
        numberOfLines={collapsible && !expanded ? collapseAfterLines : undefined}
        onTextLayout={
          collapsible && !expanded && !overflowing
            ? (e) => {
                if (e.nativeEvent.lines.length >= (collapseAfterLines ?? 0)) {
                  const full = e.nativeEvent.lines.map((l) => l.text).join('');
                  if (full.length < text.length - 1) setOverflowing(true);
                }
              }
            : undefined
        }
        onLongPress={onLongPress}
        suppressHighlighting
      >
        {segments.map((seg, i) => {
          switch (seg.kind) {
            case 'hashtag':
              return (
                <Text key={i} style={{ color: colors.accentSoft, fontWeight: '600' }} onPress={() => onHashtag(seg.tag)} suppressHighlighting>
                  {seg.text}
                </Text>
              );
            case 'mention':
              return (
                <Text key={i} style={{ color: colors.accentSoft, fontWeight: '600' }} onPress={() => onMention(seg.username)} suppressHighlighting>
                  {seg.text}
                </Text>
              );
            case 'everyone':
              return (
                <Text key={i} style={{ color: isDark ? '#F8C94A' : '#B45309', fontWeight: '700' }} suppressHighlighting>
                  {seg.text}
                </Text>
              );
            case 'page':
              return (
                <Text
                  key={i}
                  style={{ color: colors.accentSoft, fontWeight: '700' }}
                  onPress={() => {
                    const split = seg.href.indexOf('?');
                    if (split === -1) {
                      router.push(seg.href as never);
                      return;
                    }
                    const params = Object.fromEntries(new URLSearchParams(seg.href.slice(split + 1)));
                    router.push({ pathname: seg.href.slice(0, split), params } as never);
                  }}
                  suppressHighlighting
                >
                  {seg.text}
                </Text>
              );
            case 'link':
              return (
                <Text
                  key={i}
                  style={{ color: isDark ? '#7DB7FF' : '#2563EB', textDecorationLine: 'underline' }}
                  onPress={() => void Linking.openURL(seg.url).catch(() => undefined)}
                  suppressHighlighting
                >
                  {seg.text}
                </Text>
              );
            default:
              return seg.text;
          }
        })}
      </Text>
      {collapsible && overflowing && (
        <Text
          onPress={() => setExpanded((v) => !v)}
          style={{ color: colors.muted, fontSize: 14, marginTop: 4, textAlign }}
          suppressHighlighting
        >
          {expanded ? seeLessLabel : seeMoreLabel}
        </Text>
      )}
    </>
  );
});
