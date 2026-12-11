import { describe, expect, it } from 'vitest';
import {
  SNAPSHOT_PENDING_NOTICE,
  closeNumber,
  finalEligibility,
  isStatementType,
  resolveSource,
  snapshotVersionState,
  staleFinal,
  type FinalFact,
  type PeriodEventFact,
  type PeriodFact,
  type SnapshotFact,
} from './statement-status';
import { GOLDEN_JUL_AUG, GOLDEN_MARK_FINAL } from './golden-fixtures';

const ev = (action: string, at: string): PeriodEventFact => ({ action, at });

// November 2026: requested and approved on 1 Dec (Pakistan time 14:00), reopened on 3 Dec, closed again on 10 Dec.
const REQUESTED = ev('close_requested', '2026-12-01T06:00:00.000Z');
const APPROVED_1 = ev('close_approved', '2026-12-01T09:00:00.000Z');
const REOPENED = ev('reopened', '2026-12-03T10:00:00.000Z');
const REQUESTED_2 = ev('close_requested', '2026-12-10T06:00:00.000Z');
const APPROVED_2 = ev('close_approved', '2026-12-10T09:00:00.000Z');

const period = (month: string, status: PeriodFact['status'], events: PeriodEventFact[] = []): PeriodFact => ({ month, status, events });
const snapshot = (month: string, version: number, createdAt: string, type: SnapshotFact['type'] = 'balance-sheet'): SnapshotFact => ({ month, version, type, createdAt });

const closedOnce = period('2026-11', 'closed', [REQUESTED, APPROVED_1]);
const snap1 = snapshot('2026-11', 1, '2026-12-01T09:00:05.000Z');
const snap2 = snapshot('2026-11', 2, '2026-12-10T09:00:05.000Z');

const base = { type: 'balance-sheet', from: '2026-11-01', to: '2026-11-30', snapshots: [] as SnapshotFact[], finals: [] as FinalFact[] };

describe('closeNumber (design 4.14)', () => {
  it('is the number of close_approved events; requests, rejections and reopens do not count', () => {
    expect(closeNumber([])).toBe(0);
    expect(closeNumber([REQUESTED])).toBe(0);
    expect(closeNumber([REQUESTED, ev('close_rejected', '2026-12-02T06:00:00.000Z')])).toBe(0);
    expect(closeNumber([REQUESTED, APPROVED_1])).toBe(1);
    expect(closeNumber([REQUESTED, APPROVED_1, REOPENED, REQUESTED_2, APPROVED_2])).toBe(2);
  });

  it('close, reopen, close gives [close_approved, reopened, close_approved] and number 2', () => {
    expect(closeNumber([APPROVED_1, REOPENED, APPROVED_2])).toBe(2);
  });
});

describe('snapshotVersionState', () => {
  const closedTwice = period('2026-11', 'closed', [APPROVED_2, REQUESTED, APPROVED_1, REOPENED, REQUESTED_2]); // not in time order

  it('version 1 was replaced at the reopen; version 2 is the current close', () => {
    expect(snapshotVersionState(closedTwice, 1)).toEqual({ current: false, supersededAt: REOPENED.at });
    expect(snapshotVersionState(closedTwice, 2)).toEqual({ current: true, supersededAt: null });
  });

  it('a version that never existed is neither current nor superseded', () => {
    expect(snapshotVersionState(closedTwice, 3)).toEqual({ current: false, supersededAt: null });
  });

  it('a reopened month has no current version', () => {
    const reopened = period('2026-11', 'open', [REQUESTED, APPROVED_1, REOPENED]);
    expect(snapshotVersionState(reopened, 1)).toEqual({ current: false, supersededAt: REOPENED.at });
  });

  it('a month closed once is current with no replacement', () => {
    expect(snapshotVersionState(closedOnce, 1)).toEqual({ current: true, supersededAt: null });
  });
});

