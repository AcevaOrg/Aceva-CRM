import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findPgTool } from '../src/backup/pg-tool-path';
import { addDays, pkDate, pkInstant } from '../src/common/pakistan-time';
import { utcPoolConfig } from '../src/prisma/connection';
import { assertConnectedTo, assertDisposableTestDatabase } from './helpers/db-guard';
import { testDatabaseUrl } from './helpers/env';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Attendance sessions, slice 1 (docs/PLAN-ATTENDANCE-SESSIONS.md 7.2, 7.3, U1-U4, AC1.6, AC8.3): the database rules of
 * attendance_sessions, the new columns, and the migration 20261225090000_m7_attendance_sessions itself.
 *
 * Part 1 runs on the database the global setup built with `prisma migrate deploy` (so Prisma applied the migration files,
 * BEGIN/COMMIT included). The rules are checked with plain SQL: they must hold even when the app is bypassed.
 * Part 2 empties aceva_test, applies every OLDER migration by hand, writes old-style attendance days, runs a deliberately
 * failing copy of the migration (nothing may be left behind), then the real migration, and checks every backfilled day.
 * It then re-runs the backfill section (read from the migration file) and makes a pg_dump / pg_restore round trip.
 * The database is rebuilt from scratch after this file.
 */

const MIGRATIONS = resolve(__dirname, '..', 'prisma', 'migrations');
const SESSIONS_MIGRATION = '20261225090000_m7_attendance_sessions';
// The PostgreSQL bin folder on the developer computers (E: here, D: on another), as in m12-backup-cli.test.ts.
const PG_BIN = ['E:/PostgreSQL/17/bin', 'D:/PostgreSQL/17/bin'].find((dir) => existsSync(dir)) ?? 'D:/PostgreSQL/17/bin';
const BACKFILL_START = '-- BEGIN ATTENDANCE SESSIONS BACKFILL';
const BACKFILL_END = '-- END ATTENDANCE SESSIONS BACKFILL';

const url = (): string => testDatabaseUrl();
let db: Client;

async function connect(): Promise<Client> {
  const client = new Client(utcPoolConfig(url()));
  await client.connect();
  return client;
}

async function q<T extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(text, params)).rows;
}

const pk = (day: string, clock: string, seconds = 0): Date => {
  const [h, m] = clock.split(':').map(Number);
  return new Date(pkInstant(day, h * 60 + m).getTime() + seconds * 1000);
};
const minutesBetween = (from: Date, to: Date): number => Math.floor((to.getTime() - from.getTime()) / 60_000);
const migrationText = (name: string): string => readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8');

/** The backfill section of the sessions migration, exactly as written in the file. */
function backfillSection(): string {
  const text = migrationText(SESSIONS_MIGRATION);
  const start = text.indexOf(BACKFILL_START);
  const end = text.indexOf(BACKFILL_END);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end + BACKFILL_END.length);
}

interface RecordInput {
  employeeId: string;
  day: string;
  in?: Date | null;
  out?: Date | null;
  correctedIn?: Date | null;
  correctedOut?: Date | null;
  missed?: boolean;
  autoClosedAt?: Date | null;
}

async function insertRecord(r: RecordInput): Promise<string> {
  const rows = await q<{ id: string }>(
    `INSERT INTO attendance_records (employee_id, work_date, check_in_at, check_out_at, corrected_check_in_at, corrected_check_out_at, missed_checkout, auto_closed_at, check_in_ip)
     VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, '10.0.0.1') RETURNING id`,
    [r.employeeId, r.day, r.in ?? null, r.out ?? null, r.correctedIn ?? null, r.correctedOut ?? null, r.missed ?? false, r.autoClosedAt ?? null],
  );
  return rows[0].id;
}

interface SessionInput {
  employeeId: string;
  recordId: string;
  day: string;
  in?: Date | null;
  out?: Date | null;
  correctedIn?: Date | null;
  correctedOut?: Date | null;
  origin?: 'live' | 'correction' | 'backfill';
  state?: 'active' | 'legacy_unclosed';
  legacy?: boolean;
}

async function insertSession(s: SessionInput): Promise<string> {
  const rows = await q<{ id: string }>(
    `INSERT INTO attendance_sessions (employee_id, record_id, work_date, check_in_at, check_out_at, corrected_check_in_at, corrected_check_out_at, origin, state, legacy)
     VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8::attendance_session_origin, $9::attendance_session_state, $10) RETURNING id`,
    [s.employeeId, s.recordId, s.day, s.in ?? null, s.out ?? null, s.correctedIn ?? null, s.correctedOut ?? null, s.origin ?? 'live', s.state ?? 'active', s.legacy ?? false],
  );
  return rows[0].id;
}

async function lockMonth(month: string): Promise<void> {
  await q('INSERT INTO attendance_periods (month) VALUES ($1)', [month]);
}

afterAll(async () => {
  await db?.end().catch(() => undefined);
  await resetTestDatabase();
}, 180_000);

