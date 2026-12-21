import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { utcPoolConfig } from '../src/prisma/connection';
import { testDatabaseUrl } from './helpers/env';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 11, task B1: the migration `20261218110000_m11_spreadsheet` is safe on a database that ALREADY holds ledger data (such as the
 * development database): it must not fail on existing entries, must not change a single existing row, and must not disturb any
 * existing trigger, check or index.
 *
 * How the "existing database" is made, on aceva_test only, inside one transaction that is always rolled back:
 *   1. the database as it is now (every migration applied, the seed loaded);
 *   2. the effects of THIS migration are taken away again (table, column, checks, trigger, indexes), which gives exactly the state the
 *      database had after the migration before it;
 *   3. ledger data is added the way an old database holds it: posted, reversed, waiting, rejected and draft entries, a posted entry with a
 *      project and an employee-tagged line, and a posted system entry in a CLOSED month;
 *   4. the real migration file is applied to that database;
 *   5. the result is checked, then the transaction is rolled back and the database is reset.
 */
const MIGRATION_SQL = readFileSync(resolve(__dirname, '../prisma/migrations/20261218110000_m11_spreadsheet/migration.sql'), 'utf8');

const E = {
  posted: '00000000-0000-4000-8000-0000000000a1', // posted manual entry with a project and an employee line
  reversal: '00000000-0000-4000-8000-0000000000a2', // posted reversal of E.posted
  pending: '00000000-0000-4000-8000-0000000000a3',
  rejected: '00000000-0000-4000-8000-0000000000a4',
  draft: '00000000-0000-4000-8000-0000000000a5',
  lonely: '00000000-0000-4000-8000-0000000000a6', // posted manual entry that has no reversal
  closedMonth: '00000000-0000-4000-8000-0000000000a7', // posted invoice entry in the closed month 2026-03
};
const PROJECT = '00000000-0000-4000-8000-0000000000b1';
const DIRECTOR = `(SELECT id FROM employees WHERE emp_id = 'ACV-0003')`;
const FINANCE = `(SELECT id FROM employees WHERE emp_id = 'ACV-0010')`;
const account = (code: string) => `(SELECT id FROM ledger_accounts WHERE code = '${code}')`;

let client: Client;
let applyError: string | null = null;

/** Runs SQL and always rolls it back (a savepoint); returns the error message, or null when it was accepted. */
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

/** One entry with two balanced lines (debit 5200, credit 1100), left as a draft. */
function entrySql(id: string, o: { date: string; amount: string; source?: string; reversalOf?: string; project?: boolean; employeeLine?: boolean }): string {
  return `
    INSERT INTO journal_entries (id, entry_date, description, source, total_base, maker_id, reversal_of_id, project_id)
      VALUES ('${id}', '${o.date}', 'Legacy ${id.slice(-2)}', '${o.source ?? 'manual'}', ${o.amount}, ${FINANCE}, ${o.reversalOf ? `'${o.reversalOf}'` : 'NULL'}, ${o.project ? `'${PROJECT}'` : 'NULL'});
    INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit, base_debit, base_credit, employee_id) VALUES
      ('${id}', 1, ${account('5200')}, ${o.amount}, 0, ${o.amount}, 0, ${o.employeeLine ? FINANCE : 'NULL'}),
      ('${id}', 2, ${account('1100')}, 0, ${o.amount}, 0, ${o.amount}, NULL);`;
}
const submitSql = (id: string) => `UPDATE journal_entries SET status = 'pending_approval', submitted_at = now(), required_level = 2 WHERE id = '${id}';`;
const postSql = (id: string) => `UPDATE journal_entries SET status = 'posted', posted_at = now(), approved_by = ${DIRECTOR} WHERE id = '${id}';`;
const rejectSql = (id: string) => `UPDATE journal_entries SET status = 'rejected', rejected_by = ${DIRECTOR}, rejected_reason = 'Legacy' WHERE id = '${id}';`;
/** A corrected copy (a draft with the original's lines), by direct SQL. */
const copySql = (id: string, of: string, date = '2026-10-22') => `
  INSERT INTO journal_entries (id, entry_date, description, total_base, maker_id, corrects_id) VALUES ('${id}', '${date}', 'Copy', 250, ${FINANCE}, '${of}');
  INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit, base_debit, base_credit) VALUES
    ('${id}', 1, ${account('5200')}, 250, 0, 250, 0), ('${id}', 2, ${account('1100')}, 0, 250, 0, 250);`;

