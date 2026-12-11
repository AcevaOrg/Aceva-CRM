import { describe, expect, it } from 'vitest';
import { financialStatementTableViewSchema, type FinancialStatementTableView } from '@aceva/contracts';
import { dec, money } from '../../common/money';
import {
  AP_DUE_COLUMNS,
  AR_AGING_COLUMNS,
  GENERAL_LEDGER_COLUMNS,
  TAX_PAYABLE_COLUMNS,
  TRIAL_BALANCE_COLUMNS,
  ageBucket,
  apDueTable,
  arAgingTable,
  dueWording,
  generalLedgerTable,
  marginPercent,
  profitTable,
  taxPayableTable,
  trialBalanceTable,
  type AgingInvoice,
  type DueBill,
  type GeneralLedgerData,
  type ProfitRow,
  type TaxAccountMovement,
} from './report-tables';
import { buildTrialBalance } from './trial-balance';
import { GOLDEN_ACCOUNTS, GOLDEN_ENTRIES, GOLDEN_JUL_AUG, GOLDEN_REPORTS, GOLDEN_WINDOWS } from './golden-fixtures';
import { goldenFigures } from './statement-test-helpers.testkit';

const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const keys = (t: FinancialStatementTableView) => t.columns.map((c) => c.key);
const rowCells = (t: FinancialStatementTableView, id: string) => t.rows.find((r) => r.id === id)?.cells;

describe('trial balance table (design 4.16)', () => {
  const table = trialBalanceTable(buildTrialBalance(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug)));

  it('has the fixed columns: code, account, debit, credit', () => {
    expect(keys(table)).toEqual(['code', 'account', 'debit', 'credit']);
    expect(table.columns.map((c) => c.kind)).toEqual(['mono', undefined, 'money', 'money']);
  });

  it('gives one row per account with the debit or the credit, exactly the golden trial balance', () => {
    const expected = GOLDEN_JUL_AUG.trialBalance.rows.map(([code, debit, credit]) => [code, debit, credit]);
    expect(table.rows.slice(0, -1).map((r) => [r.cells.code, r.cells.debit, r.cells.credit])).toEqual(expected);
  });

  it('ends with a total row of the exact totals: 2,798,500.00 on both sides', () => {
    const total = table.rows[table.rows.length - 1];
    expect(total).toMatchObject({ id: 'total', isTotal: true, cells: { account: 'Total', debit: '2798500.00', credit: '2798500.00' } });
    expect(GOLDEN_JUL_AUG.trialBalance.totalDebit).toBe('2798500.00');
  });

  it('carries the account id and name on each row', () => {
    expect(table.rows[0]).toMatchObject({ id: 'acc-1100', accountId: 'acc-1100', cells: { code: '1100', account: 'Bank: PKR current account (development)', debit: '1595000.00', credit: null } });
  });

  it('an empty ledger has only the total row at 0.00', () => {
    expect(trialBalanceTable({ rows: [], totalDebit: dec(0), totalCredit: dec(0) }).rows).toEqual([{ id: 'total', isTotal: true, cells: { code: '', account: 'Total', debit: '0.00', credit: '0.00' } }]);
  });
});

