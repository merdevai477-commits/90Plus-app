import { logger } from './logger';
import { adsConfig, isConfiguredProductionAdUnit } from './adsConfig';
import {
  releaseFullscreen,
  resetFullscreenAdCoordinatorForTests,
  tryAcquireFullscreen,
} from './fullscreenAdCoordinator';
import { useAppFeaturesStore } from '../src/stores/appFeaturesStore';

const LOAD_TIMEOUT_MS = 12000;
const WAIT_BEFORE_AUCTION_MS = 4500;
const OPEN_TIMEOUT_MS = 3000;
const CLOSE_TIMEOUT_MS = 120000;

export type ShowableInterstitial = {
  show: () => Promise<void>;
  addAdEventListener?: (type: string, listener: (err?: unknown) => void) => unknown;
};

type InterstitialLoader = (adUnitId: string) => Promise<ShowableInterstitial | null>;

let sdkReady: Promise<void> | null = null;
let preloaded: ShowableInterstitial | null = null;
let preloadTask: Promise<ShowableInterstitial | null> | null = null;
let preloadGeneration = 0;
let inFlight = false;
let customLoaderForTests: InterstitialLoader | null = null;

/**
 * Starts loading the auction interstitial ad in the background so it is
 * already cached when the user taps "Bid Now".
 */
export function preloadAuctionInterstitial(): void {
  if (preloaded || preloadTask) return;

  const unitId = adsConfig.getServedAuctionInterstitialAdUnitId();
  if (!unitId) return;

  if (adsConfig.shouldUseTestAds() && isConfiguredProductionAdUnit(unitId)) {
    logger.error('[ads] Refused to request a production auction interstitial during development');
    return;
  }

  const generation = preloadGeneration;
  const loader = customLoaderForTests ?? loadShowableInterstitial;
  logger.info('[ads] Preloading auction interstitial', { unitId });
  preloadTask = loader(unitId)
    .then((ad) => {
      if (generation !== preloadGeneration || !ad) return null;
      preloaded = ad;
      return ad;
    })
    .catch((error) => {
      logger.warn('[ads] Auction interstitial preload skipped', error);
      return null;
    })
    .finally(() => {
      if (generation === preloadGeneration) {
        preloadTask = null;
      }
    });
}

/**
 * Presents a fullscreen interstitial ad right before entering an auction match.
 * - Ensures remote ads feature flag has hydrated before checking.
 * - If preloaded, shows instantly and resolves as soon as the user closes it.
 * - If still loading, waits briefly (up to WAIT_BEFORE_AUCTION_MS) so it never stalls entry.
 * - Automatically preloads the next interstitial right after closing so consecutive auctions show ads too.
 * - Never throws: gracefully continues into the auction if ads are unavailable or offline.
 */
export async function showAuctionInterstitialBeforeMatch(): Promise<'shown' | 'skipped'> {
  if (inFlight) return 'skipped';

  // Ensure remote feature flags have hydrated at least once before checking
  if (!adsConfig.isRemoteAdsEnabled() && !useAppFeaturesStore.getState().hydrated) {
    try {
      await Promise.race([
        useAppFeaturesStore.getState().hydrate(),
        new Promise<void>((resolve) => setTimeout(resolve, 2500)),
      ]);
    } catch {
      // Non-fatal
    }
  }

  const unitId = adsConfig.getServedAuctionInterstitialAdUnitId();
  if (!unitId) {
    logger.info('[ads] Auction interstitial skipped: no active unitId', {
      remoteEnabled: adsConfig.isRemoteAdsEnabled(),
      localEnabled: adsConfig.isAdsEnabled,
      auctionEnabled: adsConfig.auctionInterstitialEnabled,
    });
    return 'skipped';
  }

  if (adsConfig.shouldUseTestAds() && isConfiguredProductionAdUnit(unitId)) {
    logger.error('[ads] Refused to request a production auction interstitial during development');
    return 'skipped';
  }

  inFlight = true;
  let acquired = false;

  try {
    acquired = tryAcquireFullscreen('auction_interstitial');
    if (!acquired) {
      logger.info('[ads] Auction interstitial skipped because another ad is visible');
      return 'skipped';
    }

    let ad = preloaded;
    preloaded = null;

    if (!ad) {
      preloadAuctionInterstitial();
      if (preloadTask) {
        const waited = await Promise.race<ShowableInterstitial | null>([
          preloadTask,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), WAIT_BEFORE_AUCTION_MS)),
        ]);
        if (waited) {
          ad = waited;
          if (preloaded === waited) preloaded = null;
        }
      }
    }

    if (!ad) {
      return 'skipped';
    }

    logger.info('[ads] Showing auction interstitial before match');
    await showAndWaitForClose(ad);
    return 'shown';
  } catch (error) {
    logger.warn('[ads] Auction interstitial failed to show', error);
    return 'skipped';
  } finally {
    if (acquired) {
      releaseFullscreen('auction_interstitial');
    }
    inFlight = false;
    // Immediately warm up the next interstitial for the following auction
    preloadAuctionInterstitial();
  }
}

