import { describe, expect, it } from 'vitest';
import { dec, money } from '../../common/money';
import { buildBalanceSheet } from './balance-sheet';
import { buildCashFlow, lowerFirstWord, type CashFlow } from './cash-flow';
import { figuresFromLines, lineFactsFromEntries, type EntryStatus } from './figures-from-lines.testkit';
import {
  GOLDEN_ACCOUNTS,
  GOLDEN_ACCOUNTS_WITH_OCI,
  GOLDEN_BAD_CHART,
  GOLDEN_ENTRIES,
  GOLDEN_G6_REVERSAL,
  GOLDEN_JUL_AUG,
  GOLDEN_JULY,
  GOLDEN_MARK_FINAL,
  GOLDEN_OCI_ADDON,
  GOLDEN_OCI_ENTRY,
  GOLDEN_REVERSAL_JULY,
  GOLDEN_UNPOSTED_ENTRY,
  GOLDEN_WINDOWS,
  MARK_FINAL_ENTRIES,
  goldenF1Figures,
  type ExpectedCashFlow,
  type GoldenEntry,
} from './golden-fixtures';
import { referenceCashFlow } from './statement-reference.testkit';
import { unmappedAccountWarnings } from './statement-checks';
import { acct, fig, goldenFigures, pairs, sectionNamed, withAccount } from './statement-test-helpers.testkit';
import type { AccountMeta, StatementSection, Window } from './statement-types';

const OPERATING = 'Operating activities';
const INVESTING = 'Investing activities';
const FINANCING = 'Financing activities';
const POSITION = 'Cash position';

/** [code, amount] of the per-account lines of a section (the depreciation, exchange and OCI lines have keys that start with `cf:`). */
const accountLines = (section: StatementSection): Array<[string, string]> => section.lines.filter((l) => l.key.startsWith('acc:')).map((l) => [l.code!, money(l.amount!)]);

/** A cash flow in the shape of the golden constants: figures by account code, totals as strings. */
function asExpected(cf: CashFlow): ExpectedCashFlow {
  const t = cf.totals;
  return {
    operating: {
      profit: money(t.profit),
      depreciation: money(t.depreciation),
      fxAdjustment: money(t.fxAdjustment),
      workingCapital: accountLines(sectionNamed(cf.sections, OPERATING)),
      oci: money(t.oci),
      net: money(t.operating),
    },
    investing: { lines: accountLines(sectionNamed(cf.sections, INVESTING)), net: money(t.investing) },
    financing: { lines: accountLines(sectionNamed(cf.sections, FINANCING)), net: money(t.financing) },
    fxEffect: money(t.fxEffect),
    netChange: money(t.netChange),
    start: money(t.start),
    end: money(t.end),
  };
}

/** The lines must add up to the subtotals and the position lines to the totals, whatever the data. */
function expectLinesAddUp(cf: CashFlow) {
  const sumOfLines = (title: string) =>
    sectionNamed(cf.sections, title)
      .lines.filter((l) => !l.isSubtotal && !l.isTotal)
      .reduce((total, l) => total.plus(l.amount!), dec(0));
  const amountOf = (title: string, key: string) => sectionNamed(cf.sections, title).lines.find((l) => l.key === key)!.amount!;
  expect(sumOfLines(OPERATING).equals(cf.totals.operating)).toBe(true);
  expect(sumOfLines(INVESTING).equals(cf.totals.investing)).toBe(true);
  expect(sumOfLines(FINANCING).equals(cf.totals.financing)).toBe(true);
  expect(amountOf(OPERATING, 'sub:operating').equals(cf.totals.operating)).toBe(true);
  expect(amountOf(INVESTING, 'sub:investing').equals(cf.totals.investing)).toBe(true);
  expect(amountOf(FINANCING, 'sub:financing').equals(cf.totals.financing)).toBe(true);
  expect(cf.totals.netChange.equals(cf.totals.operating.plus(cf.totals.investing).plus(cf.totals.financing).plus(cf.totals.fxEffect))).toBe(true);
  expect(cf.totals.end.equals(cf.totals.start.plus(cf.totals.netChange))).toBe(true);
  expect(amountOf(POSITION, 'cf:change').equals(cf.totals.netChange)).toBe(true);
  expect(amountOf(POSITION, 'cf:open').equals(cf.totals.start)).toBe(true);
  expect(amountOf(POSITION, 'cf:close').equals(cf.totals.end)).toBe(true);
}