interface Fingerprint {
  entries: number;
  entryHash: string;
  lines: number;
  lineHash: string;
  statuses: Record<string, number>;
}
const fingerprint = async (): Promise<Fingerprint> => {
  // `- 'corrects_id'` removes the new column from the row, so the same text can be taken before and after the migration.
  const e = (await client.query(`SELECT count(*)::int AS n, md5(string_agg((to_jsonb(x) - 'corrects_id')::text, '|' ORDER BY x.id)) AS h FROM journal_entries x`)).rows[0];
  const l = (await client.query(`SELECT count(*)::int AS n, md5(string_agg(to_jsonb(x)::text, '|' ORDER BY x.id)) AS h FROM journal_lines x`)).rows[0];
  const s = (await client.query(`SELECT status::text, count(*)::int AS n FROM journal_entries GROUP BY status`)).rows as Array<{ status: string; n: number }>;
  return { entries: e.n, entryHash: e.h, lines: l.n, lineHash: l.h, statuses: Object.fromEntries(s.map((r) => [r.status, r.n])) };
};

/** The names of every trigger, index and constraint of the two ledger tables, so "nothing else changed" can be compared. */
const catalogue = async () => {
  // sorted here (not by the database), so the lists compare with the sorted expectations whatever the database's collation is
  const q = async (sql: string) => (await client.query<{ name: string }>(sql)).rows.map((r) => r.name).sort();
  return {
    triggers: await q(`SELECT tgname AS name FROM pg_trigger WHERE tgrelid IN ('journal_entries'::regclass, 'journal_lines'::regclass) AND NOT tgisinternal ORDER BY 1`),
    indexes: await q(`SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('journal_entries', 'journal_lines') ORDER BY 1`),
    constraints: await q(`SELECT conname AS name FROM pg_constraint WHERE conrelid IN ('journal_entries'::regclass, 'journal_lines'::regclass) ORDER BY 1`),
    functions: await q(`SELECT proname AS name FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1`),
  };
};

let before: Fingerprint;
let catalogueBefore: Awaited<ReturnType<typeof catalogue>>;

beforeAll(async () => {
  client = new Client(utcPoolConfig(testDatabaseUrl()));
  await client.connect();
  await client.query('BEGIN');

  // 2. the state before this migration
  expect((await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'journal_entries' AND column_name = 'corrects_id'`)).rowCount).toBe(1);
  await client.query(`
    DROP TRIGGER "journal_entries_correction_order" ON "journal_entries";
    DROP FUNCTION "check_correction_order"();
    DROP INDEX "journal_entries_one_live_correction";
    DROP INDEX "journal_lines_employee_id_idx";
    ALTER TABLE "journal_entries" DROP COLUMN "corrects_id" CASCADE;
    DROP TABLE "sheet_views";
  `);
  expect((await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'journal_entries' AND column_name = 'corrects_id'`)).rowCount).toBe(0);
  expect((await client.query(`SELECT to_regclass('sheet_views') AS a, to_regclass('journal_entries_one_live_correction') AS b, to_regprocedure('check_correction_order()') AS c`)).rows[0]).toEqual({ a: null, b: null, c: null });

  // 3. ledger data that existed before
  await client.query(`INSERT INTO finance_projects (id, code, name) VALUES ('${PROJECT}', 'LEGACY-1', 'Legacy project')`);
  await client.query(`
    ${entrySql(E.posted, { date: '2026-10-05', amount: '5000', project: true, employeeLine: true })} ${submitSql(E.posted)} ${postSql(E.posted)}
    ${entrySql(E.reversal, { date: '2026-10-06', amount: '5000', source: 'reversal', reversalOf: E.posted })} ${submitSql(E.reversal)} ${postSql(E.reversal)}
    ${entrySql(E.pending, { date: '2026-10-07', amount: '700' })} ${submitSql(E.pending)}
    ${entrySql(E.rejected, { date: '2026-10-08', amount: '800' })} ${submitSql(E.rejected)} ${rejectSql(E.rejected)}
    ${entrySql(E.draft, { date: '2026-10-09', amount: '900' })}
    ${entrySql(E.lonely, { date: '2026-10-10', amount: '1000' })} ${submitSql(E.lonely)} ${postSql(E.lonely)}

    -- March 2026: one posted system entry, then the month is closed.
    INSERT INTO finance_periods (month, status) VALUES ('2026-03', 'open');
    ${entrySql(E.closedMonth, { date: '2026-03-10', amount: '4000', source: 'invoice' })} ${submitSql(E.closedMonth)} ${postSql(E.closedMonth)}
    UPDATE finance_periods SET status = 'closed' WHERE month = '2026-03';
    INSERT INTO finance_period_events (month, action, actor_id) VALUES ('2026-03', 'close_approved', ${DIRECTOR});
  `);
  // The data above stands for rows committed long ago: run the deferred checks they queued now (they pass), then go back to the default,
  // so the migration runs as it does on a real database (PostgreSQL refuses ALTER TABLE while checks of this transaction are still pending).
  await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  await client.query('SET CONSTRAINTS ALL DEFERRED');

  before = await fingerprint();
  catalogueBefore = await catalogue();

  // 4. the real migration
  await client.query('SAVEPOINT apply');
  try {
    await client.query(MIGRATION_SQL);
  } catch (error) {
    applyError = String((error as Error).message);
    await client.query('ROLLBACK TO SAVEPOINT apply');
  }
}, 120000);

