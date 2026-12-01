# 90Plus infrastructure audit

Read-only investigation. No service was restarted, no variable was changed, no SQL was run, and no secret value was read.

| Item | Value |
| --- | --- |
| Requested window | 2026-11-15 through 2026-12-01 |
| Platform | Railway project `superb-passion`, environment `production` only, region `europe-west4` |
| Collected | 2026-12-01, about 18:45 UTC |
| What was actually metered | Last **168 hours** (about 2026-11-24 18:45 UTC through 2026-12-01 18:45 UTC) |
| What was not metered | 2026-11-15 through about 2026-11-24. Railway’s metric API stops at 168 hours. No invoice, daily bill, or credit balance was returned by any available API |

Limits below are configuration. Consumption figures are measured averages and peaks. They are different numbers, and only consumption is billable.

---

## 1. Where the money goes

### 1.1 Invoice: not retrieved

Railway’s connected tools expose metrics, deployments, and service config. They do not expose invoices, daily charges, credits, or “since last invoice” totals. The workspace plan (Hobby $5 or Pro $20) was also not returned.

**Total spending, daily spending, cost since the last paid invoice, and the cash amount charged: not retrieved.**

What follows is a **priced estimate of measured usage**, using Railway’s published container rates as of the pricing page fetched on 2026-12-01:

| Resource | Published price |
| --- | --- |
| RAM | $10 / GB / month, which is $0.000231 / GB / minute |
| CPU | $20 / vCPU / month, which is $0.000463 / vCPU / minute |
| Network egress | $0.05 / GB |
| Volume storage | $0.15 / GB / month, which is $0.000003472 / GB / minute |

Service builds are free on that page. The 50 app deploys in late November did not, by Railway’s published rule, add build CPU or image-storage charges.

The subscription fee is credited against usage. If usage for a billing month exceeds the included amount ($5 on Hobby, $20 on Pro), the page’s own example says the bill equals the usage total, not usage plus the fee again. Because the plan is unknown, the **invoice total is still unknown**. The table below is usage priced at the published rates, before any included credit.

### 1.2 Measured consumption, last 168 hours

Each service returned 10,081 samples. That is one sample per minute across 168 hours. GB-hours and vCPU-hours are `average × 168`. Dollar figures are `average × 10,080 minutes × published per-minute price`.

Network dollars assume each one-minute `NETWORK_TX_GB` sample is gigabytes sent during that minute. The reason for that assumption: an earlier 3,600-second sample of app receive traffic averaged 0.189 GB, and the one-minute receive average is 0.0032 GB. The ratio is 59, which is what a per-interval counter looks like. Ingress is not priced. Postgres and Redis transmit averages rounded to 0.0000 GB/minute, so their egress is below the displayed precision and is not given a dollar figure.

| Service | Avg vCPU | Peak vCPU | vCPU-hours | CPU $ | Avg RAM GB | Peak RAM GB | Limit GB | GB-hours | RAM $ |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 90Plus-app | 0.139 | 1.136 | 23.28 | 0.65 | 1.134 | 4.990 | 6 | 190.5 | 2.64 |
| Postgres | 0.061 | 0.815 | 10.21 | 0.28 | 1.731 | 1.947 | 4 | 290.8 | 4.03 |
| Redis | 0.006 | 0.657 | 1.06 | 0.03 | 0.072 | 0.100 | 4 | 12.1 | 0.17 |
| **Total** | | | **34.55** | **0.96** | | | | **493.4** | **6.84** |

| Service | Volume used, avg / peak / provisioned | Volume $ | Egress estimate | Egress $ |
| --- | --- | --- | --- | --- |
| 90Plus-app | no volume; disk metric stayed 0 | 0 | 4.03 GB sent (0.0004 GB/min × 10,080) | 0.20 |
| Postgres | 1.96 / 2.13 / 5.00 GB | 0.07 | below display precision | not priced |
| Redis | 0.071 / 0.089 / 0.50 GB | 0.00 | below display precision | not priced |

**Priced usage for the measured 7 days: about $8.07.**

| Line | Dollars | Share of the $8.07 |
| --- | --- | --- |
| Postgres RAM | 4.03 | 50% |
| App RAM | 2.64 | 33% |
| All CPU | 0.96 | 12% |
| App egress | 0.20 | 2% |
| Both volumes | 0.07 | 1% |

RAM is about **85%** of this estimate. Postgres RAM alone is half of it. CPU, egress, and disk are not where the money is.

### 1.3 What this is not

- It is not the November invoice. Nine days of the requested window (15–24 November) have no samples.
- It is not a daily bill. The metric API returned min, average, and max, not a per-day cost series. The highest-cost day cannot be named from a bill.
- It does not bill the configured limits. The app is allowed 8 vCPU and 6 GB. It used 0.14 vCPU and 1.13 GB on average. Railway’s page says customers are charged for resources actually used. Shrinking the limit does not shrink this estimate unless the process actually uses less.
- A same-rate sketch for a 30-day month is `8.07 × 30 / 7 ≈ $35` of usage. A same-rate sketch for 15 November 00:00 UTC through 1 December 18:45 UTC (16.8 days) is `8.07 × 16.8 / 7 ≈ $19`. Both are projections. The first nine days were not measured, and a memory peak sat inside the measured week, so the unseen days are not proven identical.

