import { logger } from '../logger';
import {
  flushExperimentMetrics,
  noteLoopSkip,
  noteLoopTick,
  noteRouteResponse,
} from '../experiment-metrics';

jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('../../lib/redis', () => ({
  isRedisConnected: () => true,
}));

const info = logger.info as jest.Mock;

function logged(tag: string): unknown[] {
  return info.mock.calls
    .map((call) => String(call[0]))
    .filter((line) => line.startsWith(tag))
    .map((line) => JSON.parse(line.slice(tag.length).trim()));
}

describe('experiment metrics', () => {
  const original = process.env.EXPERIMENT_METRICS;

  beforeEach(() => {
    delete process.env.EXPERIMENT_METRICS;
    info.mockClear();
    flushExperimentMetrics();
    info.mockClear();
  });

  afterAll(() => {
    if (original == null) delete process.env.EXPERIMENT_METRICS;
    else process.env.EXPERIMENT_METRICS = original;
  });

  it('counts loop ticks and skips, then resets on flush', () => {
    noteLoopTick('ingestor', 40, false);
    noteLoopTick('ingestor', 60, true);
    noteLoopSkip('ingestor');
    flushExperimentMetrics();

    const stats = logged('[LoopStats]')[0] as {
      ingestor: { ticks: number; skippedBecauseRunning: number; errors: number; avgDurationMs: number; maxDurationMs: number };
    };
    expect(stats.ingestor).toEqual({
      ticks: 2,
      skippedBecauseRunning: 1,
      errors: 1,
      avgDurationMs: 50,
      maxDurationMs: 60,
    });

    info.mockClear();
    flushExperimentMetrics();
    const reset = logged('[LoopStats]')[0] as { ingestor: { ticks: number } };
    expect(reset.ingestor.ticks).toBe(0);
  });

  it('keeps 200 route patterns and buckets the rest as other', () => {
    for (let i = 0; i < 200; i += 1) noteRouteResponse(`GET /api/r/${i}`, 200, 5, 10);
    noteRouteResponse('GET /api/r/overflow', 304, 5, 99);
    flushExperimentMetrics();

    const report = logged('[RouteStats]')[0] as {
      routes: Array<{ bytes: number }>;
      other: { count: number; bytes: number; status304: number };
    };
    expect(report.routes).toHaveLength(10);
    expect(report.other).toEqual({ count: 1, bytes: 99, status304: 1, p95Ms: 10 });
  });

  it('records nothing when the experiment flag is off', () => {
    process.env.EXPERIMENT_METRICS = 'false';
    noteLoopTick('liveClock', 10, false);
    noteRouteResponse('GET /api/health', 200, 5, 20);
    flushExperimentMetrics();
    expect(info).not.toHaveBeenCalled();
  });
});
