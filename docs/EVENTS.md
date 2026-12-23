# Event contracts (outbox)

How one module tells other modules what happened, without those modules having to exist yet, and how the receiving
module (the "consumer") gets the event.

## How it works

1. When something happens (a login, a logout, an employee leaving...), the module writes **one row** to `outbox_events`,
   in the **same database transaction** as the change itself (or straight after it for logins). The row exists if and
   only if the change happened.
2. Every event is checked against its **schema** (`packages/contracts/src/events.ts`) before it is saved. A malformed event
   cannot be stored.
3. The **outbox dispatcher** (`backend/src/events/outbox-dispatcher.service.ts`, Module 4) hands each event to every
   consumer registered for its `type` and `version`, then sets `processed_at`. Events that nobody consumes yet simply wait
   in the table (for example the Module 3 leaving events until Modules 5 and 8 exist).

## The envelope

| Column | Meaning |
|---|---|
| `id` | Unique event id (UUID). Consumers use it to ignore duplicates |
| `type` | For example `auth.login` |
| `version` | Integer. A breaking change to a payload means a NEW version (2); version 1 is never edited |
| `actor` | The Emp-ID of whoever caused it, or `system` |
| `payload` | JSON, shaped by the schema of that `type` and `version` |
| `occurred_at` | When it happened (UTC) |
| `processed_at` | Set by the dispatcher when every consumer of the event has handled it (null = not yet, or nobody consumes it) |
| `attempts`, `next_attempt_at`, `last_error` | Delivery tries so far, when the next try is due, and the last failure (Module 4) |
| `locked_until`, `locked_by` | Which server is handling it right now (a claim that runs out after 2 minutes if that server dies) |

`outbox_deliveries` has one row per (event, consumer) once that consumer has handled the event.

Payloads contain Emp-IDs (never internal UUIDs) and never contain passwords, tokens, cookies, CSRF tokens, 2FA secrets or
pay figures. A test checks this.

## Module 2 to Module 4 (activity tracking), version 1

| Event | When | Payload |
|---|---|---|
| `auth.login` | A password was accepted and a session created | `empId`, `sessionId`, `ip`, `userAgent` |
| `auth.login_failed` | A wrong password, a locked or disabled account, a wrong authenticator code, or a refused (rate-limited) attempt | `empIdAttempted` (what was typed), `empId` (set only if it matched a real person), `reason` (`invalid_credentials`, `locked`, `rate_limited`, `two_factor_failed`, `disabled`), `ip`, `userAgent` |
| `auth.logout` | A session ended, whatever the cause | `empId`, `sessionId`, `reason` (`user`, `idle_timeout`, `max_duration`, `password_changed`, `forced`, `employee_left`, `user_other_device`, `too_many_wrong_codes`) |
| `auth.security` | A security change on an account that is not a login or logout | `empId` (whose account), `kind` (`password_changed`, `password_reset`, `two_factor_enabled`, `two_factor_disabled`, `two_factor_reset`, `account_locked`, `account_unlocked`, `temporary_password_set`), `byEmpId` (the administrator, or null when the person or the system did it: 5 wrong passwords lock the account) |

Every login, every failed login and every logout produces exactly one event. Sessions that time out while nobody is making
requests are ended by a once-a-minute sweeper, which also produces the `auth.logout` event. `idle_timeout` is also written
by a request that finds the session past its limit, and by `POST /auth/logout` when the browser reports its idle timer and
the session really was idle that long (the limit minus a 2-minute tolerance: 28 minutes normally, 8 on a finance screen).
A claim made too early ends the session with reason `user`. `user` means logged out in that same session.
`user_other_device` means the session was ended from another device in "My devices"; Module 4 does not count it as a
signal from that session. `too_many_wrong_codes` means 5 wrong authenticator or step-up codes ended the session. `auth.security` is written by
`AuthService` for: the lock after 5 wrong passwords (`byEmpId` null), a lock by an administrator (Module 4 control),
unlocks, password changes and resets, a temporary password (set by the Director or HR, or the resend of a welcome email),
two-step login switched on, off or reset.

**Consumer (Module 4, `activity.auth`):** turns each event into one activity record (`activity_events`, dedupe key
`outbox:<event id>`), and raises the alerts that follow from it: a sign-in from a new device or a new city, a sign-in outside
working hours, the account locking itself after 5 wrong passwords. A failed login whose Emp-ID matched nobody has no
activity record (activity belongs to a person); Module 2's `login_attempts` keeps it.

## Module 4 internal, version 1

| Event | When | Payload | Consumer |
|---|---|---|---|
| `activity.flagged` | The activity recorder saved a record an alert rule must look at: a refused finance attempt, a salary/bank/payslip view, an export. Written in the same transaction as the record. A salary, bank or payslip view of the person's own Emp-ID is not flagged (the recorder passes `target` and `empId` to `flagFor`); the alert rule counts only other people's records either way | `eventId`, `empId`, `kind` (`finance_blocked`, `salary_view`, `export`), `at`, `module`, `rows` (exports only) | `activity.alert-rules`: large exports, many salary records in an hour, repeated finance attempts in 15 minutes |
| `activity.alert.raised` | A security alert was stored (same transaction) | `alertId`, `kind`, `severity`, `empId` | `activity.alert-mail`: emails the Director and the CTO. Module 12 (notifications) can consume it too |

## Module 3 to Modules 5, 8 and 12 (produced by M3), version 1

