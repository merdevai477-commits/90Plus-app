import prisma from '../lib/prisma';
import { logger } from '../utils/logger';

export const DEFAULT_BROADCAST_CHANNELS: readonly string[] = [
  'beIN SPORTS 1',
  'beIN SPORTS 2',
  'beIN SPORTS 3',
  'beIN SPORTS 4',
  'beIN SPORTS 5',
  'beIN SPORTS 6',
  'beIN SPORTS 7',
  'beIN SPORTS 8',
  'beIN SPORTS 9',
  'beIN SPORTS XTRA 1',
  'beIN SPORTS XTRA 2',
  'beIN SPORTS XTRA 3',
  'beIN SPORTS 1 Premium',
  'beIN SPORTS 2 Premium',
  'beIN SPORTS 3 Premium',
  'beIN SPORTS English 1',
  'beIN SPORTS English 2',
  'beIN SPORTS 4K',
  'beIN SPORTS MAX 1',
  'beIN SPORTS MAX 2',
  'ON Time Sports 1',
  'ON Time Sports 2',
  'ON Sport 1',
  'ON Sport 2',
  'SSC 1',
  'SSC 2',
  'SSC 3',
  'SSC 4',
  'SSC 5',
  'SSC Extra 1',
  'SSC Extra 2',
  'Alkass 1',
  'Alkass 2',
  'Alkass 3',
  'Alkass 4',
  'Abu Dhabi Sports 1',
  'Abu Dhabi Sports 2',
  'Dubai Sports 1',
  'MBC Action',
  'Shahid',
  'Thmanyah',
];

export class BroadcastChannelError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function normalizeChannelName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Canonical fallback key so minor feed/dashboard naming differences
 * (e.g. "beIN Sport 1 HD" vs "beIN SPORTS 1") still match when only one is linked.
 */
function canonicalChannelKey(name: string): string {
  return normalizeChannelName(name)
    .replace(/\bsports\b/g, 'sport')
    .replace(/\b(hd|fhd|uhd|sd)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanChannelDisplayName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

export function validateChannelUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') {
    throw new BroadcastChannelError(400, 'الرابط يجب أن يكون نصاً');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 2048) {
    throw new BroadcastChannelError(400, 'الرابط طويل جداً');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BroadcastChannelError(400, 'صيغة الرابط غير صحيحة — يجب أن يبدأ بـ https:// أو http://');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BroadcastChannelError(400, 'الرابط يجب أن يبدأ بـ https:// أو http://');
  }
  return parsed.toString();
}

let defaultsSeeded = false;
let defaultsPromise: Promise<void> | null = null;
const seenDiscoveredChannels = new Set<string>();

type CachedLinkedChannel = {
  id: string;
  name: string;
  normalizedName: string;
  url: string;
};

type ActiveChannelsSnapshot = {
  byId: Map<string, CachedLinkedChannel>;
  byNorm: Map<string, CachedLinkedChannel>;
  byCanonical: Map<string, CachedLinkedChannel>;
  expiresAt: number;
};

const ACTIVE_CHANNELS_CACHE_TTL_MS = 30_000;
const BANNER_CACHE_TTL_MS = 30_000;

let activeChannelsCache: ActiveChannelsSnapshot | null = null;
let activeChannelsInflight: Promise<ActiveChannelsSnapshot> | null = null;

let bannerCache: { value: RedirectBannerConfig; expiresAt: number } | null = null;
let bannerInflight: Promise<RedirectBannerConfig> | null = null;

export function invalidateBroadcastChannelsCache(): void {
  activeChannelsCache = null;
}

export function invalidateRedirectBannerCache(): void {
  bannerCache = null;
}

