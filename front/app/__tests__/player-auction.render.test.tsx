import React from 'react';
import { render } from '@testing-library/react-native';

const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockCanGoBack = jest.fn(() => true);

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: mockBack, replace: mockReplace, canGoBack: mockCanGoBack }),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('@expo/vector-icons', () => ({
  Ionicons: 'Ionicons',
}));

jest.mock('../../hooks/useResolvedAppScheme', () => ({
  useResolvedAppScheme: () => ({ isDark: true }),
}));

jest.mock('../../utils/fontSetup', () => ({
  useScreenFont: () => undefined,
  useAppFont: () => 'Cairo-Bold',
}));

jest.mock('../../src/i18n/store', () => ({
  useLanguageStore: (selector: (s: { language: string }) => unknown) => selector({ language: 'ar' }),
}));

jest.mock('../../src/i18n', () => ({
  useTranslation: () => ({
    language: 'ar',
    t: { playerAuction: { title: 'مزاد اللاعبين' } },
  }),
}));

import PlayerAuctionScreen from '../(tabs)/player-auction';

describe('PlayerAuctionScreen', () => {
  it('renders only the title "مزاد اللاعبين" and makes zero fetch requests', () => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    const screen = render(<PlayerAuctionScreen />);

    expect(screen.getByText('مزاد اللاعبين')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });
});
