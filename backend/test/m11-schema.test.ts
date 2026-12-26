import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbRuleError, isUniqueViolation } from '../src/common/db-rules';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { API, CODES, DIRECTOR, FINANCE, approveEntry, makeInvoice, pair, postEntry } from './helpers/finance-fixtures';
import { createTestPrisma, inRolledBackTransaction } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 11, task B1: the migration `20261218110000_m11_spreadsheet`.
 *   1. `sheet_views` (saved spreadsheet views): the checks on the name and the definition, one name per owner, the indexes.
 *   2. `journal_entries.corrects_id` (the link from a corrected copy to the posted original it replaces): the shape check, the foreign
 *      key, one live copy per original.
 *   3. the trigger `journal_entries_correction_order`: a corrected copy cannot be posted before the reversal of its original is
 *      posted, by the API and by direct SQL; it does not act for any other entry or any other change, so the Module 9 state machine and
 *      the immutability of posted entries are as they were.
 *   4. the indexes, and that the migration is additive and does not create the Module 10 index a second time.
 * October 2026 is used for every entry and is never closed, so nothing depends on the day the test runs. The refusals of the database
 * are checked inside transactions that are always rolled back; the entries that the API creates stay (the file resets the database at
 * the end).
 */
const MIGRATIONS = resolve(__dirname, '../prisma/migrations');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_ONE = '00000000-0000-4000-8000-0000000000ff';

let t: TestApp;
let prisma: PrismaClient;
let financeId = '';
let directorId = '';

/** Runs SQL (one or more statements) in a transaction that is always rolled back; returns the database's error message, or null when it was accepted. */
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

const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

// ------------------------------------------------------------------------------------------------------------------- entry helpers

/** Posts a manual entry through the API (made by Finance, approved by the Director) and returns its id and number. */
async function posted(memo: string, amount = '1200.00', date = '2026-10-10'): Promise<{ id: string; number: string }> {
  const number = await postEntry(t, { date, memo, lines: pair(amount, CODES.officeExpense, CODES.bankPkr) });
  return { id: (await prisma.journalEntry.findUniqueOrThrow({ where: { number }, select: { id: true } })).id, number };
}

/** The corrected copy of `originalId`: a DRAFT made by Finance with the original's lines, linked by `corrects_id`. (The correction service of this module does not exist yet.) */
async function makeCopy(originalId: string, date = '2026-10-22'): Promise<{ id: string; number: string }> {
  const original = await prisma.journalEntry.findUniqueOrThrow({ where: { id: originalId }, include: { lines: { orderBy: { lineNo: 'asc' } } } });
  return prisma.journalEntry.create({
    data: {
      entryDate: new Date(date),
      description: `Corrected copy of ${original.number}`,
      source: 'manual',
      makerId: financeId,
      totalBase: original.totalBase,
      correctsId: originalId,
      lines: { create: original.lines.map((l) => ({ lineNo: l.lineNo, accountId: l.accountId, debit: l.debit, credit: l.credit, baseDebit: l.baseDebit, baseCredit: l.baseCredit })) },
    },
    select: { id: true, number: true },
  });
}

/** The reversing draft of a posted entry, made through the API as Finance. */
async function reversalDraft(originalId: string, date = '2026-10-20'): Promise<{ id: string; number: string }> {
  const r = await t.as(FINANCE).post(`${API}/journal-entries/${originalId}/reverse`).send({ reason: 'Booked to the wrong account', date }).expect(201);
  return { id: r.body.id as string, number: r.body.number as string };
}

const submit = async (id: string) => {
  await t.as(FINANCE).post(`${API}/journal-entries/${id}/submit`).expect(200);
};
const statusOf = async (id: string) => (await prisma.journalEntry.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
/** UPDATE that posts an entry waiting for approval, as the Director, by direct SQL. */
const postSql = (id: string) => `UPDATE journal_entries SET status = 'posted', approved_by = '${directorId}', posted_at = now() WHERE id = '${id}'`;
/** UPDATE by which the maker opens an entry again: back to draft with the approval marks cleared; `also` sets something extra. */
const openSql = (id: string, also = '') => `UPDATE journal_entries SET status = 'draft', approved_by = NULL, finalized_by = NULL, posted_at = NULL${also} WHERE id = '${id}'`;
/** INSERT of a draft manual entry (the other columns take their defaults); `corrects` makes it a corrected copy. */
const draftSql = (id: string, corrects: string | null, over: { source?: string; reversalOf?: string; date?: string } = {}) =>
  `INSERT INTO journal_entries (id, entry_date, description, maker_id, source, reversal_of_id, corrects_id) VALUES ('${id}', '${over.date ?? '2026-10-12'}', 'Probe', '${financeId}', '${over.source ?? 'manual'}', ${over.reversalOf ? `'${over.reversalOf}'` : 'NULL'}, ${corrects ? `'${corrects}'` : 'NULL'})`;

// ------------------------------------------------------------------------------------------------------------------- sheet_views helpers

interface ViewSql {
  owner?: string;
  name?: string;
  shared?: boolean;
  /** SQL for the definition column. */
  definition?: string;
}
const viewSql = (o: ViewSql = {}) =>
  `INSERT INTO sheet_views (owner_id, name, shared, definition) VALUES ('${o.owner ?? financeId}', ${quote(o.name ?? 'November costs')}, ${o.shared ?? false}, ${o.definition ?? `'{"version": 1}'::jsonb`})`;

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  financeId = (await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE } })).id;
  directorId = (await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } })).id;
}, 180000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ===================================================================================================================== sheet_views

