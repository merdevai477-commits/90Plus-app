/**
 * 24-hour memory experiment. Observation only.
 *
 * EXPERIMENT_METRICS=false turns every recorder and log line off.
 * Unset or any other value keeps it on, so no code deploy is required to disable it.
 *
 * Prisma 5 keeps its pg pool inside the query engine, and the metrics preview
 * feature is not enabled in schema.prisma. pgPoolTotal / pgPoolIdle / pgPoolWaiting
 * are therefore not readable without a behavior-changing config edit, and are omitted.
 *
 * Per-tick DB and HTTP counts are omitted too: there is no existing per-tick
 * counter, and a global Prisma wrapper is out of scope for this experiment.
 */

import { monitorEventLoopDelay, type IntervalHistogram } from 'perf_hooks';
import { logger } from './logger';
import { isRedisConnected } from '../lib/redis';

export type ExperimentLoopName =
  | 'ingestor'
  | 'fixtureSync'
  | 'favoriteHot'
  | 'allScoresLive'
  | 'liveClock'
  | 'scores365Poll';

const LOOP_NAMES: ExperimentLoopName[] = [
  'ingestor',
  'fixtureSync',
  'favoriteHot',
  'allScoresLive',
  'liveClock',
  'scores365Poll',
];

const LATENCY_BUCKETS_MS = [10, 25, 50, 100, 200, 400, 800, 1500, 3000, 6000];
const MAX_TRACKED_ROUTES = 200;

type LoopCounter = {
  ticks: number;
  skippedBecauseRunning: number;
  errors: number;
  durationSumMs: number;
  maxDurationMs: number;
};

type RouteCounter = {
  count: number;
  bytes: number;
  status304: number;
  buckets: number[];
};

let eventLoopHistogram: IntervalHistogram | null = null;
let lastCpuSample = process.cpuUsage();
let lastCpuAt = Date.now();

const loops = new Map<ExperimentLoopName, LoopCounter>();
const routes = new Map<string, RouteCounter>();
let otherRoutes = emptyRoute();

export function experimentMetricsEnabled(): boolean {
  try {
    const raw = process.env.EXPERIMENT_METRICS;
    if (raw == null || raw.trim() === '') return true;
    const value = raw.trim().toLowerCase();
    return value !== 'false' && value !== '0' && value !== 'off';
  } catch {
    return true;
  }
}

function emptyLoop(): LoopCounter {
  return { ticks: 0, skippedBecauseRunning: 0, errors: 0, durationSumMs: 0, maxDurationMs: 0 };
}

function emptyRoute(): RouteCounter {
  return { count: 0, bytes: 0, status304: 0, buckets: Array(LATENCY_BUCKETS_MS.length + 1).fill(0) };
}

function loopCounter(name: ExperimentLoopName): LoopCounter {
  let counter = loops.get(name);
  if (!counter) {
    counter = emptyLoop();
    loops.set(name, counter);
  }
  return counter;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function mb(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

function ensureEventLoopHistogram(): void {
  if (eventLoopHistogram || !experimentMetricsEnabled()) return;
  eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 });
  eventLoopHistogram.enable();
}

function readEventLoopLag(): { eventLoopLagMsMean: number; eventLoopLagMsP99: number } {
  ensureEventLoopHistogram();
  if (!eventLoopHistogram) return { eventLoopLagMsMean: 0, eventLoopLagMsP99: 0 };
  const mean = eventLoopHistogram.mean / 1e6;
  const p99 = eventLoopHistogram.percentile(99) / 1e6;
  eventLoopHistogram.reset();
  return {
    eventLoopLagMsMean: round1(Number.isFinite(mean) ? mean : 0),
    eventLoopLagMsP99: round1(Number.isFinite(p99) ? p99 : 0),
  };
}

export function noteLoopSkip(name: ExperimentLoopName): void {
  try {
    if (!experimentMetricsEnabled()) return;
    loopCounter(name).skippedBecauseRunning += 1;
  } catch {
    // Measurement must never affect the loop.
  }
}

export function noteLoopTick(name: ExperimentLoopName, durationMs: number, errored: boolean): void {
  try {
    if (!experimentMetricsEnabled()) return;
    const counter = loopCounter(name);
    const duration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
    counter.ticks += 1;
    counter.durationSumMs += duration;
    if (duration > counter.maxDurationMs) counter.maxDurationMs = duration;
    if (errored) counter.errors += 1;
  } catch {
    // Measurement must never affect the loop.
  }
}

function latencyBucket(durationMs: number): number {
  for (let i = 0; i < LATENCY_BUCKETS_MS.length; i += 1) {
    if (durationMs <= LATENCY_BUCKETS_MS[i]) return i;
  }
  return LATENCY_BUCKETS_MS.length;
}

