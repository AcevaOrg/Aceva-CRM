import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_CHAIN_FAILURE_REASONS,
  AUDIT_CHECK_TRIGGERS,
  BACKUP_KINDS,
  BACKUP_NOTE_MAX,
  BACKUP_NOTE_MIN,
  BACKUP_OFFSITE_ERROR_MAX,
  BACKUP_RESTORE_TEST_KINDS,
  BACKUP_RESTORE_TEST_MAX_MINUTES,
  BACKUP_RUN_STATUSES,
  BACKUP_TRIGGERS,
  ESSENTIAL_NOTIFICATION_TYPES,
  notificationLinkSchema,
} from '@aceva/contracts';
import { CHAIN_FAILURE_REASONS } from '../audit/rules/audit-chain';
import { backupObjectKey, manualJobKey, nightlyJobKey } from '../backup/rules/backup-rules';
import { unsafeObjectKeyReason } from '../backup/backup-target';
import { OFFSITE_REASONS } from '../backup/offsite/offsite-errors';
import { isAppLink } from '../notifications/rules/notification-rules';
import { auditChainPrefix, businessKeyTemplate, eventKeyTemplate, isValidDedupeKey, resolveDedupeKey, scorecardDraftsPrefix, summaryKey } from '../notifications/rules/notification-dedupe';

/**
 * Module 12, schema task: the word lists and patterns that the migrations carry as TEXT must be the ones of the TypeScript code that
 * writes the rows. This test reads the migration files and the Prisma schema as text and compares, with no database, so a list that drifts
 * (a new essential notification type, a sixth failure reason) fails here before it fails in production. What the SQL DOES with the lists
 * (the checks accept the right values and refuse the wrong ones) is proved against a real database by `test/m12-schema.test.ts`.
 * The notification tables are Module 14's (migration 20261118090000_cycle3_foundation, already applied); Module 12 only adds a guard.
 */
const PRISMA_DIR = resolve(__dirname, '../../prisma');
const MIGRATIONS_DIR = join(PRISMA_DIR, 'migrations');
const FOLDERS = ['20261218120000_m12_audit_chain', '20261218120100_m12_notification_rules', '20261218120200_m12_backups'] as const;
const read = (folder: string): string => readFileSync(join(MIGRATIONS_DIR, folder, 'migration.sql'), 'utf8');
const chainSql = read(FOLDERS[0]);
const guardSql = read(FOLDERS[1]);
const backupsSql = read(FOLDERS[2]);
/** Module 14's tables, applied long before this module: the notification CHECKs live here. */
const foundationSql = read('20261118090000_cycle3_foundation');
/** The newest migration that was already applied when Modules 10 to 12 were added, and the ones added with them, in order. */
const NEWEST_APPLIED = '20261217090000_daily_expenses';
const ADDED = [
  '20261218090000_m10_m12_permissions',
  '20261218100000_m10_statements',
  '20261218110000_m11_spreadsheet',
  '20261218120000_m12_audit_chain',
  '20261218120100_m12_notification_rules',
  '20261218120200_m12_backups',
  '20261218130000_m12_backup_offsite',
  '20261218140000_m12_alert_rules_one_place', // copies the saved alert rules to where Module 12 reads them
  '20261218150000_restore_safe_tool_rule', // lets a saved copy of the database be restored
];
/** SQL without its comments. */
const codeOf = (sql: string): string => sql.replace(/--.*$/gm, '');
/** The later Module 12 migration of the off-site copy records (one new table). */
const OFFSITE_FOLDER = '20261218130000_m12_backup_offsite';
const offsiteSql = read(OFFSITE_FOLDER);
const schema = readFileSync(join(PRISMA_DIR, 'schema.prisma'), 'utf8');

