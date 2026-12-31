import { Platform } from 'react-native';
import { setRemoteAdsEnabled } from '../adsConfig';
import {
  preloadAuctionInterstitial,
  resetAuctionInterstitialForTests,
  setAuctionInterstitialLoaderForTests,
  showAuctionInterstitialBeforeMatch,
  type ShowableInterstitial,
} from '../auctionInterstitialAd';
import { isFullscreenAdVisible, tryAcquireFullscreen, releaseFullscreen } from '../fullscreenAdCoordinator';
import { useAppFeaturesStore } from '../../src/stores/appFeaturesStore';

function createFakeInterstitial(behavior: 'normal' | 'fail_show' = 'normal'): ShowableInterstitial & {
  showCount: number;
} {
  const listeners = new Map<string, Array<(err?: unknown) => void>>();
  const fake = {
    showCount: 0,
    addAdEventListener(type: string, cb: (err?: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(cb);
      listeners.set(type, list);
      return () => {
        listeners.set(
          type,
          (listeners.get(type) ?? []).filter((fn) => fn !== cb),
        );
      };
    },
    async show() {
      fake.showCount += 1;
      if (behavior === 'fail_show') {
        setTimeout(() => {
          (listeners.get('error') ?? []).forEach((fn) => fn('show failed'));
        }, 5);
        return;
      }
      setTimeout(() => {
        (listeners.get('opened') ?? []).forEach((fn) => fn());
      }, 5);
      setTimeout(() => {
        (listeners.get('closed') ?? []).forEach((fn) => fn());
      }, 15);
    },
  };
  return fake;
}

describe('auctionInterstitialAd', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    resetAuctionInterstitialForTests();
    useAppFeaturesStore.setState({ hydrated: true, adsEnabled: true });
    setRemoteAdsEnabled(true);
  });

  afterEach(() => {
    resetAuctionInterstitialForTests();
    setRemoteAdsEnabled(null);
    Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
  });

  it('shows a preloaded interstitial before each consecutive auction and auto-preloads the next', async () => {
    let loadCalls = 0;
    const created: Array<ReturnType<typeof createFakeInterstitial>> = [];

    setAuctionInterstitialLoaderForTests(async () => {
      loadCalls += 1;
      const ad = createFakeInterstitial('normal');
      created.push(ad);
      return ad;
    });

    preloadAuctionInterstitial();
    await new Promise((r) => setTimeout(r, 10));
    expect(loadCalls).toBe(1);

    // 1st auction
    const first = await showAuctionInterstitialBeforeMatch();
    expect(first).toBe('shown');
    expect(created[0].showCount).toBe(1);
    expect(isFullscreenAdVisible()).toBe(false);

    // Wait briefly for automatic next-auction preload
    await new Promise((r) => setTimeout(r, 10));
    expect(loadCalls).toBe(2);

    // 2nd auction
    const second = await showAuctionInterstitialBeforeMatch();
    expect(second).toBe('shown');
    expect(created[1].showCount).toBe(1);
    expect(isFullscreenAdVisible()).toBe(false);
  });

  it('skips cleanly and releases fullscreen lock when ad fails to show', async () => {
    setAuctionInterstitialLoaderForTests(async () => createFakeInterstitial('fail_show'));

    const res = await showAuctionInterstitialBeforeMatch();
    expect(res).toBe('skipped');
    expect(isFullscreenAdVisible()).toBe(false);
  });

  it('does not stack when another fullscreen ad is already visible', async () => {
    setAuctionInterstitialLoaderForTests(async () => createFakeInterstitial('normal'));
    expect(tryAcquireFullscreen('app_open')).toBe(true);

    const res = await showAuctionInterstitialBeforeMatch();
    expect(res).toBe('skipped');

    releaseFullscreen('app_open');
  });

  it('skips when remote ads are disabled', async () => {
    setRemoteAdsEnabled(false);
    let loadCalls = 0;
    setAuctionInterstitialLoaderForTests(async () => {
      loadCalls += 1;
      return createFakeInterstitial('normal');
    });

    const res = await showAuctionInterstitialBeforeMatch();
    expect(res).toBe('skipped');
    expect(loadCalls).toBe(0);
  });
});
