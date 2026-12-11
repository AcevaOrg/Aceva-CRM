import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sheetSavedViewSchema, type SheetSavedView } from '@aceva/contracts';
import { SHEET_VIEW_LIMIT, jsonbTextBytes } from '../src/analysis/rules/sheet-view-rules';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 11, task B3a: saved views of the spreadsheet, `/sheet/views`, through the real endpoints (design 3.1, 4.7, 5.2, D11).
 * A view is a screen preference: ids and settings, never money or names. The story:
 *
 *   1. the five built-in views, first in every list;
 *   2. saving: private by default, a clean name, a checked definition, the audit row (the name and the share switch, nothing else);
 *   3. names: unique per person without regard to capitals, the same name for another person is fine, a built-in name is taken;
 *   4. renaming, sharing, unsharing, replacing the definition; who sees what in the list;
 *   5. only the owner changes or deletes: 403 not_owner on a shared view, 404 on a private view of someone else (the same answer as
 *      for a view that does not exist), 409 built_in on a built-in view;
 *   6. delete; the limit of 50 per person (also when two saves arrive at the same moment); two saves of one name at the same moment;
 *   7. the Owner keeps personal views; the CTO, Sales and a developer get 404 on every route, audited.
 */
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const SALES = 'ACV-0009';
const BUILT_IN_NAMES = ['All lines in the books', "This month's expenses by project", 'Waiting for approval', 'USD lines', 'Revenue by client'];

let t: TestApp;
let prisma: PrismaClient;
let financeId = '';
let directorId = '';
let ownerId = '';

/** A valid definition (design 4.7): this month, expenses, sorted by project, the date column frozen, a sum under the debit column. */
const definition = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: 1,
  filters: { status: 'in_books', range: { preset: 'this_month' }, group: 'expense' },
  sort: [{ colId: 'project', sort: 'asc' }],
  columns: { date: { width: 120, pinned: 'left' }, description: { width: 300 } },
  totals: { baseDebit: 'sum', description: 'count' },
  ...extra,
});

const list = async (who = FINANCE): Promise<SheetSavedView[]> => {
  const r = await t.as(who).get(`${API}/sheet/views`);
  expect(r.status, `${who}: ${JSON.stringify(r.body)}`).toBe(200);
  return r.body as SheetSavedView[];
};
const mineOf = (views: SheetSavedView[]) => views.filter((v) => !v.builtIn && v.mine);
const save = (who: string, body: Record<string, unknown>) => t.as(who).post(`${API}/sheet/views`).send(body);
const saved = async (who: string, name: string, extra: Record<string, unknown> = {}): Promise<SheetSavedView> => {
  const r = await save(who, { name, definition: definition(), ...extra });
  expect(r.status, `${who} saves "${name}": ${JSON.stringify(r.body)}`).toBe(201);
  return r.body as SheetSavedView;
};
const auditOf = (action: string, extra: Record<string, unknown> = {}) =>
  prisma.auditLog.findMany({ where: { action, ...extra }, orderBy: { occurredAt: 'asc' }, select: { targetType: true, targetId: true, outcome: true, details: true, actor: { select: { empId: true } } } });
const rowsOf = (empId: string) => prisma.sheetView.findMany({ where: { ownerId: empId === FINANCE ? financeId : empId === DIRECTOR ? directorId : ownerId }, orderBy: { name: 'asc' } });
const clearViews = () => prisma.sheetView.deleteMany({});

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  await t.signInAll();
  financeId = (await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE } })).id;
  directorId = (await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } })).id;
  ownerId = (await prisma.employee.findUniqueOrThrow({ where: { empId: OWNER } })).id;
}, 300000);

afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------------ built-ins

