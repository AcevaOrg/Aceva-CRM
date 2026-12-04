-- Notes on the finance records: bills, payments, clients and vendors, projects, ledger accounts (bank accounts are ledger
-- accounts), the month close, and a private "internal note" on invoices.
--
-- ADDITIVE only: seven new nullable columns. No existing row changes and no existing rule changes: the bill, payment, party,
-- project and account tables have no edit protection, the invoice protection (protect_issued_invoice) lists the columns it
-- guards and "internal_notes" is not one of them, and a note is not accounting data. The length limit matches the API
-- (2000 characters). The internal note is for our team only: it is never printed on the invoice or sent to the customer.

ALTER TABLE "bills" ADD COLUMN "notes" TEXT;
ALTER TABLE "payments" ADD COLUMN "notes" TEXT;
ALTER TABLE "parties" ADD COLUMN "notes" TEXT;
ALTER TABLE "finance_projects" ADD COLUMN "notes" TEXT;
ALTER TABLE "ledger_accounts" ADD COLUMN "notes" TEXT;
ALTER TABLE "finance_periods" ADD COLUMN "notes" TEXT;
ALTER TABLE "invoices" ADD COLUMN "internal_notes" TEXT;

ALTER TABLE "bills" ADD CONSTRAINT "bills_notes_length" CHECK ("notes" IS NULL OR char_length("notes") <= 2000);
ALTER TABLE "payments" ADD CONSTRAINT "payments_notes_length" CHECK ("notes" IS NULL OR char_length("notes") <= 2000);
ALTER TABLE "parties" ADD CONSTRAINT "parties_notes_length" CHECK ("notes" IS NULL OR char_length("notes") <= 2000);
ALTER TABLE "finance_projects" ADD CONSTRAINT "finance_projects_notes_length" CHECK ("notes" IS NULL OR char_length("notes") <= 2000);
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_notes_length" CHECK ("notes" IS NULL OR char_length("notes") <= 2000);
ALTER TABLE "finance_periods" ADD CONSTRAINT "finance_periods_notes_length" CHECK ("notes" IS NULL OR char_length("notes") <= 2000);
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_internal_notes_length" CHECK ("internal_notes" IS NULL OR char_length("internal_notes") <= 2000);