### 1.4 Cost per request, and per user

Last 168 hours, app HTTP API: **340,757** requests (255,971 × 2xx, 78,943 × 3xx, 5,167 × 4xx, 676 × 5xx). A second call a few seconds apart counted 340,759 as the 5xx denominator.

Fully loaded estimate: **$8.07 / 340.757 ≈ $0.024 per 1,000 HTTP requests.** That divides every background minute, including quiet hours, across requests. It is not the marginal cost of one extra call.

Active users were not available. Cost per active user is **not verified**.

There is no unusual dollar spike that can be tied to a day, because there is no daily invoice. The only large resource movement in the measured week is app memory, below.

---

## 2. Services

Three services. One replica each. All were Online at collection. Railway’s 168-hour platform check reported **0 replica failures** and **0 crashed deployments**. Restart counts as a counter were not provided. Each app deploy does restart the process. That is the only restart evidence.

### 90Plus-app

| | |
| --- | --- |
| Runtime | `node dist/src/main.js`, Docker/Railpack, Node process |
| Live deploy | `2b052497`, 2026-12-01 16:27 UTC, commit `0dcdd6f` |
| Domains | `90plus.pro`, and the Railway `*.up.railway.app` hostname |
| CPU limit / used | 8 vCPU configured. Average **0.139**, peak **1.136** |
| RAM limit / used | 6 GB configured. Average **1.134 GB**, peak **4.990 GB**, minimum 0.24 GB inside 144 hours |
| Network | about 0.0032 GB/min in, 0.0004 GB/min out |
| Disk | 0. No volume |

The 4.99 GB peak is older than 120 hours and inside 144 hours. From a collection time of about 18:45 UTC on 1 December, that is **between 2026-11-25 18:45 UTC and 2026-11-26 18:45 UTC**. The last 120 hours never exceeded **3.68 GB**. Memory also returned to about 0.24 GB in the same 144 hours, so this is not a line that only goes up. No `JavaScript heap out of memory` line was in the logs retrieved earlier the same day. A confirmed leak is not established. A peak at 83% of the limit is established.

Current at collection: 0.09 vCPU, 0.98 GB.

### Postgres

| | |
| --- | --- |
| Image | `ghcr.io/railwayapp-templates/postgres-ssl:18` |
| Live since | 2026-11-15 18:34 UTC (redeployed on the first day of the requested window) |
| CPU limit / used | 2 vCPU configured. Average **0.061**, peak **0.815** |
| RAM limit / used | 4 GB configured. Average **1.73 GB**, peak **1.95 GB**, and it does not fall. Minimum of the non-zero band is about 1.6 GB |
| Volume | 5 GB provisioned, **2.03 GB used** at collection, peak 2.13 GB |
| Network | public TCP proxy is enabled. Hostname omitted. Traffic averages were under 0.001 GB/min |

This is the expensive service, and the expense is steady RAM, not a spike and not CPU. Vulnerability-scheduled image updates are configured for parts of Saturday and Sunday. No failed Postgres deploy was in the seven deployments returned (first deploy 2026-05-04).

### Redis

| | |
| --- | --- |
| Image | `redis:8.6.3`, started with `--save 60 1` and a password |
| Live since | 2026-11-15 18:34 UTC |
| CPU limit / used | 2 vCPU configured. Average **0.006**, peak **0.657** |
| RAM limit / used | 4 GB configured. Average **72 MB**, peak **100 MB** |
| Volume | 500 MB provisioned, about **70 MB** used |
| Logs | a 7-day error/warning filter returned 0 lines |
| Network | public TCP proxy is enabled. Hostname omitted |

Redis is cheap because billing follows the 72 MB in use, not the 4 GB ceiling. The ceiling is unused headroom.

---

## 3. Background work

Everything below runs **inside the one app process**. There is no separate worker service on Railway. A deploy restarts HTTP and every timer together.

Frequencies are the code defaults. Several are overridable by environment variables. Variable **values were not read**. Production logs from 1 December do show the 365 live path, the other-leagues batch, calendar sync, and the match-event ingestor all writing in the same minute, so those paths are on. API-Football rate-limit errors on 25, 27, and 30 November show that the API-Football client is also being called.

Execution **counts and durations were not metered**. Railway has no timer histogram. “Total executions” below is `window / interval` only where the job is unconditional. That is a schedule count, not a measured count.

### 3.1 Always-on timers that hit the network or the database