describe('general ledger table', () => {
  /** The posted lines of the bank account 1100 from the golden entries (debit-natural), with a running balance. */
  function bank1100(from: string, to: string): GeneralLedgerData {
    const lines = GOLDEN_ENTRIES.flatMap((e) => e.lines.filter((l) => l.code === '1100').map((l) => ({ e, l }))).sort((a, b) => a.e.date.localeCompare(b.e.date));
    let running = lines.filter(({ e }) => e.date < from).reduce((t, { l }) => t.plus(dec(l.debit)).minus(dec(l.credit)), dec(0));
    const opening = running;
    const out = lines
      .filter(({ e }) => e.date >= from && e.date <= to)
      .map(({ e, l }, i) => {
        running = running.plus(dec(l.debit)).minus(dec(l.credit));
        return { date: e.date, entryId: UUID(i + 1), entryNumber: `JE-2026-${String(i + 1).padStart(4, '0')}`, description: e.description, debit: money(l.debit), credit: money(l.credit), balance: money(running) };
      });
    return { from, to, opening: money(opening), lines: out, closing: money(running) };
  }

  const table = generalLedgerTable(bank1100('2026-07-01', '2026-08-31'));

  it('has the fixed columns: date, number, description, debit, credit, balance', () => {
    expect(keys(table)).toEqual(['date', 'number', 'description', 'debit', 'credit', 'balance']);
    expect(table.columns.map((c) => c.kind)).toEqual(['date', 'mono', undefined, 'money', 'money', 'money']);
  });

  it('opens with the balance before the range and closes with the balance at the end (1,100,000.00 to 1,595,000.00)', () => {
    expect(table.rows[0]).toEqual({ id: 'opening', tone: 'muted', cells: { date: '2026-07-01', number: '', description: 'Opening balance', debit: null, credit: null, balance: '1100000.00' } });
    expect(table.rows[table.rows.length - 1]).toEqual({ id: 'closing', isTotal: true, cells: { date: '2026-08-31', number: '', description: 'Closing balance', debit: null, credit: null, balance: '1595000.00' } });
  });

  it('has one row per posted line with the running balance, each carrying the entry it came from (hand-worked)', () => {
    const body = table.rows.slice(1, -1);
    expect(body.map((r) => [r.cells.date, r.cells.debit, r.cells.credit, r.cells.balance])).toEqual([
      ['2026-07-12', '250000.00', null, '1350000.00'],
      ['2026-07-25', null, '190000.00', '1160000.00'],
      ['2026-07-28', '500000.00', null, '1660000.00'],
      ['2026-07-30', null, '150000.00', '1510000.00'],
      ['2026-08-03', null, '60000.00', '1450000.00'],
      ['2026-08-10', null, '5000.00', '1445000.00'],
      ['2026-08-15', null, '50000.00', '1395000.00'],
      ['2026-08-20', '200000.00', null, '1595000.00'],
    ]);
    body.forEach((r, i) => {
      expect(r.entryId).toBe(UUID(i + 1));
      expect(r.cells.number).toBe(`JE-2026-${String(i + 1).padStart(4, '0')}`);
    });
    expect(new Set(table.rows.map((r) => r.id)).size).toBe(table.rows.length);
  });

  it('July alone ends at 1,510,000.00 (the golden July cash on 1100)', () => {
    const july = generalLedgerTable(bank1100('2026-07-01', '2026-07-31'));
    expect(july.rows[july.rows.length - 1].cells.balance).toBe('1510000.00');
  });

  it('a range with no lines has the opening and closing rows at the same balance', () => {
    const t = generalLedgerTable({ from: '2026-09-01', to: '2026-09-30', opening: '5.00', lines: [], closing: '5.00' });
    expect(t.rows.map((r) => r.cells.balance)).toEqual(['5.00', '5.00']);
  });

  it('a debit or credit of zero is an empty cell', () => {
    const t = generalLedgerTable({ from: '2026-09-01', to: '2026-09-30', opening: '0.00', lines: [{ date: '2026-09-02', entryId: UUID(9), entryNumber: 'JE-1', description: 'x', debit: '0.00', credit: '7.50', balance: '-7.50' }], closing: '-7.50' });
    expect(t.rows[1].cells).toMatchObject({ debit: null, credit: '7.50', balance: '-7.50' });
  });

  it('matches the contract schema', () => {
    expect(() => financialStatementTableViewSchema.parse(generalLedgerTable(bank1100('2026-07-01', '2026-08-31')))).not.toThrow();
  });
});

