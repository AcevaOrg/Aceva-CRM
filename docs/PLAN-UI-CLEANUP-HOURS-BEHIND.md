# Plan: cleaner screens and "Hours Behind" cards

Status: **waiting for your approval. Nothing has been built.** Branch: `ui-cleanup-hours-behind`. Written 29 December 2026.

## Summary

**Verdict: FEASIBLE.** The data the hours cards need is already stored. No database change, paid service or new library. The text cleanup is straightforward but large: about 715 places in 140 files to check.

You will get:
1. Three cards on My attendance: **Weekly hours behind**, **Monthly hours behind**, **Total hours this month**.
2. Less text on every screen. Warnings and useful facts stay.

**Please answer before we build** (details under Open questions):

| # | Question | My recommendation |
|---|---|---|
| 1 | Show today's not-yet-worked hours as "left today" instead of "behind"? | Yes |
| 2 | When someone is ahead, show "0h behind" plus "Ahead by ..."? | Yes |
| 3 | Should managers and the Director see "Behind" for each person in the Team table? | Yes |
| 4 | Delete removed help completely, including the "How attendance works" box? | Yes |
| 5 | Keep the grey example text inside input boxes? | Yes |

**Please note:** with the current setting of 7 hours a day, a full Monday-Friday week is **35h**, not the 40h in your example. For 40h, set "Regular hours per day" to 8h in Settings. That also changes where additional hours start.

## Goal

Remove unneeded explanations from every screen without losing anything a person needs. Show each employee clearly how far behind they are this week and this month, and how many hours they have worked this month.

## Assumptions

- One company-wide work schedule. Nobody has personal daily hours.
- The cards appear for everyone who has the My attendance screen.
- Approved leave lowers the required hours (half day = half), paid or unpaid. Leave still waiting for approval does not.
- Week = Monday to Sunday. Month = calendar month. Both follow the attendance day, which changes at 12:00 noon Pakistan time (1:00 AM Monday is still Sunday).
- "HR" means the Director (there is no separate HR role).
- The cleanup changes wording only. No feature or permission changes. Demo mode uses the same screens, so it is covered.

## Open questions

**1. Today.** Example: it is Wednesday, Tuesday was 2h short, and 3h of today's 7h are done.

| Choice | What the weekly card says |
|---|---|
| A (recommended) | Required 21h, Worked 15h, **Behind 2h**, Left today 4h |
| B | **Behind 6h**. Everyone would look 7h behind from noon until they start at 7 PM |
| C | Today is not counted until it ends. This goes against "on Wednesday the target is Mon-Wed" |

With A, today's shortfall becomes "behind" when the attendance day ends (12:00 noon next day), the same moment the app already decides "absent".

**2. Ahead.** "0h behind" plus "Ahead by 1h" (recommended), or only "0h behind".

**3. Team view.** Add a "Behind (month)" column to Team, Month summary. Only people who can already see those hours would see it.

**4. Removed help.** Delete it (recommended) or move some behind a small "?" button. If the "How attendance works" box goes, the important facts stay elsewhere: the late cut-off on the Late days card, the automatic check-out warning on the check-in card (shown while checked in), and the noon rule on Corrections.

**5. Grey example text.** You asked for it earlier and a test enforces it. Recommended: keep.

## Feasibility verdict

**FEASIBLE.**

- Already there: stored hours per day, sessions (for the one running now), schedule history, holidays, approved leave, joining and last working dates.
- Missing: nothing calculates "required" or "behind". No Hours Behind cards exist today; the current cards show Worked, Regular and Additional.
- To build: one calculation, one read-only address (`GET /attendance/me/hours`), three cards.
- No API keys, third-party approvals, hardware or new data.

## Risks and mitigations

