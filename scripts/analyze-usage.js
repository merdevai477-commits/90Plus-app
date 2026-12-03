#!/usr/bin/env node
'use strict';

const fs = require('fs');

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/analyze-usage.js <railway-log-file>');
  process.exit(1);
}

const text = fs.readFileSync(file, 'utf8');

function timestampOf(line) {
  const match = line.match(/\[(\d{4}-\d{2}-\d{2}T[^\]]+)\]/);
  return match ? match[1] : null;
}

function extract(tag) {
  const marker = `[${tag}]`;
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(marker);
    if (at < 0) continue;
    const jsonAt = line.indexOf('{', at + marker.length);
    if (jsonAt < 0) continue;
    try {
      rows.push({ ts: timestampOf(line), data: JSON.parse(line.slice(jsonAt)) });
    } catch {
      // Skip a torn line. One bad log line is not a failed experiment.
    }
  }
  return rows;
}

function stats(values) {
  if (!values.length) return null;
  const sum = values.reduce((total, value) => total + value, 0);
  return {
    min: Math.min(...values),
    avg: Math.round((sum / values.length) * 10) / 10,
    max: Math.max(...values),
    last: values[values.length - 1],
    n: values.length,
  };
}

function quarterAvg(values, which) {
  if (values.length < 4) return null;
  const size = Math.max(1, Math.floor(values.length / 4));
  const slice = which === 'first' ? values.slice(0, size) : values.slice(values.length - size);
  return slice.reduce((total, value) => total + value, 0) / slice.length;
}

const usage = extract('Usage');
const loops = extract('LoopStats');
const routes = extract('RouteStats');

console.log(`parsed usage=${usage.length} loopStats=${loops.length} routeStats=${routes.length}`);

const fields = ['rssMb', 'heapMb', 'externalMb', 'arrayBuffersMb'];
for (const field of fields) {
  const summary = stats(usage.map((row) => Number(row.data[field])).filter((value) => Number.isFinite(value)));
  console.log(`${field} ${summary ? `min=${summary.min} avg=${summary.avg} max=${summary.max} last=${summary.last} n=${summary.n}` : 'no samples'}`);
}

const rankedRss = usage
  .map((row) => ({ ts: row.ts || 'unknown', rssMb: Number(row.data.rssMb) }))
  .filter((row) => Number.isFinite(row.rssMb))
  .sort((a, b) => b.rssMb - a.rssMb);
console.log('top RSS peaks:');
for (const row of rankedRss.slice(0, 5)) console.log(`  ${row.ts} rssMb=${row.rssMb}`);

const above3 = rankedRss.filter((row) => row.rssMb > 3072);
console.log(above3.length ? `RSS above 3 GB: ${above3.map((row) => `${row.ts}=${row.rssMb}`).join(', ')}` : 'RSS above 3 GB: none');

const heap = usage.map((row) => Number(row.data.heapMb)).filter((value) => Number.isFinite(value));
const firstHeap = quarterAvg(heap, 'first');
const lastHeap = quarterAvg(heap, 'last');
if (firstHeap != null && lastHeap != null) {
  const growth = ((lastHeap - firstHeap) / Math.max(firstHeap, 1)) * 100;
  console.log(`heapMb quarter trend: first=${firstHeap.toFixed(1)} last=${lastHeap.toFixed(1)} change=${growth.toFixed(1)}%${growth > 20 ? ' FLAG >20%' : ''}`);
} else {
  console.log('heapMb quarter trend: need at least 4 usage samples');
}

const lastUsage = usage.length ? usage[usage.length - 1].data : null;
if (lastUsage) {
  console.log(`RSS minus heap (last): ${Number(lastUsage.rssMb) - Number(lastUsage.heapMb)} MB`);
}

