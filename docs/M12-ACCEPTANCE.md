# Module 12 acceptance checklist (plan section 17, spec 9.12, and the audit and backup lines of plan section 16)

Final company structure: Level 1 CEO / Founder / Owner (one person, sees everything, view only), Level 2 Director (the
only approver and the administrator, also HR and sales-manager duty), Level 3 CTO, Level 4 Sales and Finance, Level 5
Developer / SQA.

**Status: BUILT AND MERGED INTO THE CURRENT APPLICATION, NOT YET ACCEPTED.** Module 12 was built on a branch of its own
(finished 26 November 2026) and merged on 1 December 2026 into the application that already holds Modules 13 to 16. This
sheet describes the merged behaviour; what the merge changed is listed in "What the merge changed". It waits for the
project owner's check by hand ("How to check Module 12 by hand" near the end) and for the answers in "Questions that are
still open". **Not run:** any click-through of the screens, the browser tests (`e2e/m12-system-live.spec.ts` for these
screens, `e2e/m12-live.spec.ts` for the notification core) and the production build. A security review of Module 12 was
done before the merge; its two medium and three low findings were fixed, with tests.

Module 12 shows no amounts in notices, emails or Home cards of its own. Where money appears (the Home finance cards,
which belong to Module 11) it is **PKR**.

Statuses: **Built, unit-tested** = the pure rule tests pass. **Built, DB tested** = a database test in `backend/test`
passes. **Deferred** = not built now, with the reason and who decides.

## What the module is, in plain English

Module 12 is the shared plumbing under all the other modules. It has five parts.

- **Audit log.** The permanent record of who changed what, with the old and new value and the reason. Module 1 already
  made the table impossible to edit or delete through the app. Module 12 adds the search screen for the Owner and the
  Director, a CSV export with "confirm again", and a **chain of fingerprints**: each row's fingerprint includes the one
  before it, so a row changed or removed directly in the database is found by a nightly check, which raises an alert.
- **Backups.** A nightly encrypted copy of the database and the uploaded files, 30 daily and 12 monthly copies, a monthly
  automatic check that the newest copy can still be read, and a record of the real restore tests people do. The copies go
  to a folder on the server, and a second, checked copy can go to the owner's own server (a KVM2 VPS) over SSH
  (`docs/VPS-BACKUP-SETUP.md`). **That server is not set up yet**, so today the screen says "Not off-site".
- **Notifications.** The bell, the notifications page, email switches (approvals and security alerts cannot be switched
  off) and a daily summary mail for managers.
- **Home dashboards.** One page for each role, built from the other modules.
- **Settings.** Company details, alert rules and record keeping times are saved here; the password and session rules
  are shown read only; the other settings are changed in the module that owns them. Every change needs a reason. A change
  of the alert rules also asks to confirm again, and the Owner and the CTO are told who changed what.

## What the merge changed (1 December 2026)

The application already had a notification system (built for Module 14 and the modules around it). The owner decided to
**keep it**, so Module 12's notices were moved onto it.

- **One notification system.** The tables are the core's: `notifications`, `notification_preferences` and
  `notification_deliveries`. Module 12 creates no notice table of its own (`notification_prefs` and
  `notification_email_log` are gone). It adds its notices (the outbox reader `m12-notifications`, 20 rows), the number on
  the bell (`GET /notifications/unread-count`), "a poll is not activity" on the list too, the daily summary, database
  guards (a notice can only be marked read, never changed, deleted or truncated) and an index for the unread ones.
- **No notice twice.** Six rows of the first design (R09, R10, R12, R16, R17, R18: leave asked and answered, an
  attendance correction answered, payroll ready, payslip available, a finance month reopened) are made by the core's own
  reader `notifications`. Accepted differences: a leave cancelled by somebody else notifies nobody; a correction answer
  has its own type; a payslip also reaches the person who approved that payroll run; a reopened month is told to the Owner
  and the Director (not to whoever reopened it); the wording differs.
- **Email.** Plain text with the subject `[Aceva] <title>`, sent by the core's sender with its retries (after 1 and 5
  minutes, 30 minutes and 2 hours; five tries; a send that was cut off is marked unknown and never repeated) and the company
  switch for notification emails (mail waits, nothing is lost). The designed HTML mail is gone. A notice whose mail an
  older mailer sends (tasks, scorecards, activity alerts, the monthly scorecard job) is never mailed a second time.
- **Preferences** are the core's: a change sends both fields and replaces the whole list of switches; a locked type
  answers `400 essential_notification`. The list paging, its filters and the extra routes (`read-all`, `:id/read`,
  `/preferences`) are gone; the list holds the newest 100 notices.
- **Daily summary.** It is now a notice of its own (type `daily_summary`, also in the bell). Only the **routine notices of
  Modules 1 to 12** (tasks, task mentions, scorecards, leave and correction answers, the payslip) wait for it, and only for
  managers (the Owner, the Director, the CTO). Approvals, security alerts and the notices of billing, chat, meetings,
  announcements, sales and sales tools are still mailed at once.
- **Security alerts are always emailed, now also to the Owner** (before the merge the Owner got the bell only for sign-in
  and activity alerts).
- **Alert rules** hold the eight Module 4 values only. The three thresholds meant for Module 16 were removed: nothing read
  them. Module 16 keeps its own (`failingAlertMinutes`, `creditsAlertBelow`, `bounceLimitPct`) in
  `/settings/modules/integrations`. **Sales targets and rules** and **Sales tools** are now links to those modules'
  settings (before: "deferred").
- **Home.** The server still answers a placeholder for the cards of Modules 13 to 15. When `m13`, `m14` or `m15` is
  switched on in the website, that module's own card is shown in the place.
- **Exports.** In the fully live website (`NEXT_PUBLIC_API_MODE=live`), a screen whose file the server cannot make yet
  (journal list, lead list, activity search) says that no file can be made, and records no export.
- **Two switches for background work** (`BACKGROUND_WORKERS` and `OUTBOX_DISPATCH_INTERVAL_MS`) must both stay on, or
  mails held for the daily summary do not arrive (`docs/SETUP.md`, "Module 12 setup", section 4).
- **Migrations** were renumbered after the newest applied one (`20261218...`); the notification migration only adds the
  guards and the index.

## What is built, what is deferred

**Built.** The audit search, integrity status and export; the chain, its nightly check and the alert; encrypted nightly
and manual backups, retention, the automatic restore check, the manual restore record, the status screen and the restore
script; the off-site copy to the owner's own server over SSH, with its check command (tested with stand-in programs, never
against a real server); Module 12's notices on the notification core (reader `m12-notifications`), the bell's server
count, the daily summary and the preference check in the older task and scorecard mailers; the six Home layouts with five
read-only approval kinds added to the approvals inbox; the settings routes with version checks and history; the website
against the real API behind `isLive("m12")` (or the part flags); demo notices and made-up demo backup history.