describe('unpaid invoices by age', () => {
  const inv = (partyId: string, name: string, ageDays: number, openBase: string): AgingInvoice => ({ partyId, partyName: name, ageDays, openBase });

  it('has the fixed columns', () => {
    expect(keys(arAgingTable([]))).toEqual(['client', 'invoices', 'd0_30', 'd31_60', 'd61_90', 'd90_plus', 'total']);
    expect(AR_AGING_COLUMNS.map((c) => c.label)).toEqual(['Client', 'Invoices', '0-30 days', '31-60 days', '61-90 days', 'Over 90 days', 'Total']);
  });

  it('the golden example: client A with invoices aged 11 and 52 days is one row, 2 invoices, 100,000.00 and 50,000.00', () => {
    const ex = GOLDEN_REPORTS.agingExample;
    const table = arAgingTable(ex.invoices.map((i) => inv('client-a', 'Client A', i.ageDays, i.amount)));
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0]).toEqual({
      id: 'client-a',
      tone: 'warning',
      cells: { client: 'Client A', invoices: ex.row.invoices, d0_30: ex.row.bucket0to30, d31_60: ex.row.bucket31to60, d61_90: ex.row.bucket61to90, d90_plus: ex.row.bucket90plus, total: ex.row.total },
    });
    expect(table.rows[1]).toEqual({ id: 'total', isTotal: true, cells: { client: 'Total', invoices: 2, d0_30: '100000.00', d31_60: '50000.00', d61_90: '0.00', d90_plus: '0.00', total: '150000.00' } });
  });

  it('puts an invoice in a bucket by days since the issue date: 0-30, 31-60, 61-90, over 90', () => {
    const expected: Array<[number, string]> = [[0, 'd0_30'], [30, 'd0_30'], [31, 'd31_60'], [60, 'd31_60'], [61, 'd61_90'], [90, 'd61_90'], [91, 'd90_plus'], [400, 'd90_plus']];
    for (const [age, bucket] of expected) expect(ageBucket(age), `age ${age}`).toBe(bucket);
  });

  it('groups by client, the biggest total first then by name, with tones and a total row', () => {
    const table = arAgingTable([
      inv('c', 'Client C', 10, '150000.00'),
      inv('a', 'Client A', 10, '100000.00'),
      inv('a', 'Client A', 50, '50000.00'),
      inv('b', 'Client B', 95, '300000.00'),
      inv('d', 'Client D', 5, '1.00'),
    ]);
    expect(table.rows.map((r) => [r.id, r.cells.total, r.tone])).toEqual([
      ['b', '300000.00', 'danger'],
      ['a', '150000.00', 'warning'],
      ['c', '150000.00', undefined],
      ['d', '1.00', undefined],
      ['total', '600001.00', undefined],
    ]);
    expect(rowCells(table, 'b')).toMatchObject({ invoices: 1, d90_plus: '300000.00', d0_30: '0.00' });
    expect(rowCells(table, 'total')).toMatchObject({ invoices: 5, d0_30: '250001.00', d31_60: '50000.00', d61_90: '0.00', d90_plus: '300000.00' });
  });

  it('two clients with the same name stay two rows (grouped by party, not by name)', () => {
    const table = arAgingTable([inv('x1', 'Same Name', 1, '10.00'), inv('x2', 'Same Name', 1, '20.00')]);
    expect(table.rows.filter((r) => !r.isTotal)).toHaveLength(2);
  });

  it('adds the amounts exactly (no float error)', () => {
    const table = arAgingTable([inv('a', 'A', 1, '0.10'), inv('a', 'A', 1, '0.20'), inv('a', 'A', 1, '0.30')]);
    expect(rowCells(table, 'a')).toMatchObject({ d0_30: '0.60', total: '0.60' });
  });

  it('no open invoices: only the total row, at zero', () => {
    expect(arAgingTable([]).rows).toEqual([{ id: 'total', isTotal: true, cells: { client: 'Total', invoices: 0, d0_30: '0.00', d31_60: '0.00', d61_90: '0.00', d90_plus: '0.00', total: '0.00' } }]);
  });

  it('matches the contract schema', () => {
    expect(() => financialStatementTableViewSchema.parse(arAgingTable([inv('a', 'A', 5, '1.00')]))).not.toThrow();
  });
});