describe('resolveSource, rule 1: one whole closed month', () => {
  it('a closed month with the snapshot of its current close is a snapshot', () => {
    expect(resolveSource({ ...base, periods: [closedOnce], snapshots: [snap1] })).toEqual({
      source: 'snapshot',
      status: 'snapshot',
      month: '2026-11',
      version: 1,
      superseded: false,
      snapshotAt: snap1.createdAt,
    });
  });

  it('closed but the snapshot is not there yet: live, with the notice', () => {
    expect(resolveSource({ ...base, periods: [closedOnce] })).toEqual({ source: 'live', status: 'draft', notice: SNAPSHOT_PENDING_NOTICE });
    expect(SNAPSHOT_PENDING_NOTICE).toBe('The closed-month snapshot is still being prepared');
  });

  it('the snapshot must be of this statement type', () => {
    const decision = resolveSource({ ...base, periods: [closedOnce], snapshots: [snapshot('2026-11', 1, snap1.createdAt, 'income')] });
    expect(decision).toEqual({ source: 'live', status: 'draft', notice: SNAPSHOT_PENDING_NOTICE });
    expect(resolveSource({ ...base, type: 'income', periods: [closedOnce], snapshots: [snapshot('2026-11', 1, snap1.createdAt, 'income')] }).source).toBe('snapshot');
  });

  it('after a second close the highest version equal to the number of closes is the one shown', () => {
    const closedTwice = period('2026-11', 'closed', [REQUESTED, APPROVED_1, REOPENED, REQUESTED_2, APPROVED_2]);
    expect(resolveSource({ ...base, periods: [closedTwice], snapshots: [snap1, snap2] })).toMatchObject({ source: 'snapshot', version: 2, superseded: false, snapshotAt: snap2.createdAt });
    // only the first version is there so far: the old one is not shown as current
    expect(resolveSource({ ...base, periods: [closedTwice], snapshots: [snap1] })).toEqual({ source: 'live', status: 'draft', notice: SNAPSHOT_PENDING_NOTICE });
  });

  it('a month that is open and never closed is plain live with no notice', () => {
    expect(resolveSource({ ...base, periods: [period('2026-11', 'open')] })).toEqual({ source: 'live', status: 'draft' });
    expect(resolveSource({ ...base, periods: [period('2026-11', 'closing', [REQUESTED])] })).toEqual({ source: 'live', status: 'draft' });
  });

  it('a month with no row in the list is treated as open', () => {
    expect(resolveSource({ ...base, periods: [] })).toEqual({ source: 'live', status: 'draft' });
  });

  it('a snapshot is found only for ONE whole month, not for a part month or two months', () => {
    const decision = (from: string, to: string) => resolveSource({ ...base, from, to, periods: [closedOnce, period('2026-10', 'closed', [APPROVED_1])], snapshots: [snap1] }).source;
    expect(decision('2026-11-01', '2026-11-29')).toBe('live');
    expect(decision('2026-11-02', '2026-11-30')).toBe('live');
    expect(decision('2026-10-01', '2026-11-30')).toBe('live');
  });
});

describe('resolveSource, rule 3: reopened', () => {
  const reopenedOnce = period('2026-11', 'open', [REQUESTED, APPROVED_1, REOPENED]);

  it('names the kept snapshot in a notice and shows live figures', () => {
    expect(resolveSource({ ...base, periods: [reopenedOnce], snapshots: [snap1] })).toEqual({
      source: 'live',
      status: 'draft',
      notice:
        'November 2026 was reopened on 3 Dec 2026. The snapshot of 1 Dec 2026 (version 1) is kept for the record; these figures are live until the month is closed again.',
    });
  });

  it('names the newest kept version when there are several', () => {
    const reopenedTwice = period('2026-11', 'open', [REQUESTED, APPROVED_1, REOPENED, REQUESTED_2, APPROVED_2, ev('reopened', '2026-12-20T10:00:00.000Z')]);
    const decision = resolveSource({ ...base, periods: [reopenedTwice], snapshots: [snap1, snap2] });
    expect(decision).toMatchObject({ source: 'live', status: 'draft' });
    expect((decision as { notice: string }).notice).toContain('The snapshot of 10 Dec 2026 (version 2)');
    expect((decision as { notice: string }).notice).toContain('reopened on 20 Dec 2026');
  });
});