**Deferred.** Setting up the owner's off-site server itself; an automatic restore into a scratch database; deleting old records (retention
clean-up); editing the password and session rules; hire-request "waiting" notices; real-time push of notices; real
`.xlsx` or `.pdf` audit export. Details in "Deferred". (Billing, chat, meeting, announcement and sales notices are made by
Modules 13 to 16 themselves.)

## What the plan asks for, where it is built, how it is tested

Backend folders are under `backend/src` (`rules/` inside each holds the pure rules, no database); the tests named
`m12-*` are `backend/test/m12-*.test.ts`. The frontend is `frontend/src/features/system` and `features/home`. The shapes
are `packages/contracts/src/{audit,backup,notifications,system-settings,dashboard}.ts`.

| # | Requirement | Status | Where | Verified by |
|---|---|---|---|---|
| R1 | The official record of every create, edit, delete, approval and export: who (Emp-ID), what, old value, new value, when | Built, DB tested (the rows are written by every module since Module 1; Module 12 shows them) | `access/audit.service.ts`, `audit/audit-query.service.ts`, `audit/rules/audit-classify.ts` and `audit-present.ts` | `audit-classify.test.ts` (every action the code writes has a module and a category; a scan of the source fails on a new one), `m12-audit` |
| R2 | Nobody can edit or delete the log | Built, DB tested | The insert-only triggers of Module 1; no route writes, edits or deletes a row | `m12-audit`, `database.test.ts` |
| R3 | The Owner and the Director search it by person, date, module or action | Built, DB tested | `GET /audit`, `components/audit-screen.tsx` | `audit-search.test.ts`, `m12-audit` (every filter, Pakistan days, paging, redaction, who may read) |
| R4 | Tamper-proof: each row carries a fingerprint of the one before; a daily check raises an alert (plan 16; here for the whole log, not only finance rows) | Built, DB tested | `audit/audit-chain.service.ts`, `audit-chain.jobs.ts`, migration `20261218120000_m12_audit_chain` | The chain rule tests, `m12-audit-chain` (changed, removed, added, swapped and cut-off rows, each in a rolled-back transaction), `m12-audit-break` (a later change behind a first break is still found and alerted), `m12-integration` (the copies in the backups) |
| R5 | A chain integrity badge on the screen | Built, type-checked, **not clicked through** | `GET /audit/integrity`, the card on the Audit log screen, the line on the Home "Security alerts" card. The spec's "verified today 02:00" shows the real day and time; the check runs at 01:45 | `m12-audit` (the status route) |
| R6 | Export of the audit log with confirm again, watermark and log | Built, DB tested (**CSV only**; **Owner and Director only**, although the spec says "levels 1 to 3": the CTO has no audit access) | `audit/audit-export.service.ts`, `exports/export-recorder.service.ts` | `audit-export-format.test.ts`, `m12-audit`, `shared-exports` |
| R7 | Encrypted backup of the database and files every night **to a separate storage location** | Encrypted and nightly: built, DB tested. Separate location: **built** (a second copy on the owner's server over SSH, checked by SHA-256, retried hourly, in step with retention), DB tested with stand-in `ssh` and `scp`. **The real server is not set up and no real transfer has been made** (`docs/VPS-BACKUP-SETUP.md`); until then the screen says "Not off-site" | `backup/backup.service.ts`, `backup-crypto.ts`, `local-backup-target.ts`, `backup-offsite.service.ts`, `offsite/`, `scripts/backup-offsite-check.ts`, migration `20261218130000_m12_backup_offsite` | The backup rule, crypto and archive tests, `m12-backup` (also with the real `pg_dump`), `m12-backup-cli` (real restore of `aceva_test`), the `offsite/` rule tests, `m12-offsite` (success, wrong checksum, refused, hung, retry, remote retention, honest status, one notice, no secrets) |
| R8 | 30 daily and 12 monthly copies kept | Built, DB tested | `backup/rules/backup-rules.ts` | `backup-rules.test.ts`, `m12-backup` (only files the program made are ever removed) |
| R9 | A restore test every month, recorded | Built, DB tested: an automatic monthly check (it reads the copy, it does **not** restore into a database) and a manual record by the Director or the CTO. The plan's "run by Developer A": there is no such role | `backup/restore-tester.service.ts`, `scripts/backup-restore.ts` | `m12-backup`, `m12-backup-cli` |
| R10 | The Backups screen: last backup, copies kept, last restore test with its result | Built, type-checked, **not clicked through** | `components/settings-backups.tsx` | `m12-backup` (the status route) |
| R11 | Notifications in the app (a bell with a count) and by email from an acevatech.com address | Built, DB tested (the notification core, with Module 12's additions) | `notifications/*` (`notification.service.ts`, `notification-delivery.service.ts`), migration `20261218120100_m12_notification_rules`, `components/layout/topbar-widgets.tsx` | `foundation-notifications`, `m14-notifications`, `m12-notifications`, `m12-mail-routing`, `m12-schema` |
| R12 | Notices for: task assigned, due soon, overdue, reviewed; extension asked or answered; leave asked or answered; approval waiting; payroll ready; payslip available; scorecard released; security alert | Built, DB tested. New sales reply, follow-up due and sales tool problem are made by Modules 15 and 16. "Approval waiting" for hire requests: **deferred** | `notifications/rules/notification-mappers.ts` (20 of the rows R01 to R26) and `notification-events.consumer.ts` (the other six); the tables are in `docs/EVENTS.md` | `notification-mappers.test.ts` (one case per row; no amounts or scores in any text), `m12-mail-routing` (one case per row; the six exactly once) |
| R13 | A daily summary email for managers instead of many single emails | Built, DB tested: a `daily_summary` notice at 08:30 on working days, instead of the single routine mails of Modules 1 to 12 | `daily-summary.service.ts`, `rules/daily-digest.ts`, `notification.service.ts` (which mails wait) | `daily-digest.test.ts`, `daily-summary.schedule.test.ts`, `m12-mail-routing`, `m12-notifications` |
| R14 | Each person can turn off non-essential emails; approvals and security alerts cannot be turned off | Built, DB tested (the server refuses with `essential_notification`, and the database refuses to store it) | `notification.service.ts`, the check on `notification_preferences`; `notification-prefs.service.ts` (the older mailers ask it) | `m12-notifications`, `m12-schema`, `m14-notifications` |
| R15 | Home dashboards by role | Built, DB tested (server); the screens built, type-checked and render-checked, **not clicked through**. Cards of Modules 13 to 15 say "Available when Module N is switched on" | `dashboard/*`, `features/home/*` | The dashboard rule tests, `m12-dashboard` (six roles; no amounts, internal ids or secrets in any answer) |
| R16 | Settings: each change logged; some need extra care | Built, DB tested: reason, version check, audit row with old and new values; the Director changes, the Owner views; "confirm again" for a starred section (the alert rules, since the security fixes of 1 December 2026; their change also tells the Owner and the CTO) | `settings-admin/*` | The settings rule tests, `m12-settings`, `m12-settings-routes` (every older `/settings/...` route still reaches its owner) |
| R17 | The settings list: company, working days, holidays, leave types, task sizes, score weights, approval limits, currencies, finance year, chart of accounts, tax slabs, password and session rules, alert rules, sales settings, sales tools, retention (and backups, spec 9.12) | Company, alert rules and retention saved here; password and session rules **read only**; thirteen linked to their module (sales and sales tools to the settings of Modules 15 and 16) | The section list in `packages/contracts/src/system-settings.ts` | `system-settings.test.ts`, `m12-settings` |
| R18 | Backups and keys: nobody gets them through the app (plan 16) | Built, DB tested: no download route; no key, key label or file name of a copy in any answer, and nothing about the second server (address, user, folder, login key) | `backup/backup.controller.ts` | `m12-backup`, `m12-offsite` |
| R19 | The CTO sees the integrity status and is alerted; the audit rows stay with the Owner and the Director | Built, DB tested | `GET /audit/integrity`, the mapper rows R23 and R24 | `m12-audit`, `m12-mail-routing` |

## Who can do what

| Person | Audit rows | Audit status | Audit export | Settings: see | Settings: change | Backups: see | Back up now, check, record a restore test | Bell and own preferences | Home |
|---|---|---|---|---|---|---|---|---|---|
| Owner (ACV-0001) | Yes | Yes | Yes (confirm again) | All sections | No (view only) | Yes | No | Yes | Owner layout |
| Director (ACV-0003) | Yes | Yes | Yes (confirm again) | All sections | **Yes** | Yes | Yes | Yes | Director layout |
| CTO (ACV-0004) | No | Yes | No | Not the finance, tax slab or sales target sections | No | Yes | Yes | Yes | CTO layout |
| Finance (ACV-0010) | No | No | No | No | No | No | No | Yes | Finance layout |
| Sales, Developer / SQA | No | No | No | No | No | No | No | Yes | Sales or Developer layout |

A refused audit, backup or notification request answers **403** (these are not finance screens). A settings section a person
may not see answers **404**, like a section that does not exist. Refusals on the audit and settings routes are written to
the audit log. Each person sees only their own notices.

## Decisions and questions

Every default taken where the plan was open, and who may change it, is one numbered list for Modules 10 to 12 in
`docs/M10-M12-DECISIONS.md` (Module 12 is part D there).

## Questions that are still open

The development defaults are used until these are answered (E numbers are those of `design/RECONCILIATION.md` section E).

**To the Owner and management.**

1. (E6) Confirm that only the Owner and the Director export the audit log, and that the CTO sees its status only.
2. (E7, E8) With the daily summary on by default, the Owner, the Director and the CTO no longer get single routine mails
   about tasks, task mentions, scorecards, leave and correction answers or their payslip; approvals, security alerts and
   the notices of billing, chat, meetings, announcements, sales and sales tools still come at once. Is that right, and are
   08:30 on working days and these three readers right? The Owner is now also emailed security alerts: is that right?
3. (E9) Confirm the list of "approval waiting" notices; hire requests wait for a later change. Confirm the Owner's
   information notice (no amount) for large and capital or loan entries.
4. (E10) Where the off-site copies go is **decided**: the owner's own KVM2 VPS over SSH (`docs/M10-M12-DECISIONS.md`,
   decision 63). Still open: **who holds the sealed copy of the backup key**, who sets up and watches the VPS, and whether
   the application will be hosted on that same VPS (then a second place is needed). Until the VPS is set up there is no
   off-site copy.
5. (E11) Who does the monthly manual restore test (default: the Director or the CTO), and on which day?
6. (E12) Should the password and session rules become editable? Default: no, read only.
7. (E13) Build the job that deletes old records? Default: no.
8. (E14) Should lowering an alert threshold need "confirm again"? **Settled by the security fixes: every change of the
   alert rules asks to confirm again, and the Owner and the CTO are told** (decision 75). Keep the sender
   `no-reply@acevatech.com`?
9. The alert rules, the approval rules (saved by Module 9) and the read-only password rules are starred. Should company
   details be starred too? It is a one-line change.
10. How long are finance records kept beyond the 12 monthly backup copies (the plan asks for at least 10 years)?
11. Company details are entered in two places: Billing settings (used on invoices) and Settings, Company details. Both are
    kept for now. Should they be joined?

**To the accountant.**

12. (E13) Confirm the record-keeping floors: sessions 1 year, actions 3 years, finance records 10 years (Companies Act
    2017, section 220). The statement questions are in `docs/M10-M12-DECISIONS.md`, "Accountant sign-off".

## Deferred

| Item | To | Ready now |
|---|---|---|
| Setting up the off-site server (KVM2 VPS) | The Owner, or whoever runs the server, following `docs/VPS-BACKUP-SETUP.md` | The off-site copy is built and its check command is ready; the screen says "Not off-site". Copy the folder elsewhere by hand meanwhile (`docs/RESTORE.md`, section 8) |
| Automatic restore into a scratch database (`BACKUP_RESTORE_TEST_DATABASE_URL`) | Later | The monthly check reads the whole copy; the manual restore test covers a real restore |
| Retention clean-up (deleting old tracking records) | Before November 2027 | The retention times are saved with the plan's minimums. **Nothing deletes anything**; the audit log is never deleted |
| Editing password and session rules | The Owner decides; a Module 2 change with its own security review | A read-only view of the numbers the login code uses |
| "Approval waiting" for hire requests | A Module 3 follow-up | Hire requests stay on their own screen |
| Joining the two places for company details | The Owner decides (question 11) | Invoices use the Billing settings; the live Company details section says so |
| A website form for Module 16's three alert thresholds | Later | They can be changed through `PUT /settings/modules/integrations` |
| Export files for the journal list, the lead list and the activity search | Later | The fully live website says no file can be made. The ledger CSV is on the server (`GET /ledger/export`) and on the Spreadsheet screen |
| Real-time push of notices | Later (the live connection of Module 14 carries messages only) | The bell asks once a minute |
| Deleting old notices and old events | Later | Small volumes |
| `.xlsx` and `.pdf` audit export | The Owner (decision D15: no library) | CSV opens in Excel |
| Office-only finance access, "remember me" for finance | Management (plan 16, optional) | Not built; nothing pretends to enforce it |
| Running the browser tests | The owner's check | `e2e/m12-system-live.spec.ts` (these screens) and `e2e/m12-live.spec.ts` (the notification core) are written; neither was run in the merge |

## Known limits and deployment notes

1. **Database roles (required before production).** The audit chain, the check rows, the notices and the backup records are
   protected by database triggers. The running API uses the same database user that creates the tables, so somebody with
   that user could switch the triggers off. Production needs two users: an owner for migrations and a limited runtime user.
   The plan's rule "the application can add log rows but cannot change or delete them" is only fully true with this.
2. **What the chain cannot prove.** A row changed or removed in the minute or so before it is linked is not noticed, and a
   false row somebody **adds** is linked like any other. Somebody with full database rights who rewrites the log **and**
   deletes the check rows is caught only by the copies outside the database: the backup manifests (read each night while
   backups are on) and the line in the Owner's daily summary mail (compared **by hand**; since the merge the same words are
   also stored in the database as the summary notice, so only the copy in the Owner's mailbox is outside it). So **rows newer than the last backup
   and the last check are not protected against that person**. Somebody who can delete files in the backup folder can
   remove those copies; manifests are not compared while backups are off.
3. **After a real restore** the check stays broken until the manifests newer than the restored copy are moved out of the
   folder (`docs/RESTORE.md`, section 5). There is no button that accepts a break. A restored database also shows the
   restored copy's own run as still running for up to 2 hours.
4. **The off-site server is not set up yet**, so today the copies are on the same server or site as the data. A server that
   has only a drive C: cannot be set up at all (drive C: is refused and there is no override). Off-site limits: the login key
   on the PC must be able to delete there (retention), so somebody who takes over the PC could delete the VPS copies too
   (`docs/VPS-BACKUP-SETUP.md`, section 13); if the application is hosted on the same VPS, that copy is not off-site (only
   `localhost` addresses are refused); the program was never run against a real OpenSSH server (the check command is the
   first real test); a half-sent `.partial-` file may stay after a broken connection.
5. **Restore.** The automatic check never restores into a database. The restore tests of the program restored into an
   emptied copy of the test database; **a restore into a newly created database has not been done yet** (do the first
   manual restore test early). The restore script trusts the copy's own manifest, so check the copy's date.
6. **Backups:** a failed nightly backup is not retried the same day; half-written files of a stopped server are not cleaned
   up automatically. The server also needs **the right to delete files in the backup folder**. Without it a new backup
   still works, but old copies are never removed and a second `.partial-` name stays beside each copy. On the development
   computer drive D: gives ordinary users no delete right (`docs/SETUP.md`, "Module 12 setup", section 3).
7. **Retention clean-up is not built**, and backups keep only 12 monthly copies: a 10-year archive is a deployment decision.
8. **Nobody can add an exchange rate from Settings.** The "Currencies and exchange rates" panel shows the rates, but adding
   one needs a key only the Finance person holds, and Finance cannot open Settings.
9. **Idle logout (fixed after the security review).** The top bar's `GET /attendance/today` (every minute with `m7` live)
   no longer counts as activity, so the server's 30 and 10 minute limits run out as designed. With the live finance cards
   on Home (`m11`, a person with `insights.view`), the browser uses the 10-minute finance limit there too. Under the
   current session rule, after work on a finance screen the 10-minute limit stays until another screen is used, so a
   background poll ends the session at 10 minutes too. With `m13` live but `m11` not, Home's billing card can make the
   server use the finance limit while the browser still counts 30 minutes.
10. **Two lists can differ.** The Home approvals count includes the five read-only kinds from the server, while the
    Approvals page takes them from their modules. The older task review and extension mails can go to a different person
    than the bell notice when a stand-in is involved (that person then gets the bell only). Finance approval notices go to
    the role holders, not to a stand-in.
11. **Mail and the list:** a send of the notification core that is cut off is marked unknown and never sent again, so a
    mail can be lost rather than doubled (the older task mailers can still send one twice). A change of email choices in
    the few seconds between the older mailer and the notice reader can give one routine notice no single mail and no
    summary line, or both. A scorecard drafted outside the monthly job gets no mail. The Notifications page lists and
    counts only the newest 100 notices; the bell shows the server's total.
12. **The CTO can still read the tax slab table** through Module 8's own route `GET /settings/tax-slabs`, although the
    Settings screen hides that section from him (this was so before Module 12).
13. **A chain job that keeps failing** only writes a warning each minute; it never shows as a failed job.
14. **An audit export** holds at most 20,000 rows: narrow the dates. A printed or saved file can be photographed; the
    watermark deters and the server record is the control. One "confirm again" lasts 5 minutes in that session.
15. **The website has no component tests.** The screens are checked by type check, lint, comparison scripts, a render
    check of Home (before the merge) and by hand.
16. **Both background switches must stay on.** With `BACKGROUND_WORKERS=off` the readers make no notice and the core sends no
    email; with `OUTBOX_DISPATCH_INTERVAL_MS=0` the older mailers, the snapshots and the Module 12 jobs (also the daily
    summary) do not run. Either way the routine mails held for a manager's summary do not arrive (`docs/SETUP.md`,
    "Module 12 setup", section 4).