describe('bills to pay', () => {
  const bill = (n: number, due: string, open: string, vendor = 'Vendor'): DueBill => ({ id: `bill-${n}`, number: `BILL-${n}`, partyName: vendor, dueDate: due, openBase: open });

  it('has the fixed columns: number, vendor, due, when, outstanding', () => {
    expect(AP_DUE_COLUMNS.map((c) => c.key)).toEqual(['number', 'vendor', 'due', 'when', 'outstanding']);
    expect(keys(apDueTable([], '2026-08-31'))).toEqual(['number', 'vendor', 'due', 'when', 'outstanding']);
  });

  it('the wording is "n days overdue", "Due today" and "In n days"', () => {
    expect(dueWording(-6)).toBe('6 days overdue');
    expect(dueWording(-1)).toBe('1 day overdue');
    expect(dueWording(0)).toBe('Due today');
    expect(dueWording(1)).toBe('In 1 day');
    expect(dueWording(8)).toBe('In 8 days');
  });

  it('measures the days from the report date, sorts earliest due first, tones the overdue and the next seven days, and totals', () => {
    const table = apDueTable(
      [bill(5, '2026-09-08', '500.00'), bill(1, '2026-08-25', '100.00'), bill(3, '2026-09-01', '300.00'), bill(2, '2026-08-31', '200.50'), bill(4, '2026-09-07', '400.00')],
      '2026-08-31',
    );
    expect(table.rows.map((r) => [r.id, r.cells.due, r.cells.when, r.cells.outstanding, r.tone])).toEqual([
      ['bill-1', '2026-08-25', '6 days overdue', '100.00', 'danger'],
      ['bill-2', '2026-08-31', 'Due today', '200.50', 'warning'],
      ['bill-3', '2026-09-01', 'In 1 day', '300.00', 'warning'],
      ['bill-4', '2026-09-07', 'In 7 days', '400.00', 'warning'],
      ['bill-5', '2026-09-08', 'In 8 days', '500.00', undefined],
      ['total', '', '', '1500.50', undefined],
    ]);
    expect(table.rows[0].cells).toMatchObject({ number: 'BILL-1', vendor: 'Vendor' });
    expect(table.rows[5]).toMatchObject({ isTotal: true, cells: { vendor: 'Total' } });
  });

  it('counts days across a month and a year boundary', () => {
    const table = apDueTable([bill(1, '2027-01-05', '1.00'), bill(2, '2026-12-30', '1.00')], '2026-12-31');
    expect(table.rows.map((r) => r.cells.when)).toEqual(['1 day overdue', 'In 5 days', '']);
  });

  it('no open bills: only the total row', () => {
    expect(apDueTable([], '2026-08-31').rows).toEqual([{ id: 'total', isTotal: true, cells: { number: '', vendor: 'Total', due: '', when: '', outstanding: '0.00' } }]);
  });

  it('matches the contract schema', () => {
    expect(() => financialStatementTableViewSchema.parse(apDueTable([bill(1, '2026-09-01', '1.00')], '2026-08-31'))).not.toThrow();
  });
});

