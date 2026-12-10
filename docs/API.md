# Aceva API

Base URL (development): `http://localhost:4000/api/v1`
Interactive documentation (Swagger UI): `http://localhost:4000/api/docs`
Machine-readable OpenAPI JSON: `http://localhost:4000/api/docs-json`

Request and response shapes are defined once, in `packages/contracts/src` (Zod schemas), and shared with the website.

Every answer carries an `X-Request-Id` header (the same id is stored with the request's audit log rows and activity
records; quote it when reporting a problem).

**Company structure used by these rules** (final): Level 1 CEO / Founder / Owner (role key `owner`, one person; sees
everything, approves and manages nothing), Level 2 Director (`director`, the only approver and the org administrator,
holds the HR and sales-manager duties), Level 3 CTO (`cto`), Level 4 Sales (`sales`) and Finance (`finance`, with the
Finance duty), Level 5 Developer / SQA (`employee`). Everybody reports to a strictly higher level; no same-level line
is configured.

## How requests are protected

- **Login gives an HttpOnly session cookie** (`aceva_session`, SameSite=Lax, Secure in production). Page scripts cannot read it.
- **Every request is checked on the server**: session still valid (30 minutes idle, 10 on finance screens, 12 hours in total),
  login finished (password changed, 2FA done), permission, and hierarchy scope. Failures are `401` (not logged in) or `403`
  (not allowed) and every refusal is written to the audit log.
- **Requests that change data** (anything but GET) must carry the header `X-CSRF-Token` (given at login and by `GET /auth/me`),
  and, when the browser sends an `Origin`, it must be the Aceva website.
- A route with no declared access rule is refused (fail closed).
- Errors: `{ statusCode, code, message }`. Validation failures also carry `issues: [{ path, message }]`; reporting-line and
  level failures carry `violations: [{ code, message }]`. Unfinished logins return `403` with `code: "auth_incomplete"` and `stage`.
- People are identified by Emp-ID (`ACV-0001`) in URLs and responses, never by internal UUID. Times are ISO 8601 in UTC.

## GET /health

No login needed. `{ "status": "ok", "database": "up", "time": "...", "version": "0.1.0" }`

## M2: login and sessions

