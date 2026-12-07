import type { PoolConfig } from 'pg';

/**
 * Every PostgreSQL session the app opens runs in UTC. The code stores and compares instants in UTC, and database-side
 * defaults (CURRENT_TIMESTAMP, now()) are written in the session time zone, so a server set to another zone
 * (for example Asia/Karachi on a developer computer) would disagree with the values Prisma writes. Asking for UTC when
 * the connection starts makes that setting of the server irrelevant.
 */
export const UTC_SESSION_OPTIONS = '-c TimeZone=UTC';

/** How many connections the pool keeps open when idle: API_POOL.min, never more than the pool's maximum. */
export function keptOpen(max: number): number {
  return Math.min(API_POOL.min, max);
}

/** How many database connections the API keeps open, and for how long an unused one is kept (see apiPoolConfig). The most it opens is DATABASE_POOL_MAX (default max below). */
export const API_POOL = { max: 10, min: 2, idleTimeoutMs: 10 * 60_000, keepAliveDelayMs: 10_000 } as const;

/**
 * The pg pool settings for a database URL: the URL itself plus a UTC session time zone. Use it for every connection
 * (the API, the seed scripts, the test helpers). Pass the result to `new PrismaPg(...)` or `new Pool(...)` / `new Client(...)`.
 *
 * pg lets the URL override the settings next to it, so when the URL already carries its own `options` parameter ours is
 * added after it (the last time zone given wins) instead of being ignored.
 */
export function utcPoolConfig(connectionString: string): PoolConfig {
  const plain: PoolConfig = { connectionString, options: UTC_SESSION_OPTIONS };
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return plain;
  }
  const own = url.searchParams.get('options');
  if (!own) return plain;
  url.searchParams.set('options', `${own} ${UTC_SESSION_OPTIONS}`);
  return { connectionString: url.toString() };
}

/**
 * The pool of the running API: utcPoolConfig plus connections that STAY OPEN. pg closes a connection that has been idle for
 * 10 seconds, and opening a new one to a hosted database far away (Supabase in another country) took 0.6 to 1.7 seconds in
 * our measurements, so the first request after a quiet moment was always slow. With the connections kept open (at least
 * `min` of them, for 10 minutes when unused) and TCP keep-alive probes so that no router or pooler in between drops them as
 * idle, the same request took under 100 ms. Seed scripts and tests keep using utcPoolConfig: they must end when they are done.
 */
export function apiPoolConfig(connectionString: string, max: number = API_POOL.max): PoolConfig {
  return {
    ...utcPoolConfig(connectionString),
    max,
    min: keptOpen(max),
    idleTimeoutMillis: API_POOL.idleTimeoutMs,
    keepAlive: true,
    keepAliveInitialDelayMillis: API_POOL.keepAliveDelayMs,
  };
}