describe('profit by project or client', () => {
  // The golden figures (1 Jul to 31 Aug): P1 400,000 and 60,000; P2 278,000; no project 3,000 income (the exchange gain) and 212,500 costs.
  const golden: ProfitRow[] = [
    { id: null, label: 'No project', income: '3000.00', expense: '212500.00', profit: '-209500.00' },
    { id: 'p2', label: 'P2', income: '278000.00', expense: '0.00', profit: '278000.00' },
    { id: 'p1', label: 'P1', income: '400000.00', expense: '60000.00', profit: '340000.00' },
  ];

  it('project mode has no client column: project, revenue, costs, profit, margin', () => {
    const table = profitTable(golden);
    expect(keys(table)).toEqual(['project', 'revenue', 'costs', 'profit', 'margin']);
    expect(table.columns.map((c) => c.label)).toEqual(['Project', 'Revenue', 'Costs', 'Profit', 'Margin']);
    expect(table.columns[4].kind).toBe('percent');
  });

  it('the golden rows: most profitable first, "No project" last, the profits adding up to the net profit 408,500.00', () => {
    const table = profitTable(golden);
    expect(table.rows.map((r) => [r.id, r.cells.project, r.cells.revenue, r.cells.costs, r.cells.profit, r.cells.margin])).toEqual([
      ['p1', 'P1', '400000.00', '60000.00', '340000.00', 85],
      ['p2', 'P2', '278000.00', '0.00', '278000.00', 100],
      ['none', 'No project', '3000.00', '212500.00', '-209500.00', -6983.3],
      ['total', 'Net profit', '681000.00', '272500.00', '408500.00', 60],
    ]);
    expect(GOLDEN_REPORTS.profitByProjectTotal).toBe('408500.00');
    expect(table.rows[2].tone).toBe('danger');
    expect(table.rows[3].isTotal).toBe(true);
    expect(table.rows[0].tone).toBeUndefined();
  });

  it('client mode uses a client column and puts "No client" last', () => {
    const table = profitTable(
      [
        { id: null, label: 'No client', income: '100.00', expense: '10.00', profit: '90.00' },
        { id: 'c1', label: 'Acme', income: '50.00', expense: '0.00', profit: '50.00' },
      ],
      'client',
    );
    expect(keys(table)).toEqual(['client', 'revenue', 'costs', 'profit', 'margin']);
    expect(table.columns[0].label).toBe('Client');
    expect(table.rows.map((r) => r.cells.client)).toEqual(['Acme', 'No client', 'Net profit']);
    expect(table.rows.map((r) => r.id)).toEqual(['c1', 'none', 'total']);
  });

  it('ties on profit are ordered by name, so the same data always gives the same table', () => {
    const rows: ProfitRow[] = [
      { id: 'b', label: 'Beta', income: '10.00', expense: '0.00', profit: '10.00' },
      { id: 'a', label: 'Alpha', income: '10.00', expense: '0.00', profit: '10.00' },
    ];
    expect(profitTable(rows).rows.map((r) => r.cells.project)).toEqual(['Alpha', 'Beta', 'Net profit']);
    expect(profitTable([...rows].reverse()).rows.map((r) => r.cells.project)).toEqual(['Alpha', 'Beta', 'Net profit']);
  });

  it('no rows: only the total row, margin empty', () => {
    expect(profitTable([]).rows).toEqual([{ id: 'total', isTotal: true, cells: { project: 'Net profit', revenue: '0.00', costs: '0.00', profit: '0.00', margin: null } }]);
  });

  it('a project with costs and no revenue has no margin', () => {
    const table = profitTable([{ id: 'p', label: 'P', income: '0.00', expense: '50.00', profit: '-50.00' }]);
    expect(table.rows[0].cells.margin).toBeNull();
    expect(table.rows[0].tone).toBe('danger');
  });

  it('margin is profit over revenue to one decimal, halves away from zero, empty when there is no revenue', () => {
    expect(marginPercent('1.00', '3.00')).toBe(33.3);
    expect(marginPercent('2.00', '3.00')).toBe(66.7);
    expect(marginPercent('1.00', '16.00')).toBe(6.3);
    expect(marginPercent('-1.00', '16.00')).toBe(-6.3);
    expect(marginPercent('50.00', '100.00')).toBe(50);
    expect(marginPercent('5.00', '0.00')).toBeNull();
    expect(marginPercent('5.00', '-10.00')).toBeNull();
  });

  it('matches the contract schema', () => {
    expect(() => financialStatementTableViewSchema.parse(profitTable(golden))).not.toThrow();
  });
});

