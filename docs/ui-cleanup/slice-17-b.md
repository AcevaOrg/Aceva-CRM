# Slice 17-b: second text sweep (Sales, Integrations, Messages and Meetings, Performance, Activity)

Owner request, 30 December: "in the whole CRM, wherever there is unnecessary and unwanted text, either in sections or cards, remove it."
The Part B rules of `docs/PLAN-UI-CLEANUP-HOURS-BEHIND.md` and the slice 16 card rule still apply.
Folders: `features/sales`, `features/integrations`, `features/comms`, `features/performance`, `features/activity`.

Line numbers are from before the change.

| File:line | Decision | Before | After |
|---|---|---|---|
| sales/components/add-lead-sheet.tsx:80 | REMOVED | `<SheetDescription>The email and website are checked for duplicates as you type.</SheetDescription>` | (none); `aria-describedby={undefined}` on the sheet. The website hint "Used for the duplicate check." stays |
| sales/components/daily-log-sheet.tsx:43 | REMOVED | `<SheetDescription>Work done outside Apollo and the outreach mailboxes.</SheetDescription>` | (none); `aria-describedby={undefined}` on the sheet. The self-reported info box stays |
| sales/components/daily-log-sheet.tsx:79 | REMOVED | `hint="For example: two walk-in inquiries at the expo stand."` | (none); the box keeps its example placeholder |
| sales/components/follow-up-dialog.tsx:64 | SHORTENED | `{company} · every open deal needs a next step with a date.` | `{company}` |
| sales/components/import-leads-dialog.tsx:43 | SHORTENED | `Upload the Apollo CSV or paste rows. Only good rows are saved, after a preview.` | `Only good rows are saved, after a preview.` |
| sales/components/lead-actions.tsx:59 | REMOVED | Log activity: `For contact outside the connected tools. It shows on the timeline as Manual.` | (none); the do-not-contact line stays and shows only for such a lead |
| sales/components/lead-actions.tsx:167 | SHORTENED | `One sales opportunity with {leadName}. It starts in New.` | `{leadName}` |
| sales/components/lead-detail.tsx:167 | REMOVED | Activity card: `Auto items come from the connected tools.` | (none) |
| sales/components/lead-detail.tsx:235 | SHORTENED | `No deals yet. Create one when the lead shows interest.` | `No deals yet.` |
| sales/components/my-sales-day.tsx:139 | REMOVED | Today's targets: `Counted automatically from Apollo, MillionVerifier and the outreach mailboxes.` | (none) |
| sales/components/my-sales-day.tsx:161 | SHORTENED | `Work outside the connected tools. Counts toward Activity only.` | `Counts toward Activity only.` |
| sales/components/my-sales-day.tsx:207 | SHORTENED | `Pulled from Apollo in the last 24 hours.` | `Last 24 hours.` |
| sales/components/my-sales-day.tsx:213 | REMOVED | Empty state "Replies are in the synced activity": `Replies received in Apollo are listed with the other activity synced from your tools on this page.` | (none); repeated the title |
| sales/components/my-sales-day.tsx:280 | REMOVED | Empty state "Nothing due today": `Every open deal has its next step on a later date.` | (none) |
| sales/components/performance-live.tsx:58 | REMOVED | Today's targets: `Counted from what is added and logged in Aceva.` | (none) |
| sales/components/performance-live.tsx:83 | SHORTENED | Self-reported today: `Work outside the connected tools, marked self-reported.` | `Counts toward Activity only.` (same note as My sales day and the scorecard) |
| sales/components/performance-live.tsx:413 | SHORTENED | Each person: `Today so far, the last report, and this month. Emails checked: not measured.` | `Emails checked: not measured.`; the column headers already say Today, Last report, Won this month |
| sales/components/reports-screen.tsx:185 | SHORTENED | Report lines: `As sent in the daily summary email. Self-reported counts are marked.` | `Self-reported counts are marked.` |
| comms/components/announcements-screen.tsx:69 | REMOVED | Empty state "You're all caught up": `Nothing is waiting for your acknowledgement.` | (none) |
| comms/components/announcements-screen.tsx:232 | SHORTENED | `Sent in the app and by email from an @acevatech.com address.` | `Also sent by email.` (outward effect kept) |
| comms/components/announcements-screen.tsx:268 | REMOVED | Pin to the top: `Stays above newer announcements until unpinned.` | (none) |
| comms/components/announcements-screen.tsx:275 | REMOVED | Ask people to acknowledge: `You'll see who has and hasn't confirmed.` | (none) |
| comms/components/channels-admin-screen.tsx:252 | SHORTENED | `Who did what in Messages, Announcements and Meetings, refused attempts and malware findings. The content of messages, files, agendas and notes is never recorded here.` | `The content of messages, files, agendas and notes is never recorded here.` (privacy kept) |
| comms/components/dialogs.tsx:33 | SHORTENED | `Others will see “Message deleted”. A record stays in the audit log, as company policy requires.` | `Others will see “Message deleted”. A record stays in the audit log.` |
| comms/components/dialogs.tsx:188 | SHORTENED | `Message one person, start a small group, or create a channel.` / `… or ask the Director or the CTO to create a channel.` | Nothing for people who can create channels; `Only the Director or the CTO can create a channel.` for the others (why it is not offered) |
| comms/components/meetings-screen.tsx:82 | REMOVED | Empty state "No upcoming meetings": `Schedule one and invite your team.` | (none); the New meeting button stays |
| comms/components/messages-screen.tsx:87 | REMOVED | Empty state "Pick a conversation": `Or start a new one. Channels follow your department and projects.` | (none); the New message button stays |
| comms/components/messages-screen.tsx:253 | SHORTENED | `You are not a member, so its messages stay private to you. You can change its name, topic, members and moderators, or archive it.` | `You are not a member, so its messages stay private to you.` |
| comms/components/messages-screen.tsx:321 | REMOVED | Empty state "No messages yet": `Say hello to {name}.` / `Start the conversation.` | (none) |
| comms/components/search-view.tsx:56 | REMOVED | Empty state "No messages found": `Nothing matches in the conversations you can see.` | (none) |
| integrations/components/add-apollo-account-dialog.tsx:90 | SHORTENED | `hint="Shown on the card and in alerts, for example Team Sara."` | `hint="Shown on the card and in alerts."`; the placeholder already shows "Team Sara" |
| integrations/components/connect-wizard.tsx:718 | SHORTENED | `For a team that no longer uses this Apollo account. Its key is erased and its users are unlinked; synced work and the audit log stay. The name … can't be used again.` | `Its key is erased and its users are unlinked; synced work and the audit log stay. The name … can't be used again.` (irreversible effects kept) |
| integrations/components/health-screen.tsx:291 | SHORTENED | `Bounce rate per mailbox and domain. Over {limit}% of the day's emails, pause the mailbox before the domain's reputation is damaged.` | `Over {limit}% bounces in a day: pause the mailbox to protect the domain.` (warning kept) |
| integrations/components/health-screen.tsx:297 | SHORTENED | `Add a mailbox with its read-only login to count what is sent outside Apollo and to watch bounce rates.` | `Add a mailbox with its read-only login.` |
| integrations/components/health-screen.tsx:480 | SHORTENED | Unmatched users: `Activity from a tool user not linked to an Emp-ID waits here and isn't counted for anyone. N items waiting.` | `Not counted for anyone until linked to an Emp-ID. N items waiting.` |
| integrations/components/synced-activity.tsx:235 | SHORTENED | `Keep each count, or leave the item out of it. The synced record itself is never changed.` | `The synced record itself is never changed.` |
| performance/components/my-performance.tsx:69 | SHORTENED | `Sales figures arrive with the Sales module, so there is no sales score yet. Nobody types a score in.` | `Sales figures arrive with the Sales module, so there is no sales score yet.` |
| performance/components/my-performance.tsx:208 | SHORTENED | Where the numbers come from: `This month so far, from the daily sales report.` | `This month so far.` |
| performance/components/scorecard-view.tsx:181 | SHORTENED | Sales numbers for the month: `From the daily sales reports. Self-reported counts count toward Activity only.` | `Self-reported counts count toward Activity only.` |
| performance/components/team-tabs.tsx:159 | REMOVED | Empty state "Nothing to review": `When someone you assigned work to submits it, it shows here.` | (none) |
| performance/components/team-tabs.tsx:187 | REMOVED | Empty state "No disputes": `Disputes you raise or need to decide appear here.` | (none) |
| activity/components/activity-screen.tsx:36 | REMOVED | Heading for an employee's own view: `You can always see your own history.` | (none); the team view keeps "Tracking data cannot be edited or deleted." |
| activity/components/alerts-panel.tsx:60 | REMOVED | Empty state "No open alerts": `Every alert has been checked.` | (none) |
| activity/components/alerts-panel.tsx:149 | SHORTENED | Mark as checked pop-up: `Write what you found. The note stays with the alert.` | `The note stays with the alert.` |
| activity/components/my-activity-panel.tsx:121 | REMOVED | Empty state "Nothing yet": `Open a few pages; they appear here.` | (none) |
| activity/components/timeline-panel.tsx:46 | REMOVED | Empty state "Choose a person": `See their logins, screens, actions and idle time for one day, the latest first.` | (none) |
| activity/components/timeline-panel.tsx:118 | REMOVED | Empty state "No events": `Nothing was recorded for this person on this day.` | (none) |