| Process | Default cadence | Overlap guard | Necessary? |
| --- | --- | --- | --- |
| Live match ingestor (`MatchWatcherService` is a wrapper around this) | 5s (`MATCH_EVENT_POLL_MS`) | `tickInFlight` | Yes for subscribed goal pushes. It is one of several 5-second loops |
| Live fixture sync | 5s (`FOOTBALL_LIVE_SYNC_MS`), leader-elected in code | leader election claimed in the log line | Overlaps the ingestor. Both were written to run together from `main.ts` |
| 365 favorite live snapshots | 5s | `unref` only | Overlaps the two loops above. Confirmed in code and by `[365Live]` / favorite ingest logs |
| 365 live clock overlay | 5s (`SCORES365_LIVE_CLOCK_MS`, floor 3s) | `isRunning.liveClock` | Tight poll for the minute display. High call rate for a small UI field |
| 365 all-scores live replace | 20s (floor 10s) | `isRunning.allScoresLive` | Replaces the Redis live list. Runs even when `WORLD_CUP_ONLY_MODE` is on, by comment in the worker |
| `ThreeSixFiveScores` in-process live poll | 4s, only while a live subscription younger than 45s exists | min upstream gap 3s | Extra poll on top of the worker ticks when a client is watching a game |
| Calendar sync | 60s, 15–30s near kickoff | service-local | Yes for list freshness. Stacks with the 365 crons |
| World Cup lineup sync | 30s | `isRunning.lineups` | On only if the 365 experiment and WC sync flags allow it. Flags exist; values were not read |
| World Cup stats sync | 45s | `isRunning.stats` | Same |
| Prediction watcher | 2 min, plus once at boot | `isRunning` plus a Redis/Postgres settle lock and heartbeat | Yes. A second cron that used to double this was removed, per comment in `main.ts` |
| Live Activity push | update 10s, start 30s | two timers | Push fan-out. Cost is Expo and CPU, not a separate Railway service |
| Highlightly sync | cron `*/5 * * * *` | daily budget in code (`HIGHLIGHTLY_DAILY_BUDGET` exists; value not read) | Yes if highlights are a product. Budget is the cost control, and the budget value was not read |
| Other-leagues 365 fixtures batch | cron `3-59/5 * * * *` (every 5 min) | Redis lease, 180s TTL, skip if busy | A log line on 1 December reported **842 fixtures in one batch**. That is a large periodic write |
| Other-leagues 365 live cron | `1-59/2 * * * *` | `isRunning` flag | Second live schedule beside the 20s and 5s timers |
| Other-leagues allscores cron | every 10 min | `isRunning` | Beside the 20s live tick |
| API-Football calendar cron | `1-59/5 * * * *` | `isRunning.calendar` | Runs only if API-Football sync is enabled. Rate-limit errors show the client is used |
| API-Football live cron | `2-59/5 * * * *` | `isRunning.live` | Same. This is a second live poller next to 365 |
| World Cup bulk fixture cron | every 5 min | `isRunning.bulk` | Same gating as the WC intervals |
| World Cup standings | every 10 min | `isRunning.standings` | Low frequency |
| Football background service | 2 hours, standings | `isRunning` | Comment says calendar and live were moved to the dedicated jobs. This one should not be a poll storm |
| Top Scorers Five processor | 10 min | skip if the previous tick is in progress | Game scoring. Not API-Football, per comment |
| Coach King processor | 10 min | same pattern | Same |
| Share and Win rollover | 15 min, plus once at boot | none beyond the promise chain | Small |
| Community orphan sweep | 60 min | single timer | Cleanup |
| Prisma keep-alive | 2 min, `SELECT 1` | `isKeepAliveRunning` | Holds a pool slot. Small |
| `malloc_trim` | 5 min | single timer | Returns freed glibc pages. This is a control for RSS, not a leak |
| Response-cache expiry | 5 min | capped Map, 200 entries, 256 KB per entry | Housekeeping |
| Seed-friends auto boost | 7 min, **only if `SEED_FRIENDS_AUTO_ENABLED=true`** | skip if the previous tick is running | Not required for the product. Default in current code is off |

### 3.2 Cron table in `main.ts`

| Schedule (UTC) | Work |
| --- | --- |
| `45 4 * * *` | Diagnostics retention |
| `0 5 * * *` | Backfill up to 40 finished fixtures missing details |
| `0 2 * * *` | Account deletion. `userQuizState.delete` errors at 02:00 UTC on 25, 26, 28 November and 1 December match this clock. The call is caught in `account-deletion.service.ts`. The query middleware still logs it |
| `0 * * * *` | GDPR maintenance. **One** cron. The old bug, where each hour created another `setInterval`, is described in a comment and is not the current code |
| `30 4 * * *` | Match-event retention |
| `0 1 * * *` | R2 orphan cleanup |
| `0 * * * *` | Stuck reel cleanup. Same minute as GDPR. Different work, possible overlap, not a duplicate |
| `20 * * * *` | Elite badge expiry |
| `*/10 * * * *` | Mux reel reconciliation |
| `15 * * * *` | Mux free-tier headroom |
| `2 * * * *` | Re-engagement push (separate service file) |
| `15 * * * *` | Competition award reminder (separate file) |
| `*/10 * * * *` | Stale NS sweep |
| Data refresh worker | Mondays 04:00, 1st of month 03:00, daily 02:00 |

