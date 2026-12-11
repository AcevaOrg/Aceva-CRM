# Modules 10, 11 and 12: decisions taken by default

Where the plan or the spec was open, the build chose a **development default**. This is the one numbered list of them for
Modules 10 (statements), 11 (spreadsheet and graphs) and 12 (audit log, backups, notifications, settings, home). Nothing
here is final until the person in "Who may change it" has agreed. "Owner" also stands for management. A default changed
later is a code or deployment change, and some need a new migration.

References in brackets point to the design papers of the build: A and E are sections A and E of the coordinator's
reconciliation, `M10-D`, `M11-D` and `M12-D` are the module designs. Paths are from the project folder.

## A. Shared by Modules 10 to 12

| # | Decision | Default chosen | Who may change it | Where it lives |
|---|---|---|---|---|
| 1 | How files leave the system (A.4, E2) | Every finance, statement, spreadsheet and audit file is built by the **server** through one recorder: level check, confirm again, watermark, audit row, row count for the large-export alert. Print is hidden from people without export rights. The browser may not "record" such a file itself (`POST /activity/export` refuses it). A screenshot or Ctrl+P cannot be prevented | Owner, CTO | `backend/src/exports/`, `backend/src/activity/rules/export-record.ts` |
| 2 | Excel files (E1, M10-D13, M11-D2) | **No `.xlsx` and no PDF library.** CSV (opens in Excel) and, for statements, a printable page saved as PDF. Imports are CSV only. A real Excel library or a hand-written writer needs the Owner's approval | Owner, Accountant | The export and import code of each module |
| 3 | Who may export | Only levels 1 to 3, in every module (the check is inside the shared recorder). Statements, spreadsheet and audit log: Owner and Director only | Owner | `backend/src/exports/export-rules.ts`, `backend/prisma/permission-catalogue.ts` |
| 4 | Watermark and class (A.5, E3) | `Confidential, exported by ACV-0003 on 12 Jan 2027 14:05 (Pakistan time)`. Statements and the audit log: **HIGHLY CONFIDENTIAL**; spreadsheet and ledger: **CONFIDENTIAL**. The payroll bank sheet keeps its old wording | Owner | `backend/src/common/export/watermark.ts` |
| 5 | Finance and highly confidential figures (E5, M10-D10, M11-D12) | Finance **sees** the balance sheet, equity, profit and the cash graphs, although plan 16 calls them highly confidential: view only, no export, no print, no "mark final" | Owner | The Finance duty in `permission-catalogue.ts` |
| 6 | "Not found" or "forbidden" (A.8) | Finance screens answer 404 to people without access. The audit log, backups and notifications answer 403 (the website shows "not found"). A settings section a person may not see answers 404; the Owner and the CTO get 403 "View only" when they try to change one | CTO | The controllers; `backend/src/settings-admin/` |
| 7 | Polling and the idle logout (A.9) | The bell, the notification list, Home, the backup status and today's check-in (`GET /attendance/today`, asked every minute by the top bar) never keep a session alive. In the browser, Home counts as a finance screen (10 minutes) while it shows the live finance cards | CTO | The controllers (`@CountsAsActivityWhen`), `frontend/src/hooks/use-session-timers.ts` |
| 8 | Events (A.13, E9) | One list, version 1, no amounts and no internal ids (a new correction request is named by the person and the day; the older Module 7 "correction decided" event keeps the correction's own id). The attendance-correction notice is in; the hire-request notice is **deferred** to a Module 3 follow-up | CTO | `packages/contracts/src/events.ts`, `docs/EVENTS.md` |
| 9 | Settings and timers (A.15) | Background jobs run only while `OUTBOX_DISPATCH_INTERVAL_MS` is above 0; no extra switch. Backups have their own `BACKUP_*` settings and their own key, which must differ from the data key **Changed by the merge: see decision 69.** | CTO | `backend/src/config/env.ts`, `backend/.env.example`, `docs/SETUP.md` |
| 10 | Changes to finished Modules 1 to 9 (A.18, E16) | Only additions: the account's statement role, the correction link on journal entries, three new events, module exports, the "as at" fix of invoice aging, the new watermark, and a preference check in the task and scorecard mailers. No new column on settings (the row's save time is its version) | CTO | The files named in the build logs; the migrations `20261218090000` to `20261218120200` |
| 11 | Live switches (A.19) | `m10`, `m11`, `m12`, and the part flags `m12a` to `m12e` | CTO | `frontend/.env.example`, `docs/SETUP.md` |
| 12 | Demo data (E15, A.20) | A fixed history from July to October 2026 plus entries of the current month, **nothing closed**, loaded by `npm run db:seed` only; never in production or in the test database. Four salary entries are marked as payroll entries so that the months can be closed through the screens. Module 12 adds 12 demo notices and made-up backup history that is marked as not real | Owner | `backend/prisma/seed-demo-finance.ts`, `seed-demo-system.ts` |
| 13 | Database users (plan 16) | Development uses one database user for migrations and the app. **Production must use two** (an owner for migrations, a limited user for the app), or the insert-only protections can be switched off by the app's own user. Deployment task | CTO | Deployment (Cycle 5) |
| 14 | Office-only finance access, "remember me" for finance (E27) | Not built | Owner | None |

