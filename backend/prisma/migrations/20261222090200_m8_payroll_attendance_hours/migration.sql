-- Attendance sessions (docs/PLAN-ATTENDANCE-SESSIONS.md 7.11): the month's regular and additional minutes and automatic
-- check-outs, copied onto a payroll line when the run is calculated. Information only: no money is computed from them.
-- Nullable: lines calculated before this change (and every approved line) stay empty and show "not recorded".
-- Additive only. Adding columns and a CHECK does not fire the payroll_lines_protect row trigger (approved runs never
-- change): the existing rows get NULL, which the CHECK accepts, and only lines of draft or calculated runs are written later.

-- AlterTable
ALTER TABLE "payroll_lines" ADD COLUMN     "additional_minutes" INTEGER,
ADD COLUMN     "auto_checkouts" INTEGER,
ADD COLUMN     "regular_minutes" INTEGER;

-- Hand-written: never negative.
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_attendance_hours" CHECK (
  ("regular_minutes" IS NULL OR "regular_minutes" >= 0)
  AND ("additional_minutes" IS NULL OR "additional_minutes" >= 0)
  AND ("auto_checkouts" IS NULL OR "auto_checkouts" >= 0));
