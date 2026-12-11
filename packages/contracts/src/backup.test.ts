import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as backup from './backup';
import * as everything from './index';
import {
  BACKUP_DAILY_KEPT,
  BACKUP_ERROR_CODES,
  BACKUP_MONTHLY_KEPT,
  BACKUP_NOTE_MAX,
  BACKUP_NOTE_MIN,
  BACKUP_OFFSITE_ERROR_MAX,
  BACKUP_RECENT_RESTORE_TESTS,
  BACKUP_RECENT_RUNS,
  BACKUP_RESTORE_TEST_KINDS,
  BACKUP_RESTORE_TEST_MAX_MINUTES,
  BACKUP_RUN_STATUSES,
  BACKUP_TRIGGERS,
  backupErrorCodeSchema,
  backupKindSchema,
  backupRestoreChecksSchema,
  backupRestoreTestRequestSchema,
  backupRestoreTestViewSchema,
  backupRunAcceptedViewSchema,
  backupRunRequestSchema,
  backupRunRowViewSchema,
  backupStatusViewSchema,
  backupSummaryViewSchema,
  backupVerifyAcceptedViewSchema,
  backupVerifyRequestSchema,
} from './backup';
import { BACKUP_KINDS } from './events';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(true);
const bad = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(false);
function paths(schema: { safeParse: (v: unknown) => { success: boolean; error?: { issues: Array<{ path: PropertyKey[] }> } } }, value: unknown): string[] {
  const r = schema.safeParse(value);
  return r.success ? [] : (r.error?.issues ?? []).map((i) => i.path.join('.'));
}

const ID = '3f2b8c1e-5d4a-4b6f-9a0e-1c2d3e4f5a6b';
const ID2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const run = { id: ID, at: '2026-11-20T21:00:00.000Z', kind: 'daily', trigger: 'scheduled', status: 'succeeded', sizeMb: 412.6, ok: true, durationMin: 3.5 };
const checks = { decrypted: true, sha256: true, tocEntries: 412, filesOk: true, restoredToScratch: false, auditChainOk: null };
const automatic = { at: '2026-12-02T22:00:00.000Z', ok: true, by: 'system', durationMin: 2, note: 'Automatic check: copy decrypted, checksum matched, 412 entries listed', kind: 'automatic', checks };
const manual = { at: '2026-11-25T10:00:00.000Z', ok: true, by: 'ACV-0004', durationMin: 95, note: 'Restored the 20 November copy on the test server; login and ledger opened', kind: 'manual', checks: null };
const status = {
  configured: true,
  offsite: false,
  offsiteConfigured: false,
  offsiteCopiedAt: null,
  offsiteError: null,
  lastBackupAt: '2026-11-20T21:00:00.000Z',
  ok: true,
  nextBackupAt: '2026-11-21T21:00:00.000Z',
  dailyCopies: 30,
  monthlyCopies: 4,
  running: false,
  location: 'D:/aceva-backups',
  encrypted: true,
  dailyKept: 30,
  monthlyKept: 12,
  recent: [run, { ...run, id: ID2, at: '2026-11-19T21:00:00.000Z' }],
  lastRestoreTest: automatic,
  restoreTests: [automatic, manual],
};
const fresh = { ...status, configured: false, lastBackupAt: null, ok: false, nextBackupAt: null, dailyCopies: 0, monthlyCopies: 0, recent: [], lastRestoreTest: null, restoreTests: [], location: 'Not configured' };

describe('backup constants', () => {
  it('uses the two kinds of copy of the backup.completed event', () => {
    expect([...BACKUP_KINDS]).toEqual(['daily', 'monthly']);
    expect(backupKindSchema.options).toEqual([...BACKUP_KINDS]);
  });
  it('holds the plan numbers and lists', () => {
    expect([BACKUP_DAILY_KEPT, BACKUP_MONTHLY_KEPT, BACKUP_RECENT_RUNS, BACKUP_RECENT_RESTORE_TESTS]).toEqual([30, 12, 7, 6]);
    expect([...BACKUP_TRIGGERS]).toEqual(['scheduled', 'manual']);
    expect([...BACKUP_RUN_STATUSES]).toEqual(['running', 'succeeded', 'failed']);
    expect([...BACKUP_RESTORE_TEST_KINDS]).toEqual(['automatic', 'manual']);
    expect([BACKUP_NOTE_MIN, BACKUP_NOTE_MAX, BACKUP_RESTORE_TEST_MAX_MINUTES]).toEqual([3, 500, 600]);
  });
  it('names the three 409 codes', () => {
    expect([...BACKUP_ERROR_CODES]).toEqual(['backup_running', 'backup_not_configured', 'run_not_restorable']);
    for (const c of BACKUP_ERROR_CODES) ok(backupErrorCodeSchema, c);
    bad(backupErrorCodeSchema, 'backup_failed');
  });
});

