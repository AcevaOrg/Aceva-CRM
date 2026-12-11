import { describe, expect, it } from 'vitest';
import {
  DEMO_ACCOUNT_CODES,
  DEMO_FIRST_DAY,
  buildDemoFinancePlan,
  demoAging,
  demoFigures,
  demoMoment,
  demoPrerequisiteProblems,
  type DemoEntry,
  type DemoPrerequisites,
} from '../../../prisma/seed-demo-finance';
import { DEV_CHART } from '../../../prisma/seed-cycle3';

/**
 * The demo books (prisma/seed-demo-finance.ts), without a database: every entry balances, no date is in the future, the plan is the
 * same for the same day, every amount is a PKR amount with two decimals (the one USD invoice carries its rate), the figures the
 * header promises are what plain sums give, and the four age groups of unpaid invoices are filled.
 */
const TODAY = '2026-11-24';
const HISTORY_END = '2026-10-31';
const plan = buildDemoFinancePlan(TODAY);
const TWO_DECIMALS = /^\d+\.\d{2}$/;
const SIX_DECIMALS = /^\d+\.\d{6}$/;

const cents = (amount: string): bigint => BigInt(amount.replace('.', ''));
const fmt = (c: bigint): string => `${c < 0n ? '-' : ''}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`;

describe('buildDemoFinancePlan: shape', () => {
  it('has 37 entries: 36 posted and exactly ONE waiting for approval, with fixed references demo-001 to demo-037', () => {
    expect(plan.entries).toHaveLength(37);
    expect(plan.entries.map((e) => e.ref)).toEqual(Array.from({ length: 37 }, (_, i) => `demo-${String(i + 1).padStart(3, '0')}`));
    expect(plan.entries.filter((e) => e.state === 'pending').map((e) => e.ref)).toEqual(['demo-037']);
    expect(plan.entries.filter((e) => e.state === 'posted')).toHaveLength(36);
  });

  it('every entry balances: debits equal credits in the entry currency and in PKR, and the total is the PKR debits', () => {
    for (const e of plan.entries) {
      expect(e.lines.length, e.ref).toBeGreaterThanOrEqual(2);
      const total = (pick: (l: DemoEntry['lines'][number]) => string) => e.lines.reduce((s, l) => s + cents(pick(l)), 0n);
      expect(total((l) => l.debit), `${e.ref} debit = credit`).toBe(total((l) => l.credit));
      expect(total((l) => l.baseDebit), `${e.ref} base debit = base credit`).toBe(total((l) => l.baseCredit));
      expect(fmt(total((l) => l.baseDebit)), `${e.ref} total`).toBe(e.totalBase);
      expect(cents(e.totalBase), e.ref).toBeGreaterThan(0n);
      for (const l of e.lines) expect((cents(l.debit) > 0n) !== (cents(l.credit) > 0n), `${e.ref} a line has one side`).toBe(true);
    }
  });

  it('every amount is a 2-decimal string and every rate a 6-decimal string; only ONE entry, invoice and rate are USD', () => {
    for (const e of plan.entries) {
      expect(e.exchangeRate).toMatch(SIX_DECIMALS);
      for (const l of e.lines) for (const a of [l.debit, l.credit, l.baseDebit, l.baseCredit]) expect(a, e.ref).toMatch(TWO_DECIMALS);
    }
    for (const i of plan.invoices) for (const a of [i.total, ...i.lines.flatMap((l) => [l.quantity, l.unitPrice, l.amount])]) expect(a, i.key).toMatch(TWO_DECIMALS);
    for (const b of plan.bills) expect(b.total).toMatch(TWO_DECIMALS);
    for (const p of plan.payments) expect([p.amount, ...p.allocations.map((a) => a.amount)].every((a) => TWO_DECIMALS.test(a)), p.key).toBe(true);

    const usd = plan.entries.filter((e) => e.currency === 'USD');
    expect(usd.map((e) => e.ref)).toEqual(['demo-022']);
    expect(plan.invoices.filter((i) => i.currency === 'USD').map((i) => i.key)).toEqual(['I6']);
    expect(plan.bills.every((b) => b.currency === 'PKR')).toBe(true);
    expect(plan.payments.every((p) => p.currency === 'PKR')).toBe(true);
    expect(plan.entries.filter((e) => e.currency === 'PKR').every((e) => e.exchangeRate === '1.000000')).toBe(true);
  });

  it('the USD invoice is USD 2,500.00 booked at the ONE saved rate 280.000000, worth PKR 700,000.00', () => {
    const [entry] = plan.entries.filter((e) => e.currency === 'USD');
    const invoice = plan.invoices.find((i) => i.key === 'I6')!;
    expect(plan.usdRate).toEqual({ currency: 'USD', date: '2026-09-20', rate: '280.000000', source: 'Demo data' });
    expect([entry.date, entry.exchangeRate, entry.totalBase]).toEqual([plan.usdRate.date, plan.usdRate.rate, '700000.00']);
    expect([invoice.issueDate, invoice.exchangeRate, invoice.total, invoice.currency]).toEqual([plan.usdRate.date, plan.usdRate.rate, '2500.00', 'USD']);
    expect(entry.lines.map((l) => [l.account, l.debit, l.credit, l.baseDebit, l.baseCredit])).toEqual([
      ['1200', '2500.00', '0.00', '700000.00', '0.00'],
      ['4100', '0.00', '2500.00', '0.00', '700000.00'],
    ]);
  });

  it('uses only accounts of the development chart that carry a statement role, and the parties and projects it names exist', () => {
    const chart = new Map(DEV_CHART.map((a) => [a.code, a]));
    const used = new Set(plan.entries.flatMap((e) => e.lines.map((l) => l.account)));
    for (const code of used) {
      expect(DEMO_ACCOUNT_CODES, code).toContain(code);
      expect(chart.get(code)?.statementRole, code).toBeTruthy();
    }
    expect(plan.entries.flatMap((e) => e.lines).every((l) => l.party === null || plan.parties.some((p) => p.key === l.party))).toBe(true);
    expect(plan.entries.every((e) => e.project === null || plan.projects.some((p) => p.code === e.project))).toBe(true);
    expect(plan.projects.map((p) => p.code)).toEqual(['DEMO-WEB', 'DEMO-APP']);
    expect(plan.parties.filter((p) => p.kind === 'client').map((p) => p.name)).toEqual(['Lakeview Logistics', 'Northgate Retail', 'Harbor Analytics']);
  });

  it('the four salary entries are payroll entries (so the month-close item "payroll posted" is met for July to October), the rest manual', () => {
    expect(plan.entries.filter((e) => e.source === 'payroll').map((e) => [e.ref, e.date])).toEqual([
      ['demo-008', '2026-07-28'],
      ['demo-016', '2026-08-28'],
      ['demo-023', '2026-09-28'],
      ['demo-031', '2026-10-28'],
    ]);
    expect(plan.entries.filter((e) => e.source === 'manual')).toHaveLength(33);
  });

  it('documents and entries agree: every invoice, bill and payment has its entry, every allocation names a document and never exceeds it', () => {
    const refs = new Set(plan.entries.map((e) => e.ref));
    for (const d of [...plan.invoices, ...plan.bills, ...plan.payments]) expect(refs.has(d.entry), d.key).toBe(true);
    expect(plan.invoices).toHaveLength(9);
    expect(plan.bills).toHaveLength(3);
    expect(plan.payments).toHaveLength(7);
    for (const p of plan.payments) {
      expect(p.allocations.reduce((s, a) => s + cents(a.amount), 0n), p.key).toBe(cents(p.amount));
      for (const a of p.allocations) {
        const doc = a.invoice ? plan.invoices.find((i) => i.key === a.invoice) : plan.bills.find((b) => b.key === a.bill);
        expect(doc, `${p.key} allocation`).toBeTruthy();
        expect(p.direction, `${p.key} direction`).toBe(a.invoice ? 'received' : 'made');
      }
    }
    for (const doc of [...plan.invoices.map((i) => ({ key: i.key, total: i.total, kind: 'invoice' as const })), ...plan.bills.map((b) => ({ key: b.key, total: b.total, kind: 'bill' as const }))]) {
      const paid = plan.payments.flatMap((p) => p.allocations).filter((a) => (doc.kind === 'invoice' ? a.invoice : a.bill) === doc.key).reduce((s, a) => s + cents(a.amount), 0n);
      expect(paid, `${doc.key} is not over-paid`).toBeLessThanOrEqual(cents(doc.total));
    }
  });

  it('two invoices are part paid and two bills are left to pay', () => {
    const paidOf = (key: string) => plan.payments.flatMap((p) => p.allocations).filter((a) => a.invoice === key).reduce((s, a) => s + cents(a.amount), 0n);
    const part = plan.invoices.filter((i) => paidOf(i.key) > 0n && paidOf(i.key) < cents(i.total));
    expect(part.map((i) => [i.key, i.issueDate, fmt(paidOf(i.key)), fmt(cents(i.total) - paidOf(i.key))])).toEqual([
      ['I2', '2026-07-20', '200000.00', '300000.00'],
      ['I5', '2026-09-15', '300000.00', '500000.00'],
    ]);
    const billPaid = (key: string) => plan.payments.flatMap((p) => p.allocations).filter((a) => a.bill === key).reduce((s, a) => s + cents(a.amount), 0n);
    expect(plan.bills.filter((b) => billPaid(b.key) < cents(b.total)).map((b) => [b.key, b.dueDate])).toEqual([
      ['B1', '2026-11-19'],
      ['B2', '2026-12-09'],
    ]);
  });
});

