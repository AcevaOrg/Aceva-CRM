import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FinancialStatementView } from '@aceva/contracts';
import { dbDate } from '../src/common/pakistan-time';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { DEMO_APPROVER, DEMO_MAKER, DEMO_PURPOSE, DemoFinanceSeedError, buildDemoFinancePlan, demoFigures, seedDemoFinance } from '../prisma/seed-demo-finance';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, approveEntry, closeMonth } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * The demo books (prisma/seed-demo-finance.ts) against the real database and the real endpoints. The test database is the harness's
 * (`aceva_test`); the harness never loads the demo, so this file loads it itself, then reads it as the Director through the same
 * routes the screens use:
 *   - it stops with a clear message, writing nothing, when a month it must write into is closed;
 *   - 37 entries go through draft, waiting and posted (the Director, not the maker), with their history and audit rows, the audit
 *     rows have the right people and no future time, and the capital and loan entries are reported to the Owner;
 *   - exactly ONE entry waits for approval and it is in the Director's approvals;
 *   - all six statement checks pass for the finance year to date, the balance sheet balances, every month's revenue, expenses and
 *     profit are the figures quoted in the file header, and the USD view uses the saved rate;
 *   - unpaid invoices fill all four age groups, two are part paid, two bills are left to pay;
 *   - profit by project has two projects and its rows add up to the net profit;
 *   - the USD invoice is booked at its saved rate; no month is closed, and the checklist of July to October is complete;
 *   - a second run (and a run on another day) changes nothing;
 *   - the Director approves the waiting entry (confirm again first), the checks still pass, and October closes with its snapshot.
 * Every date is explicit (TODAY below), so nothing depends on the day the test runs.
 */
const TODAY = '2026-11-24';
const FIRST = '2026-07-01';
const YTD = `?from=${FIRST}&to=${TODAY}`;
const plan = buildDemoFinancePlan(TODAY);
const expected = plan.expected;

let t: TestApp;
let prisma: PrismaClient;
let financeId = '';
let directorId = '';

type Line = FinancialStatementView['sections'][number]['lines'][number];
type Row = NonNullable<FinancialStatementView['table']>['rows'][number];

const linesOf = (v: FinancialStatementView): Line[] => v.sections.flatMap((s) => s.lines);
const amountOf = (v: FinancialStatementView, label: string): string => {
  const found = linesOf(v).find((l) => l.label === label);
  if (!found) throw new Error(`No line "${label}" in ${v.type} (have ${linesOf(v).map((l) => l.label).join(' | ')})`);
  return found.amount;
};
const byCode = (v: FinancialStatementView, code: string): string | undefined => linesOf(v).find((l) => l.code === code)?.amount;
const bodyRows = (v: FinancialStatementView): Row[] => (v.table?.rows ?? []).filter((r) => !r.isTotal);
const totalRow = (v: FinancialStatementView): Row => v.table!.rows.find((r) => r.isTotal)!;

