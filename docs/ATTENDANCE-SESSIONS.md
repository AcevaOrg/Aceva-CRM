# Attendance sessions: check in many times, automatic check-out, regular and additional hours

December 2026 (branch `working-hours`). For the owner, and for whoever works on attendance, sessions or payroll next.
The approved plan is `docs/PLAN-ATTENDANCE-SESSIONS.md` (v2). Where this guide and the plan differ, this guide describes the
code as it is built. The owner's decisions are recorded in `docs/M7-M9-DECISIONS.md`, section 12.

This guide replaces some rules of `docs/OVERNIGHT-WORKING-HOURS.md` (the check-in window and the 2:00 AM close) and of
`docs/ACTIVITY-ONLY-WHEN-CHECKED-IN.md` (one span per day). Those documents say which parts are replaced.

## 1. The rules in short

| Rule | What it means |
|---|---|
| Official hours stay | The work schedule (today 7:00 PM to 2:00 AM, 15 minutes grace, Monday to Friday) still decides **lateness, absence, working days and payroll days**. It is information for everything else. |
| Check in at any time | There is no check-in window any more. A person can check in at 3:00 PM, at 9:00 PM, at 2:10 AM or on a Saturday. |
| Several sessions a day | Each check-in opens a **work session**. Each check-out closes it. A day can have many sessions. The time between sessions never counts. |
| One open session | A person can have only one open session at a time. A second check-in while one is open is refused. |
| Limits against misuse | At most **30 sessions** in one work day, and a new check-in only **30 seconds** or more after the last check-out. These stop a script from filling the database; normal use never reaches them. |
| Work day changes at noon | A session that starts between **12:00 PM on day D and 11:59 AM on day D+1** belongs to **work day D**. So 3 PM, 9 PM and 2:10 AM are all the same evening. |
| A session stays on its day | A session belongs to the work day of its **check-in**, wherever its check-out falls. 11 PM to 3 AM counts 4 hours on the evening's day. |
| 7 hours regular | The first **7 hours** of a work day are **regular hours**. Everything above is **additional hours**. The same on weekends and holidays. |
| Additional hours are information | No overtime pay and no rate. The payslip shows the hours on one line marked "for information only" (section 9). Salary, payroll approval, payment and the Ledger are unchanged. |
| Automatic check-out | After **more than 30 minutes without activity** the person is checked out, at the time of their **last activity**. |
| Logout is not check-out | Pressing Log out does **not** check the person out. |
| No 2:00 AM sign-out while checked in | A person with an open session is not signed out at 2:00 AM. The 12-hour and idle limits still apply. |
| Nothing closes at 2:00 AM | The old "close the day at the end of hours" job is retired. |

## 2. The work day (noon to noon)

The attendance work day runs **from 12:00 noon to 11:59 AM the next morning** (Pakistan time). It is used for check-in,
check-out, the attendance card, corrections, daily hours, lateness, absence, the activity clock gate and payroll.

Examples on the 7 PM to 2 AM schedule with 15 minutes grace:

| Check-in | Work day | Late? |
|---|---|---|
| Tuesday 3:00 PM | Tuesday | On time (early) |
| Tuesday 9:00 PM | Tuesday | 105 minutes late |
| Wednesday 1:00 AM (first check-in of the night) | Tuesday | 345 minutes late |
| Wednesday 2:10 AM | Tuesday | (continuing the night) |
| Wednesday 11:59 AM | Tuesday | |
| Wednesday 12:00 PM | Wednesday | On time (early) |

**Old schedules that start before noon (the hybrid rule).** The work day of calendar date C really starts at the
**earlier of 12:00 noon and the start of the schedule in force on C**. With no schedule it is noon. For the live 7 PM schedule
and every new schedule this is exactly noon, because Settings now refuses a schedule that starts before noon (section 10).
It only matters for an **old** schedule such as 9:00 AM to 6:00 PM (the development seed most tests use): there a 9:15 AM
check-in stays on its own day instead of landing on the day before.

