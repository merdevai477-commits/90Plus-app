import { DM_CONFIG } from '../../../config/dm.config';
import {
  assertCanWriteToConversation,
  computeSendCapability,
  type PolicyConversationContext,
} from '../dm.policy';
import { DmError, type DmActor } from '../dm.types';
import {
  addGroupParticipantsBodySchema,
  createGroupBodySchema,
  updateGroupBodySchema,
  updateGroupRoleBodySchema,
} from '../dm.validation';

function makeActor(overrides: Partial<DmActor> = {}): DmActor {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    clerkUserId: 'user_1',
    username: 'user1',
    displayName: 'User One',
    avatar: null,
    ageTier: 'ADULT',
    isDeleted: false,
    isBanned: false,
    isSuspended: false,
    suspendedUntil: null,
    ...overrides,
  };
}

function makeGroupConv(
  actorId: string,
  role: 'OWNER' | 'ADMIN' | 'MEMBER',
  sendMode: 'EVERYONE' | 'ADMINS_ONLY' = 'EVERYONE',
  leftAtSeq: number | null = null,
): PolicyConversationContext {
  return {
    type: 'GROUP',
    sendMode,
    participants: [
      {
        userId: actorId,
        role,
        leftAtSeq,
        user: {
          id: actorId,
          ageTier: 'ADULT',
          isDeleted: false,
          isBanned: false,
          isSuspended: false,
          suspendedUntil: null,
        },
      },
    ],
    blockStatus: { blockedByMe: false, blockedMe: false },
  };
}

describe('DM Group Configuration & Validation', () => {
  test('enforces max 200 members and max 3 admins in DM_CONFIG', () => {
    expect(DM_CONFIG.maxGroupMembers).toBe(200);
    expect(DM_CONFIG.maxGroupAdmins).toBe(3);
  });

  test('createGroupBodySchema validates title and caps memberIds at 199 (200 with creator)', () => {
    const valid = createGroupBodySchema.safeParse({
      title: '  Champions League Fans  ',
      memberIds: ['00000000-0000-4000-8000-000000000002'],
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.title).toBe('Champions League Fans');
    }

    const emptyTitle = createGroupBodySchema.safeParse({ title: '   ', memberIds: [] });
    expect(emptyTitle.success).toBe(false);

    const tooMany = createGroupBodySchema.safeParse({
      title: 'Big Group',
      memberIds: Array.from({ length: 200 }, (_, i) =>
        `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      ),
    });
    expect(tooMany.success).toBe(false);
  });

  test('updateGroupBodySchema validates permission modes', () => {
    const ok = updateGroupBodySchema.safeParse({
      addMembersMode: 'EVERYONE',
      editInfoMode: 'ADMINS_ONLY',
      sendMode: 'ADMINS_ONLY',
      inviteEnabled: false,
    });
    expect(ok.success).toBe(true);

    const bad = updateGroupBodySchema.safeParse({
      sendMode: 'OWNER_ONLY',
    });
    expect(bad.success).toBe(false);
  });

  test('addGroupParticipantsBodySchema requires at least 1 UUID', () => {
    expect(addGroupParticipantsBodySchema.safeParse({ userIds: [] }).success).toBe(false);
    expect(
      addGroupParticipantsBodySchema.safeParse({
        userIds: ['00000000-0000-4000-8000-000000000002'],
      }).success,
    ).toBe(true);
  });

  test('updateGroupRoleBodySchema allows only ADMIN or MEMBER', () => {
    expect(updateGroupRoleBodySchema.safeParse({ role: 'ADMIN' }).success).toBe(true);
    expect(updateGroupRoleBodySchema.safeParse({ role: 'MEMBER' }).success).toBe(true);
    expect(updateGroupRoleBodySchema.safeParse({ role: 'OWNER' }).success).toBe(false);
  });
});

describe('DM Group Send Policies', () => {
  test('allows MEMBER to send when sendMode is EVERYONE', () => {
    const actor = makeActor();
    const conv = makeGroupConv(actor.id, 'MEMBER', 'EVERYONE');
    expect(computeSendCapability(conv, actor)).toEqual({ canSend: true, sendDisabledReason: null });
    expect(() => assertCanWriteToConversation(conv, actor)).not.toThrow();
  });

  test('blocks MEMBER from sending when sendMode is ADMINS_ONLY', () => {
    const actor = makeActor();
    const conv = makeGroupConv(actor.id, 'MEMBER', 'ADMINS_ONLY');
    expect(computeSendCapability(conv, actor)).toEqual({
      canSend: false,
      sendDisabledReason: 'ADMINS_ONLY',
    });
    expect(() => assertCanWriteToConversation(conv, actor)).toThrow(DmError);
  });

  test('allows OWNER and ADMIN to send when sendMode is ADMINS_ONLY', () => {
    const actor = makeActor();
    for (const role of ['OWNER', 'ADMIN'] as const) {
      const conv = makeGroupConv(actor.id, role, 'ADMINS_ONLY');
      expect(computeSendCapability(conv, actor)).toEqual({ canSend: true, sendDisabledReason: null });
      expect(() => assertCanWriteToConversation(conv, actor)).not.toThrow();
    }
  });

  test('blocks former member (actorLeftAtSeq !== null) from sending', () => {
    const actor = makeActor();
    const conv = makeGroupConv(actor.id, 'MEMBER', 'EVERYONE', 10);
    expect(computeSendCapability(conv, actor)).toEqual({
      canSend: false,
      sendDisabledReason: 'TARGET_UNAVAILABLE',
    });
    expect(() => assertCanWriteToConversation(conv, actor)).toThrow(DmError);
  });
});
