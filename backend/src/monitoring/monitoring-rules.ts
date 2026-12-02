/**
 * Pure helpers behind the timing log and the detailed health answer: no database, no clock of their own, so they are
 * tested directly (monitoring-rules.test.ts). Nothing here ever holds a person's data: only route patterns (with the
 * ":id" placeholders, never the real ids), SQL text with its "$1" placeholders (never the values), numbers and times.
 */

/** The p-th percentile (0 to 100) of the numbers, nearest-rank method. 0 for no numbers. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((Math.min(100, Math.max(0, p)) / 100) * sorted.length);
  return sorted[Math.max(0, rank - 1)]!;
}

/** Rounds to one decimal place (milliseconds in the answers). */
export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * A short, single-line version of a SQL statement for the log: spaces collapsed, cut after `max` characters. The text
 * Prisma reports holds "$1" style placeholders, so the values (which may be personal data) are not in it.
 */
export function shortSql(sql: string, max = 300): string {
  const flat = sql.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** The route as written in the code ("GET /api/v1/tasks/:id"), never the real address, so ids and search words stay out of the log. */
export function routeLabel(request: { method: string; baseUrl?: string; route?: { path?: unknown } }): string {
  const path = request.route && typeof request.route.path === 'string' ? `${request.baseUrl ?? ''}${request.route.path}` : 'unmatched';
  return `${request.method} ${path}`;
}

export interface RequestSample {
  route: string;
  status: number;
  ms: number;
  at: Date;
  requestId?: string | undefined;
}

export interface SlowQuerySample {
  ms: number;
  sql: string;
  at: Date;
}

/** Counts and a window of recent timings for the requests this process has answered. Memory is bounded (see the limits). */
export class RequestStats {
  static readonly WINDOW = 1000;
  static readonly MAX_ROUTES = 300;
  static readonly SLOWEST = 10;

  private readonly window: number[] = [];
  private next = 0;
  private readonly classes = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
  private total = 0;
  private slow = 0;
  private readonly routes = new Map<string, { count: number; totalMs: number; maxMs: number; errors: number }>();
  private readonly slowest: RequestSample[] = [];

  constructor(private readonly slowMs: number) {}

  record(sample: RequestSample): void {
    this.total++;
    if (this.window.length < RequestStats.WINDOW) this.window.push(sample.ms);
    else this.window[this.next] = sample.ms;
    this.next = (this.next + 1) % RequestStats.WINDOW;
    const klass = sample.status >= 500 ? '5xx' : sample.status >= 400 ? '4xx' : sample.status >= 300 ? '3xx' : '2xx';
    this.classes[klass]++;

    let entry = this.routes.get(sample.route);
    if (!entry && this.routes.size < RequestStats.MAX_ROUTES) {
      entry = { count: 0, totalMs: 0, maxMs: 0, errors: 0 };
      this.routes.set(sample.route, entry);
    }
    if (entry) {
      entry.count++;
      entry.totalMs += sample.ms;
      entry.maxMs = Math.max(entry.maxMs, sample.ms);
      if (sample.status >= 500) entry.errors++;
    }

    if (this.slowMs > 0 && sample.ms >= this.slowMs) {
      this.slow++;
      this.slowest.push(sample);
      this.slowest.sort((a, b) => b.ms - a.ms);
      if (this.slowest.length > RequestStats.SLOWEST) this.slowest.length = RequestStats.SLOWEST;
    }
  }

  snapshot() {
    const topRoutes = [...this.routes.entries()]
      .sort((a, b) => b[1].totalMs - a[1].totalMs)
      .slice(0, 10)
      .map(([route, e]) => ({ route, count: e.count, averageMs: round1(e.totalMs / e.count), maxMs: round1(e.maxMs), errors: e.errors }));
    return {
      total: this.total,
      byStatus: { ...this.classes },
      slowOverMs: this.slowMs,
      slow: this.slow,
      recent: {
        samples: this.window.length,
        p50Ms: round1(percentile(this.window, 50)),
        p95Ms: round1(percentile(this.window, 95)),
        maxMs: round1(this.window.length ? Math.max(...this.window) : 0),
      },
      topRoutesByTotalTime: topRoutes,
      slowest: this.slowest.map((s) => ({ route: s.route, status: s.status, ms: round1(s.ms), at: s.at.toISOString(), requestId: s.requestId ?? null })),
    };
  }
}

/** Counts of the database statements this process has run, and the slowest recent ones (SQL text only). */
export class QueryStats {
  static readonly KEEP = 10;

  private total = 0;
  private slow = 0;
  private readonly slowest: SlowQuerySample[] = [];

  constructor(private readonly slowMs: number) {}

  /** Returns true when the statement counts as slow (the caller logs it). */
  record(sample: SlowQuerySample): boolean {
    this.total++;
    if (this.slowMs <= 0 || sample.ms < this.slowMs) return false;
    this.slow++;
    this.slowest.push(sample);
    this.slowest.sort((a, b) => b.ms - a.ms);
    if (this.slowest.length > QueryStats.KEEP) this.slowest.length = QueryStats.KEEP;
    return true;
  }

  snapshot() {
    return {
      total: this.total,
      slowOverMs: this.slowMs,
      slow: this.slow,
      slowest: this.slowest.map((s) => ({ ms: round1(s.ms), sql: s.sql, at: s.at.toISOString() })),
    };
  }
}

export type HealthLevel = 'ok' | 'warning' | 'problem';

/** The numbers of the detailed health answer that decide its one-word verdict. */
export interface HealthInput {
  databaseUp: boolean;
  redisUp: boolean;
  poolWaiting: number;
  eventLoopP99Ms: number;
  /** Events the dispatcher gave up on in the last day. */
  eventsGaveUp: number;
  /** Reader deliveries that should have been retried more than 5 minutes ago and were not. */
  consumerOverdue: number;
  /** Reader deliveries given up on in the last day. */
  consumerDead: number;
  jobsOverdue: number;
  jobsStuck: number;
}

/** "problem" when something needed is down or was given up on, "warning" when something is falling behind, otherwise "ok". */
export function healthLevel(input: HealthInput): { level: HealthLevel; reasons: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (!input.databaseUp) problems.push('the database does not answer');
  if (input.eventsGaveUp > 0) problems.push(`${input.eventsGaveUp} event(s) could not be delivered and were given up on today`);
  if (input.consumerDead > 0) problems.push(`${input.consumerDead} event reader delivery(ies) were given up on today`);
  if (input.jobsStuck > 0) problems.push(`${input.jobsStuck} background job(s) are stuck running`);
  if (!input.redisUp) warnings.push('Redis does not answer (sessions fall back to the database)');
  if (input.poolWaiting > 0) warnings.push(`${input.poolWaiting} request(s) are waiting for a database connection`);
  if (input.eventLoopP99Ms > 200) warnings.push(`the server paused for up to ${Math.round(input.eventLoopP99Ms)} ms (busy)`);
  if (input.consumerOverdue > 0) warnings.push(`${input.consumerOverdue} event reader retry(ies) are overdue`);
  if (input.jobsOverdue > 0) warnings.push(`${input.jobsOverdue} background job(s) are overdue`);
  const level: HealthLevel = problems.length ? 'problem' : warnings.length ? 'warning' : 'ok';
  return { level, reasons: [...problems, ...warnings] };
}