Days stored before this change keep their stored work date. Nothing in the history is moved.

**Three day boundaries live side by side:**

| Boundary | Used for |
|---|---|
| Attendance work day (noon) | Attendance, hours, lateness, absence, corrections, payroll attendance facts |
| Company day (2:00 AM) | Activity summaries and timeline, chat, sales, tasks "due today", notifications, home (`docs/PLAN.md`) |
| Calendar day | Invoices, payments, ledger, payroll paid-on and other record dates |

So a session from 3:00 AM to 5:00 AM is on the previous evening's **attendance** day, but on the new **company** day in the
activity summary.

Code: `attendanceWorkDayOf`, `instantOnWorkDay` and `ATTENDANCE_DAY_CHANGES_AT_MINUTE` (720) in
`packages/contracts/src/shared.ts`; `workDayOf`, `workDayBoundary` and `workDayStart` in
`backend/src/attendance/attendance-rules.ts`; `CalendarSlice.workDayOf` in `work-calendar.service.ts`.

## 3. Lateness and absence

* **Late:** only the **first** check-in of a work day counts, and only on a working day of the schedule. It is late when it is
  after start + grace, counted in minutes from the midnight that starts day D. Later sessions never change it. A correction that
  adds an earlier first session recomputes it.
* **Present:** any session on a working day (as before).
* **Absent:** a working day with no session and no approved leave, **once the work day is over** (noon the next day). Before
  that the day shows "not in yet".
* Weekend and holiday sessions keep the old status rules. They never change the present or absent counts.
* Automatic check-outs **never** change a day's status (on time or late stays as it is).

## 4. Hours: regular and additional

* A day's **worked minutes** = the closed sessions added together, in milliseconds, then rounded **down** once to whole minutes.
  So 7 h 0 m 59 s is 420 minutes.
* **Regular** = the smaller of worked and the day's threshold. **Additional** = worked minus regular. Regular + additional is
  always equal to worked.
* The threshold is **fixed at the day's first check-in**, from the schedule in force on that work day
  (`work_schedules.regular_minutes_per_day`, default 420 = 7 hours, allowed 60 to 1440). Changing the schedule later never
  changes that day or any earlier day. A day with no schedule uses 420. Old days got 420.
* The same rule applies on every day, weekends and public holidays included. The day type is shown beside the hours.
* An open session is **not** in the stored total. Only the attendance card shows it, live (`liveWorkedMinutes`), and it is
  never stored or sent to payroll.
* Month totals are the sums of the stored day totals.

| Day total | Regular | Additional |
|---|---|---|
| 5 h | 5 h (300) | 0 |
| 7 h | 7 h (420) | 0 |
| 8 h | 7 h (420) | 1 h (60) |
| 9 h | 7 h (420) | 2 h (120) |
| Two 4-hour sessions with a gap | 7 h (420) | 1 h (60); the gap is not counted |

## 5. Automatic check-out after 30 minutes without activity

**The rule.** When a person has an open session and has had **more than 30 minutes** with no activity, the session is closed.
The check-out time is the person's **last activity**, not the moment the system noticed. Exactly 30:00 still stays open; 30:01
closes. If there was no activity at all after the check-in, the session is closed at the check-in time (0 minutes) and the
audit row says so.

