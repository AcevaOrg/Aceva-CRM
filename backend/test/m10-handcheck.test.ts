import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changePercent, type FinancialStatementView } from '@aceva/contracts';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { seedDemoFinance } from '../prisma/seed-demo-finance';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, approveEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * The hand check of Module 10 (docs/M10-ACCEPTANCE.md, "How to check Module 10 by hand") worked through the real endpoints, in the
 * order of its steps, as the people it names: Finance ACV-0010, the Director ACV-0003, the Owner ACV-0001 and the CTO ACV-0004. It loads
 * the demo books exactly as `npm run db:seed` does (as if looked at on 24 November 2026) and asserts every figure, name, refusal and
 * file line the document quotes. When the document changes a figure, this file must change with it.
 * The steps that only the website can show (buttons, badges, dialogs) are not here; their server side is.
 */
const TODAY = '2026-11-24';
const FIRST = '2026-07-01';
const YTD = `?from=${FIRST}&to=${TODAY}`;
const CTO = 'ACV-0004';
const DEV = 'ACV-0006';
const NOT_FOUND = { statusCode: 404, code: 'not_found', message: 'Not found' };
const BOM = '\uFEFF';
const NL = '\r\n';

let t: TestApp;
let prisma: PrismaClient;
let recorder: ActivityRecorder;
let dispatcher: OutboxDispatcher;
let bankId = '';
let exportsMade = 0;

type Line = FinancialStatementView['sections'][number]['lines'][number];
type Row = NonNullable<FinancialStatementView['table']>['rows'][number];
type Account = { id: string; code: string; name: string; group: string; statementRole: string | null; isBank: boolean; balance: string };

const linesOf = (v: FinancialStatementView): Line[] => v.sections.flatMap((s) => s.lines);
const amount = (v: FinancialStatementView, label: string): string | undefined => linesOf(v).find((l) => l.label === label)?.amount;
const byCode = (v: FinancialStatementView, code: string): string | undefined => linesOf(v).find((l) => l.code === code)?.amount;
const compareOf = (v: FinancialStatementView, label: string): string | undefined => linesOf(v).find((l) => l.label === label)?.compareAmount;
const bodyRows = (v: FinancialStatementView): Row[] => (v.table?.rows ?? []).filter((r) => !r.isTotal);
const totalRow = (v: FinancialStatementView): Row => v.table!.rows.find((r) => r.isTotal)!;
const csvRows = (text: string): string[] => text.replace(BOM, '').split(NL);

