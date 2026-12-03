# 24-hour memory experiment

Measurement only. The app logs `[Usage]`, `[LoopStats]`, and `[RouteStats]` every 5 minutes while `EXPERIMENT_METRICS` is unset or not `false`. Nothing in this experiment changes loop intervals, request handling, or database behavior.

Postgres pool counters are not in the log. Prisma 5 does not expose its pool unless the metrics preview feature is turned on, and that would be a config change.

## Rules

- No application deploys during the 24 hours. One deploy starts the window. The next one ends it.
- Before the window starts, turn off Railway auto-deploy for `90Plus-app` on `main` (service settings, source, wait for CI / auto-deploy off). Otherwise any push to `main` replaces the process and splits the measurement.
- One change at a time after the window. Do not combine a memory-limit change with a loop change.
- Do not restart Postgres during the window. A restart wipes the page cache and makes H1 unreadable.
- `snapshots/` is local evidence. Do not commit the snapshot files.

## What each log line is

`[Usage]` is one JSON object: `rssMb`, `heapMb`, `heapTotalMb`, `externalMb`, `arrayBuffersMb`, `uptimeSec`, `cpuPct`, `activeHandles`, `activeRequests`, `eventLoopLagMsMean`, `eventLoopLagMsP99`, `redisConnected`. `activeHandles` or `activeRequests` of `-1` means that Node API was missing.

`[LoopStats]` is one JSON object with `ingestor`, `fixtureSync`, `favoriteHot`, `allScoresLive`, `liveClock`, and `scores365Poll`. The other-leagues worker runs three timers, so they are separate keys inside the same line. Each value has `ticks`, `skippedBecauseRunning`, `errors`, `avgDurationMs`, `maxDurationMs` since the previous line. Database and HTTP counts are not included.

`[RouteStats]` is the top 10 route patterns by response bytes in that 5 minutes, plus an `other` bucket. Route identity is the Express pattern (`GET /api/matches/:id`), not the raw URL. At most 200 patterns are tracked. `p95Ms` is the upper edge of a fixed histogram bucket, not an exact percentile. `bytes` prefers `Content-Length` when the response set one.

## Checklist

Do this at T0 (just after the instrumented deploy is healthy), T+6h, T+12h, and T+24h.

1. Run the read-only snapshot. `psql` must be installed. From a machine that can reach the database, put the connection string in `DATABASE_URL` for this command only. The private `postgres.railway.internal` host does not resolve from a laptop; use the public URL as `DATABASE_URL` and do not print it.

   ```bash
   bash scripts/pg-snapshot.sh
   ```

2. From the Railway metrics panel, copy memory, CPU, and network egress for Postgres, 90Plus-app, and Redis.
3. Export the app deploy logs covering the window so far.
4. Run:

   ```bash
   node scripts/analyze-usage.js path/to/exported.log
   ```

## Numbers

Fill one row per checkpoint. Memory is GB from the Railway panel. Egress is GB sent since the previous checkpoint, not a running total you have to guess: subtract the previous panel value if the panel shows a window total.

| Checkpoint | Time UTC | App RSS GB | App CPU | App egress GB | Postgres RSS GB | Postgres CPU | Redis RSS GB | pg snapshot file | Usage samples | Max rssMb | Heap trend | RSS>3GB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| T0 |  |  |  |  |  |  |  |  |  |  |  |  |
| T+6h |  |  |  |  |  |  |  |  |  |  |  |  |
| T+12h |  |  |  |  |  |  |  |  |  |  |  |  |
| T+24h |  |  |  |  |  |  |  |  |  |  |  |  |

Postgres `seq_tup_read` for `cached_fixtures` at each snapshot:

| Checkpoint | cached_fixtures seq_scan | seq_tup_read | heap_blks_read | database bytes |
| --- | --- | --- | --- | --- |
| T0 |  |  |  |  |
| T+6h |  |  |  |  |
| T+12h |  |  |  |  |
| T+24h |  |  |  |  |

`seq_tup_read` is cumulative since Postgres started. The number that matters is the increase since the previous row.

## Decisions

| Outcome | Meaning | Next single experiment |
| --- | --- | --- |
| Postgres stays under 0.5 GB and `cached_fixtures.seq_tup_read` barely moves | H1 holds. The scan fix and restart stuck. | Leave Postgres alone. |
| Postgres climbs toward 1.8 GB, or `seq_tup_read` jumps by hundreds of millions | A new full-scan source exists. | Diff `seq_tup_read` leaders in the snapshots and trace that one query. Do not restart Postgres first; the restart hides the cache without naming the query. |
| `rssMb` stays high while `heapMb` stays near 200 and the RSS-heap gap stays above about 400 MB | H2 holds. Resident memory is native/glibc/buffers. | Set `MALLOC_ARENA_MAX=2` on 90Plus-app only, keep the same build, and run another 24 hours. |
| `heapMb` last-quarter average is more than 20% above the first quarter | A JavaScript leak is plausible. H2 is not the explanation. | Rank retained objects before changing malloc. Do not disable loops yet. |
| `arrayBuffersMb` or `externalMb` grows more than 20% across the window | H3 holds. Large buffers, JSON, or compression output are accumulating. | Take the top `[RouteStats]` routes by bytes and cache or paginate that one route. |
| Any `[Usage]` line has `rssMb` above 3072 | H4 caught a spike in this window. | Compare that timestamp with deploys and with `[LoopStats]` `maxDurationMs` in the same 5 minutes. One spike, one suspect. |
| No sample crosses 3 GB | The November 25 spike did not repeat. It is not a steady cost. | Do not chase it until a spike is timestamped. |
| Loops show ticks, and RSS is still about 1.2 GB after H2 is ruled out | H5 is still open. Counters prove the loops run; they do not prove which loop owns the RSS. | Disable one loop for 24 hours, in this order: `liveClock`, then `favoriteHot`, then `scores365Poll`. Leave `ingestor` and `fixtureSync` for last because they feed goal pushes. |

Target for the steady state after the follow-up experiments: total Railway spend under about $0.65 per day. At the measured rates that means the app and Postgres together need to sit near 1 GB resident, not the previous 1.2 GB plus 1.8 GB.