**What counts as activity.** Only the existing signals of the Aceva website tabs: requests that count as activity, and the
"still here" heartbeat when the mouse or keyboard was really used that minute. The browser companion and the Windows helper do
**not** count (owner decision). Polled routes (the top bar's `GET /attendance/today`, notifications, home) never count.
The server reads "last activity" as the newest last-active time over **all** the person's web sessions, on every device
(`SessionService.lastActivityOf`). So if the person is active on another device, the session stays open.

**Accuracy.** The heartbeat is sent once a minute, so the stored last activity can be up to about one minute after the person's
last real input. This is accepted.

**Shared across tabs.** All Aceva tabs of one browser share one idle timer (`frontend/src/hooks/shared-activity.ts`, used by
`use-session-timers.ts`). Input in one tab keeps the others from logging out. A sign-out in one tab sends the other tabs to
the login screen at once. The tabs talk through `BroadcastChannel`, or `localStorage` where a browser has none. The finance
10-minute limit stays per screen.

**Who notices first.** Four places call the same check (`AttendanceIdleService.closeIfIdle`). Whoever comes first closes the
session; the others find nothing to do, because the close is one guarded update.

| Trigger | When |
|---|---|
| Idle logout | A web session ends for being idle (`idle_timeout`: a request, the session sweeper, or a believed idle claim from the browser) |
| Sign-in | Before a new web session is created (also when a password change creates the replacement session) |
| Check-in | At the start of every check-in |
| The idle sweeper | Every minute (`AttendanceIdleSweeper`). Switched off when `BACKGROUND_WORKERS=off` |

The three hooks run even when background workers are off, but only for the person's own requests. A failing hook is logged and
never blocks a sign-in or a logout.

**It works without the browser.** Closed browser, lost internet, laptop asleep: the sweeper on the server closes the session at
the last activity by itself.

**Counted separately.** An automatic check-out is **never** a "missed check-out". `missed_checkout` keeps its old meaning: only
the old 2:00 AM close set it, and new days never set it. Automatic check-outs are counted in `auto_checkout_count` on the day,
in the month totals and on the payroll line. The day detail shows "Checked out automatically at ... (no activity for 30
minutes)".

**A locked month.** A session whose work day is in a locked month is never changed. The skip is audited once
(`attendance.auto_check_out_skipped`). In practice it does not happen: locking a month already marks such sessions unclosed
(section 8).

**What the person sees.** Coming back after more than 30 minutes, they are signed out (idle limit) and must sign in and check in
again. The idle time is not counted.

## 6. Sign-out rules (web sessions)

| Rule | Who |
|---|---|
| 30 minutes without activity (10 on finance screens) | Everyone, checked in or not (unchanged) |
| 12 hours after sign-in at most | Everyone. New sign-ins store exactly 12 hours as their end. A database rule now refuses any session end later than 12 hours after it was created. |
| 2:00 AM sign-out | **Only people who are not checked in.** A person with an open attendance session keeps working past 2:00 AM. |

* Each web session has a flag `on_the_clock` (also in its Redis copy). The server sets it to true on all the person's live web
  sessions at check-in, and at sign-in when the person still has an open session. It sets it to false at check-out and at an
  automatic check-out. Nothing the browser sends can set it. For the 2:00 AM decision the server always confirms the flag in
  PostgreSQL.
* A person who checks out after 2:00 AM is signed out at their next request (or by the sweeper within a minute).
* A person who reaches 12 hours signs in again. If they were away 30 minutes or less, their attendance session simply continues.
* **Change-over night:** web sessions created **before** the deploy keep the end they stored, which is the 2:00 AM. So on the
  first night they still end at 2:00 AM, even when checked in.
* **Password change** creates a replacement session. It follows the same rule: it is on the clock when the person is checked in.
* The remember-me cookie never lives longer than the session's stored end, and never longer than 12 hours.
* **Manual logout does not check out.** If the person does not come back, the automatic check-out closes the session at their
  last activity after 30 minutes.

Code: `backend/src/auth/session/session-limits.ts` (`sessionEndReason`, `nightlySignOutDue`, `newSessionAbsoluteEnd`),
`session.service.ts` (`setOnTheClock`, `lastActivityOf`, `closeIdleAttendance`), `session-hooks.ts` (the small registry that
lets the session code call attendance without importing it), `session-cookie.ts`, `backend/src/auth/auth.service.ts`.

## 7. Corrections per session

A correction now fixes **one session**, or **adds a missing session**.

