# Module 11 acceptance checklist (plan section 15, spec 9.11)

Final company structure: Level 1 CEO / Founder / Owner (one person, sees everything, view only), Level 2 Director (the
only approver, also HR and sales-manager duty), Level 3 CTO, Level 4 Sales and Finance, Level 5 Developer / SQA.

**Status: BUILT AND MERGED INTO THE CURRENT APPLICATION, NOT YET ACCEPTED.** Module 11 was built on a branch of its own and
merged on 1 December 2026 into the application that already holds Modules 13 to 16 (the merge decisions are part E of
`docs/M10-M12-DECISIONS.md`). It waits for the project owner's check by hand ("How to check Module 11 by hand" near the end) and for the
owner's and the accountant's answers ("Questions that are still open"). The checks of the build ran and passed before the
merge ("Verification run for this build"). Those results are from before the merge: the Module 11 database tests,
`m11-handcheck` included, must pass again on the merged code before the module is accepted. **Not run:** any click-through
of the screens, the browser test (`e2e/m11-live.spec.ts`) and the production build.

All amounts are **PKR** by default: every screen, file, graph, card, drill list and audit row. The USD view is an optional display
switch on the graphs at one saved rate; it is never the default and never stored.

Statuses: **Built, unit-tested** = the pure rule tests pass. **Built, DB tested** = a database test in `backend/test` passes.
**Deferred** = not built now, with the reason and who decides.

## What the module is, in plain English

Module 11 puts two screens on top of the ledger that Module 9 built (Finance, Spreadsheet and Finance, Insights).

**The spreadsheet** shows every ledger line as one row: date, entry number, account, description, client or vendor, project,
employee, debit, credit, currency and status. You can filter, sort, freeze columns, widen columns, save a "view" such as "October
expenses by project", and read a totals bar at the bottom (sum, average, count, smallest, largest). The totals are exact to the paisa:
they are added up as whole paisa, never as floating-point numbers. A **posted** row is locked. If the Finance person "edits" a posted
row, the system does not touch it: it creates two new drafts in one step, a reversing entry that cancels the old one and a corrected
copy with the change, and both go to the Director like any other entry. A **draft** is edited in place. Finance can also **import a
CSV**: the screen first lists every problem (unknown account, debits not equal to credits, closed month, duplicate), and only the good
entries are saved, as drafts. Only the Owner and the Director can **export**; every export asks for the password again and is logged.

**The insights screen** shows five summary cards and six graphs (revenue against expenses, net profit, cash, expense breakdown,
unpaid invoices by age, profit by project or client). Clicking a bar or a slice lists the exact ledger lines behind it, and the lines
add up to the bar. The numbers come from one shared figure service, the same one Module 10 (the statements) uses, so a graph and a
statement cannot disagree for the same period.

Excel files are not read or written in this cycle (decision D15: no Excel library). CSV is: it opens in Excel. Nobody except Finance can
change anything here; the Owner only views and exports, the Director approves and exports.

## What is built, what is deferred

**Built.** The spreadsheet rows with every filter, exact totals of the whole window, the five totals functions and a 20,000-line limit;
saved views (private, shared, five built-in ones, 50 per person); the draft cell edit; the correction of a posted row (reversal plus
corrected copy, one atomic call, with the rule that the copy cannot post before the reversal); the CSV import (preview with every
error, commit as drafts, optional submit, checked again at save time); the CSV export (server built, confirm again, levels 1 to 3,
CONFIDENTIAL watermark, audit row, row count for the large-export alert); the five cards, six graphs and the drill-down, in PKR with
an optional USD view; the shared figure queries that Module 10 also uses; the website against the real API behind `isLive("m11")`;
the demo books for the hand check (shared with Module 10).

**Deferred (not part of this module).** Real `.xlsx` files (decision D15: CSV opens in Excel); one-click "approve both" of a correction
pair; an amount edit on an entry of three or more lines (the entry page does it); linking a new copy to an original whose first copy
was rejected after the reversal posted; cell formulas such as `=A1+B1` (not in the plan: "formulas" means the five totals functions);
pivot tables; a cash graph by day (month-end points only); forecasts and budgets. Details and reasons in "Deferred".

## What the plan asks for, where it is built, how it is tested (plan section 15, spec 9.11)

Backend files are under `backend/src/analysis` (`rules/` holds the pure rules, no database); the tests named `m11-*` are
`backend/test/m11-*.test.ts`. The frontend is `frontend/src/features/analysis` (and the correction call in `features/ledger`).
The shapes are `packages/contracts/src/sheet.ts` and `money-math.ts`.

