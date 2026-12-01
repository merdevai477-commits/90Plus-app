-- Never scanned in production, 102 MB, and indexing updatedAt blocked HOT
-- updates on every cached_fixtures write. Dropped CONCURRENTLY by hand first,
-- so on production this is a no-op.
DROP INDEX IF EXISTS "cached_fixtures_synthetic_live_queue_idx";

-- Already in shared_preload_libraries; the extension object was never created.
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