const loopTotals = new Map();
for (const row of loops) {
  for (const [name, counter] of Object.entries(row.data)) {
    if (!counter || typeof counter !== 'object') continue;
    const current = loopTotals.get(name) || { ticks: 0, skipped: 0, errors: 0, durationMs: 0, maxDurationMs: 0 };
    const ticks = Number(counter.ticks) || 0;
    current.ticks += ticks;
    current.skipped += Number(counter.skippedBecauseRunning) || 0;
    current.errors += Number(counter.errors) || 0;
    current.durationMs += ticks * (Number(counter.avgDurationMs) || 0);
    current.maxDurationMs = Math.max(current.maxDurationMs, Number(counter.maxDurationMs) || 0);
    loopTotals.set(name, current);
  }
}
console.log('loops:');
if (!loopTotals.size) console.log('  no samples');
for (const [name, counter] of loopTotals) {
  const avg = counter.ticks > 0 ? Math.round(counter.durationMs / counter.ticks) : 0;
  console.log(`  ${name} ticks=${counter.ticks} skipped=${counter.skipped} errors=${counter.errors} avgDurationMs=${avg} maxDurationMs=${counter.maxDurationMs}`);
}

const routeTotals = new Map();
for (const row of routes) {
  const list = Array.isArray(row.data.routes) ? row.data.routes : [];
  for (const route of list) {
    const current = routeTotals.get(route.route) || { count: 0, bytes: 0, status304: 0, p95Ms: 0 };
    current.count += Number(route.count) || 0;
    current.bytes += Number(route.bytes) || 0;
    current.status304 += Number(route.status304) || 0;
    current.p95Ms = Math.max(current.p95Ms, Number(route.p95Ms) || 0);
    routeTotals.set(route.route, current);
  }
}
console.log('top routes by bytes (p95Ms is the max per-window histogram bound, not a combined percentile):');
const topRoutes = [...routeTotals.entries()].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 10);
if (!topRoutes.length) console.log('  no samples');
for (const [route, counter] of topRoutes) {
  console.log(`  ${route} bytes=${counter.bytes} count=${counter.count} status304=${counter.status304} p95Ms<=${counter.p95Ms}`);
}

console.log('verdict:');
console.log('  H1 Postgres memory is not in these app logs. Compare snapshots/pg-*.txt seq_tup_read and the Railway Postgres memory series. A climb toward 1.8 GB means a new scan source.');
if (lastUsage) {
  const gap = Number(lastUsage.rssMb) - Number(lastUsage.heapMb);
  console.log(`  H2 ${gap > 400 ? 'supported: RSS is well above the heap, so the resident memory is native/glibc/buffers rather than JS objects.' : 'not supported by the last sample: the RSS-heap gap is small, so look at heap growth before blaming glibc.'}`);
}
if (firstHeap != null && lastHeap != null && lastHeap > firstHeap * 1.2) {
  console.log('  H2 counter-evidence: heapMb grew more than 20% across the window, which is consistent with a JS leak.');
}
const buffers = usage.map((row) => Number(row.data.arrayBuffersMb)).filter((value) => Number.isFinite(value));
const external = usage.map((row) => Number(row.data.externalMb)).filter((value) => Number.isFinite(value));
const bufferGrowth = quarterAvg(buffers, 'first') != null && quarterAvg(buffers, 'last') > quarterAvg(buffers, 'first') * 1.2;
const externalGrowth = quarterAvg(external, 'first') != null && quarterAvg(external, 'last') > quarterAvg(external, 'first') * 1.2;
console.log(`  H3 ${bufferGrowth || externalGrowth ? 'supported: arrayBuffersMb or externalMb grew more than 20% from the first quarter to the last.' : 'not shown: arrayBuffersMb and externalMb did not grow more than 20% across the window.'}`);
console.log(`  H4 ${above3.length ? `a spike above 3 GB was logged (${above3.length} sample(s)). Compare those timestamps with deploys and the LoopStats maxDurationMs in the same 5 minutes.` : 'no RSS sample crossed 3 GB, so this window did not reproduce the November 25 spike.'}`);
const busy = [...loopTotals.entries()].filter(([, counter]) => counter.ticks > 0);
console.log(`  H5 ${busy.length ? `${busy.length} live loops ran during the window. Tick counts and durations show they are alive; these counters do not attribute RSS bytes to a loop. The next experiment is still to disable one loop at a time.` : 'no loop ticks were recorded. Confirm EXPERIMENT_METRICS was on and the new deploy was the one serving traffic.'}`);
