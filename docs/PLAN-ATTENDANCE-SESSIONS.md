# Plan: Attendance sessions, automatic check-out and additional hours (Module 7)

Status: **BUILT and VERIFIED (2026-12-23), not deployed.** Approved v2 plan, built on branch `working-hours` in 13 slices and merged with main's fixed salary payroll (Slice 11 rebuilt 2026-12-22). Verifier: PASS for every slice (2026-12-23). Security audits: 2026-12-19 (commit 2b0095c) and 2026-12-23 (merge 6ced7c1 and the payroll rebuild), no Critical or High finding in this work. Nothing applied to or queried on Supabase. `docs/PLAN.md` is a different, earlier plan and is not changed by this work.

Section 17 lists every audit finding and where this version fixes it.

---

## 1. Goal

Today a person can check in once and check out once a day, only inside working hours. Hours are not counted on the server. Nothing links "logged out for being idle" to attendance. This plan changes that, inside the existing Attendance, Leave, Payroll and Ledger design:

1. A person can check in and out **at any time, many times a day**. Each check-in opens a **work session**. Each check-out closes it. The day's hours are the sum of the closed sessions. Time between sessions never counts.
2. The **official schedule (7:00 PM to 2:00 AM)** stays the reference for lateness and absence. Actual work may happen before, during or after it. Nothing is closed because the clock reaches 2:00 AM, and nobody with an open attendance session is signed out at 2:00 AM.
3. After **more than 30 minutes with no activity**, the person is logged out **and** checked out. The check-out time is the **last recorded activity**, not the time the system noticed. It works with many tabs, many devices, a closed browser and a lost connection.
4. The day's hours are split: the first **7 hours** are regular hours, anything above is **additional hours**. Both totals are stored apart and shown in summaries and reports. The 7 hours is a setting on the work schedule; changing it never changes past days.
5. Payroll receives regular and additional hours separately, **for information only**. No overtime pay, rate, multiplier or pay line is added; the payslip shows the hours as one information line (owner's choice, 2026-12-22, on main's fixed salary payroll). Salary amounts, payment and Ledger entries stay exactly as they are.

## 2. What exists today (audit summary)

The audit was done by reading the code. Nothing was run against any database.

| Area | Finding | Where |
|---|---|---|
| Day record | One row per person per day (`AttendanceRecord`, unique on person + day): original check-in/out, corrected times from approved corrections, `lateMinutes`, `missedCheckout`, `autoClosedAt`, `scheduleId`. There is **no session table**. | `backend/prisma/schema.prisma` (~L1909) |
| Database rule on the day record | Trigger `protect_attendance_record`: rows are never deleted; nothing changes in a locked month; `employee_id` and `work_date` never change; **`check_in_at` and `check_out_at` cannot change once set**. | `backend/prisma/migrations/20261119090000_m7_m9_foundation/migration.sql` (L1084 to 1104) |
| Check-in / out | A second check-in is refused (`already_checked_in`), so is a second check-out. Check-in only inside working hours on a working day, optionally only from the office network, never in a locked month. Server clock only. | `backend/src/attendance/attendance.service.ts` |
| Which day a moment belongs to | `shiftNow`: after midnight the moment belongs to last night's shift **only until 2:00 AM**. From 2:00 AM it belongs to the new calendar day. | `backend/src/attendance/attendance-rules.ts` |
| Missed check-out | Each check-in plans job `attendance.close_day` at the end of hours (2:00 AM). It sets the check-out to that time and marks `missedCheckout`. Audit `attendance.auto_closed`. | `attendance.service.ts` `closeDay` |
| Hours | **Not calculated on the server.** The website works out "Time at work today" as check-out minus check-in. | `frontend/src/features/attendance/check-in-state.ts` (~L148) |
| Day evaluation | `evaluate()` decides a day's status (on time, late, missed check-out, absent, leave, holiday, weekend, future). Month view, team boards and payroll all use it. | `attendance-days.service.ts` |
| Corrections | Day-level: one requested check-in and check-out per day, one pending request per day, routed approver (never yourself), approval writes corrected times and recomputes lateness, refused in locked months. Clock times are placed with `minuteOnShift`: on the night shift any time before 7:00 PM is read as the **next morning**. | `corrections.service.ts` |
| Schedules | A new schedule starts today or later; past days cannot get a new schedule (`past_effective_date`). | `attendance-settings.service.ts` (L58) |
| Payroll | Reads attendance only through `AttendancePayrollPort`. Facts are copied onto `PayrollLine` for information. Only unpaid leave changes pay. Month locked at **approval**. Ledger entry comes from money totals only (`payroll-runs.service.ts` ~L580). | `attendance-payroll.port.ts`, `payroll/payroll-runs.service.ts` |
| Payroll (since 2026-12-22) | Main replaced the run payroll with the **fixed salary payroll** (`payroll-months.service.ts`): no attendance in the money, nothing posted to the Ledger, and locking a payroll month no longer locks the attendance month. The row above describes the payroll this plan was written against. |
| Readers of the day record | Activity clock gate, daily summary email (08:30, "absent yesterday" from its own query), `attendance.service.ts` (today, team board, team month), `corrections.service.ts`, `attendance-days.service.ts`, dashboard widgets `check_in` (via `todayFor`, fields whitelisted in `widget-data.ts`) and `team_today` (via `teamToday`). The performance scorecard still uses a stand-in (`NotBuiltAttendanceSource`), so it reads nothing. | `backend/src` |
| Web sessions | 30 minutes idle (10 on finance screens), 12 hours at most, everyone signed out at 2:00 AM. The 2:00 AM end is applied **three times**: stored `absoluteExpiresAt` at sign-in (`session.service.ts` L89), re-checked from the sign-in time on every request (L200), and the remember-me cookie's lifetime (`session-cookie.ts`). A sweeper checks every minute. Logging out has **no link to attendance**. | `backend/src/auth/session/` |
| What counts as activity | Every signed-in request, unless the route opts out (`CountsAsActivityWhen`) or the read is marked passive. Chat, notifications, home, attendance "today" and the activity panels are opted out. The heartbeat counts only when the mouse or keyboard was used that minute, so "last active" can be up to about one minute after the last real input. | `backend/src/access/access.guard.ts` (~L66), `frontend/src/lib/api/http.ts` |
| Browser idle timer | Each tab keeps its **own** last-input time. A tab nobody touches reaches 30 minutes and signs out the shared session, even while the person works in another tab. **Looks like an existing bug, not yet reproduced.** | `frontend/src/hooks/use-session-timers.ts` |
| Browser companion / Windows helper | Report which site or program is in front. They do not detect keyboard or mouse use and do not reset the idle timer. **Not changed by this plan** (owner decision). | `browser-extension/` |
| Timezone | Fixed Pakistan time (`backend/src/common/pakistan-time.ts`). No timezone setting. | |
| Test database safety | Backend tests refuse any database that is not on this computer and on the approved list (`backend/test/helpers/db-guard.ts`). `TEST_DATABASE_URL` points at local `aceva_test`. End-to-end tests start the backend with the test database and never reuse a running server. | `backend/test/helpers/` , `e2e/playwright.config.ts` |

## 3. Decisions (owner, 17 December 2026)