Paid-plan-only notifiers (lucky wheel, prediction tickets, cooldown, AI check-in, league match watcher every 5 min) start only when `FOOTBALL_API_PLAN` is set and is not `free`. The value was not read, so those jobs are **not confirmed on**.

### 3.3 What is unnecessary, with evidence

**Confirmed overlapping live pollers.** `main.ts` starts the ingestor, live fixture sync, live activity, calendar sync, the other-leagues worker, and the world-cup worker in one boot. The other-leagues worker then starts three more timers (5s favorites, 20s allscores, 5s clock) plus four crons. Logs on 1 December show `[365Live]` every few seconds, `[MatchEventIngestor]` on a similar cadence, and `[CalendarSync]` in the same minute. That is more than one poller for “what is live right now.”

**Confirmed duplicate upstreams.** API-Football rate-limit errors and 365 batch logs both exist in the same week. The code still has an API-Football calendar/live pair and a 365 pair. Both are doing live work.

**Seed-friends job.** Deployed 2026-11-27 21:27 UTC (`74158ca`), disabled by default 2026-11-28 07:14 UTC (`04c8ea2`). For about 10 hours the schedule was +1 friend every 7 minutes on a demo account. Railway cost of that is noise (a few dozen small writes). It is not a resource consumer. It should stay off.

**Not confirmed as returned:** the GDPR interval leak, and an uncapped in-process response cache. Current `responseCache` is capped at 200 entries. Current Redis fallback Map is capped at 500. Current GDPR path is one hourly cron.

**Locks that do exist:** other-leagues fixture batches take a Redis lease; prediction settle has a lock and heartbeat; most ticks have an `isRunning` flag so a slow tick does not stack inside that one function. Those flags do not stop a different function from polling the same match.

---

## 4. Database

### What was measured

Postgres RSS averaged 1.73 GB and peaked at 1.95 GB. Disk used about 2.0 GB of 5 GB. CPU averaged 0.06 vCPU. No connection-refused or “too many clients” line was in the application error extract for 24–30 November (396 `[ERROR]` lines, complete because the count was under the 500-line cap).

`pg_stat_statements`, `pg_stat_activity`, and a list of the 20 heaviest queries were **not retrieved**. No SQL was executed. Slow-query time, sequential scans, N+1 counts, and pool occupancy are **not available**.

### What the code does

| Control | Code |
| --- | --- |
| Pool size | `DATABASE_CONNECTION_POOL_SIZE`, default **10**, written onto `DATABASE_URL` as `connection_limit` if absent. Comment in `prisma.ts` still mentions an older “about 25 connections” Railway cap. The live cap was not read |
| Pool wait | `pool_timeout=10`, `connect_timeout=10` |
| Slow log | Prisma middleware warns above **500 ms**. Those warning totals were not counted. The `[ERROR]` extract was counted; it is failures, not slow successes |
| Keep-alive | `SELECT 1` every 2 minutes unless `DISABLE_KEEPALIVE=true`. The variable exists. The value was not read |
| Retry | Up to 2 retries on connection errors, including `P2037` |

### Confirmed write waste

On 2026-12-01 from 17:04 through 18:05 UTC, `prisma.matchEvent.create` failed the unique key `(fixtureId, eventKey)`, and Postgres logged `duplicate key value violates unique constraint "match_events_fixtureId_eventKey_key"`. The same hour logged `match_event_deliveries_subscriptionId_eventKey_key`. A 300-line sample was mostly this loop, so the 7-day count is **capped and unknown**. The app middleware now logs `MatchEvent` and `MatchEventDelivery` `P2002` at debug, which is why many of them are not in the 396 `[ERROR]` lines. Prisma and Postgres still do the work and still emit `prisma:error`. Commit `ad99c5df5` (2026-10-16) said this noise was quieted. The database is still rejecting the inserts.

That is wasted write I/O and log volume. It is not, by itself, the RAM bill. Postgres RAM was flat all week, including hours without that storm.

Other Prisma failures in the same `[ERROR]` extract, with durations of 5–80 ms, so they are constraint failures rather than slow queries: `TopScorersFiveSquad.create` 42, `Follow.create` 14, `ShareWinReferral.create` 13, `LoginStreak.create` 5, coins balance 2, `UserQuizState.delete` 10. No full-table-scan evidence.

---

## 5. Redis and process memory

