/**
 * /api/dm — 1:1 Direct Messages REST API.
 * Thin HTTP layer; business logic and transactions live in services/dm/*.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import type { ZodType } from 'zod';
import { DM_CONFIG } from '../config/dm.config';
import { requireAuth } from '../middleware/clerk.middleware';
import * as dmService from '../services/dm/dm.service';
import { DmError, type DmActor } from '../services/dm/dm.types';
import {
  addGroupParticipantsBodySchema,
  aroundMessageParamsSchema,
  aroundMessagesQuerySchema,
  batchPresenceBodySchema,
  conversationIdParamSchema,
  createConversationSchema,
  createGroupBodySchema,
  editMessageBodySchema,
  groupParticipantParamsSchema,
  inboxQuerySchema,
  inviteCodeParamSchema,
  messageIdParamSchema,
  messagesQuerySchema,
  preferencesBodySchema,
  reactionBodySchema,
  reportMessageBodySchema,
  sendMessageBodySchema,
  seqWatermarkBodySchema,
  updateGroupBodySchema,
  updateGroupRoleBodySchema,
} from '../services/dm/dm.validation';
import { logger } from '../utils/logger';

const router = Router();
const groupAvatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

type AuthedDmHandler = (req: Request, res: Response, actor: DmActor) => Promise<unknown>;

function parseOrThrow<T>(schema: ZodType<T>, input: unknown, message: string): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const msg = issue ? `${message}: ${issue.message}` : message;
    if (msg.includes('mutually exclusive')) {
      throw new DmError(400, 'DM_INVALID_CURSOR', msg);
    }
    if (issue?.path.includes('emoji')) {
      throw new DmError(400, 'DM_INVALID_REACTION', 'Unsupported reaction emoji');
    }
    throw new DmError(400, 'DM_VALIDATION_ERROR', msg);
  }
  return result.data;
}

function handle(fn: AuthedDmHandler) {
  return async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const clerkUserId = req.auth?.userId;
      if (!clerkUserId) {
        res.status(401).json({ status: 'ERROR', code: 'UNAUTHORIZED', message: 'Unauthorized' });
        return;
      }

      const actor = await dmService.resolveDmActor(clerkUserId);
      const data = await fn(req, res, actor);
      if (!res.headersSent) {
        res.json({ status: 'SUCCESS', data });
      }
    } catch (err: unknown) {
      if (err instanceof DmError) {
        if (typeof err.retryAfterSec === 'number' && err.retryAfterSec > 0) {
          res.setHeader('Retry-After', String(err.retryAfterSec));
          res.setHeader('X-Retry-After', String(err.retryAfterSec));
        }
        res.status(err.status).json({
          status: 'ERROR',
          code: err.code,
          message: err.message,
          ...(err.retryAfterSec !== undefined ? { retryAfterSec: err.retryAfterSec } : {}),
        });
        return;
      }

      logger.error('[dm] request failed', {
        path: req.originalUrl,
        err: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({
        status: 'ERROR',
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong',
      });
    }
  };
}

router.post(
  '/conversations',
  requireAuth,
  handle(async (req, res, actor) => {
    const body = parseOrThrow(createConversationSchema, req.body, 'Invalid conversation payload');
    const result = await dmService.createOrGetConversation(actor, body.targetUserId);
    res.status(result.created ? 201 : 200).json({ status: 'SUCCESS', data: result });
  }),
);

router.get(
  '/conversations',
  requireAuth,
  handle(async (req, _res, actor) => {
    const query = parseOrThrow(inboxQuerySchema, req.query, 'Invalid inbox query');
    return dmService.getInbox(actor, {
      filter: query.filter,
      cursor: query.cursor,
      updatedAfter: query.updatedAfter,
      limit: query.limit ?? (query.updatedAfter ? DM_CONFIG.maxInboxPageSize : DM_CONFIG.defaultInboxPageSize),
    });
  }),
);

router.get(
  '/conversations/:conversationId',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    const conversation = await dmService.getConversation(actor, params.conversationId);
    return { conversation };
  }),
);

router.get(
  '/conversations/:conversationId/messages',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    const query = parseOrThrow(messagesQuerySchema, req.query, 'Invalid messages query');
    return dmService.getMessages(actor, params.conversationId, {
      before: query.before,
      after: query.after,
      limit: query.limit ?? DM_CONFIG.defaultMessagesPageSize,
    });
  }),
);

router.get(
  '/conversations/:conversationId/messages/around/:messageId',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(aroundMessageParamsSchema, req.params, 'Invalid quote-jump parameters');
    const query = parseOrThrow(aroundMessagesQuerySchema, req.query, 'Invalid radius');
    return dmService.getMessagesAround(
      actor,
      params.conversationId,
      params.messageId,
      query.radius ?? DM_CONFIG.defaultQuoteJumpRadius,
    );
  }),
);

router.post(
  '/conversations/:conversationId/messages',
  requireAuth,
  handle(async (req, res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    const body = parseOrThrow(sendMessageBodySchema, req.body, 'Invalid message payload');
    const result = await dmService.sendMessage({
      actor,
      conversationId: params.conversationId,
      clientMessageId: body.clientMessageId,
      rawText: body.text,
      replyToMessageId: body.replyToMessageId,
    });
    res.status(result.deduplicated ? 200 : 201).json({ status: 'SUCCESS', data: result });
  }),
);

router.patch(
  '/messages/:messageId',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(messageIdParamSchema, req.params, 'Invalid messageId');
    const body = parseOrThrow(editMessageBodySchema, req.body, 'Invalid edit payload');
    return dmService.editMessage(actor, params.messageId, body.text);
  }),
);

router.delete(
  '/messages/:messageId',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(messageIdParamSchema, req.params, 'Invalid messageId');
    return dmService.deleteMessage(actor, params.messageId);
  }),
);

router.put(
  '/messages/:messageId/reaction',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(messageIdParamSchema, req.params, 'Invalid messageId');
    const body = parseOrThrow(reactionBodySchema, req.body, 'Invalid reaction payload');
    return dmService.toggleReaction(actor, params.messageId, body.emoji);
  }),
);

router.post(
  '/conversations/:conversationId/read',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    const body = parseOrThrow(seqWatermarkBodySchema, req.body, 'Invalid read payload');
    return dmService.markConversationRead(actor, params.conversationId, body.seq);
  }),
);

router.post(
  '/conversations/:conversationId/delivered',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    const body = parseOrThrow(seqWatermarkBodySchema, req.body, 'Invalid delivered payload');
    return dmService.markConversationDelivered(actor, params.conversationId, body.seq);
  }),
);

router.patch(
  '/conversations/:conversationId/preferences',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    const body = parseOrThrow(preferencesBodySchema, req.body, 'Invalid preferences payload');
    return dmService.updatePreferences(actor, params.conversationId, body);
  }),
);

router.delete(
  '/conversations/:conversationId',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    return dmService.deleteConversationForMe(actor, params.conversationId);
  }),
);

router.post(
  '/messages/:messageId/report',
  requireAuth,
  handle(async (req, res, actor) => {
    const params = parseOrThrow(messageIdParamSchema, req.params, 'Invalid messageId');
    const body = parseOrThrow(reportMessageBodySchema, req.body, 'Invalid report payload');
    const data = await dmService.reportMessage({
      actor,
      messageId: params.messageId,
      reason: body.reason,
      additionalInfo: body.additionalInfo,
      alsoBlock: body.alsoBlock,
    });
    res.status(201).json({ status: 'SUCCESS', data });
  }),
);

router.post(
  '/presence/batch',
  requireAuth,
  handle(async (req, _res, actor) => {
    const body = parseOrThrow(batchPresenceBodySchema, req.body, 'Invalid presence batch payload');
    return dmService.batchPresence(actor, body.userIds);
  }),
);

router.get(
  '/suggestions',
  requireAuth,
  handle(async (req, _res, actor) => {
    const rawLimit = Number.parseInt(String(req.query.limit ?? '20'), 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, rawLimit)) : 20;
    return dmService.getSuggestions(actor, limit);
  }),
);

// ────────────────────────────────────────────────────────────
// Group Chat Endpoints
// ────────────────────────────────────────────────────────────

router.post(
  '/conversations/group',
  requireAuth,
  handle(async (req, res, actor) => {
    const body = parseOrThrow(createGroupBodySchema, req.body, 'Invalid group creation payload');
    const data = await dmService.createGroupConversation({
      actor,
      title: body.title,
      description: body.description,
      memberIds: body.memberIds,
    });
    res.status(201).json({ status: 'SUCCESS', data });
  }),
);

router.patch(
  '/conversations/:conversationId/group',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    const body = parseOrThrow(updateGroupBodySchema, req.body, 'Invalid group update payload');
    return dmService.updateGroupSettings({
      actor,
      conversationId: params.conversationId,
      updates: body,
    });
  }),
);

router.post(
  '/conversations/:conversationId/group/avatar',
  requireAuth,
  groupAvatarUpload.single('avatar'),
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    if (!req.file) {
      throw new DmError(400, 'DM_VALIDATION_ERROR', 'Missing avatar file');
    }
    return dmService.uploadGroupAvatar({
      actor,
      conversationId: params.conversationId,
      file: {
        buffer: req.file.buffer,
        originalname: req.file.originalname,
        mimetype: req.file.mimetype,
      },
    });
  }),
);

router.post(
  '/conversations/:conversationId/participants',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    const body = parseOrThrow(addGroupParticipantsBodySchema, req.body, 'Invalid participants payload');
    return dmService.addGroupParticipants({
      actor,
      conversationId: params.conversationId,
      userIds: body.userIds,
    });
  }),
);

router.delete(
  '/conversations/:conversationId/participants/:userId',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(groupParticipantParamsSchema, req.params, 'Invalid participant params');
    return dmService.removeOrLeaveGroupParticipant({
      actor,
      conversationId: params.conversationId,
      targetUserId: params.userId,
    });
  }),
);

router.patch(
  '/conversations/:conversationId/participants/:userId/role',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(groupParticipantParamsSchema, req.params, 'Invalid participant params');
    const body = parseOrThrow(updateGroupRoleBodySchema, req.body, 'Invalid role payload');
    return dmService.updateGroupParticipantRole({
      actor,
      conversationId: params.conversationId,
      targetUserId: params.userId,
      role: body.role,
    });
  }),
);

router.post(
  '/conversations/:conversationId/invite-link',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    const regenerate = req.body?.regenerate === true;
    return dmService.createOrRegenerateGroupInviteLink(actor, params.conversationId, regenerate);
  }),
);

router.delete(
  '/conversations/:conversationId/invite-link',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(conversationIdParamSchema, req.params, 'Invalid conversationId');
    return dmService.revokeGroupInviteLink(actor, params.conversationId);
  }),
);

router.get(
  '/invites/:inviteCode',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(inviteCodeParamSchema, req.params, 'Invalid inviteCode');
    return dmService.previewGroupInvite(actor, params.inviteCode);
  }),
);

router.post(
  '/invites/:inviteCode/join',
  requireAuth,
  handle(async (req, _res, actor) => {
    const params = parseOrThrow(inviteCodeParamSchema, req.params, 'Invalid inviteCode');
    return dmService.joinGroupViaInvite(actor, params.inviteCode);
  }),
);

export default router;
