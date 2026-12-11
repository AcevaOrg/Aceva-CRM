import { describe, expect, it } from 'vitest';
import { assertSafeObjectKey } from '../backup-target';
import {
  BACKUP_OVERDUE_HOURS,
  DAILY_KEPT,
  MONTHLY_KEPT,
  RESTORE_TEST_DUE_DAYS,
  RUN_STALE_AFTER_MS,
  backupFlags,
  backupHealth,
  backupKind,
  backupObjectKey,
  canStartRun,
  copyCounts,
  durationMinutes,
  isCopy,
  isMonthlyCopy,
  isRunInProgress,
  isSuccessfulRun,
  lastSuccessAt,
  manualJobKey,
  nextBackupAt,
  nextRestoreTestAt,
  nightlyJobKey,
  nightlyJobToArm,
  nightlyRunAt,
  parseBackupObjectKey,
  pkMonthOf,
  restoreTestDue,
  restoreTestJobKey,
  restoreTestRunAt,
  restoreTestStatus,
  selectCopiesToKeep,
  sizeMb,
  type BackupRunFact,
  type RestoreTestFact,
} from './backup-rules';

let counter = 0;
function run(startedAt: string, extra: Partial<BackupRunFact> = {}): BackupRunFact {
  counter += 1;
  const start = new Date(startedAt);
  return {
    id: `run-${String(counter).padStart(4, '0')}`,
    status: 'succeeded',
    isMonthly: false,
    startedAt: start,
    finishedAt: new Date(start.getTime() + 12 * 60_000),
    prunedAt: null,
    dbRef: `db/aceva-db-${counter}.pgdump.enc`,
    dbSha256: 'a'.repeat(64),
    keyId: '8f05ffd1031c5114',
    ...extra,
  };
}

/** The nightly run of a Pakistan day: 02:00 there. Written with the offset so the test does not depend on the code it tests. */
function nightly(day: string, extra: Partial<BackupRunFact> = {}): BackupRunFact {
  return run(`${day}T02:00:00+05:00`, extra);
}

function days(from: string, count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
  return out;
}

const ids = (list: BackupRunFact[]) => list.map((r) => r.id);

describe('what counts as a successful run', () => {
  it('needs the status, a finish time and the three things a restore needs', () => {
    expect(isSuccessfulRun(nightly('2026-11-20'))).toBe(true);
    expect(isSuccessfulRun(nightly('2026-11-20', { status: 'failed' }))).toBe(false);
    expect(isSuccessfulRun(nightly('2026-11-20', { status: 'running', finishedAt: null }))).toBe(false);
    expect(isSuccessfulRun(nightly('2026-11-20', { finishedAt: null }))).toBe(false);
    expect(isSuccessfulRun(nightly('2026-11-20', { dbRef: null }))).toBe(false);
    expect(isSuccessfulRun(nightly('2026-11-20', { dbSha256: null }))).toBe(false);
    expect(isSuccessfulRun(nightly('2026-11-20', { keyId: null }))).toBe(false);
  });

  it('is a copy only while it was not pruned', () => {
    expect(isCopy(nightly('2026-11-20'))).toBe(true);
    expect(isCopy(nightly('2026-11-20', { prunedAt: new Date('2026-12-30T00:00:00Z') }))).toBe(false);
    expect(isSuccessfulRun(nightly('2026-11-20', { prunedAt: new Date('2026-12-30T00:00:00Z') }))).toBe(true);
    expect(isCopy(nightly('2026-11-20', { status: 'failed' }))).toBe(false);
  });

  it('is called daily or monthly on the screen', () => {
    expect(backupKind({ isMonthly: true })).toBe('monthly');
    expect(backupKind({ isMonthly: false })).toBe('daily');
  });

  it('finds the newest successful run', () => {
    const runs = [nightly('2026-11-18'), nightly('2026-11-20'), nightly('2026-11-21', { status: 'failed' }), nightly('2026-11-19')];
    expect(lastSuccessAt(runs)?.toISOString()).toBe('2026-11-19T21:00:00.000Z');
    expect(lastSuccessAt([nightly('2026-11-21', { status: 'failed' })])).toBeNull();
    expect(lastSuccessAt([])).toBeNull();
  });
});

