import { describe, expect, it } from 'vitest';
import { dec, money, ZERO } from '../../common/money';
import { financeYearOf } from '../../common/finance-year';
import {
  GOLDEN_ACCOUNTS,
  GOLDEN_ACCOUNTS_WITH_OCI,
  GOLDEN_ALL_ENTRIES,
  GOLDEN_AUGUST,
  GOLDEN_BAD_CHART,
  GOLDEN_COMPARE,
  GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN,
  GOLDEN_ENTRIES,
  GOLDEN_F1_TABLE,
  GOLDEN_FINANCE_YEAR_START_MONTH,
  GOLDEN_G6_REVERSAL,
  GOLDEN_JUL_AUG,
  GOLDEN_JULY,
  GOLDEN_MARK_FINAL,
  GOLDEN_OCI_ADDON,
  GOLDEN_OCI_ENTRY,
  GOLDEN_REPORTS,
  GOLDEN_REVERSAL_JULY,
  GOLDEN_UNPOSTED_ENTRY,
  GOLDEN_USD,
  GOLDEN_WINDOWS,
  MARK_FINAL_ENTRIES,
  goldenF1Figures,
  type ExpectedLines,
  type ExpectedSet,
  type GoldenEntry,
} from './golden-fixtures';
import { figuresOfEntries } from './figures-from-lines.testkit';

const sumStrings = (values: string[]) => values.reduce((total, v) => total.plus(v), ZERO);
const amountOf = (lines: ExpectedLines, label: string) => lines.find(([l]) => l === label)?.[1] ?? '';

describe('the golden entries are what the design table says', () => {
  it('there are 18 hand-worked entries: G1 to G18', () => {
    expect(GOLDEN_ALL_ENTRIES).toHaveLength(18);
    expect(GOLDEN_ALL_ENTRIES.map((e) => e.id).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))).toEqual(Array.from({ length: 18 }, (_, i) => `G${i + 1}`));
  });

  it('the base set has 17 entries and no G17 (the add-on)', () => {
    expect(GOLDEN_ENTRIES).toHaveLength(17);
    expect(GOLDEN_ENTRIES.some((e) => e.id === 'G17')).toBe(false);
    expect(GOLDEN_OCI_ENTRY.id).toBe('G17');
  });

  it('G7 and the two mark-final payrolls are payroll entries; G12 and G18 are revaluations', () => {
    const byId = new Map(GOLDEN_ALL_ENTRIES.map((e) => [e.id, e]));
    expect(byId.get('G7')?.source).toBe('payroll');
    expect(byId.get('G12')?.source).toBe('revaluation');
    expect(byId.get('G18')?.source).toBe('revaluation');
    expect(MARK_FINAL_ENTRIES.filter((e) => e.source === 'payroll').map((e) => e.id)).toEqual(['M2', 'M4']);
  });

  const everyEntry: GoldenEntry[] = [...GOLDEN_ALL_ENTRIES, GOLDEN_UNPOSTED_ENTRY, GOLDEN_G6_REVERSAL, ...MARK_FINAL_ENTRIES];

  it('every entry balances to the paisa and every line has exactly one side', () => {
    for (const e of everyEntry) {
      const debit = sumStrings(e.lines.map((l) => l.debit ?? '0'));
      const credit = sumStrings(e.lines.map((l) => l.credit ?? '0'));
      expect(debit.toFixed(2), e.id).toBe(credit.toFixed(2));
      expect(debit.gt(0), e.id).toBe(true);
      for (const l of e.lines) expect(Boolean(l.debit) !== Boolean(l.credit), `${e.id} ${l.code}`).toBe(true);
    }
  });

  it('every line uses an account of the chart', () => {
    const codes = new Set(GOLDEN_ACCOUNTS_WITH_OCI.map((a) => a.code));
    for (const e of everyEntry) for (const l of e.lines) expect(codes.has(l.code), `${e.id} ${l.code}`).toBe(true);
  });

  it('G4 is USD 1,000.00 at the rate 278 on both sides', () => {
    const g4 = GOLDEN_ENTRIES.find((e) => e.id === 'G4')!;
    expect(g4.usdRate).toBe('278');
    for (const l of g4.lines) expect(dec(l.usd).times(g4.usdRate!).toFixed(2)).toBe(dec(l.debit ?? l.credit).toFixed(2));
  });

  it('the two revaluations bring the USD account to rate times its USD balance', () => {
    const g12 = GOLDEN_ENTRIES.find((e) => e.id === 'G12')!;
    const g18 = GOLDEN_ENTRIES.find((e) => e.id === 'G18')!;
    // USD 1,000.00 booked at 278 = 278,000.00; at 280.50 it is 280,500.00 (difference 2,500.00); at 281.00 it is 281,000.00 (difference 500.00).
    expect(dec('1000').times(g12.rateToSave!.rate).minus('278000').toFixed(2)).toBe(g12.lines[0].debit);
    expect(dec('1000').times(g18.rateToSave!.rate).minus('280500').toFixed(2)).toBe(g18.lines[0].debit);
  });

  it('the unposted entry is Dr 5200 / Cr 1100 9,999.00 on 2026-08-12, and the reversal of G6 is dated 2026-07-16', () => {
    expect(GOLDEN_UNPOSTED_ENTRY).toMatchObject({ date: '2026-08-12', lines: [{ code: '5200', debit: '9999.00' }, { code: '1100', credit: '9999.00' }] });
    expect(GOLDEN_G6_REVERSAL).toMatchObject({ date: '2026-07-16', reverses: 'G6' });
    const g6 = GOLDEN_ENTRIES.find((e) => e.id === 'G6')!;
    expect(GOLDEN_G6_REVERSAL.lines.map((l) => [l.code, l.debit ?? null, l.credit ?? null])).toEqual([
      ['2100', '60000.00', null],
      ['5200', null, '60000.00'],
    ]);
    expect(g6.lines.map((l) => [l.code, l.debit ?? null, l.credit ?? null])).toEqual([
      ['5200', '60000.00', null],
      ['2100', null, '60000.00'],
    ]);
  });
});

