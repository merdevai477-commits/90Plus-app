import { getApiUrl } from '../config/api.config';

export type BroadcastChannelCheck = {
  hasLink: boolean;
  channelId: string | null;
  redirectPath: string | null;
  redirectUrl: string | null;
};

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

export async function checkBroadcastChannels(
  names: string[],
): Promise<Record<string, BroadcastChannelCheck>> {
  const cleaned = Array.from(
    new Set(names.map((n) => n.trim()).filter(Boolean)),
  ).slice(0, 20);
  if (!cleaned.length) return {};

  const apiUrl = getApiUrl().replace(/\/+$/, '');
  const qs = `names=${encodeURIComponent(cleaned.join('||'))}`;
  const response = await fetch(`${apiUrl}/app/broadcast-channels/check?${qs}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) return {};
  const json = await response.json();
  const rawChannels = json?.data?.channels;
  if (!rawChannels || typeof rawChannels !== 'object') return {};

  const result: Record<string, BroadcastChannelCheck> = {};
  for (const [name, entry] of Object.entries(rawChannels)) {
    const item = entry as {
      hasLink?: boolean;
      channelId?: string | null;
      redirectPath?: string | null;
    };
    const hasLink = Boolean(item?.hasLink && item?.redirectPath);
    result[name] = {
      hasLink,
      channelId: hasLink ? (item.channelId ?? null) : null,
      redirectPath: hasLink ? (item.redirectPath ?? null) : null,
      redirectUrl: hasLink ? resolveRedirectUrl(item.redirectPath) : null,
    };
  }
  return result;
}

export async function checkSingleBroadcastChannel(
  name: string,
): Promise<BroadcastChannelCheck> {
  const clean = name.trim();
  if (!clean) {
    return { hasLink: false, channelId: null, redirectPath: null, redirectUrl: null };
  }
  const map = await checkBroadcastChannels([clean]);
  return (
    map[clean] ?? {
      hasLink: false,
      channelId: null,
      redirectPath: null,
      redirectUrl: null,
    }
  );
}
