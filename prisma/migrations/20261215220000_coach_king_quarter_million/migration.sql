-- Scale Coach King money columns from tenths of a million (10 = 1M, 1000 = 100M)
-- to hundredths of a million (100 = 1M, 25 = 0.25M, 10000 = 100M) so player
-- prices can start at 0.25M (quarter million).
-- Idempotent: only runs when the wallet default is still 1000.

DO $$
DECLARE
  current_default text;
BEGIN
  SELECT pg_get_expr(d.adbin, d.adrelid)
    INTO current_default
  FROM pg_attrdef d
  JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
  JOIN pg_class c ON c.oid = d.adrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'coach_king_wallets'
    AND a.attname = 'balanceMilli';

  IF current_default IS NULL OR current_default <> '10000' THEN
    UPDATE "coach_king_wallets" SET "balanceMilli" = "balanceMilli" * 10 WHERE "balanceMilli" <= 2000;
    UPDATE "coach_king_players" SET "priceMilli" = "priceMilli" * 10 WHERE "priceMilli" <= 200;
    UPDATE "coach_king_coaches" SET "priceMilli" = "priceMilli" * 10 WHERE "priceMilli" <= 200;
    UPDATE "coach_king_squads"
       SET "spentMilli" = "spentMilli" * 10,
           "coachPriceMilli" = "coachPriceMilli" * 10
     WHERE "spentMilli" <= 2000 AND "coachPriceMilli" <= 200;
    UPDATE "coach_king_squad_slots" SET "priceMilli" = "priceMilli" * 10 WHERE "priceMilli" <= 200;
    UPDATE "coach_king_memberships" SET "priceMilli" = "priceMilli" * 10 WHERE "priceMilli" <= 200;
    ALTER TABLE "coach_king_wallets" ALTER COLUMN "balanceMilli" SET DEFAULT 10000;
  END IF;
END $$;