describe('isMonthlyCopy: the first successful backup of a Pakistan month', () => {
  it('is true for the first run of December, which starts on 30 November in UTC', () => {
    // 02:00 on 1 December in Pakistan is 21:00 on 30 November in UTC: the month is decided in Pakistan time.
    const november = days('2026-11-01', 30).map((day) => nightly(day));
    const firstOfDecember = new Date('2026-12-01T02:00:00+05:00');
    expect(firstOfDecember.toISOString()).toBe('2026-11-30T21:00:00.000Z');
    expect(isMonthlyCopy(november, firstOfDecember)).toBe(true);
    expect(pkMonthOf(firstOfDecember)).toBe('2026-12');
  });

  it('is false for the second run of a month', () => {
    const runs = [nightly('2026-12-01')];
    expect(isMonthlyCopy(runs, new Date('2026-12-02T02:00:00+05:00'))).toBe(false);
  });

  it('is true for a catch-up run on the 2nd when the 1st had no successful run (failed or missing)', () => {
    expect(isMonthlyCopy([nightly('2026-11-30')], new Date('2026-12-02T02:00:00+05:00'))).toBe(true);
    expect(isMonthlyCopy([nightly('2026-12-01', { status: 'failed' })], new Date('2026-12-02T02:00:00+05:00'))).toBe(true);
    expect(isMonthlyCopy([nightly('2026-12-01', { status: 'running', finishedAt: null })], new Date('2026-12-02T02:00:00+05:00'))).toBe(true);
  });

  it('still counts an earlier run that was pruned, and ignores later runs', () => {
    expect(isMonthlyCopy([nightly('2026-12-01', { prunedAt: new Date('2027-02-01T00:00:00Z') })], new Date('2026-12-05T02:00:00+05:00'))).toBe(false);
    expect(isMonthlyCopy([nightly('2026-12-09')], new Date('2026-12-05T02:00:00+05:00'))).toBe(true);
  });

  it('is true for the very first run ever', () => {
    expect(isMonthlyCopy([], new Date('2026-11-20T02:00:00+05:00'))).toBe(true);
  });
});

