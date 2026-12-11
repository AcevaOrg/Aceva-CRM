import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FINANCIAL_REPORT_TYPES, FINANCIAL_STATEMENT_TYPES, type FinancialStatementView } from '@aceva/contracts';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { MARK_FINAL_ENTRIES } from '../src/statements/rules/golden-fixtures';
import { createTestApp, type SignedIn, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, closeMonth } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { loadGolden, type GoldenBooks } from './m10-support';

/**
 * Module 10, task A6: the access matrix of design section 7, for EVERY Module 10 route and EVERY kind of caller, through the real
 * application (RECONCILIATION A.4 to A.9, B9; design 5.1, 5.2, 7, 9.2).
 *
 * The routes: `GET /statements/:type` (5 types), `GET /reports/:type` (6 types), `GET /statements/snapshots/:month`,
 * `POST /statements/:type/mark-final`, `GET /statements/:type/export`, `GET /reports/:type/export`, `GET /accounts` (the role field),
 * `POST /accounts` and `PATCH /accounts/:id` (role changes).
 * The callers: the Owner (ACV-0001), the Director (ACV-0003), Finance (ACV-0010), the CTO (ACV-0004), Sales (ACV-0009), a developer
 * (ACV-0006) and somebody who is not signed in.
 *
 * What the design says, and what is asserted:
 *   - the CTO, Sales and the developer see nothing of the finance screens: 404 (never 403) on every route, the answer is the same
 *     as for a page that does not exist, and each refused attempt is one `access.denied` audit row that names the missing keys;
 *   - Finance reads everything, prepares the chart (role changes) and can neither export nor mark final;
 *   - the Owner reads and exports (after confirming again) and can neither mark final nor change the chart;
 *   - the Director reads, exports (after confirming again) and marks final; the Director holds no key to change the chart;
 *   - nobody signed in gets 401, audited with no actor;
 *   - a statement or report view is one `sensitive_view` activity record and writes no audit row;
 *   - a session idle for more than 10 minutes is ended on every one of these routes (the finance-screen rule);
 *   - every error has the house shape `{ statusCode, code, message }` (validation errors add `issues`);
 *   - a hostile value in `from`, `to`, `type`, `version`, `accountId` (and the other parameters) is a plain 400, never a 500, and
 *     nothing reaches the database as text.
 * The books are the "mark final" dataset of design 4.19 (September and October 2026, both months closed, so both have a snapshot).
 * Order matters: the reads come first (the range is still a draft), then the chart, the mark-final, the exports, and last the idle rule,
 * which moves the clock and so ends the sessions of everybody.
 */
const CTO = 'ACV-0004';
const SALES = 'ACV-0009';
const DEV = 'ACV-0006';
const FROM = '2026-09-01';
const TO = '2026-10-31';
const QS = `from=${FROM}&to=${TO}`;
const BOM = '﻿';
const NL = '\r\n';
const LONG = 180_000;
const VIEW = 'statements.view';
const EXPORT = 'statements.export';
const CLOSE_APPROVE = 'finance.close_approve';
const CHART_VIEW = 'finance.view';
const CHART_EDIT = 'finance.entry_create';

const NOT_FOUND = { statusCode: 404, code: 'not_found', message: 'Not found' };
const UNAUTHENTICATED = { statusCode: 401, code: 'unauthenticated', message: 'Please log in' };
const STATEMENTS: string[] = [...FINANCIAL_STATEMENT_TYPES];
const REPORTS: string[] = [...FINANCIAL_REPORT_TYPES];

/** Who holds which of the keys these routes ask for (the table of design section 7; the real catalogue must agree with it). */
interface Persona {
  who: string;
  label: string;
  keys: readonly string[];
}
const PERSONAS: Persona[] = [
  { who: OWNER, label: 'the Owner (ACV-0001)', keys: [CHART_VIEW, VIEW, EXPORT] },
  { who: DIRECTOR, label: 'the Director (ACV-0003)', keys: [CHART_VIEW, VIEW, EXPORT, CLOSE_APPROVE] },
  { who: FINANCE, label: 'Finance (ACV-0010)', keys: [CHART_VIEW, CHART_EDIT, VIEW] },
  { who: CTO, label: 'the CTO (ACV-0004)', keys: [] },
  { who: SALES, label: 'Sales (ACV-0009)', keys: [] },
  { who: DEV, label: 'a developer (ACV-0006)', keys: [] },
];
const holds = (who: string, key: string) => PERSONAS.find((p) => p.who === who)!.keys.includes(key);
const missingFor = (who: string, needs: readonly string[]) => needs.filter((k) => !holds(who, k)).join(',');

/** One route as a caller meets it. `template` is how the guard names it in the audit row. */
interface Route {
  name: string;
  method: 'get' | 'post' | 'patch';
  url: string;
  template: string;
  needs: readonly string[];
  body?: Record<string, unknown>;
}

let t: TestApp;
let prisma: PrismaClient;
let recorder: ActivityRecorder;
let dispatcher: OutboxDispatcher;
let books: GoldenBooks;

// ------------------------------------------------------------------------------------------------------------------ the routes