const golden = (window: Window, extra: readonly GoldenEntry[] = [], accounts: readonly AccountMeta[] = GOLDEN_ACCOUNTS) => buildCashFlow(accounts, goldenFigures(window, extra, accounts));

describe('cash flow: the golden set, 1 Jul to 31 Aug 2026 (design 4.6 and 4.19)', () => {
  it('fixture F1 (typed from the design) gives the cash flow of the design, by account code', () => {
    expect(asExpected(buildCashFlow(GOLDEN_ACCOUNTS, goldenF1Figures()))).toEqual(GOLDEN_JUL_AUG.cashFlow);
  });

  it('the figures worked out from the 17 entries give the same cash flow', () => {
    expect(asExpected(golden(GOLDEN_WINDOWS.julAug))).toEqual(GOLDEN_JUL_AUG.cashFlow);
  });

  it('the headline numbers: operating 273,000.00, investing (150,000.00), financing 650,000.00, exchange 3,000.00, net 776,000.00, 1,100,000.00 to 1,876,000.00', () => {
    const t = golden(GOLDEN_WINDOWS.julAug).totals;
    expect([t.profit, t.depreciation, t.fxAdjustment, t.workingCapital, t.oci].map((d) => money(d))).toEqual(['408500.00', '7500.00', '-3000.00', '-140000.00', '0.00']);
    expect(money(t.operating)).toBe('273000.00');
    expect(money(t.investing)).toBe('-150000.00');
    expect(money(t.financing)).toBe('650000.00');
    expect(money(t.fxEffect)).toBe('3000.00');
    expect(money(t.netChange)).toBe('776000.00');
    expect(money(t.start)).toBe('1100000.00');
    expect(money(t.end)).toBe('1876000.00');
  });

  it('the four sections and every line, label and amount, as the design lists them', () => {
    const cf = golden(GOLDEN_WINDOWS.julAug);
    expect(cf.sections.map((s) => s.title)).toEqual([OPERATING, INVESTING, FINANCING, POSITION]);
    expect(pairs(sectionNamed(cf.sections, OPERATING))).toEqual([
      ['Net profit for the period', '408500.00'],
      ['Add back: depreciation', '7500.00'],
      ['Less: unrealised exchange gain on cash', '-3000.00'],
      ['Increase in accounts receivable', '-150000.00'],
      ['Increase in income tax payable', '10000.00'],
      ['Net cash from operating activities', '273000.00'],
    ]);
    expect(pairs(sectionNamed(cf.sections, INVESTING))).toEqual([
      ['Purchase of computers and equipment', '-150000.00'],
      ['Net cash from investing activities', '-150000.00'],
    ]);
    expect(pairs(sectionNamed(cf.sections, FINANCING))).toEqual([
      ['Loans', '500000.00'],
      ['Share capital', '200000.00'],
      ['Dividends', '-50000.00'],
      ['Net cash from financing activities', '650000.00'],
    ]);
    expect(pairs(sectionNamed(cf.sections, POSITION))).toEqual([
      ['Effect of exchange rate changes on cash', '3000.00'],
      ['Net increase in cash', '776000.00'],
      ['Cash and bank at the start of the period', '1100000.00'],
      ['Cash and bank at the end of the period', '1876000.00'],
    ]);
  });

  it('accounts payable and salary payable net to zero in the window, so they are left out', () => {
    const cf = golden(GOLDEN_WINDOWS.julAug);
    const codes = cf.sections.flatMap((s) => s.lines.map((l) => l.code));
    expect(codes).not.toContain('2100');
    expect(codes).not.toContain('2200');
  });

  it('the lines add up to the subtotals, and the position lines to the totals', () => {
    expectLinesAddUp(golden(GOLDEN_WINDOWS.julAug));
  });

  it('an account line links to its account; the line keys are the ones the screen uses', () => {
    const cf = golden(GOLDEN_WINDOWS.julAug);
    const operating = sectionNamed(cf.sections, OPERATING).lines;
    expect(operating.find((l) => l.code === '1200')).toMatchObject({ key: 'acc:acc-1200', accountId: 'acc-1200', depth: 1 });
    expect(operating.map((l) => l.key)).toEqual(['cf:profit', 'cf:dep', 'cf:fx-adj', 'acc:acc-1200', 'acc:acc-2300', 'sub:operating']);
    expect(operating.find((l) => l.key === 'cf:dep')).toMatchObject({ accountId: 'acc-1590', code: '1590' });
    expect(cf.sections.flatMap((s) => s.lines.filter((l) => l.isSubtotal).map((l) => l.key))).toEqual(['sub:operating', 'sub:investing', 'sub:financing', 'cf:change']);
    expect(sectionNamed(cf.sections, POSITION).lines.filter((l) => l.isTotal).map((l) => l.key)).toEqual(['cf:close']);
  });

  it('the closing cash is the cash and bank of the balance sheet (1100 plus 1110)', () => {
    const figures = goldenFigures(GOLDEN_WINDOWS.julAug);
    const cf = buildCashFlow(GOLDEN_ACCOUNTS, figures);
    expect(cf.totals.end.equals(buildBalanceSheet(GOLDEN_ACCOUNTS, figures, GOLDEN_WINDOWS.julAug).totals.cash)).toBe(true);
  });
});