describe('buildDemoFinancePlan: dates', () => {
  const todays = ['2026-11-01', '2026-11-02', '2026-11-12', '2026-11-24', '2026-11-30', '2026-12-01', '2026-12-31', '2027-01-15', '2027-02-28', '2027-07-04', '2028-02-29', '2030-12-31'];

  it('no date of the plan (entries, invoices, bills, payments, the rate) is later than today, for 12 different days', () => {
    for (const today of todays) {
      const p = buildDemoFinancePlan(today);
      const dates = [
        ...p.entries.map((e) => e.date),
        ...p.invoices.map((i) => i.issueDate),
        ...p.bills.map((b) => b.billDate),
        ...p.payments.map((x) => x.paymentDate),
        p.usdRate.date,
      ];
      for (const d of dates) expect(d <= today, `${d} is after ${today}`).toBe(true);
      // only the due dates may follow today (they are dates the money is expected, not events)
      expect(p.invoices.every((i) => i.dueDate > i.issueDate)).toBe(true);
    }
  });

  it('the history is fixed (30 Jun to 28 Oct 2026) and the six entries of the current month follow today, in the month of today', () => {
    for (const today of todays) {
      const p = buildDemoFinancePlan(today);
      expect(p.entries.slice(0, 31)).toEqual(plan.entries.slice(0, 31));
      expect(p.entries.slice(0, 31).every((e) => e.date <= HISTORY_END)).toBe(true);
      const current = p.entries.slice(31);
      expect(current.map((e) => e.ref)).toEqual(['demo-032', 'demo-033', 'demo-034', 'demo-035', 'demo-036', 'demo-037']);
      expect(current.length, `${today}: 5 to 6 entries in the current month`).toBeGreaterThanOrEqual(5);
      expect(current.length).toBeLessThanOrEqual(6);
      expect(current.every((e) => e.date.slice(0, 7) === today.slice(0, 7))).toBe(true);
      expect(current.every((e) => e.date >= `${today.slice(0, 7)}-01`)).toBe(true);
    }
    expect(plan.entries.slice(31).map((e) => e.date)).toEqual(['2026-11-03', '2026-11-09', '2026-11-12', '2026-11-15', '2026-11-18', '2026-11-20']);
    expect(buildDemoFinancePlan('2026-11-02').entries.slice(31).map((e) => e.date)).toEqual(Array(6).fill('2026-11-02'));
  });

  it('the plan is the same for the same day, and the history entries are in date order', () => {
    expect(buildDemoFinancePlan(TODAY)).toEqual(plan);
    expect(JSON.stringify(buildDemoFinancePlan('2026-12-31'))).toBe(JSON.stringify(buildDemoFinancePlan('2026-12-31')));
    const history = plan.entries.slice(0, 31).map((e) => e.date);
    expect([...history].sort()).toEqual(history);
    expect(history[0]).toBe('2026-06-30');
  });

  it('refuses a day before the books start and anything that is not a calendar day', () => {
    expect(DEMO_FIRST_DAY).toBe('2026-11-01');
    expect(() => buildDemoFinancePlan('2026-10-31')).toThrow(/start on 2026-11-01/);
    for (const bad of ['', '2026-11-31', '2027-02-29', '24-11-2026', '2026-1-1', 'today', '2026-13-01']) expect(() => buildDemoFinancePlan(bad), bad).toThrow(/not a day/);
  });
});

