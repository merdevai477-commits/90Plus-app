import { Tabs, useRouter, usePathname, useNavigation } from "expo-router";
import { useAuth } from "@clerk/clerk-expo";
import { User, Video, BarChart2 } from "lucide-react-native";
import React, { useEffect } from "react";
import { Animated, BackHandler, View } from 'react-native';
import BottomNav from '@/components/navigation/BottomNav';
import { useMatchesTheme } from '@/hooks/useMatchesTheme';
import { useLiveFixtureSync } from '../../hooks/useLiveFixtureSync';

function LiveFixtureSyncBootstrap() {
  useLiveFixtureSync();
  return null;
}

function isLandingTab(pathname: string | null): boolean {
  const p = (pathname ?? '').toLowerCase();
  return p === '/matches' || p.endsWith('/matches');
}

export default function TabLayout() {
  const router = useRouter();
  const pathname = usePathname();
  const navigation = useNavigation();
  const { isLoaded, isSignedIn } = useAuth();
  const { colors } = useMatchesTheme();
  const tabStackOptions = {
    headerShown: false,
    contentStyle: { backgroundColor: colors.pageBg },
    lazy: true,
    freezeOnBlur: true,
  } as const;

  // No tab content without an account — invite / deep links must land on /auth.
  useEffect(() => {
    if (isLoaded && !isSignedIn) {
      router.replace('/auth');
    }
  }, [isLoaded, isSignedIn, router]);

  useEffect(() => {
    let backPressCount = 0;
    let backPressTimer: ReturnType<typeof setTimeout>;

    const backAction = () => {
      // This layout stays mounted under screens pushed onto the root stack;
      // let those screens pop one step at a time instead of jumping to matches.
      if (!navigation.isFocused()) {
        return false;
      }

      if (isLandingTab(pathname)) {
        backPressCount++;

        if (backPressCount === 2) {
          return false;
        }

        backPressTimer = setTimeout(() => {
          backPressCount = 0;
        }, 2000);

        return true;
      }

      router.replace('/(tabs)/matches');
      return true;
    };

    const backHandler = BackHandler.addEventListener(
      "hardwareBackPress",
      backAction
    );

    return () => {
      backHandler.remove();
      if (backPressTimer) {
        clearTimeout(backPressTimer);
      }
    };
  }, [navigation, pathname, router]);

  if (!isLoaded || !isSignedIn) {
    return <View style={{ flex: 1, backgroundColor: colors.pageBg }} />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.pageBg }}>
      <LiveFixtureSyncBootstrap />
      <Tabs
        initialRouteName="matches"
        screenOptions={{
          ...tabStackOptions,
          tabBarStyle: {
            display: 'none',
          },
        }}
      >
        <Tabs.Screen
          name="matches"
          options={{
            title: "Matches",
            tabBarIcon: ({ color, focused }) => (
              <Animated.View
                style={{
                  transform: [
                    { scale: focused ? 1.1 : 1 },
                    { translateY: focused ? -2 : 0 }
                  ],
                  opacity: focused ? 1 : 0.7
                }}
              >
                <Video color={color} size={24} />
              </Animated.View>
            ),
          }}
        />
        <Tabs.Screen
          name="rank"
          options={{
            title: "Rankings",
            tabBarIcon: ({ color, focused }) => (
              <Animated.View
                style={{
                  transform: [
                    { scale: focused ? 1.1 : 1 },
                    { translateY: focused ? -2 : 0 }
                  ],
                  opacity: focused ? 1 : 0.7
                }}
              >
                <BarChart2 color={color} size={24} />
              </Animated.View>
            ),
          }}
        />
        <Tabs.Screen
          name="community"
          options={{
            title: "Community",
          }}
        />
        <Tabs.Screen
          name="messages"
          options={{
            title: "Chat",
          }}
        />
        <Tabs.Screen
          name="player-auction"
          options={{
            href: null,
            title: "مزاد اللاعبين",
          }}
        />
        <Tabs.Screen
          name="profile"
          options={{
            title: "Profile",
            tabBarIcon: ({ color, focused }) => (
              <Animated.View
                style={{
                  transform: [
                    { scale: focused ? 1.1 : 1 },
                    { translateY: focused ? -2 : 0 }
                  ],
                  opacity: focused ? 1 : 0.7
                }}
              >
                <User color={color} size={24} />
              </Animated.View>
            ),
          }}
        />
        <Tabs.Screen
          name="reels"
          options={{
            href: null,
            title: "Reels",
          }}
        />
        <Tabs.Screen
          name="chat"
          options={{
            href: null,
          }}
        />
        <Tabs.Screen
          name="aboutUs"
          options={{
            href: null,
          }}
        />
        <Tabs.Screen
          name="match-details"
          options={{
            href: null,
          }}
        />
        <Tabs.Screen name="settings" options={{ href: null }} />
        <Tabs.Screen name="privacy-settings" options={{ href: null }} />
        <Tabs.Screen name="my-reports" options={{ href: null }} />
      </Tabs>
      <BottomNav />
    </View>
  );
}