// ---------------------------------------------------------------------------------------------------------------------
describe('Part 1: the database rules of attendance_sessions (AC1.6), with the app bypassed', () => {
  let A = '';
  let B = '';

  beforeAll(async () => {
    db = await connect();
    const people = await q<{ id: string; emp_id: string }>("SELECT id, emp_id FROM employees WHERE emp_id IN ('ACV-0006', 'ACV-0007')");
    A = people.find((p) => p.emp_id === 'ACV-0006')!.id;
    B = people.find((p) => p.emp_id === 'ACV-0007')!.id;
  });

  it('refuses a second open session for a person (the overlap trigger for a live row, the partial unique index underneath)', async () => {
    const day = '2030-01-07';
    const rec = await insertRecord({ employeeId: A, day, in: pk(day, '15:00') });
    await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '15:00') });
    await expect(insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '16:00') })).rejects.toThrow(/overlaps_session/);
    // A row that skips the overlap check (a backfill insert) still meets the one-open-session index.
    await expect(insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '10:00'), origin: 'backfill', legacy: true })).rejects.toThrow(/attendance_sessions_one_open/);
    // Another person may be open at the same time.
    const recB = await insertRecord({ employeeId: B, day, in: pk(day, '15:00') });
    await insertSession({ employeeId: B, recordId: recB, day, in: pk(day, '15:00') });
    // Closing the open session lets a new one start right at the check-out (back-to-back).
    await q("UPDATE attendance_sessions SET check_out_at = $1, close_reason = 'manual' WHERE employee_id = $2 AND work_date = $3::date", [pk(day, '17:00'), A, day]);
    await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '17:00') });
    expect((await q<{ n: string }>('SELECT count(*)::text AS n FROM attendance_sessions WHERE employee_id = $1 AND work_date = $2::date', [A, day]))[0].n).toBe('2');
    // Close both people again: an open session runs to infinity and would overlap every later test day.
    await q("UPDATE attendance_sessions SET check_out_at = $1, close_reason = 'manual' WHERE work_date = $2::date AND check_out_at IS NULL", [pk(day, '19:00'), day]);
  });

  it('refuses overlapping effective ranges and allows back-to-back (half-open), corrected times first', async () => {
    const day = '2030-01-08';
    const rec = await insertRecord({ employeeId: A, day, in: pk(day, '15:00'), out: pk(day, '18:00') });
    const first = await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '15:00'), out: pk(day, '18:00') });
    for (const [from, to] of [['17:00', '19:00'], ['14:00', '15:30'], ['14:00', '20:00'], ['15:30', '16:00'], ['15:00', '18:00']]) {
      await expect(insertSession({ employeeId: A, recordId: rec, day, in: pk(day, from), out: pk(day, to) }), `${from}-${to}`).rejects.toThrow(/overlaps_session/);
    }
    // An open session that starts inside a closed one overlaps; one that starts later does not.
    await expect(insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '17:59') })).rejects.toThrow(/overlaps_session/);
    // Back-to-back on both sides is allowed.
    const after = await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '18:00'), out: pk(day, '20:00') });
    await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '13:00'), out: pk(day, '15:00') });
    // A correction that stretches a session into its neighbour is refused; one that stays clear is accepted.
    await expect(q('UPDATE attendance_sessions SET corrected_check_out_at = $1 WHERE id = $2', [pk(day, '18:30'), first])).rejects.toThrow(/overlaps_session/);
    await expect(q('UPDATE attendance_sessions SET corrected_check_in_at = $1 WHERE id = $2', [pk(day, '17:30'), after])).rejects.toThrow(/overlaps_session/);
    await q('UPDATE attendance_sessions SET corrected_check_out_at = $1 WHERE id = $2', [pk(day, '17:45'), first]);
    // The corrected range counts, not the original: 17:45-18:00 is free now.
    await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '17:45'), out: pk(day, '18:00') });
    // A session added by a correction is checked too.
    await expect(insertSession({ employeeId: A, recordId: rec, day, correctedIn: pk(day, '19:00'), correctedOut: pk(day, '21:00'), origin: 'correction' })).rejects.toThrow(/overlaps_session/);
    await insertSession({ employeeId: A, recordId: rec, day, correctedIn: pk(day, '20:00'), correctedOut: pk(day, '21:00'), origin: 'correction' });
    // Another person is never in the way.
    const recB = await insertRecord({ employeeId: B, day, in: pk(day, '15:00') });
    await insertSession({ employeeId: B, recordId: recB, day, in: pk(day, '15:00'), out: pk(day, '18:00') });
  });

  it('ignores legacy_unclosed rows on both sides (U1)', async () => {
    const day = '2030-01-09';
    const rec = await insertRecord({ employeeId: A, day, in: pk(day, '15:00') });
    await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '15:00'), state: 'legacy_unclosed' });
    await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '16:00'), out: pk(day, '17:00') });
    await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '17:30'), state: 'legacy_unclosed' });
  });

  it('an open backfilled day that already overlaps an old corrected day can be closed, but not stretched', async () => {
    // Days before every other test's: an open session runs to infinity and must not meet their rows once it is closed.
    // As the backfill leaves it: the old day's corrected check-out (8:30 PM the next day) lies after the next day's check-in.
    const old = await insertRecord({ employeeId: A, day: '2030-01-02', in: pk('2030-01-02', '15:00') });
    await insertSession({ employeeId: A, recordId: old, day: '2030-01-02', in: pk('2030-01-02', '15:00'), correctedOut: pk('2030-01-03', '20:30'), origin: 'backfill', legacy: true });
    const rec = await insertRecord({ employeeId: A, day: '2030-01-03', in: pk('2030-01-03', '19:00') });
    const open = await insertSession({ employeeId: A, recordId: rec, day: '2030-01-03', in: pk('2030-01-03', '19:00'), origin: 'backfill', legacy: true });
    await expect(q('UPDATE attendance_sessions SET corrected_check_in_at = $1 WHERE id = $2', [pk('2030-01-03', '18:30'), open])).rejects.toThrow(/overlaps_session/);
    await q('UPDATE attendance_sessions SET check_out_at = $1 WHERE id = $2', [pk('2030-01-03', '22:00'), open]); // the check-out
    await expect(q('UPDATE attendance_sessions SET corrected_check_out_at = $1 WHERE id = $2', [pk('2030-01-03', '23:00'), open])).rejects.toThrow(/overlaps_session/);
  });

  it('keeps the originals, the person, the work day and the day record; never deletes a session', async () => {
    const day = '2030-01-10';
    const rec = await insertRecord({ employeeId: A, day, in: pk(day, '15:00') });
    const other = await insertRecord({ employeeId: A, day: '2030-01-11', in: pk('2030-01-11', '15:00') });
    const id = await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '15:00') });
    // Closing (setting the original check-out the first time) is allowed; changing it afterwards is not.
    await q("UPDATE attendance_sessions SET check_out_at = $1, close_reason = 'manual' WHERE id = $2", [pk(day, '18:00'), id]);
    await expect(q('UPDATE attendance_sessions SET check_out_at = $1 WHERE id = $2', [pk(day, '18:05'), id])).rejects.toThrow(/original check-in and check-out times are kept/);
    await expect(q('UPDATE attendance_sessions SET check_out_at = NULL WHERE id = $1', [id])).rejects.toThrow(/original check-in and check-out times are kept/);
    await expect(q('UPDATE attendance_sessions SET check_in_at = $1 WHERE id = $2', [pk(day, '14:55'), id])).rejects.toThrow(/original check-in and check-out times are kept/);
    await expect(q('UPDATE attendance_sessions SET employee_id = $1 WHERE id = $2', [B, id])).rejects.toThrow(/cannot change/);
    await expect(q("UPDATE attendance_sessions SET work_date = '2030-01-11' WHERE id = $1", [id])).rejects.toThrow(/cannot change/);
    await expect(q('UPDATE attendance_sessions SET record_id = $1 WHERE id = $2', [other, id])).rejects.toThrow(/cannot change/);
    await expect(q('DELETE FROM attendance_sessions WHERE id = $1', [id])).rejects.toThrow(/never deleted/);
    // A correction goes to corrected_* and is allowed; the original stays.
    await q('UPDATE attendance_sessions SET corrected_check_out_at = $1 WHERE id = $2', [pk(day, '18:30'), id]);
    const [row] = await q<{ check_out_at: Date; corrected_check_out_at: Date }>('SELECT check_out_at, corrected_check_out_at FROM attendance_sessions WHERE id = $1', [id]);
    expect(row.check_out_at.toISOString()).toBe(pk(day, '18:00').toISOString());
    expect(row.corrected_check_out_at.toISOString()).toBe(pk(day, '18:30').toISOString());
  });

  it('refuses a session whose person or work day differ from its day record', async () => {
    const day = '2030-01-14';
    const rec = await insertRecord({ employeeId: A, day, in: pk(day, '15:00') });
    await expect(insertSession({ employeeId: B, recordId: rec, day, in: pk(day, '15:00') })).rejects.toThrow(/same person and work day as its day record/);
    await expect(insertSession({ employeeId: A, recordId: rec, day: '2030-01-15', in: pk(day, '15:00') })).rejects.toThrow(/same person and work day as its day record/);
    await expect(insertSession({ employeeId: A, recordId: '00000000-0000-4000-8000-000000000000', day, in: pk(day, '15:00') })).rejects.toThrow(/attendance_sessions_record_id_fkey/);
  });

  it('refuses any insert or update of a session in a locked month (H2), with the period_locked message', async () => {
    const day = '2030-02-04';
    const rec = await insertRecord({ employeeId: A, day, in: pk(day, '15:00') });
    const id = await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '15:00'), out: pk(day, '17:00') });
    await lockMonth('2030-02');
    await expect(insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '18:00'), out: pk(day, '19:00') })).rejects.toThrow('attendance for 2030-02 is locked (period_locked)');
    await expect(q('UPDATE attendance_sessions SET corrected_check_out_at = $1 WHERE id = $2', [pk(day, '17:30'), id])).rejects.toThrow('attendance for 2030-02 is locked (period_locked)');
    await expect(q("UPDATE attendance_sessions SET state = 'legacy_unclosed' WHERE id = $1", [id])).rejects.toThrow(/period_locked/);
    await expect(q('DELETE FROM attendance_sessions WHERE id = $1', [id])).rejects.toThrow(/never deleted/);
  });

  it('refuses times out of order and missing check-ins (CHECK rules)', async () => {
    const day = '2030-01-16';
    const rec = await insertRecord({ employeeId: A, day, in: pk(day, '15:00') });
    // Original check-out before the check-in breaks both order rules (PostgreSQL names whichever it checks first).
    await expect(insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '15:00'), out: pk(day, '14:59') })).rejects.toThrow(/attendance_sessions_(effective_)?order/);
    // Only the originals out of order (the corrected check-in puts the effective times in order).
    await expect(insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '15:00'), out: pk(day, '14:59'), correctedIn: pk(day, '14:00') })).rejects.toThrow(/attendance_sessions_order/);
    // corrected check-out before the (original) check-in
    await expect(insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '15:00'), correctedOut: pk(day, '14:00') })).rejects.toThrow(/attendance_sessions_effective_order/);
    // corrected check-in after the original check-out, with no corrected check-out
    await expect(insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '15:00'), out: pk(day, '16:00'), correctedIn: pk(day, '16:30') })).rejects.toThrow(/attendance_sessions_effective_order/);
    // A backfilled (legacy) row is exempt from the effective-order rule: old days were only checked on their originals.
    await insertSession({ employeeId: A, recordId: rec, day, in: pk(day, '15:00'), out: pk(day, '16:00'), correctedIn: pk(day, '16:30'), origin: 'backfill', legacy: true });
    await expect(insertSession({ employeeId: A, recordId: rec, day, correctedIn: pk(day, '15:00'), correctedOut: pk(day, '16:00'), origin: 'live' })).rejects.toThrow(/attendance_sessions_check_in/);
    await expect(insertSession({ employeeId: A, recordId: rec, day, correctedOut: pk(day, '15:00'), origin: 'correction' })).rejects.toThrow(/attendance_sessions_correction_times/);
  });

  it('keeps the day header totals consistent: never negative, regular + additional = worked', async () => {
    const day = '2030-01-17';
    const rec = await insertRecord({ employeeId: A, day, in: pk(day, '15:00') });
    await q('UPDATE attendance_records SET worked_minutes = 480, regular_minutes = 420, additional_minutes = 60, regular_threshold_minutes = 420, open_session = true, first_in_at = check_in_at WHERE id = $1', [rec]);
    await expect(q('UPDATE attendance_records SET worked_minutes = 480, regular_minutes = 420, additional_minutes = 50 WHERE id = $1', [rec])).rejects.toThrow(/attendance_records_minutes/);
    await expect(q('UPDATE attendance_records SET auto_checkout_count = -1 WHERE id = $1', [rec])).rejects.toThrow(/attendance_records_minutes/);
    await expect(q('UPDATE attendance_records SET worked_minutes = -10, regular_minutes = -10, additional_minutes = 0 WHERE id = $1', [rec])).rejects.toThrow(/attendance_records_minutes/);
    // A new day header starts empty.
    const [fresh] = await q('SELECT first_in_at, last_out_at, open_session, worked_minutes, regular_minutes, additional_minutes, regular_threshold_minutes, auto_checkout_count FROM attendance_records WHERE work_date = $1::date AND employee_id = $2', ['2030-01-16', A]);
    expect(fresh).toEqual({ first_in_at: null, last_out_at: null, open_session: false, worked_minutes: 0, regular_minutes: 0, additional_minutes: 0, regular_threshold_minutes: null, auto_checkout_count: 0 });
  });

  it('refuses a web session that would last more than 12 hours (AC5.4); on_the_clock defaults to false', async () => {
    const created = new Date('2030-03-01T10:00:00.000Z');
    const insert = (end: Date, tag: string) =>
      q<{ on_the_clock: boolean }>('INSERT INTO sessions (employee_id, token_hash, created_at, last_active_at, absolute_expires_at) VALUES ($1, $2, $3, $3, $4) RETURNING on_the_clock', [A, `m7-sessions-db-${tag}-${Date.now()}`, created, end]);
    const [ok] = await insert(new Date(created.getTime() + 12 * 3600_000), 'ok');
    expect(ok.on_the_clock).toBe(false);
    await expect(insert(new Date(created.getTime() + 12 * 3600_000 + 1), 'late')).rejects.toThrow(/sessions_absolute_within_12h/);
    // Changing a stored session to end later than 12 hours is refused too.
    await expect(q("UPDATE sessions SET absolute_expires_at = created_at + interval '13 hours' WHERE employee_id = $1 AND token_hash LIKE 'm7-sessions-db-ok-%'", [A])).rejects.toThrow(/sessions_absolute_within_12h/);
    const [rule] = await q<{ convalidated: boolean }>("SELECT convalidated FROM pg_constraint WHERE conname = 'sessions_absolute_within_12h'");
    expect(rule.convalidated).toBe(false); // NOT VALID: rows stored before the deploy are not checked (D4)
  });

  it('has the new columns with their defaults: work schedules, payroll lines, corrections', async () => {
    const columns = await q<{ table_name: string; column_name: string; is_nullable: string; column_default: string | null; data_type: string }>(
      `SELECT table_name, column_name, is_nullable, column_default, data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND (table_name, column_name) IN (
         ('work_schedules', 'regular_minutes_per_day'), ('payroll_lines', 'regular_minutes'), ('payroll_lines', 'additional_minutes'),
         ('payroll_lines', 'auto_checkouts'), ('attendance_corrections', 'session_id'), ('attendance_corrections', 'add_session'))
       ORDER BY table_name, column_name`,
    );
    expect(columns).toEqual([
      { table_name: 'attendance_corrections', column_name: 'add_session', is_nullable: 'NO', column_default: 'false', data_type: 'boolean' },
      { table_name: 'attendance_corrections', column_name: 'session_id', is_nullable: 'YES', column_default: null, data_type: 'uuid' },
      { table_name: 'payroll_lines', column_name: 'additional_minutes', is_nullable: 'YES', column_default: null, data_type: 'integer' },
      { table_name: 'payroll_lines', column_name: 'auto_checkouts', is_nullable: 'YES', column_default: null, data_type: 'integer' },
      { table_name: 'payroll_lines', column_name: 'regular_minutes', is_nullable: 'YES', column_default: null, data_type: 'integer' },
      { table_name: 'work_schedules', column_name: 'regular_minutes_per_day', is_nullable: 'NO', column_default: '420', data_type: 'integer' },
    ]);
    // The seeded schedule got the 7-hour default; the range is one hour to a whole day.
    const schedules = await q<{ regular_minutes_per_day: number }>('SELECT regular_minutes_per_day FROM work_schedules');
    expect(schedules.length).toBeGreaterThan(0);
    expect(schedules.every((s) => s.regular_minutes_per_day === 420)).toBe(true);
    for (const bad of [59, 1441]) {
      await expect(q('UPDATE work_schedules SET regular_minutes_per_day = $1', [bad])).rejects.toThrow(/work_schedules_regular_minutes/);
    }
    const [hours] = await q<{ def: string }>("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'payroll_lines_attendance_hours'");
    expect(hours.def).toContain('regular_minutes >= 0');
    expect(hours.def).toContain('auto_checkouts >= 0');
    // The corrections FK to sessions empties itself if ever needed; sessions themselves are never deleted.
    const [fk] = await q<{ def: string }>("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'attendance_corrections_session_id_fkey'");
    expect(fk.def).toContain('REFERENCES attendance_sessions(id)');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe('Part 2: the migration on old-style days (AC8.3, U1, U2, U4), the backfill re-run and a pg_dump round trip', () => {
  const all = readdirSync(MIGRATIONS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const index = all.indexOf(SESSIONS_MIGRATION);
  const today = pkDate(new Date());
  const yesterday = addDays(today, -1);
  let A = '';
  let B = '';
  let C = '';
  let todayIn = new Date();
  const recordIds = new Map<string, string>();
  const key = (who: string, day: string) => `${who}:${day}`;

  async function picture(): Promise<Record<string, unknown>> {
    const [p] = await q(
      `SELECT to_regclass('public.attendance_sessions') IS NULL AS no_sessions_table,
              (SELECT count(*)::int FROM pg_type WHERE typname LIKE 'attendance_session_%') AS session_types,
              (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND (
                 (table_name = 'attendance_records' AND column_name IN ('first_in_at', 'worked_minutes', 'open_session'))
                 OR (table_name = 'sessions' AND column_name = 'on_the_clock')
                 OR (table_name = 'attendance_corrections' AND column_name IN ('session_id', 'add_session')))) AS new_columns,
              to_regproc('public.protect_attendance_session') IS NULL AS no_protect_function,
              (SELECT tgenabled FROM pg_trigger WHERE tgname = 'attendance_records_protect') AS records_trigger,
              (SELECT count(*)::int FROM pg_constraint WHERE conname = 'sessions_absolute_within_12h') AS session_rule,
              (SELECT md5(string_agg(r::text, '|' ORDER BY r.id)) FROM attendance_records r) AS records`,
    );
    return p;
  }

  beforeAll(async () => {
    expect(index).toBeGreaterThan(0);
    if (!db) db = await connect();
    // Empty the disposable test database (same guard as the global reset), then apply every migration OLDER than ours.
    const name = assertDisposableTestDatabase(url());
    await assertConnectedTo(db, name);
    await db.query('DROP SCHEMA public CASCADE');
    await db.query('CREATE SCHEMA public');
    for (const migration of all.slice(0, index)) await db.query(migrationText(migration));

    // The least an employee needs, written with plain SQL (the seed uses the new Prisma client).
    await q("INSERT INTO levels (number, name) VALUES (5, 'Test level') ON CONFLICT DO NOTHING");
    const [level] = await q<{ id: string }>('SELECT id FROM levels WHERE number = 5');
    const [role] = await q<{ id: string }>("INSERT INTO roles (key, name, level_id) VALUES ('test-role', 'Test role', $1) RETURNING id", [level.id]);
    const [dep] = await q<{ id: string }>("INSERT INTO departments (code, name) VALUES ('dep-test', 'Test department') RETURNING id");
    const [office] = await q<{ id: string }>("INSERT INTO offices (code, name) VALUES ('off-test', 'Test office') RETURNING id");
    const person = async (name: string) =>
      (await q<{ id: string }>("INSERT INTO employees (full_name, designation, department_id, office_id, level_id, role_id, joining_date) VALUES ($1, 'Tester', $2, $3, $4, $5, '2026-01-01') RETURNING id", [name, dep.id, office.id, level.id, role.id]))[0].id;
    A = await person('Old days A');
    B = await person('Old days B');
    C = await person('Old days C');

    const add = async (who: string, id: string, r: Omit<RecordInput, 'employeeId'>) => recordIds.set(key(who, r.day), await insertRecord({ employeeId: id, ...r }));
    // A: every kind of old day.
    await add('A', A, { day: '2026-10-05', in: pk('2026-10-05', '19:00'), out: pk('2026-10-06', '02:30', 59) }); // normal, 7 h 30 m 59 s
    await add('A', A, { day: '2026-10-06', in: pk('2026-10-06', '19:10'), out: pk('2026-10-07', '01:00'), correctedIn: pk('2026-10-06', '18:55'), correctedOut: pk('2026-10-07', '03:10') }); // corrected
    await add('A', A, { day: '2026-10-07', in: pk('2026-10-07', '19:05'), out: pk('2026-10-08', '02:00'), missed: true, autoClosedAt: pk('2026-10-08', '02:00') }); // closed by the old 2:00 AM job
    await add('A', A, { day: '2026-10-08', in: pk('2026-10-08', '19:00'), out: pk('2026-10-09', '02:00'), missed: true, autoClosedAt: pk('2026-10-09', '02:00'), correctedOut: pk('2026-10-09', '04:00') }); // auto-closed, then corrected
    await add('A', A, { day: '2026-10-09', correctedIn: pk('2026-10-09', '19:00'), correctedOut: pk('2026-10-09', '23:00') }); // created by a correction: no original check-in
    await add('A', A, { day: '2026-10-12' }); // no check-in at all
    await add('A', A, { day: '2026-10-13', correctedOut: pk('2026-10-14', '01:00') }); // a corrected check-out only: still no check-in
    await add('A', A, { day: '2026-10-14', in: pk('2026-10-14', '19:00') }); // open, old
    // auto-closed at 2:00 AM, then a corrected check-in LATER than that check-out (old rows were checked on originals only)
    await add('A', A, { day: '2026-10-16', in: pk('2026-10-16', '19:00'), out: pk('2026-10-17', '02:00'), missed: true, autoClosedAt: pk('2026-10-17', '02:00'), correctedIn: pk('2026-10-17', '03:00') });
    await add('A', A, { day: yesterday, in: pk(yesterday, '19:00') }); // open yesterday, but there is a newer open day
    todayIn = new Date(Date.now() - 60_000);
    await add('A', A, { day: pkDate(todayIn), in: todayIn }); // open on the current day: the one open session
    // B: two corrected days that overlap each other (U2), an old open day and an open day yesterday.
    await add('B', B, { day: '2026-10-05', in: pk('2026-10-05', '19:00'), out: pk('2026-10-06', '02:00'), correctedIn: pk('2026-10-05', '19:00'), correctedOut: pk('2026-10-06', '20:00') });
    await add('B', B, { day: '2026-10-06', in: pk('2026-10-06', '19:00'), out: pk('2026-10-06', '23:00') });
    await add('B', B, { day: '2026-10-15', in: pk('2026-10-15', '19:00') });
    await add('B', B, { day: yesterday, in: pk(yesterday, '19:00') });
    // C: days in a month that is locked before the migration.
    await add('C', C, { day: '2026-09-10', in: pk('2026-09-10', '19:00'), out: pk('2026-09-11', '02:00') });
    await add('C', C, { day: '2026-09-11', in: pk('2026-09-11', '19:00') });
    await lockMonth('2026-09');
  }, 180_000);

  it('a deliberately failing copy of the migration leaves nothing behind (U4), with and without the explicit transaction', async () => {
    const before = await picture();
    expect(before).toMatchObject({ no_sessions_table: true, session_types: 0, new_columns: 0, no_protect_function: true, records_trigger: 'O', session_rule: 0 });
    const text = migrationText(SESSIONS_MIGRATION);
    const failAt = 'ALTER TABLE "attendance_sessions" ENABLE TRIGGER "attendance_sessions_protect";';
    expect(text.split(failAt)).toHaveLength(2);
    // Fails after the tables, the columns, the backfill and the switched-off trigger, before anything is switched back on.
    const failing = text.replace(failAt, `SELECT 1 / 0; -- deliberate failure for the test\n${failAt}`);
    await expect(db.query(failing)).rejects.toThrow(/division by zero/);
    await db.query('ROLLBACK'); // the file's own transaction is left aborted, as a client would end it
    expect(await picture()).toEqual(before);
    // The same file without BEGIN/COMMIT, sent as one script (as the Prisma schema engine sends a migration): PostgreSQL
    // runs a multi-statement script as one implicit transaction, so it is all-or-nothing as well.
    const bare = failing.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
    expect(bare).not.toMatch(/^(BEGIN|COMMIT);$/m);
    await expect(db.query(bare)).rejects.toThrow(/division by zero/);
    expect(await picture()).toEqual(before);
  }, 120_000);

  it('the real migration copies every old day into one session, with the right state, flags and day header (AC8.3)', async () => {
    await db.query(migrationText(SESSIONS_MIGRATION));
    for (const migration of all.slice(index + 1)) await db.query(migrationText(migration));
    expect((await q<{ t: string }>("SELECT tgenabled AS t FROM pg_trigger WHERE tgname = 'attendance_records_protect'"))[0].t).toBe('O');
    expect((await q<{ t: string }>("SELECT tgenabled AS t FROM pg_trigger WHERE tgname = 'attendance_sessions_protect'"))[0].t).toBe('O');
    expect((await q<{ t: string }>("SELECT tgenabled AS t FROM pg_trigger WHERE tgname = 'attendance_sessions_no_overlap'"))[0].t).toBe('O');

    type Row = Record<string, unknown>;
    const day = async (who: string, d: string) => {
      const recordId = recordIds.get(key(who, d))!;
      const [header] = await q(
        `SELECT first_in_at, last_out_at, open_session, worked_minutes, regular_minutes, additional_minutes, regular_threshold_minutes, auto_checkout_count, check_in_at, check_out_at
         FROM attendance_records WHERE id = $1`,
        [recordId],
      );
      const sessions = await q(
        `SELECT employee_id, work_date::text AS work_date, check_in_at, check_out_at, corrected_check_in_at, corrected_check_out_at, check_in_ip,
                origin::text AS origin, close_reason::text AS close_reason, state::text AS state, legacy, auto_closed_at
         FROM attendance_sessions WHERE record_id = $1`,
        [recordId],
      );
      return { header, sessions };
    };
    const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
    const norm = (row: Row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, iso(v)]));
    const expectDay = async (who: string, d: string, header: Row, session: Row | null) => {
      const got = await day(who, d);
      expect(norm(got.header), `${who} ${d} header`).toMatchObject(norm(header));
      if (session === null) expect(got.sessions, `${who} ${d} sessions`).toEqual([]);
      else {
        expect(got.sessions, `${who} ${d} sessions`).toHaveLength(1);
        expect(norm(got.sessions[0]), `${who} ${d} session`).toMatchObject(norm({ work_date: d, legacy: true, ...session }));
      }
    };
    const closed = (worked: number, first: Date, last: Date) => ({
      first_in_at: first, last_out_at: last, open_session: false, worked_minutes: worked,
      regular_minutes: Math.min(worked, 420), additional_minutes: worked - Math.min(worked, 420), regular_threshold_minutes: 420, auto_checkout_count: 0,
    });
    const open = (first: Date, isOpen: boolean) => ({
      first_in_at: first, last_out_at: null, open_session: isOpen, worked_minutes: 0, regular_minutes: 0, additional_minutes: 0, regular_threshold_minutes: 420, auto_checkout_count: 0,
    });
    const untouched = { first_in_at: null, last_out_at: null, open_session: false, worked_minutes: 0, regular_minutes: 0, additional_minutes: 0, regular_threshold_minutes: null, auto_checkout_count: 0 };

    // A
    await expectDay('A', '2026-10-05', { ...closed(450, pk('2026-10-05', '19:00'), pk('2026-10-06', '02:30', 59)), check_in_at: pk('2026-10-05', '19:00'), check_out_at: pk('2026-10-06', '02:30', 59) },
      { employee_id: A, check_in_at: pk('2026-10-05', '19:00'), check_out_at: pk('2026-10-06', '02:30', 59), corrected_check_in_at: null, corrected_check_out_at: null, check_in_ip: '10.0.0.1', origin: 'backfill', close_reason: 'manual', state: 'active' });
    await expectDay('A', '2026-10-06', closed(495, pk('2026-10-06', '18:55'), pk('2026-10-07', '03:10')),
      { check_in_at: pk('2026-10-06', '19:10'), check_out_at: pk('2026-10-07', '01:00'), corrected_check_in_at: pk('2026-10-06', '18:55'), corrected_check_out_at: pk('2026-10-07', '03:10'), origin: 'backfill', close_reason: 'manual', state: 'active' });
    await expectDay('A', '2026-10-07', closed(415, pk('2026-10-07', '19:05'), pk('2026-10-08', '02:00')),
      { check_out_at: pk('2026-10-08', '02:00'), origin: 'backfill', close_reason: 'end_of_hours', state: 'active', auto_closed_at: pk('2026-10-08', '02:00') });
    await expectDay('A', '2026-10-08', closed(540, pk('2026-10-08', '19:00'), pk('2026-10-09', '04:00')),
      { check_out_at: pk('2026-10-09', '02:00'), corrected_check_out_at: pk('2026-10-09', '04:00'), origin: 'backfill', close_reason: 'manual', state: 'active' });
    await expectDay('A', '2026-10-09', closed(240, pk('2026-10-09', '19:00'), pk('2026-10-09', '23:00')),
      { check_in_at: null, check_out_at: null, corrected_check_in_at: pk('2026-10-09', '19:00'), corrected_check_out_at: pk('2026-10-09', '23:00'), origin: 'correction', close_reason: 'manual', state: 'active' });
    await expectDay('A', '2026-10-12', untouched, null);
    await expectDay('A', '2026-10-13', untouched, null);
    await expectDay('A', '2026-10-16', closed(0, pk('2026-10-17', '03:00'), pk('2026-10-17', '02:00')),
      { check_in_at: pk('2026-10-16', '19:00'), check_out_at: pk('2026-10-17', '02:00'), corrected_check_in_at: pk('2026-10-17', '03:00'), corrected_check_out_at: null, origin: 'backfill', close_reason: 'end_of_hours', state: 'active' });
    await expectDay('A', '2026-10-14', open(pk('2026-10-14', '19:00'), false), { check_out_at: null, origin: 'backfill', close_reason: null, state: 'legacy_unclosed' });
    await expectDay('A', yesterday, open(pk(yesterday, '19:00'), false), { close_reason: null, state: 'legacy_unclosed' });
    await expectDay('A', pkDate(todayIn), open(todayIn, true), { check_in_at: todayIn, close_reason: null, state: 'active' });
    // B: the overlapping corrected days both keep their totals (U2)
    await expectDay('B', '2026-10-05', closed(1500, pk('2026-10-05', '19:00'), pk('2026-10-06', '20:00')), { origin: 'backfill', close_reason: 'manual', state: 'active' });
    await expectDay('B', '2026-10-06', closed(240, pk('2026-10-06', '19:00'), pk('2026-10-06', '23:00')), { origin: 'backfill', close_reason: 'manual', state: 'active' });
    await expectDay('B', '2026-10-15', open(pk('2026-10-15', '19:00'), false), { state: 'legacy_unclosed' });
    await expectDay('B', yesterday, open(pk(yesterday, '19:00'), true), { state: 'active' });
    // C: the locked month got its sessions and headers too
    await expectDay('C', '2026-09-10', closed(420, pk('2026-09-10', '19:00'), pk('2026-09-11', '02:00')), { origin: 'backfill', close_reason: 'manual', state: 'active' });
    await expectDay('C', '2026-09-11', open(pk('2026-09-11', '19:00'), false), { state: 'legacy_unclosed' });

    // Every closed old day keeps its total: worked = effective out - in (whole minutes, rounded down, never below 0), split at 420.
    const closedDays = await q<{ eff_in: Date; eff_out: Date; worked_minutes: number; regular_minutes: number; additional_minutes: number }>(
      `SELECT COALESCE(r.corrected_check_in_at, r.check_in_at) AS eff_in, COALESCE(r.corrected_check_out_at, r.check_out_at) AS eff_out,
              r.worked_minutes, r.regular_minutes, r.additional_minutes
       FROM attendance_records r WHERE COALESCE(r.corrected_check_in_at, r.check_in_at) IS NOT NULL AND COALESCE(r.corrected_check_out_at, r.check_out_at) IS NOT NULL`,
    );
    expect(closedDays).toHaveLength(9);
    for (const d of closedDays) {
      expect(d.worked_minutes).toBe(Math.max(0, minutesBetween(d.eff_in, d.eff_out)));
      expect(d.regular_minutes + d.additional_minutes).toBe(d.worked_minutes);
    }
    // One open session per person at most, and every session has exactly one day record of the same person and day.
    const openPerPerson = await q<{ employee_id: string; n: number }>("SELECT employee_id, count(*)::int AS n FROM attendance_sessions WHERE state = 'active' AND check_out_at IS NULL AND corrected_check_out_at IS NULL GROUP BY employee_id");
    expect(openPerPerson.map((r) => r.n)).toEqual([1, 1]);
    expect((await q<{ n: number }>('SELECT count(*)::int AS n FROM attendance_sessions s JOIN attendance_records r ON r.id = s.record_id WHERE r.employee_id <> s.employee_id OR r.work_date <> s.work_date'))[0].n).toBe(0);
    expect((await q<{ n: number }>('SELECT count(*)::int AS n FROM attendance_sessions'))[0].n).toBe(15);
  }, 120_000);

  it('after the migration the rules hold on the backfilled days: new rows are checked against legacy rows; locked days stay locked', async () => {
    const sessionOf = async (who: string, d: string) => (await q<{ id: string }>('SELECT id FROM attendance_sessions WHERE record_id = $1', [recordIds.get(key(who, d))]))[0].id;
    // A new session inside B's old corrected range is refused (U2: new sessions are checked against all rows)...
    await expect(insertSession({ employeeId: B, recordId: recordIds.get(key('B', '2026-10-06'))!, day: '2026-10-06', in: pk('2026-10-06', '12:00'), out: pk('2026-10-06', '13:00') })).rejects.toThrow(/overlaps_session/);
    // ...but a change that leaves the range of an old overlapping row alone is accepted.
    await q('UPDATE attendance_sessions SET updated_by = $1 WHERE id = $2', [A, await sessionOf('B', '2026-10-06')]);
    // B has an open session already (yesterday).
    await expect(insertSession({ employeeId: B, recordId: recordIds.get(key('B', '2026-10-15'))!, day: '2026-10-15', in: pk('2026-10-15', '20:00') })).rejects.toThrow(/overlaps_session/);
    // A's old open day (legacy_unclosed) is not in the way of a session that fixes it.
    await insertSession({ employeeId: A, recordId: recordIds.get(key('A', '2026-10-14'))!, day: '2026-10-14', origin: 'correction', correctedIn: pk('2026-10-14', '20:00'), correctedOut: pk('2026-10-14', '21:00') });
    // The locked month: sessions and day records cannot change.
    await expect(q('UPDATE attendance_sessions SET corrected_check_out_at = $1 WHERE id = $2', [pk('2026-09-12', '02:00'), await sessionOf('C', '2026-09-11')])).rejects.toThrow('attendance for 2026-09 is locked (period_locked)');
    await expect(q('UPDATE attendance_records SET worked_minutes = 0, regular_minutes = 0, additional_minutes = 0 WHERE id = $1', [recordIds.get(key('C', '2026-09-10'))])).rejects.toThrow(/period_locked/);
    // The day record's originals are still protected.
    await expect(q('UPDATE attendance_records SET check_in_at = $1 WHERE id = $2', [pk('2026-10-05', '18:00'), recordIds.get(key('A', '2026-10-05'))])).rejects.toThrow(/cannot be changed/);
  });

  it('re-running the backfill section from the file adds only days that have no session, never a second open session, also in a locked month', async () => {
    const section = backfillSection();
    const snapshot = async () => q('SELECT s.*, r.first_in_at, r.last_out_at, r.open_session, r.worked_minutes, r.regular_minutes, r.additional_minutes FROM attendance_sessions s JOIN attendance_records r ON r.id = s.record_id ORDER BY s.id');
    const before = await snapshot();
    await db.query(section);
    expect(await snapshot()).toEqual(before); // nothing new, nothing changed

    // New old-style days written after the migration: an open day of B today (B is open already: legacy_unclosed),
    // a closed day of C, and a closed day of C in a month locked afterwards.
    const bToday = await insertRecord({ employeeId: B, day: today, in: new Date(Date.now() - 30_000) });
    const cClosed = await insertRecord({ employeeId: C, day: '2026-10-20', in: pk('2026-10-20', '19:00'), out: pk('2026-10-20', '22:00') });
    const cLocked = await insertRecord({ employeeId: C, day: '2026-08-03', in: pk('2026-08-03', '19:00'), out: pk('2026-08-04', '04:00') });
    await lockMonth('2026-08');
    await db.query(section);
    const after = await snapshot();
    expect(after.length).toBe(before.length + 3);
    const one = async (recordId: string) =>
      (await q('SELECT s.state::text AS state, s.origin::text AS origin, s.legacy, r.open_session, r.worked_minutes, r.regular_minutes, r.additional_minutes FROM attendance_sessions s JOIN attendance_records r ON r.id = s.record_id WHERE s.record_id = $1', [recordId]));
    expect(await one(bToday)).toEqual([{ state: 'legacy_unclosed', origin: 'backfill', legacy: true, open_session: false, worked_minutes: 0, regular_minutes: 0, additional_minutes: 0 }]);
    expect(await one(cClosed)).toEqual([{ state: 'active', origin: 'backfill', legacy: true, open_session: false, worked_minutes: 180, regular_minutes: 180, additional_minutes: 0 }]);
    expect(await one(cLocked)).toEqual([{ state: 'active', origin: 'backfill', legacy: true, open_session: false, worked_minutes: 540, regular_minutes: 420, additional_minutes: 120 }]);
    expect((await q<{ t: string }>("SELECT string_agg(tgenabled::text, '') AS t FROM pg_trigger WHERE tgname IN ('attendance_records_protect', 'attendance_sessions_protect')"))[0].t).toBe('OO');
  });

  const pgDump = findPgTool(PG_BIN, 'pg_dump');
  const pgRestore = findPgTool(PG_BIN, 'pg_restore');
  if (!pgDump || !pgRestore) console.warn('SKIPPED: pg_dump / pg_restore were not found; the round trip does not run (set PG_BIN in this file)');

  it.runIf(Boolean(pgDump && pgRestore))('a pg_dump / pg_restore round trip brings back the sessions, headers and every rule', async () => {
    const parsed = new URL(url());
    const common = ['--no-password', `--host=${parsed.hostname}`, `--port=${parsed.port || '5432'}`, `--username=${decodeURIComponent(parsed.username)}`];
    const env = { ...process.env, PGPASSWORD: decodeURIComponent(parsed.password) };
    const database = decodeURIComponent(parsed.pathname.slice(1));
    const file = join(mkdtempSync(join(tmpdir(), 'aceva-m7-sessions-')), 'copy.dump');

    const shape = async () => {
      const [p] = await q(
        `SELECT (SELECT md5(string_agg(s::text, '|' ORDER BY s.id)) FROM attendance_sessions s) AS sessions,
                (SELECT md5(string_agg(r::text, '|' ORDER BY r.id)) FROM attendance_records r) AS records,
                (SELECT string_agg(tgname || ':' || tgenabled::text, ',' ORDER BY tgname) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid = 'attendance_sessions'::regclass) AS triggers,
                (SELECT string_agg(indexdef, ' | ' ORDER BY indexname) FROM pg_indexes WHERE tablename = 'attendance_sessions') AS indexes,
                (SELECT string_agg(conname || ':' || convalidated::text, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid IN ('attendance_sessions'::regclass, 'attendance_records'::regclass, 'sessions'::regclass)) AS constraints`,
      );
      return p;
    };
    const before = await shape();
    expect(String(before.indexes)).toContain('WHERE ((check_out_at IS NULL) AND (corrected_check_out_at IS NULL) AND (state = \'active\'::attendance_session_state))');
    expect(String(before.constraints)).toContain('sessions_absolute_within_12h:false');

    execFileSync(pgDump!, ['--format=custom', '--no-owner', '--no-privileges', ...common, `--dbname=${database}`, `--file=${file}`], { env, stdio: 'pipe' });
    await db.query('DROP SCHEMA public CASCADE');
    await db.query('CREATE SCHEMA public');
    execFileSync(pgRestore!, ['--no-owner', '--no-privileges', '--single-transaction', '--exit-on-error', ...common, `--dbname=${database}`, file], { env, stdio: 'pipe' });
    expect(await shape()).toEqual(before);

    // The rules work after the restore: a second open session, an overlap and a delete are refused.
    const recordId = recordIds.get(key('B', '2026-10-15'))!;
    await expect(insertSession({ employeeId: B, recordId, day: '2026-10-15', in: pk('2026-10-15', '20:00') })).rejects.toThrow(/overlaps_session/);
    await expect(insertSession({ employeeId: B, recordId, day: '2026-10-15', in: pk('2026-10-15', '20:00'), origin: 'backfill', legacy: true })).rejects.toThrow(/attendance_sessions_one_open/);
    await expect(q('DELETE FROM attendance_sessions WHERE employee_id = $1', [B])).rejects.toThrow(/never deleted/);
  }, 180_000);
});
