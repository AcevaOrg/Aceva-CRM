# Slice 7: Sales

Text cleanup on branch `ui-cleanup-hours-behind`, 29 December 2026. Line numbers are the line in the last commit (HEAD) before the change.

**Counts:** 14 removed, 9 shortened, 9 kept and listed below for review. 2 code line(s) changed only because their text was removed (unused import or variable).

## Changed text

| File:line (before) | Change | Before | After |
|---|---|---|---|
| frontend/src/features/sales/components/leads-screen.tsx:110 | REMOVED | `description={team ? "Every lead in the sales team. Each lead has one owner and belongs to Aceva." : "Your leads. Each lead has one owner; the system blocks duplicates."}` | — |
| frontend/src/features/sales/components/my-sales-day.tsx:52 | REMOVED | `description={`${formatWeekdayLong(new Date())}. Targets, follow-ups and replies in one place. Tool numbers update every 15 to 30 minutes.`}` | `description={`${formatWeekdayLong(new Date())}. Tool numbers update every 15 to 30 minutes.`}` |
| frontend/src/features/sales/components/my-sales-day.tsx:188 | REMOVED | `Before you check out, log LinkedIn messages, WhatsApp chats, Fiverr inquiries, calls and field visits. About 2 minutes.` | `Before you check out, log LinkedIn, WhatsApp, Fiverr, calls and field visits.` |
| frontend/src/features/sales/components/pipeline-screen.tsx:110 | SHORTENED | `"Drag a deal to move it. Lost needs a reason; Won by a salesperson waits for the Director to confirm."` | `"Lost needs a reason. Won needs the Director's confirmation."` |
| frontend/src/features/sales/components/pipeline-screen.tsx:82 | REMOVED | `description: `A reason is required. The lead can be contacted again after ${rules.recontactMonths} months (a setting).`,` | `description: `The lead can be contacted again after ${rules.recontactMonths} months.`,` |
| frontend/src/features/sales/components/reports-screen.tsx:51 | SHORTENED | `description={team ? "Built every night from the connected tools and each person's manual log, compared with the day's targets." : "Your daily report, a dashboard of your own deals, and your sales scorecard."}` | `description="Updated every night."` |
| frontend/src/features/sales/components/reports-screen.tsx:73 | REMOVED | `title="The sales scorecard is not connected yet" description="It comes with the Module 6 connection; Module 15.6 builds the targets and daily reports it will use." />` | `title="The sales scorecard is not connected yet" />` |
| frontend/src/features/sales/components/targets-screen.tsx:58 | REMOVED | `description={canCommission ? "Daily and monthly targets, commission on first payments, and the do-not-contact list." : "Your daily and monthly targets, and the do-not-contact list."}` | — |
| frontend/src/features/sales/components/targets-screen.tsx:220 | REMOVED | `{ description: "They apply from tomorrow's report. The change is logged." }` | `{ description: "They apply from tomorrow's report." }` |
| frontend/src/features/sales/components/lead-detail.tsx:64 | SHORTENED | `You can see that it exists and who owns it, but not the notes, activity or deal values. Ask the owner or the Director (sales manager) if you need to work with it.` | `View only. Ask the owner or the Director for access.` |
| frontend/src/features/sales/components/lead-detail.tsx:167 | REMOVED | `Every contact in time order. Auto items come from the connected tools.` | `Auto items come from the connected tools.` |
| frontend/src/features/sales/components/lead-detail.tsx:271 | REMOVED | `Leads belong to Aceva. Moving a lead moves its open deals too.` | `Moving a lead moves its open deals too.` |
| frontend/src/features/sales/components/add-lead-sheet.tsx:80 | SHORTENED | `One owner, no duplicates: the email and the company&apos;s website are checked against every lead as you type.` | `The email and website are checked for duplicates as you type.` |
| frontend/src/features/sales/components/daily-log-sheet.tsx:43 | REMOVED | `Work done outside Apollo and the outreach mailboxes. Takes about 2 minutes, before you check out.` | `Work done outside Apollo and the outreach mailboxes.` |
| frontend/src/features/sales/components/deal-detail.tsx:230 | REMOVED | `<p className="text-[12.5px] text-muted-foreground">Contacts and stage changes, newest first.</p>` | — |
| frontend/src/features/sales/components/deal-detail.tsx:452 | SHORTENED | `"The person who asked has left and no sales manager can decide this deal. Your reason is kept with the decision and in the audit log."` | `"The requester has left and no sales manager can decide this deal. Saved in the audit log."` |
| frontend/src/features/sales/components/import-leads-dialog.tsx:43 | SHORTENED | `Upload the CSV exported from Apollo or paste rows. You&apos;ll see a preview first; only good rows are saved.` | `Upload the Apollo CSV or paste rows. Only good rows are saved, after a preview.` |
| frontend/src/features/sales/components/verify-emails-dialog.tsx:38 | SHORTENED | `Only valid emails can go into an outreach sequence. Checks go through Aceva so we know who asked for them.` | `Only valid emails can go into a sequence. Each check is recorded with who asked.` |
| frontend/src/features/sales/components/commission-live.tsx:39 | code (follows a removal) | `const SCOPE_TEXT = { own: "Your own commission lines.", team: "The commission lines of your sales team.", all: "Every commission line.", } as const;` | — |
| frontend/src/features/sales/components/commission-live.tsx:222 | REMOVED | `{SCOPE_TEXT[q.data.scope]} Commission is paid in PKR through payroll;` | `Commission is paid in PKR through payroll;` |
| frontend/src/features/sales/components/commission-live.tsx:72 | SHORTENED | `{ description: "Module 8 takes it into the next editable payroll run." }` | `{ description: "It goes into the next editable payroll run." }` |
| frontend/src/features/sales/components/performance-live.tsx:58 | REMOVED | `Counted from what is added and logged in Aceva. Emails checked is measured once the email-check tool is connected.` | `Counted from what is added and logged in Aceva.` |
| frontend/src/features/sales/components/performance-live.tsx:150 | SHORTENED | `Work outside the connected tools today. Counts are marked self-reported; every save is kept as a new version until tonight&apos;s report.` | `Counts are marked self-reported. You can save again until tonight&apos;s report.` |
| frontend/src/features/sales/components/performance-live.tsx:477 | REMOVED | `The sales manager sets daily targets from a day on and monthly targets for a month. A past day keeps the targets it had. Emails checked is {NOT_MEASURED.toLowerCase()} until the email-check tool is connected.` | `A past day keeps the targets it had. Emails checked: {NOT_MEASURED.toLowerCase()}.` |
| frontend/src/features/sales/components/reports-screen.tsx:43 | code (follows a removal) | `const viewer = useViewer(); const team = !!viewer?.can(["sales.team", "sales.all"]); // Asking for proof` | `const viewer = useViewer(); // Asking for proof` |

