import { ConflictException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbRuleError } from '../src/common/db-rules';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { CODES, closeMonth, pair, postEntry } from './helpers/finance-fixtures';
import { createTestPrisma, inRolledBackTransaction } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 10, task A1: the two new tables `statement_snapshots` and `statement_finals` (insert-only, with their defence-in-depth insert
 * triggers) and the partial index `journal_entries_posted_date`. August and September 2026 are closed through the real API; October is
 * left open, so nothing depends on the day the test runs.
 */
const SHA = 'a'.repeat(64);
const PASS = JSON.stringify({ sections: [], checks: [{ label: 'Assets must equal liabilities plus equity', pass: true }] });
const FAIL = JSON.stringify({ sections: [], checks: [{ label: 'Assets must equal liabilities plus equity', pass: false }] });

let t: TestApp;
let prisma: PrismaClient;
let directorId = '';

/** Runs SQL in a transaction that is always rolled back; returns the database's error message, or null when it was accepted. */
async function sqlError(sql: string): Promise<string | null> {
  try {
    await inRolledBackTransaction(prisma, async (tx) => {
      await tx.$executeRawUnsafe(sql);
    });
    return null;
  } catch (error) {
    return String((error as Error).message);
  }
}

interface SnapshotRow {
  month: string;
  version: number;
  type: string;
  from: string;
  to: string;
  fy: number;
  rate: string | null;
  rateDate: string | null;
  sha: string;
  source: string;
  content: string;
}
/** An INSERT of one snapshot row; every column can be overridden. The default is a valid balance sheet of August 2026. */
function snapshot(over: Partial<SnapshotRow> = {}): string {
  const r: SnapshotRow = { month: '2026-08', version: 1, type: 'balance-sheet', from: '2026-08-01', to: '2026-08-31', fy: 7, rate: null, rateDate: null, sha: SHA, source: 'close', content: PASS, ...over };
  const text = (v: string | null) => (v === null ? 'NULL' : `'${v}'`);
  return `INSERT INTO statement_snapshots (month, version, statement_type, from_date, to_date, finance_year_start_month, usd_rate, usd_rate_date, content, content_sha256, source)
    VALUES ('${r.month}', ${r.version}, '${r.type}', '${r.from}', '${r.to}', ${r.fy}, ${r.rate ?? 'NULL'}, ${text(r.rateDate)}, '${r.content}'::jsonb, '${r.sha}', '${r.source}')`;
}

interface FinalRow {
  type: string;
  from: string;
  to: string;
  fy: number;
  rate: string | null;
  rateDate: string | null;
  sha: string;
  content: string;
  markedBy: string;
}
/** An INSERT of one final statement; every column can be overridden. The default is a valid income statement of August to September 2026. */
function finalStatement(over: Partial<FinalRow> = {}): string {
  const r: FinalRow = { type: 'income', from: '2026-08-01', to: '2026-09-30', fy: 7, rate: null, rateDate: null, sha: SHA, content: PASS, markedBy: directorId, ...over };
  const text = (v: string | null) => (v === null ? 'NULL' : `'${v}'`);
  return `INSERT INTO statement_finals (statement_type, from_date, to_date, finance_year_start_month, usd_rate, usd_rate_date, content, content_sha256, marked_by)
    VALUES ('${r.type}', '${r.from}', '${r.to}', ${r.fy}, ${r.rate ?? 'NULL'}, ${text(r.rateDate)}, '${r.content}'::jsonb, '${r.sha}', '${r.markedBy}')`;
}

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  directorId = (await prisma.employee.findUniqueOrThrow({ where: { empId: 'ACV-0003' } })).id;
  await postEntry(t, { date: '2026-08-05', memo: 'August rent', lines: pair('4000.00', CODES.officeExpense, CODES.bankPkr) });
  await postEntry(t, { date: '2026-09-07', memo: 'September rent', lines: pair('4100.00', CODES.officeExpense, CODES.bankPkr) });
  await closeMonth(t, '2026-08');
  await closeMonth(t, '2026-09');
}, 180000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ---------------------------------------------------------------------------------------------------------- the partial index

