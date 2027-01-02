import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';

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

function TabIcon({ tab, color }: { tab: AuctionTabKey; color: string }) {
  if (tab === 'auction') return <MaterialCommunityIcons name="gavel" size={16} color={color} />;
  if (tab === 'ranking') return <Ionicons name="trophy" size={15} color={color} />;
  return <Ionicons name="information-circle" size={17} color={color} />;
}

export const AuctionFloatingTabs = memo(function AuctionFloatingTabs({
  activeTab,
  onSelectTab,
  labels,
  semiBoldFont,
  bottomOffset,
}: AuctionFloatingTabsProps) {
  return (
    <View style={[styles.wrapper, { bottom: bottomOffset }]} pointerEvents="box-none">
      <View style={styles.container}>
        {TABS.map((key) => {
          const active = activeTab === key;
          const content = (
            <>
              <TabIcon tab={key} color={active ? '#FFFFFF' : '#8B7FB0'} />
              <Text
                numberOfLines={1}
                style={[
                  styles.tabLabel,
                  { color: active ? '#FFFFFF' : '#6B5E90', fontFamily: semiBoldFont },
                ]}
              >
                {labels[key]}
              </Text>
            </>
          );

          return (
            <Pressable
              key={key}
              onPress={() => onSelectTab(key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              style={styles.tabHit}
            >
              {active ? (
                <LinearGradient
                  colors={['#8B3DFF', '#6A2BD9', '#4C1D95']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.tab}
                >
                  {content}
                </LinearGradient>
              ) : (
                <View style={styles.tab}>{content}</View>
              )}
            </Pressable>
          );
        })}
      </View>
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
    height: 56,
    borderRadius: 70,
    paddingHorizontal: 7,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.97)',
    borderWidth: 1,
    borderColor: 'rgba(106, 43, 217, 0.14)',
    shadowColor: '#2E1065',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.2,
    shadowRadius: 14,
    elevation: 10,
  },
  tabHit: {
    borderRadius: 51,
    overflow: 'hidden',
  },
  tab: {
    height: 42,
    minWidth: 88,
    borderRadius: 51,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  tabLabel: {
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: '700',
    textAlign: 'center',
  },
});