## Data stored

- **New tables:** `audit_chain` and `audit_integrity_checks` (insert-only); `backup_runs` (a finished run is frozen;
  retention may only mark it removed), `backup_restore_tests` (insert-only) and `backup_offsite_copies` (insert-only:
  every off-site copy and removal attempt, without the address of the second server). `audit_log` itself is unchanged.
  Settings use the existing `system_settings` table; a section's version is the time its row was saved.
- **Notices** use the tables of the notification core: `notifications` (Module 12 adds the guards: only "read at" can
  change, never deleted or truncated, and an index of the unread ones), `notification_preferences` and
  `notification_deliveries` (one email row per notice).
- **Permissions:** two new, `audit.export` (Owner, Director) and `backup.manage` (Director, CTO).
- **Events:** produced `audit.integrity.checked`, `backup.completed`, `backup.restore_tested`. Modules 7 and 9 now also write
  `attendance.correction.requested`, `ledger.entry.submitted` and `finance.period.close_requested` for the notices.
  The notices are made by the outbox readers `m12-notifications` and `notifications`. Jobs: see `docs/EVENTS.md`.
- **Audit actions:** see `docs/API.md`, "M12", "Audit actions".
- **Files:** the backup folder (encrypted copies and plain manifests that hold no secret).

## Switching the screens to the live API