describe('sheet_views: the table and its checks', () => {
  it('has the columns of design 3.1', async () => {
    const rows = await prisma.$queryRaw<Array<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>>`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'sheet_views' ORDER BY ordinal_position`;
    expect(rows.map((r) => `${r.column_name}:${r.data_type}:${r.is_nullable}`)).toEqual([
      'id:uuid:NO',
      'owner_id:uuid:NO',
      'name:text:NO',
      'shared:boolean:NO',
      'definition:jsonb:NO',
      'created_at:timestamp with time zone:NO',
      'created_by:uuid:YES',
      'updated_at:timestamp with time zone:NO',
      'updated_by:uuid:YES',
    ]);
    const byName = new Map(rows.map((r) => [r.column_name, r.column_default]));
    expect(byName.get('id')).toMatch(/gen_random_uuid/);
    expect(byName.get('shared')).toBe('false');
  });

  it('accepts a view with a name of 3 to 80 characters and an object as its definition', async () => {
    for (const name of ['abc', 'November costs', 'x'.repeat(80), 'é'.repeat(80) /* 80 characters, 160 bytes */, 'Revenue by client (this finance year)']) {
      expect(await sqlError(viewSql({ name })), name).toBeNull();
    }
    expect(await sqlError(viewSql({ definition: `'{}'::jsonb` }))).toBeNull();
    expect(await sqlError(viewSql({ definition: `'{"version": 1, "filters": {"status": "posted"}, "sort": [], "columns": {}, "totals": {}}'::jsonb` }))).toBeNull();
  });

  it('refuses a name shorter than 3 or longer than 80 characters (characters, not bytes), and an empty or blank one', async () => {
    for (const name of ['', ' ', 'a', 'ab', 'x'.repeat(81), 'é'.repeat(81), 'é'.repeat(200)]) {
      expect(await sqlError(viewSql({ name })), JSON.stringify(name)).toContain('sheet_views_name_length');
    }
  });

  it('refuses a name that is not trimmed (a leading or trailing blank would get round the unique index)', async () => {
    for (const name of [' abc', 'abc ', '  November costs', 'November costs  ', ' abc ']) {
      expect(await sqlError(viewSql({ name })), JSON.stringify(name)).toContain('sheet_views_name_length');
    }
  });

  it('refuses a definition that is not a JSON object (an array, text, a number, true, JSON null), and a missing one', async () => {
    for (const definition of ['[]', '[{"version": 1}]', '"text"', '42', 'true', 'null']) {
      expect(await sqlError(viewSql({ definition: `'${definition}'::jsonb` })), definition).toContain('sheet_views_definition_object');
    }
    expect(await sqlError(viewSql({ definition: 'NULL' }))).toMatch(/null value in column "definition"|not-null constraint/i);
  });

  it('allows a definition of exactly 16,384 bytes (as the database prints it) and refuses one byte more', async () => {
    const [{ base }] = await prisma.$queryRaw<Array<{ base: number }>>`SELECT octet_length(jsonb_build_object('k', repeat('a', 10))::text) - 10 AS base`;
    const fill = (n: number) => `jsonb_build_object('k', repeat('a', ${n}))`;
    const limit = 16384;
    const atLimit = await prisma.$queryRawUnsafe<Array<{ bytes: number }>>(`SELECT octet_length(${fill(limit - Number(base))}::text) AS bytes`);
    expect(Number(atLimit[0]!.bytes)).toBe(limit);
    expect(await sqlError(viewSql({ definition: fill(limit - Number(base)) }))).toBeNull();
    expect(await sqlError(viewSql({ definition: fill(limit - Number(base) + 1) }))).toContain('sheet_views_definition_size');
    expect(await sqlError(viewSql({ definition: fill(100000) }))).toContain('sheet_views_definition_size');
  });

  it('measures the size in bytes, not characters (8,200 two-byte letters are 16,400 bytes)', async () => {
    const [{ base }] = await prisma.$queryRaw<Array<{ base: number }>>`SELECT octet_length(jsonb_build_object('k', repeat('é', 10))::text) - 20 AS base`;
    // 8,100 two-byte letters stay under the limit, 8,200 go over it, though both are far below 16,384 characters.
    expect(Number(base)).toBeLessThan(100);
    expect(await sqlError(viewSql({ definition: `jsonb_build_object('k', repeat('é', 8100))` }))).toBeNull();
    expect(await sqlError(viewSql({ definition: `jsonb_build_object('k', repeat('é', 8200))` }))).toContain('sheet_views_definition_size');
  });

  it('refers to a real employee (foreign key), and shared starts false', async () => {
    expect(await sqlError(viewSql({ owner: NO_ONE }))).toContain('sheet_views_owner_id_fkey');
    const row = await inRolledBackTransaction(prisma, async (tx) => {
      const rows = await tx.$queryRawUnsafe<Array<{ id: string; shared: boolean; created_at: Date; updated_at: Date; created_by: string | null }>>(
        `INSERT INTO sheet_views (owner_id, name, definition) VALUES ('${financeId}', 'Defaults', '{}'::jsonb) RETURNING id, shared, created_at, updated_at, created_by`,
      );
      return rows[0]!;
    });
    expect(row.id).toMatch(UUID);
    expect(row.shared).toBe(false);
    expect(row.created_at).toBeInstanceOf(Date);
    expect(row.updated_at).toBeInstanceOf(Date);
    expect(row.created_by).toBeNull();
  });
});