Counts: Sales 9 removed, 9 shortened. Messages and Meetings 7 removed, 5 shortened. Integrations 0 removed, 6 shortened. Performance 2 removed, 3 shortened. Activity 5 removed, 1 shortened. Total 23 removed, 24 shortened.

## Kept on purpose

- Privacy: "Only you, the Director and the CEO can read notes.", "Only the owner, the Director and the CEO can read these.", "Only you can see what you saved.", "Only conversations you are in, and only messages from when you joined.", the private-conversations and retention notice, the Fair use pop-up (what is recorded, never recorded, keep periods), the browser companion paragraph and the companion tooltips on Who's online, "Every screen you open sends one small event. Nothing else is read.", "Email text, call recordings and private messages are never read or stored.", "Read-only IMAP. Only sender, receiver, date and subject are read.", the tracking policy card on Integrations, "Your reviewer and the levels above you will see it.", "The employee and the reviewer see this."
- Keys and passwords: "Read-only. Syncs every 15 to 30 minutes. Keys and passwords never leave the server.", "Encrypted. Only the last 4 characters are shown again.", "Passwords are encrypted at once…", "Never shown again.", "Paste it once.", the Apollo master-key hint, "Turning it off needs your password and code."
- Effects and warnings: Pipeline heading ("Lost needs a reason. Won needs the Director's confirmation." and the view-only line), "Moving a lead moves its open deals too.", the duplicate and "Leads there" warnings, the do-not-contact pop-ups and tooltip, the Won confirmation effects on the deal page, "With a date, the deal moves to Meeting booked (forward only).", the proposal-link hint, "If you move the start time, everyone invited is told…", remove/leave member pop-ups, delete-message pop-up, "Goes straight into the employee's quality score.", "The task goes back to In progress with your reason.", sign-out and lock pop-ups on Who's online, the bounce warning (shortened), "Its history is kept. Work already counted is not changed."
- Money: "Commission is paid in PKR through payroll; …", "Amounts are in PKR. A deal saved earlier in another currency is shown apart, never converted.", "per currency" on Pipeline (m15-live checks it), the deals-won target hint, "In PKR" on the pipeline chart, commission rule pop-ups.
- Self-reported note on sales counts: the info box in Log my sales day, "Counts toward Activity only." (shortened), "Self-reported counts are marked.", "Counts are marked self-reported. You can save again until tonight's report.", "{total} self-reported today".
- Figures, dates, times and legends: "Tool numbers update every 15 to 30 minutes.", "Updated every night.", "Built at 2:30 AM and kept as it was…", "Reports are built every night at 2:30 AM…", "Replies appear here within 15 minutes…", "Emails from Apollo appear here within 15 minutes.", "Last 24 hours.", "Missed follow-ups turn red and are shown to the Director.", "Closed months, then this month so far (dashed).", "Latest at the top", credits and runway lines, retry times "1, 5 and 15 minutes", the meetings calendar footer (12-hour times), the people counts on a meeting, reach counts, "Your first scorecard is created on the 1st of next month."
- Why something is off or empty: "MillionVerifier is not connected yet…", "View only. The Director sets targets as sales manager.", "View only. The Director and the CTO sign people out or lock accounts…", the alert checker lines, "Not installed on this browser…", "Weekends and holidays have no data. Try another day.", "Scorecards are made for people with sales targets.", "This conversation is archived…", "It doesn't exist, or you're not a member of it.", "Save a key first.", "No tool users yet. They are listed after a passed test or the first sync."
- Empty-screen next steps: leads, channels ("Create one from Messages → New message → Channel."), saved messages, pinned messages, search filters, "Only screen and window changes were recorded. Choose Everything to see them."
- Input limits and formats: import column list, channel name format, "At least 20 characters.", remark minimum, Apollo name rules ("can't be changed or used again"), IMAP "Always TLS on port 993.", the file limit tooltip in the composer and the virus-check notes.
- Legal: the do-not-contact list paragraph (UK GDPR and US CAN-SPAM).
- Scoring facts: "Missing figures' weights are shared…", "Not counted yet: … Their weight is shared between the others.", "This scorecard keeps the weights it was made with…", "Cancelled tasks don't count…", the small-sample note, "No ranking. Sales staff use sales weights…".