## B. Module 10: statements and reports

| # | Decision | Default chosen | Who may change it | Where it lives |
|---|---|---|---|---|
| 15 | What an account is (A.2, M10-D1, E22) | One **statement role** per account (24 values, checked by the database against the group); statement sections are worked out from it. The development chart is filled in. A wrong role is not caught by the built-in checks, so every role must be signed off | Accountant | Migration `20261218100000_m10_statements`, `backend/src/statements/rules/statement-roles.ts`, the Accounts screen |
| 16 | Other comprehensive income (A.3, M10-D2, E23) | Only equity accounts flagged OCI (database check). None in the development chart, so comprehensive income equals net profit. USD gains and losses stay in profit or loss | Accountant | The same migration; the account master data |
| 17 | Layout and framework (E24, M10-D7) | The spec's layout; **no current and non-current split, no notes** | Accountant | `backend/src/statements/rules/` |
| 18 | Year end (M10-D3, E25) | No closing entry: earlier years' profit is computed into retained earnings; the current year's profit has its own line | Accountant | `rules/balance-sheet.ts` |
| 19 | Finance year (E25) | July to June (`financeYearStartMonth` 7); a snapshot keeps the setting it was taken with | Accountant | Finance settings (Module 9) |
| 20 | Cash flow (M10-D7) | Indirect method. Depreciation is posted expense against accumulated depreciation; opening balances are an ordinary entry dated before the first period | Accountant | `rules/cash-flow.ts` |
| 21 | USD view (M10-D6, E25) | PKR by default; USD optional at one closing rate (latest on or before the end date); totals from the exact PKR total; checks decided in PKR | Accountant | `rules/statement-usd.ts` |
| 22 | Compare (M10-D12) | Whole months against the same number of whole months, otherwise the same number of days | Accountant | `rules/statement-compare.ts` |
| 23 | Unpaid invoices by age (E17, M10-D8, M11-D7) | Module 9's rule everywhere: four groups by days since the **issue** date. "Overdue" on the card counts from the due date. Changing it changes Modules 9, 10 and 11 together | Owner, Accountant | `backend/src/finance/ledger-query.service.ts` |
| 24 | Marking a statement final (A.6, M10-D4, E4) | The **Director only**, when every month of the range is closed and **all six** checks pass; no confirm again. A single whole closed month is already a snapshot | Owner | `statement-final.service.ts` |
| 25 | When a final stops counting | It stands only while every month of its range is closed and no later reopen or new close happened | Owner | `rules/statement-status.ts` |
| 26 | "The books changed after this was saved" | Compares **amounts and check results only**, so renaming an account never raises it | Owner | `rules/statement-hash.ts` |
| 27 | Month-close snapshot (M10-D5) | Taken a few seconds after the close; failing checks do not stop the close, they are stored and shown red; a repair job fills a missing snapshot per month and close version | Owner, CTO | `statement-snapshot.*` |
| 28 | Stricter month close (A.18, M10-D15) | **Declined for now:** the statement checks are not on the close checklist and closing need not be in month order, so reopening an earlier month can leave a later snapshot out of date | Owner | None |
| 29 | Who changes a statement role (M10-D14, E19) | Finance, with a reason, logged; refused once the account has posted lines in a closed month. The alternative is Director only | Owner, Accountant | `backend/src/finance/master-data.service.ts`, a database trigger |
| 30 | Printing | The Print button makes the same server export (printable page); only the Owner and the Director see Print or Export | Owner, CTO | `frontend/src/features/statements` |

