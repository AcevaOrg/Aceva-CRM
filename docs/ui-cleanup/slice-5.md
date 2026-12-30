# Slice 5: Home, Tasks, Approvals

Text cleanup on branch `ui-cleanup-hours-behind`, 29 December 2026. Line numbers are the line in the last commit (HEAD) before the change.

**Counts:** 10 removed, 6 shortened, 6 kept and listed below for review. 

## Changed text

| File:line (before) | Change | Before | After |
|---|---|---|---|
| frontend/src/features/home/components/home-screen.tsx:39 | REMOVED | `const SUBTITLE: Record<HomeVariant, string> = { executive: "The whole company at a glance. You see every activity; the Director approves.", director: "Everything waiting for your approval, plus finance, payroll and the sales team.", cto: "Development today: who's in, workload, reviews and security alerts.", sales: "Your sales day: targets, follow-ups and new replies.", finance: "Entries to finish, payroll to prepare, bills and invoices. The Director approves what you prepare.", employee: "Your tasks, attendance and leave for today.", };` | — |
| frontend/src/features/home/components/home-screen.tsx:74 | REMOVED | `description={SUBTITLE[variant]}` | — |
| frontend/src/features/home/components/core-widgets.tsx:164 | SHORTENED | `View only. You see every approval; the Director makes the decision.` | `View only. The Director decides.` |
| frontend/src/features/home/components/finance-widgets.tsx:24 | SHORTENED | `const NOT_SWITCHED_ON = "Available when Module 11 is switched on";` | `const NOT_SWITCHED_ON = "Not switched on yet.";` |
| frontend/src/features/home/components/live-slot.tsx:84 | SHORTENED | `{() => frame(<WidgetEmpty>{`Available when Module ${moduleNumber} is switched on`}</WidgetEmpty>, "unavailable")}` | `{() => frame(<WidgetEmpty>Not switched on yet.</WidgetEmpty>, "unavailable")}` |
| frontend/src/features/home/components/payroll-widgets.tsx:43 | REMOVED | `Payroll is not connected to the server yet, so no sample figures are shown.` | `Payroll is not connected yet.` |
| frontend/src/features/home/components/payroll-widgets.tsx:138 | REMOVED | `Backup status is not connected to the server yet, so no sample figures are shown.` | `Backup status is not connected yet.` |
| frontend/src/features/tasks/components/tasks-screen.tsx:72 | REMOVED | `description={ view === "mine" ? "Everything assigned to you, by deadline." : view === "workload" ? "Open task hours against each person's weekly capacity." : effectiveScope === "team" ? "Tasks of everyone below you in the reporting line." : "Your tasks." }` | — |
| frontend/src/features/tasks/components/assign-task-sheet.tsx:203 | REMOVED | `<SheetDescription>One owner, a size and a deadline. You can assign only to people below you.</SheetDescription> </SheetHeader>` | `<SheetDescription>You can assign only to people below you.</SheetDescription> </SheetHeader>` |
| frontend/src/features/tasks/components/assign-task-sheet.tsx:424 | REMOVED | `<SheetDescription>One owner, a size and a deadline. You can assign only to people below you.</SheetDescription>` | `<SheetDescription>You can assign only to people below you.</SheetDescription>` |
| frontend/src/features/tasks/components/assign-task-sheet.tsx:220 | REMOVED | `<Field label="Task work" htmlFor="t-desc" hint="What has to be done, with any links, and what “done” looks like.">` | `<Field label="Task work" htmlFor="t-desc">` |
| frontend/src/features/tasks/components/task-bits.tsx:121 | REMOVED | `These are warnings, not errors. You can go back and change it, or continue.` | `These are warnings, not errors.` |
| frontend/src/features/tasks/components/task-views.tsx:257 | SHORTENED | `Drag a card to move it. Only moves your role allows are accepted; approvals need a rating, so they open the task.` | `Drag a card to move it. Approvals need a rating, so they open the task.` |
| frontend/src/features/approvals/components/approvals-screen.tsx:227 | SHORTENED | `description={ observer ? "You see every approval in the company. The Director decides; anything only you can sign off (the Director's own requests) is listed first." : "Everything waiting for your decision, from every module, in one place. Oldest first." }` | `description={observer ? "The Director decides. Your own sign-offs are listed first." : undefined}` |
| frontend/src/features/approvals/components/approvals-screen.tsx:181 | REMOVED | `View only. The person named on each row decides; you can follow progress here.` | `View only. The person named on each row decides.` |
| frontend/src/features/approvals/components/approvals-screen.tsx:269 | SHORTENED | `"Nothing needs your sign-off. Approvals are made by the Director; follow them below."` | `"Nothing needs your sign-off. The Director decides; follow them below."` |

