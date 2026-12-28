import { getApiUrl } from '../config/api.config';

export type BroadcastChannelCheck = {
  hasLink: boolean;
  channelId: string | null;
  redirectPath: string | null;
  redirectUrl: string | null;
};

const EMPTY_CHECK: BroadcastChannelCheck = {
  hasLink: false,
  channelId: null,
  redirectPath: null,
  redirectUrl: null,
};

const CLIENT_CACHE_TTL_MS = 45_000;
const CHECK_TIMEOUT_MS = 3_500;
const TAP_VERIFY_TIMEOUT_MS = 2_500;

const channelCache = new Map<string, { value: BroadcastChannelCheck; expiresAt: number }>();
const inflightRequests = new Map<string, Promise<Record<string, BroadcastChannelCheck>>>();

function getSiteOrigin(): string {
  const apiUrl = (getApiUrl() || 'https://90plus.pro/api').trim();
  const match = apiUrl.match(/^(https?:\/\/[^/]+)/i);
  if (match?.[1]) return match[1];
  return apiUrl.replace(/\/api\/?$/i, '').replace(/\/+$/, '') || 'https://90plus.pro';
}

function resolveRedirectUrl(redirectPath?: string | null): string | null {
  if (!redirectPath) return null;
  if (/^https?:\/\//i.test(redirectPath)) return redirectPath;
  const origin = getSiteOrigin().replace(/\/+$/, '');
  const path = redirectPath.startsWith('/') ? redirectPath : `/${redirectPath}`;
  return `${origin}${path}`;
}

function getCachedEntry(name: string): BroadcastChannelCheck | null {
  const hit = channelCache.get(name);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    channelCache.delete(name);
    return null;
  }
  return hit.value;
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function checkBroadcastChannels(
  names: string[],
  opts?: { forceRefresh?: boolean; timeoutMs?: number },
): Promise<Record<string, BroadcastChannelCheck>> {
  const cleaned = Array.from(
    new Set(names.map((n) => n.trim()).filter(Boolean)),
  ).slice(0, 20);
  if (!cleaned.length) return {};

  const forceRefresh = Boolean(opts?.forceRefresh);
  const result: Record<string, BroadcastChannelCheck> = {};
  const toFetch: string[] = [];

  for (const name of cleaned) {
    const cached = !forceRefresh ? getCachedEntry(name) : null;
    if (cached) {
      result[name] = cached;
    } else {
      toFetch.push(name);
    }
  }

  if (toFetch.length === 0) return result;

  const key = toFetch.slice().sort().join('||');
  const timeoutMs = opts?.timeoutMs ?? CHECK_TIMEOUT_MS;

  let req = !forceRefresh ? inflightRequests.get(key) : undefined;
  if (!req) {
    req = (async () => {
      const apiUrl = getApiUrl().replace(/\/+$/, '');
      const qs = `names=${encodeURIComponent(toFetch.join('||'))}`;
      const response = await fetchWithTimeout(
        `${apiUrl}/app/broadcast-channels/check?${qs}`,
        timeoutMs,
      );
      if (!response.ok) return {};
      const json = await response.json();
      const rawChannels = json?.data?.channels;
      if (!rawChannels || typeof rawChannels !== 'object') return {};

      const fetched: Record<string, BroadcastChannelCheck> = {};
      const expiresAt = Date.now() + CLIENT_CACHE_TTL_MS;
      for (const name of toFetch) {
        const item = rawChannels[name] as
          | { hasLink?: boolean; channelId?: string | null; redirectPath?: string | null }
          | undefined;
        const hasLink = Boolean(item?.hasLink && item?.redirectPath);
        const entry: BroadcastChannelCheck = {
          hasLink,
          channelId: hasLink ? (item?.channelId ?? null) : null,
          redirectPath: hasLink ? (item?.redirectPath ?? null) : null,
          redirectUrl: hasLink ? resolveRedirectUrl(item?.redirectPath) : null,
        };
        fetched[name] = entry;
        channelCache.set(name, { value: entry, expiresAt });
      }
      return fetched;
    })().finally(() => {
      if (inflightRequests.get(key) === req) {
        inflightRequests.delete(key);
      }
    });

    if (!forceRefresh) {
      inflightRequests.set(key, req);
    }
  }

  const fetched = await req;
  for (const name of toFetch) {
    result[name] = fetched[name] ?? EMPTY_CHECK;
  }
  return result;
}

export async function checkSingleBroadcastChannel(
  name: string,
): Promise<BroadcastChannelCheck> {
  const clean = name.trim();
  if (!clean) return EMPTY_CHECK;
  const cached = getCachedEntry(clean);
  try {
    const map = await checkBroadcastChannels([clean], {
      forceRefresh: true,
      timeoutMs: TAP_VERIFY_TIMEOUT_MS,
    });
    return map[clean] ?? EMPTY_CHECK;
  } catch {
    // Graceful fallback on transient timeout: `/go/channel` still validates live on the server.
    return cached ?? EMPTY_CHECK;
  }
}
