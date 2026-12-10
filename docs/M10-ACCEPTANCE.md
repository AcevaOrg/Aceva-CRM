# Module 10 acceptance checklist (plan section 14)

Final company structure: Level 1 CEO / Founder / Owner (one person, sees everything, view only), Level 2 Director (the
only approver, also HR and sales-manager duty), Level 3 CTO, Level 4 Sales and Finance, Level 5 Developer / SQA.

**Status: BUILT AND MERGED INTO THE CURRENT APPLICATION, NOT YET ACCEPTED.** Module 10 was built on a branch of its own and
merged on 1 December 2026 into the application that already holds Modules 13 to 16 (the merge decisions are part E of
`docs/M10-M12-DECISIONS.md`). It waits for the project owner's check by hand ("How to check Module 10 by hand" near the end) and for the
accountant's sign-off ("Accountant sign-off"). The checks of the build ran and passed before the merge ("Verification run
for this build"). Those results are from before the merge: the Module 10 database tests, `m10-handcheck` included, must
pass again on the merged code before the module is accepted.
**Not run:** any click-through of the screens, the browser test (`e2e/m10-live.spec.ts`) and the production build.

All amounts are **PKR** by default: every screen, file, snapshot, hash and audit row. The USD view is an optional display
switch at one saved rate; it is never the default and never stored.

Statuses: **Built, unit-tested** = the pure rule tests pass. **Built, DB tested** = a database test in `backend/test` passes.
**Deferred** = not built now, with the reason and who decides.

## What is built, what is deferred

**Built.** The five statements (balance sheet, income statement, cash flow by the indirect method, changes in equity,
comprehensive income), each with its own built-in check, worked out again from the posted ledger every time they are opened
for any date range; the six reports (trial balance, general ledger by account, unpaid invoices by age, bills to pay, profit by
project or client, tax payable summary); comparison with the previous period and the change in percent; the PKR default with
the optional USD view; **mark final** (the Director only, every month closed, all six checks passing, the figures stored word for
word with a SHA-256); the **snapshot taken a few seconds after a month close** by a background consumer, the old version kept
when a month is reopened and a new version at the next close, and a repair job for months closed before snapshots existed;
**exports built by the server** as CSV or a printable page (the browser saves it as PDF) with confirm-again, the level 1 to 3
rule, a "HIGHLY CONFIDENTIAL" watermark, an audit row and the row count for the large-export alert; the **statement role** of
every account in the chart (one label that says what the account IS) with database checks and a lock after a close, and the
role select on the Accounts screen; the website against the real API behind `isLive("m10")`; the demo books for the hand check.

**Deferred (not part of this module).** Real `.xlsx` and `.pdf` files (decision D15: no library; CSV and the printable page
instead); a year-end closing entry; the realised exchange gain or loss when a USD invoice or bill is paid at another rate (a
Module 9 gap, M10-D11); aging by due date; the optional hardening A3x (the statement checks and "earlier months closed" as
items of the close checklist, and refusing to reopen a month while a later one is closed), which was **declined**; the current
and non-current split, notes to the accounts and the auditor's exact layout. Details and reasons in "Deferred".

## What the plan asks for, where it is built, how it is tested (plan section 14, spec 9.10)

Backend files are under `backend/src/statements` (`rules/` holds the pure rules, no database); the tests named `m10-*` are
`backend/test/m10-*.test.ts`. The frontend is `frontend/src/features/statements`.

