# Finance module: manual control

The Finance Manager (the person with the Finance duty) decides what goes into the books and into the statements. The system
keeps the records, adds them up and keeps their history. It never writes a journal entry, chooses an account or classifies a
figure by itself. Payroll is the one exception: approving a payroll run still posts its entry.

## The sections

| Menu item | Page | What it holds |
| --- | --- | --- |
| Daily records | `/finance/daily-records` | Money in and money out as it happens: date, title, description, category, amount, income or expense, paid, unpaid or pending, payment method, invoice file. Grouped by month with totals; a finished month shows its closing summary. |
| General ledger | `/finance/ledger` | Journal entries written by hand: Date, Titles & description, Debit, Credit, Type. Credit titles are indented. |
| Financial statements | `/finance/statements` | Cash flow, income, changes in equity and balance sheet, each prepared by hand. |
| Invoices | `/billing` | What clients owe and have paid. |
| Bills | `/finance/bills` | What Aceva owes and has paid. |
| Subscriptions | `/billing/subscriptions` | Services Aceva pays for, with plan, cost, renewal and payment status. |
| Insights | `/finance/insights` | Figures and charts from the final statements, by month, quarter or finance year. |

Taken out of the Finance menu on 2026-12-18: **Accounts**, **Clients and vendors** and **Banking** (their pages and screens are
gone; the server routes and all stored records stay, because bills, invoices and the ledger use them). What replaces them:

- A new account is added with "+ Add new account" in any account list of the General ledger, a new client or vendor with
  "+ Add new" in its list, and the Finance person adds USD rates with the "USD rates" button on the General ledger page.
- Bank statement import, matching and transfers have no screen now. The month close item "Bank reconciled" stays done while no
  statement lines are imported.

## Nothing is entered twice

Saving a daily record, an invoice, a bill, a payment or a subscription changes no account. To put one in the books, use
**Make entry** on the record (or **Add link** on a journal entry), then write the entry. The entry keeps the record's
reference (`DR-`, `INV-`, `BILL-` or `SUB-` number; a subscription also the month). Linking a record that another entry
already holds is refused with `already_posted` until the person confirms it.

Insights reads final statements only. Invoices, bills and subscriptions are not added to those figures.

## Journal entries: who approves

An entry is saved as a draft, and can be saved before debits equal credits. **Finalize** needs them equal.

| Entry | What Finalize does |
| --- | --- |
| Own manual, reversal, transfer or opening entry, at or below the large-entry amount | Posts at once |
| Above the large-entry amount | Waits for the Director |
| Any line on a share capital or loan account | Waits for the Director |
| Reversal of an entry the Director approved | Waits for the Director |
| An entry the Director approved before and that was opened again | Waits for the Director |

The large-entry amount is **Settings > Finance > Director approves above**; only the Director changes it. The database checks
the first two rules again, so they cannot be bypassed through the server.

## Changing and deleting an entry

Anyone with the Finance duty opens a hand-made entry from the General ledger and uses **Edit**, also after it is finalized or
while it waits for the Director. Its maker can also use **Delete**. Both ask for a reason. **Edit** takes the place of Reverse.

- **Edit** turns the entry back into a draft. It is out of the books until it is finalized again, and the history shows the
  reason and what the entry said before. When someone other than its maker edits it, they become its maker (so nobody approves
  their own entry); the first maker stays in the history and the audit log. If the Director holds the Finance duty and edits an
  entry that needs approval (it is large, touches capital or a loan, or the Director had approved it), the approver is chosen as for
  any entry the Director makes: the CEO / Founder / Owner.
- **Delete** (its maker only) takes it out of the books and the ledger list. The record stays in the database, and the reason is in
  the audit log. This includes an entry the Director approved: the Director is not asked first.
- **Reverse** is shown only where Edit is not possible: an entry of a closed month, an entry matched to a bank statement line, an
  entry the system created. An entry that has already been reversed offers neither (delete the reversal first).

A draft can be deleted by its maker as before. A closed month takes no entries.

## Financial statements

The Finance Manager creates a statement for a period, adds lines to its sections and types each amount. The posted ledger of
the period is shown beside it; adding an account or a ledger line from there is a choice, and the section is chosen by the
person. Totals are worked out by one shared function (`computeFinanceStatement` in `packages/contracts`), used by the server
and the website.

- A balance sheet shows Assets against Liabilities plus Equity and the difference. It cannot be made final while they differ,
  and nothing is adjusted automatically.
- A final statement cannot change. Reopening it needs a reason, which stays in its history.
- There is one final statement per type and period.
- With the server, the statements worked out from the books (Module 10) have no tab on the screen; their data and
  server endpoints are unchanged.

## Insights

For each month, quarter or finance year: revenue, expenses, net profit or loss, cash inflows, outflows and net cash flow,
assets, liabilities and equity. A period uses the statement for exactly that period; failing that, the statements that lie
inside it and do not overlap are added up, and the period is marked as partly covered. Balance sheet and equity figures are
the latest in the period. A period with no final statement is left empty, not shown as zero.

## Invoices, bills and subscriptions

- An invoice or bill can be changed while it has no payment and no ledger entry of its own.
- **Mark unpaid** takes a payment back with a reason; the payment is kept as removed.
- Deleting a bill cancels it with a reason. Deleting a subscription hides it and keeps its history.
- Invoices and bills take PDF, image, Excel and ZIP attachments up to 10 MB.
- Card numbers are refused in every text field.

## Who can do what

The Finance duty prepares and finalizes. The Director views, approves large and capital or loan entries, keeps
subscriptions too, and changes the limit. Every create, change, finalize, reopen, link and delete is written to the audit
log with the person and the time.

## For developers

- `FINANCE_WORKFLOW=manual` is the default. `classic` restores the earlier posting behaviour; only the older automated tests
  use it (`backend/test/helpers/app.ts`, `e2e/playwright.config.ts`). The screens are built for `manual`.
- Database change: `backend/prisma/migrations/20261222090000_finance_module_manual`. It adds tables and columns and relaxes a
  few `NOT NULL` rules; it deletes nothing and fills the new columns of the existing daily expenses.
- The screens are live only (module switch `m9`). The demo shows "not connected" for the new ones and keeps its old mock
  screens.
- Tests: `backend/test/finance-manual.test.ts`. Run database tests with `DATABASE_POOL_MAX=10`; a small local value such as 3
  makes concurrent tests time out.