describe('sheet_views: one name per owner, ignoring capitals', () => {
  const names = (...n: string[]) => n.map((name) => viewSql({ name })).join('; ');

  it('refuses a second view of the same owner with the same name, in any capitals', async () => {
    expect(await sqlError(names('November costs', 'November costs'))).toContain('sheet_views_owner_id_lower_name_key');
    expect(await sqlError(names('November costs', 'november COSTS'))).toContain('sheet_views_owner_id_lower_name_key');
    expect(await sqlError(names('Revenue by client', 'REVENUE BY CLIENT'))).toContain('sheet_views_owner_id_lower_name_key');
  });

  it('allows different names for one owner, and the same name for two owners', async () => {
    expect(await sqlError(names('November costs', 'December costs'))).toBeNull();
    expect(await sqlError(`${viewSql({ name: 'Shared name' })}; ${viewSql({ owner: directorId, name: 'Shared name' })}`)).toBeNull();
    expect(await sqlError(`${viewSql({ name: 'Shared name' })}; ${viewSql({ owner: directorId, name: 'SHARED NAME', shared: true })}`)).toBeNull();
  });

  it('refuses a rename into a name the owner already uses, and allows the name again once the other view is deleted', async () => {
    expect(await sqlError(`${names('First view', 'Second view')}; UPDATE sheet_views SET name = 'FIRST VIEW' WHERE name = 'Second view'`)).toContain('sheet_views_owner_id_lower_name_key');
    expect(await sqlError(`${names('First view')}; DELETE FROM sheet_views WHERE name = 'First view'; ${names('first view')}`)).toBeNull();
    // a rename that only changes capitals of the view's OWN name is not a clash
    expect(await sqlError(`${names('First view')}; UPDATE sheet_views SET name = 'FIRST VIEW' WHERE name = 'First view'`)).toBeNull();
  });

  it('the unique index is on (owner_id, lower(name)), and the Prisma model reports the clash as a unique violation', async () => {
    const [index] = await prisma.$queryRaw<Array<{ indexdef: string }>>`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'sheet_views_owner_id_lower_name_key'`;
    expect(index!.indexdef).toMatch(/CREATE UNIQUE INDEX .*\(owner_id, lower\(name\)\)/);
    let error: unknown = null;
    try {
      await inRolledBackTransaction(prisma, async (tx) => {
        await tx.sheetView.create({ data: { ownerId: financeId, name: 'Prisma view', definition: { version: 1 } } });
        await tx.sheetView.create({ data: { ownerId: financeId, name: 'prisma VIEW', definition: { version: 1 } } });
      });
    } catch (e) {
      error = e;
    }
    expect(error).not.toBeNull();
    expect(isUniqueViolation(error)).toBe(true);
  });
});