| Question | Evidence |
| --- | --- |
| Redis memory | 72 MB average, 100 MB peak, 4 GB limit |
| Key count, hit rate, largest keys, TTL audit | **Not retrieved.** No `INFO` or `MEMORY STATS` was run |
| Does the cache reduce Railway cost? | **Not measured.** Redis itself costs about $0.20 of the $8.07 week. A hit rate would be required to show that it avoids app CPU or egress. Egress is only about $0.20 anyway |
| In-process Maps | Response cache max 200 entries and 256 KB each. Redis-down fallback max 500 entries. Both evict. They are not the unbounded maps described in older comments |
| Timers | `malloc_trim` every 5 minutes is intentional. GDPR no longer nests intervals |
| Large objects | Not sampled from the heap. The 4.99 GB RSS peak is the only large-memory evidence, and it receded |

Caching is doing its product job if the live list is served from Redis. A log line on 1 December said `getLiveFixtures source=redis` in 25–42 ms for 43 fixtures. That is one observation, not a hit ratio. It does show Redis absorbing a hot read that would otherwise hit Postgres or 365.

---

## 6. API traffic

### Railway HTTP, last 168 hours

| | Count | Share |
| --- | --- | --- |
| All requests | 340,757 | 100% |
| 2xx | 255,971 | 75.1% |
| 3xx | 78,943 | 23.2% |
| 4xx | 5,167 | 1.52% |
| 5xx | 676 | 0.20% of 340,759 on the error-rate call |
| Last 24 hours | 43,102 total, 46 fives (0.11%), 381 fours | |

Per-route counts and “requests with no user online” were **not available**. The status filter on HTTP logs did not return a 5xx sample. Latency: the slowest 7-day p95 bucket was **24,891 ms** at 2026-11-25 21:12 UTC (61 buckets). The slowest 24-hour p95 bucket was **8,118 ms** at 2026-12-01 17:00 UTC, the same hour as the match-event duplicate-key storm. `GET /api/football/widget/followed` stayed at or under **674 ms** p95 for the week. Correlation with the storm is not proof of cause.

3xx at 23% is mostly `304` from cache revalidation in the sampled logs, which is the cache working, not a redirect loop.

### External APIs

No provider invoice was pulled. Counts below are error lines, not total calls.

| Provider | What was actually seen | Volume of successful calls |
| --- | --- | --- |
| API-Football | `Rate limit exceeded` on 25 November (00:31 and 01:01 UTC), 27 November (01:55 and 22:01), 30 November (22:47). 18 explicit errors plus 18 companion lines in the 7-day extract | **Not counted.** A Redis quota guard exists (`67e055471`, 4 September). It did not stop these errors |
| 365 Scores | Continuous. Example: 842 fixtures in one batch at 02:00 UTC on 1 December; live list refresh every few seconds | **Not counted** |
| Highlightly | Log at 02:00 UTC on 1 December: 7 requests for 30 November, 12 requests for 1 December | Those two lines only. Daily budget value not read |
| OpenRouter | 67 × `401 User not found` in the 7-day extract, also present on 19 November | Success count **not retrieved** |
| Gemini | 20 × HTTP 429 and 5 × HTTP 503 in the extract, plus one timeout | Success count **not retrieved** |
| Expo push | 129 receipt error headers in the extract; 3 upstream 503 timeouts on 24 November only | Success count **not retrieved** |
| Clerk | 1 `ClerkAPIResponseError` on device-session resume, 1 December 07:43 UTC | Not a traffic problem on this evidence |
| Mux | Reconciliation cron every 10 minutes and an hourly headroom check. No Mux quota total | **Not counted** |

Chat failures are a product outage for the calls that hit them. They are not a Railway line item. Gemini 429 means the app was still sending after quota. The October commit that adds a cooldown did not end the November 429s.

Duplicate live polling (section 3) is the main “requests without a user click” pattern. The 5-second loops run whether or not someone has the match open. How many of those upstream calls returned a cached body was not measured.

---

## 7. CPU, memory, and the old leaks

| Suspected issue | Status in this audit |
| --- | --- |
| Unbounded in-process cache | **Not present** in the two caches inspected. Caps are 200 and 500 |
| GDPR `setInterval` leak | **Not present** in current `main.ts`. One hourly cron calls `runGdprMaintenanceJobs` directly |
| Overlapping live workers | **Present.** See section 3 |
| API-Football and 365 both polling | **Present**, from logs of both in the same week |
| Cache bypass on the hot live list | **Not shown** for the one `source=redis` sample. A general bypass rate was not measured |
| Event-loop blockage or infinite loop | **Not confirmed.** CPU peaked at 1.14 vCPU against an 8 vCPU limit and averaged 0.14 |
| Confirmed memory leak | **Not confirmed.** RSS hit 4.99 GB once in the 25–26 November window and was back under 3.68 GB for the next five days, with a minimum of 0.24 GB |
| Native heap growth toward 2 GB | The 1 November commit `854432223` and `native-heap.ts` exist specifically because RSS climbed while the V8 heap stayed near 200 MB. Current week average is 1.13 GB and the peak is 4.99 GB. The trimmer is running. It did not keep the peak under 2 GB. That does not prove the leak returned; it proves RSS can still reach 5 GB |

