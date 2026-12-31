# Slice 16: text in cards (owner request, 30 December)

Rule: a card keeps its name, its figure and any line that carries a live figure, date, rate or warning.
Lines that only explain the card's own name, or say what a daily user already knows, are removed.

## Stat cards: small line under the figure

| File | Card | Before | After |
|---|---|---|---|
| attendance/hours-behind.ts | Weekly hours behind | Required · Worked / Left today / "14 Dec – 20 Dec" | Required · Worked / Left today (or Ahead by) |
| attendance/hours-behind.ts | Monthly hours behind | Required · Worked / Left today / "December 2026" | Required · Worked / Left today (or Ahead by) |
| attendance/hours-behind.ts | Total hours this month | "December 2026" | (none) |
| attendance/hours-behind.ts | No work schedule set | the week or month | (none) |
| attendance/my-attendance.tsx | Late days | "checked in after 7:15 PM" | (none) |
| attendance/my-attendance.tsx | Additional | "above that · information only" | (none) |
| attendance/my-attendance.tsx | Checked out automatically | "after 30 minutes without activity" | (none) |
| attendance/team-attendance.tsx | At work now | "a session is open · 2 checked out" | "2 checked out" |
| attendance/team-attendance.tsx | Late | "after 7:15 PM" | (none) |
| activity/my-activity-panel.tsx | Active today / Idle today / Screens opened | "mouse or keyboard used" / "5 min or more without input" / "recorded live as you click" | (none) |
| activity/online-panel.tsx | Signed in now / Active / Idle / New devices today | "in your reporting line" / "used mouse or keyboard in the last 5 min" / "no input for 5 min or more" / "also raised as alerts" | (none) |
| analysis/insights-screen.tsx | Profit this month | "month to date" | (none) |
| billing/billing-overview.tsx | Billed this month | "All currencies, in PKR" | (none) |
| billing/billing-overview.tsx | Collected this month | "USD at each invoice's own rate" when no rate is saved | (none); "USD at X PKR" stays when a rate is saved |
| billing/billing-overview.tsx | Outstanding | "Sent, part paid and overdue" | (none) |
| billing/subscriptions-screen.tsx | Monthly cost | "Yearly plans spread per month, in PKR" | (none); the older-USD-entry notes stay |
| billing/subscriptions-screen.tsx | Annual cost | "Twelve months at the current plans" | (none) |
| billing/subscriptions-screen.tsx | Paid payments | "Recorded months marked paid" | (none) |
| billing/subscriptions-screen.tsx | Outstanding payments | "Recorded months not paid · 2 services unpaid or pending" | "2 services" |
| billing/subscriptions-screen.tsx | Usage flags | "Near limit or unusual" | (none) |
| finance/daily-records-screen.tsx | Payments made / Outstanding to pay / Income minus expenses | "Expenses already paid" / "Expenses unpaid or pending" / "For the records in this view" | (none) |
| home/summary-widgets.tsx | Overdue tasks | "Needs attention" / "All on track" | (none) |
| ledger/journal-list-screen.tsx | Waiting for approval / Drafts / Reversed | "The Director approves" / "Not yet submitted" / "Kept for the record" | (none) |
| people/accounts-screen.tsx | Locked | "cannot sign in until unlocked" | (none) |
| sales/leads-screen.tsx | Leads / Not checked yet / Invalid emails / Do not contact | "in the team" or "owned by you" / "need MillionVerifier" / "can't go in a sequence" / "blocked from sequences" | (none) |
| sales/pipeline-screen.tsx | Waiting for confirmation / Without a next step date | "Won deals, confirmed by the Director" / "every open deal needs one" | (none) |
| sales/reports-screen.tsx | Win rate / Emails sent this week | "won ÷ closed deals" / "Apollo and mailboxes" | (none) |
| system/settings-backups.tsx | Daily copies / Monthly copies | "Kept for 30 days" / "Kept for 12 months" | (none) |

Kept on purpose: counts ("3 invoices · 1 overdue"), overdue amounts, "vs end of last month" and "vs same days" (they say what the change is measured against), "per currency" (money is not converted; m15-live checks it), backup and restore dates, holiday names, the USD rate and the older-USD-entry warning.

## Card descriptions (line under a card's title)

| File | Card | Before | After |
|---|---|---|---|
| auth/account-screen.tsx | Your full profile | "Phone, address, emergency contact, documents and pay." | (none) |
| auth/account-screen.tsx | Session rules | "Applied to everyone to keep company data safe." | (none) |
| auth/account-screen.tsx | Two-step login | "A 6-digit code from Google or Microsoft Authenticator after your password." | (none) |
| billing/billing-overview.tsx | Renewals in the next 14 days | "The owner is reminded before each one renews." | (none) |
| billing/billing-settings.tsx | Company details on invoices / Customer emails | "Only filled-in fields are printed." / "Staff reminders go through notifications either way." | (none) |
| billing/invoice-detail.tsx | Recurring (or Rental) invoice | "A draft is created at the start of each period for the finance person to check and issue." | (none) |
| billing/invoice-detail.tsx | Emails to the client | "Sent from the address in the billing settings. Nothing is sent while customer emails are off." | "Nothing is sent while customer emails are off." |
| billing/subscriptions-screen.tsx | Upcoming renewals | "Next 90 days. The owner is reminded the set number of days before." | "Next 90 days." |
| billing/subscriptions-screen.tsx | Decision log | "Every renewal, change and cancellation, with who decided." | (none) |
| comms/meeting-detail.tsx | Notes | organiser: "Only you, the organiser, can edit the notes…"; no notes: "The organiser adds notes during or after the meeting." | only "Updated … by the organiser." for invitees |
| finance/finance-statements-screen.tsx | General ledger, for reference | "Finalized entries of this period. Nothing is added unless you add it." | "Finalized entries of this period." |
| system/settings-backups.tsx | Restore tests | "Each month the server checks the newest copy can be read; real restores are recorded here." | (none) |
| activity/my-activity-panel.tsx | Browser companion | three sentences on what the extension and helper record | "Records the website in front, and with the Windows helper the program and window title, only while you are checked in." |
| attendance/leave-screen.tsx | Team requests | "You decide only the steps waiting for you; the rest are view only." | (none) |
| performance/team-tabs.tsx | Waiting for your review | "Approve with a rating from 1 to 5, or send back with a reason." | (none) |

Kept on purpose: "Changing it signs you out on every other device.", the duplicate-client notice, payment and tax effects, file limits and "Never sent to the customer", "A dash means no final statement covers it.", "Every screen you open sends one small event. Nothing else is read.", the unknown-device advice, the reopen-month and bounce-rate warnings, and "Waiting requests are held from your balance".

Checks: frontend tsc 0; eslint on the changed files 0 errors; frontend tests 479/479 (the hours card tests expect the shorter lines).
