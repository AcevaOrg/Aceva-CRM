import { createHash } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer, Reflector } from '@nestjs/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntryView, InsightKpisView, SheetCorrectionResultView, SheetImportCommitView, SheetImportPreviewView, SheetRowsPage, SheetSavedView } from '@aceva/contracts';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { PermissionService } from '../src/access/permission.service';
import { FINANCE_SCREEN, REQUIRED_PERMISSIONS, SESSION_ACTIVITY } from '../src/access/decorators';
import { SHEET_MAX_ROWS } from '../src/analysis/rules/sheet-rows-rules';
import { SheetRowsService } from '../src/analysis/sheet-rows.service';
import { parseCsv } from '../src/finance/statement-csv';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type Client, type SignedIn, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, makeClient, makeInvoice, pair, postEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 11, task A6: the access matrix of design section 7, for EVERY Module 11 route and EVERY kind of caller, through the real
 * application (RECONCILIATION A.4 to A.9, B8, B9; design 5, 7, 9).
 *
 * The routes (18): `GET /ledger/rows`, `GET /ledger/rows/export`, `GET|POST /sheet/views`, `PATCH|DELETE /sheet/views/:id`,
 * `POST /sheet/import`, `POST /sheet/import/commit`, `PATCH /journal-entries/:id/lines/:lineId`, `POST /journal-entries/:id/correction`
 * and the eight `GET /insights/*` routes (kpis, revenue-expense, profit-trend, cash, expense-breakdown, ar-aging, profit-by-project, drill).
 * The callers: the Owner (ACV-0001), the Director (ACV-0003), Finance (ACV-0010), the CTO (ACV-0004), Sales (ACV-0009), a developer
 * (ACV-0006) and somebody who is not signed in.
 *
 * What the design says (section 7), checked against the real permission catalogue (the first test of this file), and what is asserted:
 *   - the CTO, Sales and the developer see nothing of the finance screens: 404 (never 403) on every route, the same answer as for a page
 *     that does not exist, and each refused attempt is ONE `access.denied` audit row that names the missing keys; nothing is stored;
 *   - Finance reads, edits its own drafts, corrects, imports and saves views, and can NOT export (it holds no `finance.export`: 404);
 *   - the Owner and the Director read, keep personal views and export (after confirming again) but get 404 on import, line edit and
 *     correction (they hold no `sheet.import` and no `finance.entry_create`: they approve and watch, they do not prepare);
 *   - nobody signed in gets 401, written down with no actor;
 *   - a request that changes data must carry the page's own token (403 `csrf_invalid`) and come from the Aceva website (403 `origin_not_allowed`);
 *   - every error has the house shape `{ statusCode, code, message }` (validation errors add `issues`);
 *   - a hostile value (24 strings: quotes, semicolons, unicode, 4,000 characters, plus arrays and negative paging) in any parameter is a
 *     plain 400 (a free-text search or a view name is only text), never a 500, and nothing reaches the database as text;
 *   - every response that carries money is in PKR unless somebody asked for USD (the currency rule);
 *   - a session idle for more than 10 minutes is ended on every one of these routes; none of them is polled (nothing is marked "not
 *     activity"), so a session whose only requests are insights reads lives exactly as long as it is used.
 *
 * Books (all dated by hand, nothing depends on the day the test runs): E1 5 Sep expense 1,000.00 (project ALPHA), an invoice of 3,000.00
 * on 10 Sep, E2 12 Sep software 1,500.00 (corrected by Finance below), a USD entry of 100.00 at 280 on 15 Sep, and one DRAFT of 700.00
 * (edited by Finance below). Order matters: reads, views, import, edits, exports, nobody signed in, forged requests, error shape,
 * hostile values, PKR, and last the idle rule, which moves the clock and so ends the sessions of everybody.
 */
const CTO = 'ACV-0004';
const SALES = 'ACV-0009';
const DEV = 'ACV-0006';
const FROM = '2026-09-01';
const TO = '2026-11-30';
const RANGE = `from=${FROM}&to=${TO}`;
const BOM = String.fromCodePoint(0xfeff);
const NL = '\r\n';
const LONG = 240_000;
const HEADER = 'ref,date,account,description,debit,credit,project';

const NOT_FOUND = { statusCode: 404, code: 'not_found', message: 'Not found' };
const UNAUTHENTICATED = { statusCode: 401, code: 'unauthenticated', message: 'Please log in' };

// ------------------------------------------------------------------------------------------------------------------ who holds what

const FV = 'finance.view';
const SV = 'sheet.view';
const IV = 'insights.view';
const EX = 'finance.export';
const IMP = 'sheet.import';
const EC = 'finance.entry_create';
const KEYS_OF_INTEREST = [FV, SV, IV, EX, IMP, EC];

/** Who holds which of the keys these routes ask for: the table of design section 7. The real catalogue must agree with it (first test). */
interface Persona {
  who: string;
  label: string;
  keys: readonly string[];
}
const PERSONAS: Persona[] = [
  { who: OWNER, label: 'the Owner (ACV-0001)', keys: [FV, SV, IV, EX] },
  { who: DIRECTOR, label: 'the Director (ACV-0003)', keys: [FV, SV, IV, EX] },
  { who: FINANCE, label: 'Finance (ACV-0010)', keys: [FV, SV, IV, IMP, EC] },
  { who: CTO, label: 'the CTO (ACV-0004)', keys: [] },
  { who: SALES, label: 'Sales (ACV-0009)', keys: [] },
  { who: DEV, label: 'a developer (ACV-0006)', keys: [] },
];
const holds = (who: string, key: string) => PERSONAS.find((p) => p.who === who)!.keys.includes(key);
const holdsAll = (who: string, needs: readonly string[]) => needs.every((k) => holds(who, k));
const missingFor = (who: string, needs: readonly string[]) => needs.filter((k) => !holds(who, k)).join(',');

// the permission lists of the controllers, in the order the controllers name them (the audit row lists the missing keys in that order)
const SHEET_KEYS = [FV, SV] as const;
const INSIGHT_KEYS = [FV, IV] as const;
const EXPORT_KEYS = [FV, SV, EX] as const;
const PREVIEW_KEYS = [FV, IMP] as const;
const COMMIT_KEYS = [FV, IMP, EC] as const;
const EDIT_KEYS = [FV, EC] as const;

// ------------------------------------------------------------------------------------------------------------------ the routes

interface Route {
  name: string;
  method: 'get' | 'post' | 'patch' | 'delete';
  url: string;
  /** How the guard names the route in the audit row. */
  template: string;
  needs: readonly string[];
  body?: Record<string, unknown>;
  file?: { content: string | Buffer; name?: string };
  fields?: Record<string, string>;
}

let t: TestApp;
let prisma: PrismaClient;
const ids = { draft: '', posted: '', invoiceEntry: '', financeView: '' };
const financeViewName = 'Finance private view for the access test';

const rowsRoute = (query = RANGE): Route => ({ name: 'GET /ledger/rows', method: 'get', url: `${API}/ledger/rows?${query}`, template: 'GET /api/v1/ledger/rows', needs: SHEET_KEYS });
const exportRoute = (query = RANGE): Route => ({ name: 'GET /ledger/rows/export', method: 'get', url: `${API}/ledger/rows/export?${query}`, template: 'GET /api/v1/ledger/rows/export', needs: EXPORT_KEYS });
const viewsList = (): Route => ({ name: 'GET /sheet/views', method: 'get', url: `${API}/sheet/views`, template: 'GET /api/v1/sheet/views', needs: SHEET_KEYS });
const viewCreate = (name: string, body: Record<string, unknown> = {}): Route => ({
  name: 'POST /sheet/views',
  method: 'post',
  url: `${API}/sheet/views`,
  template: 'POST /api/v1/sheet/views',
  needs: SHEET_KEYS,
  body: { name, definition: { version: 1 }, ...body },
});
const viewPatch = (id: string, body: Record<string, unknown>): Route => ({ name: 'PATCH /sheet/views/:id', method: 'patch', url: `${API}/sheet/views/${id}`, template: 'PATCH /api/v1/sheet/views/:id', needs: SHEET_KEYS, body });
const viewDelete = (id: string): Route => ({ name: 'DELETE /sheet/views/:id', method: 'delete', url: `${API}/sheet/views/${id}`, template: 'DELETE /api/v1/sheet/views/:id', needs: SHEET_KEYS });
const importPreview = (content: string | Buffer, name = 'journal.csv'): Route => ({
  name: 'POST /sheet/import',
  method: 'post',
  url: `${API}/sheet/import`,
  template: 'POST /api/v1/sheet/import',
  needs: PREVIEW_KEYS,
  file: { content, name },
});
const importCommit = (content: string, fields: Record<string, string> = {}): Route => ({
  name: 'POST /sheet/import/commit',
  method: 'post',
  url: `${API}/sheet/import/commit`,
  template: 'POST /api/v1/sheet/import/commit',
  needs: COMMIT_KEYS,
  file: { content, name: 'journal.csv' },
  fields,
});
const lineEdit = (entryId: string, lineId: string, body: Record<string, unknown>): Route => ({
  name: 'PATCH /journal-entries/:id/lines/:lineId',
  method: 'patch',
  url: `${API}/journal-entries/${entryId}/lines/${lineId}`,
  template: 'PATCH /api/v1/journal-entries/:id/lines/:lineId',
  needs: EDIT_KEYS,
  body,
});
const correction = (entryId: string, body: Record<string, unknown>): Route => ({
  name: 'POST /journal-entries/:id/correction',
  method: 'post',
  url: `${API}/journal-entries/${entryId}/correction`,
  template: 'POST /api/v1/journal-entries/:id/correction',
  needs: EDIT_KEYS,
  body,
});

const INSIGHTS: Array<{ path: string; query: string }> = [
  { path: 'kpis', query: '' },
  { path: 'revenue-expense', query: RANGE },
  { path: 'profit-trend', query: RANGE },
  { path: 'cash', query: RANGE },
  { path: 'expense-breakdown', query: RANGE },
  { path: 'ar-aging', query: `to=${TO}` },
  { path: 'profit-by-project', query: RANGE },
  { path: 'drill', query: `kind=profit-month&key=2026-09&${RANGE}` },
];
const insightRoute = (path: string, query = ''): Route => ({
  name: `GET /insights/${path}`,
  method: 'get',
  url: `${API}/insights/${path}${query ? `?${query}` : ''}`,
  template: `GET /api/v1/insights/${path}`,
  needs: INSIGHT_KEYS,
});
const insightRoutes = (): Route[] => INSIGHTS.map((r) => insightRoute(r.path, r.query));
/** The reads: rows, the list of views and the eight insights routes. */
const readRoutes = (): Route[] => [rowsRoute(), viewsList(), ...insightRoutes()];

/** A request as a client would send it. */
const sendWith = (c: Client, r: Route): request.Test => {
  let req: request.Test = r.method === 'get' ? c.get(r.url) : r.method === 'post' ? c.post(r.url) : r.method === 'patch' ? c.patch(r.url) : c.delete(r.url);
  if (r.file) {
    const bytes = typeof r.file.content === 'string' ? Buffer.from(r.file.content, 'utf8') : r.file.content;
    req = req.attach('file', bytes, { filename: r.file.name ?? 'journal.csv', contentType: 'text/csv' });
    for (const [key, value] of Object.entries(r.fields ?? {})) req = req.field(key, value);
  } else if (r.body !== undefined) {
    req = req.send(r.body);
  }
  return req;
};
const send = (who: string | null, r: Route) => sendWith(t.as(who), r);

// ------------------------------------------------------------------------------------------------------------------ what the database says

const denialCount = (who: string | null) => prisma.auditLog.count({ where: { action: 'access.denied', ...(who ? { actor: { empId: who } } : { actorId: null }) } });
const lastDenial = (who: string | null) =>
  prisma.auditLog.findFirstOrThrow({
    where: { action: 'access.denied', ...(who ? { actor: { empId: who } } : { actorId: null }) },
    orderBy: { occurredAt: 'desc' },
    select: { reason: true, outcome: true, targetType: true, targetId: true, details: true },
  });
const auditOf = (action: string, who?: string) =>
  prisma.auditLog.findMany({ where: { action, ...(who ? { actor: { empId: who } } : {}) }, orderBy: { occurredAt: 'asc' }, select: { targetType: true, targetId: true, outcome: true, details: true, actor: { select: { empId: true } } } });
const forgetStepUp = (empId: string) => prisma.session.updateMany({ where: { employee: { empId } }, data: { stepUpAt: null } });
const linesOf = (entryId: string) => prisma.journalLine.findMany({ where: { entryId }, orderBy: { lineNo: 'asc' }, select: { id: true, description: true, debit: true, credit: true, baseDebit: true, baseCredit: true } });
const snapshotOf = async (entryId: string) => JSON.stringify(await linesOf(entryId));
const idOf = async (number: string) => (await prisma.journalEntry.findUniqueOrThrow({ where: { number }, select: { id: true } })).id;

/** The books and the audit trail as they are: a refused or hostile request must change none of it (audit rows of views are counted apart). */
const bookkeeping = async () => ({
  entries: await prisma.journalEntry.count(),
  lines: await prisma.journalLine.count(),
  views: await prisma.sheetView.count(),
  corrections: await prisma.journalEntry.count({ where: { correctsId: { not: null } } }),
  imports: await prisma.auditLog.count({ where: { action: 'finance.sheet.imported' } }),
  exports: await prisma.auditLog.count({ where: { action: 'sheet.exported' } }),
  audit: await prisma.auditLog.count({ where: { NOT: { action: { startsWith: 'finance.sheet.view_' } } } }),
});

// ------------------------------------------------------------------------------------------------------------------ the three answers

/** A person who may not see a finance screen is told "not found", exactly as for a page that does not exist, and it is written down. */
async function expectRefused(who: string, r: Route): Promise<void> {
  const before = await denialCount(who);
  const res = await send(who, r);
  expect([r.name, who, res.status, res.body]).toEqual([r.name, who, 404, NOT_FOUND]);
  expect([r.name, who, (await denialCount(who)) - before]).toEqual([r.name, who, 1]);
  expect(await lastDenial(who)).toEqual({ reason: 'missing_permission', outcome: 'denied', targetType: 'route', targetId: r.template, details: { missing: missingFor(who, r.needs) } });
}

/** Nobody signed in is 401, and the attempt is written down with no actor. */
async function expectUnauthenticated(r: Route): Promise<void> {
  const before = await denialCount(null);
  const res = await send(null, r);
  expect([r.name, res.status, res.body]).toEqual([r.name, 401, UNAUTHENTICATED]);
  expect([r.name, (await denialCount(null)) - before]).toEqual([r.name, 1]);
  expect(await lastDenial(null)).toMatchObject({ reason: 'unauthenticated', outcome: 'denied', targetType: 'route', targetId: r.template });
}

const LEAK = /prisma|select |insert |pg_|syntax error|stack|node_modules|relation "|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** The house error shape: `{ statusCode, code, message }` and nothing but the named extra fields; nothing internal in the words. */
function expectShape(body: unknown, statusCode: number, code: string, extra: string[] = []): void {
  const keys = Object.keys(body as object);
  for (const k of ['statusCode', 'code', 'message']) expect(keys, `${code}: ${k}`).toContain(k);
  expect(keys.filter((k) => !['statusCode', 'code', 'message', ...extra].includes(k)), `${code}: unexpected fields`).toEqual([]);
  expect(body).toMatchObject({ statusCode, code });
  const message = (body as { message: unknown }).message;
  expect(typeof message).toBe('string');
  expect((message as string).length).toBeGreaterThan(0);
  expect(String(message)).not.toMatch(LEAK);
}

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  await t.signInAll();

  const alpha = ((await t.as(FINANCE).post(`${API}/finance-projects`).send({ code: 'ALPHA', name: 'Project Alpha' }).expect(201)).body as { id: string }).id;
  const client = await makeClient(t, 'Access Client');
  await postEntry(t, { date: '2026-09-05', memo: 'Access expense', lines: pair('1000.00', '5200'), projectId: alpha });
  ids.invoiceEntry = (await makeInvoice(t, { issueDate: '2026-09-10', amount: '3000.00', partyId: client })).entryId;
  ids.posted = await idOf(await postEntry(t, { date: '2026-09-12', memo: 'Access software', lines: pair('1500.00', '5300') }));
  await postEntry(t, {
    date: '2026-09-15',
    memo: 'Access USD',
    currency: 'USD',
    exchangeRate: '280',
    lines: [
      { account: '1110', debit: '100.00' },
      { account: '4100', credit: '100.00' },
    ],
  });
  const draft = await t.as(FINANCE).post(`${API}/journal-entries`).send({
    date: '2026-10-20',
    description: 'Access draft',
    submit: false,
    lines: [
      { accountId: await accountIdOf('5200'), debit: '700.00' },
      { accountId: await accountIdOf('1100'), credit: '700.00' },
    ],
  });
  expect(draft.status, JSON.stringify(draft.body)).toBe(201);
  ids.draft = (draft.body as { id: string }).id;
  const view = await t.as(FINANCE).post(`${API}/sheet/views`).send({ name: financeViewName, definition: { version: 1 } });
  expect(view.status, JSON.stringify(view.body)).toBe(201);
  ids.financeView = (view.body as { id: string }).id;
}, 600000);