## C. Module 11: spreadsheet and graphs

| # | Decision | Default chosen | Who may change it | Where it lives |
|---|---|---|---|---|
| 31 | One source of figures (A.11, M11-D6) | One shared figure service and one account classification for statements and graphs | CTO | `backend/src/statements/statement-data.service.ts`, `finance/figures/account-classes.ts` |
| 32 | What counts as cash and profit (M11-D6, E26) | Revenue is income except exchange gain or loss (other income); OCI never in profit. The graphs count cash by the **bank flag**; the statements also count the role "Cash and bank", so a petty cash account without the flag would differ | Accountant | The same files |
| 33 | Size of the spreadsheet, saved views, reads (E21, M11-D1, D11, D13) | At most 20,000 lines in one window (the screen always sends dates); views private unless their owner shares them; five built-in views; the Owner may keep personal views; reading writes no audit row | CTO | `backend/src/analysis/` |
| 34 | Correcting a posted row (E20, M11-D3 to D5) | Two drafts in one step, a reversal and a corrected copy dated today; only for entries made by hand; one live correction per entry; the copy **cannot be posted before the reversal**; an amount edit on three or more lines goes to the entry page; the Director approves both, one by one | CTO, Accountant | `sheet-edit.service.ts`, `journal.service.ts`, migration `20261218110000_m11_spreadsheet` |
| 35 | Reversing a reversal after a correction | Refused (`already_corrected`) when the corrected copy still stands, because the books would count the event twice. A new entry is made instead | CTO, Accountant | `journal.service.ts` |
| 36 | USD on the graphs (M11-D8) | One rate per answer, each figure converted on its own; drill lists stay in PKR | CTO | `insights.service.ts` |
| 37 | Import (M11-D9) | Checked again when saved; good entries become drafts (optionally submitted); PKR only; accounts and projects by code; duplicates found by content; **one import at a time** for the whole company; entry numbers follow the order of saving | CTO | `sheet-import.service.ts` |
| 38 | Spreadsheet export (M11-D10) | Owner and Director only; applies the toolbar filters, not filters typed inside the grid; PKR (the optional USD columns are never asked for by the website) | Owner | `sheet-rows.service.ts` |
| 39 | Payroll lines (a safety rule) | Lines of payroll, payroll payment and advance entries (and their reversals) are hidden from a person without payroll rights, in the grid and in graph drill lists, although the graph totals include them. Nobody is affected today | CTO | `analysis/rules/sheet-rows-rules.ts` |
| 40 | Two screen choices | The "Unpaid invoices" card opens the billing page; the old "Month" box became a "Period" box | Owner | `frontend/src/features/analysis` |

## D. Module 12: audit log, backups, notifications, settings and home

