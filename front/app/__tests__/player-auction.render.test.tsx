import React from 'react';
import { render, waitFor } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));

jest.mock('@clerk/clerk-expo', () => ({
  useAuth: () => ({ getToken: jest.fn(() => Promise.resolve(null)) }),
}));

jest.mock('@expo/vector-icons', () => ({
  Ionicons: 'Ionicons',
  MaterialCommunityIcons: 'MaterialCommunityIcons',
}));

jest.mock('../../services/playerAuction.service', () => ({
  fetchTodayAuctionMatches: jest.fn(() => Promise.resolve([])),
  fetchAuctionMatchPlayers: jest.fn(() => Promise.resolve([])),
  getDailyAuctionUsage: jest.fn(() => Promise.resolve({ played: 0, remaining: 10, limit: 10 })),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('expo-image', () => ({
  Image: 'Image',
}));

jest.mock('expo-linear-gradient', () => ({
  LinearGradient: 'LinearGradient',
}));

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
}));

jest.mock('../../hooks/useResolvedAppScheme', () => ({
  useResolvedAppScheme: () => ({ isDark: false }),
}));

jest.mock('../../utils/fontSetup', () => ({
  useScreenFont: () => undefined,
  useAppFont: () => 'Cairo_700Bold',
}));

jest.mock('../../src/i18n/store', () => ({
  useLanguageStore: (selector: (s: { language: string }) => unknown) => selector({ language: 'ar' }),
}));

jest.mock('../../src/i18n', () => ({
  useTranslation: () => ({
    language: 'ar',
    t: {
      playerAuction: {
        title: 'مزاد اللاعبين',
        heroTitle: 'Ai Auction',
        heroSubtitle: 'زايد، ابنِ فريقك، نافس بقوة.. ودع الـ AI يحسم المواجهة!',
        createRoom: 'إنشاء غرفة',
        todaysMatches: 'مباريات اليوم',
        bidNow: 'زايد الان',
        tabAuction: 'المزاد',
        tabRanking: 'الترتيب',
        tabInfo: 'معلومات',
        emptyMatches: 'لا توجد مباريات متاحة للمزاد اليوم',
        comingSoonRoom: 'غرف المزاد قريباً',
        comingSoonBid: 'جاري تجهيز المزاد لهذه المباراة',
        am: 'صباحاً',
        pm: 'مساءً',
        infoHeading: 'كيف يعمل المزاد الذكي؟',
        infoBody: 'اختر مباراة اليوم، زايد على اللاعبين لتكوين تشكيلتك المثالية.',
        rankingEmpty: 'سيظهر ترتيب المتصدرين في المزاد قريباً',
      },
    },
  }),
}));

jest.mock('../../components/Matches/leagueApiUtils', () => ({
  getLocalTodayKey: () => '2026-12-24',
  fetchMatchesByDate: jest.fn(() =>
    Promise.resolve([
      {
        id: '101',
        homeTeam: { name: 'Barcelona', logo: 'https://example.com/barca.png' },
        awayTeam: { name: 'Real Madrid', logo: 'https://example.com/rm.png' },
        score: { home: 0, away: 0 },
        status: 'upcoming',
        time: '21:00',
        league: { id: 140, name: 'La Liga', logo: '' },
      },
    ]),
  ),
}));

jest.mock('../../src/stores/footballTranslationStore', () => ({
  prefetchFootballTranslations: jest.fn(),
  useFootballTranslationStore: (selector: (s: { cache: Record<string, string> }) => unknown) =>
    selector({
      cache: {
        Barcelona: 'برشلونة',
        'Real Madrid': 'ريال مدريد',
      },
    }),
}));

jest.mock('../../services/toastManager', () => ({
  toastManager: { showInfo: jest.fn() },
}));

import PlayerAuctionScreen from '../(tabs)/player-auction';

describe('PlayerAuctionScreen', () => {
  it('renders the Figma AI Auction home layout with hero, create room CTA, matches, and floating tabs', async () => {
    const screen = render(<PlayerAuctionScreen />);

    expect(screen.getByText('Ai Auction')).toBeTruthy();
    expect(screen.getByText('زايد، ابنِ فريقك، نافس بقوة.. ودع الـ AI يحسم المواجهة!')).toBeTruthy();
    expect(screen.getByText('إنشاء غرفة')).toBeTruthy();
    expect(screen.getByText('مباريات اليوم')).toBeTruthy();
    expect(screen.getByText('المزاد')).toBeTruthy();
    expect(screen.getByText('الترتيب')).toBeTruthy();
    expect(screen.getByText('معلومات')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText('برشلونة')).toBeTruthy();
      expect(screen.getByText('ريال مدريد')).toBeTruthy();
      expect(screen.getByText('زايد الان')).toBeTruthy();
      expect(screen.getByText('09:00 مساءً')).toBeTruthy();
      expect(screen.getByText('( 1 )')).toBeTruthy();
    });
  });
});