describe('resolveSource with an explicit version', () => {
  const closedTwice = period('2026-11', 'closed', [REQUESTED, APPROVED_1, REOPENED, REQUESTED_2, APPROVED_2]);
  const both = { ...base, periods: [closedTwice], snapshots: [snap1, snap2] };

  it('an old version still opens, marked superseded, with a notice that says why', () => {
    expect(resolveSource({ ...both, version: 1 })).toEqual({
      source: 'snapshot',
      status: 'snapshot',
      month: '2026-11',
      version: 1,
      superseded: true,
      snapshotAt: snap1.createdAt,
      notice: 'This is version 1 of November 2026, taken on 1 Dec 2026. The month was reopened on 3 Dec 2026, so it is kept for the record only.',
    });
  });

  it('the current version is not superseded and has no notice', () => {
    expect(resolveSource({ ...both, version: 2 })).toEqual({ source: 'snapshot', status: 'snapshot', month: '2026-11', version: 2, superseded: false, snapshotAt: snap2.createdAt });
  });

  it('a version that does not exist, a version of a range that is not one whole month, and a version of another type are not found', () => {
    expect(resolveSource({ ...both, version: 3 })).toEqual({ source: 'version_not_found', status: 'draft' });
    expect(resolveSource({ ...both, from: '2026-10-01', to: '2026-11-30', version: 1 })).toEqual({ source: 'version_not_found', status: 'draft' });
    expect(resolveSource({ ...both, type: 'income', version: 1 })).toEqual({ source: 'version_not_found', status: 'draft' });
  });

  it('an old version of a month that is reopened and not closed again is superseded too', () => {
    const reopened = period('2026-11', 'open', [REQUESTED, APPROVED_1, REOPENED]);
    expect(resolveSource({ ...base, periods: [reopened], snapshots: [snap1], version: 1 })).toMatchObject({ source: 'snapshot', superseded: true });
  });
});

