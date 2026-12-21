-- Finance module, manual control (docs/FINANCE-MODULE.md).
-- Daily records, the general ledger finalized by the Finance Manager, hand-prepared financial statements, invoices, bills and
-- subscriptions that never post to the ledger by themselves, and links from a journal entry to the record it came from.
--
-- FORWARD ONLY AND NON-DESTRUCTIVE: new tables, new nullable columns, a few NOT NULL rules relaxed, and one new permission
-- grant. No row is deleted and no existing value is changed, apart from filling the new columns of existing daily expenses.

-- ---------------------------------------------------------------------------------------------------- 1. journal entries

ALTER TABLE "journal_entries"
  ADD COLUMN "finalized_by" UUID,
  ADD COLUMN "removed_at" TIMESTAMPTZ(3),
  ADD COLUMN "removed_by" UUID;

-- The account type shown on a ledger line. Empty = the type of its account.
ALTER TABLE "journal_lines" ADD COLUMN "account_type" "account_group";

-- A posted entry was either approved by a second person or finalized by its maker (small entries only, see the trigger).
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_posted_has_approver";
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_posted_has_approver"
  CHECK ("status" <> 'posted' OR "approved_by" IS NOT NULL OR "finalized_by" IS NOT NULL);
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_finalized_by_maker"
  CHECK ("finalized_by" IS NULL OR ("finalized_by" = "maker_id" AND "approved_by" IS NULL));
-- Only a draft can be deleted. A deleted draft becomes a hidden, rejected entry: the row and its number are kept, and
-- everything that already ignores rejected entries (reports, month close, one live reversal) ignores it too.
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_removed_is_rejected"
  CHECK ("removed_at" IS NULL OR "status" = 'rejected');

CREATE OR REPLACE FUNCTION "protect_journal_entry"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'journal entries are never deleted; reverse a posted entry instead' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.status <> 'draft' THEN
    RAISE EXCEPTION 'a journal entry starts as a draft (invalid_transition)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('posted', 'rejected') THEN
    RAISE EXCEPTION 'a % journal entry can never be edited (reverse it instead)', OLD.status USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status = 'pending_approval')
    OR (OLD.status = 'draft' AND NEW.status = 'rejected' AND NEW.removed_at IS NOT NULL)
    OR (OLD.status = 'pending_approval' AND NEW.status IN ('posted', 'rejected'))) THEN
    RAISE EXCEPTION 'a journal entry cannot go from % to % (invalid_transition)', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'pending_approval' AND (
       NEW.entry_date <> OLD.entry_date OR NEW.currency <> OLD.currency OR NEW.exchange_rate <> OLD.exchange_rate
       OR NEW.total_base <> OLD.total_base OR NEW.maker_id <> OLD.maker_id OR NEW.source <> OLD.source) THEN
    RAISE EXCEPTION 'an entry waiting for approval cannot be edited; reject it first' USING ERRCODE = 'P0001';
  END IF;
  -- Finalizing without a second person: only the maker's own manual work, never above the large-entry amount and never
  -- on a share capital or loan account. The server checks the same; this is the backstop.
  IF TG_OP = 'UPDATE' AND NEW.status = 'posted' AND OLD.status <> 'posted' AND NEW.approved_by IS NULL THEN
    IF NEW.finalized_by IS DISTINCT FROM NEW.maker_id
       OR NEW.source::text NOT IN ('manual', 'reversal', 'transfer', 'opening')
       OR NEW.total_base > COALESCE((SELECT f.step_up_above FROM finance_settings f WHERE f.id = 1), 0)
       OR EXISTS (
         SELECT 1 FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id
          WHERE l.entry_id = NEW.id AND (a.requires_owner_approval OR a.statement_role::text IN ('share_capital', 'loan'))
       )
    THEN
      RAISE EXCEPTION 'this entry needs the approval of a second person (approval_required)' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM finance_periods p WHERE p.month = to_char(NEW.entry_date, 'YYYY-MM') AND p.status = 'closed') THEN
    RAISE EXCEPTION '% is closed (period_closed)', to_char(NEW.entry_date, 'YYYY-MM') USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.entry_date <> OLD.entry_date
     AND EXISTS (SELECT 1 FROM finance_periods p WHERE p.month = to_char(OLD.entry_date, 'YYYY-MM') AND p.status = 'closed') THEN
    RAISE EXCEPTION '% is closed (period_closed)', to_char(OLD.entry_date, 'YYYY-MM') USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- A journal entry linked to the daily record, invoice, bill or subscription it was entered for. Reference only: nothing is