async function getActiveChannelsSnapshot(): Promise<ActiveChannelsSnapshot> {
  const now = Date.now();
  if (activeChannelsCache && activeChannelsCache.expiresAt > now) {
    return activeChannelsCache;
  }
  if (activeChannelsInflight) {
    return activeChannelsInflight;
  }

  activeChannelsInflight = (async () => {
    const rows = await prisma.broadcastChannelLink.findMany({
      where: { url: { not: null } },
      select: {
        id: true,
        name: true,
        normalizedName: true,
        url: true,
      },
    });

    const byId = new Map<string, CachedLinkedChannel>();
    const byNorm = new Map<string, CachedLinkedChannel>();
    const byCanonical = new Map<string, CachedLinkedChannel>();

    for (const row of rows) {
      const trimmedUrl = (row.url ?? '').trim();
      if (!/^https?:\/\//i.test(trimmedUrl)) continue;
      const entry: CachedLinkedChannel = {
        id: row.id,
        name: row.name,
        normalizedName: row.normalizedName,
        url: trimmedUrl,
      };
      byId.set(entry.id, entry);
      byNorm.set(entry.normalizedName, entry);
      const canon = canonicalChannelKey(entry.normalizedName);
      if (canon && !byCanonical.has(canon)) {
        byCanonical.set(canon, entry);
      }
    }

    const snapshot: ActiveChannelsSnapshot = {
      byId,
      byNorm,
      byCanonical,
      expiresAt: Date.now() + ACTIVE_CHANNELS_CACHE_TTL_MS,
    };
    activeChannelsCache = snapshot;
    return snapshot;
  })().finally(() => {
    activeChannelsInflight = null;
  });

  return activeChannelsInflight;
}

export async function ensureDefaultBroadcastChannels(): Promise<void> {
  if (defaultsSeeded) return;
  if (defaultsPromise) return defaultsPromise;

  defaultsPromise = (async () => {
    try {
      const data = DEFAULT_BROADCAST_CHANNELS.map((name) => ({
        name,
        normalizedName: normalizeChannelName(name),
        url: null,
        isDefault: true,
      }));
      await prisma.broadcastChannelLink.createMany({
        data,
        skipDuplicates: true,
      });
      for (const item of data) {
        seenDiscoveredChannels.add(item.normalizedName);
      }
      defaultsSeeded = true;
    } catch (err) {
      logger.warn('[BroadcastChannels] Failed to seed default channels:', err);
    } finally {
      defaultsPromise = null;
    }
  })();

  return defaultsPromise;
}

/**
 * Fire-and-forget registration of channel names seen in live match feeds so they
 * appear automatically in the dashboard with an empty URL input ready to fill.
 */
export function recordDiscoveredBroadcastChannels(names?: readonly string[] | null): void {
  if (!Array.isArray(names) || names.length === 0) return;

  const toInsert: Array<{ name: string; normalizedName: string; url: null; isDefault: false }> = [];
  for (const raw of names) {
    const clean = cleanChannelDisplayName(String(raw ?? ''));
    if (!clean || clean.length > 120) continue;
    const normalizedName = normalizeChannelName(clean);
    if (!normalizedName || seenDiscoveredChannels.has(normalizedName)) continue;
    seenDiscoveredChannels.add(normalizedName);
    toInsert.push({ name: clean, normalizedName, url: null, isDefault: false });
  }

  if (toInsert.length === 0) return;

  void prisma.broadcastChannelLink
    .createMany({
      data: toInsert,
      skipDuplicates: true,
    })
    .catch((err) => {
      // Allow retry later if DB was transiently unavailable
      for (const item of toInsert) {
        seenDiscoveredChannels.delete(item.normalizedName);
      }
      logger.debug('[BroadcastChannels] Auto-discover insert skipped:', err?.message ?? err);
    });
}

export async function listBroadcastChannels() {
  await ensureDefaultBroadcastChannels();
  return prisma.broadcastChannelLink.findMany({
    orderBy: [{ name: 'asc' }],
    select: {
      id: true,
      name: true,
      normalizedName: true,
      url: true,
      isDefault: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

export async function upsertBroadcastChannel(nameRaw: unknown, urlRaw?: unknown) {
  if (typeof nameRaw !== 'string') {
    throw new BroadcastChannelError(400, 'اسم القناة مطلوب');
  }
  const name = cleanChannelDisplayName(nameRaw);
  if (!name || name.length > 120) {
    throw new BroadcastChannelError(400, 'اسم القناة يجب أن يكون بين 1 و 120 حرفاً');
  }
  const normalizedName = normalizeChannelName(name);
  const url = validateChannelUrl(urlRaw);

  const row = await prisma.broadcastChannelLink.upsert({
    where: { normalizedName },
    create: {
      name,
      normalizedName,
      url,
      isDefault: false,
    },
    update: {
      name,
      url,
    },
    select: {
      id: true,
      name: true,
      normalizedName: true,
      url: true,
      isDefault: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  seenDiscoveredChannels.add(normalizedName);
  invalidateBroadcastChannelsCache();
  return row;
}

export async function updateBroadcastChannelUrl(id: string, urlRaw: unknown) {
  const existing = await prisma.broadcastChannelLink.findUnique({ where: { id } });
  if (!existing) {
    throw new BroadcastChannelError(404, 'القناة غير موجودة');
  }
  const url = validateChannelUrl(urlRaw);
  const updated = await prisma.broadcastChannelLink.update({
    where: { id },
    data: { url },
    select: {
      id: true,
      name: true,
      normalizedName: true,
      url: true,
      isDefault: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  invalidateBroadcastChannelsCache();
  return updated;
}

export async function deleteBroadcastChannel(id: string): Promise<void> {
  const existing = await prisma.broadcastChannelLink.findUnique({ where: { id } });
  if (!existing) {
    throw new BroadcastChannelError(404, 'القناة غير موجودة');
  }
  await prisma.broadcastChannelLink.delete({ where: { id } });
  seenDiscoveredChannels.delete(existing.normalizedName);
  invalidateBroadcastChannelsCache();
}

export type ChannelCheckResult = {
  hasLink: boolean;
  channelId: string | null;
  redirectPath: string | null;
};

export async function checkBroadcastChannels(
  names: string[],
): Promise<Record<string, ChannelCheckResult>> {
  const result: Record<string, ChannelCheckResult> = {};
  const normalizedPairs: Array<{ original: string; normalized: string }> = [];
  const uniqueNormalized = new Set<string>();

  for (const raw of names) {
    const clean = cleanChannelDisplayName(raw);
    if (!clean) continue;
    const normalized = normalizeChannelName(clean);
    normalizedPairs.push({ original: clean, normalized });
    uniqueNormalized.add(normalized);
  }

  if (uniqueNormalized.size === 0) return result;

  const { byNorm, byCanonical } = await getActiveChannelsSnapshot();

  for (const { original, normalized } of normalizedPairs) {
    const match = byNorm.get(normalized) ?? byCanonical.get(canonicalChannelKey(normalized));
    const hasLink = Boolean(match);
    result[original] = {
      hasLink,
      channelId: hasLink && match ? match.id : null,
      redirectPath: hasLink && match ? `/go/channel?id=${encodeURIComponent(match.id)}` : null,
    };
  }

  return result;
}

export async function resolveBroadcastChannelForRedirect(opts: {
  id?: string | null;
  name?: string | null;
}): Promise<{ id: string; name: string; url: string } | null> {
  const id = (opts.id ?? '').trim();
  const name = (opts.name ?? '').trim();
  if (!id && !name) return null;

  const { byId, byNorm, byCanonical } = await getActiveChannelsSnapshot();

  let match: CachedLinkedChannel | undefined;
  if (id) {
    match = byId.get(id);
  } else if (name) {
    const norm = normalizeChannelName(name);
    match = byNorm.get(norm) ?? byCanonical.get(canonicalChannelKey(norm));
  }

  if (!match) return null;
  return { id: match.id, name: match.name, url: match.url };
}

export type RedirectBannerMode = 'code' | 'image';

export type RedirectBannerConfig = {
  enabled: boolean;
  mode: RedirectBannerMode;
  htmlCode: string;
  imageUrl: string;
  clickUrl: string;
  updatedAt: string | null;
};

const DEFAULT_BANNER_CONFIG: RedirectBannerConfig = {
  enabled: false,
  mode: 'code',
  htmlCode: '',
  imageUrl: '',
  clickUrl: '',
  updatedAt: null,
};

export async function getRedirectBannerConfig(): Promise<RedirectBannerConfig> {
  const now = Date.now();
  if (bannerCache && bannerCache.expiresAt > now) {
    return bannerCache.value;
  }
  if (bannerInflight) {
    return bannerInflight;
  }

  bannerInflight = (async () => {
    try {
      const row = await prisma.channelRedirectBanner.findUnique({
        where: { id: 'default' },
      });
      const value: RedirectBannerConfig = !row
        ? { ...DEFAULT_BANNER_CONFIG }
        : {
            enabled: Boolean(row.enabled),
            mode: row.mode === 'image' ? 'image' : 'code',
            htmlCode: row.htmlCode ?? '',
            imageUrl: row.imageUrl ?? '',
            clickUrl: row.clickUrl ?? '',
            updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
          };
      bannerCache = { value, expiresAt: Date.now() + BANNER_CACHE_TTL_MS };
      return value;
    } catch (err) {
      logger.warn('[BroadcastChannels] Failed to load redirect banner config:', err);
      return { ...DEFAULT_BANNER_CONFIG };
    }
  })().finally(() => {
    bannerInflight = null;
  });

  return bannerInflight;
}

export async function saveRedirectBannerConfig(input: {
  enabled?: unknown;
  mode?: unknown;
  htmlCode?: unknown;
  imageUrl?: unknown;
  clickUrl?: unknown;
}): Promise<RedirectBannerConfig> {
  const enabled = Boolean(input.enabled);
  const mode: RedirectBannerMode = input.mode === 'image' ? 'image' : 'code';

  const htmlCodeRaw = typeof input.htmlCode === 'string' ? input.htmlCode.trim() : '';
  if (htmlCodeRaw.length > 20000) {
    throw new BroadcastChannelError(400, 'كود الإعلان طويل جداً (الحد الأقصى 20,000 حرف)');
  }

  const imageUrl = validateChannelUrl(input.imageUrl);
  const clickUrl = validateChannelUrl(input.clickUrl);

  if (enabled && mode === 'image' && !imageUrl) {
    throw new BroadcastChannelError(400, 'يرجى إدخال رابط صورة البانر عند تفعيل وضع الصورة');
  }
  if (enabled && mode === 'code' && !htmlCodeRaw) {
    throw new BroadcastChannelError(400, 'يرجى إدخال كود الإعلان عند تفعيل وضع الكود');
  }

  const row = await prisma.channelRedirectBanner.upsert({
    where: { id: 'default' },
    create: {
      id: 'default',
      enabled,
      mode,
      htmlCode: htmlCodeRaw || null,
      imageUrl,
      clickUrl,
    },
    update: {
      enabled,
      mode,
      htmlCode: htmlCodeRaw || null,
      imageUrl,
      clickUrl,
    },
  });

  const saved: RedirectBannerConfig = {
    enabled: Boolean(row.enabled),
    mode: row.mode === 'image' ? 'image' : 'code',
    htmlCode: row.htmlCode ?? '',
    imageUrl: row.imageUrl ?? '',
    clickUrl: row.clickUrl ?? '',
    updatedAt: row.updatedAt.toISOString(),
  };
  bannerCache = { value: saved, expiresAt: Date.now() + BANNER_CACHE_TTL_MS };
  return saved;
}
