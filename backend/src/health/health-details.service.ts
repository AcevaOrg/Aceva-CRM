import { Injectable } from '@nestjs/common';
import { OUTBOX_MAX_ATTEMPTS } from '../events/outbox-rules';
import { healthLevel, type HealthLevel } from '../monitoring/monitoring-rules';
import { MetricsService } from '../monitoring/metrics.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

interface Ping {
  status: 'up' | 'down';
  ms: number | null;
}

export interface HealthDetails {
  level: HealthLevel;
  reasons: string[];
  time: string;
  database: Ping & { pool: { max: number; total: number; idle: number; waiting: number } };
  redis: Ping;
  eventLoop: { meanMs: number; p99Ms: number; maxMs: number };
  events: { retrying: number; gaveUpToday: number; oldestRetryingSeconds: number | null };
  eventReaders: { retrying: number; overdue: number; deadToday: number };
  jobs: { overdue: number; failedToday: number; stuck: number };
  requests: ReturnType<MetricsService['requestSnapshot']>;
  queries: ReturnType<PrismaService['queryStats']>;
  process: ReturnType<MetricsService['processFacts']>;
}

/**
 * The detailed health answer for the people who run the system (GET /health/details, permission backup.view). Every figure
 * is a count or a time: no names, no message text, no values from any record. Each check has its own failure handling,
 * so one broken part is reported as such and never hides the rest.
 */
@Injectable()
export class HealthDetailsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly metrics: MetricsService,
  ) {}

  async collect(): Promise<HealthDetails> {
    const [db, redis, queue] = await Promise.all([this.pingDatabase(), this.pingRedis(), this.queueFigures()]);
    const eventLoop = this.metrics.takeEventLoop();
    const pool = this.prisma.poolStats();
    const verdict = healthLevel({
      databaseUp: db.status === 'up',
      redisUp: redis.status === 'up',
      poolWaiting: pool.waiting,
      eventLoopP99Ms: eventLoop.p99Ms,
      eventsGaveUp: queue.events.gaveUpToday,
      consumerOverdue: queue.eventReaders.overdue,
      consumerDead: queue.eventReaders.deadToday,
      jobsOverdue: queue.jobs.overdue,
      jobsStuck: queue.jobs.stuck,
    });
    return {
      ...verdict,
      time: new Date().toISOString(),
      database: { ...db, pool },
      redis,
      eventLoop,
      events: queue.events,
      eventReaders: queue.eventReaders,
      jobs: queue.jobs,
      requests: this.metrics.requestSnapshot(),
      queries: this.prisma.queryStats(),
      process: this.metrics.processFacts(),
    };
  }

  private async pingDatabase(): Promise<Ping> {
    const started = performance.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: 'up', ms: Math.round(performance.now() - started) };
    } catch {
      return { status: 'down', ms: null };
    }
  }

  private async pingRedis(): Promise<Ping> {
    if (!this.redis.isReady) return { status: 'down', ms: null };
    const started = performance.now();
    try {
      await this.redis.client.ping();
      return { status: 'up', ms: Math.round(performance.now() - started) };
    } catch {
      return { status: 'down', ms: null };
    }
  }

  /** Waiting work: events, event readers and background jobs, each in one statement. A failure gives zeros (the database ping shows the cause). */
  private async queueFigures(): Promise<Pick<HealthDetails, 'events' | 'eventReaders' | 'jobs'>> {
    const empty = {
      events: { retrying: 0, gaveUpToday: 0, oldestRetryingSeconds: null },
      eventReaders: { retrying: 0, overdue: 0, deadToday: 0 },
      jobs: { overdue: 0, failedToday: 0, stuck: 0 },
    };
    try {
      const [events, readers, jobs] = await Promise.all([
        this.prisma.$queryRaw<{ retrying: number; gave_up: number; oldest: Date | null }[]>`
          SELECT count(*) FILTER (WHERE attempts > 0 AND attempts < ${OUTBOX_MAX_ATTEMPTS})::int AS retrying,
                 count(*) FILTER (WHERE attempts >= ${OUTBOX_MAX_ATTEMPTS} AND created_at > now() - interval '1 day')::int AS gave_up,
                 min(created_at) FILTER (WHERE attempts > 0 AND attempts < ${OUTBOX_MAX_ATTEMPTS}) AS oldest
          FROM outbox_events
          WHERE processed_at IS NULL`,
        this.prisma.$queryRaw<{ retrying: number; overdue: number; dead: number }[]>`
          SELECT count(*) FILTER (WHERE status = 'failed')::int AS retrying,
                 count(*) FILTER (WHERE status = 'failed' AND next_attempt_at < now() - interval '5 minutes')::int AS overdue,
                 count(*) FILTER (WHERE status = 'dead' AND updated_at > now() - interval '1 day')::int AS dead
          FROM outbox_consumptions
          WHERE status IN ('failed', 'dead')`,
        this.prisma.$queryRaw<{ overdue: number; failed: number; stuck: number }[]>`
          SELECT count(*) FILTER (WHERE status = 'pending' AND run_at < now() - interval '5 minutes')::int AS overdue,
                 count(*) FILTER (WHERE status = 'failed' AND updated_at > now() - interval '1 day')::int AS failed,
                 count(*) FILTER (WHERE status = 'running' AND locked_at < now() - interval '15 minutes')::int AS stuck
          FROM scheduled_jobs
          WHERE status <> 'succeeded'`,
      ]);
      const e = events[0];
      const r = readers[0];
      const j = jobs[0];
      return {
        events: {
          retrying: e?.retrying ?? 0,
          gaveUpToday: e?.gave_up ?? 0,
          oldestRetryingSeconds: e?.oldest ? Math.max(0, Math.round((Date.now() - e.oldest.getTime()) / 1000)) : null,
        },
        eventReaders: { retrying: r?.retrying ?? 0, overdue: r?.overdue ?? 0, deadToday: r?.dead ?? 0 },
        jobs: { overdue: j?.overdue ?? 0, failedToday: j?.failed ?? 0, stuck: j?.stuck ?? 0 },
      };
    } catch {
      return empty;
    }
  }
}
