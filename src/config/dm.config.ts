/**
 * Direct Messages (DM) — all tunables, limits, windows, room helpers, and Redis keys.
 */

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export const DM_ALLOWED_REACTIONS = ['❤️', '😂', '😮', '😢', '🔥', '👍'] as const;
export const DM_ALLOWED_REACTIONS_SET = new Set<string>(DM_ALLOWED_REACTIONS);

export const DM_REPORT_REASONS = ['harassment', 'spam', 'impersonation', 'scam'] as const;

export const DM_CONFIG = {
  namespace: '/dm',
  userRoomPrefix: 'dm-user:',
  convRoomPrefix: 'dm-conv:',

  maxMessageLength: envInt('DM_MAX_MESSAGE_LENGTH', 4000, 100, 10000),
  defaultMessagesPageSize: 30,
  maxMessagesPageSize: 50,
  defaultInboxPageSize: 20,
  maxInboxPageSize: 50,
  defaultQuoteJumpRadius: 15,
  maxQuoteJumpRadius: 25,
  maxPresenceBatchSize: 50,

  editWindowMs: envInt('DM_EDIT_WINDOW_MS', 15 * 60 * 1000, 60_000, 24 * 3600 * 1000),
  deleteWindowMs: envInt('DM_DELETE_WINDOW_MS', 60 * 60 * 1000, 60_000, 7 * 24 * 3600 * 1000),
  deletedRetentionDays: envInt('DM_DELETED_RETENTION_DAYS', 30, 1, 365),

  // Rate limits
  sendPerMin: envInt('DM_SEND_PER_MIN', 20, 5, 200),
  sendBurstCount: envInt('DM_SEND_BURST_COUNT', 5, 1, 50),
  sendBurstWindowSec: envInt('DM_SEND_BURST_WINDOW_SEC', 10, 1, 60),
  duplicateFloodSec: envInt('DM_DUPLICATE_FLOOD_SEC', 30, 5, 300),
  newConvPerHour: envInt('DM_NEW_CONV_PER_HOUR', 15, 2, 200),
  reactPerMin: envInt('DM_REACT_PER_MIN', 30, 5, 300),
  mutatePerMin: envInt('DM_MUTATE_PER_MIN', 20, 5, 200),
  reportPerHour: envInt('DM_REPORT_PER_HOUR', 8, 1, 50),
  typingMinIntervalMs: 1500,
  typingPerMin: 40,
  typingTtlSec: 5,
  ipConnectPerMin: envInt('DM_IP_CONNECT_PER_MIN', 30, 5, 300),

  // Presence
  presenceTtlMs: 60_000,
  presenceKeyTtlSec: 90,
  lastSeenThrottleSec: 30,

  // Push
  pushBodyPreviewLength: 120,
  pushChannelId: 'dm',

  // Groups
  maxGroupMembers: 200,
  maxGroupAdmins: 3, // OWNER + up to 2 ADMINs (3 total admins)
  maxGroupTitleLength: 80,
  maxGroupDescriptionLength: 300,
  inviteLinkPrefix: 'https://90plus.pro/messages/join/',
} as const;

export function dmUserRoom(userId: string): string {
  return `${DM_CONFIG.userRoomPrefix}${userId}`;
}

export function dmConvRoom(conversationId: string): string {
  return `${DM_CONFIG.convRoomPrefix}${conversationId}`;
}

export function buildDirectKey(userIdA: string, userIdB: string): string {
  return userIdA < userIdB ? `${userIdA}:${userIdB}` : `${userIdB}:${userIdA}`;
}

export const DM_REDIS_KEYS = {
  rlSendMin: (userId: string) => `dm:rl:send:min:${userId}`,
  rlSendBurst: (userId: string) => `dm:rl:send:burst:${userId}`,
  rlFlood: (userId: string, convId: string) => `dm:flood:${userId}:${convId}`,
  rlNewConv: (userId: string) => `dm:rl:newconv:${userId}`,
  rlReact: (userId: string) => `dm:rl:react:${userId}`,
  rlMutate: (userId: string) => `dm:rl:mutate:${userId}`,
  rlReport: (userId: string) => `dm:rl:report:${userId}`,
  rlTypingCooldown: (userId: string, convId: string) => `dm:rl:typing:${userId}:${convId}`,
  rlTypingMin: (userId: string) => `dm:rl:typing:min:${userId}`,
  rlIpConnect: (ip: string) => `dm:rl:ip-connect:${ip}`,

  presenceUser: (userId: string) => `dm:presence:user:${userId}`,
  presenceConv: (convId: string) => `dm:presence:conv:${convId}`,
  presenceUserConvs: (userId: string) => `dm:presence:uconvs:${userId}`,
  lastSeenThrottle: (userId: string) => `dm:lastseen:throttle:${userId}`,
  typingState: (convId: string, userId: string) => `dm:typing:${convId}:${userId}`,
  purgeCronLock: () => 'dm:cron:purge-deleted:lock',
} as const;
