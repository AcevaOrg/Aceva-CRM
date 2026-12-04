import { describe, expect, it } from 'vitest';
import { healthLevel, percentile, QueryStats, RequestStats, routeLabel, shortSql } from './monitoring-rules';

const at = new Date('2026-12-03T10:00:00Z');
const quiet = { databaseUp: true, redisUp: true, poolWaiting: 0, eventLoopP99Ms: 5, eventsGaveUp: 0, consumerOverdue: 0, consumerDead: 0, jobsOverdue: 0, jobsStuck: 0 };

describe('percentile', () => {
  it('uses the nearest rank and copes with no numbers', () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([10], 95)).toBe(10);
    const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(hundred, 50)).toBe(50);
    expect(percentile(hundred, 95)).toBe(95);
    expect(percentile(hundred, 100)).toBe(100);
    expect(percentile([5, 1, 3], 50)).toBe(3);
  });
});

describe('shortSql', () => {
  it('puts the statement on one line and cuts a long one', () => {
    expect(shortSql('SELECT  *\n  FROM   tasks\n WHERE id = $1')).toBe('SELECT * FROM tasks WHERE id = $1');
    const cut = shortSql(`SELECT ${'a, '.repeat(200)}b FROM t`, 50);
    expect(cut).toHaveLength(51);
    expect(cut.endsWith('…')).toBe(true);
  });
});

describe('routeLabel', () => {
  it('names the route pattern, never the real address', () => {
    expect(routeLabel({ method: 'GET', baseUrl: '', route: { path: '/api/v1/tasks/:id' } })).toBe('GET /api/v1/tasks/:id');
  });
  it('lumps requests that matched no route together (no id or search word can leak or pile up)', () => {
    expect(routeLabel({ method: 'GET' })).toBe('GET unmatched');
    expect(routeLabel({ method: 'POST', route: { path: /regex/ } })).toBe('POST unmatched');
  });
});

describe('RequestStats', () => {
  it('counts status classes, keeps recent timings and the slowest requests', () => {
    const stats = new RequestStats(1000);
    for (let i = 1; i <= 100; i++) stats.record({ route: 'GET /a', status: 200, ms: i, at });
    stats.record({ route: 'POST /b', status: 404, ms: 20, at });
    stats.record({ route: 'POST /b', status: 500, ms: 2500, at, requestId: 'r1' });
    const s = stats.snapshot();
    expect(s.total).toBe(102);
    expect(s.byStatus).toEqual({ '2xx': 100, '3xx': 0, '4xx': 1, '5xx': 1 });
    expect(s.slow).toBe(1);
    expect(s.slowest).toEqual([{ route: 'POST /b', status: 500, ms: 2500, at: at.toISOString(), requestId: 'r1' }]);
    expect(s.recent.maxMs).toBe(2500);
    expect(s.recent.p50Ms).toBe(50);
    expect(s.topRoutesByTotalTime[0]).toMatchObject({ route: 'GET /a', count: 100, maxMs: 100, errors: 0 }); // busiest by total time
    expect(s.topRoutesByTotalTime[1]).toMatchObject({ route: 'POST /b', count: 2, maxMs: 2500, errors: 1 });
  });

  it('forgets old timings and stays small', () => {
    const stats = new RequestStats(0);
    for (let i = 0; i < RequestStats.WINDOW + 50; i++) stats.record({ route: `GET /r${i}`, status: 200, ms: 1, at });
    const s = stats.snapshot();
    expect(s.recent.samples).toBe(RequestStats.WINDOW);
    expect(s.total).toBe(RequestStats.WINDOW + 50);
    expect(s.slow).toBe(0); // a threshold of 0 switches the slow list off
    expect(s.topRoutesByTotalTime).toHaveLength(10);
  });

  it('keeps only the ten slowest', () => {
    const stats = new RequestStats(10);
    for (let i = 0; i < 25; i++) stats.record({ route: 'GET /x', status: 200, ms: 100 + i, at });
    const s = stats.snapshot();
    expect(s.slow).toBe(25);
    expect(s.slowest.map((x) => x.ms)).toEqual([124, 123, 122, 121, 120, 119, 118, 117, 116, 115]);
  });
});

describe('QueryStats', () => {
  it('says which statements are slow and keeps the slowest', () => {
    const stats = new QueryStats(500);
    expect(stats.record({ ms: 12, sql: 'SELECT 1', at })).toBe(false);
    expect(stats.record({ ms: 500, sql: 'SELECT slow', at })).toBe(true);
    expect(stats.record({ ms: 900, sql: 'SELECT slower', at })).toBe(true);
    const s = stats.snapshot();
    expect(s).toMatchObject({ total: 3, slow: 2, slowOverMs: 500 });
    expect(s.slowest.map((x) => x.sql)).toEqual(['SELECT slower', 'SELECT slow']);
  });
  it('is off with a threshold of 0', () => {
    const stats = new QueryStats(0);
    expect(stats.record({ ms: 99999, sql: 'x', at })).toBe(false);
    expect(stats.snapshot().slow).toBe(0);
  });
});

describe('healthLevel', () => {
  it('is ok when nothing is wrong', () => {
    expect(healthLevel(quiet)).toEqual({ level: 'ok', reasons: [] });
  });
  it('is a problem when the database is down or work was given up on', () => {
    expect(healthLevel({ ...quiet, databaseUp: false }).level).toBe('problem');
    expect(healthLevel({ ...quiet, eventsGaveUp: 1 }).level).toBe('problem');
    expect(healthLevel({ ...quiet, consumerDead: 2 }).level).toBe('problem');
    expect(healthLevel({ ...quiet, jobsStuck: 1 }).level).toBe('problem');
  });
  it('is a warning when something falls behind, with the reason', () => {
    const waiting = healthLevel({ ...quiet, poolWaiting: 3 });
    expect(waiting.level).toBe('warning');
    expect(waiting.reasons[0]).toContain('3 request(s)');
    expect(healthLevel({ ...quiet, redisUp: false }).level).toBe('warning');
    expect(healthLevel({ ...quiet, eventLoopP99Ms: 450 }).level).toBe('warning');
    expect(healthLevel({ ...quiet, jobsOverdue: 1 }).level).toBe('warning');
    expect(healthLevel({ ...quiet, consumerOverdue: 1 }).level).toBe('warning');
  });
  it('lists problems before warnings', () => {
    const both = healthLevel({ ...quiet, databaseUp: false, redisUp: false });
    expect(both.level).toBe('problem');
    expect(both.reasons[0]).toContain('database');
  });
});