async function statement(type: string, query = YTD, who = DIRECTOR): Promise<FinancialStatementView> {
  const res = await t.as(who).get(`${API}/statements/${type}${query}`);
  expect(res.status, `${type} ${query}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body as FinancialStatementView;
}
async function report(type: string, query = YTD, who = DIRECTOR): Promise<FinancialStatementView> {
  const res = await t.as(who).get(`${API}/reports/${type}${query}`);
  expect(res.status, `${type} ${query}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body as FinancialStatementView;
}

const tables = ['journalEntry', 'journalLine', 'journalEntryEvent', 'auditLog', 'invoice', 'invoiceLine', 'bill', 'payment', 'paymentAllocation', 'party', 'financeProject', 'exchangeRate'] as const;
async function counts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const name of tables) out[name] = await (prisma[name] as unknown as { count: () => Promise<number> }).count();
  return out;
}

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  financeId = (await prisma.employee.findUniqueOrThrow({ where: { empId: DEMO_MAKER } })).id;
  directorId = (await prisma.employee.findUniqueOrThrow({ where: { empId: DEMO_APPROVER } })).id;
}, 180000);
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('before the demo is loaded', () => {
  it('the harness database has no demo entries and no entries at all (the test reset never loads the demo)', async () => {
    expect(await prisma.journalEntry.count()).toBe(0);
    expect(await prisma.journalEntry.count({ where: { purpose: DEMO_PURPOSE } })).toBe(0);
    expect(await prisma.invoice.count()).toBe(0);
  });

  it('stops with a clear message and writes nothing when a month it must write into is closed (June 2026 holds the opening balance)', async () => {
    const owner = await prisma.employee.findUniqueOrThrow({ where: { empId: OWNER } });
    await prisma.$transaction([
      prisma.financePeriod.create({ data: { month: '2026-06', status: 'closed' } }),
      prisma.financePeriodEvent.create({ data: { month: '2026-06', action: 'close_approved', actorId: owner.id } }),
    ]);
    const error = await seedDemoFinance(prisma, TODAY).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DemoFinanceSeedError);
    expect((error as Error).message).toMatch(/nothing was written/);
    expect((error as Error).message).toMatch(/2026-06 is closed or waiting for its close approval/);
    expect(await prisma.journalEntry.count()).toBe(0);
    expect(await prisma.party.count({ where: { name: 'Lakeview Logistics' } })).toBe(0);
    expect(await prisma.exchangeRate.count()).toBe(0);
    // reopen it the way the workflow does (the database wants the event in the same transaction)
    await prisma.$transaction([
      prisma.financePeriodEvent.create({ data: { month: '2026-06', action: 'reopened', actorId: owner.id, reason: 'Test: the demo can be loaded' } }),
      prisma.financePeriod.update({ where: { month: '2026-06' }, data: { status: 'open' } }),
    ]);
  });
});

