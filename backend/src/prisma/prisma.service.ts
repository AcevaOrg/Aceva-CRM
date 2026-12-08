import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { PrismaClient } from '../generated/prisma/client';
import { QueryStats, shortSql } from '../monitoring/monitoring-rules';
import { API_POOL, apiPoolConfig, keptOpen } from './connection';

/** The part of Prisma's "query" log event this service reads (the values, event.params, are never touched). */
interface QueryEvent {
  query: string;
  duration: number;
  timestamp: Date;
}

/** The one database connection for the whole API. */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly slowLog = new Logger('SlowQuery');
  private readonly pool: Pool;
  private readonly poolMax: number;
  private readonly queries: QueryStats;

  constructor(@Inject(ENV) env: Env) {
    // The pool is made here (not inside the adapter) so its state can be reported: see poolStats() and /health/details.
    // A settings object made by hand (some tests) may leave the pool size out: the default applies then.
    const poolMax = env.DATABASE_POOL_MAX ?? API_POOL.max;
    const pool = new Pool(apiPoolConfig(env.DATABASE_URL, poolMax));
    super({
      adapter: new PrismaPg(pool, { disposeExternalPool: true }),
      log: [{ emit: 'event', level: 'query' }],
    });
    this.pool = pool;
    this.poolMax = poolMax;
    this.queries = new QueryStats(env.SLOW_QUERY_MS);
    // The event carries the statement with "$1" placeholders and the time it took; the values (params) are never read.
    // (The generated typings only offer $on when the log option is spelled out in the class declaration, hence the cast.)
    (this as unknown as { $on: (name: 'query', listener: (event: QueryEvent) => void) => void }).$on('query', (event) => {
      const sql = shortSql(event.query);
      if (this.queries.record({ ms: event.duration, sql, at: event.timestamp })) {
        this.slowLog.warn(`${Math.round(event.duration)} ms: ${sql}`);
      }
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    // Open the connections the pool keeps (keptOpen) now, not on the first requests: each takes a second or more to a far database.
    await Promise.all(Array.from({ length: keptOpen(this.poolMax) }, () => this.$queryRaw`SELECT 1`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /** How many connections exist, how many are free, and how many requests are waiting for one (should be 0). */
  poolStats(): { max: number; total: number; idle: number; waiting: number } {
    return { max: this.poolMax, total: this.pool.totalCount, idle: this.pool.idleCount, waiting: this.pool.waitingCount };
  }

  /** Counts of the statements run since the start and the slowest recent ones. */
  queryStats() {
    return this.queries.snapshot();
  }
}
