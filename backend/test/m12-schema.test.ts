import { ESSENTIAL_NOTIFICATION_TYPES, notificationTypeSchema } from '@aceva/contracts';
import { Client, type QueryResult } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { utcPoolConfig } from '../src/prisma/connection';
import { createTestPrisma, inRolledBackTransaction } from './helpers/prisma';
import { testDatabaseUrl } from './helpers/env';
import { resetTestDatabase } from './helpers/reset-db';
import type { PrismaClient } from '../src/generated/prisma/client';

/**
 * Module 12, schema task: the new tables of the migrations (`audit_chain`, `audit_integrity_checks`, `backup_runs`,
 * `backup_restore_tests`, and the off-site `backup_offsite_copies`), the guard Module 12 adds to Module 14's `notifications` table, and
 * the rules the database itself keeps: every CHECK accepts the right values and refuses the wrong ones, every insert-only trigger
 * refuses UPDATE, DELETE and TRUNCATE (also by direct SQL), a notification can only be marked read, once, the backup runs move only
 * along their path, and the audit_log table is exactly what the earlier migrations made (no column, no trigger from this module).
 *
 * Everything runs inside ONE transaction that is rolled back at the end (each probe inside its own savepoint), except the concurrency
 * probes at the very end, which need real commits: the database is rebuilt when the file finishes.
 */
let client: Client;

/** A SQL value: text is quoted, `raw(...)` is inserted as it is, null is NULL. */
class Raw {
  constructor(readonly sql: string) {}
}
const raw = (sql: string): Raw => new Raw(sql);
function lit(value: unknown): string {
  if (value instanceof Raw) return value.sql;
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return `'${String(value).replace(/'/g, "''")}'`;
}
const json = (value: unknown): Raw => raw(`'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`);
function insert(table: string, row: Record<string, unknown>): string {
  const keys = Object.keys(row);
  return `INSERT INTO "${table}" (${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${keys.map((k) => lit(row[k])).join(', ')})`;
}

/** Runs SQL inside a savepoint and always rolls it back; returns the error message, or null when the database accepted it. */
async function attempt(sql: string): Promise<string | null> {
  await client.query('SAVEPOINT attempt');
  try {
    await client.query(sql);
    return null;
  } catch (error) {
    return String((error as Error).message);
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT attempt');
    await client.query('RELEASE SAVEPOINT attempt');
  }
}

/** Runs SQL and returns the rows of the LAST statement, inside a savepoint that is always rolled back. */
async function probe<T extends Record<string, unknown> = Record<string, unknown>>(sql: string): Promise<T[]> {
  await client.query('SAVEPOINT probe');
  try {
    const result: unknown = await client.query(sql); // several statements give an array of results
    const last = (Array.isArray(result) ? result[result.length - 1] : result) as QueryResult;
    return last.rows as T[];
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT probe');
    await client.query('RELEASE SAVEPOINT probe');
  }
}
const rowsOf = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => (await client.query(sql)).rows as T[];
/** Names in the order JavaScript sorts them, so the comparison does not depend on the database's collation. */
const sorted = (names: readonly string[]): string[] => [...names].sort();

const DIRECTOR = raw(`(SELECT id FROM employees WHERE emp_id = 'ACV-0003')`);
const FINANCE = raw(`(SELECT id FROM employees WHERE emp_id = 'ACV-0010')`);
const OWNER = raw(`(SELECT id FROM employees WHERE emp_id = 'ACV-0001')`);

// ---------------------------------------------------------------------------------------------------------------- fixtures
const AUDIT = (n: number) => `00000000-0000-4000-8000-0000000000a${n}`; // audit rows 1 to 9
const ZERO = '0'.repeat(64);
const H = (n: number) => String(n).repeat(64); // a valid hash: 64 of the digit
const TS = (day: number, time = '10:00:00') => `2026-11-${String(day).padStart(2, '0')} ${time}+00`;

const chain = (seq: number | null, auditId: string, prev: string, hash: string): string =>
  insert('audit_chain', seq === null ? { audit_id: auditId, prev_hash: prev, hash } : { seq, audit_id: auditId, prev_hash: prev, hash });
/** A chain of n entries (audit rows 1 to n), as the service would append them. */
const chainOf = (n: number): string => Array.from({ length: n }, (_, i) => chain(i + 1, AUDIT(i + 1), i === 0 ? ZERO : H(i), H(i + 1))).join(';\n');

const check = (over: Record<string, unknown> = {}): string =>
  insert('audit_integrity_checks', { source: 'job', ok: true, rows_checked: 0, ...over });
const failedCheck = (over: Record<string, unknown> = {}): string => check({ ok: false, broken_at_seq: 5, reason: 'hash_mismatch', rows_checked: 9, head_seq: 9, head_hash: H(9), ...over });

const notice = (over: Record<string, unknown> = {}): string =>
  insert('notifications', {
    id: '00000000-0000-4000-8000-0000000000e1',
    recipient_id: DIRECTOR,
    type: 'approval_waiting',
    title: 'Entry waiting for you',
    essential: true,
    dedupe_key: 'evt1:ACV-0003:approval_waiting',
    created_at: TS(20),
    ...over,
  });
/** The email choices of a person (Module 14's table): the types whose email they switched off. */
const emailOff = (types: readonly string[], over: Record<string, unknown> = {}): string =>
  insert('notification_preferences', { employee_id: DIRECTOR, email_off: raw(`ARRAY[${types.map((t) => lit(t)).join(', ')}]::text[]`), ...over });

const RUN = (n: number) => `00000000-0000-4000-8000-0000000000b${n}`;
const DB_REF = 'db/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc';
const run = (over: Record<string, unknown> = {}): string =>
  insert('backup_runs', { id: RUN(1), trigger: 'scheduled', target: 'local', started_at: TS(20, '21:00:00'), dedupe_key: 'backup.nightly:2026-11-21', ...over });
const SUCCESS = { status: 'succeeded', finished_at: TS(20, '21:05:00'), db_ref: DB_REF, db_sha256: H(7), key_id: '0123456789abcdef' };
const goodRun = (over: Record<string, unknown> = {}): string => run({ ...SUCCESS, ...over });
const restoreTest = (over: Record<string, unknown> = {}): string =>
  insert('backup_restore_tests', {
    run_id: RUN(1),
    kind: 'automatic',
    tested_at: TS(21),
    ok: true,
    duration_min: 3,
    note: 'Automatic check passed: the copy decrypts completely.',
    checks: json({ decrypted: true, sha256: true, tocEntries: 412, restoredToScratch: false, auditChainOk: null }),
    ...over,
  });

beforeAll(async () => {
  client = new Client(utcPoolConfig(testDatabaseUrl()));
  await client.connect();
  await client.query('BEGIN');
  // nine audit rows to chain (the real audit_log, the real foreign key)
  for (let n = 1; n <= 9; n++) await client.query(insert('audit_log', { id: AUDIT(n), action: 'test.m12', target_type: 'test', target_id: `row-${n}` }));
}, 120000);

afterAll(async () => {
  try {
    await client.query('ROLLBACK');
  } finally {
    await client.end();
  }
  await resetTestDatabase();
}, 120000);

/**
 * UPDATE, DELETE and TRUNCATE of a table that holds one row, each refused with the same word. (A table that another table points to
 * cannot be truncated plainly at all: PostgreSQL refuses before any trigger runs, so there the plain TRUNCATE is checked for THAT refusal
 * and TRUNCATE ... CASCADE, which does reach the triggers, for ours. `referenced` says which kind of table it is.)
 */
async function expectInsertOnly(table: string, setup: string, update: string, word: RegExp = /insert-only/, referenced = false): Promise<void> {
  expect(await attempt(setup), `${table}: the setup row is accepted`).toBeNull();
  const plainTruncate = referenced ? /referenced in a foreign key constraint/ : word;
  for (const [change, expected] of [
    [update, word],
    [`DELETE FROM "${table}"`, word],
    [`TRUNCATE "${table}"`, plainTruncate],
    [`TRUNCATE "${table}" CASCADE`, word],
  ] as const) {
    expect(await attempt(`${setup}; ${change}`), `${table}: ${change}`).toMatch(expected);
  }
  // TRUNCATE is refused even when the table is empty
  expect(await attempt(`TRUNCATE "${table}"`), `${table}: TRUNCATE of an empty table`).toMatch(plainTruncate);
  expect(await attempt(`TRUNCATE "${table}" CASCADE`), `${table}: TRUNCATE CASCADE of an empty table`).toMatch(word);
}

// ======================================================================================================== the catalogue

