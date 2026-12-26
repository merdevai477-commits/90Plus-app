-- CreateTable
CREATE TABLE IF NOT EXISTS "channel_redirect_banners" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "mode" TEXT NOT NULL DEFAULT 'code',
    "htmlCode" TEXT,
    "imageUrl" TEXT,
    "clickUrl" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_redirect_banners_pkey" PRIMARY KEY ("id")
);