describe('the partial index journal_entries_posted_date', () => {
  it('exists, on entry_date, for posted entries only', async () => {
    const rows = await prisma.$queryRaw<Array<{ indexdef: string }>>`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'journal_entries' AND indexname = 'journal_entries_posted_date'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.indexdef).toMatch(/\(entry_date\)/);
    expect(rows[0]!.indexdef).toMatch(/WHERE \(\(?status = 'posted'/);
  });

  it('is the only index of its kind (no second copy under another name, RECONCILIATION B5)', async () => {
    const rows = await prisma.$queryRaw<Array<{ indexname: string }>>`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'journal_entries' AND indexdef LIKE '%(entry_date)%' AND indexdef LIKE '%WHERE%'`;
    expect(rows.map((r) => r.indexname)).toEqual(['journal_entries_posted_date']);
  });

  it('the planner can use it for "posted entries in a date range" (sequential scans switched off for the check)', async () => {
    const plan = await inRolledBackTransaction(prisma, async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      const rows = await tx.$queryRawUnsafe<Array<Record<string, string>>>(`EXPLAIN SELECT id FROM journal_entries WHERE status = 'posted' AND entry_date BETWEEN '2026-08-01' AND '2026-08-31'`);
      return rows.map((r) => Object.values(r)[0]).join('\n');
    });
    expect(plan).toContain('journal_entries_posted_date');
  });
});

// ---------------------------------------------------------------------------------------------------------- the tables

describe('the two tables and their indexes', () => {
  it('statement_snapshots has the columns of design 3.3', async () => {
    const rows = await prisma.$queryRaw<Array<{ column_name: string; data_type: string; is_nullable: string }>>`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'statement_snapshots' ORDER BY ordinal_position`;
    expect(rows.map((r) => `${r.column_name}:${r.data_type}:${r.is_nullable}`)).toEqual([
      'id:uuid:NO',
      'month:text:NO',
      'version:integer:NO',
      'statement_type:text:NO',
      'from_date:date:NO',
      'to_date:date:NO',
      'finance_year_start_month:integer:NO',
      'usd_rate:numeric:YES',
      'usd_rate_date:date:YES',
      'content:jsonb:NO',
      'content_sha256:text:NO',
      'source:text:NO',
      'created_by:uuid:YES',
      'created_at:timestamp with time zone:NO',
    ]);
  });

  it('statement_finals has the columns of design 3.3', async () => {
    const rows = await prisma.$queryRaw<Array<{ column_name: string; data_type: string; is_nullable: string }>>`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'statement_finals' ORDER BY ordinal_position`;
    expect(rows.map((r) => `${r.column_name}:${r.data_type}:${r.is_nullable}`)).toEqual([
      'id:uuid:NO',
      'statement_type:text:NO',
      'from_date:date:NO',
      'to_date:date:NO',
      'finance_year_start_month:integer:NO',
      'usd_rate:numeric:YES',
      'usd_rate_date:date:YES',
      'content:jsonb:NO',
      'content_sha256:text:NO',
      'marked_by:uuid:NO',
      'marked_at:timestamp with time zone:NO',
    ]);
  });

  it('has the unique index (month, version, statement_type) and the two read indexes of the design', async () => {
    const rows = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('statement_snapshots', 'statement_finals') ORDER BY indexname`;
    const byName = new Map(rows.map((r) => [r.indexname, r.indexdef]));
    expect(byName.get('statement_snapshots_month_version_statement_type_key')).toMatch(/UNIQUE INDEX .*\(month, version, statement_type\)/);
    expect(byName.get('statement_snapshots_month_statement_type_version_idx')).toMatch(/\(month, statement_type, version DESC\)/);
    expect(byName.get('statement_finals_statement_type_from_date_to_date_marked_at_idx')).toMatch(/\(statement_type, from_date, to_date, marked_at DESC\)/);
    expect(byName.has('statement_finals_pkey') && byName.has('statement_snapshots_pkey')).toBe(true);
  });

  it('a snapshot refers to a real month (foreign key to finance_periods)', async () => {
    const rows = await prisma.$queryRaw<Array<{ conname: string }>>`SELECT conname FROM pg_constraint WHERE conrelid = 'statement_snapshots'::regclass AND contype = 'f'`;
    expect(rows.map((r) => r.conname)).toEqual(['statement_snapshots_month_fkey']);
  });
});

