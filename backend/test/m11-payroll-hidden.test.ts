import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InsightDrillView, JournalSource, SheetRowsPage } from '@aceva/contracts';
import { isPayrollChain } from '../src/analysis/rules/sheet-rows-rules';
import { JournalService } from '../src/finance/journal.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, approveEntry, pair, postEntry, postPayrollEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Review fix F2 (rule S1, payroll lines kept from people without `payroll.view`), through the real endpoints.
 *
 *   F2b  the rows of the sheet followed ONE level of reversal only: a reversal of a reversal of a payroll entry was shown. The filter now
 *        follows the whole chain (five entries deep; a longer chain is hidden, fail closed).
 *   F2a  the insights drill-down had no payroll filter at all. It now leaves out the same entries, from the list, the count and the total.
 *
 * No role today holds `sheet.view` or `insights.view` without `payroll.view`, so the test takes `payroll.view` away from the Finance duty
 * for a moment (the way `m11-rows` does) and puts it back. Two chains of reversals are built through the API:
 *   payroll chain  PAY (a salary entry, source payroll) <- R1 <- R2 <- R3        every entry of it is payroll related
 *   manual chain   M0 (a manual entry)                  <- X1 <- X2 <- X3 <- X4 <- X5   X1 to X4 are fine; X5 is the sixth entry of its chain
 * The expected answer for each entry is worked out by the pure rule (`isPayrollChain`) from the sources read in the database, so the test
 * checks the SQL, the Prisma filter and the rule against each other, and also states the expected answer outright.
 */
let t: TestApp;
let prisma: PrismaClient;
let journal: JournalService;

const W = 'from=2026-01-01&to=2030-12-31';
const names: { payroll: string[]; manual: string[] } = { payroll: [], manual: [] };
const cents = (amount: string): bigint => BigInt(amount.replace('.', ''));

async function reverseAndPost(id: string, reason: string): Promise<{ id: string; number: string }> {
  const r = await t.as(FINANCE).post(`${API}/journal-entries/${id}/reverse`).send({ reason });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const made = r.body as { id: string; number: string };
  await t.as(FINANCE).post(`${API}/journal-entries/${made.id}/submit`).expect(200);
  await approveEntry(t, made.id);
  return made;
}

/** The sources of an entry and then of every entry it reverses, nearest first (read from the database, not from the API). */
async function chainOf(number: string): Promise<JournalSource[]> {
  const sources: JournalSource[] = [];
  let current = await prisma.journalEntry.findUniqueOrThrow({ where: { number }, select: { source: true, reversalOfId: true } });
  for (;;) {
    sources.push(current.source);
    if (!current.reversalOfId) return sources;
    current = await prisma.journalEntry.findUniqueOrThrow({ where: { id: current.reversalOfId }, select: { source: true, reversalOfId: true } });
  }
}

async function withoutPayrollView<T>(fn: () => Promise<T>): Promise<T> {
  const duty = await prisma.duty.findUniqueOrThrow({ where: { key: 'finance' } });
  const permission = await prisma.permission.findUniqueOrThrow({ where: { key: 'payroll.view' } });
  await prisma.dutyPermission.delete({ where: { dutyId_permissionId: { dutyId: duty.id, permissionId: permission.id } } });
  try {
    return await fn();
  } finally {
    await prisma.dutyPermission.create({ data: { dutyId: duty.id, permissionId: permission.id } });
  }
}

const rows = async (who: string): Promise<SheetRowsPage> => {
  const r = await t.as(who).get(`${API}/ledger/rows?${W}&status=all&pageSize=2000`);
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
  return r.body as SheetRowsPage;
};
const drill = async (who: string, kind: string, key: string): Promise<InsightDrillView> => {
  const r = await t.as(who).get(`${API}/insights/drill?kind=${kind}&key=${key}`);
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
  return r.body as InsightDrillView;
};
const sumOf = (amounts: string[]): bigint => amounts.reduce((s, a) => s + (a.startsWith('-') ? -cents(a.slice(1)) : cents(a)), 0n);

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  await t.signInAll();
  journal = t.app.get(JournalService);

  // the payroll chain: a salary entry reversed, the reversal reversed, and that one reversed again
  names.payroll.push(await postPayrollEntry(t, '2026-09', '4000.00'));
  const pay = await prisma.journalEntry.findUniqueOrThrow({ where: { number: names.payroll[0] } });
  let last = { id: pay.id, number: pay.number };
  for (const step of ['R1', 'R2', 'R3']) {
    last = await reverseAndPost(last.id, `Payroll chain ${step}`);
    names.payroll.push(last.number);
  }

  // the manual chain, six entries long
  names.manual.push(await postEntry(t, { date: journal.today(), memo: 'Manual chain root', lines: pair('777.00', '5200', '1100') }));
  const root = await prisma.journalEntry.findUniqueOrThrow({ where: { number: names.manual[0] } });
  last = { id: root.id, number: root.number };
  for (const step of ['X1', 'X2', 'X3', 'X4', 'X5']) {
    last = await reverseAndPost(last.id, `Manual chain ${step}`);
    names.manual.push(last.number);
  }
}, 600000);

afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('the chains are what the test says they are', () => {
  it('payroll chain: four entries whose root is a payroll entry; manual chain: six entries whose root is a manual entry', async () => {
    expect(await Promise.all(names.payroll.map(chainOf))).toEqual([['payroll'], ['reversal', 'payroll'], ['reversal', 'reversal', 'payroll'], ['reversal', 'reversal', 'reversal', 'payroll']]);
    expect((await Promise.all(names.manual.map(async (n) => (await chainOf(n)).length)))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('the pure rule: every payroll entry is payroll related, and so is the sixth entry of any chain (fail closed)', async () => {
    for (const n of names.payroll) expect(isPayrollChain(await chainOf(n)), n).toBe(true);
    expect((await Promise.all(names.manual.map(async (n) => isPayrollChain(await chainOf(n)))))).toEqual([false, false, false, false, false, true]);
  });
});

describe('F2b: the rows of the sheet follow the whole chain of reversals', () => {
  it('with payroll.view (Finance, Director and Owner) every entry of both chains is shown', async () => {
    for (const who of [FINANCE, DIRECTOR, OWNER]) {
      const p = await rows(who);
      const shown = new Set(p.items.map((i) => i.entryNumber));
      for (const n of [...names.payroll, ...names.manual]) expect(shown.has(n), `${who} ${n}`).toBe(true);
    }
  });

  it('without payroll.view no entry of the payroll chain is shown, at any depth; the manual chain is shown up to its fifth entry', async () => {
    await withoutPayrollView(async () => {
      const p = await rows(FINANCE);
      const shown = new Set(p.items.map((i) => i.entryNumber));
      for (const n of names.payroll) expect(shown.has(n), `payroll chain ${n} must be hidden`).toBe(false);
      expect(names.manual.map((n) => shown.has(n))).toEqual([true, true, true, true, true, false]);
      // the answer is exactly what the pure rule says, for every entry
      for (const n of [...names.payroll, ...names.manual]) expect(shown.has(n), n).toBe(!isPayrollChain(await chainOf(n)));
      // the count and the totals come from the same filter as the lines
      expect(p.total).toBe(p.items.length);
      expect(cents(p.totals.debit)).toBe(p.items.reduce((s, i) => s + cents(i.baseDebit), 0n));
      expect(cents(p.totals.credit)).toBe(p.items.reduce((s, i) => s + cents(i.baseCredit), 0n));
      // a search cannot find a hidden entry either
      expect((await t.as(FINANCE).get(`${API}/ledger/rows?${W}&status=all&q=Payroll%20chain`).expect(200)).body.total).toBe(0);
      // the others still see everything
      expect(new Set((await rows(DIRECTOR)).items.map((i) => i.entryNumber)).has(names.payroll[3])).toBe(true);
    });
    // and the permission is back
    expect(new Set((await rows(FINANCE)).items.map((i) => i.entryNumber)).has(names.payroll[3])).toBe(true);
  });
});

describe('F2a: the insights drill-down leaves out the same entries, from the list, the count and the total', () => {
  const month = (): string => journal.today().slice(0, 7);

  it('with payroll.view the drill lists the salary line of September and every reversal of the chains this month', async () => {
    const september = await drill(FINANCE, 'expense-month', '2026-09');
    expect(september.items.map((i) => ('entryNumber' in i ? i.entryNumber : ''))).toContain(names.payroll[0]);
    const now = await drill(FINANCE, 'expense-month', month());
    const listed = new Set(now.items.map((i) => ('entryNumber' in i ? i.entryNumber : '')));
    for (const n of [...names.payroll.slice(1), ...names.manual]) expect(listed.has(n), n).toBe(true);
  });

  it('without payroll.view the salary entry and the whole payroll chain are gone from the lines, the count and the total', async () => {
    await withoutPayrollView(async () => {
      const september = await drill(FINANCE, 'expense-month', '2026-09');
      expect(september.items).toEqual([]);
      expect([september.count, september.total.pkr]).toEqual([0, '0.00']);

      for (const kind of ['expense-month', 'profit-month']) {
        const now = await drill(FINANCE, kind, month());
        expect(now.kind).toBe(kind);
        const items = now.items as Array<{ entryNumber: string; amount: string }>;
        const listed = new Set(items.map((i) => i.entryNumber));
        for (const n of names.payroll) expect(listed.has(n), `${kind}: payroll chain ${n} must be hidden`).toBe(false);
        expect(names.manual.map((n) => listed.has(n))).toEqual([true, true, true, true, true, false]);
        // the total is the total of what is listed, so it cannot reveal what is left out (the list is not cut)
        expect(now.truncated).toBe(false);
        expect(now.count).toBe(items.length);
        expect(cents(now.total.pkr)).toBe(sumOf(items.map((i) => i.amount)));
      }
    });
  });

  it('with the permission back, the full drill is back: the total again includes the payroll chain', async () => {
    const now = await drill(FINANCE, 'expense-month', month());
    const items = now.items as Array<{ entryNumber: string; amount: string }>;
    expect(items.map((i) => i.entryNumber)).toEqual(expect.arrayContaining([...names.payroll.slice(1), ...names.manual]));
    expect(cents(now.total.pkr)).toBe(sumOf(items.map((i) => i.amount)));
  });

  it('the Director and the Owner (who hold payroll.view) read the same full drill as Finance did', async () => {
    const finance = await drill(FINANCE, 'expense-month', month());
    for (const who of [DIRECTOR, OWNER]) {
      const other = await drill(who, 'expense-month', month());
      expect([other.count, other.total.pkr]).toEqual([finance.count, finance.total.pkr]);
    }
  });
});