`startNativeHeapRelease()` runs at import, before listen. `GLIBC_TUNABLES` and `MALLOC_ARENA_MAX` are set as variable names on the service. Values were not read.

---

## 8. Deploys from 15 November to 1 December

Source: Railway deployment list. The failed-status query returned **31** rows with a cap of 50, so the failed set is complete for the project’s visible history. The success list is capped at the newest **50**, which only reaches back to **2026-11-26 00:14 UTC**. Successes from 15–25 November, other than the fact that they are not in the failed list, were not enumerated.

| Fact | Evidence |
| --- | --- |
| Postgres and Redis redeployed | 2026-11-15 18:34 UTC, both SUCCESS, still the live deployments on 1 December |
| App failures inside the window | One: `1677d319`, 2026-11-16 17:51 UTC, commit `cda6094` (light matches theme). Image build finished. Migrate reported no pending migrations. The log then ends. No user outage was proven. `railway.toml` keeps the previous deploy serving when pre-deploy fails; that was not re-checked for this id |
| App failures before the window | 30 older FAILED rows, from 2026-05-15 through 2026-11-07. None `CRASHED` |
| Newest 50 app deploys | 2026-11-26 00:14 UTC through 2026-12-01 16:27 UTC. All SUCCESS, then REMOVED when the next one replaced them. **Zero failures** |
| What those 50 changed | Mostly UI, chat wording, and Share and Win. Not a worker rewrite. Exceptions below |

Deploys that touch resource behavior inside the window:

| When (UTC) | Commit | What changed | Metric evidence |
| --- | --- | --- | --- |
| 2026-11-15 18:34 | Postgres and Redis images | Data stores moved onto the deployments that are still live | No metric series exists for the hours after this restart. Current week shows both stable |
| 2026-11-27 21:27 | `74158ca` | Seed-friends interval every 7 minutes | No CPU or RAM step is visible in the weekly min/avg/max. The job is too small to move a 1-minute average |
| 2026-11-28 07:14 | `04c8ea2` | That interval off unless the env flag is true | Same |
| 2026-11-30 22:46–23:11 | `2a55ad6`, `3da038d`, `e041254` | Chat dialect and name parsing | Last OpenRouter 401 in the complete extract is 22:19 UTC, before these deploys. The extract has no further 401 through 1 December 17:07 UTC. The commits do not change provider credentials. The gap is not a verified fix |
| 2026-12-01 15:35–16:27 | `7f7ba52`, `43a1336`, `0dcdd6f` | King ranking and Share and Win prize | Match-event duplicate-key errors **continued after** the 16:27 deploy, from 17:04 UTC. These commits did not touch that write path |

Fifty deploys in six days means about fifty process restarts, each of which re-queues startup sync unless `STARTUP_SYNC_DISABLED` is true. The variable exists. The value was not read. A boot path in the other-leagues worker still enqueues catalog, allscores, live, and a fixture batch when that flag is false. Builds are free. The restarts themselves are not a line item. They do make “is this timer only started once” harder to trust across the week.

No deploy in the newest 50 lines up with the 4.99 GB peak (25–26 November). The success list does not even start until 26 November 00:14 UTC, which is inside or just after that peak window. A deploy-to-peak link is **not established**.

Git, local `main`, same SHA Railway is running: 871 commits since 2026-09-03, of which 136 subjects start with fix or perf. That is a commit count, not a resolved-incident count.

---

## 9. Financial answers

| Question | Answer |
| --- | --- |
| Total infrastructure spending, 15 Nov–1 Dec | **Not retrieved** |
| Daily spending | **Not retrieved** |
| Priced usage, last 7 days only | **About $8.07**, of which $6.84 is RAM |
| Most expensive service | **Postgres**, about $4.38 of the $8.07 (RAM $4.03, CPU $0.28, volume $0.07) |
| Most expensive resource | **RAM**, about 85% |
| App share | about $3.49 (RAM $2.64, CPU $0.65, egress $0.20) |
| Redis share | about $0.20 |
| 30-day usage if this week repeated | **About $35**, a projection |
| Same-rate sketch of the full 16.8-day window | **About $19**, a projection, and the first 9 days were not sampled |
| Invoice after included credit | Unknown until the plan is known. If usage in a calendar month is about $35, Hobby and Pro both end with a bill near that usage number, because both included credits are smaller than $35. That sentence is the pricing page’s rule applied to a projection, not a charge |
| Cost per 1,000 requests | **About $0.024**, fully loaded, last 7 days |
| Cost per active user | **Not verified** |
| Idle consumption | Postgres holds ~1.7 GB continuously, including low-CPU minutes. That is the idle bill. Redis at 72 MB is idle and cheap. The app at 1.1 GB average is the other steady cost |
| Savings that the measurements support | See section 10. They are small next to Postgres RAM |

---

## 10. Assessment

### Score: 58 / 100

This is a judgment from the evidence above, not an SLO.