describe('sheet_views: indexes', () => {
  it('has the primary key, the unique name index, the shared-only index and the owner index', async () => {
    const rows = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'sheet_views' ORDER BY indexname`;
    const byName = new Map(rows.map((r) => [r.indexname, r.indexdef]));
    expect([...byName.keys()].sort()).toEqual(['sheet_views_owner_id_idx', 'sheet_views_owner_id_lower_name_key', 'sheet_views_pkey', 'sheet_views_shared_idx']);
    expect(byName.get('sheet_views_shared_idx')).toMatch(/\(shared\) WHERE shared$/);
    expect(byName.get('sheet_views_owner_id_idx')).toMatch(/\(owner_id\)$/);
  });

  it('the planner can use them (sequential scans switched off for the check)', async () => {
    const plan = (sql: string) =>
      inRolledBackTransaction(prisma, async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
        const rows = await tx.$queryRawUnsafe<Array<Record<string, string>>>(`EXPLAIN ${sql}`);
        return rows.map((r) => Object.values(r)[0]).join('\n');
      });
    expect(await plan('SELECT id FROM sheet_views WHERE shared')).toContain('sheet_views_shared_idx');
    expect(await plan(`SELECT id FROM sheet_views WHERE owner_id = '${financeId}'`)).toMatch(/sheet_views_owner_id/);
  });
});

// ===================================================================================================================== corrects_id

describe('journal_entries.corrects_id: the column and its shape check', () => {
  let original = { id: '', number: '' };

  beforeAll(async () => {
    original = await posted('Original for the shape checks');
  }, 60000);

  it('the column is a nullable uuid, empty on every ordinary entry', async () => {
    const rows = await prisma.$queryRaw<Array<{ data_type: string; is_nullable: string }>>`SELECT data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'journal_entries' AND column_name = 'corrects_id'`;
    expect(rows).toEqual([{ data_type: 'uuid', is_nullable: 'YES' }]);
    expect(await prisma.journalEntry.count({ where: { correctsId: { not: null } } })).toBe(0);
    expect(await prisma.journalEntry.count()).toBeGreaterThan(0);
  });

  it('accepts a manual draft that corrects a posted entry, and leaves every other ordinary entry alone', async () => {
    expect(await sqlError(draftSql('00000000-0000-4000-8000-0000000000a1', original.id))).toBeNull();
    expect(await sqlError(draftSql('00000000-0000-4000-8000-0000000000a2', null))).toBeNull();
    // the other sources are still fine when they do not use corrects_id
    expect(await sqlError(draftSql('00000000-0000-4000-8000-0000000000a3', null, { source: 'invoice' }))).toBeNull();
  });

  it('refuses a corrected copy whose source is not manual (every other source)', async () => {
    for (const source of ['invoice', 'bill', 'payment', 'transfer', 'payroll', 'payroll_payment', 'advance', 'revaluation', 'opening']) {
      expect(await sqlError(draftSql('00000000-0000-4000-8000-0000000000b1', original.id, { source })), source).toContain('journal_entries_correction_shape');
    }
    // a reversal (which must carry reversal_of_id) cannot be a corrected copy either
    expect(await sqlError(draftSql('00000000-0000-4000-8000-0000000000b2', original.id, { source: 'reversal', reversalOf: original.id }))).toContain('journal_entries_correction_shape');
  });

  it('refuses an entry that corrects itself (on insert and on update)', async () => {
    const id = '00000000-0000-4000-8000-0000000000c1';
    expect(await sqlError(draftSql(id, id))).toContain('journal_entries_correction_shape');
    expect(await sqlError(`${draftSql(id, null)}; UPDATE journal_entries SET corrects_id = id WHERE id = '${id}'`)).toContain('journal_entries_correction_shape');
  });

  it('refuses a link to an entry that does not exist (foreign key)', async () => {
    expect(await sqlError(draftSql('00000000-0000-4000-8000-0000000000d1', NO_ONE))).toContain('journal_entries_corrects_id_fkey');
  });

  it('the check is on the table as the design says, and the foreign key is a plain self reference', async () => {
    const rows = await prisma.$queryRaw<Array<{ conname: string; def: string }>>`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'journal_entries'::regclass AND conname IN ('journal_entries_correction_shape', 'journal_entries_corrects_id_fkey') ORDER BY conname`;
    expect(rows.map((r) => r.conname)).toEqual(['journal_entries_correction_shape', 'journal_entries_corrects_id_fkey']);
    expect(rows[0]!.def).toMatch(/corrects_id IS NULL/);
    expect(rows[0]!.def).toMatch(/source = 'manual'/);
    expect(rows[0]!.def).toMatch(/corrects_id <> id/);
    expect(rows[1]!.def).toMatch(/FOREIGN KEY \(corrects_id\) REFERENCES journal_entries\(id\)/);
  });
});

describe('journal_entries.corrects_id: one live corrected copy per original', () => {
  let original = { id: '', number: '' };
  let other = { id: '', number: '' };
  let first = { id: '', number: '' };

  beforeAll(async () => {
    original = await posted('Original with one copy');
    other = await posted('Another original');
    first = await makeCopy(original.id);
  }, 60000);

  it('refuses a second copy of the same original while the first is not rejected (by SQL and by the Prisma model)', async () => {
    expect(await sqlError(draftSql('00000000-0000-4000-8000-0000000000e1', original.id))).toContain('journal_entries_one_live_correction');
    let error: unknown = null;
    try {
      await makeCopy(original.id);
    } catch (e) {
      error = e;
    }
    expect(error).not.toBeNull();
    expect(isUniqueViolation(error)).toBe(true);
    expect(await prisma.journalEntry.count({ where: { correctsId: original.id } })).toBe(1);
  });

  it('refuses it while the first copy is waiting for approval too', async () => {
    await submit(first.id);
    expect(await statusOf(first.id)).toBe('pending_approval');
    expect(await sqlError(draftSql('00000000-0000-4000-8000-0000000000e2', original.id))).toContain('journal_entries_one_live_correction');
  });

  it('allows copies of different originals side by side', async () => {
    expect(await sqlError(draftSql('00000000-0000-4000-8000-0000000000e3', other.id))).toBeNull();
    const second = await makeCopy(other.id);
    expect(second.id).not.toBe(first.id);
  });

  it('allows a new copy once the first one is rejected, and then refuses a third while the new one lives', async () => {
    await t.as(DIRECTOR).post(`${API}/journal-entries/${first.id}/reject`).send({ reason: 'The corrected amount is wrong' }).expect(200);
    expect(await statusOf(first.id)).toBe('rejected');
    expect(await sqlError(draftSql('00000000-0000-4000-8000-0000000000e4', original.id))).toBeNull();
    const replacement = await makeCopy(original.id);
    expect(replacement.id).not.toBe(first.id);
    expect(await prisma.journalEntry.count({ where: { correctsId: original.id } })).toBe(2);
    expect(await sqlError(draftSql('00000000-0000-4000-8000-0000000000e5', original.id))).toContain('journal_entries_one_live_correction');
  });

  it('the unique index is partial: on corrects_id, only where it is set and the entry is not rejected', async () => {
    const [index] = await prisma.$queryRaw<Array<{ indexdef: string }>>`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'journal_entries_one_live_correction'`;
    expect(index!.indexdef).toMatch(/CREATE UNIQUE INDEX .*\(corrects_id\)/);
    expect(index!.indexdef).toMatch(/corrects_id IS NOT NULL/);
    expect(index!.indexdef).toMatch(/status <> 'rejected'/);
  });

  it('the Prisma relations read both ways: the copy points at the original, the original lists its copies', async () => {
    const copies = await prisma.journalEntry.findUniqueOrThrow({ where: { id: original.id }, include: { correctedBy: { orderBy: { createdAt: 'asc' } }, corrects: true } });
    expect(copies.corrects).toBeNull();
    expect(copies.correctedBy.map((c) => c.status)).toEqual(['rejected', 'draft']);
    const copy = await prisma.journalEntry.findUniqueOrThrow({ where: { id: copies.correctedBy[1]!.id }, include: { corrects: true } });
    expect(copy.correctsId).toBe(original.id);
    expect(copy.corrects?.number).toBe(original.number);
    const live = await prisma.journalEntry.findMany({ where: { correctsId: original.id, status: { not: 'rejected' } } });
    expect(live).toHaveLength(1);
  });
});

// ===================================================================================================================== the order trigger

describe('trigger journal_entries_correction_order: reversal first, then the corrected copy', () => {
  it('is a BEFORE UPDATE row trigger that only looks at a corrected copy moving to posted', async () => {
    const rows = await prisma.$queryRaw<Array<{ def: string; enabled: string }>>`SELECT pg_get_triggerdef(oid) AS def, tgenabled::text AS enabled FROM pg_trigger WHERE tgrelid = 'journal_entries'::regclass AND tgname = 'journal_entries_correction_order'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.enabled).toBe('O');
    const def = rows[0]!.def;
    expect(def).toMatch(/BEFORE UPDATE ON public\.journal_entries FOR EACH ROW/);
    expect(def).toMatch(/new\.corrects_id IS NOT NULL/);
    expect(def).toMatch(/new\.status = 'posted'/);
    expect(def).toMatch(/old\.status IS DISTINCT FROM 'posted'/);
    expect(def).toMatch(/EXECUTE FUNCTION check_correction_order\(\)/);
    expect(def).not.toMatch(/INSERT|DELETE/);
  });

  describe('a posted original, its reversal and its corrected copy, both waiting for approval', () => {
    let original = { id: '', number: '' };
    let reversal = { id: '', number: '' };
    let copy = { id: '', number: '' };

    beforeAll(async () => {
      original = await posted('Original to be corrected', '3400.00');
      reversal = await reversalDraft(original.id);
      copy = await makeCopy(original.id);
      await submit(reversal.id);
      await submit(copy.id);
    }, 60000);

    it('approving the copy first is refused with 409 correction_needs_reversal, and nothing changes', async () => {
      const r = await t.as(DIRECTOR).post(`${API}/journal-entries/${copy.id}/approve`).send({});
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('correction_needs_reversal');
      expect(await statusOf(copy.id)).toBe('pending_approval');
      expect(await statusOf(reversal.id)).toBe('pending_approval');
      const events = await prisma.journalEntryEvent.findMany({ where: { entryId: copy.id }, select: { action: true } });
      expect(events.map((e) => e.action)).not.toContain('posted');
      expect(await prisma.auditLog.count({ where: { action: 'finance.entry.approved', targetId: copy.number } })).toBe(0);
    });

    it('posting the copy by direct SQL is refused with the marker, and the refusal maps to the same API error', async () => {
      const message = await sqlError(postSql(copy.id));
      expect(message).toContain('(correction_needs_reversal)');
      expect(message).toContain(copy.number);
      const mapped = dbRuleError(new Error(message!));
      expect(mapped?.getStatus()).toBe(409);
      expect((mapped?.getResponse() as { code: string }).code).toBe('correction_needs_reversal');
      expect(await statusOf(copy.id)).toBe('pending_approval');
    });

    it('a reversal that is still waiting does not count', async () => {
      expect(await statusOf(reversal.id)).toBe('pending_approval');
      expect(await sqlError(postSql(copy.id))).toContain('(correction_needs_reversal)');
    });

    it('the copy of an entry that has no reversal at all is refused, even while another entry has a posted reversal', async () => {
      const lonely = await posted('Original without a reversal', '800.00');
      const lonelyCopy = await makeCopy(lonely.id);
      await submit(lonelyCopy.id);
      // a posted reversal of ANOTHER entry exists in this transaction
      const message = await sqlError(`${postSql(reversal.id)}; ${postSql(lonelyCopy.id)}`);
      expect(message).toContain('(correction_needs_reversal)');
      expect(message).toContain(lonelyCopy.number);
      const r = await t.as(DIRECTOR).post(`${API}/journal-entries/${lonelyCopy.id}/approve`).send({});
      expect([r.status, r.body.code]).toEqual([409, 'correction_needs_reversal']);
    });

    it('a reversal that was rejected does not count, a new reversal that is posted does', async () => {
      const subject = await posted('Original with a rejected reversal', '650.00');
      const rejected = await reversalDraft(subject.id);
      await submit(rejected.id);
      await t.as(DIRECTOR).post(`${API}/journal-entries/${rejected.id}/reject`).send({ reason: 'Wrong reversal date' }).expect(200);
      const subjectCopy = await makeCopy(subject.id);
      await submit(subjectCopy.id);
      expect(await sqlError(postSql(subjectCopy.id))).toContain('(correction_needs_reversal)');
      expect((await t.as(DIRECTOR).post(`${API}/journal-entries/${subjectCopy.id}/approve`).send({})).body.code).toBe('correction_needs_reversal');
      const second = await reversalDraft(subject.id, '2026-10-21');
      await submit(second.id);
      await approveEntry(t, second.id);
      expect(await sqlError(postSql(subjectCopy.id))).toBeNull();
      await approveEntry(t, subjectCopy.id);
      expect(await statusOf(subjectCopy.id)).toBe('posted');
    });

    it('by direct SQL in ONE transaction: the copy first fails, the reversal and then the copy pass', async () => {
      const subject = await posted('Original for the one-transaction check', '410.00');
      const rev = await reversalDraft(subject.id);
      const cp = await makeCopy(subject.id);
      await submit(rev.id);
      await submit(cp.id);
      expect(await sqlError(`${postSql(cp.id)}; ${postSql(rev.id)}`)).toContain('(correction_needs_reversal)');
      expect(await sqlError(`${postSql(rev.id)}; ${postSql(cp.id)}`)).toBeNull();
      expect(await statusOf(rev.id)).toBe('pending_approval'); // both attempts were rolled back
      expect(await statusOf(cp.id)).toBe('pending_approval');
    });

    it('once the reversal is posted, the copy can be posted: by direct SQL and through the API', async () => {
      await approveEntry(t, reversal.id);
      expect(await statusOf(reversal.id)).toBe('posted');
      expect(await sqlError(postSql(copy.id))).toBeNull(); // probe, rolled back
      expect(await statusOf(copy.id)).toBe('pending_approval');
      await approveEntry(t, copy.id);
      expect(await statusOf(copy.id)).toBe('posted');
      expect(await statusOf(original.id)).toBe('posted');
      const view = await t.as(FINANCE).get(`${API}/journal-entries/${original.id}`).expect(200);
      expect(view.body.status).toBe('reversed');
      expect(view.body.reversedByNumber).toBe(reversal.number);
    });

    it('a posted copy stays frozen: the Module 9 rule answers, not the new one', async () => {
      const message = await sqlError(`UPDATE journal_entries SET description = 'Edited' WHERE id = '${copy.id}'`);
      expect(message).toContain('can never be edited');
      expect(message).not.toContain('correction_needs_reversal');
      expect((dbRuleError(new Error(message!))?.getResponse() as { code: string }).code).toBe('entry_immutable');
      expect(await sqlError(`UPDATE journal_entries SET status = 'draft' WHERE id = '${copy.id}'`)).toContain('invalid_transition'); // the approval stays on it
      expect(await sqlError(`UPDATE journal_entries SET corrects_id = NULL WHERE id = '${copy.id}'`)).toContain('can never be edited');
      expect(await sqlError(openSql(original.id))).toContain('already_reversed'); // a reversed entry stays as it is
    });

    it('the copy keeps its link after posting, and the lines of both postings add up (the original is cancelled once, the copy counts once)', async () => {
      const lines = await prisma.journalLine.findMany({ where: { entry: { id: { in: [original.id, reversal.id, copy.id] }, status: 'posted' } }, include: { account: { select: { code: true } }, entry: { select: { number: true } } } });
      const net = (code: string) => lines.filter((l) => l.account.code === code).reduce((sum, l) => sum + Number(l.baseDebit) - Number(l.baseCredit), 0);
      expect(net(CODES.officeExpense)).toBeCloseTo(3400, 2); // original 3400 - reversal 3400 + copy 3400
      expect(net(CODES.bankPkr)).toBeCloseTo(-3400, 2);
      const posted3 = await prisma.journalEntry.findUniqueOrThrow({ where: { id: copy.id }, select: { correctsId: true, status: true } });
      expect(posted3).toEqual({ correctsId: original.id, status: 'posted' });
    });
  });
});