function p95Ms(counter: RouteCounter): number {
  if (counter.count <= 0) return 0;
  const target = Math.ceil(counter.count * 0.95);
  let seen = 0;
  for (let i = 0; i < counter.buckets.length; i += 1) {
    seen += counter.buckets[i];
    if (seen >= target) return LATENCY_BUCKETS_MS[Math.min(i, LATENCY_BUCKETS_MS.length - 1)];
  }
  return LATENCY_BUCKETS_MS[LATENCY_BUCKETS_MS.length - 1];
}

export function noteRouteResponse(route: string, statusCode: number, durationMs: number, bytes: number): void {
  try {
    if (!experimentMetricsEnabled()) return;
    const key = route || 'UNMATCHED';
    let counter = routes.get(key);
    if (!counter) {
      if (routes.size >= MAX_TRACKED_ROUTES) {
        counter = otherRoutes;
      } else {
        counter = emptyRoute();
        routes.set(key, counter);
      }
    }
    counter.count += 1;
    counter.bytes += Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : 0;
    if (statusCode === 304) counter.status304 += 1;
    const duration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
    counter.buckets[latencyBucket(duration)] += 1;
  } catch {
    // Measurement must never affect the response.
  }
}

export function chunkBytes(chunk: unknown): number {
  try {
    if (chunk == null || typeof chunk === 'function') return 0;
    if (typeof chunk === 'string') return Buffer.byteLength(chunk);
    if (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array) return chunk.byteLength;
    return 0;
  } catch {
    return 0;
  }
}

function routeSnapshot(counter: RouteCounter): { count: number; bytes: number; status304: number; p95Ms: number } {
  return {
    count: counter.count,
    bytes: counter.bytes,
    status304: counter.status304,
    p95Ms: p95Ms(counter),
  };
}

export function sampleExperimentUsage(): Record<string, number | boolean> {
  const mem = process.memoryUsage();
  const cpu = process.cpuUsage(lastCpuSample);
  const elapsedMs = Math.max(1, Date.now() - lastCpuAt);
  lastCpuSample = process.cpuUsage();
  lastCpuAt = Date.now();
  const proc = process as NodeJS.Process & {
    _getActiveHandles?: () => unknown[];
    _getActiveRequests?: () => unknown[];
  };
  const lag = readEventLoopLag();
  return {
    rssMb: mb(mem.rss),
    heapMb: mb(mem.heapUsed),
    heapTotalMb: mb(mem.heapTotal),
    externalMb: mb(mem.external),
    arrayBuffersMb: mb(mem.arrayBuffers ?? 0),
    uptimeSec: Math.round(process.uptime()),
    cpuPct: round1(((cpu.user + cpu.system) / 1000 / elapsedMs) * 100),
    activeHandles: proc._getActiveHandles?.().length ?? -1,
    activeRequests: proc._getActiveRequests?.().length ?? -1,
    eventLoopLagMsMean: lag.eventLoopLagMsMean,
    eventLoopLagMsP99: lag.eventLoopLagMsP99,
    redisConnected: isRedisConnected(),
  };
}

function drainLoops(): Record<string, { ticks: number; skippedBecauseRunning: number; errors: number; avgDurationMs: number; maxDurationMs: number }> {
  const out: Record<string, { ticks: number; skippedBecauseRunning: number; errors: number; avgDurationMs: number; maxDurationMs: number }> = {};
  for (const name of LOOP_NAMES) {
    const counter = loops.get(name) ?? emptyLoop();
    out[name] = {
      ticks: counter.ticks,
      skippedBecauseRunning: counter.skippedBecauseRunning,
      errors: counter.errors,
      avgDurationMs: counter.ticks > 0 ? Math.round(counter.durationSumMs / counter.ticks) : 0,
      maxDurationMs: Math.round(counter.maxDurationMs),
    };
  }
  loops.clear();
  return out;
}

function drainRoutes(): { routes: Array<{ route: string; count: number; bytes: number; status304: number; p95Ms: number }>; other: { count: number; bytes: number; status304: number; p95Ms: number } } {
  const ranked = [...routes.entries()]
    .map(([route, counter]) => ({ route, ...routeSnapshot(counter) }))
    .sort((a, b) => b.bytes - a.bytes || b.count - a.count)
    .slice(0, 10);
  const other = routeSnapshot(otherRoutes);
  routes.clear();
  otherRoutes = emptyRoute();
  return { routes: ranked, other };
}

/** One combined flush for the existing 5-minute timer. Never throws. */
export function flushExperimentMetrics(): void {
  try {
    if (!experimentMetricsEnabled()) return;
    logger.info(`[Usage] ${JSON.stringify(sampleExperimentUsage())}`);
    logger.info(`[LoopStats] ${JSON.stringify(drainLoops())}`);
    logger.info(`[RouteStats] ${JSON.stringify(drainRoutes())}`);
  } catch {
    // Measurement must never crash the process.
  }
}
