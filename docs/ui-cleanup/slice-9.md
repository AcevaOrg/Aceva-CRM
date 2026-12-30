# Slice 9: Finance books

Text cleanup on branch `ui-cleanup-hours-behind`, 29 December 2026. Line numbers are the line in the last commit (HEAD) before the change.

**Counts:** 3 removed, 4 shortened, 7 kept and listed below for review. 

## Changed text

| File:line (before) | Change | Before | After |
|---|---|---|---|
| frontend/src/features/finance/components/bills-screen.tsx:163 | SHORTENED | `description="What the company has to pay and what it has paid. Nothing here goes into the ledger by itself."` | `description="Not posted to the ledger automatically."` |
| frontend/src/features/finance/components/daily-records-screen.tsx:70 | SHORTENED | `description="Money received, money paid and what is still open, written down as it happens. Nothing here goes into the ledger by itself."` | `description="Not posted to the ledger automatically."` |
| frontend/src/features/finance/components/daily-records-screen.tsx:346 | REMOVED | `<CardDescription>Newest first. Select a month to see its records.</CardDescription>` | — |
| frontend/src/features/finance/components/ledger-book-screen.tsx:88 | SHORTENED | `description="Journal entries, typed in by hand. Debits and credits must be equal before an entry is finalized. Open an entry to edit or delete it."` | `description="Debits and credits must be equal to finalize."` |
| frontend/src/features/finance/components/finance-statements-screen.tsx:70 | SHORTENED | `description="Prepared by the Finance Manager. The general ledger is shown for reference; you choose what goes into each statement, and the totals are worked out for you."` | `description="The general ledger is for reference only."` |
| frontend/src/features/finance/components/insights-dashboard.tsx:106 | REMOVED | `description="From the finalized financial statements only. Invoices, bills and subscriptions are not added in, so nothing is counted twice. Amounts are in PKR."` | `description="From finalized statements only. Amounts in PKR."` |
| frontend/src/features/finance/components/insights-dashboard.tsx:211 | REMOVED | `The same figures as the charts, exact to the paisa. A dash means no final statement covers it.` | `A dash means no final statement covers it.` |

## Notes for the owner

- The plan's short texts are used word for word for Bills, Daily records, General ledger, Statements and Insights.

## Kept (when in doubt, kept)

- Edit, delete and lock warnings: "Use this for a payment recorded by mistake…", "It leaves the list and totals. The reason is kept in the audit log.", daily-record and statement delete pop-ups, "It goes back to a draft so you can correct it…"
- "In PKR. This writes no ledger entry: make one from the record when you want it in the books.", "A link only says what the entry is for. It changes no amounts.", "The entry and the record stay as they are."
- "Nothing is linked. Link the daily record, invoice, bill or subscription this entry is for." (empty-screen next step) and the other empty screens.
- Field hints: "Optional, for your own reference. The books change only by journal entry.", "Optional. Transfer or cheque number. Never a card number.", "PDF, photo, Excel or ZIP, up to 10 MB", "Empty = the transaction date", "Optional. Printed under the statement."
- "What 1 USD was worth in PKR on a day. A USD entry starts from the latest saved rate.", "Finalized entries of this period. Nothing is added unless you add it.", "It starts empty, as a draft. You add the lines."
- Number hints on Bills and Daily records cards; month card line (record count, closed or running).
- Messages about balance: "Saved as a draft, but it does not balance", "It does not balance", "It now counts in the Insights dashboard."

## Tests changed

None. No unit or browser test checks the changed sentences.

## Checks run

- No unit tests exist in features/finance; `npx vitest run src/features/billing src/features/finance` ran the billing ones (passed).
- `npx tsc --noEmit -p tsconfig.json` (shared run with slice 8): exit 0.
- `npx eslint src/features/finance/components` (in the slice 8 run): 0 errors.
- Not run (by instruction): Playwright `all-modules-smoke` and the click-through the plan asks for. No browser test checks the changed text.