| Risk | What we do |
|---|---|
| A warning, legal, security or permission notice is removed by mistake | Written rules; you approve the list; every slice ends with a before/after list |
| Tests check sentences we remove. Some browser tests already fail on main, which could hide new breakage | Slice 0 records failures before any change. Each slice updates its own tests. No test is deleted |
| Hours figures wrong or confusing (leave, holiday, schedule change, night shift, today) | One shared calculation; the examples below become its tests |
| The 60-second card refresh counts as "activity", so automatic check-out and sign-out stop working | Mark the new address as not counting as activity, and test that mark |
| 8 GB machine, PC sleeping mid-run, some tests failing between 00:00 and 02:00 Pakistan time | One heavy command at a time; rerun outside that window |

## Scope

**Must**
- The calculation, the address, three cards, demo mode.
- Text cleanup of all modules following the approved list.
- Tests updated.

**Should**
- "Behind (month)" column in the Team view (only if question 3 is yes).
- A test that fails if build notes such as "plan §6" or "decision D13" appear on screen.

**Could** (not planned): "?" help button, a Behind card on Home, a history of past weeks.

**Not included:** pay cuts or notifications for being behind, database changes, changing the schedule.

## Part A: Hours Behind design

### How the numbers are counted

- **Required for one day** = the regular hours per day of the schedule in force that day. It applies only on a working weekday that is not a public holiday, while the person is employed. Approved leave is taken off.
- **Required (week or month)** = the sum from the start of the period up to and including today.
- **Worked** = all time worked in those days (regular and additional, weekends and holidays too) plus the session running now.
- **Gap** = Required minus Worked.
  - Gap zero or less: behind 0, left today 0, ahead = Worked minus Required.
  - Otherwise: left today = the smaller of Gap and (today's required minus today's worked, never below 0). Behind = Gap minus left today.
- The total is net: extra hours on one day make up missing hours on another.

### What the screen shows

My attendance, directly under the check-in card:

| Card | Large figure | Small lines |
|---|---|---|
| Weekly hours behind | Behind | "Required 21h · Worked 15h", "Left today 4h" or "Ahead by 1h", the week's dates |
| Monthly hours behind | Behind | The same for the month |
| Total hours this month | Worked | Month name |

- These always show the current week and month, whichever month the calendar below shows.
- The old "Worked" card goes (repeated information). The selected month's total moves to the "Hours by day" heading, so past months keep it.
- Regular, Additional and Checked out automatically stay.
- The cards refresh after check-in or check-out, and every 60 seconds.
- Colour is never the only signal; the words say behind or ahead.
- No schedule set: the cards say "No work schedule set" instead of a figure.

### Address and data

`GET /attendance/me/hours`, permission `attendance.self`. It returns only your own figures and accepts no employee id.

A new address because `/attendance/today` is loaded by every page every minute, and `/attendance/me` covers one month only (a week can cross two months).

```
{ date, serverTime, scheduleSet,
  week:  { from, to, requiredMinutes, workedMinutes, behindMinutes, leftTodayMinutes, aheadMinutes },
  month: { same fields } }
```

`date` is the same attendance day `/attendance/today` reports. The calculation is a plain function in `packages/contracts/src`, used by both the server and demo mode. The server only reads, so locked months work too.

### Who sees what

- Own cards: each person, for themselves.
- Team column (if approved): existing `attendance.view_team`, people below you only. A past month is compared with the whole month. The current month shows the same figure the employee sees.

### Edge cases

| Case | Behaviour |
|---|---|
| Joined or left during the period | Only employed days are required and counted |
| Schedule changes mid-month | Each day uses its own schedule |
| Weekend or holiday | Nothing required; work done still counts |
| Holiday added or removed later, correction approved | Figures are recalculated, including past days. Waiting corrections do not count |
| Automatic check-out | The figure can go **down**, because idle time is removed |
| 12-hour sign-in limit | The sign-in ends; the work session continues if the person is back within 30 minutes, otherwise it closes at last activity |
| Forgot to check in, or an old day with no check-out | Counts 0 until corrected |
| Attendance first used partway through a month | Earlier working days may count as not worked |

