import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useCallback, useMemo } from 'react';
import { Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { getRankTheme } from '../../components/rank/rankTheme';
import { useResolvedAppScheme } from '../../hooks/useResolvedAppScheme';
import { useTranslation } from '../../src/i18n';
import { useLanguageStore } from '../../src/i18n/store';
import { useAppFont, useScreenFont } from '../../utils/fontSetup';

export default function PlayerAuctionScreen() {
  useScreenFont();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { t } = useTranslation();
  const language = useLanguageStore((s) => s.language);
  const isAr = language === 'ar';
  const { isDark } = useResolvedAppScheme();
  const theme = useMemo(() => getRankTheme(isDark), [isDark]);
  const boldFont = useAppFont(700);

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/rank' as never);
  }, [router]);

  const headerBorderColor = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(106,43,217,0.1)';
  const backBorderColor = isDark ? 'rgba(255,255,255,0.16)' : theme.stackCta;

  return (
    <View style={[styles.root, { backgroundColor: theme.screen }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <View
        style={[
          styles.header,
          {
            paddingTop: Math.max(insets.top, 10) + 10,
            borderBottomColor: headerBorderColor,
            flexDirection: isAr ? 'row-reverse' : 'row',
          },
        ]}
      >
        <Pressable
          onPress={goBack}
          hitSlop={10}
          accessibilityRole="button"
          style={[styles.backBtn, { borderColor: backBorderColor }]}
        >
          <Ionicons
            name={isAr ? 'arrow-forward' : 'arrow-back'}
            size={20}
            color={isDark ? '#FFFFFF' : theme.stackCta}
          />
        </Pressable>
        <Text
          numberOfLines={1}
          style={[
            styles.title,
            {
              color: theme.heroTitle,
              fontFamily: boldFont,
              textAlign: isAr ? 'right' : 'left',
              writingDirection: isAr ? 'rtl' : 'ltr',
            },
          ]}
        >
          {t.playerAuction.title}
        </Text>
        <View style={styles.backSpacer} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backSpacer: {
    width: 38,
    height: 38,
  },
  title: {
    flex: 1,
    fontSize: 22,
    fontWeight: '700',
    marginHorizontal: 12,
  },
});