describe('demoMoment: the time a row of a demo entry is stamped with', () => {
  const noon = Date.parse('2026-11-24T07:00:00.000Z'); // 12:00 in Pakistan

  it('is the entry\'s own day and time (Pakistan time is UTC+5) when that is already past', () => {
    expect(demoMoment('2026-07-10', 10 * 60, noon).toISOString()).toBe('2026-07-10T05:00:00.000Z');
    expect(demoMoment('2026-07-10', 15 * 60, noon).toISOString()).toBe('2026-07-10T10:00:00.000Z');
    expect(demoMoment('2026-11-24', 10 * 60, noon).toISOString()).toBe('2026-11-24T05:00:00.000Z');
  });

  it('is never later than now: an entry dated today is stamped now when its time of day has not come yet', () => {
    expect(demoMoment('2026-11-24', 15 * 60, noon).getTime()).toBe(noon);
    expect(demoMoment('2026-11-25', 10 * 60, noon).getTime()).toBe(noon);
  });
});

describe('what the books add up to (the figures quoted in the header of seed-demo-finance.ts)', () => {
  const f = plan.expected.figures;

  it('revenue, expenses and profit by month', () => {
    expect(f.months).toEqual([
      { month: '2026-07', revenue: '1200000.00', expenses: '950000.00', profit: '250000.00' },
      { month: '2026-08', revenue: '1300000.00', expenses: '1030000.00', profit: '270000.00' },
      { month: '2026-09', revenue: '1500000.00', expenses: '950000.00', profit: '550000.00' },
      { month: '2026-10', revenue: '1250000.00', expenses: '1035000.00', profit: '215000.00' },
      { month: '2026-11', revenue: '600000.00', expenses: '195000.00', profit: '405000.00' },
    ]);
    expect([f.totals.revenue, f.totals.expenses, f.totals.profit]).toEqual(['5850000.00', '4160000.00', '1690000.00']);
  });

  it('balance sheet: cash 3,520,000, receivables 2,800,000, payables 130,000, loans 1,500,000, and both sides total 6,320,000', () => {
    expect(f.balances).toEqual({
      '1100': '3520000.00',
      '1200': '2800000.00',
      '2100': '130000.00',
      '2500': '1500000.00',
      '3100': '2000000.00',
      '3300': '1000000.00',
      '4100': '5850000.00',
      '5100': '3200000.00',
      '5200': '545000.00',
      '5300': '415000.00',
    });
    expect(f.totals).toMatchObject({ cash: '3520000.00', receivables: '2800000.00', payables: '130000.00', assets: '6320000.00', liabilities: '1630000.00', equityBooked: '3000000.00', equity: '4690000.00' });
    expect(f.totals.balanceSheetTotal).toBe('6320000.00');
    expect(f.totals.liabilitiesAndEquity).toBe('6320000.00');
    expect([f.entriesPosted, f.entriesPending]).toEqual([36, 1]);
  });

  it('the expected balance-sheet total equals an independent sum (by account number, in whole paisa, over the posted entries only)', () => {
    let assets = 0n;
    let claims = 0n; // liabilities + equity + (income - expenses)
    for (const e of plan.entries) {
      if (e.state !== 'posted') continue;
      for (const l of e.lines) {
        const dr = cents(l.baseDebit);
        const cr = cents(l.baseCredit);
        const kind = l.account[0];
        if (kind === '1') assets += dr - cr;
        else if (kind === '2' || kind === '3' || kind === '4') claims += cr - dr;
        else if (kind === '5') claims -= dr - cr;
        else throw new Error(`unexpected account ${l.account}`);
      }
    }
    expect(fmt(assets)).toBe(f.totals.balanceSheetTotal);
    expect(fmt(claims)).toBe(f.totals.liabilitiesAndEquity);
    expect(assets).toBe(claims);
  });

  it('the waiting entry changes no figure: with it approved the totals would move by exactly its amount', () => {
    const approved = plan.entries.map((e): DemoEntry => (e.ref === 'demo-037' ? { ...e, state: 'posted' } : e));
    const g = demoFigures(approved);
    expect([g.totals.cash, g.totals.expenses, g.totals.profit]).toEqual(['3280000.00', '4400000.00', '1450000.00']);
    expect(g.totals.assets).toBe('6080000.00');
  });

  it('profit by project adds up to the net profit: DEMO-WEB 3,370,000 + DEMO-APP 2,315,000 + no project -3,995,000 = 1,690,000', () => {
    const profit = new Map<string | null, bigint>();
    for (const e of plan.entries) {
      if (e.state !== 'posted') continue;
      for (const l of e.lines) {
        const kind = l.account[0];
        if (kind !== '4' && kind !== '5') continue;
        // income adds (credit minus debit), an expense subtracts (its debit makes this negative)
        profit.set(e.project, (profit.get(e.project) ?? 0n) + cents(l.baseCredit) - cents(l.baseDebit));
      }
    }
    expect(fmt(profit.get('DEMO-WEB')!)).toBe('3370000.00');
    expect(fmt(profit.get('DEMO-APP')!)).toBe('2315000.00');
    expect(fmt(profit.get(null)!)).toBe('-3995000.00');
    expect(fmt([...profit.values()].reduce((s, v) => s + v, 0n))).toBe(f.totals.profit);
  });

  it('unpaid invoices by age on 24 Nov 2026: 600,000 / 700,000 / 1,200,000 / 300,000 (one, one, two and one invoices), total 2,800,000 = the receivable', () => {
    const a = plan.expected.aging;
    expect(a).toEqual({
      asAt: TODAY,
      buckets: { d0_30: '600000.00', d31_60: '700000.00', d61_90: '1200000.00', d90_plus: '300000.00' },
      counts: { d0_30: 1, d31_60: 1, d61_90: 2, d90_plus: 1 },
      total: '2800000.00',
    });
    expect(a.total).toBe(f.totals.receivables);
  });

  it('all four age groups are filled on every day from 15 Nov to 14 Dec 2026, and the aging total is always the receivable', () => {
    for (let d = new Date('2026-11-15T00:00:00Z'); d <= new Date('2026-12-14T00:00:00Z'); d = new Date(d.getTime() + 86_400_000)) {
      const day = d.toISOString().slice(0, 10);
      const p = buildDemoFinancePlan(day);
      const a = demoAging(p, day);
      expect(Object.values(a.counts).every((n) => n >= 1), `${day}: ${JSON.stringify(a.counts)}`).toBe(true);
      expect(a.total, day).toBe(p.expected.figures.totals.receivables);
    }
  });

  it('a payment dated after the day is not paid yet, and an invoice issued after it does not exist yet', () => {
    const early = demoAging(plan, '2026-08-31');
    // 31 Aug: I2 (20 Jul, 200,000 paid only on 1 Sep so 500,000 open), I3 (12 Aug, 800,000 open), I4 (25 Aug, 500,000 open); I1 was paid on 8 Aug
    expect(early.total).toBe('1800000.00');
    expect(early.counts).toEqual({ d0_30: 2, d31_60: 1, d61_90: 0, d90_plus: 0 });
  });
});