describe('loading the demo', () => {
  it('writes 37 entries: 36 posted and 1 waiting, with 9 invoices, 3 bills and 7 payments', async () => {
    const result = await seedDemoFinance(prisma, TODAY);
    expect(result).toEqual({ entriesCreated: 37, entriesSkipped: 0, posted: 36, pending: 1, invoices: 9, bills: 3, payments: 7 });
  }, 120000);

  it('every demo entry has a demo-NNN reference and the purpose demo; Finance made it, the Director (never the maker) posted it', async () => {
    const entries = await prisma.journalEntry.findMany({ orderBy: { number: 'asc' } });
    expect(entries).toHaveLength(37);
    expect(entries.map((e) => e.sourceRef)).toEqual(plan.entries.map((e) => e.ref));
    expect(entries.every((e) => e.purpose === DEMO_PURPOSE && /^demo-\d{3}$/.test(e.sourceRef ?? ''))).toBe(true);
    expect(entries.filter((e) => e.source === 'manual')).toHaveLength(33);
    expect(entries.filter((e) => e.source === 'payroll').map((e) => e.sourceRef)).toEqual(['demo-008', 'demo-016', 'demo-023', 'demo-031']);
    expect(entries.every((e) => e.makerId === financeId)).toBe(true);
    const posted = entries.filter((e) => e.status === 'posted');
    expect(posted).toHaveLength(36);
    expect(posted.every((e) => e.approvedBy === directorId && e.approvedBy !== e.makerId && e.postedAt && e.requiredLevel === 2)).toBe(true);
    expect(entries.filter((e) => e.status !== 'posted').map((e) => [e.sourceRef, e.status, e.approvedBy])).toEqual([['demo-037', 'pending_approval', null]]);
    expect(entries.map((e) => e.number)).toEqual([...entries.map((e) => e.number)].sort());
    expect(entries.every((e) => /^JE-\d{4}-\d{4}$/.test(e.number))).toBe(true);
  });

  it('every entry balances in the database (debits = credits, in the entry currency and in PKR, equal to the stored total)', async () => {
    const bad = await prisma.$queryRaw<Array<{ number: string }>>`
      SELECT e.number FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      GROUP BY e.id, e.number, e.total_base
      HAVING sum(l.debit) <> sum(l.credit) OR sum(l.base_debit) <> sum(l.base_credit) OR sum(l.base_debit) <> e.total_base`;
    expect(bad).toEqual([]);
    expect(await prisma.journalLine.count()).toBe(plan.entries.reduce((n, e) => n + e.lines.length, 0));
  });

  it('no date and no time is in the future: entries are dated on or before today, the history rows carry their own day', async () => {
    const now = new Date();
    expect(await prisma.journalEntry.count({ where: { entryDate: { gt: dbDate(TODAY) } } })).toBe(0);
    expect(await prisma.journalEntry.count({ where: { OR: [{ createdAt: { gt: now } }, { submittedAt: { gt: now } }, { postedAt: { gt: now } }] } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { occurredAt: { gt: now } } })).toBe(0);
    const july = await prisma.journalEntry.findFirstOrThrow({ where: { sourceRef: 'demo-005' } });
    expect([july.entryDate.toISOString().slice(0, 10), july.createdAt.toISOString().slice(0, 10), july.postedAt!.toISOString().slice(0, 10)]).toEqual(['2026-07-10', '2026-07-10', '2026-07-10']);
  });

  it('the entry history of an invoice entry is created, submitted (Finance), approved, posted (Director), through the real read', async () => {
    const list = await t.as(DIRECTOR).get(`${API}/journal-entries?q=Lakeview&pageSize=100`).expect(200);
    const entry = (list.body.items as Array<{ id: string; sourceRef: string }>).find((e) => e.sourceRef === 'demo-005')!;
    const view = (await t.as(DIRECTOR).get(`${API}/journal-entries/${entry.id}`).expect(200)).body;
    expect(view.events.map((e: { action: string; byEmpId: string }) => [e.action, e.byEmpId])).toEqual([
      ['created', DEMO_MAKER],
      ['submitted', DEMO_MAKER],
      ['approved', DEMO_APPROVER],
      ['posted', DEMO_APPROVER],
    ]);
    expect(view).toMatchObject({ status: 'posted', makerEmpId: DEMO_MAKER, approvedByEmpId: DEMO_APPROVER, source: 'manual', projectCode: 'DEMO-WEB', total: '700000.00' });
    expect(view.lines.map((l: { accountCode: string; partyName: string | null }) => [l.accountCode, l.partyName])).toEqual([
      ['1200', 'Lakeview Logistics'],
      ['4100', 'Lakeview Logistics'],
    ]);
  });
});