describe('resolveSource, rule 2: a final for the exact range', () => {
  const range = { type: 'balance-sheet', from: '2026-09-01', to: '2026-10-31' };
  const sep = period('2026-09', 'closed', [ev('close_approved', '2026-10-02T09:00:00.000Z')]);
  const oct = period('2026-10', 'closed', [ev('close_approved', '2026-11-02T09:00:00.000Z')]);
  const final: FinalFact = { type: 'balance-sheet', from: '2026-09-01', to: '2026-10-31', markedAt: '2026-11-05T08:00:00.000Z', markedByEmpId: 'ACV-0003' };

  it('is final when no month of the range was reopened after it was marked', () => {
    expect(resolveSource({ ...range, snapshots: [], periods: [sep, oct], finals: [final] })).toEqual({ source: 'final', status: 'final', final });
  });

  it('a reopen BEFORE it was marked does not matter', () => {
    const octReopenedEarlier = period('2026-10', 'closed', [ev('close_approved', '2026-11-01T09:00:00.000Z'), ev('reopened', '2026-11-02T09:00:00.000Z'), ev('close_approved', '2026-11-03T09:00:00.000Z')]);
    expect(resolveSource({ ...range, snapshots: [], periods: [sep, octReopenedEarlier], finals: [final] }).source).toBe('final');
  });

  it('a reopen of any month in the range AFTER it was marked makes it live, with a notice', () => {
    const octReopened = period('2026-10', 'open', [...oct.events, ev('reopened', '2026-11-20T10:00:00.000Z')]);
    expect(resolveSource({ ...range, snapshots: [], periods: [sep, octReopened], finals: [final] })).toEqual({
      source: 'live',
      status: 'draft',
      notice:
        'This range was marked final on 5 Nov 2026, but October 2026 was reopened on 20 Nov 2026. These figures are live until every month is closed again and the statement is marked final again.',
    });
  });

  // The race: a reopen began just before the mark but waited for its lock on the month, so its event is stamped (start of its
  // transaction) EARLIER than `markedAt`, although it took effect after the mark.
  const RACE_REOPEN = ev('reopened', '2026-11-05T07:59:59.500Z');
  const RACE_NOTICE =
    'This range was marked final on 5 Nov 2026, but October 2026 was reopened around that time. These figures are live until every month is closed again and the statement is marked final again.';

  it('race: a reopen stamped before the mark that left the month open makes the final live, with a notice', () => {
    const octOpen = period('2026-10', 'open', [...oct.events, RACE_REOPEN]);
    expect(resolveSource({ ...range, snapshots: [], periods: [sep, octOpen], finals: [final] })).toEqual({ source: 'live', status: 'draft', notice: RACE_NOTICE });
  });

  it('race: after the month is closed again the old final stays out of date (the new close is later than the mark)', () => {
    const octClosedAgain = period('2026-10', 'closed', [...oct.events, RACE_REOPEN, ev('close_approved', '2026-11-06T09:00:00.000Z')]);
    expect(resolveSource({ ...range, snapshots: [], periods: [sep, octClosedAgain], finals: [final] })).toEqual({ source: 'live', status: 'draft', notice: RACE_NOTICE });
    // the same events given in any order give the same answer
    const shuffled = period('2026-10', 'closed', [ev('close_approved', '2026-11-06T09:00:00.000Z'), RACE_REOPEN, ...oct.events]);
    expect(resolveSource({ ...range, snapshots: [], periods: [shuffled, sep].reverse(), finals: [final] })).toEqual({ source: 'live', status: 'draft', notice: RACE_NOTICE });
  });

  it('race: a month that is not closed now is never final, even with no event later than the mark; "closing" counts as not closed', () => {
    const octClosing = period('2026-10', 'closing', [...oct.events, RACE_REOPEN, ev('close_requested', '2026-11-04T09:00:00.000Z')]);
    expect(resolveSource({ ...range, snapshots: [], periods: [sep, octClosing], finals: [final] }).source).toBe('live');
    const octNoEvents = period('2026-10', 'open', []);
    expect(resolveSource({ ...range, snapshots: [], periods: [sep, octNoEvents], finals: [final] })).toMatchObject({ source: 'live', notice: RACE_NOTICE });
  });

  it('race: a final marked AFTER the second close is valid, and replaces the stale one', () => {
    const octClosedAgain = period('2026-10', 'closed', [...oct.events, RACE_REOPEN, ev('close_approved', '2026-11-06T09:00:00.000Z')]);
    const second: FinalFact = { ...final, markedAt: '2026-11-07T08:00:00.000Z' };
    expect(resolveSource({ ...range, snapshots: [], periods: [sep, octClosedAgain], finals: [final, second] })).toEqual({ source: 'final', status: 'final', final: second });
  });

  it('a close_approved event of a month outside the range does not matter', () => {
    const augClosedLater = period('2026-08', 'closed', [ev('close_approved', '2026-11-20T10:00:00.000Z')]);
    expect(resolveSource({ ...range, snapshots: [], periods: [augClosedLater, sep, oct], finals: [final] }).source).toBe('final');
  });

  it('a reopen of a month outside the range does not matter', () => {
    const augReopened = period('2026-08', 'open', [ev('reopened', '2026-11-20T10:00:00.000Z')]);
    expect(resolveSource({ ...range, snapshots: [], periods: [augReopened, sep, oct], finals: [final] }).source).toBe('final');
  });

  it('a later final replaces a superseded earlier one', () => {
    const octReopened = period('2026-10', 'closed', [...oct.events, ev('reopened', '2026-11-20T10:00:00.000Z'), ev('close_approved', '2026-11-25T09:00:00.000Z')]);
    const second: FinalFact = { ...final, markedAt: '2026-11-26T08:00:00.000Z' };
    expect(resolveSource({ ...range, snapshots: [], periods: [sep, octReopened], finals: [final, second] })).toEqual({ source: 'final', status: 'final', final: second });
  });

  it('a final for another type, or another range, is not this statement', () => {
    expect(resolveSource({ ...range, type: 'income', snapshots: [], periods: [sep, oct], finals: [final] }).source).toBe('live');
    expect(resolveSource({ ...range, to: '2026-10-30', snapshots: [], periods: [sep, oct], finals: [final] }).source).toBe('live');
    expect(resolveSource({ ...range, from: '2026-09-02', snapshots: [], periods: [sep, oct], finals: [final] }).source).toBe('live');
  });

  it('a whole closed month is decided by rule 1 first, even when a final exists', () => {
    const mon = { type: 'balance-sheet', from: '2026-11-01', to: '2026-11-30' };
    const finalOfNov: FinalFact = { ...final, from: '2026-11-01', to: '2026-11-30' };
    expect(resolveSource({ ...mon, periods: [closedOnce], snapshots: [], finals: [finalOfNov] })).toEqual({ source: 'live', status: 'draft', notice: SNAPSHOT_PENDING_NOTICE });
    expect(resolveSource({ ...mon, periods: [closedOnce], snapshots: [snap1], finals: [finalOfNov] }).source).toBe('snapshot');
  });
});

