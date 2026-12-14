# Plan: the company day changes at 2:00 AM

December 2026. Branch `tools-integration`. For the project owner.

## Goal

Work runs 7 PM to 2 AM Pakistan time (Asia/Karachi, UTC+5, no daylight saving). Every screen should treat the day as
changing at **2:00 AM**, not at midnight: at 1 AM on the 11th, "today" is still the 10th. The server's own idea of "today" for
the same things must move with the screens, or the two will disagree (for example, the screen offers the 10th and the
server says that day is closed).

## Already done (uncommitted, built on here)

* `packages/contracts/src/shared.ts`: `PAKISTAN_UTC_OFFSET_MS`, `COMPANY_DAY_CHANGES_AT_HOUR = 2`.
* `backend/src/auth/session/session-limits.ts`: everyone is signed out at 2:00 AM.
* `frontend/src/lib/dates.ts`: `companyDayNumber`, `isSameCompanyDay`, `companyDayDate`.
* `frontend/src/features/comms/logic.ts` (+ tests): chat day dividers, Today/Yesterday (also the meetings list), conversation times.

## Assumptions

1. The company day is a **fixed rule**: 2:00 AM to 2:00 AM Pakistan time, every day of the week, working day or not.
2. Everyone works in Pakistan, but a browser's own time zone must not matter (some screens today use the browser's
   midnight through date-fns `isToday`, `isSameDay`, `startOfDay` and `isoDay`).
3. The live site runs with `NEXT_PUBLIC_API_MODE=live` (frontend/.env.local). Mock mode is the demo only.
4. Attendance keeps its own rule ("a shift belongs to the day it starts", from the work schedule in Settings, see
   docs/OVERNIGHT-WORKING-HOURS.md). With hours 7 PM to 2 AM the two rules give the same day.
5. Records with legal or accounting meaning keep the **calendar** date unless the owner says otherwise (see Open questions).
6. Backend tests that use the database run against the local `aceva_dev` database only, never Supabase.

## Decisions (owner, 11 December 2026)

1. **Fixed 2:00 AM** for the company day. Attendance keeps following its own schedule; Settings shows a note when the
   schedule's end is not 2:00 AM.