describe('cash flow: the other windows of the golden set', () => {
  it('July alone (the month snapshot): operating 338,000.00, investing (150,000.00), financing 500,000.00, exchange 2,500.00, net 690,500.00, end 1,790,500.00', () => {
    expect(asExpected(golden(GOLDEN_WINDOWS.july))).toEqual(GOLDEN_JULY.cashFlow);
  });

  it('July: accounts payable is a working-capital line (a liability that went up gave cash)', () => {
    const cf = golden(GOLDEN_WINDOWS.july);
    expect(pairs(sectionNamed(cf.sections, OPERATING))).toEqual([
      ['Net profit for the period', '413000.00'],
      ['Add back: depreciation', '7500.00'],
      ['Less: unrealised exchange gain on cash', '-2500.00'],
      ['Increase in accounts receivable', '-150000.00'],
      ['Increase in accounts payable', '60000.00'],
      ['Increase in income tax payable', '10000.00'],
      ['Net cash from operating activities', '338000.00'],
    ]);
    expect(pairs(sectionNamed(cf.sections, FINANCING))).toEqual([
      ['Loans', '500000.00'],
      ['Net cash from financing activities', '500000.00'],
    ]);
    expectLinesAddUp(cf);
  });

  it('August alone (worked by hand): operating (65,000.00), financing 150,000.00, exchange 500.00, net 85,500.00, 1,790,500.00 to 1,876,000.00', () => {
    const cf = golden(GOLDEN_WINDOWS.august);
    expect(asExpected(cf)).toEqual({
      operating: {
        profit: '-4500.00',
        depreciation: '0.00',
        fxAdjustment: '-500.00',
        workingCapital: [['2100', '-60000.00']],
        oci: '0.00',
        net: '-65000.00',
      },
      investing: { lines: [], net: '0.00' },
      financing: {
        lines: [
          ['3100', '200000.00'],
          ['3400', '-50000.00'],
        ],
        net: '150000.00',
      },
      fxEffect: '500.00',
      netChange: '85500.00',
      start: '1790500.00',
      end: '1876000.00',
    });
    expect(pairs(sectionNamed(cf.sections, OPERATING)).map(([label]) => label)).toEqual(['Net profit for the period', 'Less: unrealised exchange gain on cash', 'Decrease in accounts payable', 'Net cash from operating activities']);
    expectLinesAddUp(cf);
  });

  it('the opening balances before the window: 1 May to 30 Jun 2026 (worked by hand) starts at zero and ends at the bank balance of 30 Jun', () => {
    const cf = golden(GOLDEN_WINDOWS.previousOfJulAug);
    expect(asExpected(cf)).toEqual({
      operating: { profit: '100000.00', depreciation: '0.00', fxAdjustment: '0.00', workingCapital: [], oci: '0.00', net: '100000.00' },
      investing: { lines: [['1500', '-300000.00']], net: '-300000.00' },
      financing: {
        lines: [
          ['3100', '1000000.00'],
          ['3300', '300000.00'],
        ],
        net: '1300000.00',
      },
      fxEffect: '0.00',
      netChange: '1100000.00',
      start: '0.00',
      end: '1100000.00',
    });
    expect(pairs(sectionNamed(cf.sections, FINANCING))[1]).toEqual(['Retained earnings', '300000.00']);
  });

  it('the mark-final dataset, 1 Sep to 31 Oct 2026: operating 100,000.00 (profit 40,000.00 plus salary payable 60,000.00), financing 500,000.00, closing cash 600,000.00', () => {
    const w = GOLDEN_WINDOWS.septOct;
    const cf = buildCashFlow(GOLDEN_ACCOUNTS, goldenFigures(w, [], GOLDEN_ACCOUNTS, MARK_FINAL_ENTRIES));
    expect(asExpected(cf)).toEqual(GOLDEN_MARK_FINAL.cashFlow);
    expect(pairs(sectionNamed(cf.sections, OPERATING))).toEqual([
      ['Net profit for the period', '40000.00'],
      ['Increase in salary payable', '60000.00'],
      ['Net cash from operating activities', '100000.00'],
    ]);
    expect(pairs(sectionNamed(cf.sections, INVESTING))).toEqual([['Net cash from investing activities', '0.00']]);
    expect(pairs(sectionNamed(cf.sections, POSITION))).toEqual([
      ['Effect of exchange rate changes on cash', '0.00'],
      ['Net increase in cash', '600000.00'],
      ['Cash and bank at the start of the period', '0.00'],
      ['Cash and bank at the end of the period', '600000.00'],
    ]);
  });

  it('every window ends at the cash and bank of the balance sheet, and agrees with the independent reference totals', () => {
    const cases: Array<[Window, readonly GoldenEntry[]]> = [
      [GOLDEN_WINDOWS.julAug, GOLDEN_ENTRIES],
      [GOLDEN_WINDOWS.july, GOLDEN_ENTRIES],
      [GOLDEN_WINDOWS.august, GOLDEN_ENTRIES],
      [GOLDEN_WINDOWS.previousOfJulAug, GOLDEN_ENTRIES],
      [GOLDEN_WINDOWS.septOct, MARK_FINAL_ENTRIES],
    ];
    for (const [w, base] of cases) {
      const figures = goldenFigures(w, [], GOLDEN_ACCOUNTS, base);
      const cf = buildCashFlow(GOLDEN_ACCOUNTS, figures);
      const ref = referenceCashFlow(GOLDEN_ACCOUNTS, figures);
      const name = `${w.from} to ${w.to}`;
      expect(cf.totals.end.equals(buildBalanceSheet(GOLDEN_ACCOUNTS, figures, w).totals.cash), `${name}: end = balance-sheet cash`).toBe(true);
      expect([cf.totals.start, cf.totals.operating, cf.totals.investing, cf.totals.financing, cf.totals.fxEffect, cf.totals.netChange, cf.totals.end].map((d) => money(d)), `${name}: reference`).toEqual(
        [ref.start, ref.operating, ref.investing, ref.financing, ref.fxEffect, ref.netChange, ref.end].map((d) => money(d)),
      );
      expectLinesAddUp(cf);
    }
  });
});