describe('the built-in views', () => {
  it('five views are always there, first in the list, owned by nobody, in the shape the contract says', async () => {
    for (const who of [FINANCE, DIRECTOR, OWNER]) {
      const views = await list(who);
      expect(views).toHaveLength(5);
      expect(views.map((v) => v.name), who).toEqual(BUILT_IN_NAMES);
      for (const v of views) {
        expect(v, `${who} ${v.name}`).toMatchObject({ builtIn: true, mine: false, shared: false, ownerEmpId: null, updatedAt: null });
        expect(v.id).toMatch(/^builtin:[a-z0-9-]+$/);
        expect(sheetSavedViewSchema.safeParse(v).success, v.name).toBe(true);
      }
    }
  });

  it('they hold ids and settings only (relative ranges, no dates, no names, no amounts)', async () => {
    const views = await list();
    const usd = views.find((v) => v.name === 'USD lines')!;
    expect(usd.definition.filters).toMatchObject({ status: 'in_books', currency: 'USD', range: { preset: 'this_finance_year' } });
    const month = views.find((v) => v.name === "This month's expenses by project")!;
    expect(month.definition.filters).toMatchObject({ range: { preset: 'this_month' }, group: 'expense' });
    expect(views.find((v) => v.name === 'Waiting for approval')!.definition.filters.status).toBe('pending_approval');
    expect(JSON.stringify(views)).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it('the answer is never cached', async () => {
    expect((await t.as(FINANCE).get(`${API}/sheet/views`)).headers['cache-control']).toBe('private, no-store');
  });
});

// ------------------------------------------------------------------------------------------------------------------ saving

describe('saving a view', () => {
  it('201: private by default, mine, with the definition as sent (defaults filled in), and a row in the database', async () => {
    const v = await saved(FINANCE, 'November expenses');
    expect(v).toMatchObject({ name: 'November expenses', shared: false, builtIn: false, mine: true, ownerEmpId: FINANCE });
    expect(v.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(v.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(sheetSavedViewSchema.safeParse(v).success).toBe(true);
    expect(v.definition).toMatchObject({
      version: 1,
      filters: { status: 'in_books', range: { preset: 'this_month' }, group: 'expense' },
      sort: [{ colId: 'project', sort: 'asc' }],
      columns: { date: { width: 120, pinned: 'left' }, description: { width: 300 } },
      totals: { baseDebit: 'sum', description: 'count' },
    });
    const row = await prisma.sheetView.findUniqueOrThrow({ where: { id: v.id } });
    expect(row).toMatchObject({ ownerId: financeId, name: 'November expenses', shared: false, createdBy: financeId, updatedBy: financeId });
    expect(row.definition).toMatchObject({ version: 1, totals: { baseDebit: 'sum' } });
  });

  it('a view with nothing but a version is valid: the defaults are the books of the finance year to date', async () => {
    const v = await saved(FINANCE, 'Plain view', { definition: { version: 1 } });
    expect(v.definition).toMatchObject({ version: 1, filters: { status: 'in_books', range: { preset: 'this_finance_year' } }, sort: [], columns: {}, totals: {} });
  });

  it('the name is trimmed and its white space squeezed', async () => {
    const v = await saved(FINANCE, '  Weekly   review  ');
    expect(v.name).toBe('Weekly review');
  });

  it('the saving is one audit row: the name and the share switch, never the definition, never an id of a person', async () => {
    const v = await saved(FINANCE, 'Audited view', { shared: true });
    const rows = (await auditOf('finance.sheet.view_saved')).filter((r) => r.targetId === v.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: 'sheet_view', outcome: 'success', actor: { empId: FINANCE }, details: { name: 'Audited view', shared: true } });
    expect(Object.keys(rows[0].details as object).sort()).toEqual(['name', 'shared']);
    expect(JSON.stringify(rows[0].details)).not.toContain(financeId);
  });

  it('a shared view is shared at once; unshared is the default', async () => {
    const v = await saved(DIRECTOR, 'Director board', { shared: true });
    expect(v.shared).toBe(true);
    const seenByFinance = (await list(FINANCE)).find((x) => x.id === v.id)!;
    expect(seenByFinance).toMatchObject({ shared: true, mine: false, ownerEmpId: DIRECTOR, builtIn: false });
  });

  it('refuses a bad name: too short, too long, markup, control characters, nothing', async () => {
    for (const name of ['ab', 'x'.repeat(81), '<b>bold</b>', 'a\u0000bc', 'line\nbreak', '   ', '..hidden', 'back\\slash']) {
      const r = await save(FINANCE, { name, definition: definition() });
      expect([JSON.stringify(name), r.status]).toEqual([JSON.stringify(name), 400]);
    }
    expect((await save(FINANCE, { definition: definition() })).status).toBe(400);
  });

  it('refuses a bad definition: an unknown key, a column that does not exist, a sum on a text column, a fourth sort, a thin column, a bad range', async () => {
    const bad: Array<[string, Record<string, unknown>]> = [
      ['unknown key', definition({ colour: 'red' })],
      ['unknown filter key', definition({ filters: { status: 'in_books', range: { preset: 'this_month' }, secret: 1 } })],
      ['unknown column in sort', definition({ sort: [{ colId: 'nothing', sort: 'asc' }] })],
      ['sum on a text column', definition({ totals: { description: 'sum' } })],
      ['four sorts', definition({ sort: ['date', 'account', 'client', 'project'].map((colId) => ({ colId, sort: 'asc' })) })],
      ['column too thin', definition({ columns: { date: { width: 20 } } })],
      ['column too wide', definition({ columns: { date: { width: 801 } } })],
      ['same column sorted twice', definition({ sort: [{ colId: 'date', sort: 'asc' }, { colId: 'date', sort: 'desc' }] })],
      ['bad version', definition({ version: 2 })],
      ['bad status', definition({ filters: { status: 'maybe', range: { preset: 'this_month' } } })],
      ['bad preset', definition({ filters: { status: 'in_books', range: { preset: 'next_week' } } })],
      ['range reversed', definition({ filters: { status: 'in_books', range: { from: '2026-10-31', to: '2026-10-01' } } })],
      ['bad account id', definition({ filters: { status: 'in_books', range: { preset: 'this_month' }, account: ['x'] } })],
      ['control character in the search', definition({ filters: { status: 'in_books', range: { preset: 'this_month' }, q: 'a\u0001b' } })],
      ['grid filter nested too deep', definition({ filterModel: { a: { b: { c: { d: { e: 1 } } } } } })],
      ['grid filter with a prototype key', definition({ filterModel: JSON.parse('{"__proto__": {"x": 1}, "constructor": 1}') })],
    ];
    for (const [what, def] of bad) {
      const r = await save(FINANCE, { name: `Bad ${what}`.slice(0, 80), definition: def });
      expect([what, r.status]).toEqual([what, 400]);
    }
    for (const body of [{ name: 'No definition' }, { name: 'String definition', definition: 'x' }, { name: 'Array definition', definition: [] }, { name: 'Null definition', definition: null }]) {
      expect([JSON.stringify(body), (await save(FINANCE, body)).status]).toEqual([JSON.stringify(body), 400]);
    }
    expect((await rowsOf(FINANCE)).some((r) => r.name.startsWith('Bad '))).toBe(false); // none of them was stored
  });

  it('the grid filter of a view (AG Grid model) is kept as it came, within its limits', async () => {
    const model = { account: { filterType: 'text', type: 'contains', filter: 'office' }, debit: { filterType: 'number', type: 'greaterThan', filter: 100 } };
    const v = await saved(FINANCE, 'With grid filter', { definition: definition({ filterModel: model }) });
    expect(v.definition.filterModel).toEqual(model);
    expect((await list()).find((x) => x.id === v.id)!.definition.filterModel).toEqual(model);
  });

  it('a filter that holds ids, Emp-IDs, a search text and fixed days is kept', async () => {
    const id = '3f2b8c1e-5d4a-4e9b-8a7c-1d2e3f4a5b6c';
    const v = await saved(FINANCE, 'With ids', { definition: definition({ filters: { status: 'in_books', range: { from: '2026-10-01', to: '2026-10-31' }, project: [id], emp: ['ACV-0006'], q: 'chairs' } }) });
    expect(v.definition.filters).toMatchObject({ project: [id], emp: ['ACV-0006'], q: 'chairs', range: { from: '2026-10-01', to: '2026-10-31' } });
    expect(v.definition.filterModel).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------------------------------ names

describe('names', () => {
  it('two views of one person cannot share a name, whatever the capitals or the spaces: 409 view_name_taken', async () => {
    await saved(FINANCE, 'Quarter review');
    for (const name of ['Quarter review', 'QUARTER REVIEW', 'quarter  review', '  Quarter review ']) {
      const r = await save(FINANCE, { name, definition: definition() });
      expect([name, r.status, r.body.code]).toEqual([name, 409, 'view_name_taken']);
    }
    expect((await rowsOf(FINANCE)).filter((r) => r.name.toLowerCase() === 'quarter review')).toHaveLength(1);
  });

  it('another person may use the same name (the name belongs to its owner)', async () => {
    await saved(DIRECTOR, 'Quarter review');
    await saved(OWNER, 'Quarter review');
    expect(mineOf(await list(DIRECTOR)).filter((v) => v.name === 'Quarter review')).toHaveLength(1);
  });

  it('the name of a built-in view is taken too (two views of one name in the list would confuse)', async () => {
    for (const name of ['USD lines', 'usd lines', 'All lines in the books']) {
      const r = await save(FINANCE, { name, definition: definition() });
      expect([name, r.status, r.body.code]).toEqual([name, 409, 'view_name_taken']);
    }
  });

  it('two saves of one name at the same moment make one view and one refusal', async () => {
    const [a, b] = await Promise.all([save(FINANCE, { name: 'Twin name', definition: definition() }), save(FINANCE, { name: 'Twin name', definition: definition() })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.status === 409)!.body.code).toBe('view_name_taken');
    expect((await rowsOf(FINANCE)).filter((r) => r.name === 'Twin name')).toHaveLength(1);
  });
});

// ------------------------------------------------------------------------------------------------------------------ the list

describe('the list: built-ins first, then mine, then the views others shared', () => {
  it('in that order, each group by name; a private view of somebody else is not in it', async () => {
    await clearViews();
    const mineZ = await saved(FINANCE, 'Zebra view');
    const mineA = await saved(FINANCE, 'Alpha view');
    const theirsShared = await saved(DIRECTOR, 'Beta shared by director', { shared: true });
    const theirsPrivate = await saved(DIRECTOR, 'Private of director');
    const ownerShared = await saved(OWNER, 'Aardvark shared by owner', { shared: true });
    const views = await list(FINANCE);
    expect(views.map((v) => v.name)).toEqual([...BUILT_IN_NAMES, 'Alpha view', 'Zebra view', 'Aardvark shared by owner', 'Beta shared by director']);
    expect(views.slice(0, 5).every((v) => v.builtIn)).toBe(true);
    expect(views.slice(5, 7).every((v) => v.mine && !v.builtIn)).toBe(true);
    expect(views.slice(7).every((v) => !v.mine && v.shared && !v.builtIn)).toBe(true);
    expect(views.map((v) => v.id)).not.toContain(theirsPrivate.id);
    expect(views.map((v) => v.id)).toEqual(expect.arrayContaining([mineZ.id, mineA.id, theirsShared.id, ownerShared.id]));
    // the Director sees his own private one and the Owner's shared one, not Finance's private ones
    const director = await list(DIRECTOR);
    expect(director.map((v) => v.name)).toEqual([...BUILT_IN_NAMES, 'Beta shared by director', 'Private of director', 'Aardvark shared by owner']);
    for (const v of views) expect(sheetSavedViewSchema.safeParse(v).success, v.name).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------------------------ changing a view

describe('renaming, sharing, replacing the definition (the owner)', () => {
  it('rename: 200 with the new name; the old name is free again; one audit row with before and after', async () => {
    const v = await saved(FINANCE, 'Draft name');
    const before = new Date(v.updatedAt!).getTime();
    await new Promise((r) => setTimeout(r, 15));
    const r = await t.as(FINANCE).patch(`${API}/sheet/views/${v.id}`).send({ name: '  Final   name ' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ id: v.id, name: 'Final name', shared: false, mine: true });
    expect(new Date(r.body.updatedAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(r.body.definition).toEqual(v.definition); // untouched
    expect((await prisma.sheetView.findUniqueOrThrow({ where: { id: v.id } })).name).toBe('Final name');
    await saved(FINANCE, 'Draft name'); // the old name is free
    const rows = (await auditOf('finance.sheet.view_updated')).filter((a) => a.targetId === v.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: 'sheet_view', actor: { empId: FINANCE }, details: { before: { name: 'Draft name', shared: false }, after: { name: 'Final name', shared: false }, definitionChanged: false } });
  });

  it('rename to a name another of my views has: 409 view_name_taken; only the capitals of its own name: allowed', async () => {
    const one = await saved(FINANCE, 'Name one');
    await saved(FINANCE, 'Name two');
    const clash = await t.as(FINANCE).patch(`${API}/sheet/views/${one.id}`).send({ name: 'NAME TWO' });
    expect([clash.status, clash.body.code]).toEqual([409, 'view_name_taken']);
    const builtIn = await t.as(FINANCE).patch(`${API}/sheet/views/${one.id}`).send({ name: 'USD lines' });
    expect([builtIn.status, builtIn.body.code]).toEqual([409, 'view_name_taken']);
    const caps = await t.as(FINANCE).patch(`${API}/sheet/views/${one.id}`).send({ name: 'NAME ONE' });
    expect([caps.status, caps.body.name]).toEqual([200, 'NAME ONE']);
    expect((await prisma.sheetView.findUniqueOrThrow({ where: { id: one.id } })).name).toBe('NAME ONE');
    // a name another person uses is fine
    await saved(DIRECTOR, 'Taken by director only');
    expect((await t.as(FINANCE).patch(`${API}/sheet/views/${one.id}`).send({ name: 'Taken by director only' })).status).toBe(200);
  });

  it('share and unshare: the others see it in their list while it is shared, and no longer after', async () => {
    const v = await saved(FINANCE, 'Share me');
    expect((await list(DIRECTOR)).some((x) => x.id === v.id)).toBe(false);
    const on = await t.as(FINANCE).patch(`${API}/sheet/views/${v.id}`).send({ shared: true });
    expect(on.status).toBe(200);
    expect(on.body.shared).toBe(true);
    const seen = (await list(DIRECTOR)).find((x) => x.id === v.id)!;
    expect(seen).toMatchObject({ shared: true, mine: false, ownerEmpId: FINANCE, name: 'Share me' });
    expect((await list(OWNER)).some((x) => x.id === v.id)).toBe(true);
    const off = await t.as(FINANCE).patch(`${API}/sheet/views/${v.id}`).send({ shared: false });
    expect(off.body.shared).toBe(false);
    expect((await list(DIRECTOR)).some((x) => x.id === v.id)).toBe(false);
    const rows = (await auditOf('finance.sheet.view_updated')).filter((a) => a.targetId === v.id);
    expect(rows.map((r) => (r.details as { after: { shared: boolean } }).after.shared)).toEqual([true, false]);
  });

  it('replace the definition: stored and returned; a bad one is 400 and changes nothing; an empty change is 400', async () => {
    const v = await saved(FINANCE, 'Change my settings');
    const next = definition({ filters: { status: 'all', range: { preset: 'last_month' }, group: 'income' }, totals: { baseCredit: 'sum' }, columns: {}, sort: [] });
    const ok = await t.as(FINANCE).patch(`${API}/sheet/views/${v.id}`).send({ definition: next });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.definition).toMatchObject({ filters: { status: 'all', range: { preset: 'last_month' }, group: 'income' }, totals: { baseCredit: 'sum' }, sort: [], columns: {} });
    expect((await prisma.sheetView.findUniqueOrThrow({ where: { id: v.id } })).definition).toMatchObject({ filters: { status: 'all' } });
    expect((await auditOf('finance.sheet.view_updated')).filter((a) => a.targetId === v.id).pop()!.details).toMatchObject({ definitionChanged: true });
    for (const body of [{ definition: definition({ colour: 'red' }) }, { definition: { version: 3 } }, {}, { name: 'ab' }, { shared: 'yes' }]) {
      expect([JSON.stringify(body), (await t.as(FINANCE).patch(`${API}/sheet/views/${v.id}`).send(body)).status]).toEqual([JSON.stringify(body), 400]);
    }
    expect((await prisma.sheetView.findUniqueOrThrow({ where: { id: v.id } })).definition).toMatchObject({ filters: { status: 'all' } }); // unchanged by the refusals
  });
});

// ------------------------------------------------------------------------------------------------------------------ who may change what

describe('only the owner changes or deletes a view', () => {
  it('a SHARED view of somebody else is readable but 403 not_owner to change or delete; nothing changes', async () => {
    const v = await saved(FINANCE, 'Finance shared board', { shared: true });
    expect((await list(DIRECTOR)).some((x) => x.id === v.id)).toBe(true);
    for (const who of [DIRECTOR, OWNER]) {
      const patch = await t.as(who).patch(`${API}/sheet/views/${v.id}`).send({ name: 'Hijacked name' });
      expect([who, patch.status, patch.body.code]).toEqual([who, 403, 'not_owner']);
      const share = await t.as(who).patch(`${API}/sheet/views/${v.id}`).send({ shared: false });
      expect([who, share.status, share.body.code]).toEqual([who, 403, 'not_owner']);
      const del = await t.as(who).delete(`${API}/sheet/views/${v.id}`);
      expect([who, del.status, del.body.code]).toEqual([who, 403, 'not_owner']);
    }
    expect(await prisma.sheetView.findUniqueOrThrow({ where: { id: v.id } })).toMatchObject({ name: 'Finance shared board', shared: true, ownerId: financeId });
    expect((await auditOf('finance.sheet.view_updated')).filter((a) => a.targetId === v.id)).toHaveLength(0);
    expect((await auditOf('finance.sheet.view_deleted')).filter((a) => a.targetId === v.id)).toHaveLength(0);
  });

  it('a PRIVATE view of somebody else is 404, the very answer a view that does not exist gets; it is not in their list', async () => {
    const v = await saved(FINANCE, 'Finance private notes');
    const ghost = '00000000-0000-4000-8000-000000000000';
    for (const who of [DIRECTOR, OWNER]) {
      const patch = await t.as(who).patch(`${API}/sheet/views/${v.id}`).send({ name: 'Peeking around' });
      const ghostPatch = await t.as(who).patch(`${API}/sheet/views/${ghost}`).send({ name: 'Peeking around' });
      expect([who, patch.status, patch.body.code]).toEqual([who, 404, 'not_found']);
      expect(patch.body).toEqual(ghostPatch.body);
      const del = await t.as(who).delete(`${API}/sheet/views/${v.id}`);
      const ghostDel = await t.as(who).delete(`${API}/sheet/views/${ghost}`);
      expect([who, del.status]).toEqual([who, 404]);
      expect(del.body).toEqual(ghostDel.body);
      expect((await list(who)).some((x) => x.id === v.id)).toBe(false);
    }
    expect(await prisma.sheetView.findUniqueOrThrow({ where: { id: v.id } })).toMatchObject({ name: 'Finance private notes', shared: false });
  });

  it('a built-in view cannot be changed or deleted (409 built_in); an id that is not a built-in view is 404; a malformed id is 400', async () => {
    for (const who of [FINANCE, DIRECTOR, OWNER]) {
      const patch = await t.as(who).patch(`${API}/sheet/views/builtin:usd-lines`).send({ name: 'My USD lines' });
      expect([who, patch.status, patch.body.code]).toEqual([who, 409, 'built_in']);
      const del = await t.as(who).delete(`${API}/sheet/views/builtin:all-in-books`);
      expect([who, del.status, del.body.code]).toEqual([who, 409, 'built_in']);
    }
    expect((await t.as(FINANCE).patch(`${API}/sheet/views/builtin:no-such-view`).send({ name: 'Anything' })).status).toBe(404);
    expect((await t.as(FINANCE).delete(`${API}/sheet/views/builtin:no-such-view`)).status).toBe(404);
    for (const id of ['not-a-uuid', '123', 'builtin:', 'BUILTIN:usd']) {
      expect([id, (await t.as(FINANCE).patch(`${API}/sheet/views/${encodeURIComponent(id)}`).send({ name: 'Anything' })).status]).toEqual([id, 400]);
    }
    expect((await list(FINANCE)).filter((v) => v.builtIn)).toHaveLength(5);
  });

  it('the Owner keeps personal views too (a view is a preference, not a company setting): saves, renames, shares, deletes his own', async () => {
    const v = await saved(OWNER, 'Owner overview');
    expect(v).toMatchObject({ mine: true, ownerEmpId: OWNER, shared: false });
    expect((await list(DIRECTOR)).some((x) => x.id === v.id)).toBe(false);
    expect((await t.as(OWNER).patch(`${API}/sheet/views/${v.id}`).send({ shared: true })).status).toBe(200);
    expect((await list(FINANCE)).find((x) => x.id === v.id)).toMatchObject({ mine: false, ownerEmpId: OWNER });
    const finance = await t.as(FINANCE).patch(`${API}/sheet/views/${v.id}`).send({ name: 'Finance takes over' });
    expect([finance.status, finance.body.code]).toEqual([403, 'not_owner']);
    expect((await t.as(OWNER).delete(`${API}/sheet/views/${v.id}`)).status).toBe(204);
  });
});

// ------------------------------------------------------------------------------------------------------------------ delete

describe('deleting a view', () => {
  it('204 with no body; it is gone from the database and the list; one audit row with the name; a second delete is 404', async () => {
    const v = await saved(FINANCE, 'Delete me', { shared: true });
    expect((await list(DIRECTOR)).some((x) => x.id === v.id)).toBe(true);
    const r = await t.as(FINANCE).delete(`${API}/sheet/views/${v.id}`);
    expect(r.status).toBe(204);
    expect(r.text).toBe('');
    expect(await prisma.sheetView.findUnique({ where: { id: v.id } })).toBeNull();
    expect((await list(FINANCE)).some((x) => x.id === v.id)).toBe(false);
    expect((await list(DIRECTOR)).some((x) => x.id === v.id)).toBe(false);
    const rows = (await auditOf('finance.sheet.view_deleted')).filter((a) => a.targetId === v.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: 'sheet_view', actor: { empId: FINANCE }, details: { name: 'Delete me', shared: true } });
    expect((await t.as(FINANCE).delete(`${API}/sheet/views/${v.id}`)).status).toBe(404);
  });

  it('a deleted name is free again', async () => {
    const v = await saved(FINANCE, 'Reusable name');
    await t.as(FINANCE).delete(`${API}/sheet/views/${v.id}`).expect(204);
    await saved(FINANCE, 'Reusable name');
  });
});

// ------------------------------------------------------------------------------------------------------------------ the limit

describe(`at most ${SHEET_VIEW_LIMIT} views per person`, () => {
  it('the 51st is 409 view_limit; the others are unaffected; deleting one makes room', async () => {
    await clearViews();
    await prisma.sheetView.createMany({ data: Array.from({ length: SHEET_VIEW_LIMIT - 1 }, (_, i) => ({ ownerId: financeId, name: `Filler view ${String(i + 1).padStart(2, '0')}`, definition: { version: 1 } })) });
    const fiftieth = await saved(FINANCE, 'The fiftieth');
    expect(await prisma.sheetView.count({ where: { ownerId: financeId } })).toBe(SHEET_VIEW_LIMIT);
    const over = await save(FINANCE, { name: 'One too many', definition: definition() });
    expect([over.status, over.body.code]).toEqual([409, 'view_limit']);
    expect(over.body.message).toMatch(/50/);
    expect(await prisma.sheetView.count({ where: { ownerId: financeId } })).toBe(SHEET_VIEW_LIMIT);
    await saved(DIRECTOR, 'Director is not affected'); // the limit is per person
    await t.as(FINANCE).delete(`${API}/sheet/views/${fiftieth.id}`).expect(204);
    await saved(FINANCE, 'Room again');
    expect(await prisma.sheetView.count({ where: { ownerId: financeId } })).toBe(SHEET_VIEW_LIMIT);
  });

  it('two saves at the same moment when 49 exist: one is saved, one is refused; never 51', async () => {
    await clearViews();
    await prisma.sheetView.createMany({ data: Array.from({ length: SHEET_VIEW_LIMIT - 1 }, (_, i) => ({ ownerId: financeId, name: `Filler view ${String(i + 1).padStart(2, '0')}`, definition: { version: 1 } })) });
    const [a, b] = await Promise.all([save(FINANCE, { name: 'Racer one', definition: definition() }), save(FINANCE, { name: 'Racer two', definition: definition() })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.status === 409)!.body.code).toBe('view_limit');
    expect(await prisma.sheetView.count({ where: { ownerId: financeId } })).toBe(SHEET_VIEW_LIMIT);
    await clearViews();
  });
});

// ------------------------------------------------------------------------------------------------------------------ audit hygiene

describe('the audit trail of views', () => {
  it('one row per saving, change and deletion; none for reading; never the definition and never an internal id of a person', async () => {
    const rows = [...(await auditOf('finance.sheet.view_saved')), ...(await auditOf('finance.sheet.view_updated')), ...(await auditOf('finance.sheet.view_deleted'))];
    expect(rows.length).toBeGreaterThan(10);
    const text = JSON.stringify(rows.map((r) => r.details));
    for (const forbidden of [financeId, directorId, ownerId, '"definition"', '"filters"', 'baseDebit']) expect(text, forbidden).not.toContain(forbidden);
    expect(rows.every((r) => r.targetType === 'sheet_view' && r.outcome === 'success')).toBe(true);
    // reading a list writes nothing
    const before = await prisma.auditLog.count({ where: { action: { startsWith: 'finance.sheet.' } } });
    await list(FINANCE);
    await list(DIRECTOR);
    expect(await prisma.auditLog.count({ where: { action: { startsWith: 'finance.sheet.' } } })).toBe(before);
  });
});

// ------------------------------------------------------------------------------------------------------------------ who may use views

describe('who may use the views at all', () => {
  it('the CTO, Sales and a developer get 404 on every route, audited with what is missing; nothing is stored', async () => {
    await clearViews();
    const target = await saved(FINANCE, 'Hands off', { shared: true });
    for (const who of [CTO, SALES, DEV1]) {
      const responses = [
        await t.as(who).get(`${API}/sheet/views`),
        await t.as(who).post(`${API}/sheet/views`).send({ name: 'Sneaky view', definition: definition() }),
        await t.as(who).patch(`${API}/sheet/views/${target.id}`).send({ name: 'Sneaky rename' }),
        await t.as(who).delete(`${API}/sheet/views/${target.id}`),
      ];
      expect(responses.map((r) => [r.status, r.body.code]), who).toEqual([404, 404, 404, 404].map((s) => [s, 'not_found']));
      const denied = await prisma.auditLog.findMany({ where: { action: 'access.denied', actor: { empId: who }, targetId: { contains: '/sheet/views' } }, select: { reason: true, details: true } });
      expect(denied, who).toHaveLength(4);
      expect(denied.every((d) => d.reason === 'missing_permission' && String((d.details as { missing: string }).missing).includes('sheet.view'))).toBe(true);
    }
    expect(await prisma.sheetView.count()).toBe(1);
    expect(await prisma.sheetView.findUniqueOrThrow({ where: { id: target.id } })).toMatchObject({ name: 'Hands off', shared: true });
  });

  it('nobody signed in gets 401 on every route', async () => {
    const anon = t.as(null);
    expect((await anon.get(`${API}/sheet/views`)).status).toBe(401);
    expect((await anon.post(`${API}/sheet/views`).send({ name: 'Anonymous view', definition: definition() })).status).toBe(401);
    expect((await anon.patch(`${API}/sheet/views/builtin:usd-lines`).send({ name: 'Anything' })).status).toBe(401);
    expect((await anon.delete(`${API}/sheet/views/builtin:usd-lines`)).status).toBe(401);
  });
});

// ------------------------------------------------------------------------------------------------------------------ review fix F5

describe('review fix F5: the size check measures numbers the way the database prints them', () => {
  /** What the database says the stored definition is, in bytes of jsonb text: the very number its CHECK compares with 16,384. */
  const databaseBytes = async (id: string): Promise<number> => {
    const [row] = await prisma.$queryRaw<Array<{ n: number }>>`SELECT octet_length(definition::text)::int AS n FROM sheet_views WHERE id = ${id}::uuid`;
    return row.n;
  };

  it('sixty values of 1e300 (each one 301 characters in the database, 6 for the old check) are a 400, never a 500, and nothing is stored', async () => {
    await clearViews();
    const huge = { filter: Array.from({ length: 60 }, () => 1e300) };
    const r = await save(FINANCE, { name: 'Huge numbers', definition: definition({ filterModel: huge }) });
    expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(400);
    expect(JSON.stringify(r.body)).toMatch(/larger than/);
    const tiny = await save(FINANCE, { name: 'Tiny numbers', definition: definition({ filterModel: { filter: Array.from({ length: 60 }, () => 1e-300) } }) });
    expect(tiny.status).toBe(400);
    expect(await prisma.sheetView.count()).toBe(0);
    // the same through a rename or a replacement of an existing view
    const view = await saved(FINANCE, 'Replace me');
    const replace = await t.as(FINANCE).patch(`${API}/sheet/views/${view.id}`).send({ definition: definition({ filterModel: huge }) });
    expect(replace.status).toBe(400);
    expect((await prisma.sheetView.findUniqueOrThrow({ where: { id: view.id } })).definition).toEqual(view.definition);
  });

  it('a definition of numbers that is under the limit is saved, and the server measures it exactly as the database does', async () => {
    await clearViews();
    const numbers = [1e300, 1e300, 1e300, 1e300, 1e300, 1e300, 1e300, 1e300, 1e-7, 1.5e21, 1e21, 1e20, 0.1, -5, 0, 123456789.123, 5e-324, 1.7976931348623157e308];
    // 8 x 301 characters, the smallest and the largest double (326 and 309 digits) and a few short ones: about 3.2 KB, under both limits
    const r = await save(FINANCE, { name: 'Numbers of every kind', definition: definition({ filterModel: { filter: numbers } }) });
    expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(201);
    const stored = (await prisma.sheetView.findUniqueOrThrow({ where: { id: (r.body as SheetSavedView).id } })).definition;
    expect(await databaseBytes((r.body as SheetSavedView).id)).toBe(jsonbTextBytes(stored));
    expect(jsonbTextBytes(stored)).toBeGreaterThan(3000); // not 6 characters per number
  });

  it('for ordinary definitions the two measures agree too', async () => {
    await clearViews();
    const view = await saved(FINANCE, 'Plain view');
    expect(await databaseBytes(view.id)).toBe(jsonbTextBytes((await prisma.sheetView.findUniqueOrThrow({ where: { id: view.id } })).definition));
  });
});