describe('the windows', () => {
  it('start the finance year in July and carry the finance year of their end day', () => {
    expect(GOLDEN_FINANCE_YEAR_START_MONTH).toBe(7);
    for (const [name, w] of Object.entries(GOLDEN_WINDOWS)) {
      expect(w.fyStartMonth, name).toBe(7);
      expect(w.fyStart, name).toBe(financeYearOf(w.to, 7).from);
      expect(w.from <= w.to, name).toBe(true);
    }
  });

  it('the previous period of 1 Jul to 31 Aug is 1 May to 30 Jun, in the old finance year', () => {
    expect(GOLDEN_WINDOWS.previousOfJulAug).toMatchObject({ from: '2026-05-01', to: '2026-06-30', fyStart: '2025-07-01' });
  });
});

describe('fixture F1 (the hand table of the design) agrees with the entries', () => {
  const computed = figuresOfEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS, GOLDEN_WINDOWS.julAug);
  const typed = goldenF1Figures();

  it('the same accounts have figures', () => {
    expect(computed.map((f) => f.accountId).sort()).toEqual(typed.map((f) => f.accountId).sort());
  });

  it('every figure of every account equals the typed table', () => {
    for (const f of typed) {
      const c = computed.find((x) => x.accountId === f.accountId)!;
      for (const key of ['beforeFrom', 'inPeriod', 'uptoTo', 'beforeFy', 'fyToDate', 'fxOnCash'] as const) {
        expect(c[key].toFixed(2), `${f.accountId} ${key}`).toBe(f[key].toFixed(2));
      }
      expect(c.foreign === null ? null : c.foreign.toFixed(2), `${f.accountId} foreign`).toBe(f.foreign === null ? null : f.foreign.toFixed(2));
    }
  });

  it('each of beforeFrom, inPeriod, uptoTo, beforeFy and fyToDate sums to zero over all accounts', () => {
    for (const col of [0, 1, 2, 3, 4]) expect(sumStrings(Object.values(GOLDEN_F1_TABLE).map((r) => r[col] as string)).toFixed(2), `column ${col}`).toBe('0.00');
  });

  it('only the USD account has a foreign balance, USD 1,000.00', () => {
    expect(typed.filter((f) => f.foreign !== null).map((f) => [f.accountId, f.foreign!.toFixed(2)])).toEqual([['acc-1110', '1000.00']]);
  });

  it('only the USD bank account has exchange gains on cash', () => {
    expect(typed.filter((f) => !f.fxOnCash.isZero()).map((f) => [f.accountId, f.fxOnCash.toFixed(2)])).toEqual([['acc-1110', '3000.00']]);
  });
});