describe('cash flow: draft, pending and rejected entries never count', () => {
  const baseline = asExpected(golden(GOLDEN_WINDOWS.julAug));
  for (const status of ['draft', 'pending_approval', 'rejected'] as EntryStatus[]) {
    it(`an entry that is ${status} changes nothing (Dr 5200 / Cr 1100 9,999.00 on 12 Aug)`, () => {
      const lines = [...lineFactsFromEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS), ...lineFactsFromEntries([GOLDEN_UNPOSTED_ENTRY], GOLDEN_ACCOUNTS, status)];
      const figures = figuresFromLines(lines, GOLDEN_WINDOWS.julAug);
      expect(asExpected(buildCashFlow(GOLDEN_ACCOUNTS, figures))).toEqual(baseline);
    });
  }
});

describe('cash flow: the reversal of G6 (a posted reversal dated 16 Jul)', () => {
  it('July: profit rises to 473,000.00, accounts payable nets to zero and drops out, cash and operating cash are unchanged', () => {
    const cf = golden(GOLDEN_WINDOWS.july, [GOLDEN_G6_REVERSAL]);
    expect(money(cf.totals.profit)).toBe(GOLDEN_REVERSAL_JULY.netProfit);
    const operating = sectionNamed(cf.sections, OPERATING);
    expect(operating.lines.map((l) => l.code)).not.toContain('2100');
    expect(accountLines(operating)).toEqual([
      ['1200', '-150000.00'],
      ['2300', '10000.00'],
    ]);
    // the profit is 60,000.00 higher and the payable line (60,000.00) is gone: operating cash does not change
    expect(money(cf.totals.operating)).toBe(GOLDEN_JULY.cashFlow.operating.net);
    expect(money(cf.totals.netChange)).toBe(GOLDEN_JULY.cashFlow.netChange);
    expect(money(cf.totals.end)).toBe(GOLDEN_JULY.cashFlow.end);
    expectLinesAddUp(cf);
  });
});

