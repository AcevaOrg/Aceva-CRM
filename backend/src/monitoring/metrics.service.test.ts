import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../config/env';
import { MetricsService } from './metrics.service';

const env = (slowMs: number) => ({ SLOW_REQUEST_MS: slowMs }) as Env;
const sample = (route: string, ms: number, status = 200) => ({ route, status, ms, at: new Date(), requestId: 'req-1' });

afterEach(() => vi.restoreAllMocks());

describe('MetricsService', () => {
  it('writes one warning line for a slow request: route pattern, status, time and request id', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const metrics = new MetricsService(env(1000));
    metrics.recordRequest(sample('GET /api/v1/tasks/:id', 1432.6, 200));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toBe('GET /api/v1/tasks/:id -> 200 in 1433 ms (request req-1)');
  });

  it('does not log a fast request, and never logs the health check (an outside monitor calls it all day)', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const metrics = new MetricsService(env(1000));
    metrics.recordRequest(sample('GET /api/v1/tasks', 40));
    metrics.recordRequest(sample('GET /api/v1/health', 5000));
    expect(warn).not.toHaveBeenCalled();
    expect(metrics.requestSnapshot().total).toBe(2); // still counted
  });

  it('logs nothing at all when the threshold is 0', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const metrics = new MetricsService(env(0));
    metrics.recordRequest(sample('GET /api/v1/tasks', 99999));
    expect(warn).not.toHaveBeenCalled();
  });

  it('reports how long the thread was blocked, then starts counting again', async () => {
    const metrics = new MetricsService(env(1000));
    metrics.onModuleInit();
    try {
      // The measuring timer must have ticked once before it can notice a block.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const end = Date.now() + 120;
      while (Date.now() < end) {
        /* block the thread on purpose */
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
      const first = metrics.takeEventLoop();
      expect(first.maxMs).toBeGreaterThan(50);
      expect(first.p99Ms).toBeGreaterThanOrEqual(first.meanMs);
      expect(metrics.takeEventLoop().maxMs).toBeLessThan(first.maxMs);
    } finally {
      metrics.onModuleDestroy();
    }
  });

  it('gives the facts of the process', () => {
    const facts = new MetricsService(env(1000)).processFacts();
    expect(facts.node).toBe(process.version);
    expect(facts.memoryMb.rss).toBeGreaterThan(0);
  });
});
