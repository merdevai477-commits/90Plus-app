/**
 * Metrics Middleware
 * 
 * Tracks request/response metrics for performance monitoring
 */

import { Request, Response, NextFunction } from 'express';
import { metricsCollector } from '../utils/metrics';
import { getFootballMetrics } from '../utils/football-metrics';
import { chunkBytes, experimentMetricsEnabled, noteRouteResponse } from '../utils/experiment-metrics';

/**
 * Middleware to track request metrics
 */
function routePattern(req: Request): string {
  const routePath = req.route?.path;
  if (typeof routePath === 'string' && routePath.length > 0) {
    return `${req.method} ${req.baseUrl || ''}${routePath}`;
  }
  return `${req.method} UNMATCHED`;
}

function headerBytes(res: Response): number {
  const header = res.getHeader('content-length');
  const parsed = typeof header === 'number' ? header : typeof header === 'string' ? Number(header) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : -1;
}

export function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const startTime = Date.now();
  let writtenBytes = 0;

  // Count bytes only. The wrapped methods always delegate, and the wrap is
  // installed after compression so content-length at finish is the encoded size.
  if (experimentMetricsEnabled()) {
    const origWrite = res.write;
    const origEnd = res.end;
    res.write = function writeWithCount(this: Response, chunk: unknown, ...args: unknown[]) {
      writtenBytes += chunkBytes(chunk);
      return origWrite.apply(this, [chunk, ...args] as Parameters<Response['write']>);
    } as Response['write'];
    res.end = function endWithCount(this: Response, chunk?: unknown, ...args: unknown[]) {
      if (chunk != null && typeof chunk !== 'function') writtenBytes += chunkBytes(chunk);
      return origEnd.apply(this, [chunk, ...args] as Parameters<Response['end']>);
    } as Response['end'];
  }

  // Track when response finishes. Cache hits are sent as pre-serialized
  // strings (res.send), so read the header rather than wrapping res.json.
  res.on('finish', () => {
    const responseTime = Date.now() - startTime;

    metricsCollector.recordRequest({
      endpoint: req.path,
      method: req.method,
      responseTime,
      statusCode: res.statusCode,
      cacheHit: res.getHeader('X-Cache') === 'HIT',
      timestamp: Date.now(),
    });

    try {
      const encoded = headerBytes(res);
      noteRouteResponse(
        routePattern(req),
        res.statusCode,
        responseTime,
        encoded >= 0 ? encoded : writtenBytes,
      );
    } catch {
      // Route stats must never affect the response.
    }
  });

  next();
}

/**
 * Get metrics endpoint handler
 */
export function getMetricsHandler(req: Request, res: Response): void {
  const { endpoint, method } = req.query;

  if (endpoint && method) {
    const metrics = metricsCollector.getEndpointMetrics(
      endpoint as string,
      method as string
    );
    
    if (metrics) {
      res.json({ status: 'SUCCESS', data: metrics });
    } else {
      res.status(404).json({ status: 'ERROR', message: 'Metrics not found' });
    }
  } else {
    const allMetrics = metricsCollector.getAllMetrics();
    const summary = metricsCollector.getSummary();

    res.json({
      status: 'SUCCESS',
      data: {
        summary,
        endpoints: allMetrics,
        football: getFootballMetrics(),
      },
    });
  }
}

