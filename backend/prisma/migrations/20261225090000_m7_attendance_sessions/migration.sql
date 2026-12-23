-- Attendance sessions (docs/PLAN-ATTENDANCE-SESSIONS.md, slice 1): many check-ins and check-outs per work day.
-- Creates the attendance_sessions table under the day record (attendance_records = the day header), the day header
-- columns, attendance_corrections.session_id / add_session, sessions.on_the_clock and the 12-hour rule on web sessions,
-- the database rules (one open session per person, no overlap, originals kept, never deleted, locked months, header match),
-- and copies every old day into one session (the backfill). No existing value is changed: the old check_in_at /
-- check_out_at of a day stay as they are (they are the first session's originals).
--
-- All-or-nothing (plan U4). What Prisma 7.10.1 does on PostgreSQL: `prisma migrate deploy` hands the whole migration.sql to
-- the schema engine, which sends it to PostgreSQL as ONE multi-statement script (simple query protocol). PostgreSQL runs
-- such a script as one implicit transaction, so a failing statement already undoes the earlier ones. That is how the
-- engine behaves, not a documented promise, so this file does not rely on it: it opens its own transaction (BEGIN ...
-- COMMIT below). That is safe in every case: run as one script, the explicit transaction makes the file atomic; if a
-- client ever wrapped the file in its own transaction, BEGIN only warns and the work is still committed in one piece; a
-- failure leaves the transaction aborted, so nothing is kept. backend/test/m7-sessions-db.test.ts runs a deliberately
-- failing copy of this file and checks that it leaves nothing behind.
--
-- Short locks on busy tables: `lock_timeout` makes a statement that waits more than 5 seconds for a table lock fail (the
-- whole file then rolls back) instead of queueing every request behind it. Prisma remembers the failed run and refuses to
-- continue (P3009) until `prisma migrate resolve --rolled-back 20261225090000_m7_attendance_sessions`; then run the
-- deploy again (docs/PLAN-ATTENDANCE-SESSIONS.md section 15). The web sessions
-- table is read on every request, so its two changes (on_the_clock and the 12-hour rule) are made LAST, just before
-- COMMIT: its exclusive lock is then held only for the last moments of the transaction, not during the backfill.
--
-- Old days were only checked on their ORIGINAL times, so an old corrected day may have an effective check-out before its
-- effective check-in (for example a corrected check-in later than the automatic 2:00 AM check-out). Such a day must not
-- stop the migration: the effective-order rule does not apply to backfilled (legacy) rows, and the backfill never stores
-- negative minutes (it counts 0 for such a day).
--
-- Live data is never read to write this file (decision D4). The backfill handles any number of old open days (U1) and old
-- overlapping corrected days (U2) without failing: see the comments in the backfill section.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "attendance_session_origin" AS ENUM ('live', 'correction', 'backfill');

-- CreateEnum
CREATE TYPE "attendance_session_close_reason" AS ENUM ('manual', 'idle', 'end_of_hours', 'correction');

-- CreateEnum
CREATE TYPE "attendance_session_state" AS ENUM ('active', 'legacy_unclosed');

-- AlterTable
ALTER TABLE "attendance_corrections" ADD COLUMN     "add_session" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "session_id" UUID;

-- AlterTable
ALTER TABLE "attendance_records" ADD COLUMN     "additional_minutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "auto_checkout_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "first_in_at" TIMESTAMPTZ(3),
ADD COLUMN     "last_out_at" TIMESTAMPTZ(3),
ADD COLUMN     "open_session" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "regular_minutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "regular_threshold_minutes" INTEGER,
ADD COLUMN     "worked_minutes" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "attendance_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "employee_id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "work_date" DATE NOT NULL,
    "check_in_at" TIMESTAMPTZ(3),
    "check_out_at" TIMESTAMPTZ(3),
    "corrected_check_in_at" TIMESTAMPTZ(3),
    "corrected_check_out_at" TIMESTAMPTZ(3),
    "check_in_ip" TEXT,
    "check_out_ip" TEXT,
    "origin" "attendance_session_origin" NOT NULL,
    "close_reason" "attendance_session_close_reason",
    "state" "attendance_session_state" NOT NULL DEFAULT 'active',
    "legacy" BOOLEAN NOT NULL DEFAULT false,
    "last_activity_at" TIMESTAMPTZ(3),
    "auto_closed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "attendance_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "attendance_corrections_session_id_idx" ON "attendance_corrections"("session_id");

-- CreateIndex
CREATE INDEX "attendance_sessions_employee_id_work_date_idx" ON "attendance_sessions"("employee_id", "work_date");

-- CreateIndex
CREATE INDEX "attendance_sessions_record_id_idx" ON "attendance_sessions"("record_id");

-- AddForeignKey
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "attendance_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "attendance_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---- Hand-written: value rules ---------------------------------------------
-- Check-out never before check-in: the originals, and the effective times (corrected, else original). The effective
-- rule does not apply to backfilled (legacy) rows: old days were only checked on their originals (see the top).
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_order" CHECK ("check_out_at" IS NULL OR "check_in_at" IS NULL OR "check_out_at" >= "check_in_at");
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_effective_order" CHECK (
  "legacy"
  OR COALESCE("corrected_check_out_at", "check_out_at") IS NULL
  OR COALESCE("corrected_check_in_at", "check_in_at") IS NULL
  OR COALESCE("corrected_check_out_at", "check_out_at") >= COALESCE("corrected_check_in_at", "check_in_at"));