async function accountIdOf(code: string): Promise<string> {
  const chart = (await t.as(FINANCE).get(`${API}/accounts`)).body as Array<{ code: string; id: string }>;
  return chart.find((a) => a.code === code)!.id;
}

afterAll(async () => {
  t.app.get(SheetRowsService).maxRows = SHEET_MAX_ROWS;
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

/** What the successful answers were, for the PKR test near the end. */
const captured: { edit?: EntryView; correction?: SheetCorrectionResultView; commit?: SheetImportCommitView; exportCsv?: string } = {};

// ------------------------------------------------------------------------------------------------------------------ 0. the table itself

describe('the routes and the keys: the real catalogue and the real controllers say what design section 7 says', () => {
  it('each person holds exactly the keys of the table (of the six keys these routes use), whatever else the catalogue gives them', async () => {
    for (const p of PERSONAS) {
      const person = await prisma.employee.findUniqueOrThrow({ where: { empId: p.who }, select: { id: true } });
      const access = await t.app.get(PermissionService).getEffectiveAccess(person.id);
      const held = KEYS_OF_INTEREST.filter((k) => access.permissions.has(k)).sort();
      expect([p.who, held]).toEqual([p.who, [...p.keys].sort()]);
    }
  });

  /** Every route of the analysis module, found in the running application (so a route added later without a row here fails this file). */
  function analysisRoutes(): Array<{ key: string; handler: string; fn: unknown; ctrl: unknown }> {
    const meta = (key: string, target: unknown): unknown => (Reflect as unknown as { getMetadata: (k: string, o: unknown) => unknown }).getMetadata(key, target);
    const container = t.app.get(ModulesContainer);
    const analysis = [...container.values()].find((m) => m.metatype?.name === 'AnalysisModule');
    expect(analysis, 'the AnalysisModule is part of the application').toBeDefined();
    const trim = (s: unknown) => String(s ?? '').replace(/^\/+|\/+$/g, '');
    const found: Array<{ key: string; handler: string; fn: unknown; ctrl: unknown }> = [];
    for (const wrapper of analysis!.controllers.values()) {
      const ctrl = wrapper.metatype as unknown as { prototype: Record<string, unknown> };
      for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
        const fn = ctrl.prototype[name];
        if (name === 'constructor' || typeof fn !== 'function') continue;
        const method = meta(METHOD_METADATA, fn);
        if (method === undefined) continue;
        const path = [trim(meta(PATH_METADATA, ctrl)), trim(meta(PATH_METADATA, fn))].filter(Boolean).join('/');
        found.push({ key: `${RequestMethod[method as number]} /${path}`, handler: name, fn, ctrl });
      }
    }
    return found;
  }

  const EXPECTED: Array<[string, readonly string[]]> = [
    ['GET /ledger/rows', SHEET_KEYS],
    ['GET /ledger/rows/export', EXPORT_KEYS],
    ['GET /sheet/views', SHEET_KEYS],
    ['POST /sheet/views', SHEET_KEYS],
    ['PATCH /sheet/views/:id', SHEET_KEYS],
    ['DELETE /sheet/views/:id', SHEET_KEYS],
    ['POST /sheet/import', PREVIEW_KEYS],
    ['POST /sheet/import/commit', COMMIT_KEYS],
    ['PATCH /journal-entries/:id/lines/:lineId', EDIT_KEYS],
    ['POST /journal-entries/:id/correction', EDIT_KEYS],
    ...INSIGHTS.map((r): [string, readonly string[]] => [`GET /insights/${r.path}`, INSIGHT_KEYS]),
  ];

  it('the module has exactly the 18 routes of this matrix: no route is missing from it, none is extra', () => {
    const found = analysisRoutes().map((r) => r.key).sort();
    expect(found).toEqual(EXPECTED.map(([key]) => key).sort());
    expect(found).toHaveLength(18);
  });

  it('every route is a finance screen (404 and the 10-minute idle rule), asks for exactly the keys of its row, and is never marked "not activity" (nothing is polled)', () => {
    const reflector = new Reflector();
    const byKey = new Map(analysisRoutes().map((r) => [r.key, r]));
    for (const [key, needs] of EXPECTED) {
      const route = byKey.get(key)!;
      const targets = [route.fn as () => void, route.ctrl as () => void];
      expect([key, reflector.getAllAndOverride<boolean>(FINANCE_SCREEN, targets)]).toEqual([key, true]);
      expect([key, reflector.getAllAndOverride<string[]>(REQUIRED_PERMISSIONS, targets)]).toEqual([key, [...needs]]);
      expect([key, reflector.getAllAndOverride<unknown>(SESSION_ACTIVITY, targets)]).toEqual([key, undefined]);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------ 1. reads

describe('reads: GET /ledger/rows, GET /sheet/views and the eight GET /insights/* routes', () => {
  it.each(PERSONAS)('$label', async (p) => {
    const before = await bookkeeping();
    const routes = readRoutes();
    expect(routes).toHaveLength(10);
    for (const route of routes) {
      if (!holdsAll(p.who, route.needs)) {
        await expectRefused(p.who, route);
        continue;
      }
      const res = await send(p.who, route);
      expect([route.name, res.status, JSON.stringify(res.body).slice(0, 300)]).toEqual([route.name, 200, expect.any(String)]);
      // ledger lines and profit are highly confidential: no browser or proxy may keep a copy of any answer
      expect([route.name, res.headers['cache-control']]).toEqual([route.name, 'private, no-store']);
      if (route.name === 'GET /ledger/rows') {
        const page = res.body as SheetRowsPage;
        expect(page.total).toBeGreaterThan(0);
        expect(page.totals.baseCurrency).toBe('PKR');
      } else if (route.name === 'GET /sheet/views') {
        expect((res.body as SheetSavedView[]).filter((v) => v.builtIn)).toHaveLength(5);
      } else {
        expect([route.name, res.body]).toEqual([route.name, expect.objectContaining({ currency: 'PKR', rate: '1.000000', rateDate: null })]);
      }
    }
    const after = await bookkeeping();
    const refusedRoutes = routes.filter((r) => !holdsAll(p.who, r.needs)).length;
    // a read writes no audit row and changes nothing; a refused read is one denial row each
    expect([after.entries, after.lines, after.views, after.corrections, after.imports, after.exports]).toEqual([before.entries, before.lines, before.views, before.corrections, before.imports, before.exports]);
    expect(after.audit - before.audit).toBe(refusedRoutes);
  }, LONG);

  it('the answer for a refused read is the same as for a page that does not exist (the refused person cannot tell the two apart)', async () => {
    for (const who of [CTO, SALES, DEV]) {
      for (const route of [rowsRoute(), viewsList(), insightRoute('kpis')]) {
        const refused = await send(who, route);
        const missing = await t.as(who).get(`${API}/no-such-thing-at-all`);
        expect([who, route.name, refused.status, missing.status]).toEqual([who, route.name, 404, 404]);
        expect(refused.body.statusCode).toBe(missing.body.statusCode);
        expect(refused.body).toEqual(NOT_FOUND);
        expect(refused.headers['content-type']).toBe(missing.headers['content-type']);
      }
    }
  });

  it('the Owner, the Director and Finance see the same rows and the same numbers (nothing is scoped by person); only what a person may DO with a row differs', async () => {
    // what a row lets the viewer do (editMode and its reason) depends on the viewer; everything else must be identical
    const sameButWhatYouMayDo = (body: unknown) => {
      const page = body as SheetRowsPage;
      return Array.isArray(page.items) ? { ...page, items: page.items.map((i) => ({ ...i, editMode: 'same', lockedReason: null })) } : body;
    };
    for (const route of [rowsRoute(), ...insightRoutes()]) {
      const bodies = [];
      for (const who of [OWNER, DIRECTOR, FINANCE]) {
        const res = await send(who, route);
        expect([route.name, who, res.status]).toEqual([route.name, who, 200]);
        bodies.push(sameButWhatYouMayDo(res.body));
      }
      expect([route.name, bodies[1]]).toEqual([route.name, bodies[0]]);
      expect([route.name, bodies[2]]).toEqual([route.name, bodies[0]]);
    }
  });

  it('what a person may do with a posted manual row: Finance corrects it ("correction"); the Owner and the Director only read it ("locked", and the row says who makes corrections)', async () => {
    for (const who of [OWNER, DIRECTOR, FINANCE]) {
      const page = (await send(who, rowsRoute())).body as SheetRowsPage;
      const manual = page.items.filter((i) => i.source === 'manual' && i.entryId === ids.posted);
      expect([who, manual.length]).toEqual([who, 2]);
      for (const row of manual) {
        if (who === FINANCE) expect([who, row.editMode, row.lockedReason]).toEqual([who, 'correction', null]);
        else expect([who, row.editMode, row.lockedReason]).toEqual([who, 'locked', 'Posted: read-only. The finance person makes corrections']);
      }
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------ 2. saved views

describe('saved views: POST /sheet/views, PATCH and DELETE /sheet/views/:id', () => {
  it.each(PERSONAS)('$label', async (p) => {
    if (!holds(p.who, SV)) {
      const before = await bookkeeping();
      await expectRefused(p.who, viewCreate(`A view by ${p.who} who may not`));
      await expectRefused(p.who, viewPatch(ids.financeView, { name: 'Renamed by a stranger' }));
      await expectRefused(p.who, viewDelete(ids.financeView));
      const after = await bookkeeping();
      expect([after.views, after.entries, after.lines]).toEqual([before.views, before.entries, before.lines]);
      expect(after.audit - before.audit).toBe(3); // one denial per attempt and nothing else
      expect((await prisma.sheetView.findUniqueOrThrow({ where: { id: ids.financeView } })).name).toBe(financeViewName);
      return;
    }
    // a person who holds the spreadsheet keeps personal views, the Owner too (a view is a screen preference, not a company setting)
    const name = `Access view of ${p.who}`;
    const created = await send(p.who, viewCreate(name));
    expect([p.who, created.status, JSON.stringify(created.body).slice(0, 200)]).toEqual([p.who, 201, expect.any(String)]);
    expect(created.body).toMatchObject({ name, shared: false, builtIn: false, mine: true, ownerEmpId: p.who });
    const id = (created.body as SheetSavedView).id;
    const renamed = await send(p.who, viewPatch(id, { name: `${name} renamed`, shared: true }));
    expect([p.who, renamed.status, renamed.body.name, renamed.body.shared]).toEqual([p.who, 200, `${name} renamed`, true]);
    const removed = await send(p.who, viewDelete(id));
    expect([p.who, removed.status, removed.text]).toEqual([p.who, 204, '']);
    expect(await prisma.sheetView.findUnique({ where: { id } })).toBeNull();
    for (const action of ['finance.sheet.view_saved', 'finance.sheet.view_updated', 'finance.sheet.view_deleted']) {
      const rows = (await auditOf(action, p.who)).filter((r) => r.targetId === id);
      expect([p.who, action, rows.length]).toEqual([p.who, action, 1]);
    }
  }, LONG);

  it('whose view is it: a private view of somebody else is "not found", a shared one is read-only (403 not_owner), a built-in one is never changed (409 built_in)', async () => {
    const list = (await send(FINANCE, viewsList())).body as SheetSavedView[];
    const builtIn = list.find((v) => v.builtIn)!;
    for (const who of [OWNER, DIRECTOR]) {
      const mine = ((await send(who, viewsList())).body as SheetSavedView[]).map((v) => v.id);
      expect([who, mine.includes(ids.financeView)]).toEqual([who, false]); // a private view is not in anybody else's list
      for (const r of [viewPatch(ids.financeView, { name: 'Taken over by somebody' }), viewDelete(ids.financeView)]) {
        const res = await send(who, r);
        expect([who, r.name, res.status, res.body.code]).toEqual([who, r.name, 404, 'not_found']);
      }
    }
    expect((await send(FINANCE, viewPatch(ids.financeView, { shared: true }))).status).toBe(200);
    try {
      for (const who of [OWNER, DIRECTOR]) {
        expect(((await send(who, viewsList())).body as SheetSavedView[]).find((v) => v.id === ids.financeView)).toMatchObject({ shared: true, mine: false, ownerEmpId: FINANCE });
        for (const r of [viewPatch(ids.financeView, { name: 'Taken over by somebody' }), viewDelete(ids.financeView)]) {
          const res = await send(who, r);
          expect([who, r.name, res.status]).toEqual([who, r.name, 403]);
          expectShape(res.body, 403, 'not_owner');
        }
      }
    } finally {
      expect((await send(FINANCE, viewPatch(ids.financeView, { shared: false }))).status).toBe(200);
    }
    for (const who of [OWNER, DIRECTOR, FINANCE]) {
      for (const r of [viewPatch(builtIn.id, { name: 'Renamed built-in' }), viewDelete(builtIn.id)]) {
        const res = await send(who, r);
        expect([who, r.name, res.status]).toEqual([who, r.name, 409]);
        expectShape(res.body, 409, 'built_in');
      }
    }
    expect((await prisma.sheetView.findUniqueOrThrow({ where: { id: ids.financeView } })).name).toBe(financeViewName);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 3. import

describe('POST /sheet/import (preview) and POST /sheet/import/commit: the Finance duty only', () => {
  const file = (ref: string, amount: string) => [HEADER, `${ref},2026-11-18,5200,Access import ${ref},${amount},,`, `${ref},2026-11-18,1100,Access import ${ref},,${amount},`].join('\n');

  it.each(PERSONAS)('$label', async (p) => {
    const content = file('X1', '4321.09');
    if (!holdsAll(p.who, PREVIEW_KEYS)) {
      const before = await bookkeeping();
      await expectRefused(p.who, importPreview(content)); // refused before a byte of the file is read
      await expectRefused(p.who, importCommit(content, { submit: 'true' }));
      const after = await bookkeeping();
      expect([after.entries, after.lines, after.imports]).toEqual([before.entries, before.lines, before.imports]);
      expect(after.audit - before.audit).toBe(2);
      expect(await auditOf('finance.sheet.imported', p.who)).toEqual([]);
      return;
    }
    const before = await bookkeeping();
    const preview = await send(p.who, importPreview(content));
    expect([p.who, preview.status, JSON.stringify(preview.body).slice(0, 300)]).toEqual([p.who, 200, expect.any(String)]);
    expect((preview.body as SheetImportPreviewView).goodEntryCount).toBe(1);
    expect(preview.headers['cache-control']).toBe('private, no-store');
    expect((await bookkeeping()).entries).toBe(before.entries); // a preview saves nothing
    const committed = await send(p.who, importCommit(content));
    expect([p.who, committed.status, JSON.stringify(committed.body).slice(0, 300)]).toEqual([p.who, 201, expect.any(String)]);
    captured.commit = committed.body as SheetImportCommitView;
    expect(captured.commit.created).toHaveLength(1);
    const after = await bookkeeping();
    expect(after.entries).toBe(before.entries + 1);
    expect(after.imports).toBe(before.imports + 1);
    const imported = await auditOf('finance.sheet.imported', p.who);
    expect(imported).toHaveLength(1);
    expect(JSON.stringify(imported[0].details)).not.toMatch(/4321\.09|Access import/); // never a cell of the file
    const finance = await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE }, select: { id: true } });
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { number: captured.commit.created[0].number } })).makerId).toBe(finance.id); // Finance is the maker of what it imports
  }, LONG);
});

// ------------------------------------------------------------------------------------------------------------------ 4. edit and correction

describe('PATCH /journal-entries/:id/lines/:lineId and POST /journal-entries/:id/correction: the Finance duty only', () => {
  it.each(PERSONAS)('$label', async (p) => {
    const draftLines = await linesOf(ids.draft);
    const postedLines = await linesOf(ids.posted);
    const edit = lineEdit(ids.draft, draftLines[0].id, { debit: '650.00' });
    const correct = correction(ids.posted, { edits: [{ lineId: postedLines[0].id, debit: '1200.00' }] });
    if (!holdsAll(p.who, EDIT_KEYS)) {
      const before = await bookkeeping();
      const draftBefore = await snapshotOf(ids.draft);
      await expectRefused(p.who, edit);
      await expectRefused(p.who, correct);
      const after = await bookkeeping();
      expect([after.entries, after.lines, after.corrections]).toEqual([before.entries, before.lines, before.corrections]);
      expect(after.audit - before.audit).toBe(2);
      expect(await snapshotOf(ids.draft)).toBe(draftBefore); // not a cell moved
      return;
    }
    const before = await bookkeeping();
    const edited = await send(p.who, edit);
    expect([p.who, edited.status, JSON.stringify(edited.body).slice(0, 300)]).toEqual([p.who, 200, expect.any(String)]);
    captured.edit = edited.body as EntryView;
    expect(captured.edit.lines.map((l) => [l.debit, l.credit])).toEqual([
      ['650.00', '0.00'],
      ['0.00', '650.00'],
    ]);
    expect(await auditOf('finance.entry.updated', p.who)).toHaveLength(1);
    const corrected = await send(p.who, correct);
    expect([p.who, corrected.status, JSON.stringify(corrected.body).slice(0, 300)]).toEqual([p.who, 201, expect.any(String)]);
    captured.correction = corrected.body as SheetCorrectionResultView;
    const after = await bookkeeping();
    expect(after.entries).toBe(before.entries + 2); // a reversal and a corrected copy
    expect(after.corrections).toBe(before.corrections + 1);
    expect(await auditOf('finance.entry.correction_created', p.who)).toHaveLength(1);
  }, LONG);
});

// ------------------------------------------------------------------------------------------------------------------ 5. export

describe('GET /ledger/rows/export: the Owner and the Director, after confirming again; Finance holds no export key', () => {
  it.each(PERSONAS)('$label', async (p) => {
    const route = exportRoute();
    if (!holds(p.who, EX)) {
      // Finance confirms again to prove that confirming is not the missing piece: the key is
      if (p.who === FINANCE) await t.stepUp(FINANCE);
      const before = await bookkeeping();
      await expectRefused(p.who, route);
      const after = await bookkeeping();
      expect(after.exports).toBe(before.exports);
      expect(after.audit - before.audit).toBe(1);
      expect(await auditOf('sheet.exported', p.who)).toEqual([]);
      return;
    }
    // 1. not confirmed again: 403 step_up_required, written down, nothing of the data leaves
    await forgetStepUp(p.who);
    const denied = await denialCount(p.who);
    const first = await send(p.who, route);
    expect([p.who, first.status]).toEqual([p.who, 403]);
    expectShape(first.body, 403, 'step_up_required');
    expect(first.headers['content-type']).toMatch(/application\/json/);
    expect(first.text).not.toMatch(/Confidential|Access expense|1000\.00/);
    expect((await denialCount(p.who)) - denied).toBe(1);
    expect(await lastDenial(p.who)).toMatchObject({ reason: 'step_up_required', details: { attempted: 'sheet.export' } });
    expect(await auditOf('sheet.exported', p.who)).toEqual([]);
    // 2. confirmed again: the file, with the watermark first, in PKR
    await t.stepUp(p.who);
    const ok = await send(p.who, route);
    expect([p.who, ok.status, ok.status === 200 ? '' : JSON.stringify(ok.body)]).toEqual([p.who, 200, '']);
    expect(ok.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(ok.headers['content-disposition']).toMatch(/^attachment; filename="[A-Za-z0-9.-]+\.csv"$/);
    expect(ok.headers['cache-control']).toBe('private, no-store');
    expect(ok.text.startsWith(BOM)).toBe(true);
    const lines = ok.text.slice(1).split(NL);
    expect(lines[0]).toMatch(new RegExp(`^"Confidential, exported by ${p.who} on \\d{1,2} [A-Z][a-z]{2} \\d{4} \\d{2}:\\d{2} \\(Pakistan time\\)"$`));
    captured.exportCsv = ok.text;
    // 3. one audit row: who, the format, the rows, the currency; never the data
    const written = await auditOf('sheet.exported', p.who);
    expect(written).toHaveLength(1);
    expect(written[0].details).toMatchObject({ format: 'csv', currency: 'PKR', rows: expect.any(Number) });
    expect(JSON.stringify(written[0].details)).not.toMatch(/Access expense|\d{4,}\.\d{2}/);
  }, LONG);

  it('every export is also one activity record with its row count (the large-export alert reads it); the others have none', async () => {
    await t.app.get(ActivityRecorder).flush();
    for (const who of [OWNER, DIRECTOR]) {
      const events = await prisma.activityEvent.findMany({ where: { employee: { empId: who }, action: 'export', module: 'Spreadsheet' } });
      expect([who, events.length]).toEqual([who, 1]);
      expect(events[0].details).toMatchObject({ rows: expect.any(Number), format: 'csv' });
    }
    for (const who of [FINANCE, CTO, SALES, DEV]) expect(await prisma.activityEvent.count({ where: { employee: { empId: who }, action: 'export' } })).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 6. nobody signed in

describe('nobody signed in: 401 on every route, written down with no actor', () => {
  it('all 18 routes', async () => {
    const draftLines = await linesOf(ids.draft);
    const routes: Route[] = [
      ...readRoutes(),
      exportRoute(),
      viewCreate('A view by nobody'),
      viewPatch(ids.financeView, { name: 'Renamed by nobody' }),
      viewDelete(ids.financeView),
      importPreview(`${HEADER}\n`),
      importCommit(`${HEADER}\n`),
      lineEdit(ids.draft, draftLines[0].id, { debit: '1.00' }),
      correction(ids.posted, { edits: [{ lineId: draftLines[0].id, debit: '1.00' }] }),
    ];
    expect(routes).toHaveLength(18);
    expect(new Set(routes.map((r) => r.template)).size).toBe(18);
    const before = await bookkeeping();
    for (const route of routes) await expectUnauthenticated(route);
    const after = await bookkeeping();
    expect(after.audit - before.audit).toBe(routes.length);
    expect([after.entries, after.lines, after.views, after.imports, after.exports]).toEqual([before.entries, before.lines, before.views, before.imports, before.exports]);
  });

  it('a stale or invented session cookie is the same 401, on a read and on a change', async () => {
    for (const cookie of ['aceva_session=', 'aceva_session=not-a-real-token', `aceva_session=${'a'.repeat(64)}`]) {
      for (const route of [rowsRoute(), viewCreate('A view by a stranger')]) {
        const req = route.method === 'get' ? request(t.app.getHttpServer()).get(route.url) : request(t.app.getHttpServer()).post(route.url).send(route.body ?? {});
        const res = await req.set('Cookie', cookie);
        expect([cookie, route.name, res.status, res.body]).toEqual([cookie, route.name, 401, UNAUTHENTICATED]);
      }
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------ 7. forged requests

describe('a request that changes data must come from the Aceva page with its own confirmation token', () => {
  it('every changing route: no token and a wrong token are 403 csrf_invalid; another website is 403 origin_not_allowed; nothing changes, every refusal is written down', async () => {
    const finance = await t.signIn(FINANCE);
    const director = await t.signIn(DIRECTOR);
    const draftLines = await linesOf(ids.draft);
    const attempts: Array<{ route: Route; who: SignedIn }> = [
      { route: viewCreate('A forged view'), who: finance },
      { route: viewPatch(ids.financeView, { name: 'A forged rename' }), who: finance },
      { route: viewDelete(ids.financeView), who: finance },
      { route: importPreview(`${HEADER}\n`), who: finance },
      { route: importCommit(`${HEADER}\n`), who: finance },
      { route: lineEdit(ids.draft, draftLines[0].id, { debit: '1.00' }), who: finance },
      { route: correction(ids.posted, { edits: [{ lineId: draftLines[0].id, debit: '1.00' }] }), who: finance },
      { route: viewCreate('A forged view by the Director'), who: director },
    ];
    const server = t.app.getHttpServer();
    const bare = (r: Route) => (r.method === 'post' ? request(server).post(r.url) : r.method === 'patch' ? request(server).patch(r.url) : request(server).delete(r.url));
    const fill = (req: request.Test, r: Route) => {
      if (r.file) return req.attach('file', Buffer.from(String(r.file.content), 'utf8'), { filename: 'journal.csv', contentType: 'text/csv' });
      return r.body !== undefined ? req.send(r.body) : req;
    };
    const before = await bookkeeping();
    const viewsBefore = await prisma.sheetView.count();
    const nameBefore = (await prisma.sheetView.findUniqueOrThrow({ where: { id: ids.financeView } })).name;
    const draftBefore = await snapshotOf(ids.draft);
    const denials = async () => prisma.auditLog.count({ where: { action: 'access.denied' } });
    const deniedBefore = await denials();
    for (const { route, who } of attempts) {
      const noToken = await fill(bare(route).set('Cookie', who.cookie), route);
      expect([route.name, noToken.status, noToken.body.code]).toEqual([route.name, 403, 'csrf_invalid']);
      const wrongToken = await fill(bare(route).set(who.headers()).set('X-CSRF-Token', 'x'.repeat(40)), route);
      expect([route.name, wrongToken.status, wrongToken.body.code]).toEqual([route.name, 403, 'csrf_invalid']);
      const otherSite = await fill(bare(route).set(who.headers()).set('Origin', 'https://evil.example'), route);
      expect([route.name, otherSite.status, otherSite.body.code]).toEqual([route.name, 403, 'origin_not_allowed']);
      expect(Object.keys(otherSite.body).sort()).toEqual(['code', 'message', 'statusCode']);
    }
    expect((await denials()) - deniedBefore).toBe(attempts.length * 3); // each refusal is written down
    const after = await bookkeeping();
    expect([after.entries, after.lines, after.corrections, after.imports, after.views]).toEqual([before.entries, before.lines, before.corrections, before.imports, viewsBefore]);
    expect((await prisma.sheetView.findUniqueOrThrow({ where: { id: ids.financeView } })).name).toBe(nameBefore);
    expect(await snapshotOf(ids.draft)).toBe(draftBefore);
    // the check does not get in the way of the real page: the same call with the session's own token works
    const real = await director.post(viewCreate('A real view by the Director').url).send({ name: 'A real view by the Director', definition: { version: 1 } });
    expect(real.status).toBe(201);
    expect((await director.delete(`${API}/sheet/views/${(real.body as SheetSavedView).id}`)).status).toBe(204);
  }, LONG);
});

// ------------------------------------------------------------------------------------------------------------------ 8. the house shape

describe('every refusal has the house error shape { statusCode, code, message }', () => {
  it('the cases a screen meets: 400, 403, 404, 409 and the upload errors, route by route', async () => {
    const service = t.app.get(SheetRowsService);
    const seen: string[] = [];
    const check = (label: string, res: { status: number; body: unknown }, status: number, code: string, extra: string[] = []) => {
      expect([label, res.status]).toEqual([label, status]);
      expectShape(res.body, status, code, extra);
      seen.push(label);
    };
    const uuid = '00000000-0000-4000-8000-000000000001';
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

    // rows and export
    check('rows: a range that ends before it starts', await send(FINANCE, rowsRoute('from=2026-11-01&to=2026-09-01')), 400, 'bad_range');
    try {
      service.maxRows = 1;
      check('rows: more than the cap', await send(FINANCE, rowsRoute()), 400, 'too_many_rows', ['total']);
    } finally {
      service.maxRows = SHEET_MAX_ROWS;
    }
    await forgetStepUp(DIRECTOR);
    check('export: before confirming again', await send(DIRECTOR, exportRoute()), 403, 'step_up_required');
    check('export: a range that cannot work is said before anybody confirms', await send(DIRECTOR, exportRoute('from=2026-11-01&to=2026-09-01')), 400, 'bad_range');
    // views
    check('view: one that does not exist', await send(FINANCE, viewPatch(uuid, { name: 'Nobody has this' })), 404, 'not_found');
    check('view: a name already taken', await send(FINANCE, viewCreate(financeViewName)), 409, 'view_name_taken');
    // import
    check('import: no file', await t.as(FINANCE).post(`${API}/sheet/import`), 400, 'no_file', ['errors']);
    const picture = await send(FINANCE, importPreview(png, 'journal.csv'));
    expect(picture.status).toBe(400);
    expect(Object.keys(picture.body).sort()).toEqual(['code', 'errors', 'message', 'statusCode']); // the list of what is wrong sits beside the three
    expectShape(picture.body, 400, picture.body.code, ['errors']);
    const again = await send(FINANCE, importCommit([HEADER, 'X1,2026-11-18,5200,Access import X1,4321.09,,', 'X1,2026-11-18,1100,Access import X1,,4321.09,'].join('\n')));
    check('import: the same file again, nothing left to save', again, 409, 'nothing_to_save', ['skipped']);
    // editing
    check('edit: an entry that does not exist', await send(FINANCE, lineEdit(uuid, uuid, { debit: '1.00' })), 404, 'not_found');
    const postedLine = (await linesOf(ids.posted))[0];
    const invoiceLine = (await linesOf(ids.invoiceEntry))[0];
    check('edit: an entry that is already posted', await send(FINANCE, lineEdit(ids.posted, postedLine.id, { debit: '1.00' })), 409, 'invalid_transition');
    check('correction: an entry that does not exist', await send(FINANCE, correction(uuid, { edits: [{ lineId: uuid, debit: '1.00' }] })), 404, 'not_found');
    check('correction: an invoice entry belongs to the invoice', await send(FINANCE, correction(ids.invoiceEntry, { edits: [{ lineId: invoiceLine.id, debit: '1.00' }] })), 409, 'not_correctable', ['source']);
    check('correction: a draft is not posted yet', await send(FINANCE, correction(ids.draft, { edits: [{ lineId: (await linesOf(ids.draft))[0].id, debit: '1.00' }] })), 409, 'invalid_transition');
    const second = await send(FINANCE, correction(ids.posted, { edits: [{ lineId: postedLine.id, debit: '900.00' }] }));
    check('correction: the entry already has a corrected copy', second, 409, 'already_corrected', ['correctedBy']);
    // insights
    check('insights: USD with no saved rate', await send(DIRECTOR, insightRoute('kpis', 'currency=USD')), 400, 'rate_missing');
    check('insights: a start after today with the end left to the default', await send(DIRECTOR, insightRoute('cash', 'from=2099-01-01')), 400, 'invalid_range');

    expect(seen.length).toBeGreaterThanOrEqual(15);
  });

  it('a request that does not validate is a 400 "Validation failed" with the list of issues (this house shape has no code field)', async () => {
    for (const route of [rowsRoute(`${RANGE}&status=nope&currency=EUR`), insightRoute('cash', 'from=nope&currency=EUR')]) {
      const res = await send(DIRECTOR, route);
      expect([route.name, res.status]).toEqual([route.name, 400]);
      expect(res.body).toMatchObject({ statusCode: 400, message: 'Validation failed' });
      expect(res.body.issues.length).toBeGreaterThanOrEqual(2);
      for (const issue of res.body.issues) expect(Object.keys(issue).sort()).toEqual(['message', 'path']);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------ 9. hostile values

describe('a hostile value never reaches SQL as text: it is a plain 400 (a search or a name is only text), never a 500, and nothing changes', () => {
  const enc = encodeURIComponent;
  const ch = (...codes: number[]): string => String.fromCodePoint(...codes);
  const HOSTILE: ReadonlyArray<readonly [string, string]> = [
    ['a quote', "'"],
    ['a double quote', '"'],
    ['a semicolon', ';'],
    ['a comment', '--'],
    ['a day then a quote', "2026-09-01'"],
    ['a day then a semicolon', '2026-09-01;'],
    ['a statement after the day', "2026-09-01'; DROP TABLE journal_entries; --"],
    ['an always-true condition', "2026-09-01' OR '1'='1"],
    ['a delay call', "2026-09-01'; SELECT pg_sleep(10); --"],
    ['a block comment', '2026-09-01/**/'],
    ['a template', '${7*7}'],
    ['a backslash', '2026-09-01\\'],
    ['a percent sign', '2026-09-%'],
    ['a NUL character', `2026-09-01${ch(0)}`],
    ['full-width digits', `${ch(0xff12, 0xff10, 0xff12, 0xff16)}-${ch(0xff10, 0xff19)}-${ch(0xff10, 0xff11)}`],
    ['Arabic-Indic digits', `${ch(0x662, 0x660, 0x662, 0x666)}-${ch(0x660, 0x669)}-${ch(0x660, 0x661)}`],
    ['a non-breaking hyphen', `2026${ch(0x2011)}09${ch(0x2011)}01`],
    ['a right-to-left override', `2026-09-01${ch(0x202e)}`],
    ['a zero-width space', `${ch(0x200b)}2026-09-01`],
    ['an emoji', `2026-09-01${ch(0x1f600)}`],
    ['a new line', '2026-09-01\n'],
    ['a carriage return and a header', '2026-09-01\r\nSet-Cookie: a=b'],
    ['a leading space', ' 2026-09-01'],
    ['4,000 characters', 'x'.repeat(4000)],
  ];
  /** A query made of the base pairs with one of them (or a new one) replaced by the hostile value, so the field is never given twice. */
  const withHostile = (base: Record<string, string>, field: string, value: string): string =>
    [...Object.entries(base).filter(([k]) => k !== field).map(([k, v]) => `${k}=${v}`), `${field}=${enc(value)}`].join('&');
  const RANGE_BASE = { from: FROM, to: TO };
  const DRILL_BASE = { kind: 'profit-month', key: '2026-09', from: FROM, to: TO };

  let before: Awaited<ReturnType<typeof bookkeeping>>;
  let draftBefore = '';
  let postedBefore = '';

  beforeAll(async () => {
    before = await bookkeeping();
    draftBefore = await snapshotOf(ids.draft);
    postedBefore = await snapshotOf(ids.posted);
  });

  /** The request must fail as a plain 400 and say nothing about the database. */
  async function expectPlain400(label: string, who: string, route: Route): Promise<void> {
    const res = await send(who, route);
    expect([label, res.status]).toEqual([label, 400]);
    expect(res.body.statusCode, label).toBe(400);
    expect(JSON.stringify(res.body), label).not.toMatch(/prisma|select |insert |pg_|syntax error|stack|node_modules|relation "/i);
  }

  const ROWS_FIELDS = ['from', 'to', 'status', 'account', 'client', 'project', 'emp', 'group', 'currency', 'sort', 'page', 'pageSize'];
  const EXPORT_FIELDS = ['from', 'to', 'status', 'account', 'client', 'project', 'emp', 'group', 'currency', 'display'];

  it('the spreadsheet rows and the export: every filter, every paging and sort value (24 hostile strings in each)', async () => {
    expect(HOSTILE).toHaveLength(24);
    for (const [name, value] of HOSTILE) {
      for (const field of ROWS_FIELDS) await expectPlain400(`rows ${field} ${name}`, DIRECTOR, rowsRoute(withHostile(RANGE_BASE, field, value)));
      for (const field of EXPORT_FIELDS) await expectPlain400(`export ${field} ${name}`, DIRECTOR, exportRoute(withHostile(RANGE_BASE, field, value)));
    }
  }, LONG);

  it('arrays (a key given twice) and negative, fractional or huge paging are plain 400s', async () => {
    const repeated = [
      `to=${TO}&from=2026-09-01&from=2026-09-02`,
      `from=${FROM}&to=2026-11-30&to=2026-11-29`,
      `${RANGE}&status=posted&status=draft`,
      `${RANGE}&currency=PKR&currency=USD`,
      `${RANGE}&group=expense&group=income`,
      `${RANGE}&q=a&q=b`,
    ];
    for (const q of repeated) {
      await expectPlain400(`rows ${q}`, DIRECTOR, rowsRoute(q));
      await expectPlain400(`export ${q}`, DIRECTOR, exportRoute(q));
    }
    const paging = ['page=-1', 'page=0', 'page=-100', 'page=1.5', 'page=abc', 'page=99999999999999999999', 'page=1&page=2', 'pageSize=-5', 'pageSize=0', 'pageSize=2001', 'pageSize=999999', 'pageSize=1.5', 'pageSize=10&pageSize=20', 'sort=date_desc&sort=date_asc'];
    for (const q of paging) await expectPlain400(`rows ${q}`, DIRECTOR, rowsRoute(`${RANGE}&${q}`));
    const graphs: Array<[string, string]> = [
      ['profit-by-project', `to=${TO}&from=${FROM}&from=2026-10-01`],
      ['profit-by-project', `${RANGE}&currency=PKR&currency=PKR`],
      ['profit-by-project', `${RANGE}&by=client&by=project`],
      ['expense-breakdown', `${RANGE}&top=3&top=4`],
      ['expense-breakdown', `${RANGE}&top=-1`],
      ['expense-breakdown', `${RANGE}&top=0`],
      ['expense-breakdown', `${RANGE}&top=13`],
      ['expense-breakdown', `${RANGE}&top=1.5`],
      ['revenue-expense', `from=2026-09-01&from=2026-10-01&to=${TO}`],
      ['cash', `${RANGE}&currency=USD&currency=PKR`],
      ['kpis', 'currency=PKR&currency=USD'],
      ['drill', `kind=profit-month&kind=cash-month&key=2026-09&${RANGE}`],
      ['drill', `kind=profit-month&key=2026-09&key=2026-10&${RANGE}`],
    ];
    for (const [path, q] of graphs) await expectPlain400(`${path} ${q}`, DIRECTOR, insightRoute(path, q));
  }, LONG);

  it('the bracket forms other frameworks use (from[]=..., q[$ne]=1, __proto__[x]=1) are not read at all: the answer is the one the same request without them gets', async () => {
    const plain = await send(DIRECTOR, rowsRoute());
    expect(plain.status).toBe(200);
    for (const extra of ['from[]=2026-10-01', 'from[a]=b', 'to[]=2026-09-30', 'status[]=draft', 'q[]=x', 'q[$ne]=1', 'page[]=2', 'currency[]=USD', '__proto__[x]=1', 'constructor[prototype][x]=1']) {
      const res = await send(DIRECTOR, rowsRoute(`${RANGE}&${extra}`));
      expect([extra, res.status]).toEqual([extra, 200]);
      expect([extra, res.body]).toEqual([extra, plain.body]);
    }
    const kpis = await send(DIRECTOR, insightRoute('kpis'));
    for (const extra of ['currency[]=USD', 'currency[$ne]=PKR']) expect([extra, (await send(DIRECTOR, insightRoute('kpis', extra))).body]).toEqual([extra, kpis.body]);
  }, LONG);

  it('the search text and the name of a view are only text: the answer is 200 or 400, never a 500, and a search finds nothing it was not asked for', async () => {
    for (const [name, value] of HOSTILE) {
      const res = await send(DIRECTOR, rowsRoute(`${RANGE}&q=${enc(value)}`));
      expect([`q ${name}`, res.status === 200 || res.status === 400]).toEqual([`q ${name}`, true]);
      if (res.status === 200) expect([`q ${name}`, (res.body as SheetRowsPage).total, (res.body as SheetRowsPage).items.length]).toEqual([`q ${name}`, 0, 0]); // an always-true condition would find every line
      const saved = await send(FINANCE, viewCreate(value));
      expect([`view name ${name}`, saved.status === 201 || saved.status === 400]).toEqual([`view name ${name}`, true]);
      if (saved.status === 201) {
        const stored = await prisma.sheetView.findUniqueOrThrow({ where: { id: (saved.body as SheetSavedView).id } });
        expect(stored.name).toBe((saved.body as SheetSavedView).name); // stored as the text it is
        expect((await send(FINANCE, viewDelete(stored.id))).status).toBe(204);
      }
    }
  }, LONG);

  it('the id of a view in the path, the definition of a view', async () => {
    for (const [name, value] of [...HOSTILE, ['a built-in look-alike', 'builtin:usd_lines;'] as const, ['a path trick', '../1100'] as const]) {
      for (const who of [OWNER, DIRECTOR, FINANCE]) {
        await expectPlain400(`PATCH view ${name}`, who, viewPatch(enc(value), { name: 'Hostile id test' }));
        await expectPlain400(`DELETE view ${name}`, who, viewDelete(enc(value)));
      }
    }
    for (const body of [{ definition: 'text' }, { definition: [1] }, { definition: { version: 1, filters: { account: ["1'; --"] } } }, { definition: { version: "1'; --" } }, { shared: 'yes' }, { name: ['a name'] }]) {
      const res = await send(FINANCE, viewCreate('Hostile definition test', body));
      expect([JSON.stringify(body), res.status]).toEqual([JSON.stringify(body), 400]);
    }
  }, LONG);

  it('the import: the submit box, the file name and what the file says about itself', async () => {
    const file = [HEADER, 'H1,2026-11-18,5200,Hostile import,1234.56,,', 'H1,2026-11-18,1100,Hostile import,,1234.56,'].join('\n');
    for (const [name, value] of HOSTILE) await expectPlain400(`submit ${name}`, FINANCE, importCommit(file, { submit: value }));
    expect((await bookkeeping()).entries).toBe(before.entries);
  }, LONG);

  it('line edit and correction: the ids in the path and the amounts, the date and the shape of the body', async () => {
    const draftLine = (await linesOf(ids.draft))[0].id;
    const postedLine = (await linesOf(ids.posted))[0].id;
    for (const [name, value] of HOSTILE) {
      await expectPlain400(`edit entry id ${name}`, FINANCE, lineEdit(enc(value), draftLine, { debit: '1.00' }));
      await expectPlain400(`edit line id ${name}`, FINANCE, lineEdit(ids.draft, enc(value), { debit: '1.00' }));
      await expectPlain400(`edit debit ${name}`, FINANCE, lineEdit(ids.draft, draftLine, { debit: value }));
      await expectPlain400(`edit credit ${name}`, FINANCE, lineEdit(ids.draft, draftLine, { credit: value }));
      await expectPlain400(`correction entry id ${name}`, FINANCE, correction(enc(value), { edits: [{ lineId: postedLine, debit: '1.00' }] }));
      await expectPlain400(`correction line id ${name}`, FINANCE, correction(ids.posted, { edits: [{ lineId: value, debit: '1.00' }] }));
      await expectPlain400(`correction debit ${name}`, FINANCE, correction(ids.posted, { edits: [{ lineId: postedLine, debit: value }] }));
      await expectPlain400(`correction date ${name}`, FINANCE, correction(ids.posted, { date: value, edits: [{ lineId: postedLine, debit: '1.00' }] }));
    }
    for (const body of [{}, { edits: [] }, { edits: 'x' }, { edits: { lineId: postedLine } }, { edits: [null] }, { edits: [{ lineId: postedLine }] }, { edits: [{ lineId: postedLine, debit: '1.00', credit: '1.00' }] }, 'text']) {
      await expectPlain400(`correction body ${JSON.stringify(body)}`, FINANCE, correction(ids.posted, body as Record<string, unknown>));
    }
    for (const body of [{}, { debit: ['1.00'] }, { debit: { $gt: 0 } }, { debit: 1 }, { debit: null }, { debit: '1.00', credit: '1.00' }, { debit: '-5.00' }, { debit: '1.005' }, { debit: '0.00' }]) {
      await expectPlain400(`edit body ${JSON.stringify(body)}`, FINANCE, lineEdit(ids.draft, draftLine, body));
    }
  }, LONG);

  it('the graphs: every range, currency, top, by, kind and key', async () => {
    const rangeRoutes = ['revenue-expense', 'profit-trend', 'cash', 'expense-breakdown', 'profit-by-project'];
    for (const [name, value] of HOSTILE) {
      await expectPlain400(`kpis currency ${name}`, DIRECTOR, insightRoute('kpis', `currency=${enc(value)}`));
      for (const path of rangeRoutes) {
        for (const field of ['from', 'to', 'currency']) await expectPlain400(`${path} ${field} ${name}`, DIRECTOR, insightRoute(path, withHostile(RANGE_BASE, field, value)));
      }
      for (const field of ['to', 'currency']) await expectPlain400(`ar-aging ${field} ${name}`, DIRECTOR, insightRoute('ar-aging', withHostile({ to: TO }, field, value)));
      await expectPlain400(`expense-breakdown top ${name}`, DIRECTOR, insightRoute('expense-breakdown', withHostile(RANGE_BASE, 'top', value)));
      await expectPlain400(`profit-by-project by ${name}`, DIRECTOR, insightRoute('profit-by-project', withHostile(RANGE_BASE, 'by', value)));
      for (const field of ['kind', 'key', 'from', 'to', 'currency', 'top']) await expectPlain400(`drill ${field} ${name}`, DIRECTOR, insightRoute('drill', withHostile(DRILL_BASE, field, value)));
    }
  }, LONG);

  it('nothing changed: no entry, no line, no correction, no import, no export, no view, no audit row; the drafts are as they were; the tables are still there', async () => {
    const after = await bookkeeping();
    expect(after).toEqual(before);
    expect(await snapshotOf(ids.draft)).toBe(draftBefore);
    expect(await snapshotOf(ids.posted)).toBe(postedBefore);
    const tables = (await prisma.$queryRaw<Array<{ n: string }>>`SELECT to_regclass('journal_entries')::text AS n UNION ALL SELECT to_regclass('sheet_views')::text UNION ALL SELECT to_regclass('audit_log')::text`).map((r) => r.n);
    expect(tables).toEqual(['journal_entries', 'sheet_views', 'audit_log']);
    const rows = await send(DIRECTOR, rowsRoute());
    expect(rows.status).toBe(200);
  });

  it('the refused are refused first: a hostile query from the CTO, Sales or a developer is still 404, not 400 (each refusal is one more audit row)', async () => {
    for (const route of [rowsRoute(`from=${enc("'; DROP TABLE journal_entries; --")}`), exportRoute('status=nope'), insightRoute('drill', 'kind=nonsense&key=%27'), insightRoute('cash', 'from=nope')]) {
      for (const who of [CTO, SALES, DEV]) {
        const res = await send(who, route);
        expect([route.name, who, res.status, res.body]).toEqual([route.name, who, 404, NOT_FOUND]);
      }
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------ 10. PKR

describe('PKR is the default on every response that carries money (the currency rule); USD only when somebody asks', () => {
  const MONEY = /^-?\d+\.\d{2}$/;

  it('the rows: totals and base amounts are PKR; a PKR line is its own base at rate 1.000000; a USD line says USD and carries the PKR base beside its own amount', async () => {
    const res = await send(FINANCE, rowsRoute());
    expect(res.status).toBe(200);
    const page = res.body as SheetRowsPage;
    expect(page.totals.baseCurrency).toBe('PKR');
    expect(page.totals.byCurrency.map((c) => c.currency).sort()).toEqual(['PKR', 'USD']);
    for (const item of page.items) {
      expect([item.baseDebit, item.baseCredit, item.debit, item.credit].every((v) => MONEY.test(v))).toBe(true);
      if (item.currency === 'PKR') expect([item.exchangeRate, item.debit, item.credit]).toEqual(['1.000000', item.baseDebit, item.baseCredit]);
      else expect(item).toMatchObject({ currency: 'USD', exchangeRate: '280.000000' });
    }
    const usd = page.items.filter((i) => i.currency === 'USD');
    expect(usd.map((i) => i.baseDebit).filter((v) => v !== '0.00')).toEqual(['28000.00']); // USD 100.00 at 280
    expect(page.totals.debit).toBe(page.totals.credit);
  });

  it('the export: the amounts are PKR (the base columns), no USD columns and no rate note unless USD was asked for, no dollar sign anywhere', () => {
    expect(captured.exportCsv, 'the export test ran first').toBeDefined();
    const rows = parseCsv(captured.exportCsv!.slice(1));
    expect(rows[1]).toEqual(['date', 'entry', 'status', 'source', 'account_code', 'account', 'description', 'client_or_vendor', 'project', 'employee', 'currency', 'rate', 'debit', 'credit', 'base_debit', 'base_credit']);
    const body = rows.slice(2);
    expect(body.length).toBeGreaterThan(0);
    for (const cells of body) {
      expect(['PKR', 'USD']).toContain(cells[10]); // the currency the entry was made in
      if (cells[10] === 'PKR') expect([cells[11], cells[12], cells[13]]).toEqual(['1.000000', cells[14], cells[15]]); // a PKR line is its own base
      expect([cells[14], cells[15]].every((v) => MONEY.test(v))).toBe(true); // the base columns are PKR
    }
    expect(body.some((cells) => cells[10] === 'USD' && cells[14] === '28000.00')).toBe(true); // USD 100.00 at 280
    expect(captured.exportCsv).not.toMatch(/\$|display_/);
  });

  it('the edit and the correction: both new drafts, the edited draft and the imported draft are PKR at rate 1', async () => {
    expect(captured.edit && captured.correction && captured.commit, 'the edit, correction and import tests ran first').toBeTruthy();
    const imported = (await t.as(FINANCE).get(`${API}/journal-entries/${captured.commit!.created[0].id}`)).body as EntryView;
    for (const e of [captured.edit!, captured.correction!.reversal, captured.correction!.corrected, imported]) {
      expect([e.number, e.currency, e.exchangeRate, e.totalBase]).toEqual([e.number, 'PKR', '1.000000', e.total]);
      expect(e.lines.every((l) => l.baseDebit === l.debit && l.baseCredit === l.credit)).toBe(true);
    }
    expect(JSON.stringify([captured.edit, captured.correction, imported])).not.toMatch(/USD|\$/);
  });

  it('the eight graphs: PKR, rate 1.000000, no rate day, no separate PKR copy; the same figures with ?currency=PKR; USD is refused until a rate is saved', async () => {
    for (const r of INSIGHTS) {
      const route = insightRoute(r.path, r.query);
      const plain = await send(DIRECTOR, route);
      expect([r.path, plain.status]).toEqual([r.path, 200]);
      expect(plain.body).toMatchObject({ currency: 'PKR', rate: '1.000000', rateDate: null });
      if (r.path !== 'drill') expect(plain.body.pkr).toBeNull();
      const explicit = await send(DIRECTOR, insightRoute(r.path, `${r.query}${r.query ? '&' : ''}currency=PKR`));
      expect([r.path, explicit.body]).toEqual([r.path, plain.body]);
      if (r.path !== 'drill') expect(JSON.stringify(plain.body)).not.toMatch(/\$|USD/);
      const usd = await send(DIRECTOR, insightRoute(r.path, `${r.query}${r.query ? '&' : ''}currency=USD`));
      expect([r.path, usd.status, usd.body.code]).toEqual([r.path, 400, 'rate_missing']);
    }
    const kpis = (await send(DIRECTOR, insightRoute('kpis'))).body as InsightKpisView;
    expect([kpis.cash, kpis.revenue, kpis.expenses, kpis.profit, kpis.unpaidInvoices].every((v) => MONEY.test(v))).toBe(true);
  });

  it('the views carry no money at all, only ids and settings', async () => {
    const list = (await send(FINANCE, viewsList())).body as SheetSavedView[];
    expect(JSON.stringify(list)).not.toMatch(/\d+\.\d{2}\b|\$/);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 11. the idle rule (LAST: it moves the clock and ends sessions)

describe('the finance-screen idle rule: 10 minutes without activity ends the session on every one of the 18 routes', () => {
  const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
  const tokenOf = (s: SignedIn) => s.cookie.split('=')[1];
  const minutes = (n: number) => n * 60_000;

  it('a session used 2 minutes ago and a normal screen are fine after 11 minutes; every stale session is refused (401) and ended as idle_timeout', async () => {
    const draftLines = await linesOf(ids.draft);
    const probes: Array<{ route: Route; as: string }> = [
      { route: rowsRoute(), as: DIRECTOR },
      { route: exportRoute(), as: OWNER },
      { route: viewsList(), as: FINANCE },
      { route: viewCreate('A view too late'), as: OWNER },
      { route: viewPatch(ids.financeView, { name: 'Renamed too late' }), as: FINANCE },
      { route: viewDelete(ids.financeView), as: DIRECTOR },
      { route: importPreview(`${HEADER}\n`), as: FINANCE },
      { route: importCommit(`${HEADER}\n`), as: FINANCE },
      { route: lineEdit(ids.draft, draftLines[0].id, { debit: '1.00' }), as: FINANCE },
      { route: correction(ids.posted, { edits: [{ lineId: draftLines[0].id, debit: '1.00' }] }), as: FINANCE },
      ...insightRoutes().map((route, i) => ({ route, as: [OWNER, DIRECTOR, FINANCE][i % 3] })),
    ];
    expect(probes).toHaveLength(18);
    const stale: Array<{ route: Route; session: SignedIn }> = [];
    for (const probe of probes) stale.push({ route: probe.route, session: await t.signIn(probe.as) });
    const control = await t.signIn(FINANCE); // used again at 9 minutes: never idle for 10
    const normal = await t.signIn(SALES); // a normal screen has the 30-minute limit

    t.clock.advance(minutes(9));
    expect((await control.get(`${API}/sheet/views`)).status).toBe(200); // 9 minutes idle: still fine, and it is used again now
    t.clock.advance(minutes(2)); // the stale sessions have been idle for 11 minutes, the control for 2

    for (const { route, session } of stale) {
      const res = await sendWith(session, route);
      expect([route.name, res.status, res.body]).toEqual([route.name, 401, UNAUTHENTICATED]);
      const row = await prisma.session.findUniqueOrThrow({ where: { tokenHash: sha256(tokenOf(session)) } });
      expect([route.name, row.revokedReason]).toEqual([route.name, 'idle_timeout']);
      expect(row.revokedAt).not.toBeNull();
    }
    expect((await control.get(rowsRoute().url)).status).toBe(200); // 2 minutes idle: fine
    expect((await control.get(`${API}/accounts`)).status).toBe(200);
    expect((await normal.get(`${API}/auth/me`)).status).toBe(200); // 11 minutes idle on a normal screen: fine
    expect((await prisma.sheetView.findUniqueOrThrow({ where: { id: ids.financeView } })).name).toBe(financeViewName); // nothing the stale sessions asked for was done
  }, LONG);

  it('the graphs are not polled: a session whose only requests are insights reads lives exactly as long as it is used, and ends 10 minutes after the last one', async () => {
    const session = await t.signIn(OWNER);
    for (const r of INSIGHTS.slice(0, 3)) {
      t.clock.advance(minutes(9)); // 9 minutes since the last request: a read keeps the session alive, so it counts as activity ...
      const res = await session.get(`${API}/insights/${r.path}${r.query ? `?${r.query}` : ''}`);
      expect([r.path, res.status]).toEqual([r.path, 200]);
    }
    t.clock.advance(minutes(11)); // ... and 11 minutes without any request ends it, however many reads came before
    const late = await session.get(insightRoute('kpis').url);
    expect([late.status, late.body]).toEqual([401, UNAUTHENTICATED]);
    const row = await prisma.session.findUniqueOrThrow({ where: { tokenHash: sha256(tokenOf(session)) } });
    expect(row.revokedReason).toBe('idle_timeout');
  }, LONG);
});