describe('the new trigger acts only on a corrected copy that moves to posted', () => {
  let subject = { id: '', number: '' };

  beforeAll(async () => {
    subject = await posted('Original for the tripwire checks', '505.00');
  }, 60000);

  /** A trigger function that always fails, so any run of the check shows up as the word "tripwire". */
  const TRIPWIRE = `CREATE OR REPLACE FUNCTION check_correction_order() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'tripwire: the correction check ran'; END $$`;
  const pending = (id: string) => `UPDATE journal_entries SET status = 'pending_approval', submitted_at = now(), required_level = 2 WHERE id = '${id}'`;
  const rejected = (id: string) => `UPDATE journal_entries SET status = 'rejected', rejected_by = '${directorId}', rejected_reason = 'Probe' WHERE id = '${id}'`;

  it('is never run for an ordinary entry: draft, submitted, posted', async () => {
    const id = '00000000-0000-4000-8000-0000000000f1';
    const sql = [TRIPWIRE, draftSql(id, null), `UPDATE journal_entries SET description = 'Changed' WHERE id = '${id}'`, pending(id), postSql(id)].join('; ');
    expect(await sqlError(sql)).toBeNull();
  });

  it('is never run for an ordinary entry that is rejected, or for the posted original of a correction', async () => {
    const id = '00000000-0000-4000-8000-0000000000f2';
    expect(await sqlError([TRIPWIRE, draftSql(id, null), pending(id), rejected(id)].join('; '))).toBeNull();
    // the original is posted and has copies pointing at it: changing nothing about it still reaches the Module 9 rule, not this one
    expect(await sqlError(`${TRIPWIRE}; ${draftSql('00000000-0000-4000-8000-0000000000f3', subject.id)}; UPDATE journal_entries SET description = 'Edited' WHERE id = '${subject.id}'`)).toContain('can never be edited');
  });

  it('is never run for a corrected copy while it is a draft, submitted, or rejected', async () => {
    const id = '00000000-0000-4000-8000-0000000000f4';
    expect(await sqlError([TRIPWIRE, draftSql(id, subject.id), `UPDATE journal_entries SET description = 'Changed' WHERE id = '${id}'`, pending(id)].join('; '))).toBeNull();
    expect(await sqlError([TRIPWIRE, draftSql(id, subject.id), pending(id), rejected(id)].join('; '))).toBeNull();
  });

  it('runs for a corrected copy moving to posted, and for nothing else (the control of the two tests above)', async () => {
    const id = '00000000-0000-4000-8000-0000000000f5';
    expect(await sqlError([TRIPWIRE, draftSql(id, subject.id), pending(id), postSql(id)].join('; '))).toContain('tripwire');
  });

  it('a draft copy sent straight to posted is still refused by the Module 9 state machine once the reversal is posted', async () => {
    const original = await posted('Original with a posted reversal', '90.00');
    const reversal = await reversalDraft(original.id);
    await submit(reversal.id);
    await approveEntry(t, reversal.id);
    const copy = await makeCopy(original.id);
    expect(await sqlError(postSql(copy.id))).toContain('invalid_transition'); // draft -> posted
    await submit(copy.id);
    expect(await sqlError(postSql(copy.id))).toBeNull(); // pending -> posted, reversal posted
    await approveEntry(t, copy.id);
    expect(await statusOf(copy.id)).toBe('posted');
  });
});

