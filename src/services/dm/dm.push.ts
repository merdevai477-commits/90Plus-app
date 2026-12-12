import { DM_CONFIG } from '../../config/dm.config';
import prisma from '../../lib/prisma';
import { logger } from '../../utils/logger';
import { getBlockedPairIds } from '../block.service';
import { PushNotificationService } from '../push-notification.service';
import { getUserPushTokens } from '../user-push-devices.service';
import { dmIncr } from './dm.metrics';
import { isUserUnavailable } from './dm.policy';
import { isUserViewingConversation } from './dm.presence';

export interface DmPushDispatchInput {
  conversationId: string;
  messageId: string;
  seq: number;
  text: string;
  sender: {
    id: string;
    username: string;
    displayName: string | null;
  };
  recipientIds: string[];
}

function truncatePreview(text: string): string {
  if (text.length <= DM_CONFIG.pushBodyPreviewLength) return text;
  return `${text.slice(0, DM_CONFIG.pushBodyPreviewLength - 1)}…`;
}

export async function dispatchDmPushNotifications(input: DmPushDispatchInput): Promise<void> {
  const uniqueRecipients = [...new Set(input.recipientIds.filter((id) => id && id !== input.sender.id))];
  if (uniqueRecipients.length === 0) return;

  try {
    const [blockedSet, recipients, prefs, participants] = await Promise.all([
      getBlockedPairIds(input.sender.id),
      prisma.user.findMany({
        where: { id: { in: uniqueRecipients } },
        select: {
          id: true,
          ageTier: true,
          isDeleted: true,
          isBanned: true,
          isSuspended: true,
          suspendedUntil: true,
        },
      }),
      prisma.notificationPreferences.findMany({
        where: { userId: { in: uniqueRecipients } },
        select: { userId: true, dmMessage: true },
      }),
      prisma.dmParticipant.findMany({
        where: {
          conversationId: input.conversationId,
          userId: { in: uniqueRecipients },
          leftAtSeq: null,
        },
        select: { userId: true, muted: true },
      }),
    ]);

    const userMap = new Map(recipients.map((u) => [u.id, u]));
    const prefMap = new Map(prefs.map((p) => [p.userId, p.dmMessage]));
    const mutedMap = new Map(participants.map((p) => [p.userId!, p.muted]));
    const now = new Date();
    const title = input.sender.displayName?.trim() || input.sender.username;
    const body = truncatePreview(input.text);

    await Promise.allSettled(
      uniqueRecipients.map(async (recipientId) => {
        if (mutedMap.get(recipientId) === true) {
          dmIncr('pushSkipped');
          return;
        }
        if (blockedSet.has(recipientId)) {
          dmIncr('pushSkipped');
          return;
        }
        const user = userMap.get(recipientId) ?? null;
        if (isUserUnavailable(user, now) || user?.ageTier === 'BLOCKED') {
          dmIncr('pushSkipped');
          return;
        }
        if (prefMap.get(recipientId) === false) {
          dmIncr('pushSkipped');
          return;
        }
        const viewingNow = await isUserViewingConversation(recipientId, input.conversationId);
        if (viewingNow) {
          dmIncr('pushSkipped');
          return;
        }

        const tokens = await getUserPushTokens(recipientId);
        if (tokens.length === 0) {
          dmIncr('pushSkipped');
          return;
        }

        await Promise.allSettled(
          tokens.map((token) =>
            PushNotificationService.sendNotification({
              to: token,
              title,
              body,
              channelId: DM_CONFIG.pushChannelId,
              threadId: input.conversationId,
              data: {
                type: 'dm_message',
                conversationId: input.conversationId,
                messageId: input.messageId,
                seq: input.seq,
                senderId: input.sender.id,
                url: `/messages/${input.conversationId}`,
              },
            }),
          ),
        );
        dmIncr('pushSent');
      }),
    );
  } catch (err) {
    logger.warn('[dm.push] dispatch error (non-fatal)', {
      conversationId: input.conversationId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}