// ---------------------------------------------------------------------------------------------------------- snapshots

describe('statement_snapshots: insert-only, and only for a closed month', () => {
  it('stores a snapshot of a closed month through the Prisma model, and reads it back', async () => {
    const created = await prisma.statementSnapshot.create({
      data: {
        month: '2026-08',
        version: 1,
        statementType: 'income',
        fromDate: new Date('2026-08-01'),
        toDate: new Date('2026-08-31'),
        financeYearStartMonth: 7,
        usdRate: '281.000000',
        usdRateDate: new Date('2026-08-31'),
        content: { sections: [], checks: [{ label: 'Profit must equal the current-year profit in equity', pass: true }] },
        contentSha256: SHA,
        source: 'close',
        createdBy: directorId,
      },
    });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.createdAt).toBeInstanceOf(Date);
    const read = await prisma.statementSnapshot.findUniqueOrThrow({ where: { month_version_statementType: { month: '2026-08', version: 1, statementType: 'income' } } });
    expect(read.usdRate?.toString()).toBe('281');
    expect(read.content).toEqual({ sections: [], checks: [{ label: 'Profit must equal the current-year profit in equity', pass: true }] });
  });

  it('refuses UPDATE, DELETE and TRUNCATE on a stored snapshot (insert-only)', async () => {
    expect(await prisma.statementSnapshot.count()).toBe(1);
    for (const change of [`UPDATE statement_snapshots SET source = 'backfill'`, `UPDATE statement_snapshots SET content_sha256 = '${'b'.repeat(64)}'`, `DELETE FROM statement_snapshots`, `TRUNCATE statement_snapshots`]) {
      expect(await sqlError(change), change).toMatch(/insert-only/);
    }
    expect(await prisma.statementSnapshot.count()).toBe(1);
  });

  it('refuses UPDATE and DELETE through the Prisma model too, and a row added in the same transaction cannot be changed either', async () => {
    const where = { month_version_statementType: { month: '2026-08', version: 1, statementType: 'income' } };
    await expect(prisma.statementSnapshot.update({ where, data: { source: 'backfill' } })).rejects.toThrow(/insert-only/);
    await expect(prisma.statementSnapshot.delete({ where })).rejects.toThrow(/insert-only/);
    await expect(prisma.statementSnapshot.deleteMany()).rejects.toThrow(/insert-only/);
    for (const change of [`UPDATE statement_snapshots SET version = 9`, `DELETE FROM statement_snapshots`, `TRUNCATE statement_snapshots`]) {
      expect(await sqlError(`${snapshot({ type: 'cash-flow' })}; ${change}`), change).toMatch(/insert-only/);
    }
    expect(await sqlError(snapshot({ type: 'cash-flow' }))).toBeNull(); // adding rows is fine
  });

  it('refuses a snapshot for a month that is not closed (period_not_closed): no period row, open, or only closing', async () => {
    expect(await sqlError(snapshot({ month: '2026-10', from: '2026-10-01', to: '2026-10-31' }))).toMatch(/\(period_not_closed\)/); // no period row at all
    for (const status of ['open', 'closing']) {
      const message = await sqlError(`INSERT INTO finance_periods (month, status) VALUES ('2026-10', '${status}'); ${snapshot({ month: '2026-10', from: '2026-10-01', to: '2026-10-31' })}`);
      expect(message, status).toMatch(/\(period_not_closed\)/);
      expect(message, status).toContain('2026-10');
    }
    expect(await sqlError(`INSERT INTO finance_periods (month, status) VALUES ('2026-10', 'closed'); ${snapshot({ month: '2026-10', from: '2026-10-01', to: '2026-10-31' })}`)).toBeNull();
  });

  it('the refusal reaches the API layer as 409 period_not_closed (the error the Prisma model raises is mapped by db-rules)', async () => {
    const error = await prisma.statementSnapshot
      .create({ data: { month: '2026-10', version: 1, statementType: 'income', fromDate: new Date('2026-10-01'), toDate: new Date('2026-10-31'), financeYearStartMonth: 7, content: { sections: [], checks: [] }, contentSha256: SHA, source: 'close' } })
      .catch((e: unknown) => e);
    const mapped = dbRuleError(error);
    expect(mapped).toBeInstanceOf(ConflictException);
    expect((mapped!.getResponse() as { code: string }).code).toBe('period_not_closed');
    expect(await prisma.statementSnapshot.count({ where: { month: '2026-10' } })).toBe(0);
  });

  it('a failing check does not stop a snapshot (it is the record of what the books said)', async () => {
    expect(await sqlError(snapshot({ type: 'equity', content: FAIL }))).toBeNull();
  });

  it('a second close of the same month is version 2; the same (month, version, type) twice is refused', async () => {
    expect(await sqlError(`${snapshot({ type: 'cash-flow' })}; ${snapshot({ type: 'cash-flow', version: 2 })}`)).toBeNull();
    expect(await sqlError(`${snapshot({ type: 'cash-flow' })}; ${snapshot({ type: 'cash-flow' })}`)).toMatch(/statement_snapshots_month_version_statement_type_key|duplicate key/);
    expect(await sqlError(snapshot({ type: 'income' }))).toMatch(/statement_snapshots_month_version_statement_type_key|duplicate key/); // the row stored above
    expect(await sqlError(`${snapshot({ type: 'comprehensive' })}; ${snapshot({ type: 'comprehensive', month: '2026-09', from: '2026-09-01', to: '2026-09-30' })}`)).toBeNull();
  });

  it('checks the values: type, version, whole month, finance year, rate pair, hash, source and the shape of the content', async () => {
    const refused: Array<[string, Partial<SnapshotRow>, RegExp]> = [
      ['a type that is not a statement', { type: 'trial-balance' }, /statement_snapshots_values/],
      ['version 0', { version: 0 }, /statement_snapshots_values/],
      ['a finance year start month of 13', { fy: 13 }, /statement_snapshots_values/],
      ['a rate of zero', { rate: '0', rateDate: '2026-08-31' }, /statement_snapshots_values/],
      ['a rate without its date', { rate: '281', rateDate: null }, /statement_snapshots_values/],
      ['a rate date without a rate', { rateDate: '2026-08-31' }, /statement_snapshots_values/],
      ['a short hash', { sha: 'abc' }, /statement_snapshots_values/],
      ['an upper-case hash', { sha: 'A'.repeat(64) }, /statement_snapshots_values/],
      ['a source that is neither close nor backfill', { source: 'manual' }, /statement_snapshots_values/],
      ['content that is not an object', { content: '[]' }, /statement_snapshots_values/],
      ['content without checks', { content: '{"sections": []}' }, /statement_snapshots_values/],
      ['content without sections', { content: '{"checks": []}' }, /statement_snapshots_values/],
      ['checks that are not a list', { content: '{"sections": [], "checks": {}}' }, /statement_snapshots_values/],
      ['a from date that is not the first of the month', { from: '2026-08-02' }, /statement_snapshots_whole_month/],
      ['a to date that is not the last day of the month', { to: '2026-08-30' }, /statement_snapshots_whole_month/],
      ['dates of another month', { from: '2026-09-01', to: '2026-09-30' }, /statement_snapshots_whole_month/],
    ];
    for (const [label, over, pattern] of refused) expect(await sqlError(snapshot(over)), label).toMatch(pattern);
    expect(await sqlError(snapshot({ rate: '281.5', rateDate: '2026-08-31', source: 'backfill' }))).toBeNull(); // the same row, valid
    expect(await sqlError(snapshot({ month: '2026-09', from: '2026-09-01', to: '2026-09-30' }))).toBeNull(); // a 30-day month
  });
});