| Slice | Score | Why |
| --- | --- | --- |
| Staying up | 14/20 | No replica crash. 0.20% of requests were 5xx. Chat providers failed for days |
| Using what it allocates | 14/20 | Real CPU and RAM are far under the limits. The app still touched 83% of its RAM limit once |
| Knowing the bill | 6/15 | No invoice, no daily cost, nine days of the window missing |
| Database | 8/15 | Stable and not full. Duplicate-key writes continue. No query stats |
| Background work | 8/15 | Locks exist on individual ticks. Several live pollers still run together |
| Room for 10× | 8/15 | CPU headroom is real. One process, one Postgres, pool default 10, and pollers that do not scale with users |
| **Total** | **58/100** | |

### Findings

#### H1. Postgres RAM is half the estimated bill, and it is steady

1. Description. About $4.03 of $8.07 in the measured week is Postgres memory at 1.73 GB average.
2. Evidence. 10,081 one-minute samples, peak 1.95 GB, disk 2.0 GB.
3. Cause. Working set of this database at its current `shared_buffers` and cache. Not proven to be bloat, a leak, or a missing index.
4. Impact. This is the infrastructure cost. It does not fall at night.
5. Cost. About $17 of a projected $35 month if the week repeats.
6. Action. Read `pg_stat_statements` and cache hit ratio before changing memory. Do not expect a smaller Railway limit to change the bill.

#### H2. Several live pollers run at once

1. Description. Ingestor, live fixture sync, 365 favorites, 365 clock, 365 allscores, calendar sync, and possibly API-Football live are scheduled together. Production logs show more than one of them in the same minute.
2. Evidence. `main.ts`, `otherLeaguesSync.service.ts`, `live-match-ingestor.service.ts`, and 1 December logs (`[365Live]`, `[MatchEventIngestor]`, `[CalendarSync]`, a 842-fixture batch).
3. Cause. Each feature added its own timer. Per-tick `isRunning` flags do not collapse the set.
4. Impact. Upstream quota (the API-Football 429s), write load (the duplicate match-event inserts), and log volume. Not the majority of the Railway bill, because CPU is 12% of the estimate.
5. Cost. App CPU for the whole week is $0.65. Even a large cut in polling is cents per day.
6. Action. One live scheduler, one upstream per competition, and `upsert` instead of `create` for match events. Measure upstream calls before and after.

#### H3. Match-event writes reject duplicates on a hot tick

1. Description. `create` against a unique `(fixtureId, eventKey)` during ingest.
2. Evidence. App `prisma:error` and Postgres `duplicate key` from 17:04 to 18:05 UTC on 1 December, after the current deploy. Commit `ad99c5df5` did not stop it.
3. Cause. Insert instead of upsert on a path that runs every few seconds.
4. Impact. Extra WAL and error logs. The existing row means that event was not dropped by the failed insert. User-visible double notifications were not proven.
5. Cost. Not separable in the RAM average.
6. Action. `upsert` or `createMany` with `skipDuplicates`, and stop logging the expected race at Prisma’s stdout.

#### H4. Single process, single database, pool default 10

1. Description. HTTP, Socket.IO, Bull, and every cron share one container. Prisma defaults to 10 connections.
2. Evidence. Service list has no worker. `prisma.ts` default `CONNECTION_POOL_SIZE` is 10. Live value was not read.
3. Cause. Architecture choice, reasonable at this size.
4. Impact. A bad tick can raise RSS and latency for API traffic. The 17:00 UTC p95 bucket of 8.1 seconds sits in the duplicate-key hour. Not proven as the cause.
5. Cost. No second service to pay for. The trade is blast radius, not dollars.
6. Action. Before 10× traffic, split pollers out and re-measure the pool. Do not raise the pool to 10× without knowing Postgres `max_connections`.

#### M1. App RSS reached 4.99 GB once

1. Description. Peak inside 25–26 November, then a week under 3.68 GB.
2. Evidence. 144-hour max 4.990 GB, 120-hour max 3.677 GB, 168-hour minimum 0.24 GB.
3. Cause. Not identified. The native-heap note about glibc holding pages is a suspect, not a confirmation.
4. Impact. Headroom over the 6 GB limit was about 1 GB at the peak. No OOM kill was found.
5. Cost. The average, which is what the estimate uses, stayed 1.13 GB. The peak does not dominate the week’s dollars.
6. Action. Keep the trimmer. Log RSS on a timer if another peak needs a cause. Do not call this a confirmed leak.

#### M2. External chat and football quotas fail open

1. Description. OpenRouter 401 and Gemini 429/503 through 30 November. API-Football rate limit in four bursts.
2. Evidence. 93 chat-provider `[ERROR]` lines and 18 rate-limit lines in the complete 7-day extract.
3. Cause. Credentials or quota, plus retries. Not a Railway CPU issue.
4. Impact. Users get failed chat and delayed football data. Railway cost of a failed call is tiny.
5. Cost. Not on this bill. It is on those vendors’ bills, which were not retrieved.
6. Action. Fix the OpenRouter credential. Confirm the API-Football guard actually wraps the calls that logged the rate limit.

