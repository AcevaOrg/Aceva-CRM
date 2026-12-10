import { describe, expect, it } from 'vitest';
import { FINANCIAL_STATEMENT_TYPES } from '@aceva/contracts';
import {
  missingTypes,
  monthsMissingSnapshot,
  SNAPSHOT_BACKFILL_JOB,
  SNAPSHOT_CONSUMER,
  snapshotAuditAction,
  snapshotAuditDetails,
  snapshotBackfillKey,
  snapshotTargetId,
  snapshotVersionToTake,
  type SnapshotRowFact,
} from './statement-snapshot-rules';
import type { PeriodFact } from './statement-status';

const E = (action: string, at: string) => ({ action, at });
const CLOSE_1 = E('close_requested', '2026-08-01T05:00:00.000Z');
const APPROVE_1 = E('close_approved', '2026-08-01T06:00:00.000Z');
const REOPEN = E('reopened', '2026-08-05T06:00:00.000Z');
const APPROVE_2 = E('close_approved', '2026-08-06T06:00:00.000Z');

const period = (month: string, status: PeriodFact['status'], events: PeriodFact['events']): PeriodFact => ({ month, status, events });
const rows = (month: string, version: number, types: readonly string[] = FINANCIAL_STATEMENT_TYPES): SnapshotRowFact[] => types.map((type) => ({ month, version, type }));

describe('names that never change once deployed', () => {
  it('the consumer and the job', () => {
    expect(SNAPSHOT_CONSUMER).toBe('statements.snapshot');
    expect(SNAPSHOT_BACKFILL_JOB).toBe('statements.snapshot_backfill');
  });

  it('one backfill job per month AND close version: the dedupe key is the job name, the month and the version, so a later close has its own job', () => {
    expect(snapshotBackfillKey('2026-07', 1)).toBe('statements.snapshot_backfill:2026-07:1');
    expect(snapshotBackfillKey('2026-07', 2)).toBe('statements.snapshot_backfill:2026-07:2');
    expect(snapshotBackfillKey('2026-07', 2)).not.toBe(snapshotBackfillKey('2026-07', 1));
    expect(snapshotBackfillKey('2026-08', 1)).not.toBe(snapshotBackfillKey('2026-07', 1));
  });
});

describe('snapshotVersionToTake: the close number, only while the month is closed', () => {
  it('a month closed once is version 1', () => {
    expect(snapshotVersionToTake(period('2026-07', 'closed', [CLOSE_1, APPROVE_1]))).toBe(1);
  });

  it('close, reopen, close is version 2 (design 4.14)', () => {
    expect(snapshotVersionToTake(period('2026-07', 'closed', [CLOSE_1, APPROVE_1, REOPEN, APPROVE_2]))).toBe(2);
  });

  it('an open month, a month waiting for approval and a reopened month have nothing to snapshot', () => {
    expect(snapshotVersionToTake(period('2026-07', 'open', []))).toBeNull();
    expect(snapshotVersionToTake(period('2026-07', 'closing', [CLOSE_1]))).toBeNull();
    expect(snapshotVersionToTake(period('2026-07', 'open', [CLOSE_1, APPROVE_1, REOPEN]))).toBeNull();
  });

  it('a "closed" month with no close_approved event has nothing to snapshot (version 0 does not exist)', () => {
    expect(snapshotVersionToTake(period('2026-07', 'closed', []))).toBeNull();
    expect(snapshotVersionToTake(period('2026-07', 'closed', [CLOSE_1]))).toBeNull();
  });
});

describe('missingTypes', () => {
  it('all five are missing when nothing is stored', () => {
    expect(missingTypes([], '2026-07', 1)).toEqual([...FINANCIAL_STATEMENT_TYPES]);
  });

  it('none is missing when all five are stored for the version', () => {
    expect(missingTypes(rows('2026-07', 1), '2026-07', 1)).toEqual([]);
  });

  it('names exactly the types that are not there, in the order of the five statements', () => {
    expect(missingTypes(rows('2026-07', 1, ['income', 'equity']), '2026-07', 1)).toEqual(['balance-sheet', 'cash-flow', 'comprehensive']);
  });

  it('rows of another version or another month do not count', () => {
    expect(missingTypes(rows('2026-07', 1), '2026-07', 2)).toEqual([...FINANCIAL_STATEMENT_TYPES]);
    expect(missingTypes(rows('2026-06', 1), '2026-07', 1)).toEqual([...FINANCIAL_STATEMENT_TYPES]);
  });
});