afterAll(async () => {
  try {
    await client.query('ROLLBACK');
  } finally {
    await client.end();
  }
  await resetTestDatabase();
}, 120000);

describe('the legacy ledger the migration is applied to', () => {
  it('holds posted, reversed, waiting, rejected and draft entries, a project, an employee line and a closed month', () => {
    expect(before.statuses.posted).toBeGreaterThanOrEqual(4);
    expect(before.statuses.pending_approval).toBeGreaterThanOrEqual(1);
    expect(before.statuses.rejected).toBeGreaterThanOrEqual(1);
    expect(before.statuses.draft).toBeGreaterThanOrEqual(1);
    expect(before.entries).toBeGreaterThanOrEqual(7);
    expect(before.lines).toBeGreaterThanOrEqual(14);
  });
});

describe('applying the migration to a database that already holds ledger data', () => {
  it('applies without an error', () => {
    expect(applyError).toBeNull();
  });

  it('changes no existing row: the same entries, the same lines, the same statuses, byte for byte', async () => {
    const after = await fingerprint();
    expect(after).toEqual(before);
  });

  it('leaves the new column empty on every existing entry, and every new constraint validated', async () => {
    expect((await client.query(`SELECT count(*)::int AS n FROM journal_entries WHERE corrects_id IS NOT NULL`)).rows[0].n).toBe(0);
    const rows = (await client.query<{ conname: string; convalidated: boolean }>(`SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('journal_entries_correction_shape', 'journal_entries_corrects_id_fkey', 'sheet_views_name_length', 'sheet_views_definition_object', 'sheet_views_definition_size', 'sheet_views_owner_id_fkey') ORDER BY conname`)).rows;
    expect(rows).toHaveLength(6);
    expect(rows.every((r) => r.convalidated)).toBe(true);
  });

  it('adds exactly the new objects and nothing else: every earlier trigger, index, constraint and function is still there', async () => {
    const after = await catalogue();
    expect(after.triggers).toEqual([...catalogueBefore.triggers, 'journal_entries_correction_order'].sort());
    expect(after.indexes).toEqual([...catalogueBefore.indexes, 'journal_entries_one_live_correction', 'journal_lines_employee_id_idx'].sort());
    expect(after.constraints).toEqual([...catalogueBefore.constraints, 'journal_entries_correction_shape', 'journal_entries_corrects_id_fkey'].sort());
    expect(after.functions).toEqual([...catalogueBefore.functions, 'check_correction_order'].sort());
  });

  it('the new table is empty and usable', async () => {
    expect((await client.query(`SELECT count(*)::int AS n FROM sheet_views`)).rows[0].n).toBe(0);
    expect(await attempt(`INSERT INTO sheet_views (owner_id, name, definition) VALUES (${FINANCE}, 'Legacy check', '{"version": 1}')`)).toBeNull();
    expect(await attempt(`INSERT INTO sheet_views (owner_id, name, definition) VALUES (${FINANCE}, 'ab', '{}')`)).toContain('sheet_views_name_length');
  });
});