## Notes for the owner

- Home: the line under the greeting is gone for every role.
- "Available when Module 11/13/14/15 is switched on" was a build-plan reference; it now reads "Not switched on yet." (the card's heading names the area).
- e2e/m12-system-live.spec.ts belongs to slices 12-13, but its lines 347 and 380 check Home text from this slice, so only those two lines were updated.

## Kept (when in doubt, kept)

- Home empty-card texts ("No open tasks. Nice.", "Nothing is waiting for your decision.", …), "Billing isn't available to you.", "Finance figures can't be shown right now. Try again", "Amounts in <currency>", "A backup is running now.", "Stored on this server, not off-site.", "N won deal(s) waiting for manager confirmation.", Next step line on the payroll card.
- Assign task: "XL tasks must be split into smaller tasks before they are assigned.", "Optional. Lets finance show profit by project.", "Filled in from the size.", checklist and repeat hints, messages "<name> will be notified." and "Open Assign task to carry on where you stopped."
- Review pop-up: "Approve it with a rating, or send it back with a reason. One of the two is required." (states a requirement; kept when in doubt), "The task goes back to the person for rework, with this reason.", "The rating goes straight into the employee's figures."
- Extension pop-up (current deadline, original kept, counts as late), deadline pop-up "A reason is required and the change is logged.", "Tasks already made stay. No new ones are created after this."
- "Personal reminders. Only you see them and they are not scored." (privacy), "Estimated hours count toward the weekly capacity." (what a number means), all task empty screens.
- Approvals: "Nobody approves their own request", "A rating from 1 to 5 is required. It goes straight into the scorecard.", "The requester sees this reason. It is saved in the audit log.", "Nothing is waiting for your decision. New requests appear here and in the bell.", "No approvals are pending anywhere in your reporting line."

## Tests changed

Each check still proves the screen works; none was deleted or skipped.

| File:line (before) | Change | Before | After |
|---|---|---|---|
| e2e/m12-system-live.spec.ts:347 | updated | `words: ['Cash in bank', 'View only. You see every approval; the Director makes the decision.'],` | `words: ['Cash in bank', 'View only. The Director decides.'],` |
| e2e/m12-system-live.spec.ts:380 | updated | `await expect(main.getByText(/Available when Module (13\|14\|15) is switched on/)).toHaveCount(0);` | `await expect(main.getByText('Not switched on yet.', { exact: true })).toHaveCount(0);` |

## Checks run

- `npx vitest run src/features/tasks src/features/approvals src/features/home`: 2 files, 13 tests passed (approvals `server-inbox` included).
- `npx tsc --noEmit -p tsconfig.json`: exit 0.
- `npx eslint src/features/home/components src/features/tasks/components src/features/approvals/components ../e2e/m12-system-live.spec.ts`: 0 errors (1 warning: the e2e file is outside the frontend lint base, so it is not linted there).
- Not run (by instruction): Playwright `m2-live`, `m5-live`, `m12-system-live`. `m2-live` and `m5-live` check none of the changed text.
