# Working hours that run past midnight

December 2026. Written for whoever works on attendance next, and for the person who sets the working hours.

> **Update 17 December 2026: attendance sessions.** Several rules below were replaced when attendance sessions were built
> (see **docs/ATTENDANCE-SESSIONS.md**). In short: check-in is allowed at **any time** (there is no check-in window), a person
> can check in and out **many times a day**, the attendance **work day changes at 12:00 noon** (not at the end of hours),
> nothing is closed at 2:00 AM any more, and a session is closed automatically after more than 30 minutes without activity.
> Overnight working hours themselves (7 PM to 2 AM) still work as described here, and they still decide lateness, absence
> and working days. Each replaced rule is marked **Replaced** below; the old text is kept as history.

## What changed

Working hours can now start in the evening and end the next morning, for example **7:00 PM to 2:00 AM**. Before, the settings
screen refused any end that was earlier than the start ("Working hours cannot end before they start").

In Settings, Working days and hours: choose the start (7:00 PM) and an end that is earlier than the start (2:00 AM). Only the
same time for both is refused. A grey note under the fields says the shift ends the next morning.

Since 17 December 2026 a **new** schedule must also start at or after 12:00 PM (`400 schedule_starts_before_noon`), because the
attendance day changes at noon. Existing schedules are not touched.

## The rule: a shift belongs to the day it starts

* A person who checks in at 1:00 AM on Tuesday is checking in for **Monday's** shift. The day on the attendance record, the
  month table, the late flag and the team board is Monday. (Still true. Since 17 December the reason is the noon work day:
  any check-in from 12:00 PM Monday to 11:59 AM Tuesday belongs to Monday, so a 2:10 AM check-in is Monday too.)
* **Replaced (17 December 2026):** ~~Check-in is open from the start (7:00 PM) to midnight on the shift's day, and from
  midnight to the end (2:00 AM) on the morning after. From 2:00 AM until 7:00 PM it is closed ("Check-in opens at 7:00 PM").~~
  Check-in is now allowed at any time. The official hours are information on the card and still decide lateness.
* Working days are the days the shift **starts**. Friday's shift runs into Saturday morning and is still Friday's.
  Saturday's own evening is a day off. Sunday at 1:00 AM follows a Saturday that was not a working day, so there is no shift to join.
  (A check-in on a day off is now accepted; it counts hours but never changes present or absent counts.)
* Lateness counts from the evening: 7:15 PM is on time with a 15-minute grace, 1:00 AM is 345 minutes late. Only the
  **first** check-in of the work day decides lateness.
* **Replaced (17 December 2026):** ~~A day without a check-out is closed automatically at the end of hours (2:00 AM the next
  morning) and marked "missed check-out". Before 2:00 AM nobody is shown as absent for that night.~~ Nothing is closed at
  2:00 AM. An open session is closed only by a check-out, or automatically after more than 30 minutes without activity (at the
  last activity, counted apart from missed check-outs). Nobody is absent from a work day before it ends at **noon** the next day.
* **Replaced (17 December 2026):** ~~The attendance card and the team board show the shift's own day until it ends (the team
  board shows Monday at 1:00 AM on Tuesday).~~ The card and the team board show the attendance work day, which runs until
  noon: at 1:00 AM or 11:00 AM on Tuesday they still show Monday. The card shows the day of a session that is still open.
* **Replaced (17 December 2026):** ~~A correction takes clock times for the work day: on a 7 PM to 2 AM shift, 1:30 AM is the
  morning after.~~ A correction names one session (or adds one). Typed times are placed on the work day: 12:00 to 23:59 is that
  day, 00:00 to 11:59 is the morning after. The server still checks the order of the times.
* A schedule applies to the days it starts on. A new schedule that starts on a given day does not change the shift that began the
  evening before.

## How it is stored

`work_schedules.end_minute` is the number of minutes after the midnight of the day the shift starts. 7 PM to 2 AM is start 1140,
end 1560. The new database rule (migration `20261216090000_overnight_work_hours`) accepts an end up to 2880, a shift of at most
24 hours, and a grace period shorter than the shift. Ordinary hours (09:00 to 18:00, end 1080) are stored as before.

The API sends `end` as "02:00" and `endsNextDay: true`. The website reads both.

## Known limits

* The rest of the app uses a fixed **company day from 2:00 AM to 2:00 AM** (docs/PLAN.md): the activity timeline and
  summaries, sales numbers and the nightly sales report, tasks "due today", chat, notifications and the home screen show
  the evening and the following night as one day. Activity alerts are still per calendar day. Since 17 December 2026
  attendance uses its own **noon** work day (see the day-boundaries table in docs/ATTENDANCE-SESSIONS.md); the rest stays at
  2:00 AM.
* Leave, holidays and payroll count the day the shift starts. A public holiday on the Tuesday does not cancel Monday's night
  shift.
* A schedule change that starts today applies from today on; the night shift that began yesterday and ends this morning uses the schedule that was in force yesterday.

## Checking it by hand

**Replaced (17 December 2026).** Steps 2 and 4 below describe the old check-in window and the old 2:00 AM close, which no longer
exist. Use the steps in docs/ATTENDANCE-SESSIONS.md, section 15. The old steps, kept as history:

1. Settings, Working days and hours: start 7:00 PM, end 2:00 AM, grace 15, Monday to Friday, starting today. Save with a reason.
2. ~~At 6:59 PM the check-in card says "Check-in opens at 7:00 PM". At 7:00 PM the button opens.~~
3. Check in at 7:20 PM: "5 min late". At 12:30 AM the card still shows the evening's check-in and the Check out button.
4. ~~Do not check out. At 2:00 AM the day closes as "Missed check-out" on the evening's date.~~
5. Ask for a correction of that evening's day: check-in 7:10 PM, check-out 1:30 AM. It is accepted.

Tests: `backend/test/m7-overnight.test.ts` (database), the rules in `backend/src/attendance/attendance-rules.test.ts`,
the website logic in `frontend/src/features/attendance/check-in.test.ts`. The new rules: see the test list in
docs/ATTENDANCE-SESSIONS.md.
