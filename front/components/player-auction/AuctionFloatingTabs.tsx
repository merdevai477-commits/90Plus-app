import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

export type AuctionTabKey = 'info' | 'ranking' | 'auction';

interface AuctionFloatingTabsProps {
  activeTab: AuctionTabKey;
  onSelectTab: (tab: AuctionTabKey) => void;
  labels: {
    info: string;
    ranking: string;
    auction: string;
  };
  isDark: boolean;
  semiBoldFont: string;
  bottomOffset: number;
}

const TABS: AuctionTabKey[] = ['info', 'ranking', 'auction'];

export const AuctionFloatingTabs = memo(function AuctionFloatingTabs({
  activeTab,
  onSelectTab,
  labels,
  semiBoldFont,
  bottomOffset,
}: AuctionFloatingTabsProps) {
  const pillGradient: [string, string] = ['#FFFFFF', '#FCF9FF'];

  return (
    <View style={[styles.wrapper, { bottom: bottomOffset }]} pointerEvents="box-none">
      <LinearGradient
        colors={pillGradient}
        start={{ x: 0.05, y: 0.05 }}
        end={{ x: 0.91, y: 0.95 }}
        style={[
          styles.container,
          {
            shadowColor: '#0C0A0E',
            borderColor: 'rgba(106,43,217,0.06)',
            borderWidth: StyleSheet.hairlineWidth,
          },
        ]}
      >
        {TABS.map((key) => {
          const active = activeTab === key;
          const inactiveBg = '#FFFFFF';
          const inactiveText = '#6B7280';

          return (
            <Pressable
              key={key}
              onPress={() => onSelectTab(key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              style={[
                styles.tab,
                {
                  backgroundColor: active ? '#6A2BD9' : inactiveBg,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.tabLabel,
                  {
                    color: active ? '#FFFFFF' : inactiveText,
                    fontFamily: semiBoldFont,
                  },
                ]}
              >
                {labels[key]}
              </Text>
            </Pressable>
          );
        })}
      </LinearGradient>
    </View>
  );
});

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 20,
  },
  container: {
    height: 51,
    borderRadius: 69,
    paddingHorizontal: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.1,
    shadowRadius: 8.8,
    elevation: 6,
  },
  tab: {
    height: 39,
    borderRadius: 51,
    paddingHorizontal: 21,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabLabel: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '600',
    textAlign: 'center',
  },
});