## Part B: text cleanup

### Rules

| Decision | Applies to |
|---|---|
| **KEEP** | Money or legal effect; what an action does when it cannot easily be undone; errors and input limits (file size, type, minimum length); why you cannot do something (view only, who can); security and privacy (what is recorded, who sees it); what to do next on an empty screen; what a number means (unit, what is counted); headings, labels, button text, example text in boxes, screen-reader names |
| **REMOVE** | Repeats the title; explains an obvious action; refers to the build plan ("plan §6", "spec §14", "decision D13", "Module 8"); says the same thing twice; small line under a number that repeats its label; pop-up second line that repeats the first |
| **SHORTEN** | Everything else worth keeping: one sentence, at most 90 characters (legal and security may be longer) |

Builder notes: when in doubt, keep and list it for the owner. Do not touch `aria-label`, `sr-only`, dialog titles or table headings. If a pop-up loses its description, set `aria-describedby={undefined}` on its `DialogContent` to avoid an accessibility warning.

### Screen by screen

This covers each screen's heading text and the main explanations. It does not quote all of the roughly 715 candidate places; the rest follow the rules above, and each slice ends with a full before/after list. Counts are candidates, not removals.

**Pop-ups and messages (all screens)**

| Item | Decision |
|---|---|
| Reason pop-up "A reason is required. It is saved with the change and in the audit log." | SHORTEN: "Saved in the audit log." |
| Export pop-up watermark and audit notices; confidential badge tooltips | KEEP (security) |
| Success messages with a second line "Logged in the audit trail." | REMOVE |
| Success messages saying what happens next | KEEP |

**Home (8)**

| Item | Decision |
|---|---|
| Line under the greeting, one per role ("Your tasks, attendance and leave for today.") | REMOVE |
| View-only notes on widgets | SHORTEN |

**Attendance and Leave (39)**

| Screen | Remove | Shorten | Keep |
|---|---|---|---|
| Attendance heading | "Check in and out at any time, see your sessions..." | | |
| My attendance | "How attendance works" box; "Click a day to see its details..."; "Hours by day" paragraph; hints "approved leave", "closed sessions this month", "the regular hours of each day" | | Working-day count, late cut-off, absent count, "after 30 minutes without activity", "information only" |
| Check-in card | | | All of it |
| Team | "Today" and "Month summary" paragraphs | Weekend/holiday banner | Column names, tooltips |
| Corrections | | "The Director approves; the CEO / Founder / Owner approves the Director's own." and "Open a day in My attendance. 12:00 AM to 11:59 AM means the next morning." | Empty-screen next steps |
| Leave | "Request time off, see your balance and who's away." | Approval order: "Manager first, then the Director for Development. The Director's own goes to the CEO." | "Waiting requests are held from your balance"; "Weekends and public holidays aren't counted."; clash information |

**Tasks and Approvals (28)**

| Item | Decision |
|---|---|
| Tasks heading ("Everything assigned to you, by deadline." and other views) | REMOVE |
| Assign task "One owner, a size and a deadline..." | SHORTEN: "You can assign only to people below you." |
| "XL tasks must be split"; "The requester sees this reason." | KEEP |
| Task board drag instructions | SHORTEN |
| Approvals heading "Everything waiting for your decision..." | REMOVE |
| Approvals heading for the CEO "You see every approval..." | SHORTEN: "The Director decides. Your own sign-offs are listed first." |

**People, Access, Sign-in, My account (78)**

| Item | Decision |
|---|---|
| Directory "Everyone at Aceva. Basic details are visible..." | SHORTEN: "Personal and pay details are limited by reporting line." |
| Add employee "The system creates the Emp-ID and emails..." | SHORTEN: "A welcome email with a password link is sent." |
| Accounts, organisation and departments headings | SHORTEN, keeping "View only: the Director ..." |
| "Emp-ID ... never reused"; hints "people still with the company", "have signed in" | REMOVE |
| "The Director must authorize the level and reporting line"; offboard and reset two-step effects; "Pay details are added by the Director." | KEEP |
| "Use your Emp-ID and password."; My account heading paragraph | REMOVE |
| Sign-in security rules; "What the system records" | KEEP |

