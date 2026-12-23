-- Attendance sessions (docs/PLAN-ATTENDANCE-SESSIONS.md 7.11): the month's regular and additional minutes and automatic
-- check-outs, copied onto a payroll line when the fixed salary payroll month is opened, refreshed or locked (the figures as at
-- the lock). Information only: no money is computed from them.
-- Nullable: lines made before this change (and every locked line) stay empty and show "not recorded".
-- Additive only. Adding columns and a CHECK does not fire the payroll_lines row trigger (locked months never change): the
-- existing rows get NULL, which the CHECK accepts, and only lines of open (draft or calculated) months are written later.

-- AlterTable
ALTER TABLE "payroll_lines" ADD COLUMN     "additional_minutes" INTEGER,
ADD COLUMN     "auto_checkouts" INTEGER,
ADD COLUMN     "regular_minutes" INTEGER;

-- Hand-written: never negative.
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_attendance_hours" CHECK (
  ("regular_minutes" IS NULL OR "regular_minutes" >= 0)
  AND ("additional_minutes" IS NULL OR "additional_minutes" >= 0)
  AND ("auto_checkouts" IS NULL OR "auto_checkouts" >= 0));
