#!/usr/bin/env bash
# Read-only. Appends one timestamped snapshot. Does not reset pg_stat_*.
set -euo pipefail

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is required" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/snapshots"
STAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
OUT="$ROOT/snapshots/pg-${STAMP}.txt"

{
  echo "===== pg snapshot ${STAMP} ====="
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -X -f "$ROOT/scripts/pg-snapshot.sql"
  echo "----- pg_stat_statements (top shared_blks_read) -----"
  if psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -X -tA -c "SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'" | grep -qx 1; then
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -X -c "SELECT calls, rows, shared_blks_read, round(mean_exec_time::numeric, 2) AS mean_exec_time, left(query, 120) AS query FROM pg_stat_statements ORDER BY shared_blks_read DESC LIMIT 10;"
  else
    echo "pg_stat_statements extension is not installed; statement stats skipped"
  fi
} >> "$OUT"

echo "wrote $OUT"
