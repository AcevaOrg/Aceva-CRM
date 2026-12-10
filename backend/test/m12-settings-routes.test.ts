import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers/app';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Route-table test for the generic settings routes (Module 12). `GET /settings/:section` must not swallow the static `/settings/...`
 * routes that other modules already own: finance, work-schedule, office-networks, leave-entitlements, tax-slabs, score-weights,
 * task-sizes. Nest registers routes in the order the modules are imported, and `SettingsAdminModule` is imported last. This file proves it
 * two ways: the order of the real router table, and a request to every old route that only its own controller could answer.
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV = 'ACV-0006';
const FINANCE = 'ACV-0010';
const API = '/api/v1';

/** The static one-segment settings routes the modules owned before Module 12 (verified with `grep @Controller('settings`). */
const KNOWN_STATIC = ['finance', 'work-schedule', 'office-networks', 'leave-entitlements', 'tax-slabs', 'score-weights', 'task-sizes'];

let t: TestApp;

interface RouteEntry {
  index: number;
  path: string;
  methods: string[];
}

/** The routes Express holds, in the order it will try them. */
function routeTable(): RouteEntry[] {
  const instance = t.app.getHttpAdapter().getInstance() as {
    router?: { stack?: unknown[] };
    _router?: { stack?: unknown[] };
  };
  const stack = (instance.router?.stack ?? instance._router?.stack ?? []) as Array<{ route?: { path: string; methods: Record<string, boolean> } }>;
  const out: RouteEntry[] = [];
  stack.forEach((layer, index) => {
    if (layer.route) out.push({ index, path: layer.route.path, methods: Object.keys(layer.route.methods).filter((m) => layer.route!.methods[m]).map((m) => m.toUpperCase()) });
  });
  return out;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name.includes('.tmp.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
}, 240000);
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await resetTestDatabase();
}, 120000);

describe('the router table: every static settings route comes before the generic one', () => {
  it('the generic routes exist, and each static one-segment settings route is registered before the generic GET and PATCH', () => {
    const table = routeTable();
    expect(table.length).toBeGreaterThan(50);
    const generic = table.filter((r) => r.path === `${API}/settings/:section`);
    const genericGet = generic.find((r) => r.methods.includes('GET'));
    const genericPatch = generic.find((r) => r.methods.includes('PATCH'));
    expect(genericGet, 'GET /settings/:section is registered').toBeDefined();
    expect(genericPatch, 'PATCH /settings/:section is registered').toBeDefined();
    expect(table.some((r) => r.path === `${API}/settings` && r.methods.includes('GET'))).toBe(true);
    expect(table.some((r) => r.path === `${API}/settings/:section/history` && r.methods.includes('GET'))).toBe(true);

    // every route of any other module that the generic path could match, for a verb the generic route also has
    const oneSegment = table.filter((r) => /^\/api\/v1\/settings\/[^/:]+$/.test(r.path));
    const names = oneSegment.map((r) => r.path.split('/').pop()!);
    for (const name of KNOWN_STATIC) expect(names, `${name} is registered`).toContain(name);
    for (const r of oneSegment) {
      for (const method of r.methods) {
        const g = method === 'GET' ? genericGet : method === 'PATCH' ? genericPatch : undefined;
        if (g) expect(r.index, `${method} ${r.path} before ${g.path}`).toBeLessThan(g.index);
      }
    }
    // the history route has no static neighbour that it could swallow
    const history = table.filter((r) => /^\/api\/v1\/settings\/[^/]+\/history$/.test(r.path) && r.path !== `${API}/settings/:section/history`);
    expect(history).toEqual([]);
  });

  it('the generic settings controller is the last controller of the application', () => {
    const table = routeTable();
    const last = Math.max(...table.map((r) => r.index));
    const settingsAdmin = table.filter((r) => r.path === `${API}/settings` || r.path === `${API}/settings/:section` || r.path === `${API}/settings/:section/history`);
    expect(settingsAdmin).toHaveLength(4); // GET /settings, GET and PATCH /settings/:section, GET /settings/:section/history
    const firstOfOurs = Math.min(...settingsAdmin.map((r) => r.index));
    // nothing but our own routes (and Nest's own catch-alls) comes after the first of ours
    const after = table.filter((r) => r.index > firstOfOurs && !settingsAdmin.includes(r));
    expect(after.map((r) => `${r.methods.join(',')} ${r.path}`)).toEqual([]);
    expect(last).toBeGreaterThanOrEqual(firstOfOurs);
  });

  it('no other module imports SettingsAdminModule, and AppModule lists it last', () => {
    const root = resolve(__dirname, '..', 'src');
    for (const file of sourceFiles(root)) {
      if (file.includes(`${join('src', 'settings-admin')}`) || file.endsWith('app.module.ts')) continue;
      expect(readFileSync(file, 'utf8'), file).not.toContain('SettingsAdminModule');
    }
    const appModule = readFileSync(join(root, 'app.module.ts'), 'utf8');
    const imports = appModule.slice(appModule.indexOf('imports: ['), appModule.indexOf('],', appModule.indexOf('imports: [')));
    const names = [...imports.matchAll(/^\s*([A-Z][A-Za-z]+)(?:\.[a-zA-Z]+\([^)]*\))?,/gm)].map((m) => m[1]);
    expect(names[names.length - 1]).toBe('SettingsAdminModule');
    expect(names.filter((n) => n === 'SettingsAdminModule')).toHaveLength(1);
  });
});