/** The text of `ALTER TABLE "table" ADD CONSTRAINT "name" CHECK (...)`, up to the closing `);` at the end of a line. */
function check(sql: string, table: string, name: string): string {
  const match = new RegExp(`ALTER TABLE "${table}" ADD CONSTRAINT "${name}"\\s+CHECK \\(([\\s\\S]*?)\\);\\r?\\n`).exec(sql);
  expect(match, `${table}.${name}`).not.toBeNull();
  return match![1]!;
}
const words = (text: string): string[] => [...text.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
/** The words inside the first `IN (...)` of a check body. */
function inList(body: string): string[] {
  const start = body.indexOf(' IN (');
  expect(start, 'an IN list').toBeGreaterThanOrEqual(0);
  return words(body.slice(start, body.indexOf(')', start)));
}
/** Every `~ '<pattern>'` of a text, as JavaScript regular expressions. */
const patterns = (text: string): RegExp[] => [...text.matchAll(/ ~ '([^']+)'/g)].map((m) => new RegExp(m[1]!));

describe('the three migrations exist, in order, and are additive', () => {
  it('the folders are the ones of RECONCILIATION A.12, directly after the Module 11 migration', () => {
    const all = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{14}_/.test(f)).sort();
    const at = all.indexOf('20261218110000_m11_spreadsheet');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(all.slice(at + 1, at + 4)).toEqual([...FOLDERS]);
    expect(all.indexOf(OFFSITE_FOLDER)).toBeGreaterThan(all.indexOf(FOLDERS[2])); // the off-site one comes after the backups it records
  });

  it('all the new migrations sort after every migration that was already applied, so they run last and in this order', () => {
    const all = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{14}_/.test(f)).sort();
    expect(all.indexOf('20261211090000_m15_commission')).toBeLessThan(all.indexOf(NEWEST_APPLIED));
    const at = all.indexOf(NEWEST_APPLIED);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(all.slice(at + 1, at + 1 + ADDED.length)).toEqual(ADDED);
  });

  it('writes no data and never touches audit_log: no INSERT, UPDATE, DELETE, no trigger or column on audit_log', () => {
    for (const sql of [chainSql, guardSql, backupsSql, offsiteSql]) {
      const code = sql.replace(/--.*$/gm, ''); // comments out
      expect(code).not.toMatch(/\b(INSERT\s+INTO|UPDATE\s+"?\w+"?\s+SET|DELETE\s+FROM|TRUNCATE\s+TABLE|DROP\s+(TABLE|COLUMN|TRIGGER|FUNCTION|INDEX)|RENAME)\b/i);
      expect(code).not.toMatch(/ALTER TABLE "audit_log"/);
      expect(code).not.toMatch(/(BEFORE|AFTER)[^;]*\bON "audit_log"/);
    }
  });

  it('every ALTER TABLE names a table the same migration creates', () => {
    for (const sql of [chainSql, backupsSql, offsiteSql]) {
      const created = new Set([...sql.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1]));
      const altered = [...sql.replace(/--.*$/gm, '').matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]!);
      expect(altered.length).toBeGreaterThan(0);
      for (const table of altered) expect(created.has(table), table).toBe(true);
    }
  });

  it('the notification guard migration creates and alters no table: one function, its three triggers and the unread index', () => {
    const code = codeOf(guardSql);
    expect(code).not.toMatch(/CREATE TABLE|ALTER TABLE|ADD CONSTRAINT|ADD COLUMN/i);
    expect([...code.matchAll(/CREATE FUNCTION "(\w+)"/g)].map((m) => m[1])).toEqual(['notifications_guard']);
    expect([...code.matchAll(/CREATE TRIGGER "(\w+)"[^;]*? ON "(\w+)"/g)].map((m) => [m[1], m[2]])).toEqual([
      ['notifications_guard_update', 'notifications'],
      ['notifications_guard_delete', 'notifications'],
      ['notifications_no_truncate', 'notifications'],
    ]);
    expect([...code.matchAll(/CREATE INDEX "(\w+)" ON "(\w+)"\("(\w+)"\) WHERE "read_at" IS NULL/g)].map((m) => [m[1], m[2], m[3]])).toEqual([['notifications_unread_idx', 'notifications', 'recipient_id']]);
    // the only update it lets through is the one the application makes: read_at from empty to a time
    expect(code).toContain("(to_jsonb(NEW) - 'read_at') IS DISTINCT FROM (to_jsonb(OLD) - 'read_at')");
  });

  it('the Prisma schema has the five models between the M12 markers, mapped to the five tables', () => {
    const block = /\/\/ ===== M12 models BEGIN =====([\s\S]*?)\/\/ ===== M12 models END =====/.exec(schema);
    expect(block, 'the M12 block').not.toBeNull();
    const models = [...block![1]!.matchAll(/^model (\w+) \{/gm)].map((m) => m[1]);
    expect(models).toEqual(['AuditChainRow', 'AuditIntegrityCheck', 'BackupRun', 'BackupOffsiteCopy', 'BackupRestoreTest']);
    const tables = [...block![1]!.matchAll(/@@map\("(\w+)"\)/g)].map((m) => m[1]).sort();
    expect(tables).toEqual(['audit_chain', 'audit_integrity_checks', 'backup_offsite_copies', 'backup_restore_tests', 'backup_runs']);
    // the notification models are Module 14's, outside the Module 12 block, each once
    for (const model of ['Notification', 'NotificationPreference', 'NotificationDelivery']) expect([...schema.matchAll(new RegExp(`^model ${model} \\{`, 'gm'))], model).toHaveLength(1);
    const created = [...[chainSql, guardSql, backupsSql, offsiteSql].join('\n').matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1]).sort();
    expect(created).toEqual(tables);
  });
});