## Left for the owner

- performance/components/my-performance.tsx:43 and :69: "Sales figures arrive with the Sales module…". Kept because it says why there is no sales score; remove once Sales feeds scores everywhere.
- integrations/components/connect-wizard.tsx:306: the demo-only key hint "Demo: any 10 or more characters; a key containing “bad” fails the test." Shown only when the tools are not live. Kept; remove if demo mode is no longer used.
- activity/components/alerts-panel.tsx:48: "Rules: account locked, new device or city, outside working hours, large exports, many salary records, repeated finance attempts." It says what is watched (security), so kept; remove if managers know the rules.
- activity/components/my-activity-panel.tsx:64: the long browser-companion paragraph (about 500 characters). Privacy, so kept whole; it can be shortened if the owner prefers the one-line card description alone.
- sales/components/reports-screen.tsx:283: chart hint "Share of deals that reached each next stage" is close to the title "How many deals move to the next stage", but it says the figure is a share, not a count. Kept.
- sales/components/my-sales-day.tsx:188: "Before you check out, log LinkedIn, WhatsApp, Fiverr, calls and field visits." The next step when nothing is logged. Kept.
- sales/components/targets-screen.tsx:136 and :170: the scorecard letter notes ("Activity (V)", "Meetings (M) and deals won value (W)"). They link targets to the scorecard. Kept.

## Tests

Every changed sentence was searched for in `e2e/` and `frontend/src` (`*.spec.ts`, `*.test.ts`); none is checked by a test. No test file was changed.
e2e/m14-collab.spec.ts:252 finds the switch by the name `/Ask people to acknowledge/`; the label keeps that text.

## Checks run

- `npx eslint` on the 26 changed files: 0 errors, 1 warning that was already there (`announcements-screen.tsx:212`, React Hook Form `watch()` and the React Compiler).
- `npx vitest run` on the 11 test files in these folders plus `src/components/ui/hint-text.test.ts` and `src/lib/no-build-notes.test.ts`, `--testTimeout=60000`: 84 of 86 passed. `comms/logic.test.ts` (retentionNotice) and `sales/approvals.test.ts` timed out at 60 s on the busy machine. Neither imports a changed file. Run again alone with `--testTimeout=180000`: 18 of 18 passed (approvals took 43 s).
- Not run, by instruction: tsc on the whole project, Playwright, backend and database tests.