| # | Requirement | Status | Where | Verified by |
|---|---|---|---|---|
| R1 | Balance sheet: assets, liabilities and equity on one date; check "Assets must equal liabilities plus equity" | Built, DB tested | `rules/balance-sheet.ts`, `rules/statement-checks.ts`; prior-year profit is carried into retained earnings and the current-year profit shown on its own line | `balance-sheet.test.ts`, `statement-checks.test.ts`, `m10-golden` (the exact figures of the worked books, 1 July to 31 August and July alone), `m10-figures` |
| R2 | Income statement: revenue minus expenses equals profit; check "Profit must equal the current-year profit in equity" | Built, DB tested | `rules/income-statement.ts` | `income-statement.test.ts`, `m10-golden` |
| R3 | Cash flow statement, indirect method (operating, investing, financing); check "Closing cash must equal cash and bank on the balance sheet" | Built, DB tested | `rules/cash-flow.ts`; the unrealised exchange result on cash has its own line | `cash-flow.test.ts`, `m10-golden`, `m10-figures` (exchange on an expense account, other comprehensive income) |
| R4 | Statement of changes in equity: opening equity plus total comprehensive income plus shares issued minus dividends equals closing equity; check against the balance sheet | Built, DB tested | `rules/equity-statement.ts` | `equity-statement.test.ts`, `m10-golden` |
| R5 | Statement of comprehensive income: net profit plus other comprehensive income; check against the income statement | Built, DB tested | `rules/comprehensive-income.ts`. Other comprehensive income is an equity account with the OCI flag; the development chart has none, so it is zero until the accountant names accounts | `comprehensive-income.test.ts`, `m10-figures` (the OCI case through the endpoints) |
| R6 | Report: trial balance (and the sixth check "Total debits must equal total credits") | Built, DB tested | `rules/trial-balance.ts`, `rules/report-tables.ts` | `trial-balance.test.ts`, `m10-golden` |
| R7 | Report: general ledger by account | Built, DB tested | `statement-data.service.ts` (M9's ledger query), `report-tables.ts`; every row carries its entry; needs an account (`account_required`, `unknown_account`) | `report-tables.test.ts`, `m10-golden` |
| R8 | Report: unpaid invoices by age | Built, DB tested | M9's aging (days since the issue date), grouped by client | `report-tables.test.ts`, `m10-golden`, `m10-figures` (payment dated after the report day) |
| R9 | Report: bills to pay | Built, DB tested | M9's bills query; "n days overdue", "Due today", "In n days" | `report-tables.test.ts`, `m10-golden` |
| R10 | Report: profit by project or by client | Built, DB tested | M9's profit queries; the rows add up to the net profit | `report-tables.test.ts`, `m10-golden` |
| R11 | Report: tax payable summary | Built, DB tested | `statement-data.service.ts` `taxPayable`, `report-tables.ts` | `report-tables.test.ts`, `m10-golden` |
| R12 | Any failing check shows a red warning and the statement cannot be marked final | Built, DB tested | The strip on the screen (`self-check.tsx`) and the server rule (all six checks) | `statement-checks.test.ts`, `m10-golden` (a bad chart fails check 3 with the exact amounts), `m10-final-export` |
| R13 | Compare with the previous period, with change in percent | Built, DB tested | `rules/statement-compare.ts`, `changePercent` in `packages/contracts/src/statements.ts` (the screen has its own copy, `change-percent.ts`, tested against it) | `statement-compare.test.ts`, contracts `statements.test.ts`, `m10-golden` (+76.3, -101.1, no percentage against zero) |
| R14 | Date range and display currency (PKR default, USD option) | Built, DB tested | `rules/statement-range.ts`, `rules/statement-usd.ts`; USD at the latest saved rate on or before the end date, totals from the exact PKR total, `rate_missing` when there is no rate | `statement-range.test.ts`, `statement-usd.test.ts`, `m10-golden` (USD at 281.00 for all eleven types, PKR by default on all routes) |
| R15 | Mark final | Built, DB tested | `statement-final.service.ts`; table `statement_finals`; the Director only; no confirm-again | `statement-final-rules.test.ts`, `statement-status.test.ts`, `m10-final-export` (refusals, concurrent marks, a reopen ends the final, direct inserts refused by the triggers) |
| R16 | When a month is closed its statements are saved as a fixed snapshot | Built, DB tested | `statement-snapshot.consumer.ts` (consumer `statements.snapshot` of `finance.period.closed`), `statement-snapshot.service.ts`; table `statement_snapshots` (insert-only) | `statement-snapshot-rules.test.ts`, `m10-snapshots` (five rows, equal to the live figures, hash verifies, idempotent, update, delete and truncate refused) |
| R17 | A reopened month: nothing is edited; the old snapshot is kept; a new one at the next close | Built, DB tested | `rules/statement-status.ts`, `GET /statements/snapshots/:month` | `m10-snapshots` (reopen notice, version 2, `?version=1` still opens, the repair job) |
| R18 | Export to PDF and Excel with confirm-again, watermark, only levels 1 to 3, logged | Built (CSV and printable page; **no real .xlsx or .pdf file**, see Deferred), DB tested | `statement-export.service.ts`, `exports/export-recorder.service.ts`, `rules/statement-export-format.ts`, `rules/statement-export-rules.ts` | `statement-export-format.test.ts`, `statement-export-rules.test.ts`, `export-recorder.service.test.ts`, `m10-final-export`, `m10-access`, `shared-exports` (level 4 holding the key is refused, large-export alert, formula and HTML safety) |
| R19 | People without permission get "not found"; Finance prepares and views; the Owner views and exports; the Director does everything | Built, DB tested | `@FinanceScreen()` and `@RequirePermission` on both controllers | `m10-access` (43 tests: every route against Owner, Director, Finance, CTO, Sales, developer and nobody signed in; forged and hostile requests; the idle rule) |
| R20 | The chart tells the statements what each account IS (the "statement role") | Built, DB tested | Migration `20261218100000_m10_statements`, `master-data.service.ts`, `rules/statement-roles.ts`, `features/ledger/components/accounts-screen.tsx` and `features/ledger/statement-roles.ts` | `statement-roles.test.ts`, `statement-roles-sql.test.ts`, `m10-mapping` (35), `m10-migration` (14, on a populated database) |
| R21 | The screens on the real server | Built, type-checked and linted, **not clicked through** | `features/statements/live-api.ts`, `api.ts`, `components/statements-screen.tsx`, `statement-paper.tsx`, `components/shared/dialogs.tsx` | Frontend type check 0 errors, lint clean; the hand check below |
| R22 | Demo books to check by hand | Built, DB tested | `backend/prisma/seed-demo-finance.ts`, called by `npm run db:seed` | `demo-plan.test.ts` (24), `demo-seed` (29), `m10-handcheck` (33: the steps of the hand check below on the demo books, every quoted figure) |

## Statement roles: how the chart feeds the statements

Each ledger account has one nullable label, `statement_role`, with 24 values. The statements derive everything else from it, so
the accountant sets one thing per account. "Not set" means the account has figures but no role: the statements then show the
warning "<code> <name> has movements but no statement role" and the cash flow check fails.

| Group | Roles that fit it |
|---|---|
| Asset | Cash and bank (`cash`), Receivable, Prepayment or advance paid, Tax asset, Other asset, Fixed asset, Accumulated depreciation |
| Liability | Payable, Salary payable, Tax payable, Accrued expense, Customer advance, Other liability, Loan |
| Equity | Share capital, Retained earnings, Dividends, Other equity (other comprehensive income is an equity account with the OCI flag) |
| Income | Revenue, Other income, Exchange gain or loss (`fx`) |
| Expense | Operating expense, Depreciation expense, Finance cost, Exchange gain or loss (`fx`) |

Rules the database and the server enforce: a role must fit the group (`400 role_group_mismatch`; the database checks the
same table); a bank account is always cash (`400 bank_role_must_be_cash`); the OCI flag is for equity accounts only
(`400 oci_equity_only`); once the account has posted lines in a **closed month** its role, OCI flag and bank flag cannot change
(`409 mapping_locked`, also a database trigger), so a closed month and its snapshot can never be moved by a relabel. Finance
changes a role (with a reason, logged); the Director and the Owner can only view it. The development chart (17 accounts) is
filled in; the migration fills the roles of an existing chart by the same rules and leaves an account it cannot name (for
example a fixed asset) empty. **A wrong role is not caught by the checks** (a loan mapped as a payable keeps every check green
and moves the money from financing to operating), which is why the accountant signs off every role.

## Who can do what

| Person | View statements and reports | Export (CSV, printable page) | Mark final | Change an account's role |
|---|---|---|---|---|
| CEO / Founder / Owner (`owner`, ACV-0001) | Yes (view only) | Yes (level 1, confirm again) | No | No |
| Director (`director`, ACV-0003) | Yes | Yes (level 2, confirm again) | **Yes, the only one** (`finance.close_approve`) | No |
| CTO (`cto`, ACV-0004) | No: "not found" | No | No | No |
| Finance (ACV-0010) | Yes (prepares and checks the close) | No: no Print or Export button, "not found" from the server | No | Yes (`finance.entry_create`, with a reason) |
| Sales, Developer / SQA | No: "not found" | No | No | No |

A person who may not do something gets **404** from the server, never 403, and the refusal is audited (`access.denied`). The only
403s are "confirm again" (`step_up_required`) and the level lock (`export_level_not_allowed`). Maker and checker: Finance runs the
month close and holds no mark-final key; the Director approves the close and marks statements final and holds no entry-create key.
Finance sees the balance sheet, equity and profit although the plan calls them highly confidential (decision M10-D10: the Owner
and the Director may restrict this).

## Decisions taken where the plan was open

Each decision below is a development default. The last column says who may change it. D1 to D14 keep the numbers of the design (M10-D1 and so on;
D9, D15 and D16 are technical and finished: route names, the edits to Module 9 that the role column needed, and the one shared aggregation service
that Modules 10 and 11 use). I1 to I8 were decided while building.

| # | Decision | Who may change it |
|---|---|---|
| D1 | One nullable label per account (`statement_role`, 24 values, checked against the group) instead of a mapping table; sections of the statements are derived in code. The development chart is filled in | The accountant |
| D2 | Other comprehensive income = equity accounts with the OCI flag. None in the development chart, so comprehensive income equals net profit until the accountant names accounts. USD gains and losses stay in profit or loss | The accountant |
| D3 | No year-end closing entry: the statements compute the earlier years' profit into retained earnings and show the current finance year's profit on its own line | The accountant |
| D4 | Only the **Director** marks a statement final, only when every month of the range is closed and all six checks pass; one whole closed month is already a snapshot. The Owner and Finance cannot | The Owner |
| D5 | A snapshot is taken after the close is approved; failing checks do not stop the close, they are stored and shown red. The optional hardening that would make the checks gate the close (A3x) is declined for now | The Owner and the coordinator |
| D6 | USD view: one closing rate (latest saved on or before the end date) for every figure, lines rounded, totals from the exact PKR total, checks decided in PKR | The accountant |
| D7 | Cash flow: depreciation must be posted debit depreciation expense, credit accumulated depreciation; opening balances are an ordinary entry dated before the first period (for example 30 June); no split of current and non-current | The accountant |
| D8 | Unpaid invoices by age use M9's rule (days since the issue date, four groups), the same as Module 11 | Management |
| D10 | Finance keeps `statements.view` (view only, no export, no print, no mark final) | The Owner and the Director |
| D11 | A realised exchange gain or loss on a USD invoice or bill paid at another rate is **not posted by Module 9**; the statements report the books as they are | The Owner and the accountant |
| D12 | Compare: a range of whole months is compared with the same number of whole months before it; any other range with the same number of days | The accountant |
| D13 | Files are built by the server, never by the browser, so confirm-again, the level rule, the watermark and the log cannot be skipped; CSV and the printable page, no `.xlsx` | The Owner and the CTO |
| D14 | Finance may change an account's role (a reason, logged), refused once the account has posted lines in a closed month | The Owner and the accountant |
| I1 | Each statement carries its own check on the screen (balance sheet 1, income 2, cash flow 3, equity 4, comprehensive 5; the trial balance report carries 6), but **mark final needs all six to pass**: a bad chart that fails check 3 on the cash flow also refuses the balance sheet | The Owner |
| I2 | No confirm-again for mark final (plan section 16 does not list it). The Director's own sign-in and the audit row are the control | The Owner |
| I3 | Statement and report exports are HIGHLY CONFIDENTIAL (watermark, file name and class word). The ledger export stays CONFIDENTIAL | The Owner |
| I4 | The level 1 to 3 rule sits inside the shared export recorder, so every export of every module has it | The tech lead |
| I5 | `integrity.liveMatches` compares **amounts only** (not names, codes or layout), so renaming an account never raises "the books changed after this was saved" | The Owner |
| I6 | The Print button goes through the same server route as Export (confirm again, level, watermark, audit row) and offers only the printable page. The browser's own Ctrl+P cannot be prevented | The Owner and the CTO |
| I7 | The repair job is scheduled per month and close version, so a month repaired, reopened and closed again can be repaired again | The tech lead |
| I8 | Finance year: July to June (`financeYearStartMonth` 7 in the finance settings). A snapshot keeps the setting it was taken with | The accountant |
| I9 | Only the Owner and the Director may export (permission `statements.export`, and only levels 1 to 3, plan section 16); Finance, the CTO and everybody else cannot, and are told "not found" | The Owner |

## Accountant sign-off

The statements are only as right as the roles and the layout. Before go-live the accountant checks the list below and signs.
The Accounts screen (Finance, Accounts) shows each account's role as a badge and a warning line while any account has none.

**1. Every account's statement role.** The development chart as it is delivered (a real chart replaces it; the accountant owns it):

| Code | Account | Group | Role | Confirmed |
|---|---|---|---|---|
| 1100 | Bank: PKR current account (development) | Asset | Cash and bank | [ ] |
| 1110 | Bank: USD account (development) | Asset | Cash and bank | [ ] |
| 1200 | Accounts receivable | Asset | Receivable | [ ] |
| 1300 | Employee advances | Asset | Prepayment or advance paid | [ ] |
| 2100 | Accounts payable | Liability | Payable | [ ] |
| 2200 | Salary payable | Liability | Salary payable | [ ] |
| 2300 | Income tax payable | Liability | Tax payable | [ ] |
| 2400 | Other payroll deductions (accountant to confirm) | Liability | Accrued expense | [ ] |
| 2500 | Loans | Liability | Loan | [ ] |
| 3100 | Share capital | Equity | Share capital | [ ] |
| 3200 | Owner capital | Equity | Share capital | [ ] |
| 3300 | Retained earnings | Equity | Retained earnings | [ ] |
| 4100 | Service income | Income | Revenue | [ ] |
| 4900 | Exchange gain or loss | Income | Exchange gain or loss | [ ] |
| 5100 | Salary expense | Expense | Operating expense | [ ] |
| 5200 | Office expenses | Expense | Operating expense | [ ] |
| 5300 | Software and subscriptions | Expense | Operating expense | [ ] |

- [ ] Every account of the real chart has a role. No "Role not set" badge is left (an unmapped account fails the cash flow check).
- [ ] Fixed assets, accumulated depreciation, dividends, depreciation expense and finance cost accounts exist where needed and carry
  their roles (the development chart has none of them).
- [ ] **Cash and petty cash:** every account that holds cash (bank, petty cash, wallet) has the role Cash and bank. A bank account is
  forced to it; a petty cash account that is not a bank account must be given the role by hand.
- [ ] **Other comprehensive income:** the accounts that feed it are named and flagged OCI (equity accounts only). If there are none, confirm
  that comprehensive income equals net profit and that USD gains and losses stay in profit or loss.
- [ ] **Layout and framework:** the statement layout matches what the auditor expects (Companies Act 2017 schedule or IFRS for SMEs), or
  the changes are listed. Not built: the current and non-current split, notes to the accounts. The cash flow classification (what is
  operating, investing, financing) is confirmed.
- [ ] **Finance year:** July to June (the setting `financeYearStartMonth`, default 7) is correct. There is no year-end closing entry; the
  statements compute prior-year profit into retained earnings. The compare rule (whole months against the same number of whole
  months, otherwise the same number of days) and the USD rule (one closing rate) are accepted.
- [ ] Depreciation is posted debit depreciation expense, credit accumulated depreciation (crediting the fixed asset directly would show the
  charge as a sale of the asset in the cash flow).
- [ ] Opening balances are an ordinary posted entry dated before the first period (30 June for a July year).
- [ ] The accountant agrees who may change a role (Finance with a reason, locked after a close) or asks for the Director only.
- [ ] The accountant decides the realised exchange gain or loss on USD payments (see D11) before go-live.
- [ ] Statements produced from test entries were checked by hand and match exactly (the hand check below, and the worked books in
  `backend/prisma/seed-demo-finance.ts`).

Signed: ________________________   Date: ________________   Role: Accountant

## Deferred

| Item | To | Ready now |
|---|---|---|
| Real `.xlsx` and `.pdf` files | The owner decides (open question SH-3; decision D15 forbids a library for now) | CSV opens in Excel; the printable page is saved as PDF from the browser. A package or a hand-written writer needs the owner's approval. On the screens the old "Excel" choice is now "CSV" and "PDF" |
| Year-end closing entry (profit moved into retained earnings) | The accountant (M10-D3) | The statements compute it, so nothing is missing from the figures |
| Realised exchange gain or loss on a USD invoice or bill paid at another rate | A Module 9 follow-up (M10-D11) | Receivables keep a small residual and profit misses the gain until M9 posts the difference to the exchange account. The statements report the books as they are |
| Aging by due date (with "not yet due") | Management, a change in M9, M10 and M11 together (M10-D8) | The issue-date rule is used everywhere |
| Optional hardening A3x: the statement checks and "all earlier months closed" as items of the close checklist; refuse reopening a month while a later one is closed | The Owner and the coordinator (declined for now) | Without it, a reopened earlier month can leave a later snapshot out of date: `integrity.liveMatches` turns false and the screen shows "The books changed after this was saved" |
| Current and non-current split, notes to the accounts, the auditor's exact layout | The accountant (SH-13); only `rules/` changes | The layout of the spec without the split |
| Two-rate USD translation (closing rate for the balance sheet, average rate for profit) | Only if the accountant asks (M10-D6) | One rate |
| Notifications that a snapshot was taken or a statement was made final | Module 12 may add them | The audit rows `statements.snapshot_created` and `statements.marked_final` |
| A preview of the watermark in the export dialog | A later screen change | The dialog says the server writes the Emp-ID and the time; the exact line is shown in the message after the file is made |
| Running the browser test `e2e/m10-live.spec.ts` | The owner's check | Written; it was not run in the merge |
| A cap on the number of lines of the general ledger | Later (a range of at most 3,660 days is allowed) | A very long ledger is read into memory |
| Links from the rows of "Unpaid invoices by age" and "Bills to pay" to the invoice or bill | A later screen change | The server sends no entry id for those rows |

## Known limits and deployment notes

1. **Database role (deployment, required before production; "Cycle 5 deployment").** The insert-only tables `statement_snapshots`
   and `statement_finals` are protected by database triggers, and the stored SHA-256 is a plain hash. The application's database
   user is also the user that runs the migrations (`backend/.env.example`: `aceva_app`, and in the Docker setup it is the database
   administrator), so it owns the tables and could switch the triggers off, rewrite a final statement and its hash together, and
   nothing in Module 10 would notice. For production use **two roles**: an owner role for `npm run db:migrate`, and a runtime role
   for the running API with only SELECT and INSERT on these two tables and no ownership. This also gives the plan's rule that the
   application "can add log rows but cannot change or delete them". It works with the locks the module uses (an advisory lock and a
   share lock on period rows); it would not work with `LOCK TABLE`, which the code does not use. Optional extra: compare the stored
   hash with the hash in the audit row `statements.marked_final`, or anchor it in the Module 12 audit chain.
2. **A wrong role is not caught by the checks** (see "Statement roles"). The accountant's sign-off, the audit log of role changes and the lock
   after a close are the controls.
3. **The snapshot trails the close by a few seconds.** Until it exists the screen shows live figures with the notice "The closed-month
   snapshot is still being prepared". If the consumer keeps failing, the outbox retries it and the repair job at the next API start-up
   makes it. The API must run with `OUTBOX_DISPATCH_INTERVAL_MS` above 0 (default 5000).
4. **A change in an earlier month after a later close.** Closing is not sequential (A3x declined). Reopening October after November
   was closed leaves the November snapshot as it was and `integrity.liveMatches` turns false. Each snapshot stays a true record of what
   the books said when it was taken.
5. **A printed or saved file can be photographed.** The Print button and Export go through the server (confirm again, watermark, audit row,
   large-export alert), but a screenshot or the browser's own Ctrl+P cannot be prevented. The watermark deters; the server record is the control.
6. **Confirm-again is per session, not per action.** After one confirmation the same session may export for 5 minutes without being asked on the
   server (the screen still asks every time). A cross-site link could cause a false "large export" record within those 5 minutes; it cannot read the file.
7. **The demo books are dated for November 2026.** The history (30 June to 31 October 2026) is fixed; the six entries of the current month follow the day
   the seed is run, the unpaid-invoice ages move with the day you look, and the seed refuses to run before 1 November 2026. The figures in the hand check
   are for books loaded in the second half of November 2026.
8. **Validation errors** (a bad date, an unknown type) have the shape `{ statusCode, error, message: "Validation failed", issues }` with no `code`, as in every other module.
9. **The website has no component tests.** The screens are checked by type check, lint and by hand. The checks of the print path and of
   the sign-out clearing of cached figures were checked by reading and by type check only.
10. **An older database** is migrated in place: the role of each existing account is filled by the same rules as the development chart, and
    an OCI flag on a non-equity account is cleared (an audit row records each one). An account the rules cannot name stays "Role not set".
11. Long-term archive: nothing is deleted, but how long finance records are kept beyond the backups is a deployment decision (Module 12).
12. **Unpaid invoices on a past day** count a payment dated by that day as paid unless a posted reversing entry dated by that
    day had taken it back; a reversal dated later does not change the past figure. A cancelled invoice (Module 13) leaves the
    list while its reversing entry may still wait for approval. **Bills to pay** shows what is open now, whatever the date.

## Data stored

- **New tables:** `statement_snapshots` (the fixed statements of a closed month: one row per statement per close, month, version, type,
  the whole content in PKR as JSON, its SHA-256, the finance-year start month, the closing USD rate if one was saved, source `close`
  or `backfill`, who approved the close) and `statement_finals` (a statement marked final: type, range, content, SHA-256, who marked it
  and when). Both are insert-only (a trigger refuses update, delete and truncate: "Table statement_snapshots is insert-only: rows
  cannot be changed or removed"). A trigger also refuses a snapshot of a month that is not closed, and a final over an open month or a
  failing check, whatever the application does.
- **New column:** `ledger_accounts.statement_role` (enum `account_statement_role`), with the checks and the lock described above.
  One partial index on posted entries by date.
- **Permissions:** none new for this module. It uses `statements.view` (Owner, Director, Finance), `statements.export` (Owner, Director)
  and `finance.close_approve` (the Director). The migration `20261218090000_m10_m12_permissions` adds two keys for Modules 11 and 12.
- **Events:** none produced. Consumed: `finance.period.closed` (consumer `statements.snapshot`). Job: `statements.snapshot_backfill`
  (see `docs/EVENTS.md`).
- **Audit actions:** `statements.marked_final`, `statements.exported`, `statements.snapshot_created`, `statements.snapshot_backfilled`; refused
  attempts as `access.denied`; a role change as `finance.account.updated` (`details.statementRole = { from, to }`). The details never hold
  an amount or a line of a statement.
- **Activity records:** every opening of a statement or report is a "sensitive view" (category `finance_statement`, no amounts); every export
  carries its row count, so a file of at least `largeExportRows` rows (default 500) raises the large-export alert (one per person, kind of
  data and hour).

## Switching the screens to the live API

In `frontend/.env.local`:

```
NEXT_PUBLIC_LIVE_MODULES=m1,m2,m9,m10
NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1
```

(or `NEXT_PUBLIC_API_MODE=live` for every module), then restart `npm run dev -w aceva-digital-system-web`. **Module 10 live needs
Modules 1, 2 and 9 live as well:** the accounts and entries in the statements are the real ones, and the general ledger links use
real ids. Without `m10` the Statements screen shows demo data computed in the browser and its buttons only pretend. The switch is
`isLive("m10")` in `frontend/src/features/statements/api.ts`; the statement role select on the Accounts screen follows `m9`.
Full setup order: `docs/SETUP.md`, "Module 10 setup".

## How to check Module 10 by hand

**What the check relies on.** The demo books that `npm run db:seed -w backend` loads (see `docs/SETUP.md`), exactly as they are
when the seed finishes: **nothing is closed**, and **one entry is waiting for the Director** ("Annual software licence renewal",
PKR 240,000, dated in the current month). The figures below are for books loaded in the second half of November 2026 and looked at
on 24 November 2026; "today" in these steps means the day you look. **Do the steps in order**: steps 1 to 6 must come before
anything is approved or closed (step 7 changes the November figures, and after a close an account used in that month can no longer be
re-labelled). Everything needs the website switched live (`m1,m2,m9,m10`); in demo mode none of these numbers appear. Only the SQL
steps (15 and 17) and the tests (16) do not use the website.

**This check changes the demo database for good.** Closed months, snapshots and a final statement can never be deleted; the only way
back is to rebuild the database (step 18).

Everyone signs in with their Emp-ID and the demo password you chose with `DEMO_PASSWORD` (earlier checks used `Aceva12345`). The
Owner, the Director, the CTO and the Finance person also enter the 6-digit code from their authenticator app (on the first sign-in they
scan a QR code to set it up). Times on screen are Pakistan time. A finance screen ends your session after 10 minutes without use: sign in
again. Money is shown as PKR with two decimals.

**"Confirm again"** is a small dialog titled "Confirm it's you" that asks for your **password** and the **6-digit authenticator code**
(the code field says to leave it empty only if you do not use an authenticator app). The server checks both. A right answer is
remembered for 5 minutes in that browser session only. A code works once: if the same code was just used, wait for the next one
(about 30 seconds). Five wrong answers in 15 minutes end the session. The Director sees it when approving the waiting entry (above
PKR 50,000), approving or reopening a month close and exporting. Marking final asks for nothing more.

**Get ready (once)**

- PostgreSQL and Redis running. In PowerShell, from the project folder: `npm run build:contracts`, then `npm run db:migrate -w backend`
  (applies `20261218090000_m10_m12_permissions` and `20261218100000_m10_statements`, and any earlier ones that are pending), then
  `npm run db:seed -w backend` (it ends with a line "Demo finance data: 37 entries added ..."; run a second time it adds nothing),
  then the demo logins if you have none: `$env:DEMO_PASSWORD = "choose-a-password"; npm run db:seed:passwords -w backend`.
- Start the API: `npm run build -w backend`, then `npm start -w backend` (http://localhost:4000/api/docs). Leave it running.
- In `frontend/.env.local` set `NEXT_PUBLIC_LIVE_MODULES=m1,m2,m9,m10` and `NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1`, start the
  website with `npm run dev -w aceva-digital-system-web` and open http://localhost:3000 (type `localhost`, not `127.0.0.1`).
- Use two browser windows that do not share sign-ins: **Window A** (for example Chrome) stays signed in as **ACV-0003** (Bilal Ahmed,
  the Director); **Window B** (a private window) is for everybody else: sign out and sign in as the step says.

**Look at the five statements (Finance)**

1. Window B: sign in as **ACV-0010** (Sana Malik, Finance). In the left menu open **Finance, Statements**. Expected: the page
   "Financial statements" with the left list "Statements" (Balance sheet, Income statement, Cash flow, Changes in equity,
   Comprehensive income) and "Reports" (Trial balance, General ledger, Unpaid invoices by age, Bills to pay, Profit by project, Tax
   payable); the period "Finance year to date" (1 July 2026 to today); a "Draft" badge; the words "Amounts in PKR". Balance sheet:
   **Bank: PKR current account (development) 3,520,000.00**, **Accounts receivable 2,800,000.00**, **Total assets 6,320,000.00**;
   Accounts payable 130,000.00, Loans 1,500,000.00, Total liabilities 1,630,000.00; Share capital 2,000,000.00, Retained earnings (incl.
   prior-year profit) 1,000,000.00, Profit for the current year 1,690,000.00, Total equity 4,690,000.00; **Total liabilities and equity
   6,320,000.00**. A **green strip** "Every built-in check passes" shows "Assets must equal liabilities plus equity: Total assets PKR
   6,320,000.00 = Liabilities + equity PKR 6,320,000.00". No warning box. Now click each of the other four statements and read its own
   strip (all green):
   - Income statement: Service income and Total revenue **5,850,000.00**, Total operating expenses (4,160,000.00) (salaries 3,200,000.00,
     office 545,000.00, software 415,000.00), **Net profit for the period 1,690,000.00**. Check: "Profit must equal the current-year profit in equity".
   - Cash flow: Cash and bank at the start of the period **1,000,000.00**, at the end **3,520,000.00** (net increase 2,520,000.00). Check:
     "Closing cash must equal cash and bank on the balance sheet".
   - Changes in equity: Equity at the start of the period 1,000,000.00, Profit for the period 1,690,000.00, Shares issued 2,000,000.00,
     **Equity at the end of the period 4,690,000.00**. Check: "Closing equity must equal equity on the balance sheet".
   - Comprehensive income: Revenue 5,850,000.00, Expenses net of other income (4,160,000.00), Net profit 1,690,000.00, Total comprehensive
     income **1,690,000.00** (no other comprehensive income). Check: "Net profit must match the income statement".

   (The sixth check, "Total debits must equal total credits", is on the Trial balance report, step 4.)
2. Still as Finance, change the range and compare. In **Period** choose **Last month** (1 to 31 October 2026) on the **Income statement**:
   Total revenue **1,250,000.00**, Net profit **215,000.00**. Switch on **Compare with previous period**. Expected: a column "Previous
   period" for September (revenue 1,500,000.00, net profit 550,000.00) and a "Change" column: revenue **−16.7%**, net profit **−60.9%**,
   with a real minus sign, and a dash where there is nothing to compare with. A line "Compared with ..." names 1 to 30 September above the statement.
   Switch compare off. Try the **From** and **To** boxes with your own dates (a "Custom range" appears in the period box);
   the figures follow.
3. Switch on **Also show in USD** (period back to "Finance year to date", Balance sheet). Expected: the line "Converted at 280.000000 PKR per USD
   (rate of 20 Sep 2026)" (the one USD rate the demo saved), and every amount divided by it: **Total assets USD 22,571.43**,
   Accounts receivable 10,000.00, the bank account 12,571.43; on the Income statement Total revenue 20,892.86 and Net profit 6,035.71. The foot of the
   paper says a total is converted from the exact PKR total and can differ from its lines by a few cents; the strip still turns green or red on
   the PKR figures. Switch it **off** again: everything is PKR, and PKR is what opens by default.
4. Open each report (PKR, "Finance year to date"):
   - **Trial balance**: total debits and total credits both **10,480,000.00**; its strip "Total debits must equal total credits" is green.
   - **General ledger**: the account box opens on the bank account; the opening row is 1,000,000.00 and the closing row **3,520,000.00**.
     (On the Balance sheet, clicking an amount opens that account's general ledger.)
   - **Unpaid invoices by age** (as at today; the ages move with the day you look, these are for 24 November): 0-30 days **600,000.00**,
     31-60 days **700,000.00**, 61-90 days **1,200,000.00**, over 90 days **300,000.00**, total **2,800,000.00**.
   - **Bills to pay**: two unpaid vendor bills, 85,000.00 (CloudNine Hosting, due 19 November, shown as overdue) and 45,000.00 (Indus Office
     Supplies), outstanding 130,000.00 in all.
   - **Profit by project**: DEMO-WEB (customer portal) **3,370,000.00**, DEMO-APP (mobile app) **2,315,000.00**, "No project" **(3,995,000.00)**, together
     **1,690,000.00**; the switch "Group by Client" gives the same kind of table by client.
   - **Tax payable**: the income tax payable account with every column 0.00 (the demo has no tax entries).

**The chart of accounts: statement roles (Finance)**

5. Still as Finance, open **Finance, Accounts**. Expected: every account row shows a role badge ("Cash and bank" on the bank accounts,
   "Receivable (clients owe us)", "Loan" on 2500 Loans, "Share capital", "Revenue", "Operating expense" and so on) and **no** "Role not set" badge or
   yellow warning line. Click the pencil beside **2500 Loans**: the title is "Statement role of 2500 · Loans" and the **Statement role** box offers only the
   liability roles (Payable (we owe vendors), Salary payable, Tax payable, Accrued expense, Customer advance, Other liability, Loan) and "Not mapped yet": there is no
   "Cash and bank" or "Revenue" to pick, so an impossible role cannot be chosen here (the server also refuses one if a program sends it:
   `role_group_mismatch`, proved by the test `m10-mapping`). Cancel, and click the pencil beside the **bank account**: the box is greyed out with "A bank
   account is always cash, so its role cannot change." Cancel.
   Now break it on purpose: pencil beside **2500 Loans**, choose **Not mapped yet**, type the reason "Hand check: testing the warning", **Save**. Expected: the
   row shows a highlighted "Role not set" badge and the page shows "1 account has no statement role yet, so the financial statements warn about it." Go to
   **Statements**: the **Cash flow** strip is **red**, "A built-in check failed. This statement can't be marked final until it is fixed.", with
   "Closing cash (cash flow) PKR 2,020,000.00 ≠ Cash and bank (balance sheet) PKR 3,520,000.00" (the loan of 1,500,000.00 is in no section),
   and a box "Check this before you rely on these figures: 2500 Loans has movements but no statement role" with the link "Set its statement role in the chart
   of accounts". The Balance sheet strip is still green. **Restore it**: back on Accounts, pencil beside 2500, choose **Loan**, reason "Hand check: restored", Save.
   The badge is "Loan" again and every strip is green.
6. Finance cannot export, print or mark final. As Finance on **Statements**: the top right has **no Print, no Export and no Mark final button**, and a grey note says
   "View only. The Director marks statements final once every built-in check passes." Server side: in the same browser window open
   http://localhost:4000/api/v1/statements/balance-sheet/export?from=2026-07-01&to=2026-11-24 . Expected: `{"statusCode":404,"code":"not_found","message":"Not found"}`.

**Close a month and see the snapshot (Director and Finance)**

7. Window A: sign in as **ACV-0003** (Director). Open **Finance, Ledger**, filter **Pending**, open "Annual software licence renewal" (240,000.00, made by
   Sana Malik) and press **Approve and post**; **confirm again**. Expected: the entry is Posted. Open **Statements**: the November figures dropped by 240,000.00
   (expenses 4,400,000.00, profit **1,450,000.00**, cash **3,280,000.00**, total assets **6,080,000.00**) and every strip is still green. (This is the only entry
   that was waiting.) The Director's Statements page has the **Print**, **Export** and **Mark final** buttons.
   Now close October. Window B: sign in as **ACV-0010**, open **Finance, Month close**, find the card **October 2026** (Open), check that every item of the
   checklist is ticked, press **Run close**: "October 2026 sent to the Director for approval". Window A: **Month close**, the card **October 2026** now says "Waiting for
   Director approval": press **Approve close**, **confirm again**: "October 2026 closed". Wait about 10 seconds. Window A: **Statements**, Period **Last month**
   (1 to 31 October), Balance sheet. Expected: the badge **"Closed-month snapshot v1 · <today's date>"** with a lock, a **"Verified"** badge, and the same figures as the
   live ones; **Saved versions** (next to the badges) lists "Version 1 · current". **Mark final is greyed** (tooltip "Already final or saved as a closed-month
   snapshot"): one whole closed month is already fixed.
8. Reopen and close again. Window A: **Month close**, in "Closed months" press **Reopen** beside October 2026, give a reason, **confirm again**. Expected: a warning
   that the Owner is notified (the audit row and the `finance.period.reopened` event are written; no email or message goes out before Module 12 reads the event). **Statements**, Last month: the badge is **Draft** and a blue line reads "October 2026 was reopened on <day>. The snapshot of <day> (version 1)
   is kept for the record; these figures are live until the month is closed again." **Saved versions** shows "Version 1 · superseded". Window B (Finance): **Run close** for October
   again; Window A: **Approve close**, **confirm again**; wait about 10 seconds. Expected: the badge **"Closed-month snapshot v2"**; **Saved versions** lists Version 1 (superseded)
   and Version 2 (current); press **Open** on Version 1: the notice "This is version 1 of October 2026, taken on <day>. The month was reopened on <day>, so it is kept for the record only." and a "superseded" badge.
   Press **Open** on Version 2 to go back.
9. Mark final. Close **September 2026** the same way (Window B: Run close; Window A: Approve close, confirm again; wait about 10 seconds). Window A: **Statements**, **Income statement**
   (a statement with a From and a To box; the balance sheet has only an "As at" box). Type **From** 2026-10-01 and **To** 2026-11-30 (October closed, November open): the strip is green
   and **Mark final** is available. Press it. Expected: a red message "Every month of the range must be closed before a statement is marked final. Not closed: November 2026" and
   nothing changes. Now **From** 2026-09-01, **To** 2026-10-31 (two closed months; Net profit for the period **765,000.00**, which is September 550,000.00 plus October 215,000.00):
   press **Mark final**. Expected: "Income statement marked final" ("Logged in the audit trail"); the badge **"Final · Bilal Ahmed · <today's date>"** and **"Verified"**; Mark final is
   now greyed. Each statement type is marked on its own: the **Cash flow** with the same range is still a Draft. (A single whole closed month, such as 1 to 31 October, cannot be marked:
   it is already a snapshot.)
10. A closed month locks the chart. Window B (Finance): **Accounts**, pencil beside **5100 Salary expense**, choose **Not mapped yet**, reason "Hand check", **Save**. Expected: a red message
    in the dialog "Account 5100 has posted lines in a closed month, so its statement mapping cannot change. Reopen that month first." and nothing is saved.

**Exports (Director and Owner)**

11. Window A (Director): **Statements**, **Income statement**, the range 2026-09-01 to 2026-10-31 (the final one of step 9). Press **Export**: a dialog "Export Income statement" with the row count and
    a choice **CSV | PDF** and the words "The server writes your Emp-ID and the time into the file." Choose **CSV**, press **Confirm and export**, then in "Confirm it's you" enter your password and
    code. Expected: a message "Income statement exported" with the line **HIGHLY CONFIDENTIAL, exported by ACV-0003 on <day month year hh:mm> (Pakistan time)**, and the file
    `statements-income-2026-09-01-2026-10-31-HIGHLY-CONFIDENTIAL.csv` in your Downloads folder. Open it (Notepad, then Excel): **line 1 is that watermark** (in quotes in Notepad); line 2
    `Income statement,2026-09-01 to 2026-10-31,PKR`; then `Line,Code,Amount`, one row per line, with **amounts as real numbers** (Excel right-aligns them and sums them; a negative amount is a
    number too), the check (`Check,Left,Right,Result` with Pass) and the status "Final (marked by ACV-0003 on ...)". The whole file is in **PKR**, with no USD wording.
    Now press **Print**: it asks to **confirm again** and offers only **PDF**; after confirming, the **printable page** opens in a new tab with the watermark line at the top. Press Ctrl+P there:
    the preview repeats the watermark at the foot of every page; save it as PDF. (If the browser blocks the new tab, use the "Open the page" button in the message.)
    Optional: switch **Also show in USD** on and export once more: the file name contains `-usd-` and the file says "converted at 280.000000 PKR per USD (rate of 2026-09-20)".
12. The Owner can view and export but not mark final. Window B: sign out, sign in as **ACV-0001** (Hamza Qureshi, the Owner). **Statements**: the page has **Print** and **Export** but **no Mark final**
    and the note "View and export only. The Director marks statements final once every built-in check passes." Export the Income statement as CSV (confirm again): the first line says
    **exported by ACV-0001**. Try http://localhost:4000/api/v1/statements/balance-sheet?from=2026-07-01&to=2026-11-24 : the figures are shown (the Owner reads everything).
13. The CTO cannot open the statements. Window B: sign out, sign in as **ACV-0004** (Omar Farooq, the CTO). The menu has no "Statements" entry. Type http://localhost:3000/finance/statements in the address
    bar: a **"not found"** page, not "forbidden". Open http://localhost:4000/api/v1/statements/balance-sheet?from=2026-07-01&to=2026-11-24 : `{"statusCode":404,"code":"not_found","message":"Not found"}`.
14. Optional, a large export raises the alert. Open a database prompt (as in `docs/M4-ACCEPTANCE.md`, step 13) on `aceva_dev` and run
    `INSERT INTO system_settings (section, values) VALUES ('alert-rules', '{"largeExportRows": 5}') ON CONFLICT (section) DO UPDATE SET values = EXCLUDED.values, updated_at = now();`.
    Window A (Director): **Statements**, **General ledger**, **Export** as CSV (confirm again; the ledger of the bank account has more than 5 rows). Window B: sign in as the **CTO**, **Activity**, tab **Alerts**
    (reload): "Large export of finance data" about ACV-0003 (a medium alert, with the email in Mailpit at http://127.0.0.1:8025). Then put the default back:
    `DELETE FROM system_settings WHERE section = 'alert-rules';`.

**The rules in the database**

15. In psql on `aceva_dev`: `SELECT month, version, statement_type, source FROM statement_snapshots ORDER BY month, version, statement_type;`. Expected: 15 rows: September version 1 and October
    versions 1 and 2, five types each (`balance-sheet`, `cash-flow`, `comprehensive`, `equity`, `income`), source `close`. Then `UPDATE statement_snapshots SET version = 9;`. Expected: `ERROR: Table
    statement_snapshots is insert-only: rows cannot be changed or removed`; the same for `DELETE FROM statement_finals;`. Then
    `SELECT occurred_at, action, target_id FROM audit_log WHERE action LIKE 'statements.%' ORDER BY occurred_at;`. Expected: `statements.snapshot_created` for `2026-10:v1`, `2026-10:v2` and
    `2026-09:v1`, one `statements.marked_final` (`income:2026-09-01..2026-10-31`) and one `statements.exported` for each file you made (details hold the
    format, row count, currency and status, never a figure). The refusals of steps 6 and 13 are `access.denied` rows (reason `missing_permission`); the refusal of step 10 writes no row (nothing was changed).

**Database tests and starting over**

16. With PostgreSQL and Redis running: `npm run build:contracts`, then `npm test -w backend -- m10-` (the ten Module 10 files: `m10-golden`, `m10-figures`, `m10-mapping`, `m10-migration`, `m10-tables`,
    `m10-read-status`, `m10-snapshots`, `m10-final-export`, `m10-access`, `m10-handcheck`, 469 tests; `m10-handcheck` works through the steps of this
    section on the demo books and asserts the figures quoted here), and `npm test -w backend -- demo-seed` (29) and `npm test -w backend -- shared-exports` (24). The tests use the approved
    disposable test database (`docs/SETUP.md`, "Test database guard"; rebuilt for every run) and send no real email. Rule tests only (no database): from `backend/`, `npx vitest run --config vitest.unit.config.ts src/statements`.
17. Optional: to see the figures a close stored, in psql `SELECT statement_type, content_sha256, jsonb_array_length(content->'sections') AS sections FROM statement_finals;`: the hash is the 64-character
    fingerprint the screen shows as "Verified".
18. To start the demo over: `npm run db:reset -w backend`, then `npm run db:seed -w backend` and the demo logins (`docs/SETUP.md`). Closed months, snapshots and finals can only be removed this way.

## Verification run for this build

Results of the final checks of the build, **before the merge** (24 November 2026, on the separate branch; they are not figures
of the merged code):

- **Whole-project run:** type checks of the backend, the frontend and the contracts: 0 errors each. ESLint on the whole backend: 0 errors, 0 warnings. ESLint on the whole frontend: 0 errors, 9 old warnings
  (eight `react-hooks/incompatible-library` in Module 1 to 8 screens and one in `http.ts`), none in a Module 10 file. Pure backend tests: 77 files, 1,859 tests, 1,858 pass. The **full database suite**
  (every file in `backend/test` and `backend/src`, `vitest.db.config`): 126 files, 3,104 tests, 3,102 pass; the two failures are Windows-only and unrelated: `local-file-storage` and the profile-photo
  replacement in `m3-documents` (both `EPERM: operation not permitted, unlink` on the work drive). The hand-check figures were then checked against the real endpoints (`m10-handcheck`, 33 tests): every
  figure of steps 1 to 15 held; two wording mistakes of the document (steps 8 and 15) were corrected.
- Backend type check: 0 errors. Frontend type check: 0 errors. ESLint on every Module 10 file in the backend and frontend: clean (one old warning in `http.ts`, not from this module).
- Contracts tests: 2 files, 126 tests, all pass (the Module 10 contract tests include "no name clashes" with `ledger.ts`).
- Backend pure tests (no database): 77 files, 1,859 tests, 1,858 pass; the one failure is the known Windows `local-file-storage` test (`EPERM unlink`), unrelated. The Module 10 rules
  are in `backend/src/statements/rules` (27 test files) plus `exports/export-rules.test.ts` and `export-recorder.service.test.ts`.
- Module 10 database tests: `test/m10-` and `test/demo-seed.test.ts`: 11 files, 498 tests, all pass: `m10-access` 43, `m10-final-export` 56, `m10-figures` 119, `m10-mapping` 35, `m10-snapshots` 36,
  `m10-read-status` 18, `m10-golden` 92, `m10-tables` 23, `m10-migration` 14, `m10-handcheck` 33, `demo-seed` 29.
- Regression set (Modules 4, 7, 8, 9 and the shared export tests, run again after the export, watermark and level-rule changes): `shared-exports` 24, `m9-documents` 12, `m9-entries` 22, `m9-close` 9,
  `m4-alerts` 16, `m4-recording` 23, `m7-m9-e2e` 8: 7 files, 114 tests, all pass.
- The migration was also proved on a populated database two ways: a rolled-back transaction test that applies the real migration file on top of a legacy chart (`m10-migration`), and a real
  `prisma migrate deploy` on top of a legacy database with a closed month (applied cleanly, 21 roles filled, two OCI flags cleared with their audit rows).
- Mutation checks (the code made wrong on purpose, the tests must fail, then restored): the level check, the confirm-again, mark-final deciding on one check only, the permission keys on the routes,
  the finance-screen guard, the snapshot read using live content, the USD rate for the bills report, the advisory lock, the cache header, the `fx` exchange rule, the final-survives-a-reopen rule.
  Each was caught.
- An independent security review of the module found two medium and seven low points; all but the database-role separation (deployment, item 1 above) and two documented limits were fixed
  and re-tested.
- **Not run:** the browser tests, any click-through of the screens (the hand check above is the first), the frontend production build. The whole-project gate of Modules 10 to 12 ran later, on 26 November 2026 (`docs/M12-ACCEPTANCE.md`).