describe('selectCopiesToKeep', () => {
  it('keeps 30 daily copies and the monthly ones, and prunes the rest (40 nightly runs, 1 Nov to 10 Dec)', () => {
    const runs = days('2026-11-01', 40).map((day) => nightly(day, { isMonthly: day === '2026-11-01' || day === '2026-12-01' }));
    const plan = selectCopiesToKeep(runs, new Date('2026-12-10T12:00:00+05:00'));
    // 11 Nov to 10 Dec (30 days) and the monthly copy of 1 Nov
    expect(plan.keep).toHaveLength(31);
    expect(plan.keep[0]).toBe(runs[0].id); // 1 Nov
    expect(plan.keep.slice(1)).toEqual(ids(runs.slice(10)));
    // 2 to 10 Nov
    expect(plan.prune).toEqual(ids(runs.slice(1, 10)));
    expect(plan.prune).toHaveLength(9);
    expect(DAILY_KEPT).toBe(30);
  });

  it('keeps the 12 newest monthly copies and prunes the older ones (14 monthly copies)', () => {
    const monthDays = ['2025-10-01', '2025-11-01', '2025-12-01', '2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01'];
    const runs = monthDays.map((day) => nightly(day, { isMonthly: true }));
    const plan = selectCopiesToKeep(runs, new Date('2026-11-20T12:00:00+05:00'));
    expect(plan.prune).toEqual(ids(runs.slice(0, 2)));
    expect(plan.keep).toEqual(ids(runs.slice(2)));
    expect(MONTHLY_KEPT).toBe(12);
  });

  it('keeps nothing else when all monthly copies fit and none is old', () => {
    const runs = days('2026-11-01', 20).map((day) => nightly(day));
    const plan = selectCopiesToKeep(runs, new Date('2026-11-20T12:00:00+05:00'));
    expect(plan.prune).toEqual([]);
    expect(plan.keep).toHaveLength(20);
  });

  it('treats the window in Pakistan days: the copy of the 31st day back goes, the 30th day back stays', () => {
    const now = new Date('2026-12-10T00:30:00+05:00'); // still 10 December in Pakistan, though 9 December in UTC
    const edge = nightly('2026-11-11'); // 30th day counting today
    const outside = nightly('2026-11-10');
    const newest = nightly('2026-12-10');
    const plan = selectCopiesToKeep([outside, edge, newest], now);
    expect(plan.keep).toEqual(ids([edge, newest]));
    expect(plan.prune).toEqual(ids([outside]));
  });

  it('never counts failed or running runs, and never lists them for pruning', () => {
    const failed = nightly('2026-09-01', { status: 'failed' });
    const running = nightly('2026-09-02', { status: 'running', finishedAt: null });
    const old = nightly('2026-09-03');
    const recent = nightly('2026-11-20');
    const plan = selectCopiesToKeep([failed, running, old, recent], new Date('2026-11-20T12:00:00+05:00'));
    expect(plan.prune).toEqual(ids([old]));
    expect(plan.keep).toEqual(ids([recent]));
    expect([...plan.keep, ...plan.prune]).not.toContain(failed.id);
    expect([...plan.keep, ...plan.prune]).not.toContain(running.id);
  });

  it('always keeps the newest copy, even when it is months old and nothing else was made', () => {
    const lonely = nightly('2026-03-01');
    const plan = selectCopiesToKeep([lonely], new Date('2026-11-20T12:00:00+05:00'));
    expect(plan).toEqual({ keep: [lonely.id], prune: [] });
    const oldest = nightly('2026-02-01');
    expect(selectCopiesToKeep([oldest, lonely], new Date('2026-11-20T12:00:00+05:00'))).toEqual({ keep: [lonely.id], prune: [oldest.id] });
  });

  it('keeps the newest copy even when a failed run is newer still', () => {
    const copy = nightly('2026-08-01');
    const failedRecent = nightly('2026-11-19', { status: 'failed' });
    expect(selectCopiesToKeep([copy, failedRecent], new Date('2026-11-20T12:00:00+05:00')).keep).toEqual([copy.id]);
  });

  it('ignores copies that were already pruned and does not depend on the order of the input', () => {
    const gone = nightly('2026-06-01', { prunedAt: new Date('2026-07-15T00:00:00Z') });
    const a = nightly('2026-07-01');
    const b = nightly('2026-11-20');
    const forward = selectCopiesToKeep([gone, a, b], new Date('2026-11-20T12:00:00+05:00'));
    const backward = selectCopiesToKeep([b, a, gone], new Date('2026-11-20T12:00:00+05:00'));
    expect(forward).toEqual(backward);
    expect(forward.prune).toEqual([a.id]);
    expect(forward.keep).toEqual([b.id]);
  });

  it('does not change its input', () => {
    const runs = [nightly('2026-11-20'), nightly('2026-01-01')];
    const copy = runs.map((r) => ({ ...r }));
    selectCopiesToKeep(runs, new Date('2026-11-20T12:00:00+05:00'));
    expect(runs).toEqual(copy);
  });

  it('gives nothing for no runs', () => {
    expect(selectCopiesToKeep([], new Date())).toEqual({ keep: [], prune: [] });
  });
});

describe('copyCounts', () => {
  it('counts the copies of the daily window and the monthly copies, with the plan numbers', () => {
    const runs = [
      ...days('2026-11-01', 20).map((day) => nightly(day, { isMonthly: day === '2026-11-01' })),
      nightly('2026-09-01', { isMonthly: true }),
      nightly('2026-08-01', { isMonthly: true, prunedAt: new Date('2026-11-01T00:00:00Z') }),
      nightly('2026-11-19', { status: 'failed' }),
    ];
    expect(copyCounts(runs, new Date('2026-11-20T12:00:00+05:00'))).toEqual({ dailyCopies: 20, dailyKept: 30, monthlyCopies: 2, monthlyKept: 12 });
  });

  it('never shows more monthly copies than the plan keeps', () => {
    const runs = days('2025-01-01', 400).map((day) => nightly(day, { isMonthly: true }));
    expect(copyCounts(runs, new Date('2026-02-05T12:00:00+05:00')).monthlyCopies).toBe(12);
  });
});