**Sales (90)**

| Item | Decision |
|---|---|
| Leads and Targets heading paragraphs; "Every commission line." / "Your own commission lines." | REMOVE |
| My sales day | SHORTEN: date and "Tool numbers update every 15 to 30 minutes." |
| Pipeline | SHORTEN: "Lost needs a reason. Won needs the Director's confirmation." |
| Reports | SHORTEN: "Updated every night." |
| Lead you cannot open | SHORTEN: "View only. Ask the owner or the Director for access." |
| Hints under numbers that repeat the label | REMOVE |
| "Only you, the Director and the CEO can read notes"; "blocked from every future sequence. This can't be undone"; empty-screen next steps | KEEP |

**Billing and Subscriptions (75)**

| Item | Decision |
|---|---|
| Heading paragraphs on Billing, Invoice editor, Subscriptions | REMOVE |
| "Only what is filled in here is printed. Nothing is made up." | SHORTEN: "Only filled-in fields are printed." |
| "No sales tax is added to invoices (decision D13)." | SHORTEN: drop "(decision D13)" |
| "Nothing is sent to the client until it is approved."; "Never printed on the invoice..."; "Never store a card number here"; payment and cancel effects | KEEP |
| "14 days and account 4100 are development defaults, not confirmed accounting policy." | KEEP until you confirm the real values |

**Finance books (52)**

| Item | Decision |
|---|---|
| Bills and Daily records "... Nothing here goes into the ledger by itself." | SHORTEN: "Not posted to the ledger automatically." |
| General ledger "Journal entries, typed in by hand..." | SHORTEN: "Debits and credits must be equal to finalize." |
| Statements "Prepared by the Finance Manager..." | SHORTEN: "The general ledger is for reference only." |
| Insights "From the finalized financial statements only..." | SHORTEN: "From finalized statements only. Amounts in PKR." |
| Edit, delete and lock warnings | KEEP |

**Ledger, Statements, Analysis (79)**

| Item | Decision |
|---|---|
| Journal "Every money entry, saved once..." | SHORTEN: "Posted entries are never edited." |
| Vendor bills | SHORTEN: "Every bill and payment goes through approval." |
| Daily expenses | SHORTEN: "Record the month once; the total goes into your accounts." |
| Close month | SHORTEN: "Closing locks the month. The Director approves." |
| Entry form | SHORTEN: "Debits must equal credits to finalize." |
| Statements, Graphs | SHORTEN: "Built from posted entries, in PKR." / "Amounts in PKR." |
| Spreadsheet | SHORTEN: "Amounts in PKR. Editing a posted row creates a correcting draft." |
| "plan §13" style references | REMOVE |
| Reopen and lock warnings; "Nothing is posted: good entries are saved as drafts" | KEEP |

**Payroll and Performance (53)**

| Item | Decision |
|---|---|
| Payroll heading | SHORTEN: "Net = salary - advance - income tax - other deductions." |
| My payslips | SHORTEN: "Visible to you, Finance, the Director and the CEO. Appears once the month is locked." |
| Open month, lock, remove line effects; "... change fixed salaries, never their own." | KEEP |
| Performance | SHORTEN: "Scores come from reviewed tasks and attendance." |
| Scorecard "Your monthly results. You can acknowledge..." | REMOVE |
| Rating disputes | SHORTEN: "The level above the reviewer decides disputes." |
| Fairness facts ("Cancelled tasks don't count...") | KEEP, shortened |

**Settings (most of the 109 in the system area)**