| # | Requirement | Status | Where | Verified by |
|---|---|---|---|---|
| R1 | Ledger rows with date, entry number, account, description, client, project, employee, debit, credit, currency and status | Built, DB tested | `sheet-rows.service.ts`, `sheet-rows.controller.ts`, `rules/sheet-rows-rules.ts`; the screen `components/sheet-screen.tsx` | `sheet-rows-rules.test.ts`, `sheet-rows-query.test.ts`, `m11-rows` (every filter, the five statuses, reversed rows, totals, the cap) |
| R2 | Filter by date, account, client, project or employee; sort any column | Built, DB tested | The server filters (`from`, `to`, `account`, `client`, `project`, `emp`, `group`, `currency`, `status`, `q`); the grid's own column filters and sort stay in the browser | `m11-rows`; the filters of the screen are checked by hand (step 2) |
| R3 | Totals and simple formulas on any column: sum, average, count, minimum, maximum | Built, unit-tested | Server `totals` of the whole window (exact decimals in the database); the footer uses `features/analysis/money-math.ts` (a copy of the contracts file, see "Known limits") | `money-math.test.ts` (25), the scratch comparison of the copy (315,549 checks, 0 failures), `m11-rows` (totals equal the ledger totals, I6) |
| R4 | Saved views, such as "November expenses by project" | Built, DB tested | `sheet-views.service.ts`, `rules/sheet-view-rules.ts`, table `sheet_views`; the screen has Save, Rename or share, Delete | `sheet-view-rules.test.ts` (75), `m11-views` (create, rename, share, delete, name clash, the 50 limit, a private view of someone else answers 404, a shared one `not_owner`, audit rows), `m11-schema` |
| R5 | Frozen columns and adjustable column widths | Built, type-checked, **not clicked through** | The grid pins Date and Entry; a view stores widths, pinned and hidden columns and the column order (`columns`, `columnOrder`) and the screen puts them back | `sheet.test.ts` (the definition schema); the hand check, step 6 |
| R6 | Posted rows are read-only; an edit creates a correcting draft that goes through normal approval | Built, DB tested | `sheet-edit.service.ts` `correct`, `rules/sheet-edit-rules.ts`, `JournalService.reverseTx`, migration `20261218110000_m11_spreadsheet` (column `corrects_id`, the order trigger) | `sheet-edit-rules.test.ts` (95), `sheet-edit-lines.test.ts` (13), `m11-correction` (53: the two drafts, atomic, the order rule through the API and through direct SQL, a second correction, a rejected copy, system entries, a closed month, a USD entry, maker and checker), `m11-schema` (56), `m11-migration` (13, on a populated database) |
| R7 | A draft is edited in place | Built, DB tested | `sheet-edit.service.ts` `editLine` | `m11-correction`; the hand check, step 3 |
| R8 | Import from CSV: preview first, every error listed (unknown account, debits not equal to credits, closed month), good rows saved as drafts for approval | Built, DB tested (**Excel: deferred**) | `sheet-import.service.ts`, `sheet-import-upload.ts`, `rules/sheet-import-rules.ts`, `rules/sheet-import-file.ts`; the dialog `components/import-dialog.tsx` | `sheet-import-rules.test.ts` (89), `sheet-import-file.test.ts` (39), `m11-import` (61: the worked example, the check at save time, two simultaneous commits, `submit`, the 5,000-row file, every kind of refused upload, hostile files, exact money, access) |
| R9 | Export to CSV with confirm again, a watermark, only levels 1 to 3, logged | Built, DB tested (**Excel: deferred**) | `sheet-rows.service.ts` `exportCsv`, `sheet-csv.ts`, the shared `ExportRecorder` | `sheet-csv.test.ts` (42), `m11-export` (27: content, watermark, byte-order mark, formula injection neutralised, audit row, row count), `m11-access` |
| R10 | Every edit, import and export is logged | Built, DB tested | Audit actions `finance.entry.updated`, `finance.entry.correction_created`, `finance.sheet.imported`, `finance.sheet.view_saved/updated/deleted`, `sheet.exported` | The tests above each check their audit row; the optional hand check, step 11 |
| R11 | Summary cards: cash in bank, this month's revenue, expenses and profit, total unpaid invoices | Built, DB tested | `insights.service.ts` `kpis`, `statement-data.service.ts`, `rules/insights-rules.ts` | `insights-rules.test.ts` (67), `m11-insights` (90), `m11-insights-demo` (17: the five cards on the demo books) |
| R12 | Graph: revenue vs expenses by month (bar) | Built, DB tested | `GET /insights/revenue-expense` | `m11-insights`, `m11-insights-demo` (every month of the demo books) |
| R13 | Graph: net profit trend (line) | Built, DB tested | `GET /insights/profit-trend` | the same |
| R14 | Graph: cash balance over time (line) | Built, DB tested | `GET /insights/cash` (cash and bank at each month end; the bank flag decides what is cash) | the same; equals Module 10's balance sheet cash |
| R15 | Graph: expense breakdown by category (pie) | Built, DB tested | `GET /insights/expense-breakdown` (the top 6, the rest as "Everything else") | the same (slices plus the rest equal the total) |
| R16 | Graph: unpaid invoices by age (bar) | Built, DB tested | `GET /insights/ar-aging` (Module 9's four groups by days since the issue date, as at a day) | the same (as at five other days, to the paisa) |
| R17 | Graph: profit by project or client (bar), with a toggle | Built, DB tested | `GET /insights/profit-by-project?by=` (the lines with no tag are shown apart) | the same (rows plus "not tagged" equal the net profit) |
| R18 | Date range and currency filters on every graph; PKR by default, USD optional | Built, DB tested | The `from`, `to` and `currency` query; the range select and the PKR / USD switch on the screen | `m11-insights` (USD at one rate, `rate_missing`), `m11-insights-demo` (USD on the demo books) |
| R19 | Clicking a bar or slice opens the entries behind it | Built, DB tested | `GET /insights/drill` (seven kinds of lines and the aging invoices), the side sheet in `insights-screen.tsx` | `m11-insights`, `m11-insights-demo` (the lines of every month bar add up to the bar, I5) |
| R20 | The graphs and the statements show the same numbers | Built, DB tested | One figure service: `StatementDataService` (Module 10) with the Module 11 queries added; one account classification (`account-classes.ts`) | `aggregation-rules.test.ts` (63), `m11-insights` (the invariants I1 to I7 against Module 9's ledger queries and Module 10's statements) |
| R21 | Access: people without permission get "not found"; Finance prepares; the Owner views and exports; the Director exports and approves | Built, DB tested | `@FinanceScreen()` and `@RequirePermission` on every controller | `m11-access` (the matrix of "Who can do what" for every route and every kind of caller, forged and hostile requests, the idle rule), the per-file role checks |
| R22 | The screens on the real server | Built, type-checked and linted, **not clicked through** | `features/analysis/live-api.ts`, `api.ts`, `components/*`, `features/ledger/live-api.ts` (the one-call correction) | Frontend type check 0 errors, lint clean; the hand check below |
| R23 | Demo books to check by hand | Built, DB tested | `backend/prisma/seed-demo-finance.ts`, called by `npm run db:seed` | `demo-plan.test.ts`, `demo-seed`, `m11-insights-demo` (the figures of the hand check), `m11-handcheck` (every step of the hand check through the real server, 45 tests) |

## Who can do what

| Person | See the spreadsheet and the graphs | Edit a draft cell, correct a posted row | Import a CSV | Export (CSV) | Approve the correcting drafts |
|---|---|---|---|---|---|
| CEO / Founder / Owner (`owner`, ACV-0001) | Yes (view only; may keep personal views) | No: "Posted: read-only" | No Import button; the server says 404 | Yes (level 1, confirm again) | Only entries the Director made |
| Director (`director`, ACV-0003) | Yes | No (he approves, he does not prepare) | No | Yes (level 2, confirm again) | **Yes, the only approver**: the reversal first, then the copy |
| CTO (`cto`, ACV-0004) | No: "not found" | No | No | No | No |
| Finance (ACV-0010) | Yes (profit and cash graphs too, see D12) | **Yes** (`finance.entry_create`): own drafts, and a correction of any manual posted entry | **Yes** (`sheet.import`) | No: no Export button, "not found" from the server | No (maker and checker) |
| Sales, Developer / SQA | No: "not found" | No | No | No | No |

A person who may not do something gets **404** from the server, never 403, and the refusal is audited (`access.denied`). The only 403s
are "confirm again" (`step_up_required`), the level lock (`export_level_not_allowed`), `not_maker` (someone else's draft) and `not_owner`
(someone else's shared view). Maker and checker: the person who made a correction is Finance, and the database refuses to let a maker
approve (`journal_entries_not_self_approved`). Finance data is scoped by permission, not by reporting line: the three people who hold it
each see the whole company ledger. A rule (S1) keeps lines of payroll, payroll payments and advances out of the sheet for a caller who
lacks `payroll.view`; today everyone who sees the sheet also holds it.

## Decisions taken where the plan was open

Each decision below is a development default. The last column says who may change it. D1 to D15 keep the numbers of the design
(`m11-design.md` section 11); D14 and D15 are technical and finished (the migration name `20261218110000_m11_spreadsheet`, and the
filter names `account`, `client`, `project`, `emp` of spec 9.11). I1 to I8 were decided while building.

| # | Decision (the default chosen) | Who may change it |
|---|---|---|
| D1 | The browser loads one capped window: pages of 2,000 lines, at most 20,000 lines, `400 too_many_rows` ("Narrow the dates") above that; the screen always sends a range. This keeps the grid's column filters, sort, frozen columns and the exact footer working. The alternative is a grid that asks the server for every sort and filter | The CTO |
| D2 | **CSV only**, in and out. Excel opens the CSV; the import tells people to "Save it as CSV (UTF-8)". No new package. The alternatives are a hand-written export-only .xlsx, or an Excel library (new dependency and a parser for untrusted files) | The Owner and the accountant |
| D3 | Editing a **posted** row creates **two drafts** in one atomic call: a reversal (the existing reverse rules) and a corrected copy linked to the original by `corrects_id`; both are dated today (a correction never touches a closed month); allowed only for entries made by hand (source `manual`); one live correction per original. The alternative is one adjusting entry that holds only the difference | The CTO and the accountant |
| D4 | **The corrected copy cannot post before the reversal of its original has posted** (checked by the service and by a database trigger). Otherwise approving only the copy would count the entry twice | The CTO |
| D5 | An amount edit on an entry of **three or more lines** is not done in the sheet (`needs_composer`: open the entry, reverse it and enter the corrected one). Approving the pair in one click is deferred | The CTO |
| D6 | What is revenue, other income, expense, profit and cash: income accounts are revenue except the exchange gain or loss account (other income); other comprehensive income is an equity account flagged for it and is never in profit; the bank flag decides what is cash. Shared with Module 10 | The accountant |
| D7 | Unpaid invoices by age use Module 9's rule: four groups by days since the ISSUE date (0-30, 31-60, 61-90, over 90). On the card, "overdue" is counted from the DUE date. Module 10 follows the same rule | Management (a change touches Modules 9, 10 and 11) |
| D8 | USD view: one rate (the latest saved on or before the last day of the answer) applied to each PKR figure on its own; drill lists stay in PKR so their lines add up exactly | The CTO |
| D9 | Import: the commit sends the file again and the server checks everything again; one transaction per entry; PKR only; accounts and projects by code; optional "also submit"; a duplicate is found by content (same date, same PKR total, same lines), not by file hash | The CTO |
| D10 | **Only the Owner and the Director export** (permission `finance.export`, levels 1 to 3, confirm again every time). The server builds the file from the toolbar filters; filters typed inside the grid are not applied and the dialog says so. Finance has no export key, so it cannot take ledger data out as a file | Management |
| D11 | Saved views are private by default; the owner can share one with everybody who opens the spreadsheet; only the owner changes or deletes it; five built-in views are code; a view stores a relative period so it does not go stale; the Owner may save personal views (a screen preference, not a company setting) | The CTO |
| D12 | Finance sees the profit and cash graphs (`insights.view` is in the Finance duty, as `statements.view` already is), although the plan calls profit and cash highly confidential. D12b: every insights route is a finance screen with the 10-minute idle rule, so the Home dashboard's finance cards inherit it and nothing may poll these routes | Management (D12), the CTO (D12b) |
| D13 | Reads of the sheet and the graphs write no audit row (seven calls per page view would flood the timeline; the activity tracker already notes the visit). Writes, imports, corrections, view changes and exports are audited | The CTO |
| D14 | One migration, `20261218110000_m11_spreadsheet` (RECONCILIATION B4). The index on posted entries by date belongs to the Module 10 migration | The coordinator (finished) |
| D15 | Parameter names of `GET /ledger/rows` follow spec 9.11: `account`, `client`, `project`, `emp` | The CTO (finished) |
| I1 | A second correction of an entry that already has a live correction answers `already_corrected` (the copy is checked before the reversal, because a correction creates both) | The tech lead |
| I2 | The import lock is per entry content (same day and PKR total wait for each other) and four entries are saved at a time, so a 5,000-row file takes about 15 seconds instead of over 30; entry NUMBERS therefore follow the order of saving, not strictly the order of the file | The tech lead |
| I3 | `bad_upload` (two files, a file in another field, a body cut short) is an answer of the upload reader and is not in the contract's list of import error codes; the website shows its `message` for any unknown code | The tech lead |
| I4 | A saved-view name is 3 to 80 characters AFTER trimming and is stored trimmed (the database check says the same), so `"abc "` cannot get round the one-name-per-person index | The tech lead |
| I5 | The export route accepts one extra parameter, `display=USD`, that the contract does not list (the contract's `currency` is a filter of the entry currency). The website never sends it: its export is PKR | The CTO |
| I6 | The "Unpaid invoices" card opens the billing page, not a drill list (the demo's five due-date groups are gone; the four issue-date groups are drilled from the graph) | The Owner |
| I7 | The old "Month" select became a "Period" select (this month, last month, this quarter, this finance year, last 12 months, custom dates), because with server windows the months of the data are not known in advance | The Owner |
| I8 | A draft cell edit sends one change at a time and takes the new line ids from the answer (Module 9 re-creates the lines of a draft on every update) | The tech lead |

## Questions that are still open

The development defaults above are used until these are answered (numbers refer to `design/RECONCILIATION.md` section E).

**To the Owner and management.**
1. (E1, D2) Do you need real `.xlsx` import and export before go-live? Default: no.
2. (E2, D10) Confirm that every export is built by the server, that only the Owner and the Director export, and that a screenshot cannot be prevented.
3. (E3) The sheet and ledger exports are CONFIDENTIAL (statements and the audit log are HIGHLY CONFIDENTIAL). Confirm the wording `Confidential, exported by ACV-0003 on 12 Jan 2027 14:05 (Pakistan time)`.
4. (E5, D12) May Finance see the profit and cash graphs although plan section 16 calls them highly confidential? Default: yes, view only, no export.
5. (E17, D7) Keep Module 9's issue-date aging groups, or switch to due-date groups everywhere (Modules 9, 10 and 11 change together)?
6. (E20, D3 to D5) Confirm the correction design: two atomic drafts, the copy cannot post before the reversal, manual entries only, three-line amount edits go to the entry page, the Director approves both.
7. (E21, D1, D11, D13) Confirm the 20,000-line window, private views that the owner can share, and no audit row for reads.

**To the accountant.**
8. (E26) **Cash and petty cash.** The graphs count an account as cash when it carries the **bank flag**. Module 10's statements also count an asset whose statement role is "Cash and bank" even without the flag. They agree on the development chart and on every account made through the master data (the database forces the role "cash" on a bank account), and differ only for a petty cash or wallet account that has the role but no bank flag. Confirm that every cash account, petty cash and wallets included, carries the bank flag.
9. (D6) Confirm what is revenue, other income (the exchange gain or loss account), expense and profit, and that other comprehensive income never enters profit.
10. (D3) Confirm that a posted manual entry is corrected by a reversal plus a corrected copy dated today (so a correction of an October entry lands in November's figures), not by one adjusting entry.
11. (E25) The finance year (July to June, `financeYearStartMonth` 7) is the one the presets "this finance year" use.

## Deferred

| Item | To | Ready now |
|---|---|---|
| Real `.xlsx` files, in and out | The Owner decides (D2); a package or a hand-written writer needs the Owner's approval | CSV opens in Excel; the import says "Save it as CSV (UTF-8)" when it meets an Excel file |
| One-click "approve both" of a correction pair | A later Module 9 change (D5) | The Director approves the reversal, then the copy, from the Approvals inbox; the copy says "Approve JE-... first" |
| Amount edits on an entry of three or more lines | The entry composer pre-filled from the original (D5) | `needs_composer`: open the entry, reverse it and enter the corrected one |
| Re-linking a new copy to an original whose first copy was rejected after the reversal posted | A later "copy only" correction | The person enters a normal new entry in the composer (the link to the original is lost) |
| Cell formulas, pivot tables, charts built by the user | Not in the plan | The five totals functions |
| A cash graph by day, forecasts, budget lines | Later | Cash and bank at each month end |
| An import history screen, an "undo this batch" action | Later | The audit row `finance.sheet.imported` lists the batch; a draft leaves only through submit and reject |
| A CSV of the lines behind a bar or slice | Later | The spreadsheet export covers it (filter the range and the account group) |
| Several totals formulas saved in a view | A later screen change | The server accepts one function per column; the screen saves the one formula it shows |
| Running the browser test `e2e/m11-live.spec.ts` | The owner's check | Written; it was not run in the merge |
| Audit chain over the finance audit rows, large-export alert screens | Module 12 | The audit rows and the row count that feed them |

## Known limits and deployment notes

1. **A copy whose reversal posted and was then rejected cannot be re-linked.** If the Director rejects the corrected copy after he
   approved the reversal, the original shows Reversed and the books lack the entry. The correction route answers `already_reversed`; the
   person enters a normal new entry in the composer. (If he rejects the reversal instead, reverse the original again from its page and
   approve the copy.)
2. **A draft cell edit gives the lines NEW ids.** Module 9 re-creates the lines of a draft on every update, so an old line id answers
   `400 invalid_line`. The screen takes the ids from the answer and does one edit at a time. Two edits of one draft in two tabs at the same
   moment: the later one wins, as with Module 9's own editing.
3. **Petty cash needs the bank flag to count as cash in the graphs** (question 8 above; the accountant to confirm).
4. **The aging groups are counted from the issue date**, not the due date; only the "overdue" number on the card uses the due date.
5. **Entry numbers of one import follow the order of saving**, not strictly the order of the file.
6. **Drafts nobody submits sit there.** An imported or hand-made draft that is never submitted is not deleted (a draft leaves only
   through submit and reject), and drafts count against the month-close checklist item "entries posted". The import dialog offers
   "Also submit the saved drafts for approval".
7. **A half-approved correction.** While the reversal is posted and the copy still waits, the entry is out of the books. It is visible:
   the original shows Reversed, the inbox says "Approve JE-... first" until the reversal is posted, then the copy can be approved.
8. **A correction is dated today.** Correcting an October entry in November moves November's figures, not October's (the old entry is
   cancelled by a November reversal). That is how a closed month stays untouched.
9. **The export applies the toolbar filters, not the filters typed inside the grid.** The dialog says so.
10. **The 20,000-line window.** A longer range answers `400 too_many_rows` with the number of lines; narrow the dates or filter by status
    or account group. The sort by entry number is text order from the 10,000th entry of a year.
11. **The screens' totals use a copy of the money math.** The frontend cannot import runtime code from `@aceva/contracts` yet (every
    frontend import is a type import; `next.config.ts` has no `transpilePackages`). `features/analysis/money-math.ts` is a copy and its
    results were compared with the contracts file on every shared test vector and on 30,000 random lists (0 differences). Any change must be made in both files.
12. **The frontend has no automated test runner.** The screens are checked by type check, lint, the scratch comparison and by hand.
13. **A printed or saved file can be photographed.** Export goes through the server (confirm again, watermark, audit row, large-export
    alert), but a screenshot cannot be prevented. The watermark deters; the server record is the control. **Confirm-again is per session**:
    after one confirmation the same session may export for 5 minutes without being asked on the server (the screen still asks every time).
14. **Deployment: proxy limits.** The commit of a 5,000-row import took 13 to 17 seconds on the development computer. The reverse proxy
    in front of the API must allow requests of at least 60 seconds and a body of at least 2 MB. The 10-minute idle rule of the finance
    screens applies to every route here.
15. **The demo books are dated for November 2026.** The history (30 June to 31 October 2026) is fixed; the six entries of the current
    month follow the day the seed is run, the unpaid-invoice ages move with the day you look, and the seed refuses to run before 1 November
    2026. The figures of the hand check are for books loaded in the second half of November 2026 and looked at from 20 November on.

## Data stored

- **New table:** `sheet_views` (the saved views: owner, name, shared switch, the definition as JSON of at most 16 KB, who and when). A view
  holds ids, codes and settings only, never a name or an amount. Checks: the name is 3 to 80 characters and trimmed, the definition is an
  object; one name per person (capitals ignored). Views are deleted by their owner (a view is a preference, not a financial record); the
  delete is audited.
- **New column:** `journal_entries.corrects_id` (the corrected copy points at the posted entry it replaces), with a check (only a manual
  entry, never itself), a unique index (one live corrected copy per original; a rejected copy does not count) and the trigger
  `journal_entries_correction_order` (a copy cannot be posted until a posted reversal of its original exists). Two small indexes: entries
  by project, lines by employee. Nothing in Module 11 updates or deletes a ledger row: every write is an insert of a draft through the
  normal journal code, so the Module 9 triggers (posted entries never change, closed months refuse entries, debits equal credits) all still apply.
- **Imported drafts** need no table: ordinary drafts with `source = manual`, `sourceRef = import:<batchId>`. The batch itself lives in
  the audit row `finance.sheet.imported`.
- **Permissions:** none new. It uses `finance.view` and `sheet.view` (Owner, Director, Finance), `insights.view` (Owner, Director,
  Finance), `sheet.import` (Finance), `finance.entry_create` (Finance), `finance.export` (Owner, Director) and `finance.entry_approve`
  (the Director). The catalogue and the frontend agree on all of them.
- **Events:** none produced, none consumed. Posting a correcting entry fires Module 9's existing `ledger.entry.posted`. No jobs.
- **Audit actions:** `finance.sheet.view_saved`, `finance.sheet.view_updated`, `finance.sheet.view_deleted`, `finance.sheet.imported`,
  `finance.entry.correction_created`, `sheet.exported`; a draft cell edit is the existing `finance.entry.updated`; refused attempts are
  `access.denied`. Details never hold a line of a file or a figure of the books (a correction holds the old and new value of the cells it changed).
- **Activity records:** every opening of the Spreadsheet or Insights screen is noted by the Module 4 tracker; every export carries its
  row count, so a file of at least `largeExportRows` rows (default 500) raises the large-export alert.

## Switching the screens to the live API

In `frontend/.env.local`:

```
NEXT_PUBLIC_LIVE_MODULES=m1,m2,m9,m11
NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1
```

(add `m10` to the list to see the statements next to the graphs; or `NEXT_PUBLIC_API_MODE=live` for every module), then restart
`npm run dev -w aceva-digital-system-web`. **Module 11 live needs Modules 1, 2 and 9 live as well:** the rows, the entry links, the
correcting drafts and the approvals inbox are the real ones. Without `m11` the Spreadsheet and Insights screens show demo data computed in
the browser and their buttons only pretend. The switch is `isLive("m11")` in `frontend/src/features/analysis/api.ts`; the correction call
is in `features/ledger/live-api.ts` and follows `m9`. The Home dashboard's finance cards and six-month graph follow `m11` too. Full setup
order: `docs/SETUP.md`, "Module 11 setup".

## How to check Module 11 by hand

**What the check relies on.** The demo books that `npm run db:seed -w backend` loads (see `docs/SETUP.md`), exactly as they are when
the seed finishes: **nothing is closed**, and **one entry is waiting for the Director** ("Annual software licence renewal", PKR 240,000,
dated in the current month). The figures below are for books loaded in the second half of November 2026 and looked at on 24 November
2026; "today" in these steps means the day you look. **Every figure, refusal, message of the server and sample file below was checked by
the database test `backend/test/m11-handcheck.test.ts`**, which loads the demo books exactly as `db:seed` does and follows these steps
through the real server as the people they name (it reads the two sample CSV files out of this document and `docs/SETUP.md`, not from a
copy). What that test cannot see is the browser: the buttons, icons, tooltips, dialogs and toasts are checked against the website's code
only, and nobody has clicked them yet. **Every step needs the website switched live: `m1,m2,m9,m11`** (the
rows and the correction need `m9`; step 8 also needs `m10` to compare with the statements). In demo mode none of these numbers appear.

**This check changes the demo database for good.** Entries stay in the ledger (a draft leaves only through submit and reject), the
correction pair stays, saved views stay. The only way back is to rebuild the database (step 13).

Everyone signs in with their Emp-ID and the demo password you chose with `DEMO_PASSWORD`. The Owner, the Director, the CTO and the Finance
person also enter the 6-digit code from their authenticator app (on the first sign-in they scan a QR code to set it up). Times on screen
are Pakistan time. A finance screen ends your session after 10 minutes without use: sign in again. Money is shown as PKR with two decimals.

**"Confirm again"** is the small dialog titled "Confirm it's you" that asks for your **password** and the **6-digit authenticator
code**. A right answer is remembered for 5 minutes in that browser session. A code works once: if the same code was just used, wait for
the next one (about 30 seconds). Here only the export asks for it (step 7), and the Director when he approves an entry **above**
PKR 50,000 (the correction pair of step 4 is 50,000 and 45,000, so it does not).

**Get ready (once)**

- PostgreSQL and Redis running. In PowerShell, from the project folder: `npm run build:contracts`, then `npm run db:migrate -w backend`
  (applies `20261218110000_m11_spreadsheet` and any earlier migration that is pending), then `npm run db:seed -w backend` (it ends with a
  line "Demo finance data: 37 entries added ..."; run a second time it adds nothing), then the demo logins if you have none:
  `$env:DEMO_PASSWORD = "choose-a-password"; npm run db:seed:passwords -w backend`.
- Start the API: `npm run build -w backend`, then `npm start -w backend` (http://localhost:4000/api/docs). Leave it running.
- In `frontend/.env.local` set `NEXT_PUBLIC_LIVE_MODULES=m1,m2,m9,m10,m11` and `NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1`, start the
  website with `npm run dev -w aceva-digital-system-web` and open http://localhost:3000 (type `localhost`, not `127.0.0.1`).
- Save the **sample file** of `docs/SETUP.md` ("Module 11 setup", step 5) as `sample-import.csv` on your computer (plain text, UTF-8).
- Use two browser windows that do not share sign-ins: **Window A** stays signed in as **ACV-0003** (Bilal Ahmed, the Director);
  **Window B** (a private window) is for everybody else: sign out and sign in as the step says. It starts as **ACV-0010** (Sana Malik, Finance).

**Read the rows (Finance)**

1. Window B, signed in as **ACV-0010**. In the left menu open **Finance, Spreadsheet**. Expected: the page "Spreadsheet" ("The ledger as
   rows and columns. Amounts are in PKR..."); the toolbar with **Saved view** "All lines in the books", **Status** "In the books",
   **Period** "This finance year" (1 July 2026 to today), "All groups", "All" currencies; the grid with the columns Date, Entry, Account,
   Description, Client or vendor, Project, Employee, Debit, Credit, Debit (PKR), Credit (PKR), Currency, Status; a **Import** button at the
   top right and **no Export button**. The newest entries come first. The **totals bar** under the grid reads **70 lines (35
   posted entries of two lines each, dated 1 July or later)**, **Debit Σ PKR 16,640,000.00** and **Credit Σ** the same
   amount (the two are always equal), and on the right the formula "Sum of Debit (PKR)" with the same total. Every amount is in PKR with
   two decimals; USD appears only on the one USD invoice entry (20 September: Debit/Credit USD 2,500.00 in the entry-currency columns,
   PKR 700,000.00 in the PKR columns, Currency "USD"). The four salary entries (the "Salaries for ..." lines and the bank lines of the same
   entries) have a **lock** icon in the first column; hover it: "Made from payroll. Correct it there" (a posted entry made by another
   part of the system cannot be corrected here). Lines of entries made by hand have a **pencil with a line** icon: "Posted: editing creates a
   correcting draft". On these demo books the invoice, bill and payment entries are entries made by hand too, so they carry the pencil. The waiting entry (240,000) is not in the grid: set **Status** to "Pending approval"
   and you see its two lines, with a lock: "Waiting for approval. The approver can reject it so it can be fixed". Set it back to
   "In the books".
2. Still as Finance, try the filters and the totals formulas. (a) **Saved view** "This month's expenses by project": three lines, Debit Σ
   **PKR 195,000.00** (the 100,000 office rent, the 50,000 subscriptions and the 45,000 office supplies bill of November; the waiting
   licence is not in the books), Credit Σ PKR 0.00. In the totals bar choose **Average** of **Debit (PKR)**: PKR 65,000.00;
   **Count**: 3; **Minimum**: PKR 45,000.00; **Maximum**: PKR 100,000.00; back to **Sum**. (b) **Period** "Last month"
   (1 to 31 October) and **Account group** "Expenses": four lines (rent 100,000, subscriptions 50,000, the 85,000 hosting bill and the
   800,000 salaries), Debit Σ **PKR 1,035,000.00** (October's expenses). (c) Click the **Debit (PKR)** header once:
   the smallest amount comes first (50,000.00); click again: the largest (800,000.00). (d) Choose the **Saved view** "All lines in the
   books" again and type "Salaries" in **Search every column**: only the four "Salaries for ..." lines remain ("4 lines of 70": the bank line of each salary entry says "Paid from the bank", so it does not match),
   and the totals bar follows the visible rows (Debit Σ **PKR 3,200,000.00**, the salaries of the finance year). Clear the search. (e)
   Choose **Period** "Custom dates" and type From 2026-10-01 To 2026-10-31: every line of October, 16 lines (eight entries of two
   lines), the same as **Period** "Last month". The "Narrow the dates" message (more than 20,000 lines in the window) cannot be reached
   with the demo books, which hold about 70 lines; the test `m11-rows` proves it with a lowered limit.

**Edit a draft and correct a posted row (Finance, then the Director)**

3. **A draft cell.** The waiting entry made by Finance is a *pending* entry, not a draft, so it cannot be edited here (step 1 showed its
   lock). First make a draft: window B, **Finance, Ledger, New entry**; Date today; Description "Hand check draft"; line 1 account
   **5200 Office expenses**, Debit 10,000; line 2 account **1100 Bank** (the PKR account), Credit 10,000; press **Save draft** (not
   Submit). Back in **Spreadsheet**, set **Status** to "Draft". Expected: the two lines of "Hand check draft", each with a **pencil** icon
   ("Draft: can be edited"). Double-click the **Debit** cell of the 5200 line, type 12,000 and press Enter. Expected: the message "JE-...
   updated" ("The draft must balance again before it can be submitted."), and BOTH lines now read 12,000.00: on a two-line entry the
   other side follows, so the draft still balances. Double-click the **Description** cell and change the words: the message "JE-... updated".
   The bank line's **Debit** cell is not editable (the zero side of a line never is). Optional: make a draft of three lines in the composer
   and change one amount here: a red message with the server's sentence "This entry has more than two lines. Open it, reverse it and enter
   the corrected entry". The draft stays a draft: nothing is submitted. (Leave it; it is not in the books and moves no figure.)
4. **A posted cell.** Window B (Finance): **Spreadsheet**, **Saved view** "All lines in the books", **Period** "Last month", type
   "Software and cloud" in **Search every column**. One line remains: account 5300 Software and subscriptions, Debit 50,000.00, dated 15
   October (its bank line says "Paid from the bank", so it is not listed). Double-click its **Debit** cell, type 45,000 and press Enter. Expected: the dialog **"JE-... is posted"**: "Posted
   entries are never changed. Create a correcting draft instead? Two drafts are made, and both go through normal approval", with "1. A
   reversing entry that cancels JE-..." and "2. A corrected copy with the debit changed from PKR 50,000.00 to PKR 45,000.00. On a two-line entry the
   other side follows so the copy balances...". Type the reason "Hand check: the subscription was 45,000", tick **Submit both for
   approval now** and press **Create correcting drafts**. Expected: the message "Correcting drafts created": "JE-A reverses the original and JE-B holds the
   corrected line. Both are waiting for the Director." with both numbers as links (JE-A is the reversal, JE-B the corrected copy). After
   the list refreshes (reload the page if it does not), the old row has a **lock** whose tooltip says "Already being corrected by JE-B". Window A: sign in as **ACV-0003** (the Director); open
   **Approvals** in the left menu. Expected: three ledger items made by Sana Malik: the 240,000 licence that was already waiting, and the two
   new ones, the reversal and the corrected copy; the copy's line starts **"Approve JE-A first"**. Open the **corrected copy** (JE-B): it has **no "Approve and post" button yet**: the server will not let the
   copy post before its original is cancelled (a program that calls the server directly gets `409 correction_needs_reversal`, "JE-A (the
   reversal of JE-...) must be approved first"). Open the **reversal** (JE-A) and press **Approve and post** (no confirm-again: 50,000 is
   not above 50,000). Expected: "JE-A posted". Back in **Approvals** the copy no longer says "first": open it and press **Approve and
   post** (45,000: no confirm-again). Now window B (Finance), **Spreadsheet**, **Period** "Last month", the same search: the original line has
   the grey struck-through status **Reversed** (hover: "Reversed by JE-A"). **Period** "This month" and search "Software and cloud": three
   lines, November's own subscription (Debit 50,000.00), the reversal's line (Credit 50,000.00, lock "A reversal cannot be
   corrected. Make a new entry") and the corrected copy's line (Debit 45,000.00, status Posted, hover on the status: "Corrects JE-..."),
   the last two dated today. Both new entries are dated TODAY, so October's figures do not change (October profit stays 215,000.00);
   November moves: expenses by **minus 50,000.00 plus 45,000.00 = minus 5,000.00**. The table in step 8 gives every figure that
   moved. (There is no way to approve the copy first on the screens: that is the point of the rule.)

**Import (Finance)**

5. Window B (Finance), **Spreadsheet**, **Import**. Expected: the dialog "Import entries" with the columns `ref, date, account,
   description, debit, credit, project`, "Accounts and projects are given by code, amounts are in PKR" and "Excel files are not read: save
   the sheet as CSV first", and the buttons **Choose file** and **Download the template**. (a) Choose `sample-import.csv`. Expected: the
   file name and "10 rows · 4 good rows in 2 of 5 entries · 6 rows need fixing"; a table of the rows (8 per page): rows 2, 3 (entry A1)
   and 8, 9 (A4) say **Ready**; rows 4 and 5 (A2) say "Entry A2: debits 42,000.00 do not equal credits 40,000.00"; row 6 (A3) says "Unknown
   account 5999" and row 7 says "Another line of this entry has an error"; rows 10 and 11 (A5) say "Same as entry A1 in this file (rows 2
   to 3)". The button at the bottom reads **Save 4 good rows as drafts**; the box "Also submit the saved drafts for approval" is
   unticked. Nothing is saved yet (look at **Ledger** in another tab if you like: no new entry). (b) Press **Save 4 good rows as drafts**.
   Expected: the message "2 draft entries created" with their numbers ("Submit them for approval from the ledger"), followed by a yellow
   message "3 entries were not saved" that lists A2, A3 and A5 with the first error of each (the same errors as in the preview). In **Spreadsheet**
   with **Status** "Draft": the lines of A1 (Internet top-up, 15,000.00, accounts 5300 and 1100) and A4 (Printer paper, 1,250.00: the
   quoted `"1,250.00"` was accepted), each with a pencil, next to the lines of the drafts you made in step 3 (9 lines in all if you made
   the optional three-line draft, 6 if not). Entry numbers follow the order of saving, so A4 may have the lower number.
   Nothing is posted and the books did not move. (c) Open **Import** and choose the same file again: A1 and A4 now say "Same as JE-..." (the
   entries just saved), and there is nothing good to save. (d) The "also submit" variant: make a second file `second-import.csv` with
   these three lines and import it with the box ticked:

   ```
   ref,date,account,description,debit,credit,project
   B1,2026-11-19,5200,Courier charges,9000.00,,
   B1,2026-11-19,1100,Courier charges,,9000.00,
   ```

   Expected: "1 draft entry submitted for approval"; in **Ledger** the entry is **Pending approval** and the Director sees it in **Approvals**
   (leave it; or approve it, it moves November expenses by 9,000.00). (e) Choose an **Excel file** (save any sheet as `.xlsx`; in the file
   box choose "All files"). Expected: a red box "<name>.xlsx can't be imported" and "This looks like an Excel file. Save it as CSV (UTF-8) first".
   Nothing is saved.

**Saved views (Finance, then the Director)**

6. Window B (Finance), **Spreadsheet**: **Period** "Last month", **Account group** "Expenses", drag the right edge of the **Description**
   header to make the column wider, then press the **Save view** icon (the disk, next to the search box). In the dialog "Save this
   view" type "October expenses by project", switch on **Share with finance and management** and press **Save view**. Expected: "View
   “October expenses by project” saved"; the **Saved view** box shows it as "October expenses by project (mine, shared)", and two more
   icons appear beside the disk: **Rename or share view** and **Delete view**. Choose "All lines in the books", then the new view again:
   the toolbar and the column width come back (the width part has not been clicked in a browser before: tell us if it does not). Try to
   save a second view with the same name: a red message "You already have a view named "October expenses by project"". Window A (the
   Director): **Spreadsheet**, open the **Saved view** box: "October expenses by project (shared by ACV-0010)" is in the list; choose it
   and the toolbar becomes Last month, Expenses. There is **no Rename and no Delete icon** for it (only the owner changes a view; the server
   answers `403 not_owner` to anybody else's PATCH or DELETE of a shared view and 404 for a private one). The Director can save a personal view of his own
   (not shared): Finance does not see it in its list.

**Export (Director; Finance cannot)**

7. Window B (Finance): **Spreadsheet** has **Import** but **no Export button**. In the same window open
   http://localhost:4000/api/v1/ledger/rows/export?from=2026-07-01&to=2026-11-24 . Expected: `{"statusCode":404,"code":"not_found","message":"Not found"}`.
   Window A (Director): **Spreadsheet** has an **Export** button and no Import button. Set **Period** "This finance year" and **Status** "In the
   books" (the defaults) and press **Export**. Expected: the dialog "Export Ledger spreadsheet": the row count (**70 rows before step 4's
   approvals, 74 after: the two new entries add four lines**), the single choice **CSV**, a preview line "Confidential, exported
   by ACV-0003 on <time>", and the note "Exports the toolbar filters; filters typed inside the grid are not applied. Amounts are in PKR."
   Press **Confirm and export**; in "Confirm it's you" enter your password and code. Expected: the message "Ledger spreadsheet exported"
   with the line **Confidential, exported by ACV-0003 on <day month year hh:mm> (Pakistan time)** and "Saved as
   `ledger-sheet-2026-07-01-<today>-CONFIDENTIAL.csv`. The export is logged." Open the file (Notepad, then Excel): **line 1 is that
   watermark** (in quotes in Notepad); line 2 is the header
   `date,entry,status,source,account_code,account,description,client_or_vendor,project,employee,currency,rate,debit,credit,base_debit,base_credit`;
   then one line per ledger line (as many as the dialog said), newest first; the amounts are **real numbers** (Excel right-aligns and
   sums them); the whole file is in **PKR** in `base_debit` and `base_credit` and has no USD wording; the USD invoice line says `USD` and rate `280.000000`
   in its own columns. In Excel the sum of `base_debit` equals the sum of `base_credit` and the totals bar of step 1 (**PKR 16,640,000.00
   before step 4's approvals; 16,735,000.00 after**). Optional: type the address of the export in the Director's window
   without having confirmed in the last 5 minutes: `{"statusCode":403,"code":"step_up_required",...}` (the screen always confirms first).

**The graphs (Director)**

8. Window A (Director): **Finance, Insights**. Expected: the page "Insights" ("Graphs drawn from the same ledger as the statements. Amounts
   are in PKR..."), a date-range box (default "Last 6 months"), the switch **PKR | USD** (on PKR), five cards, and six graphs. Choose **This
   finance year**. **The five cards** (short form, "PKR 3.5M"; hover for the exact figure; they do not depend on the range): **Cash in bank
   PKR 3,520,000.00**; **Revenue this month PKR 600,000.00**; **Expenses this month PKR 195,000.00**; **Profit this month PKR 405,000.00**;
   **Unpaid invoices PKR 2,800,000.00** ("5 invoices · 4 overdue"). The changes shown under them are against the same days of
   October: revenue **-52.0**, expenses **-17.0**, profit **-60.1** (these three depend on the day you look and are quoted for 24 November,
   before step 4's approvals; cash is against the end of October, +12.8).
   **The six graphs** for "This finance year" (hover a bar for the exact figure):

   | Graph | What it should show |
   |---|---|
   | Revenue vs expenses by month | July to November. Revenue 1,200,000 / 1,300,000 / 1,500,000 / 1,250,000 / 600,000. Expenses 950,000 / 1,030,000 / 950,000 / 1,035,000 / 195,000 |
   | Net profit trend | 250,000 / 270,000 / 550,000 / 215,000 / 405,000 (together 1,690,000) |
   | Cash balance over time | Month ends: 3,550,000 / 3,220,000 / 3,270,000 / 3,120,000 / 3,520,000 (the last is the Cash in bank card) |
   | Expense breakdown by category | Salary expense 3,200,000 (76.9 percent), Office expenses 545,000 (13.1), Software and subscriptions 415,000 (10.0): together 4,160,000 |
   | Unpaid invoices by age (as at today, counted from the invoice date) | 0 to 30 days 600,000; 31 to 60 days 700,000; 61 to 90 days 1,200,000; over 90 days 300,000: together 2,800,000 |
   | Profit by project | DEMO-WEB 3,370,000; DEMO-APP 2,315,000; and under the graph "Not tagged to a project: revenue 0, costs 3,995,000, profit −3,995,000" (together 1,690,000) |

   Switch the profit graph to **Client**: Lakeview Logistics 3,450,000; Northgate Retail 1,700,000; Harbor Analytics 700,000; not tagged to a
   client −4,160,000. **Click a bar and see what is behind it.** Click the **September revenue** bar: the side sheet "Revenue in ..." lists
   the two invoice lines, 800,000.00 and **700,000.00** (the USD invoice, shown in PKR), "2 lines · total PKR 1,500,000.00", and
   the amounts add up to that total. Click the **DEMO-WEB** bar: the lines add up to **PKR 3,370,000.00**. Click the **61 to 90 days**
   aging bar: the invoices that make up **1,200,000.00** (the 15 September invoice, 500,000 still open, and the USD invoice, 700,000),
   each opens its entry. Click the **Software and subscriptions** slice: lines adding to **415,000.00**. Click any line: its entry opens.
   **The USD view.** Press **USD**. Expected: the line "Shown in USD at PKR 280.000000 per USD (the rate saved on 20 Sep 2026). The
   books are in PKR: switch back to PKR for the exact figures", **Cash in bank USD 12,571.43**, **Unpaid invoices USD 10,000.00 (2,800,000
   divided by 280)** (hover a card for the exact figure), every graph in USD. Click the DEMO-WEB bar again: the heading shows the total in USD (**12,035.71**) "= PKR 3,370,000.00
   at PKR 280.000000 per USD", and says the lines below are in PKR so they add up exactly. Switch back to **PKR**: PKR is what opens by default.
   **The same numbers as the statements** (needs `m10` live). In the left menu open **Finance, Statements**, period "Finance year to date".
   Compare: the **Income statement**'s Net profit for the period **1,690,000.00** equals the sum of the five monthly profits and the
   profit-by-project bars plus the not tagged line (3,370,000 + 2,315,000 − 3,995,000); its Total operating expenses **(4,160,000.00)**, shown in brackets as a cost, equals
   the expense breakdown total; the **Balance sheet**'s bank account **3,520,000.00** equals the Cash in bank card and the last cash point;
   its Accounts receivable **2,800,000.00** equals the Unpaid invoices card; the report **Unpaid invoices by age** has the same four groups as the graph.
   **If you approved the correction pair in step 4**, these figures moved (everything dated October or earlier and every revenue figure is
   unchanged; the corrected entry's two new entries are dated today):

   | Figure | Before | After the pair |
   |---|---|---|
   | Expenses this month, and the November expense bar | 195,000 | 190,000 |
   | Profit this month, and the November profit | 405,000 | 410,000 |
   | Cash in bank, and the last cash point | 3,520,000 | 3,525,000 |
   | Software and subscriptions slice | 415,000 | 410,000 |
   | Total expenses of the finance year (breakdown, Income statement) | 4,160,000 | 4,155,000 |
   | Net profit of the finance year | 1,690,000 | 1,695,000 |
   | "Not tagged to a project" costs and profit | 3,995,000 and −3,995,000 | 3,990,000 and −3,990,000 |

   (The export of step 7 and the sheet's totals bar move too: +4 lines, +95,000.00 on each side.)

**Who is not allowed**

9. The Owner views and exports but cannot edit, import or correct. Window B: sign out, sign in as **ACV-0001** (Hamza Qureshi, the
   Owner). **Spreadsheet**: the page has an **Export** button and **no Import button**; a note under the grid says "View only. The finance
   person edits and imports entries; the Director approves them."; double-click a **Debit** cell: nothing opens for editing; hover the
   lock of a posted row: "Posted: read-only. The finance person makes corrections". The **Saved view** list shows the five built-in
   views and "October expenses by project (shared by ACV-0010)"; the Owner may save a personal view with the disk icon. **Export** works (confirm
   again): the first line says **exported by ACV-0001**. **Insights** shows the same cards and graphs as the Director. (The Director's page
   is the same in this respect: Export, no Import, no editing.)
10. The CTO cannot open either screen. Window B: sign out, sign in as **ACV-0004** (Omar Farooq, the CTO). The menu has **no Spreadsheet and
    no Insights**. Type http://localhost:3000/finance/sheet and http://localhost:3000/finance/insights in the address bar: a **"not found"**
    page each time, not "forbidden". Open http://localhost:4000/api/v1/ledger/rows?from=2026-07-01&to=2026-11-24 and
    http://localhost:4000/api/v1/insights/kpis : `{"statusCode":404,"code":"not_found","message":"Not found"}` both times. (Sales and a
    developer get the same; the test `m11-access` runs every route against every kind of caller.)

**The rules in the database, the tests, and starting over**

11. Optional, in psql on `aceva_dev`: `SELECT occurred_at, action, target_id FROM audit_log WHERE action LIKE 'finance.sheet.%' OR action IN
    ('finance.entry.correction_created', 'finance.entry.updated', 'sheet.exported') ORDER BY occurred_at;`. Expected, in order: the two draft
    edits of step 3 (`finance.entry.updated`, one per cell you changed), `finance.entry.correction_created` (target the number of the old
    subscription entry), the import `finance.sheet.imported` (twice, one per file), `finance.sheet.view_saved` (one per view you save: step 6
    twice, and the Owner's personal view of step 9), and one `sheet.exported` per file you exported (details: format csv, rows, currency
    PKR, never the data). A refused attempt (the Director renaming Finance's view, the duplicate name) writes no `finance.sheet.*` row. The refusals of steps 7 and 10 are `access.denied` rows. Then
    `SELECT number, status, corrects_id IS NOT NULL AS is_copy FROM journal_entries WHERE description LIKE 'Correction of %' OR description LIKE 'Reversal of %';`:
    the two entries of step 4, both `posted`, one with `is_copy` true. Try `UPDATE journal_entries SET description = 'x' WHERE description LIKE 'Correction of %';`:
    an error (a posted entry never changes).
12. With PostgreSQL and Redis running: `npm run build:contracts`, then `npm test -w backend -- m11-` (the twelve Module 11 database files:
    `m11-schema`, `m11-migration`, `m11-rows`, `m11-views`, `m11-export`, `m11-correction`, `m11-import`, `m11-insights`,
    `m11-insights-demo`, `m11-access`, `m11-payroll-hidden`, `m11-handcheck`). They use the approved disposable test database (`docs/SETUP.md`,
    "Test database guard"; rebuilt for every run) and send no real email; run them only when no other test run is going. `m11-insights-demo` loads the demo books and asserts the
    figures of step 8; `m11-handcheck` follows this whole check (steps 1 to 11) on the demo books through the real server, and reads the
    sample files out of the documents, so it fails when this text and the system disagree. Rule tests only (no database): from `backend/`,
    `npx vitest run --config vitest.unit.config.ts src/analysis`. The shared contracts and the money math: `npm test -w @aceva/contracts`.
13. To start the demo over: `npm run db:reset -w backend`, then `npm run db:seed -w backend` and the demo logins (`docs/SETUP.md`).

## Verification run for this build

**Before the merge** (on the separate branch; these are not figures of the merged code). Results reported by the build tasks (24 November 2026; nothing was committed; each result is the one in that task's own work log, the
logs numbered 30 to 39 of the Modules 10 to 12 build). The final gate of Modules 10 to 12 ran later, on 26 November 2026, after
Module 12: its figures are in `docs/M12-ACCEPTANCE.md`.

- **Contracts (log 30):** `sheet.ts` and `money-math.ts` with 25 + 153 new tests; 4 files, 304 tests, all pass; contracts type check 0 errors.
- **Rule tests, no database (logs 31, 32, 34 to 36):** the folder `backend/src/analysis`: 11 files, 592 tests, all pass (rows rules 95, edit
  rules 95, view rules 75, CSV 42, import rules 89, insights rules 67, aggregation rules 63, row query 10, edit lines 13, import file 39,
  rule error 4).
- **Module 11 database tests (logs 33 to 37, counts of the final run in log 43):** `m11-schema` 56, `m11-migration` 13 (on a populated
  database), `m11-rows` 52, `m11-views` 35, `m11-export` 27, `m11-correction` 65, `m11-import` 67, `m11-insights` 90, `m11-insights-demo` 17,
  `m11-access` 60 (the access matrix of every route against every kind of caller), `m11-payroll-hidden` 8 and `m11-handcheck` 45: 535
  tests in 12 files, all pass (the build tasks reported smaller counts for some of these files before the review fixes added tests).
- **Timing:** the commit of a 5,000-row import (2,500 entries) took 13.1, 14.7, 14.9 and 16.6 seconds in four runs (limit 30).
- **Mutation checks (the code made wrong on purpose, the tests must fail, then restored):** the schema (16 changes, all caught), the export
  recorder, the permission keys of the export route, the `%` and `_` escape, the 20,000 cap (page and export), rule S1, the owner check
  of views, the per-owner lock, the import re-validation, the import lock, the content check of uploads, the reversal order check, the
  atomic correction, the rounding note of a foreign-currency draft, the exchange gain classed as revenue, the not-tagged group, the exact drill total
  and the "as at" aging day. Each was caught.
- **Frontend (log 39):** type check 0 errors; lint 0 errors on the 14 files touched (one old warning in `http.ts`, not from this module);
  a scratch comparison of the money-math copy with the contracts file: 315,549 checks, 0 failures (and a mutation of the rounding gave 3,078 failures).
  The frontend has no test runner.
- **Final checks (log 43, 24 and 25 November 2026, before Module 12):** backend, frontend and contracts type checks 0 errors; contracts tests
  4 files, 306 tests, all pass; lint of the whole of both packages: backend 0 errors and 0 warnings, frontend 0 errors and the 9 old warnings
  (none in a Module 10 or 11 file); the pure backend suite 89 files, 2,473 tests, 2,472 pass (the only failure is the Windows `EPERM` unlink
  of `local-file-storage`); the whole database suite (`vitest.db.config.mts`, no filter) 150 files, 4,241 tests, 4,239 pass in 1,974 seconds,
  the 2 failures being the same kind of Windows `EPERM` unlink (`local-file-storage` and the profile photo replace test of
  `m3-documents`). `m11-handcheck` (45 tests, written after that run started) follows steps 1 to 11 of the hand check through the real
  server; its first run found the wrong parts of this document (the Approvals list has three items, the commit also shows a "not saved"
  warning, the statement shows the expenses in brackets, the count of test files), all corrected above. Last run of
  `test/m11- test/demo-seed.test.ts test/m10-`: 23 files, 1,033 tests, all pass (482 seconds).
- **Not run:** the browser tests, any click-through of the screens (the hand check above is the first), the frontend production build,
  and any result of the independent security review of Module 11 (none was in the logs read for this document).