describe('when things run (Pakistan time)', () => {
  it('runs the nightly backup at 02:00, which is 21:00 UTC the day before', () => {
    expect(nightlyRunAt('2026-11-21').toISOString()).toBe('2026-11-20T21:00:00.000Z');
    expect(nightlyJobKey('2026-11-21')).toBe('backup.nightly:2026-11-21');
    expect(() => nightlyRunAt('21 Nov')).toThrow(RangeError);
  });

  it('finds the next nightly backup after a moment', () => {
    expect(nextBackupAt(new Date('2026-11-20T10:00:00.000Z')).toISOString()).toBe('2026-11-20T21:00:00.000Z');
    expect(nextBackupAt(new Date('2026-11-20T20:59:59.999Z')).toISOString()).toBe('2026-11-20T21:00:00.000Z');
    expect(nextBackupAt(new Date('2026-11-20T21:00:00.000Z')).toISOString()).toBe('2026-11-21T21:00:00.000Z');
    expect(nextBackupAt(new Date('2026-11-20T21:30:00.000Z')).toISOString()).toBe('2026-11-21T21:00:00.000Z');
    expect(nextBackupAt(new Date('2026-12-31T20:00:00.000Z')).toISOString()).toBe('2026-12-31T21:00:00.000Z');
    expect(nextBackupAt(new Date('2026-12-31T22:00:00.000Z')).toISOString()).toBe('2027-01-01T21:00:00.000Z');
  });

  it('arms today\'s nightly job, due at once when 02:00 has passed (a server that was off catches up once)', () => {
    expect(nightlyJobToArm(new Date('2026-11-20T10:00:00.000Z'))).toEqual({ day: '2026-11-20', runAt: new Date('2026-11-19T21:00:00.000Z'), dedupeKey: 'backup.nightly:2026-11-20' });
    expect(nightlyJobToArm(new Date('2026-11-20T20:00:00.000Z'))).toEqual({ day: '2026-11-21', runAt: new Date('2026-11-20T21:00:00.000Z'), dedupeKey: 'backup.nightly:2026-11-21' });
  });

  it('names a manual run by its id', () => {
    expect(manualJobKey('0B1C3A52-77F4-4A6E-9C0D-1F5E8D2A4B66')).toBe('backup.manual:0b1c3a52-77f4-4a6e-9c0d-1f5e8d2a4b66');
    expect(() => manualJobKey('not-a-uuid')).toThrow(RangeError);
  });

  it('runs the restore test at 03:00 on the 2nd of each month, which is 22:00 UTC on the 1st', () => {
    expect(restoreTestRunAt('2026-12').toISOString()).toBe('2026-12-01T22:00:00.000Z');
    expect(restoreTestJobKey('2026-12')).toBe('backup.restore_test:2026-12');
    expect(() => restoreTestRunAt('2026-13')).toThrow(RangeError);
    expect(nextRestoreTestAt(new Date('2026-11-20T10:00:00.000Z')).toISOString()).toBe('2026-12-01T22:00:00.000Z');
    expect(nextRestoreTestAt(new Date('2026-12-01T21:59:59.000Z')).toISOString()).toBe('2026-12-01T22:00:00.000Z');
    expect(nextRestoreTestAt(new Date('2026-12-01T22:00:00.000Z')).toISOString()).toBe('2027-01-01T22:00:00.000Z');
    expect(nextRestoreTestAt(new Date('2026-12-15T10:00:00.000Z')).toISOString()).toBe('2027-01-01T22:00:00.000Z');
    expect(nextRestoreTestAt(new Date('2026-11-01T10:00:00.000Z')).toISOString()).toBe('2026-11-01T22:00:00.000Z');
  });
});