describe('the tables, their columns, indexes, triggers and foreign keys', () => {
  const columns = async (table: string) =>
    (await rowsOf<{ c: string }>(`SELECT column_name || ':' || data_type || ':' || is_nullable AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${table}' ORDER BY ordinal_position`)).map((r) => r.c);

  it('audit_chain', async () => {
    expect(await columns('audit_chain')).toEqual(['seq:integer:NO', 'audit_id:uuid:NO', 'prev_hash:text:NO', 'hash:text:NO', 'chained_at:timestamp with time zone:NO']);
  });

  it('audit_integrity_checks', async () => {
    expect(await columns('audit_integrity_checks')).toEqual([
      'id:uuid:NO',
      'checked_at:timestamp with time zone:NO',
      'source:text:NO',
      'ok:boolean:NO',
      'rows_checked:integer:NO',
      'head_seq:integer:YES',
      'head_hash:text:YES',
      'broken_at_seq:integer:YES',
      'reason:text:YES',
      'anchor_seq:integer:YES',
      'anchor_hash:text:YES',
      'anchor_source:text:YES',
      'duration_ms:integer:NO',
    ]);
  });

  it('notifications: Module 14\'s columns, which Module 12 does not change', async () => {
    expect(await columns('notifications')).toEqual([
      'id:uuid:NO',
      'recipient_id:uuid:NO',
      'type:text:NO',
      'title:text:NO',
      'body:text:YES',
      'link:text:YES',
      'essential:boolean:NO',
      'dedupe_key:text:NO',
      'source_event_id:uuid:YES',
      'read_at:timestamp with time zone:YES',
      'created_at:timestamp with time zone:NO',
    ]);
  });

  it('backup_runs and backup_restore_tests', async () => {
    expect(await columns('backup_runs')).toEqual([
      'id:uuid:NO',
      'trigger:text:NO',
      'is_monthly:boolean:NO',
      'status:text:NO',
      'target:text:NO',
      'started_at:timestamp with time zone:NO',
      'finished_at:timestamp with time zone:YES',
      'db_ref:text:YES',
      'files_ref:text:YES',
      'manifest_ref:text:YES',
      'db_bytes:bigint:YES',
      'files_bytes:bigint:YES',
      'db_sha256:text:YES',
      'files_sha256:text:YES',
      'files_count:integer:YES',
      'key_id:text:YES',
      'pg_dump_version:text:YES',
      'schema_migration:text:YES',
      'audit_head_seq:integer:YES',
      'audit_head_hash:text:YES',
      'error:text:YES',
      'triggered_by:uuid:YES',
      'dedupe_key:text:NO',
      'pruned_at:timestamp with time zone:YES',
    ]);
    expect(await columns('backup_restore_tests')).toEqual([
      'id:uuid:NO',
      'run_id:uuid:NO',
      'kind:text:NO',
      'tested_at:timestamp with time zone:NO',
      'tested_by:uuid:YES',
      'ok:boolean:NO',
      'duration_min:integer:NO',
      'note:text:NO',
      'checks:jsonb:YES',
    ]);
  });

  it('every time column of the five tables is timestamptz with millisecond precision', async () => {
    const rows = await rowsOf<{ table_name: string; column_name: string; datetime_precision: number }>(
      `SELECT table_name, column_name, datetime_precision FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'timestamp with time zone' AND table_name IN ('audit_chain','audit_integrity_checks','notifications','backup_runs','backup_restore_tests')`,
    );
    expect(rows).toHaveLength(8); // audit_chain 1, integrity 1, notifications 2, runs 3, restore tests 1
    for (const r of rows) expect(r.datetime_precision, `${r.table_name}.${r.column_name}`).toBe(3);
    expect(await rowsOf(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'timestamp without time zone' AND table_name IN ('audit_chain','audit_integrity_checks','notifications','backup_runs','backup_restore_tests')`)).toHaveLength(0);
  });

  it('the indexes of each table are exactly these (names, so a stray extra index is noticed)', async () => {
    const rows = await rowsOf<{ tablename: string; indexname: string }>(
      `SELECT tablename, indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('audit_chain','audit_integrity_checks','notifications','backup_runs','backup_restore_tests') ORDER BY tablename, indexname`,
    );
    const byTable: Record<string, string[]> = {};
    for (const r of rows) (byTable[r.tablename] ??= []).push(r.indexname);
    for (const names of Object.values(byTable)) names.sort();
    expect(byTable).toEqual({
      audit_chain: sorted(['audit_chain_audit_id_key', 'audit_chain_pkey']),
      audit_integrity_checks: sorted(['audit_integrity_checks_checked_at_idx', 'audit_integrity_checks_pkey']),
      backup_restore_tests: sorted(['backup_restore_tests_pkey', 'backup_restore_tests_run_id_idx', 'backup_restore_tests_tested_at_idx']),
      backup_runs: sorted(['backup_runs_dedupe_key_key', 'backup_runs_pkey', 'backup_runs_started_at_idx', 'backup_runs_status_started_at_idx']),
      notifications: sorted(['notifications_pkey', 'notifications_recipient_id_created_at_idx', 'notifications_recipient_id_dedupe_key_key', 'notifications_unread_idx']),
    });
  });

  it('the index definitions: unique where they must be, newest first where lists read newest first, partial where only some rows count', async () => {
    const defs = new Map((await rowsOf<{ indexname: string; indexdef: string }>(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE ANY (ARRAY['audit_%','notification%','backup_%'])`)).map((r) => [r.indexname, r.indexdef]));
    expect(defs.get('audit_chain_audit_id_key')).toMatch(/UNIQUE INDEX .*\(audit_id\)/);
    expect(defs.get('notifications_recipient_id_dedupe_key_key')).toMatch(/UNIQUE INDEX .*\(recipient_id, dedupe_key\)/);
    expect(defs.get('backup_runs_dedupe_key_key')).toMatch(/UNIQUE INDEX .*\(dedupe_key\)/);
    expect(defs.get('notifications_recipient_id_created_at_idx')).toMatch(/\(recipient_id, created_at\)/);
    expect(defs.get('audit_integrity_checks_checked_at_idx')).toMatch(/\(checked_at DESC\)/);
    expect(defs.get('backup_runs_started_at_idx')).toMatch(/\(started_at DESC\)/);
    expect(defs.get('backup_runs_status_started_at_idx')).toMatch(/\(status, started_at DESC\)/);
    expect(defs.get('backup_restore_tests_tested_at_idx')).toMatch(/\(tested_at DESC\)/);
    expect(defs.get('notifications_unread_idx')).toMatch(/\(recipient_id\) WHERE \(\(?read_at IS NULL/);
  });

  it('the planner can use the unread index for the unread count of one person (sequential scans off for the check)', async () => {
    await client.query('SAVEPOINT plan');
    try {
      await client.query('SET LOCAL enable_seqscan = off');
      const plan = (await client.query(`EXPLAIN SELECT count(*) FROM notifications WHERE recipient_id = (SELECT id FROM employees WHERE emp_id = 'ACV-0003') AND read_at IS NULL`)).rows.map((r) => Object.values(r)[0]).join('\n');
      expect(plan).toContain('notifications_unread_idx');
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT plan');
      await client.query('RELEASE SAVEPOINT plan');
    }
  });

  it('the triggers of each table are exactly these (the new tables carry their rules, and audit_log carries none of ours)', async () => {
    const rows = await rowsOf<{ rel: string; tgname: string }>(
      `SELECT c.relname AS rel, t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relname IN ('audit_chain','audit_integrity_checks','notifications','backup_runs','backup_restore_tests') ORDER BY c.relname, t.tgname`,
    );
    const byTable: Record<string, string[]> = {};
    for (const r of rows) (byTable[r.rel] ??= []).push(r.tgname);
    for (const names of Object.values(byTable)) names.sort();
    expect(byTable).toEqual({
      audit_chain: sorted(['audit_chain_append_in_order', 'audit_chain_insert_only', 'audit_chain_no_truncate']),
      audit_integrity_checks: sorted(['audit_integrity_checks_insert_only', 'audit_integrity_checks_no_truncate']),
      backup_restore_tests: sorted(['backup_restore_tests_check_insert', 'backup_restore_tests_insert_only', 'backup_restore_tests_no_truncate']),
      backup_runs: sorted(['backup_runs_guard_delete', 'backup_runs_guard_update', 'backup_runs_no_truncate']),
      notifications: sorted(['notifications_guard_delete', 'notifications_guard_update', 'notifications_no_truncate']),
    });
  });

  it('the foreign keys are these, none of them cascades a delete (history is never removed)', async () => {
    const rows = await rowsOf<{ conname: string; target: string; delete_rule: string }>(
      `SELECT conname, confrelid::regclass::text AS target, CASE confdeltype WHEN 'a' THEN 'no action' WHEN 'r' THEN 'restrict' WHEN 'c' THEN 'cascade' WHEN 'n' THEN 'set null' ELSE confdeltype::text END AS delete_rule
       FROM pg_constraint WHERE contype = 'f' AND conrelid::regclass::text IN ('audit_chain','notifications','backup_runs','backup_restore_tests') ORDER BY conname`,
    );
    expect(sorted(rows.map((r) => `${r.conname}->${r.target}`))).toEqual(
      sorted([
        'audit_chain_audit_id_fkey->audit_log',
        'backup_restore_tests_run_id_fkey->backup_runs',
        'backup_restore_tests_tested_by_fkey->employees',
        'backup_runs_triggered_by_fkey->employees',
        'notifications_recipient_id_fkey->employees',
      ]),
    );
    for (const r of rows) expect(r.delete_rule, r.conname).toBe('restrict');
  });

  it('the migrations create no rows: every new table is empty on a fresh database (the chain is built by the service, not by SQL)', async () => {
    for (const table of ['audit_chain', 'audit_integrity_checks', 'notifications', 'backup_runs', 'backup_restore_tests']) {
      expect((await rowsOf<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}"`))[0]!.n, table).toBe(0);
    }
    expect((await rowsOf<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log`))[0]!.n).toBeGreaterThanOrEqual(9);
  });
});

// ======================================================================================================== audit_log unchanged

describe('audit_log is exactly what the earlier migrations made', () => {
  it('has its 12 columns and no seq, prev_hash or hash', async () => {
    const rows = (await rowsOf<{ c: string }>(`SELECT column_name || ':' || data_type || ':' || is_nullable AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'audit_log' ORDER BY ordinal_position`)).map((r) => r.c);
    expect(rows).toEqual([
      'id:uuid:NO',
      'occurred_at:timestamp with time zone:NO',
      'actor_id:uuid:YES',
      'action:text:NO',
      'target_type:text:NO',
      'target_id:text:YES',
      'outcome:USER-DEFINED:NO',
      'reason:text:YES',
      'details:jsonb:YES',
      'ip:text:YES',
      'user_agent:text:YES',
      'request_id:text:YES',
    ]);
  });

  it('has only its two insert-only triggers (no trigger of this module, no chain trigger)', async () => {
    const rows = await rowsOf<{ tgname: string }>(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'audit_log'::regclass AND NOT tgisinternal`);
    expect(sorted(rows.map((r) => r.tgname))).toEqual(sorted(['audit_log_insert_only', 'audit_log_no_truncate']));
  });

  it('has the indexes and constraints of the first migrations and nothing more', async () => {
    const indexes = await rowsOf<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'audit_log'`);
    expect(sorted(indexes.map((r) => r.indexname))).toEqual(
      sorted(['audit_log_action_idx', 'audit_log_actor_id_occurred_at_idx', 'audit_log_occurred_at_idx', 'audit_log_pkey', 'audit_log_request_id_idx', 'audit_log_target_type_target_id_idx']),
    );
    const constraints = await rowsOf<{ conname: string }>(`SELECT conname FROM pg_constraint WHERE conrelid = 'audit_log'::regclass`);
    expect(sorted(constraints.map((r) => r.conname))).toEqual(sorted(['audit_log_actor_id_fkey', 'audit_log_pkey']));
  });

  it('is still insert-only, and inserting into it chains nothing by itself (no trigger, no backfill)', async () => {
    const before = (await rowsOf<{ n: number }>(`SELECT count(*)::int AS n FROM audit_chain`))[0]!.n;
    const after = await probe<{ n: number }>(`${insert('audit_log', { action: 'test.more', target_type: 'test' })}; SELECT count(*)::int AS n FROM audit_chain`);
    expect(after[0]!.n).toBe(before);
    for (const change of [`UPDATE audit_log SET reason = 'x'`, `DELETE FROM audit_log`]) expect(await attempt(change), change).toMatch(/insert-only/);
  });

  it('cannot be truncated: the plain statement is refused because audit_chain points at it (PostgreSQL refuses before any trigger), and with CASCADE its own trigger refuses', async () => {
    expect(await attempt(`TRUNCATE audit_log`)).toMatch(/referenced in a foreign key constraint/);
    expect(await attempt(`TRUNCATE audit_log CASCADE`)).toMatch(/insert-only/);
    expect(await attempt(`${chainOf(2)}; TRUNCATE audit_log CASCADE`)).toMatch(/insert-only/); // the cascade would take the chain with it: refused
  });

  it('can still be written to while rows are chained, and a chained row cannot be removed (DELETE is refused)', async () => {
    expect(await attempt(`${chainOf(3)}; ${insert('audit_log', { action: 'test.after', target_type: 'test' })}`)).toBeNull();
    expect(await attempt(`${chainOf(2)}; DELETE FROM audit_log WHERE id = '${AUDIT(1)}'`)).toMatch(/insert-only/);
    expect(await attempt(`${chainOf(2)}; UPDATE audit_log SET action = 'forged' WHERE id = '${AUDIT(1)}'`)).toMatch(/insert-only/);
  });
});

// ======================================================================================================== audit_chain

describe('audit_chain: append in order, one entry per audit row, insert-only', () => {
  it('seq is an identity column that the service may override (BY DEFAULT)', async () => {
    const rows = await rowsOf<{ attidentity: string }>(`SELECT attidentity FROM pg_attribute WHERE attrelid = 'audit_chain'::regclass AND attname = 'seq'`);
    expect(rows[0]!.attidentity).toBe('d'); // d = BY DEFAULT, a = ALWAYS
  });

  it('accepts the first entry (number 1, continuing from 64 zeros) and then a chain of entries, one after the other', async () => {
    expect(await attempt(chain(1, AUDIT(1), ZERO, H(1)))).toBeNull();
    expect(await attempt(chainOf(9))).toBeNull();
  });

  it('accepts several entries in ONE statement (row 2 sees row 1)', async () => {
    const sql = `INSERT INTO audit_chain (seq, audit_id, prev_hash, hash) VALUES
      (1, '${AUDIT(1)}', '${ZERO}', '${H(1)}'), (2, '${AUDIT(2)}', '${H(1)}', '${H(2)}'), (3, '${AUDIT(3)}', '${H(2)}', '${H(3)}')`;
    expect(await attempt(sql)).toBeNull();
    const rows = await probe<{ seq: number }>(`${sql}; SELECT seq FROM audit_chain ORDER BY seq`);
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3]);
  });

  it('refuses a first entry that is not number 1 (chain_out_of_order)', async () => {
    for (const seq of [2, 3, 7]) expect(await attempt(chain(seq, AUDIT(1), ZERO, H(1))), `seq ${seq}`).toMatch(/\(chain_out_of_order\)/);
  });

  it('refuses a first entry that does not continue from the genesis hash (chain_link_broken)', async () => {
    expect(await attempt(chain(1, AUDIT(1), H(5), H(1)))).toMatch(/\(chain_link_broken\)/);
    expect(await attempt(chain(1, AUDIT(1), '0'.repeat(63) + '1', H(1)))).toMatch(/\(chain_link_broken\)/);
  });

  it('refuses a gap, a repeat and a step back (the next number is the head plus one)', async () => {
    const two = chainOf(2);
    expect(await attempt(`${two}; ${chain(4, AUDIT(3), H(2), H(3))}`)).toMatch(/\(chain_out_of_order\)/); // a gap
    expect(await attempt(`${two}; ${chain(2, AUDIT(3), H(2), H(3))}`)).toMatch(/\(chain_out_of_order\)/); // a repeat of the head's number
    expect(await attempt(`${two}; ${chain(1, AUDIT(3), H(2), H(3))}`)).toMatch(/\(chain_out_of_order\)/); // a step back
    expect(await attempt(`${two}; ${chain(3, AUDIT(3), H(2), H(3))}`)).toBeNull();
  });

  it('refuses an entry that does not continue from the head hash: a fork, a skipped link, the genesis again (chain_link_broken)', async () => {
    const two = chainOf(2);
    expect(await attempt(`${two}; ${chain(3, AUDIT(3), H(1), H(3))}`)).toMatch(/\(chain_link_broken\)/); // continues from an older entry
    expect(await attempt(`${two}; ${chain(3, AUDIT(3), ZERO, H(3))}`)).toMatch(/\(chain_link_broken\)/);
    expect(await attempt(`${two}; ${chain(3, AUDIT(3), H(9), H(3))}`)).toMatch(/\(chain_link_broken\)/);
  });

  it('an identity number that was drawn and rolled back leaves a hole the guard refuses: the service must send seq itself', async () => {
    // Without seq the database draws the next identity value. Nothing was drawn before in this file, so the first draw is 1, which fits an
    // empty chain. attempt() rolls the insert back, but the identity value is NOT given back: the next draw is 2 while the chain is empty.
    expect(await attempt(chain(null, AUDIT(1), ZERO, H(1)))).toBeNull();
    expect(await attempt(chain(null, AUDIT(1), ZERO, H(1)))).toMatch(/the next entry must be number 1, not 2 \(chain_out_of_order\)/); // asking the database for a number: refused
    expect(await attempt(chain(1, AUDIT(1), ZERO, H(1)))).toBeNull(); // sending the right number: accepted
  });

  it('one entry per audit row (unique audit_id), and the audit row must exist (foreign key)', async () => {
    expect(await attempt(`${chainOf(2)}; ${chain(3, AUDIT(1), H(2), H(3))}`)).toMatch(/audit_chain_audit_id_key/);
    expect(await attempt(chain(1, '00000000-0000-4000-8000-00000000dead', ZERO, H(1)))).toMatch(/audit_chain_audit_id_fkey/);
  });

  it('the hash and the previous hash are 64 lower-case hex characters (guard switched off to reach the CHECKs)', async () => {
    const off = `ALTER TABLE audit_chain DISABLE TRIGGER audit_chain_append_in_order`;
    expect(await attempt(`${off}; ${chain(1, AUDIT(1), ZERO, H(1))}`)).toBeNull();
    for (const bad of ['', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64), ' ' + 'a'.repeat(63), 'a'.repeat(63) + '\n']) {
      expect(await attempt(`${off}; ${chain(1, AUDIT(1), ZERO, bad)}`), `hash ${JSON.stringify(bad)}`).toMatch(/audit_chain_hash_format/);
      expect(await attempt(`${off}; ${chain(1, AUDIT(1), bad, H(1))}`), `prev ${JSON.stringify(bad)}`).toMatch(/audit_chain_prev_hash_format/);
    }
    expect(await attempt(`${off}; ${chain(0, AUDIT(1), ZERO, H(1))}`)).toMatch(/audit_chain_seq_positive/);
    expect(await attempt(`${off}; ${chain(-3, AUDIT(1), ZERO, H(1))}`)).toMatch(/audit_chain_seq_positive/);
  });

  it('is insert-only: UPDATE (even a no-op), DELETE, TRUNCATE and TRUNCATE CASCADE are refused, in SQL', async () => {
    await expectInsertOnly('audit_chain', chainOf(3), `UPDATE audit_chain SET hash = '${H(8)}' WHERE seq = 2`);
    expect(await attempt(`${chainOf(2)}; UPDATE audit_chain SET hash = hash`)).toMatch(/insert-only/);
    expect(await attempt(`${chainOf(2)}; UPDATE audit_chain SET seq = 9 WHERE seq = 2`)).toMatch(/insert-only/);
    expect(await attempt(`${chainOf(2)}; UPDATE audit_chain SET audit_id = '${AUDIT(5)}' WHERE seq = 2`)).toMatch(/insert-only/);
    expect(await attempt(`${chainOf(3)}; DELETE FROM audit_chain WHERE seq = 2`)).toMatch(/insert-only/);
    expect(await attempt(`${chainOf(3)}; DELETE FROM audit_chain WHERE seq = 3`)).toMatch(/insert-only/); // the tail too: a cut-off tail is the "truncated" case
  });

  it('with the guard switched off an attacker could write a forged link: the service must catch it with the check, which is why the check exists', async () => {
    // Documents the limit of the guard: it protects the normal write path, not a database owner who disables triggers (RECONCILIATION D.4).
    const off = `ALTER TABLE audit_chain DISABLE TRIGGER audit_chain_append_in_order`;
    expect(await attempt(`${off}; ${chain(1, AUDIT(1), ZERO, H(1))}; ${chain(2, AUDIT(2), H(5), H(2))}`)).toBeNull();
  });
});

// ======================================================================================================== audit_integrity_checks

describe('audit_integrity_checks: one row per check, insert-only', () => {
  it('accepts a first check of an empty chain, a passed check, and a failed check for each of the five reasons', async () => {
    expect(await attempt(check())).toBeNull();
    expect(await attempt(check({ rows_checked: 1204, head_seq: 1204, head_hash: H(3), duration_ms: 812, anchor_seq: 1100, anchor_hash: H(2), anchor_source: 'previous_check' }))).toBeNull();
    expect(await attempt(check({ source: 'manual', anchor_seq: 5, anchor_hash: H(2), anchor_source: 'backup', rows_checked: 5, head_seq: 5, head_hash: H(2) }))).toBeNull();
    expect(await attempt(check({ source: 'startup' }))).toBeNull();
    for (const reason of ['hash_mismatch', 'prev_hash_mismatch', 'gap', 'truncated', 'anchor_mismatch']) {
      expect(await attempt(failedCheck({ reason })), reason).toBeNull();
    }
    expect(await attempt(failedCheck({ reason: 'truncated', broken_at_seq: 0, rows_checked: 0, head_seq: null, head_hash: null }))).toBeNull(); // every row cut off: broken at 0
  });

  it('refuses a source that is not job, manual or startup', async () => {
    for (const source of ['schedule', 'JOB', 'cron', '', 'nightly']) expect(await attempt(check({ source })), source).toMatch(/audit_integrity_checks_source/);
  });

  it('refuses a reason that is not one of the five', async () => {
    for (const reason of ['row_changed', 'chain_broken', 'row_missing', 'unknown', '', 'HASH_MISMATCH']) expect(await attempt(failedCheck({ reason })), reason).toMatch(/audit_integrity_checks_reason/);
  });

  it('a passed check has no broken row and no reason; a failed check has both', async () => {
    expect(await attempt(check({ broken_at_seq: 5 }))).toMatch(/audit_integrity_checks_verdict/);
    expect(await attempt(check({ reason: 'gap' }))).toMatch(/audit_integrity_checks_verdict/);
    expect(await attempt(check({ ok: false }))).toMatch(/audit_integrity_checks_verdict/);
    expect(await attempt(check({ ok: false, broken_at_seq: 5 }))).toMatch(/audit_integrity_checks_verdict/);
    expect(await attempt(check({ ok: false, reason: 'gap' }))).toMatch(/audit_integrity_checks_verdict/);
  });

  it('the head is a number and a hash together, and the hash is 64 hex characters', async () => {
    expect(await attempt(check({ head_seq: 5 }))).toMatch(/audit_integrity_checks_head/);
    expect(await attempt(check({ head_hash: H(1) }))).toMatch(/audit_integrity_checks_head/);
    expect(await attempt(check({ head_seq: 5, head_hash: 'abc' }))).toMatch(/audit_integrity_checks_head/);
    expect(await attempt(check({ head_seq: 5, head_hash: 'A'.repeat(64) }))).toMatch(/audit_integrity_checks_head/);
  });

  it('the anchor is a number, a hash and a source together, from the previous check or a backup', async () => {
    expect(await attempt(check({ anchor_seq: 5 }))).toMatch(/audit_integrity_checks_anchor/);
    expect(await attempt(check({ anchor_seq: 5, anchor_hash: H(1) }))).toMatch(/audit_integrity_checks_anchor/);
    expect(await attempt(check({ anchor_hash: H(1), anchor_source: 'backup' }))).toMatch(/audit_integrity_checks_anchor/);
    expect(await attempt(check({ anchor_seq: 5, anchor_hash: 'abc', anchor_source: 'backup' }))).toMatch(/audit_integrity_checks_anchor/);
    expect(await attempt(check({ anchor_seq: 5, anchor_hash: H(1), anchor_source: 'email' }))).toMatch(/audit_integrity_checks_anchor/);
  });

  it('numbers are never negative; a head or anchor starts at 1; a broken row may be 0', async () => {
    expect(await attempt(check({ rows_checked: -1 }))).toMatch(/audit_integrity_checks_numbers/);
    expect(await attempt(check({ duration_ms: -1 }))).toMatch(/audit_integrity_checks_numbers/);
    expect(await attempt(check({ head_seq: 0, head_hash: H(1) }))).toMatch(/audit_integrity_checks_numbers/);
    expect(await attempt(check({ anchor_seq: 0, anchor_hash: H(1), anchor_source: 'backup' }))).toMatch(/audit_integrity_checks_numbers/);
    expect(await attempt(failedCheck({ broken_at_seq: -1 }))).toMatch(/audit_integrity_checks_numbers/);
  });

  it('is insert-only: UPDATE, DELETE, TRUNCATE are refused', async () => {
    await expectInsertOnly('audit_integrity_checks', check({ rows_checked: 3, head_seq: 3, head_hash: H(3) }), `UPDATE audit_integrity_checks SET ok = false`);
    expect(await attempt(`${failedCheck()}; UPDATE audit_integrity_checks SET ok = true, broken_at_seq = NULL, reason = NULL`)).toMatch(/insert-only/); // a failure cannot be turned into a pass
  });
});

// ======================================================================================================== notifications

describe('notifications: what a row may hold (Module 14\'s rules)', () => {
  it('accepts every type of the contract, with a long title and a body of several lines (Modules 13 to 15 write both)', async () => {
    for (const type of notificationTypeSchema.options) {
      expect(await attempt(notice({ type, dedupe_key: `k:${type}` })), type).toBeNull();
    }
    expect(await attempt(notice({ title: 'x'.repeat(300), body: 'line one\nline two ' + 'y'.repeat(900) }))).toBeNull();
    expect(await attempt(notice({ body: null }))).toBeNull();
  });

  it('a notice says whether it is essential (there is no default), and has a recipient, a type, a title and a key', async () => {
    for (const column of ['essential', 'recipient_id', 'type', 'title', 'dedupe_key']) {
      expect(await attempt(notice({ [column]: null })), column).toMatch(new RegExp(`null value in column "${column}"`));
    }
  });

  it('a link is empty or a path inside the app: never a scheme, never another host', async () => {
    for (const link of [null, '/', '/approvals', '/tasks?tab=1', '/leave/requests?status=open&page=2', '/audit#row-5', '/settings?section=backups']) {
      expect(await attempt(notice({ link })), String(link)).toBeNull();
    }
    for (const link of ['', 'approvals', '//evil.example', '//', 'https://evil.example', 'javascript:alert(1)', 'data:text/html,x']) {
      expect(await attempt(notice({ link })), JSON.stringify(link)).toMatch(/notifications_link_is_app_path/);
    }
  });

  it('the recipient must be an employee; the same key twice for one person is refused, for two people it is not', async () => {
    expect(await attempt(notice({ recipient_id: '00000000-0000-4000-8000-00000000dead' }))).toMatch(/notifications_recipient_id_fkey/);
    expect(await attempt(`${notice()}; ${notice({ id: '00000000-0000-4000-8000-0000000000e2' })}`)).toMatch(/notifications_recipient_id_dedupe_key_key/);
    expect(await attempt(`${notice()}; ${notice({ id: '00000000-0000-4000-8000-0000000000e2', recipient_id: FINANCE })}`)).toBeNull();
    expect(await attempt(`${notice()}; ${notice({ id: '00000000-0000-4000-8000-0000000000e2', dedupe_key: 'evt2:ACV-0003:approval_waiting' })}`)).toBeNull();
  });

  it('a redelivered event writes nothing twice: INSERT ... ON CONFLICT DO NOTHING inserts no second row', async () => {
    const rows = await probe<{ n: number }>(`${notice()}; ${notice({ id: '00000000-0000-4000-8000-0000000000e2' })} ON CONFLICT (recipient_id, dedupe_key) DO NOTHING; SELECT count(*)::int AS n FROM notifications`);
    expect(rows[0]!.n).toBe(1);
  });
});

describe('notifications: only "mark read" may change a row, once, and a row is never deleted', () => {
  it('read_at can go from empty to a time', async () => {
    expect(await attempt(`${notice()}; UPDATE notifications SET read_at = '${TS(21)}' WHERE id = '00000000-0000-4000-8000-0000000000e1'`)).toBeNull();
    expect(await attempt(`${notice()}; UPDATE notifications SET read_at = now()`)).toBeNull();
  });

  it('marking many unread rows read at once works (the "mark all" statement)', async () => {
    const rows = await probe<{ n: number }>(
      `${notice({ dedupe_key: 'a' })}; ${notice({ id: '00000000-0000-4000-8000-0000000000e2', dedupe_key: 'b' })}; ${notice({ id: '00000000-0000-4000-8000-0000000000e3', dedupe_key: 'c' })};
       UPDATE notifications SET read_at = now() WHERE recipient_id = (SELECT id FROM employees WHERE emp_id = 'ACV-0003') AND read_at IS NULL;
       SELECT count(*)::int AS n FROM notifications WHERE read_at IS NOT NULL`,
    );
    expect(rows[0]!.n).toBe(3);
  });

  it('a notice that was read cannot change again: not its read_at, not back to unread (notification_read_once)', async () => {
    const read = `${notice({ read_at: TS(21) })}`;
    expect(await attempt(`${read}; UPDATE notifications SET read_at = '${TS(22)}'`)).toMatch(/\(notification_read_once\)/);
    expect(await attempt(`${read}; UPDATE notifications SET read_at = NULL`)).toMatch(/\(notification_read_once\)/);
    expect(await attempt(`${read}; UPDATE notifications SET title = 'changed'`)).toMatch(/\(notification_read_once\)/);
    expect(await attempt(`${read}; UPDATE notifications SET read_at = read_at`)).toMatch(/\(notification_read_once\)/);
  });

  it('nothing but read_at can change, alone or together with read_at (notification_only_read_at)', async () => {
    const changes: Array<[string, string]> = [
      ['title', `title = 'changed'`],
      ['body', `body = 'changed'`],
      ['link', `link = '/elsewhere'`],
      ['type', `type = 'leave_requested'`],
      ['essential', `essential = false`],
      ['recipient', `recipient_id = (SELECT id FROM employees WHERE emp_id = 'ACV-0010')`],
      ['dedupe_key', `dedupe_key = 'forged'`],
      ['source_event_id', `source_event_id = '00000000-0000-4000-8000-0000000000aa'`],
      ['created_at', `created_at = '2020-01-01 00:00:00+00'`],
      ['id', `id = '00000000-0000-4000-8000-0000000000e9'`],
    ];
    for (const [name, set] of changes) {
      expect(await attempt(`${notice()}; UPDATE notifications SET ${set}`), `${name} alone`).toMatch(/\(notification_only_read_at\)/);
      expect(await attempt(`${notice()}; UPDATE notifications SET ${set}, read_at = now()`), `${name} with read_at`).toMatch(/\(notification_only_read_at\)/);
    }
  });

  it('an update that changes nothing, or that leaves read_at empty, is refused (it is not "mark read")', async () => {
    expect(await attempt(`${notice()}; UPDATE notifications SET title = title`)).toMatch(/\(notification_only_read_at\)/);
    expect(await attempt(`${notice()}; UPDATE notifications SET read_at = NULL`)).toMatch(/\(notification_only_read_at\)/);
  });

  it('DELETE and TRUNCATE are always refused, read or unread', async () => {
    // The plain TRUNCATE is stopped by PostgreSQL itself (notification_deliveries points at this table); with CASCADE our trigger answers.
    for (const setup of [notice(), notice({ read_at: TS(21) })]) {
      expect(await attempt(`${setup}; DELETE FROM notifications`)).toMatch(/\(notification_no_delete\)/);
      expect(await attempt(`${setup}; TRUNCATE notifications`)).toMatch(/referenced in a foreign key constraint/);
      expect(await attempt(`${setup}; TRUNCATE notifications CASCADE`)).toMatch(/\(notification_no_delete\)/);
    }
    expect(await attempt(`TRUNCATE notifications CASCADE`)).toMatch(/\(notification_no_delete\)/); // even an empty table
  });
});

// ======================================================================================================== notification_preferences

describe('notification_preferences: the five essential types can never be switched off (Module 14\'s database lock)', () => {
  it('accepts no switches, and a switch off for any type that is not essential', async () => {
    expect(await attempt(emailOff([]))).toBeNull();
    const others = notificationTypeSchema.options.filter((t) => !(ESSENTIAL_NOTIFICATION_TYPES as readonly string[]).includes(t));
    expect(await attempt(emailOff(others))).toBeNull(); // every non-essential type off
  });

  it('refuses each of the five, alone, mixed with allowed switches, and in a later change of a saved row', async () => {
    expect([...ESSENTIAL_NOTIFICATION_TYPES].sort()).toEqual(['approval_waiting', 'extension_requested', 'leave_requested', 'payroll_ready', 'security_alert']);
    for (const type of ESSENTIAL_NOTIFICATION_TYPES) {
      expect(await attempt(emailOff([type])), type).toMatch(/notification_preferences_essential_always_emailed/);
      expect(await attempt(emailOff(['task_assigned', type, 'announcement'])), `${type} mixed`).toMatch(/notification_preferences_essential_always_emailed/);
      expect(await attempt(`${emailOff([], { employee_id: OWNER })}; UPDATE notification_preferences SET email_off = ARRAY['${type}']::text[]`), `${type} later`).toMatch(/notification_preferences_essential_always_emailed/);
    }
  });
});

// ======================================================================================================== backup_runs

describe('backup_runs: what a run may hold', () => {
  it('accepts a running scheduled run, a running manual run, a succeeded run, a failed run', async () => {
    expect(await attempt(run())).toBeNull();
    expect(await attempt(run({ trigger: 'manual', triggered_by: DIRECTOR, dedupe_key: 'backup.manual:0b1c3a52-1111-4222-8333-444455556666' }))).toBeNull();
    expect(await attempt(goodRun())).toBeNull();
    expect(await attempt(run({ status: 'failed', finished_at: TS(20, '21:01:00'), error: 'pg_dump exited with code 1' }))).toBeNull();
    expect(await attempt(goodRun({ is_monthly: true, files_ref: 'files/aceva-files-20261120T210000Z-0b1c3a52.acvarc.enc', files_sha256: H(8), files_count: 41, files_bytes: 5_000_000_000, db_bytes: 2_500_000_000, manifest_ref: 'manifest/aceva-manifest-20261120T210000Z-0b1c3a52.json', pg_dump_version: 'pg_dump (PostgreSQL) 17.2', schema_migration: '20261218120200_m12_backups', audit_head_seq: 1204, audit_head_hash: H(3) }))).toBeNull(); // sizes over 2 GB fit
  });

  it('refuses a trigger or a status that is not on the list', async () => {
    for (const trigger of ['manual ', 'cron', 'daily', '']) expect(await attempt(run({ trigger })), trigger).toMatch(/backup_runs_trigger/);
    // (given a finish time, so that only the status word is wrong)
    for (const status of ['ok', 'RUNNING', 'pending', '']) expect(await attempt(run({ status, finished_at: TS(20, '21:05:00') })), status).toMatch(/backup_runs_status/);
  });

  it('a nightly run is started by the server with a nightly key; a manual run by a person with a manual key', async () => {
    expect(await attempt(run({ triggered_by: DIRECTOR }))).toMatch(/backup_runs_trigger_shape/); // scheduled but a person
    expect(await attempt(run({ trigger: 'manual', dedupe_key: 'backup.manual:0b1c3a52-1111-4222-8333-444455556666' }))).toMatch(/backup_runs_trigger_shape/); // manual without a person
    expect(await attempt(run({ trigger: 'manual', triggered_by: DIRECTOR }))).toMatch(/backup_runs_trigger_shape/); // manual with a nightly key
    expect(await attempt(run({ dedupe_key: 'backup.manual:0b1c3a52-1111-4222-8333-444455556666' }))).toMatch(/backup_runs_trigger_shape/);
    for (const key of ['backup.nightly:2026-11', 'backup.nightly:today', 'nightly:2026-11-21', 'backup.nightlyX2026-11-21', '', 'backup.nightly:2026-11-21 ']) {
      expect(await attempt(run({ dedupe_key: key })), key).toMatch(/backup_runs_trigger_shape/);
    }
    for (const key of ['backup.manual:not-a-uuid', 'backup.manual:0B1C3A52-1111-4222-8333-444455556666', 'backup.manual:']) {
      expect(await attempt(run({ trigger: 'manual', triggered_by: DIRECTOR, dedupe_key: key })), key).toMatch(/backup_runs_trigger_shape/);
    }
    expect(await attempt(run({ trigger: 'manual', triggered_by: '00000000-0000-4000-8000-00000000dead', dedupe_key: 'backup.manual:0b1c3a52-1111-4222-8333-444455556666' }))).toMatch(/backup_runs_triggered_by_fkey/);
  });

  it('two runs cannot share a key (two servers racing for one night make one run)', async () => {
    expect(await attempt(`${run()}; ${run({ id: RUN(2) })}`)).toMatch(/backup_runs_dedupe_key_key/);
    expect(await attempt(`${run()}; ${run({ id: RUN(2), dedupe_key: 'backup.nightly:2026-11-22' })}`)).toBeNull();
  });

  it('a running run has not finished; every other run has, and not before it started', async () => {
    expect(await attempt(run({ finished_at: TS(20, '21:05:00') }))).toMatch(/backup_runs_finished/);
    expect(await attempt(goodRun({ finished_at: null }))).toMatch(/backup_runs_finished/);
    expect(await attempt(run({ status: 'failed', error: 'x' }))).toMatch(/backup_runs_finished/);
    expect(await attempt(goodRun({ finished_at: TS(20, '20:59:59') }))).toMatch(/backup_runs_finished/);
    expect(await attempt(goodRun({ finished_at: TS(20, '21:00:00') }))).toBeNull(); // the same instant is fine
  });

  it('a succeeded run needs the database object, its checksum and the key id: each one missing is refused', async () => {
    for (const missing of ['db_ref', 'db_sha256', 'key_id']) {
      expect(await attempt(goodRun({ [missing]: null })), missing).toMatch(/backup_runs_succeeded_complete/);
    }
    expect(await attempt(goodRun({ db_ref: null, db_sha256: null, key_id: null }))).toMatch(/backup_runs_succeeded_complete/);
    expect(await attempt(run({ status: 'failed', finished_at: TS(20, '21:01:00') }))).toBeNull(); // a failed run needs none of them
  });

  it('object keys are paths of safe parts (no "..", no leading slash, no empty part, no odd characters), at most 200 characters', async () => {
    for (const column of ['db_ref', 'manifest_ref']) {
      for (const ref of ['db/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc', 'demo/db-1', 'a', 'a/b.c-d_e']) expect(await attempt(goodRun({ [column]: ref })), `${column} ${ref}`).toBeNull();
      for (const ref of ['../x', '/abs', 'a//b', 'a/../b', 'a/', '-a', '.hidden', 'a b', 'a\\b', '', 'a'.repeat(201)]) {
        expect(await attempt(goodRun({ [column]: ref })), `${column} ${JSON.stringify(ref)}`).toMatch(/backup_runs_refs/);
      }
    }
    expect(await attempt(goodRun({ files_ref: '../x', files_sha256: H(8) }))).toMatch(/backup_runs_refs/);
  });

  it('checksums are 64 lower-case hex characters, and the files object and its checksum go together', async () => {
    for (const bad of ['', 'a'.repeat(63), 'A'.repeat(64), 'z'.repeat(64)]) {
      expect(await attempt(goodRun({ db_sha256: bad })), `db ${bad}`).toMatch(/backup_runs_checksums/);
      expect(await attempt(goodRun({ files_ref: 'files/f.enc', files_sha256: bad })), `files ${bad}`).toMatch(/backup_runs_checksums/);
    }
    expect(await attempt(goodRun({ files_ref: 'files/f.enc' }))).toMatch(/backup_runs_checksums/);
    expect(await attempt(goodRun({ files_sha256: H(8) }))).toMatch(/backup_runs_checksums/);
  });

  it('sizes and counts are never negative; the audit head is a number and a hash together', async () => {
    expect(await attempt(goodRun({ db_bytes: -1 }))).toMatch(/backup_runs_sizes/);
    expect(await attempt(goodRun({ files_bytes: -1 }))).toMatch(/backup_runs_sizes/);
    expect(await attempt(goodRun({ files_count: -1 }))).toMatch(/backup_runs_sizes/);
    expect(await attempt(goodRun({ db_bytes: 0, files_count: 0 }))).toBeNull();
    expect(await attempt(goodRun({ audit_head_seq: 5 }))).toMatch(/backup_runs_audit_head/);
    expect(await attempt(goodRun({ audit_head_hash: H(5) }))).toMatch(/backup_runs_audit_head/);
    expect(await attempt(goodRun({ audit_head_seq: 0, audit_head_hash: H(5) }))).toMatch(/backup_runs_audit_head/);
    expect(await attempt(goodRun({ audit_head_seq: 5, audit_head_hash: 'abc' }))).toMatch(/backup_runs_audit_head/);
  });

  it('the key id is a name (a fingerprint or label), never a long blob; the target is a short lower-case word; the texts are bounded', async () => {
    for (const keyId of ['b1', '0123456789abcdef', 'key_2026-A.1']) expect(await attempt(goodRun({ key_id: keyId })), keyId).toBeNull();
    for (const keyId of ['', 'a b', 'k'.repeat(65), 'key/1', "key'1"]) expect(await attempt(goodRun({ key_id: keyId })), JSON.stringify(keyId)).toMatch(/backup_runs_texts/);
    for (const target of ['local', 'demo', 's3-eu_1']) expect(await attempt(run({ target })), target).toBeNull();
    for (const target of ['', 'Local', '1local', 'a b', '../x', 'x'.repeat(41)]) expect(await attempt(run({ target })), JSON.stringify(target)).toMatch(/backup_runs_target/);
    expect(await attempt(run({ status: 'failed', finished_at: TS(20, '21:01:00'), error: 'x'.repeat(1001) }))).toMatch(/backup_runs_texts/);
    expect(await attempt(run({ status: 'failed', finished_at: TS(20, '21:01:00'), error: 'two\nlines' }))).toMatch(/backup_runs_texts/);
    expect(await attempt(goodRun({ pg_dump_version: 'v'.repeat(41) }))).toMatch(/backup_runs_texts/);
    expect(await attempt(goodRun({ schema_migration: 'm'.repeat(121) }))).toMatch(/backup_runs_texts/);
  });

  it('only a succeeded run can be pruned, and not before it started', async () => {
    expect(await attempt(goodRun({ pruned_at: TS(21) }))).toBeNull();
    expect(await attempt(run({ status: 'failed', finished_at: TS(20, '21:01:00'), pruned_at: TS(21) }))).toMatch(/backup_runs_pruned/);
    expect(await attempt(run({ pruned_at: TS(21) }))).toMatch(/backup_runs_pruned/);
    expect(await attempt(goodRun({ pruned_at: TS(19) }))).toMatch(/backup_runs_pruned/);
  });
});

describe('backup_runs: a run moves from running to its end exactly once, then it is frozen', () => {
  const R = RUN(1);
  const update = (set: string) => `UPDATE backup_runs SET ${set} WHERE id = '${R}'`;
  const FINISH_OK = `status = 'succeeded', finished_at = '${TS(20, '21:05:00')}', db_ref = '${DB_REF}', db_sha256 = '${H(7)}', key_id = '0123456789abcdef'`;
  const FINISH_FAILED = `status = 'failed', finished_at = '${TS(20, '21:01:00')}', error = 'pg_dump exited with code 1'`;

  it('running -> succeeded with the result, running -> failed with the reason', async () => {
    expect(await attempt(`${run()}; ${update(FINISH_OK)}`)).toBeNull();
    expect(await attempt(`${run()}; ${update(FINISH_FAILED)}`)).toBeNull();
    expect(await attempt(`${run()}; ${update(`${FINISH_OK}, is_monthly = true, db_bytes = 1234, files_ref = 'files/f.enc', files_sha256 = '${H(8)}', files_bytes = 99, files_count = 3, manifest_ref = 'manifest/m.json', pg_dump_version = '17.2', schema_migration = '20261218120200_m12_backups', audit_head_seq = 7, audit_head_hash = '${H(7)}'`)}`)).toBeNull();
  });

  it('a run that stays running cannot be updated at all (the only move is to the end)', async () => {
    expect(await attempt(`${run()}; ${update(`db_ref = '${DB_REF}'`)}`)).toMatch(/\(backup_run_final_once\)/);
    expect(await attempt(`${run()}; ${update(`status = 'running'`)}`)).toMatch(/\(backup_run_final_once\)/);
    expect(await attempt(`${run()}; ${update(`error = 'still going'`)}`)).toMatch(/\(backup_run_final_once\)/);
  });

  it('the result cannot be a success without its database object, checksum and key (the CHECK holds inside the move too)', async () => {
    expect(await attempt(`${run()}; ${update(`status = 'succeeded', finished_at = '${TS(20, '21:05:00')}'`)}`)).toMatch(/backup_runs_succeeded_complete/);
    expect(await attempt(`${run()}; ${update(`status = 'succeeded', finished_at = '${TS(20, '21:05:00')}', db_ref = '${DB_REF}', db_sha256 = '${H(7)}'`)}`)).toMatch(/backup_runs_succeeded_complete/);
    expect(await attempt(`${run()}; ${update(`status = 'succeeded', db_ref = '${DB_REF}', db_sha256 = '${H(7)}', key_id = 'b1'`)}`)).toMatch(/backup_runs_finished/); // no finish time
  });

  it('while moving to the end, who started it, when, where it goes and its key stay as they were (backup_run_identity)', async () => {
    const changes: Array<[string, string]> = [
      ['trigger', `trigger = 'manual'`],
      ['target', `target = 'elsewhere'`],
      ['started_at', `started_at = '${TS(19)}'`],
      ['triggered_by', `triggered_by = (SELECT id FROM employees WHERE emp_id = 'ACV-0003')`],
      ['dedupe_key', `dedupe_key = 'backup.nightly:2026-11-30'`],
      ['id', `id = '${RUN(9)}'`],
      ['pruned_at', `pruned_at = '${TS(21)}'`],
    ];
    for (const [name, set] of changes) expect(await attempt(`${run()}; ${update(`${FINISH_OK}, ${set}`)}`), name).toMatch(/\(backup_run_identity\)/);
  });

  it('a finished run cannot change: not its status, result, error, key or checksum (backup_run_immutable)', async () => {
    const ok = `${run()}; ${update(FINISH_OK)}`;
    const failed = `${run()}; ${update(FINISH_FAILED)}`;
    for (const base of [ok, failed]) {
      for (const set of [`status = 'failed'`, `status = 'succeeded'`, `status = 'running'`, `error = 'rewritten'`, `db_sha256 = '${H(1)}'`, `key_id = 'other'`, `db_ref = 'db/other'`, `is_monthly = true`, `finished_at = '${TS(20, '22:00:00')}'`, `audit_head_seq = 1, audit_head_hash = '${H(1)}'`, `dedupe_key = 'backup.nightly:2030-01-01'`, `started_at = started_at`]) {
        expect(await attempt(`${base}; ${update(set)}`), set).toMatch(/\(backup_run_immutable\)/);
      }
    }
  });

  it('retention may set pruned_at on a succeeded copy, once, and change nothing else with it', async () => {
    const ok = `${run()}; ${update(FINISH_OK)}`;
    expect(await attempt(`${ok}; ${update(`pruned_at = '${TS(21)}'`)}`)).toBeNull();
    expect(await attempt(`${ok}; ${update(`pruned_at = '${TS(22)}'`)}`)).toBeNull();
    expect(await attempt(`${ok}; ${update(`pruned_at = '${TS(21)}'`)}; ${update(`pruned_at = '${TS(22)}'`)}`)).toMatch(/\(backup_run_immutable\)/); // twice
    expect(await attempt(`${ok}; ${update(`pruned_at = '${TS(21)}'`)}; ${update(`pruned_at = NULL`)}`)).toMatch(/\(backup_run_immutable\)/); // back
    expect(await attempt(`${ok}; ${update(`pruned_at = '${TS(21)}', error = 'x'`)}`)).toMatch(/\(backup_run_immutable\)/);
    expect(await attempt(`${ok}; ${update(`pruned_at = '${TS(21)}', db_ref = 'db/other'`)}`)).toMatch(/\(backup_run_immutable\)/);
    expect(await attempt(`${ok}; ${update(`pruned_at = '${TS(19)}'`)}`)).toMatch(/backup_runs_pruned/); // before it started
    expect(await attempt(`${run()}; ${update(FINISH_FAILED)}; ${update(`pruned_at = '${TS(21)}'`)}`)).toMatch(/\(backup_run_immutable\)/); // a failed run has no copy
  });

  it('a run is never deleted or truncated, not even a failed or a running one', async () => {
    for (const base of [run(), run({ status: 'failed', finished_at: TS(20, '21:01:00'), error: 'x' }), goodRun()]) {
      expect(await attempt(`${base}; DELETE FROM backup_runs`)).toMatch(/\(backup_run_no_delete\)/);
      expect(await attempt(`${base}; TRUNCATE backup_runs`)).toMatch(/referenced in a foreign key constraint/); // backup_restore_tests points at it
      expect(await attempt(`${base}; TRUNCATE backup_runs CASCADE`)).toMatch(/\(backup_run_no_delete\)/);
    }
    expect(await attempt(`TRUNCATE backup_runs CASCADE`)).toMatch(/\(backup_run_no_delete\)/);
  });
});

// ======================================================================================================== backup_restore_tests

describe('backup_restore_tests: a record of a restore test, insert-only, about a run that succeeded', () => {
  const withRun = (over: Record<string, unknown> = {}) => `${goodRun()}; ${restoreTest(over)}`;
  const MANUAL = { kind: 'manual', tested_by: DIRECTOR, checks: null, note: 'Restored on the test server; the login screen and the ledger opened.', duration_min: 45 };

  it('accepts an automatic check (no person, with its checks) and a manual record (a person, no checks)', async () => {
    expect(await attempt(withRun())).toBeNull();
    expect(await attempt(withRun({ checks: null }))).toBeNull(); // an automatic check that could not list its checks
    expect(await attempt(withRun({ ok: false, note: 'The copy does not decrypt.' }))).toBeNull(); // a failed test is recorded too
    expect(await attempt(withRun(MANUAL))).toBeNull();
  });

  it('refuses a kind that is not automatic or manual, and the wrong person for each kind', async () => {
    expect(await attempt(withRun({ kind: 'monthly' }))).toMatch(/backup_restore_tests_kind/);
    expect(await attempt(withRun({ tested_by: DIRECTOR }))).toMatch(/backup_restore_tests_kind_shape/); // automatic with a person
    expect(await attempt(withRun({ ...MANUAL, tested_by: null }))).toMatch(/backup_restore_tests_kind_shape/); // manual without a person
    expect(await attempt(withRun({ ...MANUAL, checks: json({ decrypted: true }) }))).toMatch(/backup_restore_tests_kind_shape/); // manual with automatic checks
    expect(await attempt(withRun({ checks: json([1, 2]) }))).toMatch(/backup_restore_tests_kind_shape/); // checks must be an object
    expect(await attempt(withRun({ ...MANUAL, tested_by: '00000000-0000-4000-8000-00000000dead' }))).toMatch(/backup_restore_tests_tested_by_fkey/);
  });

  it('the note is 3 to 500 characters of one line; the duration is 0 to 600 minutes', async () => {
    for (const note of ['abc', 'x'.repeat(500)]) expect(await attempt(withRun({ note })), note.length.toString()).toBeNull();
    for (const note of ['', 'ab', 'x'.repeat(501), 'two\nlines']) expect(await attempt(withRun({ note })), JSON.stringify(note)).toMatch(/backup_restore_tests_note/);
    for (const duration_min of [0, 600]) expect(await attempt(withRun({ duration_min })), String(duration_min)).toBeNull();
    for (const duration_min of [-1, 601]) expect(await attempt(withRun({ duration_min })), String(duration_min)).toMatch(/backup_restore_tests_duration/);
  });

  it('a test is only about a run that succeeded (run_not_restorable), and the run must exist', async () => {
    expect(await attempt(`${run()}; ${restoreTest()}`)).toMatch(/\(run_not_restorable\)/); // still running
    expect(await attempt(`${run({ status: 'failed', finished_at: TS(20, '21:01:00'), error: 'x' })}; ${restoreTest()}`)).toMatch(/\(run_not_restorable\)/);
    expect(await attempt(restoreTest({ run_id: '00000000-0000-4000-8000-00000000dead' }))).toMatch(/backup_restore_tests_run_id_fkey/);
    // a succeeded run whose copy was pruned later can still be the subject of a record
    expect(await attempt(`${goodRun({ pruned_at: TS(21) })}; ${restoreTest()}`)).toBeNull();
  });

  it('is insert-only: UPDATE, DELETE, TRUNCATE are refused; the run it is about cannot be deleted either', async () => {
    await expectInsertOnly('backup_restore_tests', withRun(), `UPDATE backup_restore_tests SET ok = false`);
    expect(await attempt(`${withRun()}; UPDATE backup_restore_tests SET ok = ok`)).toMatch(/insert-only/);
    expect(await attempt(`${withRun()}; DELETE FROM backup_runs`)).toMatch(/\(backup_run_no_delete\)/);
  });
});

// ======================================================================================================== backup_offsite_copies

/** Migration 20261218130000_m12_backup_offsite: the records of the off-site copy. */
describe('backup_offsite_copies: one record per attempt, insert-only, about a run that succeeded', () => {
  const DEST = '0123456789abcdef';
  const FAILED_WORDS = 'Could not connect to the second server';
  const offsite = (over: Record<string, unknown> = {}): string =>
    insert('backup_offsite_copies', { run_id: RUN(1), action: 'copy', verified: true, destination: DEST, copied_at: TS(21), ...over });
  const withRun = (over: Record<string, unknown> = {}) => `${goodRun()}; ${offsite(over)}`;
  const withPruned = (over: Record<string, unknown> = {}) => `${goodRun({ pruned_at: TS(21) })}; ${offsite(over)}`;

  it('has these columns, indexes, triggers and the foreign key to the run', async () => {
    expect(
      (await rowsOf<{ c: string }>(`SELECT column_name || ':' || data_type || ':' || is_nullable AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'backup_offsite_copies' ORDER BY ordinal_position`)).map((r) => r.c),
    ).toEqual(['id:uuid:NO', 'run_id:uuid:NO', 'action:text:NO', 'verified:boolean:NO', 'destination:text:NO', 'copied_at:timestamp with time zone:NO', 'error:text:YES']);
    const indexes = new Map((await rowsOf<{ indexname: string; indexdef: string }>(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'backup_offsite_copies'`)).map((r) => [r.indexname, r.indexdef]));
    expect(sorted([...indexes.keys()])).toEqual(['backup_offsite_copies_pkey', 'backup_offsite_copies_run_id_copied_at_idx', 'backup_offsite_copies_verified_once']);
    expect(indexes.get('backup_offsite_copies_verified_once')).toMatch(/UNIQUE INDEX .*\(run_id, destination, action\) WHERE verified/);
    expect(indexes.get('backup_offsite_copies_run_id_copied_at_idx')).toMatch(/\(run_id, copied_at DESC\)/);
    expect((await rowsOf<{ tgname: string }>(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'backup_offsite_copies'::regclass AND NOT tgisinternal ORDER BY tgname`)).map((r) => r.tgname)).toEqual(['backup_offsite_copies_check_insert', 'backup_offsite_copies_insert_only', 'backup_offsite_copies_no_truncate']);
    expect((await rowsOf<{ f: string }>(`SELECT conname || '->' || confrelid::regclass::text AS f FROM pg_constraint WHERE contype = 'f' AND conrelid = 'backup_offsite_copies'::regclass`)).map((r) => r.f)).toEqual(['backup_offsite_copies_run_id_fkey->backup_runs']);
  });

  it('accepts a verified copy, a failed copy with its reason, and a removal after retention removed the local copy', async () => {
    expect(await attempt(withRun())).toBeNull();
    expect(await attempt(withRun({ verified: false, error: FAILED_WORDS }))).toBeNull();
    expect(await attempt(withPruned())).toBeNull(); // a copy of a run pruned meanwhile is still recorded
    expect(await attempt(withPruned({ action: 'remove' }))).toBeNull();
    expect(await attempt(withPruned({ action: 'remove', verified: false, error: FAILED_WORDS }))).toBeNull();
  });

  it('refuses a bad action or destination, and a result without its reason (or with a reason when verified)', async () => {
    for (const action of ['upload', 'COPY', '', 'copy ']) expect(await attempt(withRun({ action })), action).toMatch(/backup_offsite_copies_action/);
    for (const destination of ['', '0123456789ABCDEF', '0123456789abcde', '0123456789abcdef0', 'backup.example.com']) expect(await attempt(withRun({ destination })), destination).toMatch(/backup_offsite_copies_destination/);
    expect(await attempt(withRun({ verified: false }))).toMatch(/backup_offsite_copies_result/);
    expect(await attempt(withRun({ verified: true, error: FAILED_WORDS }))).toMatch(/backup_offsite_copies_result/);
    for (const error of ['', 'x'.repeat(301), 'two\nlines']) expect(await attempt(withRun({ verified: false, error })), JSON.stringify(error.slice(0, 20))).toMatch(/backup_offsite_copies_error/);
    expect(await attempt(withRun({ verified: false, error: 'x'.repeat(300) }))).toBeNull();
  });

  it('only a run that succeeded has an off-site copy, and a copy is removed only after the local one was', async () => {
    expect(await attempt(`${run()}; ${offsite()}`)).toMatch(/\(offsite_run_not_copyable\)/);
    expect(await attempt(`${run({ status: 'failed', finished_at: TS(20, '21:01:00'), error: 'x' })}; ${offsite({ verified: false, error: FAILED_WORDS })}`)).toMatch(/\(offsite_run_not_copyable\)/);
    expect(await attempt(withRun({ action: 'remove' }))).toMatch(/\(offsite_run_not_pruned\)/);
    expect(await attempt(offsite({ run_id: '00000000-0000-4000-8000-00000000dead' }))).toMatch(/backup_offsite_copies_run_id_fkey/);
  });

  it('keeps at most one verified copy and one verified removal per run and destination (failed attempts are unlimited)', async () => {
    expect(await attempt(`${withRun()}; ${offsite()}`)).toMatch(/backup_offsite_copies_verified_once/);
    expect(await attempt(`${withRun()}; ${offsite({ destination: 'fedcba9876543210' })}`)).toBeNull();
    expect(await attempt(`${withPruned()}; ${offsite({ action: 'remove' })}`)).toBeNull();
    expect(await attempt(`${withPruned({ action: 'remove' })}; ${offsite({ action: 'remove' })}`)).toMatch(/backup_offsite_copies_verified_once/);
    const failed = offsite({ verified: false, error: FAILED_WORDS });
    expect(await attempt(`${goodRun()}; ${failed}; ${failed}; ${failed}; ${offsite()}`)).toBeNull();
  });

  it('is insert-only: UPDATE, DELETE, TRUNCATE are refused; its run cannot be removed from under it', async () => {
    await expectInsertOnly('backup_offsite_copies', withRun(), `UPDATE backup_offsite_copies SET verified = verified`);
    expect(await attempt(`${withRun()}; DELETE FROM backup_runs`)).toMatch(/\(backup_run_no_delete\)/);
  });
});

// ======================================================================================================== the generated models

describe('the Prisma models read and write the tables (rolled-back transactions)', () => {
  let prisma: PrismaClient;
  beforeAll(() => {
    prisma = createTestPrisma();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];
  /** Runs `fn` in a transaction that is rolled back; returns the database's message when `fn` fails (it must fail on its LAST call), else ''. */
  const messageOf = async (fn: (tx: Tx) => Promise<unknown>): Promise<string> => {
    try {
      await inRolledBackTransaction(prisma, async (tx) => fn(tx));
      return '';
    } catch (error) {
      return String((error as Error).message);
    }
  };
  const auditRows = async (tx: Tx, n: number): Promise<string[]> => {
    const ids: string[] = [];
    for (let i = 1; i <= n; i++) ids.push((await tx.auditLog.create({ data: { action: 'test.m12.prisma', targetType: 'test', targetId: String(i) } })).id);
    return ids;
  };

  it('AuditChainRow: createMany and create with explicit seq in order, read back by the audit row', async () => {
    await inRolledBackTransaction(prisma, async (tx) => {
      const ids = await auditRows(tx, 3);
      const made = await tx.auditChainRow.createMany({
        data: [
          { seq: 1, auditId: ids[0]!, prevHash: ZERO, hash: H(1) },
          { seq: 2, auditId: ids[1]!, prevHash: H(1), hash: H(2) },
        ],
      });
      expect(made.count).toBe(2);
      const third = await tx.auditChainRow.create({ data: { seq: 3, auditId: ids[2]!, prevHash: H(2), hash: H(3) } });
      expect(third.chainedAt).toBeInstanceOf(Date);
      expect((await tx.auditChainRow.findUniqueOrThrow({ where: { auditId: ids[1]! } })).seq).toBe(2);
      expect((await tx.auditChainRow.findMany({ orderBy: { seq: 'desc' }, take: 1 }))[0]!.hash).toBe(H(3));
    });
  });

  it('AuditChainRow: the guard answers through the client (a gap, a wrong link), and update and delete are refused', async () => {
    expect(
      await messageOf(async (tx) => {
        const ids = await auditRows(tx, 3);
        await tx.auditChainRow.createMany({ data: [{ seq: 1, auditId: ids[0]!, prevHash: ZERO, hash: H(1) }, { seq: 2, auditId: ids[1]!, prevHash: H(1), hash: H(2) }] });
        await tx.auditChainRow.create({ data: { seq: 4, auditId: ids[2]!, prevHash: H(2), hash: H(3) } });
      }),
    ).toMatch(/chain_out_of_order/);
    expect(
      await messageOf(async (tx) => {
        const [first] = await auditRows(tx, 1);
        await tx.auditChainRow.create({ data: { seq: 1, auditId: first!, prevHash: H(4), hash: H(1) } });
      }),
    ).toMatch(/chain_link_broken/);
    expect(
      await messageOf(async (tx) => {
        const [first] = await auditRows(tx, 1);
        await tx.auditChainRow.create({ data: { seq: 1, auditId: first!, prevHash: ZERO, hash: H(1) } });
        await tx.auditChainRow.update({ where: { seq: 1 }, data: { hash: H(5) } });
      }),
    ).toMatch(/insert-only/);
    expect(
      await messageOf(async (tx) => {
        const [first] = await auditRows(tx, 1);
        await tx.auditChainRow.create({ data: { seq: 1, auditId: first!, prevHash: ZERO, hash: H(1) } });
        await tx.auditChainRow.deleteMany();
      }),
    ).toMatch(/insert-only/);
  });

  it('AuditIntegrityCheck, Notification, BackupRun, BackupRestoreTest: create, read back and the guards', async () => {
    await inRolledBackTransaction(prisma, async (tx) => {
      const director = await tx.employee.findUniqueOrThrow({ where: { empId: 'ACV-0003' } });
      const check = await tx.auditIntegrityCheck.create({ data: { source: 'job', ok: true, rowsChecked: 0 } });
      expect(check.durationMs).toBe(0);

      const notification = await tx.notification.create({ data: { recipientId: director.id, type: 'leave_requested', essential: true, title: 'Leave asked', dedupeKey: 'prisma:ACV-0003:leave_requested' } });
      expect(notification.readAt).toBeNull();
      const marked = await tx.notification.updateMany({ where: { recipientId: director.id, readAt: null }, data: { readAt: new Date() } });
      expect(marked.count).toBe(1);
      expect((await tx.notification.updateMany({ where: { recipientId: director.id, readAt: null }, data: { readAt: new Date() } })).count).toBe(0); // nothing unread is left

      const started = await tx.backupRun.create({ data: { trigger: 'scheduled', target: 'local', dedupeKey: 'backup.nightly:2026-11-30' } });
      expect(started.status).toBe('running');
      expect(started.isMonthly).toBe(false);
      const finished = await tx.backupRun.update({ where: { id: started.id }, data: { status: 'succeeded', finishedAt: new Date(), dbRef: DB_REF, dbSha256: H(7), keyId: 'b1', dbBytes: BigInt(5_000_000_000) } });
      expect(finished.dbBytes).toBe(BigInt(5_000_000_000));
      const test = await tx.backupRestoreTest.create({ data: { runId: started.id, kind: 'automatic', ok: true, note: 'Checked.', checks: { decrypted: true } } });
      expect((await tx.backupRun.findUniqueOrThrow({ where: { id: started.id }, include: { restoreTests: true } })).restoreTests.map((t) => t.id)).toEqual([test.id]);
      expect(test.testedBy).toBeNull();

      const record = await tx.backupOffsiteCopy.create({ data: { runId: started.id, action: 'copy', verified: false, destination: '0123456789abcdef', error: 'Could not connect to the second server' } });
      expect(record.copiedAt).toBeInstanceOf(Date);
      await tx.backupOffsiteCopy.create({ data: { runId: started.id, action: 'copy', verified: true, destination: '0123456789abcdef' } });
      const withCopies = await tx.backupRun.findFirstOrThrow({ where: { id: started.id, offsiteCopies: { some: { action: 'copy', verified: true } } }, include: { offsiteCopies: true } });
      expect(withCopies.offsiteCopies).toHaveLength(2);
    });
  });

  it('the guards answer through the client: a title cannot be edited, a finished run cannot be edited, an essential type cannot be switched off', async () => {
    const director = async (tx: Tx): Promise<string> => (await tx.employee.findUniqueOrThrow({ where: { empId: 'ACV-0003' } })).id;
    expect(
      await messageOf(async (tx) => {
        const n = await tx.notification.create({ data: { recipientId: await director(tx), type: 'task_assigned', essential: false, title: 'A task', dedupeKey: 'p1' } });
        await tx.notification.update({ where: { id: n.id }, data: { title: 'Changed' } });
      }),
    ).toMatch(/notification_only_read_at/);
    expect(
      await messageOf(async (tx) => {
        const startedAt = new Date(Date.now() - 60_000); // the finish time must not be before the start time, which the database would otherwise stamp itself
        const r = await tx.backupRun.create({ data: { trigger: 'scheduled', target: 'local', dedupeKey: 'backup.nightly:2026-11-30', startedAt, status: 'succeeded', finishedAt: new Date(), dbRef: DB_REF, dbSha256: H(7), keyId: 'b1' } });
        await tx.backupRun.update({ where: { id: r.id }, data: { keyId: 'other' } });
      }),
    ).toMatch(/backup_run_immutable/);
    expect(await messageOf(async (tx) => tx.notificationPreference.create({ data: { employeeId: await director(tx), emailOff: ['security_alert'] } }))).toMatch(/essential_always_emailed|check constraint/i);
    expect(await messageOf(async (tx) => tx.notification.create({ data: { recipientId: await director(tx), type: 'approval_waiting', essential: true, title: 'Outside', link: 'https://evil.example', dedupeKey: 'p2' } }))).toMatch(/notifications_link_is_app_path|check constraint/i);
  });
});

// ======================================================================================================== concurrency

describe('audit_chain: two writers cannot both append the same number (real commits; the database is rebuilt afterwards)', () => {
  const connect = async (): Promise<Client> => {
    const c = new Client(utcPoolConfig(testDatabaseUrl()));
    await c.connect();
    return c;
  };

  it('the second writer waits for the first, then fails; nothing is left half written', async () => {
    const a = await connect();
    const b = await connect();
    try {
      const idA = '00000000-0000-4000-8000-0000000ace01';
      const idB = '00000000-0000-4000-8000-0000000ace02';
      await a.query(insert('audit_log', { id: idA, action: 'test.race', target_type: 'test' }));
      await a.query(insert('audit_log', { id: idB, action: 'test.race', target_type: 'test' }));
      await a.query('BEGIN');
      await b.query('BEGIN');
      await a.query(chain(1, idA, ZERO, H(1))); // A has appended number 1 but not committed
      // B asks for number 1 as well: it must wait for A (the primary key), and fail when A commits
      const racing = b.query(chain(1, idB, ZERO, H(2))).then(
        () => 'accepted',
        (error: Error) => error.message,
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      await a.query('COMMIT');
      expect(await racing).toMatch(/audit_chain_pkey|duplicate key/);
      await b.query('ROLLBACK');

      // B now sees the committed head: number 1 is taken, number 2 must continue from A's hash
      await b.query('BEGIN');
      expect(await b.query(chain(2, idB, ZERO, H(2))).then(() => 'accepted', (e: Error) => e.message)).toMatch(/\(chain_link_broken\)/);
      await b.query('ROLLBACK');
      await b.query('BEGIN');
      await b.query(chain(2, idB, H(1), H(2)));
      await b.query('COMMIT');
      const rows = (await b.query('SELECT seq FROM audit_chain ORDER BY seq')).rows.map((r) => r.seq);
      expect(rows).toEqual([1, 2]);
    } finally {
      await a.end();
      await b.end();
    }
  });

  it('a writer that has not seen the other one commit cannot skip ahead either (it still sees the old head)', async () => {
    // fresh sessions on the (rebuilt only at the end) database: the chain already holds numbers 1 and 2 from the test above
    const a = await connect();
    const b = await connect();
    try {
      const idC = '00000000-0000-4000-8000-0000000ace03';
      const idD = '00000000-0000-4000-8000-0000000ace04';
      await a.query(insert('audit_log', { id: idC, action: 'test.race', target_type: 'test' }));
      await a.query(insert('audit_log', { id: idD, action: 'test.race', target_type: 'test' }));
      await a.query('BEGIN');
      await b.query('BEGIN');
      await a.query(chain(3, idC, H(2), H(3))); // not committed
      expect(await b.query(chain(4, idD, H(3), H(4))).then(() => 'accepted', (e: Error) => e.message)).toMatch(/\(chain_out_of_order\)/); // B still sees head 2, so 4 is a gap
      await b.query('ROLLBACK');
      await a.query('ROLLBACK');
      expect((await a.query('SELECT max(seq) AS head FROM audit_chain')).rows[0]!.head).toBe(2); // A's rolled-back entry left no trace and no hole
      await a.query(chain(3, idC, H(2), H(3))); // the number 3 is still free: explicit seq does not burn identity values
      expect((await a.query('SELECT max(seq) AS head FROM audit_chain')).rows[0]!.head).toBe(3);
    } finally {
      await a.end();
      await b.end();
    }
  });
});