describe('POST /backups/run and /backups/restore-tests/verify', () => {
  it('take an empty body, and a missing body counts as empty', () => {
    expect(backupRunRequestSchema.parse({})).toEqual({});
    expect(backupRunRequestSchema.parse(undefined)).toEqual({});
    expect(backupVerifyRequestSchema.parse({})).toEqual({});
    expect(backupVerifyRequestSchema.parse(undefined)).toEqual({});
  });
  it('refuse any field (nothing to choose, no path or key can be sent)', () => {
    for (const body of [{ target: 'D:/x' }, { key: 'k' }, { kind: 'monthly' }, { runId: ID }]) {
      bad(backupRunRequestSchema, body);
      bad(backupVerifyRequestSchema, body);
    }
  });
});

describe('POST /backups/restore-tests', () => {
  const body = { ok: true, durationMin: 95, note: 'Restored on the test server' };
  it('accepts a record with and without the run', () => {
    ok(backupRestoreTestRequestSchema, body);
    ok(backupRestoreTestRequestSchema, { ...body, runId: ID });
    ok(backupRestoreTestRequestSchema, { ...body, ok: false, note: 'Dump would not open' });
  });
  it('limits the minutes to 0 to 600', () => {
    for (const durationMin of [0, 1, 600]) ok(backupRestoreTestRequestSchema, { ...body, durationMin });
    for (const durationMin of [-1, 601, 1.5, '95', null]) bad(backupRestoreTestRequestSchema, { ...body, durationMin });
  });
  it('limits the note to 3 to 500 characters of one line', () => {
    ok(backupRestoreTestRequestSchema, { ...body, note: 'abc' });
    ok(backupRestoreTestRequestSchema, { ...body, note: 'x'.repeat(BACKUP_NOTE_MAX) });
    for (const note of ['', 'ab', '  ab  ', 'x'.repeat(BACKUP_NOTE_MAX + 1), 'two\nlines', 'tab\there', 'nul\u0000x', 'flip\u202Ex']) bad(backupRestoreTestRequestSchema, { ...body, note });
    expect(backupRestoreTestRequestSchema.parse({ ...body, note: '  checked  ' }).note).toBe('checked');
  });
  it('wants the result and refuses a bad run id and any other field', () => {
    bad(backupRestoreTestRequestSchema, { durationMin: 5, note: 'abc' });
    bad(backupRestoreTestRequestSchema, { ...body, ok: 'yes' });
    bad(backupRestoreTestRequestSchema, { ...body, runId: 'newest' });
    bad(backupRestoreTestRequestSchema, { ...body, runId: null });
    bad(backupRestoreTestRequestSchema, { ...body, by: 'ACV-0003' });
    bad(backupRestoreTestRequestSchema, { ...body, checks: checks });
  });
  it('treats markup in the note as text', () => {
    ok(backupRestoreTestRequestSchema, { ...body, note: 'Opened <b>ledger</b> and "payroll"; fine' });
  });
});

describe('backup run row', () => {
  it('accepts a good run, a monthly run, a manual run, a failed run and a run that is still going', () => {
    ok(backupRunRowViewSchema, run);
    ok(backupRunRowViewSchema, { ...run, kind: 'monthly' });
    ok(backupRunRowViewSchema, { ...run, trigger: 'manual' });
    ok(backupRunRowViewSchema, { ...run, status: 'failed', ok: false, sizeMb: 0 });
    ok(backupRunRowViewSchema, { ...run, status: 'running', ok: false, sizeMb: 0, durationMin: 0 });
  });
  it('keeps ok in step with the status', () => {
    expect(paths(backupRunRowViewSchema, { ...run, ok: false })).toEqual(['ok']);
    expect(paths(backupRunRowViewSchema, { ...run, status: 'failed' })).toEqual(['ok']);
    expect(paths(backupRunRowViewSchema, { ...run, status: 'running' })).toEqual(['ok']);
  });
  it('refuses a bad id, time, kind, trigger, status, size or duration, and any extra field', () => {
    for (const patch of [{ id: 'x' }, { at: 'now' }, { kind: 'weekly' }, { trigger: 'cron' }, { status: 'done' }, { sizeMb: -1 }, { sizeMb: '5' }, { durationMin: -0.5 }, { dbRef: 'db/x.enc' }, { sha256: 'a'.repeat(64) }, { keyId: 'b1' }]) bad(backupRunRowViewSchema, { ...run, ...patch });
  });
});