| # | Decision |
|---|---|
| Q1 | **Check in and out at any time, any day.** The official 7 PM to 2 AM schedule still decides lateness, absence, working days and payroll days. |
| Q2 | **Activity = the existing Aceva-tab signals only** (requests and the "still here" heartbeat with real mouse/keyboard use). The browser companion and Windows helper are **not** expanded. |
| Q3 | **Same 7-hour rule on every day**, weekends and holidays included. The day type is shown beside the hours. |
| Q4 | **The 7-hour threshold is a setting on the work schedule**, default 420 minutes. Changing it never changes past days. |
| Q5 | **No payslip pay line.** Additional hours are information only. No automatic overtime payment. (2026-12-22: on the fixed salary payroll the owner chose to show the hours on the payslip as one information line, never an amount.) |
| Q6 | **A manual logout does not check the person out.** |
| Q7 | **Pakistan time (Asia/Karachi) is the company timezone.** No setting is built. |
| Q9 | Finance screens keep the **10-minute** account logout. Attendance closes only after **more than 30 minutes** without activity. |
| D1 | **Fixed noon cut-off.** A session that starts between **12:00 PM on day D and 11:59 AM on day D+1** belongs to **work day D**. Used for check-in, check-out, the attendance card, corrections, daily totals, lateness and absence. |
| D2 | **No 2:00 AM sign-out while an attendance session is open.** The 12-hour session limit and the idle limits stay. |
| D3 | **Automatic check-outs are counted separately.** They are never "missed check-outs" and never change a day's late / on-time status. |
| D4 | **No query of any kind against live Supabase.** The migration and backfill are designed to be safe without knowing the live numbers. Remaining uncertainty is listed in Section 4. |

## 4. Remaining open question and documented uncertainty

### Open question (needs your answer before slice 6)

| # | Question | Recommended answer | Why |
|---|---|---|---|
| OQ1 | **A future schedule that starts before 12:00 noon** (for example 9 AM to 6 PM) would clash with the noon cut-off: a 9 AM check-in would land on the day before. What should Settings do? | **Refuse** a new schedule whose start is before 12:00 PM, with the message "Working hours must start at or after 12:00 PM because the attendance day changes at noon." Existing schedules are not touched. | Without it the rule can break silently. Past days that used a 9-to-6 schedule keep their stored work date (the backfill copies it), so history is not affected either way. |

### Uncertainty that remains because live data may not be read (D4)

| # | Unknown | How the plan stays safe without knowing |
|---|---|---|
| U1 | How many past days have a check-in but no check-out (possible on days with no schedule, which were never auto-closed). | The backfill handles **any** number: the newest such day per person, if it is the current or previous work day, becomes the one open session; every older one becomes `legacy_unclosed` (no hours, no end time invented, shown for correction). The rules that forbid two open sessions or overlaps ignore `legacy_unclosed` rows, so the migration cannot fail on them. |
| U2 | Whether old corrected days of one person overlap each other in time (for example a corrected night that runs into the next evening). | Backfilled rows are marked `legacy = true`. The overlap rule is a trigger that runs only on rows written **after** the migration, so old overlaps cannot stop it. New sessions and corrections are still checked against all rows. |
| U3 | Whether the `btree_gist` extension can be enabled on Supabase and the VPS. | Not needed. The overlap rule is a plain PL/pgSQL trigger with a per-person lock, which works on any PostgreSQL. |
| U4 | Whether `prisma migrate deploy` wraps a migration in a transaction. | The migration is written to be all-or-nothing: it is checked in slice 1 on the local database (a deliberately failing copy must leave no table behind). If Prisma does not wrap it, the file uses an explicit transaction. |
| U5 | How many web sessions are live at deploy time. | Sessions created before the deploy keep their stored end time (2:00 AM). Deploy during the day (Section 15), so nobody is mid-shift. |

## 5. Assumptions

1. **The existing day record stays** as the "day header" (lateness, link to corrections, month view, payroll). The new table holds the sessions under it. Its original `check_in_at` / `check_out_at` become **the first session's original times** and are never rewritten (the database rule is kept, not weakened). New summary columns hold "first in", "last out", "at work now" and the stored minutes.
2. **Lateness** is decided by the **first effective check-in of the work day**, against the official schedule, on working days only. Later sessions never change it.
3. **"Inactive" is per person, across all devices.** If the person is idle on one device but active on another, their idle web session still logs out, but the attendance session stays open.
4. **Hours are information.** No money changes.
5. **Tests run only on the local test database** (`aceva_test`, emptied and migrated by `backend/test/global-setup.ts`, guarded by `db-guard.ts`).
6. **Hours are counted in whole minutes.** The day's milliseconds are added first, then rounded **down** once. Regular + additional always equals the day's total.
7. No new package. The browser's `BroadcastChannel` is used for tabs. No database extension is needed.

## 6. Feasibility verdict

**FEASIBLE**, with the corrections in this version. It is built on the current stack (NestJS, Prisma, PostgreSQL, Redis, Next.js). No paid service, key or outside approval is needed. No database rule or security limit is removed:

* the day record's "originals never change" rule is kept (new summary columns instead);
* the 12-hour session limit is kept and becomes a database rule;
* the idle limits (30 and 10 minutes) are kept;
* only the 2:00 AM sign-out is lifted, and only while the person has an open attendance session.

Estimated effort: 13 slices, **about 14 to 17 working days**. Nothing is deployed until slice 12 passes.

## 7. The design

### 7.1 The work day (D1)

