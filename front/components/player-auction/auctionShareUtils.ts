import type { RefObject } from 'react';
import { Platform, Share, type View } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';

import type { AuctionPlayer } from './auctionTypes';

/**
 * Captures a React Native View as a temporary PNG file on disk using Skia's
 * `makeImageFromView` (already installed in this app). Returns the local file URI
 * or null if capture isn't supported in the current environment (e.g. Jest/web).
 */
export async function captureFormationSnapshot(
  viewRef: RefObject<View | null>,
): Promise<{ fileUri: string; base64: string } | null> {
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
    return { fileUri, base64 };
  } catch {
    return null;
  }
}

export async function captureFormationImage(
  viewRef: RefObject<View | null>,
): Promise<string | null> {
  const res = await captureFormationSnapshot(viewRef);
  return res?.fileUri ?? null;
}

/**
 * Downloads the captured formation PNG directly to the phone's Photo Gallery
 * using `expo-media-library`, falling back to Android SAF or the native Share sheet.
 */
export async function downloadFormationImage(
  viewRef: RefObject<View | null>,
  shareMessage: string,
): Promise<'saved' | 'shared' | 'failed'> {
  const snap = await captureFormationSnapshot(viewRef);
  if (!snap) return 'failed';

  try {
    const MediaLibrary = await import('expo-media-library');
    if (
      typeof MediaLibrary.requestPermissionsAsync === 'function' &&
      typeof MediaLibrary.saveToLibraryAsync === 'function'
    ) {
      const { status } = await MediaLibrary.requestPermissionsAsync(true);
      if (status === 'granted') {
        await MediaLibrary.saveToLibraryAsync(snap.fileUri);
        return 'saved';
      }
    }
  } catch {
    // Native module not in current binary or permission unavailable — fall back below
  }

  if (Platform.OS === 'android') {
    try {
      const saf = (
        FileSystem as unknown as {
          StorageAccessFramework?: {
            requestDirectoryPermissionsAsync: () => Promise<{ granted: boolean; directoryUri?: string }>;
            createFileAsync: (dirUri: string, fileName: string, mimeType: string) => Promise<string>;
          };
        }
      ).StorageAccessFramework;

      if (saf && typeof saf.requestDirectoryPermissionsAsync === 'function') {
        const perm = await saf.requestDirectoryPermissionsAsync();
        if (perm.granted && perm.directoryUri) {
          const destUri = await saf.createFileAsync(
            perm.directoryUri,
            `90plus-auction-xi-${Date.now()}.png`,
            'image/png',
          );
          await FileSystem.writeAsStringAsync(destUri, snap.base64, {
            encoding: 'base64' as never,
          });
          return 'saved';
        }
      }
    } catch {
      // Fallback to native share sheet below
    }
  }

  const shared = await shareFormationNatively({
    fileUri: snap.fileUri,
    message: shareMessage,
  });
  return shared ? 'shared' : 'failed';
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