export function setAuctionInterstitialLoaderForTests(loader: InterstitialLoader | null): void {
  customLoaderForTests = loader;
}

export function resetAuctionInterstitialForTests(): void {
  preloadGeneration += 1;
  preloaded = null;
  preloadTask = null;
  inFlight = false;
  sdkReady = null;
  customLoaderForTests = null;
  resetFullscreenAdCoordinatorForTests();
}

async function showAndWaitForClose(ad: ShowableInterstitial): Promise<void> {
  if (!ad.addAdEventListener) {
    await ad.show();
    return;
  }

  return new Promise<void>((resolve, reject) => {
    let opened = false;
    let settled = false;
    const unsubscribers: (() => void)[] = [];

    const cleanup = () => {
      clearTimeout(openTimer);
      clearTimeout(closeTimer);
      unsubscribers.forEach((fn) => fn());
    };

    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve();
    };

    const remember = (u: unknown) => {
      if (typeof u === 'function') unsubscribers.push(u as () => void);
    };

    remember(
      ad.addAdEventListener('opened', () => {
        opened = true;
        clearTimeout(openTimer);
      }),
    );
    remember(
      ad.addAdEventListener('closed', () => {
        done();
      }),
    );
    remember(
      ad.addAdEventListener('error', (err) => {
        done(new Error(err ? String(err) : 'Auction interstitial error while showing'));
      }),
    );

    const openTimer = setTimeout(() => {
      if (!opened) done(new Error('Auction interstitial did not open'));
    }, OPEN_TIMEOUT_MS);

    const closeTimer = setTimeout(() => {
      done();
    }, CLOSE_TIMEOUT_MS);

    ad.show().catch((err) => {
      done(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

async function loadShowableInterstitial(adUnitId: string): Promise<ShowableInterstitial | null> {
  let mobileAds: typeof import('react-native-google-mobile-ads').default;
  let InterstitialAd: typeof import('react-native-google-mobile-ads').InterstitialAd;
  let AdEventType: typeof import('react-native-google-mobile-ads').AdEventType;

  try {
    const ads = await import('react-native-google-mobile-ads');
    mobileAds = ads.default;
    InterstitialAd = ads.InterstitialAd;
    AdEventType = ads.AdEventType;
  } catch (error) {
    logger.warn('[ads] Google Mobile Ads is not in this binary', error);
    return null;
  }

  try {
    await ensureSdk(mobileAds);
  } catch (error) {
    logger.warn('[ads] Google Mobile Ads failed to initialize', error);
    return null;
  }

  const interstitial = InterstitialAd.createForAdRequest(adUnitId);
  const loaded = await new Promise<boolean>((resolve) => {
    let settled = false;
    const unsubscribers: (() => void)[] = [];
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribers.forEach((fn) => fn());
      resolve(ok);
    };
    const remember = (u: unknown) => {
      if (typeof u === 'function') unsubscribers.push(u as () => void);
    };

    remember(interstitial.addAdEventListener(AdEventType.LOADED, () => finish(true)));
    remember(
      interstitial.addAdEventListener(AdEventType.ERROR, (err?: unknown) => {
        logger.warn('[ads] Auction interstitial load error', { adUnitId, err });
        finish(false);
      }),
    );

    const timer = setTimeout(() => finish(false), LOAD_TIMEOUT_MS);

    try {
      interstitial.load();
    } catch {
      finish(false);
    }
  });

  return loaded ? interstitial : null;
}

async function ensureSdk(
  mobileAds: typeof import('react-native-google-mobile-ads').default,
): Promise<void> {
  if (!sdkReady) {
    const pendingInit = (async () => {
      if (adsConfig.shouldUseTestAds()) {
        await mobileAds().setRequestConfiguration({
          testDeviceIdentifiers: ['EMULATOR'],
        });
      }
      await mobileAds().initialize();
    })();

    sdkReady = pendingInit.catch((error) => {
      sdkReady = null;
      throw error;
    });
  }

  await sdkReady;
}