describe('the Module 9 entry state machine still works for ordinary entries', () => {
  const create = (body: Record<string, unknown> = {}) =>
    t.as(FINANCE).post(`${API}/journal-entries`).send({ date: '2026-10-15', description: 'Ordinary entry', lines: [{ accountId: accounts.expense, debit: '75.00' }, { accountId: accounts.bank, credit: '75.00' }], ...body });
  const accounts = { expense: '', bank: '' };

  beforeAll(async () => {
    for (const a of await prisma.ledgerAccount.findMany({ where: { code: { in: [CODES.officeExpense, CODES.bankPkr] } } })) {
      if (a.code === CODES.officeExpense) accounts.expense = a.id;
      if (a.code === CODES.bankPkr) accounts.bank = a.id;
    }
  });

  it('draft -> pending approval -> posted, with the Director as the approver', async () => {
    const draft = (await create().expect(201)).body;
    expect(draft.status).toBe('draft');
    await t.as(FINANCE).post(`${API}/journal-entries/${draft.id}/submit`).expect(200);
    expect(await statusOf(draft.id)).toBe('pending_approval');
    await t.as(DIRECTOR).post(`${API}/journal-entries/${draft.id}/approve`).send({}).expect(200);
    expect(await statusOf(draft.id)).toBe('posted');
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: draft.id } })).correctsId).toBeNull();
  });

  it('draft -> pending approval -> rejected', async () => {
    const draft = (await create({ submit: true }).expect(201)).body;
    await t.as(DIRECTOR).post(`${API}/journal-entries/${draft.id}/reject`).send({ reason: 'Not for this month' }).expect(200);
    expect(await statusOf(draft.id)).toBe('rejected');
  });

  it('Finance cannot approve its own entry (the route is hidden, answer 404), and a reversal of an ordinary entry follows the normal approval', async () => {
    const entry = (await create({ submit: true }).expect(201)).body;
    await t.as(FINANCE).post(`${API}/journal-entries/${entry.id}/approve`).send({}).expect(404);
    expect(await statusOf(entry.id)).toBe('pending_approval');
    await approveEntry(t, entry.id);
    const reversal = await reversalDraft(entry.id);
    await submit(reversal.id);
    await approveEntry(t, reversal.id); // an ordinary reversal needs no corrected copy and no trigger is involved
    expect(await statusOf(reversal.id)).toBe('posted');
  });

  it('the database still refuses the moves the state machine forbids', async () => {
    const draft = (await create().expect(201)).body;
    const entry = (await create({ submit: true }).expect(201)).body;
    const done = (await create({ submit: true }).expect(201)).body;
    await approveEntry(t, done.id);
    expect(await sqlError(postSql(draft.id))).toContain('invalid_transition'); // draft -> posted
    // The maker may take a waiting or posted entry back to draft (docs/FINANCE-MODULE.md), and the move changes nothing else.
    expect(await sqlError(openSql(entry.id))).toBeNull(); // pending -> draft
    expect(await sqlError(openSql(entry.id, ', total_base = total_base + 1'))).toContain('invalid_transition');
    expect(await sqlError(openSql(done.id))).toBeNull(); // posted -> draft, with the approval marks cleared
    expect(await sqlError(openSql(done.id, `, description = 'Edited'`))).toContain('invalid_transition');
    // Opening it again may hand it to another maker, but only the person recorded as changing it.
    expect(await sqlError(openSql(entry.id, `, maker_id = '${directorId}'`))).toContain('invalid_transition');
    expect(await sqlError(openSql(entry.id, `, maker_id = '${directorId}', updated_by = '${directorId}'`))).toBeNull();
    expect(await sqlError(`UPDATE journal_entries SET status = 'draft' WHERE id = '${done.id}'`)).toContain('invalid_transition'); // the approval stays on it
    expect(await sqlError(`UPDATE journal_entries SET status = 'rejected' WHERE id = '${done.id}'`)).toContain('can never be edited'); // posted -> anything else
    expect(await sqlError(`DELETE FROM journal_entries WHERE id = '${done.id}'`)).toContain('never deleted');
  });

  it('system entries (an invoice and its payment) still post', async () => {
    const invoice = await makeInvoice(t, { issueDate: '2026-10-05', amount: '1500.00', pay: { date: '2026-10-08' } });
    expect(await statusOf(invoice.entryId)).toBe('posted');
    expect(await statusOf(invoice.paymentEntryId!)).toBe('posted');
    expect(await prisma.journalEntry.count({ where: { id: { in: [invoice.entryId, invoice.paymentEntryId!] }, correctsId: null } })).toBe(2);
    expect(await sqlError(openSql(invoice.entryId))).toContain('invalid_transition'); // the system's own entry is never opened again
  });
});

