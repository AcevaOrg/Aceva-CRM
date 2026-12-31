# Slice 17 (part C): second text sweep, money, people, attendance, analysis, shared parts

Owner request, 30 December: "in the whole CRM, wherever there is unnecessary and unwanted text, either in sections or cards, remove it."
Folders: features/billing, finance, ledger, payroll, people, attendance (not the Hours Behind cards), analysis, components, app.
Line numbers are from before the change. The rules are the ones in PLAN-UI-CLEANUP-HOURS-BEHIND.md, Part B.

Counts: removed 43, shortened 41. No page file in `app/` needed a change.

| Folder | Removed | Shortened |
|---|---|---|
| billing | 11 | 17 |
| finance | 2 | 9 |
| ledger | 4 | 1 |
| payroll | 5 | 2 |
| people | 5 | 4 |
| attendance | 9 | 1 |
| analysis | 5 | 3 |
| components | 2 | 4 |
| app | 0 | 0 |

## Billing

| File:line | Change | Before | After |
|---|---|---|---|
| billing/components/billing-overview.tsx:56 | SHORTENED | "{n} clients have exactly this name. Choose the right one; nothing is picked for you." | "{n} clients have exactly this name." |
| billing/components/billing-overview.tsx:108 | SHORTENED | "Several clients have the same name as the deal's client. The draft invoice is made once the right client is chosen." | "The draft invoice is made once the right client is chosen." |
| billing/components/billing-overview.tsx:129 | REMOVED | "Created when a deal was marked Won. Check scope and amount, then issue it." | (none) |
| billing/components/billing-overview.tsx:179 | REMOVED | empty state "Nothing due soon": "No invoices are overdue or due in the next 14 days." | (title only) |
| billing/components/billing-settings.tsx:25 | REMOVED | Legal name hint "Printed at the top of every invoice." | (none) |
| billing/components/billing-settings.tsx:106 | REMOVED | Send from hint "For example a billing mailbox on the company domain." (the box already shows an example) | (none) |
| billing/components/billing-settings.tsx:123 | SHORTENED | "Used for new invoices; each invoice can change its own reminders and terms. 14 days and account 4100 are development defaults, not confirmed accounting policy." | "14 days and account 4100 are development defaults, not confirmed accounting policy." |
| billing/components/billing-settings.tsx:184 | REMOVED | New client pop-up: "The client is added to the finance ledger's client list with its billing details." | (none; `aria-describedby={undefined}`) |
| billing/components/billing-settings.tsx:193 | REMOVED | Billing email hint "Invoices and reminders go here." | (none) |
| billing/components/invoice-detail.tsx:376 | SHORTENED | Reminders: "To the client by email and to the assigned staff member in the app. None after the invoice is paid or cancelled." | "Emailed to the client; none after the invoice is paid or cancelled." |
| billing/components/invoice-detail.tsx:402 | SHORTENED | "Nothing is posted by itself. Make the journal entry when you book it." | "Not posted to the ledger automatically." |
| billing/components/invoice-detail.tsx:678 | SHORTENED | "Bank transfer ID, cheque number or receipt number. Never a card number." | "Transfer, cheque or receipt number. Never a card number." |
| billing/components/invoice-detail.tsx:684 | SHORTENED | "Optional. Saved with this payment." | "Optional" |
| billing/components/invoice-editor.tsx:269 | SHORTENED | "A new invoice is created at the start of each period from this one. The customer gets the same reminder schedule each time." | "A new invoice is created at the start of each period." |
| billing/components/invoice-editor.tsx:349 | SHORTENED | "Sent by email once customer emails are on. Paid and cancelled invoices get none." | "Sent by email once customer emails are on." |
| billing/components/invoice-editor.tsx:388 | SHORTENED | "Only your team sees this. It is never printed on the invoice or sent to the customer." | "Only your team sees this; never printed or sent to the customer." |
| billing/components/invoice-editor.tsx:437 | SHORTENED | "No reminders. The customer only receives the invoice itself." | "No reminders." |
| billing/components/subscription-forms.tsx:124 | REMOVED | Add/edit subscription: "Tools, domains, mailboxes and services Aceva pays for." | (none; `aria-describedby={undefined}`) |
| billing/components/subscription-forms.tsx:159 | REMOVED | "A change of plan, cost or renewal date is kept in the history." | (none) |
| billing/components/subscription-forms.tsx:207 | REMOVED | Usage hint "e.g. Export credits" (the box already shows "Email sends") | (none) |
| billing/components/subscription-forms.tsx:216 | REMOVED | "The responsible person is told when usage nears the limit." | (none) |
| billing/components/subscription-forms.tsx:323 | SHORTENED | "This provider has no usage API, so the value is typed in. Your name is saved with it." | "Your name is saved with it." |
| billing/components/subscription-forms.tsx:367 | SHORTENED | "One record per month. Changing it later is saved in the audit log." | "One record per month." |
| billing/components/subscription-forms.tsx:387 | REMOVED | "The provider's invoice number, if you have it." (repeats the label) | (none) |
| billing/components/subscriptions-screen.tsx:84 | SHORTENED | "View only. The Director and the finance person add subscriptions, record usage and decide renewals." | "View only. The Director and the finance person manage subscriptions." |
| billing/components/subscriptions-screen.tsx:85 | SHORTENED | "The Director and the finance person add subscriptions, record usage and decide renewals. You can record what a service cost each month." | "You can record what a service cost each month. The rest is for the Director and Finance." |
| billing/components/subscriptions-screen.tsx:396 | SHORTENED | "Usage comes from the provider's API where one exists, otherwise someone types it in. Costs are marked “Estimated” when the provider doesn't give exact figures." | "“Estimated” means the provider gives no exact figure." |
| billing/components/subscriptions-screen.tsx:493 | SHORTENED | "Costs are typed in: no provider is connected. Mark a cost “Estimated” … Paying a provider is a bill in the finance ledger; nothing here goes into the ledger by itself." | "Not posted to the ledger automatically. Paying a provider is a bill." |