#### M3. Deploy churn

1. Description. About 50 app releases from 26 November to 1 December, zero of them failed.
2. Evidence. Deployment list.
3. Cause. Shipping cadence.
4. Impact. Each one restarts every timer. Startup sync may stampede if it is not disabled.
5. Cost. Builds are free. Runtime overlap during drain (30 seconds configured) was not measured.
6. Action. Leave `STARTUP_SYNC_DISABLED` on for production boots, or confirm it already is. The value was not read here.

#### M4. Public TCP proxies on Postgres and Redis

1. Description. Both data stores have a public TCP proxy in addition to the private network.
2. Evidence. Service config. Endpoints are omitted on purpose.
3. Cause. Convenience for local admin tools.
4. Impact. Password-protected, but reachable from the internet. This is a security exposure, not a cost.
5. Cost. None identified.
6. Action. Drop the public proxies if nothing outside Railway needs them.

#### L1. Limits look expensive and are not the bill

The app limit is 8 vCPU and 6 GB. Postgres and Redis limits are 2 vCPU and 4 GB. Priced at full limit for a week, the app alone would look like tens of dollars. Measured use is about $3.49 for the app. Cutting unused limit does not create the savings. Cutting unused **work** barely does either, because the work is CPU and CPU is $0.96 for all three services.

#### L2. Seed-friends interval

Ran by schedule for about 10 hours on 27–28 November, then the default became off. Not an infrastructure cost.

#### L3. Old leaks checked and not found in current code

GDPR nested intervals, and the uncapped response Map. Both have a current bound.

### Priority order

1. Get an invoice export for November so section 1 can be replaced with charges. Until then, do not quote $8.07 or $35 as money already paid.
2. Collapse live polling to one scheduler and stop `matchEvent.create` from fighting the unique key.
3. Repair OpenRouter 401. That is user-facing and already repeated for more than a week.
4. Read Postgres `pg_stat_statements` and `max_connections` before any pool or memory change.
5. Remove public database proxies.
6. Do not resize Railway limits expecting a lower bill.

### Can this support 10× users?

**Not efficiently, and not proven safely.**

What scales without a redesign: CPU. Average 0.14 vCPU and a peak of 1.14, against 8, can absorb several times the current request CPU if the work stays similar to today.

What does not: one Node process holds HTTP, sockets, and every poller. Pollers do not get cheaper per user; they are already running for the whole football day. Postgres is one instance at 1.7 GB and already half the estimate. The Prisma default is 10 connections. External quotas already return 429 and 401 at today’s volume. The app RAM limit was 83% consumed once this week without 10× traffic.

A 10× request rate would not be a 10× Railway bill if the bill stays dominated by fixed RAM. It would be a reliability problem first: pool, event loop, upstream quotas, and the 6 GB ceiling. Efficient 10× means a separate worker process, one live poll path, upserts instead of conflicting inserts, and a Postgres plan chosen from query stats rather than from this week’s average.

### Savings the evidence supports

| Action | Effect on the measured week | Confidence |
| --- | --- | --- |
| Lower CPU/RAM **limits** to match average use | **$0.** Billing follows use, not the ceiling | High, from Railway’s pricing page |
| Cut duplicate pollers aggressively | Well under $1 in that week, because all CPU together is $0.96 | Medium |
| Shrink Postgres RAM without a query study | Unknown, and likely to hurt cache hit rate | Low. Do not book this as savings |
| Turn off Redis | Saves about $0.20 and pushes its 72 MB of keys into Postgres or the app | High that the saving is small |
| Fix chat and football quota | Saves vendor calls, not this Railway estimate | High that it is not a Railway saving |

There is no evidence-backed path to a large Railway reduction. The system is already inexpensive relative to its limits. The waste is duplicate polling, rejected writes, and missing cost visibility, not an idle 8-vCPU machine being billed as 8 vCPUs.

---

## 11. Evidence limits

| Gap | Consequence |
| --- | --- |
| No invoice, credit balance, or plan name | Sections 1 and 9 are priced usage, not charges |
| Metrics retained 168 hours, not from 15 November | 15–24 November consumption is unknown |
| Metric API returns min/avg/max, not a daily series | No honest “most expensive day” |
| Network total is inferred from per-minute averages | Egress dollars can be wrong if the metric is not a counter. The 59× check against the hourly sample is the support for treating it as one |
| No `pg_stat_statements`, Redis `INFO`, or provider invoices | No top-20 queries, no hit rate, no API-Football call total |
| Env values not read | Some crons may be off. The ones named from logs are on |
| Deployment success list capped at 50 | Deploys from 15–25 November are not itemized |
| Sentry not authenticated | Application traces beyond Railway logs were not used |

Nothing in this file was filled in to make the window look complete.