* One pure function, `workDayOf(instant)`: the Pakistan calendar date of `instant - 12 hours`. So 12:00 PM to 11:59:59 AM the next day is one work day. Constant `ATTENDANCE_DAY_CHANGES_AT_MINUTE = 720` in `packages/contracts/src/shared.ts`.
* A session belongs to the work day of its **check-in**, wherever its check-out falls (an 11 PM to 3 AM session is wholly on the evening's day).
* **Check-in** at 3:00 PM on Tuesday is Tuesday (early, on time). At 9:00 PM Tuesday: Tuesday, late by 105 minutes on a 7 PM start with 15 minutes grace. At 2:10 AM Wednesday: **still Tuesday** (continuing the night). At 11:59 AM Wednesday: Tuesday. At 12:00 PM Wednesday: Wednesday.
* **Check-out** always closes the person's one open session, whatever the clock says; the session keeps its own work day.
* The attendance card, the `today` response, the team board's default day, corrections, daily totals, the activity clock gate and payroll all use `workDayOf`. It replaces `shiftNow` / `shiftAt` for deciding the day. The old night-shift helpers stay only for reading the official schedule (start, end, `isOvernight`).
* New days only: existing records keep their stored `work_date`, so days recorded under an older schedule (for example 9 to 6) are not moved.
* **Old schedules that start before noon (coordinator decision during the build, 2026-12-17):** the work day of calendar date C starts at the **earlier of 12:00 noon and the start of the schedule in force on C** (no schedule: noon). For the live 7 PM schedule and every new schedule (Settings refuses starts before noon, OQ1) this is exactly the noon rule above. It only matters for an old pre-noon schedule such as the 9:00 AM to 6:00 PM development seed most existing tests use: there a 9:15 check-in stays on its own day instead of landing on the day before. Corrections use the same boundary (`instantOnWorkDay(day, clock, boundaryMinute)`).
* The rest of the app keeps its own boundaries (Section 7.10).

### 7.2 The new table and its database rules

`attendance_sessions` (child of the day record):

| Column | Meaning |
|---|---|
| `id`, `employee_id`, `record_id` (→ `attendance_records`), `work_date` | Whose session, which day header, which work day. |
| `check_in_at`, `check_out_at` | Original server times. Set once, never changed. |
| `corrected_check_in_at`, `corrected_check_out_at` | Set only by an approved correction. |
| `check_in_ip`, `check_out_ip` | As today (never shown to managers). |
| `origin` | `live` (check-in button), `correction` (added by an approved correction), `backfill` (copied from an old day). |
| `close_reason` | `manual`, `idle` (automatic check-out), `end_of_hours` (old 2:00 AM close, backfill only), `correction`. Null while open. |
| `state` | `active` or `legacy_unclosed` (an old day with no check-out, U1). |
| `legacy` | True for backfilled rows (U2). |
| `last_activity_at`, `auto_closed_at` | Set when the system closed it: the last activity used, and the moment it noticed. |
| `created_at`, `created_by`, `updated_at`, `updated_by` | As other tables. |

Database rules (they hold even if the app is bypassed):

1. **One open session per person:** partial unique index on `employee_id` where `check_out_at IS NULL AND corrected_check_out_at IS NULL AND state = 'active'`.
2. **No overlap:** trigger `attendance_sessions_no_overlap` (BEFORE INSERT OR UPDATE): takes a per-person transaction lock (`pg_advisory_xact_lock`), then refuses the row if its effective range (corrected, else original; an open session runs to "infinity") overlaps another session of the same person. Half-open, so back-to-back (out = next in) is allowed. `legacy_unclosed` rows are ignored. Created **after** the backfill, so old rows cannot block it (U2).
3. **Order:** check-out not before check-in (originals and effective times).
4. **Originals never change, rows never deleted:** trigger like `protect_attendance_record`.
5. **Locked month:** the same trigger refuses any insert or update whose `work_date` is in a locked month (H2), exactly like the day record.
6. **Work date matches the header:** `work_date` equals the header's `work_date` and the person matches (check in the trigger).

Indexes: (`employee_id`, `work_date`), (`record_id`), and the partial unique index above.

### 7.3 The day header (C1, M1, M2, D3)

New columns on `attendance_records`, all written by **one pure function `headerFrom(sessions, threshold)`** in the **same transaction** as every session change:

| Column | Meaning |
|---|---|
| `first_in_at` | Earliest effective check-in of the day. Used for lateness and "checked in at". |
| `last_out_at` | Latest effective check-out (null while a session is open). |
| `open_session` | True while one session is open ("at work now"). |
| `worked_minutes`, `regular_minutes`, `additional_minutes` | Stored totals of the **closed** sessions (M2). |
| `regular_threshold_minutes` | The 7-hour threshold **fixed at the day's first session** from the schedule in force for that work day (M1). Null schedule: 420. |
| `auto_checkout_count` | Sessions closed by the idle rule (D3). |

* The original `check_in_at` / `check_out_at` are written only once, from the first session (as today), and never rewritten. The database rule stays.
* `missed_checkout` keeps its meaning: only the old 2:00 AM close set it. New days never set it (D3).
* `late_minutes` is recomputed from `first_in_at` whenever the first effective check-in changes (for example a correction adds an earlier session).
* A test after every operation checks that the stored columns equal `headerFrom(sessions)`.

### 7.4 Hours

* `worked = floor(sum of closed sessions' effective lengths, in minutes)`.
* `regular = min(worked, regular_threshold_minutes)`, `additional = worked - regular`.
* A running session is counted **live only on the "today" card** (marked live), never in a stored or payroll figure.
* Same rule every day, weekend and holiday included (Q3).
* Month totals are sums of the stored day totals.

### 7.5 Lateness and absence (official schedule kept)

* **Late:** first effective check-in of work day D, on a working day of the schedule, after start + grace, measured in minutes since midnight of D (so a 1:00 AM first check-in is 345 minutes late, as today). An early check-in (3 PM) is on time.
* **Present:** any session on a working day (unchanged meaning: "checked in that day").
* **Absent:** a working day with no session and no approved leave, **once the work day is over (noon on D+1)**. Until then the status is "not in yet" (`future`), as today's "before 2:00 AM nobody is absent" rule, now until noon.
* Weekend or holiday sessions keep today's status rules and never change present or absent counts.
* Day status is never changed by automatic check-outs (D3). A new badge shows "Checked out automatically × N".

### 7.6 Automatic check-out (server)

* `SessionService.lastActivityOf(employeeId)`: the newest "last active" over all the person's web sessions (live ones from Redis, ended ones from PostgreSQL). `end()` writes the exact last-active time to PostgreSQL before it clears Redis.
* `AttendanceIdleService.closeIfIdle(employeeId)`: if the person has an open session and now minus `lastActivityOf` is **more than 30 minutes**, close it **at that last activity** (never before its check-in) with one guarded update (`where check_out_at is null`), `close_reason = idle`, `last_activity_at`, `auto_closed_at`, header rewritten, audit `attendance.auto_checked_out` (session id, work day, last activity, detection time, idle minutes). With no web-session activity after the check-in at all, it closes at the check-in time (0 minutes) and says so in the audit.
* Called by a **sweeper every minute** (switched off with `BACKGROUND_WORKERS=off`) and, ungated, by three hooks: when a web session ends for `idle_timeout`, before a new web session is created at sign-in, and at the start of a check-in. Whoever notices first closes it; the rest find nothing to do.
* Locked month: no change (the database refuses it anyway). Audit `attendance.auto_check_out_skipped` is written in its own transaction. Such a session is shown on the "unclosed in a locked month" report and does **not** block new check-ins (H4 rule below).
* **H4 rule:** the one-open-session index only counts sessions whose work day is not in a locked month. Implementation: when a month is locked (`lockMonth`, same transaction), every still-open session of that month is set to `state = 'legacy_unclosed'` **before** the lock row is written, with audit `attendance.session_unclosed_at_lock`. Its hours are 0 until corrected through a payroll adjustment process, exactly like any other locked-month mistake.
* Accuracy: the close time is the server's last activity, which can be up to about one minute after the person's last real input (heartbeat granularity). Documented, accepted (L1).
* Old `attendance.close_day` jobs already planned before the deploy become a **no-op** that writes audit `attendance.close_day_retired`. So nothing is ever closed because the clock reaches 2:00 AM (D2).

### 7.7 The 2:00 AM sign-out (D2)

* New sign-ins store `absoluteExpiresAt = created + 12 hours` (the hard limit). New database check: `absolute_expires_at <= created_at + interval '12 hours'`, so nothing can ever extend a session beyond 12 hours.
* New column `sessions.on_the_clock` (also in the Redis copy). It is set to true for all the person's live web sessions at check-in, and at sign-in when the person already has an open attendance session. It is set to false at check-out and at automatic check-out.
* Every request and the sweeper end a session when: now ≥ `absoluteExpiresAt` (12 hours), **or** idle over the limit (30 / 10 minutes, unchanged), **or** now ≥ the first 2:00 AM after sign-in **and** `on_the_clock` is false.
* The remember-me cookie lives until `absoluteExpiresAt` (at most 12 hours), as its comment already promises.
* Effect: a person checked in at 6 PM keeps working past 2:00 AM until they check out, go idle for more than 30 minutes, or reach 12 hours since sign-in (then they sign in again; the attendance session continues if they were gone 30 minutes or less). Someone **not** checked in is still signed out at 2:00 AM. Someone who checks out after 2:00 AM is signed out at their next request.
* Sessions created before the deploy keep their stored 2:00 AM end (U5).
* Texts to update: account screen ("everyone is signed out at 2:00 AM"), Settings security policy view, `how-check-in-works.tsx`.

### 7.8 Corrections per session (H5)

* A request names one session to fix (`sessionId`) or asks to **add** one missing session. Without a session id it works when the day has exactly one session (old behaviour); with several it is refused (`choose_session`).
* Clock times are placed with **`instantOnWorkDay(D, 'HH:MM')`**: 12:00 to 23:59 is on day D, 00:00 to 11:59 is on D+1. It replaces `minuteOnShift` in corrections. A requested check-in must lie inside work day D (12:00 PM on D to 11:59 AM on D+1).
* Overlap is checked when the request is made and again at approval (`overlaps_session`; the database trigger is the last line).
* Same routing (`RoutingHelper.directorRoute`), never the requester, one pending request per day, audit, outbox event and month lock as today. Approval writes `corrected_*` on that session (or a new session with `origin = correction`), rewrites the header and recomputes lateness.
* A session closed automatically is corrected the same way (the automatic close never writes a corrected time).
* Pending requests made before the deploy store instants, so they are not affected by the new placement.

### 7.9 Other readers

* **Activity clock gate:** one span per session (gaps between sessions are off the clock). An open session runs to now.
* **Daily summary (08:30):** its own query keeps working (a person with no session on work day D is listed). At 08:30 the work day D is still open until noon, so the wording becomes "had not checked in for <day> by 08:30". The send time is unchanged.
* **Team board / `team_today` widget:** "at work" from `open_session`, checked out from `last_out_at`, late from `late_minutes`.
* **Dashboard `check_in` widget:** `widget-data.ts` adds the new fields it needs (sessions count, worked, regular, additional, open) to its whitelist; its "no extra fields" test stays.
* **Performance scorecard:** still the stand-in; no change. Noted for when it is built: it must read the header, not sessions.

### 7.10 Day boundaries (documented, L3)

| Boundary | Used for |
|---|---|
| **Attendance work day (noon)** | Attendance, hours, lateness, absence, corrections, payroll attendance facts. |
| **Company day (2:00 AM)** | Activity summaries and timeline, chat, sales, tasks "due today", notifications, home (docs/PLAN.md). |
| **Calendar day** | Invoices, payments, ledger, payroll paid-on and other record dates. |

A session from 3:00 AM to 5:00 AM is on the previous evening's attendance day but on the new company day in the activity summary. `docs/ATTENDANCE-SESSIONS.md` explains this.

### 7.11 Payroll (information only)

* `AttendanceMonthSummary` adds `regularMinutes`, `additionalMinutes` and `autoCheckouts` (sums of the month's stored day values, by work day).
* New **nullable** columns on `payroll_lines`: `regular_minutes`, `additional_minutes`, `auto_checkouts`. Copied when a payroll month is opened, refreshed and locked (the figures as at the lock). Lines made before this change stay empty and show "not recorded".
* The payroll Month tab has an "Hours worked" column; the payslip PDF has one information line; the CSV report has three hour columns (Q5).
* **No change** to `payroll-calc.ts`, approval, payment, adjustments or Ledger posting.

## 8. Risks and mitigations

| # | Risk | Effect | Mitigation |
|---|---|---|---|
| R1 | Idle check-out counts the idle gap (late sweep, quick re-login, several devices, Redis down). | Too many hours. | Close at the stored last activity, never "now". First caller closes (guarded update). Hooks at sign-in, check-in and idle logout. Accuracy note in 7.6 (up to about 1 minute late). Tests AC3. |
| R2 | Migration changes history. | Old hours differ. | Additive migration. Backfill copies the stored `work_date` and times. Original columns untouched. Test: every old day's total equals `out - in` (corrected if present). |
| R3 | Live database touched by mistake. | Live data changed. | Section 13. No migration, query or local backend run against Supabase. |
| R4 | Unknown legacy data (U1, U2). | Migration fails. | `legacy_unclosed`, `legacy` flag, overlap trigger created after the backfill, all-or-nothing migration (U4). Tests with every kind of old row. |
| R5 | Noon cut-off and a future morning schedule (OQ1). | Wrong day. | OQ1: refuse schedules starting before noon. |
| R6 | Check-in any time inflates presence or hours. | Misleading numbers. | Present/absent and payroll days unchanged (schedule decides). Hours information only. Day type stored. |
| R7 | Old tests assert the old rules. | Looks like weakened tests. | Only assertions that state a replaced rule change; each is listed in its slice. Nothing deleted or skipped. |
| R8 | BroadcastChannel differs between browsers. | Tabs disagree. | Fallback to the `storage` event; pure logic tested; manual check in two browsers. |
| R9 | 2:00 AM change weakens session security. | Longer sessions. | 12-hour limit now a database rule; idle limits unchanged; waiver only while an attendance session is open, which itself closes after 30 idle minutes. Security-auditor checks it. |
| R10 | Faked heartbeats / mouse jigglers keep a session open. | Long fake hours. | Existing limit. 12-hour sign-in limit, report "sessions open over 12 hours" (S4). |
| R11 | Session open when a month is locked. | Blocks check-ins. | `lockMonth` moves it to `legacy_unclosed` first (7.6, H4). |
| R12 | Daily summary at 08:30 runs before the work day ends (noon). | Someone checking in at 9 AM listed as not in. | Wording "had not checked in by 08:30". |

## 9. Scope

### Must
* M1. Check in and out any time, many sessions a day, database-level duplicate, overlap and month-lock protection.
* M2. Automatic check-out after more than 30 minutes of inactivity, at the last activity, on the server, across tabs, devices, closed browser and lost internet. Audited. Counted separately.
* M3. Browser idle timer shared across tabs.
* M4. Stored daily hours from sessions, regular (threshold from the schedule, fixed per day) and additional kept apart; today card, month view, team table, day detail.
* M5. Corrections per session with noon-based time placement, existing routing, approval, audit and month lock.
* M6. Payroll port and `PayrollLine` carry regular and additional minutes and automatic check-outs. No money change. Ledger unchanged.
* M7. No 2:00 AM sign-out while checked in; 12-hour and idle limits kept.
* M8. Noon work-day rule everywhere in attendance; official schedule kept for lateness and absence.
* M9. Existing history, permissions and audit kept. Pakistan time everywhere.

### Should
* S1. Outbox event `attendance.auto_checked_out`, registered like other events.
* S2. A tab that signs out tells the other tabs at once.
* S3. "Checked out automatically" badge and note in the day detail.
* S4. Report: sessions open over 12 hours, sessions unclosed in a locked month, `legacy_unclosed` days.

### Could
* C1. Browser companion / Windows helper activity (not now, owner decision Q2).

### Not doing
Overtime pay, rate, multiplier or payslip line. A timezone setting. A second attendance system. Changes to salary calculation, payroll states, approval, payment or Ledger posting. Weekly or monthly overtime limits. Geo-fencing. Any live database query.

## 10. Acceptance criteria

Backend tests run against `aceva_test` with the fake clock. "Session" means a row in `attendance_sessions`. Schedule in the examples: 7:00 PM to 2:00 AM, grace 15, Monday to Friday.

**AC1 Many sessions, any time (M1)**
1. Check-in at 3:00 PM, 7:10 PM, 11:00 PM, 2:10 AM and 11:30 AM are all accepted (no window check). A check-in on Saturday is accepted.
2. Given a closed session, a new check-in gives 200, a new open session, both in the response; `lateMinutes` unchanged.
3. Given an open session, a check-in gives 409 `already_checked_in`, no new row. Two check-ins at the same moment create exactly one session.
4. With no open session, a check-out gives 409 (`not_checked_in` if the day has no session, `already_checked_out` if it has closed ones). Check-out never before check-in.
5. **Two check-outs in one day** both succeed; the day record's original `check_out_at` is the first session's and is never rewritten (C1).
6. The database refuses two open sessions, overlapping effective ranges, changed originals, deletes, and any session insert or update in a locked month, even with the app bypassed (H2). Back-to-back is allowed.
7. Every check-in and check-out writes its own audit row with the session id. Refused check-ins still write `attendance.check_in_refused`. Month lock, office network and employment dates apply to each session.
8. A session running from 1:00 AM to 4:00 AM is not closed at 2:00 AM, and the person is not signed out at 2:00 AM (D2).

**AC2 Work day, lateness and absence (D1)**
1. Check-in at 3:00 PM Tuesday → work day Tuesday, on time. 9:00 PM → Tuesday, 105 minutes late. 1:59 AM, 2:00 AM, 2:10 AM and 11:59 AM Wednesday → Tuesday. 12:00 PM Wednesday → Wednesday.
2. Monday session 7 PM to 1:55 AM and a new session at 2:10 AM: both on Monday; Tuesday stays "not in yet"; arriving 9 PM Tuesday is late on Tuesday.
3. An 11:00 PM to 3:00 AM session counts 4 hours on the day it started.
4. A working day with no session is "not in yet" until 11:59 AM the next day and "absent" from 12:00 PM.
5. A correction that adds an earlier first session recomputes lateness from it.
6. Weekend and holiday sessions keep today's status rules; present and absent counts do not change.
7. Days stored before the change keep their `work_date`.

**AC3 Hours (M4)**
1. Totals of 5 h, 7 h, 8 h and 9 h give regular/additional 300/0, 420/0, 420/60, 420/120.
2. Two 4-hour sessions with a gap: 480 total, 420 regular, 60 additional; the gap is not counted.
3. An open session is not in the stored total; the today card shows it live and marks it live.
4. Corrected times used when present. 7 h 0 m 59 s gives 420/0.
5. Same rule on a Saturday and on a holiday (Q3).
6. The threshold is fixed at the day's first session; a schedule change saved later (even one starting the same day) does not change that day or any earlier one (M1).
7. Stored header columns equal `headerFrom(sessions)` after every operation (M2).
8. Month view and team month return per day and per month: worked, regular, additional and automatic check-outs; totals equal the sum of the days.

**AC4 Automatic check-out (M2)**
1. Open session, last activity 14:00, sweeper at 14:31: closed at **14:00:00**, `close_reason = idle`, `last_activity_at = 14:00`; 14:00 to 14:31 not counted.
2. At exactly 30:00 nothing closes; at 30:01 it closes.
3. Two devices: device B active at 14:20, nothing closes at 14:31; with no more activity it closes at 14:51 at **14:20**.
4. Two tabs: input in tab B keeps tab A from logging out; with no input in either, both log out at 30 minutes (website logic test).
5. Browser closed / internet lost: the server closes at the last activity by itself.
6. Returning at 14:45 with the old web session: refused; after signing in again they must check in; 14:00 to 14:45 not counted.
7. Sweeper not yet run, sign-in at 14:45: sign-in closes the old session at 14:00 first.
8. Sweep twice, or manual check-out at the same moment: one close, one audit row.
9. Audit `attendance.auto_checked_out` has session id, work day, last activity, detection time, idle minutes.
10. The day status stays on time / late; `missed_checkout` is not set; `auto_checkout_count` goes up (D3).
11. Locked month: no change, audit `attendance.auto_check_out_skipped`.
12. The automatic close never writes a corrected time; a correction on that session works as usual.
13. Finance screen: web session ends at 10 minutes; attendance closes only after 30 minutes, at the last activity (Q9).
14. `BACKGROUND_WORKERS=off`: the sweeper does nothing (hooks still work for the person's own requests).
15. A clicked logout does not close the attendance session (Q6).
16. Old `attendance.close_day` jobs do nothing and write `attendance.close_day_retired`.
17. Locking a month with an open session moves it to `legacy_unclosed` first; the person can check in again afterwards (H4).

**AC5 2:00 AM sign-out (D2)**
1. Checked in: the web session continues past 2:00 AM; not checked in: it ends at 2:00 AM as today.
2. Check-out at 3:00 AM: the web session ends at the next request.
3. The web session still ends 12 hours after sign-in and after 30 / 10 idle minutes, checked in or not.
4. The database refuses `absolute_expires_at` later than `created_at + 12 hours`.
5. The remember-me cookie never outlives `absoluteExpiresAt`.
6. Sign-in while an attendance session is open sets `on_the_clock` on the new web session; check-out clears it on all of them.

**AC6 Corrections per session (M5)**
1. Day with two sessions: a request to fix session 2's check-out goes to the same routed approver (never the requester); approval sets `corrected_check_out_at`; original kept; totals updated.
2. Add a missing session: accepted when it does not overlap; on approval a session with `origin = correction`; overlap refused at request and at approval (`overlaps_session`).
3. One pending request per day; locked month refused; self-approval impossible.
4. No session id: works with one session, refused with several (`choose_session`).
5. Typed times on work day D: 15:00 → D 15:00; 23:30 → D 23:30; 03:00 → D+1 03:00; 11:59 → D+1 11:59; 12:00 → D 12:00. A check-in outside work day D is refused (H5).

**AC7 Payroll (M6)**
1. `monthSummary` returns `regularMinutes`, `additionalMinutes`, `autoCheckouts`; opening, refreshing and locking a payroll month store them on the new columns.
2. **Money identical:** the same fixtures before and after give the same base, allowances, unpaid deduction, tax, net, run totals, Ledger entry totals and line counts. Existing m7-m9 and m8 tests pass with no assertion changed.
3. No overtime setting, rate, payroll item or journal line exists after the change.
4. Approved lines unchanged; old lines show "not recorded", not 0.
5. Payroll Month tab shows the hours; the payslip shows them as information only; every amount unchanged.

**AC8 Safeguards (M9)**
1. A person sees only their own sessions. Team views need `attendance.view_team` and the reporting line, as today. IP addresses are never in a view.
2. All times and day boundaries use the Pakistan helpers (tested at 11:59 AM, 12:00 PM, midnight and 2:00 AM).
3. Migration on old-style rows: normal, open (current day), open (old), auto-closed, correction-only, no check-in, overlapping corrected days. Every closed old day keeps its total; old open days become `legacy_unclosed`; nothing fails.
4. `npm run typecheck`, `npm run lint` pass at the root; `npm run test -w @aceva/contracts` passes.

## 11. Security and permissions checklist (for the security-auditor)

* [x] Sweeper and idle service run as the system (actor null) through guarded updates. No new route can close someone else's session.
* [x] Check-in / check-out keep the same permission and CSRF rules. Nobody can pass a person id, time or someone else's session id; the server uses the signed-in person and its clock.
* [x] Corrections: the session named belongs to the requester and that work day. Routing, decider rules and "never yourself" unchanged.
* [x] Audit rows for manual check-in, manual check-out, automatic check-out, skipped automatic check-out, `close_day_retired`, `session_unclosed_at_lock` and correction decisions. Ids and times only.
* [x] Database rules hold with the app bypassed: one open session, no overlap, originals immutable, no delete, month lock, 12-hour session limit.
* [x] 2:00 AM waiver: only while an attendance session is open; cannot exceed 12 hours; idle limits unchanged; `on_the_clock` set only by the server.
* [x] The client never sends "I was idle" as a fact; the server decides from its own data (the existing 2-minute tolerance for the logout claim stays).
* [x] Replayed or delayed requests cannot create a second open session or a second close.
* [x] No secrets, no new env value. `BACKGROUND_WORKERS` gate checked.
* [x] Migration safety: additive, LF line endings, checksum checked, all-or-nothing, restore round trip (`pg_dump` / `pg_restore`) with the triggers.
* [x] Guard test: background-polled routes still do not count as activity (keeps "last activity" honest).

## 12. Affected files

**Backend**
* `backend/prisma/schema.prisma`; new migrations (slice 1: sessions + header columns + `sessions.on_the_clock` + 12-hour check; slice 6: schedule threshold; slice 11: payroll columns).
* `backend/src/attendance/`: `attendance-rules.ts` (+ test: `workDayOf`, `instantOnWorkDay`, split, idle rule), new `attendance-sessions.ts` (+ test: `headerFrom`, effective times, overlap), new `attendance-sessions.service.ts`, new `attendance-idle.service.ts`, new `attendance-idle.sweeper.ts`, `attendance.service.ts`, `attendance-days.service.ts`, `corrections.service.ts`, `attendance-settings.service.ts`, `attendance-payroll.port.ts`, `attendance-payroll.adapter.ts`, `attendance.controller.ts`, `attendance.module.ts`, `errors.ts`.
* `backend/src/auth/session/`: `session-limits.ts` (+ test), `session.service.ts`, `session-store.ts`, `session-sweeper.ts`, `session-cookie.ts`; `backend/src/auth/auth.service.ts` (sign-in, `logoutFromBrowser`).
* `backend/src/activity/activity-clock-gate.service.ts` (+ test), `backend/src/activity/rules/on-the-clock.ts` (+ test).
* `backend/src/notifications/daily-summary.service.ts`.
* `backend/src/dashboard/rules/widget-data.ts` (+ test); `team_today` through `attendance.service.ts`.
* `backend/src/payroll/payroll-months.service.ts` and `payroll-documents.service.ts` (copy and show only; `payroll-calc.ts` untouched). Was `payroll-runs.service.ts` before main's fixed salary payroll.
* `backend/src/settings-admin/rules/security-policy.ts` (2:00 AM wording).
* `packages/contracts/src/`: `shared.ts`, `attendance.ts`, `payroll.ts`, `events.ts`.

**Frontend**
* `frontend/src/hooks/use-session-timers.ts` (+ test), new `frontend/src/hooks/shared-activity.ts` (+ test).
* `frontend/src/features/attendance/`: `logic.ts`, `check-in-state.ts`, `today.ts`, `types.ts`, `api.ts`, `live-api.ts`, `hooks.ts`, `approvals.ts`; components `check-in-card.tsx`, `how-check-in-works.tsx`, `my-attendance.tsx`, `team-attendance.tsx`, `day-sheet.tsx`, `corrections-panel.tsx`, `attendance-screen.tsx`.
* `frontend/src/components/layout/topbar-widgets.tsx`.
* `frontend/src/features/system/components/settings-sections-work.tsx`, `settings-attendance-live.tsx` (threshold field, OQ1 message).
* `frontend/src/features/auth/components/account-screen.tsx` (2:00 AM text).
* `frontend/src/features/payroll/` (Month tab "Hours worked" column).
* `frontend/src/mocks/seed/attendance.ts` (demo mode only where it shares helpers with live screens).

**Tests**
* Existing backend: `test/m7-checkin`, `m7-overnight`, `m7-corrections`, `m7-leave`, `m7-settings-summary`, `m7-m9-e2e`, `m7-support.ts`, `m8-runs`, `m8-integration`, `m8-access`, `m8-support.ts` (stand-in port gets the new fields), `m11-payroll-hidden`, `m12-mail-routing`, `m2-sessions`, `m2-login`, `m4-on-the-clock`, `m4-alerts`; unit tests listed above; `payroll-calc.test.ts` unchanged. Since the fixed salary payroll: `payroll-fixed`, `payroll-support.ts` and `m11-payroll-hidden` replace the `m8-*` files.
* Existing frontend: `features/attendance/check-in.test.ts`, `late-in-hours.test.ts`, `hooks/use-session-timers.test.ts`.
* Existing end-to-end: `e2e/m7-live.spec.ts`, `e2e/m7-m9-integration.spec.ts` (run against the test database only).
* New: listed per slice.

**Docs:** new `docs/ATTENDANCE-SESSIONS.md`; updates to `docs/OVERNIGHT-WORKING-HOURS.md`, `docs/ACTIVITY-ONLY-WHEN-CHECKED-IN.md`, `docs/API.md`, `docs/EVENTS.md`, `docs/M7-M9-DECISIONS.md`.

## 13. Database and environment safety

* **Safe:** backend tests (guarded to local `aceva_test`), frontend tests, end-to-end tests (they start their own backend on the test database), `prisma generate`.
* **Would touch live Supabase, never done:** starting the backend with the default `backend/.env` (`npm start`, dev mode), `prisma migrate dev` / `deploy`, seed scripts, any SQL against `DATABASE_URL`, any read-only "count" query.
* `backend/.env` and connection strings are never edited. Manual "by hand" checks use only a backend started with the test database supplied for that one command (`DATABASE_URL` set to the `TEST_DATABASE_URL` value in the shell, local Redis), or the end-to-end setup.
* With `BACKGROUND_WORKERS=off` a local backend keeps the sweeper off, but the sign-in, check-in and logout hooks would still write attendance, which is one more reason the default `.env` is never used for checks.
* No commit is pushed and nothing is deployed without your separate OK. Applying the migrations to Supabase needs your explicit OK and a backup first.

## 14. Build slices

Sizes: S = up to half a day, M = about a day, L = more than a day (split before starting). Every slice follows your global workflow: test-writer, build, verifier PASS, code-reviewer, tick here. Built **in order** on `working-hours`.

- [x] **Slice 0: One idle timer for all tabs (S)** (frontend only)
  - First a failing test that reproduces it: tab A idle 30 minutes while tab B is used signs the person out.
  - Build: last input shared through `BroadcastChannel` (fallback `localStorage` + `storage` event). Countdown and heartbeat use the newest input of any tab. S2: a sign-out in one tab sends the others to the login screen. The finance 10-minute limit stays per screen.
  - Files: `frontend/src/hooks/use-session-timers.ts`, new `shared-activity.ts`, tests.
  - Tests: AC4.4 with a fake channel; existing `use-session-timers.test.ts` stays.
  - Verify: `npm run test -w frontend -- shared-activity use-session-timers`; by hand in two browsers with a short dev timer.

- [x] **Slice 1: Sessions table, header columns, backfill, database rules (M)**
  - Build: migration named after the newest one at build time (today the newest is `20261221090300_bill_edit_cancel`): `attendance_sessions`, header columns (7.3), `sessions.on_the_clock`, the 12-hour check, triggers (originals, no delete, month lock, header match), partial unique index, backfill (7.2, U1, U2: `legacy`, `legacy_unclosed`), header columns filled for old days (threshold 420), **then** the overlap trigger. All-or-nothing (U4). `schema.prisma` models. No app code uses them yet.
  - Tests: new `backend/test/m7-sessions-db.test.ts`: AC1.6, AC8.3, the backfill SQL read from the migration file on every kind of old row, a deliberately failing copy leaves nothing behind, `pg_dump` / `pg_restore` round trip.
  - Verify: `npm run test -w backend -- test/m7-sessions-db.test.ts`; `npm run typecheck`.

- [x] **Slice 2: Existing writers go through sessions, nothing visible changes (M)**
  - Build: `attendance-sessions.ts` (`headerFrom`, effective times, overlap) and `attendance-sessions.service.ts` (open, close, header in the same transaction, originals written once). `checkIn`, `checkOut`, `closeDay` and correction approval write sessions and the header. Still one session a day and the old window.
  - Tests: every existing m7, m7-m9, m8 test passes **unchanged**; new check that the header equals `headerFrom(sessions)` after every operation.
  - Verify: `npm run test -w backend -- test/m7-checkin.test.ts test/m7-overnight.test.ts test/m7-corrections.test.ts test/m7-m9-e2e.test.ts src/attendance`.

- [x] **Slice 3: Any time, many sessions, noon work day, no 2:00 AM close or sign-out (M)**
  - Build: `workDayOf` replaces `shiftAt` for the day; window check removed (Q1); office network, employment and month lock kept; check-out closes the open session; `closeDay` retired (no-op + audit); `today` adds `sessions[]` and keeps all fields (`checkIn` = first, `checkOut` = last, `checkInWindow` / `nextCheckIn` become information about the official hours, `canCheckIn` follows the open session); `evaluate()` absence until noon (7.5). D2: `on_the_clock`, sign-in end = 12 hours, request / sweeper / cookie rules (7.7). Website: card and top bar by state, today's sessions listed, help and account texts.
  - Files: `attendance.service.ts`, `attendance-rules.ts`, `attendance-days.service.ts`, session files (7.7), `auth.service.ts`, contracts, `logic.ts`, `check-in-state.ts`, `today.ts`, `check-in-card.tsx`, `how-check-in-works.tsx`, `topbar-widgets.tsx`, `account-screen.tsx`, `security-policy.ts`.
  - Tests: new `backend/test/m7-sessions.test.ts` (AC1.1 to 1.5, 1.7, 1.8, AC2.1 to 2.4, 2.6, 2.7, race test); new `backend/test/m2-night-signout.test.ts` (AC5). **Assertions that state a replaced rule and change:** `m7-checkin.test.ts` (second check-in refused; refused outside hours), `m7-overnight.test.ts` (window refusals, the 2:00 AM close, which day a 1 AM check-in belongs to stays the same, a 2:10 AM one changes), `m7-settings-summary.test.ts` where it asserts the window, `session-limits.test.ts` (2:00 AM for everyone), frontend `check-in.test.ts` and `late-in-hours.test.ts` where they assert the window. Every other assertion stays.
  - Verify: the m7 and m2 suites, `npm run test -w frontend -- check-in late-in-hours`, `npm run typecheck`.

- [x] **Slice 4: Other readers use sessions (S)**
  - Build: clock gate one span per session; daily summary wording (7.9); `teamToday` from `open_session` / `last_out_at`; `widget-data.ts` whitelist.
  - Files: `activity-clock-gate.service.ts`, `rules/on-the-clock.ts`, `daily-summary.service.ts`, `attendance.service.ts`, `widget-data.ts`.
  - Tests: clock gate with two sessions (activity between them not recorded); `m4-on-the-clock`; daily summary test (`m12-mail-routing`); `widget-data.test.ts` (new fields allowed, "no extra fields" kept); team board test. `docs/ACTIVITY-ONLY-WHEN-CHECKED-IN.md` updated.
  - Verify: `npm run test -w backend -- src/activity src/dashboard test/m4-on-the-clock.test.ts test/m4-alerts.test.ts test/m12-mail-routing.test.ts`.

- [x] **Slice 5: Stored hours and the 7-hour split (M)**
  - Build: `splitHours`; header minutes and `regular_threshold_minutes` (fixed at first session, 420 until slice 6); `evaluate()`, month, team month and today responses carry worked / regular / additional / automatic check-outs (today live). The card's "Time at work today" comes from the server.
  - Files: `attendance-rules.ts`, `attendance-sessions.ts`, `attendance-days.service.ts`, `attendance.service.ts`, contracts, `check-in-state.ts`.
  - Tests: unit tests (your four examples, seconds, gaps); new `backend/test/m7-hours.test.ts` (AC3.1 to 3.5, 3.7, 3.8, AC2.6); frontend card test.
  - Verify: `npm run test -w backend -- src/attendance test/m7-hours.test.ts`.

- [x] **Slice 6: Threshold as a schedule setting + OQ1 (S)**
  - Build: migration adds `work_schedules.regular_minutes_per_day` (default 420, check 60 to 1440). Settings service, contract, audit and the form get the field (with a reason, from a start date). OQ1 check if approved. The day's threshold is still fixed at its first session.
  - Files: `attendance-settings.service.ts`, contracts, `settings-sections-work.tsx`, `settings-attendance-live.tsx`.
  - Tests: AC3.6; `m7-settings-summary.test.ts` new cases (existing ones stay).
  - Verify: `npm run test -w backend -- test/m7-settings-summary.test.ts test/m7-hours.test.ts`.

- [x] **Slice 7: Server-side automatic check-out (M)**
  - Build: pure `idleCloseAt`; `SessionService.lastActivityOf`; `end()` saves the exact last active time; `AttendanceIdleService` and `AttendanceIdleSweeper` (gated); header and `auto_checkout_count`; `on_the_clock` cleared; locked-month skip audit; `lockMonth` moves open sessions to `legacy_unclosed` (H4); S1 outbox event.
  - Files: `session.service.ts`, `session-store.ts`, new idle files, `attendance.module.ts`, `attendance-payroll.adapter.ts` (`lockMonth`), `packages/contracts/src/events.ts`, `docs/EVENTS.md`.
  - Tests: new `backend/test/m7-idle.test.ts`: AC4.1 to 4.3, 4.5, 4.8 to 4.11, 4.14, 4.16, 4.17; activity guard test (polled routes stay passive).
  - Verify: `npm run test -w backend -- test/m7-idle.test.ts src/attendance src/auth/session`.

- [x] **Slice 8: Hooks at idle logout, sign-in and check-in (S)**
  - Build: `closeIfIdle` on `idle_timeout` end, before sign-in creates a session, at check-in start. Errors in the hook are logged and never block sign-in.
  - Files: `session.service.ts`, `auth.service.ts`, `attendance.service.ts`.
  - Tests: `m7-idle.test.ts` adds AC4.6, 4.7, 4.12, 4.13, 4.15 and two real web sessions; `m2-sessions` and `m2-login` pass unchanged.
  - Verify: `npm run test -w backend -- test/m7-idle.test.ts test/m2-sessions.test.ts test/m2-login.test.ts`.

- [x] **Slice 9: Corrections per session (M)**
  - Build: `sessionId` or "add session"; `instantOnWorkDay`; overlap at request and approval; header and lateness; corrections screen lists the day's sessions.
  - Files: `corrections.service.ts`, contracts `correctionRequestSchema`, `corrections-panel.tsx`, `day-sheet.tsx`, `approvals.ts`.
  - Tests: `m7-corrections.test.ts` unchanged; new `backend/test/m7-session-corrections.test.ts` (AC6.1 to 6.5, AC2.5).
  - Verify: `npm run test -w backend -- test/m7-corrections.test.ts test/m7-session-corrections.test.ts`.

- [x] **Slice 10: Views (M)**
  - Build: month view and team month: worked, regular, additional, automatic check-outs per day and month; day detail lists sessions and close reasons (S3); team board "at work" from the open session; day type beside the hours (Q3); S4 report lists.
  - Files: `my-attendance.tsx`, `team-attendance.tsx`, `day-sheet.tsx`, `attendance-screen.tsx`, `logic.ts`, `types.ts`, `live-api.ts`, mock seed.
  - Tests: frontend logic tests for formatting and totals; `npm run typecheck`, `npm run lint`.
  - Verify: `npm run test -w frontend`.

- [x] **Slice 11: Payroll gets the hours (M)**
  - Original build (old run payroll, replaced; see the rebuild note below): port and adapter fields; migration with nullable `payroll_lines` columns; copy at calculation; payroll run screen columns. **No change** to `payroll-calc.ts`, approval, payment or Ledger code. Payslip unchanged.
  - Files: `attendance-payroll.port.ts`, `attendance-payroll.adapter.ts`, `payroll-runs.service.ts`, `schema.prisma`, `packages/contracts/src/payroll.ts`, `frontend/src/features/payroll/`, `backend/test/m8-support.ts`.
  - Tests: new `backend/test/m8-attendance-hours.test.ts` (AC7.1 to 7.4: identical money and Ledger, no new journal line or payroll item); `m8-runs`, `m8-integration`, `m8-access`, `m7-m9-e2e`, `m11-payroll-hidden` unchanged.
  - Verify (now): `npm run test -w backend -- test/m8-attendance-hours.test.ts test/payroll-fixed.test.ts test/m7-m9-e2e.test.ts test/m11-payroll-hidden.test.ts` (through the test-database wrapper).
  - **Rebuilt 2026-12-22 on the fixed salary payroll** (main replaced the payroll runs; owner's choice: keep the hours as information). The hours are copied onto the lines when a month is opened, refreshed and locked (`payroll-months.service.ts`), shown on the Month tab, on the PDF payslip as one information line and as three CSV report columns. Payroll locking no longer locks attendance months (main's change). Files now: `payroll-months.service.ts`, `payroll-documents.service.ts`, `payroll.module.ts`, `packages/contracts/src/payroll.ts`, `frontend/src/features/payroll/logic.ts` and `components/month-tab.tsx`. Tests: `backend/test/m8-attendance-hours.test.ts` (rewritten), `backend/src/payroll/payroll-documents.test.ts`, `frontend/src/features/payroll/logic.test.ts`; `payroll-fixed`, `m7-m9-e2e`, `m11-payroll-hidden` unchanged.

- [x] **Slice 12: Documents, full check, security (M)**
  - Build: `docs/ATTENDANCE-SESSIONS.md` (rules, noon day, 2:00 AM change, day boundaries table, known limits, "checking it by hand"); updates to the docs in Section 12. A full-day test: sessions at 3 PM, 9 PM and 2:10 AM, one idle close, one correction, month view, payroll calculate and approve: money identical. End-to-end specs `m7-live` and `m7-m9-integration` updated and run on the test database.
  - Then the **security-auditor**. Do not deploy if it says NO.
  - Verify: `npm run test -w backend`, `npm run test -w frontend`, `npm run test -w @aceva/contracts`, `npm run typecheck`, `npm run lint`, the two end-to-end specs.
  - By hand, on a backend started with the test database only (Section 13): check in at 6:30 PM, out at 8:00 PM, in at 8:30 PM, keep working past 2:00 AM (not signed out), leave it alone for 31 minutes (closed at the last click, day still on time, "checked out automatically × 1"), sign in again and check in at 2:45 AM (same day). A 9-hour day shows 7 regular and 2 additional. The payroll run screen shows both; net pay unchanged.

## 15. Rollout notes

1. **Never run a migration, query or the default-`.env` backend against Supabase from the developer machine.** Applying slices 1, 6 and 11 needs your explicit OK and a backup first.
2. Migrations are additive, forward-only, all-or-nothing, LF line endings; check the checksum before applying (see the earlier browser-tab migration problem). Tested with the dump and restore round trip.
3. Deploy between 12:30 PM and 6:30 PM Pakistan time: after the noon day change, before anyone starts the evening, so no attendance or web session is mid-shift (U5).
4. After the deploy, compare one day's backfilled totals with the old screen for a few people, and open the day detail of a few people who had an open day, before telling staff. (The S4 report lists were not built in this round; unclosed sessions show in the day detail as "Unclosed (old day)".)
5. **Order matters (code review W3, 2026-12-17).** The new backend reads and writes `sessions.on_the_clock` on every request, so it cannot run against a database without migration 1. Apply the migrations first, then restart the backend. Do not rebuild and start the local backend (`npm start` runs `dist/`, and the default `.env` points at the live database) until the live migration is applied.
6. **Rehearse first (security L4).** Before the live run, restore the latest backup into a scratch local database and apply the three migrations there. The backfill is all-or-nothing, so a surprising old day blocks the deploy rather than damaging data, but the rehearsal finds it in advance.
7. The migration sets `lock_timeout` to 5 seconds and changes the `sessions` table last, so it fails fast instead of making every request wait if a long query is running. If it fails, nothing is kept, but Prisma remembers the failed run and refuses every later one (P3009). Run `npx prisma migrate resolve --rolled-back 20261225090000_m7_attendance_sessions` first, then the deploy again in a quiet moment.
8. Rolling the code back leaves the header originals as they always were and the new columns unused. Nothing is lost.
9. **Merging into `main` is the deploy** (`docs/AUTO-DEPLOY.md`): the server takes the newest `main` by itself as soon as the database has its migrations. Merge only when everything in Section 16 is done.
10. **The gap between the migrations and the new version (code review C1, 2026-12-19).** The server starts building only after the migrations are in, and the old version keeps serving during the build (up to 45 minutes). The old version writes day records without sessions, so a check-in or check-out in that gap is missed by the new one. Therefore: merge first (the version waits: "the database does not have these updates yet"), apply the migrations at the start of the quiet window of note 3 with nobody checked in, ask people not to check in or out until the new version shows in `version.txt`, and follow `aceva-deploy status`.
11. **Gap check, read-only, right after the new version is live:** `SELECT count(*) FROM attendance_records r WHERE COALESCE(r.corrected_check_in_at, r.check_in_at) IS NOT NULL AND NOT EXISTS (SELECT 1 FROM attendance_sessions s WHERE s.record_id = r.id);` must be 0. If it is not, the section between the BEGIN and END ATTENDANCE SESSIONS BACKFILL markers of migration 1 can be run again in one transaction (it adds only days without a session), before those people use the new version. Later, such a day needs a correction. This finds missed check-ins; a check-out made in the gap by someone who was checked in before it also needs a correction.
12. Keep `BACKGROUND_WORKERS` on in production: the automatic check-out sweep runs only then.
13. Tell staff: on the first night everyone who was signed in before the deploy is signed out once at 2:00 AM (their old web session still carries that end). Attendance is not affected.

## 16. Definition of done

Status 2026-12-23: all met except the last item's rollout part (nothing deployed yet; see section 15). Assertions changed beyond slice 3, each to an approved rule and kept as strict: `m12-dashboard` (noon work day, check-in at any time), `shared-exports` (an added session needs its check-in time), `m7-idle` (steps off the exact 30-minute edge), and the M8 tests rewritten for the fixed salary payroll.

* Every acceptance criterion passes, with the command and its output shown.
* The verifier says PASS for each slice; the code-reviewer's Critical items and Warnings are fixed.
* Existing m7, m7-m9, m8 and m2 tests pass. The only changed assertions are the ones listed in slice 3.
* Money check: payroll and Ledger totals identical before and after (AC7.2).
* The security-auditor says OK.
* `docs/ATTENDANCE-SESSIONS.md` written and walked through.
* Nothing applied to or queried on Supabase without your OK and a backup.

## 17. Changes from v1 (audit of 2026-12-17)

| Finding | Severity | Fixed in |
|---|---|---|
| C1 Header sync breaks the "originals never change" database rule | Critical | 5.1, 7.3, AC1.5, slices 1 and 2 |
| C2 Sessions after 2:00 AM land on the next day (lateness, absence) | Critical | D1, 7.1, 7.5, AC2, slice 3 |
| H1 Backfill fails on old open days | High | U1, U2, U4, 7.2, AC8.3, slice 1 |
| H2 No database month lock on sessions | High | 7.2 rule 5, AC1.6, slice 1 |
| H3 2:00 AM sign-out blocks work past 2:00 AM | High | D2, 7.7, AC5, slice 3 |
| H4 Open session in a locked month blocks check-ins | High | 7.6, AC4.17, slice 7 |
| H5 Correction times before 7 PM put on the next day | High | 7.8, AC6.5, slice 9 |
| M1 Threshold should be fixed per day | Medium | 7.3, AC3.6, slices 5 and 6 |
| M2 Hours must be stored | Medium | 7.3, AC3.7, slice 5 |
| M3 Automatic check-outs flood "missed check-out" | Medium | D3, 7.3, 7.5, AC4.10, slices 5, 7, 11 |
| M4 Backend readers missing (`teamToday`, widget whitelist) | Medium | 7.9, slice 4 |
| M5 Frontend files missing | Medium | Section 12, slices 3 and 10 |
| L1 "Can only under-count" was wrong | Low | 7.6 accuracy note |
| L2 Example migration name clashed | Low | Slice 1 |
| L3 Three day boundaries undocumented | Low | 7.10 |
| L4 Payroll test stand-in needs new fields | Low | Slice 11 |
| L5 Jigglers / faked heartbeats | Low | R10, S4 |
| Live-database safety for manual checks | | Section 13 |
| Owner answers recorded; companion idea removed | | Section 3, C1 in scope |
| Deploy window moved to fit the noon day | | Section 15 |
| `btree_gist` dependency removed (cannot be checked on Supabase, D4) | | 7.2 rule 2, U3 |