-- Only a session added by a correction may have no original check-in, and such a session has a corrected check-in.
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_check_in" CHECK ("check_in_at" IS NOT NULL OR "origin" = 'correction');
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_correction_times" CHECK ("origin" <> 'correction' OR "corrected_check_in_at" IS NOT NULL);

-- Day header totals: whole minutes, never negative, and regular + additional is always the day's total.
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_minutes" CHECK (
  "worked_minutes" >= 0 AND "regular_minutes" >= 0 AND "additional_minutes" >= 0 AND "auto_checkout_count" >= 0
  AND "regular_minutes" + "additional_minutes" = "worked_minutes"
  AND ("regular_threshold_minutes" IS NULL OR "regular_threshold_minutes" BETWEEN 60 AND 1440));

-- One open session per person (legacy_unclosed rows are old days with no check-out and do not count, U1).
CREATE UNIQUE INDEX "attendance_sessions_one_open" ON "attendance_sessions" ("employee_id")
  WHERE "check_out_at" IS NULL AND "corrected_check_out_at" IS NULL AND "state" = 'active';

-- ---- Hand-written: originals kept, never deleted, locked months, header match ----
CREATE FUNCTION "protect_attendance_session"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  header_employee uuid;
  header_day date;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'attendance sessions are never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM attendance_periods p WHERE p.month = to_char(NEW.work_date, 'YYYY-MM')) THEN
    RAISE EXCEPTION 'attendance for % is locked (period_locked)', to_char(NEW.work_date, 'YYYY-MM') USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.employee_id <> NEW.employee_id OR OLD.work_date <> NEW.work_date OR OLD.record_id <> NEW.record_id THEN
      RAISE EXCEPTION 'the person, work day and day record of an attendance session cannot change' USING ERRCODE = 'P0001';
    END IF;
    IF (OLD.check_in_at IS NOT NULL AND NEW.check_in_at IS DISTINCT FROM OLD.check_in_at)
       OR (OLD.check_out_at IS NOT NULL AND NEW.check_out_at IS DISTINCT FROM OLD.check_out_at) THEN
      RAISE EXCEPTION 'the original check-in and check-out times are kept and cannot be changed' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    -- INSERT: the session belongs to its day record's person and work day (none of the three can change afterwards).
    SELECT r.employee_id, r.work_date INTO header_employee, header_day FROM attendance_records r WHERE r.id = NEW.record_id;
    IF FOUND AND (header_employee <> NEW.employee_id OR header_day <> NEW.work_date) THEN
      RAISE EXCEPTION 'an attendance session must have the same person and work day as its day record' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "attendance_sessions_protect" BEFORE INSERT OR UPDATE OR DELETE ON "attendance_sessions"
  FOR EACH ROW EXECUTE FUNCTION "protect_attendance_session"();

