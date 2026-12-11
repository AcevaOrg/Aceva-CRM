import { describe, expect, it } from 'vitest';
import {
  financialStatementCheckViewSchema,
  financialStatementLineViewSchema,
  financialStatementSectionViewSchema,
  financialStatementWarningViewSchema,
} from '@aceva/contracts';
import { dec } from '../../common/money';
import { buildBalanceSheet } from './balance-sheet';
import { GOLDEN_ACCOUNTS, GOLDEN_JUL_AUG, GOLDEN_WINDOWS } from './golden-fixtures';
import { statementChecks, listChecks } from './statement-checks';
import { goldenFigures, sectionNamed } from './statement-test-helpers.testkit';
import { checkToView, lineToView, sectionsToView, warningToView } from './statement-view-map';
import type { StatementLine } from './statement-types';
import { buildCashFlow } from './cash-flow';
import { buildEquityStatement } from './equity-statement';

describe('lineToView', () => {
  const line: StatementLine = { key: 'acc:a1', accountId: 'a1', code: '1100', label: 'Bank', depth: 1, amount: dec('1595000') };

  it('writes money as a two-decimal string and keeps the key, the account and the code', () => {
    expect(lineToView(line)).toEqual({ key: 'acc:a1', accountId: 'a1', code: '1100', label: 'Bank', depth: 1, amount: '1595000.00' });
  });

  it('turns a heading line (null amount) into the empty string', () => {
    expect(lineToView({ key: 'hdr:a2', label: 'Current assets', depth: 0, amount: null, isHeading: true }).amount).toBe('');
  });

  it('keeps negative amounts signed, rounds half away from zero and never prints a negative zero', () => {
    expect(lineToView({ ...line, amount: dec('-7500') }).amount).toBe('-7500.00');
    expect(lineToView({ ...line, amount: dec('0.005') }).amount).toBe('0.01');
    expect(lineToView({ ...line, amount: dec('-0.004') }).amount).toBe('0.00');
    expect(lineToView({ ...line, amount: dec('-0') }).amount).toBe('0.00');
  });

  it('carries total, subtotal and note only when set (no undefined keys, so a stored copy hashes the same)', () => {
    const plain = lineToView({ key: 'k', label: 'L', depth: 0, amount: dec(1) });
    expect(Object.keys(plain).sort()).toEqual(['amount', 'depth', 'key', 'label']);
    expect(lineToView({ key: 'k', label: 'L', depth: 0, amount: dec(1), isTotal: true, isSubtotal: true, note: 'USD 1,000.00' })).toMatchObject({ isTotal: true, isSubtotal: true, note: 'USD 1,000.00' });
    expect('isTotal' in lineToView({ key: 'k', label: 'L', depth: 0, amount: dec(1), isTotal: false })).toBe(false);
  });
});

describe('the golden statements map to valid contract views', () => {
  const accounts = GOLDEN_ACCOUNTS.map((a) => ({ ...a, id: `00000000-0000-4000-8000-${a.code.padStart(12, '0')}` }));
  const window = GOLDEN_WINDOWS.julAug;
  const figures = goldenFigures(window, [], GOLDEN_ACCOUNTS).map((f) => ({ ...f, accountId: `00000000-0000-4000-8000-${f.accountId.replace('acc-', '').padStart(12, '0')}` }));
  const balanceSheet = buildBalanceSheet(accounts, figures, window);

  it('the balance sheet sections pass the contract schema and total 2,468,500.00', () => {
    const view = sectionsToView(balanceSheet.sections);
    for (const section of view) expect(financialStatementSectionViewSchema.safeParse(section).success).toBe(true);
    const assets = sectionNamed(balanceSheet.sections, 'Assets');
    expect(view[0].title).toBe(assets.title);
    expect(view[0].lines.find((l) => l.label === 'Total assets')?.amount).toBe(GOLDEN_JUL_AUG.balanceSheet.totals.assets);
    for (const l of view.flatMap((s) => s.lines)) expect(financialStatementLineViewSchema.safeParse(l).success).toBe(true);
  });

  it('the six checks map to contract checks with exact strings', () => {
    const cash = buildCashFlow(accounts, figures).totals.end;
    const equity = buildEquityStatement(accounts, figures).totals.end;
    const checks = listChecks(statementChecks(accounts, figures, window, { cash, equity })).map(checkToView);
    expect(checks).toHaveLength(6);
    for (const c of checks) expect(financialStatementCheckViewSchema.safeParse(c).success).toBe(true);
    expect(checks.map((c) => [c.label, c.left.amount, c.right.amount, c.pass])).toEqual(GOLDEN_JUL_AUG.checks.map((c) => [c.label, c.left.amount, c.right.amount, c.pass]));
  });
});

describe('warningToView', () => {
  it('keeps the account only when there is one', () => {
    const withAccount = warningToView({ code: 'unmapped_account', message: '2500 Loans has movements but no statement role', accountId: '00000000-0000-4000-8000-000000002500' });
    const without = warningToView({ code: 'usd_not_revalued', message: 'USD balances were not revalued in November 2026' });
    expect(financialStatementWarningViewSchema.safeParse(withAccount).success).toBe(true);
    expect(financialStatementWarningViewSchema.safeParse(without).success).toBe(true);
    expect('accountId' in without).toBe(false);
  });
});
