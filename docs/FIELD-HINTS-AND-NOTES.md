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

## How to check by hand

1. **Hints:** open a few forms (Add a lead, a new invoice, Settings > Company, the sign-in page). Every empty text box shows a
   grey example. Type a letter and it disappears.
2. **Type-your-own:** Sales > Add a lead > Country > "Other country (type it)": a box appears and takes any country.
   New meeting > Length > "Other length (type it)": type 75 and save; try 4 and 481 (refused). Messages > Channels > Retention:
   choose the other number of days, type 400 and save; leaving the box empty keeps Save switched off.
3. **Notes:** Finance > Ledger > New entry: write a note, save as draft, open the entry (Notes card), edit the draft and change
   or clear the note, submit and post it (the note stays, and "Continue editing" is gone). Search the ledger for a word that is
   only in a note.