// ---------------------------------------------------------------------------------------------------------- final statements

describe('statement_finals: insert-only, every month closed, every check passed', () => {
  it('stores a final statement for closed months through the Prisma model; the same range can be marked again (not unique)', async () => {
    const data = {
      statementType: 'income',
      fromDate: new Date('2026-08-01'),
      toDate: new Date('2026-09-30'),
      financeYearStartMonth: 7,
      content: { sections: [], checks: [{ label: 'Profit must equal the current-year profit in equity', pass: true }] },
      contentSha256: SHA,
      markedBy: directorId,
    };
    const first = await prisma.statementFinal.create({ data });
    const second = await prisma.statementFinal.create({ data });
    expect(first.id).not.toBe(second.id);
    expect(first.markedAt).toBeInstanceOf(Date);
    expect(await prisma.statementFinal.count()).toBe(2);
  });

  it('refuses UPDATE, DELETE and TRUNCATE (insert-only), in SQL and through the model', async () => {
    for (const change of [`UPDATE statement_finals SET statement_type = 'equity'`, `UPDATE statement_finals SET marked_by = marked_by`, `DELETE FROM statement_finals`, `TRUNCATE statement_finals`]) {
      expect(await sqlError(change), change).toMatch(/insert-only/);
      expect(await sqlError(`${finalStatement({ type: 'equity' })}; ${change}`), change).toMatch(/insert-only/);
    }
    const some = await prisma.statementFinal.findFirstOrThrow();
    await expect(prisma.statementFinal.update({ where: { id: some.id }, data: { statementType: 'equity' } })).rejects.toThrow(/insert-only/);
    await expect(prisma.statementFinal.delete({ where: { id: some.id } })).rejects.toThrow(/insert-only/);
    expect(await prisma.statementFinal.count()).toBe(2);
  });

  it('refuses a range with a month that is not closed (period_not_closed), and names the first such month', async () => {
    const october = await sqlError(finalStatement({ from: '2026-10-01', to: '2026-10-31' }));
    expect(october).toMatch(/\(period_not_closed\)/);
    expect(october).toContain('2026-10');
    const spanning = await sqlError(finalStatement({ from: '2026-08-01', to: '2026-10-31' }));
    expect(spanning).toMatch(/\(period_not_closed\)/);
    expect(spanning).toContain('2026-10');
    const starting = await sqlError(finalStatement({ from: '2026-07-15', to: '2026-09-30' }));
    expect(starting).toMatch(/\(period_not_closed\)/);
    expect(starting).toContain('2026-07');
    expect(await sqlError(`INSERT INTO finance_periods (month, status) VALUES ('2026-10', 'closing'); ${finalStatement({ from: '2026-08-01', to: '2026-10-31' })}`)).toMatch(/\(period_not_closed\)/);
    expect(await sqlError(`INSERT INTO finance_periods (month, status) VALUES ('2026-10', 'closed'); ${finalStatement({ from: '2026-08-01', to: '2026-10-31' })}`)).toBeNull();
  });

  it('a range that starts and ends inside closed months is accepted, including one single closed month and mid-month dates', async () => {
    expect(await sqlError(finalStatement({ from: '2026-08-01', to: '2026-08-31' }))).toBeNull();
    expect(await sqlError(finalStatement({ from: '2026-08-10', to: '2026-09-05' }))).toBeNull();
    expect(await sqlError(finalStatement({ from: '2026-09-30', to: '2026-09-30' }))).toBeNull();
  });

  it('refuses a statement with a failing check (checks_failed), and one whose checks are missing or malformed', async () => {
    const refused: Array<[string, string]> = [
      ['one check failed', FAIL],
      ['one of two checks failed', JSON.stringify({ sections: [], checks: [{ pass: true }, { pass: false }] })],
      ['a check with no pass flag', JSON.stringify({ sections: [], checks: [{ label: 'Assets must equal liabilities plus equity' }] })],
      ['a pass flag that is a text, not a true', JSON.stringify({ sections: [], checks: [{ pass: 'true' }] })],
      ['a null pass flag', JSON.stringify({ sections: [], checks: [{ pass: null }] })],
      ['no checks key at all', JSON.stringify({ sections: [] })],
      ['checks that are not a list', JSON.stringify({ sections: [], checks: { pass: true } })],
    ];
    for (const [label, content] of refused) expect(await sqlError(finalStatement({ content })), label).toMatch(/\(checks_failed\)/);
    expect(await sqlError(finalStatement({ content: JSON.stringify({ sections: [], checks: [{ pass: true }, { pass: true }] }) }))).toBeNull();
  });

  it('checks the open months first: an open month AND a failing check is reported as period_not_closed', async () => {
    expect(await sqlError(finalStatement({ from: '2026-10-01', to: '2026-10-31', content: FAIL }))).toMatch(/\(period_not_closed\)/);
  });

  it('the refusals reach the API layer as 409 period_not_closed and 409 checks_failed (mapped by db-rules)', async () => {
    const base = { statementType: 'income', financeYearStartMonth: 7, contentSha256: SHA, markedBy: directorId };
    const open = await prisma.statementFinal.create({ data: { ...base, fromDate: new Date('2026-10-01'), toDate: new Date('2026-10-31'), content: { sections: [], checks: [] } } }).catch((e: unknown) => e);
    expect((dbRuleError(open)!.getResponse() as { code: string }).code).toBe('period_not_closed');
    const failing = await prisma.statementFinal.create({ data: { ...base, fromDate: new Date('2026-08-01'), toDate: new Date('2026-08-31'), content: { sections: [], checks: [{ pass: false }] } } }).catch((e: unknown) => e);
    expect(dbRuleError(failing)).toBeInstanceOf(ConflictException);
    expect((dbRuleError(failing)!.getResponse() as { code: string }).code).toBe('checks_failed');
    expect(await prisma.statementFinal.count()).toBe(2);
  });

  it('checks the values: type, order of the dates, finance year, rate pair, hash and the shape of the content', async () => {
    const refused: Array<[string, Partial<FinalRow>]> = [
      ['a type that is not a statement', { type: 'ar-aging' }],
      ['a to date before the from date', { from: '2026-09-30', to: '2026-08-01' }],
      ['a finance year start month of 0', { fy: 0 }],
      ['a negative rate', { rate: '-1', rateDate: '2026-09-30' }],
      ['a rate without its date', { rate: '281', rateDate: null }],
      ['a short hash', { sha: 'abc' }],
      ['content without sections', { content: '{"checks": []}' }],
    ];
    for (const [label, over] of refused) expect(await sqlError(finalStatement(over)), label).toMatch(/statement_finals_values/);
    // Content that is not an object has no list of checks, so the trigger refuses it first, as a statement that cannot be proven to pass.
    expect(await sqlError(finalStatement({ content: '[]' }))).toMatch(/\(checks_failed\)/);
    expect(await sqlError(finalStatement({ rate: '281', rateDate: '2026-09-30' }))).toBeNull();
    expect(await sqlError(finalStatement().replace(`, '${directorId}')`, ', NULL)'))).toMatch(/null value in column "marked_by"|not-null/);
  });
});