describe('the Module 9 rules still hold on the legacy entries after the migration', () => {
  it('a posted entry, a rejected entry and a reversal are still frozen', async () => {
    for (const id of [E.posted, E.reversal, E.rejected, E.closedMonth]) {
      expect(await attempt(`UPDATE journal_entries SET description = 'Edited' WHERE id = '${id}'`), id).toContain('can never be edited');
    }
    expect(await attempt(`DELETE FROM journal_entries WHERE id = '${E.posted}'`)).toContain('never deleted');
  });

  it('the move draft -> pending approval -> posted still works, and a draft cannot jump to posted', async () => {
    expect(await attempt(`${postSql(E.pending)}`)).toBeNull();
    expect(await attempt(`${submitSql(E.draft)} ${postSql(E.draft)}`)).toBeNull();
    expect(await attempt(`${postSql(E.draft)}`)).toContain('invalid_transition');
    // A waiting entry may be taken back to draft by its maker, changing nothing but the status (docs/FINANCE-MODULE.md).
    expect(await attempt(`UPDATE journal_entries SET status = 'draft' WHERE id = '${E.pending}'`)).toBeNull();
    expect(await attempt(`UPDATE journal_entries SET status = 'draft', total_base = total_base + 1 WHERE id = '${E.pending}'`)).toContain('invalid_transition');
  });

  it('an entry cannot be written into the closed month, not even as a corrected copy', async () => {
    expect(await attempt(copySql('00000000-0000-4000-8000-0000000000c1', E.closedMonth, '2026-03-20'))).toContain('(period_closed)');
    expect(await attempt(`INSERT INTO journal_entries (entry_date, description, maker_id) VALUES ('2026-03-20', 'Plain draft', ${FINANCE})`)).toContain('(period_closed)');
  });
});

describe('the correction rules on top of the legacy entries', () => {
  it('a corrected copy of an entry that has no reversal cannot be posted; with its reversal posted first it can', async () => {
    const copy = '00000000-0000-4000-8000-0000000000d1';
    const reversal = '00000000-0000-4000-8000-0000000000d2';
    expect(await attempt(`${copySql(copy, E.lonely)} ${submitSql(copy)} ${postSql(copy)}`)).toContain('(correction_needs_reversal)');
    const reversalSql = `${entrySql(reversal, { date: '2026-10-20', amount: '1000', source: 'reversal', reversalOf: E.lonely })} ${submitSql(reversal)}`;
    expect(await attempt(`${copySql(copy, E.lonely)} ${submitSql(copy)} ${reversalSql} ${postSql(copy)}`)).toContain('(correction_needs_reversal)'); // the reversal is only waiting
    expect(await attempt(`${copySql(copy, E.lonely)} ${submitSql(copy)} ${reversalSql} ${postSql(reversal)} ${postSql(copy)}`)).toBeNull();
    expect(await attempt(`${copySql(copy, E.lonely)} ${submitSql(copy)} ${reversalSql} ${postSql(copy)} ${postSql(reversal)}`)).toContain('(correction_needs_reversal)'); // the wrong order
  });

  it('a corrected copy of an entry that Module 9 already reversed (before this migration) can be posted at once', async () => {
    const copy = '00000000-0000-4000-8000-0000000000d3';
    expect(await attempt(`${copySql(copy, E.posted)} ${submitSql(copy)} ${postSql(copy)}`)).toBeNull();
  });

  it('one live copy per original: a second is refused, unless the first was rejected', async () => {
    const first = '00000000-0000-4000-8000-0000000000d4';
    const second = '00000000-0000-4000-8000-0000000000d5';
    expect(await attempt(`${copySql(first, E.lonely)} ${copySql(second, E.lonely)}`)).toContain('journal_entries_one_live_correction');
    expect(await attempt(`${copySql(first, E.lonely)} ${submitSql(first)} ${rejectSql(first)} ${copySql(second, E.lonely)}`)).toBeNull();
  });

  it('only a manual entry can be a corrected copy, and not of itself', async () => {
    expect(await attempt(`INSERT INTO journal_entries (id, entry_date, description, source, maker_id, corrects_id) VALUES ('00000000-0000-4000-8000-0000000000d6', '2026-10-12', 'x', 'invoice', ${FINANCE}, '${E.lonely}')`)).toContain('journal_entries_correction_shape');
    expect(await attempt(`UPDATE journal_entries SET corrects_id = id WHERE id = '${E.draft}'`)).toContain('journal_entries_correction_shape');
  });
});