| Item | Decision |
|---|---|
| Page heading | SHORTEN: "Changes are saved in the audit log." |
| One-line text under each section name in the Settings list | REMOVE, except "Approval rules" (SHORTEN: who approves) |
| Long paragraphs in Attendance, Work, Control and Finance sections | SHORTEN |
| "(plan §...)", "(spec §14)", "Module 15.x" | REMOVE |
| "Past days keep the schedule they had"; "applies to new tasks only"; "Nothing deletes them today"; finance "Not saved yet..." warning; Companies Act retention; "View only..." | KEEP |

**Audit, Notifications, Backups, Activity, Integrations (59 plus the rest of the system area)**

| Item | Decision |
|---|---|
| Audit and Notifications heading paragraphs | REMOVE |
| "Nobody can edit or delete this log..."; backup warnings; "Approvals and security alerts can't be turned off"; what the tracking tools record | KEEP |
| Activity heading | SHORTEN: "Tracking data cannot be edited or deleted." |
| Tool health heading | SHORTEN: "Read-only. Syncs every 15 to 30 minutes." |
| Connect steps: key storage, mailboxes, user linking | SHORTEN: "Encrypted. Only the last 4 characters are shown again." / "Only sender, receiver, date and subject are read." / "Activity from unlinked users isn't counted." |
| "Aceva never sends emails or changes anything inside the tool..." | KEEP (privacy) |

**Messages, Meetings, Announcements (45)**

| Item | Decision |
|---|---|
| Announcements and Meetings heading paragraphs; "Calendar integration can be added if the Director approves" | REMOVE |
| Messages heading | SHORTEN: "Only people in a conversation can read it." |
| Channel management | SHORTEN: "Messages stay private to channel members." |
| "New members never see earlier history"; how long files are kept; virus check; delete and archive effects | KEEP |

## Acceptance criteria

### Hours cards

Given a 7h schedule, Monday-Friday. Viewed on Wednesday unless stated. These are the calculation tests.

| # | Given | Then (weekly) |
|---|---|---|
| H1 | Mon 7h, Tue 5h, Wed 3h so far | Required 21h, Worked 15h, Behind 2h, Left today 4h |
| H2 | Same, viewed Thursday before starting | Required 28h, Worked 15h, Behind 6h, Left today 7h |
| H3 | Viewed Saturday after noon, 32h worked | Required 35h, Behind 3h, Left today 0 |
| H4 | Mon 9h, Tue 8h, Wed 5h | Behind 0, Left today 0, Ahead 1h |
| H5 | Tuesday is a holiday; Mon 7h, Wed 7h | Required 14h, Behind 0 |
| H6 | Tuesday leave: approved full / approved half / waiting | Required 14h / 17h 30m / 21h |
| H7 | Person joined on Wednesday | Required 7h |
| H8 | Schedule is 8h from Wednesday | Required 22h |
| H9 | 35h done Mon-Fri, then 3h on Saturday | Worked 38h, Required 35h, Ahead 3h |
| H10 | 1:00 AM on a Monday | The previous week is shown |
| H11 | Week 28 Dec - 3 Jan, viewed 1 Jan | Week counts both years' days; month counts January only |
| H12 | A session has been running 2h | Worked includes it; the same after check-out |

- H13: A signed-out request gets 401. A signed-in request returns only own figures; adding `?empId=` changes nothing.
- H14: The new address is marked as not counting as activity (unit test).
- H15: My attendance shows three cards with exactly the names above. When not ahead, Required minus Worked equals Behind plus Left today.
- H16: With no schedule, the cards say "No work schedule set".
- H17: Demo mode shows the same three cards.
- H18: "Total hours this month" equals the current month's stored hours plus the running session.
- Team column, if approved: it matches the employee's own current-month figure; only people below the viewer appear; without `attendance.view_team` the request is refused (403).

### Text cleanup