describe('the audit log shows what the services write', () => {
  it('created, submitted and approved rows with the maker and the Director as the actors', async () => {
    const entries = await prisma.journalEntry.findMany({ select: { number: true, sourceRef: true, status: true } });
    const numbers = entries.map((e) => e.number);
    const rows = await prisma.auditLog.findMany({ where: { targetType: 'journal_entry', targetId: { in: numbers } } });
    const of = (action: string) => rows.filter((r) => r.action === action);
    expect(of('finance.entry.created')).toHaveLength(37);
    expect(of('finance.entry.submitted')).toHaveLength(37);
    expect(of('finance.entry.approved')).toHaveLength(36);
    expect(of('finance.entry.created').every((r) => r.actorId === financeId && r.outcome === 'success')).toBe(true);
    expect(of('finance.entry.submitted').every((r) => r.actorId === financeId)).toBe(true);
    expect(of('finance.entry.approved').every((r) => r.actorId === directorId)).toBe(true);
    // the waiting entry has no approved row
    const waiting = entries.find((e) => e.sourceRef === 'demo-037')!.number;
    expect(of('finance.entry.approved').some((r) => r.targetId === waiting)).toBe(false);
    expect(of('finance.entry.submitted').find((r) => r.targetId === waiting)?.details).toEqual({ requiredLevel: 2 });
    // no secret, no internal id in the details
    expect(JSON.stringify(rows.map((r) => r.details))).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it('the capital entry (3100) and the loan entry (2500) are reported to the Owner, and so is every entry above PKR 500,000', async () => {
    const entries = await prisma.journalEntry.findMany({ include: { lines: { include: { account: { select: { code: true } } } } } });
    const notified = await prisma.auditLog.findMany({ where: { action: 'finance.entry.owner_notified' } });
    const byNumber = new Map(notified.map((r) => [r.targetId, r]));
    const capital = entries.find((e) => e.sourceRef === 'demo-002')!;
    const loan = entries.find((e) => e.sourceRef === 'demo-003')!;
    expect(byNumber.get(capital.number)).toMatchObject({ actorId: financeId, targetType: 'journal_entry', outcome: 'success', details: { notice: 'capital_or_loan' } });
    expect(byNumber.get(loan.number)).toMatchObject({ actorId: financeId, details: { notice: 'capital_or_loan' } });
    expect(byNumber.get(entries.find((e) => e.sourceRef === 'demo-001')!.number)?.details).toEqual({ notice: 'large_amount' });
    // independent rule: capital or loan accounts, or a total strictly above 500,000.00
    const shouldBe = entries
      .filter((e) => e.lines.some((l) => l.account.code === '3100' || l.account.code === '2500') || Number(e.totalBase) > 500000)
      .map((e) => e.number)
      .sort();
    expect([...byNumber.keys()].sort()).toEqual(shouldBe);
    expect(byNumber.has(entries.find((e) => e.sourceRef === 'demo-037')!.number)).toBe(false);
  });

  it('every invoice, bill and payment has its audit row too', async () => {
    for (const [action, n] of [
      ['finance.invoice.created', 9],
      ['finance.bill.created', 3],
      ['finance.payment.received', 6],
      ['finance.payment.made', 1],
    ] as const) {
      expect(await prisma.auditLog.count({ where: { action } }), action).toBe(n);
    }
  });
});

describe('the entry waiting for approval', () => {
  it('exactly ONE entry waits, Finance made it, and it is in the Director\'s approvals (and in nobody else\'s)', async () => {
    expect(await prisma.journalEntry.count({ where: { status: 'pending_approval' } })).toBe(1);
    const mine = await t.as(DIRECTOR).get(`${API}/journal-entries?awaitingMe=true`).expect(200);
    expect(mine.body.total).toBe(1);
    expect(mine.body.items[0]).toMatchObject({
      sourceRef: 'demo-037',
      description: 'Annual software licence renewal',
      status: 'pending_approval',
      makerEmpId: DEMO_MAKER,
      requiredLevel: 2,
      canApprove: true,
      needsStepUp: true,
      totalBase: '240000.00',
    });
    expect((await t.as(FINANCE).get(`${API}/journal-entries?awaitingMe=true`).expect(200)).body.total).toBe(0);
    expect((await t.as(OWNER).get(`${API}/journal-entries?awaitingMe=true`).expect(200)).body.total).toBe(0);
    const waiting = await t.as(DIRECTOR).get(`${API}/journal-entries?status=pending_approval`).expect(200);
    expect(waiting.body.total).toBe(1);
  });
});

describe('the statements on the demo books (finance year to date, as the Director)', () => {
  it('all six checks pass and there is no warning: the five statements and the trial balance report', async () => {
    for (const type of ['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive']) {
      const v = await statement(type);
      expect(v.checks, type).toHaveLength(1);
      expect(v.checks.map((c) => [c.label, c.pass, c.left.amount === c.right.amount]), type).toEqual([[v.checks[0].label, true, true]]);
      expect(v.warnings, type).toEqual([]);
      expect(v.currency).toBe('PKR');
      expect(v.status).toBe('draft');
    }
    const trial = await report('trial-balance');
    expect(trial.checks.map((c) => c.pass)).toEqual([true]);
    expect(totalRow(trial).cells.debit).toBe(totalRow(trial).cells.credit);
    expect(totalRow(trial).cells.debit).toBe('10480000.00');
  });

  it('the balance sheet balances: assets 6,320,000 = liabilities 1,630,000 + equity 4,690,000, and equals the plan\'s expected total', async () => {
    const v = await statement('balance-sheet');
    const f = expected.figures.totals;
    expect(amountOf(v, 'Total assets')).toBe('6320000.00');
    expect(amountOf(v, 'Total liabilities')).toBe('1630000.00');
    expect(amountOf(v, 'Total equity')).toBe('4690000.00');
    expect(amountOf(v, 'Total liabilities and equity')).toBe('6320000.00');
    expect([amountOf(v, 'Total assets'), amountOf(v, 'Total liabilities'), amountOf(v, 'Total equity'), amountOf(v, 'Total liabilities and equity')]).toEqual([f.assets, f.liabilities, f.equity, f.liabilitiesAndEquity]);
    expect(amountOf(v, 'Total assets')).toBe(f.balanceSheetTotal);
    expect([byCode(v, '1100'), byCode(v, '1200'), byCode(v, '2100'), byCode(v, '2500'), byCode(v, '3100')]).toEqual(['3520000.00', '2800000.00', '130000.00', '1500000.00', '2000000.00']);
    expect(amountOf(v, 'Profit for the current year')).toBe('1690000.00');
  });

  it('the Owner (view only) reads the same balance sheet', async () => {
    expect(amountOf(await statement('balance-sheet', YTD, OWNER), 'Total assets')).toBe('6320000.00');
  });

  it('income statement: revenue 5,850,000, expenses 4,160,000, net profit 1,690,000', async () => {
    const v = await statement('income');
    expect([amountOf(v, 'Total revenue'), amountOf(v, 'Total operating expenses'), amountOf(v, 'Net profit for the period')]).toEqual(['5850000.00', '-4160000.00', '1690000.00']);
    expect([byCode(v, '5100'), byCode(v, '5200'), byCode(v, '5300')]).toEqual(['-3200000.00', '-545000.00', '-415000.00']);
  });

  it('cash flow: starts from the opening 1,000,000, ends at 3,520,000 (the bank), financing 3,500,000, operating -980,000', async () => {
    const v = await statement('cash-flow');
    expect([amountOf(v, 'Cash and bank at the start of the period'), amountOf(v, 'Cash and bank at the end of the period')]).toEqual(['1000000.00', '3520000.00']);
    expect([amountOf(v, 'Net cash from operating activities'), amountOf(v, 'Net cash from financing activities')]).toEqual(['-980000.00', '3500000.00']);
    const bank = (await t.as(DIRECTOR).get(`${API}/accounts`).expect(200)).body as Array<{ code: string; balance: string }>;
    expect(bank.find((a) => a.code === '1100')?.balance).toBe('3520000.00');
  });

  it('revenue, expenses and profit of every month are the figures in the file header', async () => {
    expect(expected.figures.months.map((m) => m.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
    for (const m of expected.figures.months) {
      const last = m.month === '2026-11' ? TODAY : `${m.month}-${{ '2026-07': '31', '2026-08': '31', '2026-09': '30', '2026-10': '31' }[m.month]}`;
      const v = await statement('income', `?from=${m.month}-01&to=${last}`);
      expect([m.month, amountOf(v, 'Total revenue'), amountOf(v, 'Total operating expenses'), amountOf(v, 'Net profit for the period')]).toEqual([m.month, m.revenue, `-${m.expenses}`, m.profit]);
    }
  });

  it('the USD view converts the exact PKR totals at the one saved rate (280.00, saved on 20 Sep 2026); it is never the default', async () => {
    const v = await statement('balance-sheet', `${YTD}&currency=USD`);
    expect([v.currency, v.rate, v.rateDate]).toEqual(['USD', '280.000000', '2026-09-20']);
    expect(amountOf(v, 'Total assets')).toBe('22571.43'); // 6,320,000.00 / 280
    expect(v.checks.every((c) => c.pass)).toBe(true);
    expect((await statement('balance-sheet')).currency).toBe('PKR');
  });
});

describe('invoices, bills and the reports', () => {
  it('unpaid invoices by age fill all four groups: 600,000 / 700,000 / 1,200,000 / 300,000, total 2,800,000 = the receivable', async () => {
    const v = await report('ar-aging');
    expect(v.table?.columns.map((c) => c.key)).toEqual(['client', 'invoices', 'd0_30', 'd31_60', 'd61_90', 'd90_plus', 'total']);
    const a = expected.aging;
    expect(totalRow(v).cells).toMatchObject({ invoices: 5, d0_30: a.buckets.d0_30, d31_60: a.buckets.d31_60, d61_90: a.buckets.d61_90, d90_plus: a.buckets.d90_plus, total: a.total });
    expect(totalRow(v).cells).toMatchObject({ d0_30: '600000.00', d31_60: '700000.00', d61_90: '1200000.00', d90_plus: '300000.00', total: '2800000.00' });
    expect([totalRow(v).cells.d0_30, totalRow(v).cells.d31_60, totalRow(v).cells.d61_90, totalRow(v).cells.d90_plus].every((x) => x !== '0.00')).toBe(true);
    const clients = Object.fromEntries(bodyRows(v).map((r) => [String(r.cells.client), [r.cells.invoices, r.cells.total]]));
    expect(clients).toEqual({ 'Lakeview Logistics': [2, '1100000.00'], 'Northgate Retail': [2, '1000000.00'], 'Harbor Analytics': [1, '700000.00'] });
    const accounts = (await t.as(DIRECTOR).get(`${API}/accounts`).expect(200)).body as Array<{ code: string; balance: string }>;
    expect(accounts.find((x) => x.code === '1200')?.balance).toBe(a.total);
  });

  it('two invoices are part paid, three are unpaid, four are paid; two bills are left to pay and one is paid', async () => {
    const invoices = (await t.as(DIRECTOR).get(`${API}/invoices?pageSize=100`).expect(200)).body.items as Array<{ status: string; total: string; paid: string; open: string; issueDate: string }>;
    expect(invoices).toHaveLength(9);
    const part = invoices.filter((i) => i.status === 'part_paid').map((i) => [i.issueDate, i.total, i.paid, i.open]);
    expect(part.sort()).toEqual([
      ['2026-07-20', '500000.00', '200000.00', '300000.00'],
      ['2026-09-15', '800000.00', '300000.00', '500000.00'],
    ]);
    expect(invoices.filter((i) => i.status === 'unpaid')).toHaveLength(3);
    expect(invoices.filter((i) => i.status === 'paid')).toHaveLength(4);
    const bills = (await t.as(DIRECTOR).get(`${API}/bills?pageSize=100`).expect(200)).body.items as Array<{ status: string; total: string; dueDate: string }>;
    expect(bills.filter((b) => b.status === 'unpaid').map((b) => [b.dueDate, b.total]).sort()).toEqual([
      ['2026-11-19', '85000.00'],
      ['2026-12-09', '45000.00'],
    ]);
    expect(bills.filter((b) => b.status === 'paid')).toHaveLength(1);
  });

  it('bills to pay: the 85,000 hosting bill is 5 days overdue, the 45,000 supplies bill is due in 15 days; 130,000 in all', async () => {
    const v = await report('ap-due');
    expect(bodyRows(v).map((r) => [r.cells.vendor, r.cells.when, r.cells.outstanding, r.tone ?? null])).toEqual([
      ['CloudNine Hosting', '5 days overdue', '85000.00', 'danger'],
      ['Indus Office Supplies', 'In 15 days', '45000.00', null],
    ]);
    expect(totalRow(v).cells.outstanding).toBe('130000.00');
    expect(expected.figures.totals.payables).toBe('130000.00');
  });

  it('profit by project: two projects (DEMO-WEB 3,370,000 and DEMO-APP 2,315,000) and "No project"; the rows add up to the net profit', async () => {
    const v = await report('profit-by-project');
    const net = amountOf(await statement('income'), 'Net profit for the period');
    const rows = Object.fromEntries(bodyRows(v).map((r) => [String(r.cells.project).split(' ')[0], r.cells.profit]));
    expect(rows).toMatchObject({ 'DEMO-WEB': '3370000.00', 'DEMO-APP': '2315000.00' });
    expect(bodyRows(v).filter((r) => r.id !== 'none')).toHaveLength(2);
    expect(bodyRows(v).find((r) => r.id === 'none')?.cells.profit).toBe('-3995000.00');
    const sum = bodyRows(v).reduce((s, r) => s + Math.round(Number(r.cells.profit) * 100), 0);
    expect((sum / 100).toFixed(2)).toBe(net);
    expect(totalRow(v).cells.profit).toBe(net);
    expect(net).toBe('1690000.00');
  });

  it('profit by client: the three clients and "No client"; the rows add up to the same net profit', async () => {
    const v = await report('profit-by-project', `${YTD}&by=client`);
    const rows = Object.fromEntries(bodyRows(v).map((r) => [String(r.cells.client), r.cells.profit]));
    expect(rows).toEqual({ 'Lakeview Logistics': '3450000.00', 'Northgate Retail': '1700000.00', 'Harbor Analytics': '700000.00', 'No client': '-4160000.00' });
    expect(totalRow(v).cells.profit).toBe('1690000.00');
  });

  it('the USD invoice is booked at the saved rate: USD 2,500.00 at 280.000000 = PKR 700,000.00, and the aging in USD shows USD 2,500.00 for that client', async () => {
    const invoices = (await t.as(DIRECTOR).get(`${API}/invoices?pageSize=100`).expect(200)).body.items as Array<Record<string, string>>;
    const usd = invoices.filter((i) => i.currency === 'USD');
    expect(usd).toHaveLength(1);
    expect(usd[0]).toMatchObject({ partyName: 'Harbor Analytics', issueDate: '2026-09-20', exchangeRate: '280.000000', total: '2500.00', totalBase: '700000.00', status: 'unpaid', entryStatus: 'posted' });
    expect(invoices.filter((i) => i.currency === 'PKR')).toHaveLength(8);
    const rates = (await t.as(DIRECTOR).get(`${API}/exchange-rates`).expect(200)).body as Array<{ date: string; currency: string; rate: string }>;
    expect(rates).toHaveLength(1);
    expect(rates[0]).toMatchObject({ date: '2026-09-20', currency: 'USD', rate: '280.000000' });
    expect(rates[0].rate).toBe(usd[0].exchangeRate);
    const entry = (await t.as(DIRECTOR).get(`${API}/journal-entries/${usd[0].entryId}`).expect(200)).body;
    expect(entry).toMatchObject({ currency: 'USD', exchangeRate: '280.000000', total: '2500.00', totalBase: '700000.00' });
    expect(entry.lines.map((l: { debit: string; credit: string; baseDebit: string; baseCredit: string }) => [l.debit, l.credit, l.baseDebit, l.baseCredit])).toEqual([
      ['2500.00', '0.00', '700000.00', '0.00'],
      ['0.00', '2500.00', '0.00', '700000.00'],
    ]);
    const aging = await report('ar-aging', `${YTD}&currency=USD`);
    expect(bodyRows(aging).find((r) => r.cells.client === 'Harbor Analytics')?.cells.total).toBe('2500.00');
  });
});

describe('no month is closed', () => {
  it('no finance period is closed or waiting to be closed, and July to October are ready to close (their checklist is complete)', async () => {
    expect(await prisma.financePeriod.count({ where: { status: { in: ['closed', 'closing'] } } })).toBe(0);
    const periods = (await t.as(DIRECTOR).get(`${API}/periods`).expect(200)).body as Array<{ month: string; status: string }>;
    expect(periods.map((p) => p.month)).toEqual(expect.arrayContaining(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11']));
    expect(periods.every((p) => p.status !== 'closed' && p.status !== 'closing')).toBe(true);
    for (const month of ['2026-07', '2026-08', '2026-09', '2026-10']) {
      const period = (await t.as(DIRECTOR).get(`${API}/periods/${month}`).expect(200)).body as { status: string; checklist: Array<{ key: string; done: boolean }> };
      expect(period.checklist.filter((c) => !c.done).map((c) => c.key), month).toEqual([]);
    }
    // the current month cannot be closed yet: the waiting entry, and no salary entry
    const current = (await t.as(DIRECTOR).get(`${API}/periods/2026-11`).expect(200)).body as { checklist: Array<{ key: string; done: boolean }> };
    expect(current.checklist.filter((c) => !c.done).map((c) => c.key)).toEqual(['entries_posted', 'payroll_posted']);
  });
});

describe('running the seed again', () => {
  it('a second run changes nothing: every count is the same, and nothing is added for the entries that exist', async () => {
    const before = await counts();
    const again = await seedDemoFinance(prisma, TODAY);
    expect(again).toEqual({ entriesCreated: 0, entriesSkipped: 37, posted: 0, pending: 0, invoices: 0, bills: 0, payments: 0 });
    expect(await counts()).toEqual(before);
    expect(before).toMatchObject({ journalEntry: 37, invoice: 9, bill: 3, payment: 7, paymentAllocation: 7, party: 5, financeProject: 2, exchangeRate: 1 });
  });

  it('a run on another day changes nothing either (the current month\'s entries already exist, so nothing moves)', async () => {
    const before = await counts();
    const later = await seedDemoFinance(prisma, '2026-12-20');
    expect(later.entriesCreated).toBe(0);
    expect(await counts()).toEqual(before);
    const dates = (await prisma.journalEntry.findMany({ where: { sourceRef: { in: ['demo-032', 'demo-037'] } }, orderBy: { sourceRef: 'asc' } })).map((e) => e.entryDate.toISOString().slice(0, 10));
    expect(dates).toEqual(['2026-11-03', '2026-11-20']);
  });
});

describe('what the hand-check does next', () => {
  it('the Director approves the waiting entry (confirm again first, it is above PKR 50,000); the books move by exactly its amount and every check still passes', async () => {
    const waiting = await prisma.journalEntry.findFirstOrThrow({ where: { status: 'pending_approval' } });
    // Finance made it and cannot approve it
    const own = await t.as(FINANCE).post(`${API}/journal-entries/${waiting.id}/approve`).send({});
    expect([403, 404]).toContain(own.status);
    expect(await prisma.journalEntry.count({ where: { status: 'pending_approval' } })).toBe(1);
    await approveEntry(t, waiting.id, DIRECTOR);
    expect(await prisma.journalEntry.count({ where: { status: 'pending_approval' } })).toBe(0);
    const after = demoFigures(plan.entries.map((e) => (e.ref === 'demo-037' ? { ...e, state: 'posted' as const } : e))).totals;
    const bs = await statement('balance-sheet');
    expect([amountOf(bs, 'Total assets'), byCode(bs, '1100')]).toEqual([after.assets, after.cash]);
    expect(after.cash).toBe('3280000.00');
    for (const type of ['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive']) expect((await statement(type)).checks.every((c) => c.pass), type).toBe(true);
    expect((await report('trial-balance')).checks.every((c) => c.pass)).toBe(true);
    expect((await t.as(DIRECTOR).get(`${API}/journal-entries?awaitingMe=true`).expect(200)).body.total).toBe(0);
  });

  it('October closes through the same routes the screens use (Finance asks, the Director approves) and its five statements are stored', async () => {
    await closeMonth(t, '2026-10');
    expect(await prisma.financePeriod.count({ where: { status: 'closed' } })).toBe(1);
    await t.app.get(OutboxDispatcher).tick();
    expect(await prisma.statementSnapshot.count({ where: { month: '2026-10' } })).toBe(5);
    const v = await statement('balance-sheet', '?from=2026-10-01&to=2026-10-31');
    expect(v.status).toBe('snapshot');
    expect(v.snapshotVersion).toBe(1);
    expect(v.checks.every((c) => c.pass)).toBe(true);
    // 31 Oct 2026: bank 3,120,000 + receivables 2,750,000 (invoices 5,250,000 less payments 2,500,000)
    expect(amountOf(v, 'Total assets')).toBe('5870000.00');
  });
});
