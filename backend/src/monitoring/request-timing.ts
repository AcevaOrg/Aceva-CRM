import type { NextFunction, Request, Response } from 'express';
import type { MetricsService } from './metrics.service';
import { routeLabel } from './monitoring-rules';

/**
 * Times every request from the moment it arrives until its answer has been sent, and hands the result to the metrics
 * (which also write the warning line for a slow one). Installed right after the request id is made, so the id is in the line.
 * Only the route pattern is recorded, never the real address (ids, search words) or anything from the body.
 */
export function requestTiming(metrics: MetricsService) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const started = process.hrtime.bigint();
    res.once('finish', () => {
      metrics.recordRequest({
        route: routeLabel(req),
        status: res.statusCode,
        ms: Number(process.hrtime.bigint() - started) / 1e6,
        at: new Date(),
        requestId: req.requestId,
      });
    });
    next();
  };
}
