import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extendChain, verifyChain, type AuditRowFields, type ChainEntry, type ChainedRow } from '../src/audit/rules/audit-chain';
import { utcPoolConfig } from '../src/prisma/connection';
import { testDatabaseUrl } from './helpers/env';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 12, schema task: the three migrations (`20261218120000_m12_audit_chain`, `20261218120100_m12_notification_rules`,
 * `20261218120200_m12_backups`) are safe on a database that ALREADY holds data (such as the development database, with thousands of audit
 * rows): they must not fail, must not change a single existing row, must not disturb any existing trigger, check or index, and must not
 * touch audit_log at all.
 *
 * How the "existing database" is made, on aceva_test only, inside one transaction that is always rolled back:
 *   1. the database as it is now (every migration applied, the seed loaded);
 *   2. the effects of the three Module 12 migrations are taken away again (4 tables with their triggers and indexes, 3 of their
 *      functions, and from Module 14's `notifications` table the 3 guard triggers, the guard function and the unread index), which gives
 *      exactly the state the database had before them. Module 14's `notifications` table is NEVER dropped: it was there before and
 *      Module 12 does not create or alter it;
 *   3. data is added the way an old database holds it: about 3,000 audit rows (ties in time, null actors, denied outcomes, details with
 *      nested JSON and non-ASCII text, bars and quotes in the text), and notices Modules 13 to 15 wrote (read and unread, a long title,
 *      a body of several lines);
 *   4. the three real migration files are applied, in order;
 *   5. the result is checked, then the transaction is rolled back and the database is reset.
 * Last, the legacy backlog is chained the way the service will do it (in batches, oldest first, with the real hash rules of
 * `audit-chain.ts`) and verified, and a tampered row is found.
 */
const FOLDERS = ['20261218120000_m12_audit_chain', '20261218120100_m12_notification_rules', '20261218120200_m12_backups'] as const;
const FILES = FOLDERS.map((folder) => readFileSync(resolve(__dirname, `../prisma/migrations/${folder}/migration.sql`), 'utf8'));
const NEW_TABLES = ['audit_chain', 'audit_integrity_checks', 'backup_restore_tests', 'backup_runs'];
const NEW_FUNCTIONS = ['audit_chain_guard', 'backup_runs_guard', 'check_backup_restore_test', 'notifications_guard'];
/** What Module 12 adds to Module 14's table (and nothing else of it changes). */
const GUARD_TRIGGERS = ['notifications.notifications_guard_delete', 'notifications.notifications_guard_update', 'notifications.notifications_no_truncate'];
const GUARD_INDEX = 'notifications.notifications_unread_idx';

let client: Client;
let applyError: string | null = null;
let applyMs = 0;

const sorted = (names: readonly string[]): string[] => [...names].sort();
/** The constraints of the four new tables as the files declare them: 4 primary keys, 4 foreign keys and 25 checks (3 on audit_chain,
 * 6 on audit_integrity_checks, 12 on backup_runs, 4 on backup_restore_tests). */
const NEW_CONSTRAINTS = 33;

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

interface Fingerprint {
  rows: number;
  hash: string;
}
/** The row count and a hash of every row (as JSON, in id order) of a table: equal before and after means byte for byte the same. */
async function fingerprint(table: string): Promise<Fingerprint> {
  const r = (await client.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id::text), '')) AS h FROM "${table}" x`)).rows[0];
  return { rows: r.n as number, hash: r.h as string };
}

/** The names of every table, function, trigger, index, constraint and sequence of the public schema, so "nothing else changed" can be compared. */
async function catalogue() {
  const q = async (sql: string) => sorted((await client.query<{ name: string }>(sql)).rows.map((r) => r.name)); // sorted here, not by the database (collation)
  return {
    tables: await q(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`),
    functions: await q(`SELECT proname AS name FROM pg_proc WHERE pronamespace = 'public'::regnamespace`),
    triggers: await q(`SELECT c.relname || '.' || t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace`),
    indexes: await q(`SELECT tablename || '.' || indexname AS name FROM pg_indexes WHERE schemaname = 'public'`),
    constraints: await q(`SELECT c.relname || '.' || k.conname AS name FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid WHERE c.relnamespace = 'public'::regnamespace`),
    sequences: await q(`SELECT relname AS name FROM pg_class WHERE relkind = 'S' AND relnamespace = 'public'::regnamespace`),
  };
}
type Catalogue = Awaited<ReturnType<typeof catalogue>>;

