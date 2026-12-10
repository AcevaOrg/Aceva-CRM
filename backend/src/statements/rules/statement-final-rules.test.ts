import { describe, expect, it } from 'vitest';
import { FINANCIAL_STATEMENT_CHECK_LABELS, type FinancialStatementCheckView } from '@aceva/contracts';
import { GOLDEN_MARK_FINAL } from './golden-fixtures';
import { checksFailedMessage, finalAuditDetails, finalLockKey, finalTargetId, periodNotClosedMessage, refusalOf } from './statement-final-rules';
import { finalEligibility, type PeriodFact } from './statement-status';

const SHA = 'a'.repeat(64);
const closed = (month: string): PeriodFact => ({ month, status: 'closed', events: [{ action: 'close_approved', at: '2026-11-01T09:00:00.000Z' }] });
const open = (month: string): PeriodFact => ({ month, status: 'open', events: [] });
const passing = GOLDEN_MARK_FINAL.checks.map((c) => ({ label: c.label, pass: c.pass }));

/** Six checks as the API shows them (the amounts are what a failing check carries to the screen). */
const sixChecks = (failing: number[] = []): FinancialStatementCheckView[] =>
  GOLDEN_MARK_FINAL.checks.map((c, i) => ({ label: c.label, left: { label: c.left.label, amount: c.left.amount }, right: { label: c.right.label, amount: failing.includes(i) ? '1.00' : c.right.amount }, pass: !failing.includes(i) }));

describe('the audit details of a final carry no figure (RECONCILIATION B30)', () => {
  it('are { sha256, checksPassed, count } and nothing else', () => {
    const details = finalAuditDetails(SHA, passing);
    expect(Object.keys(details).sort()).toEqual(['checksPassed', 'count', 'sha256']);
    expect(details.sha256).toBe(SHA);
    expect(details.checksPassed).toEqual(passing.map((c) => c.label));
    expect(details.count).toBe(6);
  });

  it('the six labels are the exact labels of the contract, in order, and none carries an amount', () => {
    const details = finalAuditDetails(SHA, passing);
    expect(details.checksPassed).toEqual([...Object.values(FINANCIAL_STATEMENT_CHECK_LABELS)]);
    expect(JSON.stringify(details)).not.toMatch(/\d+\.\d{2}/);
  });

  it('lists only the checks that passed and counts every check that was run', () => {
    const details = finalAuditDetails(SHA, [passing[0], { ...passing[1], pass: false }, passing[2]]);
    expect(details.checksPassed).toEqual([passing[0].label, passing[2].label]);
    expect(details.count).toBe(3);
  });

  it('refuses a hash that is not 64 lower case hex characters', () => {
    expect(() => finalAuditDetails('not-a-hash', passing)).toThrow();
    expect(() => finalAuditDetails('A'.repeat(64), passing)).toThrow();
  });
});

describe('the audit target and the words of a refusal', () => {
  it('<type>:<from>..<to>', () => {
    expect(finalTargetId('balance-sheet', '2026-09-01', '2026-10-31')).toBe('balance-sheet:2026-09-01..2026-10-31');
  });

  it('the lock key names the type and the exact range, so only the same statement and range wait for each other', () => {
    const key = finalLockKey('balance-sheet', '2026-09-01', '2026-10-31');
    expect(key).toBe('statement_final:balance-sheet:2026-09-01..2026-10-31');
    expect(finalLockKey('income', '2026-09-01', '2026-10-31')).not.toBe(key);
    expect(finalLockKey('balance-sheet', '2026-09-02', '2026-10-31')).not.toBe(key);
    expect(finalLockKey('balance-sheet', '2026-09-01', '2026-10-30')).not.toBe(key);
    expect(finalLockKey('balance-sheet', '2026-09-01', '2026-10-31')).toBe(key);
  });

  it('period_not_closed names the months in words', () => {
    expect(periodNotClosedMessage(['2026-09', '2026-10'])).toBe('Every month of the range must be closed before a statement is marked final. Not closed: September 2026, October 2026');
  });

  it('checks_failed names the checks that failed', () => {
    expect(checksFailedMessage(['Closing cash must equal cash and bank on the balance sheet'])).toBe(
      'A statement is marked final only when all six checks pass. These do not: Closing cash must equal cash and bank on the balance sheet',
    );
  });
});

describe('refusalOf turns the eligibility verdict into the API answer (design 5.2)', () => {
  const range = { type: 'balance-sheet', from: '2026-09-01', to: '2026-10-31', finals: [] };

  it('not_a_statement is 400', () => {
    const v = finalEligibility({ ...range, type: 'trial-balance', periods: [], checks: [] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(refusalOf(v, [])).toMatchObject({ status: 400, code: 'not_a_statement', extra: {} });
  });

  it('already_snapshot is 409 (a whole closed month is already the month snapshot)', () => {
    const v = finalEligibility({ ...range, to: '2026-09-30', periods: [closed('2026-09')], checks: passing });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(refusalOf(v, [])).toMatchObject({ status: 409, code: 'already_snapshot' });
  });

  it('period_not_closed is 409 with the months that are not closed', () => {
    const v = finalEligibility({ ...range, periods: [closed('2026-09'), open('2026-10')], checks: passing });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      const r = refusalOf(v, []);
      expect(r).toMatchObject({ status: 409, code: 'period_not_closed', extra: { months: ['2026-10'] } });
      expect(r.message).toContain('October 2026');
    }
  });

  it('checks_failed is 409 and carries the six checks (so the screen shows which one failed)', () => {
    const six = sixChecks([2]);
    const v = finalEligibility({ ...range, periods: [closed('2026-09'), closed('2026-10')], checks: six });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      const r = refusalOf(v, six);
      expect(r).toMatchObject({ status: 409, code: 'checks_failed' });
      expect((r.extra.checks as FinancialStatementCheckView[]).map((c) => c.pass)).toEqual([true, true, false, true, true, true]);
      expect(r.message).toContain(six[2].label);
    }
  });

  it('ANY failing check of the six refuses every statement, not only the one that carries it (a bad chart fails check 3 on the cash flow)', () => {
    for (const type of ['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive']) {
      const v = finalEligibility({ ...range, type, periods: [closed('2026-09'), closed('2026-10')], checks: sixChecks([2]) });
      expect(v, type).toMatchObject({ ok: false, code: 'checks_failed' });
    }
  });

  it('already_final is 409', () => {
    const v = finalEligibility({
      ...range,
      periods: [closed('2026-09'), closed('2026-10')],
      checks: passing,
      finals: [{ type: 'balance-sheet', from: '2026-09-01', to: '2026-10-31', markedAt: '2026-11-05T09:00:00.000Z', markedByEmpId: 'ACV-0003' }],
    });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(refusalOf(v, [])).toMatchObject({ status: 409, code: 'already_final' });
  });

  it('the Sep to Oct dataset with both months closed and every check passing is eligible', () => {
    expect(finalEligibility({ ...range, periods: [closed('2026-09'), closed('2026-10')], checks: passing })).toEqual({ ok: true });
  });
});