const glQuery = () => `${QS}&accountId=${books.ids['1100']}`;
const statementRead = (type: string): Route => ({ name: `GET statements/${type}`, method: 'get', url: `${API}/statements/${type}?${QS}`, template: 'GET /api/v1/statements/:type', needs: [VIEW] });
const reportRead = (type: string): Route => ({
  name: `GET reports/${type}`,
  method: 'get',
  url: `${API}/reports/${type}?${type === 'general-ledger' ? glQuery() : QS}`,
  template: 'GET /api/v1/reports/:type',
  needs: [VIEW],
});
const snapshotRead = (): Route => ({ name: 'GET statements/snapshots/2026-09', method: 'get', url: `${API}/statements/snapshots/2026-09`, template: 'GET /api/v1/statements/snapshots/:month', needs: [VIEW] });
const readRoutes = (): Route[] => [...STATEMENTS.map(statementRead), ...REPORTS.map(reportRead), snapshotRead()];
const markFinalRoute = (type: string): Route => ({
  name: `POST statements/${type}/mark-final`,
  method: 'post',
  url: `${API}/statements/${type}/mark-final`,
  template: 'POST /api/v1/statements/:type/mark-final',
  needs: [VIEW, CLOSE_APPROVE],
  body: { from: FROM, to: TO },
});
const statementExport = (type: string, format = 'csv'): Route => ({
  name: `GET statements/${type}/export (${format})`,
  method: 'get',
  url: `${API}/statements/${type}/export?${QS}&format=${format}`,
  template: 'GET /api/v1/statements/:type/export',
  needs: [VIEW, EXPORT],
});
const reportExport = (type: string, format = 'csv'): Route => ({
  name: `GET reports/${type}/export (${format})`,
  method: 'get',
  url: `${API}/reports/${type}/export?${type === 'general-ledger' ? glQuery() : QS}&format=${format}`,
  template: 'GET /api/v1/reports/:type/export',
  needs: [VIEW, EXPORT],
});
const exportRoutes = (): Route[] => [...STATEMENTS.map((type) => statementExport(type)), ...REPORTS.map((type) => reportExport(type))];
const chartList = (): Route => ({ name: 'GET accounts', method: 'get', url: `${API}/accounts`, template: 'GET /api/v1/accounts', needs: [CHART_VIEW] });
const chartCreate = (code: string, body: Record<string, unknown> = {}): Route => ({
  name: 'POST accounts',
  method: 'post',
  url: `${API}/accounts`,
  template: 'POST /api/v1/accounts',
  needs: [CHART_VIEW, CHART_EDIT],
  body: { code, name: `Access test account ${code}`, group: 'expense', statementRole: 'depreciation', ...body },
});
const chartChange = (id: string, body: Record<string, unknown> = {}): Route => ({
  name: 'PATCH accounts/:id',
  method: 'patch',
  url: `${API}/accounts/${id}`,
  template: 'PATCH /api/v1/accounts/:id',
  needs: [CHART_VIEW, CHART_EDIT],
  body: { statementRole: 'expense', reason: 'Access test: the role changes', ...body },
});

const send = (who: string | null, r: Route) => {
  const c = t.as(who);
  if (r.method === 'get') return c.get(r.url);
  return (r.method === 'post' ? c.post(r.url) : c.patch(r.url)).send(r.body ?? {});
};

// ------------------------------------------------------------------------------------------------------------------ what the database says

const denialCount = (who: string | null) => prisma.auditLog.count({ where: { action: 'access.denied', ...(who ? { actor: { empId: who } } : { actorId: null }) } });
const lastDenial = (who: string | null) =>
  prisma.auditLog.findFirstOrThrow({
    where: { action: 'access.denied', ...(who ? { actor: { empId: who } } : { actorId: null }) },
    orderBy: { occurredAt: 'desc' },
    select: { reason: true, outcome: true, targetType: true, targetId: true, details: true },
  });
const sensitiveViews = (who: string) => prisma.activityEvent.count({ where: { employee: { empId: who }, action: 'sensitive_view' } });
const exportedBy = (who: string) =>
  prisma.auditLog.findMany({ where: { action: 'statements.exported', actor: { empId: who } }, orderBy: { occurredAt: 'asc' }, select: { targetType: true, targetId: true, outcome: true, details: true } });
const forgetStepUp = (empId: string) => prisma.session.updateMany({ where: { employee: { empId } }, data: { stepUpAt: null } });
const csvLines = (text: string) => text.replace(BOM, '').split(NL);

/** The books and the audit trail as they are: a refused or hostile request must change none of it. */
const bookkeeping = async () => ({
  entries: await prisma.journalEntry.count(),
  accounts: await prisma.ledgerAccount.count(),
  audit: await prisma.auditLog.count(),
  finals: await prisma.statementFinal.count(),
  snapshots: await prisma.statementSnapshot.count(),
});

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await recorder.flush();
    await dispatcher.tick();
  }
}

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

/** The house error shape: exactly `{ statusCode, code, message }` plus the named extra fields; nothing internal in the words. */
function expectShape(body: unknown, statusCode: number, code: string, extra: string[] = []): void {
  expect(Object.keys(body as object).sort()).toEqual(['code', 'message', 'statusCode', ...extra].sort());
  expect(body).toMatchObject({ statusCode, code });
  const message = (body as { message: unknown }).message;
  expect(typeof message).toBe('string');
  expect((message as string).length).toBeGreaterThan(0);
  expect(JSON.stringify(body)).not.toMatch(/prisma|select |insert |pg_|stack|node_modules|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
}

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  await t.signInAll();
  recorder = t.app.get(ActivityRecorder);
  dispatcher = t.app.get(OutboxDispatcher);
  books = await loadGolden(t, { entries: MARK_FINAL_ENTRIES });
  await closeMonth(t, '2026-09');
  await closeMonth(t, '2026-10');
  await settle(); // the snapshot consumer stores both months
}, 300000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------------ 1. reads