describe('restore test view', () => {
  it('accepts the automatic check and a person\'s record', () => {
    ok(backupRestoreTestViewSchema, automatic);
    ok(backupRestoreTestViewSchema, manual);
  });
  it('accepts a failed check, and checks with a restore into the scratch database', () => {
    ok(backupRestoreTestViewSchema, { ...automatic, ok: false, checks: { ...checks, sha256: false } });
    ok(backupRestoreTestViewSchema, { ...automatic, checks: { ...checks, restoredToScratch: true, auditChainOk: true } });
    ok(backupRestoreTestViewSchema, { ...automatic, checks: { decrypted: true, sha256: true, tocEntries: null, restoredToScratch: false, auditChainOk: null } });
  });
  it('ties the kind to who did it: an automatic check is by "system", a record is by a person', () => {
    expect(paths(backupRestoreTestViewSchema, { ...automatic, by: 'ACV-0003' })).toEqual(['by']);
    expect(paths(backupRestoreTestViewSchema, { ...manual, by: 'system' })).toEqual(['by']);
  });
  it('gives a manual record no automatic checks', () => {
    expect(paths(backupRestoreTestViewSchema, { ...manual, checks: checks })).toEqual(['checks']);
    bad(backupRestoreTestViewSchema, { ...automatic, checks: undefined });
  });
  it('refuses a bad time, who, duration, note, kind or extra field', () => {
    for (const patch of [{ at: 'x' }, { by: ID }, { by: 'admin' }, { durationMin: 601 }, { durationMin: 1.5 }, { note: 'ab' }, { note: 'x'.repeat(501) }, { kind: 'robot' }, { runId: ID }]) bad(backupRestoreTestViewSchema, { ...automatic, ...patch });
  });
  it('checks the checks: every flag a boolean, the table count a whole number or null, no extra key', () => {
    ok(backupRestoreChecksSchema, checks);
    for (const patch of [{ decrypted: 'yes' }, { tocEntries: -1 }, { tocEntries: 1.5 }, { auditChainOk: 'ok' }, { password: 'x' }, { restoredToScratch: null }]) bad(backupRestoreChecksSchema, { ...checks, ...patch });
    const { decrypted: _d, ...missing } = checks;
    bad(backupRestoreChecksSchema, missing);
    const { filesOk: _f, ...noFiles } = checks;
    ok(backupRestoreChecksSchema, noFiles);
  });
});