describe('monthsMissingSnapshot: the closed months whose CURRENT close has no complete snapshot', () => {
  const closedOnce = (month: string) => period(month, 'closed', [APPROVE_1]);

  it('lists a closed month with no rows, oldest month first', () => {
    expect(monthsMissingSnapshot([closedOnce('2026-09'), closedOnce('2026-07')], [])).toEqual(['2026-07', '2026-09']);
  });

  it('does not list a month whose current close is complete', () => {
    expect(monthsMissingSnapshot([closedOnce('2026-07')], rows('2026-07', 1))).toEqual([]);
  });

  it('lists a month whose version 1 is stored but whose current close is version 2', () => {
    const second = period('2026-07', 'closed', [APPROVE_1, REOPEN, APPROVE_2]);
    expect(monthsMissingSnapshot([second], rows('2026-07', 1))).toEqual(['2026-07']);
    expect(monthsMissingSnapshot([second], [...rows('2026-07', 1), ...rows('2026-07', 2)])).toEqual([]);
  });

  it('lists a month with only some of the five stored (the repair stores the rest or the unique key refuses it)', () => {
    expect(monthsMissingSnapshot([closedOnce('2026-07')], rows('2026-07', 1, ['income']))).toEqual(['2026-07']);
  });

  it('never lists an open, closing or reopened month, or a closed month with no close event', () => {
    const periods = [period('2026-05', 'open', []), period('2026-06', 'closing', [CLOSE_1]), period('2026-07', 'open', [APPROVE_1, REOPEN]), period('2026-08', 'closed', [])];
    expect(monthsMissingSnapshot(periods, [])).toEqual([]);
  });
});

describe('the audit row of a snapshot', () => {
  it('the action is statements.snapshot_created for the consumer and statements.snapshot_backfilled for the job', () => {
    expect(snapshotAuditAction('close')).toBe('statements.snapshot_created');
    expect(snapshotAuditAction('backfill')).toBe('statements.snapshot_backfilled');
  });

  it('the target is <month>:v<version>', () => {
    expect(snapshotTargetId('2026-07', 2)).toBe('2026-07:v2');
  });

  it('the details are { month, version, types, allChecksPass, closedByEmpId } and nothing else', () => {
    const details = snapshotAuditDetails({ month: '2026-07', version: 1, types: FINANCIAL_STATEMENT_TYPES, allChecksPass: false, closedByEmpId: 'ACV-0003' });
    expect(details).toEqual({ month: '2026-07', version: 1, types: [...FINANCIAL_STATEMENT_TYPES], allChecksPass: false, closedByEmpId: 'ACV-0003' });
    expect(Object.keys(details).sort()).toEqual(['allChecksPass', 'closedByEmpId', 'month', 'types', 'version']);
    expect(JSON.stringify(details)).not.toMatch(/\d+\.\d{2}/);
  });

  it('an unknown approver is null, never an invented id', () => {
    expect(snapshotAuditDetails({ month: '2026-07', version: 1, types: FINANCIAL_STATEMENT_TYPES, allChecksPass: true, closedByEmpId: null }).closedByEmpId).toBeNull();
  });

  it('refuses a month that is not YYYY-MM, a version below 1 and an id that is not an Emp-ID', () => {
    const ok = { month: '2026-07', version: 1, types: FINANCIAL_STATEMENT_TYPES, allChecksPass: true, closedByEmpId: 'ACV-0003' };
    expect(() => snapshotAuditDetails({ ...ok, month: '2026-7' })).toThrow();
    expect(() => snapshotAuditDetails({ ...ok, version: 0 })).toThrow();
    expect(() => snapshotAuditDetails({ ...ok, closedByEmpId: '3f2a9c1e-0000-4000-8000-000000000000' })).toThrow();
  });
});