In `frontend/.env.local`:

```
NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1
NEXT_PUBLIC_LIVE_MODULES=m1,m2,m3,m4,m5,m6,m7,m8,m9,m10,m11,m12
```

then restart `npm run dev -w aceva-digital-system-web` (add `m13`, `m14`, `m15` and `m16` to show the later modules too;
their Home cards then show their own figures). `m12` switches all of Module 12; the part flags are `m12a` (audit),
`m12b` (backups), `m12c` (notifications), `m12d` (Home) and `m12e` (settings). What each needs, and the backup settings of
`backend/.env`, are in `docs/SETUP.md`, "Module 12 setup". Without the flag a screen shows demo data and its buttons only
pretend.

## How to check Module 12 by hand

**What the check relies on.** The demo data that `npm run db:seed -w backend` loads: the demo books of Module 10, **12 demo
notices** and **8 made-up backup runs with 1 made-up restore test** (`backend/prisma/seed-demo-system.ts`; its header
lists them; the dates there are for a first load on 24 November 2026). The test `backend/test/m12-handcheck.test.ts`
follows steps 1 to 18 through the real endpoints on this demo data, looked at as on 24 November 2026: it runs the
background jobs by hand, makes a real backup with `pg_dump` and runs the restore script of step 16. The words on the
screens were compared with the website's code; **nobody has clicked them yet**. It is easiest on a freshly built database;
if you did the Module 10 or 11 hand check first, counts and figures differ.

