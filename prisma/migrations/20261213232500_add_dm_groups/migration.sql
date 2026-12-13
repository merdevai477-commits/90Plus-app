-- Additive migration for WhatsApp-style Group Chats on top of DM tables (max 200 members, 3 admins, invite links, permissions).

DO $$ BEGIN
    CREATE TYPE "DmGroupPermissionMode" AS ENUM ('ADMINS_ONLY', 'EVERYONE');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "dm_conversations" ADD COLUMN IF NOT EXISTS "description" TEXT;
ALTER TABLE "dm_conversations" ADD COLUMN IF NOT EXISTS "ownerId" TEXT;
ALTER TABLE "dm_conversations" ADD COLUMN IF NOT EXISTS "maxMembers" INTEGER NOT NULL DEFAULT 200;
ALTER TABLE "dm_conversations" ADD COLUMN IF NOT EXISTS "inviteCode" TEXT;
ALTER TABLE "dm_conversations" ADD COLUMN IF NOT EXISTS "inviteEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "dm_conversations" ADD COLUMN IF NOT EXISTS "addMembersMode" "DmGroupPermissionMode" NOT NULL DEFAULT 'ADMINS_ONLY';
ALTER TABLE "dm_conversations" ADD COLUMN IF NOT EXISTS "editInfoMode" "DmGroupPermissionMode" NOT NULL DEFAULT 'ADMINS_ONLY';
ALTER TABLE "dm_conversations" ADD COLUMN IF NOT EXISTS "sendMode" "DmGroupPermissionMode" NOT NULL DEFAULT 'EVERYONE';

CREATE UNIQUE INDEX IF NOT EXISTS "dm_conversations_inviteCode_key" ON "dm_conversations"("inviteCode");
