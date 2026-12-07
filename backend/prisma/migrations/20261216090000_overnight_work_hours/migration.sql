-- Working hours may run past midnight, for example 7 PM to 2 AM (a company that works nights).
--
-- "end_minute" counts from the midnight of the day the shift STARTS, so the shift 7 PM to 2 AM is start 1140 and end 1560, and a shift
-- belongs to the day it starts. This only RELAXES one rule: the end may now be up to 2880 (the second midnight), but never more than 24
-- hours after the start. Every schedule saved before (end after start, end at most 1440) still satisfies it, so no row changes.

ALTER TABLE "work_schedules" DROP CONSTRAINT "work_schedules_hours";

ALTER TABLE "work_schedules" ADD CONSTRAINT "work_schedules_hours" CHECK (
  "start_minute" >= 0 AND "start_minute" < 1440
  AND "end_minute" > "start_minute" AND "end_minute" <= 2880 AND ("end_minute" - "start_minute") <= 1440
  AND "grace_minutes" >= 0 AND "grace_minutes" < ("end_minute" - "start_minute")
);