## Notes for the owner

- Commission tab: "Every commission line." / "Your own commission lines." / "The commission lines of your sales team." removed. The browser test now checks the money line that stays; the Director/salesperson difference is still checked by "Commission rule" being visible / absent.
- The scorecard placeholder named "Module 6" and "Module 15.6"; that line is gone, its title "The sales scorecard is not connected yet" stays.
- Pipeline lost pop-up now says the same as the deal page: "The lead can be contacted again after N months."

## Kept (when in doubt, kept)

- "Only you, the Director and the CEO can read notes.", "Only the owner, the Director and the CEO can read these." (privacy).
- "The email is blocked from every future sequence. This can't be undone from here.", do-not-contact pop-up, "The lead can be contacted again after N months." (m15-live:231).
- Lead number hints "in the team"/"owned by you", "need MillionVerifier", "can't go in a sequence", "blocked from sequences" (scope and effect; kept when in doubt). Pipeline hints (deal counts, "per currency", "every open deal needs one", Director confirms).
- Pipeline view-only heading "View only. Salespeople move their own deals; the Director confirms Won deals."
- My sales day: "Counted automatically from Apollo, MillionVerifier and the outreach mailboxes.", "Work outside the connected tools. Counts toward Activity only.", "Pulled from Apollo in the last 24 hours.", "Missed follow-ups turn red and are shown to the Director.", empty screens.
- Commission: the rule paragraph (rate, baseline), "Commission is paid in PKR through payroll; the collected value stays in the invoice's currency.", approve/reject/hold pop-ups, "A new version; earlier versions and lines already calculated never change."
- Targets: "For every working day. Met targets count toward Activity (V) on the sales scorecard.", "Meetings (M) and deals won value (W) on the sales scorecard.", "Applies to first payments from today. Lines already calculated keep their rate."
- Performance: "Amounts are in PKR. A deal saved earlier in another currency is shown apart, never converted.", "Built at 2:30 AM and kept as it was…", "From the stage history, only moves to the very next stage.", target pop-up texts.
- Verify emails: "Catch-all and unknown are risky, not invalid…", "MillionVerifier is not connected yet. The CTO or the Director connects it under Integrations."; import columns hints; log-activity pop-up texts; "Leads there" duplicate warning; all messages that say what happens next (draft invoice made, CTO notified, re-contact date).

## Tests changed

Each check still proves the screen works; none was deleted or skipped.

| File:line (before) | Change | Before | After |
|---|---|---|---|
| e2e/m15-live.spec.ts:482 | updated | `await expect(director.page.getByText('Every commission line.', { exact: false })).toBeVisible();` | `await expect(director.page.getByText('Commission is paid in PKR through payroll', { exact: false })).toBeVisible();` |
| e2e/m15-live.spec.ts:486 | updated | `await expect(page.getByText('Your own commission lines.', { exact: false })).toBeVisible();` | `await expect(page.getByText('Commission is paid in PKR through payroll', { exact: false })).toBeVisible();` |

## Checks run

- `npx vitest run src/features/sales …` (shared with slice 6): `commission-live`, `live-api`, `logic`, `performance-live`, `my-day-live` passed; `approvals.test.ts` timed out at 30 s on the busy machine and passes with a longer timeout (28 s); it imports no changed file.
- `npx tsc --noEmit -p tsconfig.json` (shared run with slice 6): exit 0.
- `npx eslint src/features/sales/components`: 0 errors.
- Not run (by instruction): Playwright `m15-live`. Lines 181 and 231 check unchanged text; 482 and 486 updated.

## Review fixes (30 Dec)

- performance-live.tsx:150: "each save is kept until tonight's report" read as if saves were dropped afterwards. Now says you can save again until the report (backend `sales-daily-log.service.ts`: each save is a new version; the log locks once the day's report exists).
- e2e/m15-live.spec.ts (commission test): kept the existing checks; added that the salesperson sees no Set/Change the rate button, and that every line the salesperson's API returns is their own. The screen has no other fixed text that differs by scope (the Earner column shows for both and depends on data). Not run here (Playwright is run centrally).
