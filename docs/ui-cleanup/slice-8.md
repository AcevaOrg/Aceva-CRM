# Slice 8: Billing and Subscriptions

Text cleanup on branch `ui-cleanup-hours-behind`, 29 December 2026. Line numbers are the line in the last commit (HEAD) before the change.

**Counts:** 10 removed, 2 shortened, 10 kept and listed below for review. 

## Changed text

| File:line (before) | Change | Before | After |
|---|---|---|---|
| frontend/src/features/billing/components/billing-screen.tsx:51 | REMOVED | `title="Invoices" description="Customer invoices: what has been paid and what is still receivable, with payments and reminders."` | `title="Invoices"` |
| frontend/src/features/billing/components/invoice-editor.tsx:209 | REMOVED | `description="Fill in the details on the left. The right side shows exactly what the customer will receive."` | — |
| frontend/src/features/billing/components/subscriptions-screen.tsx:70 | REMOVED | `title="Subscriptions" description="Tools, domains and services Aceva pays for, who owns each one, and when it renews."` | `title="Subscriptions"` |
| frontend/src/features/billing/components/billing-settings.tsx:75 | SHORTENED | `Only what is filled in here is printed. Nothing is made up.` | `Only filled-in fields are printed.` |
| frontend/src/features/billing/components/billing-settings.tsx:96 | REMOVED | `The invoice and the reminders to the client. Staff reminders go through notifications either way.` | `Staff reminders go through notifications either way.` |
| frontend/src/features/billing/components/invoice-editor.tsx:302 | REMOVED | `"No sales tax is added to invoices (decision D13)."` | `"No sales tax is added to invoices."` |
| frontend/src/features/billing/components/invoice-editor.tsx:350 | SHORTENED | `The client gets them by email once customer emails are set up in the billing settings; the assigned staff member is reminded in the app. Paid and cancelled invoices never get a reminder.` | `Sent by email once customer emails are on. Paid and cancelled invoices get none.` |
| frontend/src/features/billing/components/invoice-editor.tsx:381 | REMOVED | `<Field label="Description (optional)" htmlFor="description" hint="What the invoice is for, in a sentence or two.">` | `<Field label="Description (optional)" htmlFor="description">` |
| frontend/src/features/billing/components/billing-overview.tsx:129 | REMOVED | `Created automatically when a deal was marked Won. Check the scope and amount, then issue it.` | `Created when a deal was marked Won. Check scope and amount, then issue it.` |
| frontend/src/features/billing/components/billing-overview.tsx:198 | REMOVED | `Aceva&apos;s own tools and services. The owner is reminded before each one renews.` | `The owner is reminded before each one renews.` |
| frontend/src/features/billing/components/subscription-forms.tsx:112 | REMOVED | `, { description: "The change is saved in the audit log." });` | `);` |
| frontend/src/features/billing/components/subscription-forms.tsx:216 | REMOVED | `Readings are typed in (no provider API is connected). The responsible person is told when usage nears the limit.` | `The responsible person is told when usage nears the limit.` |

## Notes for the owner

- "(decision D13)" removed from the tax line, as approved.
- "14 days and account 4100 are development defaults, not confirmed accounting policy." stays until you confirm the real values.

## Kept (when in doubt, kept)

- "Nothing is sent to the client until it is approved." (m13-live:54), "Never printed on the invoice or sent to the customer" lines, "Never a card number.", payment and cancel effects and their messages.
- Defaults card: "Used for new invoices; each invoice can change its own reminders and terms. 14 days and account 4100 are development defaults, not confirmed accounting policy."
- Invoice files "PDF, photo, Excel or ZIP, up to 10 MB. Never sent to the customer.", "Nothing is posted by itself. Make the journal entry when you book it.", recurring and email-history card lines, "No reminders. The customer only receives the invoice itself."
- "View only. The finance person creates invoices and records payments.", "View only. The Director changes these settings."
- Number hints on Billing and Subscriptions cards (currency, what is counted).
- "Several clients have exactly this name. Choose the right one; nothing is picked for you." and the matching card line.
- Subscriptions: delete pop-up, "A change of plan, cost or renewal date is kept in the history.", "This provider has no usage API, so the value is typed in. Your name is saved with it.", "One record per month. Changing it later is saved in the audit log.", "Next 90 days. The owner is reminded…", renewal log line, usage empty screen.
- Message "Cost removed · The old amount is in the audit log." (says where the removed amount can be found; kept when in doubt).
- Subscription form line "Tools, domains, mailboxes and services Aceva pays for." (kept when in doubt).
- Demo-only tax line "Tax: 15% Sindh sales tax on services for local customers; exports are zero-rated." (money).

## Tests changed

Each check still proves the screen works; none was deleted or skipped.

| File:line (before) | Change | Before | After |
|---|---|---|---|
| e2e/m13-live.spec.ts:47 | updated | `await expect(page.getByText('No sales tax is added to invoices (decision D13).')).toBeVisible();` | `await expect(page.getByText('No sales tax is added to invoices.', { exact: true })).toBeVisible();` |

## Checks run

- `npx vitest run src/features/billing src/features/finance`: billing `live-api` (reads invoice-preview.tsx and invoice-detail.tsx) and `mock-api` passed.
- `npx tsc --noEmit -p tsconfig.json` (one run covering slices 8 and 9): exit 0.
- `npx eslint src/features/billing/components src/features/finance/components src/features/access/api.ts src/features/sales/components/reports-screen.tsx`: 0 errors, 2 warnings that were there before (react-hook-form `watch()`).
- Not run (by instruction): Playwright `m13-live`, `costing-and-popups`. m13-live:47 updated; m13-live:54 and costing-and-popups check unchanged text.