-- ever posted from these records by the system.
CREATE TABLE "journal_entry_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "entry_id" UUID NOT NULL,
    "record_type" TEXT NOT NULL,
    "record_id" UUID NOT NULL,
    -- The unique source reference shown to people: DR-2026-0001, INV-2026-0001, BILL-2026-0001, SUB-2026-0001.
    "reference" TEXT NOT NULL,
    -- 'YYYY-MM' for a subscription (it is paid again every period), else empty.
    "period" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    CONSTRAINT "journal_entry_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "journal_entry_links_type" CHECK ("record_type" IN ('daily_record', 'invoice', 'bill', 'subscription')),
    CONSTRAINT "journal_entry_links_period" CHECK ("period" = '' OR "period" ~ '^\d{4}-\d{2}$')
);
CREATE UNIQUE INDEX "journal_entry_links_entry_record_key" ON "journal_entry_links"("entry_id", "record_type", "record_id");
CREATE INDEX "journal_entry_links_record_idx" ON "journal_entry_links"("record_type", "record_id");
ALTER TABLE "journal_entry_links" ADD CONSTRAINT "journal_entry_links_entry_id_fkey"
  FOREIGN KEY ("entry_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------------------------------------------------------------------------------------ 2. daily records

CREATE SEQUENCE "daily_record_seq";

ALTER TABLE "daily_expenses"
  ADD COLUMN "number" TEXT,
  ADD COLUMN "record_type" TEXT NOT NULL DEFAULT 'expense',
  ADD COLUMN "category" TEXT,
  ADD COLUMN "description" TEXT,
  ADD COLUMN "payment_status" TEXT NOT NULL DEFAULT 'paid',
  ADD COLUMN "paid_on" DATE,
  ADD COLUMN "payment_method" TEXT;

-- Existing expenses were money already spent: paid on their own day. Numbers follow the order they were written down.
UPDATE "daily_expenses" d
   SET "number" = 'DR-' || to_char(d."expense_date", 'YYYY') || '-' || lpad(n.rank::text, 4, '0'),
       "paid_on" = d."expense_date"
  FROM (SELECT "id", row_number() OVER (ORDER BY "created_at", "id") AS rank FROM "daily_expenses") n
 WHERE n."id" = d."id";
SELECT setval('daily_record_seq', GREATEST((SELECT count(*) FROM "daily_expenses"), 1), (SELECT count(*) FROM "daily_expenses") > 0);

ALTER TABLE "daily_expenses"
  ALTER COLUMN "number" SET DEFAULT ((('DR-'::text || to_char(now(), 'YYYY'::text)) || '-'::text) || lpad((nextval('daily_record_seq'::regclass))::text, 4, '0'::text)),
  ALTER COLUMN "number" SET NOT NULL;
CREATE UNIQUE INDEX "daily_expenses_number_key" ON "daily_expenses"("number");
ALTER TABLE "daily_expenses" ADD CONSTRAINT "daily_expenses_record_type" CHECK ("record_type" IN ('income', 'expense'));
ALTER TABLE "daily_expenses" ADD CONSTRAINT "daily_expenses_payment_status" CHECK ("payment_status" IN ('paid', 'unpaid', 'pending'));
ALTER TABLE "daily_expenses" ADD CONSTRAINT "daily_expenses_category" CHECK ("category" IS NULL OR char_length("category") <= 80);
ALTER TABLE "daily_expenses" ADD CONSTRAINT "daily_expenses_description" CHECK ("description" IS NULL OR char_length("description") <= 2000);

-- -------------------------------------------------------------------------------------------- 3. invoices, bills, payments

ALTER TABLE "invoices" ADD COLUMN "description" TEXT;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_description_length" CHECK ("description" IS NULL OR char_length("description") <= 2000);
-- Without automatic postings a line or a bill needs no ledger account: the accountant chooses accounts in the journal entry.
ALTER TABLE "invoice_lines" ALTER COLUMN "account_id" DROP NOT NULL;
ALTER TABLE "bills" ALTER COLUMN "account_id" DROP NOT NULL;
ALTER TABLE "bills" ADD COLUMN "category" TEXT;
ALTER TABLE "bills" ADD CONSTRAINT "bills_category_length" CHECK ("category" IS NULL OR char_length("category") <= 80);

ALTER TABLE "payments" ALTER COLUMN "bank_account_id" DROP NOT NULL;
ALTER TABLE "payments"
  ADD COLUMN "removed_at" TIMESTAMPTZ(3),
  ADD COLUMN "removed_by" UUID,
  ADD COLUMN "removed_reason" TEXT;

ALTER TABLE "receipts" ADD COLUMN "invoice_id" UUID;
CREATE INDEX "receipts_invoice_id_idx" ON "receipts"("invoice_id");
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_invoice_id_fkey"
  FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ------------------------------------------------------------------------------------------------------- 4. subscriptions

ALTER TYPE "subscription_period" ADD VALUE IF NOT EXISTS 'custom';

ALTER TABLE "subscriptions"
  ADD COLUMN "description" TEXT,
  ADD COLUMN "start_date" DATE,
  ADD COLUMN "custom_months" INTEGER,
  ADD COLUMN "payment_status" TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN "payment_method" TEXT,
  ADD COLUMN "associated_account" TEXT,
  ADD COLUMN "removed_at" TIMESTAMPTZ(3),
  ADD COLUMN "removed_by" UUID;
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_payment_status" CHECK ("payment_status" IN ('paid', 'unpaid', 'pending'));
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_custom_months" CHECK ("custom_months" IS NULL OR "custom_months" BETWEEN 1 AND 120);

ALTER TABLE "subscription_costs"
  ADD COLUMN "payment_status" TEXT NOT NULL DEFAULT 'unpaid',
  ADD COLUMN "paid_on" DATE,
  ADD COLUMN "payment_method" TEXT;
ALTER TABLE "subscription_costs" ADD CONSTRAINT "subscription_costs_payment_status" CHECK ("payment_status" IN ('paid', 'unpaid'));

-- ------------------------------------------------------------------------------- 5. hand-prepared financial statements

CREATE TABLE "finance_statements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "statement_type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "period_from" DATE NOT NULL,
    "period_to" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID NOT NULL,
    "finalized_at" TIMESTAMPTZ(3),
    "finalized_by" UUID,
    "removed_at" TIMESTAMPTZ(3),
    "removed_by" UUID,
    CONSTRAINT "finance_statements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "finance_statements_type" CHECK ("statement_type" IN ('cash-flow', 'income', 'equity', 'balance-sheet')),
    CONSTRAINT "finance_statements_status" CHECK ("status" IN ('draft', 'final')),
    CONSTRAINT "finance_statements_title" CHECK (char_length(btrim("title")) BETWEEN 1 AND 200),
    CONSTRAINT "finance_statements_period" CHECK ("period_to" >= "period_from"),
    CONSTRAINT "finance_statements_final" CHECK (("status" = 'final') = ("finalized_at" IS NOT NULL AND "finalized_by" IS NOT NULL)),
    CONSTRAINT "finance_statements_removed_is_draft" CHECK ("removed_at" IS NULL OR "status" = 'draft')
);
CREATE INDEX "finance_statements_type_period_idx" ON "finance_statements"("statement_type", "period_to");
-- One final statement of a kind for a period, so the dashboard never counts a period twice.
CREATE UNIQUE INDEX "finance_statements_one_final" ON "finance_statements"("statement_type", "period_from", "period_to")
  WHERE "status" = 'final' AND "removed_at" IS NULL;