describe('reads: GET /statements/:type (5), GET /reports/:type (6) and GET /statements/snapshots/:month', () => {
  it.each(PERSONAS)('$label', async (p) => {
    await recorder.flush();
    const auditBefore = await prisma.auditLog.count();
    const viewsBefore = await sensitiveViews(p.who);
    const allowed = holds(p.who, VIEW);
    for (const route of readRoutes()) {
      if (!allowed) {
        await expectRefused(p.who, route);
        continue;
      }
      const res = await send(p.who, route);
      expect([route.name, res.status, JSON.stringify(res.body).slice(0, 300)]).toEqual([route.name, 200, expect.any(String)]);
      // highly confidential figures: no browser or proxy may keep a copy of any statement, report or saved-version answer
      expect([route.name, res.headers['cache-control']]).toEqual([route.name, 'private, no-store']);
      if (route.template.endsWith(':month')) {
        // the saved versions of September: one, current, verified, made by the Director's close
        expect(res.body).toMatchObject({ month: '2026-09', versions: [{ version: 1, byEmpId: DIRECTOR, source: 'close', current: true, supersededAt: null, verified: true }] });
      } else {
        // PKR is the default on every route: no currency in the request gives PKR and the rate 1.000000
        expect([route.name, res.body]).toEqual([route.name, expect.objectContaining({ currency: 'PKR', rate: '1.000000', rateDate: null, from: FROM, to: TO, status: 'draft' })]);
        const view = res.body as FinancialStatementView;
        if (route.template.includes('/reports/')) {
          expect([route.name, view.sections, view.table?.columns.length]).toEqual([route.name, [], expect.any(Number)]); // a report is a table
          expect(view.table!.columns.length).toBeGreaterThan(0);
        } else {
          expect([route.name, view.table, view.sections.length > 0]).toEqual([route.name, undefined, true]); // a statement has sections
        }
      }
    }
    await recorder.flush();
    if (allowed) {
      // a read writes no audit row, and every read is one sensitive-view record
      expect(await prisma.auditLog.count()).toBe(auditBefore);
      expect(await sensitiveViews(p.who)).toBe(viewsBefore + readRoutes().length);
    } else {
      // what was refused was not seen
      expect(await sensitiveViews(p.who)).toBe(viewsBefore);
    }
  }, LONG);

  it('every read is a sensitive view of the finance statement category: in words, finance linked, no amounts and no dates in the record', async () => {
    await recorder.flush();
    const views = await prisma.activityEvent.findMany({ where: { employee: { empId: DIRECTOR }, action: 'sensitive_view' }, orderBy: { occurredAt: 'asc' } });
    expect(views.length).toBe(readRoutes().length);
    for (const v of views) {
      expect(v).toMatchObject({ module: 'Statements', financeLinked: true, details: { category: 'finance_statement' } });
      expect(v.description).toMatch(/^Viewed the /);
      // the words, the target and the details (not the time stamps) hold no amount and no date of the range
      expect(JSON.stringify({ description: v.description, target: v.target, details: v.details })).not.toMatch(/\d+\.\d{2}|2026-(09|10)-/);
    }
    expect(views.map((v) => v.description).slice(-1)).toEqual(['Viewed the saved versions of a closed month']);
  });

  it('the answer for a refused read is the same as for a page that does not exist (the refused person cannot tell the two apart)', async () => {
    for (const who of [CTO, SALES, DEV]) {
      const refused = await t.as(who).get(`${API}/statements/balance-sheet?${QS}`);
      const missing = await t.as(who).get(`${API}/statements/no-such-thing?${QS}`);
      expect([who, refused.status, missing.status]).toEqual([who, 404, 404]);
      expect(refused.body).toEqual(missing.body);
      expect(refused.headers['content-type']).toBe(missing.headers['content-type']);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------ 2. versions

describe('a saved version of a closed month: ?version= opens it, an unknown one is 404 for everybody', () => {
  const SEPTEMBER = 'from=2026-09-01&to=2026-09-30';

  it('version 1 of September opens for each statement; version 9 does not exist (404 not_found)', async () => {
    for (const type of STATEMENTS) {
      const found = await t.as(DIRECTOR).get(`${API}/statements/${type}?${SEPTEMBER}&version=1`);
      expect([type, found.status, found.body.status, found.body.snapshotVersion, found.body.superseded]).toEqual([type, 200, 'snapshot', 1, false]);
      const none = await t.as(DIRECTOR).get(`${API}/statements/${type}?${SEPTEMBER}&version=9`);
      expect([type, none.status]).toEqual([type, 404]);
      expectShape(none.body, 404, 'not_found');
    }
  });

  it('a person who may not read is told 404 for a version that exists and for one that does not, in the very same words', async () => {
    for (const who of [CTO, SALES, DEV]) {
      const real = await t.as(who).get(`${API}/statements/balance-sheet?${SEPTEMBER}&version=1`);
      const unknown = await t.as(who).get(`${API}/statements/balance-sheet?${SEPTEMBER}&version=9`);
      expect([who, real.status, unknown.status]).toEqual([who, 404, 404]);
      expect(real.body).toEqual(NOT_FOUND);
      expect(unknown.body).toEqual(NOT_FOUND);
    }
  });

  it('the same for the saved-versions list: a month nobody knows is 404 for the Owner, the Director and Finance', async () => {
    for (const who of [OWNER, DIRECTOR, FINANCE]) {
      const res = await t.as(who).get(`${API}/statements/snapshots/2031-01`);
      expect([who, res.status]).toEqual([who, 404]);
      expectShape(res.body, 404, 'not_found');
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------ 3. the chart and the role

describe('the chart of accounts and the statement role: GET, POST and PATCH /accounts', () => {
  let createdId = '';
  let createdCode = '';
  const ROLES = { '1100': 'cash', '1110': 'cash', '1200': 'receivable', '2500': 'loan', '3100': 'share_capital', '4100': 'revenue', '5100': 'expense' };

  it('GET /accounts: the Owner, the Director and Finance see every account with its statement role; the CTO, Sales and a developer get 404', async () => {
    for (const p of PERSONAS) {
      if (!holds(p.who, CHART_VIEW)) {
        await expectRefused(p.who, chartList());
        continue;
      }
      const res = await send(p.who, chartList());
      expect([p.who, res.status]).toEqual([p.who, 200]);
      const rows = res.body as Array<{ code: string; statementRole: string | null }>;
      expect(rows.length).toBeGreaterThanOrEqual(17);
      for (const row of rows) expect(Object.prototype.hasOwnProperty.call(row, 'statementRole'), `${p.who} ${row.code}`).toBe(true);
      const roles = Object.fromEntries(rows.map((r) => [r.code, r.statementRole]));
      expect([p.who, roles]).toEqual([p.who, expect.objectContaining(ROLES)]);
    }
  });

  it('POST /accounts with a role: only Finance creates (201, the role is stored); the Owner and the Director hold the view key but not the create key, so they get 404 like the rest', async () => {
    let n = 0;
    for (const p of PERSONAS) {
      const code = `570${n++}`;
      if (!holds(p.who, CHART_EDIT)) {
        const before = await prisma.ledgerAccount.count();
        await expectRefused(p.who, chartCreate(code));
        expect(await prisma.ledgerAccount.count()).toBe(before);
        expect(await prisma.ledgerAccount.findUnique({ where: { code } })).toBeNull();
        continue;
      }
      const res = await send(p.who, chartCreate(code));
      expect([p.who, res.status, res.body.statementRole]).toEqual([p.who, 201, 'depreciation']);
      expect(await prisma.ledgerAccount.findUnique({ where: { code }, select: { statementRole: true, group: true } })).toEqual({ statementRole: 'depreciation', group: 'expense' });
      createdId = res.body.id as string;
      createdCode = code;
    }
    expect(createdId).not.toBe('');
  });

  it('PATCH /accounts/:id changes the role: only Finance, with a reason (400 without one); the others get 404 and the role stays', async () => {
    for (const p of PERSONAS) {
      if (!holds(p.who, CHART_EDIT)) {
        const roleBefore = (await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: createdId } })).statementRole;
        await expectRefused(p.who, chartChange(createdId, { statementRole: roleBefore === 'expense' ? 'depreciation' : 'expense' }));
        expect((await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: createdId } })).statementRole).toBe(roleBefore);
        continue;
      }
      const noReason = await t.as(p.who).patch(`${API}/accounts/${createdId}`).send({ statementRole: 'expense' });
      expect([p.who, noReason.status, noReason.body.message]).toEqual([p.who, 400, 'Validation failed']);
      const res = await send(p.who, chartChange(createdId));
      expect([p.who, res.status, res.body.statementRole]).toEqual([p.who, 200, 'expense']);
      expect((await prisma.ledgerAccount.findUniqueOrThrow({ where: { id: createdId } })).statementRole).toBe('expense');
    }
  });

  it('a role change is audited with the actor Finance and never by the others (they were refused before anything was written)', async () => {
    const changed = await prisma.auditLog.findMany({ where: { action: 'finance.account.updated', targetId: createdCode }, select: { actor: { select: { empId: true } }, reason: true, details: true } });
    expect(changed.map((r) => r.actor?.empId)).toEqual([FINANCE]);
    expect(changed[0].reason).toBe('Access test: the role changes');
    expect(JSON.stringify(changed[0].details)).toContain('expense'); // the new role is in the row
    const created = await prisma.auditLog.findMany({ where: { action: 'finance.account.created', targetId: createdCode }, select: { actor: { select: { empId: true } }, details: true } });
    expect(created.map((r) => r.actor?.empId)).toEqual([FINANCE]);
    expect(created[0].details).toMatchObject({ statementRole: 'depreciation' });
    expect(await prisma.auditLog.count({ where: { action: { in: ['finance.account.created', 'finance.account.updated'] }, actor: { empId: { in: [OWNER, DIRECTOR, CTO, SALES, DEV] } } } })).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 4. mark final

describe('POST /statements/:type/mark-final: the Director only', () => {
  it.each(PERSONAS)('$label', async (p) => {
    if (!holds(p.who, CLOSE_APPROVE)) {
      const before = await bookkeeping();
      for (const type of STATEMENTS) await expectRefused(p.who, markFinalRoute(type));
      const after = await bookkeeping();
      expect(after.finals).toBe(before.finals); // nothing was marked
      expect(after.audit - before.audit).toBe(STATEMENTS.length); // one denial per attempt and nothing else
      expect(await prisma.auditLog.count({ where: { action: 'statements.marked_final', actor: { empId: p.who } } })).toBe(0);
      return;
    }
    // the Director: closed months, all six checks pass, so the statement is marked final (no confirm-again)
    const res = await send(p.who, markFinalRoute('balance-sheet'));
    expect([res.status, JSON.stringify(res.body).slice(0, 200)]).toEqual([200, expect.any(String)]);
    expect(res.headers['cache-control']).toBe('private, no-store'); // the answer is the whole statement
    expect(res.body).toMatchObject({ type: 'balance-sheet', from: FROM, to: TO, status: 'final', finalBy: DIRECTOR, currency: 'PKR', rate: '1.000000' });
    expect(await prisma.statementFinal.count()).toBe(1);
    const rows = await prisma.auditLog.findMany({ where: { action: 'statements.marked_final' }, select: { actor: { select: { empId: true } }, targetId: true, details: true } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: { empId: DIRECTOR }, targetId: `balance-sheet:${FROM}..${TO}` });
    // a second mark of the same statement and range is refused in the house shape
    const again = await send(p.who, markFinalRoute('balance-sheet'));
    expect(again.status).toBe(409);
    expectShape(again.body, 409, 'already_final');
  }, LONG);

  it('after the Director marked it, the others are still refused (404) and still cannot mark another statement', async () => {
    const before = await prisma.statementFinal.count();
    for (const who of [OWNER, FINANCE]) await expectRefused(who, markFinalRoute('income'));
    expect(await prisma.statementFinal.count()).toBe(before);
  });

  it('the Owner and Finance read the final statement (view only): status final, marked by ACV-0003', async () => {
    for (const who of [OWNER, FINANCE]) {
      const res = await t.as(who).get(`${API}/statements/balance-sheet?${QS}`);
      expect([who, res.status, res.body.status, res.body.finalBy, res.body.integrity?.verified]).toEqual([who, 200, 'final', DIRECTOR, true]);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------ 5. exports

describe('GET /statements/:type/export and GET /reports/:type/export: the Owner and the Director, after confirming again', () => {
  it.each(PERSONAS)('$label', async (p) => {
    if (!holds(p.who, EXPORT)) {
      // Finance confirms again to prove that confirming is not the missing piece: the key is
      if (p.who === FINANCE) await t.stepUp(FINANCE);
      const before = await bookkeeping();
      for (const route of exportRoutes()) await expectRefused(p.who, route);
      await expectRefused(p.who, statementExport('balance-sheet', 'html'));
      expect(await exportedBy(p.who)).toEqual([]);
      expect((await bookkeeping()).audit - before.audit).toBe(exportRoutes().length + 1); // one denial per attempt, no export row
      return;
    }

    // 1. not confirmed again: 403 step_up_required on every export, nothing is written, nothing of the data comes back
    await forgetStepUp(p.who);
    for (const route of exportRoutes()) {
      const denied = await denialCount(p.who);
      const res = await send(p.who, route);
      expect([route.name, res.status]).toEqual([route.name, 403]);
      expectShape(res.body, 403, 'step_up_required');
      expect(res.headers['content-type']).toMatch(/application\/json/);
      expect(res.text).not.toMatch(/HIGHLY CONFIDENTIAL|Total assets|Service income/);
      expect((await denialCount(p.who)) - denied).toBe(1);
      expect(await lastDenial(p.who)).toMatchObject({ reason: 'step_up_required', details: { attempted: 'statements.export' } });
    }
    expect(await exportedBy(p.who)).toEqual([]);

    // 2. confirmed again: every statement and every report, as a CSV with the watermark first, in PKR
    await t.stepUp(p.who);
    for (const route of exportRoutes()) {
      const res = await send(p.who, route);
      expect([route.name, res.status, res.status === 200 ? '' : JSON.stringify(res.body)]).toEqual([route.name, 200, '']);
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toMatch(/^attachment; filename="[A-Za-z0-9.-]+-HIGHLY-CONFIDENTIAL\.csv"$/);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.text.startsWith(BOM)).toBe(true);
      const lines = csvLines(res.text);
      expect([route.name, lines[0]]).toEqual([route.name, expect.stringMatching(new RegExp(`^"HIGHLY CONFIDENTIAL, exported by ${p.who} on \\d{1,2} [A-Z][a-z]{2} \\d{4} \\d{2}:\\d{2} \\(Pakistan time\\)"$`))]);
      expect([route.name, lines[1]]).toEqual([route.name, expect.stringMatching(/,PKR$/)]); // PKR unless USD was asked for
    }
    // the printable page too
    const page = await send(p.who, statementExport('balance-sheet', 'html'));
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.text).toContain(`exported by ${p.who} on `);
    expect(page.text).not.toContain('<script');

    // 3. one audit row per export: who, the format, the rows and the currency; never the data
    const written = await exportedBy(p.who);
    expect(written).toHaveLength(exportRoutes().length + 1);
    expect(written.filter((w) => w.targetType === 'statement')).toHaveLength(STATEMENTS.length + 1);
    expect(written.filter((w) => w.targetType === 'report')).toHaveLength(REPORTS.length);
    for (const w of written) {
      expect(w.outcome).toBe('success');
      expect(w.details).toEqual({ format: expect.stringMatching(/^(csv|html)$/), rows: expect.any(Number), currency: 'PKR', status: expect.stringMatching(/^(draft|final)$/) });
    }
    expect(written.filter((w) => (w.details as { format: string }).format === 'html')).toHaveLength(1);
    expect(JSON.stringify(written)).not.toMatch(/Total assets|Service income|\d{5,}\.\d{2}/);
    // the Director marked the balance sheet final: the export of it says so; every other statement is a draft
    const balanceSheet = written.find((w) => w.targetId === `balance-sheet:${FROM}..${TO}`);
    expect((balanceSheet!.details as { status: string }).status).toBe('final');
    expect(written.find((w) => w.targetId === `income:${FROM}..${TO}`)!.details).toMatchObject({ status: 'draft' });
  }, LONG);

  it('every export is also one activity record with its row count (the large-export alert reads it)', async () => {
    await settle();
    for (const who of [OWNER, DIRECTOR]) {
      const events = await prisma.activityEvent.findMany({ where: { employee: { empId: who }, action: 'export', module: 'Statements' } });
      expect([who, events.length]).toEqual([who, exportRoutes().length + 1]);
      for (const e of events) expect(e.details).toMatchObject({ rows: expect.any(Number), format: expect.stringMatching(/^(csv|html)$/) });
    }
    for (const who of [FINANCE, CTO, SALES, DEV]) expect(await prisma.activityEvent.count({ where: { employee: { empId: who }, action: 'export' } })).toBe(0);
  });

  it('USD is only on request: with no rate saved it is 400 rate_missing, nothing is exported, and the PKR export of the same range still works', async () => {
    await t.stepUp(OWNER);
    const before = (await exportedBy(OWNER)).length;
    const usd = await t.as(OWNER).get(`${API}/statements/balance-sheet/export?${QS}&currency=USD`);
    expect(usd.status).toBe(400);
    expectShape(usd.body, 400, 'rate_missing');
    expect((await exportedBy(OWNER)).length).toBe(before);
    expect((await t.as(OWNER).get(`${API}/statements/balance-sheet/export?${QS}`)).status).toBe(200);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 6. nobody signed in

describe('nobody signed in: 401 on every route, written down with no actor', () => {
  it('reads, mark-final, exports and the three chart routes', async () => {
    const routes = [...readRoutes(), ...STATEMENTS.map(markFinalRoute), ...exportRoutes(), statementExport('balance-sheet', 'html'), chartList(), chartCreate('5799'), chartChange(books.ids['1100'])];
    expect(routes.length).toBe(12 + 5 + 11 + 1 + 3);
    const before = await bookkeeping();
    for (const route of routes) await expectUnauthenticated(route);
    const after = await bookkeeping();
    expect(after.audit - before.audit).toBe(routes.length);
    expect([after.entries, after.accounts, after.finals]).toEqual([before.entries, before.accounts, before.finals]);
  });

  it('a stale or invented session cookie is the same 401', async () => {
    for (const cookie of ['aceva_session=', 'aceva_session=not-a-real-token', `aceva_session=${'a'.repeat(64)}`]) {
      const res = await t.anonymous().get(`${API}/statements/balance-sheet?${QS}`).set('Cookie', cookie);
      expect([cookie, res.status, res.body]).toEqual([cookie, 401, UNAUTHENTICATED]);
    }
  });
});

describe('a request that changes data must come from the Aceva page with its own confirmation token', () => {
  it('mark-final and a role change without the token of the session are 403 csrf_invalid; from another website they are 403 origin_not_allowed; nothing changes', async () => {
    const director = await t.signIn(DIRECTOR);
    const finance = await t.signIn(FINANCE);
    const before = await bookkeeping();
    const attempts = [
      { who: director, url: markFinalRoute('equity').url, body: { from: FROM, to: TO } },
      { who: finance, url: chartChange(books.ids['1100']).url, body: { statementRole: 'cash', reason: 'Forged request test' }, patch: true },
    ];
    for (const a of attempts) {
      const withCookieOnly = (a.patch ? request(t.app.getHttpServer()).patch(a.url) : request(t.app.getHttpServer()).post(a.url)).set('Cookie', a.who.cookie).send(a.body);
      const noToken = await withCookieOnly;
      expect([a.url, noToken.status, noToken.body.code]).toEqual([a.url, 403, 'csrf_invalid']);
      const wrongToken = await (a.patch ? request(t.app.getHttpServer()).patch(a.url) : request(t.app.getHttpServer()).post(a.url)).set(a.who.headers()).set('X-CSRF-Token', 'x'.repeat(40)).send(a.body);
      expect([a.url, wrongToken.status, wrongToken.body.code]).toEqual([a.url, 403, 'csrf_invalid']);
      const otherSite = await (a.patch ? a.who.patch(a.url) : a.who.post(a.url)).set('Origin', 'https://evil.example').send(a.body);
      expect([a.url, otherSite.status, otherSite.body.code]).toEqual([a.url, 403, 'origin_not_allowed']);
      expect(Object.keys(otherSite.body).sort()).toEqual(['code', 'message', 'statusCode']);
    }
    const after = await bookkeeping();
    expect([after.finals, after.entries, after.accounts]).toEqual([before.finals, before.entries, before.accounts]);
    expect(after.audit - before.audit).toBe(attempts.length * 3); // each refusal is written down
    expect(await prisma.auditLog.count({ where: { action: 'access.denied', reason: 'csrf_invalid', actor: { empId: { in: [DIRECTOR, FINANCE] } } } })).toBeGreaterThanOrEqual(attempts.length * 2);
    expect(await prisma.auditLog.count({ where: { action: 'access.denied', reason: 'origin_not_allowed', actorId: null } })).toBeGreaterThanOrEqual(attempts.length); // the origin is checked before anybody is identified
  });
});

// ------------------------------------------------------------------------------------------------------------------ 7. the house shape

describe('every refusal has the house error shape { statusCode, code, message }', () => {
  it('the cases a screen meets: 400 (range, rate, account, statement), 403 (confirm again), 404, 409', async () => {
    const get = (url: string, who = DIRECTOR) => t.as(who).get(`${API}${url}`);
    const cases: Array<[string, number, string, string[]]> = [];
    const check = async (label: string, res: { status: number; body: unknown }, status: number, code: string, extra: string[] = []) => {
      expect([label, res.status]).toEqual([label, status]);
      expectShape(res.body, status, code, extra);
      cases.push([label, status, code, extra]);
    };
    await check('range reversed', await get(`/statements/balance-sheet?from=${TO}&to=${FROM}`), 400, 'invalid_range');
    await check('range too long', await get('/statements/income?from=2016-01-01&to=2026-12-31'), 400, 'invalid_range');
    await check('no USD rate', await get(`/statements/balance-sheet?${QS}&currency=USD`), 400, 'rate_missing');
    await check('no USD rate on a report', await get(`/reports/trial-balance?${QS}&currency=USD`), 400, 'rate_missing');
    await check('general ledger without an account', await get(`/reports/general-ledger?${QS}`), 400, 'account_required');
    await check('general ledger of an account nobody has', await get(`/reports/general-ledger?${QS}&accountId=00000000-0000-4000-8000-000000000001`), 400, 'unknown_account');
    await check('mark final of a report name', await t.as(DIRECTOR).post(`${API}/statements/trial-balance/mark-final`).send({ from: FROM, to: TO }), 400, 'not_a_statement');
    await check('mark final with a reversed range', await t.as(DIRECTOR).post(`${API}/statements/income/mark-final`).send({ from: TO, to: FROM }), 400, 'invalid_range');
    await check('mark final of a whole closed month', await t.as(DIRECTOR).post(`${API}/statements/income/mark-final`).send({ from: '2026-09-01', to: '2026-09-30' }), 409, 'already_snapshot');
    await check('mark final with an open month', await t.as(DIRECTOR).post(`${API}/statements/income/mark-final`).send({ from: '2026-11-01', to: '2026-12-31' }), 409, 'period_not_closed', ['months']);
    await check('mark final twice', await t.as(DIRECTOR).post(`${API}/statements/balance-sheet/mark-final`).send({ from: FROM, to: TO }), 409, 'already_final');
    await check('snapshot version that is not there', await get('/statements/income?from=2026-09-01&to=2026-09-30&version=7'), 404, 'not_found');
    await check('refused person', await get(`/statements/income?${QS}`, CTO), 404, 'not_found');
    await check('nobody signed in', await t.anonymous().get(`${API}/statements/income?${QS}`), 401, 'unauthenticated');
    await forgetStepUp(OWNER);
    await check('export before confirming again', await get(`/statements/income/export?${QS}`, OWNER), 403, 'step_up_required');
    await check('export range reversed (said before anybody confirms)', await get(`/statements/income/export?from=${TO}&to=${FROM}`, OWNER), 400, 'invalid_range');
    expect(cases.length).toBe(16);
  });

  it('a request that does not validate is a 400 "Validation failed" with the list of issues (this house shape has no code field)', async () => {
    const res = await t.as(DIRECTOR).get(`${API}/statements/income?from=nope&to=${TO}&currency=EUR&version=0`);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ statusCode: 400, message: 'Validation failed' });
    expect(res.body.issues.map((i: { path: string }) => i.path).sort()).toEqual(['currency', 'from', 'version']);
    for (const issue of res.body.issues) expect(Object.keys(issue).sort()).toEqual(['message', 'path']);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 8. hostile values

describe('a hostile value never reaches SQL as text: it is a plain 400, never a 500, and nothing changes', () => {
  const enc = encodeURIComponent;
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
    ['a NUL character', '2026-09-01\u0000'],
    ['full-width digits', '２０２６-０９-０１'],
    ['Arabic-Indic digits', '٢٠٢٦-٠٩-٠١'],
    ['a non-breaking hyphen', '2026‑09‑01'],
    ['a right-to-left override', '2026-09-01‮'],
    ['a zero-width space', '​2026-09-01'],
    ['an emoji', '2026-09-01\u{1F600}'],
    ['a new line', '2026-09-01\n'],
    ['a carriage return and a header', '2026-09-01\r\nSet-Cookie: a=b'],
    ['a leading space', ' 2026-09-01'],
    ['4,000 characters', 'x'.repeat(4000)],
  ];
  let before: Awaited<ReturnType<typeof bookkeeping>>;

  beforeAll(async () => {
    await recorder.flush();
    before = await bookkeeping();
  });

  /** The request must fail as a plain 400 and say nothing about the database. */
  async function expectPlain400(label: string, who: string, method: 'get' | 'post', url: string, body?: Record<string, unknown>): Promise<void> {
    const c = t.as(who);
    const res = method === 'get' ? await c.get(url) : await c.post(url).send(body ?? {});
    expect([label, res.status]).toEqual([label, 400]);
    expect(res.body.statusCode, label).toBe(400);
    expect(JSON.stringify(res.body), label).not.toMatch(/prisma|select |insert |pg_|syntax error|stack|node_modules|relation "/i);
  }

  it('from and to, on the statements, the reports and both exports', async () => {
    for (const [name, value] of HOSTILE) {
      for (const field of ['from', 'to']) {
        const q = field === 'from' ? `from=${enc(value)}&to=${TO}` : `from=${FROM}&to=${enc(value)}`;
        for (const path of ['statements/balance-sheet', 'reports/trial-balance', 'statements/income/export', 'reports/ar-aging/export']) await expectPlain400(`${path} ${field} ${name}`, DIRECTOR, 'get', `${API}/${path}?${q}`);
      }
    }
  }, LONG);

  it('from and to in the body of mark-final', async () => {
    for (const [name, value] of HOSTILE) {
      await expectPlain400(`mark-final from ${name}`, DIRECTOR, 'post', `${API}/statements/income/mark-final`, { from: value, to: TO });
      await expectPlain400(`mark-final to ${name}`, DIRECTOR, 'post', `${API}/statements/income/mark-final`, { from: FROM, to: value });
    }
    for (const body of [{ from: ['2026-09-01'], to: TO }, { from: { $gt: '' }, to: TO }, { from: 20260901, to: TO }, { from: null, to: TO }, 'text']) {
      await expectPlain400(`mark-final body ${JSON.stringify(body)}`, DIRECTOR, 'post', `${API}/statements/income/mark-final`, body as Record<string, unknown>);
    }
  }, LONG);

  it('the type in the path, on the statements, the reports, both exports and mark-final', async () => {
    for (const [name, value] of [...HOSTILE, ['a path trick', '../reports/trial-balance'] as const, ['a look-alike with a non-breaking hyphen', 'balance‑sheet'] as const, ['capitals', 'BALANCE-SHEET'] as const, ['a trailing slash', 'balance-sheet/'] as const]) {
      for (const path of [`statements/${enc(value)}?${QS}`, `reports/${enc(value)}?${QS}`, `statements/${enc(value)}/export?${QS}`, `reports/${enc(value)}/export?${QS}`]) {
        await expectPlain400(`${path.slice(0, 60)} (${name})`, DIRECTOR, 'get', `${API}/${path}`);
      }
      await expectPlain400(`mark-final type ${name}`, DIRECTOR, 'post', `${API}/statements/${enc(value)}/mark-final`, { from: FROM, to: TO });
    }
  }, LONG);

  it('version, accountId, by, currency, compare, format and the month of the saved-versions list', async () => {
    for (const [name, value] of HOSTILE) {
      await expectPlain400(`version ${name}`, DIRECTOR, 'get', `${API}/statements/balance-sheet?from=2026-09-01&to=2026-09-30&version=${enc(value)}`);
      await expectPlain400(`accountId ${name}`, DIRECTOR, 'get', `${API}/reports/general-ledger?${QS}&accountId=${enc(value)}`);
      await expectPlain400(`by ${name}`, DIRECTOR, 'get', `${API}/reports/profit-by-project?${QS}&by=${enc(value)}`);
      await expectPlain400(`currency ${name}`, DIRECTOR, 'get', `${API}/statements/income?${QS}&currency=${enc(value)}`);
      await expectPlain400(`compare ${name}`, DIRECTOR, 'get', `${API}/statements/income?${QS}&compare=${enc(value)}`);
      await expectPlain400(`format ${name}`, DIRECTOR, 'get', `${API}/statements/income/export?${QS}&format=${enc(value)}`);
      await expectPlain400(`month ${name}`, DIRECTOR, 'get', `${API}/statements/snapshots/${enc(value)}`);
    }
    for (const [name, value] of [['a hex number', '0x10'], ['an exponent', '1e3'], ['a sign', '+1'], ['a decimal', '1.0'], ['five digits', '10000'], ['zero', '0'], ['a leading zero', '01']] as const) {
      await expectPlain400(`version ${name}`, DIRECTOR, 'get', `${API}/statements/balance-sheet?from=2026-09-01&to=2026-09-30&version=${enc(value)}`);
    }
  }, LONG);

  it('the chart: a hostile role, code, id or reason is a plain 400; a hostile NAME is only text (stored as it is, tables untouched)', async () => {
    const bad = (body: Record<string, unknown>) => expectPlain400(`POST accounts ${JSON.stringify(body).slice(0, 70)}`, FINANCE, 'post', `${API}/accounts`, { code: '5801', name: 'x', group: 'expense', ...body });
    await bad({ statementRole: "cash'; DROP TABLE ledger_accounts; --" });
    await bad({ statementRole: 'revenue ' });
    await bad({ statementRole: ['revenue'] });
    await bad({ code: "5801'; DROP TABLE ledger_accounts; --" });
    await bad({ code: '５８０１' });
    await bad({ group: "expense'; --" });
    await bad({ currency: "PKR'; --" });
    const patch = (id: string, body: Record<string, unknown>) => t.as(FINANCE).patch(`${API}/accounts/${id}`).send(body);
    for (const id of ["1' OR '1'='1", '../1100', '%00', 'x'.repeat(500)]) {
      const res = await patch(enc(id), { statementRole: 'expense', reason: 'Hostile id test' });
      expect([id.slice(0, 20), res.status]).toEqual([id.slice(0, 20), 400]);
    }
    const hostileReason = await patch(books.ids['1100'], { statementRole: 'cash', reason: 'x' });
    expect(hostileReason.status).toBe(400);

    const name = "Robert'); DROP TABLE ledger_accounts; --";
    const made = await t.as(FINANCE).post(`${API}/accounts`).send({ code: '5802', name, group: 'expense' });
    expect([made.status, made.body.name]).toEqual([201, name]); // a name is only text
    expect((await prisma.ledgerAccount.findUniqueOrThrow({ where: { code: '5802' } })).name).toBe(name);
    const list = await t.as(FINANCE).get(`${API}/accounts`);
    expect(list.status).toBe(200);
    expect((list.body as Array<{ name: string }>).map((a) => a.name)).toContain(name);
  }, LONG);

  it('nothing changed: no entry, no account but the two named above, no audit row, no final or snapshot; the books still add up', async () => {
    await recorder.flush();
    const after = await bookkeeping();
    expect(after.entries).toBe(before.entries);
    expect(after.finals).toBe(before.finals);
    expect(after.snapshots).toBe(before.snapshots);
    expect(after.accounts).toBe(before.accounts + 1); // only the account whose NAME was hostile
    expect(after.audit - before.audit).toBe(1); // that account's creation, nothing else
    const tables = (await prisma.$queryRaw<Array<{ n: string }>>`SELECT to_regclass('journal_entries')::text AS n UNION ALL SELECT to_regclass('ledger_accounts')::text`).map((r) => r.n);
    expect(tables).toEqual(['journal_entries', 'ledger_accounts']);
    const view = await t.as(DIRECTOR).get(`${API}/reports/trial-balance?${QS}`);
    expect(view.status).toBe(200);
    expect((view.body as FinancialStatementView).checks.every((c) => c.pass)).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 9. the idle rule (LAST: it moves the clock and ends sessions)

describe('the finance-screen idle rule: 10 minutes without activity ends the session on every one of these routes', () => {
  const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
  const tokenOf = (s: SignedIn) => s.cookie.split('=')[1];
  const minutes = (n: number) => n * 60_000;

  interface Probe {
    name: string;
    as: string;
    method: 'get' | 'post' | 'patch';
    url: string;
    body?: Record<string, unknown>;
  }
  const probes = (): Probe[] => [
    { name: 'GET /statements/:type', as: DIRECTOR, method: 'get', url: statementRead('balance-sheet').url },
    { name: 'GET /reports/:type', as: DIRECTOR, method: 'get', url: reportRead('trial-balance').url },
    { name: 'GET /statements/snapshots/:month', as: DIRECTOR, method: 'get', url: snapshotRead().url },
    { name: 'POST /statements/:type/mark-final', as: DIRECTOR, method: 'post', url: markFinalRoute('income').url, body: markFinalRoute('income').body },
    { name: 'GET /statements/:type/export', as: OWNER, method: 'get', url: statementExport('balance-sheet').url },
    { name: 'GET /reports/:type/export', as: OWNER, method: 'get', url: reportExport('trial-balance').url },
    { name: 'GET /accounts', as: FINANCE, method: 'get', url: chartList().url },
    { name: 'POST /accounts', as: FINANCE, method: 'post', url: chartCreate('5803').url, body: chartCreate('5803').body },
    { name: 'PATCH /accounts/:id', as: FINANCE, method: 'patch', url: chartChange(books.ids['1100']).url, body: chartChange(books.ids['1100']).body },
  ];
  const call = (s: SignedIn, p: Probe) => (p.method === 'get' ? s.get(p.url) : (p.method === 'post' ? s.post(p.url) : s.patch(p.url)).send(p.body ?? {}));

  it('a session used 2 minutes ago and a normal screen are fine after 11 minutes; every stale session is refused (401) and ended as idle_timeout', async () => {
    const stale: Array<{ probe: Probe; session: SignedIn }> = [];
    for (const probe of probes()) stale.push({ probe, session: await t.signIn(probe.as) });
    const control = await t.signIn(FINANCE); // used again at 9 minutes: it is never idle for 10
    const normal = await t.signIn(SALES); // a normal screen has the 30-minute limit

    t.clock.advance(minutes(9));
    expect((await control.get(statementRead('balance-sheet').url)).status).toBe(200); // 9 minutes idle: still fine, and it is used again now
    t.clock.advance(minutes(2)); // the stale sessions have been idle for 11 minutes, the control for 2

    for (const { probe, session } of stale) {
      const res = await call(session, probe);
      expect([probe.name, res.status, res.body]).toEqual([probe.name, 401, UNAUTHENTICATED]);
      const row = await prisma.session.findUniqueOrThrow({ where: { tokenHash: sha256(tokenOf(session)) } });
      expect([probe.name, row.revokedReason]).toEqual([probe.name, 'idle_timeout']);
      expect(row.revokedAt).not.toBeNull();
    }
    expect((await control.get(statementRead('balance-sheet').url)).status).toBe(200); // 2 minutes idle: fine
    expect((await control.get(`${API}/accounts`)).status).toBe(200);
    expect((await normal.get(`${API}/auth/me`)).status).toBe(200); // 11 minutes idle on a normal screen: fine
  }, LONG);
});