-- ---- Backfill: one session per old day -------------------------------------
-- The text between the BEGIN/END lines is run again, as it is, by backend/test/m7-sessions-db.test.ts. It is idempotent:
-- it only reads days that have no session yet, and never makes a second open session for a person.
-- Rules:
--   * a day with an effective check-in (corrected, else original) gets one session with the day's originals and corrected
--     values, legacy = true, origin 'backfill' (or 'correction' when the day was created by a correction and has no
--     original check-in: the database allows a missing original check-in only for that origin);
--   * close_reason: 'end_of_hours' when the old 2:00 AM job closed it (missed_checkout, no corrected check-out), 'manual'
--     when the day has an effective check-out, none while open;
--   * a day with an effective check-in and NO effective check-out (U1): the newest one per person whose work date is today
--     or yesterday (Pakistan calendar) stays 'active', the one open session; every other one becomes 'legacy_unclosed'
--     (no hours, no end time invented, shown for correction);
--   * the day header of each such day: first in, last out, open now, worked minutes (effective out - in, rounded down
--     once, never below 0; 0 while open or legacy_unclosed), threshold 420, regular / additional split at 420, no automatic check-outs;
--   * a day with no effective check-in gets no session and its header keeps the defaults.
-- The day record's trigger refuses every change in a locked month, and the session trigger refuses every insert there, so
-- both are switched off for this section only (inside this transaction; the header and the copied session hold the same
-- values the locked day already had, nothing of the locked month changes in meaning).
-- BEGIN ATTENDANCE SESSIONS BACKFILL
ALTER TABLE "attendance_records" DISABLE TRIGGER "attendance_records_protect";
ALTER TABLE "attendance_sessions" DISABLE TRIGGER "attendance_sessions_protect";

WITH src AS (
  SELECT r.id, r.employee_id, r.work_date, r.check_in_at, r.check_out_at, r.corrected_check_in_at, r.corrected_check_out_at,
         r.check_in_ip, r.check_out_ip, r.missed_checkout, r.auto_closed_at, r.created_at, r.created_by,
         COALESCE(r.corrected_check_in_at, r.check_in_at) AS eff_in,
         COALESCE(r.corrected_check_out_at, r.check_out_at) AS eff_out
  FROM attendance_records r
  WHERE COALESCE(r.corrected_check_in_at, r.check_in_at) IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM attendance_sessions x WHERE x.record_id = r.id)
),
keep_open AS (
  SELECT DISTINCT ON (s.employee_id) s.id
  FROM src s
  WHERE s.eff_out IS NULL
    AND s.work_date >= ((now() AT TIME ZONE 'Asia/Karachi')::date - 1)
    AND NOT EXISTS (
      SELECT 1 FROM attendance_sessions o
      WHERE o.employee_id = s.employee_id AND o.state = 'active' AND o.check_out_at IS NULL AND o.corrected_check_out_at IS NULL)
  ORDER BY s.employee_id, s.work_date DESC
),
copied AS (
  INSERT INTO attendance_sessions (
    employee_id, record_id, work_date, check_in_at, check_out_at, corrected_check_in_at, corrected_check_out_at,
    check_in_ip, check_out_ip, origin, close_reason, state, legacy, auto_closed_at, created_at, created_by, updated_at)
  SELECT s.employee_id, s.id, s.work_date, s.check_in_at, s.check_out_at, s.corrected_check_in_at, s.corrected_check_out_at,
         s.check_in_ip, s.check_out_ip,
         (CASE WHEN s.check_in_at IS NULL THEN 'correction' ELSE 'backfill' END)::attendance_session_origin,
         (CASE WHEN s.eff_out IS NULL THEN NULL
               WHEN s.missed_checkout AND s.corrected_check_out_at IS NULL THEN 'end_of_hours'
               ELSE 'manual' END)::attendance_session_close_reason,
         (CASE WHEN s.eff_out IS NULL AND s.id NOT IN (SELECT k.id FROM keep_open k) THEN 'legacy_unclosed'
               ELSE 'active' END)::attendance_session_state,
         true, s.auto_closed_at, s.created_at, s.created_by, CURRENT_TIMESTAMP
  FROM src s
  RETURNING record_id, state
),
totals AS (
  SELECT c.record_id, c.state, s.eff_in, s.eff_out,
         (CASE WHEN s.eff_out IS NULL THEN 0
               -- never negative: an old corrected day may end before it starts (see the top of the file)
               ELSE GREATEST(0, floor(extract(epoch FROM (s.eff_out - s.eff_in)) / 60))::integer END) AS worked
  FROM copied c JOIN src s ON s.id = c.record_id
)
UPDATE attendance_records r
SET first_in_at = t.eff_in,
    last_out_at = t.eff_out,
    open_session = (t.eff_out IS NULL AND t.state = 'active'),
    worked_minutes = t.worked,
    regular_minutes = LEAST(t.worked, 420),
    additional_minutes = t.worked - LEAST(t.worked, 420),
    regular_threshold_minutes = 420,
    auto_checkout_count = 0
