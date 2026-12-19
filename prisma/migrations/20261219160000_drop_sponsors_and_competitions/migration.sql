-- Drop Sponsors / Predict & Win tables, foreign keys, and enums.

ALTER TABLE "elite_badge_awards" DROP CONSTRAINT IF EXISTS "elite_badge_awards_competitionId_fkey";
DROP INDEX IF EXISTS "elite_badge_awards_competitionId_idx";
ALTER TABLE "elite_badge_awards" DROP COLUMN IF EXISTS "competitionId";

DELETE FROM "elite_badge_awards"
WHERE "badgeId" IN (SELECT "id" FROM "elite_badge_definitions" WHERE "key" = 'competition_champion');
DELETE FROM "elite_badge_definitions" WHERE "key" = 'competition_champion';

DROP TABLE IF EXISTS "competition_activities" CASCADE;
DROP TABLE IF EXISTS "competition_views" CASCADE;
DROP TABLE IF EXISTS "competition_entries" CASCADE;
DROP TABLE IF EXISTS "competitions" CASCADE;
DROP TABLE IF EXISTS "sponsor_follows" CASCADE;
DROP TABLE IF EXISTS "sponsors" CASCADE;
DROP TABLE IF EXISTS "prize_categories" CASCADE;

DROP TYPE IF EXISTS "CompetitionActivityType";
DROP TYPE IF EXISTS "CompetitionStatus";
DROP TYPE IF EXISTS "PredictionMode";
