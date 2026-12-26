-- CreateTable
CREATE TABLE IF NOT EXISTS "broadcast_channel_links" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "url" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "broadcast_channel_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "broadcast_channel_links_normalizedName_key" ON "broadcast_channel_links"("normalizedName");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "broadcast_channel_links_updatedAt_idx" ON "broadcast_channel_links"("updatedAt" DESC);