const columnsOf = async (table: string): Promise<string[]> =>
  (await client.query<{ c: string }>(`SELECT column_name || ':' || data_type || ':' || is_nullable AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [table])).rows.map((r) => r.c);

/** Rows of every table of the public schema (a count each), to prove no existing table gained or lost a row. */
async function rowCounts(): Promise<Record<string, number>> {
  const rows = (
    await client.query<{ table_name: string; n: number }>(
      `SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text::int AS n
       FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    )
  ).rows;
  return Object.fromEntries(rows.map((r) => [r.table_name, r.n]));
}

let auditBefore: Fingerprint;
let employeesBefore: Fingerprint;
let permissionsBefore: Fingerprint;
let noticesBefore: Fingerprint;
let notificationColumnsBefore: string[];
let catalogueBefore: Catalogue;
let countsBefore: Record<string, number>;
let auditColumnsBefore: string[];

beforeAll(async () => {
  client = new Client(utcPoolConfig(testDatabaseUrl()));
  await client.connect();
  await client.query('BEGIN');

  // 2. the state before the three migrations (first the later off-site migration, whose table points at backup_runs)
  for (const table of NEW_TABLES) expect((await client.query(`SELECT to_regclass('${table}') AS t`)).rows[0].t, table).toBe(table);
  await client.query(`DROP TABLE "backup_offsite_copies"; DROP FUNCTION "check_backup_offsite_copy"();`);
  await client.query(`
    DROP TABLE "backup_restore_tests", "backup_runs", "audit_integrity_checks", "audit_chain";
    DROP FUNCTION "check_backup_restore_test"(), "backup_runs_guard"(), "audit_chain_guard"();
    DROP TRIGGER "notifications_guard_update" ON "notifications";
    DROP TRIGGER "notifications_guard_delete" ON "notifications";
    DROP TRIGGER "notifications_no_truncate" ON "notifications";
    DROP FUNCTION "notifications_guard"();
    DROP INDEX "notifications_unread_idx";
  `);
  for (const table of NEW_TABLES) expect((await client.query(`SELECT to_regclass('${table}') AS t`)).rows[0].t, table).toBeNull();
  expect((await client.query(`SELECT to_regclass('notifications') AS t`)).rows[0].t).toBe('notifications');

  // 3a. notices that existed before, as Modules 13 to 15 write them
  await client.query(`
    INSERT INTO notifications (recipient_id, type, title, body, link, essential, dedupe_key, read_at, created_at)
    SELECT e.id, CASE WHEN g % 4 = 0 THEN 'approval_waiting' ELSE 'invoice_due' END,
      CASE WHEN g % 5 = 0 THEN repeat('A long title ', 20) || g ELSE 'Invoice INV-' || g || ' is due today' END,
      CASE WHEN g % 3 = 0 THEN E'line one\\nline two | é' ELSE NULL END,
      CASE WHEN g % 2 = 0 THEN '/billing/invoices/' || g ELSE NULL END,
      g % 4 = 0, 'legacy-notice:' || g,
      CASE WHEN g % 6 = 0 THEN '2026-10-02 08:00:00+00'::timestamptz ELSE NULL END,
      '2026-10-01 00:00:00+00'::timestamptz + (g || ' minutes')::interval
    FROM generate_series(1, 120) AS g, employees e WHERE e.emp_id = 'ACV-0003';
  `);

  // 3. data that existed before
  await client.query(`
    INSERT INTO audit_log (occurred_at, actor_id, action, target_type, target_id, outcome, reason, details, ip, user_agent, request_id)
    SELECT
      '2026-10-01 00:00:00+00'::timestamptz + ((g / 10) || ' minutes')::interval + ((g % 7) || ' milliseconds')::interval,
      CASE WHEN g % 3 = 0 THEN NULL ELSE (SELECT id FROM employees WHERE emp_id = 'ACV-0003') END,
      'legacy.event.' || (g % 7),
      'legacy',
      CASE WHEN g % 11 = 0 THEN NULL ELSE 'row-' || g END,
      CASE WHEN g % 50 = 0 THEN 'denied'::audit_outcome ELSE 'success'::audit_outcome END,
      CASE WHEN g % 5 = 0 THEN 'reason | with a bar, a ''quote'' and é ' || g END,
      CASE WHEN g % 2 = 0 THEN jsonb_build_object('n', g, 'price', 1.50, 'nested', jsonb_build_object('z', 1, 'a', 'é|x'), 'list', jsonb_build_array(1, 'two', null, true)) END,
      CASE WHEN g % 4 = 0 THEN NULL ELSE '10.0.0.' || (g % 255) END,
      'Agent/1.0 (legacy)',
      CASE WHEN g % 9 = 0 THEN NULL ELSE 'req-' || g END
    FROM generate_series(1, 3000) AS g;
  `);

  auditBefore = await fingerprint('audit_log');
  employeesBefore = await fingerprint('employees');
  permissionsBefore = await fingerprint('permissions');
  noticesBefore = await fingerprint('notifications');
  notificationColumnsBefore = await columnsOf('notifications');
  catalogueBefore = await catalogue();
  countsBefore = await rowCounts();
  auditColumnsBefore = (await client.query<{ c: string }>(`SELECT column_name || ':' || data_type || ':' || is_nullable AS c FROM information_schema.columns WHERE table_name = 'audit_log' ORDER BY ordinal_position`)).rows.map((r) => r.c);

  // 4. the real migrations, in order
  await client.query('SAVEPOINT apply');
  const started = Date.now();
  try {
    for (const sql of FILES) await client.query(sql);
  } catch (error) {
    applyError = String((error as Error).message);
    await client.query('ROLLBACK TO SAVEPOINT apply');
  }
  applyMs = Date.now() - started;
}, 180000);

