-- Finance: daily expenses. Small everyday costs are written down one by one; once the month is over they are added to the
-- books together, as one journal entry.
-- FORWARD ONLY AND NON-DESTRUCTIVE: one new table and one new journal source. No existing row or column changes.
-- Rollback: the previous code never reads the new table, so it runs against this schema unchanged.

ALTER TYPE "journal_source" ADD VALUE IF NOT EXISTS 'daily_expense';

CREATE TABLE "daily_expenses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "expense_date" DATE NOT NULL,
    "title" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "invoice_key" TEXT,
    "invoice_filename" TEXT,
    "invoice_mime_type" TEXT,
    "invoice_size_bytes" INTEGER,
    "invoice_sha256" TEXT,
    "journal_entry_id" UUID,
    "removed_at" TIMESTAMPTZ(3),
    "removed_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "daily_expenses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "daily_expenses_title" CHECK (char_length(btrim("title")) BETWEEN 1 AND 200),
    CONSTRAINT "daily_expenses_amount" CHECK ("amount" > 0),
    -- An invoice file is either fully described or not there at all.
    CONSTRAINT "daily_expenses_invoice" CHECK (
      ("invoice_key" IS NULL AND "invoice_filename" IS NULL AND "invoice_mime_type" IS NULL AND "invoice_size_bytes" IS NULL AND "invoice_sha256" IS NULL)
      OR ("invoice_key" IS NOT NULL AND "invoice_filename" IS NOT NULL AND "invoice_mime_type" IS NOT NULL AND "invoice_size_bytes" > 0 AND "invoice_sha256" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "daily_expenses_invoice_key_key" ON "daily_expenses"("invoice_key");
CREATE INDEX "daily_expenses_expense_date_idx" ON "daily_expenses"("expense_date");
CREATE INDEX "daily_expenses_journal_entry_id_idx" ON "daily_expenses"("journal_entry_id");

ALTER TABLE "daily_expenses" ADD CONSTRAINT "daily_expenses_journal_entry_id_fkey"
  FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;