describe('staleFinal (a final stands only while every month is closed and no reopen or close came after the mark)', () => {
  const MARK = '2026-11-05T08:00:00.000Z';
  const oct = period('2026-10', 'closed', [ev('close_approved', '2026-11-02T09:00:00.000Z')]);
  const sep = period('2026-09', 'closed', [ev('close_approved', '2026-10-02T09:00:00.000Z')]);
  const months = ['2026-09', '2026-10'];

  it('is null when both months are closed and every event is before the mark (an event AT the mark is not later)', () => {
    expect(staleFinal([sep, oct], months, MARK)).toBeNull();
    const equal = period('2026-10', 'closed', [ev('close_approved', MARK)]);
    expect(staleFinal([sep, equal], months, MARK)).toBeNull();
  });

  it('a reopen after the mark: kind reopened, with its month and time (the latest one wins)', () => {
    const twice = period('2026-10', 'open', [...oct.events, ev('reopened', '2026-11-10T09:00:00.000Z'), ev('reopened', '2026-11-12T09:00:00.000Z')]);
    expect(staleFinal([sep, twice], months, MARK)).toEqual({ month: '2026-10', at: '2026-11-12T09:00:00.000Z', kind: 'reopened' });
  });

  it('a close after the mark with no reopen event after it (the race): kind changed', () => {
    const closedAgain = period('2026-10', 'closed', [...oct.events, ev('reopened', '2026-11-05T07:59:59.999Z'), ev('close_approved', '2026-11-06T09:00:00.000Z')]);
    expect(staleFinal([sep, closedAgain], months, MARK)).toEqual({ month: '2026-10', at: '2026-11-06T09:00:00.000Z', kind: 'changed' });
  });

  it('a month that is open now, with its reopen stamped before the mark: kind changed, at the reopen time', () => {
    const open = period('2026-10', 'open', [...oct.events, ev('reopened', '2026-11-05T07:59:59.999Z')]);
    expect(staleFinal([sep, open], months, MARK)).toEqual({ month: '2026-10', at: '2026-11-05T07:59:59.999Z', kind: 'changed' });
  });

  it('a month with no row is open and so stale (at the mark when there is no event)', () => {
    expect(staleFinal([sep], months, MARK)).toEqual({ month: '2026-10', at: MARK, kind: 'changed' });
  });

  it('only the months asked for count', () => {
    const augOpen = period('2026-08', 'open', [ev('reopened', '2026-11-20T09:00:00.000Z')]);
    expect(staleFinal([augOpen, sep, oct], months, MARK)).toBeNull();
  });
});

