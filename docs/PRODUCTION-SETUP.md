# Production setup (first time only)

For a new, empty production database. Server installation is not covered here.

**Never run against production:** `db:seed`, `db:seed:passwords`, `db:reset`, `db:migrate:dev` or `npm test`.

## 1. Before you start

- The code is installed with its development tools (migrate and bootstrap use `prisma` and `tsx`).
- The API settings are complete, **including outgoing email** (welcome and password reset emails).
- **Keep the background work on:** leave `BACKGROUND_WORKERS` unset (it is on in production) or set it to `on`, and keep
  `OUTBOX_DISPATCH_INTERVAL_MS` above 0 (leave it unset for 5000). With either one off, the routine mails held for a
  manager's daily summary do not arrive, and notices, emails or scheduled jobs stop (SETUP.md, "Module 12 setup",
  section 4). Backups stay off until the `BACKUP_*` settings are filled (same section 3 and
  [VPS-BACKUP-SETUP.md](VPS-BACKUP-SETUP.md)).
- A backup of the database is arranged.
- You have the Owner's and the Director's full names, their `@acevatech.com` addresses and the office name (and city).

## 2. Migrate and prepare

1. Apply the migrations: `npm run db:migrate -w backend`. On Supabase, use `~/aceva-db.sh deploy` instead
   ([SUPABASE-SETUP.md](SUPABASE-SETUP.md)).
2. `npm run db:generate -w backend`
3. `npm run build:contracts`

## 3. Create the first two people

1. Put the database address in the shell. The API's login is enough. Do not type the password into a command. If the
   settings are in `/etc/aceva/api.env`:

   ```bash
   export DATABASE_URL="$(sudo sed -n 's/^DATABASE_URL=//p' /etc/aceva/api.env)"
   ```

2. Check where you are connected. This changes nothing and ends with a refusal:

   ```bash
   npm run db:bootstrap -w backend
   ```

   Read the database name, the host **and the login**. On Supabase every database is called `postgres`, so check that
   the login ends with the production project's reference.

3. Run it for real, with the database name it showed:

   ```bash
   npm run db:bootstrap -w backend -- --confirm-database <database name> \
     --owner-name "<full name>" --owner-email <name>@acevatech.com \
     --director-name "<full name>" --director-email <name>@acevatech.com \
     --office "<office name>" --office-city "<city>"
   ```

   | Optional | Meaning |
   |---|---|
   | `--director-office`, `--director-office-city` | The Director works in another office |
   | `--owner-joining-date`, `--director-joining-date` | `YYYY-MM-DD`; today if left out |
   | `--with-chart-of-accounts` | Also load a starting chart of accounts. **Accountant to confirm.** Only possible in this run |

4. The two temporary passwords are shown **once**. Run this in a private terminal, do not save the output to a file,
   and give each person only their own password, privately. Then clear the screen and run `unset DATABASE_URL`.

What it does: loads the levels, permissions, roles, duties, departments and office(s), and creates the Owner and the
Director (who also gets the HR and sales-manager duties). It saves everything or nothing, writes the audit log, and
refuses if the database already has any employee.

It does not load working hours, leave types, holidays, task projects, finance settings, bank accounts, exchange rates or
tax slabs. These are company decisions.

If a temporary password is lost, use **Forgot password** on the sign-in page (needs working email). Without email, ask a
developer. The command cannot be run a second time.

## 4. First sign-in (Owner and Director)

Sign in with the Emp-ID and the temporary password, choose a new password, then set up the authenticator app.

## 5. Company setup (Director)

1. **Org:** choose department heads; add other offices.
2. **Settings:** working days and hours, leave types with their yearly days, and holidays. A work schedule can start
   only today or later, and days before the first one are not working days. Save it **before** attendance starts and
   before the first month you will run payroll for.
3. **People:** add the staff. For the finance person choose Level 4 and the Finance department, then give them the
   **Finance duty**. Only they can add ledger accounts and bank accounts and prepare payroll.
4. Set each person's pay before the first payroll.

## 6. Finance setup, in this order

Some steps may have no working screen yet (account roles have none; the finance settings screen shows an error while
nothing has been saved). For those, sign in to the website as the **Director**, open the browser console (F12) on that
page and paste this once. The prompts show what you type, so make sure nobody can see the screen, and never type a
password straight into the console.

```js
async function aceva(method, path, body) {
  const me = await (await fetch('/api/v1/auth/me', { credentials: 'include' })).json();
  const res = await fetch('/api/v1' + path, {
    method,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken },
    body: body ? JSON.stringify(body) : undefined,
  });
  console.log(res.status, await res.json());
}
// "Confirm again" (lasts 5 minutes). Run it before each save below.
const confirmAgain = () => aceva('POST', '/auth/step-up', { password: prompt('Your password'), code: prompt('6-digit code') });
```