describe('cash flow: other comprehensive income (the G17 add-on, 3500 flagged is_oci)', () => {
  const cf = golden(GOLDEN_WINDOWS.julAug, [GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS_WITH_OCI);

  it('operating 293,000.00 (with the non-cash OCI line 20,000.00), investing (170,000.00), financing 650,000.00, net increase unchanged at 776,000.00', () => {
    const a = GOLDEN_OCI_ADDON.cashFlow;
    expect(money(cf.totals.operating)).toBe(a.operating);
    expect(money(cf.totals.oci)).toBe(a.oci);
    expect(money(cf.totals.investing)).toBe(a.investing);
    expect(money(cf.totals.financing)).toBe(a.financing);
    expect(money(cf.totals.netChange)).toBe(a.netChange);
    expect(money(cf.totals.end)).toBe(a.end);
  });

  it('the OCI line and the equipment line net to zero: the revaluation shows in two lines', () => {
    expect(pairs(sectionNamed(cf.sections, OPERATING))).toEqual([
      ['Net profit for the period', '408500.00'],
      ['Add back: depreciation', '7500.00'],
      ['Less: unrealised exchange gain on cash', '-3000.00'],
      ['Increase in accounts receivable', '-150000.00'],
      ['Increase in income tax payable', '10000.00'],
      ['Other comprehensive income (non-cash)', '20000.00'],
      ['Net cash from operating activities', '293000.00'],
    ]);
    expect(pairs(sectionNamed(cf.sections, INVESTING))).toEqual([
      ['Purchase of computers and equipment', '-170000.00'],
      ['Net cash from investing activities', '-170000.00'],
    ]);
    // the OCI reserve is not a financing line: financing stays at loans, capital and dividends
    expect(accountLines(sectionNamed(cf.sections, FINANCING)).map(([code]) => code)).toEqual(['2500', '3100', '3400']);
    expect(sectionNamed(cf.sections, OPERATING).lines.find((l) => l.key === 'cf:oci')).toMatchObject({ accountId: 'acc-3500', code: '3500' });
  });

  it('the closing cash still equals the bank accounts, and the lines add up', () => {
    const figures = goldenFigures(GOLDEN_WINDOWS.julAug, [GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS_WITH_OCI);
    expect(cf.totals.end.equals(buildBalanceSheet(GOLDEN_ACCOUNTS_WITH_OCI, figures, GOLDEN_WINDOWS.julAug).totals.cash)).toBe(true);
    expectLinesAddUp(cf);
  });

  it('an OCI account with no role is still an OCI line (the flag wins), not an unmapped account', () => {
    const accounts = withAccount(GOLDEN_ACCOUNTS_WITH_OCI, '3500', { role: null });
    const figures = goldenFigures(GOLDEN_WINDOWS.julAug, [GOLDEN_OCI_ENTRY], accounts);
    expect(money(buildCashFlow(accounts, figures).totals.oci)).toBe('20000.00');
  });

  it('two OCI accounts are one line, linked to no single account', () => {
    const accounts = [
      acct({ id: 'bank', code: '1100', group: 'asset', role: 'cash', isBank: true }),
      acct({ id: 'oci1', code: '3500', name: 'Revaluation reserve', group: 'equity', role: 'other_equity', isOci: true }),
      acct({ id: 'oci2', code: '3510', name: 'Second reserve', group: 'equity', role: 'other_equity', isOci: true }),
    ];
    const line = sectionNamed(buildCashFlow(accounts, [fig('oci1', { inPeriod: -20000 }), fig('oci2', { inPeriod: -5000 })]).sections, OPERATING).lines.find((l) => l.key === 'cf:oci')!;
    expect(money(line.amount!)).toBe('25000.00');
    expect(line.accountId).toBeUndefined();
    expect(line.code).toBeUndefined();
  });
});

describe('cash flow: a bad chart (an account with no role is in no bucket)', () => {
  it('the role of 2500 set to null: financing loses 500,000.00, closing cash 1,376,000.00 against bank 1,876,000.00', () => {
    const accounts = withAccount(GOLDEN_ACCOUNTS, GOLDEN_BAD_CHART.code, { role: null });
    const figures = goldenFigures(GOLDEN_WINDOWS.julAug, [], accounts);
    const cf = buildCashFlow(accounts, figures);
    expect(money(cf.totals.financing)).toBe(GOLDEN_BAD_CHART.cashFlow.financing);
    expect(money(cf.totals.netChange)).toBe(GOLDEN_BAD_CHART.cashFlow.netChange);
    expect(money(cf.totals.end)).toBe(GOLDEN_BAD_CHART.cashFlow.end);
    expect(money(buildBalanceSheet(accounts, figures, GOLDEN_WINDOWS.julAug).totals.cash)).toBe(GOLDEN_BAD_CHART.check3.right);
    expect(accountLines(sectionNamed(cf.sections, FINANCING)).map(([code]) => code)).toEqual(['3100', '3400']);
    expect(unmappedAccountWarnings(accounts, figures).map((w) => w.message)).toEqual([GOLDEN_BAD_CHART.warningMessage]);
  });

  // [account without a role, its cash effect in the window]: the closing cash is then off by exactly that effect
  const missing: Array<[string, string]> = [
    ['1200', '-150000.00'],
    ['1500', '-150000.00'],
    ['1590', '7500.00'],
    ['2300', '10000.00'],
    ['2500', '500000.00'],
    ['3100', '200000.00'],
    ['3400', '-50000.00'],
  ];
  for (const [code, effect] of missing) {
    it(`no role on ${code}: its line disappears and the closing cash is off by exactly ${effect}`, () => {
      const accounts = withAccount(GOLDEN_ACCOUNTS, code, { role: null });
      const cf = buildCashFlow(accounts, goldenFigures(GOLDEN_WINDOWS.julAug, [], accounts));
      expect(cf.sections.flatMap((s) => s.lines.map((l) => l.code))).not.toContain(code);
      expect(money(dec('1876000.00').minus(cf.totals.end))).toBe(effect);
    });
  }

  it('an account that did not move needs no role for the cash flow to be complete (3300, 1300, 2400, 3200, 5300)', () => {
    for (const code of ['3300', '1300', '2400', '3200', '5300']) {
      const accounts = withAccount(GOLDEN_ACCOUNTS, code, { role: null });
      expect(money(buildCashFlow(accounts, goldenFigures(GOLDEN_WINDOWS.julAug, [], accounts)).totals.end), code).toBe('1876000.00');
    }
  });

  it('income and expense accounts with no role are inside the profit (a null role counts as revenue or an operating expense)', () => {
    const accounts = GOLDEN_ACCOUNTS.map((a) => (a.group === 'income' || a.group === 'expense' ? { ...a, role: null } : a));
    expect(money(buildCashFlow(accounts, goldenFigures(GOLDEN_WINDOWS.julAug, [], accounts)).totals.end)).toBe('1876000.00');
  });

  it('a role that does not fit the group is treated like no role (bad data the database refuses)', () => {
    const accounts = withAccount(GOLDEN_ACCOUNTS, '2500', { role: 'fixed_asset' });
    expect(money(buildCashFlow(accounts, goldenFigures(GOLDEN_WINDOWS.julAug, [], accounts)).totals.end)).toBe(GOLDEN_BAD_CHART.cashFlow.end);
  });
});

describe('cash flow: which accounts are cash', () => {
  const income = acct({ id: 'inc', code: '4100', group: 'income', role: 'revenue' });

  it('a bank account with no role is still cash; a USD bank account is cash too', () => {
    const accounts = [acct({ id: 'pkr', code: '1100', group: 'asset', isBank: true }), acct({ id: 'usd', code: '1110', group: 'asset', isBank: true, currency: 'USD' }), income];
    const figures = [fig('pkr', { beforeFrom: 100, inPeriod: 50, uptoTo: 150 }), fig('usd', { beforeFrom: 20, inPeriod: 30, uptoTo: 50 }), fig('inc', { inPeriod: -80 })];
    const cf = buildCashFlow(accounts, figures);
    expect(money(cf.totals.start)).toBe('120.00');
    expect(money(cf.totals.end)).toBe('200.00');
    expect(money(cf.totals.netChange)).toBe('80.00');
  });

  it('a heading account is skipped, even when it holds a figure', () => {
    const accounts = [acct({ id: 'hdr', code: '1000', group: 'asset', role: 'cash', isBank: true, isHeader: true }), acct({ id: 'pkr', code: '1100', group: 'asset', role: 'cash', isBank: true }), income];
    const figures = [fig('hdr', { beforeFrom: 999, inPeriod: 999, fxOnCash: 999 }), fig('pkr', { beforeFrom: 100, inPeriod: 50 }), fig('inc', { inPeriod: -50 })];
    const cf = buildCashFlow(accounts, figures);
    expect(money(cf.totals.start)).toBe('100.00');
    expect(money(cf.totals.fxEffect)).toBe('0.00');
    expect(money(cf.totals.end)).toBe('150.00');
  });

  it('the exchange effect comes from the cash accounts only', () => {
    const accounts = [acct({ id: 'pkr', code: '1100', group: 'asset', role: 'cash', isBank: true }), acct({ id: 'recv', code: '1200', group: 'asset', role: 'receivable' })];
    const cf = buildCashFlow(accounts, [fig('pkr', { fxOnCash: 7 }), fig('recv', { fxOnCash: 5 })]);
    expect(money(cf.totals.fxEffect)).toBe('7.00');
  });
});

describe('cash flow: the wording of the lines', () => {
  const bank = acct({ id: 'bank', code: '1100', group: 'asset', role: 'cash', isBank: true });
  const labelsOf = (cf: CashFlow, title: string) => pairs(sectionNamed(cf.sections, title)).map(([label]) => label);

  it('an asset that went down is a "Decrease", one that went up an "Increase"; a liability the other way round', () => {
    const accounts = [
      bank,
      acct({ id: 'recv', code: '1200', name: 'Accounts receivable', group: 'asset', role: 'receivable' }),
      acct({ id: 'adv', code: '1300', name: 'Employee advances', group: 'asset', role: 'prepayment' }),
      acct({ id: 'pay', code: '2100', name: 'Accounts payable', group: 'liability', role: 'payable' }),
      acct({ id: 'tax', code: '2300', name: 'Income tax payable', group: 'liability', role: 'tax_payable' }),
    ];
    const cf = buildCashFlow(accounts, [
      fig('recv', { inPeriod: -25000 }), // receivable down: cash in
      fig('adv', { inPeriod: 4000 }), // advances up: cash out
      fig('pay', { inPeriod: 10000 }), // payable down: cash out
      fig('tax', { inPeriod: -3000 }), // tax payable up: cash in
    ]);
    expect(pairs(sectionNamed(cf.sections, OPERATING))).toEqual([
      ['Net profit for the period', '0.00'],
      ['Decrease in accounts receivable', '25000.00'],
      ['Increase in employee advances', '-4000.00'],
      ['Decrease in accounts payable', '-10000.00'],
      ['Increase in income tax payable', '3000.00'],
      ['Net cash from operating activities', '14000.00'],
    ]);
  });

  it('a fixed asset that went down is a "Sale of", one that went up a "Purchase of"; both name the asset with a small first letter', () => {
    const accounts = [bank, acct({ id: 'fa', code: '1500', name: 'Computers and equipment', group: 'asset', role: 'fixed_asset' }), acct({ id: 'veh', code: '1510', name: 'Vehicles', group: 'asset', role: 'fixed_asset' })];
    const cf = buildCashFlow(accounts, [fig('fa', { inPeriod: -40000 }), fig('veh', { inPeriod: 90000 })]);
    expect(pairs(sectionNamed(cf.sections, INVESTING))).toEqual([
      ['Sale of computers and equipment', '40000.00'],
      ['Purchase of vehicles', '-90000.00'],
      ['Net cash from investing activities', '-50000.00'],
    ]);
  });

  it('financing lines carry the account name as it is, positive for money in and negative for money out', () => {
    const accounts = [
      bank,
      acct({ id: 'loan', code: '2500', name: 'Loans', group: 'liability', role: 'loan' }),
      acct({ id: 'cap', code: '3100', name: 'Share capital', group: 'equity', role: 'share_capital' }),
      acct({ id: 'div', code: '3400', name: 'Dividends', group: 'equity', role: 'dividends' }),
      acct({ id: 'oth', code: '3600', name: 'Other reserve', group: 'equity', role: 'other_equity' }),
    ];
    const cf = buildCashFlow(accounts, [fig('loan', { inPeriod: 20000 }), fig('cap', { inPeriod: -100000 }), fig('div', { inPeriod: 8000 }), fig('oth', { inPeriod: -1000 })]);
    expect(pairs(sectionNamed(cf.sections, FINANCING))).toEqual([
      ['Loans', '-20000.00'],
      ['Share capital', '100000.00'],
      ['Dividends', '-8000.00'],
      ['Other reserve', '1000.00'],
      ['Net cash from financing activities', '73000.00'],
    ]);
  });

  it('an unrealised exchange loss on cash reads "Add back: unrealised exchange loss on cash" and is positive', () => {
    const cf = buildCashFlow([bank], [fig('bank', { inPeriod: -1500, fxOnCash: -1500 })]);
    expect(pairs(sectionNamed(cf.sections, OPERATING))[1]).toEqual(['Add back: unrealised exchange loss on cash', '1500.00']);
    expect(money(cf.totals.fxEffect)).toBe('-1500.00');
    expect(pairs(sectionNamed(cf.sections, POSITION))[0]).toEqual(['Effect of exchange rate changes on cash', '-1500.00']);
  });

  it('a negative net change reads "Net decrease in cash" and keeps its minus sign', () => {
    const accounts = [bank, acct({ id: 'exp', code: '5100', group: 'expense', role: 'expense' })];
    const cf = buildCashFlow(accounts, [fig('bank', { beforeFrom: 10000, inPeriod: -5000, uptoTo: 5000 }), fig('exp', { inPeriod: 5000 })]);
    expect(pairs(sectionNamed(cf.sections, POSITION))).toEqual([
      ['Effect of exchange rate changes on cash', '0.00'],
      ['Net decrease in cash', '-5000.00'],
      ['Cash and bank at the start of the period', '10000.00'],
      ['Cash and bank at the end of the period', '5000.00'],
    ]);
  });

  it('zero lines are left out: no depreciation, exchange, working-capital or OCI line when nothing moved; the profit line and the totals stay', () => {
    const cf = buildCashFlow([bank], []);
    expect(labelsOf(cf, OPERATING)).toEqual(['Net profit for the period', 'Net cash from operating activities']);
    expect(labelsOf(cf, INVESTING)).toEqual(['Net cash from investing activities']);
    expect(labelsOf(cf, FINANCING)).toEqual(['Net cash from financing activities']);
    expect(labelsOf(cf, POSITION)).toEqual(['Effect of exchange rate changes on cash', 'Net increase in cash', 'Cash and bank at the start of the period', 'Cash and bank at the end of the period']);
    expect(pairs(sectionNamed(cf.sections, POSITION)).every(([, amount]) => amount === '0.00')).toBe(true);
  });

  it('a zero total never prints a minus sign (no "-0.00")', () => {
    const cf = buildCashFlow([bank], []);
    for (const section of cf.sections) for (const line of section.lines) expect(money(line.amount!)).not.toBe('-0.00');
    for (const total of Object.values(cf.totals)) expect(money(total)).toBe('0.00');
  });

  it('two accumulated depreciation accounts are one "Add back: depreciation" line, linked to no single account', () => {
    const accounts = [
      bank,
      acct({ id: 'ad1', code: '1590', group: 'asset', role: 'accumulated_depreciation' }),
      acct({ id: 'ad2', code: '1595', group: 'asset', role: 'accumulated_depreciation' }),
    ];
    const cf = buildCashFlow(accounts, [fig('ad1', { inPeriod: -3000 }), fig('ad2', { inPeriod: -4500 })]);
    const line = sectionNamed(cf.sections, OPERATING).lines.find((l) => l.key === 'cf:dep')!;
    expect(line).toMatchObject({ label: 'Add back: depreciation' });
    expect(money(line.amount!)).toBe('7500.00');
    expect(line.accountId).toBeUndefined();
  });
});

describe('lowerFirstWord (the casing of an account name inside a verb phrase)', () => {
  const table: Array<[string, string]> = [
    ['Accounts receivable', 'accounts receivable'],
    ['Income tax payable', 'income tax payable'],
    ['Computers and equipment', 'computers and equipment'],
    ['Other payroll deductions (accountant to confirm)', 'other payroll deductions (accountant to confirm)'],
    ['Employee advances', 'employee advances'],
    ['HBL prepaid card', 'HBL prepaid card'],
    ['USD receivable', 'USD receivable'],
    ['GST payable', 'GST payable'],
    ['Sindh sales tax payable', 'Sindh sales tax payable'],
    ['Meezan Bank deposit', 'Meezan Bank deposit'],
    ['already lower case', 'already lower case'],
    ['2nd loan', '2nd loan'],
    ['', ''],
  ];
  for (const [name, expected] of table) {
    it(`"${name}" gives "${expected}"`, () => {
      expect(lowerFirstWord(name)).toBe(expected);
    });
  }
});
