-- Additive, backward-compatible migration for 1:1 Direct Messages (group-ready).
-- Safe for `npx prisma migrate deploy` while older app replicas are still serving.

DO $$ BEGIN
    CREATE TYPE "DmConversationType" AS ENUM ('DIRECT', 'GROUP');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE "DmParticipantRole" AS ENUM ('OWNER', 'ADMIN', 'MEMBER');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE "DmMessageKind" AS ENUM ('TEXT', 'SYSTEM');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "dmLastSeenAt" TIMESTAMP(3);
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "dmMessage" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS "dm_conversations" (
    "id" TEXT NOT NULL,
    "type" "DmConversationType" NOT NULL DEFAULT 'DIRECT',
    "directKey" TEXT,
    "title" TEXT,
    "avatar" TEXT,
    "lastSeq" INTEGER NOT NULL DEFAULT 0,
    "lastMessageAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dm_conversations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "dm_participants" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "userId" TEXT,
    "role" "DmParticipantRole" NOT NULL DEFAULT 'MEMBER',
    "joinedAtSeq" INTEGER NOT NULL DEFAULT 1,
    "leftAtSeq" INTEGER,
    "clearedAtSeq" INTEGER NOT NULL DEFAULT 0,
    "deliveredUpToSeq" INTEGER NOT NULL DEFAULT 0,
    "readUpToSeq" INTEGER NOT NULL DEFAULT 0,
    "muted" BOOLEAN NOT NULL DEFAULT false,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dm_participants_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "dm_messages" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "senderId" TEXT,
    "clientMessageId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "kind" "DmMessageKind" NOT NULL DEFAULT 'TEXT',
    "text" TEXT NOT NULL,
    "replyToMessageId" TEXT,
    "editedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "purgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dm_messages_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "dm_reactions" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dm_reactions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "dm_report_evidences" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "reportedMessageId" TEXT,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dm_report_evidences_pkey" PRIMARY KEY ("id")
);

-- Indexes & Foreign Keys
CREATE UNIQUE INDEX IF NOT EXISTS "dm_conversations_directKey_key" ON "dm_conversations"("directKey");
CREATE INDEX IF NOT EXISTS "dm_conversations_lastMessageAt_id_idx" ON "dm_conversations"("lastMessageAt" DESC, "id" DESC);
CREATE INDEX IF NOT EXISTS "dm_conversations_updatedAt_idx" ON "dm_conversations"("updatedAt" DESC);

CREATE UNIQUE INDEX IF NOT EXISTS "dm_participants_conversationId_userId_key" ON "dm_participants"("conversationId", "userId");
CREATE INDEX IF NOT EXISTS "dm_participants_userId_archived_leftAtSeq_idx" ON "dm_participants"("userId", "archived", "leftAtSeq");
CREATE INDEX IF NOT EXISTS "dm_participants_userId_updatedAt_idx" ON "dm_participants"("userId", "updatedAt");
CREATE INDEX IF NOT EXISTS "dm_participants_conversationId_leftAtSeq_idx" ON "dm_participants"("conversationId", "leftAtSeq");

CREATE UNIQUE INDEX IF NOT EXISTS "dm_messages_conversationId_seq_key" ON "dm_messages"("conversationId", "seq");
CREATE UNIQUE INDEX IF NOT EXISTS "dm_messages_senderId_clientMessageId_key" ON "dm_messages"("senderId", "clientMessageId");
CREATE INDEX IF NOT EXISTS "dm_messages_conversationId_seq_idx" ON "dm_messages"("conversationId", "seq" DESC);
CREATE INDEX IF NOT EXISTS "dm_messages_deletedAt_purgedAt_idx" ON "dm_messages"("deletedAt", "purgedAt");

CREATE UNIQUE INDEX IF NOT EXISTS "dm_reactions_messageId_userId_key" ON "dm_reactions"("messageId", "userId");
CREATE INDEX IF NOT EXISTS "dm_reactions_messageId_idx" ON "dm_reactions"("messageId");

CREATE UNIQUE INDEX IF NOT EXISTS "dm_report_evidences_reportId_key" ON "dm_report_evidences"("reportId");
CREATE INDEX IF NOT EXISTS "dm_report_evidences_conversationId_idx" ON "dm_report_evidences"("conversationId");

DO $$ BEGIN
    ALTER TABLE "dm_participants" ADD CONSTRAINT "dm_participants_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "dm_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "dm_participants" ADD CONSTRAINT "dm_participants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "dm_messages" ADD CONSTRAINT "dm_messages_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "dm_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "dm_messages" ADD CONSTRAINT "dm_messages_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "dm_messages" ADD CONSTRAINT "dm_messages_replyToMessageId_fkey" FOREIGN KEY ("replyToMessageId") REFERENCES "dm_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "dm_reactions" ADD CONSTRAINT "dm_reactions_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "dm_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "dm_reactions" ADD CONSTRAINT "dm_reactions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "dm_report_evidences" ADD CONSTRAINT "dm_report_evidences_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "dm_report_evidences" ADD CONSTRAINT "dm_report_evidences_reportedMessageId_fkey" FOREIGN KEY ("reportedMessageId") REFERENCES "dm_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
