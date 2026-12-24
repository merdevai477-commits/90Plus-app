import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApiUrl } from '../config/api.config';
import type { AuctionPlayer } from '../components/player-auction/auctionTypes';

export const DAILY_AUCTION_LIMIT = 10;
const DAILY_LIMIT_STORAGE_PREFIX = 'player-auction:daily-count:';

function localTodayKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export async function getDailyAuctionUsage(token?: string | null): Promise<{
  played: number;
  remaining: number;
  limit: number;
}> {
  if (token) {
    try {
      const res = await fetch(`${getApiUrl()}/player-auction/daily-usage`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      });
      if (res.ok) {
        const json = (await res.json()) as {
          data?: { played: number; remaining: number; limit: number };
        };
        if (json?.data && typeof json.data.remaining === 'number') {
          return json.data;
        }
      }
    } catch {
      // Fallback to local count if offline
    }
  }
  try {
    const raw = await AsyncStorage.getItem(`${DAILY_LIMIT_STORAGE_PREFIX}${localTodayKey()}`);
    const played = Math.max(0, Number.parseInt(raw ?? '0', 10) || 0);
    return {
      played,
      remaining: Math.max(0, DAILY_AUCTION_LIMIT - played),
      limit: DAILY_AUCTION_LIMIT,
    };
  } catch {
    return { played: 0, remaining: DAILY_AUCTION_LIMIT, limit: DAILY_AUCTION_LIMIT };
  }
}

export async function recordDailyAuctionPlay(): Promise<{
  played: number;
  remaining: number;
}> {
  const current = await getDailyAuctionUsage();
  const nextPlayed = current.played + 1;
  try {
    await AsyncStorage.setItem(
      `${DAILY_LIMIT_STORAGE_PREFIX}${localTodayKey()}`,
      String(nextPlayed),
    );
  } catch {
    // Non-fatal storage error
  }
  return {
    played: nextPlayed,
    remaining: Math.max(0, DAILY_AUCTION_LIMIT - nextPlayed),
  };
}

export interface BackendAuctionMatch {
  id: string;
  fixtureId: number;
  homeTeamId: number;
  awayTeamId: number;
  homeName: string;
  awayName: string;
  homeLogo: string | null;
  awayLogo: string | null;
  kickoffAt: string;
  leagueId: number;
  leagueName: string;
  status: string;
}

export async function fetchTodayAuctionMatches(
  lang: 'ar' | 'en' = 'ar',
): Promise<BackendAuctionMatch[]> {
  try {
    const res = await fetch(`${getApiUrl()}/player-auction/matches?lang=${lang}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      success?: boolean;
      data?: { matches?: BackendAuctionMatch[] };
    };
    return Array.isArray(json?.data?.matches) ? json.data.matches : [];
  } catch {
    return [];
  }
}

export async function fetchAuctionMatchPlayers(params: {
  fixtureId: string | number;
  homeTeamId?: number;
  awayTeamId?: number;
  homeName?: string;
  awayName?: string;
  lang?: 'ar' | 'en';
}): Promise<AuctionPlayer[]> {
  try {
    const qs = new URLSearchParams();
    if (params.homeTeamId) qs.set('homeTeamId', String(params.homeTeamId));
    if (params.awayTeamId) qs.set('awayTeamId', String(params.awayTeamId));
    if (params.homeName) qs.set('homeName', params.homeName);
    if (params.awayName) qs.set('awayName', params.awayName);
    qs.set('lang', params.lang ?? 'ar');

    const res = await fetch(
      `${getApiUrl()}/player-auction/matches/${encodeURIComponent(String(params.fixtureId))}/players?${qs.toString()}`,
      {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      },
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      success?: boolean;
      data?: { players?: AuctionPlayer[] };
    };
    return Array.isArray(json?.data?.players) ? json.data.players : [];
  } catch {
    return [];
  }
}

export interface AuctionAiAnalysis {
  summary: string;
  userStrength: string;
  userWeakness: string;
  mvpReason: string;
  userTacticalTag: string;
  opponentTacticalTag: string;
  aiPowered: boolean;
}

export async function requestAuctionAiAnalysis(params: {
  userPlayers: AuctionPlayer[];
  opponentPlayers: AuctionPlayer[];
  userScore: number;
  opponentScore: number;
  userBudget: number;
  opponentBudget: number;
  opponentName: string;
  lang: 'ar' | 'en';
}): Promise<AuctionAiAnalysis | null> {
  try {
    const res = await fetch(`${getApiUrl()}/player-auction/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userPlayers: params.userPlayers.map((p) => ({
          name: params.lang === 'ar' ? p.nameAr : p.name,
          position: p.position,
          group: p.group,
          rating: p.rating,
        })),
        opponentPlayers: params.opponentPlayers.map((p) => ({
          name: params.lang === 'ar' ? p.nameAr : p.name,
          position: p.position,
          group: p.group,
          rating: p.rating,
        })),
        userScore: params.userScore,
        opponentScore: params.opponentScore,
        userBudget: params.userBudget,
        opponentBudget: params.opponentBudget,
        opponentName: params.opponentName,
        lang: params.lang,
      }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { success?: boolean; data?: AuctionAiAnalysis };
    return json?.data ?? null;
  } catch {
    return null;
  }
}

