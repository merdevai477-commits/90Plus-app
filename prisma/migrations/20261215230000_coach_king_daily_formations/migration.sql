-- Add formation selection (4-3-3, 4-4-2, 3-5-2, 4-2-3-1) to CoachKingSquad for Daily Competition.
ALTER TABLE "coach_king_squads" ADD COLUMN IF NOT EXISTS "formation" TEXT NOT NULL DEFAULT '4-3-3';