| Method and path | Who | What it does |
|---|---|---|
| `POST /auth/login` | public | Body `{ empId, password, rememberMe? }`. Answer `{ status, retryAfterSec?, csrfToken? }` with `status` one of `ok`, `password_change_required`, `2fa_required`, `2fa_setup_required`, `locked`, `invalid`, `rate_limited`. Sets the session cookie unless refused. Unknown Emp-ID and wrong password look the same. |
| `POST /auth/logout` | logged in | Ends this session now (all stores). Optional body, strict (any other field or value gives 400): `{ reason: "idle_timeout", financeScreen?: boolean }`, sent by the browser when its idle timer ran out with the tab open. The server records the session as `idle_timeout` (Module 4 shows "Timed out") only if it was idle for at least the limit minus 2 minutes (28 minutes, or 8 on a finance screen; the browser's own limits are 30 and 10 minutes). Otherwise it is a normal clicked logout. An idle logout does not count as activity (it does not move last-active). No body is a plain logout. Like every change, it needs `X-CSRF-Token` |
| `GET /auth/me` | logged in, even if unfinished | Who I am, `stage`, permissions, `twoFactorRequired`, `csrfToken`, `rememberAllowed` |
| `POST /auth/2fa/setup` | logged in, even if unfinished | Starts authenticator set-up. Returns `{ secret, otpauthUrl }` once; the secret is stored encrypted |
| `POST /auth/2fa/verify` | logged in, even if unfinished | Body `{ code }` (6 digits). The first correct code confirms the set-up. 5 wrong codes end the session. A code works once. |
| `POST /auth/2fa/disable` | logged in | Body `{ password, code }`. Only where 2FA is optional |
| `GET /auth/2fa` | logged in | `{ required, enabled, enabledAt? }` |
| `POST /auth/password/change` | logged in, even if unfinished | Body `{ currentPassword?, newPassword }` (min 10 characters, not one of the last 3). Ends every session on every device and starts a fresh one here |
| `POST /auth/password/forgot` | public | Body `{ empId }`. Always `{ sent: true }`. Emails a one-time link (15 minutes) to the official acevatech.com address, if there is one. Someone who has never chosen a password gets the welcome version of the page, which also shows the tracking policy |
| `POST /auth/password/reset` | public | Body `{ token, newPassword }`. The link works once; ends every session |
| `GET /auth/sessions` | logged in | My devices |
| `DELETE /auth/sessions/:id` | logged in | Log out one of my other devices (someone else's session looks like it does not exist) |
| `DELETE /auth/sessions` | logged in | Log out all my other devices |
| `GET /auth/login-history` | logged in | My recent logins and failed attempts |
| `POST /auth/step-up` | logged in | **Confirm again.** Body `{ password, code? }`. The server checks the password and, for people with an authenticator, the current code (a code works once). Wrong answers get one message; 5 wrong in 15 minutes end the session. A correct answer allows risky actions for 5 minutes in this session only (`validForSec: 300`). Needed for bank-account reveal, salary reveal and pay edits (otherwise 403 `step_up_required`) |
| `POST /auth/employees/:empId/unlock` | `auth.unlock_account`, above them in the line or HR duty; the CEO / Founder / Owner only for his direct report (the Director) | Unlock a locked account |
| `POST /auth/employees/:empId/force-logout` | `session.force_logout`, below the caller | Ends every session on every device at once |
| `POST /auth/employees/:empId/reset-2fa` | `auth.reset_two_factor`: the Director (below them in the line), HR duty (lower rank), the CEO / Founder / Owner (only his direct report, the Director). Never yourself, same level or upward | Body `{ reason }`. Lost authenticator phone: deletes the old secret, ends every session, and the person must enrol a new authenticator at next login. Audited (`auth.2fa.reset`, with the rule used: `director`, `hr_duty` or `owner_direct_report`). |
| `POST /auth/employees/:empId/temporary-password` | `auth.set_temporary_password` (Director, HR duty) | For people with no official email only. The password is shown once and must be changed at next login |

Limits: 5 wrong passwords lock the account (a higher level or HR unlocks it). From one internet address, failures are
slowed after 5 in 5 minutes and blocked after 15 in 15 minutes. "Remember me" never applies to Finance users.

## M1: hierarchy and access control

| Method and path | Who | What it does |
|---|---|---|
| `GET /access/me` | logged in | My level, role, duties and effective permissions (role + duty) |
| `GET /access/roles`, `/access/duties`, `/access/permissions` | `org.view` | Roles with permissions; extra duties; the permission catalogue (read only) |
| `GET /org/tree` | `org.view` | The organisation chart as a tree |
| `GET /org/team`, `GET /org/team/:empId` | logged in / scope: me or below | Me and everyone below me (filter runs in the database); one person, refused when above or beside me |
| `PATCH /org/employees/:empId/level` | `org.manage` (the Director), below the caller | `{ level: 2..5, roleKey?, reason }`. Validated against the reporting lines; nobody can assign a level at or above their own, so the Director assigns Levels 3 to 5 |
| `PATCH /org/employees/:empId/reporting-line` | `org.manage`, below the caller | `{ reportsToEmpId, reason }`. The Director only. No loops, no self, no reporting to the same or a lower level (no same-level pair is configured) |
| `POST /org/employees/:empId/duties`, `DELETE .../duties/:dutyKey` | `duty.assign` (Director), below the caller | `{ dutyKey, reason }` / `{ reason }` |
| `GET /org/departments` | `org.view` | Departments (with their explicit head) and offices with headcount |
| `POST /org/departments`, `PATCH /org/departments/:code`, `POST /org/departments/:code/deactivate` | `org.manage` (the Director) | `{ name, headEmpId?, reason }`, `{ name?, headEmpId?, reason }`, `{ reason }`. Heads are chosen explicitly and audited; deactivating needs an empty department |
| `POST /org/offices`, `PATCH /org/offices/:code`, `POST /org/offices/:code/deactivate` | `org.manage` | `{ name, city?, reason }` and similar |
| `GET /org/changes` | `audit.view` | Recent access changes, from the audit log |
| `POST /stand-ins`, `GET /stand-ins`, `DELETE /stand-ins/:id` | `standin.manage` / logged in | `{ standInEmpId?, startsOn, endsOn, reason? }`. No stand-in means approvals go up the chain. Overlaps and conflicts are refused |
| `GET /approvals/route/:empId?date=&afterSeat=` | scope: me or below | Who approves this person's request on a date (real reporting chain, stand-ins, people who left are passed over). The CEO / Founder / Owner approves only for his direct report (the Director); for anyone further down his seat is skipped (`direct_reports_only`) and the request waits for the Director |
| `GET /approvals/can-approve/:empId` | scope: below me | May I approve right now? Never my own |
| `GET /access/can-assign-task/:empId` | logged in | Tasks only move down my reporting line |

Every change writes an audit record (who, what, before and after, and the reason) in the same database transaction.

## M3: employee profiles, joining and leaving

| Method and path | Who | What it does |
|---|---|---|
| `GET /employees?q=` | everyone logged in | Staff directory: Basic fields only (Emp-ID, name, designation, department, office, official email, `hasPhoto`). People who have left are not listed |
| `GET /employees/:empId` | everyone logged in | The profile with only the sections the caller may see (`basic` always; `job`: self, above, Director/HR; `personal` and `documents`: self, HR, Director and above; `pay`: self, the Director, the CEO / Founder / Owner (view only), finance duty; `history`). `access` says what the caller may edit. CNIC and bank account are masked. **Salary amounts are never in the profile or the history**: `pay` has only `salaryOnFile`, the bank name and the masked account; the amounts come from the reveal below |
| `PATCH /employees/:empId/basic` | Director or HR, for people of lower rank | Name, designation, department/office (codes), official email. Old values go to the history |
| `PATCH /employees/:empId/job` | Director or HR for joining date, type, capacity; **the Director only** for `level` and `reportsToEmpId` (through the Module 1 rules) | Needs `reason`. Status cannot be changed here (use the leaving workflow) |
| `PATCH /employees/:empId/personal` | the employee (phone, home address, emergency contact) or Director/HR (also CNIC) | History keeps old values; CNIC is stored encrypted |
| `PATCH /employees/:empId/pay` | Director only, never their own | Needs `reason`. Base salary, allowances total, bank name, account number (encrypted) |
| `POST /employees/:empId/reveal` | whoever may see that section | Body `{ field: cnic\|account\|salary }`. Returns `{ value }` (salary: `{ value, allowances }`). **Every reveal is permission-checked and audited** (the value is never logged) |
| `POST /employees` | `people.manage` (HR duty) or `org.manage` (the Director) | Joining workflow. **HR only STARTS a hire** (Level 4 or 5): the answer is `{ status: 'pending_approval', requestId }`; no employee, Emp-ID, login or email exists yet. **The Director creates directly** (Levels 3-5, never at or above their own level): `{ status: 'created', empId, welcomeEmailSent }`. Pay may be included only by the Director. **A Level 4 hire in the Finance department gets the finance role and, when the Director authorizes the hire, the Finance duty with it** (reason "Hired into Finance", audited as `duty.assigned` with `automatic: true`), so the person can prepare finance work from the first day; approvals stay with the Director. The CEO / Founder / Owner hires nobody (403) |
| `GET /hire-requests?status=` | the Director, HR, the CEO / Founder / Owner (view only) | Requests (no personal or pay details) |
| `POST /hire-requests/:id/approve` | `people.approve_hire`: **the Director**, for every request except the Director's own; a request the Director made is decided by the **Owner** (only that kind). Never your own (`403 self_approval`); the Director on the Director's own request `403 owner_decides`; the Owner on anyone else's request `403 owner_decides_director_only`; below the Director, never a hire at your own level or above (`403 level_not_allowed`) | Body `{ level?, reportsToEmpId? }` (they may correct the proposal; the reporting rules apply). Now the Emp-ID is generated, the login is created and the welcome email is sent. The email carries a one-time link (7 days) where the person chooses their own password; no password is ever sent. A request is decided once |
| `POST /hire-requests/:id/reject` | `org.manage` | Body `{ reason }` |
| `GET /employees/unresolved-reports` | the Director, HR, the CEO / Founder / Owner (view only) | People who still report to someone who left. Nothing moves them automatically; the Director uses `PATCH /employees/:empId/job` with `reportsToEmpId` |
| `POST /employees/:empId/resend-welcome` | `people.manage`, above the person | Sends the welcome email again with a new link (older links stop working), only until the person has chosen a password |
| `GET /login-accounts` | `people.view_personal`: the Director and the CEO / Founder / Owner (view only), and HR duty | Every employee's login account (also people who left), in Emp-ID order: `{ empId, name, designation, departmentId, level, roleKey, officialEmail, employment, status: new\|active\|locked\|disabled, mustChangePassword, twoFactor: on\|off\|reset_required, lastSignInAt, lockedAt, createdAt, createdBy }`. `new` = created and nobody has signed in yet. **Never a password, a hash or a temporary password.** Accounts are created by the Director through `POST /employees` (above); the CEO / Founder / Owner sees them and creates none (403). Everyone else gets 403 |
| `GET/POST /employees/:empId/documents`, `GET .../documents/:id/download`, `DELETE .../documents/:id` | self, HR, Director and above (employees add their own CV, CNIC copy, certificates; HR/Director add contracts) | Private storage. PDF, PNG, JPEG, .docx by real content, 10 MB. Download is permission-checked and logged; "delete" archives |
| `POST/GET /employees/:empId/photo` | upload: self or Director/HR; view: everyone | JPEG or PNG, 2 MB |
| `POST /employees/:empId/offboard` | Director or HR, for people of lower rank | Body `{ lastWorkingDay, reason }`. **The person keeps access through the whole last working day; access ends at 00:00 Pakistan time on the next day.** A last working day that is already over is processed at once; otherwise a scheduled job runs at that moment. Calling it again moves the date |
| `DELETE /employees/:empId/offboard` | same | Body `{ reason }`. Cancels a leaving date that has not been processed |

When access ends the system: sets the status to `left`, disables the login and ends every session, ends duties and
stand-in cover, clears a department head, writes the history, and queues the events `employee.offboarded`,
`task.transfer.requested` and `payroll.final_settlement.requested`. **Reporting lines are not changed**: the leaver's direct
reports are listed until the Director assigns a new manager. The record is never deleted.

## M4: activity tracking

Tracking data is insert-only (database triggers): there is no request that edits or deletes it. Days are Pakistan days
(`YYYY-MM-DD`, UTC+5); times are ISO 8601 in UTC. Shapes: `packages/contracts/src/activity.ts` (the same as
`frontend/src/features/activity/types.ts`).

| Method and path | Who | What it does |
|---|---|---|
| `POST /activity/heartbeat` | logged in | Body `{ active: boolean }` only (was the mouse or keyboard used in the last minute). Sent every 60 s while the app is open. Only `active: true` keeps the session from timing out. Answer `{ ok, recorded }` (`recorded: false` when ignored: more than 6 a minute per session). It always keeps the session alive; the heartbeat itself is stored only between the person's check-in and check-out, and `recorded: true` means received (see `docs/ACTIVITY-ONLY-WHEN-CHECKED-IN.md`; the same holds for screens and browser signals) |
| `POST /activity/screen` | logged in | Body `{ screen, path? }` (label, page path starting with `/`). One record per screen opened. A finance screen opened without its permission is recorded as a **blocked attempt**; for a blocked finance screen the record's target and description use the server's module of the page (for example Ledger), not the label the browser sent (the browser label is kept only in `details.screen`). At most 60 a minute per session |
| `POST /activity/browser` | logged in | What the browser tab does inside Aceva. Body is one of `{ kind: 'away', how: 'tab'\|'window', screen, path?, section? }` (the Aceva tab went to the background for more than 10 seconds), `{ kind: 'back', awaySeconds, screen, path?, section? }` (it is in front again; `awaySeconds` 0 to 86400), `{ kind: 'section', section, screen, path? }` (another tab of the screen was opened) or `{ kind: 'site', host, own? }` (the **browser companion** extension says which website is in front: `host` is only its host name such as `github.com`, lower-cased; `null` means another app or a browser page that is not a website; `own: true` is the Aceva site itself) or `{ kind: 'app', app }` (the companion's **Windows helper** says which program is in front: `app` is only its name such as `Microsoft Excel`, letters, digits, spaces and `. , _ + ( ) & ' -`, at most 60; `null` means no program, the screen is locked or a system window; an optional `title` is the program's window title, any text up to 500 characters, which the **server cleans**: control characters removed, links, email addresses and numbers of 8 or more digits replaced by `[link]`, `[email]`, `[number]`, cut to 150 characters, and dropped entirely for browsers and password managers and for `app: null`). **Only labels, a duration, a host name, a program name and its cleaned window title**: the schema is strict, so a page address, a path, a port, a page title, text or keys are refused (400). A web page cannot see other tabs by itself; `site` exists only for people who installed the companion, which sends nothing when no signed-in Aceva tab is open and nothing from private windows. The server words the record (action `browser`, module from the path, `System` for `site`) and does not record the call a second time. Not a sign of use: only `section` keeps the session from timing out. At most 30 a minute per session (20 each for `site` and `app`); more answer `recorded: false` |
| `POST /activity/export` | logged in | Body `{ rows, format: xlsx\|pdf\|csv, module?, dataset? }`. The screens build the file; this records that the export happened. Exports of finance or employee data with at least `largeExportRows` rows (default 500) raise an alert. One large-export alert per person, per kind of data (finance, employee) and hour: later large exports in that hour are only logged; the alert mail follows the alert. At most 10 exports a minute per session and 20 per person are recorded; a refused call still answers 200 with `{ ok: true, recorded: false }`, and a recorded one answers `{ ok: true, recorded: true }` |
| `GET /activity/me` | logged in | My activity: `today` (worked out live), my records of the last 14 days, this session's screens and heartbeats |
| `GET /activity/events?empId&departmentId&module&action&source&from&to` | `activity.view_own` | Activity search, newest first, at most 2000 rows. **The Director and the CEO / Founder / Owner** (`activity.view_all` and `audit.view`) search themselves and everyone below them; everyone else gets only their own records. `changes` holds the old and new values, joined from the audit log rows of the same request. `departmentId` is a department code (`dep-eng`); empty filters mean "any" |
| `GET /activity/online` | `activity.view_all` (the CEO / Founder / Owner, the Director, the CTO) | Sessions signed in now of the people **below** me: since, current screen, `currentSection` (the open tab of that screen, when there is one), `tab: front\|away` and `awaySince` (is the Aceva tab in front or in the background; the browser's own report), `site: { host, own?, since }` (the website in front now, only for people with the browser companion; `host: null` = another app or a browser page), `app: { name, title?, since }` (the program in front now and its cleaned window title, only with its Windows helper; `name: null` = none), `active` (use in the last 5 minutes; browser records are not use) or `idle`, device, city, `newDevice` |
| `GET /activity/summaries?from&to&scope=team` | `activity.view_team` or `activity.view_all` | Daily summaries of the people below me, at most 31 days: first login, last logout, active and idle minutes, actions, tasks touched, check-in, idle spans. Stored nightly rows; today (and any day whose job has not run) worked out live. Others get 403 |
| `GET /activity/timeline?empId&date` | my own; someone below me with `activity.view_team` or `activity.view_all` | `{ summary?, events, browser? }`, events in time order. Without `activity.view_all` only the summary (`events: null`, no `browser`). `browser` is the day in the browser: `awayMinutes`, `awayCount`, `longestAwayMinutes`, and `screens` (about how many minutes each screen was in front, from the minute heartbeats and the tab signals), plus, with the browser companion, `sites` (minutes each website was in front, host names only; `own` is the Aceva site) and `elsewhereMinutes` (another app or a browser page), and, with the Windows helper, `apps` (minutes each program was in front, each with up to 5 `titles` seen inside it and their minutes); missing when there is nothing to say. Someone above or beside me: 403 |
| `GET /activity/alerts?status=open\|checked\|all` | `activity.security` (the CEO / Founder / Owner, the Director, the CTO) | Every open alert (never cut off) plus the newest 500 checked alerts, newest first. `status=open` returns every open alert; `status=checked` the newest 500 checked ones |
| `POST /activity/alerts/:id/check` | `activity.security` and `session.force_logout` (the Director, the CTO) | Body `{ note }` (3 to 500 characters). Never an alert about yourself; a manager above the person checks it (the CTO checks alerts about the Director, the Director those about the CEO / Founder / Owner). Once only (409 `already_checked`). The alert itself never changes; the check is a row of its own |
| `POST /sessions/:id/force-logout` | `session.force_logout` (the Director, the CTO), the session of someone **below** me, confirm-again in the last 5 minutes | Body `{ reason }`. Ends that one session at once. 403 `step_up_required` without the confirm-again; 409 `session_ended` if it already ended. The person sees the reason in My activity |
| `POST /employees/:empId/lock` | `session.force_logout` and `auth.unlock_account` (the Director, the CTO), someone **below** me, confirm-again | Body `{ reason }`. Locks the account and ends every session (`{ ok, ended }`); 409 `already_locked` |
| `POST /employees/:empId/unlock` | `auth.unlock_account`, confirm-again; then Module 2's rule (someone above them in the line, HR duty, the CEO / Founder / Owner for his direct report only) | Body `{ reason? }`. Same as `POST /auth/employees/:empId/unlock`, plus the confirm-again |
| `GET /accounts/locked` | logged in | Locked accounts of me and the people below me; all of them with `activity.security`. `{ empId, at, by (Emp-ID or "system"), reason }` |

**Recorded automatically for every module** (no code in the module): every successful POST, PUT, PATCH and DELETE; every
GET ending in `/download`, `/export` or `/print`; every handler marked `@SensitiveView` (the M3 reveal of CNIC, bank
account and salary is one); every refused attempt (403, from the access check or a service). Never request bodies or query
strings. Logins, logouts and the person's own security changes come from the Module 2 events instead.

**Alerts** (mailed to the Director and the CTO; stored in `security_alerts`): account locked after 5 wrong passwords
(medium); sign-in from a new device (medium) or a new city (high); sign-in outside working hours (low, default 20:00 to
07:00 Pakistan time); large export of finance or employee data (medium; one alert per person, kind of data and hour); many salary, bank or payslip records opened in one
hour (medium, default 5); repeated attempts to open finance screens (high, default 3 in 15 minutes). The thresholds are the
`alert-rules` settings section (see `docs/M4-ACCEPTANCE.md`).

## M5: tasks, size and deadline

Shapes: `packages/contracts/src/tasks.ts` and `packages/contracts/src/approvals.ts` (the same as the frontend's
`features/tasks/types.ts` and `features/approvals/types.ts`). Days are Pakistan days; times are ISO 8601 in UTC. A
task is shown by its UUID or its number (`TSK-0001`; a personal to-do is `TODO-0001`). Every answer about a task
the caller may not see is `404 not_found`, so a personal to-do of someone else looks like it does not exist.

**Who may do what.** The rules are in the services, per task, because one person can be the assignee on one task and
the reviewer on another. Nobody assigns upward, sideways or to themselves. The CEO / Founder / Owner (Level 1) is view
only on work tasks: a comment is refused with `403 forbidden`, and a file or any status action with `403 not_allowed`
(he is neither the assignee nor the assigner). A personal to-do belongs to its owner
alone. Wrong status for everybody is `409 invalid_state`; the right status with the wrong person is `403 not_allowed`
(only `403` counts as a blocked attempt in the Module 4 activity log).

### Tasks

| Method and path | Who | What it does |
|---|---|---|
| `GET /tasks?scope=mine\|team\|all&assignee=&status=&priority=&size=&projectId=&dueFrom=&dueTo=&includePersonal=&open=&closed=` | `task.view_own`; `scope=team` needs `task.view_team` (403 otherwise). `scope=mine` and `scope=all` need only `task.view_own` | Tasks I may see, sorted by deadline. `scope=mine` is My Tasks; `scope=all` is open to everyone and returns only the tasks they may see. `includePersonal=true` adds only my own to-dos. Dates are Pakistan days, both included. `open=true` leaves out every approved or cancelled task (open work only). `closed=recent` (the default) leaves out approved and cancelled tasks that were closed more than 90 days ago; `closed=all` brings them back. Open tasks are always all there |
| `GET /tasks/workload` | `task.view_team` | One row per person below me: `{ empId, openHours, capacity, openTasks }` (open estimated hours against weekly capacity) |
| `GET /tasks/:id` | `task.view_own`, and visible to me | `{ task, comments, extensions, history, reviewer }`. `reviewer` is the Emp-ID who reviews this task now (the assigner, a stand-in, or the next level up); `null` for a personal to-do. `actingAssigner` is the Emp-ID who may hold, resume, cancel, edit, move the deadline of, add steps to, attach files to and stop the repeat of this task now: the assigner while he is here and holds `task.assign`, otherwise the first person up the line who holds `task.assign`; `null` for a personal to-do. `task.isOverdue` is computed, never stored |
| `POST /tasks` | logged in; `task.assign` for a work task | Body `createTaskRequestSchema`: `title`, `description?`, `assignee` (Emp-ID below me; omit for a personal to-do), `projectId?`, `goalId?`, `priority`, `size` (XS to L; XL is refused), `estimatedHours`, `startDate`, `deadline` (required, not in the past, not before the start, not more than 731 days after it; start and deadline must fall between 2020-01-01 and 2100-12-31), `checklist?`, `repeat?` (`{ every: week\|month, on, until? }`), `personal?`, `confirmWarnings?`. Answers `201` with the task, or `409 confirmation_required` (below) |
| `PATCH /tasks/:id` | the assigner, or the person acting as assigner (see `actingAssigner` above); a personal to-do: its owner, without a reason | Edits an open task: `title`, `description`, `priority`, `projectId`, `goalId`, `estimatedHours`, `assignee` (hands it to someone else below me; allowed while assigned, in progress, rework or on hold), `deadline` + `reason` (a manager change, the original deadline is kept; the same date range and two-year limit as at creation), `confirmWarnings?`. The size and its points never change. A body with nothing to change is refused by validation (`400`, with `issues`) |
| `POST /tasks/:id/start` | the assignee | Assigned or Rework to In progress (`200`) |
| `POST /tasks/:id/submit` | the assignee | In progress or Rework to Submitted (`200`) |
| `POST /tasks/:id/review` | the reviewer | Submitted to Under review: the reviewer picks the work up (`200`) |
| `POST /tasks/:id/approve` | the reviewer, never for their own task | Body `{ rating: 1..5, comment? }`. Submitted or Under review to Approved; writes a review record and event `task.approved` (`200`) |
| `POST /tasks/:id/rework` | the reviewer | Body `{ reason }` (at least 3 characters). Submitted or Under review to Rework; event `task.reworked` (`200`) |
| `POST /tasks/:id/hold` | the assigner (or the person acting as assigner) | Body `{ reason }`. Any open status except On hold to On hold (`200`) |
| `POST /tasks/:id/resume` | the assigner (or the person acting as assigner) | Body `{ reason? }`. On hold to In progress (`200`) |
| `POST /tasks/:id/cancel` | the assigner (or the person acting as assigner); a personal to-do: its owner | Body `{ reason }`. Any open status to Cancelled (`200`) |
| `POST /tasks/:id/done` | personal to-do only, its owner | Marks a to-do done. No review, no rating, not scored (`200`) |
| `POST /tasks/:id/reopen` | personal to-do only, its owner | Done back to Assigned (`200`) |
| `POST /tasks/:id/extensions` | the assignee | Body `{ requestedDeadline, reason }` (`requestedDeadline` between 2020-01-01 and 2100-12-31, and within 731 days of the start: `deadline_too_far`). Asks for more time in assigned, in progress, rework or on hold. A request after the deadline is allowed and marked `late`. Answers `201` with the request |
| `POST /extensions/:id/approve` | the assigner (who may review this task), never the person who asked | Body `{ reason? }`. The new deadline is saved, the original kept, the event `task.deadline_changed` with `kind: extension_approved` (`200`) |
| `POST /extensions/:id/reject` | the same | Body `{ reason }` (`200`) |
| `POST /tasks/:id/repeat/stop` | the assigner (or the person acting as assigner) | Body `{ reason? }`. Stops the repeating series of this task; the tasks already made stay (`200`) |
| `POST /tasks/:id/checklist` | the assigner (or the person acting as assigner) or the assignee | Body `{ text }`. Adds a step (`201`) |
| `PATCH /tasks/:id/checklist/:itemId` | the assignee | Ticks or unticks a step (`200`) |
| `GET /tasks/:id/comments` | visible to me | Comments, oldest first |
| `POST /tasks/:id/comments` | visible to me, except the Owner | JSON `{ body }`, or multipart with `body` and a `file` (the field is named `file`). `@Firstname`, `@Full Name` and `@ACV-0007` mention people who can see the task; the mentions are stored and mailed. Answers `201` |
| `POST /tasks/:id/attachments` | the assignee, or the assigner (or the person acting as assigner) (multipart, field `file`) | PDF, PNG, JPEG or .docx by its real content, 10 MB. Stored privately through Module 3's file storage (`FILE_STORAGE_ROOT`). Answers `201` |
| `GET /tasks/:id/attachments/:attachmentId/download` | visible to me | The file, as an attachment. Permission is checked each time and every download is logged |
| `DELETE /tasks/:id/attachments/:attachmentId` | the person who added the file, or the assigner (or the person acting as assigner) | Archives the file (kept, never deleted) |

### Projects, holidays, size table

| Method and path | Who | What it does |
|---|---|---|
| `GET /projects` | `task.view_own` | Projects and clients a task can link to (read only for now) |
| `GET /holidays?year=` | logged in | The company holiday calendar for the year (default: this year). Served by Module 7 (attendance); Module 5 screens use it too |
| `GET /settings/task-sizes` | `task.view_own` | The size table: XS to XL, meaning, hours, points, suggested working days (XL has none: it must be split) |
| `GET /settings/task-sizes/changes` | `settings.view` | Who changed which size row, when, and why |
| `PATCH /settings/task-sizes/:size` | `settings.manage` (the Director) | Body: any of `meaning`, `hours`, `hoursLabel`, `points`, `days`, plus `reason` (at least 5 characters). The whole table is checked. Old tasks keep the points and hours they were made with |

### Approvals inbox (Module 5 items)

| Method and path | Who | What it does |
|---|---|---|
| `GET /approvals` | logged in | Everything waiting for my decision, oldest first. Task items: `task_review` (a submitted task I review) and `extension` (a request I decide). Each item has `id` (`task_review:<task id>` or `extension:<extension id>`), `title`, `subtitle`, `requester`, `href` (`/tasks/<id>`) and `createdAt` |
| `GET /approvals/oversight` | logged in; empty unless I may see all activity | Read only: the same kinds of items waiting for people below me. Each item has `waitingFor` (the Emp-ID who must decide) |
| `POST /approvals/:id/approve` | logged in | `task_review`: body `{ rating: 1..5, comment? }` (required: `rating_required`). `extension`: body `{ reason? }`. Answers `201 { "ok": true }` (a new resource of the inbox; the screen reads no status) |
| `POST /approvals/:id/reject` | logged in | `task_review`: send to rework, body `{ reason }` (required). `extension`: body `{ reason }`. Answers `201 { "ok": true }` |

A `task_review` item has `needsRating: true`, `approveLabel: "Approve"` and `rejectLabel: "Send to rework"`. An
`extension` item has no rating and no labels; its subtitle shows the old and new deadline and the reason, with
"asked after the deadline (counts as late)" when `late` is true. The task's own status buttons and this inbox do the
same work: both go through the same rules.

### Warnings that need a confirmation (409)

Creating a task (`POST /tasks`) and moving its deadline (`PATCH /tasks/:id` with `deadline`) can give two soft
warnings. The server answers **`409 confirmation_required`** and creates or changes nothing until the same request is
sent again with `"confirmWarnings": true`:

```json
{
  "statusCode": 409,
  "code": "confirmation_required",
  "message": "An M task usually needs 3 working days; you set 1. Continue?",
  "warnings": [
    { "code": "deadline_too_short", "message": "An M task usually needs 3 working days; you set 1. Continue?", "details": { "size": "M", "neededDays": 3, "givenDays": 1 } },
    { "code": "overloaded", "message": "This puts Nida Aslam at 40 h of 20 h this week.", "details": { "empId": "ACV-0013", "openHours": 16, "addedHours": 24, "capacity": 20 } }
  ]
}
```

`deadline_too_short` means the deadline is shorter than the size normally needs. `overloaded` means the new task would
put the assignee over their weekly capacity (`Employee.weeklyCapacityHours`, 40 by default). The `details` values
are examples.

### Error codes (Module 5)

The body is always `{ statusCode, code, message }`; validation failures also carry `issues`. Where a rule fails, `code` is the rule's name.

| Status | Codes | Meaning |
|---|---|---|
| `400` | `deadline_in_past`, `deadline_before_start`, `deadline_too_far` (the deadline is more than 731 days after the start; also for edits and personal to-dos), `deadline_required`, `deadline_unchanged` (the new deadline is the current one), `size_xl_not_assignable`, `reason_required`, `rating_required`, `assignee_left` (the assignee has left the company), `project_not_found`, `personal_fields` (a personal to-do may only change its title, description, priority and deadline), `not_for_personal` (asking for more time on a personal to-do: change its deadline yourself), `invalid_size_table`, `nothing_changed` (the size row already has these values), `extension_not_later` (the requested date is not after the current deadline), `repeat_until_before_start`, `no_file`, `file_type_not_allowed`, `invalid_item` (approvals: not an inbox item id) | Broken input or a rule refused the change |
| `403` | `forbidden` | Assigning to someone who is not below me; the CEO / Founder / Owner commenting on a work task; approvals: the item is not waiting for me, or it is my own request |
| `403` | `not_allowed` | The status allows this action, but not for this person: for example the assignee approving, the assigner submitting, someone other than the assignee ticking a step, someone other than the assignee or assigner attaching a file (the Owner included), or someone other than the assigner stopping a series |
| `404` | `not_found` | Task not visible to me (also someone else's personal to-do), or the checklist step, file, extension request, size row or approval item does not exist |
| `413` | (no `code`; Nest's `Payload Too Large`) | A task file over 10 MB. The file is not stored |
| `409` | `confirmation_required` | Soft warnings (see above); send again with `confirmWarnings: true` |
| `409` | `invalid_state` | This action is not possible in this status for anybody (for example approving a task that is not under review). A task waiting for its review also cannot be handed to someone else. Asking for or deciding more time on a task that is closed (approved, done, cancelled, or closed by hand-over) |
| `409` | `task_closed` | The task is approved, done, cancelled or closed: no edits, deadline change, checklist change or file added |
| `409` | `extension_pending` | A request for more time is already waiting for an answer (one pending request per task) |
| `409` | `already_decided` | This extension request was already approved or rejected |
| `409` | `extension_outdated` | The deadline has moved past this request since it was made: reject it and ask again |
| `409` | `deadline_changed` | The deadline was changed by someone else in the meantime: reload the task and try again |
| `409` | `not_repeating` | This task does not belong to a repeating series |
| `409` | `already_stopped` | The repeating series was already stopped |

**The assigner's powers.** Hold, resume, cancel, edit, move the deadline, add a step, attach or remove a file and stop
a repeat belong to the assigner while he is here and holds `task.assign`. Once the assigner has left, or no longer holds
`task.assign`, the first person up the assignee's line who holds `task.assign` may do the same (`403 not_allowed`
for everyone else, as before). The real assigner stays in the history and as `assignedBy`. A stand-in for an assigner
who is only away does not get these powers; he reviews tasks and decides extensions, nothing more. Dates in create,
edit and extension requests (`startDate`, `deadline`, `requestedDeadline`) must be between 2020-01-01 and 2100-12-31
(`400` validation with `issues`), and a deadline more than 731 days after the start is refused with `deadline_too_far`.

**Repeating tasks.** A series is made by the `task.repeat` job at 00:05 Pakistan time on each occurrence day (see
`docs/EVENTS.md`). The series stops at its stop date (`until`) or when it is stopped. `repeat.on` is a weekday 1 (Monday)
to 7 (Sunday) for a weekly series and a day of the month 1 to 28 for a monthly one.

**Mails.** The mails that go with these routes are sent through the normal mailer (Mailpit locally): a new task, the
reminders, a mention, a task handed in (to the assigner), an approval (with the rating), a rework, a hold, a
cancellation, an extension asked and decided. Never to the person who did the action, never for a personal to-do, and
never to people who have left or who have no official address. Reassigning a task sends no mail and emits no event.

## M6: performance and results

Shapes: `packages/contracts/src/performance.ts` (the same as `frontend/src/features/performance/types.ts`). Months are
Pakistan months (`2026-10`). Times are ISO 8601 in UTC.

**Weights.** The server stores whole percents that add up to exactly 100, by metric key. Standard keys: `quality`,
`onTime`, `completion`, `rework`, `attendance`. Sales keys: `activity`, `meetings`, `won`, `dataQuality`, `attendance`.
The two starting versions (company-wide, `createdBy` null) are Standard v1 (Q 35, T 25, C 20, R 10, A 10) and Sales v1
(V 20, M 25, W 30, D 10, A 15); the migration inserts them. A new version is inserted, never edited. The version in force
for a person is read by `effectiveFrom`, then `versionNo`, for their kind; a department's own set wins for that
department's people. The Settings screen uses the percents as they are; the performance screens divide by 100 in
`frontend/src/features/performance/live.ts` (`percentsToFractions`).

**Scorecards are not changed by requests.** The monthly job writes a scorecard with its metrics, score, band, weights
version and task snapshot in one transaction. The service never writes those columns again, and the database trigger
`scorecards_protect` refuses any change to them, with one exception: the recompute after a decided `changed` dispute, which
must raise `recomputeCount` by exactly 1 while changed disputes outnumber recomputes. That recompute uses the weights
version the scorecard was made with. Remarks, releases, acknowledgements and disputes are rows of their own. Remarks are an
insert-only history; there is no private note.

**Visibility.**
- A scorecard the caller may not see: `404 not_found`.
- A person the caller may not see (`GET /performance/live`, `GET /scorecards`): `403` with the message "You can only see
  your own results and your team's."
- An unknown Emp-ID: `404` with the message "Person not found".
- An employee's own draft: `404` for get, remark, release, acknowledge and raise. The employee is never told a draft
  exists. People above the employee see drafts.
- `GET /scorecards?latest=1` answers a list of at most one scorecard (never a null body).
- `GET /performance/team` is sorted by name, never by score.
- `own_scorecard` (`403`): nobody releases their own scorecard.
- A scorecard or dispute that exists but that the caller may not see answers `404` and is also recorded as a blocked attempt in
  the activity records (`GET /scorecards/:id`, `POST /scorecards/:id/{remark|release|acknowledge}`, `POST /disputes` with someone
  else's `scorecardId`, `POST /disputes/:id/decide`). An id that does not exist, and the employee's own draft, are not
  recorded. (Module 5's task routes do not do this: `loadVisibleTask` answers 404 without a record, see
  `docs/M5-ACCEPTANCE.md` decision 5.)

**Routes.** The 12 routes of the M6 controllers (`backend/src/performance/performance.controller.ts`) are below. The
approvals inbox also carries the M6 items (see "Approvals (M6 items)").

| Method and path | Who | What it does |
|---|---|---|
| `GET /performance/live?empId=` | `performance.view_own`; me, or someone below me | This month's figures for a person (default: me): metrics, score, band, `unmeasured`, weights version, the last 6 closed months and this month as a trend, the tasks and the open-task workload (information only) |
| `GET /performance/team` | `performance.view_team` | One row per person below me, sorted by name |
| `GET /scorecards?empId=&latest=&month=&limit=` | `performance.view_own`; scope as above | A person's scorecards, newest month first. The employee sees released and acknowledged ones only; people above also see drafts |
| `GET /scorecards/:id` | `performance.view_own`; 404 when not visible | One scorecard with the weights version it was made with, its disputes and its remark history (`comments`, oldest first). `reviewerRemark` is the newest remark |
| `POST /scorecards/:id/remark` | the reviewer (never the employee; an employee's own draft is `404`) | Body `{ remark }` (3 to 1000 characters). Adds a remark; never changes the numbers. Answers `200` |
| `POST /scorecards/:id/release` | the reviewer (the person's manager, or the next level up who reviews work when the manager has left or does not review work); never your own | Body `{ remark? }` (optional, 3 to 1000 characters). Draft to released; the employee is mailed. Answers `200` |
| `POST /scorecards/:id/acknowledge` | the person the scorecard is about, on a released scorecard | Body `{ comment? }`. Answers `200` |
| `GET /disputes?status=open\|upheld\|changed` | `performance.view_own` | Disputes I raised, that I must decide, or that belong to people below me |
| `POST /disputes` | the employee, on their own released scorecard | Body `{ scorecardId, taskNumber, reason }` (`taskNumber` like `TSK-0142`; `reason` at least 10 characters). One open dispute per task. The decider is fixed now and mailed. Answers `201` |
| `POST /disputes/:id/decide` | the decider (never the employee) | Body `{ change, decision, newRating? }`. `change: false` keeps the rating (upheld). `change: true` needs `newRating` (1 to 5, not the current one) and recomputes the scorecard with its own weights version. `decision` is at least 3 characters. The employee is mailed. Answers `200` |
| `GET /settings/score-weights?kind=&departmentId=` | `settings.view` | Every version, newest first (the company-wide ones and each department's own) |
| `POST /settings/score-weights` | `performance.weights` (the Director) | Body `{ kind, departmentId?, weights, reason }`. Saves a NEW version (without `departmentId`: the company-wide set; with it: that department's own). `reason` at least 3 characters. Audited. Answers `201` with the new version |

A weights version has `id`, `kind`, `label` (`Standard v2`, `Sales v1`; a department's set is named `Standard v1` and the
department is named next to it), `versionNo`, `departmentId` and `departmentName` (absent for the company-wide set),
`weights`, `note`, `effectiveFrom` and `createdBy` (the Emp-ID of the Director who saved it; `null` for the two starting
versions). Old scorecards keep the version they were made with.

`GET /performance/live` and `GET /scorecards/:id` return `weights` in a slimmer form: `id`, `label`, `kind`, `departmentId`,
`departmentName`, `weights` (whole percents), `versionNo` and `effectiveFrom` only. `createdBy` and `note` (the Director's
reason for the version) are only in `GET /settings/score-weights` (`settings.view`), so an employee reading their own
scorecard never sees who saved a set or why.

**Figures that cannot be measured are not invented.** A metric nobody can measure is `null` and named in `unmeasured`
with a reason: `attendance_not_available` (until Module 7), `sales_not_available` (until Module 15), or
`nothing_to_measure` (no rated task). The score uses only the measured metrics, with their weights scaled to 100. When
nothing is measurable the score is `null` and the band is `null`. A sales scorecard has no sales numbers and no score
until Module 15. Attendance from Module 7 must be a percentage from 0 to 100.

### Approvals (M6 items)

`GET /approvals` (and `/approvals/oversight`) also lists two M6 kinds, with the Module 5 ones:

- `scorecard`: id `scorecard:<scorecard id>`. A draft waiting for its reviewer. Approve releases it (the reason, when
  given, is the remark that goes with it). Reject adds a remark and keeps the draft (body `{ reason }`, required:
  `reason_required`). Labels: "Release" and "Add remark, keep draft".
- `dispute`: id `dispute:<dispute id>`. Approve changes the rating: body `{ rating, reason? }` (`rating` 1 to 5, required:
  `rating_required`; the reason is the decision text). Reject keeps the rating. Labels: "Change rating" and "Keep rating".

`POST /approvals/:id/approve` and `POST /approvals/:id/reject` answer `201 { "ok": true }`, like the Module 5 items. The
same rules as the scorecard and dispute routes apply (the service decides; a wrong person gets `403`).

### Error codes (Module 6)

The body is always `{ statusCode, code, message }`. Validation failures also carry `issues`.

| Status | Codes | Meaning |
|---|---|---|
| `400` | `weights_sum` | The weights do not add up to exactly 100 |
| `400` | `weights_keys` | The keys are not exactly the metrics of the kind |
| `400` | `weights_whole` | A weight is not a whole number |
| `400` | `weights_range` | A weight is outside 0 to 100 |
| `400` | `department_not_found` | The department does not exist or is archived |
| `400` | `not_rated` | Only a rated task on this scorecard can be disputed |
| `400` | `no_decider` | The scorecard has no reviewer, so nobody can decide a dispute on it |
| `400` | `decision_required` | The decision text is missing (at least 3 characters) |
| `400` | `rating_required` | A rating of 1 to 5 is needed (a dispute approval) |
| `400` | `rating_unchanged` | The new rating is the current one: keep the rating instead |
| `400` | `reason_required` | A reason or remark is required (for example a scorecard rejected from the inbox) |
| `403` | `forbidden` | The caller may not see the person (see the message) |
| `403` | `not_reviewer` | Only the reviewer adds a remark or releases a scorecard |
| `403` | `own_scorecard` | Nobody releases their own scorecard |
| `403` | `not_owner` | Only the person the scorecard is about acknowledges it or disputes a rating on it |
| `403` | `not_decider` | Only the decider (the level above the reviewer) decides this dispute |
| `403` | `own_dispute` | You cannot decide your own dispute |
| `404` | `not_found` | The scorecard, dispute, person, or approval item does not exist or is not visible to the caller |
| `409` | `invalid_state` | This action is not possible in this status (for example releasing a scorecard that is not a draft) |
| `409` | `already_disputed` | This rating already has an open dispute |
| `409` | `already_decided` | This dispute was already decided |
| `409` | `version_conflict` | Someone saved the weights at the same moment: reload and try again |

### Audit actions (Module 6)

Written by the core in the same transaction as the change (the recorder adds the request details as usual). Every scorecard
entry (`scorecard.drafted`, `scorecard.remark`, `scorecard.released` including the system release, `scorecard.acknowledged`)
uses the one target `<Emp-ID> <month>` (for example `ACV-0006 2026-10`), so a search by target returns a scorecard's whole
history; the scorecard id is in the details.

| Action | Target | Details |
|---|---|---|
| `settings.score_weights.created` | `settings` / `score-weights` | `before` (the set it replaces, for a department's first set the company-wide set), `after`, `kind`, `departmentId`, `versionNo` |
| `scorecard.drafted` | `scorecard`, `<Emp-ID> <month>` | Written by the monthly job with no person as the actor; the scorecard id is in the details |
| `scorecard.remark` | `scorecard`, `<Emp-ID> <month>` | The details hold only `{ scorecardId, length }`; the remark text itself is in `scorecard_comments` |
| `scorecard.released` | `scorecard`, `<Emp-ID> <month>` | Released by the reviewer, or by the system (no reviewer above reviews work) |
| `scorecard.acknowledged` | `scorecard`, `<Emp-ID> <month>` | The acknowledgement |
| `scorecard.dispute.raised` | `dispute`, the task number | The dispute |
| `scorecard.dispute.decided` | `dispute`, the task number | Upheld or changed, with the ratings before and after |

## M7: attendance and leave

Times always come from the server clock (Pakistan time, UTC+5); a time sent by the browser is ignored. People are named by
Emp-ID in URLs. A month that payroll has locked refuses every change (`409 period_locked`, also enforced by the database).

| Method and path | Who | What it does |
|---|---|---|
| `GET /attendance/today` | `attendance.self` | Server time, `date` (the WORK day: yesterday while a night shift that began then is still running), schedule (`endsNextDay` is true for hours such as 7 PM to 2 AM), own check-in/out, `checkInAllowedHere`, `checkInWindow` (`open`, `before_hours`, `after_hours`, `day_off`) and `nextCheckIn` (day and `HH:MM` it opens again, or null) |
| `POST /attendance/check-in`, `POST /attendance/check-out` | `attendance.self` | Once per day each (`409 already_checked_in` / `already_checked_out` / `not_checked_in`). Check-in only inside working hours: on a working day, from the start up to (not including) the end (`403 outside_working_hours`, audited); on a night shift the hours run past midnight and the part after midnight belongs to the day the shift started (see docs/OVERNIGHT-WORKING-HOURS.md); not limited while no work schedule is set. Check-out is not limited. Late after start + grace. Office-only rule when management turns it on (`403 outside_office_network`) |
| `GET /attendance/me?month=`, `GET /attendance/employees/:empId?month=` | self; others need `attendance.view_team` and the person below the caller | Month view: on time, late, missed check-out, leave, holiday, absent |
| `GET /attendance/team?date=`, `GET /attendance/team/summary?month=` | `attendance.view_team` | People below the caller only |
| `GET/POST /attendance/corrections`, `GET /attendance/corrections/:id` | `attendance.self` (`?scope=team` needs view_team or approve_correction) | Ask for a correction of a past day; one pending per day. The original times are always kept |
| `POST /attendance/corrections/:id/approve`, `/reject`, `/cancel` | the routed approver (`attendance.approve_correction`): the Director for everyone below the Director (D23), otherwise the person's manager; cancel by the requester | Never your own (`403 self_approval`); the Director's stand-in may decide while the Director is away |
| `GET /leave/types`, `GET /leave/balances/:empId?year=`, `GET /leave/preview`, `GET /leave/calendar?month=` | logged in / `leave.request`, self or below | Balance = entitlement - approved - pending. The preview shows the day count and the approval chain |
| `GET/POST /leave/requests`, `GET /leave/requests/:id` | `leave.request` | Working days only (weekends and holidays are not counted); half days; inside one leave year; never more than the balance; no overlap |
| `POST /leave/requests/:id/approve`, `/reject`, `/cancel` | the routed approver (`leave.approve`); cancel by the requester before the first day | One step, the Director, for everyone below the Director (D24; the Director's stand-in while away, who must hold `leave.approve`); the Director's own leave goes to the Owner. If nobody can approve right now the request is refused (`409 no_approver`), never approved by default; only the Owner's own leave is recorded without an approver |
| `GET /holidays`, `POST/PATCH /holidays`, `POST /holidays/:id/archive` | read: logged in; change: `settings.manage` | One holiday calendar for every module |
| `GET/POST /settings/work-schedule`, `GET/POST /settings/office-networks`, `POST /settings/office-networks/:id/archive`, `GET/POST /settings/leave-entitlements` | `settings.manage` (reading the schedule: logged in) | A new schedule starts today or later; an end earlier than the start is a shift that ends the next morning (7 PM to 2 AM), only the same time is refused (`400`); entitlements only for people below the setter, never your own |
| `POST /leave/types`, `PATCH /leave/types/:id`, `POST /leave/types/:id/archive` | `settings.manage` | Paid or unpaid cannot change once leave of that type exists (`409 leave_type_in_use`); archive it and add a new type |

## M8: payroll

Every payroll management route is a finance screen: 10-minute idle limit, and a refused permission answers **404**.
Amounts are exact decimals sent as strings (`"59900.00"`). The calculation reads the Module 7 month summary through
`AttendancePayrollPort` and creates ledger entries only through Module 9's `LedgerPostingPort`.

| Method and path | Who | What it does |
|---|---|---|
| `GET /payroll/runs`, `GET /payroll/runs/:id`, `GET /payroll/runs/:id/lines` | `payroll.view` | Runs (newest first) with totals, the ledger entry number and status, warnings (`missingPay`, `pendingAdjustments`). Viewing lines is audited (no amounts in the log) |
| `POST /payroll/runs` `{month}` | `payroll.prepare` | `PR-YYYY-MM`, one per month, current month or earlier |
| `POST /payroll/runs/:id/calculate` | `payroll.prepare` | Locks the month in attendance, reads the month summary, rewrites the lines. Needs a tax slab version (`409 tax_slabs_missing`); a negative net is refused |
| `POST /payroll/runs/:id/items`, `DELETE /payroll/runs/:id/items/:itemId` | `payroll.prepare` | Bonus or deduction lines while the run is editable |
| `POST /payroll/runs/:id/prepare`, then `/approve` | Finance (`payroll.prepare`), then **the Director** (`payroll.approve`, with "confirm again"; one step since D25). The Owner holds `payroll.approve` only for a run **the Director prepared** (`403 owner_approves_director_only` otherwise; D26). `/review` is kept, but nobody holds `payroll.review`; a run reviewed before D25 is approved by someone other than its reviewer | Maker-checker: the preparer can never approve (`403 maker_checker`). Approval **locks the month in attendance** (calculating does not), creates the payslips, records advance repayments and creates the salary entry, **which waits for normal ledger approval** (P7, D5) |
| `POST /payroll/runs/:id/return {reason}` | `payroll.approve` (the Director; the Owner only for a Director-prepared run) | Back to calculated |
| `POST /payroll/runs/:id/repost-salary-entry` | `payroll.prepare` | Only after the ledger **rejected** the run's salary entry: creates a new one with the same lines (purpose `salary-2`, `salary-3`, ...) and the approved run points at it |
| `POST /payroll/runs/:id/return` `{reason}` | reviewer or approver | Back to "calculated", with the note |
| `POST /payroll/runs/:id/mark-paid` `{bankAccountId, paidOn}` | `payroll.prepare` | Approved runs only, not dated in the future. Creates the payment entry (Dr salary payable, Cr bank), which also needs ledger approval. The run counts as **paid only when that entry is posted** (`paid` in the run view); while it waits `409 already_paid`, and after a rejection the transfer can be recorded again (purpose `payment-2`, ...) |
| `GET /payroll/runs/:id/bank-sheet` | `payroll.export` + "confirm again" | CSV marked highly confidential with full account numbers; audited with the run number and row count only |
| `GET/POST /payroll/adjustments` | view / prepare | A correction to an approved month lands in a later run (an approved run never changes) |
| `GET /payroll/advances`, `POST /payroll/advances`, `GET /payroll/advances/me` | view / prepare / own | An advance is paid through a ledger entry and deducted only once that entry is posted |
| `GET /payslips/me`, `GET /payslips/me/:month` | `payroll.view_own` | Own payslips, with the year to date |
| `GET /payslips/employees/:empId` | `payroll.view` only (a finance screen: anyone else, the employee included, gets 404; employees use `/payslips/me`) | One person's payslips; audited |
| `GET /payslips/:id`, `GET /payslips/:id/document` | logged in: your own payslip, or anyone with `payroll.view` (audited) | Someone else's payslip answers 404 (the refusal is audited). The document is printable HTML (D15) |
| `GET /settings/tax-slabs`, `POST /settings/tax-slabs` | view: payroll or settings viewers; add: `settings.manage` | Versioned slabs entered by the accountant (none are seeded) |

## M9: finance ledger

Every route is a finance screen (10-minute idle limit; a refused permission answers **404**) and needs `finance.view`
plus the permission shown. Posted entries are never edited or deleted (database trigger): a mistake is corrected by a
reversing entry. Debits must equal credits (`unbalanced_entry`, also checked by the database at commit). Nothing can be
posted into a closed month (`409 period_closed`), and no new entry is made while a month waits for its close approval (`409 period_closing`). Reports are under `/ledger/reports/*` so they do not clash with
Module 10's `/reports`.

| Method and path | Who | What it does |
|---|---|---|
| `GET /journal-entries` (filters `status`, `month`, `source`, `accountId`, `partyId`, `projectId`, `awaitingMe`, `q`), `GET /journal-entries/:id` | `finance.view` | |
| `POST /journal-entries`, `PATCH /journal-entries/:id`, `POST /journal-entries/:id/submit` | `finance.entry_create` (the maker's own draft) | Optional `notes` (up to 2000 characters, blank = none): a longer note saved with the entry, returned as `notes` on every entry (`null` when there is none, always for entries the system creates) and found by the `q` search. `PATCH` replaces the whole draft, so leaving `notes` out clears it. A posted entry is never edited, so its note never changes |
| `POST /journal-entries/:id/approve`, `/reject {reason}` | `finance.entry_approve`: **the Director approves every entry, whatever the amount** (D26). An entry is approved at exactly its level, so the Owner approves only entries the Director made (level 1) | Never the maker (`403 self_approval`); any other level `403 approval_limit`; "confirm again" above `finance_settings.step_up_above`. Large entries (above `finance_settings.owner_notify_above`) and capital or loan entries are reported to the Owner (audit action `finance.entry.owner_notified`); the Owner only views them |
| `POST /journal-entries/:id/reverse {reason, date?}` | `finance.entry_create` | A draft with the lines swapped, which follows normal approval. One live reversal per entry (database index); a rejected reversal does not block a new one |
| `GET /accounts`, `POST /accounts`, `PATCH /accounts/:id` | view / `finance.entry_create` | Chart of accounts in five groups; system roles map automatic postings to accounts. New equity accounts need Owner approval by default (only the Owner may create one without it, `403 owner_only`); a sub-account of an account that needs Owner approval (for example under 2500 Loans) always needs it too (`409 owner_approval_inherited`, also enforced by the database). `PATCH` can add the rule but never remove it (`403 owner_only`) |
| ~~`PUT /accounts/:id/owner-approval`~~ | removed (D26) | The "Owner approves" flag now means "report to the Owner". It is on for equity accounts and loan sub-accounts, can only be added (`403 owner_flag_locked` when removing it or creating an unflagged equity account), and the database still refuses a removal without an Owner audit row |
| `GET /bank-accounts`, `POST /bank-accounts`, `PUT /bank-accounts/:id/details` | view / entry_create / entry_create | Account numbers are encrypted and masked |
| `POST /bank-accounts/:id/reveal` | `finance.view` + "confirm again" | Shows the full number once; audited without the number |
| `GET /parties`, `GET /parties/:id`, `POST /parties`, `PATCH /parties/:id`; `GET /finance-projects`, `POST /finance-projects`, `PATCH /finance-projects/:id`; `GET/POST /exchange-rates` | reads: view; changes: entry_create | Parties and projects are archived, never deleted. One USD rate per day (`409 rate_exists`) |
| `GET /invoices`, `GET /invoices/:id`, `GET /invoices/:id/document`, `POST /invoices`; `GET /bills`, `GET /bills/:id`, `POST /bills` | reads: view; create: entry_create | Status is calculated from posted payments. The invoice document is printable HTML |
| `POST /bills/:id/receipt`, `POST /receipts/journal-entries/:id`, `GET /receipts/:id` | attach: entry_create; download: view | A receipt is attached to a bill or to a journal entry. PDF, PNG or JPEG by real content, 10 MB, private storage; downloads audited |
| `GET /payments`, `GET /payments/:id`, `POST /payments`; `GET/POST /transfers` | reads: view; create: entry_create | No overpayment; the payment currency must match |
| `GET/POST /bank-statements`, `POST /bank-statements/auto-match`, `POST /bank-statements/lines/:id/match`, `/unmatch`, `/create-entry` | view / entry_create | CSV import (a file is imported once), suggestions, matching |
| `GET /periods`, `GET /periods/:month` | view | Live checklist: daily expenses recorded (only when the month has any), entries posted, bank reconciled, payroll posted, USD revalued, trial balance |
| `GET /periods/:month/revaluation?rate` | view | USD revaluation preview (default: the saved month-end rate) |
| `POST /periods/:month/revaluation-preview {rate}`, `POST /periods/:month/revalue` | view + entry_create | Preview with a rate; create the month-end revaluation entry (once per month; it waits for approval) |
| `POST /periods/:month/close`, then `/approve-close` or `/reject-close` | finance duty (`finance.close`), then **the Director** (`finance.close_approve`, D25), never the person who ran it | The checklist is checked again at approval |
| `POST /periods/:month/reopen {reason}` | **the Director** (`finance.reopen`, D25) + "confirm again" | Logged, audited and sent to the outbox; the Owner only views |
| `GET /settings/finance` | `finance.view` | `{ stepUpAbove, ownerNotifyAbove, financeYearStartMonth }`. `GET /settings/approval-limits` no longer exists (there are no approval tiers) |
| `PUT /settings/finance` `{stepUpAbove, ownerNotifyAbove, financeYearStartMonth, reason}` | **the Director** (`finance.authority_manage`, D26) + a reason and "confirm again" (audited) | The Owner and Finance cannot change it (404). Migration `20261119090500_ledger_director_approves_all` removed the `approval_limits` table |
| `GET /ledger/reports/{trial-balance, general-ledger, ar-aging, ap-due, profit-by-project, profit-by-client}` | `finance.view` | |
| `GET /ledger/export?from&to` | `finance.export` + "confirm again" | CSV with a watermark line; formula injection blocked; audited |

### Daily expenses

Everyday costs written down one by one: a title, an amount in PKR, a date and, if there is one, an invoice. They are not in
the books while the month is running. After the month ends, finance records the whole month as **one journal entry** (one
debit line per expense, one credit for the total, dated the last day of the month, source `daily_expense`) that waits for
approval like every other entry, with the invoices attached to it. While that entry stands, the month's expenses cannot
change. A rejected entry, or one taken back by a posted reversal, unlocks the month so it can be corrected and recorded
again. A month that has daily expenses cannot be closed until they are recorded (checklist item `daily_expenses`).

| Method and path | Who | What it does |
|---|---|---|
| `GET /daily-expenses?month=YYYY-MM` (default: this month) | `finance.view` | `{ month, state, total, items, entryId, entryNumber, rejectedReason, unrecordedMonths }`. `state`: `open` (running month, or nothing to record), `ready` (month over, not recorded), `waiting` (entry waiting for approval), `recorded` (entry posted). `unrecordedMonths` lists finished months that still need recording |
| `POST /daily-expenses {date, title, amount}`, `PATCH /daily-expenses/:id`, `DELETE /daily-expenses/:id` | `finance.entry_create` | `title` up to 200 characters, a payment card number is refused; `amount` above zero; no future date (`400 date_in_future`). `PATCH` sends all three fields. `DELETE` marks the row removed and keeps it. A recorded month refuses changes (`409 month_recorded`) |
| `POST /daily-expenses/:id/invoice` (multipart `file`), `GET /daily-expenses/:id/invoice` | upload: `finance.entry_create`; download: `finance.view` | Optional. PDF, PNG or JPEG by real content, 10 MB, private storage; uploading again replaces it; downloads audited |
| `POST /daily-expenses/months/:month/record {expenseAccountId, paidFromAccountId}` | `finance.entry_create` | Only a month that has ended (`409 month_not_over`) and has expenses (`409 nothing_to_record`). `paidFromAccountId` is a cash or bank account in PKR (`400 invalid_account`). Answers with the month, now `waiting` |

### Notes on finance records

Every finance record can carry a free-text **note**: up to 2000 characters, trimmed, blank = none, and a payment card number is refused (`400`). The database checks the length too (`<table>_notes_length`). A note is not accounting data: it never changes an amount, a status, a ledger entry or a history event, and it is logged in the audit log without its text (`{ cleared }` only). The journal entry note is the exception: it is set with the entry and changed only while the entry is a draft (see above).

| Record | Set when created | Changed later | Shown as |
|---|---|---|---|
| Client or vendor | `notes` on `POST /parties` | `notes` on `PATCH /parties/:id` (omitted = unchanged, blank = clear) | `PartyView.notes` |
| Project | `notes` on `POST /finance-projects` | `notes` on `PATCH /finance-projects/:id` | `FinanceProjectView.notes` |
| Ledger account, bank account | `notes` on `POST /accounts`, `POST /bank-accounts` | `PUT /accounts/:id/notes {notes}` (a bank account is a ledger account; no reason or "confirm again") | `AccountView.notes`, `BankAccountView.notes` |
| Bill | `notes` on `POST /bills` | `PUT /bills/:id/notes {notes}` | `BillView.notes` |
| Payment | `notes` on `POST /payments` and on `POST /billing/invoices/:id/payments` | `PUT /payments/:id/notes {notes}` | `PaymentView.notes`, `BillingPaymentView.notes` |
| Month | none | `PUT /periods/:month/notes {notes}`, any month status (a month without a row gets one, status open, no event) | `PeriodView.notes` |
| Invoice (private) | `internalNotes` on `POST /billing/invoices`, `POST /invoices` | `internalNotes` on `PATCH /billing/invoices/:id` (draft), `PUT /billing/invoices/:id/internal-notes {notes}` for any status | `BillingInvoiceView.internalNotes`, `InvoiceView.internalNotes` |

Permissions are the ones that create the record (`finance.entry_create`; `finance.close` for a month; `billing.manage` for the invoice note); a person without them gets `404` like on every finance route. **The invoice's private note is for our team only**: it is never in the invoice document, the invoice or reminder emails, or the exports (the document renderers cannot even receive the field). The invoice's customer-facing `notes` field is unchanged. A recurring rule has no private note: invoices the daily job creates later start without one.

## Cycle 3 foundation: notifications and module settings

| Endpoint | Who | Notes |
|---|---|---|
| `GET /notifications?unread=` | everyone logged in | The caller's own, newest first (the latest 100): `{ id, empId, type, title, body, link, at, read, essential }` |
| `POST /notifications/read {ids?}` | everyone logged in | Marks the caller's own read (no ids = all); other people's ids are not matched. `{ updated }` |
| `GET /notifications/prefs`, `PATCH /notifications/prefs` | everyone logged in | `{ email: { [type]: boolean }, dailySummary }`. Turning off an essential type: `400 essential_notification` |
| `GET /settings/modules/:module` | the module's view permission (default `settings.view`) | `{ module, value, version, updatedAt, updatedByEmpId }`; version 0 = defaults. Unknown module or no permission: 404 |
| `PUT /settings/modules/:module {value, version, reason}` | the module's manage permission (`notifications`: `settings.manage`) | Checked by the module's schema (`400 invalid_settings`), stale version `409 stale_version`, audited with old and new value |

## Module 13: customer billing and subscriptions

Every `/billing` route is a finance screen: without the permission the answer is 404, and the 10-minute finance idle limit
applies. Invoices and payments are Module 9's (one system); full table of routes and rules: docs/M13-BILLING.md.

| Endpoint | Who | Notes |
|---|---|---|
| `GET /billing/overview` | `billing.view` | Billed and collected this month, outstanding, overdue, due in 14 days, drafts from Won deals (PKR) |
| `GET /billing/invoices?partyId&status`, `GET /billing/invoices/:id` | `billing.view` | Status calculated: draft, issued, part_paid, paid (posted payments only), overdue, cancelled. Detail: client, payments, reminders, emails, recurring rule |
| `POST /billing/invoices` | `billing.manage` | A draft, no ledger entry; `requestKey` makes a retry return the same draft; recurring and rental create their rule |
| `PATCH /billing/invoices/:id` | `billing.manage` | Drafts only (`409 invoice_locked` / `invalid_transition` otherwise) |
| `POST /billing/invoices/:id/issue {issueDate?, exchangeRate?}` | `billing.manage` | INV number, entry submitted for approval, reminders scheduled. Not emailed: the client email is queued once the entry is approved. A client created from a Won deal must be confirmed first (`409 client_needs_review`) |
| `POST /billing/invoices/:id/cancel {reason}` | `billing.manage` | Draft: cancelled. Posted: reversing entry for approval (step-up). `409 entry_pending`, `409 has_payments` |
| `POST /billing/invoices/:id/restore`, `POST /billing/invoices/:id/email` | `billing.manage` | Restore after a rejected reversal; email once, only after approval (`409 entry_not_approved`, `customer_emails_off`, `already_emailed`) |
| `GET /billing/deal-handovers?status`, `POST /billing/deal-handovers/:id/resolve {partyId}` | view / `billing.manage` | Won deals whose client name matched several clients: Finance chooses the client, then the draft is made once |
| `POST /billing/customers/:id/confirm` | `billing.manage` | Confirm a client created automatically from a Won deal |
| `POST /billing/invoices/:id/payments {requestKey, bankAccountId, date, amount, method, reference?}` | `billing.manage` + `finance.entry_create` | A Module 9 payment waiting for approval; card numbers refused |
| `GET /billing/invoices/:id/document` | `billing.view` | Printable HTML with the company details from the settings |
| `GET /billing/invoices/export` | `billing.view` + `finance.export` | CSV; step-up, watermark, audit |
| `GET /billing/payments`, `GET/POST /billing/customers`, `PATCH /billing/customers/:id` | view / `billing.manage` | A client is a Module 9 party with billing details |
| `GET /billing/recurring`, `POST /billing/recurring/:id/stop {reason}` | view / `billing.manage` | Recurring and rental rules |
| `GET /billing/subscriptions`, `GET /billing/subscriptions/renewal-events`, `GET /billing/subscriptions/:id` | `subscriptions.view` | Register with status, latest readings, usage flag, costs |
| `POST /billing/subscriptions`, `PATCH /billing/subscriptions/:id` | `subscriptions.manage` | PATCH: details only (plan, cost, period and renewal date change by a decision). Costs are kept in PKR: `currency` may be left out (PKR); any other currency is a 400 |
| `POST /billing/subscriptions/:id/renewal-decision {decision, note?, nextRenewalDate?, newPlan?, newCost?, newPeriod?}` | `subscriptions.manage` | renewed, changed or cancelled (a note is required) |
| `POST /billing/subscriptions/:id/usage {readingDate, used, limit?, estimatedCost?}` | `subscriptions.manage` | Typed in; a cost on it is an estimate |
| `PUT /billing/subscriptions/:id/costs/:month {amount, currency?, estimated, billId?, reference?}` | `subscriptions.manage` | Actual only with a bill or provider reference. PKR only (`currency` may be left out; USD is a 400) |
| `GET/PUT /settings/modules/billing` | view `billing.view`, change `settings.manage` (step-up) | Company details, customer emails, reminder days, default terms and income account |

## Module 14, part 1: conversations and messages

Every route needs `comms.use` (everyone). Inside a conversation, what you may do depends on being a member and your role
there, checked on every request. **A conversation you are not a member of is "not found" (404)**, for every route below,
also for managers and admins (DMs and groups are open to their members only). Department channel members are the
department's current employees and its head (read from the employee records at each request) plus people added by hand.
**History starts when you join:** a member sees only messages sent after they became a member. For people added by hand
that is the conversation's message number when they were added (again); for department channels it is recorded by
database triggers when someone is hired into or moved into the department, or made its head (table
`department_channel_access`). Earlier messages are "not found" for them in every route, search, saved messages, unread
counts, previews and receipts. People already in a department when its channel is created see it from the start.
Message text is plain text (at most 4,000 characters, never HTML); it is never written to the audit log, the outbox or the
application log, and database errors on these routes are answered and logged as codes only.

| Endpoint | Who | Notes |
|---|---|---|
| `GET /comms/conversations?cursor&limit` | member | My conversations, most recently active first, with my unread count and the last message |
| `POST /comms/conversations` | DM, group: anyone; channel: `comms.admin` | `{kind:'dm', empId}` (an existing DM is returned with 200), `{kind:'group', name?, memberEmpIds}` (at most 50 people; the creator moderates), `{kind:'channel', scope:'department', departmentId, name, topic?, moderatorEmpIds?}` or `{kind:'channel', scope:'project', projectId \| projectName, projectCode?, name, memberEmpIds, moderatorEmpIds?}` (a Module 5 `projectId` gives the name and code and links the channel; `400 unknown_project`) |
| `GET /comms/conversations/:id` | member; a `comms.admin` also for any channel (no messages) | Members (with `source` added or department), my read position, receipts (DMs and groups only), pins, `can` |
| `PATCH /comms/conversations/:id {name?, topic?, projectName?, projectCode?}` | group moderators; channel moderators and `comms.admin` | |
| `POST /comms/conversations/:id/archive {reason}` | group moderators; channels: `comms.admin` | Read-only afterwards (`409 conversation_archived`) |
| `POST /comms/conversations/:id/members {empIds}` | group moderators; channel moderators and `comms.admin` | Current employees only (`400 unknown_or_inactive_employee`) |
| `DELETE /comms/conversations/:id/members/:empId` | same; your own Emp-ID = leave | `409 department_member`: department channel members stay while they are in the department. Writes `comms.member.removed` |
| `PUT` / `DELETE /comms/conversations/:id/moderators/:empId` | channels: `comms.admin`; groups: moderators | |
| `POST /comms/conversations/:id/read {seq}`, `POST .../delivered {seq}` | member | Positions only move forward; read counts as delivered |
| `GET /comms/conversations/:id/messages?before=N` or `?after=N`, `&limit` | member | By sequence number (unique per conversation, no gaps). Deleted messages stay as placeholders |
| `POST /comms/conversations/:id/messages {clientKey, body, parentId?}` | member, not archived | 201, or 200 with `created:false` for a retry with the same `clientKey`; `409 client_key_reused` when that key was used for something else; replies only to a top-level message (`400 invalid_reply_target`); `@ACV-0006` mentions members only (`400 mention_not_member`); at most 30 a minute (`429 rate_limited`) |
| `GET /comms/conversations/:id/pins` | member | |
| `GET /comms/messages/:id/thread?after&limit` | member | The message and its replies |
| `PATCH /comms/messages/:id {body}` | the author, within 24 hours | `409 edit_window_closed`; the older text is kept, never shown |
| `DELETE /comms/messages/:id` | the author, any time | A placeholder stays; the text is kept as an older version |
| `POST /comms/messages/:id/remove {reason}` | moderators (and `comms.admin` members of a channel) | Audited with the reason, never the text |
| `PUT` / `DELETE /comms/messages/:id/reactions/:emoji` | member | Once per person and emoji |
| `PUT` / `DELETE /comms/messages/:id/pin` | DMs and groups: members; channels: moderators | Once per message; audited |
| `PUT` / `DELETE /comms/messages/:id/save` | member | Private to you |
| `GET /comms/search?q&conversationId&cursor&limit` | member | PostgreSQL full-text search, only in conversations you can see now |
| `GET /comms/saved?cursor&limit` | anyone | Your saved messages from conversations you can still see |
| `GET /comms/admin/channels?cursor&limit` | `comms.admin` | Every channel with member count and moderators, never messages |

## Module 14, later parts: notifications, announcements, meetings, files, links and retention

Every route needs `comms.use`. Contracts: `packages/contracts/src/comms.ts`. Database rules (never deleted, what was
published or uploaded never changes) are enforced by triggers whose errors name the rule only (`announcement_rule`,
`meeting_rule`, `attachment_rule`), never a value.

| Route | Who | Rules |
|---|---|---|
| `POST /comms/conversations/:id/messages {..., attachmentIds?}` | member | Up to 5 files the sender uploaded to this conversation and has not sent yet, not blocked (`400 invalid_attachments`) |
| `PUT /comms/messages/:id/task {task}` | members who may post | Links the message to a Module 5 task (number or id) the caller may see (`404` otherwise); never a personal to-do (`400 personal_task`). Audited with the task number |
| `DELETE /comms/messages/:id/task` | the person who linked it, the author, a moderator | |
| `GET /comms/messages/:id/link` | member | `{ task }` as the caller may see it, `{ task: null }` for a task they may not see (never its number or title), or `null` |
| `POST /comms/conversations/:id/files` (multipart `file`) | members who may post, not archived | PDF, PNG, JPEG or Word `.docx` by content (`400 file_type_not_allowed`), at most 10 MB (`413`). Scanned by ClamAV in memory **before** it is stored: `scan` is `clean`, `blocked` (never stored, audited `comms.file.blocked` with the signature) or `scanning` (scanner unavailable: kept, unopenable, re-checked by the `comms.file.scan` job: five attempts over about 2.6 hours, then re-armed by the file sweep at most every 6 hours until a check answers). At most 10 uploads a minute and 60 an hour per person (`429 rate_limited`, `retryAfterSec`). Not sent within 24 hours: discarded (record kept, bytes removed; `discarded: true`) |
| `POST /comms/meetings/:id/files` | the organizer, not cancelled | Same limits and scanning |
| `GET /comms/files/:id` | whoever may see what it belongs to | Unsent files: their uploader only. Message files: current members whose history includes the message, not deleted. Meeting files: the organizer and invitees. Everyone else `404` |
| `GET /comms/files/:id/download` | same | `409 file_scanning`, `410 file_blocked`, `410 file_discarded`; `Content-Disposition: attachment`, `nosniff`, `private, no-store`; audited `comms.file.downloaded` |
| `GET /comms/announcements?cursor&limit` | everyone | The ones for me (everyone, or my current department), my own, and all of them for the CEO / Founder / Owner and the Director. Pinned first. `progress` (who it is for, who acknowledged) only for publishers |
| `POST /comms/announcements {title, body, audience:{all, departmentIds}, pinned, requiresAck}` | `announcements.publish` | Audited (title and audience, never the body); `comms.announcement.published` |
| `GET /comms/announcements/:id` | as the list | |
| `PUT` / `DELETE /comms/announcements/:id/pin` | `announcements.publish` | Audited |
| `POST /comms/announcements/:id/ack` | people it is for | Once (`400 no_ack_needed`, `403 not_in_audience`) |
| `GET /comms/meetings?from&to` | everyone | My meetings (organised or invited), soonest first; at most 400 days |
| `POST /comms/meetings {title, startsAt, durationMin, location, agenda, participantEmpIds}` | everyone | Not in the past (`400 in_the_past`), current colleagues (`400 not_current_employee`); the organizer is never an invitee. Audited without the agenda |
| `GET /comms/meetings/:id` | organizer and invitees | Everyone else `404`, managers and admins included. Linked tasks the viewer may see, plus `hiddenLinkedTasks` |
| `PATCH /comms/meetings/:id {title?, startsAt?, durationMin?, location?, agenda?, notes?}` | the organizer | `409 meeting_cancelled`; audited with the changed field names only |
| `POST /comms/meetings/:id/participants {empIds}` | the organizer | `comms.meeting.invited` |
| `PUT /comms/meetings/:id/rsvp {rsvp: yes\|no\|maybe}` | invitees | Until the meeting ends (`409 meeting_over`) |
| `POST /comms/meetings/:id/tasks {task}`, `DELETE /comms/meetings/:id/tasks/:taskId` | the organizer | Tasks the organizer may see; never a personal to-do |
| `POST /comms/meetings/:id/cancel {reason}` | the organizer | Read-only afterwards; audited with the reason; `comms.meeting.cancelled` |
| `GET /comms/admin/audit?action&outcome&from&to&cursor&limit` | `comms.admin` | Module 14 security and audit events, newest first: every `comms.*` audit record, the comms retention setting changes and refusals (`access.denied`) on `/comms` routes. `action` is an exact action or a group (`messages`, `conversations`, `files`, `announcements`, `meetings`, `settings`, `denied`). Metadata only (ids, Emp-IDs, numbers, reasons, scanner findings): message text, file names, agendas and notes are never in the audit log |
| `GET /comms/policy` | everyone | The retention periods management set (`null` = not set: everything is kept); `automaticRemoval: false` |
| `GET` / `PUT /settings/modules/comms` | `comms.admin` (PUT: confirm again, a reason) | `{ messageRetentionDays, fileRetentionDays }`, 30 to 3650 days or `null`; versioned and audited |

**Notifications** (outbox reader `comms-notifications`, through the Module 12 core). None is essential, so each person
can turn the **email** for each type off (`PATCH /notifications/prefs`); the notification itself always appears in the
app (the bell and `/notifications`), as the notification settings of the plan and `spec.md` define them (email
switches only). Types: `message_new` (DMs and groups: one per conversation until it is read), `message_reply`,
`message_mention`, `announcement` (the title only), `meeting_invited` and `meeting_cancelled` (the organizer and the
time only). **Channels notify mentions and replies only**, never every new message; DMs and groups also notify new
messages. Never the text of a message, an agenda or notes; never for one's own action, a message already read, a
deleted message or one outside the reader's history.

## Module 14, part 2: live delivery (WebSocket)

REST makes every change; the socket only delivers what is already saved. Contract: `packages/contracts/src/realtime.ts`.

| What | Rule |
|---|---|
| Endpoint | Socket.IO 4.8 at `/socket.io` on the API server (outside `/api/v1`), **WebSocket transport only** (no long-polling, so no sticky sessions behind a load balancer). A reverse proxy must pass the upgrade headers for `/socket.io` |
| Signing in | The HttpOnly `aceva_session` cookie on the handshake. Same rules as REST: session not ended, inside its idle and 12-hour limits, login finished (`auth_incomplete` otherwise), still employed, `comms.use`. The check is **read-only**: connecting and socket traffic never extend the session |
| Idle limit of a socket | The limit of the screen the person was last active on: 10 minutes after a finance screen, 30 elsewhere (the session remembers it; the heartbeat sent from a finance screen carries `X-Aceva-Screen: finance`, which can only make the limit stricter). If Redis lost that memory, people with Finance duty get 10 minutes. The socket is re-checked exactly at that deadline (and at the 12-hour end) |
| Origin | Must equal `CORS_ORIGIN`, checked before the upgrade (400 otherwise; a missing Origin is refused). CORS does not protect WebSockets |
| Refusals (`connect_error`, `err.data.code`) | `unauthenticated`, `auth_incomplete`, `forbidden`, `origin_not_allowed`, `too_many_connections` (more than 5 sockets per person across every server), `too_many_attempts` (300 connection attempts a minute per client address, 30 per session), `realtime_unavailable` (Redis down: new sockets are refused) |
| Limits | At most 20 events a second per socket (refused with `{ error: 'rate_limited' }`; more than 20 refusals in a second closes the socket); packets over 16 KB close the socket; any event other than `sync` closes the socket (`closing { reason: 'unknown_event' }`) |
| Session ends | Logout, timeout, a forced logout, "log out other devices", a password change or leaving the company: `SessionService.end` signals every server through Redis and the socket gets `session.ended` and is closed at once. If the signal is lost, every server re-checks its sockets' sessions every minute and at each session's deadline |
| Access changes | A department move, a new department head, a level or role change, or a duty given or ended signals every server (`access-changed`, Emp-IDs only) after the change is committed: that person's sockets are re-checked at once. Losing `comms.use` closes them (`closing { reason: 'forbidden' }`); conversations lost or gained are announced (`conversation.removed` / `conversation.changed`). Whatever made the change, every delivery also checks `comms.use` from the database, so a permission taken away another way stops the very next delivery and closes the socket |
| Server to browser | `message.created` (acknowledge it: that records "delivered"), `message.updated` (edit, deletion, removal, reaction, pin; `revision` counts text changes), `receipt.updated` (DMs and groups: every member; channels: only that person), `conversation.changed`, `conversation.removed`, `presence`, `presence.snapshot`, `sync.required`, `session.ended`, `closing` |
| Browser to server | `sync` (ack): `{ conversations: [{ id, lastSeq }] }` for every conversation the person can see now |
| Who receives what | Decided again from PostgreSQL for **every** delivery: current member (member rows, or the department's current people and head) and `seq > fromSeq` (the history start of M14.1). Rooms are joined by the server only |
| Catching up | Every message has a gap-free number. A jump in numbers: read `GET /comms/conversations/:id/messages?after=N`. After a reconnect or a `sync.required`, the screens reload everything they show from the database (open conversations, threads, saved messages), so missed edits, deletions, reactions and pins are recovered too. Duplicates (same number, same revision) are dropped |
| Passive reads | A GET with `X-Aceva-Passive: 1` checks the session exactly as usual but does not count as activity (the screens use it for every read they make on their own). Ignored on changes |
| Presence | Online / offline only, in Redis only (no history, no table, never a score), shown only to people who share a DM or a group with the person, never in channels |
| Relay | Plain Redis Pub/Sub on the existing Redis, carrying pointers only (ids and numbers; never message text, cookies or tokens). Not durable: the database and catch-up are the truth; a new message, edit, deletion, removal, reaction or pin whose broadcast was lost is re-sent by the `comms-realtime` outbox reader (within about 10 seconds), rendered from the current database state; changes that went out are recognised by their outbox event id and skipped |


## Module 15, part 1: leads and companies

Plan section 20. Every route needs `sales.own` (the Sales role, the Director, the sales-manager duty; the CEO / Owner
views); everyone else gets 403. What each person sees inside is decided on the server:

- **Your own leads** in full.
- **`sales.team`:** the leads of everyone in your reporting line.
- **`sales.all`:** every lead.
- **Someone else's lead:** only `{ restricted: true, fullName, companyName, owner }`, never the email, phone or notes.
- **Moving leads and giving a new lead to someone else** is the sales manager's work. That is `sales.targets`, which
  only the Director and the sales-manager duty hold. The CEO / Owner only views.

| Route | Who | What |
|---|---|---|
| `GET /sales/leads?owner&source&country&companyId&q&status&page&pageSize` | `sales.own` | Leads you may see in full (`status`: `active` default, `archived`, `all`) |
| `POST /sales/leads` | `sales.own` | Add a lead (`company` new, or `companyId`). The same email (trimmed, lower-case) on a lead that is not archived: 409 `duplicate_lead` with `existing.owner`. A new company whose website domain exists is that company. `ownerEmpId` only for the sales manager (an active salesperson in their reporting line) |
| `POST /sales/leads/check-duplicate {email?, website?}` | `sales.own` | `{ email: {leadId, owner, mine, canOpen} \| null, domain, sharedDomain, company: {companyId, name, leadOwners} \| null }`. At most 30 a minute per person (429 `rate_limited`, logged) |
| `GET /sales/leads/:id` | `sales.own` | The lead in full, or the restricted view |
| `PATCH /sales/leads/:id {…, version}` | owner, or the sales manager for their team | 409 `stale_version`, `duplicate_lead`, `lead_archived`. The owner is never changed here |
| `POST /sales/leads/:id/owner {toEmpId, reason, version}` | sales manager | Move a lead within the team. 409 `same_owner` / `stale_version`; 400 `owner_not_sales` / `owner_not_active` / `unknown_owner` |
| `GET /sales/companies?q`, `GET /sales/companies/:id` | `sales.own` | Companies (name, website, domain, country, industry); a company's page lists only the leads there you may see in full, plus `otherLeads` |
| `POST /sales/companies`, `PATCH /sales/companies/:id {…, version}` | `sales.own`; changing: the sales manager, whoever added it, or the owner of one of its leads | 409 `duplicate_company` (`existing`), `stale_version` |
| `GET/PUT /settings/modules/sales` | view `sales.own`; change `settings.manage` | `sharedWebsiteDomains`: domains that never identify one company (marketplaces, social profiles). Empty until management fills it |

**Duplicate rules:**
- The database is the lock: partial unique indexes on the normalised email (leads) and the website domain (companies),
  for rows that are not archived. Two people saving the same email or the same new company domain at the same moment
  get one row.
- Without a website, companies are never merged by name.
- Sub-domains are not merged (`shop.acme.com` is not `acme.com`).
- A domain match on a company does not block a new lead; it shows who works there (decision D-8 is still open).

**Audit log:**
- `sales.lead.created`, `sales.lead.updated` (before/after; notes only as `[text]`), `sales.lead.reassigned` (with the
  reason)
- `sales.company.created`, `sales.company.updated`
- `sales.duplicate_check.limited`

Leads and companies are never deleted (a database trigger).

## Module 15, part 2: deals and the pipeline

Plan section 20. Same access rule as leads:
- **Your own deals** in full.
- **The team** with `sales.team`.
- **Every deal** with `sales.all`.
- **Someone else's deal:** only `{ restricted: true, number, companyName, owner }`.

A deal is addressed by its id or its number (`DL-YYYY-NNNN`). Every change names the version it read (409
`stale_version`).

| Route | Who | What |
|---|---|---|
| `GET /sales/deals?owner&stage&leadId&wonStatus&status(open\|closed\|all)&page` | `sales.own` | Deals you may see in full |
| `GET /sales/deals/summary` | `sales.own` | Per stage: the count and the totals per currency (no conversion); pending Won requests |
| `POST /sales/deals {leadId, service, value, currency?, expectedClose, nextStep, nextStepDate}` | the lead's owner, or the sales manager for their team | Starts in New. 400 `lead_needs_company`, `next_step_in_past`; 409 `recontact_later` while a lost deal's re-contact date has not come |
| `GET /sales/deals/:id` | `sales.own` | The deal with its history and the Module 13 handover (`drafted` / `needs_client`), or the restricted view |
| `PATCH /sales/deals/:id {…, version}` | owner or sales manager | An open deal that is not waiting for Won confirmation (409 `deal_closed`, `won_pending`) |
| `POST /sales/deals/:id/move {toStage, version, nextStep?, nextStepDate?, lostReason?, note?}` | owner or sales manager | Between open stages, or to Lost. Lost needs a reason from the settings list (400 `unknown_lost_reason`) and gets `recontactAfter` = today + `recontactMonths`. Until both settings are set, 409 `sales_rules_missing`. Never to Won |
| `POST /sales/deals/:id/request-won {version}` | owner or sales manager | Won waits for confirmation (`wonStatus: pending`, the stage unchanged) |
| `POST /sales/deals/:id/confirm-won {version}` | the sales manager of the deal's owner, never the deal's owner or the person who asked (403 `self_approval`; also a database CHECK). A deal the Director owns: the CEO / Owner (`sales.won_confirm_director`, decision B1), who confirms nothing else (403 `owner_confirms_director_deals_only`; also a database trigger) | Won. In the same transaction: history, audit, and the outbox event `sales.deal.won_confirmed` for Module 13 (one draft invoice per deal number) |
| `POST /sales/deals/:id/reject-won {reason, version}` | the sales manager; or the person who asked, taking their own request back | Back to open |
| Approvals inbox `won_deal:<id>` | as `confirm-won` / `reject-won` | The same decision from `/approvals` |

**Settings** (`/settings/modules/sales`, changed by `settings.manage` on the live Settings > Sales screen): `lostReasons`
(empty) and `recontactMonths` (null) until management sets them.

**Currency:** sales values are kept in PKR. A new deal or target takes PKR (the currency may be left out; USD or any other is a 400, "Costs and sales values are kept in PKR"). Amounts are never converted: a deal saved in USD before this rule still reads as USD and is totalled apart from PKR (see docs/PKR-ONLY-COSTING.md).

**Final deals:** Won and Lost deals are final. A database trigger keeps their stage, value, outcome and owner. The history
(`sales_deal_history`) is insert-only.

**Moving a lead** to another salesperson also moves its open deals.

**Audit actions:** `sales.deal.created`, `.updated`, `.moved`, `.won_requested`, `.won_confirmed`, `.won_rejected`.

## Module 15, part 3: activities, follow-ups and proposal links

Plan section 20. The timeline of a lead and its deals: who did what, when, and whether it was typed in by hand
(`source: manual`) or came from a tool (`apollo`, `millionverifier`, `mailbox`: written by Module 16 only, once per tool
id). The timeline is insert-only (a database trigger). An activity on a deal is always on that deal's own lead (a database
trigger).

| Route | Who | What |
|---|---|---|
| `GET /sales/leads/:id/activities` | who sees the lead in full | The lead's timeline, newest first |
| `GET /sales/deals/:id/activities` | who sees the deal in full | The deal's entries, and the lead's general entries (no deal) when the caller also sees the lead in full (a Won or Lost deal keeps its former owner after the lead moves), newest first |
| `POST /sales/leads/:id/activities {kind, summary, at?, meetingAt?, proposalUrl?}` | the lead's owner, or the sales manager for their team (not the CEO / Owner, who only views) | A general entry. 400 for an `at` in the future; 409 for an archived lead |
| `POST /sales/deals/:id/activities {…same}` | as above | An entry on the deal. Returns `{activity, stageChange, stageNotChanged}` |
| `GET /sales/follow-ups?scope=mine\|team&status=due\|missed\|all&owner?` | `sales.own`; `team` needs `sales.team` or `sales.all` (403 otherwise) | Open deals whose next step is due today (`due`) or overdue (`missed`), Pakistan time |
| `POST /sales/deals/:id/follow-up {summary?, nextStep, nextStepDate, version}` | owner or sales manager | The follow-up is done: a `follow_up` activity and the new next step, in one transaction. The stage and the owner do not change. 409 `stale_version`, `deal_closed`, `won_pending`; 400 `next_step_in_past` |

**Kinds logged by hand:** `call`, `email_sent`, `reply`, `meeting`, `linkedin`, `whatsapp`, `fiverr` (Fiverr inquiries,
no integration), `proposal`, `note`. `meetingAt` only on a meeting; `proposalUrl` only on a proposal (http or https, at
most 500 characters; also a database CHECK). `follow_up` is written by the follow-up route only.

**Stage moves (forward only):** a contact (`call`, `email_sent`, `linkedin`, `whatsapp`, `fiverr`) moves New to Contacted;
a `reply` moves Contacted to Replied (on a New deal it is kept and the stage stays New, `needs_contacted`); a `meeting` with `meetingAt` moves to Meeting booked; a `proposal` with `proposalUrl` moves to
Proposal sent and becomes the deal's `proposalUrl`. A deal is never moved backwards, and never when it is Won, Lost or
waiting for Won confirmation. The activity is always kept; `stageNotChanged` says why the stage stayed (`not_forward`,
`deal_closed`, `won_pending`, `needs_contacted`). The move checks the deal's version under a row lock, so it never overwrites a manual change
made at the same moment. The screens say in plain words whether the deal moved, or why its stage stayed. A move is in the deal's history ("Moved by a logged activity") and audited as `sales.deal.moved`
with `{by: "activity"}`.

**Last contact:** every logged contact (not a note) updates the lead's `lastActivityAt`, never backwards. Archiving
inactive leads comes with M15.5.

**Daily reminder:** at 09:00 Pakistan time (job `sales.follow_ups.daily`), the owner of each open deal due that day gets
one `sales_follow_up` notification (not a deal waiting for its Won confirmation, whose follow-up cannot be completed until it is decided) (dedupe key `sales_follow_up:<deal>:<day>`; running a day again sends nothing).

**Module 4:** each successful POST is recorded as a Sales `create` ("Logged a call on DL-…", "Completed a follow-up on
DL-…"). The tool actions (`email_sent`, `reply`, `bounce`, `call`, `email_check`) are left to Module 16. A refused request
leaves no activity.

**Audit actions:** `sales.deal.follow_up_done`, and `sales.deal.moved` for stage moves made by an activity.

## Module 15, part 4: the lead import and the do-not-contact list

Plan section 20: leads come in "by uploading the exported list. The system removes duplicates", and "an unsubscribe or 'do
not contact' request is saved on the lead, and the system blocks that email from every future sequence". The rules are the
approved M15.4 decisions 1 to 6.

| Route | Who | What |
|---|---|---|
| `POST /sales/leads/import/preview` (multipart: `file`, `source`, `ownerEmpId?`) | `sales.own`; `ownerEmpId` only the sales manager, for their team | Checks the CSV and saves nothing but the preview: each row `ok`, `duplicate` (with the owner), `repeated` (earlier in the file), `dnc` or `invalid` (each problem listed). The preview lasts 30 minutes |
| `POST /sales/leads/import/:batchId/commit` | whoever made the preview (anyone else: 404) | Adds the rows that are still good, all or nothing. Every row is checked again under the email locks; a row that became a duplicate or do-not-contact meanwhile is skipped, never forced in. Once per preview: again returns the same result. 409 `import_expired`, `import_busy` |
| `POST /sales/leads/:id/do-not-contact {reason}` | the lead's owner, or the sales manager for their team (not the CEO / Owner) | Saves the request on the lead (`doNotContact: true`). 409 `already_dnc`, `lead_archived` |
| `GET /sales/do-not-contact?page` | `sales.team` or `sales.all` | The list, newest first, with masked emails (`a***@domain.com`); a lead's name only for who sees that lead in full |
| `POST /sales/do-not-contact {email, reason}` | the sales manager only (`sales.targets`) | An email with no lead. A lead with that email, whoever owns it, is marked too. 409 `already_listed` |

**The file:** CSV only (UTF-8), at most 2 MB and 5,000 rows, in the existing format: a header naming only the columns
`name, email, company, website, country, title, source` (in any order; `name` required), or no header and that order.
Each row follows the same rules as a lead added by hand. The uploader picks the source of the file; a valid `source` on a
row overrides it (case, spaces and dashes ignored, e.g. `walk-in`); an unknown one makes the row invalid. Who imported it,
when, for whom, and the file's SHA-256 are kept on the batch (`sales_import_batches`); each lead it added points to it.
The preview's rows are cleared once it is committed or expires.

**What do-not-contact blocks (server-side, email only):**
- a lead with a listed email cannot be added, imported, or have its email changed to it (409 `do_not_contact`);
- outgoing contact cannot be logged on a marked lead: call, email sent, LinkedIn, WhatsApp, meeting, proposal (409
  `do_not_contact`). A reply, a note (and a Fiverr inquiry, which is incoming) can still be logged.

**Privacy and permanence:** an entry keeps an HMAC-SHA256 of the normalised email (its own secret,
`SALES_DNC_HMAC_KEY`, with its key id), a masked email, the reason, the source (`manual`; `apollo` and `mailbox` are for
Module 16 unsubscribes), who added it and when; never the email. Entries are insert-only (database triggers), and a
lead's `dnc_at` never changes once set, so the protection stays after the lead is archived and its contact details are
removed (M15.5). A lead and a list entry for the same email are never saved at the same moment (per-email transaction
lock).

**Fail-safe and key rotation:** without `SALES_DNC_HMAC_KEY` (required in production) everything that must check the list
is refused with 503 `dnc_unavailable`. Because the email is not stored, a key can never be dropped while entries made
with it exist: to rotate, set the new key with a new `SALES_DNC_HMAC_KEY_ID` and move the old one to
`SALES_DNC_HMAC_PREVIOUS_KEYS` (`id:key;id:key`). An entry whose key id is not configured stops every check (503
`dnc_key_missing`) instead of quietly no longer matching.

**Audit actions:** `sales.leads.import_previewed`, `sales.leads.imported`, `sales.lead.created` (with `importBatch`),
`sales.lead.do_not_contact`, `sales.dnc.added`. Module 4 records each successful request as a Sales `create`.

## Module 15, part 5: leavers' leads and deals, and archiving inactive leads

Plan section 20: "Leads belong to Aceva, not to the salesperson. When someone leaves, their leads and deals move to the
sales manager on their last working day (Module 3)", and "Leads with no activity for 12 months are archived and their
contact details removed. The period is a setting." The rules are the approved M15.5 decisions 7 to 9.

| Route | Who | What |
|---|---|---|
| `GET /sales/reassignment-issues` | `sales.team` or `sales.all` (the sales manager; the CEO / Owner views) | Leavers whose leads and deals could not be moved, with what they still own and why nobody could receive them |
| `PUT /settings/modules/sales {value: {..., archiveMonths}}` | `settings.manage` | The archive period, 1 to 120 months (12 until management changes it) |

There is no route that archives or moves on demand: both happen on their own (below). A lead's view carries `archive`
(`at`, `reason: inactive`, `inactiveMonths`, `lastActivityAt`, `by`: null for the nightly job, `clearedFields`) while it is
archived.

**When a salesperson leaves** (Module 3 decides when: 00:00 Pakistan time after the last working day; it ends their duties
and emits `employee.offboarded`): the reader `sales-offboarding` moves every lead of theirs that is not archived and every
open deal of theirs, including a deal waiting for its Won confirmation (the request, its requester and the history stay
exactly as they were; the B1 rule then applies to the new owner unchanged). Won and Lost deals keep their owner (final).
- The receiver is the one active holder of the `sales_manager` duty. With none, or more than one, it is the event's
  `managerEmpId`, but only if that person is active, owns and manages sales leads (`sales.own` and `sales.targets`) and
  is not the CEO / Owner, who only views sales and is never given leads automatically. Otherwise nothing moves and a case
  is opened for management (one per leaver; `sales.offboarding.no_recipient`), never an arbitrary person.
- Each move: the deal history (`owner_changed`, no person, reason `employee_left`), an audit entry per lead
  (`sales.lead.reassigned`, `by: offboarding`) and a summary (`sales.offboarding.reassigned`).
- Safe to repeat: a per-leaver lock, and only rows the leaver still owns move. A nightly check (02:00 Pakistan time) finds
  anyone who has left and still owns leads or open deals (a failed or lost event, or someone who left before this
  existed) and retries open cases; a case closes (`resolvedAt`, `resolvedTo`) once there is nothing left to move.

**Archiving** (the same nightly job, after the leaver check): a lead whose last activity (when it was added, then every
logged contact; a note is not one) is before the start of the day `archiveMonths` months ago (Pakistan time) is archived:
`archived_at` is set and email, phone and LinkedIn are removed. The name, company, source, owner, notes, the timeline and
the audit trail stay, and an insert-only archive record keeps the reason, the period, the last activity, the details
removed and the job run (`sales.lead.archived`, no person).
- Never archived: a lead with an open deal (a pending Won request is open), a lead with a Won deal, a lead at a client
  company (a Won deal at the company, or the company already a Module 13 client).
- A do-not-contact lead is archived too and stays blocked: the list keeps its keyed hash (M15.4). A changed email on a
  do-not-contact lead is added to the list as well; a do-not-contact lead whose email the list cannot match is not
  archived (logged) rather than lose its protection.
- An archived lead is read-only: it cannot be edited, contacted (also through its old deals), marked, moved or given a
  deal (409 `lead_archived`). Each contact and each new deal takes the lead's row lock and checks again, so a contact at
  the same moment as the night run either wins (the lead stays) or is refused.
- Its email no longer counts as a duplicate: the person can be added or imported again as a new lead, unless the email is
  on the do-not-contact list.
- Running the night again changes nothing.

## Module 15, part 5 follow-up: the exceptional Won decision

Approved management decision. When the person who asked for Won has left and Module 15.5 moved the deal to someone else,
the request can be stranded: B1 lets the CEO / Owner confirm only a deal a Director owns, nobody decides their own deal,
and there may be no sales manager above the new owner.

| Route | Who | What |
|---|---|---|
| `POST /sales/deals/:id/won-exception {decision: confirm\|send_back, reason, version}` | `sales.won_decide_exception` (the Owner role only), with a fresh step-up (as for the Owner's payroll approval, D26) | Confirms the deal as Won or sends the request back. 400 for a reason outside 5 to 500 characters; 403 `not_allowed`, `self_approval`, `step_up_required`; 409 `exception_not_applicable`, `stale_version` |

**When it applies** (all checked again in the transaction under the deal's row lock; otherwise 409
`exception_not_applicable` with the reason): the deal is open and its Won request pending; the decider is neither the
current owner nor the person who asked; the person who asked has left; the deal is not one a Director owns (B1 decides
those, unchanged); the deal was moved by Module 15.5 offboarding after the request (`owner_changed`, `employee_left`);
and no active holder of `sales.targets` other than the owner and the requester has the current owner in their reporting
line. Nothing is decided automatically. The deal view's `wonExceptionEligible` is true only for the permission holder and
only while every condition holds.

**What it does:** in one transaction, an insert-only record (`sales_won_exceptions`: decision, reason, basis, decider,
the original requester and request time, the owner when it was asked, the current owner, what was checked), then exactly
the normal confirmation (Won with the Owner as confirmer, history, audit `sales.deal.won_confirmed_exception`, the
`sales.deal.won_confirmed` event once, so Module 13 makes one draft invoice) or the normal sending back (the deal stays
open with its owner; history and audit `sales.deal.won_rejected_exception` keep the reason). Earlier history is never
changed. The database lets a Level 1 confirmer confirm a deal a Director does not own only when a matching "confirm"
record for that deal, that confirmer and its current owner was written in the same transaction; every other Level 1
confirmation is still refused (`owner_confirms_director_deals_only`). The usual confirm-won, reject-won and B1 routes
are unchanged.

## Module 15, part 6: targets, the daily log, the nightly daily report and the dashboard

Plan section 20 ("Daily targets", "Manual daily log", "Daily sales report", "Sales dashboard"); approved decisions 10 to
16 and the M15.6 answers. Every route needs `sales.own`; what each person sees and changes is decided inside.

| Route | Who | What |
|---|---|---|
| `GET /sales/targets?month` | own; the team for `sales.team` / `sales.all` | Daily targets in force today (`daily`), a change set for a later day (`dailyNext`), the month's targets (`monthly`), `canEdit` |
| `PUT /sales/targets/daily {empId, effectiveFrom, leadsAdded?, emailsChecked?, emailsSent?, followUpsDone?}` | the sales manager (`sales.targets`), for someone in their reporting line who holds `sales.own`, never themselves | A new version from `effectiveFrom` (today or later; 400 `target_in_past`). Whole numbers 0 to 10,000; null clears one; a field left out keeps its value. 403 `own_targets`, 400 `not_sales` |
| `PUT /sales/targets/monthly {empId, month, meetingsBooked?, proposalsSent?, wonValue?: {amount, currency}}` | as above | A new version for a month (this month or later). The deals-won target is an amount in PKR (`currency` may be left out; USD is a 400) |
| `GET /sales/daily-logs/:day?empId` | own; a team member's for `sales.team` / `sales.all` | `{ log }`: the current version, earlier versions, and `locked`; `{ log: null }` when there is none |
| `PUT /sales/daily-logs/:day {linkedin, whatsapp, fiverr, calls, fieldVisits, note?, version}` | the sales staff, for themselves | Today, or yesterday until its report is built. A new version each time; `version` is the one read (409 `stale_version`); 409 `log_locked` once the report exists (also a database trigger) |
| `GET /sales/proof-requests?status&empId` | own; the team | Proof requests |
| `POST /sales/proof-requests {empId, day, note}` | the sales manager of that person (never about themselves) | About a day that has a log (409 `no_log`); one not closed at a time (409 `proof_open`). Notifies the person (`sales_proof_requested`) |
| `POST /sales/proof-requests/:id/answer {answer}` | the person asked | Once (`open` to `answered`) |
| `POST /sales/proof-requests/:id/close {note}` | their sales manager | `open` or `answered` to `closed` (final) |
| `GET /sales/reports/daily?day` and `GET /sales/reports/daily/dates` | own; the team | The nightly reports exactly as built |
| `GET /sales/dashboard?month` | own figures; the team for `sales.team` / `sales.all` | Pipeline by stage, Won and Lost this month (per currency), consecutive stage moves this month, leads by source and country, each person's progress |
| `GET /sales/progress?empId` | own; a team member's | One person's progress today and this month |

**What is measured** (Pakistan days): leads added (leads the person added or imported, `created_by`); follow-ups done
(`follow_up` activities); emails sent (hand-logged `email_sent` activities, until Module 16); emails checked is **not
measured yet** (`value: null, measured: false`, never 0). Monthly: meetings booked (meeting activities with a date),
proposals sent (proposal activities with a link), and the person's deals confirmed Won that month, per currency. A day is
met only when every target that is set and measured is met; unmeasured metrics are left out and listed (`unmeasured`); a
day with no measurable target set has `met: null` ("no targets set"). Activity on an archived lead and outgoing contact on
a do-not-contact lead cannot be logged (M15.4, M15.5), so they never count.

**Who is reported on:** the sales staff, the same rule for targets, logs, reports and the dashboard: active employees of
the Sales department (`dep-sales`) who hold `sales.own`, and the sales managers (holders of `sales.targets` through their
role or the `sales_manager` duty). Being Level 4, or having the default `sales` role, is not enough on its own: HR,
Finance or Engineering staff are never included. A target can be set only for sales staff (400 `not_sales_staff`).

**The nightly report** (job `sales.daily_report`, 00:30 Pakistan time; the archive job stays at 02:00): for each working
day (Module 7's calendar) that has just ended, and every working day of the last 7 still missing a report, each salesperson
gets one report: the targets in force that day, the measures, the latest log version, and the result. It is built under the
person's day lock (shared with the log) and inserted once (unique per person and day; insert-only), so a retry, a second
server or two runs at the same moment change nothing, and later work or a new target never alter it. Then each active
sales manager gets one `sales_daily_report` notification per day (Module 12: in the app, by email unless switched off,
dedupe key `sales_daily_report:<manager>:<day>`).

**Money:** new deals and targets are PKR. Every total is still per currency, never converted (a deal saved in USD earlier is shown apart from the PKR ones); there is no exchange rate and no forecast. A
deals-won target counts only deals in PKR.

**Stage moves:** counted only from the stage history, only between consecutive stages (New to Contacted, ..., Negotiation
to Won); a jump or the stage a deal is in now is never counted.

**Audit actions:** `sales.targets.daily_set`, `sales.targets.monthly_set`, `sales.daily_log.saved`,
`sales.proof.requested`, `sales.proof.answered`, `sales.proof.closed`. Module 4 records each successful change.

## Module 15, part 7: sales commission

Plan section 20 ("Commission"), with the approved M15.7 scope. Finance screens: 10 minutes idle, and **404** for anyone
without access (also where the service decides access itself). Module 15 never writes to the ledger; approved lines reach
payroll through a separate, reviewed Module 8 change (not part of this module).

**The baseline:** one immutable row (`sales_commission_baseline`), recorded once when the background workers first start
with this module. It is the internal eligibility boundary: only an invoice whose **completing payment was posted**
(`journal_entries.posted_at`) at or after it can earn commission. The moment an event is handled and the payment's own
(backdatable) date never count. Deals confirmed Won before it get a legacy eligibility snapshot, judged at that moment.

**When a line is made:** the deal's **own** invoice (`invoices.source_deal_number`) is fully paid by posted allocations,
seen through the Module 13 event `billing.invoice.paid` or the daily reconciliation (01:00 Pakistan time), which finds any
deal invoice still without a line (a missed event). Partial payments make nothing. One line per deal, per invoice and per
event (unique), made under the deal's lock: repeats and concurrent runs make nothing twice. Skips are audited once
(`sales.commission.skipped`: `paid_before_baseline`, `earner_not_eligible_at_won`, `no_eligibility_snapshot`, `deal_not_won`).

**The amount:** the collected base is the posted allocations, in the invoice's currency; the PKR base is each allocation
at its own payment's recorded exchange rate, rounded half up per allocation; amount = PKR base x rate / 100, rounded half
up to 2 decimals, **in PKR** (also a database CHECK). The line keeps the rule version and the rate; the rule applied is the
one in force on the Pakistan day of the posting.

**Eligibility and the earner:** fixed once per Won deal (`sales_commission_eligibility`, insert-only), at the Won
confirmation: the deal owner, if sales staff under the M15.6 rule (on notice still counts; never the Owner role). Later
department, role or status changes never change it; no split. When the line is calculated, an earner whose status is
**left** is held (`earner_left`) for the Owner's final-settlement decision; on notice is not held.

| Route | Who | Notes |
|---|---|---|
| `GET /sales/commission?status&empId` | own lines (`sales.own`), team (`sales.targets`, reporting line), all (`sales.commission_view`) | `{ scope, lines, totals }`; totals per status: count, PKR commission, collected per currency (never converted) |
| `GET /sales/commission/:id` | as above | the line with its history and `can` (what the viewer may do now) |
| `GET /sales/commission/rules` | `sales.commission_approve` (Director), `sales.commission_approve_director` (Owner) | `{ current, versions, baselineAt, baselineDay }` |
| `PUT /sales/commission/rules {ratePercent, effectiveFrom, reason}` | Director, **step-up** | a new insert-only version; the **first** rule starts exactly on the baseline day (400 `first_rule_baseline_day`; also a trigger), later ones today or later (400 `rule_in_past`); 409 `baseline_missing`; lines waiting for a rate are calculated with the rule in force on their paid day |
| `POST /sales/commission/:id/approve {version, reason?}` | Director (normal lines); the Director's own line: **only the Owner**, with **step-up** and a reason | from calculated or a manual hold; sets the payroll month (the month of approval); sends `sales.commission.approved`; never your own (403 `self_approval`) |
| `POST /sales/commission/:id/reject {reason, version}` | normal lines: the Director or `sales.commission_hold` (Director, Finance duty); the Director's own line: **only the Owner**, with step-up | from calculated, held (manual) or approved (not yet in payroll); final |
| `POST /sales/commission/:id/hold {reason, version}` | `sales.commission_hold` (Director, Finance duty), **normal lines only** | from calculated or approved, for example after a refund or a payment reversal (neither is signalled automatically; no automatic clawback) |
| `POST /sales/commission/:id/leaver-decision {decision: pay\|forfeit, reason, version}` | the Owner (`sales.commission_approve_director`), **step-up** | only for a line held because the earner left; recorded once |

**Statuses:** `waiting_rate`, `calculated`, `approved`, `rejected`, `held`, `included` (set only by the separate Module 8 change; nothing in M15.7 sets it).
Errors: 409 `stale_version`, `invalid_transition`, `leaver_decision` (use the leaver route), 403 `self_approval`,
`not_allowed`, `step_up_required`.

**Approvals inbox:** type `commission` (the Director: normal lines; the Owner: the Director's own lines and leaver-held
lines). The Owner's decisions need step-up, so the inbox answers 409 `decide_on_commission_page` for them.

**Notifications (Module 12):** `approval_waiting` to the Director (normal line) or the Owner (the Director's own line;
a leaver-held line); `sales_commission_decided` to the earner when their line is approved, rejected or put on hold
(active earners only).

**Database:** the baseline, eligibility snapshots, rules and the line history are insert-only; no rule before the baseline,
and the first on its day; a line needs the eligible snapshot of its deal and a completing payment posted at or after the
baseline; a line's identity and amounts never change once set; statuses only move forward; an approval is written only by
the move into approved; `rejected` and `included` are final; nobody decides their own line (CHECK); no delete.

## Module 16: sales tool integrations

Rules and the hand check: `docs/M16-ACCEPTANCE.md`. `integrations.view` is held by the CEO / Founder / Owner, the
Director and the CTO; `integrations.manage` by the Director and the CTO. `:tool` is `apollo`, an added Apollo account
`apollo-<label>` (Option B, see below), `millionverifier` or `mailboxes`. Anything else, and a removed account, is 404.
No answer ever contains a key or a password. Each connection carries `label` ("Apollo (Team Sara)"), `displayName` and
`removable` (true only for an added Apollo account).

| Endpoint | Who | Notes |
|---|---|---|
| `GET /integrations` | view | `{ connections, alerts, unmatchedUsers, unmatchedItems, settings }` |
| `GET /integrations/:tool` | view | `{ connection, users, runs }` |
| `POST /integrations/apollo-accounts {label, displayName}` | manage + step-up | Option B: another Apollo account, `apollo-<label>`. `label`: 2 to 20 lowercase letters, digits and single hyphens. `displayName`: the team, 2 to 60 characters, one line. Starts with no key and turned off. `400` bad name; `409 name_taken` (also a removed account's name), `team_name_taken`, `too_many_accounts` (20) |
| `POST /integrations/:tool/key {apiKey}` | manage + step-up | Apollo and MillionVerifier. Encrypted at once; `keyLast4` only. `400 no_key_for_mailboxes` |
| `DELETE /integrations/:tool` | manage + step-up | Turns it off and removes the key. `409 not_connected`. An added Apollo account is removed as a whole: key erased, open user links closed, hidden from every list; its items, runs and audit stay, and its name is never used again |
| `POST /integrations/:tool/test` | manage | `{ ok, canRead, error }`. A passed Apollo test also lists its users. `409 not_connected`, `400 test_each_mailbox` |
| `PATCH /integrations/:tool {syncEveryMin?, status?, displayName?}` | manage; `off` also step-up | `status`: `on`, `paused`, `off`. `displayName`: Apollo accounts only (`400 no_team_name`, `409 team_name_taken`). `409 test_first`, `not_connected`, `not_on` |
| `GET /integrations/:tool/users` | view | Tool users, who each is linked to, and how many items wait |
| `PUT /integrations/:tool/users/:externalUserId {empId}` | manage | `null` closes the link. `400 unknown_employee`, `not_sales`, `no_users`; `409 already_linked` (one Apollo seat per person across every Apollo account) |
| `POST /integrations/:tool/sync-now` | manage | The run. `409 not_on`, `paused`, `already_running` |
| `GET /integrations/sync-runs?tool=` | view | The latest 15 runs |
| `GET /integrations/unmatched` | view | Waiting items (up to 200); nothing about the prospect |
| `GET /integrations/mailboxes` | view | `{ connection, mailboxes, domains, runs, bounceLimitPct }` |
| `POST /integrations/mailboxes {address, imapHost, password, ownerEmpId?}` | manage + step-up | `imapHost` is a public host name (TLS, port 993). `409 mailbox_exists` |
| `PATCH /integrations/mailboxes/:id {paused?, ownerEmpId?}` | manage | |
| `PUT /integrations/mailboxes/:id/password {password, imapHost?}` | manage + step-up | |
| `DELETE /integrations/mailboxes/:id` | manage + step-up | The password is erased; what was counted stays |
| `POST /integrations/mailboxes/:id/test` | manage | Logs in and opens the folders read-only |
| `POST /sales/leads/verify/preview {leadIds?}` | `sales.own` | What it would cost. No `leadIds`: the caller's unchecked leads (up to 100) |
| `POST /sales/leads/verify {leadIds?}` | `sales.own` | Only leads the caller may change. `results`: `valid`, `invalid`, `disposable`, `catch_all`, `unknown`, as MillionVerifier gave them. `409 tool_not_connected`, `already_running`. `stopped`: `no_credits`, `bad_key`, `tool_unavailable` |
| `GET /sales/tool-status` | `sales.own` | How fresh each tool is. `apollo` combines every Apollo account: connected if any is on, failing if any connected one fails, last update the oldest of them |
| `GET /sales/tool-activity?day=&empId=` | `sales.own` | My synced activity; `empId` for the sales manager's team (otherwise 403) |
| `POST /sales/tool-activity/:id/flag {reason}` | the person it counts for | Others get 404. `409 already_flagged`, `already_excluded` |
| `GET /sales/tool-activity/flags?status=open` | `sales.own` | Mine; the sales manager also sees the team's |
| `POST /sales/tool-activity/flags/:id/resolve {resolution, note}` | the person's sales manager, never their own | `kept` or `excluded`. `403 own_flag`, `409 already_decided` |

Settings: `GET|PUT /settings/modules/integrations` (view: `integrations.view`; change: `settings.manage`).

## Event contracts

Events for other modules are written to the `outbox_events` table in the same transaction as the change, and delivered by
the outbox dispatcher to the modules that consume them. The full contract (what, when, how to consume) is in
`docs/EVENTS.md`.