FROM totals t
WHERE r.id = t.record_id;

ALTER TABLE "attendance_sessions" ENABLE TRIGGER "attendance_sessions_protect";
ALTER TABLE "attendance_records" ENABLE TRIGGER "attendance_records_protect";
-- END ATTENDANCE SESSIONS BACKFILL

-- ---- Hand-written: no overlapping sessions (created AFTER the backfill, U2) ----
-- Effective range [check-in, check-out), corrected else original; an open session runs to infinity. Half-open, so
-- back-to-back (out = next in) is allowed. legacy_unclosed rows are ignored on both sides. Rows inserted by the backfill
-- (legacy) are not checked, so old overlapping corrected days cannot stop it; every later insert and every change of an
-- effective range or state is checked against all active rows of the person. A per-person transaction lock makes two
-- writers for one person wait for each other, so both cannot pass the check at the same time. No extension is needed (U3).
-- A range that only gets shorter is always accepted: it cannot create an overlap, and an open backfilled day that already
-- overlaps an old corrected day must still be closable (the check-out and the idle close).
CREATE FUNCTION "attendance_sessions_no_overlap"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  new_from timestamptz;
  new_to timestamptz;
BEGIN
  IF NEW.state <> 'active' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND (NEW.origin = 'backfill' OR NEW.legacy) THEN
    RETURN NEW;
  END IF;
  new_from := COALESCE(NEW.corrected_check_in_at, NEW.check_in_at);
  new_to := COALESCE(NEW.corrected_check_out_at, NEW.check_out_at, 'infinity'::timestamptz);
  IF TG_OP = 'UPDATE' AND OLD.state = NEW.state
     AND COALESCE(OLD.corrected_check_in_at, OLD.check_in_at) IS NOT DISTINCT FROM new_from
     AND COALESCE(OLD.corrected_check_out_at, OLD.check_out_at, 'infinity'::timestamptz) IS NOT DISTINCT FROM new_to THEN
    RETURN NEW; -- the range did not change, so no new overlap is possible
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(NEW.employee_id::text));
  IF TG_OP = 'UPDATE' AND OLD.state = NEW.state
     AND new_from >= COALESCE(OLD.corrected_check_in_at, OLD.check_in_at)
     AND new_to <= COALESCE(OLD.corrected_check_out_at, OLD.check_out_at, 'infinity'::timestamptz) THEN
    RETURN NEW; -- the range only got shorter
  END IF;
  IF EXISTS (
    SELECT 1 FROM attendance_sessions o
    WHERE o.employee_id = NEW.employee_id
      AND o.id <> NEW.id
      AND o.state = 'active'
      AND COALESCE(o.corrected_check_in_at, o.check_in_at) < new_to
      AND COALESCE(o.corrected_check_out_at, o.check_out_at, 'infinity'::timestamptz) > new_from) THEN
    RAISE EXCEPTION 'attendance sessions overlap (overlaps_session)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "attendance_sessions_no_overlap" BEFORE INSERT OR UPDATE ON "attendance_sessions"
  FOR EACH ROW EXECUTE FUNCTION "attendance_sessions_no_overlap"();

-- ---- Web sessions, last (short lock, see the top) ------------------------------
-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "on_the_clock" BOOLEAN NOT NULL DEFAULT false;

-- A web session never lasts more than 12 hours (plan 7.7, D2). NOT VALID: enforced for every new row and every changed
-- row, but the rows already stored are not checked, because live data may not be inspected before the deploy (D4, U5).
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_absolute_within_12h" CHECK ("absolute_expires_at" <= "created_at" + interval '12 hours') NOT VALID;

COMMIT;
