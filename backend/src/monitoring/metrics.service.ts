import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { RequestStats, round1, type RequestSample } from './monitoring-rules';

/**
 * What this process knows about itself: every answered request (count, status classes, recent timings, busiest routes,
 * slowest ones) and how long the server's single thread was blocked. The slow-request line in the log is written here.
 * It lives in memory and starts again from zero with each restart; the log is the long record.
 */
@Injectable()
export class MetricsService implements OnModuleInit, OnModuleDestroy {
  private readonly slowLog = new Logger('SlowRequest');
  private readonly requests: RequestStats;
  private readonly slowMs: number;
  private readonly loop: ReturnType<typeof monitorEventLoopDelay> = monitorEventLoopDelay({ resolution: 20 });
  private readonly startedAt = new Date();

  constructor(@Inject(ENV) env: Env) {
    this.slowMs = env.SLOW_REQUEST_MS;
    this.requests = new RequestStats(env.SLOW_REQUEST_MS);
  }

  onModuleInit(): void {
    this.loop.enable();
  }

  onModuleDestroy(): void {
    this.loop.disable();
  }

  /** Called once for every finished request (see request-timing.ts). */
  recordRequest(sample: RequestSample): void {
    this.requests.record(sample);
    // The health check is called every minute by an outside monitor: counted, but never reported as a slow request.
    if (this.slowMs > 0 && sample.ms >= this.slowMs && !sample.route.endsWith('/health')) {
      this.slowLog.warn(`${sample.route} -> ${sample.status} in ${Math.round(sample.ms)} ms (request ${sample.requestId ?? '-'})`);
    }
  }

  requestSnapshot() {
    return this.requests.snapshot();
  }

  /** How long the thread was blocked since the last call (the figures start again each time), in milliseconds. */
  takeEventLoop(): { meanMs: number; p99Ms: number; maxMs: number } {
    const toMs = (ns: number) => (Number.isFinite(ns) ? round1(ns / 1e6) : 0);
    const reading = { meanMs: toMs(this.loop.mean), p99Ms: toMs(this.loop.percentile(99)), maxMs: toMs(this.loop.max) };
    this.loop.reset();
    return reading;
  }

  processFacts() {
    const memory = process.memoryUsage();
    return {
      startedAt: this.startedAt.toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      node: process.version,
      memoryMb: { rss: Math.round(memory.rss / 1048576), heapUsed: Math.round(memory.heapUsed / 1048576) },
    };
  }
}
