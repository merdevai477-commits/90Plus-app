import React from 'react';
import { StatusBar, StyleSheet, Text, View } from 'react-native';

import { useMatchesTheme } from '../../hooks/useMatchesTheme';
import { useTranslation } from '../../src/i18n';
import { getAppFont } from '../../utils/fontSetup';

export default function MessagesScreen() {
  const { colors, isDark } = useMatchesTheme();
  const { t, language } = useTranslation();

  return (
    <View style={[styles.container, { backgroundColor: colors.pageBg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <Text
        style={[
          styles.title,
          {
            color: colors.textPrimary,
            fontFamily: getAppFont(700, language),
          },
        ]}
      >
        {t.bottomNav.messages}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
  },
});
