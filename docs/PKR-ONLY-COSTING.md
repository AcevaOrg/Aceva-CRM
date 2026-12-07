# Costs and sales values are kept in PKR

The rule (2026-12-04): **subscription costs and everything in sales are in PKR (Pakistani rupees).** There is no USD choice any more in those places.

## What is PKR only

| Where | What changed |
|---|---|
| Subscriptions (Billing) | The cost of a subscription, and each month's cost line, are PKR. The form has no currency choice; "Cost (PKR)". |
| Sales deals | A new deal is PKR ("Estimated value (PKR)"). |
| Sales targets | The monthly "deals won" target is an amount in PKR. |
| Sales screens and the Home widget | Pipeline, Sales day, reports and the sales dashboard show PKR. The demo data is PKR too. |

Through the API: the `currency` field may be left out (it means PKR). Any other currency (USD, EUR, anything) is refused with `400` and the message "Costs and sales values are kept in PKR (Pakistani rupees)".

## What still has USD (on purpose)

The finance books keep the USD option, because money really arrives in dollars there:

- ledger and bank accounts, clients and vendors, journal entries, payments, exchange rates, month-end revaluation, statements, analysis
- invoices (a client can be billed in USD), recurring invoice rules, bills

A won deal creates an invoice draft in the deal's currency (PKR now). The commission lines are always PKR; a commission paid on an invoice in USD still shows the collected USD and its PKR value at the payments' rates.

## Data that was saved before

Nothing in the database structure changed (no migration). The currency list in the database still has USD, so rows saved earlier read as they were:

- a deal saved in USD still shows USD, and is totalled apart from PKR deals (never converted)
- a subscription saved in USD still shows USD, and the register converts it with the saved dollar rate (if there is none, it says so)

On the Supabase staging database, subscription SUB-2026-0001 (Apollo) and its 2026-12 cost line were relabelled from USD to PKR with the same amount (18145.00). Any other database (for example the live server's) keeps its own rows until someone does the same.

## Not changed (to decide)

The performance scorecard's sales detail has the fields `wonValueUsd` and `wonTargetUsd` in the shared contract (`packages/contracts/src/performance.ts`) and in the stored scorecard JSON. Only their ratio is used, nothing in the server fills them yet, and renaming them would change stored data, so they were left alone. The My performance screen still words that line as USD.

## Tests

- contracts: PKR default, USD and EUR refused for subscriptions, their costs, deals and monthly targets
- database tests: `m13-billing` (subscription and cost in PKR, USD refused), `m15-deals` (PKR default, USD/EUR refused on create and edit), `m15-targets-reports` (PKR target; a deal saved earlier in USD is shown apart), `m15-commission` (a deal saved earlier in USD with a USD invoice), plus the files that create deals
- a deal saved earlier in USD is simulated in tests by creating it in PKR and then changing its currency in the database