// ===================================================================================================================== indexes

describe('the other indexes of the migration', () => {
  const index = async (name: string) => {
    const rows = await prisma.$queryRaw<Array<{ tablename: string; indexdef: string }>>`SELECT tablename, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ${name}`;
    return rows[0];
  };
  const plan = (sql: string) =>
    inRolledBackTransaction(prisma, async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      const rows = await tx.$queryRawUnsafe<Array<Record<string, string>>>(`EXPLAIN ${sql}`);
      return rows.map((r) => Object.values(r)[0]).join('\n');
    });

  it('journal_entries_project_id_idx (made by the earlier foreign-key index migration) serves the project filter', async () => {
    const found = await index('journal_entries_project_id_idx');
    expect(found?.tablename).toBe('journal_entries');
    expect(found?.indexdef).toMatch(/\(project_id\)$/);
    expect(await plan(`SELECT id FROM journal_entries WHERE project_id = '${NO_ONE}'`)).toContain('journal_entries_project_id_idx');
  });

  it('journal_lines_employee_id_idx is on employee_id for lines that are tagged with an employee', async () => {
    const found = await index('journal_lines_employee_id_idx');
    expect(found?.tablename).toBe('journal_lines');
    expect(found?.indexdef).toMatch(/\(employee_id\) WHERE \(employee_id IS NOT NULL\)$/);
    expect(await plan(`SELECT id FROM journal_lines WHERE employee_id = '${financeId}'`)).toContain('journal_lines_employee_id_idx');
  });

  it('the one-live-correction index serves the lookup of "the live copy of this entry"', async () => {
    expect(await plan(`SELECT id FROM journal_entries WHERE corrects_id = '${NO_ONE}' AND status <> 'rejected'`)).toContain('journal_entries_one_live_correction');
  });

  it('the Module 10 index journal_entries_posted_date is still the ONLY index of its kind (this migration did not add a second one)', async () => {
    const rows = await prisma.$queryRaw<Array<{ indexname: string }>>`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'journal_entries' AND indexdef LIKE '%(entry_date)%' AND indexdef LIKE '%WHERE%'`;
    expect(rows.map((r) => r.indexname)).toEqual(['journal_entries_posted_date']);
  });

  it('every index the migration creates is valid and ready', async () => {
    const rows = await prisma.$queryRaw<Array<{ relname: string; indisvalid: boolean; indisready: boolean }>>`SELECT c.relname, i.indisvalid, i.indisready FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname IN ('journal_entries_one_live_correction', 'journal_entries_project_id_idx', 'journal_lines_employee_id_idx', 'sheet_views_pkey', 'sheet_views_owner_id_lower_name_key', 'sheet_views_shared_idx', 'sheet_views_owner_id_idx')`;
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.indisvalid && r.indisready)).toBe(true);
  });
});