// ============================================================================
// Private Auction Rooms API
// ============================================================================

export type AuctionRoomStatus = 'waiting' | 'ready' | 'started';

export interface AuctionRoomTeam {
  id: number;
  name: string;
  logo: string | null;
}

export interface AuctionRoomParticipant {
  userId: string;
  name: string;
  avatar: string | null;
  ready: boolean;
}

export interface AuctionRoomDTO {
  code: string;
  status: AuctionRoomStatus;
  homeTeam: AuctionRoomTeam;
  awayTeam: AuctionRoomTeam;
  budgetMillions: 100 | 200 | 300;
  durationMinutes: 1 | 2 | 3;
  host: AuctionRoomParticipant;
  guest: AuctionRoomParticipant | null;
  createdAt: string;
}

export async function createAuctionRoomApi(params: {
  hostUserId: string;
  hostName: string;
  hostAvatar?: string | null;
  homeTeam: AuctionRoomTeam;
  awayTeam: AuctionRoomTeam;
  budgetMillions: 100 | 200 | 300;
  durationMinutes: 1 | 2 | 3;
}): Promise<AuctionRoomDTO | null> {
  try {
    const res = await fetch(`${getApiUrl()}/player-auction/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { room?: AuctionRoomDTO } };
    return json?.data?.room ?? null;
  } catch {
    return null;
  }
}

export async function getAuctionRoomApi(code: string): Promise<AuctionRoomDTO | null> {
  try {
    const clean = code.replace(/^#/, '').trim().toUpperCase();
    const res = await fetch(`${getApiUrl()}/player-auction/rooms/${encodeURIComponent(clean)}`);
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { room?: AuctionRoomDTO } };
    return json?.data?.room ?? null;
  } catch {
    return null;
  }
}

export async function joinAuctionRoomApi(
  code: string,
  guest: { userId: string; name: string; avatar?: string | null },
): Promise<AuctionRoomDTO | null> {
  try {
    const clean = code.replace(/^#/, '').trim().toUpperCase();
    const res = await fetch(
      `${getApiUrl()}/player-auction/rooms/${encodeURIComponent(clean)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(guest),
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { room?: AuctionRoomDTO } };
    return json?.data?.room ?? null;
  } catch {
    return null;
  }
}

export async function readyAuctionRoomApi(
  code: string,
  userId: string,
): Promise<AuctionRoomDTO | null> {
  try {
    const clean = code.replace(/^#/, '').trim().toUpperCase();
    const res = await fetch(
      `${getApiUrl()}/player-auction/rooms/${encodeURIComponent(clean)}/ready`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { room?: AuctionRoomDTO } };
    return json?.data?.room ?? null;
  } catch {
    return null;
  }
}

export async function startAuctionRoomApi(
  code: string,
  userId: string,
): Promise<AuctionRoomDTO | null> {
  try {
    const clean = code.replace(/^#/, '').trim().toUpperCase();
    const res = await fetch(
      `${getApiUrl()}/player-auction/rooms/${encodeURIComponent(clean)}/start`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { room?: AuctionRoomDTO } };
    return json?.data?.room ?? null;
  } catch {
    return null;
  }
}

// ============================================================================
// Leaderboard & Match Completion (Win = 3 pts, Draw = 1 pt, Loss = 0 pts)
// ============================================================================

export interface AuctionLeaderboardEntry {
  rank: number;
  userId: string;
  displayName: string;
  avatar: string | null;
  points: number;
  wins: number;
  draws: number;
  losses: number;
  matchesPlayed: number;
  goalsFor: number;
  goalsAgainst: number;
}

export interface AuctionLeaderboardResponse {
  entries: AuctionLeaderboardEntry[];
  me: AuctionLeaderboardEntry | null;
}

export async function fetchAuctionLeaderboard(
  userId?: string,
): Promise<AuctionLeaderboardResponse | null> {
  try {
    const qs = userId ? `?userId=${encodeURIComponent(userId)}` : '';
    const res = await fetch(`${getApiUrl()}/player-auction/leaderboard${qs}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: AuctionLeaderboardResponse };
    return json?.data ?? null;
  } catch {
    return null;
  }
}

export async function recordAuctionCompleteApi(
  params: {
    sessionId?: string;
    displayName?: string;
    avatar?: string | null;
    opponentId?: string;
    opponentName: string;
    opponentType: 'ai' | 'real';
    userScore: number;
    opponentScore: number;
    matchTitle?: string;
  },
  token?: string | null,
): Promise<{
  outcome: 'win' | 'draw' | 'loss';
  pointsAwarded: number;
  xpAwarded?: number;
  coinsAwarded?: number;
} | null> {
  if (!token) return null;
  try {
    const res = await fetch(`${getApiUrl()}/player-auction/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(params),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: {
        outcome: 'win' | 'draw' | 'loss';
        pointsAwarded: number;
        xpAwarded?: number;
        coinsAwarded?: number;
      };
    };
    return json?.data ?? null;
  } catch {
    return null;
  }
}
