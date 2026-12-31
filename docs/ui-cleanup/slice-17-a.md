# Slice 17-a: second text sweep (system, auth, access, approvals, home, tasks, statements)

Owner request, 30 December: "in the whole CRM, wherever there is unnecessary and unwanted text, either in sections or cards, remove it."
The Part B rules of docs/PLAN-UI-CLEANUP-HOURS-BEHIND.md still apply. Line numbers are after the change.

Counts: removed 33, shortened 33.

| Folder | Removed | Shortened |
|---|---|---|
| system | 12 | 16 |
| auth | 8 | 3 |
| access | 4 | 4 |
| approvals | 1 | 2 |
| home | 0 | 3 |
| tasks | 6 | 5 |
| statements | 2 | 0 |

(The auth-frame marketing lines count as 3 and the two two-factor toasts as 2.)

## system

| File:line | Change | Before | After |
|---|---|---|---|
| system/components/settings-screen.tsx:82 | REMOVED | PageHeader `description="Changes are saved in the audit log."` (the reason pop-up says this when you save) | (none) |
| system/logic.ts:68 | REMOVED | Approval rules section line "The Director approves entries; the Owner approves only the Director's own." (the two level cards below say the same) | (none) |
| system/components/settings-finance-live.tsx:119 | SHORTENED | hint "Reported to the Owner, who only views. Now PKR 500K." | "Now PKR 500K." (the amount stays) |
| system/components/settings-finance-live.tsx:122 | SHORTENED | "Nobody approves their own entry. An entry the Director made goes one level up, to the Owner." | "Nobody approves their own entry." (the Level 1 card already says the Owner approves the Director's entries) |
| system/components/settings-finance-live.tsx:154 | SHORTENED | hint "Pakistan's normal tax year runs from 1 July to 30 June. The accountant confirms." | "Pakistan's tax year runs from 1 July to 30 June." |
| system/components/settings-sections-control.tsx:154 | SHORTENED | same hint (demo form) | "Pakistan's tax year runs from 1 July to 30 June." |
| system/components/settings-sections-control.tsx:97 | REMOVED | Main currency hint "All statements are kept in PKR." (the badge says PKR) | (none) |
| system/components/settings-sections-control.tsx:66 | SHORTENED | hint "Regardless of amount. View only; the Director approves." | "Regardless of amount." (the row above already says the Director approves) |
| system/components/settings-sections-control.tsx:166 | REMOVED | Statement layout hint "So the PDFs match what the auditor expects." | (none) |
| system/components/settings-sections-control.tsx:203 | REMOVED | Maximum session hint "Signed out after this time in any case." (repeats the label) | (none) |
| system/components/settings-currencies-live.tsx:16 | REMOVED | Main currency hint "All statements are kept in PKR." | (none) |
| system/components/settings-alerts-live.tsx:85 | SHORTENED | "When one of these happens, the Director and the CTO get an alert and an email." | "The Director and the CTO get an alert and an email." |
| system/components/settings-alerts-live.tsx:100 | SHORTENED | Large download hint "Finance or employee data downloaded in one go." | "Finance or employee data." |
| system/components/settings-attendance-live.tsx:236 | SHORTENED | Office-only check-in hint "Only from the office network; offices without networks (Remote) aren't restricted." | "Offices without a network (Remote) aren't restricted." |
| system/components/settings-attendance-live.tsx:~449 | REMOVED | Leave types: "The Director approves leave, the CEO the Director's own; nobody approves their own." (approval order, removed on the Leave screen earlier too) | (none) |
| system/components/settings-sections-work.tsx:~274 | REMOVED | Leave types (demo form): "The Director approves all leave; the Director's own goes to the CEO / Founder / Owner." | (none) |
| system/components/settings-sections-work.tsx:61 | REMOVED | NTN and SECP number hint "Tax and company registration numbers." (explains the label) | (none) |
| system/components/settings-sections-work.tsx:142 | REMOVED | Weekly capacity hint "Used by the task workload check." | (none) |
| system/components/settings-sections-work.tsx:151 | SHORTENED | hint "Only from the office network; Remote staff are not affected." | "Remote staff are not affected." |
| system/components/settings-backups.tsx:213 | SHORTENED | "The newest backup is also on the second server, and every file there was checked against the copy on this server." | "The newest backup is also on the second server, checked file by file." |
| system/components/settings-backups.tsx:336 | SHORTENED | DialogDescription "For a real restore tried on a test server. It is recorded for the newest good copy, with your Emp-ID." | "Recorded for the newest good copy, with your Emp-ID." (what is recorded about you stays) |
| system/components/settings-sales-live.tsx:102 | SHORTENED | Shared website domains hint "Marketplaces or social sites where many companies have a page: never used to match a company." | "Never used to match a company, such as marketplaces or social sites." |
| system/components/settings-records-live.tsx:44 | SHORTENED | "These rules are built into the app, so they can't be changed on this page." | "These rules are fixed in the app." (why it is read only; listed for the owner in slice 12) |
| system/components/notifications-screen.tsx:193 | SHORTENED | manager CardDescription "Emails come from an @acevatech.com address. Approvals and security alerts can't be turned off." | "Approvals and security alerts can't be turned off." |
| system/components/notifications-screen.tsx:210 | SHORTENED | daily summary (before Module 12c) "One email each morning for your team instead of many single emails." | "One email each morning for your team." |
| system/components/notifications-screen.tsx:114 | REMOVED | empty state "New notifications appear here." (the filtered "Nothing matches this filter." stays) | (none) |
| system/components/audit-screen.tsx:286 | REMOVED | empty state "Changes appear here as people use the system." ("Try fewer filters." stays when a filter is on) | (none) |
| system/components/audit-screen.tsx:105 | SHORTENED | "No integrity check has run yet. The server checks the whole chain every night." | "No integrity check has run yet. It runs every night." |

## auth

| File:line | Change | Before | After |
|---|---|---|---|
| auth/components/first-login-wizard.tsx:100 | SHORTENED | "Read this once. You can see your own history any time under Activity." | "You can see your own history any time under Activity." |
| auth/components/welcome-setup.tsx:58 | SHORTENED | "Step 2 of 2: read this once. You can see your own history any time under Activity." | "Step 2 of 2. You can see your own history any time under Activity." |
| auth/components/two-factor-form.tsx:66 | REMOVED | "Required for the CEO / Founder / Owner, the Director and the CTO, and for Finance." (on the code screen, after you already got there) | only the demo-mode line "Demo: any 6 digits work." stays, shown in demo mode only |
| auth/components/account-screen.tsx:201 | SHORTENED | "Optional for your level. We recommend turning it on." | "Optional for your level." |
| auth/components/account-screen.tsx:214 | REMOVED | toast second line "Security events are logged." (demo path) | (none) |
| auth/components/two-factor-dialogs.tsx:24, 47 | REMOVED | toast second line "Security events are logged." (turn on, turn off) | (none) |
| auth/components/login-form.tsx:71 | REMOVED | Emp-ID hint "Printed on your welcome email, for example ACV-0007." (the box shows "ACV-" and the placeholder "0007") | (none) |
| auth/components/auth-frame.tsx:21-23 | REMOVED | sign-in side panel marketing lines "You see your own work and your team's, never above or beside.", "Your password is asked again for every risky action.", "A tamper-proof audit log anyone can trust." | the three short headings stay |

## access

| File:line | Change | Before | After |
|---|---|---|---|
| access/components/departments-panel.tsx:85 | REMOVED | Offices section line "Office networks are used for optional office-only check-in (Settings)." | (none) |
| access/components/departments-panel.tsx:134 | SHORTENED | Add department DialogDescription "The change is saved in the audit log with your reason." | "Saved in the audit log." (plan wording) |
| access/components/departments-panel.tsx:235 | REMOVED | Change head DialogDescription "Only the Director can change it." (only the Director can open the pop-up) | (none); `aria-describedby={undefined}` added |
| access/components/org-node-sheet.tsx:~165 | REMOVED | Extra duties "Only the Director gives or ends duties. Each change is logged with its reason." (only the Director sees this box; the reason pop-up says it is logged) | (none) |
| access/components/org-node-sheet.tsx:195 | REMOVED | "Only the Director can do this. A reason is required." (only the Director sees it; the Reason field is marked required) | (none) |
| access/components/org-node-sheet.tsx:240 | SHORTENED | Reason hint "At least 5 characters. Saved with the change in the audit log." | "At least 5 characters. Saved in the audit log." |
| access/components/org-screen.tsx:33 | SHORTENED | heading line for the Director "Every change needs a reason and is logged." (said again by every reason pop-up) | (none for the Director); "View only: the Director changes levels and reporting lines." stays for everyone else |
| access/components/roles-matrix.tsx:33 | SHORTENED | reason pop-up "Changing a permission changes access in every module at once. A reason is required and saved in the audit log." | "Changes access in every module at once. Saved in the audit log." |

## approvals

| File:line | Change | Before | After |
|---|---|---|---|
| approvals/components/approvals-screen.tsx:211 | REMOVED | "Nothing is waiting" empty state "No approvals are pending anywhere in your reporting line." | (none) |
| approvals/components/approvals-screen.tsx:265 | SHORTENED | "All clear": observer "Nothing needs your sign-off. The Director decides; follow them below." / others "Nothing is waiting for your decision. New requests appear here and in the bell." | "Nothing needs your sign-off." / "Nothing is waiting for your decision." (the heading already says the Director decides) |
| approvals/components/approvals-screen.tsx:270 | SHORTENED | "… went to the next level up for approval (maker-checker)." | "… went to the next level up for approval." (the count stays) |

## home

| File:line | Change | Before | After |
|---|---|---|---|
| home/components/work-widgets.tsx:62 | SHORTENED | Team today empty text "People who report to you appear here." | "Nobody reports to you yet." (same wording as the Team workload card) |
| home/components/work-widgets.tsx:123 | SHORTENED | tooltip "Minutes between check-in and the first login to the system (from activity tracking)." | "Minutes from check-in to the first sign-in." (says what the number means) |
| home/components/core-widgets.tsx:28 | SHORTENED | "No open tasks. Nice." | "No open tasks." |

## tasks

| File:line | Change | Before | After |
|---|---|---|---|
| tasks/components/assign-task-sheet.tsx:234 | SHORTENED | Project or client hint "Optional. Lets finance show profit by project." | "Optional." |
| tasks/components/assign-task-sheet.tsx:285 | REMOVED | Estimated hours hint "Filled in from the size." | (none) |
| tasks/components/task-dialogs.tsx:~68 | REMOVED | Review DialogDescription "Approve it with a rating, or send it back with a reason. One of the two is required." (the Approve / Send to rework switch shows both) | (none); `aria-describedby={undefined}` added (line 34) |
| tasks/components/task-dialogs.tsx:89 | SHORTENED | rework Reason hint "The task goes back to the person for rework, with this reason." | "The person sees this reason." |
| tasks/components/task-dialogs.tsx:212 | SHORTENED | deadline DialogDescription "A reason is required and the change is logged." | "Saved in the audit log." (plan wording for reason pop-ups) |
| tasks/components/task-bits.tsx:~121 | REMOVED | "Continue anyway?" DialogDescription "These are warnings, not errors." | (none); `aria-describedby={undefined}` added, unused import removed |
| tasks/components/task-views.tsx:107 | REMOVED | "No tasks yet" description "When your manager assigns you work, it shows up here, sorted by deadline." | (none) |
| tasks/components/task-views.tsx:145 | SHORTENED | My to-dos "Personal reminders. Only you see them and they are not scored." | "Only you see them; they are not scored." |
| tasks/components/task-views.tsx:358 | REMOVED | "No team members below you" description "Workload shows open task hours for the people you manage." | (none) |
| tasks/components/task-views.tsx:~376 | REMOVED | open tasks sheet "Estimated hours count toward the weekly capacity." | (none); `aria-describedby={undefined}` added |
| tasks/components/task-detail.tsx:434 | SHORTENED | "No comments yet. Ask a question or share progress." | "No comments yet." |

## statements

| File:line | Change | Before | After |
|---|---|---|---|
| statements/components/statements-screen.tsx:172 | REMOVED | PageHeader `description="Built from posted entries, in PKR."` (the statement itself prints "Amounts in PKR" and "Prepared from posted ledger entries") | (none) |
| statements/components/statements-screen.tsx:~324 | REMOVED | status line text explaining each statement, e.g. "Assets, liabilities and equity on one date.", "Revenue minus expenses equals profit for the period." | (none); status badge, "Generated …", compare dates and USD rate stay |

## Kept on purpose

- Settings: "Saving asks for a reason and then your password again.", the "Not saved yet" finance warning, the two approval level cards, "Second currency: Each USD entry saves the rate used.", the month-end revaluation hint, "Working days: Tasks, leave and payroll count only these days.", "Starts on: Today or a later day.", "In force today" hint, the long-shift warning and its "Use 2:00 AM" button, "Holidays are archived, never deleted…", "Unpaid leave days are passed to payroll…" (money), the backup warnings, "3 to 500 characters.", "Archive leads… removes email, phone and LinkedIn" (privacy, irreversible), "Lost reasons: A deal marked Lost needs one of these.", "Companies Act 2017 s.220…" (legal), "“Remember me” for finance users: Always off." (why disabled), "An account locked after 5 wrong passwords always raises an alert.", "Pakistan time." (unit), all view-only and who-can reasons, every reason pop-up audit notice in its short form.
- Notifications: the lock icon tooltip "Approvals and security alerts are always emailed." (legend), "Tasks, scorecards, payslips, leave and corrections wait for one 8:30 AM weekday email." (time), "Switches change email only. Every notice still shows here and in the bell." (effect), the non-manager email list.
- Audit log: "Nobody can edit or delete this log. The app can only add rows.", the chain status lines with their dates and counts, the export limit and watermark line, the "Not chained yet" tooltip (explains the status).
- My account: "Changing it signs you out on every other device.", Session rules list (security), "Lost your phone? Ask the Director or HR for help…", "Required for your level or finance duty, so it can't be turned off." (why disabled).
- Sign-in: password-reset expiry lines ("works once and expires in 15 minutes"), "What the system records" lists, two-step set-up instructions, lock and rate-limit errors, Caps Lock warning, the demo-accounts block (demo mode only).
- Org and access: "Headcount counts active staff and people on notice." (what the number means), view-only lines, "Nobody changes their own level or reporting line.", "You can only change people below you…", "You can't give a level at or above your own.", reporting-line hints by level, stand-in rules and effects, "Reporting lines are not affected." toast, role tooltips (from the server).
- Approvals: "Nobody approves their own request", "View only. The person named on each row decides.", the reject pop-up "The requester sees this reason. It is saved in the audit log.", "The Director decides. Your own sign-offs are listed first." (CEO heading, plan wording).
- Home: "View only. The Director decides." under Waiting for the Director (e2e/m12-system-live.spec.ts checks this exact text; shortening it to "View only." would make the check match other notes, so it stays), "Stored on this server, not off-site." (warning), card counts like "3 open · 1 overdue", "2 late · 1 on leave".
- Tasks: "You can assign only to people below you.", "XL tasks must be split…", workload and deadline warnings, "Checklist: One step per line. Optional.", "Stop repeating after: Optional. Leave empty to repeat until someone stops it." (effect), the extension pop-up (current deadline, counts as late), "Tasks already made stay. No new ones are created after this.", the review toasts' second lines (what happens next), "Drag a card to move it. Approvals need a rating, so they open the task."
- Statements: "View only. The Director marks statements final.", the built-in check lines, the fingerprint and "books changed" badges, "No saved version yet. One is saved when the month is closed.", "Choose an account to see its ledger.", the export notes "PDF opens a printable page to save from Print. In PKR unless USD is on." and the USD rounding note in the statement footer.

## Left for the owner

- settings-finance-live.tsx:113, Level 1 card: "Only views. Approves just the entries the Director made, and is told about large and capital or loan entries." It is an approval rule, so it stays, but it is long (106 characters). The owner may want it cut to "Approves only the Director's entries; is told about large ones."
- settings-sales-live.tsx:96, Archive leads hint (104 characters): over the 90-character goal, kept whole because it says what archiving deletes.
- stand-ins-panel.tsx:161, Stand-in hint (98 characters): over the goal; it says who can be a stand-in and what an empty field does.
- auth/components/auth-frame.tsx: the side panel of the sign-in page still has the slogan "One company. Every layer in order." and three short headings. They are headings, so they were not changed; the owner may want the whole panel to show only the logo.
- statements/types.ts: each statement's `description` is no longer shown on screen. The field was left in the type (no screen uses it now); it can be deleted in a later code clean-up.

## Tests

- No test file changed. Before each change the sentence was looked up in e2e/ and frontend/src test files; the only hit was "View only. The Director decides." (e2e/m12-system-live.spec.ts:347), which was left unchanged.

## Checks

- `npx eslint` on the 33 changed files: 0 errors, 0 warnings.
- `npx vitest run` on system/account-roles, system/nav-alerts, system/notification-popups, system/settings-forms, approvals/server-inbox, tasks/draft, components/ui/hint-text and lib/no-build-notes with `--testTimeout=60000`: 7 files passed, 57 of 58 tests passed; one approvals/server-inbox test ("owns Won requests and commission lines only with Module 15 live") timed out at 60 s while other agents were running. Run again alone with `--testTimeout=240000`: 6 of 6 passed (that test took 14.6 s). The file has nothing to do with the changed text.
- tsc, Playwright, backend and DB tests were not run here (the lead runs them at the end).