| Event | Intended consumer | Payload |
|---|---|---|
| `employee.offboarded` | M15 sales (`sales-offboarding`, consumed now: Module 15.5); M16 tool links (`integrations-offboarding`, consumed now: closes the leaver's tool-user links); M8 (no consumer yet; Module 12 makes no notice for it) | `empId`, `lastWorkingDay`, `managerEmpId` |
| `task.transfer.requested` | M5 task management (`tasks.handover`, consumed now) | `fromEmpId`, `toEmpId`, `reason: "employee_left"` |
| `payroll.final_settlement.requested` | M8 payroll (no consumer yet) | `empId`, `lastWorkingDay` |

`employee.offboarded`, `task.transfer.requested` and `payroll.final_settlement.requested` are written to the outbox when an
employee's last working day is processed (`backend/src/people/offboarding.service.ts`). `task.transfer.requested` is consumed
by Module 5 (see below): it moves the leaver's open work tasks and active repeating series to the manager. Module 15.5
reads `employee.offboarded` (reader `sales-offboarding`): it moves the leaver's leads that are not archived and their open
deals (a pending Won request included, kept as it is) to the one active holder of the `sales_manager` duty, otherwise to
`managerEmpId` when that person is active, holds `sales.own` and `sales.targets` and is not the CEO / Owner, otherwise to
nobody (a case for management, `GET
/sales/reassignment-issues`). A nightly check (02:00 Pakistan time) covers events that failed or came before the reader
existed. `payroll.final_settlement.requested` waits in `outbox_events` until Module 8 registers its consumer.

## Module 5 (tasks, size and deadline), version 1

Tasks are written in the same transaction as the change. Only **work tasks** emit events: a personal to-do emits nothing
at all (not created, not status, not deadline), and reassigning a task emits nothing (it writes history and the audit
entry, but no event and no mail). Payloads are in `packages/contracts/src/events.ts`; every one carries `taskId` and
`number` (`TSK-0001`).

| Event | When it is written (emission point) | Payload | Consumers |
|---|---|---|---|
| `task.created` | A work task is created (`POST /tasks`, actor = the assigner), or a repeating series makes its task (actor `system`). `repeatRuleId` is set for a series task | `assignee`, `assignedBy`, `personal` (false), `size`, `points`, `estimatedHours`, `startDate`, `deadline`, `repeatRuleId` | `tasks.reminders`, `tasks.repeat`, `tasks.mail` (new task) |
| `task.status_changed` | Every status action on a work task: start, submit, review, approve, rework, hold, cancel, resume. `reason` is set for rework, hold and cancel, and carries the comment for approve. Also the hand-over close (actor `system`; reason "Closed on hand-over: ..." with one of four endings: the assigner takes over, the new owner only has view access, the new owner is not below the person who assigned it, nobody could review it for the new owner) | `assignee`, `assignedBy`, `from`, `to`, `reason` | `tasks.reminders`, `tasks.mail` (handed in, approved, rework, hold, cancel) |
| `task.approved` | Approve, with the rating. `deadline` is the approved deadline; `onTime` means handed in at or before the deadline in force, except that an approved extension that was asked for AFTER the deadline (`task_extensions.late`) does not rescue the task: it is judged against the deadline that was in force when the first such request was made | `assignee`, `reviewer`, `rating` (1 to 5), `size`, `points`, `estimatedHours`, `deadline`, `originalDeadline`, `startedAt`, `submittedAt`, `onTime`, `extensionsCount`, `reworkCount` | none yet (Module 6) |
| `task.reworked` | Rework (sent back with a reason) | `assignee`, `reviewer`, `reason`, `reworkCount` (this one included) | none yet (Module 6) |
| `task.deadline_changed` | The manager changes the deadline (`kind: manager_change`, with the reason), or an extension is approved (`kind: extension_approved`). Reminders are re-armed | `assignee`, `assignedBy`, `from`, `to`, `kind`, `reason` | `tasks.reminders` |
| `task.extension_requested` | The assignee asks for more time. `late: true` when asked after the deadline | `extensionId`, `assignee`, `assignedBy`, `currentDeadline`, `requestedDeadline`, `late` | `tasks.mail` (asked) |
| `task.extension_decided` | The assigner approves or rejects the request. `newDeadline` is set only when approved | `extensionId`, `requestedBy`, `decidedBy`, `decision` (`approved` or `rejected`), `newDeadline`, `late` | `tasks.mail` (decided) |
| `task.comment_added` | A comment is saved on a work task. `mentions` are the Emp-IDs it @mentioned | `commentId`, `assignee`, `assignedBy`, `mentions` | `tasks.mail` (mention mail) |
| `task.transferred` | The hand-over moves an open task to the manager (actor `system`, reason `employee_left`) | `fromEmpId`, `toEmpId`, `reason` | `tasks.reminders` (the new person gets the reminders) |
| `task.reminder.due` | A reminder job finds its reminder due. Written once per task, kind and Pakistan day, so a retried job never writes a second | `kind` (`half_time`, `day_before`, `deadline`, `overdue`), `recipients` (Emp-IDs), `deadline`, `day` | `tasks.mail` (the reminder mails) |

No new event types come with the hand-over rules: a task that is closed because the new owner is not below the assigner, or would have no reviewer, writes the same `task.status_changed` as the other hand-over closes. The mails the hand-over sends (one to the new owner listing what moved, was closed or was kept, and one to every other assigner of a closed task) are not events.

**Consumers of Module 5 events** (the names never change; each handler is idempotent):

| Consumer | Consumes | Does |
|---|---|---|
| `tasks.reminders` | `task.created`, `task.status_changed`, `task.deadline_changed`, `task.transferred` | Arms, re-arms or removes the reminder jobs of the task |
| `tasks.repeat` | `task.created` | Arms the next job of a repeating series |
| `tasks.handover` | `task.transfer.requested` (Module 3) | Moves or closes the leaver's open work tasks and series |
| `tasks.mail` | `task.created`, `task.status_changed`, `task.comment_added`, `task.extension_requested`, `task.extension_decided`, `task.reminder.due` | Sends the mails through the mailer |

**Mails (`tasks.mail`)**: a new task; the reminders (half the time passed, due in 24 hours, due now, overdue); a mention; a
task handed in (to the assigner); an approval (with the rating); a rework; a hold; a cancellation; an extension asked and
decided. Never to the person who did the action, never for a personal to-do, never to a person who has left, and never to
someone without an official address. Locally the mails arrive in Mailpit (http://127.0.0.1:8025).

### Scheduled work (job runner, no BullMQ)

The job runner checks its jobs every 30 seconds. Every job has a unique key (the dedupe key). Arming the same key again
re-arms that one job; it never adds a second.

| Job | Key | When | What it does |
|---|---|---|---|
| Half-time, 24-hours-before and deadline reminders | `task.reminder:<taskId>:half_time`, `task.reminder:<taskId>:day_before`, `task.reminder:<taskId>:deadline` | Half the time between start and deadline, if not started; 24 hours before the deadline; at the deadline | Writes `task.reminder.due` (recipient: the person doing the task) |
| Daily overdue notice | `task.reminder:<taskId>:overdue:<Pakistan day>` | 09:00 Pakistan time each day after the deadline | Writes `task.reminder.due` (kind `overdue`) to the assignee, the assigner and the assignee's manager. People who have left get nothing. One job per day, because the job runner marks a job finished when its handler returns: the handler then arms the next day's job |
| Repeating task | `task.repeat:<ruleId>:<occurrence day>` | 00:05 Pakistan time on the occurrence day | Makes the task (writes `task.created`, actor `system`) and arms the next day. Start-up and an hourly check arm any series that has no job; after downtime at most the newest 3 tasks are made. Stops at its stop date or when it is stopped, or when its assignee or assigner has left, or the assigner no longer holds `task.assign`, or the assignee is no longer below the assigner (checked on every run). The hourly check also removes finished reminder and repeat jobs older than 14 days |

A reminder whose job runs **more than 2 hours** after its planned time is **dropped**, never sent late (the daily overdue
notice: more than 20 hours). Before a reminder is sent the job asks again whether it still applies (the task may be on
hold, approved, cancelled or moved), so a stale job sends nothing. The reminders and the repeating tasks need the API
running with `OUTBOX_DISPATCH_INTERVAL_MS` above 0 (the default 5000; `0` switches them off, as the tests do).

### Module 4 daily summary: "tasks touched"

The "tasks touched" number in the daily summary (`GET /activity/summaries`) is now read from the task tables: a task
counts for a person when they wrote a history line, a comment, ticked a step, added a file, asked for more time or
decided a request, or reviewed it. Work tasks only, one count per distinct task per person per Pakistan day. It no longer
counts recorded actions.

## Module 6 (performance and results), version 1

Written in the same transaction as the change. Payloads are in `packages/contracts/src/events.ts`. The scorecard events
carry `scorecardId`, `empId` and `month` (a Pakistan month); the ones that are about a whole scorecard also carry `kind`
(`standard` or `sales`). No mail carries a score.

| Event | When it is written | Payload | Consumers |
|---|---|---|---|
| `scorecard.drafted` | The monthly job made a draft scorecard (actor `system`) | `scorecardId`, `empId`, `month`, `kind`, `reviewer` (null for the Director), `score` (null when nothing is measurable), `taskCount`, `smallSample` | none (no consumer) |
| `scorecard.released` | The reviewer released a draft (actor = the reviewer, `releasedBy` the same, `automatic` false). Or the monthly job released the Director's scorecard (actor `system`, `releasedBy` null, `automatic` true) | `scorecardId`, `empId`, `month`, `kind`, `releasedBy`, `automatic`, `hasRemark` | `performance.mail` (mails the employee) |
| `scorecard.acknowledged` | The employee acknowledged a released scorecard (actor = the employee) | `scorecardId`, `empId`, `month`, `kind`, `reviewer`, `hasComment` | none yet |
| `scorecard.dispute_raised` | The employee disputed a task rating on their released scorecard (actor = the employee) | `disputeId`, `scorecardId`, `empId`, `month`, `taskId`, `taskNumber`, `ratingAtRaise`, `decider` | `performance.mail` (mails the decider) |
| `scorecard.dispute_decided` | The decider upheld or changed the rating (actor = the decider) | `disputeId`, `scorecardId`, `empId`, `month`, `taskNumber`, `decision` (`upheld` or `changed`), `decidedBy`, `ratingBefore`, `ratingAfter` (null when upheld), `scoreBefore`, `scoreAfter` (set when changed, null when upheld or nothing was measurable) | `performance.mail` (mails the employee) |
| `score_weights.created` | The Director saved a new version of the weights (actor = the Director) | `versionId`, `kind`, `departmentId` (null = the company-wide set), `versionNo`, `weights` (whole percents by key), `previousVersionId` (the set this one replaced) | none (no consumer) |

**Consumer `performance.mail`** (the only one): mails the employee when a scorecard is released and when a dispute is
decided, and mails the decider when a dispute is raised. Nobody is mailed a score.

**The reviewer's "drafts are waiting" mail is not an event.** The monthly job sends it itself, directly, once per reviewer
who got new drafts in that run, with a link to `${APP_URL}/approvals`. It is best effort: a mail error is logged and never
fails the job.

### The monthly scorecard job

| Job | Key | When | What it does |
|---|---|---|---|
| Monthly scorecards | `scorecard.monthly:<YYYY-MM>` (type `scorecard.monthly`, payload `{"month":"YYYY-MM"}`) | 00:10 Pakistan time on the 1st of the next month | Makes one draft scorecard for each person scored for the month that just closed (the weights version in force for their kind and department). The Director's is released at once by the system |

- **Who is scored:** everyone who has not left, has a manager and joined before the month ended. The Owner (CEO / Founder) is
  not scored. A person who left before the job runs gets no scorecard.
- **Idempotent:** one scorecard per person and month. A re-run, a retry, or two servers running the job make nothing twice
  and overwrite nothing. A person whose scorecard fails is counted and the job is retried; the retry skips the people
  already done.
- **Scheduling:** on start-up and every hour the server makes sure the job of the month that just closed (due at once if its
  moment has passed, which catches up after downtime) and the job of the current month exist. Older months are never made
  up. Scheduling is off when `OUTBOX_DISPATCH_INTERVAL_MS` is `0` (the tests do that).
- **After a failure:** a job that failed 5 attempts stays `failed`. The only trace is an error line in the server log (each
  earlier failed attempt is a warning); nothing else alerts anyone. To run it again for the month that just closed or the current month, delete its `scheduled_jobs` row
  (dedupe key `scorecard.monthly:<month>`) and the hourly check makes it again. The hourly check creates no job for an older
  month, so for one of those, delete the failed row and insert a new `scheduled_jobs` row by hand (type `scorecard.monthly`,
  the same dedupe key, `run_at` now, payload `{"month":"YYYY-MM"}`). A re-run skips the people already done.
- **First start after this module is deployed:** the month that just closed is made at once. Drafts appear for everyone
  except the Owner, the CTO and the Director get a digest mail (in Mailpit locally), and the Director's own scorecard is
  released.
- **To run the current month by hand** (for a check):
  `UPDATE scheduled_jobs SET run_at = now() WHERE dedupe_key = 'scorecard.monthly:2026-11';` (the job runs within 30 seconds;
  a month that has not started is refused). That run uses up the month's one job: its row ends `succeeded` and is never
  re-armed, so no job runs for that month on the 1st. Anyone who joins, or whose task is approved, after the hand-run gets
  no scorecard for that month. Use it for a check only. This cannot be undone: scorecards are never deleted (see
  `docs/SETUP.md` for starting over).

### Audit actions (Module 6)

The same actions are listed in `docs/API.md` ("M6: performance and results"): `settings.score_weights.created`,
`scorecard.drafted` (no person as the actor), `scorecard.remark`, `scorecard.released`, `scorecard.acknowledged`,
`scorecard.dispute.raised` and `scorecard.dispute.decided`.

**Known limitation.** The decider of a dispute is fixed when the dispute is raised (the database never lets it change). If
that person leaves while the dispute is open, no one else can decide it in this module. Whether the leaver hand-over should
re-route open disputes is for the user to decide.

## Consuming events (for the people building Modules 5, 6 and later)

Do not read `outbox_events` yourself. Register a consumer on the shared dispatcher (it is global, from `CommonModule`):

```ts
@Injectable()
export class TaskTransferConsumer implements OnModuleInit {
  constructor(private readonly dispatcher: OutboxDispatcher, private readonly tasks: TasksService) {}

  onModuleInit(): void {
    this.dispatcher.register({
      name: 'tasks.transfer',                                 // unique, never renamed (deliveries are kept per name)
      handles: [{ type: 'task.transfer.requested', version: 1 }],
      handle: async (event, stored) => {
        if (event.type !== 'task.transfer.requested') return;  // narrows the payload type
        await this.tasks.transferOpenTasks(event.payload.fromEmpId, event.payload.toEmpId, `outbox:${stored.id}`);
      },
    });
  }
}
```

Rules (also in the code comment of `OutboxConsumer`):

- **Idempotent.** A server can crash after your consumer finished but before the delivery was recorded, so the same event
  can arrive twice. Write with a unique key (`dedupe_key = "outbox:<event id>"` and `createMany({ skipDuplicates: true })`,
  or check before writing).
- **Throw to retry.** A thrown error means "try again later": 10 s, 30 s, 2 min, 10 min, 30 min, 1 h, 2 h, 6 h, 12 h, at most
  10 tries; the error is kept in `last_error`. Consumers that already succeeded for that event are not called again.
- **No strict order** between events: they are claimed oldest first, but two servers may handle neighbours at once.
- Several server copies can run the dispatcher: each batch is claimed with `FOR UPDATE SKIP LOCKED` and a 2-minute lease.
- It polls every `OUTBOX_DISPATCH_INTERVAL_MS` (default 5000). Tests set it to 0 and call `OutboxDispatcher.tick()`.
- **Time limit.** Every consumer call has 20 s (`OUTBOX_CONSUMER_TIMEOUT_MS` in `backend/src/events/outbox-rules.ts`). After
  that the try counts as failed ("timed out") and the dispatcher moves on, but the call is **not cancelled**: it may still
  run and finish later. So handlers must be idempotent and safe to repeat while an earlier call may still be running.
- **Slow consumers are paused.** A consumer whose call fails after 5 s or more (a timeout, a slow mail server) is paused for
  60 s on that server. Its events wait, without counting a failed try, while the other consumers and events carry on. Then
  one call is tried again.
- **Lease and shutdown.** The 2-minute lease of the claimed events is renewed while a batch runs. On shutdown the dispatcher
  finishes the event it is handling and hands the rest of its claimed batch back untried.
- A consumer added later receives every event of its type that is still unprocessed (for example the Module 3 leaving
  events, which have no consumer today). An event that other consumers already processed is not delivered again.

Adding a consumer never needs a change to the module that writes the event.

`employee.offboarded`, `task.transfer.requested` and `payroll.final_settlement.requested` are written to the outbox when
an employee's last working day is processed (see `backend/src/people/offboarding.service.ts`).

- `payroll.final_settlement.requested` **is now consumed by Module 8** (`backend/src/payroll/final-settlement.service.ts`):
  it takes the rows with `FOR UPDATE SKIP LOCKED` at every payroll calculation and every 60 seconds, inserts one
  `final_settlements` row per leaver (`ON CONFLICT DO NOTHING`, so an event is never handled twice) and marks the event
  processed. The leaver's line in the run for the month of their last working day is flagged for review (decision D11).
- `employee.offboarded` is read by the readers of Modules 15 and 16 (`sales-offboarding`, `integrations-offboarding`; see
  the Module 3 table above); the dispatcher has no consumer for it. `task.transfer.requested` is consumed by Module 5
  (`tasks.handover`).

## Modules 7, 8 and 9, version 1

None of these carry an amount, a salary, a bank number or an employee UUID: people are named by Emp-ID only.

| Event | Producer | When | Payload |
|---|---|---|---|
| `leave.requested` | M7 | A leave request is sent | `requestNumber`, `empId`, `approverEmpId` (null when nobody is above), `from`, `to` |
| `leave.decided` | M7 | A request is approved, rejected or cancelled (since D24 leave has one step, so `forwarded` is no longer sent) | `requestNumber`, `empId`, `decision` (approved, rejected, cancelled, forwarded), `byEmpId`, `nextApproverEmpId` |
| `attendance.correction.decided` | M7 | A correction is approved or rejected | `correctionId`, `empId`, `date`, `decision`, `byEmpId` |
| `attendance.auto_checked_out` (added 17 December 2026) | M7 (`AttendanceIdleService`, actor `system`) | The system checked a person out after more than 30 minutes without activity (docs/ATTENDANCE-SESSIONS.md) | `empId`, `date` (the attendance work day), `sessionId` (the session's id: a session has no public number), `closedAt` (the check-out time = the last activity, never the moment it was noticed), `idleMinutes` (whole minutes from `closedAt` to that moment, 0 or more) |
| `payroll.run.ready` | M8 | A run is prepared, waiting for the Director's approval (since D25 `reviewed` is no longer sent) | `runNumber`, `month`, `stage` (prepared, reviewed) |
| `payroll.run.approved` | M8 | The Director approves a run (D25) | `runNumber`, `month`, `approvedByEmpId` |
| `payslip.issued` | M8 | One per employee when a run is approved | `empId`, `month` |
| `ledger.entry.posted` | M9 | A journal entry is posted | `entryNumber`, `source`, `entryDate` |
| `finance.period.reopened` | M9 | The Director reopens a closed month (D25) | `month`, `byEmpId`, `reason` |

Since the Cycle 3 foundation the notification core reads `leave.requested`, `leave.decided`, `attendance.correction.decided`,
`payroll.run.ready`, `payslip.issued` and `finance.period.reopened` (reader `notifications`) and turns them into in-app
notifications and emails (this supersedes D16). See docs/CYCLE3-FOUNDATION.md. Module 12 adds a second reader of notices,
`m12-notifications`, for other events ("Module 12: consumers, jobs and notices" below). No event type is read by both, so
nobody is told twice. `payroll.run.approved` and `ledger.entry.posted` make no notice.
`attendance.auto_checked_out` has **no reader**: it makes no notice (the person sees the automatic check-out on the attendance card)
and is listed with that reason in `UNMAPPED_EVENTS` (`backend/src/notifications/rules/notification-mappers.ts`). It is written in
the same transaction as the close and its audit row `attendance.auto_checked_out`, for later consumers.
The schemas are in `packages/contracts/src/events.ts`; `OutboxService.emit` refuses a payload that does not match.

## Cycle 3: several readers per event

Readers registered with `OutboxConsumerRunner` record their progress in `outbox_consumptions` (one row per reader and
event, unique), not in `processed_at`, so each reader handles each event exactly once and several readers can read the
same event. `processed_at` stays with the final-settlement reader. A new reader only sees events written after it was
first registered. Details: docs/CYCLE3-FOUNDATION.md.

| Reader | Reads |
|---|---|
| `notifications` | `leave.requested`, `leave.decided`, `attendance.correction.decided`, `payroll.run.ready`, `payslip.issued`, `finance.period.reopened` |
| `m12-notifications` (M12) | `task.created`, `task.reminder.due`, `task.status_changed`, `task.extension_requested`, `task.extension_decided`, `task.comment_added`, `attendance.correction.requested`, `ledger.entry.submitted`, `finance.period.close_requested`, `scorecard.released`, `scorecard.drafted`, `scorecard.dispute_raised`, `scorecard.dispute_decided`, `activity.alert.raised`, `audit.integrity.checked`, `backup.completed`, `backup.restore_tested` |
| Final settlements (M8, uses `processed_at`) | `payroll.final_settlement.requested` |
| (none) | `attendance.auto_checked_out`: no reader yet; listed in `UNMAPPED_EVENTS` (no notice) |
| `billing` (M13) | `ledger.entry.posted` (an approved invoice entry queues its client email once; a posted payment makes an invoice paid: `billing.invoice.paid` once), `sales.deal.won_confirmed` (one handover per deal: a draft for the exact, unique client, or Finance chooses when several clients share the name) |

## Cycle 3: Modules 13 to 15, version 1 (defined in the shared foundation; produced when each module is built)

| Type | From | When | Payload |
|---|---|---|---|
| `sales.deal.won_confirmed` | M15 | A Won deal is confirmed (the Director until there is a sales manager) | `dealNumber`, `ownerEmpId`, `confirmedByEmpId`, `client` (`partyId` or `name`, `email`, `country`), `service`, `value`, `currency` (refined with M13; still produced by nobody until M15) |
| `billing.invoice.issued` | M13 (produced) | An invoice is issued (its ledger entry waits for approval in M9) | `invoiceNumber`, `dueDate`, `sourceDealNumber` |
| `billing.invoice.paid` | M13 (produced) | An invoice is fully paid (its last payment is posted), once per invoice | `invoiceNumber`, `paidOn`, `sourceDealNumber`, `firstForClient` |
| `billing.invoice.overdue` | M13 (produced) | An invoice passes its due date unpaid, once per invoice (daily run) | `invoiceNumber`, `dueDate`, `daysOverdue` |
| `billing.subscription.renewal_due` | M13 (produced) | A subscription or domain enters its alert window, once per renewal date | `subscriptionNumber`, `renewsOn`, `ownerEmpId` |
| `sales.commission.approved` | M15 | The Director approves a commission line | `dealNumber`, `empId`, `approvedByEmpId`, `payrollMonth` |
| `comms.mention` | M14 (produced from M14.1) | Someone is mentioned with an `@ACV-0000` token, when the message is sent or an edit adds the mention (never the message text; never for mentioning yourself). Read by `comms-notifications` (`message_mention`) | `conversationId`, `messageId`, `mentionedEmpId`, `byEmpId` |
| `comms.message.created` | M14 (produced from M14.1) | A message is saved (once per message: a retry with the same `clientKey` writes nothing). Read by `comms-realtime` (M14.2): the live-delivery safety net re-sends the message's live signal when the first one was lost; and by `comms-notifications`: `message_reply` to the author answered, `message_new` to the other members of a DM or group (one per conversation until read) | `conversationId`, `conversationKind`, `messageId`, `seq`, `authorEmpId`, `parentMessageId`, `mentionedEmpIds` (never the text) |
| `comms.message.changed` | M14 (M14.2) | A saved message changed: `edited`, `deleted` (by its author), `removed` (by a moderator), `reaction` (added or taken back), `pinned`, `unpinned`, `file_scanned` (an attached file finished its malware check), `task_link` (linked to a Module 5 task, or unlinked). Written in the same transaction as the change. Read by `comms-realtime`, which re-sends the live update when the first one was lost | `conversationId`, `messageId`, `change` (never the text) |
| `comms.member.removed` | M14 (produced from M14.1) | Someone stops being a member of a conversation: removed by a moderator or admin (`removed`) or left (`left`). Not written when a department channel member is moved out of the department (that membership is worked out from the employee records at every request). `employee_left` is reserved for the offboarding part of M14 | `conversationId`, `empId`, `byEmpId`, `reason` |
| `comms.announcement.published` | M14 | An announcement is published. Read by `comms-notifications`: everyone it is for (except its author) gets an `announcement` notification with the title only | `announcementId`, `byEmpId`, `requiresAck` |
| `comms.meeting.invited` | M14 | People are invited to a meeting, when it is created or later. Read by `comms-notifications` (`meeting_invited`) | `meetingId`, `empIds`, `byEmpId` (never the agenda or notes) |
| `comms.meeting.cancelled` | M14 | The organizer cancels a meeting. Read by `comms-notifications` (`meeting_cancelled` to everyone invited) | `meetingId`, `byEmpId` (never the reason) |

## Modules 10, 11 and 12, version 1

Added by the shared registry of Modules 10 to 12. None of these carries an amount, a balance or an internal id: people are named
by Emp-ID, entries by their number, months as `2026-10`, days as `2026-10-31`. `attendance.correction.requested` names the
request by the person and the day (only one request per person and day can wait at a time). The older Module 7 event
`attendance.correction.decided` still carries the correction's own id. These payloads are strict: a field that is not listed here
(an amount, for example) is refused by the schema and the event is not saved.

| Event | Producer | When | Payload | Consumers |
|---|---|---|---|---|
| `finance.period.closed` | M9 (`PeriodsService`) | The Director approves a month close; the month's books are final | `month`, `byEmpId` (the approver) | `statements.snapshot` (M10) |
| `finance.period.close_requested` | M9 (`PeriodsService`) | Finance asks for a month to be closed | `month`, `byEmpId` (who asked) | `m12-notifications` (M12): "approval waiting" for the Director |
| `ledger.entry.submitted` | M9 (`JournalService`) | An entry is submitted for approval, whatever its source (manual or an automatic posting) | `entryNumber`, `source`, `makerEmpId`, `requiredLevel` (1 or 2: the level that must approve; 1 = the Owner, for an entry the Director made), `ownerNotice` (`capital_or_loan`, `large_amount` or null: the Owner is also told, view only), and only on an entry that the commit of a CSV import submitted, `importRef` (12 hex characters naming that import, not a record id) | `m12-notifications` (M12): one notice per entry, or ONE per import and person when `importRef` is set |
| `attendance.correction.requested` | M7 (`CorrectionsService`) | A person asks for an attendance correction | `empId`, `date`, `approverEmpId` (always set: the request is refused when nobody is above) | `m12-notifications` (M12): "approval waiting" |
| `audit.integrity.checked` | M12 (audit chain check, actor `system`) | After every check of the audit hash chain | `ok`, `rows`, `headSeq` (null while nothing is chained), `brokenAtSeq` (the first broken row; null when ok), `reason` (`hash_mismatch`, `prev_hash_mismatch`, `gap`, `truncated`, `anchor_mismatch`; null when ok), and on a failed check `newestBrokenAtSeq` and `brokenRows` (the check goes on past the first break) | `m12-notifications` (failures only: the Owner, the Director and the CTO) |
| `backup.completed` | M12 (backup job) | A backup run ends | `kind` (`daily`, or `monthly` for the first successful copy of a month), `ok`, `copiesKept` (copies left after pruning) | `m12-notifications` (failures only) |
| `backup.restore_tested` | M12 | A restore test is recorded, by hand or by the monthly automatic check | `ok`, `byEmpId` (null for the automatic check) | `m12-notifications` (failures only) |

A change to one of these payloads is a new version, never an edit of version 1. The schemas are in
`packages/contracts/src/events.ts`. The names `m12-notifications` (the reader that makes Module 12's notices) and
`statements.snapshot` (M10, a consumer of the dispatcher) never change once deployed.

### Module 10: the month-close snapshot

Module 10 adds **no event**. It consumes one: `finance.period.closed` (payload `month`, `byEmpId`), which Module 9 writes in the
same transaction as the Director's approval of a month close. No amount and no internal id is in it.

| Consumer | Event | What it does |
|---|---|---|
| `statements.snapshot` (`backend/src/statements/statement-snapshot.consumer.ts`) | `finance.period.closed` v1 | Stores the month's five statements as one saved version (`statement_snapshots`, insert-only) |

How the consumer works, so it can be checked and repaired:

- It does nothing (and counts as handled) when the month is **not closed now**: the event was late and the month was reopened.
  The next close takes its own snapshot.
- The version is the number of `close_approved` events the month has had: close, reopen, close is version 2. A late first event
  for a month that was closed twice since stores version 2 once, and the second event finds it. Nothing is edited or deleted
  on a reopen; the old version is kept for the record and the read shows it as superseded.
- If all five statements of (month, version) are already stored it does nothing. Otherwise it runs ONE transaction (30 seconds,
  repeatable read, a share lock on the period row so a reopen waits): it builds the five statements for the whole month in PKR
  with the same code as the live read, stores five rows (source `close`, `created_by` the employee with that Emp-ID, or nobody if
  the id is unknown) with the finance-year start month and the closing USD rate on or before the last day (none is allowed), and
  writes one audit row. Two servers at once: the unique key lets one win, the other finds the rows and writes nothing.
- A failing built-in check does **not** stop the snapshot: it is stored and shown red (`allChecksPass: false` in the audit row).
- It is idempotent. It throws only for a real failure (the database is down, a statement cannot be built), so the dispatcher
  retries it with its normal delays (see "Consuming events"). The snapshot appears a few seconds after the close (the dispatcher
  polls every `OUTBOX_DISPATCH_INTERVAL_MS`, default 5000). Until then the screen shows live figures and the notice "The
  closed-month snapshot is still being prepared".

| Job (job runner) | Key | When | What it does |
|---|---|---|---|
| `statements.snapshot_backfill` | `statements.snapshot_backfill:<month>:<version>` | Scheduled once at start-up, due at once, for every closed month whose current close has no complete snapshot. Armed only while `OUTBOX_DISPATCH_INTERVAL_MS` is above 0 | Stores the missing snapshot (source `backfill`, `created_by` the person who closed the month) and writes the audit row `statements.snapshot_backfilled`. It does nothing if the snapshot is already there or the month is not closed (a late job is harmless) |

The key holds the month and the close version and the job is made with `scheduleOnce`, so it is never made twice for the same
close and never re-armed after it ran; a month that was repaired, reopened and closed again (version 2) can be repaired again if
the event of its second close is lost. A fresh or production database has no such month, so the job normally does nothing.

### Module 11: the spreadsheet and the graphs

Module 11 adds **no event, no consumer and no scheduled job**. A correcting draft, an imported draft or a submitted draft fires the
events that Module 9 already has (`ledger.entry.submitted` when it is submitted, `ledger.entry.posted` when the Director approves it);
saving a view, importing, correcting and exporting write audit rows only, in the same transaction as the change. None of them carries
an amount, a line of a file or an internal id of a person.

| Audit action | Written by | Target and details (never a figure of the books, never the data) |
|---|---|---|
| `finance.sheet.view_saved` | `POST /sheet/views` | The view; `{ name, shared }` |
| `finance.sheet.view_updated` | `PATCH /sheet/views/:id` | The view; `{ before: { name, shared }, after: { name, shared }, definitionChanged }` |
| `finance.sheet.view_deleted` | `DELETE /sheet/views/:id` | The view; `{ name, shared }` |
| `finance.sheet.imported` | `POST /sheet/import/commit` | `batch:<batchId>`; `{ fileName, sha256, rows, entries, created (entry numbers), createdCount, skipped (references), skippedCount, submit, incomplete? }` |
| `finance.entry.correction_created` | `POST /journal-entries/:id/correction` | The original entry's number; the reason; `{ reversal, corrected, date, edits: [{ lineNo, field, from, to }], submitted }` |
| `sheet.exported` | `GET /ledger/rows/export` | `sheet`, `<from>..<to>`; `{ format: "csv", rows, currency, status, filtered, from, to }` |

A draft cell edit is audited by the existing `finance.entry.updated`. The history of the original entry also gets the event
`correction_created` (a note on the entry's own timeline, not an outbox event). Module 11 consumes nothing.

Audit actions written by Module 10 (the details never hold an amount, a line of a statement or an internal id):

| Action | Written by | Actor | Target | Details |
|---|---|---|---|---|
| `statements.snapshot_created` | the consumer | nobody | `statement_snapshot` / `2026-07:v1` | `month`, `version`, `types` (the five), `allChecksPass`, `closedByEmpId` |
| `statements.snapshot_backfilled` | the repair job | nobody | `statement_snapshot` / `2026-07:v1` | the same |
| `statements.marked_final` | `POST /statements/:type/mark-final` | the Director | `statement` / `balance-sheet:2026-09-01..2026-10-31` | `sha256`, `checksPassed` (labels), `count` |
| `statements.exported` | `GET /statements/:type/export`, `GET /reports/:type/export` | the Owner or the Director | `statement` or `report` / `<type>:<from>..<to>` | `format`, `rows`, `currency`, `status` |

### Module 12: consumers, jobs and notices

Module 12 writes three events (`audit.integrity.checked`, `backup.completed`, `backup.restore_tested`, in the table above) and
reads events of Modules 4, 5, 6, 7, 9 and its own. Its notices live in the notification core (Module 14's tables
`notifications`, `notification_preferences` and `notification_deliveries`). Code: `backend/src/notifications/`; the mapping table
is `rules/notification-mappers.ts` (`MAPPING_TABLE`, one test case per row), and every contract event is either mapped or listed
there with the reason it makes no notice. `attendance.auto_checked_out` (Module 7, since 17 December 2026) is listed in
`UNMAPPED_EVENTS`: information for the attendance views and later consumers, no notice planned.

| Reader | Handles | Does |
|---|---|---|
| `m12-notifications` (`notification-consumers.service.ts`) | every mapped event, version 1 | Writes each notice through the core (`NotificationService.create`) in the same transaction that records the event as read: the notice and its email delivery row together, once per person and dedupe key. It sends nothing: the core's email sender does |

It reads only events written after it was first registered (its first start on a server), and handles without a notice an
event **older than 48 hours** (`events/event-age.ts`), a payload that breaks its contract and an event that names nobody. Nobody
is told about their own action and people who have **left** are dropped. Texts are plain text: no amount, salary, score,
rating, bank detail or internal id; people by name or Emp-ID, entries by number. A notice link is a path inside the app.

**Which events make which notices** (rows R01 to R26 of the first design; the rows R09, R10, R12, R16, R17 and R18 are made by
the core's reader `notifications`, so Module 12 does not map them). "Email" is who sends the mail:

| Row | Event | Notice (type) | Who is told | Locked on | Email sent by |
|---|---|---|---|---|---|
| R01 | `task.created` (work task) | `task_assigned` | the assignee, unless they made it | no | `tasks.mail` |
| R02, R03 | `task.reminder.due` | `task_due_soon`; `task_overdue` | the people named in the event | no | `tasks.mail` |
| R05 | `task.status_changed` to submitted | `approval_waiting` | the task reviewer (stand-in aware) | yes | `tasks.mail` |
| R04 | `task.status_changed` to approved, rework, on hold, cancelled | `task_reviewed` | the assignee | no | `tasks.mail` |
| R06, R07 | `task.extension_requested`; `task.extension_decided` | `extension_requested`; `extension_answered` | the acting assigner; the person who asked | yes; no | `tasks.mail` |
| R08 | `task.comment_added` | `message_mention` | the people mentioned | no | `tasks.mail` |
| R09 (`notifications`) | `leave.requested` | `leave_requested` | the approver in the event | yes | the core |
| R10 (`notifications`) | `leave.decided` (approved or rejected; a cancellation makes no notice) | `leave_answered` | the employee | no | the core |
| R11 | `attendance.correction.requested` | `approval_waiting` | the approver | yes | the core |
| R12 (`notifications`) | `attendance.correction.decided` | `correction_answered` | the employee | no | the core |
| R13, R14 | `ledger.entry.submitted` | `approval_waiting` | holders of `finance.entry_approve` at the required level, never the maker; and, with `ownerNotice` when the Director must approve, the Owner "for your information, view only". With `importRef`, the dedupe key is the import, so each of them gets one notice for the whole import | yes | the core |
| R15 | `finance.period.close_requested` | `approval_waiting` | holders of `finance.close_approve` | yes | the core |
| R16 (`notifications`) | `finance.period.reopened` | `security_alert` | the Owner and the Director, not whoever reopened it | yes | the core |
| R17 (`notifications`) | `payroll.run.ready` | `payroll_ready` | the holders of `payroll.approve`; the Owner only when the Director prepared the run | yes | the core |
| R18 (`notifications`) | `payslip.issued` | `payslip_available` | the employee (no amount), also when they approved the run | no | the core |
| R19, R22 | `scorecard.released`; `scorecard.dispute_decided` | `scorecard_released` | the employee (no score) | no | `performance.mail` |
| R20 | `scorecard.drafted` | `approval_waiting` | the reviewer, once a month | yes | the monthly scorecard job's own mail (a draft made outside that job gets no mail) |
| R21 | `scorecard.dispute_raised` | `approval_waiting` | the decider | yes | `performance.mail` |
| R23 | `activity.alert.raised` | `security_alert` | Director, CTO and Owner, never the person the alert is about | yes | `activity.alert-mail` (Director, CTO); the Owner by the core |
| R24 | `audit.integrity.checked` with `ok` false | `security_alert` | Owner, Director, CTO, once per distinct break: again when the first or the newest broken row or the number of broken rows changes, never again for an unchanged one (the CTO's link goes to Home: he cannot open the audit log) | yes | the core |
| R25, R26 | `backup.completed` or `backup.restore_tested` with `ok` false | `security_alert` | CTO and Director | yes | the core |

One notice has **no event**: when the off-site copy of a backup fails, the backup service writes it through the core itself
(`security_alert`, bell and email, CTO and Director, once per backup, key `backup.offsite_failed:<reference>`).

The other notice types are made by the code of their own modules (billing, chat, meetings and announcements, sales and sales
tools), or are Module 14's. Hire-request waiting notices are deferred.

**Preferences, the older mailers and the daily summary.** `notification_preferences` holds the types whose email a person switched
off and the daily-summary switch (on unless the person switched it off; it matters for managers only: whoever holds
`activity.view_team` or `approval.approve`, in practice the Owner, the Director and the CTO). For a type that is not locked on,
a person gets the single email now, not at all (switched off) or left to the daily summary. `tasks.mail` and `performance.mail`
ask this before sending a non-essential mail; their hand-over mails have no type and are always sent. `activity.alert-mail` is
unchanged. The delivery row of a notice says what happened to its mail: `turned_off`, `daily_summary` (waits), `sent_by:<mailer>`
(an older mailer sends it), or it is queued for the core's sender. Only the routine notices of **Modules 1 to 12** can wait for
the summary (tasks, task mentions, scorecards, leave and correction answers, the payslip); approvals, security alerts and the
notices of billing, chat, meetings, announcements, sales and sales tools are mailed at once. So **managers no longer get single
routine task, scorecard, leave, correction or payslip mails**.

**Both background switches are needed.** The readers and the core's email sender run only when `BACKGROUND_WORKERS` is on (the
default, except under `NODE_ENV=test`). The older mailers and every job below run only while `OUTBOX_DISPATCH_INTERVAL_MS` is
above 0 (the default 5000). A server must keep both: with either off, the mails held for the daily summary do not arrive (with
the interval at 0 no summary is made and the notices are in the bell only; with the workers off the readers make no notice and
nothing of the core is sent). With the company switch for notification emails off, mails (the summary too) wait and are sent
when it is on again.

**Jobs** (the one `JobRunner`; every key is a dedupe key; times are Pakistan time). All timers are armed only while
`OUTBOX_DISPATCH_INTERVAL_MS` is above 0 (the tests set 0); the backup jobs are armed only while `BACKUP_ENABLED` is also
`true`. Handlers are registered always.

| Job type | Key | When | Does |
|---|---|---|---|
| `audit.chain` | `audit.chain:rolling` (one row, re-armed) | every 60 seconds | Links new audit rows into `audit_chain` (looks at the last two days; the nightly run looks at all). One run at a time (an advisory lock; a second run skips). A lasting failure logs a warning every minute and never shows as `failed` |
| `audit.chain_check` | `audit.chain_check:<day>` | 01:45 each night; today's runs at once at start-up when 01:45 has passed | Links everything pending, checks the whole chain against the last passed check and the backup copies of the head, stores the check, emits `audit.integrity.checked` |
| `backup.nightly` | `backup.nightly:<day>` | 02:00; catches up at start-up | One scheduled backup per Pakistan day, then retention. A failed run is recorded and announced, not retried that day |
| `backup.manual` | `backup.manual:<uuid>` | at once | The run behind `POST /backups/run` |
| `backup.offsite_retry` | `backup.offsite_retry:<UTC hour>` | once an hour, only while the off-site copy is set up and something is waiting | Sends successful backups of the last 7 days (and the newest) with no checked copy on the second server, and finishes removals there. Stops at once when the server cannot be reached |
| `backup.restore_test` | `backup.restore_test:<YYYY-MM>`; `backup.restore_test.manual:<uuid>` | 03:00 on the 2nd of each month; at once on request | The automatic check of the newest copy; records it and emits `backup.restore_tested`. When this month's time has already passed, its job is created only once there is a copy to check |
| `notifications.daily_summary` | `notifications.daily_summary:<day>` | 08:30, Monday to Friday; a missed one is caught up for 6 hours | One notice of type `daily_summary` per manager with the summary on (in the bell; its plain-text mail is sent by the core's sender), counts only: waiting approvals by kind, team overdue and how many of the team had not checked in for yesterday's attendance work day ("N people not checked in: yesterday, by 08:30"; the work day runs until noon, so this is not a final absence), the notices left for the summary, open security alerts, audit check and backup status. The Owner's also carries the **audit anchor** (newest chained row number, row count and hash), a copy of the chain head: the mail keeps it outside the database. Nothing to say: no notice. Once per person and day (dedupe key `summary:<Emp-ID>:<day>`) |

**Audit actions of Module 12** are listed in `docs/API.md` ("M12", "Audit actions"). What happened to each notification mail
is in `notification_deliveries`, not in the audit log.