describe('tax payable summary', () => {
  const acct = (n: number, code: string, name: string, kind: TaxAccountMovement['kind'], beforeFrom: string, debits: string, credits: string): TaxAccountMovement => ({ accountId: UUID(n), code, name, kind, beforeFrom, debits, credits });

  it('has the fixed columns: code, account, opening, added, paid, closing', () => {
    expect(TAX_PAYABLE_COLUMNS.map((c) => c.key)).toEqual(['code', 'account', 'opening', 'added', 'paid', 'closing']);
    expect(taxPayableTable([]).rows).toEqual([]);
  });

  it('the golden tax account 2300 (1 Jul to 31 Aug): opening 0.00, added 10,000.00, paid 0.00, closing 10,000.00', () => {
    const g = GOLDEN_REPORTS.taxPayable;
    // credits of the payroll entry G7 (Cr 2300 10,000.00); nothing before 1 Jul, no debits
    const table = taxPayableTable([acct(1, '2300', 'Income tax payable', 'tax_payable', '0.00', '0.00', '10000.00')]);
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0]).toEqual({ id: UUID(1), accountId: UUID(1), cells: { code: g.code, account: 'Income tax payable', opening: g.opening, added: g.added, paid: g.paid, closing: g.closing } });
  });

  it('a payable account is credit-natural: opening is the credit balance before, added the credits, paid the debits', () => {
    // net before the range is -4,000.00 (a credit balance of 4,000.00); then 2,500.00 withheld and 1,500.00 paid to the authority
    const table = taxPayableTable([acct(1, '2300', 'Income tax payable', 'tax_payable', '-4000.00', '1500.00', '2500.00')]);
    expect(table.rows[0].cells).toMatchObject({ opening: '4000.00', added: '2500.00', paid: '1500.00', closing: '5000.00' });
  });

  it('a tax ASSET account (tax paid in advance) swaps the sides: added are the debits, paid or adjusted the credits', () => {
    const table = taxPayableTable([acct(2, '1350', 'Advance tax', 'tax_asset', '3000.00', '800.00', '300.00')]);
    expect(table.rows[0].cells).toMatchObject({ opening: '3000.00', added: '800.00', paid: '300.00', closing: '3500.00' });
  });

  it('the closing equals the natural-sign balance at the end of the range, for both kinds', () => {
    const payable = acct(1, '2300', 'P', 'tax_payable', '-100.00', '30.00', '70.00'); // net at the end: -100 + 30 - 70 = -140 -> 140 credit
    const asset = acct(2, '1350', 'A', 'tax_asset', '100.00', '70.00', '30.00'); // net at the end: 100 + 70 - 30 = 140 debit
    const [p, a] = taxPayableTable([payable, asset]).rows.map((r) => r.cells.closing);
    expect(p).toBe('140.00');
    expect(a).toBe('140.00');
  });

  it('orders the accounts by code (as numbers) and has no total row: a payable and an asset are not added together', () => {
    const table = taxPayableTable([acct(1, '2300', 'B', 'tax_payable', '0', '0', '1'), acct(2, '999', 'A', 'tax_asset', '0', '1', '0'), acct(3, '1350', 'C', 'tax_asset', '0', '1', '0')]);
    expect(table.rows.map((r) => r.cells.code)).toEqual(['999', '1350', '2300']);
    expect(table.rows.some((r) => r.isTotal)).toBe(false);
  });

  it('accepts amounts as numbers or decimals as well as strings, and writes two decimals', () => {
    const table = taxPayableTable([{ accountId: UUID(1), code: '2300', name: 'P', kind: 'tax_payable', beforeFrom: dec('-1.5'), debits: 0, credits: 2.25 }]);
    expect(table.rows[0].cells).toMatchObject({ opening: '1.50', added: '2.25', paid: '0.00', closing: '3.75' });
  });

  it('matches the contract schema', () => {
    expect(() => financialStatementTableViewSchema.parse(taxPayableTable([acct(1, '2300', 'P', 'tax_payable', '0.00', '0.00', '1.00')]))).not.toThrow();
  });
});

describe('every report table', () => {
  it('has unique row ids, only string, number or null cells, and one cell per column', () => {
    const tables = [
      trialBalanceTable(buildTrialBalance(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug))),
      arAgingTable([{ partyId: 'a', partyName: 'A', ageDays: 1, openBase: '1.00' }]),
      apDueTable([{ id: 'b1', number: 'B-1', partyName: 'V', dueDate: '2026-09-01', openBase: '1.00' }], '2026-08-31'),
      profitTable([{ id: 'p', label: 'P', income: '1.00', expense: '0.00', profit: '1.00' }]),
      taxPayableTable([{ accountId: 'x', code: '2300', name: 'T', kind: 'tax_payable', beforeFrom: 0, debits: 0, credits: 1 }]),
    ];
    for (const t of tables) {
      expect(new Set(t.rows.map((r) => r.id)).size).toBe(t.rows.length);
      for (const row of t.rows) {
        for (const c of t.columns) expect(Object.keys(row.cells), c.key).toContain(c.key);
        for (const v of Object.values(row.cells)) expect(['string', 'number', 'object']).toContain(typeof v);
      }
    }
  });

  it('column constants are the ones the tables use', () => {
    expect(trialBalanceTable({ rows: [], totalDebit: dec(0), totalCredit: dec(0) }).columns).toEqual([...TRIAL_BALANCE_COLUMNS]);
    expect(generalLedgerTable({ from: 'a', to: 'b', opening: '0', lines: [], closing: '0' }).columns).toEqual([...GENERAL_LEDGER_COLUMNS]);
  });
});