describe('resolveSource for reports and unknown types', () => {
  it('a report is always live, whatever rows exist', () => {
    const final: FinalFact = { type: 'balance-sheet', from: '2026-11-01', to: '2026-11-30', markedAt: '2026-12-05T08:00:00.000Z', markedByEmpId: null };
    for (const type of ['trial-balance', 'general-ledger', 'ar-aging', 'ap-due', 'profit-by-project', 'tax-payable', 'nonsense']) {
      expect(resolveSource({ ...base, type, periods: [closedOnce], snapshots: [snap1], finals: [final] })).toEqual({ source: 'live', status: 'draft' });
    }
  });

  it('knows which types are statements', () => {
    for (const t of ['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive']) expect(isStatementType(t)).toBe(true);
    for (const t of ['trial-balance', 'ar-aging', '', 'Balance-Sheet']) expect(isStatementType(t)).toBe(false);
  });
});

describe('finalEligibility (design 4.13)', () => {
  const sep = period('2026-09', 'closed', [ev('close_approved', '2026-10-02T09:00:00.000Z')]);
  const oct = period('2026-10', 'closed', [ev('close_approved', '2026-11-02T09:00:00.000Z')]);
  const passing = [...GOLDEN_MARK_FINAL.checks];
  const input = { type: 'balance-sheet', from: '2026-09-01', to: '2026-10-31', periods: [sep, oct], checks: passing, finals: [] as FinalFact[] };

  it('the Sep to Oct dataset: both months closed and all checks passing gives ok', () => {
    expect(passing).toHaveLength(6);
    expect(passing.every((c) => c.pass)).toBe(true);
    expect(finalEligibility(input)).toEqual({ ok: true });
  });

  it('not one of the five statements gives not_a_statement', () => {
    for (const type of ['trial-balance', 'general-ledger', 'ar-aging', 'ap-due', 'profit-by-project', 'tax-payable', 'x']) {
      expect(finalEligibility({ ...input, type })).toEqual({ ok: false, code: 'not_a_statement' });
    }
  });

  it('a whole single closed month gives already_snapshot (its snapshot is the fixed record)', () => {
    expect(finalEligibility({ ...input, from: '2026-10-01', to: '2026-10-31' })).toEqual({ ok: false, code: 'already_snapshot' });
  });

  it('a single month that is not whole, or a range of several whole months, can still be marked final', () => {
    expect(finalEligibility({ ...input, from: '2026-10-01', to: '2026-10-15' })).toEqual({ ok: true });
    expect(finalEligibility({ ...input, from: '2026-09-10', to: '2026-10-20' })).toEqual({ ok: true });
  });

  it('range 1 Jul to 31 Aug with July closed and August open gives period_not_closed with ["2026-08"]', () => {
    const jul = period('2026-07', 'closed', [ev('close_approved', '2026-08-02T09:00:00.000Z')]);
    expect(finalEligibility({ ...input, from: '2026-07-01', to: '2026-08-31', periods: [jul, period('2026-08', 'open')] })).toEqual({
      ok: false,
      code: 'period_not_closed',
      months: ['2026-08'],
    });
  });

  it('lists every month that is not closed: open, closing and a month with no row', () => {
    const jul = period('2026-07', 'open');
    const aug = period('2026-08', 'closing', [ev('close_requested', '2026-09-01T09:00:00.000Z')]);
    expect(finalEligibility({ ...input, from: '2026-07-01', to: '2026-09-30', periods: [jul, aug, sep] })).toEqual({ ok: false, code: 'period_not_closed', months: ['2026-07', '2026-08'] });
    expect(finalEligibility({ ...input, from: '2026-07-01', to: '2026-08-31', periods: [] })).toEqual({ ok: false, code: 'period_not_closed', months: ['2026-07', '2026-08'] });
  });

  it('a single whole month that is still open is period_not_closed, not already_snapshot', () => {
    expect(finalEligibility({ ...input, from: '2026-11-01', to: '2026-11-30', periods: [period('2026-11', 'open')] })).toEqual({ ok: false, code: 'period_not_closed', months: ['2026-11'] });
  });

  it('a failing check gives checks_failed with the label of each failing check', () => {
    const failing = GOLDEN_JUL_AUG.checks.map((c, i) => (i === 2 ? { ...c, pass: false } : c));
    expect(finalEligibility({ ...input, checks: failing })).toEqual({ ok: false, code: 'checks_failed', failedChecks: ['Closing cash must equal cash and bank on the balance sheet'] });
    const two = GOLDEN_JUL_AUG.checks.map((c, i) => (i === 0 || i === 5 ? { ...c, pass: false } : c));
    expect(finalEligibility({ ...input, checks: two })).toMatchObject({ code: 'checks_failed', failedChecks: ['Assets must equal liabilities plus equity', 'Total debits must equal total credits'] });
  });

  it('a valid final that is already there gives already_final; one a reopen made out of date does not', () => {
    const final: FinalFact = { type: 'balance-sheet', from: '2026-09-01', to: '2026-10-31', markedAt: '2026-11-05T08:00:00.000Z', markedByEmpId: 'ACV-0003' };
    expect(finalEligibility({ ...input, finals: [final] })).toEqual({ ok: false, code: 'already_final' });
    const octReopenedAndClosed = period('2026-10', 'closed', [...oct.events, ev('reopened', '2026-11-20T10:00:00.000Z'), ev('close_approved', '2026-11-25T09:00:00.000Z')]);
    expect(finalEligibility({ ...input, periods: [sep, octReopenedAndClosed], finals: [final] })).toEqual({ ok: true });
    expect(finalEligibility({ ...input, finals: [{ ...final, type: 'income' }] })).toEqual({ ok: true });
  });

  it('race: a final whose reopen is stamped before the mark does not block a new mark once the month is closed again', () => {
    const final: FinalFact = { type: 'balance-sheet', from: '2026-09-01', to: '2026-10-31', markedAt: '2026-11-05T08:00:00.000Z', markedByEmpId: 'ACV-0003' };
    const race = ev('reopened', '2026-11-05T07:59:59.500Z');
    // the month is open: not closed
    const octOpen = period('2026-10', 'open', [...oct.events, race]);
    expect(finalEligibility({ ...input, periods: [sep, octOpen], finals: [final] })).toEqual({ ok: false, code: 'period_not_closed', months: ['2026-10'] });
    // closed again after the mark: the old final is stale, so a new one may be stored
    const octClosedAgain = period('2026-10', 'closed', [...oct.events, race, ev('close_approved', '2026-11-06T09:00:00.000Z')]);
    expect(finalEligibility({ ...input, periods: [sep, octClosedAgain], finals: [final] })).toEqual({ ok: true });
    // a final marked after that second close stands
    const second: FinalFact = { ...final, markedAt: '2026-11-07T08:00:00.000Z' };
    expect(finalEligibility({ ...input, periods: [sep, octClosedAgain], finals: [final, second] })).toEqual({ ok: false, code: 'already_final' });
  });

  it('the reasons are checked in the order of the design', () => {
    const failing = [{ label: 'x', pass: false }];
    const open = [period('2026-09', 'open'), period('2026-10', 'open')];
    // not a statement beats everything
    expect(finalEligibility({ ...input, type: 'ar-aging', periods: open, checks: failing })).toMatchObject({ code: 'not_a_statement' });
    // a closed month that is already a snapshot beats the checks
    expect(finalEligibility({ ...input, from: '2026-10-01', to: '2026-10-31', checks: failing })).toMatchObject({ code: 'already_snapshot' });
    // a month not closed beats a failing check
    expect(finalEligibility({ ...input, periods: open, checks: failing })).toMatchObject({ code: 'period_not_closed' });
    // a failing check beats an existing final
    const final: FinalFact = { type: 'balance-sheet', from: '2026-09-01', to: '2026-10-31', markedAt: '2026-11-05T08:00:00.000Z', markedByEmpId: null };
    expect(finalEligibility({ ...input, checks: failing, finals: [final] })).toMatchObject({ code: 'checks_failed' });
  });

  it('accepts the checks of the contract view as well (only label and pass are read)', () => {
    expect(finalEligibility({ ...input, checks: [{ label: 'a', pass: true }] })).toEqual({ ok: true });
  });
});
