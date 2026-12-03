-- Read-only Postgres snapshot for the 24h memory experiment.
-- pg_stat_statements is intentionally not queried here: the view errors when
-- the extension is absent. scripts/pg-snapshot.sh runs it only after checking
-- pg_extension, and never resets statistics.

\pset pager off

\echo ----- pg_stat_user_tables (seq_tup_read) -----
SELECT relname,
       seq_scan,
       seq_tup_read,
       idx_scan,
       n_tup_ins,
       n_tup_upd,
       n_tup_del
FROM pg_stat_user_tables
ORDER BY seq_tup_read DESC
LIMIT 15;

\echo ----- pg_statio_user_tables (heap_blks_read) -----
SELECT relname,
       heap_blks_read,
       heap_blks_hit
FROM pg_statio_user_tables
ORDER BY heap_blks_read DESC
LIMIT 10;

\echo ----- database size -----
SELECT current_database() AS database,
       pg_database_size(current_database()) AS database_bytes,
       pg_size_pretty(pg_database_size(current_database())) AS database_pretty;

\echo ----- top relations by pg_total_relation_size -----
SELECT n.nspname AS schema,
       c.relname,
       pg_total_relation_size(c.oid) AS total_bytes,
       pg_size_pretty(pg_total_relation_size(c.oid)) AS total_pretty
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND c.relkind IN ('r', 'm')
ORDER BY total_bytes DESC
LIMIT 10;

\echo ----- shared_buffers and effective_cache_size -----
SHOW shared_buffers;
SHOW effective_cache_size;
