import { z } from 'zod';
import { DM_ALLOWED_REACTIONS, DM_CONFIG, DM_REPORT_REASONS } from '../../config/dm.config';
import { DmError } from './dm.types';

export const uuidSchema = z.string().uuid();

export const conversationIdParamSchema = z.object({
  conversationId: z.string().uuid(),
});

export const messageIdParamSchema = z.object({
  messageId: z.string().uuid(),
});

export const aroundMessageParamsSchema = z.object({
  conversationId: z.string().uuid(),
  messageId: z.string().uuid(),
});

export const createConversationSchema = z.object({
  targetUserId: z.string().uuid(),
});

export const inboxQuerySchema = z
  .object({
    filter: z.enum(['all', 'unread', 'archived', 'blocked']).optional().default('all'),
    cursor: z.string().min(1).max(512).optional(),
    updatedAfter: z.string().datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(DM_CONFIG.maxInboxPageSize).optional(),
  })
  .refine((v) => !(v.cursor && v.updatedAfter), {
    message: 'cursor and updatedAfter are mutually exclusive',
  });

export const messagesQuerySchema = z
  .object({
    before: z.coerce.number().int().min(1).optional(),
    after: z.coerce.number().int().min(0).optional(),
    limit: z.coerce.number().int().min(1).max(DM_CONFIG.maxMessagesPageSize).optional(),
  })
  .refine((v) => !(v.before !== undefined && v.after !== undefined), {
    message: 'before and after are mutually exclusive',
  });

export const aroundMessagesQuerySchema = z.object({
  radius: z.coerce.number().int().min(1).max(DM_CONFIG.maxQuoteJumpRadius).optional(),
});

export function normalizeAndValidateDmText(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new DmError(400, 'DM_VALIDATION_ERROR', 'Message text must be a string');
  }
  const cleaned = raw.replace(/\u0000/g, '').trim();
  if (cleaned.length === 0) {
    throw new DmError(400, 'DM_MESSAGE_EMPTY', 'Message text cannot be empty');
  }
  if (cleaned.length > DM_CONFIG.maxMessageLength) {
    throw new DmError(
      400,
      'DM_MESSAGE_TOO_LONG',
      `Message text cannot exceed ${DM_CONFIG.maxMessageLength} characters`,
    );
  }
  return cleaned;
}

export const sendMessageBodySchema = z.object({
  clientMessageId: z.string().uuid(),
  text: z.string(),
  replyToMessageId: z.string().uuid().optional(),
});

export const editMessageBodySchema = z.object({
  text: z.string(),
});

export const reactionBodySchema = z.object({
  emoji: z.enum(DM_ALLOWED_REACTIONS),
});

export const seqWatermarkBodySchema = z.object({
  seq: z.number().int().min(0),
});

export const preferencesBodySchema = z
  .object({
    muted: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .refine((v) => v.muted !== undefined || v.archived !== undefined, {
    message: 'At least one of muted or archived must be provided',
  });

export const reportMessageBodySchema = z.object({
  reason: z.enum(DM_REPORT_REASONS),
  additionalInfo: z
    .string()
    .transform((s) => s.replace(/\u0000/g, '').trim())
    .pipe(z.string().max(500))
    .optional(),
  alsoBlock: z.boolean().optional().default(false),
});

export const batchPresenceBodySchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(DM_CONFIG.maxPresenceBatchSize),
});

// Socket schemas
export const dmSocketJoinSchema = z.object({
  conversationId: z.string().uuid(),
  afterSeq: z.number().int().min(0).optional(),
});

export const dmSocketLeaveSchema = z.object({
  conversationId: z.string().uuid(),
});

export const dmSocketTypingSchema = z.object({
  conversationId: z.string().uuid(),
});

export const dmSocketSeqSchema = z.object({
  conversationId: z.string().uuid(),
  seq: z.number().int().min(0),
});

export const dmSocketHeartbeatSchema = z.object({
  activeConversationId: z.string().uuid().optional(),
});

// Group schemas
export const createGroupBodySchema = z.object({
  title: z
    .string()
    .transform((s) => s.replace(/\u0000/g, '').trim())
    .pipe(z.string().min(1).max(DM_CONFIG.maxGroupTitleLength)),
  description: z
    .string()
    .transform((s) => s.replace(/\u0000/g, '').trim())
    .pipe(z.string().max(DM_CONFIG.maxGroupDescriptionLength))
    .optional(),
  memberIds: z.array(z.string().uuid()).max(DM_CONFIG.maxGroupMembers - 1).default([]),
});

export const updateGroupBodySchema = z
  .object({
    title: z
      .string()
      .transform((s) => s.replace(/\u0000/g, '').trim())
      .pipe(z.string().min(1).max(DM_CONFIG.maxGroupTitleLength))
      .optional(),
    description: z
      .string()
      .transform((s) => s.replace(/\u0000/g, '').trim())
      .pipe(z.string().max(DM_CONFIG.maxGroupDescriptionLength))
      .nullable()
      .optional(),
    addMembersMode: z.enum(['ADMINS_ONLY', 'EVERYONE']).optional(),
    editInfoMode: z.enum(['ADMINS_ONLY', 'EVERYONE']).optional(),
    sendMode: z.enum(['ADMINS_ONLY', 'EVERYONE']).optional(),
    inviteEnabled: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'At least one group field must be provided',
  });

export const addGroupParticipantsBodySchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(DM_CONFIG.maxGroupMembers),
});

export const updateGroupRoleBodySchema = z.object({
  role: z.enum(['ADMIN', 'MEMBER']),
});

export const groupParticipantParamsSchema = z.object({
  conversationId: z.string().uuid(),
  userId: z.string().uuid(),
});

export const inviteCodeParamSchema = z.object({
  inviteCode: z.string().min(6).max(64).regex(/^[A-Za-z0-9_-]+$/),
});

export interface InboxCursor {
  sortAt: string;
  id: string;
}

const cursorPayloadSchema = z.object({
  sortAt: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
});

export function encodeInboxCursor(cursor: InboxCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeInboxCursor(raw: string): InboxCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    const result = cursorPayloadSchema.safeParse(parsed);
    if (!result.success) {
      throw new DmError(400, 'DM_INVALID_CURSOR', 'Invalid inbox cursor');
    }
    return result.data;
  } catch (err) {
    if (err instanceof DmError) throw err;
    throw new DmError(400, 'DM_INVALID_CURSOR', 'Invalid inbox cursor');
  }
}
