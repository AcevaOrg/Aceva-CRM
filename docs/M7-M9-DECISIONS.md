# Modules 7, 8 and 9: discrepancies, development defaults and decisions still needed

The official development plan is the source of truth. Where `spec.md`, the permission catalogue or earlier code disagreed with it,
the plan was followed and the difference is recorded here. Values marked **development default** are not company policy: they make
the system usable and testable until management or the accountant give the real values. All of them are data (settings rows), not code.

## 1. Discrepancies resolved in favour of the plan

| # | Topic | Plan says | Was (catalogue / spec / frontend) | Now |
|---|---|---|---|---|
| P1 | Payroll approval (s.12) | Finance prepares, the Director reviews, the **CEO approves** with password and 2FA again; the preparer never approves | Director had `payroll.approve`; CEO and Owner had none; spec 2.3 and `payroll/logic.ts` said "approved by the Director" | CEO has `payroll.approve`; Director keeps `payroll.review`, loses `payroll.approve` (migration + catalogue + frontend map) |
| P2 | Journal entry approval (s.13) | A different person approves at the level the amount needs (example: Director up to 50,000, CEO up to 500,000, Owner above and all share capital and loan entries); if the approver made it, one level up | Only the Director had `finance.entry_approve`; spec: "Director approves any amount" | Tiers in `approval_limits` (plan's example values as development defaults); CEO and Owner have `finance.entry_approve`; capital and loan accounts are flagged `requires_owner_approval` |
| P3 | Month close (s.13) | Finance duty runs the close, the **CEO approves**; only the **Owner or CEO** reopen, with a reason, logged and alerted | Director had `finance.close` and `finance.reopen`; spec: Director approves and reopens | New permission `finance.close_approve` (CEO); `finance.reopen` for Owner and CEO; Director loses `finance.close` and `finance.reopen` |
| P4 | Leave approval (s.11) | Team lead, then the Director; approvals move up one level at a time | Level-4 role had no `leave.approve` / `attendance.approve_correction` / `attendance.view_team`; the Owner had no `leave.approve` (the Director's own leave could never be approved, as the demo has no CEO) | Level-4 default role and the Owner get those permissions; the server routes through the real reporting chain (Module 1) |
| P5 | Finance links (s.16) | "For anyone else ... direct links return not found" | The guard answered 403 | Routes marked `@FinanceScreen()` answer 404 to a refused permission or scope (still audited) |
| P6 | Holiday calendar (s.9, s.11, s.17) | Listed under M5, M7 and M12 | Mock data only | One `holidays` table owned by M7; M5, M8 and M12 read it |
| P7 | Payroll ledger entry (s.12 vs s.13) | s.12: "the approved payroll is posted to the ledger"; s.13: entries the system creates from payroll "start as a Draft" and go to Pending approval | (not built) | The salary entry is created on payroll approval and **waits for normal ledger approval** (the stricter reading; no rule is bypassed). **Needs confirmation (D5)** |

The changes to role permissions are applied to existing databases by migration `20261119090000_m7_m9_foundation` (with an audit-log
row) and to new databases by `backend/prisma/permission-catalogue.ts`.

## 2. Development defaults in use (`backend/prisma/seed-cycle3.ts`; development and test databases only)

| Setting | Development default | Who decides |
|---|---|---|
| Working hours | 09:00 to 18:00, Monday to Friday | Management (settings) |
| Grace period | 15 minutes (the plan's own example) | Management |
| Office-only check-in | Off; no office networks configured | Management (spec open question 2) |
| Leave types and yearly days | Casual 10, Sick 8, Annual 14, Unpaid (no limit, unpaid) | Management |
| Leave year | Calendar year | Management |
| Approval limits | Director up to PKR 5,000,000; Owner above and all capital and loan entries; no CEO tier (decision D25, replacing the plan's example table) | The Owner (D22) |
| "Large entry" needing confirm-again | Above PKR 50,000 | Management |
| Finance year | Starts in July (Pakistan's normal tax year, plan s.14) | Accountant |
| Chart of accounts | A development chart in the five groups with system roles (salary expense, salary payable, tax payable, payroll deductions, employee advances, receivable, payable, FX gain/loss) | **Accountant (blocking for real data)** |
| Tax slabs | **None seeded**; payroll refuses to calculate without a slab version | **Accountant** |

## 3. Decisions still needed (implementation continues around them)

| # | Decision | Current behaviour until decided |
|---|---|---|
| D5 | Does the payroll salary entry need a second (ledger) approval after the CEO's payroll approval, and who approves it when the total is above the CEO limit? | It waits in Pending approval and follows the tiers (P7) |
| D6 | Do absences without leave, late arrivals or missed check-outs affect pay? | No: the plan deducts only unpaid leave; the other facts are shown on the payroll line for information |
| D8 | Leave policy details: carry-over, pro-rata for joiners, negative balances, cancelling approved leave, leave spanning two leave years | No carry-over or pro-rata; a request cannot exceed the remaining balance; a request must stay inside one leave year |
| D9 | Tax: which pay is taxable, and the monthly method | Taxable = base + allowances + bonus − unpaid leave; monthly tax = yearly tax on (monthly taxable × 12) ÷ 12, rounded to paisa |
| D10 | Salary structure: one allowances total (M3) or itemised allowances; who approves salary advances; maximum advance | `employee_pay` (M3) stays the only source of base and allowances; an advance is paid through a ledger entry that needs normal approval |
| D11 | Pro-rata pay for people joining or leaving during the month; what a final settlement contains | No pro-rata; the line is flagged for review; final settlement = the leaver's normal line in the month of their last working day, flagged |
| D12 | The accountant's chart of accounts and which accounts the system roles map to | Development chart (above) |
| D13 | Invoices: Module 9 vs Module 13 split, numbering, Aceva's details on the invoice, sales tax | M9 stores invoices (`INV-YYYY-NNNN`) with lines and a ledger entry; no tax lines; M13 adds recurring billing later |
| D14 | Projects for tagging | A small `finance_projects` list owned by M9 until a projects module exists |
| D15 | PDF and Excel libraries (payslip PDF, invoice PDF, Excel bank sheet) | No new dependency added: payslips and invoices are served as printable HTML documents; the bank transfer sheet is CSV |
| D16 | Notifications before Module 12 | Outbox events only (leave asked/answered, payroll ready, payslip available, period reopened); nothing is emailed yet. **Superseded by the Cycle 3 foundation** (docs/CYCLE3-FOUNDATION.md): these events now become in-app notifications and emails |
| D17 | Tamper-proof hash chain for finance logs (s.16) | Not built in this cycle (finance history tables are insert-only by trigger) |
| D18 | Payroll screens on the 10-minute finance idle limit | Yes for payroll management routes; own payslips use the normal limit |
| D20 | Source of USD exchange rates; revaluation accounts | Rates are entered by the finance duty person per day; gain or loss goes to the `fx_gain_loss` account |

## 4. Rules chosen during implementation (development defaults; confirm or change)

These follow the plan where it is explicit. Where it is silent, the most cautious reading was taken. Each one is a
setting or a single place in the code.

**Module 7 (attendance and leave)**

| Topic | Current rule |
|---|---|
| Nobody above (the Owner) | The Owner's own leave is recorded as approved at once, without a decision row, and audited as `leave.recorded_without_approver`. An attendance correction from the Owner is refused (`no_approver`) |
| Cancelling approved leave | Only the requester, and only before its first day (D8) |
| Past dates | Leave may start no earlier than the 1st of the current month, and never touch a locked month |
| Balance | Calendar leave year; remaining = entitlement - approved - pending; a request stays inside one year |
| Check-in hours | Changed on 1 December 2026: check-in is accepted only on a working day, from the start of working hours up to (not including) the end, in Pakistan time. Before the start, from the end on, at weekends and on public holidays it is refused. Check-out is not limited. With no work schedule set, nothing is limited. A correction approved by the routed approver can still record any time. Updated 4 December 2026: working hours may run past midnight (7 PM to 2 AM): a shift belongs to the day it starts, see docs/OVERNIGHT-WORKING-HOURS.md. **Replaced 17 December 2026:** check-in is allowed at any time, many times a day; the attendance day changes at noon (section 12, docs/ATTENDANCE-SESSIONS.md) |
| Absent | Only working days before today without check-in or approved leave. A weekend or holiday check-in recorded before the hours rule is shown but does not count as present. **Changed 17 December 2026:** a working day is absent only once its attendance work day is over (noon the next day); weekend and holiday check-ins are accepted again and never count as present (section 12) |
| Missed check-out | Closed by the job at the end of hours; a missed check-out later fixed by an approved correction is no longer counted. **Replaced 17 December 2026:** nothing is closed at the end of hours any more; an open session is closed automatically after more than 30 minutes without activity, counted apart from missed check-outs (section 12) |
| Entitlements | Set only for people below the setter, never for oneself |
| Holidays and schedules | Adding or archiving a holiday in a locked month is refused; a new schedule starts today or later, one per start day |
| Routed approver without the permission | If the manager in the reporting line lacks `leave.approve` (for example a manager with the sales role), the request waits; nothing skips upward automatically |

**Module 8 (payroll)**

| Topic | Current rule |
|---|---|
| Tax (D9) | Taxable = gross; monthly tax = yearly tax on (monthly taxable x 12) / 12, rounded only at the monthly step |
| Unpaid deduction | base x unpaid days / working days, rounded to paisa once |
| Tax slab version | The latest version effective on or before the month's last day; the list must end with an open slab |
| When a run can start | For the current month or earlier; calculation does not wait for the last working day |
| Advances (D10) | Paid through a ledger entry that needs normal approval and is dated the day it is created; deducted only after that entry is posted; who approves an advance beyond that, and the maximum, are undecided |
| Bank sheet | Uses the bank details on file when it is downloaded (not a snapshot taken at approval) |
| Sending a run back | The reviewer or the approver, from prepared or reviewed, with a reason |
| Payroll vs ledger confirm-again | The CEO confirms again to approve the run; posting the salary entry above the confirm-again amount asks again in Module 9 (two separate decisions, see D5) |
| Final settlement arriving late | A settlement event that arrives after its month's run is approved is recorded but not settled by any run (needs a rule, D11) |

**Module 9 (finance ledger)**

| Topic | Current rule |
|---|---|
| Chart of accounts changes | `finance.entry_create`; the accountant owns the real chart (D12) |
| Revaluation rate | The rate given, else the latest saved rate in the month. "No USD balances" means both the USD and PKR balances are zero |
| Checklist "bank reconciled" | Done when no statement was imported for the month (the detail text says so) |
| Checklist "payroll posted" | Needs a posted payroll entry dated in that month |
| Aging | Days since the issue date |
| Currency | A PKR entry may not touch a USD account (except system revaluations and reversals); a payment's currency must equal the invoice or bill currency; a cross-currency transfer is a USD entry at the effective rate |
| Drafts | Only the maker edits or submits their own draft |
| Statement CSV | Dates YYYY-MM-DD only; at most 5,000 rows and 2 MB |
| Close approval | The checklist is checked again; no confirm-again (the plan does not list it) |
| Reversals | One live reversal per entry; a rejected reversal does not block a new one (migration `20261119090100_m7_m9_integration_rules`) |

## 5. Known gaps after this cycle

- Payslips and invoices are printable HTML, not PDF; the bank sheet is CSV, not Excel (D15).
- Invoice header: "Aceva" with a "to be confirmed" note (D13). No foreign-exchange difference is posted when a USD invoice
  or bill is paid at a different rate; only USD bank accounts are revalued.
- The frontend approval inbox interface is synchronous, so the live attendance, payroll and ledger inboxes keep a small
  cache refreshed in the background (an async inbox interface is a recommended follow-up).
- Stale calculation is not detected: if pay data changes after a run is calculated, Finance must recalculate (approval
  refuses only when advances changed: `409 advances_changed`).
- Not built: the hash chain for finance logs (D17), the Module 10 statement snapshot at close, the Module 5 deadline
  clash warnings on leave.
- Mock mode (frontend without the backend) still has no CEO persona, so a mock payroll run stops at "reviewed", and mock
  journal approvals follow the old Director-only rule. Live mode follows the server.

## 6. Security review fixes (integration stage)

An independent review of the M7 to M9 backend found no IDOR, XSS or data leak. The rule gaps it found are fixed:

| Finding | Fix |
|---|---|
| The Finance person could remove the "Owner approves" flag from a capital or loan account, or create an equity account without it | Equity accounts created through the API carry the flag by default; only the Owner may create one without it or remove the flag (`403 owner_only`); approval checks the flag again, so an account flagged after an entry was submitted still needs the Owner. In the development chart, 3100 Share capital, 3200 Owner capital and 2500 Loans carry the flag; **3300 Retained earnings does not** (it holds accumulated profit, not share capital or a loan; plan s.13 names only share capital and loan entries). The accountant confirms this with the real chart (D12) |
| One person with `settings.manage` could give level 3 unlimited approval or raise the confirm-again amount without confirming | The unlimited tier must be the Owner (level 1); changing approval limits or finance settings needs "confirm again" |
| A direct database write could unlock a payroll month, reopen or close a finance month, post an entry without an approver or skip "pending approval", or move a draft out of a closed month | Database rules in migration `20261119090100_m7_m9_integration_rules`: payroll month locks are never changed or removed; a month closes or reopens only with the matching workflow event in the same transaction; entries start as drafts and follow draft, then pending approval, then posted or rejected; a posted entry always has an approver; the old date of a moved draft is checked too |
| The payroll reviewer could also be the approver if one person held both permissions | Refused by the service (`403 maker_checker`) and by a database CHECK |
| Two runs approved at the same moment could both take the same advance balance | The advance rows are locked inside the approval transaction |
| Changing a leave type from paid to unpaid would silently change locked months | Refused once leave of that type exists (`409 leave_type_in_use`): archive it and add a new type |
| A new entry could be made while a month waits for its close approval and be stranded | Refused while the month is closing (`409 period_closing`) |

Kept as a documented development default: the Owner's own leave is recorded without an approver (nobody is above the Owner).

## 7. New decision needed

| # | Decision | Current behaviour until decided |
|---|---|---|
| D22 | Who changes approval limits, finance settings and the "Owner approves" account flag? | **Resolved (Owner only).** See section 8 |
| D23 | Who approves attendance corrections, and does the CEO see attendance and leave? | **Resolved (management decision, 17 Nov 2026).** See section 9 |
| D24 | Who approves leave while the company has no managers or team leads? | **Resolved (management decision, 17 Nov 2026).** See section 10 |
| D25 | Who approves payroll, journal entries, the month close and hire requests, now that the CEO only views? | **Resolved (management decision, 17 Nov 2026).** See section 11 |

## 8. Decision D22 implemented: the Owner holds finance authority

| Rule | Where it is enforced |
|---|---|
| Only the Owner changes approval limits and finance-wide security settings (the confirm-again amount, the finance year) | Permission `finance.authority_manage` (Owner role only; migration `20261119090200_m9_owner_authority` and the catalogue), checked again in the service (`403 owner_only`), with server-checked "confirm again". The Director no longer reaches these changes (404), so they cannot raise their own limit |
| Unlimited approval always belongs to the Owner | Service validation, a database CHECK (`max_amount IS NULL` exactly for level 1) and a trigger that never lets the Owner tier be deleted |
| Only the Owner removes the "Owner approves" rule | `PUT /accounts/:id/owner-approval` (Owner only, confirm again, logged). `PATCH /accounts/:id` can add the rule but never remove it. The database accepts a removal only with an audit row `finance.account.owner_approval_removed` for that account, made by a level-1 employee, in the same transaction |
| A sub-account of an account that needs Owner approval (for example under 2500 Loans) needs it too | Service (`409 owner_approval_inherited`) and database (insert and update refused; flagging an account flags its sub-accounts at any depth; the parent row is locked while a sub-account is checked, so a sub-account created at the same moment cannot slip through). The migration also flags any existing sub-account of a flagged account (it only adds the rule). Removing it from a sub-account is refused while the parent needs it |

Limits of the database rule: a person with direct write access to the database could still forge an Owner audit row. That
access is outside the application (it is the database administrator's) and the audit log itself is insert-only.
The Owner has no screen yet for the Owner-approval rule on accounts (the API route exists); the approval-limits settings
page is editable by the Owner only.

## 9. Decision D23 implemented: the Director approves attendance corrections; the CEO sees attendance and leave

Management changed plan section 11 ("corrections go to the manager"): corrections now go to the Director, like the final step of leave.

| Rule | Where it is enforced |
|---|---|
| A correction of anyone below the Director is decided by the Director, whatever their own manager (the CTO, a team lead). The manager sees it in the team list, view only | `RoutingHelper.directorRoute` (Module 1 route from the seat just below the Director), used when the request is made, listed and decided (`403 not_routed_approver` for anyone else) |
| While the Director is away, the Director's stand-in decides; away without a stand-in, it moves up to the CEO | Module 1 routing (`ApprovalsService.route`), the same as step 2 of leave |
| The Director's own correction goes to the CEO; the CEO's goes to the Owner; nobody decides their own | Unchanged Module 1 routing for people not below the Director |
| With no active Director, corrections go to the person's routed manager again | `correctionRoute` falls back to the plain route |
| Leave: see decision D24 (section 10), the same single Director step | `LeaveService.plan` |
| The CEO sees, from their own account, everyone below them (the Director and the whole company under the Director): who is in or late today, each month's attendance, the leave calendar (who is on leave and when), leave requests and balances, and team corrections (view only). The CEO keeps approving only the Director's own leave and corrections, and anything that moves up to them | Existing permissions (`attendance.view_team`, `leave.approve`, `attendance.approve_correction`) and the reporting-line scope; no permission or schema change. Covered by `m7-corrections.test.ts` and `m7-leave.test.ts` |

No migration: this is routing logic only. The frontend mock (`correctionApprover`) follows the same rule; it does not model stand-ins.

## 10. Decision D24 implemented: the Director approves all leave directly

Management: "For now we do not have any manager, so the Director approves leave", the CTO's team included. This replaces
plan section 11 ("team lead, then the Director") and row P4: leave is one step, decided by the same person as an
attendance correction (D23).

| Rule | Where it is enforced |
|---|---|
| Leave of anyone below the Director (Development under the CTO, the CTO, Sales, Finance) is decided by the Director in one step. Their own manager sees it, view only | `LeaveService.plan` uses `RoutingHelper.directorRoute`; `needsDirector` is always false, so nothing is forwarded (`leave.forwarded` is no longer written; `leave.decided` keeps its fields, with `nextApproverEmpId: null`) |
| While the Director is away, the Director's stand-in decides; away without a stand-in, it moves up to the CEO | Module 1 routing |
| The Director's own leave goes to the CEO; the CEO's goes to the Owner; the Owner's is recorded without an approver (unchanged development default) | Module 1 routing for people not below the Director |
| A request made before D24 that already passed step 1 (`pending_director`) is decided by the Director as step 2 | `LeaveService.currentStep` |
| The CEO keeps seeing all leave (calendar, requests, balances) and approves only the Director's own | Unchanged permissions and scope (D23) |

No schema, permission or contract change and no migration: `pending_director` and the `forwarded` event value stay in the
schema for requests made before D24. To bring a manager step back later (when team leads exist), `LeaveService.plan` would
route step 1 to the manager again; that is a code change, not a setting.

## 11. Decision D25 implemented: the Director approves everything; the CEO only views

Management: "Any kind of approval should be accepted by the approval of the Director. The CEO can just view the
activities." The CEO still signs off what the Director asked for themselves, since nobody approves their own request.
This replaces plan section 12 ("the Director reviews, the CEO approves" payroll, decision P1), the CEO's part of
section 13 (month close, reopening, the CEO approval tier) and decision M3-3 ("the Owner or CEO authorize a hire").

| Rule | Where it is enforced |
|---|---|
| Payroll: Finance prepares, the Director approves in one step, with "confirm again". Nobody holds `payroll.review`; the preparer never approves. A run reviewed before D25 is approved by someone other than its reviewer (database rule) or sent back | `PayrollRunsService.approve` (from `prepared`, or `reviewed`); role permissions |
| Journal entries: the Director approves up to PKR 5,000,000 (default; the Owner sets it), the Owner above that and every capital or loan entry. No CEO tier. An entry the Director made goes one level up to the CEO, the only entries the CEO approves. Unlimited approval stays with the Owner (security review, finding 2) | `approval_limits` (seed, migration); `levelCovers`: exactly the required level or the Owner; the "waiting for me" list uses the same rule |
| Month close: the finance duty person runs it, the Director approves or sends it back. A closed month is reopened by the Director or the Owner, with "confirm again" | `finance.close_approve`, `finance.reopen` moved from the CEO to the Director |
| Hire requests: the Director decides (new permission `people.approve_hire`); a request the Director made is decided by the CEO; the Owner may decide any; nobody decides their own; the Director never places a hire at Level 3 or above | `JoiningService.assertMayDecide` |
| Leave and attendance corrections: unchanged from D23 and D24 (the Director; the Director's own go to the CEO) | `RoutingHelper.directorRoute` |
| Not approvals, so unchanged: the CEO and the Owner still hire directly and change levels and reporting lines (`org.manage`), manage stand-ins, unlock accounts, sign people out and reset authenticators | Role permissions |

Migration `20261119090300_d25_director_approves` is data only (no table, constraint or trigger change): it adds the
permission, moves the role permissions, and replaces the approval limits only while they are still the plan's example
values (an Owner-set value is never overwritten); entries waiting at the old CEO tier move to the Director unless the
Director made them. On aceva_dev it moves the role permissions only (it has no limits, entries, runs or hire requests
yet). The payroll stage `reviewed` and the `/review` endpoint stay for runs reviewed before D25.

## 9. Decision D26 and the merge with main (18 November 2026)

Main now carries the final company structure (Level 1 CEO / Founder / Owner, view only; Level 2 Director, the only approver)
and Modules 4, 5 and 6. This branch was brought up to date with it. Sections 1 to 8 describe the earlier CEO-based design; where
they disagree with this section, this section wins.

| Rule | Where it is enforced |
|---|---|
| The Director approves every journal entry of any amount. Above `finance_settings.step_up_above` (default PKR 50,000) the approver confirms again | `finance/approval-tier.ts`, `journal.service.ts` |
| An entry the Director made goes one level up: the Owner approves only those (exact level match). An entry the Owner made has nobody above (`no_eligible_approver`) | `requiredApprovalLevel`, `levelCovers` |
| The Owner is told (audit action `finance.entry.owner_notified`), not asked, about entries above `finance_settings.owner_notify_above` (default PKR 500,000) and every capital or loan entry. The account flag `requires_owner_approval` now means "report to the Owner"; it can only be added | `ownerNotice`, `master-data.service.ts`, database triggers |
| Payroll: Finance prepares, the Director approves (one step). The Owner approves or sends back only a run the Director prepared | `payroll-runs.service.ts` (`assertOwnerOnlyForDirectorRuns`) |
| Month close: Finance runs it, the Director approves and reopens (reason, confirm again, alert). The Owner only views | permissions `finance.close_approve`, `finance.reopen` |
| Hire requests: the Director decides every request except the Director's own, which the Owner decides | `people/joining.service.ts` (`assertMayDecide`), permission `people.approve_hire` |
| The Director changes the finance settings (permission `finance.authority_manage`, reason, confirm again). **This grant is a development default the project owner has not confirmed** | `finance.controller.ts` |
| There are no approval tiers: migration `20261119090500_ledger_director_approves_all` drops `approval_limits` (the old limits are kept in the audit log) and moves waiting entries to the new approver | migration |

Other changes made while merging with main

- **Holidays:** Module 5 (already on main) creates the `holidays` table. Module 7's own copy of the table, its Prisma model and its
  indexes were removed; Module 7 keeps the rules (archive, locked months) and serves `GET /holidays`, which Module 5's screens use too.
- **Migrations:** the Module 7 to 9 migrations were renamed to `20261119090000` to `20261119090500` so they apply after Module 6.
- **Routes:** Module 9's project list moved from `GET /projects` to `GET /finance-projects` (Module 5 owns `/projects`).
- **Contracts:** the Module 7 and 9 names that clashed with `tasks.ts` are `AttendanceHolidayView`, `attendanceHolidaysQuerySchema`,
  `CloseChecklistItemView` and `FinanceProjectView`.
- **Jobs:** there is one job runner (the one in `CommonModule`). The extra `JobsModule` was removed: two runners meant job types
  registered by Modules 5 and 6 were unknown to the other one.

Fixes to the first version of this branch

- Attendance for a month is locked when the payroll is **approved**, not when it is calculated.
- A salary entry the ledger rejected can be replaced (`POST /payroll/runs/:id/repost-salary-entry`); a run is paid only when its
  payment entry is posted, and a rejected payment can be recorded again. Migration `20261119090400_m7_m9_retry_rules` lets the
  database accept the replacement only when the old entry was rejected.
- A reversed revaluation no longer blocks revaluing the month and no longer counts on the close checklist.
- A leave request with no approver who may decide it is refused (`409 no_approver`); before, any such request was approved by default.
  Only the Owner's own leave is recorded without an approver.

## 12. Attendance sessions (17 December 2026)

The owner's decisions for attendance sessions, automatic check-out and additional hours (plan `docs/PLAN-ATTENDANCE-SESSIONS.md`,
v2). How it works is explained in `docs/ATTENDANCE-SESSIONS.md`. Where this section disagrees with sections 1 to 11, this section
wins.

**Owner decisions**

| # | Decision |
|---|---|
| Q1 | Check in and out at any time, any day, many times a day. Each check-in opens a work session. The official 7 PM to 2 AM schedule still decides lateness, absence, working days and payroll days. |
| Q2 | Activity means the existing Aceva-tab signals only (requests that count and the "still here" heartbeat with real mouse or keyboard use). The browser companion and the Windows helper are not used. |
| Q3 | **Weekends and holidays follow the same rule.** The first 7 hours of every work day are regular, the rest additional, whatever the day type. The day type is shown beside the hours. |
| Q4 | The 7-hour threshold is a setting on the work schedule (`regularMinutesPerDay`, default 420). It is fixed for a day at its first check-in, so a change never moves past days. |
| Q5 | **No paid payslip item.** Additional hours are information only: no overtime pay, rate, multiplier, payroll item or journal line. Payroll lines carry the hours for information, and since 2026-12-22 (owner's choice, fixed salary payroll) the payslip shows them on one line marked "for information only" that never changes an amount. |
| Q6 | **A manual logout does not check the person out.** The automatic check-out closes the session later if they do not come back. |
| Q7 | Pakistan time is the company timezone. No setting. |
| Q9 | Finance screens keep the 10-minute sign-out. Attendance closes only after more than 30 minutes without activity. |
| D1 | **The attendance work day changes at 12:00 noon.** A session that starts between 12:00 PM on day D and 11:59 AM on day D+1 belongs to work day D. **Hybrid boundary** (coordinator decision during the build): the work day of calendar date C starts at the earlier of 12:00 noon and the start of the schedule in force on C (no schedule: noon). For the live 7 PM schedule and every new schedule this is exactly noon; it only keeps an old schedule that starts before noon (such as 9 AM to 6 PM) working. New schedules that start before noon are refused (`schedule_starts_before_noon`, the owner's answer to OQ1); existing ones are not touched. |
| D2 | **Sign-out:** no 2:00 AM sign-out while the person has an open attendance session. New sign-ins end after exactly 12 hours (now also a database rule). The idle limits (30 minutes, 10 on finance screens) stay. A person who is not checked in is still signed out at 2:00 AM. Web sessions created before the change keep their stored 2:00 AM end on the change-over night. |
| D3 | **Automatic check-outs are counted separately.** They are never missed check-outs and never change a day's on-time or late status. They are counted on the day, in the month totals and on the payroll line. |
| D4 | **No access to the live database during the build.** No query of any kind (not even a count) against live Supabase. The migrations and the backfill are written to be safe without knowing the live data; applying them needs the owner's explicit OK and a backup first. |

**Choices made during the build**

| Topic | Choice | Why |
|---|---|---|
| Correction error `outside_work_day` | Removed | Typed times are placed on the work day (12:00 to 23:59 on D, 00:00 to 11:59 the morning after), so a check-in outside the work day cannot be asked for. The check could never be reached. |
| An old correction request without a session | Approved after the day got more sessions, it fixes the **first** session | A new request must choose (`choose_session`); an older one could not, and the first session is the one the old day record described. |
| An added session with no check-out on a past day | Stored as `legacy_unclosed` (0 minutes) | It cannot be the running session (that day is over), and the system never invents an end time. Another correction can add the check-out. On the current work day, with nothing else open, it becomes the running session. |
| Daily summary wording | "N people not checked in: yesterday, by 08:30" (one person: "1 person not checked in") | At 08:30 yesterday's work day is still open until noon, so the old word "absences" was not true yet. The send time is unchanged. |
| Password change | The replacement web session follows the same on-the-clock rule as a sign-in | A person who is checked in and changes their password is not signed out at 2:00 AM; one who is not checked in is. |
| Locking a month with an open session | The session becomes `legacy_unclosed` before the lock row, audited `attendance.session_unclosed_at_lock` | A frozen open session would block the person's next check-in for ever. |
| The old 2:00 AM close job | Retired: a job planned before the change does nothing and writes `attendance.close_day_retired` | Nothing is closed because the clock reaches the end of hours (D2). |
