import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config/env';
import { HealthDetailsService } from '../src/health/health-details.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, type SignedIn, type TestApp } from './helpers/app';
import { testDatabaseUrl } from './helpers/env';
import { resetTestDatabase } from './helpers/reset-db';

/** The detailed health answer (people who run the system only) and the slow-statement log, through the real application. */

const CTO = 'ACV-0004'; // holds backup.view
const DEVELOPER = 'ACV-0006'; // does not

let t: TestApp;
let cto: SignedIn;
let developer: SignedIn;

beforeAll(async () => {
  t = await createTestApp();
  await t.ensureFixtures();
  cto = await t.signIn(CTO);
  developer = await t.signIn(DEVELOPER);
});
afterAll(async () => {
  await t.close();
  await resetTestDatabase();
}, 120000);
afterEach(() => vi.restoreAllMocks());

describe('GET /api/v1/health/details', () => {
  it('is not open to the public or to someone without backup.view', async () => {
    await t.anonymous().get('/api/v1/health/details').expect(401);
    await developer.get('/api/v1/health/details').expect(403);
  });

  it('shows the pool, Redis, waiting work, request timings and slow statements to the CTO', async () => {
    await developer.get('/api/v1/health/details').expect(403); // one refused call, so there is a 4xx to count
    const res = await cto.get('/api/v1/health/details').expect(200);
    const body = res.body;
    expect(['ok', 'warning', 'problem']).toContain(body.level);
    expect(body.level === 'ok').toBe(body.reasons.length === 0);
    expect(body.database).toMatchObject({ status: 'up', pool: { max: 10 } });
    expect(body.database.pool.total).toBeGreaterThanOrEqual(2);
    expect(body.database.pool.waiting).toBe(0);
    expect(body.redis.status).toBe('up');
    expect(body.eventLoop).toEqual({ meanMs: expect.any(Number), p99Ms: expect.any(Number), maxMs: expect.any(Number) });
    expect(body.events).toEqual({ retrying: expect.any(Number), gaveUpToday: expect.any(Number), oldestRetryingSeconds: null });
    expect(body.eventReaders).toEqual({ retrying: expect.any(Number), overdue: expect.any(Number), deadToday: expect.any(Number) });
    expect(body.jobs).toEqual({ overdue: expect.any(Number), failedToday: expect.any(Number), stuck: expect.any(Number) });
    // the requests made above (sign-ins, the refused calls) were timed, by route pattern
    expect(body.requests.total).toBeGreaterThan(0);
    expect(body.requests.byStatus['4xx']).toBeGreaterThan(0);
    expect(body.requests.topRoutesByTotalTime.some((r: { route: string }) => r.route === 'POST /api/v1/auth/login')).toBe(true);
    expect(body.queries.total).toBeGreaterThan(0);
    expect(body.process.node).toBe(process.version);
  });

  it('says "problem" when the database check fails, and still answers', async () => {
    // Only the health check's own ping fails: the sign-in lookups of this very request still need the real database.
    vi.spyOn(HealthDetailsService.prototype as unknown as { pingDatabase: () => Promise<unknown> }, 'pingDatabase').mockResolvedValue({
      status: 'down',
      ms: null,
    });
    const res = await cto.get('/api/v1/health/details').expect(200);
    expect(res.body.database).toMatchObject({ status: 'down', ms: null });
    expect(res.body.level).toBe('problem');
    expect(res.body.reasons[0]).toContain('database');
  });
});

describe('slow database statements', () => {
  it('are logged with their SQL text only, never the values', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const prisma = new PrismaService({ DATABASE_URL: testDatabaseUrl(), SLOW_QUERY_MS: 150 } as Env);
    await prisma.$connect();
    try {
      await prisma.$queryRaw`SELECT 1`;
      await prisma.$queryRaw`SELECT pg_sleep(0.4)::text, ${'a-private-value'}::text`;
      // A busy computer can make even SELECT 1 slow, so look only at the statement that sleeps.
      const everything = warn.mock.calls.map((c) => String(c[0]));
      const lines = everything.filter((line) => line.includes('pg_sleep'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^\d+ ms: SELECT pg_sleep\(0\.4\)::text, \$1::text$/);
      expect(everything.join('\n')).not.toContain('a-private-value');
      const stats = prisma.queryStats();
      expect(stats.total).toBe(2);
      expect(stats.slow).toBeGreaterThanOrEqual(1);
      expect(stats.slowest[0]!.sql).toContain('pg_sleep');
      expect(stats.slowest[0]!.ms).toBeGreaterThanOrEqual(350);
      expect(JSON.stringify(stats)).not.toContain('a-private-value');
      expect(prisma.poolStats()).toMatchObject({ max: 10, waiting: 0 });
    } finally {
      await prisma.$disconnect();
    }
  });
});