CREATE TABLE "finance_statement_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "statement_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    -- The part of the statement the Finance Manager put the line in (revenue, current_asset, inflow...).
    "section" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "note" TEXT,
    -- What the line was taken from, when it was picked from the general ledger. Reference only.
    "account_id" UUID,
    "journal_line_id" UUID,
    CONSTRAINT "finance_statement_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "finance_statement_lines_title" CHECK (char_length(btrim("title")) BETWEEN 1 AND 200)
);
CREATE INDEX "finance_statement_lines_statement_idx" ON "finance_statement_lines"("statement_id", "position");
CREATE INDEX "finance_statement_lines_account_idx" ON "finance_statement_lines"("account_id");
CREATE INDEX "finance_statement_lines_journal_line_idx" ON "finance_statement_lines"("journal_line_id");
ALTER TABLE "finance_statement_lines" ADD CONSTRAINT "finance_statement_lines_statement_id_fkey"
  FOREIGN KEY ("statement_id") REFERENCES "finance_statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "finance_statement_lines" ADD CONSTRAINT "finance_statement_lines_account_id_fkey"
  FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ----------------------------------------------------------------------------- 6. the Finance Manager manages subscriptions

-- The log line is written only when the grant is really added here (another change may have given it already).
WITH added AS (
  INSERT INTO "duty_permissions" ("duty_id", "permission_id")
  SELECT d.id, p.id FROM "duties" d JOIN "permissions" p ON p.key = 'subscriptions.manage'
  WHERE d.key = 'finance'
  ON CONFLICT DO NOTHING
  RETURNING 1
)
INSERT INTO "audit_log" ("actor_id", "action", "target_type", "target_id", "reason", "details")
SELECT NULL, 'roles.permissions.changed', 'duty_permissions', 'finance_module_manual',
  'Finance module: the Finance duty manages subscriptions',
  '{"added": {"finance duty": ["subscriptions.manage"]}, "removed": {}}'::jsonb
WHERE EXISTS (SELECT 1 FROM added);

-- The web roles of the database host never read these tables (the server connects with its own role).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE "journal_entry_links", "finance_statements", "finance_statement_lines" FROM %I', r);
      EXECUTE format('REVOKE ALL ON SEQUENCE "daily_record_seq" FROM %I', r);
    END IF;
  END LOOP;
END $$;