- C1: Every REMOVE item on the approved list is gone.
- C2: Every KEEP item is still there.
- C3: Every SHORTEN item is one sentence of at most 90 characters (legal and security excepted).
- C4: No button, heading, field label, example text or screen-reader name changed.
- C5: No screen shows "plan §", "spec §" or "decision D" followed by a number.
- C6: Every screen of a cleaned module opens without "Something went wrong" and without new pop-up warnings in the browser console.
- C7: No test is deleted or skipped. A check for a removed sentence becomes a check for that screen's heading or main action.
- C8: Each slice hands over a before/after list of every changed text.

## Build slices

Build one at a time, in this order. S = small, M = about a day at most.

**Checks for every text slice (4-15):** `npm run typecheck`, `npm run lint`, `npm run test -w aceva-digital-system-web`, the browser tests named in the slice (one at a time), and a click-through of the changed screens. If a browser test already failed in Slice 0, check that screen by hand and say so.

- [x] **0. Baseline (S).** No code changes. Run `npm run typecheck`, `npm run lint`, `npm run test -w @aceva/contracts`, `npm run test -w aceva-digital-system-web`, the attendance database tests and browser tests through the wrapper. Record what fails here. Known earlier: `m3`, `m9`, `m10`, `m11`, `m13-live` failed on main on 23 December; `m14-collab` and `m14-review` need a virus scanner that is not installed. Result (29 December, on main 3a03303): contracts 666/666, typecheck 0, lint 0 errors and 12 warnings, frontend 463/465 (`live-identity` and `sales/approvals` time out under load and pass alone). Browser failures already on main: the five above.
- [x] **1. Weekly card, end to end (M).** Calculation, address, one card, demo mode (H1-H5, H13-H17).
  - Files: `packages/contracts/src/attendance.ts`, new `attendance-hours.ts` and its test, `index.ts`; `backend/src/attendance/attendance.controller.ts` and `attendance.service.ts`; new `backend/test/m7-hours-behind.test.ts`; `frontend/src/features/attendance/` (`api.ts`, `live-api.ts`, `hooks.ts`, new card component, `my-attendance.tsx`).
  - Verify: `npm run build:contracts`, `npm run test -w @aceva/contracts`, `npm run typecheck`; from `backend/`, `npx vitest run test/m7-hours-behind.test.ts` through the wrapper.
  - Done 29 Dec (slices 1 and 2 built together). `npm run build:contracts` OK; `npx vitest run src/attendance-hours.test.ts` 23 passed; `npm run test -w @aceva/contracts` 13 files, 689 passed. Backend `npx tsc --noEmit` OK; `npx vitest run -c vitest.unit.config.ts src/attendance/attendance-polled-routes.test.ts src/attendance/attendance-rules.test.ts src/attendance/attendance-sessions.test.ts` 55 passed (H14); wrapper `m7-hours-behind.test.ts` 11 passed. Frontend `npx tsc --noEmit -p tsconfig.json` OK, `npx vitest run src/features/attendance/hours-behind.test.ts` 11 passed, `npx eslint` on the changed files clean. `npm run build -w backend` OK.
- [x] **2. Monthly and total cards, all edge cases (M).** Leave, joining, schedule change, month boundary, running session; move the "Worked" total (H6-H12, H18).
  - Files: the same ones, plus `e2e/m7-live.spec.ts`.
  - Verify: as slice 1, plus the `m7-live` browser test.
  - Done 29 Dec with slice 1 (same checks; H6-H12 in the contracts test, H18 in the database test). The "Worked" card is gone; the selected month's total sits next to the "Hours by day" heading. `e2e/m7-live.spec.ts` has a new check for the three cards; the browser test was NOT run here (run centrally).
- [x] **3. Team "Behind" column (S, only if question 3 is yes).**
  - Files: contracts `attendance.ts`, `attendance.service.ts`, `team-attendance.tsx`, demo `api.ts`, database test.
  - Verify: database test (matching figure, scope, 403) through the wrapper; `npm run typecheck`.
  - Done 29 Dec. "Behind (month)" column in Team, Month summary (demo mode too). Wrapper `m7-hours-behind.test.ts` 11 passed (matching figure while a session runs, people below only, past month in full, 403); existing `m7-settings-summary.test.ts` 9 passed; backend and frontend type checks OK.