Code tidy: unused `SheetDescription`, `DialogDescription`, `isLive` and `LIVE` removed from the two files that lost them.

## Finance

| File:line | Change | Before | After |
|---|---|---|---|
| finance/components/bills-screen.tsx:303 | SHORTENED | "Optional. Your own words." | "Optional" |
| finance/components/bills-screen.tsx:322 | SHORTENED | "Optional, for your own reference. The books change only by journal entry." | "Optional. The books change only by journal entry." |
| finance/components/bills-screen.tsx:433 | SHORTENED | "Optional: the bank account" | "Optional" |
| finance/components/daily-records-screen.tsx:338 | REMOVED | empty state "No months yet": "A month appears here as soon as it has a record." | (title only) |
| finance/components/daily-records-screen.tsx:484 | SHORTENED | "In PKR. This writes no ledger entry: make one from the record when you want it in the books." | "In PKR. Not posted to the ledger automatically." |
| finance/components/daily-records-screen.tsx:511 | REMOVED | Category hint "Pick one you used before, or type a new one" | (none) |
| finance/components/entry-links.tsx:41 | SHORTENED | "Nothing is linked. Link the daily record, invoice, bill or subscription this entry is for." | "Nothing is linked." |
| finance/components/entry-links.tsx:104 | SHORTENED | "A link only says what the entry is for. It changes no amounts." | "It changes no amounts." |
| finance/components/finance-statements-screen.tsx:173 | SHORTENED | "It starts empty, as a draft. You add the lines." | "It starts as an empty draft." |
| finance/components/ledger-book-screen.tsx:102 | SHORTENED | "What 1 USD was worth in PKR on a day. A USD entry starts from the latest saved rate." | "A USD entry starts from the latest saved rate." |
| finance/components/insights-dashboard.tsx:200 | SHORTENED | "Only part of {period} is covered. The final statements of this kind do not reach across the whole {month/quarter/year}: {statements}." | "Only part of {period} is covered: {statements}." |

## Ledger