**This check changes the demo database for good.** Audit rows, journal entries, notices, backup runs and restore records can
never be deleted. The only way back is to rebuild the database (step 22).

Everyone signs in with their Emp-ID and the demo password you chose with `DEMO_PASSWORD`. The Owner, the Director, the CTO
and the Finance person also enter the 6-digit code of their authenticator app (set up with a QR code on the first sign-in).
Times on screen are Pakistan time. **"Confirm again"** is the dialog "Confirm it's you" that asks for your password and the
6-digit code; a right answer lasts 5 minutes in that browser session. A code works once: wait for the next one if needed.

**Get ready (once)**

- PostgreSQL, Redis and **Mailpit** running (inbox http://127.0.0.1:8025).
- In PowerShell, from the project folder: `npm run build:contracts`, `npm run db:migrate -w backend`, then
  `npm run db:seed -w backend`. On a fresh database it prints "Demo notices and backups: 12 bell notices added, 0 already
  there; 8 made-up backup runs and 1 restore test added." Then the demo logins if you have none:
  `$env:DEMO_PASSWORD = "choose-a-password"; npm run db:seed:passwords -w backend`.
- Leave `BACKGROUND_WORKERS` unset (on) and `OUTBOX_DISPATCH_INTERVAL_MS` above 0 (the default 5000): the notices and
  their emails come from the background work.
- For the backup steps (13 to 16), add the five `BACKUP_*` lines of `docs/SETUP.md`, "Module 12 setup", section 3, to
  `backend/.env`, with a **new, empty** folder `D:/aceva-backups`. Keep the key you make. On the development computer also
  give your Windows user the right to delete files in that folder (same section, "The right to delete").
- Start the API: `npm run build -w backend`, then `npm start -w backend`. Leave it running. **Start it after 01:45 Pakistan
  time**, so the audit integrity check of the day runs at once.
- Set the website flags (above), start it with `npm run dev -w aceva-digital-system-web` and open http://localhost:3000
  (type `localhost`, not `127.0.0.1`).
- Use windows that do not share sign-ins: **Window A** (your normal browser) stays signed in as **ACV-0003** (Bilal Ahmed,
  the Director); **Window B** (a private window) is for everybody else; **Window C** (a second browser) is used in step 6
  only. Wait about a minute after the API starts.

All steps work with the full flag list. The smallest list for each group is written at its heading.

**The audit log** (flags `m1`, `m2`, `m3`, `m12a` or `m12`)

1. Window A (Director): left menu, **Control, Audit log**. Expected: the page "Audit log" and at the top a green card **"Hash
   chain verified"**: "Every row's fingerprint matched the row before it. Checked (day) at (time) across (N) rows.", then
   "Last check (less than an hour, or n hours) ago. No row is waiting to be linked into the chain." (or "(n) rows are
   waiting to be linked into the chain (new rows are linked within a minute)."),
   "Newest fingerprint checked: (12 characters) (row N)." and "Nobody can edit or delete this log. The app can only add
   rows." (N is the number of rows the check read; it depends on your database.) If the card says **"Never checked"**, the
   API was started before 01:45 Pakistan time: look again after 01:45. Below is the table: When, Who, What, Record, Old → new, Fingerprint. Rows show a
   short fingerprint (hover it: the row number, this fingerprint and the previous one). A row written in the last minute
   says **"Not chained yet"**. At the bottom: "Showing (x) of (y) matching rows" and, when there are more, **Load more**.
2. **Search.** (a) Choose **Sana Malik** in the person box (it says "Anyone"), module **Ledger**, action **Created**:
   only her "Created" rows of the ledger remain (entries, invoices, bills, payments), among them the 37
   `finance.entry.created` rows of the demo entries. Press **Clear**. (b) Type `finance.entry.owner_notified` in the search
   box: only the rows that record "the Owner is told" remain; on fresh demo books there are 17. The box searches the action
   name, the record number, the reason and the Emp-ID, not the sentence of the row. (c) Press Clear, set **From**
   2026-07-01 and **To** 2026-07-31: only rows dated in July (the demo rows carry the dates of their entries). Clear.
3. **Export** (confirm again and watermark). With no filters press **Export**. Expected: the dialog "Export audit log" with the
   row count, the single choice **CSV** and the note "Every filter above applies. CSV only, at most 20,000 rows. The server
   writes the watermark and logs the export." Press **Confirm and export** and confirm again. Expected: a message "audit log
   exported" with **HIGHLY CONFIDENTIAL, exported by ACV-0003 on (day month year hh:mm) (Pakistan time)** and "Saved as
   audit-all-all-HIGHLY-CONFIDENTIAL.csv. The export is logged." Open the file in Notepad: **line 1 is that watermark** (in
   quotes); line 2 is `seq,at,emp_id,module,action,raw_action,outcome,record_type,record_id,summary,reason,changes,hash,prev_hash`;
   then one line per audit row, newest first. No password, code, ID card or bank account number appears. Reload the screen: the
   newest row is an **Exported** row, `audit.exported`, by ACV-0003. (An export of at least "Large export" rows, 500 until
   step 5 changes it, also raises a "Large export of employee data" security alert. Fresh demo books give fewer rows.)
4. **Finance cannot export it, or even open it.** Window B: sign in as **ACV-0010** (Sana Malik, Finance). The menu has no
   "Audit log". Type http://localhost:3000/audit : a **"not found"** page. Open http://localhost:4000/api/v1/audit and then
   http://localhost:4000/api/v1/audit/export : both show
   `{"statusCode":403,"code":"forbidden","message":"You do not have access to this"}` (403, because the audit log is not a
   finance screen). Window A: reload the Audit log and choose action **Blocked**: the refused attempts of ACV-0010 are there.
   Clear the filter.

**Settings** (flags `m1`, `m2`, `m12e` or `m12`)

5. **A change with a reason.** Window A (Director): left menu **Settings**, then **Alert rules** (under "Security and
   records"). On a database where it was never saved, the foot says "These are the starting values: nothing has been saved
   yet." Change **Large export** from 500 to **600**, press **Save changes**. In the dialog "Save alert rules" type the reason
   "Hand check: raise the export limit" (at least 5 characters) and press **Save change**. The dialog "Confirm it's you"
   opens (unless you confirmed in the last 5 minutes): type the password and the code. The CTO and the Owner get the notice
   "The security alert rules were changed" (bell, and mail in Mailpit) with your name, "Large export rows: 500 to 600" and
   without your reason. Expected: "Alert rules saved",
   "Logged in the audit trail."; the foot says when it was last changed and by whom; under **Recent changes** your entry
   shows "Large export rows" with the old and new value (500 and 600) and the reason. On the Audit log the new row is in
   module **Settings**, action **Edited**, `settings.alert_rules.changed`, with the same values and reason.
6. **Someone else saved first.** Window C: sign in as **ACV-0003** too (wait for a new code). Signing in from a second
   browser (a different browser or system) raises a "Sign-in from a new device" alert about the Director; that is
   expected. Its notice goes to the CTO's and the Owner's bell, not to the Director's. In Mailpit the Owner gets
   "[Aceva] Security alert: Sign-in from a new device"; the older alert mail "Security alert: ... (ACV-0003)" goes to the
   Director and the CTO (the CTO gets no second mail for the notice). In **both** A and C open
   Settings, Alert rules. First in **A** change Large export to **700** and save with a reason. Then in **C**, without
   reloading and without opening another section, change **Many salary records opened** from 5 to **6**, press Save changes,
   give a reason and press Save change (each window asks "Confirm it's you" for itself; wait for a new code in the second
   one). Expected in C: the message **"Someone else changed this setting"**, "The latest
   values are loaded now. Check them, then make your change again."; C now shows Large export 700 and the salary number 5
   (nothing from C was saved). In A put Large export back to **500** with the reason "Hand check: restored". Sign out in C.
7. **Record-keeping minimums.** Window A: Settings, **Data retention**. Expected: the note "No automatic deletion yet: ...".
   Type **5** in "Finance records and anything linked to them". Expected: "The plan's minimum is 10 years." and Save changes
   is off. Press **Reset**. (The server refuses it too: `below_policy_floor`, test `m12-settings`.)
8. **The Owner views only.** Window B: sign out, sign in as **ACV-0001** (Hamza Qureshi, the Owner). Settings, **Company
   details**: the note **"View only. The Director changes settings."**, a **Read-only** badge and no Save button; the same on
   Alert rules. The Owner sees every section, the finance ones too. (For the Director as well, **Password and session
   rules** is read only: "Read only: these rules are fixed in the system and cannot be changed here.") Then sign in as the
   **CTO (ACV-0004)**: Settings has no Approval rules, Currencies, Finance year, Chart of accounts, Tax slabs or Sales
   targets; http://localhost:4000/api/v1/settings/approval-limits shows
   `{"statusCode":404,"code":"not_found","message":"Not found"}`.

**The bell and the preferences** (flags `m1`, `m2`, `m9`, `m12c` or `m12`)

9. Window A (Director): the **bell** in the top bar shows a number. Open it. Among the notices is **"Journal entry JE-...
   needs your approval"**, "Prepared by Sana Malik." (the demo licence entry that waits), and demo notices whose text ends
   "Sample notice (demo data)". On a fresh database the bell shows **2** after steps 1 to 8: both are demo notices (the
   licence entry and a sample security alert), and those steps send the Director nothing new. (A sign-in by **another**
   person between 20:00 and 07:00 Pakistan time raises an "outside working hours" alert, which adds a notice.) The Owner
   has no demo notices; after step 6 the Owner's bell holds "Security alert: Sign-in from a new device" and three notices
   "The security alert rules were changed". Each person sees only their own.
10. **Make a notice by doing something.** Window B: sign in as **ACV-0010** (Finance). **Finance, Ledger, New entry**: date
    today, description "Hand check: bell", line 1 **5200 Office expenses** Debit **10,000**, line 2 **1100 Bank** (the PKR
    account) Credit **10,000**, press **Submit for approval**. Window A: within about a minute (the notice reader runs
    every 10 seconds, the email sender every 15, and the bell asks once a minute; reloading asks at once) the number goes
    up by one and the bell shows **"Journal entry JE-... needs your approval"**, "Prepared by Sana Malik.", with **no
    amount**. Click it: Approvals opens and the notice is read. In Mailpit there is a plain-text email to
    `bilal@acevatech.com` with the subject **"[Aceva] Journal entry JE-... needs your approval"** and no amount. Finance's
    own bell gets nothing about it.
11. **Optional: the Owner's information notice.** As Finance submit a second entry the same way for **600,000**. The Director
    gets the same kind of notice. Window B: sign in as the **Owner**: the bell shows **"For your information: entry JE-...
    is waiting for the Director"**, "A large entry. View only: the Director approves it.", with no amount; the Owner also
    gets it by email, without an amount. (The Owner is told
    because 600,000 is above Module 9's "report to the Owner" limit, PKR 500,000; the 10,000 entry is not reported.)
    Afterwards **reject** the hand-check entries of steps 10 and 11 (Window A, open each in the Ledger, Reject, give a
    reason). A rejected entry moves no figure.
12. **Preferences with locked switches.** Window A: open **Notifications** (foot of the left menu). Press **Mark all read**:
    "All marked as read"; the number on the bell clears and stays clear after a reload. In the card **Email preferences**
    ("... Approvals and security alerts can't be turned off.") the switches **Approval waiting, Extension asked, Leave
    asked, Payroll ready** and **Security alert** are on, greyed, with a **lock** (hover it: "Approvals and security alerts
    are always emailed (plan §17)."). Switch **Task assigned to me** off and press **Save**: "Email preferences saved";
    after a reload it is still off. **Daily summary email** is on for the Director by default (shown to managers only; it
    goes at 08:30 on working days). Switch Task assigned to me on again and Save. (The server refuses a locked switch set
    to off: `essential_notification`, test `m12-notifications`.)

**Backups** (flags `m1`, `m2`, `m12b` or `m12`; needs the `BACKUP_*` lines in `backend/.env` and the API restarted after
adding them)

13. **The status and a backup now.** Window A (Director): Settings, **Backups**. Expected: the warning **"Not off-site: the
    copies are stored on this server"**, and under "Nightly backups" the text "Stored in: D:/aceva-backups." with the next
    run at 02:00. (If it says **"Backups are not set up on this server"**, check the `.env` lines: the folder must not be on
    drive C:, and the key must be 32 bytes of base64.) On a fresh database the list shows the **made-up** demo runs, "Daily
    copies" **8 / 30**, "Monthly copies" **1 / 12** and one restore test whose note says it is demo data; "Last backup" may
    say "too old: no backup in time", which is right because no real backup has run. Press **Back up now**. Expected:
    "Backup started" (a very quick backup can go straight to the next message), then **"Backup finished"**, "An encrypted
    copy is stored."; a new first line with a tick, the size, **Started by hand** and the badge **Monthly** (the first real
    copy of the month); the counts go to 9 / 30 and 2 / 12. In `D:\aceva-backups` the folders `db`, `files` and `manifest`
    hold one copy each. (If your user may not delete files there, each also shows a second name ending `.partial-...`: it
    is the same file, not a half copy; see `docs/SETUP.md`, section 3.) The manifest is readable (sizes, checksums, a key
    fingerprint, and under `audit` a row number and hash) and holds **no key**; the other two are encrypted.
14. **Restore tests.** Press **Check the newest copy now**: "Check started"; within about a minute a line appears under
    "Restore tests": **Passed**, **Automatic check**, **System**, with "Decrypted · checksum matches · (n) entries in the
    database list · files match · not restored into a database". Then press **Record a restore test**: result **Passed**,
    how long **30**, what you checked "Hand check on the demo database: no real restore was done", press **Record**:
    "Restore test recorded", and a line **Recorded by a person** with your Emp-ID, for the new real copy. (A record can
    never be deleted. On the real system record only a restore you really did.)
15. **Who may not.** Window B: sign in as the **Owner**, Settings, Backups: "View only. The Director and the CTO run backups
    and record restore tests." and no buttons. Sign in as **Finance**: the menu has no Settings, and
    http://localhost:4000/api/v1/backups/status answers 403 `forbidden`.
16. **Dry run of the restore script** (it reads only; nothing is written or restored). In a new PowerShell window, in the
    `backend` folder (never type the key into a command: PowerShell would save it in its history file; the first line
    switches that off and the second one asks for the key and hides it):

    ```powershell
    Set-PSReadLineOption -HistorySaveStyle SaveNothing
    $secure = Read-Host 'Backup key (BACKUP_ENCRYPTION_KEY in backend/.env)' -AsSecureString
    $env:BACKUP_ENCRYPTION_KEY = [System.Net.NetworkCredential]::new('', $secure).Password.Trim()
    $env:BACKUP_PG_RESTORE_PATH = 'D:\PostgreSQL\17\bin'
    npx tsx scripts/backup-restore.ts list --dir D:\aceva-backups
    npx tsx scripts/backup-restore.ts verify --dir D:\aceva-backups
    $LASTEXITCODE
    ```

    Expected: `list` shows "Copies in the folder (newest first): 1" and one line for your copy (the made-up demo runs have no
    files, so they are not listed). `verify` shows "Step 1: checking the copy", then lines starting **OK** (the manifest, the
    database checksum, every chunk decrypts, the table list with the core tables, the files checksum, every uploaded file),
    then **"The copy is good: it can be restored with this key."** and `0`. Optional: ask for another, freshly made
    key the same way (the `Read-Host` and `$env:BACKUP_ENCRYPTION_KEY` lines again, never the key in a command) and run
    `verify` again: "This copy was made with another key ..." and `1`. Close this window afterwards (`exit`), because it
    holds the key. A real restore into a scratch database is the monthly manual test
    (`docs/RESTORE.md`, section 4); it is not part of this check. Do not use `--i-know`.

**Home for each role** (flags: the full list; `m11` gives the finance cards)

17. Sign in as each person (use Window B; the Director may use Window A) and open **Home**. No card shows a salary or a
    payroll amount: **Payroll** shows the run, month, number of people, stage and next step only (or "No payroll runs yet.").
    With the flag list above, the cards of Modules 13 to 15 say "Available when Module N is switched on", as in the table;
    if `m13`, `m14` or `m15` is also in the website's list, those cards show the module's own figures instead.

    | Sign in as | Cards to expect |
    |---|---|
    | **Owner** ACV-0001 | The five finance cards (Cash in bank, Revenue this month, Expenses this month, Profit this month, Unpaid invoices); "People in my company" and the other team numbers; **Waiting for the Director** with "View only. You see every approval; the Director makes the decision." (the waiting licence entry is the journal entry in the list); Revenue vs expenses; Payroll; Sales pipeline ("Available when Module 15 is switched on"); Security alerts, with **"Audit log check passed"**; Who's online; Billing (Module 13); Backups. **No check-in card and no approve button** |
    | **Director** ACV-0003 | Check-in; "People in my reporting line"; the five finance cards; **Waiting for you**; Payroll; Revenue vs expenses; Sales pipeline (Module 15); Billing (Module 13); My team today; Sales day (Module 15) |
    | **CTO** ACV-0004 | Check-in; "People in my team"; My team today; Team workload; Work waiting for my review; Waiting for you; Security alerts; Overdue in my team; Who's online; Backups. **No finance cards, no revenue graph, no payroll** |
    | **Finance** ACV-0010 | Check-in; the five finance cards; My tasks; Payroll; Billing (Module 13); Revenue vs expenses; My leave; Announcements (Module 14) |
    | **Developer** ACV-0006 (Fahad Khan) | Check-in; My tasks; My leave; My performance; Announcements (Module 14); Upcoming meetings (Module 14). **No team, finance, approval, backup or security card** |

    The finance cards come from Module 11 and equal the cards on **Finance, Insights** (on fresh demo books looked at on 24
    November 2026: cash PKR 3,520,000.00; see `docs/M11-ACCEPTANCE.md`, step 8; entries you approved since move them).
18. **One access rule: the CTO cannot open the audit log.** Window B, signed in as **ACV-0004**: the menu has no "Audit
    log"; http://localhost:3000/audit shows **"not found"**; http://localhost:4000/api/v1/audit shows
    `{"statusCode":403,"code":"forbidden","message":"You do not have access to this"}`. But
    http://localhost:4000/api/v1/audit/integrity shows the **status** (for example `"status":"ok"`, the number of rows,
    the newest fingerprint, how many hours old the last check is and how many rows wait to be linked): the CTO may know
    whether the log is intact, never what is in it.

**What is not checked by hand**

19. **Tamper detection is covered by automated tests. Do not change the audit tables by hand.** The test
    `backend/test/m12-audit-chain.test.ts`, group "tampering is found, with the right reason and the right row", changes,
    removes, adds and reorders rows inside a transaction that is rolled back, and checks that each is found at the right row
    with the right reason, that one audit row and one `audit.integrity.checked` event follow, and that the real chain is
    still clean afterwards. `backend/test/m12-integration.test.ts` proves that a log rewritten together with the check rows
    is still caught by the copies in the backups. `backend/test/m12-audit-break.test.ts` changes row 57 and later row 900
    for real and checks that the check goes on past the first break: the later change is reported and alerted again, and an
    unchanged break is alerted once. The alert that follows is tested in `m12-mail-routing`.
20. **Not reachable by hand today:** the monthly restore check at its own time; the daily summary unless you wait for
    08:30 on a working day (it shows in the bell and arrives in Mailpit, with both background switches on).
21. Run the Module 12 tests (only when no other test run is going, against the approved disposable test database:
    `docs/SETUP.md`, "Test database guard"): `npm run build:contracts`, then `npm test -w backend -- m12-`. They include
    `m12-handcheck`, which follows this sheet.
22. **Start over:** stop the API, `npm run db:reset -w backend`, `npm run db:seed -w backend`, the demo logins again, and
    point `BACKUP_LOCAL_DIR` at a **new empty folder** (the old manifests would make the new audit log look broken).

**The off-site copy** (only after the VPS is set up with `docs/VPS-BACKUP-SETUP.md`; until then step 13 shows the "Not
off-site" warning and that is the whole check)

23. **The check command.** In `backend`: `npx tsx scripts/backup-offsite-check.ts`. Expected: six lines starting **OK**,
    "The off-site copy is ready.", exit code 0; on the VPS the backup folder holds nothing new.
24. **A real copy.** Restart the API. Window A (Director): Settings, Backups, **Back up now**. Expected, within a few minutes
    (the card refreshes by itself): **"Off-site: copied and verified (date and time)"**. On the VPS, `sudo ls
    /srv/aceva-backups/db /srv/aceva-backups/files /srv/aceva-backups/manifest` shows the same three file names as the
    newest copy in the backup folder on the PC, and no `.partial-` file.
25. **A failure is told once.** Stop SSH on the VPS (or set a wrong `BACKUP_OFFSITE_SSH_PORT` and restart the API), press
    **Back up now**. Expected: the backup itself succeeds; the card says **"Off-site copy failed: Could not connect to the
    second server (...)"**; the Director and the CTO get one bell notice and one email "The off-site backup copy failed"
    (not another each hour). Put the setting back and restart: within the next hour the card says "copied and verified".
26. **Restore from the off-site copy** once: download one copy as `docs/VPS-BACKUP-SETUP.md`, section 11 shows, then
    `docs/RESTORE.md`, sections 3 and 4, with `--dir` set to the downloaded folder.

## Verification run for this build

**Before the merge.** The figures in this section were measured on the separate branch, before Module 12 was merged into
the current application. They are kept as a record; they are not figures of the merged code. In the merge, the Module 12
tests were adapted to the notification core (a case was removed only where its feature was removed, "What the merge
changed"), and `m12-handcheck`, which follows this sheet, passes 29 of 29 on the merged code (1 December 2026).

**Off-site copy** (added later on 26 November 2026, after the final gate below): backend, scripts and frontend type checks 0
errors; lint of the changed files clean; contracts 574 of 574; the whole pure backend suite 3,810 pass, 1 skipped, 1 known
Windows `EPERM` failure; through the one-at-a-time gate `m12-backup`, `m12-backup-cli`, `m12-offsite` (31), `m12-schema`,
`m12-migration`, `m12-notifications` and `demo-system-seed` 296 of 296; the other Module 12 files that touch it
(`m12-audit*`, `m12-settings*`, `m12-mail-routing`, `m12-dashboard`, `m12-integration`, `m12-handcheck`) and
`database.test.ts` all pass. The off-site tests use stand-in `ssh` and `scp` programs; the real Windows OpenSSH 9.5 client was
only asked to read the program's options (no connection). **No real server was contacted.**

**Final gate of Modules 10 to 12** (26 November 2026, after the security review fixes; nothing was committed):

- **Type checks** of the backend, the restore script, the frontend and the contracts (sources and tests): 0 errors. **Lint**
  of the whole backend: 0 errors, 0 warnings; of the whole frontend: 0 errors and the 9 old warnings.
- **Tests without a database:** contracts 9 files, 571 of 571; the pure backend suite 136 files, 3,739 tests: 3,737 pass,
  1 skipped (a real file delete this drive does not allow) and 1 failure (the known Windows `EPERM` unlink of
  `local-file-storage`).
- **Full database suite** through the one-at-a-time gate: 212 files, 6,094 tests: 6,091 pass, 1 skipped and 2 failures,
  both the Windows `EPERM` unlink of this drive (`local-file-storage` and the M3 profile photo replace). Module 12 files in
  this run, all passing: `m12-schema` 96, `m12-migration` 14, `m12-audit-chain` 68, `m12-audit-break` 6, `m12-audit` 39,
  `m12-settings` 45, `m12-settings-routes` 12, `m12-backup` 79, `m12-backup-cli` 16, `m12-notifications` 37,
  `m12-mail-routing` 42, `m12-dashboard` 50, `m12-integration` 18. `m10-handcheck` 33 and `m11-handcheck` 45 passed.
- **Check by hand:** `m12-handcheck`, written after the full run, 29 of 29. A last run of it with `m10-handcheck`,
  `m11-handcheck`, `demo-seed` and `demo-system-seed`: 5 files, 152 of 152.
- **Not run:** any browser test or click-through, the production build and a real off-site copy.

Earlier results reported by the build tasks (25 November 2026; each figure is the one in that task's own work log, logs 50
to 61 of the Modules 10 to 12 build):

- **Integrated run (log 59, after the five parts were joined):** type checks of the backend, the restore script, the
  frontend and the contracts 0 errors; lint of the whole backend clean, frontend 0 errors and 9 old warnings; contracts
  tests 9 files, 567 of 567; the pure backend suite 3,697 pass, 1 skipped (a real file delete that this drive does not
  allow) and 1 failure (the known Windows `EPERM` unlink of `local-file-storage`). Database tests through the one-at-a-time
  gate (`m12-`, Modules 4 to 7, `m9-close`, `m10-access`, `shared-exports`): **30 files, 960 of 960**.
- **Database test files of Module 12, counts as each build log reports them** (some were edited by the integration task):
  `m12-schema` 96, `m12-migration` 14 (on a populated database), `m12-audit-chain` 68, `m12-audit` 39, `m12-settings` 44,
  `m12-settings-routes` 12, `m12-backup` 79 and `m12-backup-cli` 16 (both ran the real `pg_dump` and `pg_restore` 17.12),
  `m12-notifications` 37, `m12-mail-routing` 42, `m12-dashboard` 48, `m12-integration` 18.
- **Rule tests without a database, as reported before the integration task:** audit 473, settings 175, dashboard 111,
  notifications and mail 182, backup 254 pass and 1 skipped.
- **Mutation checks** (the code made wrong on purpose, tests must fail, then restored), each caught: the chain's link to
  the previous row, the comparison with earlier copies, the handling of unusual stored values; the settings version check,
  the Owner and CTO refusal, the retention floors; the backup key check, the checksum check, the removal of foreign files;
  notice de-duplication, the 48-hour limit, the payroll approver, the locked switches, own notices only; the backup card
  gate, a payroll card for a developer, the strict card shapes; and some of the database rules (five of the planned changes
  were run).
- **Frontend (logs 60, 61):** type check 0 errors, lint clean on the changed files; 17 of 17 comparison checks of the
  screens' rules against the server's; Home rendered on the server for six roles in seven states. The frontend has no test
  runner.