Replace everything in `< >`. Each reason needs at least 5 characters and is kept in the audit log.

### 6.1 Finance settings (Director)

Until this is saved, no ledger entry, invoice, bill, payment or payroll entry can be submitted.

```js
await confirmAgain();
await aceva('PUT', '/settings/finance', {
  stepUpAbove: '<PKR amount: approving above it asks to confirm again>',
  ownerNotifyAbove: '<PKR amount: above it the Owner is told>',
  financeYearStartMonth: <1 to 12>,
  reason: '<reason>',
});
```

### 6.2 Chart of accounts (finance person)

Add the accountant's accounts on the Accounts screen. If you used `--with-chart-of-accounts`, the accountant checks every
account first. Remove "(accountant to confirm)" from a name only after that, by renaming the account. Every account also
needs its **statement role** (what it is in the financial statements); the accountant confirms the roles, because a wrong
one keeps the built-in checks green (M10-ACCEPTANCE.md, "Accountant sign-off").

### 6.3 Account roles (Director)

Automatic postings find accounts by role. Each role needs one account, and an account has one role. The account must be
in PKR, not a bank account, not archived and without sub-accounts. With `--with-chart-of-accounts` the roles are already
set; the accountant still checks them.

The usual way is the screen: **Settings, Finance, Account roles** (Director only; it asks for a reason and "confirm again").
Each role shows a list of the accounts that fit it. If a list is empty, the accountant adds the account first on the
Accounts screen (PKR, not a bank account, no sub-accounts). Until a role has an account, the posting that needs it is refused
with "No account is set for ..." and nothing is saved. The console route below does the same thing.

| Role | Account group |
|---|---|
| `accounts_receivable` | asset |
| `employee_advances` | asset |
| `accounts_payable` | liability |
| `salary_payable` | liability |
| `tax_payable` | liability |
| `payroll_deductions` | liability |
| `salary_expense` | expense |
| `fx_gain_loss` | income or expense |

```js
await aceva('GET', '/accounts');                          // find each account's id
await aceva('GET', '/settings/finance/account-roles');    // "account: null" is still missing
await confirmAgain();
await aceva('PUT', '/settings/finance/account-roles/<role>', { accountId: '<id>', reason: '<reason>' });
```

**Get this right before the first posting.** `salary_expense` and `fx_gain_loss` can be moved later, once the old
account has no entry waiting (draft or pending approval); earlier postings stay on it. The other six cannot be moved
once their account has any entry that was not rejected.

### 6.4 Bank accounts and exchange rates (finance person)

Add each real bank account with its bank name and number. If you work in USD, save the day's USD rate.

### 6.5 Income tax slabs (Director)

Payroll will not calculate without them. Use the figures the accountant gives. A rate is a fraction of 1 with up to four
decimals. The first slab starts at `0`, each slab starts where the one before ends, and only the last has `to: null`.

```js
await aceva('POST', '/settings/tax-slabs', {
  effectiveFrom: '<YYYY-MM-DD>',
  label: '<tax year and source>',
  slabs: [
    { from: '0', to: '<amount>', fixed: '<tax on income below "from">', rate: '<rate>' },
    { from: '<same amount>', to: null, fixed: '<amount>', rate: '<rate>' },
  ],
});
await aceva('GET', '/settings/tax-slabs');   // "current" shows what payroll uses
```

If you use a Settings screen instead, run the last line to confirm that payroll received the slabs. A version dated in
the future is saved but is not "current" yet.

### 6.6 Opening balances

The finance person enters them as a journal entry on the date the accountant chooses. The Director approves it.

## 7. What must be decided

**Accountant:**

- The chart of accounts: codes, names and groups, and which accounts are capital or loans (reported to the Owner).
- The account for each role, including where other payroll deductions belong.
- The finance year start month.
- The income tax slabs, the date they apply from, and who updates them each year.
- The date the books start, and the opening balances.
- The source of USD exchange rates.

**Management:**

- The two finance amounts in 6.1.
- Working hours, grace period, leave days and holidays.
- What invoices print: legal name, address, tax numbers and bank details. This is still open (D13 in
  [M7-M9-DECISIONS.md](M7-M9-DECISIONS.md)); check an invoice print before sending one to a client. Invoices take the
  company details from the **Billing settings**; Settings, Company details is a second copy that nothing reads yet, so
  keep both the same.

## 8. Check before real use

- `/settings/finance` answers `200`.
- `/settings/finance/account-roles` shows no `account: null`.
- `/settings/tax-slabs` shows a `current` version.
- Try one payroll calculation and check the figures with the accountant before preparing it. The calculation can be
  repeated while the run is not yet prepared.