describe('the expected constants add up (a typing error in a fixture shows here)', () => {
  const sets: Array<[string, ExpectedSet]> = [
    ['1 Jul to 31 Aug', GOLDEN_JUL_AUG],
    ['July', GOLDEN_JULY],
    ['Sep to Oct (mark final)', GOLDEN_MARK_FINAL],
  ];

  for (const [name, set] of sets) {
    describe(name, () => {
      const bs = set.balanceSheet;
      const lines = (section: ExpectedLines) => section.slice(0, -1).map(([, amount]) => amount);

      it('the balance-sheet totals equal their lines', () => {
        expect(sumStrings(lines(bs.assets)).toFixed(2)).toBe(bs.totals.assets);
        expect(amountOf(bs.assets, 'Total assets')).toBe(bs.totals.assets);
        expect(sumStrings(lines(bs.liabilities)).toFixed(2)).toBe(bs.totals.liabilities);
        expect(sumStrings(bs.equity.filter(([l]) => !l.startsWith('Total')).map(([, a]) => a)).toFixed(2)).toBe(bs.totals.equity);
        expect(dec(bs.totals.liabilities).plus(bs.totals.equity).toFixed(2)).toBe(bs.totals.liabilitiesAndEquity);
        expect(bs.totals.assets).toBe(bs.totals.liabilitiesAndEquity);
      });

      it('the income statement adds up', () => {
        const is = set.income;
        expect(dec(is.totals.revenue).minus(is.totals.operatingExpenses).toFixed(2)).toBe(is.totals.operatingProfit);
        expect(dec(is.totals.operatingProfit).plus(is.totals.otherIncome).minus(is.totals.otherCosts).toFixed(2)).toBe(is.totals.netProfit);
        expect(dec(is.totals.operatingExpenses).plus(is.totals.otherCosts).minus(is.totals.otherIncome).toFixed(2)).toBe(is.totals.expensesNetOfOtherIncome);
        expect(amountOf(is.other, 'Net profit for the period')).toBe(is.totals.netProfit);
        expect(amountOf(is.operatingExpenses, 'Operating profit')).toBe(is.totals.operatingProfit);
        expect(amountOf(is.revenue, 'Total revenue')).toBe(is.totals.revenue);
        expect(sumStrings(is.operatingExpenses.filter(([l]) => !l.startsWith('Total') && l !== 'Operating profit').map(([, a]) => a)).toFixed(2)).toBe(dec(is.totals.operatingExpenses).negated().toFixed(2));
        expect(bs.totals.currentYearProfit).toBe(is.totals.netProfit);
      });

      it('comprehensive income adds up', () => {
        const ci = set.comprehensive;
        expect(sumStrings(ci.profitOrLoss.map(([, a]) => a).slice(0, 2)).toFixed(2)).toBe(ci.totals.netProfit);
        expect(dec(ci.totals.netProfit).plus(ci.totals.oci).toFixed(2)).toBe(ci.totals.totalComprehensiveIncome);
        expect(ci.totals.netProfit).toBe(set.income.totals.netProfit);
      });

      it('the trial balance totals equal their rows and each other', () => {
        const tb = set.trialBalance;
        expect(sumStrings(tb.rows.map(([, d]) => d ?? '0')).toFixed(2)).toBe(tb.totalDebit);
        expect(sumStrings(tb.rows.map(([, , c]) => c ?? '0')).toFixed(2)).toBe(tb.totalCredit);
        expect(tb.totalDebit).toBe(tb.totalCredit);
      });

      it('the cash flow adds up and ends where the balance sheet cash is', () => {
        const cf = set.cashFlow;
        const op = cf.operating;
        expect(sumStrings([op.profit, op.depreciation, op.fxAdjustment, op.oci, ...op.workingCapital.map(([, a]) => a)]).toFixed(2)).toBe(op.net);
        expect(sumStrings(cf.investing.lines.map(([, a]) => a)).toFixed(2)).toBe(cf.investing.net);
        expect(sumStrings(cf.financing.lines.map(([, a]) => a)).toFixed(2)).toBe(cf.financing.net);
        expect(sumStrings([op.net, cf.investing.net, cf.financing.net, cf.fxEffect]).toFixed(2)).toBe(cf.netChange);
        expect(dec(cf.start).plus(cf.netChange).toFixed(2)).toBe(cf.end);
        expect(cf.end).toBe(bs.totals.cash);
        expect(op.profit).toBe(set.income.totals.netProfit);
        expect(dec(op.fxAdjustment).plus(cf.fxEffect).toFixed(2)).toBe('0.00');
      });

      it('the equity statement adds up and ends at the balance-sheet equity', () => {
        const eq = set.equity;
        expect(dec(eq.profit).plus(eq.oci).toFixed(2)).toBe(eq.totalComprehensiveIncome);
        expect(sumStrings([eq.start, eq.totalComprehensiveIncome, eq.sharesIssued, eq.dividends, eq.other]).toFixed(2)).toBe(eq.end);
        expect(eq.end).toBe(bs.totals.equity);
        expect(eq.profit).toBe(set.income.totals.netProfit);
      });

      it('the six checks are in order, exact, and pass', () => {
        expect(set.checks.map((c) => c.label)).toEqual([
          'Assets must equal liabilities plus equity',
          'Profit must equal the current-year profit in equity',
          'Closing cash must equal cash and bank on the balance sheet',
          'Closing equity must equal equity on the balance sheet',
          'Net profit must match the income statement',
          'Total debits must equal total credits',
        ]);
        for (const c of set.checks) {
          expect(c.left.amount, c.label).toBe(c.right.amount);
          expect(c.pass, c.label).toBe(true);
        }
        expect(set.checks[0].left.amount).toBe(bs.totals.assets);
        expect(set.checks[2].left.amount).toBe(set.cashFlow.end);
        expect(set.checks[3].left.amount).toBe(set.equity.end);
        expect(set.checks[5].left.amount).toBe(set.trialBalance.totalDebit);
      });
    });
  }

  it('the figures printed in the design for the base set', () => {
    expect(GOLDEN_JUL_AUG.balanceSheet.totals).toMatchObject({ assets: '2468500.00', liabilities: '510000.00', equity: '1958500.00' });
    expect(GOLDEN_JUL_AUG.income.totals.netProfit).toBe('408500.00');
    expect(GOLDEN_JUL_AUG.cashFlow.end).toBe('1876000.00');
    expect(GOLDEN_JUL_AUG.equity.end).toBe('1958500.00');
    expect(GOLDEN_JUL_AUG.trialBalance.totalDebit).toBe('2798500.00');
    expect(GOLDEN_JULY.balanceSheet.totals).toMatchObject({ assets: '2383000.00', liabilities: '570000.00', equity: '1813000.00' });
    expect(GOLDEN_JULY.cashFlow).toMatchObject({ netChange: '690500.00', end: '1790500.00' });
    expect(GOLDEN_JULY.cashFlow.operating.net).toBe('338000.00');
  });

  it('August alone: net profit is the two-month profit minus July (the -101.1% example)', () => {
    expect(dec(GOLDEN_JUL_AUG.income.totals.netProfit).minus(GOLDEN_JULY.income.totals.netProfit).toFixed(2)).toBe(GOLDEN_AUGUST.netProfit);
  });

  it('the reversal of G6 moves 60,000.00 of cost out of July', () => {
    expect(dec(GOLDEN_JULY.income.totals.netProfit).plus('60000').toFixed(2)).toBe(GOLDEN_REVERSAL_JULY.netProfit);
    expect(dec(GOLDEN_JULY.balanceSheet.totals.liabilities).minus('60000').toFixed(2)).toBe(GOLDEN_REVERSAL_JULY.liabilities);
    expect(dec(GOLDEN_JULY.balanceSheet.totals.equity).plus('60000').toFixed(2)).toBe(GOLDEN_REVERSAL_JULY.equity);
    expect(GOLDEN_REVERSAL_JULY.assets).toBe(GOLDEN_JULY.balanceSheet.totals.assets);
  });

  it('the OCI add-on: assets, equity, comprehensive income and the cash flow move as designed', () => {
    const base = GOLDEN_JUL_AUG;
    expect(dec(base.balanceSheet.totals.assets).plus('20000').toFixed(2)).toBe(GOLDEN_OCI_ADDON.balanceSheet.assets);
    expect(dec(base.balanceSheet.totals.equity).plus('20000').toFixed(2)).toBe(GOLDEN_OCI_ADDON.balanceSheet.equity);
    expect(dec(base.comprehensive.totals.netProfit).plus('20000').toFixed(2)).toBe(GOLDEN_OCI_ADDON.comprehensive.totalComprehensiveIncome);
    expect(dec(base.equity.end).plus('20000').toFixed(2)).toBe(GOLDEN_OCI_ADDON.equity.end);
    const cf = GOLDEN_OCI_ADDON.cashFlow;
    expect(dec(base.cashFlow.operating.net).plus(cf.oci).toFixed(2)).toBe(cf.operating);
    expect(dec(cf.operating).plus(cf.investing).plus(cf.financing).plus('3000').toFixed(2)).toBe(cf.netChange);
    expect(cf.netChange).toBe(base.cashFlow.netChange);
    expect(GOLDEN_ACCOUNTS_WITH_OCI.find((a) => a.code === '3500')).toMatchObject({ group: 'equity', isOci: true });
  });

  it('the bad chart: without the role of 2500 the financing loses 500,000.00 and the closing cash falls short', () => {
    const base = GOLDEN_JUL_AUG.cashFlow;
    expect(dec(base.financing.net).minus('500000').toFixed(2)).toBe(GOLDEN_BAD_CHART.cashFlow.financing);
    expect(dec(base.netChange).minus('500000').toFixed(2)).toBe(GOLDEN_BAD_CHART.cashFlow.netChange);
    expect(dec(base.start).plus(GOLDEN_BAD_CHART.cashFlow.netChange).toFixed(2)).toBe(GOLDEN_BAD_CHART.cashFlow.end);
    expect(GOLDEN_BAD_CHART.check3).toEqual({ left: GOLDEN_BAD_CHART.cashFlow.end, right: GOLDEN_JUL_AUG.balanceSheet.totals.cash, pass: false });
    expect(GOLDEN_ACCOUNTS.find((a) => a.code === GOLDEN_BAD_CHART.code)?.name).toBe('Loans');
  });

  it('the mark-final dataset: net profit 40,000.00 and equity 540,000.00', () => {
    expect(GOLDEN_MARK_FINAL.income.totals.netProfit).toBe('40000.00');
    expect(GOLDEN_MARK_FINAL.balanceSheet.totals.equity).toBe('540000.00');
    expect(GOLDEN_MARK_FINAL.cashFlow.operating.net).toBe('100000.00');
    expect(GOLDEN_MARK_FINAL.cashFlow.financing.net).toBe('500000.00');
  });

  it('the balance sheet at 30 Jun 2026 (the compare column)', () => {
    const c = GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN;
    expect(c.totals.assets).toBe('1400000.00');
    expect(GOLDEN_COMPARE.changePercent[0]).toMatchObject({ current: GOLDEN_JUL_AUG.balanceSheet.totals.assets, previous: c.totals.assets });
    expect(sumStrings(c.equity.filter(([l]) => !l.startsWith('Total')).map(([, a]) => a)).toFixed(2)).toBe(c.totals.equity);
    expect(dec(c.totals.liabilities).plus(c.totals.equity).toFixed(2)).toBe(c.totals.assets);
    expect(c.totals.currentYearProfit).toBe('100000.00');
  });

  it('the change percents of the design are right to one decimal', () => {
    for (const { current, previous, percent } of GOLDEN_COMPARE.changePercent) {
      if (percent === null) {
        expect(dec(previous).isZero()).toBe(true);
        continue;
      }
      const value = dec(current).minus(previous).div(dec(previous).abs()).times(100).toDecimalPlaces(1);
      expect(`${value.gte(0) ? '+' : '-'}${value.abs().toFixed(1)}%`).toBe(percent);
    }
  });

  it('the previous periods have the same length in whole months, or in days', () => {
    expect(GOLDEN_COMPARE.previousPeriods).toHaveLength(4);
    const last = GOLDEN_COMPARE.previousPeriods[3];
    expect(last.previous.to).toBe('2026-10-31');
    expect((Date.parse(last.to) - Date.parse(last.from)) / 86_400_000).toBe((Date.parse(last.previous.to) - Date.parse(last.previous.from)) / 86_400_000);
  });

  it('USD at 281.00: each total is the PKR total divided by the rate, rounded once', () => {
    const rate = dec(GOLDEN_USD.rate);
    const totals = GOLDEN_JUL_AUG.balanceSheet.totals;
    expect(dec(totals.assets).div(rate).toDecimalPlaces(2).toFixed(2)).toBe(GOLDEN_USD.balanceSheet.assets);
    expect(dec(totals.liabilities).div(rate).toDecimalPlaces(2).toFixed(2)).toBe(GOLDEN_USD.balanceSheet.liabilities);
    expect(dec(totals.equity).div(rate).toDecimalPlaces(2).toFixed(2)).toBe(GOLDEN_USD.balanceSheet.equity);
    expect(dec(GOLDEN_USD.balanceSheet.liabilities).plus(GOLDEN_USD.balanceSheet.equity).toFixed(2)).toBe(GOLDEN_USD.balanceSheet.assets);
  });

  it('the report constants: profit by project adds up to the net profit; tax payable rolls forward', () => {
    expect(sumStrings(GOLDEN_REPORTS.profitByProject.map((p) => p.profit)).toFixed(2)).toBe(GOLDEN_REPORTS.profitByProjectTotal);
    expect(GOLDEN_REPORTS.profitByProjectTotal).toBe(GOLDEN_JUL_AUG.income.totals.netProfit);
    for (const p of GOLDEN_REPORTS.profitByProject) expect(dec(p.revenue).minus(p.costs).toFixed(2), p.project).toBe(p.profit);
    const t = GOLDEN_REPORTS.taxPayable;
    expect(dec(t.opening).plus(t.added).minus(t.paid).toFixed(2)).toBe(t.closing);
    const a = GOLDEN_REPORTS.agingExample;
    expect(sumStrings(a.invoices.map((i) => i.amount)).toFixed(2)).toBe(a.row.total);
    expect(money(a.row.total)).toBe('150000.00');
  });
});
