-- Attendance sessions (docs/PLAN-ATTENDANCE-SESSIONS.md 7.3, 7.4): worked minutes per day counted as regular; the rest of
-- the day is additional. Fixed on each day at its first session (attendance_records.regular_threshold_minutes), so a later
-- change never moves an earlier day. Existing schedules get the 7-hour default (420). Additive only.

-- AlterTable
ALTER TABLE "work_schedules" ADD COLUMN     "regular_minutes_per_day" INTEGER NOT NULL DEFAULT 420;

-- Hand-written: one hour to a whole day.
ALTER TABLE "work_schedules" ADD CONSTRAINT "work_schedules_regular_minutes" CHECK ("regular_minutes_per_day" BETWEEN 60 AND 1440);