describe('demoPrerequisiteProblems: the seeder stops with a clear message before writing anything', () => {
  const fine: DemoPrerequisites = {
    accounts: new Map(DEMO_ACCOUNT_CODES.map((c) => [c, { name: `Account ${c}`, archived: false, role: 'cash', hasChildren: false }])),
    financeFound: true,
    directorFound: true,
    settingsFound: true,
    closedMonths: [],
  };

  it('nothing is missing: no problem', () => {
    expect(demoPrerequisiteProblems(fine)).toEqual([]);
  });

  it('a missing chart, person, setting, role or open month is named', () => {
    const accounts = new Map(fine.accounts);
    accounts.delete('5300');
    accounts.set('1100', { name: 'Bank', archived: true, role: 'cash', hasChildren: false });
    accounts.set('2500', { name: 'Loans', archived: false, role: null, hasChildren: false });
    accounts.set('4100', { name: 'Income', archived: false, role: 'revenue', hasChildren: true });
    const problems = demoPrerequisiteProblems({ accounts, financeFound: false, directorFound: false, settingsFound: false, closedMonths: ['2026-07', '2026-08'] });
    expect(problems).toHaveLength(9);
    expect(problems.join('\n')).toMatch(/Account 5300 is not in the chart of accounts/);
    expect(problems.join('\n')).toMatch(/Account 1100 \(Bank\) is archived/);
    expect(problems.join('\n')).toMatch(/Account 2500 \(Loans\) has no statement role/);
    expect(problems.join('\n')).toMatch(/Account 4100 \(Income\) groups other accounts/);
    expect(problems.join('\n')).toMatch(/Finance \(ACV-0010\) is missing/);
    expect(problems.join('\n')).toMatch(/The Director \(ACV-0003\) is missing/);
    expect(problems.join('\n')).toMatch(/finance settings row is missing/);
    expect(problems.join('\n')).toMatch(/2026-07 is closed or waiting for its close approval/);
    expect(problems.join('\n')).toMatch(/2026-08 is closed/);
  });
});