describe('restore tests', () => {
  const test = (testedAt: string, ok = true, kind: RestoreTestFact['kind'] = 'automatic'): RestoreTestFact => ({ testedAt: new Date(testedAt), ok, kind });

  it('are due when no test passed in the last 35 days', () => {
    expect(restoreTestDue([test('2026-11-02T00:00:00Z')], new Date('2026-12-10T00:00:00Z'))).toBe(true);
    expect(restoreTestDue([test('2026-11-10T00:00:00Z')], new Date('2026-12-10T00:00:00Z'))).toBe(false);
    expect(restoreTestDue([], new Date('2026-12-10T00:00:00Z'))).toBe(true);
    expect(RESTORE_TEST_DUE_DAYS).toBe(35);
  });

  it('count exactly 35 days as still fine and 35 days and a moment as due', () => {
    const now = new Date('2026-12-10T12:00:00.000Z');
    const exactly = new Date(now.getTime() - 35 * 86_400_000);
    expect(restoreTestDue([{ testedAt: exactly, ok: true, kind: 'manual' }], now)).toBe(false);
    expect(restoreTestDue([{ testedAt: new Date(exactly.getTime() - 1), ok: true, kind: 'manual' }], now)).toBe(true);
  });

  it('do not count a failed test', () => {
    expect(restoreTestDue([test('2026-12-09T00:00:00Z', false)], new Date('2026-12-10T00:00:00Z'))).toBe(true);
    expect(restoreTestDue([test('2026-12-09T00:00:00Z', false), test('2026-12-01T00:00:00Z', true)], new Date('2026-12-10T00:00:00Z'))).toBe(false);
  });

  it('have status words: never, ok, due, failed (the newest test decides)', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    expect(restoreTestStatus([], now)).toEqual({ state: 'never', word: 'No restore test has been recorded yet' });
    expect(restoreTestStatus([test('2026-12-10T01:00:00Z')], now)).toEqual({ state: 'ok', word: 'The last restore test passed today' });
    expect(restoreTestStatus([test('2026-12-09T01:00:00Z')], now).word).toBe('The last restore test passed yesterday');
    expect(restoreTestStatus([test('2026-12-01T01:00:00Z')], now).word).toBe('The last restore test passed 9 days ago');
    expect(restoreTestStatus([test('2026-10-01T01:00:00Z')], now)).toEqual({ state: 'due', word: 'A restore test is due: the last one passed 70 days ago' });
    expect(restoreTestStatus([test('2026-12-09T01:00:00Z', false), test('2026-12-01T01:00:00Z', true)], now)).toEqual({ state: 'failed', word: 'The last restore test failed (yesterday)' });
    expect(restoreTestStatus([test('2026-12-09T01:00:00Z', false), test('2026-12-10T01:00:00Z', true)], now).state).toBe('ok');
  });
});

describe('the state of the runs', () => {
  const now = new Date('2026-11-20T12:00:00+05:00');

  it('says a run is in progress for two hours, then treats it as dead', () => {
    const fresh = nightly('2026-11-20', { status: 'running', finishedAt: null });
    expect(isRunInProgress([fresh], new Date(fresh.startedAt.getTime() + 60 * 60_000))).toBe(true);
    expect(isRunInProgress([fresh], new Date(fresh.startedAt.getTime() + RUN_STALE_AFTER_MS))).toBe(false);
    expect(isRunInProgress([nightly('2026-11-20')], now)).toBe(false);
    expect(canStartRun([fresh], new Date(fresh.startedAt.getTime() + 1000))).toEqual({ ok: false, reason: 'backup_running' });
    expect(canStartRun([fresh], new Date(fresh.startedAt.getTime() + RUN_STALE_AFTER_MS + 1))).toEqual({ ok: true });
    expect(canStartRun([], now)).toEqual({ ok: true });
  });

  it('has a health state decided by the newest finished run', () => {
    expect(backupHealth([], now)).toEqual({ state: 'never', ok: false, word: 'No backup has run yet' });
    expect(backupHealth([nightly('2026-11-20', { status: 'running', finishedAt: null })], now).state).toBe('never');
    expect(backupHealth([nightly('2026-11-20')], now)).toMatchObject({ state: 'ok', ok: true });
    expect(backupHealth([nightly('2026-11-19'), nightly('2026-11-20', { status: 'failed' })], now)).toEqual({ state: 'failed', ok: false, word: 'The last backup failed' });
    expect(backupHealth([nightly('2026-11-19', { status: 'failed' }), nightly('2026-11-20')], now).state).toBe('ok');
    expect(backupHealth([nightly('2026-11-17')], now)).toMatchObject({ state: 'overdue', ok: false });
    expect(BACKUP_OVERDUE_HOURS).toBe(26);
  });

  it('is overdue after 26 hours, not before', () => {
    const base = new Date('2026-11-20T02:00:00+05:00');
    const runs = [nightly('2026-11-20')];
    expect(backupHealth(runs, new Date(base.getTime() + 26 * 3_600_000)).state).toBe('ok');
    expect(backupHealth(runs, new Date(base.getTime() + 26 * 3_600_000 + 1)).state).toBe('overdue');
  });
});