afterAll(async () => {
  try {
    await client.query('ROLLBACK');
  } finally {
    await client.end();
  }
  await resetTestDatabase();
}, 180000);

describe('the legacy database the migrations are applied to', () => {
  it('holds thousands of audit rows and none of the Module 12 tables', () => {
    expect(auditBefore.rows).toBeGreaterThanOrEqual(3000);
    expect(catalogueBefore.tables).not.toContain('audit_chain');
    expect(catalogueBefore.tables).not.toContain('backup_runs');
    expect(catalogueBefore.functions).not.toContain('audit_chain_guard');
    // Module 14's notification table is there, with its notices and without Module 12's guard
    expect(catalogueBefore.tables).toContain('notifications');
    expect(catalogueBefore.functions).not.toContain('notifications_guard');
    expect(catalogueBefore.triggers.filter((name) => name.startsWith('notifications.'))).toEqual([]);
    expect(catalogueBefore.indexes).not.toContain(GUARD_INDEX);
    expect(noticesBefore.rows).toBeGreaterThanOrEqual(120);
  });
});

describe('applying the three migrations to a database that already holds data', () => {
  it('applies without an error, and quickly (it never reads audit_log)', () => {
    expect(applyError).toBeNull();
    expect(applyMs).toBeLessThan(10_000);
  });

  it('changes no existing row: audit_log, employees, permissions and the notices are byte for byte the same, and every other table has the same number of rows', async () => {
    expect(await fingerprint('notifications')).toEqual(noticesBefore);
    expect(await columnsOf('notifications')).toEqual(notificationColumnsBefore); // no column added, changed or removed
    expect(await fingerprint('audit_log')).toEqual(auditBefore);
    expect(await fingerprint('employees')).toEqual(employeesBefore);
    expect(await fingerprint('permissions')).toEqual(permissionsBefore);
    const after = await rowCounts();
    for (const table of Object.keys(countsBefore)) expect(after[table], table).toBe(countsBefore[table]);
    for (const table of NEW_TABLES) expect(after[table], `${table} starts empty`).toBe(0);
  });

  it('writes no chain entry for the thousands of audit rows that exist: the service chains the backlog, not the migration', async () => {
    expect((await client.query('SELECT count(*)::int AS n FROM audit_chain')).rows[0].n).toBe(0);
    expect((await client.query('SELECT count(*)::int AS n FROM audit_integrity_checks')).rows[0].n).toBe(0);
  });

  it('adds exactly the new objects and nothing else: every earlier table, function, trigger, index, constraint and sequence is still there', async () => {
    const after = await catalogue();
    expect(after.tables).toEqual(sorted([...catalogueBefore.tables, ...NEW_TABLES]));
    expect(after.functions).toEqual(sorted([...catalogueBefore.functions, ...NEW_FUNCTIONS]));
    expect(after.sequences).toEqual(sorted([...catalogueBefore.sequences, 'audit_chain_seq_seq']));
    // every earlier trigger, index and constraint is untouched; the new ones all belong to the four new tables, except the guard's three
    // triggers and the unread index on Module 14's notifications (no constraint is added to it)
    const onNotices: Record<string, string[]> = { triggers: GUARD_TRIGGERS, indexes: [GUARD_INDEX], constraints: [] };
    for (const kind of ['triggers', 'indexes', 'constraints'] as const) {
      for (const name of catalogueBefore[kind]) expect(after[kind], `${kind}: ${name}`).toContain(name);
      const added = after[kind].filter((name) => !catalogueBefore[kind].includes(name));
      expect(added.length, kind).toBeGreaterThan(0);
      expect(sorted(added.filter((name) => !NEW_TABLES.some((table) => name.startsWith(`${table}.`)))), `${kind}: not on a new table`).toEqual(onNotices[kind]);
    }
    // 3 on audit_chain, 2 on audit_integrity_checks, 3 on backup_runs, 3 on backup_restore_tests and the 3 of the notification guard
    expect(after.triggers.filter((name) => !catalogueBefore.triggers.includes(name))).toHaveLength(14);
  });

  it('audit_log is exactly as before: the same columns and the same two triggers, no foreign key from it, nothing added', async () => {
    const columns = (await client.query<{ c: string }>(`SELECT column_name || ':' || data_type || ':' || is_nullable AS c FROM information_schema.columns WHERE table_name = 'audit_log' ORDER BY ordinal_position`)).rows.map((r) => r.c);
    expect(columns).toEqual(auditColumnsBefore);
    const after = await catalogue();
    for (const kind of ['triggers', 'indexes', 'constraints'] as const) {
      expect(after[kind].filter((name) => name.startsWith('audit_log.')), kind).toEqual(catalogueBefore[kind].filter((name) => name.startsWith('audit_log.')));
    }
    expect(after.triggers.filter((name) => name.startsWith('audit_log.'))).toEqual(sorted(['audit_log.audit_log_insert_only', 'audit_log.audit_log_no_truncate']));
  });

  it('every new check and foreign key of the four new tables is validated (none was added NOT VALID)', async () => {
    const rows = (await client.query<{ conname: string; convalidated: boolean }>(`SELECT conname, convalidated FROM pg_constraint WHERE conrelid::regclass::text = ANY($1)`, [NEW_TABLES])).rows;
    expect(rows).toHaveLength(NEW_CONSTRAINTS);
    for (const r of rows) expect(r.convalidated, r.conname).toBe(true);
  });

  it('the guard works on the notices that were there: an unread one can be marked read once and never changed or deleted', async () => {
    const unread = `(SELECT id FROM notifications WHERE dedupe_key = 'legacy-notice:1')`;
    const read = `(SELECT id FROM notifications WHERE dedupe_key = 'legacy-notice:6')`;
    expect(await attempt(`UPDATE notifications SET read_at = now() WHERE id = ${unread}`)).toBeNull();
    expect(await attempt(`UPDATE notifications SET title = 'changed' WHERE id = ${unread}`)).toMatch(/notification_only_read_at/);
    expect(await attempt(`UPDATE notifications SET read_at = now() WHERE id = ${read}`)).toMatch(/notification_read_once/);
    expect(await attempt(`DELETE FROM notifications WHERE id = ${unread}`)).toMatch(/notification_no_delete/);
  });

  it('the new tables work on top of the legacy data: a notification for a legacy employee, a run and a restore test, a chain entry for a legacy audit row', async () => {
    expect(
      await attempt(`INSERT INTO notifications (recipient_id, type, title, essential, dedupe_key) SELECT id, 'approval_waiting', 'Entry waiting', true, 'legacy:1' FROM employees WHERE emp_id = 'ACV-0003'`),
    ).toBeNull();
    expect(
      await attempt(`INSERT INTO backup_runs (trigger, target, dedupe_key, status, finished_at, db_ref, db_sha256, key_id) VALUES ('scheduled', 'local', 'backup.nightly:2026-11-30', 'succeeded', now(), 'db/x.enc', '${'a'.repeat(64)}', 'b1')`),
    ).toBeNull();
    expect(await attempt(`INSERT INTO audit_chain (seq, audit_id, prev_hash, hash) SELECT 1, id, '${'0'.repeat(64)}', '${'a'.repeat(64)}' FROM audit_log ORDER BY occurred_at, id LIMIT 1`)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------- chaining the legacy backlog

function toFields(row: Record<string, unknown>): AuditRowFields {
  return {
    id: row.id as string,
    occurredAt: row.occurred_at as Date,
    actorId: row.actor_id as string | null,
    action: row.action as string,
    targetType: row.target_type as string,
    targetId: row.target_id as string | null,
    outcome: row.outcome as 'success' | 'denied',
    reason: row.reason as string | null,
    details: row.details,
    ip: row.ip as string | null,
    userAgent: row.user_agent as string | null,
    requestId: row.request_id as string | null,
  };
}

/** What the service will do: take the audit rows with no chain entry, oldest first (then id), and append them in batches. */
async function chainBacklog(batchSize: number): Promise<number> {
  const pending = (
    await client.query(`SELECT a.* FROM audit_log a LEFT JOIN audit_chain c ON c.audit_id = a.id WHERE c.audit_id IS NULL ORDER BY a.occurred_at, a.id`)
  ).rows.map(toFields);
  const headRow = (await client.query<{ seq: number; hash: string }>(`SELECT seq, hash FROM audit_chain ORDER BY seq DESC LIMIT 1`)).rows[0];
  let head: { seq: number; hash: string } | null = headRow ?? null;
  for (let i = 0; i < pending.length; i += batchSize) {
    const entries: ChainEntry[] = extendChain(head, pending.slice(i, i + batchSize));
    const values: unknown[] = [];
    const tuples = entries.map((e, k) => {
      values.push(e.seq, e.auditId, e.prevHash, e.hash);
      return `($${k * 4 + 1}, $${k * 4 + 2}, $${k * 4 + 3}, $${k * 4 + 4})`;
    });
    await client.query(`INSERT INTO audit_chain (seq, audit_id, prev_hash, hash) VALUES ${tuples.join(', ')}`, values);
    const last = entries[entries.length - 1]!;
    head = { seq: last.seq, hash: last.hash };
  }
  return pending.length;
}

async function readChain(): Promise<ChainedRow[]> {
  const rows = (
    await client.query(`SELECT c.seq, c.audit_id, c.prev_hash, c.hash AS chain_hash, a.id AS a_id, a.* FROM audit_chain c LEFT JOIN audit_log a ON a.id = c.audit_id ORDER BY c.seq`)
  ).rows;
  return rows.map((r) => ({
    entry: { seq: r.seq as number, auditId: r.audit_id as string, prevHash: r.prev_hash as string, hash: r.chain_hash as string },
    row: r.a_id === null ? null : toFields({ ...r, id: r.a_id }),
  }));
}

describe('chaining the legacy backlog the way the service will (real hash rules, batches, oldest first)', () => {
  it('chains every existing audit row in batches, and the whole chain verifies', async () => {
    const total = (await client.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n as number;
    const chained = await chainBacklog(500);
    expect(chained).toBe(total);
    expect(total).toBeGreaterThanOrEqual(3000);
    const verdict = verifyChain(await readChain());
    expect(verdict).toMatchObject({ ok: true, rows: total, headSeq: total, brokenAtSeq: null, reason: null });
    expect((await client.query('SELECT count(*)::int AS n FROM audit_chain')).rows[0].n).toBe(total);
  });

  it('a row written after the chain is up to date is picked up by the next batch, which continues from the head', async () => {
    const before = (await client.query('SELECT count(*)::int AS n FROM audit_chain')).rows[0].n as number;
    await client.query(`INSERT INTO audit_log (action, target_type, target_id, details) VALUES ('legacy.after', 'legacy', 'late', '{"late": true}')`);
    await client.query(`INSERT INTO audit_log (occurred_at, action, target_type) VALUES ('2000-01-01 00:00:00+00', 'legacy.old-stamp', 'legacy')`); // an OLD time written late: it still goes last
    expect(await chainBacklog(500)).toBe(2);
    const chain = await readChain();
    expect(chain).toHaveLength(before + 2);
    expect(chain[chain.length - 1]!.row!.action === 'legacy.after' || chain[chain.length - 1]!.row!.action === 'legacy.old-stamp').toBe(true);
    expect(verifyChain(chain)).toMatchObject({ ok: true, rows: before + 2 });
  });

  it('an audit row changed afterwards is found at its chain number (with the insert-only trigger switched off, as only an owner could)', async () => {
    await client.query('SAVEPOINT tamper');
    try {
      await client.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_insert_only');
      await client.query(`UPDATE audit_log SET reason = 'tampered' WHERE id = (SELECT audit_id FROM audit_chain WHERE seq = 1500)`);
      expect(verifyChain(await readChain())).toMatchObject({ ok: false, brokenAtSeq: 1500, reason: 'hash_mismatch' });
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT tamper');
      await client.query('RELEASE SAVEPOINT tamper');
    }
    expect(verifyChain(await readChain()).ok).toBe(true);
  });

  it('a chained audit row cannot be deleted even with the insert-only trigger off: the foreign key from the chain stops it', async () => {
    await client.query('SAVEPOINT removal');
    try {
      await client.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_insert_only');
      await client.query('SAVEPOINT delete_row');
      let message = '';
      try {
        await client.query(`DELETE FROM audit_log WHERE id = (SELECT audit_id FROM audit_chain WHERE seq = 700)`);
      } catch (error) {
        message = String((error as Error).message);
      }
      await client.query('ROLLBACK TO SAVEPOINT delete_row');
      expect(message).toMatch(/audit_chain_audit_id_fkey/);
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT removal');
      await client.query('RELEASE SAVEPOINT removal');
    }
  });

  it('a chain entry cannot be removed or changed to hide a change, and the chain cannot be cut at its tail (the entries are insert-only)', async () => {
    const tail = (await client.query('SELECT max(seq)::int AS head FROM audit_chain')).rows[0].head as number;
    expect(await attempt(`DELETE FROM audit_chain WHERE seq = ${tail}`)).toMatch(/insert-only/);
    expect(await attempt(`UPDATE audit_chain SET hash = '${'f'.repeat(64)}' WHERE seq = 10`)).toMatch(/insert-only/);
    expect(await attempt(`TRUNCATE audit_chain`)).toMatch(/insert-only/);
  });

  it('a rewritten chain (every hash recomputed from a changed row) still has the old head, which the anchor catches', async () => {
    const chain = await readChain();
    const verdict = verifyChain(chain);
    const anchor = { headSeq: verdict.headSeq!, headHash: verdict.headHash! };
    // an attacker re-chains from row 100 with row 100 changed: the chain is internally consistent but its head hash moved
    const rows = chain.map((c) => c.row!);
    rows[99] = { ...rows[99]!, reason: 'rewritten' };
    const rebuilt = extendChain(chain[98]!.entry, rows.slice(99));
    const forged: ChainedRow[] = [...chain.slice(0, 99), ...rebuilt.map((entry, i) => ({ entry, row: rows[99 + i]! }))];
    expect(verifyChain(forged)).toMatchObject({ ok: true }); // without an outside anchor the forgery is invisible
    expect(verifyChain(forged, { anchor })).toMatchObject({ ok: false, reason: 'anchor_mismatch', brokenAtSeq: anchor.headSeq });
  });
});

// ---------------------------------------------------------------------------------------------------- the off-site migration on top

describe('the off-site migration (20261218130000_m12_backup_offsite) on top of a database with backup history', () => {
  it('applies cleanly, changes no row, and adds exactly its one table with its function, three triggers, three indexes and validated constraints', async () => {
    await client.query(
      `INSERT INTO backup_runs (id, trigger, target, dedupe_key, status, finished_at, db_ref, db_sha256, key_id) VALUES ('00000000-0000-4000-8000-0000000000c1', 'scheduled', 'local', 'backup.nightly:2026-11-25', 'succeeded', now(), 'db/x.enc', '${'a'.repeat(64)}', 'b1')`,
    );
    const before = await catalogue();
    const counts = await rowCounts();
    const runs = await fingerprint('backup_runs');
    const sql = readFileSync(resolve(__dirname, '../prisma/migrations/20261218130000_m12_backup_offsite/migration.sql'), 'utf8');
    await client.query(sql);
    const after = await catalogue();
    expect(after.tables).toEqual(sorted([...before.tables, 'backup_offsite_copies']));
    expect(after.functions).toEqual(sorted([...before.functions, 'check_backup_offsite_copy']));
    expect(after.sequences).toEqual(before.sequences);
    for (const kind of ['triggers', 'indexes', 'constraints'] as const) {
      for (const name of before[kind]) expect(after[kind], `${kind}: ${name}`).toContain(name);
      for (const name of after[kind].filter((n) => !before[kind].includes(n))) expect(name.startsWith('backup_offsite_copies.'), `${kind}: ${name}`).toBe(true);
    }
    expect(after.triggers.filter((name) => !before.triggers.includes(name))).toHaveLength(3);
    expect(after.indexes.filter((name) => !before.indexes.includes(name))).toHaveLength(3); // primary key, by run, verified once
    const constraints = (await client.query<{ conname: string; convalidated: boolean }>(`SELECT conname, convalidated FROM pg_constraint WHERE conrelid = 'backup_offsite_copies'::regclass`)).rows;
    expect(constraints).toHaveLength(6); // primary key, foreign key, 4 checks
    for (const c of constraints) expect(c.convalidated, c.conname).toBe(true);
    const afterCounts = await rowCounts();
    for (const table of Object.keys(counts)) expect(afterCounts[table], table).toBe(counts[table]);
    expect(afterCounts.backup_offsite_copies).toBe(0);
    expect(await fingerprint('backup_runs')).toEqual(runs);
    expect(await attempt(`INSERT INTO backup_offsite_copies (run_id, action, verified, destination) VALUES ('00000000-0000-4000-8000-0000000000c1', 'copy', true, '0123456789abcdef')`)).toBeNull();
  });
});