describe('GET /backups/status view', () => {
  it('accepts a normal status, a status of a system that never ran, and a status while a run is going', () => {
    ok(backupStatusViewSchema, status);
    ok(backupStatusViewSchema, fresh);
    ok(backupStatusViewSchema, { ...status, running: true, recent: [{ ...run, status: 'running', ok: false, sizeMb: 0, durationMin: 0 }, run] });
  });
  it('accepts a status whose last run failed', () => {
    ok(backupStatusViewSchema, { ...status, ok: false, recent: [{ ...run, status: 'failed', ok: false }, run] });
  });
  it('accepts an off-site target', () => {
    ok(backupStatusViewSchema, { ...status, offsite: true, location: 'Office NAS (encrypted copy)' });
  });
  it('says what happened to the copy on the second server: checked, failed or not there yet', () => {
    const configured = { ...status, offsiteConfigured: true };
    ok(backupStatusViewSchema, configured); // set up, not off-site yet
    ok(backupStatusViewSchema, { ...configured, offsite: true, offsiteCopiedAt: '2026-11-20T21:04:00.000Z' });
    ok(backupStatusViewSchema, { ...configured, offsiteError: 'Could not connect to the second server' });
    ok(backupStatusViewSchema, { ...configured, offsiteError: 'x'.repeat(BACKUP_OFFSITE_ERROR_MAX) });
  });
  it('keeps the off-site fields honest', () => {
    const copied = { ...status, offsiteConfigured: true, offsite: true, offsiteCopiedAt: '2026-11-20T21:04:00.000Z' };
    expect(paths(backupStatusViewSchema, { ...copied, offsite: false })).toEqual(['offsiteCopiedAt']);
    expect(paths(backupStatusViewSchema, { ...copied, offsiteConfigured: false })).toEqual(['offsiteCopiedAt']);
    expect(paths(backupStatusViewSchema, { ...copied, offsiteError: 'It failed' })).toEqual(['offsiteError']); // a checked copy has no error
    expect(paths(backupStatusViewSchema, { ...status, offsiteError: 'It failed' })).toEqual(['offsiteError']); // not set up, no error
    for (const patch of [{ offsiteError: '' }, { offsiteError: 'x'.repeat(BACKUP_OFFSITE_ERROR_MAX + 1) }, { offsiteError: 'two\nlines' }, { offsiteCopiedAt: 'yesterday' }, { offsiteConfigured: 'yes' }, { offsiteConfigured: undefined }, { offsiteCopiedAt: undefined }, { offsiteError: undefined }]) bad(backupStatusViewSchema, { ...status, offsiteConfigured: true, ...patch });
  });
  it('never carries the address, the user or the folder of the second server', () => {
    for (const extra of [{ offsiteHost: '203.0.113.10' }, { offsiteUser: 'acevabackup' }, { offsitePath: '/srv/aceva-backups' }, { offsiteKeyFile: 'C:/keys/k' }]) bad(backupStatusViewSchema, { ...status, ...extra });
    bad(backupSummaryViewSchema, { configured: true, offsite: false, offsiteConfigured: true, lastBackupAt: null, ok: false, nextBackupAt: null, dailyCopies: 0, monthlyCopies: 0, running: false, lastRestoreTest: null });
  });
  it('fixes the plan numbers: encrypted, 30 daily and 12 monthly copies kept', () => {
    bad(backupStatusViewSchema, { ...status, encrypted: false });
    bad(backupStatusViewSchema, { ...status, dailyKept: 31 });
    bad(backupStatusViewSchema, { ...status, monthlyKept: 24 });
  });
  it('says ok is false when nothing has been backed up', () => {
    expect(paths(backupStatusViewSchema, { ...fresh, ok: true })).toEqual(['ok']);
  });
  it('lists at most 7 runs and 6 restore tests', () => {
    ok(backupStatusViewSchema, { ...status, recent: Array.from({ length: BACKUP_RECENT_RUNS }, () => run) });
    bad(backupStatusViewSchema, { ...status, recent: Array.from({ length: BACKUP_RECENT_RUNS + 1 }, () => run) });
    ok(backupStatusViewSchema, { ...status, restoreTests: Array.from({ length: BACKUP_RECENT_RESTORE_TESTS }, () => automatic) });
    bad(backupStatusViewSchema, { ...status, restoreTests: Array.from({ length: BACKUP_RECENT_RESTORE_TESTS + 1 }, () => automatic) });
  });
  it('keeps the last restore test and the list together', () => {
    expect(paths(backupStatusViewSchema, { ...status, restoreTests: [] })).toEqual(['restoreTests']);
    expect(paths(backupStatusViewSchema, { ...status, lastRestoreTest: null })).toEqual(['lastRestoreTest']);
  });
  it('refuses bad counts, times and flags', () => {
    for (const patch of [{ dailyCopies: -1 }, { dailyCopies: 1.5 }, { monthlyCopies: '4' }, { nextBackupAt: 'tomorrow' }, { lastBackupAt: 'x' }, { running: 'no' }, { configured: 1 }, { offsite: null }, { location: '' }, { location: 'x'.repeat(301) }]) bad(backupStatusViewSchema, { ...status, ...patch });
  });
  it('can never carry a key, a key id, a connection string or the path of one copy', () => {
    for (const extra of [{ encryptionKey: 'abc' }, { keyId: 'b1' }, { databaseUrl: 'postgres://u:p@h/db' }, { dbRef: 'db/aceva-db-1.pgdump.enc' }, { sha256: 'a'.repeat(64) }, { pgDumpPath: 'C:/pg/bin' }]) bad(backupStatusViewSchema, { ...status, ...extra });
    bad(backupStatusViewSchema, { ...status, recent: [{ ...run, dbRef: 'db/x' }] });
  });
});