* `sessionId`: the session to fix. It may be left out only when the day has exactly one session (the old behaviour). With
  several sessions it is refused with `400 choose_session`.
* `addSession: true`: add a missing session. It needs both times and no `sessionId`.
* A day with no session at all and no `sessionId`: the request adds a session (the old "forgot to check in" day).
* Typed clock times are placed on the work day: **12:00 to 23:59 is on day D, 00:00 to 11:59 is the morning after**
  (`instantOnWorkDay`; with an old pre-noon schedule the boundary is that schedule's start). Placed this way a check-in always
  lies inside work day D.
* Overlap with another session of the person is checked when the request is made **and** again at approval. The database
  trigger is the last line of defence.
* Routing, "never your own", one pending request per day, the month lock, the audit and the outbox event are as before.
* Approval writes `corrected_check_in_at` / `corrected_check_out_at` on that session (originals are kept), or creates a new
  session with `origin = correction`. Then the day header is rewritten and lateness is recomputed.
* A session closed automatically is corrected the same way. The automatic close never writes a corrected time.
* An **older** request without a session, approved after the day got more sessions, fixes the **first** session.
* An **added** session with no check-out becomes the running session only when it is on the work day it is now (and nothing
  else is open). On a past day it is stored as `legacy_unclosed` (0 minutes until a check-out is given by another correction).
* A day with one session keeps the corrected times on the day record too, as before.

| Code | HTTP | When |
|---|---|---|
| `choose_session` | 400 | The day has several sessions and no `sessionId` was given |
| `session_not_found` | 404 | The `sessionId` is not one of the person's sessions on that day |
| `overlaps_session` | 409 | The times overlap another session of the person (at request or approval) |
| `invalid_times` | 400 at request, 409 at approval | Check-out before check-in, or an added session without a check-in |
| `too_many_sessions` | 409 | Adding a session to a work day that already has 30 |
| `future_time` | 400 | A requested time is later than now |
| `correction_pending` | 409 | A request for that day is already waiting |
| `period_locked` | 409 | The month is locked |

## 8. Locking a month

When the attendance month is locked (`AttendancePayrollPort.lockMonth`), every session of that month that is
**still open** is first set to `state = legacy_unclosed`, in the same transaction and before the lock row is written. Its day
header is rewritten (the session counts 0 minutes and is not "open"), and each one gets an audit row
`attendance.session_unclosed_at_lock`. So an open session can never stay frozen in a locked month and block the person's next
check-in.

Since the fixed salary payroll (merged from main in December 2026), locking a **payroll** month no longer calls `lockMonth`:
payroll does not read attendance for money any more, so attendance months stay open and corrections to past months stay
possible. The lock and its open-session rule are kept and tested (`backend/test/m8-attendance-hours.test.ts`) for whenever
attendance months are locked again.

## 9. Payroll (information only)

* The month summary that payroll reads (`AttendanceMonthSummary`) adds `regularMinutes`, `additionalMinutes` and
  `autoCheckouts`: sums of the stored day totals over the month's work days on which the person was employed, weekends and
  holidays included. A running session counts 0.
* The fixed salary payroll (`payroll-months.service.ts`) copies them onto three **nullable** columns of `payroll_lines`
  (`regular_minutes`, `additional_minutes`, `auto_checkouts`) when Finance **opens** or **refreshes** a month, and once more
  when it **locks** the month (written just before the lock, because the database freezes a locked month's lines). After the
  lock they are the figures **as at the lock**: a session still running then counts 0, and an attendance correction approved
  later does not change the payroll line (attendance months stay open). Lines made before this change show "Not recorded"
  (never 0).
* The payroll **Month** tab has an "Hours worked" column (regular hours, then additional hours and automatic check-outs when
  there are some). The **PDF payslip** shows one "Hours worked ... (information only)" line under the net salary, and the
  monthly CSV report ends with three columns: Regular hours, Additional hours, Automatic check-outs. None of them is an amount.
* **No money changes.** `payroll-calc.ts`, the line amounts, payments and totals are not touched, and the fixed salary
  payroll posts nothing to the Ledger. There is no overtime setting, rate or pay line.

## 10. Schedules

* A new work schedule must start **at or after 12:00 PM**. An earlier start is refused: `400 schedule_starts_before_noon`,
  "Working hours must start at or after 12:00 PM because the attendance day changes at noon."
* Existing schedules are not touched, even ones that start before noon (see the hybrid rule in section 2).
* A schedule has a new field `regularMinutesPerDay` (default 420, 60 to 1440). It is saved with a reason and a start date, like
  the rest of the schedule, and audited in `settings.work_schedule.created`.
* Check-in no longer depends on the schedule's hours. The office-network rule (`officeOnlyCheckIn`) still applies to every
  check-in.

## 11. Other readers

| Reader | What changed |
|---|---|
| Activity clock gate (`activity-clock-gate.service.ts`) | Activity is recorded only inside a session: **one span per session**, the gaps are off the clock. An open session runs on. Old unclosed days switch nothing on. See `docs/ACTIVITY-ONLY-WHEN-CHECKED-IN.md`. |
| Daily summary (08:30) | At 08:30 yesterday's work day is still open until noon, so the line now says "N people not checked in: yesterday, by 08:30" (one person: "1 person not checked in"), not "absences". |
| Team board and `team_today` widget | "At work" comes from the open session, "checked out" from the last check-out, "late" from the first check-in. Each row has `workedMinutes`. |
| Home `check_in` widget | Adds `openSession`, `sessionCount`, `workedMinutes`, `regularMinutes`, `additionalMinutes`, `liveWorkedMinutes`, `autoCheckouts`. Never the session list or its times. |
| Performance scorecard | Still a stand-in, unchanged. When it is built it must read the day header, not the sessions. |

## 12. Data model

### The new table `attendance_sessions`

One row per session, under the day record (`attendance_records`, now the "day header").

| Column | Meaning |
|---|---|
| `id`, `employee_id`, `record_id`, `work_date` | Whose session, which day header, which work day |
| `check_in_at`, `check_out_at` | Original server times. Set once, never changed |
| `corrected_check_in_at`, `corrected_check_out_at` | Set only by an approved correction |
| `check_in_ip`, `check_out_ip` | As before. Never shown in any view |
| `origin` | `live` (the check-in button), `correction` (added by an approved correction), `backfill` (copied from an old day) |
| `close_reason` | `manual`, `idle` (automatic check-out), `end_of_hours` (the old 2:00 AM close, history only), `correction`. Empty while open |
| `state` | `active`, or `legacy_unclosed` (never closed: counts 0 minutes, is never "open", ignored by the open-session and overlap rules) |
| `legacy` | True for rows copied by the backfill |
| `last_activity_at`, `auto_closed_at` | For an automatic check-out: the last activity used, and the moment it was noticed |
| `created_at`, `created_by`, `updated_at`, `updated_by` | As other tables |

"Effective" times are the corrected time when there is one, otherwise the original.

### Database rules (they hold even if the app is bypassed)

| Rule | How |
|---|---|
| One open session per person | Partial unique index `attendance_sessions_one_open` on `employee_id` where there is no check-out (original or corrected) and `state = 'active'` |
| No overlap | Trigger `attendance_sessions_no_overlap`. Takes a per-person transaction lock, then refuses a row whose effective range overlaps another active session of the person (an open session runs to "infinity"). Half-open, so back-to-back is allowed. Created **after** the backfill; backfilled rows are not checked on insert. Message marker `(overlaps_session)`. No database extension needed |
| Order | CHECK: check-out not before check-in (originals and effective times) |
| Only a correction may lack an original check-in | CHECK: `check_in_at` is set unless `origin = correction`, and such a row has a corrected check-in |
| Originals kept, never deleted | Trigger `attendance_sessions_protect` (`protect_attendance_session`) |
| Locked month | The same trigger refuses any insert or update whose `work_date` is in a locked month |
| Matches the header | The same trigger: the person and work day must equal those of the day record, and person, work day and record never change |
| 12-hour web sessions | CHECK `sessions_absolute_within_12h` (`NOT VALID`: new and changed rows are checked, old rows are not read) |

### New columns on the day header `attendance_records`

All written by one function, `headerFrom(sessions, threshold)` (`backend/src/attendance/attendance-sessions.ts`), in the
**same transaction** as every session change (`AttendanceSessionsService.rewriteHeader`).

| Column | Meaning |
|---|---|
| `first_in_at` | Earliest effective check-in of the day (lateness, "checked in at") |
| `last_out_at` | Latest effective check-out; empty while a session is open |
| `open_session` | A session is open now ("at work") |
| `worked_minutes`, `regular_minutes`, `additional_minutes` | Stored totals of the closed sessions. A CHECK keeps them whole, not negative, and regular + additional = worked |
| `regular_threshold_minutes` | The threshold fixed at the day's first session (empty: 420) |
| `auto_checkout_count` | Sessions closed by the idle rule |

The header's original `check_in_at` / `check_out_at` are the **first** session's original times. They are written once and
never rewritten (the old database rule is kept, not weakened). `late_minutes` is recomputed only when the first effective
check-in changes. `missed_checkout` and `auto_closed_at` keep their old meaning (old 2:00 AM closes only).

Other new columns: `sessions.on_the_clock` (section 6); `attendance_corrections.session_id` and `add_session` (section 7);
`work_schedules.regular_minutes_per_day`; `payroll_lines.regular_minutes`, `additional_minutes`, `auto_checkouts`.

### The backfill (copying old days)

Migration `20261225090000_m7_attendance_sessions` copies every old day into one session. Live data was never read to write it.

* A day with an effective check-in gets one session with the day's original and corrected times, `legacy = true`,
  `origin = backfill` (or `correction` when a correction created the day and it has no original check-in).
* `close_reason`: `end_of_hours` when the old 2:00 AM job closed it (and no correction replaced the check-out), `manual` when it
  has an effective check-out, empty while open.
* A day with a check-in but **no** check-out: the newest such day per person whose work date is today or yesterday (Pakistan
  calendar) stays `active`, the one open session. Every other one becomes `legacy_unclosed` (no hours, no invented end time,
  shown for correction).
* The header columns are filled for each copied day (threshold 420, worked = out minus in, rounded down once).
* A day with no effective check-in gets no session.
* Locked months are copied too (their triggers are switched off for this section only, inside the transaction; nothing changes
  in meaning).
* The migration opens its own transaction (all-or-nothing). `backend/test/m7-sessions-db.test.ts` runs the backfill on every
  kind of old row and checks that a deliberately failing copy leaves nothing behind.

### Migrations

| Migration | Adds |
|---|---|
| `20261225090000_m7_attendance_sessions` | The table, enums, header columns, correction columns, `sessions.on_the_clock`, the 12-hour check, triggers, index, backfill, then the overlap trigger |
| `20261225090100_m7_schedule_regular_minutes` | `work_schedules.regular_minutes_per_day` (default 420, check 60 to 1440) |
| `20261225090200_m8_payroll_attendance_hours` | The three nullable `payroll_lines` columns (never negative) |

All three are additive. Applying them to the live database needs the owner's explicit OK and a backup first.

## 13. Audit actions and the event

| Audit action | When | Details |
|---|---|---|
| `attendance.checked_in` | Each check-in | `date`, `sessionId`, `lateMinutes`, `workingDay` |
| `attendance.checked_out` | Each manual check-out | `date`, `sessionId` |
| `attendance.check_in_refused` | A check-in refused by the office-network rule | `date`, reason `outside_office_network` |
| `attendance.auto_checked_out` (new) | The idle rule closed a session (actor: the system) | `empId`, `sessionId`, `date`, `lastActivityAt`, `closedAt`, `detectedAt`, `idleMinutes`, `noActivityAfterCheckIn` |
| `attendance.auto_check_out_skipped` (new) | The idle rule found a session in a locked month; once per session | `sessionId`, `date`, `detectedAt`; reason `period_locked` |
| `attendance.close_day_retired` (new) | An old 2:00 AM close job, planned before the change, ran and did nothing | `plannedCloseAt` |
| `attendance.session_unclosed_at_lock` (new) | Locking a month marked an open session `legacy_unclosed` | `sessionId`, `empId`, `workDate` |
| `attendance.correction_requested`, `attendance.correction_approved` | As before | now also `sessionId` and `addSession` |
| `settings.work_schedule.created` | As before | now also `regularMinutesPerDay` |

The old action `attendance.auto_closed` stays in the history; nothing writes it any more.

**Outbox event `attendance.auto_checked_out`, version 1** (actor `system`): `empId`, `date` (the work day), `sessionId`,
`closedAt` (the check-out time = the last activity), `idleMinutes` (whole minutes from `closedAt` to the moment it was noticed).
No reader makes a notice from it: it is listed in `UNMAPPED_EVENTS` (`backend/src/notifications/rules/notification-mappers.ts`).
See `docs/EVENTS.md`.

## 14. Known limits

* The close time can be up to about one minute after the last real input (heartbeat once a minute).
* A mouse jiggler or a faked heartbeat keeps a session open. The 12-hour sign-in limit still applies.
* The browser companion and the Windows helper do not count as activity.
* The report lists of the plan's S4 (sessions open over 12 hours, unclosed in a locked month, `legacy_unclosed` days) have no
  screen of their own yet. Unclosed sessions show in the day detail as "Unclosed (old day): ask for a correction".
* The first night after the deploy, web sessions created before it still end at 2:00 AM.
* Deploy between 12:30 PM and 6:30 PM Pakistan time, after the noon day change and before anyone starts the evening.
* Deploy order: apply the three migrations first, then restart the backend. The new backend does not work against the old database.
* Rehearse the migrations on a restored backup copy before the live run.

## 15. Checking it by hand

Only on a backend started with the **test** database (never the default `backend/.env`, which points at the live database).
Schedule 7 PM to 2 AM, grace 15, Monday to Friday.

1. Check in at 6:30 PM: on time. Check out at 8:00 PM. Check in again at 8:30 PM: a second session, lateness unchanged.
2. Keep working past 2:00 AM: you are **not** signed out, and nothing is closed.
3. Leave it alone for 31 minutes: the session is closed at your last click, the day is still on time, the day shows
   "checked out automatically × 1".
4. Sign in again and check in at 2:45 AM: the session is on the same (previous evening's) day.
5. A 9-hour day shows 7 regular and 2 additional hours.
6. Ask for a correction of one of the sessions, then add a missing session. Approve both as the routed approver.
7. Open (or refresh) the payroll month: the Month tab shows the hours; net pay is unchanged. Lock it and download a payslip:
   it shows the hours as information.

Tests: `backend/test/m7-sessions.test.ts`, `m7-sessions-db.test.ts`, `m7-hours.test.ts`, `m7-idle.test.ts`,
`m7-session-corrections.test.ts`, `m2-night-signout.test.ts`, `m8-attendance-hours.test.ts`;
`backend/src/attendance/attendance-sessions.test.ts`, `attendance-rules.test.ts`; `backend/src/payroll/attendance-hours-port.test.ts`;
`packages/contracts/src/attendance-day.test.ts`; `frontend/src/hooks/shared-activity.test.ts`,
`frontend/src/features/attendance/sessions.test.ts`, `frontend/src/features/payroll/logic.test.ts`.