// ===================================================================================================================== the migration file

describe('the migration file', () => {
  const folders = readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const sqlOf = (folder: string) => readFileSync(resolve(MIGRATIONS, folder, 'migration.sql'), 'utf8');
  /** The SQL without comment lines, so a word in a comment is not mistaken for a statement. */
  const code = (folder: string) =>
    sqlOf(folder)
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');

  it('has the folder name RECONCILIATION A.12 fixes, after the Module 10 migration and before any Module 12 one', () => {
    expect(folders).toContain('20261218110000_m11_spreadsheet');
    expect(folders.indexOf('20261218100000_m10_statements')).toBeLessThan(folders.indexOf('20261218110000_m11_spreadsheet'));
    expect(folders.filter((f) => f.includes('m11'))).toEqual(['20261218110000_m11_spreadsheet']);
    // no Module 12 migration sorts before this one; later changes to the app may be added after it under any name
    expect(folders.filter((f) => /^\d+_m12_/.test(f) && f < '20261218110000_m11_spreadsheet')).toEqual([]);
  });

  it('is additive: it creates things and never drops, deletes or updates anything that exists', () => {
    const sql = code('20261218110000_m11_spreadsheet');
    // statements are looked for at the start of a line ("ON UPDATE CASCADE" of a foreign key is not an UPDATE statement)
    expect(sql).not.toMatch(/^\s*DROP\s/im);
    expect(sql).not.toMatch(/^\s*DELETE\s/im);
    expect(sql).not.toMatch(/^\s*UPDATE\s/im);
    expect(sql).not.toMatch(/^\s*TRUNCATE\s/im);
    expect(sql).not.toMatch(/^\s*INSERT\s/im);
    expect(sql).not.toMatch(/CREATE\s+OR\s+REPLACE/i); // it replaces no existing function (the Module 9 trigger functions stay as they are)
    // every ALTER TABLE only adds a column or a constraint
    for (const alter of sql.match(/ALTER TABLE[^;]*;/g) ?? []) expect(alter, alter).toMatch(/ADD (COLUMN|CONSTRAINT)/);
  });

  it('does not create the Module 10 index, has no sheet_imports table, and touches no existing trigger', () => {
    const sql = code('20261218110000_m11_spreadsheet');
    expect(sql).not.toMatch(/journal_entries_posted_date/);
    expect(sql).not.toMatch(/sheet_imports/);
    expect(sql).not.toMatch(/protect_journal_entry|journal_entries_protect|journal_entries_balanced|check_journal_balance/);
    expect([...sql.matchAll(/CREATE (?:UNIQUE )?INDEX "([a-z_]+)"/g)].map((m) => m[1]).sort()).toEqual([
      'journal_entries_one_live_correction',
      'journal_lines_employee_id_idx',
      'sheet_views_owner_id_idx',
      'sheet_views_owner_id_lower_name_key',
      'sheet_views_shared_idx',
    ]);
  });

  it('Module 10 is the only migration that creates journal_entries_posted_date', () => {
    const creators = folders.filter((f) => /CREATE INDEX "journal_entries_posted_date"/.test(code(f)));
    expect(creators).toEqual(['20261218100000_m10_statements']);
  });

  it('the trigger message carries the marker that db-rules.ts maps', () => {
    expect(sqlOf('20261218110000_m11_spreadsheet')).toContain('(correction_needs_reversal)');
    expect(dbRuleError(new Error('x (correction_needs_reversal)'))?.getStatus()).toBe(409);
  });
});