describe('every old settings route still reaches its own controller', () => {
  it('GET /settings/finance (M9): Finance and the Director read the finance record; the generic handler would answer 404 to both', async () => {
    for (const who of [FINANCE, DIRECTOR, OWNER]) {
      const res = await t.as(who).get(`${API}/settings/finance`).expect(200);
      expect(res.body, who).toEqual({ stepUpAbove: '50000.00', ownerNotifyAbove: '500000.00', financeYearStartMonth: 7 });
    }
    await t.as(DEV).get(`${API}/settings/finance`).expect(404);
  });

  it('PUT /settings/finance (M9) keeps its handler: "confirm again" first, then the change; PATCH on the same path is not a route of M9 and answers the generic 404', async () => {
    const body = { stepUpAbove: '50000', ownerNotifyAbove: '500000', financeYearStartMonth: 7, reason: 'Route table check' };
    expect((await t.as(DIRECTOR).put(`${API}/settings/finance`).send(body).expect(403)).body.code).toBe('step_up_required');
    await t.stepUp(DIRECTOR);
    expect((await t.as(DIRECTOR).put(`${API}/settings/finance`).send(body).expect(200)).body).toEqual({ stepUpAbove: '50000.00', ownerNotifyAbove: '500000.00', financeYearStartMonth: 7 });
    await t.as(OWNER).put(`${API}/settings/finance`).send(body).expect(404);
    const patch = await t.as(DIRECTOR).patch(`${API}/settings/finance`).send({ reason: 'Not a route of the finance module', version: null, value: { stepUpAbove: '1' } }).expect(404);
    expect(patch.body).toMatchObject({ code: 'not_found' });
    expect((await t.as(DIRECTOR).get(`${API}/settings/finance`).expect(200)).body.stepUpAbove).toBe('50000.00');
  });

  it('GET and POST /settings/work-schedule (M7): any employee reads it (the generic handler would refuse a developer); the Director adds one', async () => {
    const res = await t.as(DEV).get(`${API}/settings/work-schedule`).expect(200);
    expect(res.body).toHaveProperty('history');
    expect(res.body).not.toHaveProperty('kind');
    await t.as(DEV).post(`${API}/settings/work-schedule`).send({}).expect(403);
    // the generic name for the same thing is `schedule`, a descriptor that points at the old route
    expect((await t.as(DIRECTOR).get(`${API}/settings/schedule`).expect(200)).body).toMatchObject({ kind: 'linked', linkedTo: { endpoint: '/settings/work-schedule' } });
  });

  it('/settings/office-networks (M7): the Director lists them, a developer is refused with 403 (the generic handler says 404)', async () => {
    const res = await t.as(DIRECTOR).get(`${API}/settings/office-networks`).expect(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect((await t.as(DEV).get(`${API}/settings/office-networks`).expect(403)).body.code).toBe('forbidden');
    await t.as(DEV).post(`${API}/settings/office-networks`).send({}).expect(403);
  });

  it('/settings/leave-entitlements (M7): the Director reads, a developer is refused with 403', async () => {
    const res = await t.as(DIRECTOR).get(`${API}/settings/leave-entitlements?year=2027`).expect(200);
    expect(res.body).not.toHaveProperty('kind');
    expect((await t.as(DEV).get(`${API}/settings/leave-entitlements?year=2027`).expect(403)).body.code).toBe('forbidden');
  });

  it('/settings/tax-slabs (M8): the Director reads the slab versions, not a descriptor; a developer gets the module\'s own 403', async () => {
    const res = await t.as(DIRECTOR).get(`${API}/settings/tax-slabs`).expect(200);
    expect(res.body).not.toHaveProperty('kind');
    expect((await t.as(DEV).get(`${API}/settings/tax-slabs`)).status).toBe(403);
    await t.as(DEV).post(`${API}/settings/tax-slabs`).send({}).expect(403);
  });

  it('/settings/score-weights (M6): the Director reads the versions; a developer gets 403 (the generic handler says 404)', async () => {
    const res = await t.as(DIRECTOR).get(`${API}/settings/score-weights`).expect(200);
    expect(res.body).not.toHaveProperty('kind');
    await t.as(DEV).get(`${API}/settings/score-weights`).expect(403);
    await t.as(DEV).post(`${API}/settings/score-weights`).send({}).expect(403);
  });

  it('/settings/task-sizes (M5): everyone reads the size table (an array, not a descriptor), the changes list is 403 for a developer, and PATCH of one size keeps its own validation', async () => {
    const sizes = await t.as(DEV).get(`${API}/settings/task-sizes`).expect(200);
    expect(Array.isArray(sizes.body)).toBe(true);
    expect(sizes.body.map((s: { size: string }) => s.size).sort()).toEqual(['L', 'M', 'S', 'XL', 'XS']);
    expect((await t.as(DIRECTOR).get(`${API}/settings/task-sizes`).expect(200)).body).toEqual(sizes.body);
    await t.as(DIRECTOR).get(`${API}/settings/task-sizes/changes`).expect(200);
    await t.as(DEV).get(`${API}/settings/task-sizes/changes`).expect(403);
    await t.as(DIRECTOR).patch(`${API}/settings/task-sizes/M`).send({ points: 4 }).expect(400); // M5 asks for a reason
    await t.as(CTO).patch(`${API}/settings/task-sizes/M`).send({ points: 4, reason: 'Not the CTO to decide' }).expect(403);
    // a PATCH on the one-segment path is the generic route: a linked section, edited in its own module
    const generic = await t.as(DIRECTOR).patch(`${API}/settings/task-sizes`).send({ reason: 'Changing it in the wrong place', version: null, value: { x: 1 } }).expect(409);
    expect(generic.body).toMatchObject({ code: 'edit_in_module', linkedTo: { endpoint: '/settings/task-sizes' } });
  });

  it('/settings/modules/notifications (Module 14, two segments) answers with its own record, and a developer gets its own 404', async () => {
    const res = await t.as(DIRECTOR).get(`${API}/settings/modules/notifications`).expect(200);
    expect(res.body).toMatchObject({ module: 'notifications', value: { emailEnabled: true } });
    expect(res.body).not.toHaveProperty('kind');
    await t.as(DEV).get(`${API}/settings/modules/notifications`).expect(404);
  });

  it('the generic names still answer next to the old routes: GET /settings lists, GET /settings/company reads, history reads', async () => {
    expect(((await t.as(DIRECTOR).get(`${API}/settings`).expect(200)).body as unknown[]).length).toBe(17);
    expect((await t.as(DIRECTOR).get(`${API}/settings/company`).expect(200)).body).toMatchObject({ kind: 'stored', section: 'company' });
    expect((await t.as(DIRECTOR).get(`${API}/settings/company/history`).expect(200)).body).toEqual({ section: 'company', items: [] });
  });
});