describe('the off-site record table carries the words and limits of the code', () => {
  it('the actions are copy and remove, and the error limit is the one of the status contract', () => {
    expect(inList(check(offsiteSql, 'backup_offsite_copies', 'backup_offsite_copies_action'))).toEqual(['copy', 'remove']);
    expect(check(offsiteSql, 'backup_offsite_copies', 'backup_offsite_copies_error')).toContain(`BETWEEN 1 AND ${BACKUP_OFFSITE_ERROR_MAX}`);
  });

  it('every sentence the program can store fits the column, on one line', () => {
    for (const text of Object.values(OFFSITE_REASONS)) {
      expect(text.length, text).toBeLessThanOrEqual(BACKUP_OFFSITE_ERROR_MAX);
      expect([...text].some((c) => c.charCodeAt(0) < 0x20), text).toBe(false);
    }
  });
});

describe('the audit chain tables carry the words of the audit code', () => {
  it('the failure reasons are the five of the event contract and of audit-chain.ts, in the same order', () => {
    const list = inList(check(chainSql, 'audit_integrity_checks', 'audit_integrity_checks_reason'));
    expect(list).toEqual([...AUDIT_CHAIN_FAILURE_REASONS]);
    expect(list).toEqual([...CHAIN_FAILURE_REASONS]);
  });

  it('the source of a check is job, manual or startup; the contract view maps job and startup to "schedule" and manual to "manual"', () => {
    expect(inList(check(chainSql, 'audit_integrity_checks', 'audit_integrity_checks_source'))).toEqual(['job', 'manual', 'startup']);
    // the contract view has two triggers: every database source must have one (job and startup are the server's own runs)
    expect([...AUDIT_CHECK_TRIGGERS]).toEqual(['schedule', 'manual']);
  });

  it('the anchor of a check comes from the previous check or from a backup manifest', () => {
    expect(inList(check(chainSql, 'audit_integrity_checks', 'audit_integrity_checks_anchor'))).toEqual(['previous_check', 'backup']);
  });

  it('a hash is 64 lower-case hexadecimal characters, the same pattern as isChainHash', () => {
    const sources = [check(chainSql, 'audit_chain', 'audit_chain_hash_format'), check(chainSql, 'audit_chain', 'audit_chain_prev_hash_format'), check(chainSql, 'audit_integrity_checks', 'audit_integrity_checks_head')];
    for (const body of sources) {
      const [pattern] = patterns(body);
      expect(pattern!.source).toBe('^[0-9a-f]{64}$');
    }
  });
});