- [x] **4. Pop-ups and messages, Attendance and Leave (M).** Files: `components/shared/dialogs.tsx`, `features/attendance/`. Tests: `check-in`, `sessions`, `late-in-hours` unit tests (their sentences should stay); browser `m6-live`, `m7-live`. Result: 14 removed (incl. the "How attendance works" box), 8 shortened, 12 listed; no test change needed; unit tests, tsc, eslint pass; browser tests not run (`docs/ui-cleanup/slice-4.md`).
- [x] **5. Home, Tasks, Approvals (S).** Files: `features/home`, `features/tasks`, `features/approvals`. Tests: approvals `server-inbox` unit test; browser `m2-live`, `m5-live`. Result: 10 removed, 6 shortened, 6 listed; m12-system-live 347 and 380 (Home text) updated; unit tests, tsc, eslint pass; browser tests not run (`docs/ui-cleanup/slice-5.md`).
- [x] **6. People, Access, Sign-in, My account (M).** Files: `features/people`, `features/access`, `features/auth`. Browser: `m1-live` (line 69), `m3-live` (121, 125, 382). Result: 18 removed, 11 shortened, 11 listed; the checked sentences are unchanged, no test change needed; unit tests, tsc, eslint pass (sales `approvals.test.ts` times out at 30 s on the busy machine, passes with a longer timeout); browser tests not run (`docs/ui-cleanup/slice-6.md`).
- [x] **7. Sales (M).** Files: `features/sales`. Tests: `commission-live`, `live-api`, `logic` unit tests; browser `m15-live` (181, 231, 482, 486). Result: 14 removed, 9 shortened, 9 listed; m15-live 482 and 486 updated; unit tests, tsc, eslint pass (same `approvals.test.ts` timeout note); browser tests not run (`docs/ui-cleanup/slice-7.md`).
- [x] **8. Billing and Subscriptions (M).** Files: `features/billing`. Tests: `billing/live-api.test.ts` (reads two invoice source files); browser `m13-live` (47, 54), `costing-and-popups`. Result: 10 removed, 2 shortened, 10 listed; m13-live 47 updated; unit tests, tsc, eslint pass; browser tests not run (`docs/ui-cleanup/slice-8.md`).
- [x] **9. Finance books (M).** Files: `features/finance`. Browser: `all-modules-smoke`, plus a careful click-through (no dedicated browser test found). Result: 3 removed, 4 shortened, 7 listed; no test change needed; tsc, eslint pass; `all-modules-smoke` and click-through not run (`docs/ui-cleanup/slice-9.md`).
- [x] **10. Ledger, Statements, Analysis (M).** Files: `features/ledger`, `features/statements`, `features/analysis`. Tests: ledger unit tests; browser `m10-live`, `m11-live` (136, 149, 195-223, 338). Result: 8 removed, 41 shortened, 3 listed; m10-live and m11-live updated; unit tests, tsc, eslint pass; browser tests not run (`docs/ui-cleanup/slice-10.md`).
- [x] **11. Payroll and Performance (M).** Files: `features/payroll`, `features/performance`. Tests: payroll `logic` unit test; browser `m8-live`. Result: 1 removed, 22 shortened, 7 listed; no test reads these lines; unit tests, tsc, eslint pass; browser tests not run (`docs/ui-cleanup/slice-11.md`).
- [x] **12. Settings (M).** Files: `features/system/` settings components and `logic.ts`. Tests: `settings-forms` unit test; browser `m9-live` (105), `m12-system-live` (263, 277, 380), `account-roles-live` (47). Result: 22 removed, 35 shortened, 10 listed; long-shift warning kept; m12-system-live 265 updated; unit tests, tsc, eslint pass; browser tests not run (`docs/ui-cleanup/slice-12.md`).
- [x] **13. Audit, Notifications, Backups, Activity, Integrations (M).** Files: the rest of `features/system`, `features/activity`, `features/integrations`. Tests: activity `timeline-view` unit test; browser `m12-live` (72), `m12-system-live` (153, 307, 313), `costing-and-popups`. Result: 4 removed, 19 shortened, 7 listed; no test change needed; unit tests, tsc, eslint pass; browser tests not run (`docs/ui-cleanup/slice-13.md`).
- [x] **14. Messages, Meetings, Announcements (S).** Files: `features/comms`. Tests: `comms/logic.test.ts`; browser `m14-collab` (113, 302), `m14-review` (66-79, 123). Result: 6 removed, 5 shortened, 5 listed; no test change needed; unit tests, tsc, eslint pass; browser tests not run (`docs/ui-cleanup/slice-14.md`).
- [x] **15. Final sweep (S).** Add the build-notes guard test (C5), search for leftovers, run all checks and `all-modules-smoke`, compare test counts with Slice 0. Result (30 December): guard test `frontend/src/lib/no-build-notes.test.ts` added and passing; leftovers fixed (demo seed notes, an invoice print note). Contracts 689 (666 + 23 new), backend unit 4474, frontend tests pass (465 before, plus 14 new), typecheck 0, lint 0 errors / 12 warnings, backend build passes. Attendance and payroll database tests 235/235, hours tests 12/12 after the review fixes. Browser: m1, m2, m6, m7 (new cards test), m8, m12, m12-system, m14, m15, account roles, `all-modules-smoke` pass; m3, m9, m10, m11, m13 fail as on main; `costing-and-popups` (an out-of-hours sign-in alert covers the pop-up at night) and `m5-live` (timeouts on the busy PC) still to pass in daytime. Code review (7 warnings), security review (SHIP) and verifier findings fixed.
- [x] **16. Text in cards (S, owner request 30 December).** Small lines under card figures and card descriptions that only explain the card's own name are removed; figures, dates, rates and warnings stay. The Hours Behind cards keep "Required · Worked" and "Left today" / "Ahead by" and drop the date range and month name. Result: 43 stat-card lines (39 on other cards, 4 on the Hours Behind cards) and 16 card descriptions removed or shortened; frontend tsc 0, eslint 0 errors, frontend tests 479/479; browser tests not re-run (`docs/ui-cleanup/slice-16.md`).
- [x] **17. Second whole-app sweep of sections and cards (M, owner request 30 December).** Same rules as slices 4-16, in three parts: 17-a Settings, sign-in, access, approvals, home, tasks, statements (33 removed, 33 shortened); 17-b Sales, integrations, messages, performance, activity (23 removed, 24 shortened); 17-c Billing, finance, ledger, payroll, people, attendance, analysis, shared components (43 removed, 41 shortened), plus one untrue offboarding line corrected. No test changed. Frontend tsc 0, lint 0 errors / 12 warnings (as before), frontend tests 479/479; browser tests not re-run (`docs/ui-cleanup/slice-17-a.md`, `-b.md`, `-c.md`).

## Working rules

- Database tests run **only** on the local disposable `aceva_m15_test` database, through the wrapper script that refuses anything else. Never run backend tests (including plain `npm test`) without it: `backend/.env` points at the live database.
- Never touch the live Supabase database.
- Never push `main` or `deploy/test-site`; both deploy automatically. Work only on `ui-cleanup-hours-behind`.
- One heavy command at a time on the 8 GB machine.
- Before writing frontend code, read the relevant Next.js guide as `frontend/AGENTS.md` requires.

## Definition of done

- Every approved slice is ticked, with a verifier PASS and a code review.
- Type check, lint, contracts, frontend and attendance database tests pass. Browser tests are no worse than in Slice 0.
- The security check has run (the new address reads personal attendance data).
- Demo mode works.
- You have looked at the screens and accepted them.
- Nothing has been pushed to `main`.