async function statement(type: string, query = YTD, who = FINANCE): Promise<FinancialStatementView> {
  const res = await t.as(who).get(`${API}/statements/${type}${query}`);
  expect(res.status, `${type} ${query}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body as FinancialStatementView;
}
async function report(type: string, query = YTD, who = FINANCE): Promise<FinancialStatementView> {
  const res = await t.as(who).get(`${API}/reports/${type}${query}`);
  expect(res.status, `${type} ${query}: ${JSON.stringify(res.body)}`).toBe(200);
  return res.body as FinancialStatementView;
}
const accounts = async (): Promise<Account[]> => (await t.as(FINANCE).get(`${API}/accounts`).expect(200)).body as Account[];
const idOf = async (code: string): Promise<string> => (await accounts()).find((a) => a.code === code)!.id;
const forgetStepUp = (empId: string) => prisma.session.updateMany({ where: { employee: { empId } }, data: { stepUpAt: null } });
const setRole = async (code: string, statementRole: string | null, reason: string) =>
  t.as(FINANCE).patch(`${API}/accounts/${await idOf(code)}`).send({ statementRole, reason });
/** Writes the activity buffer and delivers the outbox events it caused (snapshots, alert rules). */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await recorder.flush();
    await dispatcher.tick();
  }
}
/** "Run close" as Finance, "Approve close" as the Director after confirming again (and a first try without it is refused). */
async function closeAsPeople(month: string): Promise<void> {
  const period = (await t.as(FINANCE).get(`${API}/periods/${month}`).expect(200)).body as { status: string; checklist: Array<{ key: string; done: boolean }> };
  expect(period.checklist.filter((c) => !c.done).map((c) => c.key), `checklist of ${month}`).toEqual([]);
  expect((await t.as(FINANCE).post(`${API}/periods/${month}/close`)).status).toBe(200);
  const waiting = (await t.as(DIRECTOR).get(`${API}/periods/${month}`).expect(200)).body as { status: string; canApproveClose: boolean };
  expect.soft([waiting.status, waiting.canApproveClose], `${month} waiting for the Director`).toEqual(['closing', true]);
  // The screen asks the Director to confirm again before "Approve close" (the server enforces it for the reopen and the export, not here).
  await t.stepUp(DIRECTOR);
  expect((await t.as(DIRECTOR).post(`${API}/periods/${month}/approve-close`)).status).toBe(200);
  expect(((await t.as(DIRECTOR).get(`${API}/periods/${month}`).expect(200)).body as { status: string }).status).toBe('closed');
  await settle(); // "wait about 10 seconds": the consumer takes the snapshot
}
async function exportOk(who: string, path: string): Promise<{ text: string; disposition: string }> {
  const r = await t.as(who).get(`${API}${path}`);
  expect(r.status, `${path}: ${r.text?.slice(0, 200)}`).toBe(200);
  exportsMade++;
  return { text: r.text, disposition: r.headers['content-disposition'] };
}

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  recorder = t.app.get(ActivityRecorder);
  dispatcher = t.app.get(OutboxDispatcher);
}, 300000);
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('get ready: the demo books, the people and their sign-in', () => {
  it('db:seed loads 37 entries (36 posted, 1 waiting), 9 invoices, 3 bills and 7 payments; run again it adds nothing', async () => {
    const r = await seedDemoFinance(prisma, TODAY);
    expect(r).toEqual({ entriesCreated: 37, entriesSkipped: 0, posted: 36, pending: 1, invoices: 9, bills: 3, payments: 7 });
    const again = await seedDemoFinance(prisma, TODAY);
    expect(again).toEqual({ entriesCreated: 0, entriesSkipped: 37, posted: 0, pending: 0, invoices: 0, bills: 0, payments: 0 });
    bankId = await idOf('1100');
    expect(await prisma.financePeriod.count({ where: { status: { in: ['closed', 'closing'] } } }), 'nothing is closed').toBe(0);
  }, 180000);

  it('the people have the names the document gives, and the four finance people set up an authenticator code', async () => {
    const names = Object.fromEntries((await prisma.employee.findMany({ where: { empId: { in: [OWNER, DIRECTOR, CTO, FINANCE] } }, select: { empId: true, fullName: true } })).map((e) => [e.empId, e.fullName]));
    expect(names).toEqual({ 'ACV-0001': 'Hamza Qureshi', 'ACV-0003': 'Bilal Ahmed', 'ACV-0004': 'Omar Farooq', 'ACV-0010': 'Sana Malik' });
    for (const who of [OWNER, DIRECTOR, CTO, FINANCE]) expect(() => t.codeFor(who), `${who} uses a code`).not.toThrow();
    expect(() => t.codeFor(DEV), 'a developer does not').toThrow();
  });

  it('the development chart has 17 accounts and every one has a statement role (no "Role not set" at the start)', async () => {
    const chart = await accounts();
    expect(chart).toHaveLength(17);
    expect(chart.filter((a) => a.statementRole === null).map((a) => a.code)).toEqual([]);
    const role = Object.fromEntries(chart.map((a) => [a.code, a.statementRole]));
    expect(role).toMatchObject({ '1100': 'cash', '1110': 'cash', '1200': 'receivable', '1300': 'prepayment', '2100': 'payable', '2200': 'salary_payable', '2300': 'tax_payable', '2400': 'accrued', '2500': 'loan', '3100': 'share_capital', '3200': 'share_capital', '3300': 'retained_earnings', '4100': 'revenue', '4900': 'fx', '5100': 'expense', '5200': 'expense', '5300': 'expense' });
  });
});

describe('steps 1 to 4: look at the five statements and the six reports (Finance)', () => {
  it('step 1: balance sheet, finance year to date', async () => {
    const v = await statement('balance-sheet');
    expect([v.type, v.from, v.to, v.currency, v.status, v.warnings]).toEqual(['balance-sheet', FIRST, TODAY, 'PKR', 'draft', []]);
    expect.soft(byCode(v, '1100'), 'Bank: PKR current account').toBe('3520000.00');
    expect.soft(linesOf(v).find((l) => l.code === '1100')?.label).toBe('Bank: PKR current account (development)');
    expect.soft(byCode(v, '1200'), 'Accounts receivable').toBe('2800000.00');
    expect.soft(linesOf(v).find((l) => l.code === '1200')?.label).toBe('Accounts receivable');
    expect.soft(amount(v, 'Total assets')).toBe('6320000.00');
    expect.soft(byCode(v, '2100'), 'Accounts payable').toBe('130000.00');
    expect.soft(linesOf(v).find((l) => l.code === '2100')?.label).toBe('Accounts payable');
    expect.soft(byCode(v, '2500'), 'Loans').toBe('1500000.00');
    expect.soft(linesOf(v).find((l) => l.code === '2500')?.label).toBe('Loans');
    expect.soft(amount(v, 'Total liabilities')).toBe('1630000.00');
    expect.soft(byCode(v, '3100'), 'Share capital').toBe('2000000.00');
    expect.soft(linesOf(v).find((l) => l.code === '3100')?.label).toBe('Share capital');
    expect.soft(amount(v, 'Retained earnings (incl. prior-year profit)'), 'Retained earnings').toBe('1000000.00');
    expect.soft(amount(v, 'Profit for the current year')).toBe('1690000.00');
    expect.soft(amount(v, 'Total equity')).toBe('4690000.00');
    expect.soft(amount(v, 'Total liabilities and equity')).toBe('6320000.00');
    expect(v.checks).toEqual([
      { label: 'Assets must equal liabilities plus equity', left: { label: 'Total assets', amount: '6320000.00' }, right: { label: 'Liabilities + equity', amount: '6320000.00' }, pass: true },
    ]);
  });

  it('step 1: income statement, cash flow, changes in equity and comprehensive income, each with its own green check', async () => {
    const income = await statement('income');
    expect.soft(amount(income, 'Total revenue')).toBe('5850000.00');
    expect.soft(linesOf(income).find((l) => l.code === '4100')?.label, 'Service income').toBe('Service income');
    expect.soft(byCode(income, '4100')).toBe('5850000.00');
    expect.soft(amount(income, 'Total operating expenses')).toBe('-4160000.00');
    expect.soft([byCode(income, '5100'), byCode(income, '5200'), byCode(income, '5300')], 'salaries, office, software').toEqual(['-3200000.00', '-545000.00', '-415000.00']);
    expect.soft(amount(income, 'Net profit for the period')).toBe('1690000.00');
    expect.soft(income.checks.map((c) => [c.label, c.pass])).toEqual([['Profit must equal the current-year profit in equity', true]]);

    const cash = await statement('cash-flow');
    expect.soft(amount(cash, 'Cash and bank at the start of the period')).toBe('1000000.00');
    expect.soft(amount(cash, 'Cash and bank at the end of the period')).toBe('3520000.00');
    expect.soft(amount(cash, 'Net increase in cash')).toBe('2520000.00');
    expect.soft(cash.checks.map((c) => [c.label, c.pass])).toEqual([['Closing cash must equal cash and bank on the balance sheet', true]]);

    const equity = await statement('equity');
    expect.soft(amount(equity, 'Equity at the start of the period')).toBe('1000000.00');
    expect.soft(amount(equity, 'Profit for the period')).toBe('1690000.00');
    expect.soft(amount(equity, 'Shares issued')).toBe('2000000.00');
    expect.soft(amount(equity, 'Equity at the end of the period')).toBe('4690000.00');
    expect.soft(equity.checks.map((c) => [c.label, c.pass])).toEqual([['Closing equity must equal equity on the balance sheet', true]]);

    const comprehensive = await statement('comprehensive');
    expect.soft(amount(comprehensive, 'Revenue')).toBe('5850000.00');
    expect.soft(amount(comprehensive, 'Expenses net of other income')).toBe('-4160000.00');
    expect.soft(amount(comprehensive, 'Net profit for the period')).toBe('1690000.00');
    expect.soft(amount(comprehensive, 'Total comprehensive income')).toBe('1690000.00');
    expect.soft(comprehensive.checks.map((c) => [c.label, c.pass])).toEqual([['Net profit must match the income statement', true]]);

    for (const v of [income, cash, equity, comprehensive]) expect([v.type, v.warnings, v.status]).toEqual([v.type, [], 'draft']);
  });

  it('step 2: October on the income statement, compared with September', async () => {
    const v = await statement('income', '?from=2026-10-01&to=2026-10-31&compare=true');
    expect(v.compare).toEqual({ from: '2026-09-01', to: '2026-09-30' });
    expect.soft([amount(v, 'Total revenue'), compareOf(v, 'Total revenue')]).toEqual(['1250000.00', '1500000.00']);
    expect.soft([amount(v, 'Net profit for the period'), compareOf(v, 'Net profit for the period')]).toEqual(['215000.00', '550000.00']);
    expect.soft(changePercent('1250000.00', '1500000.00'), 'revenue change').toBe('-16.7');
    expect.soft(changePercent('215000.00', '550000.00'), 'net profit change').toBe('-60.9');
  });

  it('step 3: the USD view at the one saved rate (280, saved on 20 September) and PKR by default', async () => {
    const bs = await statement('balance-sheet', `${YTD}&currency=USD`);
    expect([bs.currency, bs.rate, bs.rateDate]).toEqual(['USD', '280.000000', '2026-09-20']);
    expect.soft(amount(bs, 'Total assets')).toBe('22571.43');
    expect.soft(byCode(bs, '1200')).toBe('10000.00');
    expect.soft(byCode(bs, '1100')).toBe('12571.43');
    expect(bs.checks.every((c) => c.pass)).toBe(true);
    const inc = await statement('income', `${YTD}&currency=USD`);
    expect.soft(amount(inc, 'Total revenue')).toBe('20892.86');
    expect.soft(amount(inc, 'Net profit for the period')).toBe('6035.71');
    expect((await statement('balance-sheet')).currency).toBe('PKR');
    expect((await statement('income')).currency).toBe('PKR');
  });

  it('step 4: trial balance, general ledger, unpaid invoices by age, bills to pay, profit by project or client, tax payable', async () => {
    const trial = await report('trial-balance');
    expect.soft([totalRow(trial).cells.debit, totalRow(trial).cells.credit]).toEqual(['10480000.00', '10480000.00']);
    expect.soft(trial.checks.map((c) => [c.label, c.pass])).toEqual([['Total debits must equal total credits', true]]);

    const gl = await report('general-ledger', `${YTD}&accountId=${bankId}`);
    expect.soft(gl.table!.rows[0]).toMatchObject({ id: 'opening', cells: { balance: '1000000.00' } });
    expect.soft(gl.table!.rows.at(-1)).toMatchObject({ id: 'closing', cells: { balance: '3520000.00' } });
    const noAccount = await t.as(FINANCE).get(`${API}/reports/general-ledger${YTD}`);
    expect.soft([noAccount.status, noAccount.body.code], 'the ledger needs an account').toEqual([400, 'account_required']);
  });

  it('step 4 (reports): ages, bills, projects, clients, tax', async () => {
    const aging = await report('ar-aging');
    expect.soft(totalRow(aging).cells).toMatchObject({ d0_30: '600000.00', d31_60: '700000.00', d61_90: '1200000.00', d90_plus: '300000.00', total: '2800000.00' });

    const bills = await report('ap-due');
    expect.soft(bodyRows(bills).map((r) => [r.cells.vendor, r.cells.due, r.cells.outstanding, r.tone ?? null])).toEqual([
      ['CloudNine Hosting', '2026-11-19', '85000.00', 'danger'],
      ['Indus Office Supplies', '2026-12-09', '45000.00', null],
    ]);
    expect.soft(totalRow(bills).cells.outstanding).toBe('130000.00');

    const projects = await report('profit-by-project');
    const byProject = Object.fromEntries(bodyRows(projects).map((r) => [String(r.cells.project), r.cells.profit]));
    expect.soft(Object.entries(byProject).map(([k, v]) => [k.split(' ')[0], v])).toEqual(expect.arrayContaining([['DEMO-WEB', '3370000.00'], ['DEMO-APP', '2315000.00']]));
    expect.soft(bodyRows(projects).find((r) => r.id === 'none')?.cells.profit).toBe('-3995000.00');
    expect.soft(bodyRows(projects).find((r) => r.id === 'none')?.cells.project, 'the "No project" row').toBe('No project');
    expect.soft(totalRow(projects).cells.profit).toBe('1690000.00');
    expect.soft(Object.keys(byProject).find((k) => k.startsWith('DEMO-WEB'))).toMatch(/customer portal/i);
    expect.soft(Object.keys(byProject).find((k) => k.startsWith('DEMO-APP'))).toMatch(/mobile app/i);

    const clients = await report('profit-by-project', `${YTD}&by=client`);
    expect.soft(totalRow(clients).cells.profit).toBe('1690000.00');

    const tax = await report('tax-payable');
    expect.soft(bodyRows(tax).map((r) => [r.cells.code, r.cells.account, r.cells.opening, r.cells.added, r.cells.paid, r.cells.closing])).toEqual([
      ['2300', 'Income tax payable', '0.00', '0.00', '0.00', '0.00'],
    ]);
  });
});

describe('steps 5 and 6: the statement roles, and what Finance may not do', () => {
  it('step 5: roles on the chart; an impossible role is refused; the bank role cannot change', async () => {
    const loans = await idOf('2500');
    const wrong = await t.as(FINANCE).patch(`${API}/accounts/${loans}`).send({ statementRole: 'cash', reason: 'Hand check: impossible role' });
    expect.soft([wrong.status, wrong.body.code]).toEqual([400, 'role_group_mismatch']);
    const revenue = await t.as(FINANCE).patch(`${API}/accounts/${loans}`).send({ statementRole: 'revenue', reason: 'Hand check: impossible role' });
    expect.soft([revenue.status, revenue.body.code]).toEqual([400, 'role_group_mismatch']);
    const bank = await t.as(FINANCE).patch(`${API}/accounts/${bankId}`).send({ statementRole: null, reason: 'Hand check: the bank' });
    expect.soft(bank.status).toBe(400);
    expect.soft(bank.body.code).toBe('bank_role_must_be_cash');
    expect(((await accounts()).find((a) => a.code === '2500')!).statementRole).toBe('loan');
    // only Finance changes a role: the Director and the Owner view it
    for (const who of [DIRECTOR, OWNER]) {
      const r = await t.as(who).patch(`${API}/accounts/${loans}`).send({ statementRole: null, reason: 'Hand check: not allowed' });
      expect([who, [403, 404].includes(r.status)]).toEqual([who, true]);
    }
    expect(((await accounts()).find((a) => a.code === '2500')!).statementRole).toBe('loan');
  });

  it('step 5: Loans set to "Not mapped yet" turns the cash flow red by exactly the loan, the balance sheet stays green, and it can be restored', async () => {
    const set = await setRole('2500', null, 'Hand check: testing the warning');
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const chart = await accounts();
    expect.soft(chart.filter((a) => a.statementRole === null).map((a) => a.code), 'one account without a role').toEqual(['2500']);
    const cash = await statement('cash-flow');
    expect.soft(cash.checks).toEqual([
      {
        label: 'Closing cash must equal cash and bank on the balance sheet',
        left: { label: 'Closing cash (cash flow)', amount: '2020000.00' },
        right: { label: 'Cash and bank (balance sheet)', amount: '3520000.00' },
        pass: false,
      },
    ]);
    expect.soft(cash.warnings.map((w) => [w.code, w.message])).toEqual([['unmapped_account', '2500 Loans has movements but no statement role']]);
    expect.soft((await statement('balance-sheet')).checks.every((c) => c.pass), 'the balance sheet is still green').toBe(true);
    const restored = await setRole('2500', 'loan', 'Hand check: restored');
    expect(restored.status).toBe(200);
    for (const type of ['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive']) {
      const v = await statement(type);
      expect([type, v.checks.every((c) => c.pass), v.warnings]).toEqual([type, true, []]);
    }
    expect((await accounts()).filter((a) => a.statementRole === null)).toHaveLength(0);
  });

  it('step 6: Finance gets "not found" from the export and the mark-final routes (no Print, Export or Mark final)', async () => {
    const exp = await t.as(FINANCE).get(`${API}/statements/balance-sheet/export?from=${FIRST}&to=${TODAY}`);
    expect(exp.status).toBe(404);
    expect(exp.body).toEqual(NOT_FOUND);
    const html = await t.as(FINANCE).get(`${API}/statements/balance-sheet/export?from=${FIRST}&to=${TODAY}&format=html`);
    expect(html.status).toBe(404);
    const mark = await t.as(FINANCE).post(`${API}/statements/income/mark-final`).send({ from: '2026-09-01', to: '2026-10-31' });
    expect(mark.status).toBe(404);
    expect(mark.body).toEqual(NOT_FOUND);
  });
});

describe('step 7: approve the waiting entry, close October, see the snapshot', () => {
  it('the waiting entry is "Annual software licence renewal", 240,000, made by Sana Malik, and only the Director can approve it (after confirming again)', async () => {
    const waiting = await t.as(DIRECTOR).get(`${API}/journal-entries?status=pending_approval`).expect(200);
    expect(waiting.body.total).toBe(1);
    const entry = waiting.body.items[0] as { id: string; description: string; totalBase: string; makerEmpId: string };
    expect([entry.description, entry.totalBase, entry.makerEmpId]).toEqual(['Annual software licence renewal', '240000.00', FINANCE]);
    const own = await t.as(FINANCE).post(`${API}/journal-entries/${entry.id}/approve`).send({});
    expect([403, 404]).toContain(own.status);
    await forgetStepUp(DIRECTOR);
    const first = await t.as(DIRECTOR).post(`${API}/journal-entries/${entry.id}/approve`).send({});
    expect.soft([first.status, first.body.code], 'above 50,000 asks to confirm again').toEqual([403, 'step_up_required']);
    await approveEntry(t, entry.id, DIRECTOR);
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: entry.id } })).status).toBe('posted');
  });

  it('the November figures dropped by 240,000 and every strip is still green', async () => {
    const bs = await statement('balance-sheet');
    const inc = await statement('income');
    expect.soft(amount(inc, 'Total operating expenses')).toBe('-4400000.00');
    expect.soft(amount(inc, 'Net profit for the period')).toBe('1450000.00');
    expect.soft(byCode(bs, '1100')).toBe('3280000.00');
    expect.soft(amount(bs, 'Total assets')).toBe('6080000.00');
    for (const type of ['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive']) expect((await statement(type)).checks.every((c) => c.pass), type).toBe(true);
  });

  it('October is closed by Finance (run close) and the Director (approve close, confirm again); five statements are saved as version 1', async () => {
    await closeAsPeople('2026-10');
    const list = (await t.as(DIRECTOR).get(`${API}/statements/snapshots/2026-10`).expect(200)).body;
    expect(list.versions).toHaveLength(1);
    expect(list.versions[0]).toMatchObject({ version: 1, current: true, verified: true, source: 'close', byEmpId: DIRECTOR, supersededAt: null });
    expect(list.versions[0].types.slice().sort()).toEqual(['balance-sheet', 'cash-flow', 'comprehensive', 'equity', 'income']);
    const v = await statement('balance-sheet', '?from=2026-10-01&to=2026-10-31', DIRECTOR);
    expect(v).toMatchObject({ status: 'snapshot', snapshotVersion: 1, integrity: { verified: true } });
    expect(v.checks.every((c) => c.pass)).toBe(true);
    expect.soft(amount(v, 'Total assets')).toBe('5870000.00');
    // one whole closed month is already fixed: nothing to mark final
    const mark = await t.as(DIRECTOR).post(`${API}/statements/balance-sheet/mark-final`).send({ from: '2026-10-01', to: '2026-10-31' });
    expect([mark.status, mark.body.code]).toEqual([409, 'already_snapshot']);
  }, 120000);
});

describe('step 8: reopen October and close it again', () => {
  it('reopening needs confirming again; the figures are live with a notice that names version 1, which is kept as superseded', async () => {
    await forgetStepUp(DIRECTOR);
    const refused = await t.as(DIRECTOR).post(`${API}/periods/2026-10/reopen`).send({ reason: 'Hand check: reopening October' });
    expect.soft([refused.status, refused.body.code]).toEqual([403, 'step_up_required']);
    await t.stepUp(DIRECTOR);
    expect((await t.as(DIRECTOR).post(`${API}/periods/2026-10/reopen`).send({ reason: 'Hand check: reopening October' })).status).toBe(200);
    const v = await statement('balance-sheet', '?from=2026-10-01&to=2026-10-31', DIRECTOR);
    expect(v.status).toBe('draft');
    expect.soft(v.notice).toMatch(/^October 2026 was reopened on .+\. The snapshot of .+ \(version 1\) is kept for the record; these figures are live until the month is closed again\.$/);
    const list = (await t.as(DIRECTOR).get(`${API}/statements/snapshots/2026-10`).expect(200)).body;
    expect(list.versions.map((x: { version: number; current: boolean; supersededAt: string | null }) => [x.version, x.current, x.supersededAt !== null])).toEqual([[1, false, true]]);
  });

  it('closing it again stores version 2; version 1 can still be opened and says a later close replaced it', async () => {
    await closeAsPeople('2026-10');
    const list = (await t.as(DIRECTOR).get(`${API}/statements/snapshots/2026-10`).expect(200)).body;
    expect(list.versions.map((x: { version: number; current: boolean }) => [x.version, x.current])).toEqual([[1, false], [2, true]]);
    const v2 = await statement('balance-sheet', '?from=2026-10-01&to=2026-10-31', DIRECTOR);
    expect([v2.status, v2.snapshotVersion]).toEqual(['snapshot', 2]);
    const v1 = await statement('balance-sheet', '?from=2026-10-01&to=2026-10-31&version=1', DIRECTOR);
    expect([v1.status, v1.snapshotVersion, v1.superseded]).toEqual(['snapshot', 1, true]);
    expect.soft(v1.notice).toMatch(/^This is version 1 of October 2026, taken on .+\. The month was reopened on .+, so it is kept for the record only\.$/);
  }, 120000);
});

describe('steps 9 and 10: mark final, and the closed month locks the chart', () => {
  it('September is closed the same way', async () => {
    await closeAsPeople('2026-09');
    const list = (await t.as(DIRECTOR).get(`${API}/statements/snapshots/2026-09`).expect(200)).body;
    expect(list.versions.map((x: { version: number; current: boolean }) => [x.version, x.current])).toEqual([[1, true]]);
  }, 120000);

  it('1 October to 30 November: the checks pass but November is open, so marking final is refused and nothing changes', async () => {
    const range = { from: '2026-10-01', to: '2026-11-30' };
    const v = await statement('income', `?from=${range.from}&to=${range.to}`, DIRECTOR);
    expect(v.checks.every((c) => c.pass)).toBe(true);
    const r = await t.as(DIRECTOR).post(`${API}/statements/income/mark-final`).send(range);
    expect([r.status, r.body.code]).toEqual([409, 'period_not_closed']);
    expect.soft(r.body.message).toBe('Every month of the range must be closed before a statement is marked final. Not closed: November 2026');
    expect(await prisma.statementFinal.count()).toBe(0);
  });

  it('1 September to 31 October: net profit 765,000, and the Director marks it final without confirming again', async () => {
    const range = { from: '2026-09-01', to: '2026-10-31' };
    const draft = await statement('income', '?from=2026-09-01&to=2026-10-31', DIRECTOR);
    expect.soft(amount(draft, 'Net profit for the period')).toBe('765000.00');
    expect(draft.status).toBe('draft');
    await forgetStepUp(DIRECTOR);
    const r = await t.as(DIRECTOR).post(`${API}/statements/income/mark-final`).send(range);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const v = await statement('income', '?from=2026-09-01&to=2026-10-31', DIRECTOR);
    expect(v).toMatchObject({ status: 'final', finalBy: DIRECTOR, integrity: { verified: true, liveMatches: true } });
    const again = await t.as(DIRECTOR).post(`${API}/statements/income/mark-final`).send(range);
    expect([again.status, again.body.code]).toEqual([409, 'already_final']);
    // each statement type is marked on its own
    expect((await statement('cash-flow', '?from=2026-09-01&to=2026-10-31', DIRECTOR)).status).toBe('draft');
  });

  it('step 10: Finance cannot unmap 5100 Salary expense once it has posted lines in a closed month', async () => {
    const r = await setRole('5100', null, 'Hand check');
    expect([r.status, r.body.code]).toEqual([409, 'mapping_locked']);
    expect.soft(r.body.message).toBe('Account 5100 has posted lines in a closed month, so its statement mapping cannot change. Reopen that month first.');
    expect(((await accounts()).find((a) => a.code === '5100')!).statementRole).toBe('expense');
  });
});

describe('steps 11 to 14: exports (Director and Owner), the CTO, the large-export alert', () => {
  const INCOME = '/statements/income/export?from=2026-09-01&to=2026-10-31';

  it('step 11: the Director must confirm again; the CSV has the watermark first, then the title, the header, real numbers, the check and the status', async () => {
    await forgetStepUp(DIRECTOR);
    const refused = await t.as(DIRECTOR).get(`${API}${INCOME}`);
    expect([refused.status, refused.body.code]).toEqual([403, 'step_up_required']);
    await t.stepUp(DIRECTOR);
    const { text, disposition } = await exportOk(DIRECTOR, INCOME);
    const all = csvRows(text);
    expect(text.startsWith(BOM)).toBe(true);
    expect(disposition).toBe('attachment; filename="statements-income-2026-09-01-2026-10-31-HIGHLY-CONFIDENTIAL.csv"');
    expect(all[0]).toMatch(/^"HIGHLY CONFIDENTIAL, exported by ACV-0003 on \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2} \(Pakistan time\)"$/);
    expect(all[1]).toBe('Income statement,2026-09-01 to 2026-10-31,PKR');
    expect(all[2]).toBe('Line,Code,Amount');
    expect(all).toContain('Net profit for the period,,765000.00');
    expect(all.find((l) => l.startsWith('Profit must equal the current-year profit in equity,'))).toMatch(/^Profit must equal the current-year profit in equity,-?\d+\.\d{2},-?\d+\.\d{2},Pass$/);
    expect(all).toContain('Check,Left,Right,Result');
    expect(all.find((l) => l.startsWith('Status,'))).toMatch(/^Status,Final \(marked by ACV-0003 on \d{4}-\d{2}-\d{2}\)$/);
    expect(text).not.toMatch(/USD|converted at/);
    for (const row of all.slice(4, all.indexOf(''))) expect(row.slice(row.lastIndexOf(',') + 1), row).toMatch(/^(-?\d+\.\d{2})?$/);
  });

  it('step 11: Print is the same route with format=html (it also needs confirm again) and gives the watermark in the header and the footer', async () => {
    await forgetStepUp(DIRECTOR);
    const refused = await t.as(DIRECTOR).get(`${API}${INCOME}&format=html`);
    expect([refused.status, refused.body.code]).toEqual([403, 'step_up_required']);
    await t.stepUp(DIRECTOR);
    const { text, disposition } = await exportOk(DIRECTOR, `${INCOME}&format=html`);
    expect(disposition).toBe('inline; filename="statements-income-2026-09-01-2026-10-31-HIGHLY-CONFIDENTIAL.html"');
    const wm = /<header class="watermark">([^<]*)<\/header>/.exec(text)![1];
    expect(wm).toMatch(/^HIGHLY CONFIDENTIAL, exported by ACV-0003 on /);
    expect(text).toContain(`<footer class="print-footer">${wm}</footer>`);
    expect((await t.as(DIRECTOR).get(`${API}${INCOME}&format=pdf`)).status, 'there is no real PDF file').toBe(400);
  });

  it('step 11 (optional): in USD the file name has -usd- and the file says the rate and its date', async () => {
    const { text, disposition } = await exportOk(DIRECTOR, `${INCOME}&currency=USD`);
    expect(disposition).toContain('-usd-');
    expect(disposition).toBe('attachment; filename="statements-income-2026-09-01-2026-10-31-usd-HIGHLY-CONFIDENTIAL.csv"');
    expect(csvRows(text)[1]).toContain('converted at 280.000000 PKR per USD (rate of 2026-09-20)');
  });

  it('step 12: the Owner confirms again, exports (first line ACV-0001) and reads the balance sheet but cannot mark final', async () => {
    await forgetStepUp(OWNER);
    expect((await t.as(OWNER).get(`${API}${INCOME}`)).body.code).toBe('step_up_required');
    await t.stepUp(OWNER);
    const { text } = await exportOk(OWNER, INCOME);
    expect(csvRows(text)[0]).toMatch(/^"HIGHLY CONFIDENTIAL, exported by ACV-0001 on /);
    const bs = await statement('balance-sheet', YTD, OWNER);
    expect(amount(bs, 'Total assets')).toBe('6080000.00'); // after the licence entry of step 7
    const mark = await t.as(OWNER).post(`${API}/statements/balance-sheet/mark-final`).send({ from: FIRST, to: TODAY });
    expect(mark.status).toBe(404);
  });

  it('step 13: the CTO gets "not found" (404, never 403) from the statements and the reports', async () => {
    for (const path of [`/statements/balance-sheet${YTD}`, `/reports/trial-balance${YTD}`, `/statements/snapshots/2026-10`, `${INCOME}`]) {
      const r = await t.as(CTO).get(`${API}${path}`);
      expect([path, r.status, r.body]).toEqual([path, 404, NOT_FOUND]);
    }
    expect((await t.as(DEV).get(`${API}/statements/balance-sheet${YTD}`)).status).toBe(404);
    expect((await t.as(null).get(`${API}/statements/balance-sheet${YTD}`)).status).toBe(401);
  });

  it('step 14: with the alert threshold at 5 rows, the Director\'s ledger export raises "Large export of finance data" (a medium alert)', async () => {
    const sql = `INSERT INTO system_settings (section, values) VALUES ('alert-rules', '{"largeExportRows": 5}') ON CONFLICT (section) DO UPDATE SET values = EXCLUDED.values, updated_at = now();`;
    await prisma.$executeRawUnsafe(sql);
    await t.stepUp(DIRECTOR);
    const { text } = await exportOk(DIRECTOR, `/reports/general-ledger/export?from=${FIRST}&to=${TODAY}&accountId=${bankId}`);
    expect(csvRows(text).filter((l) => /^\d{4}-\d{2}-\d{2},/.test(l)).length, 'the ledger of the bank account has more than 5 rows').toBeGreaterThan(5);
    await settle();
    const alerts = await prisma.securityAlert.findMany({ where: { employee: { empId: DIRECTOR }, kind: 'large_export' } });
    expect(alerts).toHaveLength(1);
    expect.soft([alerts[0].rule, alerts[0].severity]).toEqual(['Large export of finance data', 'medium']);
    await prisma.$executeRawUnsafe(`DELETE FROM system_settings WHERE section = 'alert-rules';`);
    expect(await prisma.systemSetting.count({ where: { section: 'alert-rules' } })).toBe(0);
  }, 60000);
});

describe('steps 15 and 17: the rules in the database, with the SQL of the document', () => {
  it('step 15: 15 snapshot rows (September v1, October v1 and v2, five types each, source close)', async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ month: string; version: number; statement_type: string; source: string }>>(
      'SELECT month, version, statement_type, source FROM statement_snapshots ORDER BY month, version, statement_type;',
    );
    expect(rows).toHaveLength(15);
    const groups = new Map<string, string[]>();
    for (const r of rows) groups.set(`${r.month} v${r.version}`, [...(groups.get(`${r.month} v${r.version}`) ?? []), r.statement_type]);
    expect([...groups.keys()]).toEqual(['2026-09 v1', '2026-10 v1', '2026-10 v2']);
    for (const types of groups.values()) expect(types).toEqual(['balance-sheet', 'cash-flow', 'comprehensive', 'equity', 'income']);
    expect(new Set(rows.map((r) => r.source))).toEqual(new Set(['close']));
  });

  it('step 15: the insert-only tables refuse UPDATE and DELETE with the quoted message', async () => {
    await expect(prisma.$executeRawUnsafe('UPDATE statement_snapshots SET version = 9;')).rejects.toThrow(/Table statement_snapshots is insert-only: rows cannot be changed or removed/);
    await expect(prisma.$executeRawUnsafe('DELETE FROM statement_finals;')).rejects.toThrow(/Table statement_finals is insert-only: rows cannot be changed or removed/);
  });

  it('step 15: the audit rows for the snapshots, the one final and the exports', async () => {
    await recorder.flush();
    const rows = await prisma.$queryRawUnsafe<Array<{ occurred_at: Date; action: string; target_id: string }>>(
      "SELECT occurred_at, action, target_id FROM audit_log WHERE action LIKE 'statements.%' ORDER BY occurred_at;",
    );
    expect(rows.filter((r) => r.action === 'statements.snapshot_created').map((r) => r.target_id).sort()).toEqual(['2026-09:v1', '2026-10:v1', '2026-10:v2']);
    expect(rows.filter((r) => r.action === 'statements.marked_final').map((r) => r.target_id)).toEqual(['income:2026-09-01..2026-10-31']);
    expect(rows.filter((r) => r.action === 'statements.exported'), 'one for each file made').toHaveLength(exportsMade);
    expect(new Set(rows.map((r) => r.action))).toEqual(new Set(['statements.snapshot_created', 'statements.marked_final', 'statements.exported']));
  });

  it('step 15: the refusals of steps 6 and 13 are access.denied rows; step 10 is a 409 business refusal', async () => {
    const denied = await prisma.auditLog.findMany({ where: { action: 'access.denied' }, select: { actor: { select: { empId: true } }, targetId: true, targetType: true, reason: true } });
    expect(denied.some((d) => d.actor?.empId === FINANCE && /export/.test(d.targetId ?? ''))).toBe(true);
    expect(denied.some((d) => d.actor?.empId === CTO)).toBe(true);
    // step 10 changed nothing and writes no row: the only role changes in the log are the two of step 5
    const changes = await prisma.auditLog.findMany({ where: { actor: { empId: FINANCE }, action: 'finance.account.updated' }, orderBy: { occurredAt: 'asc' }, select: { reason: true } });
    expect(changes.map((c) => c.reason)).toEqual(['Hand check: testing the warning', 'Hand check: restored']);
    expect(denied.some((d) => d.reason?.includes('mapping_locked'))).toBe(false);
  });

  it('step 17: the stored final has a 64-character hash, the one the statement shows as "Verified"', async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ statement_type: string; content_sha256: string; sections: number }>>(
      "SELECT statement_type, content_sha256, jsonb_array_length(content->'sections') AS sections FROM statement_finals;",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].statement_type).toBe('income');
    expect(rows[0].content_sha256).toMatch(/^[0-9a-f]{64}$/);
    const v = await statement('income', '?from=2026-09-01&to=2026-10-31', DIRECTOR);
    expect(v.integrity).toEqual({ sha256: rows[0].content_sha256, verified: true, liveMatches: true });
  });
});

describe('the confirm-again window and the sign-in claims of "How to check Module 10 by hand"', () => {
  it('a confirmation lasts 5 minutes: at 4 minutes the next export needs nothing more, at 6 minutes it asks again', async () => {
    await t.stepUp(DIRECTOR);
    t.clock.advance(4 * 60_000);
    await exportOk(DIRECTOR, '/statements/income/export?from=2026-09-01&to=2026-10-31');
    t.clock.advance(2 * 60_000);
    const r = await t.as(DIRECTOR).get(`${API}/statements/income/export?from=2026-09-01&to=2026-10-31`);
    expect([r.status, r.body.code]).toEqual([403, 'step_up_required']);
  });
});
