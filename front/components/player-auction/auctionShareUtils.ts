import type { RefObject } from 'react';
import { Platform, Share, type View } from 'react-native';
import * as FileSystem from 'expo-file-system';

import type { AuctionPlayer } from './auctionTypes';

/**
 * Captures a React Native View as a temporary PNG file on disk using Skia's
 * `makeImageFromView` (already installed in this app). Returns the local file URI
 * or null if capture isn't supported in the current environment (e.g. Jest/web).
 */
export async function captureFormationImage(
  viewRef: RefObject<View | null>,
): Promise<string | null> {
  if (Platform.OS === 'web' || !viewRef.current) return null;

  try {
    const skia = await import('@shopify/react-native-skia');
    if (typeof skia.makeImageFromView !== 'function') return null;

    const snapshot = await skia.makeImageFromView(viewRef);
    if (!snapshot) return null;

    const base64 = snapshot.encodeToBase64();
    if (!base64) return null;

    const cacheDir =
      (FileSystem as unknown as { cacheDirectory?: string | null }).cacheDirectory ??
      (FileSystem as unknown as { documentDirectory?: string | null }).documentDirectory;
    if (!cacheDir) return null;

    const fileUri = `${cacheDir}ai-auction-lineup-${Date.now()}.png`;
    await FileSystem.writeAsStringAsync(fileUri, base64, {
      encoding: 'base64' as never,
    });
    return fileUri;
  } catch {
    return null;
  }
}

export function buildFormationShareText(params: {
  squad: AuctionPlayer[];
  matchTitle: string;
  scoreLabel: string;
  isAr: boolean;
}): string {
  const { squad, matchTitle, scoreLabel, isAr } = params;
  const names = squad
    .slice(0, 11)
    .map((p) => `${p.position}: ${isAr ? p.nameAr : p.name}`)
    .join(' • ');

  if (isAr) {
    return `تشكيلتي في AI Auction (${matchTitle})\nالنتيجة: ${scoreLabel}\n${names}\n#90Plus #AiAuction`;
  }
  return `My AI Auction XI (${matchTitle})\nScore: ${scoreLabel}\n${names}\n#90Plus #AiAuction`;
}

export async function shareFormationNatively(params: {
  fileUri: string | null;
  message: string;
}): Promise<boolean> {
  try {
    await Share.share(
      params.fileUri
        ? { url: params.fileUri, message: params.message }
        : { message: params.message },
    );
    return true;
  } catch {
    return false;
  }
}