describe('Home backup summary', () => {
  const summary = { configured: true, offsite: false, lastBackupAt: '2026-11-20T21:00:00.000Z', ok: true, nextBackupAt: '2026-11-21T21:00:00.000Z', dailyCopies: 30, monthlyCopies: 4, running: false, lastRestoreTest: { at: '2026-12-02T22:00:00.000Z', ok: true } };
  it('accepts the compact part of the status', () => {
    ok(backupSummaryViewSchema, summary);
    ok(backupSummaryViewSchema, { ...summary, lastRestoreTest: null });
    ok(backupSummaryViewSchema, { ...summary, configured: false, lastBackupAt: null, ok: false, nextBackupAt: null, dailyCopies: 0, monthlyCopies: 0 });
  });
  it('refuses the long parts of the status and bad values', () => {
    for (const extra of [{ recent: [] }, { restoreTests: [] }, { location: 'D:/x' }, { encrypted: true }]) bad(backupSummaryViewSchema, { ...summary, ...extra });
    bad(backupSummaryViewSchema, { ...summary, lastRestoreTest: { at: 'x', ok: true } });
    bad(backupSummaryViewSchema, { ...summary, lastRestoreTest: { at: '2026-12-02T22:00:00.000Z', ok: true, note: 'x' } });
    bad(backupSummaryViewSchema, { ...summary, dailyCopies: -1 });
  });
});

describe('accepted answers', () => {
  it('POST /backups/run answers the run id', () => {
    ok(backupRunAcceptedViewSchema, { runId: ID });
    bad(backupRunAcceptedViewSchema, { runId: 'x' });
    bad(backupRunAcceptedViewSchema, {});
    bad(backupRunAcceptedViewSchema, { runId: ID, path: 'D:/x' });
  });
  it('POST /backups/restore-tests/verify answers the job name', () => {
    ok(backupVerifyAcceptedViewSchema, { jobId: 'backup.restore_test:2026-12' });
    ok(backupVerifyAcceptedViewSchema, { jobId: ID });
    bad(backupVerifyAcceptedViewSchema, { jobId: '' });
    bad(backupVerifyAcceptedViewSchema, { jobId: 'x'.repeat(121) });
    bad(backupVerifyAcceptedViewSchema, { jobId: 7 });
  });
});

// ----------------------------------------------------------------------------------------------------------------- no clashes

/** Every name a contracts file exports, types and interfaces included (those do not exist at run time, so the source is read). */
function exportedNames(text: string): string[] {
  const names = new Set<string>();
  for (const m of text.matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:const|let|var|function|class|enum|interface|type)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]!);
  for (const m of text.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of m[1]!.split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return [...names];
}

describe('no name clashes with the other contracts files', () => {
  const dir = __dirname;
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'index.ts');
  const own = exportedNames(readFileSync(join(dir, 'backup.ts'), 'utf8'));

  it('reads this file and the others', () => {
    expect(files).toEqual(expect.arrayContaining(['backup.ts', 'events.ts', 'audit.ts', 'shared.ts']));
    expect(own.length).toBeGreaterThan(30);
    expect(own).toContain('BackupStatusView'); // a type: found only because the source is read
    expect(own).toContain('backupStatusViewSchema');
  });
  it('backup.ts exports no name that another contracts file exports', () => {
    const clashes: string[] = [];
    for (const file of files.filter((f) => f !== 'backup.ts')) {
      const others = new Set(exportedNames(readFileSync(join(dir, file), 'utf8')));
      for (const name of own) if (others.has(name)) clashes.push(`${name} (also in ${file})`);
    }
    expect(clashes).toEqual([]);
  });
  it('every name starts with Backup (any case style)', () => {
    expect(own.filter((n) => !/^(?:Backup|backup|BACKUP_)/.test(n))).toEqual([]);
  });
  it('does not define the kinds of copy again (events.ts owns BACKUP_KINDS)', () => {
    expect(own).not.toContain('BACKUP_KINDS');
  });
  it('reaches the website and the server through index.ts: every run-time name is the same object there', () => {
    const all = everything as Record<string, unknown>;
    const values = Object.keys(backup);
    expect(values.length).toBeGreaterThan(25);
    for (const name of values) expect(all[name], name).toBe((backup as Record<string, unknown>)[name]);
  });
  it('index.ts has the one export line for backup', () => {
    const index = readFileSync(join(dir, 'index.ts'), 'utf8');
    expect(index.match(/export \* from '\.\/backup';/g)).toHaveLength(1);
  });
});