| # | Decision | Default chosen | Who may change it | Where it lives |
|---|---|---|---|---|
| 41 | The chain of fingerprints (A.1, M12-D1, D2, D4) | One chain over **all** audit rows (not only finance), in its own tables, linked by a service every 60 seconds and before the nightly check; no trigger on the audit table; the existing rows are linked by the running server. A row is unprotected until it is linked | CTO | `backend/src/audit/`, migration `20261218120000_m12_audit_chain` |
| 42 | Copies of the chain's newest fingerprint outside the database (M12-D3) | In every backup manifest and in the Owner's daily email. Each nightly check compares the chain with the last passed check, the newest good backup and **all** manifests (up to 100). After a real restore the newer manifests must be moved away by hand **Changed by the merge: see decision 66.** | Owner, CTO | `backup/backup-audit-anchors.ts`, `docs/RESTORE.md` |
| 43 | A broken chain | The check goes on past the first break and records the first broken row, the newest one and how many are broken. A new audit row and a new alert (Owner, Director, CTO) when any of these or the reason changes, none while the break stays the same. No button accepts a break | CTO | `audit-chain.service.ts`, the notification mappers |
| 44 | Reading and exporting the audit log (A.7, E6, M12-D5) | Owner and Director read and export (new key `audit.export`; confirm again; HIGHLY CONFIDENTIAL; CSV; at most 20,000 rows). The **CTO sees the integrity status and gets the alert, never the rows**. The export's audit row keeps its filters but not the free search text or a record number | Owner | `audit.controller.ts`, `audit-export.service.ts`, the permission catalogue |
| 45 | Who runs backups (A.7) | New key `backup.manage` for the Director and the CTO; the Owner views. No confirm again to run a backup or record a restore test | Owner, CTO | The permission catalogue, `backup.controller.ts` |
| 46 | Where the copies go and who holds the key (E10, M12-D14) | A folder (`BACKUP_LOCAL_DIR`) on another drive; drive C: is refused. AES-256-GCM with a separate key; a sealed offline copy kept by the Owner. A second copy off-site: decision 63 (until its server is set up, the screen says "Not off-site"). `.env` and logins (Redis) are not backed up | **Owner** | `backend/src/backup/`, `docs/RESTORE.md` |
| 47 | Copies kept | Every copy of the last 30 Pakistan days (hand-started ones too, so there can be more than 30), the 12 newest monthly copies (the first good one of a month) and always the newest. Only files the program made are removed. A failed nightly backup is not retried that day | Owner | `backup/rules/backup-rules.ts` |
| 48 | Restore test (E11, M12-D15) | A monthly automatic check that reads the copy completely but does **not** restore it (an automatic restore into a scratch database is not built), plus a manual record of a real restore by the Director or the CTO. The plan's "Developer A" role does not exist | CTO | `restore-tester.service.ts`, `docs/RESTORE.md` |
| 49 | Who sends which email (M12-D6) | Module 12 sends only mail nobody sent before; the task, scorecard and security alert mailers keep theirs. Two consumers, `notifications.inbox` and `notifications.mail`; events older than 48 hours make no notice (A.14) **Changed by the merge: see decisions 64 and 65.** | CTO | `backend/src/notifications/` |
| 50 | Switches that cannot be turned off (E7) | Approval waiting, payroll ready, leave asked, extension asked and security alerts (more than the spec's "approvals and security alerts"). The other switches also apply to the older task and scorecard mails | Owner | `notification-rules.ts`, a database check |
| 51 | Daily summary (E8, M12-D17) | On by default for the Owner, Director and CTO (anyone may switch it on), 08:30 on working days, counts only. With it on, non-essential single mails are not sent, **so these three no longer get single task or scorecard mails**. Nothing to say: no mail **Changed by the merge: see decision 66.** | Owner | `daily-summary.service.ts`, `rules/daily-digest.ts` |
| 52 | "Approval waiting" notices (E9, M12-D8, D9) | Leave, task review and extension, scorecard release and dispute, payroll ready, journal entry, month close, attendance correction. The Owner also gets an information notice (no amount) for large and capital or loan entries. Finance approvals go to the role holders, not to stand-ins. Hire requests: deferred **Changed by the merge: see decision 65.** | Owner | `notification-mappers.ts` |
| 53 | Types and security alerts (M12-D7) | The screens' 20 types are reused (a task hold or cancel is a "task reviewed or updated"; a correction answer a "leave or correction answered"; a dispute decision a "scorecard released or updated"). Security alerts: Director and CTO bell and mail, Owner bell only; the CTO's chain alert opens Home **Changed by the merge: see decisions 64 and 67.** | CTO | `notification-mappers.ts` |
| 54 | Sender address (E14, M12-D20) | `no-reply@acevatech.com` (the one sender) | Owner | `MAIL_FROM` |
| 55 | Home (A.10, M12-D18) | One server call of six role layouts; widgets the person may not see are left out; unbuilt modules say "Available when Module N is switched on". **No finance figure** in it (the finance cards use Module 11's own finance routes); the payroll card shows the stage only, no amount **Changed by the merge: see decision 72.** | Owner, CTO | `backend/src/dashboard/`, `frontend/src/features/home` |
| 56 | Approvals inbox (A.21) | Leave, corrections, journal entries, payroll and month close are listed read only; deciding one there answers "decide it in its module" | CTO | `dashboard/approvals/` |
| 57 | What settings are saved here | Company details, alert rules and retention times; the password and session rules are shown only; the rest is changed in its module; sales settings wait for Modules 15 and 16 **Changed by the merge: see decision 70.** | CTO | `backend/src/settings-admin/` |
| 58 | Saving a setting | The Director only, a reason of **5** to 500 characters, and the version the person read (the row's save time): if someone saved first, "Someone else changed this setting". The section history is open to everyone who may open the section, the CTO included. A person without settings rights gets an empty section list, not an error | CTO | The same |
| 59 | Password and session rules (E12, M12-D10) | **Read only** this cycle | Owner | `settings-admin/rules/security-policy.ts` |
| 60 | Extra care on settings (E14, M12-D12) | No second approver, and no confirm again to weaken an alert rule: the Director only, a reason, an audit row the Owner can read. No section saved here is starred today, so confirm again is not used here **Changed by the security fixes: see decision 75.** | Owner | `settings-registry.ts` |
| 61 | Record keeping (E13, M12-D11) | The times are saved with floors (sessions 1, actions 3, finance 10 years). **Nothing deletes records**; the audit log is never deleted. Keeping more than the 12 monthly backups is a deployment decision | Owner, Accountant | `settings-schemas.ts` |
| 62 | Finance settings (M12-D13) | Stay in Module 9's own table; Settings links to them | CTO | Module 9 |
| 63 | Off-site backup copy (E10; **chosen by the owner**, 26 November 2026) | The second copy of every backup goes to **the owner's own KVM2 VPS** over SSH: the system's OpenSSH programs (no new package), a separate user without sudo, a key made only for this, the server's host key **pinned**; each file sent under a temporary name, compared by SHA-256, then named without ever replacing a file; retried every hour; the VPS is kept in step with the 30 and 12 retention (only the program's own files); "off-site" only when the newest copy is checked there; one notice per failed backup to the CTO and the Director. The VPS never gets the backup key. **If the application is hosted on that VPS, a second place is needed.** Not set up yet and never run against a real server | **Owner** | `backend/src/backup/offsite/`, `backup-offsite.service.ts`, `docs/VPS-BACKUP-SETUP.md`, migration `20261218130000_m12_backup_offsite` |

## E. Decisions of the merge into the current application (1 December 2026)

Modules 10 to 12 were merged into the application that already holds Modules 13 to 16. These decisions were taken in that
merge. Rows above that one of them changes say so.

| # | Decision | Default chosen | Who may change it | Where it lives |
|---|---|---|---|---|
| 64 | One notification system | **Module 14's is kept** (the owner's decision). Module 12's notices are written into it by the reader `m12-notifications`; its own preference and mail-log tables are dropped. Added to it: the bell's server count, "a poll is not activity" on the list, the daily summary, database guards (a notice can only be marked read) and an unread index. Module 12's paging, filters, route aliases and HTML mail are dropped | Owner (decided) | `backend/src/notifications/`, migration `20261218120100_m12_notification_rules` |
| 65 | Notices both designs had | Leave asked and answered, attendance correction answered, payroll ready, payslip and a reopened finance month are made by Module 14's reader only, so nobody is told twice. Accepted: Module 14's words and recipients (a leave cancelled by somebody else tells nobody; a payslip also reaches the person who approved the run; a reopened month is told to the Owner and the Director). A notice whose mail an older mailer sends is not mailed again | CTO | `notification-mappers.ts`, `notification-events.consumer.ts` |
| 66 | Daily summary | For managers (Owner, Director, CTO), on unless switched off. Only the **routine notices of Modules 1 to 12** wait for it (tasks, task mentions, scorecards, leave and correction answers, payslip); approvals, security alerts and the notices of billing, chat, meetings, announcements, sales and sales tools are mailed at once. It is a notice of type `daily_summary` (bell and plain-text mail); the Owner's audit anchor is in both, so it is also stored in the database | Owner | `daily-summary.service.ts`, `notification.service.ts` |
| 67 | Security alerts to the Owner | Module 14 always emails security alerts, so the **Owner is now emailed them too** (before: bell only for sign-in and activity alerts) | Owner | `notification-mappers.ts` (row R23) |
| 68 | Company details | Kept in two places for now: the **Billing settings** (used on invoices) and Settings, Company details (read by nothing yet). The live company section says so. To be joined later | Owner | `/settings/modules/billing`, the `company` section |
| 69 | Two background switches | A server must keep `BACKGROUND_WORKERS` on and `OUTBOX_DISPATCH_INTERVAL_MS` above 0. With either off, the mails held for the daily summary do not arrive | CTO | `docs/SETUP.md` ("Module 12 setup", section 4), `docs/PRODUCTION-SETUP.md`, `backend/.env.example` |
| 70 | Settings of Modules 15 and 16 | **Sales targets and rules** and **Sales tools** are links to `/settings/modules/sales` and `/settings/modules/integrations` (no longer "deferred"). The three alert thresholds Module 12 had kept for Module 16 are **removed**: nothing read them; Module 16 keeps its own | CTO | `settings-registry.ts`, `settings-schemas.ts` |
| 71 | A payment reversed later, in a past-date report | The unpaid-invoice ageing of a past day counts a payment dated by then as paid **unless a posted reversing entry dated by then had taken it back** (a later reversal does not change the past figure). What may still be allocated uses today's standing. Bills to pay shows what is open now, whatever the date | Accountant to confirm | `ledger-query.service.ts` (`allocationTotals`) |
| 72 | Home with Modules 13 to 15 | The server keeps its placeholders; a website with `m13`, `m14` or `m15` shows that module's own card in the place. The home cards leave out the subtitle of won-deal and commission approvals (it holds money) | CTO | `frontend/src/features/home`, `backend/src/dashboard/rules/widget-data.ts` |
| 73 | Files that do not exist yet | In the fully live website, a screen without a server export file (journal list, lead list, activity search) says no file can be made and records no export. Module 13's invoice export keeps its own path (not the shared recorder), so its row count does not reach the large-export alert | Owner, CTO | `frontend/src/components/shared/dialogs.tsx`, `billing.controller.ts` |
| 74 | Migrations | The seven migrations are numbered `20261218090000` to `20261218130000`, after the newest one already applied. The notification one creates and changes no table. Five foreign keys exist only in SQL (`audit_chain.audit_id`, `backup_restore_tests.tested_by`, `backup_runs.triggered_by`, `sheet_views.owner_id`, `statement_snapshots.month`): a later `prisma migrate dev` proposes dropping them, so delete those lines from any generated migration | CTO | `backend/prisma/migrations/` |

## F. Decisions of the security fixes (1 December 2026)

| # | Decision | Default chosen | Who may change it | Where it lives |
|---|---|---|---|---|
| 75 | Changing the alert rules | **Confirm again** (password, and the code when two-step login is on), and the **Owner and the CTO** get a security alert (bell and email) that names who changed which rule, with the old and new values and without the typed reason (that stays in the audit log). The notice is saved in the same transaction as the change. Still no second approver | Owner | `settings-registry.ts`, `settings-admin.service.ts`, `rules/alert-rules-notice.ts` |
| 76 | Approval notices of a CSV import | The entries one import submits make **one** "approval waiting" notice and email for each approver, and one information notice for the Owner when any of them is large, capital or loan. Each entry keeps its audit rows, its history and its own row in the approval inbox. Entries submitted later by hand are told one by one | Owner, CTO | `sheet-import.service.ts`, `notification-mappers.ts`, the event's `importRef` |
| 77 | Removing off-site copies | Only when the backup is marked removed **and** every one of its local files is really gone | CTO | `backup-offsite.service.ts` |

## Accountant sign-off checklist (before go-live)

The statements and graphs are only as right as the chart and these choices. The development chart's account table with a
tick box per account is in `docs/M10-ACCEPTANCE.md`, "Accountant sign-off".

- [ ] **Statement roles:** every account of the real chart has the right role, and no "Role not set" badge is left
  (decision 15). Fixed assets, accumulated depreciation, dividends, depreciation expense and finance cost accounts exist
  where needed.
- [ ] **Other comprehensive income:** the accounts that feed it are named and flagged (equity only), or it is confirmed that
  there are none, comprehensive income equals net profit, and USD gains and losses stay in profit or loss (16).
- [ ] **Layout and framework:** Companies Act 2017 schedule or IFRS for SMEs; the missing current and non-current split and
  notes; the cash flow classification; the depreciation posting and opening-balance rules (17, 20).
- [ ] **Finance year:** July to June, no year-end closing entry, the compare rule and the one-rate USD view (18, 19, 21, 22).
- [ ] **Petty cash and wallets:** every account that holds cash has **both** the role "Cash and bank" and the **bank flag**,
  so that statements and graphs agree (32).
- [ ] **Aging basis:** issue-date groups (today) or due-date groups (23).
- [ ] **Past-date ageing after a reversal:** a reversal dated later does not change the past figure; bills to pay shows
  what is open now (71).
- [ ] What counts as revenue, other income and expense (32); the correction method for posted entries (a reversal plus a
  corrected copy dated today) (34, 35); who may change a statement role (29).
- [ ] Record-keeping floors, especially 10 years for finance records (61).
- [ ] The realised exchange gain or loss decision below.

Signed: ________________________   Date: ________________   Role: Accountant

## Open gaps that need a decision (not covered by any default above)

1. **Module 9: realised exchange gain or loss on USD payments (E18, M10-D11).** When a USD invoice or bill is paid at a
   different rate from the one it was booked at, Module 9 **does not post the difference** to the exchange gain or loss
   account. The receivable or payable keeps a small leftover amount and the profit misses the gain or loss. The
   statements and graphs report the books as they are. No build task is scheduled. Recommended default: a small Module 9
   change before go-live that posts the difference to the account with the role "Exchange gain or loss". **Owner and
   Accountant.**
2. **Module 9: approving a month close asks "confirm again" on the screen only.** The server route that approves a close
   does not require it (reopening a month, large approvals and exports do). **Owner, CTO.**
3. **Setting up the off-site server, key custody and production database users** (decisions 13, 46 and 63) must be
   settled before real data goes in. The off-site place is decided (the owner's KVM2 VPS, 63); the VPS is not set up yet.
   **Owner, CTO.**
4. **Ageing and cancellations.** Module 13 marks an invoice cancelled while its reversing entry may still wait for
   approval, so the unpaid-invoice list drops it before the ledger does. **Accountant.**
5. **Bills to pay on a past day** counts every payment standing today, also one dated after that day (unchanged from
   Module 9). **Accountant, CTO.**
6. **Audit rows of commission** (`sales.commission.*`) hold amounts and are not treated as pay rows in the audit screen.
   Only the Owner and the Director can open the audit log today; settle this before anyone else gets it. **CTO.**
7. **OPEN DECISION: Finance alone can change what the statements show (security review of 1 December 2026, L3; not
   changed).** The statement role and the "other comprehensive income" flag of an account (`PATCH /accounts/:id`) need
   only the Finance duty. In months that are not closed, moving an account to another line its group allows (for example
   operating to non-operating, or cash to non-cash, which changes the cash flow) changes the statements, the graphs and
   the Home finance cards at once, with **no second person**. What checks it today: an audit row with a reason, the lock
   once a month with postings is closed, and the Director's month close and "mark final". This is the same pattern Module 9
   already uses for account flags, and it does not fit the company rule "Finance prepares, never approves" (see decision
   29). Choices: leave it; send the Director a notice for every change of a role or of the flag; or make such a change
   wait for the Director's approval, like a journal entry. **Owner.**