| File:line | Change | Before | After |
|---|---|---|---|
| ledger/components/bills-screen.tsx:142 | REMOVED | Overdue card, line under 0: "Nothing late" | (none; the amount still shows when something is overdue) |
| ledger/components/bills-screen.tsx:166 | REMOVED | empty state "No bills to pay": "Everything is paid." | (title only) |
| ledger/components/bills-screen.tsx:320 | REMOVED | Account hint "Type a code or a name" (the picker's search box says the same) | (none) |
| ledger/components/daily-expenses-screen.tsx:341 | REMOVED | Paid from hint "The cash or bank account the money came out of" | (none) |
| ledger/components/exchange-rates.tsx:81 | SHORTENED | "Your Finance person adds the rates, on the General ledger page (the “USD rates” button)." | "View only. Finance adds the rates." |

## Payroll

| File:line | Change | Before | After |
|---|---|---|---|
| payroll/components/month-tab.tsx:364 | REMOVED | Total employees card: "In {month}" | (none) |
| payroll/components/month-tab.tsx:365 | REMOVED | Fixed salaries card: "Before any deduction" | (none) |
| payroll/components/month-tab.tsx:372 | REMOVED | Net salaries payable card: "Fixed salaries minus deductions" (the page heading gives the formula) | (none) |
| payroll/components/month-tab.tsx:386 | REMOVED | Unpaid card at 0: "Everybody is paid" | (none; "{n} salaries still to pay" stays) |
| payroll/components/salaries-tab.tsx:170 | SHORTENED | "Saved with the change in the audit log" | "Saved in the audit log." |
| payroll/components/reports-tab.tsx:95 | SHORTENED | "Open the first month in Monthly payroll. It appears here with its report." | "Open the first month in Monthly payroll." |
| payroll/components/my-payslips.tsx:79 | REMOVED | empty state "No payslips yet": "Your first payslip appears here after Finance locks the month." (the heading already says it appears once the month is locked) | (title only) |

## People

| File:line | Change | Before | After |
|---|---|---|---|
| people/components/accounts-screen.tsx:73 | REMOVED | Heading for the Director: "Accounts are created by adding an employee. They set their password from the email." | (none; the view-only line for others stays) |
| people/components/accounts-screen.tsx:120 | REMOVED | empty state: "Nothing matches this view. Choose another status above." | (title only) |
| people/components/people-directory.tsx:151 | REMOVED | empty state: "Try a different search or clear the filters." (next to a "Clear filters" button) | (title and button) |
| people/components/onboarding-wizard.tsx:240 | SHORTENED | "Company or personal email. The welcome email goes here." | "Company or personal email." |
| people/components/onboarding-wizard.tsx:298 | SHORTENED | "You can finish onboarding now. The Director will see “Pay details missing” on the profile and add them before the next payroll run." | "You can finish onboarding now. They are needed before the next payroll run." |
| people/components/hiring-panels.tsx:124 | SHORTENED | "These people still report to someone who has left. Nothing is moved automatically. …" | "These people still report to someone who has left. …" |
| people/components/profile-sections.tsx:626 | REMOVED | empty state "No documents yet": "CV, contract, CNIC copy and certificates appear here." | (title only) |
| people/components/profile-sections.tsx:659 | REMOVED | empty state "No changes yet": "Changes to {name}'s profile will appear here with the old and new values." | (title only) |
| people/components/reset-two-factor-dialog.tsx:30 | SHORTENED | "Use this when their phone is lost. They are signed out everywhere, …" | "They are signed out everywhere, their old authenticator stops working, and they set up a new one at the next sign-in." |

## Attendance (Hours Behind cards not touched)

| File:line | Change | Before | After |
|---|---|---|---|
| attendance/components/corrections-panel.tsx:122 | REMOVED | empty state: "When someone in your team asks to fix a check-in or check-out, it shows here." | (title only) |
| attendance/components/corrections-panel.tsx:145 | REMOVED | empty state: "If you forget to check in or out, open that day in My attendance." (the section line above says the same) | (title only) |
| attendance/components/leave-calendar.tsx:100 | REMOVED | Deadline warnings card: "Task deadlines that fall while the person is away." | (none) |
| attendance/components/leave-calendar.tsx:105 | REMOVED | empty state "No clashes this month": "No task deadline falls during anyone's leave." | (title only) |
| attendance/components/leave-screen.tsx:41 | REMOVED | empty state: "Plan time off early so your team can cover your tasks." | (title and Request leave button) |
| attendance/components/leave-screen.tsx:92 | REMOVED | empty state: "Requests from your team show here." | (title only) |
| attendance/components/leave-screen.tsx:123 | REMOVED | empty state "You're all caught up": "No leave requests are waiting for you." | (title and button) |
| attendance/components/request-leave-sheet.tsx:185 | REMOVED | "Ask whoever assigned them for an extension, or finish them before you go." (under the deadline clash list) | (none; the warning and the list stay) |
| attendance/components/team-attendance.tsx:41 | SHORTENED | Tooltip "Minutes between check-in and the first login to the system (from activity tracking)." | "Minutes from check-in to the first login." |
| attendance/components/day-sheet.tsx:269 | REMOVED | "Type the times as they were on the clock." | (box only shows when there is a night shift: "Times from 12:00 AM to 11:59 AM belong to the morning after …") |

## Analysis

| File:line | Change | Before | After |
|---|---|---|---|
| analysis/components/insights-screen.tsx:205 | REMOVED | Revenue vs expenses by month: "Is Aceva earning more than it spends?" | (none) |
| analysis/components/insights-screen.tsx:216 | REMOVED | Net profit trend: "Is profit growing?" | (none) |
| analysis/components/insights-screen.tsx:219 | REMOVED | Cash balance over time: "How much cash is available?" | (none) |
| analysis/components/insights-screen.tsx:222 | REMOVED | Expense breakdown by category: "Where does the money go?" | (none) |
| analysis/components/insights-screen.tsx:229 | SHORTENED | "Which client payments are late? Counted from the invoice date, as at {date}." | "Counted from the invoice date, as at {date}." |
| analysis/components/insights-screen.tsx:234 | REMOVED | Profit by project/client: "Which work earns the most?" | (none) |
| analysis/components/insights-screen.tsx:312 | SHORTENED | Drill-down: "… at PKR {rate} per USD (rate of {date}). The lines below are in PKR so they add up exactly." | "… at PKR {rate} per USD (rate of {date})." |
| analysis/components/sheet-screen.tsx:448 | SHORTENED | Tooltip "Save the toolbar, column filters, sort and column layout as a view" | "Save as a view" |

## Shared components

| File:line | Change | Before | After |
|---|---|---|---|
| components/layout/app-shell.tsx:64 | REMOVED | Keyboard shortcuts: "Every action is also a visible button." | (none; `aria-describedby={undefined}`) |
| components/layout/app-shell.tsx:92 | SHORTENED | "You'll be signed out in 0:30 because there was no activity. This keeps company data safe on shared or unattended computers." | "You'll be signed out in 0:30 because there was no activity." |
| components/shared/can.tsx:35 | SHORTENED | "Access follows your level and duties. If you need it for your work, ask your manager or the Director." | "If you need it for your work, ask your manager or the Director." |
| components/shared/data-table.tsx:120 | REMOVED | empty search result: "Try a different search." | (title "No matches" only) |
| components/shared/demo-only-gate.tsx:18 | SHORTENED | "It will show real records once it is connected. Until then it stays empty, so no sample data is shown and nothing here is saved." | "Nothing here is saved." (the title says it is not connected) |
| components/shared/dialogs.tsx:377 | SHORTENED | Export watermark: "The server writes your Emp-ID and the time into the file. You will see the exact line as soon as the file is ready." | "The server writes your Emp-ID and the time into the file." |

## Kept on purpose

- Money effects: "A payment counts when it is recorded. The books change only by a journal entry."; "{amount} recorded and waiting for approval. It counts as paid once its ledger entry is approved."; "The ledger entry waits for approval. Nothing is sent to the client until it is approved."; "No sales tax is added to invoices." (m13-live checks it); "Not posted to the ledger automatically." headings; "Creates an expense against accounts payable and sends it for approval."; "Finalizing books it at once…"; "Adds {total} … to your accounts as one entry, for approval. After this the month is locked."; "Optional. The books change only by journal entry."; lock, remove-line and mark-paid pop-ups in Payroll; "Fixed salary − advance − income tax − other deductions" under Net salary in the edit pop-up.
- Who can and why not: every "View only. …" line (m11-live checks "View only. The finance person creates invoices and records payments."); "Changed in Salary details, not here."; "Ask the Director (HR duty) to change your CNIC."; "To record leaving, use “Set last working day”."; "Only for USD"; "A rate is already saved for this day, and a saved rate is not changed."; approval chains (corrections, leave, ledger Approval section, hiring "authorizes the level and reporting line").
- Security and privacy: internal-note hints; "Never a card number" hints and "Card details are never stored here"; "Never store a card number here."; "(last 4 digits only)"; "Stored privately."; "Never sent to the customer."; every "visible to" line on profile sections; confidential seal tooltips; the browser companion banner (what it records); reset-authenticator effects; "Saved in the audit log." reason hints; "Your name is saved with it."; the spreadsheet view-sharing line.
- Irreversible and delete effects: subscription, record, statement and draft delete pop-ups; offboarding step list; "The file is kept, never deleted."
- Legends and what a figure means: "A dash means no final statement covers it."; "Solid: approved. Faded: waiting. …"; "“Estimated” means …"; "Last 6 months, PKR (USD converted at the saved rate)"; "Overdue first, then due in the next 14 days"; "vs end of last month" / "vs same days"; "Counted from the invoice date, as at {date}."; team attendance tooltips (running session, information only).
- Live figures and counts: every count, amount, date and rate line; "{n} draft statements are not counted until finalized."; the night-shift time rule in the day sheet.
- "Waiting requests are held from your balance until they're decided." and "Weekends and public holidays aren't counted."
- Empty-state next steps: "Use “New bill” to add one.", "Use “Add record” …", "Use “Refresh employees” …", "Open the first month in Monthly payroll.", "Prepare a financial statement and finalize it…", "Add an entry, or make one from …", "Employees appear here as soon as they are added in People.", "People who report to you appear here." (says why the list is empty), "The Director adds pay details. Payroll can't include this person until then."
- Input limits: file type and size lines, "3 to 80 characters.", "Up to 5,000 rows and 2 MB.", "Empty = until cancelled", "Empty = the transaction date", "Leave empty for one day.", "Account code from the chart of accounts."
- Tooltips on icon-only buttons ("Rename or share this view", "Delete this view"): they are the button's only visible name.

## Left for the owner

- people/components/offboard-dialog.tsx:40 and :44 (offboarding steps, only shown in some set-ups): "A request to move their open tasks … is queued. The Tasks module acts on it once it is connected." and "A final-salary request is queued for Payroll, which is not connected yet." Payroll is live now, so the second line may no longer be true. This is a fact about what offboarding does, so it was not changed without a decision.
- billing/components/billing-settings.tsx Defaults: "14 days and account 4100 are development defaults, not confirmed accounting policy." Kept until the real values are confirmed.
- analysis/components/sheet-screen.tsx Save/Rename view pop-up: in rename mode the line "Change the name, or who can use the view." repeats the title. Kept because removing it only in one mode needs a change to how the pop-up is described to screen readers.
- Demo-only branches (shown only when a screen is not connected to the server), left as they are: invoice-detail "Emails to the customer around the due date." and "Posted to the ledger when the invoice is sent (Dr Accounts receivable, Cr Revenue)."; invoice-editor "Tax: 15% Sindh sales tax …"; sheet-screen "Demo: saves the rows you see now. …".
- payroll/components/line-dialogs.tsx Remove pop-up (about 150 characters): "Their salary is left out of this month's payroll. Their fixed salary in Salary details is not changed, and “Refresh employees” would add them again." Kept whole because the plan keeps remove-line effects; it could be shortened if the owner wants.

## Checks

- `npx eslint` on the 38 changed files: 0 errors, 5 warnings that were there before (React Hook Form `watch()`, react-hooks/incompatible-library).
- `npx vitest run` on the 16 test files in these folders (hint-text.test.ts and the Hours Behind test among them) plus no-build-notes.test.ts: 17 files, 209 tests passed.
- No test file was changed: no test asserts any of the changed sentences (checked e2e/ and frontend/src for each one).

## Lead check (30 December)

- people/components/offboard-dialog.tsx:44: "A final-salary request is queued for Payroll, which is not connected yet." was untrue (payroll now takes the leaver's final salary into the run of their last working month, backend/src/payroll/final-settlement.service.ts). Now: "Their final salary is paid in the payroll run of their last working month."