describe('backupFlags (configured and off-site)', () => {
  it('is configured only when switched on and the key is there', () => {
    expect(backupFlags({ enabled: true, hasKey: true, targetOffsite: false })).toEqual({ configured: true, offsite: false, storageWord: 'Stored on this server, not off-site' });
    expect(backupFlags({ enabled: false, hasKey: true, targetOffsite: false }).configured).toBe(false);
    expect(backupFlags({ enabled: true, hasKey: false, targetOffsite: false }).configured).toBe(false);
    expect(backupFlags({ enabled: false, hasKey: false, targetOffsite: false }).storageWord).toBe('Not set up: backups are switched off or the key is missing');
  });

  it('is off-site only when configured AND the target is somewhere else; a folder on this server never is', () => {
    expect(backupFlags({ enabled: true, hasKey: true, targetOffsite: true })).toEqual({ configured: true, offsite: true, storageWord: 'Stored off-site' });
    expect(backupFlags({ enabled: false, hasKey: true, targetOffsite: true }).offsite).toBe(false);
    expect(backupFlags({ enabled: true, hasKey: true, targetOffsite: false }).offsite).toBe(false);
  });
});

describe('object keys', () => {
  const runId = '0b1c3a52-77f4-4a6e-9c0d-1f5e8d2a4b66';
  const startedAt = new Date('2026-11-20T21:00:00.000Z');

  it('are the names of the design', () => {
    expect(backupObjectKey('db', runId, startedAt)).toBe('db/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc');
    expect(backupObjectKey('files', runId, startedAt)).toBe('files/aceva-files-20261120T210000Z-0b1c3a52.acvarc.enc');
    expect(backupObjectKey('manifest', runId, startedAt)).toBe('manifest/aceva-manifest-20261120T210000Z-0b1c3a52.json');
  });

  it('are keys every target accepts', () => {
    for (const kind of ['db', 'files', 'manifest'] as const) expect(() => assertSafeObjectKey(backupObjectKey(kind, runId, startedAt))).not.toThrow();
  });

  it('are read back to their kind, time and run', () => {
    for (const kind of ['db', 'files', 'manifest'] as const) {
      expect(parseBackupObjectKey(backupObjectKey(kind, runId, startedAt))).toEqual({ kind, startedAt, runShort: '0b1c3a52' });
    }
    expect(parseBackupObjectKey('db/other.enc')).toBeNull();
    expect(parseBackupObjectKey('files/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc')).toBeNull();
    expect(parseBackupObjectKey('db/aceva-db-20261320T210000Z-0b1c3a52.pgdump.enc')).toBeNull();
    expect(parseBackupObjectKey('')).toBeNull();
  });

  it('refuse a run id that is not a UUID start', () => {
    expect(() => backupObjectKey('db', 'nothex!!', startedAt)).toThrow(RangeError);
    expect(() => backupObjectKey('db', '../..', startedAt)).toThrow(RangeError);
    expect(() => backupObjectKey('db', runId, new Date('nope'))).toThrow(RangeError);
    expect(backupObjectKey('db', runId.toUpperCase(), startedAt)).toBe('db/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc');
  });
});

describe('numbers for the screen', () => {
  it('rounds a duration up to whole minutes', () => {
    expect(durationMinutes(new Date('2026-11-20T21:00:00Z'), new Date('2026-11-20T21:00:20Z'))).toBe(1);
    expect(durationMinutes(new Date('2026-11-20T21:00:00Z'), new Date('2026-11-20T21:12:00Z'))).toBe(12);
    expect(durationMinutes(new Date('2026-11-20T21:00:00Z'), new Date('2026-11-20T21:00:00Z'))).toBe(0);
    expect(durationMinutes(new Date('2026-11-20T21:10:00Z'), new Date('2026-11-20T21:00:00Z'))).toBe(0);
  });

  it('writes sizes in megabytes with one decimal', () => {
    expect(sizeMb(0)).toBe(0);
    expect(sizeMb(1_048_576)).toBe(1);
    expect(sizeMb(52_428_800)).toBe(50);
    expect(sizeMb(1_572_864)).toBe(1.5);
    expect(sizeMb(-5)).toBe(0);
  });
});