describe('the notification rules in SQL are the ones of the notification code', () => {
  it('the essential types the database refuses to switch off are exactly ESSENTIAL_NOTIFICATION_TYPES', () => {
    const body = check(foundationSql, 'notification_preferences', 'notification_preferences_essential_always_emailed');
    expect(body).toMatch(/^NOT \("email_off" && ARRAY\[/);
    expect([...words(body)].sort()).toEqual([...ESSENTIAL_NOTIFICATION_TYPES].sort());
  });

  it('every link the code writes passes the contract and the database check; an outside address passes none of them', () => {
    const [pattern] = patterns(check(foundationSql, 'notifications', 'notifications_link_is_app_path'));
    const good = ['/', '/approvals', '/tasks?tab=1', '/leave/requests?status=open&page=2', '/audit#row-5', '/settings?section=alert-rules', '/a_b-c.d%20e'];
    const bad = ['', 'approvals', '//evil.example', 'https://evil.example', 'javascript:alert(1)', '/a b', '/a\\b', '/<script>', '/a\nb', '/a"b', "/a'b", '/a;b', '/a(b)', 'http:/x'];
    for (const link of good) {
      expect(isAppLink(link), link).toBe(true);
      expect(notificationLinkSchema.safeParse(link).success, link).toBe(true);
      expect(pattern!.test(link), link).toBe(true);
    }
    for (const link of bad) {
      expect(isAppLink(link), JSON.stringify(link)).toBe(false);
      expect(notificationLinkSchema.safeParse(link).success, JSON.stringify(link)).toBe(false);
    }
    // the database check is the last line: it refuses everything that does not start with exactly one slash
    for (const link of ['approvals', '//evil.example', 'https://evil.example', 'javascript:alert(1)', '']) expect(pattern!.test(link), JSON.stringify(link)).toBe(false);
    // isAppLink is the strictest (no ".." segment, at most 200): whatever the rules accept, the contract and the database accept too
    for (const link of [...good, '/a/../b', '/a//b', `/${'a'.repeat(250)}`]) {
      if (isAppLink(link)) expect(notificationLinkSchema.safeParse(link).success && pattern!.test(link), link).toBe(true);
    }
  });

  it('the dedupe rules build only keys of their own safe form, and refuse anything else', () => {
    const built = [
      resolveDedupeKey(eventKeyTemplate('0b1c3a52-1111-4222-8333-444455556666', 'approval_waiting'), 'ACV-0003'),
      resolveDedupeKey(businessKeyTemplate(scorecardDraftsPrefix('2026-10')), 'ACV-0004'),
      resolveDedupeKey(businessKeyTemplate(auditChainPrefix(57)), 'ACV-0001'),
      summaryKey('ACV-0003', '2026-11-24'),
    ];
    for (const key of built) expect(isValidDedupeKey(key), key).toBe(true);
    for (const key of ['a b', 'a/b', 'a;b', '', 'a\nb', 'é']) expect(isValidDedupeKey(key), JSON.stringify(key)).toBe(false);
  });
});

describe('the backup tables carry the words of the backup code', () => {
  it('the trigger, the status and the restore-test kind are the lists of the contracts', () => {
    expect(inList(check(backupsSql, 'backup_runs', 'backup_runs_trigger'))).toEqual([...BACKUP_TRIGGERS]);
    expect(inList(check(backupsSql, 'backup_runs', 'backup_runs_status'))).toEqual([...BACKUP_RUN_STATUSES]);
    expect(inList(check(backupsSql, 'backup_restore_tests', 'backup_restore_tests_kind'))).toEqual([...BACKUP_RESTORE_TEST_KINDS]);
  });

  it('the kind of a copy (daily, monthly) is the flag is_monthly: the contracts have exactly those two words', () => {
    expect([...BACKUP_KINDS]).toEqual(['daily', 'monthly']);
    expect(backupsSql).toMatch(/"is_monthly" BOOLEAN NOT NULL DEFAULT false/);
  });

  it('a restore test note is 3 to 500 characters and the duration 0 to 600 minutes, as in the contracts', () => {
    expect(check(backupsSql, 'backup_restore_tests', 'backup_restore_tests_note')).toContain(`BETWEEN ${BACKUP_NOTE_MIN} AND ${BACKUP_NOTE_MAX}`);
    expect(check(backupsSql, 'backup_restore_tests', 'backup_restore_tests_duration')).toContain(`BETWEEN 0 AND ${BACKUP_RESTORE_TEST_MAX_MINUTES}`);
  });

  it('the run keys are the ones nightlyJobKey and manualJobKey build', () => {
    const body = check(backupsSql, 'backup_runs', 'backup_runs_trigger_shape');
    const [nightly, manual] = patterns(body);
    expect(nightly!.test(nightlyJobKey('2026-11-24'))).toBe(true);
    expect(nightly!.test('backup.nightly:2026-11')).toBe(false);
    expect(nightly!.test(manualJobKey('0b1c3a52-1111-4222-8333-444455556666'))).toBe(false);
    expect(manual!.test(manualJobKey('0b1c3a52-1111-4222-8333-444455556666'))).toBe(true);
    expect(manual!.test('backup.manual:not-a-uuid')).toBe(false);
    expect(manual!.test(nightlyJobKey('2026-11-24'))).toBe(false);
  });

  it('the object key pattern accepts every key backupObjectKey builds and refuses what unsafeObjectKeyReason refuses', () => {
    const body = check(backupsSql, 'backup_runs', 'backup_runs_refs');
    const [pattern] = patterns(body);
    const at = new Date('2026-11-20T21:00:00.000Z');
    const run = '0b1c3a52-1111-4222-8333-444455556666';
    for (const kind of ['db', 'files', 'manifest'] as const) {
      const key = backupObjectKey(kind, run, at);
      expect(unsafeObjectKeyReason(key), key).toBeNull();
      expect(pattern!.test(key), key).toBe(true);
    }
    for (const key of ['demo/db-1', 'a', 'a/b.c-d_e']) expect(pattern!.test(key), key).toBe(true);
    for (const key of ['../x', '/abs', 'a//b', 'a/../b', 'a/', '-a', '.hidden', 'a b', 'a\\b', '']) {
      expect(unsafeObjectKeyReason(key), key).not.toBeNull();
      expect(pattern!.test(key), JSON.stringify(key)).toBe(false);
    }
    expect(body).toContain('<= 200');
  });

  it('the checksums are 64 hexadecimal characters, the same as the manifest schema', () => {
    const [pattern] = patterns(check(backupsSql, 'backup_runs', 'backup_runs_checksums'));
    expect(pattern!.source).toBe('^[0-9a-f]{64}$');
  });

  it('the guard of backup_runs lists the result columns a running run may change, and every one is a real column', () => {
    const list = /result_columns text\[\] := ARRAY\[([\s\S]*?)\];/.exec(backupsSql);
    expect(list).not.toBeNull();
    const result = words(list![1]!);
    const columns = new Set([...(/CREATE TABLE "backup_runs" \(([\s\S]*?)\n\);/.exec(backupsSql)![1]!).matchAll(/^\s+"(\w+)"/gm)].map((m) => m[1]));
    for (const column of result) expect(columns.has(column), column).toBe(true);
    // who started it, when, where it goes and the key of the run never change
    for (const fixed of ['id', 'trigger', 'target', 'started_at', 'triggered_by', 'dedupe_key', 'pruned_at']) expect(result).not.toContain(fixed);
  });
});