2. **Record dates keep the calendar date** (Pakistan calendar, not UTC and not the browser's): invoices, payments, bank and
   ledger entries, payroll paid-on, exchange rates, joining and leaving dates. Only the UTC bugs are fixed.
3. **Months: work measures move, money stays calendar.** Sales "this month", sales targets and performance scorecards use
   the company month; payroll, commission payroll month, accounting periods, finance month-to-date and billing stay calendar.
4. **Stored daily history: the start date is the day the change is deployed.** Days before it keep midnight to midnight;
   the start day runs 26 hours (midnight to 2 AM the next morning).
5. Demo (mock) mode follows the rule only where it shares a helper with the live screens (default, not objected to).
6. The meetings week view shows the evening working hours (default, not objected to): 8 AM to 2 AM.
7. Everyone uses the app in Pakistan time. "Today" never depends on the browser's time zone, but date and time inputs
   (for example a task deadline typed in the form) are still read in the browser's own zone, as before.
8. Overdue task reminders stay one per task per 24 hours (their per-day job keys stay calendar days): changing the key
   would make the first notice after the deploy collide with the one just sent and stop the chain.

The original questions and recommendations are kept below for the record.

## Open questions (answered above)

1. **Fixed 2 AM, or follow the working hours in Settings?** Recommendation: fixed 2 AM (the constant that exists now).
   Following Settings breaks in three ways: a day-time schedule (9 AM to 6 PM) would move the day change to 6 PM; a non-working
   day has no shift, so no end time; a schedule change part-way through the month would move the boundary of days that
   are already stored. If you want it adjustable later, make it one company-wide setting ("the day changes at"), separate
   from the attendance schedule. **What should happen if the attendance hours are changed to end at, say, 3 AM?** Proposed:
   attendance follows its schedule as today, everything else stays at 2 AM, and Settings shows a note when the two differ.
2. **Record dates (invoices, payments, bank and ledger entries, payroll paid-on, exchange rates, joining and leaving
   dates): move them to the 2 AM day?** Recommendation: **no**. A bank, a customer and the tax office read the calendar
   date: a transfer made at 1 AM on the 11th is dated the 11th on the bank statement, and reconciliation matches on it.
   The form still lets the person pick the 10th; only the default stays the calendar date. (Separately, several of these
   screens use the UTC date, which is wrong from midnight to 5 AM; slice 8 fixes that whatever you decide.)
3. **Month boundaries at 1 AM on the 1st.** Recommendation: **work measures move** (sales "this month", sales targets,
   performance scorecards: work done between midnight and 2 AM on the 1st counts for the month that is ending, and the
   monthly scorecard job moves from 00:10 to 02:10); **money months stay calendar** (payroll month, commission payroll month,
   accounting periods, finance month-to-date, billing usage month). Do you agree?
4. **History.** Activity daily summaries and sales daily reports are stored once and never changed. Recommendation: pick a
   start date; days before it keep their midnight-to-midnight numbers, the start day runs from midnight to 2 AM the next
   morning (26 hours, so nothing is lost or counted twice), and every day after it is 2 AM to 2 AM. Do you agree, and which
   date?
5. **Does demo (mock) mode matter?** Recommendation: change mock code only where it shares a helper with the live screens
   (free), and not rewrite the mock "server" rules in `features/*/api.ts`, `mocks/seed/*`, `lib/auth/session.ts`.
6. **The meetings week view shows 8 AM to 6 PM only** ("Working hours 8 AM to 6 PM, Monday to Friday"), so evening meetings
   are not drawn at all. Change it to the real hours (for example noon to 2 AM) as part of slice 2, or leave it?
7. **Activity alert "login outside working hours"** defaults to 20:00 to 07:00, which flags every evening sign-in on a
   7 PM shift. Not a day-change issue, but worth changing in Settings (no code needed). Noted only.

## Feasibility verdict

**FEASIBLE WITH CHANGES.** No paid services, keys or third-party approval. The rule is simple arithmetic (UTC+5, no
daylight saving, minus 2 hours), and the sales tool data (Apollo, mail) is stored as exact instants, so it can be counted
by any day window. The changes: use the fixed 2 AM rule (not the Settings schedule), keep record dates and money months on
the calendar, use a start date for stored daily history, and move each screen together with its server rule in the same
slice. Roughly 6 to 8 working days.

## Risks and mitigations

| # | Risk | Mitigation |
|---|------|------------|
| 1 | **Screen and server disagree.** The server checks the days the screen sends: the daily sales log ("today or yesterday"), the next-step date ("not in the past"), the activity timeline day, targets "from today". Moving only one side gives errors at 1 AM. | Each group's server rule and screens move in the same slice; a test on each side uses the same instant (`2026-12-11T01:00:00+05:00`). |
| 2 | **Night jobs run in the middle of the shift.** The sales daily report runs at 00:30 for the day "just ended" (it builds the 10th while people are still working on it), commission reconciliation at 01:00, the monthly scorecard at 00:10, repeating tasks at 00:05. Jobs already in `scheduled_jobs` keep their old run time after deploy. | Move day-closing jobs to after 2 AM (report 02:30, scorecard 02:10); `buildDay` refuses a day whose company day is not over yet (as the activity summary already does), so an old 00:30 row does nothing harmful and the next run picks the day up (the report already catches up 7 days). |
| 3 | **Stored daily rows change meaning** (activity summaries, sales daily reports are insert-only). | Start date (open question 4), with tests for the day before, the start day (26 h) and the day after. |
| 4 | **Month totals for money** move if the month rule is applied everywhere. | Only work measures move; payroll, commission payroll month, ledger and billing stay calendar (open question 3). |
| 5 | **Attendance and the company day differ** if the schedule end is not 2 AM. | Attendance screens show the server's work day, never compute their own; Settings note when the end is not 2:00 AM (slice 7). |
| 6 | **Tests pass only in Pakistan.** date-fns `isToday`/`startOfDay` and `isoDay` use the computer's time zone. | Tests build instants with an explicit `+05:00`, pass `now` in, and the helpers never read the local zone. Each slice's tests are also run once with `TZ=America/New_York` and once with `TZ=UTC`. |

## Classification of every site

Live = used by the live site. Mock = demo only (`features/*/api.ts` mock half, `mocks/`, mock branches).

**(a) "What is today" for display, grouping, highlighting, defaults: follow the 2 AM day**

| Where | What | Live/Mock | Slice |
|---|---|---|---|
| `components/shared/month-calendar.tsx:87` | today highlight | Live | 2 |
| `features/home/components/home-screen.tsx:51,57,58` | holiday of today, date line, greeting (`lib/dates.ts greeting` uses the browser hour; 1 AM says "Good morning") | Live | 2 |
| `features/system/components/notifications-screen.tsx:50-58` | its own Today/Yesterday | Live | 2 |
| `features/comms/components/meetings-screen.tsx:179-229` | week view today column, "now" line, which column a meeting goes in | Live | 2 |
| `features/tasks/components/task-views.tsx:100-101` | "Due today" / "This week" groups | Live | 2 |
| `lib/dates.ts dueInfo` | "Today 1:30 AM" vs "Tomorrow" chip; `addWorkingDays` start day | Live | 2 |
| `features/access/components/stand-ins-panel.tsx:132` + backend `stand-ins.service.ts:58`, `approvals.service.ts:29` | stand-in "from" default; server uses the **UTC** date (wrong from midnight to 5 AM) | Live | 3 |
| backend `tasks/task-approvals.provider.ts:111`, `task-workflow.service.ts:130` | stand-ins in force "today" when routing reviews | Live | 3 |
| backend `tasks/task-reminders.service.ts:151`, `rules/auto-reminders.ts:22` | overdue reminder "once per day" | Live | 3 |
| backend `tasks/rules/task-deadlines.ts:102,117` | suggested deadline counted from "today" | Live | 3 |
| `features/sales/components/performance-live.tsx:48,142,528,554`, `lead-actions.tsx:44,50,212`, `follow-up-dialog.tsx:43`, `reports-screen.tsx:91`, `sales/live-api.ts:282` | today's progress and log, next-step and follow-up minimum date, targets "from" default, report picker | Live | 4 |
| backend `sales/sales-metrics.service.ts:29,168`, `sales-dashboard.service.ts:46,100,130`, `sales-daily-log.service.ts:68,188`, `sales-targets.service.ts:43,54,69`, `deals.service.ts:101,164,329,511`, `integrations/tool-activity.service.ts:85` | day window of the sales counts (midnight to midnight now), today's progress, the log's "today or yesterday", "not in the past" checks | Live | 4 |
| backend `sales/sales-daily-report.service.ts:24,70` | nightly report at 00:30 for the day "just ended" | Live | 5 |
| `features/activity/components/timeline-panel.tsx:29,41`, `reports-panel.tsx:34,85`, `search-panel.tsx:31,77`, `my-activity-panel.tsx:77` | default day and "max" day | Live | 6 |
| backend `activity/rules/activity-time.ts:29-37` (`pakistanDay`, `dayWindow`), `activity-summary.service.ts:149,199`, `activity.service.ts:281,314,333,346` | the activity day window, today's live summary, the nightly summary job time | Live | 6 |
| `features/system/api.ts:140`, `mocks/seed/system.ts:194` | audit check time, already shifted before 2 AM | Mock | none |
| `features/activity/api.ts:270`, `mocks/seed/activity.ts:194`, `features/sales/api.ts:113,925` | demo "today" | Mock | 9 (only if Q5 = yes) |

**(b) Records with legal or accounting meaning: recommend keep the calendar date (Q2), but fix the UTC date bugs**

| Where | What | Live/Mock |
|---|---|---|
| `features/billing/components/invoice-editor.tsx:83`, `invoice-detail.tsx:494`; backend `billing/billing.service.ts:90,148,380,654,882` | invoice issue date, payment date default | Live |
| `features/billing/logic.ts:66,102`, `billing/live-api.ts:21,294`, `subscription-forms.tsx:66`; backend `billing/subscriptions.service.ts:53,226,261`, `billing-daily.service.ts` (09:00 job) | due dates, days until due, renewals, usage reading date (customer emails use these dates) | Live |
| `features/ledger/components/banking-screen.tsx:231`, `ledger/live-api.ts:423` (**UTC date**: a bill paid at 1 AM is dated the day before, and from 2 to 5 AM too); backend `finance/journal.service.ts:93,417` | bank and ledger entry dates | Live |
| `features/payroll/components/run-detail.tsx:415`; backend `payroll/payroll-runs.service.ts:372`, `advances.service.ts:52`, `tax-slabs.service.ts:51` | payroll paid-on, advance entry date, tax slab in force | Live |
| `features/system/components/settings-sections-control.tsx:121` (**UTC**), `features/sales/components/commission-live.tsx:245`; backend `sales-commission.service.ts:191,259,386,400` | exchange-rate date, commission rule "from", commission paid-on | Live |
| `features/people/components/onboarding-wizard.tsx:85`; backend `people/leaving-rules.ts` (own offset), `joining.service.ts`, `offboarding.service.ts` | joining and leaving dates | Live |
| `features/analysis/components/sheet-screen.tsx:219` (**UTC**) | date in an export file name | Live |
| backend `integrations/mail-stats.ts`, `mailboxes.service.ts:58,186`, `integration-alerts.service.ts:174`, `sync.service.ts` | mailbox sends "today" against the provider's daily limit (the provider resets by its own calendar) | Live, unchanged |

**(c) Month boundaries ("this month" at 1 AM on the 1st)**

| Where | Proposed (Q3) |
|---|---|
| backend `sales-dashboard.service.ts:52,92`, `sales-targets.service.ts:49,91`, `sales-metrics.service.ts:31 monthRange`; frontend `performance-live.tsx:469`, `sales/live-api.ts:392`, `sales/logic.ts:249` | move: company month |
| backend `performance/rules/perf-month.ts` (`monthOf`, `monthWindow`, scorecard job at 00:10) | move: company month, job at 02:10 |
| `features/attendance/components/team-attendance.tsx:99` | follows the server's work day (slice 7) |
| backend `payroll-runs.service.ts:104`, `sales-commission.service.ts:529,592` (commission payroll month); frontend `payroll/advances-screen.tsx:154`, `runs-overview.tsx:64` | keep calendar |
| backend `finance/periods.service.ts:94`; frontend `analysis/live-finance.ts:23-90`, `billing/subscription-forms.tsx:297` | keep calendar (but use the Pakistan calendar, not the browser's) |
| `features/performance/api.ts:116`, `features/billing/api.ts:98`, `features/sales/api.ts:820,899` | Mock |

**(d) Moments: unchanged**

Task overdue (`backend/src/tasks/rules/task-status.ts:155 isOverdue`, deadline instant), meeting "is past", session limits,
idle limits, "3 hours ago", `assign-task-sheet.tsx:31` (a date and time input), repeating-task times
(`task-repeat.ts`; the 00:05 creation job may stay, see slice 3), lead archive at 02:00, follow-up reminders and billing
runs at 09:00, commission reconciliation at 01:00 (idempotent, not tied to a day's end), `sales-metrics.service.ts:176`
(tool connected before a day).

**(e) Already shift-aware (attendance): keep consistent**

The server decides the work day (`attendance-rules.ts shiftNow`, `attendance.service.ts`, `corrections.service.ts`,
`leave.service.ts`, `attendance-settings.service.ts`), and the live check-in card already shows the server's day
(`check-in-state.ts`). Not yet consistent on screen: `my-attendance.tsx:48`, `day-sheet.tsx:56` (isPast),
`team-attendance.tsx:99`, `leave-screen.tsx:65` (**UTC**), `request-leave-sheet.tsx:25`, `leave-request-card.tsx:57`
(fallback only), `settings-sections-work.tsx:161` (**UTC**, holiday "past"). Mock only: `attendance/api.ts`,
`attendance/logic.ts`, mock branches of `check-in-state.ts`, `lib/auth/session.ts:149,163`. Rule: attendance screens
never compute "today"; they show the server's work day (`TodayResponse.date`). Leave and schedule start dates keep the
server's calendar rule (a leave cannot start on a shift that has already begun).

## Scope

**Must**
1. One shared rule for the company day and month, used by the web app and the server (no new private offsets).
2. Display screens (slice 2) follow the 2 AM day.
3. Tasks, approvals and stand-ins "today" on the server follow the 2 AM day; the UTC date bugs there are fixed.
4. Sales day: counts, today's progress, the daily log, date checks, and the nightly report follow the 2 AM day, screen and
   server together.
5. Activity day: timeline, summaries, reports follow the 2 AM day, with a start date for stored history.
6. Attendance screens show the server's work day.
7. UTC date bugs in record screens fixed (calendar Pakistan date).

**Should**
* Work-measure months (sales, performance) follow the company month (if Q3 = yes).
* Settings note when the attendance end is not 2:00 AM.
* Meetings week view shows the real working hours (if Q6 = yes).
* Update docs/OVERNIGHT-WORKING-HOURS.md "Known limits".

**Could**
* A test that fails when new code uses `isoDay(new Date())`, `toISOString().slice(0, 10)` or date-fns `isToday` outside `lib/dates.ts`.
* Mock mode follows the 2 AM day (Q5).
* The day-change hour as a company-wide setting.

## Acceptance criteria (Must)

All instants are written with `+05:00`. "Today" means the value the code shows or uses as today.

* **AC1 (shared rule).** `companyDayOf(2026-12-11T01:59:59+05:00)` is `2026-12-10`; `02:00:00+05:00` is `2026-12-11`;
  `2027-01-01T01:30+05:00` gives day `2026-12-31` and company month `2026-12`; `companyDayStart("2026-12-10")` is
  `2026-12-10T02:00:00+05:00`, and its end is `2026-12-11T02:00:00+05:00`. Same results with `TZ=UTC`,
  `TZ=Asia/Karachi` and `TZ=America/New_York`.
* **AC2 (display).** At `2026-12-11T01:00+05:00`: the month calendar highlights the 10th; the notifications list labels a
  notification from `2026-12-10T20:00+05:00` "Today" and one from `2026-12-09T23:00+05:00` "Yesterday"; a task due
  `2026-12-11T01:30+05:00` is in "Due today" and its chip says "Today 1:30 AM"; the meetings week view marks the 10th and
  puts a meeting at `2026-12-11T00:30+05:00` in the 10th's column; the home screen shows the 10th's holiday (if any) and
  "Good evening".
* **AC3 (tasks, stand-ins).** At `2026-12-11T01:00+05:00` a stand-in that ends on the 10th still covers reviews; creating
  a stand-in that ends on the 10th is accepted at that moment and refused at `2026-12-11T02:00+05:00`. At
  `2026-12-11T03:00+05:00` a stand-in ending on the 10th is refused (today the UTC date wrongly accepts it). An overdue task
  gets one overdue reminder between `2026-12-10T02:00+05:00` and `2026-12-11T01:59+05:00`.
* **AC4 (sales day).** A lead added at `2026-12-11T01:00+05:00` counts for the 10th in today's progress and the daily
  report. At that moment `PUT /sales/daily-logs/2026-12-10` is accepted and `PUT /sales/daily-logs/2026-12-11` is refused
  ("log_in_future"); the screen's "today" is the 10th. A next-step date of the 10th is accepted at 1 AM on the 11th and
  refused at 2 AM. Two "email sent" records at 11 PM on the 10th and 1 AM on the 11th count as the same day (the SQL in
  `sales-metrics.service.ts:168`).
* **AC5 (sales report job).** The report of the 10th is built at `2026-12-11T02:30+05:00`, and contains the 1 AM work.
  A job row left at 00:30 builds nothing for a day that is not over, and the next run builds it. A second run builds
  nothing (existing idempotency test still passes).
* **AC6 (activity day).** For a start date S: the summary of day S-1 is unchanged (midnight to midnight); day S runs from
  `S 00:00+05:00` to `S+1 02:00+05:00`; day S+1 runs 2 AM to 2 AM. A person working `2026-12-10T19:00` to
  `2026-12-11T01:55+05:00` (after S) has one timeline day, the 10th, with all of it. The nightly summary of the 10th runs
  after `2026-12-11T02:15+05:00`.
* **AC7 (attendance screens).** In live mode at `2026-12-11T01:00+05:00` with a 7 PM to 2 AM schedule, the month table
  highlights the 10th, the day sheet of the 10th is not "past", and the leave screen's today is the server's date. No
  attendance screen calls `isoDay(new Date())` in live mode.
* **AC8 (record dates).** At `2026-12-11T03:00+05:00` the default date for a bill payment, a bank entry, an exchange rate
  and a leave screen "today" is `2026-12-11` (today: `2026-12-10`, the UTC date). The invoice issue date and payroll
  paid-on defaults are the Pakistan calendar date (unless Q2 says otherwise).

## Build slices

Each slice: tests first (test-writer), then code, then verifier and code-reviewer. Frontend tests: `npm test` in
`frontend` (vitest). Backend: `npm test` in `backend` (vitest; database tests against local `aceva_dev`). Each slice's
new tests are also run with `TZ=UTC` and `TZ=America/New_York`.

- [x] **Slice 1. One shared rule (S).** Contracts: pure functions `companyDayOf(at)`, `companyDayStart(day)`,
  `companyDayEnd(day)`, `companyMonthOf(at)`, built only on `PAKISTAN_UTC_OFFSET_MS` and `COMPANY_DAY_CHANGES_AT_HOUR`.
  Frontend `lib/dates.ts`: `companyToday(now?)`, `companyMonthKey(now?)`, `pkCalendarDay(at)` (Pakistan calendar date, for
  records), and `companyDayNumber` rewritten on top. Backend `common/pakistan-time.ts`: `companyDay(at)`,
  `companyDayRange(day)`, `companyMonthRange(month)`. Replace the private offsets (`activity-time.ts:22`,
  `leaving-rules.ts:2`, `task-repeat.ts:57`, `attendance/live-api.ts:20`, `check-in-state.ts:19`) with the shared constant.
  No behaviour change yet. Files: `packages/contracts/src/shared.ts` (+ `shared.test.ts`), `frontend/src/lib/dates.ts`
  (+ `dates.test.ts`), `backend/src/common/pakistan-time.ts` (+ test). Verify: AC1; all existing tests still pass.
- [x] **Slice 2. Display screens (M).** Month calendar, home screen (date line, holiday, greeting), notifications
  Today/Yesterday (reuse the comms `dayLabel`), task views groups, `dueInfo` and `addWorkingDays` start day, meetings week
  view (today column, now line, column of a meeting; hours if Q6). Add an optional `now` argument where missing so tests
  can pass a moment. Tests: unit tests for `dueInfo`, `greeting`, the task grouping and the notification label with
  `+05:00` instants (AC2). Verify: AC2.
- [x] **Slice 3. Tasks, approvals, stand-ins on the server (S).** `approvals.service.ts:29` and `stand-ins.service.ts:58`
  use `companyDay` (fixes the UTC date); `task-approvals.provider.ts:111`, `task-workflow.service.ts:130`, task reminders
  "once per day", suggested deadlines use `companyDay`; `stand-ins-panel.tsx:132` default uses `companyToday`. Repeating
  tasks: the 00:05 creation time may stay (the new task's own start time is unchanged). Tests: rule tests with a fixed
  Clock (AC3). Verify: AC3.
- [x] **Slice 4. Sales day, server and screens together (M).** `dayRange` becomes `companyDayRange`; the "same day" SQL
  at `sales-metrics.service.ts:168` subtracts 2 hours before `::date`; `today()` in sales-dashboard, daily-log,
  targets, deals, tool-activity uses `companyDay`; the week view starts on the company Monday. Screens: performance-live,
  lead-actions, follow-up-dialog, reports-screen, `sales/live-api.ts:282` use `companyToday`. Tests: backend rule and
  service tests at 1 AM and 2 AM (AC4); frontend tests for the defaults. Verify: AC4.
- [x] **Slice 5. Sales daily report job and start date (S).** Run at 02:30; `buildDay` refuses a day not yet over; a day
  before the start date (Q4) keeps the midnight window. Tests: job tests with a fixed Clock, an old 00:30 row, a retry
  (AC5). Verify: AC5.
- [x] **Slice 6. Activity day (M).** `dayWindow` and `pakistanDay` in `activity-time.ts` become the company day with the
  start date (Q4) and the 26-hour start day; `activity-summary.service.ts` schedules after the company day ends; screens
  (timeline, reports, search, my activity) default to `companyToday`. Update the "Known limits" of
  docs/OVERNIGHT-WORKING-HOURS.md. Tests: `activity-time` rule tests (day before, start day, day after), a summary
  service test across 7 PM to 1:55 AM (AC6). Verify: AC6. Depends on Q4.
- [x] **Slice 7. Attendance screens show the server's day (S).** my-attendance, day-sheet, team-attendance, leave-screen,
  request-leave-sheet use the server's work day in live mode, `companyToday` in mock; `settings-sections-work.tsx:161`
  uses `pkCalendarDay`. Settings note when the schedule end is not 2:00 AM. Tests: hook or logic tests with a mocked
  `TodayResponse` at 1 AM (AC7). Verify: AC7.
- [x] **Slice 8. Record dates: fix UTC, keep calendar (S).** banking-screen, `ledger/live-api.ts:423`, settings exchange
  rate, sheet export name, leave-screen use `pkCalendarDay`; invoice, payment, payroll, onboarding defaults use
  `pkCalendarDay` instead of the browser's `isoDay(new Date())`. If Q2 says "move", use `companyToday` here instead. Tests:
  AC8 at 3 AM. Verify: AC8.
- [x] **Slice 9. Work-measure months (M, only if Q3 = yes).** `perf-month.ts` (`monthOf`, `monthWindow`, scorecard at
  02:10), `monthRange` in sales, sales dashboard and targets month, frontend "this month" for sales and performance use
  the company month. Start date as in Q4 (the first company month is the one after the start date). Tests: a task due
  `2027-01-01T01:30+05:00` belongs to December; a won deal at that moment counts for December; the payroll month at that
  moment is still January.
- [x] **Slice 10. Guard and mock (S, Could).** A test that scans `frontend/src` (not tests, not mocks) and fails on
  `isoDay(new Date())`, `toISOString().slice(0, 10)` or date-fns `isToday`/`isSameDay` outside `lib/dates.ts`. Mock mode
  follows the rule if Q5 = yes.

Order: 1, 2, 3 can start now (they do not depend on the open questions beyond Q1). 4 and 5 go together. 6 needs Q4.
9 needs Q3.

## Definition of done

* Every Must acceptance criterion has a test, and the full frontend and backend test suites pass (command and result
  shown), also with `TZ=UTC` and `TZ=America/New_York` for the new tests.
* No new private Pakistan offset or `+5h` anywhere; the day rule lives in one place (contracts) and both sides use it.
* Checked by hand on the local site at a faked 1:00 AM and 2:00 AM (server Clock and browser): home, notifications, tasks,
  sales today, daily log, activity timeline, attendance month table show the 10th at 1 AM and the 11th at 2 AM.
* docs/OVERNIGHT-WORKING-HOURS.md updated; the verifier says PASS and the code-reviewer has no open Critical items for
  each slice.
