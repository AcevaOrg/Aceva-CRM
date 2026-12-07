# Field hints, type-your-own dropdowns, and journal entry notes

December 2026. Three changes to the forms, how to check them by hand, and the rules that keep them true. Written for whoever
works on the website or the ledger next.

## 1. Hint text in every text field

Every box a person types text into shows a grey example while it is empty ("For example: Office rent for December").

* **Where it applies:** every `<Input>`, `<Textarea>` and plain `<input>`/`<textarea>` in `frontend/src`, except fields the
  browser draws itself (date, month, time pickers, checkboxes, file pickers), where a hint cannot show.
* **Never empty boxes:** the settings `NumberInput`, the sales `NumInput` and the daily-log counters show 0 when cleared, so a
  typed example could never appear. They keep a `0` hint in the box. `OtpInput` is a row of digit boxes.
* **Rules for a hint:** a made-up example, never a real person, email or company (`name@example.com`, "Example Technologies");
  a value the field would accept (check the zod schema in `packages/contracts/src` or the form's own rule); plain English; any
  time in 12-hour form (8 PM, never 20:00); never an example password.
* **The guard:** `frontend/src/components/ui/hint-text.test.ts` reads every screen and fails with `file:line` for a text field
  without `placeholder`. In the rare case a field has no sensible example, put `data-no-hint` on it and say why in the review.
  The same test fails on a 24-hour time or an empty hint.

## 2. Dropdowns where you can type your own

`frontend/src/components/ui/select-or-type.tsx` is a dropdown with a last choice, "Other (type your own)". Picking it shows a
box (with a unit, such as "days") to write the value in; picking a listed choice hides the box again. The rules live in
`select-or-type-value.ts` (tested in `select-or-type-value.test.ts`).

Use it **only where the server accepts a value that is not on the list**. Today:

| Screen | Field | The server accepts |
|---|---|---|
| Sales, Add a lead | Country | any text up to 80 characters |
| Meetings, New meeting | Length | 5 to 480 minutes |
| Messages > Channels, Retention | Messages / Files are kept for | 30 to 3650 days |

The other dropdowns choose from fixed sets (a department, a bank account, a level, a status, a payment method): a typed value
would be refused, so they stay plain dropdowns. A party's payment terms are not saved by the server yet, and the invoice "Tax %"
list exists only in the demo (no sales tax, decision D13), so neither got it.

## 3. Notes on journal entries

A journal entry has a **Notes** box: a longer note (up to 2000 characters) the maker writes when composing the entry, next to
the short description.

* **Where:** the Notes box is in the new/edit entry form; the note shows on the entry's page ("Notes" card); the entry search
  (`q`) also looks in notes. API: `notes` on `POST /journal-entries`, `PATCH /journal-entries/:id`, and on every entry returned
  (`null` when none). See `docs/API.md`.
* **When it can change:** while the entry is a **draft**. A posted entry is never edited (database trigger), so its note never
  changes; to correct it, reverse the entry. A reversal does not copy the note, and entries the system creates (invoices,
  payroll, transfers) have none.
* **Limit:** 2000 characters, checked by the API (`packages/contracts`: `createEntrySchema`) and by the database
  (`journal_entries_notes_length`).
* **Database:** migration `20261214090000_journal_entry_notes` adds one nullable `notes` column and the length rule. It changes
  no existing row. It is applied with `npm run db:migrate -w backend` (`prisma migrate deploy`); never `db:reset` or
  `migrate dev` against Supabase.
* **Not changed:** the finance CSV/PDF exports have fixed columns and do not include notes.

## 4. Notes on the other finance records

Besides journal entries (section 3), these records have a Notes box (up to 2000 characters, blank = none, a payment card number is refused):

| Where | What you see |
|---|---|
| Bills and expenses | a Notes box in the new-bill form and in the pay-a-bill box; a bill row opens a sheet with the bill's Notes card (editable) |
| Clients and vendors | a Notes box in the add box; a Notes card on each client's or vendor's sheet (editable) |
| Clients and vendors, **Projects** tab (new) | the projects with their code, name and note; "Add project"; a project's Notes card (editable) |
| Accounts (and bank accounts) | a Notes box when adding an account; click an account's name to open its Notes card (editable) |
| Month close | a Notes card for each open month, and for closed months a Notes column that opens the card (editable in any status) |
| Invoices | a private **Internal note** next to the note the customer sees, in the invoice form and as a card on the invoice page (editable in any status, also after it is sent or paid); a Notes box when recording a payment |

A note with a run of 13 to 19 digits that passes the card check is refused with: "That looks like a payment card number, and card numbers must never be saved. If it is a reference or account number, write only its last 4 digits, for example: ref ending 1234." About 1 in 10 long reference numbers also pass that check, which is why the message says what to do instead of only refusing (the website shows it as "notes: ..."; the wording is `CARD_NUMBER_IN_NOTE_MESSAGE` in `packages/contracts/src/ledger.ts`). The internal note is for the team only: it is not on the invoice preview, the invoice document or any email to the customer, and the document code is typed so that it cannot receive it. Notes are plain text and are saved the moment you press Save note; they never change amounts or approvals. The server API for all of this is in `docs/API.md` ("Notes on finance records"); the database change is migration `20261215090000_finance_notes` (seven nullable columns, each with a 2000-character CHECK).

## 5. "+ Add new…" in dropdowns

A dropdown of existing records can end with **+ Add new…**. It opens a small box, creates the real record (the same one the Clients and vendors screen creates), waits until the lists show it, and selects it, so nobody has to leave the form. People who may not create the record do not see the choice (`finance.entry_create`; for an invoice's customer also `billing.manage`).

| Form | Dropdown |
|---|---|
| New journal entry | Project or client (adds a project: name and a short code made from the name); each line's Client or vendor (asks "client or vendor?" first); each line's Account (adds an account) |
| New bill | Vendor (adds a vendor); Expense or asset account (adds an account: name, kind, and the next free code of that kind, for example 5901 for an expense) |
| New invoice | Customer (opens the existing New client box) |

Code: `src/components/ui/select-with-add.tsx` (the dropdown), `src/features/ledger/components/quick-add.tsx` (the small boxes for a client or vendor, a project and an account), `src/features/ledger/quick-add-logic.ts` (the project code rule, tested). Projects could not be created from the website before. This is different from section 2 (type your own value): a project, client or vendor is a record, so "add new" creates one instead of keeping a typed text.

## How to check by hand

1. **Hints:** open a few forms (Add a lead, a new invoice, Settings > Company, the sign-in page). Every empty text box shows a
   grey example. Type a letter and it disappears.
2. **Type-your-own:** Sales > Add a lead > Country > "Other country (type it)": a box appears and takes any country.
   New meeting > Length > "Other length (type it)": type 75 and save; try 4 and 481 (refused). Messages > Channels > Retention:
   choose the other number of days, type 400 and save; leaving the box empty keeps Save switched off.
3. **Notes:** Finance > Ledger > New entry: write a note, save as draft, open the entry (Notes card), edit the draft and change
   or clear the note, submit and post it (the note stays, and "Continue editing" is gone). Search the ledger for a word that is
   only in a note.
4. **Finance notes:** Bills and expenses: add a bill with a note, click its row, change the note. Clients and vendors: open a client, add a note; open the Projects tab, add a project, open it and add a note. Accounts: click an account's name, add a note. Month close: add a note to a month. Invoice: open an invoice, add an Internal note, and check the preview on the left does not show it.
5. **+ Add new:** New journal entry: Project > "+ Add new…", type a name, Add project (it is selected). On a line: Client or vendor > "+ Add new…" > Client > a name. New bill: Vendor > "+ Add new…". Someone without finance entry rights does not see the choice.
