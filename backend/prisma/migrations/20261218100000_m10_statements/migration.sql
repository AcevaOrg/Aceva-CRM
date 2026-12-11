-- Module 10: financial statements. Hand written, additive, and safe on a database that already holds the chart of accounts.
--
--   1. the enum account_statement_role (24 values: what a ledger account IS, design 3.2)
--   2. the nullable column ledger_accounts.statement_role
--   3. rows that already exist: clear is_oci on non-equity accounts, then give every account its role (same rules as
--      defaultStatementRole in backend/src/statements/rules/statement-roles.ts). Both steps run BEFORE the checks exist, so
--      nothing can be refused, and the role step only fills rows whose role is still empty.
--   4. the checks on ledger_accounts (role fits the group, a bank account is cash, OCI only on equity)
--   5. the trigger that locks the mapping once the account has posted lines in a closed month (mapping_locked)
--   6. the two insert-only tables statement_snapshots and statement_finals, with their defence-in-depth insert triggers
--   7. the partial index journal_entries_posted_date (the ONLY migration that creates it)
--
-- On a fresh database the chart does not exist yet when this runs, so steps 3 have nothing to do; the seed
-- (prisma/seed-cycle3.ts) then writes the roles of the development chart. The statements between the "BEGIN" and "END" marker lines
-- of step 3 are run by a test (test/m10-migration.test.ts) against every combination of group, flag and system role and compared
-- with defaultStatementRole, so the SQL and the TypeScript rules cannot drift apart.

-- ---- 1. the enum (same order as STATEMENT_ROLES in statement-roles.ts) -------------------------------------------------------
CREATE TYPE "account_statement_role" AS ENUM (
  'cash', 'receivable', 'prepayment', 'tax_asset', 'other_asset', 'fixed_asset', 'accumulated_depreciation',
  'payable', 'salary_payable', 'tax_payable', 'accrued', 'customer_advance', 'other_liability', 'loan',
  'share_capital', 'retained_earnings', 'dividends', 'other_equity',
  'revenue', 'other_income', 'fx',
  'expense', 'depreciation', 'finance_cost'
);

-- ---- 2. the column ---------------------------------------------------------------------------------------------------------
ALTER TABLE "ledger_accounts" ADD COLUMN "statement_role" "account_statement_role";

-- ---- 3. accounts that already exist ----------------------------------------------------------------------------------------
-- 3a. Other comprehensive income lives on equity accounts only (M10-D2). The flag was never checked before, so clear it where it
--     sits on another group, and say so in the audit log (nothing happens, and nothing is written, when no account has it).
-- BEGIN oci_clear
WITH cleared AS (
  UPDATE "ledger_accounts" SET "is_oci" = false WHERE "is_oci" AND "account_group" <> 'equity' RETURNING "code"
)
INSERT INTO "audit_log" ("actor_id", "action", "target_type", "target_id", "reason", "details")
SELECT NULL, 'finance.account.oci_cleared', 'ledger_accounts', 'm10_statements',
  'Module 10: the OCI flag is only valid on an equity account, so it was cleared on the accounts listed',
  jsonb_build_object('count', count(*), 'codes', jsonb_agg("code" ORDER BY "code"))
FROM cleared
HAVING count(*) > 0;
-- END oci_clear

-- 3b. The role of every account that has none, by the rules of defaultStatementRole (R3). Order of the rules: a bank asset is
--     cash; a system role names its own role (only where the role fits the group: fx_gain_loss fits income and expense); income is
--     revenue and expense is expense; a liability flagged "report to the Owner" is a loan; an equity account with the OCI flag is
--     other_equity, a flagged one is share_capital, any other is retained_earnings; everything else stays empty for the accountant.
-- BEGIN role_backfill
WITH wanted AS (
  SELECT "id", ((CASE
    WHEN "account_group" = 'asset' AND "is_bank" THEN 'cash'
    WHEN "account_group" = 'asset' AND "system_role" = 'accounts_receivable' THEN 'receivable'
    WHEN "account_group" = 'asset' AND "system_role" = 'employee_advances' THEN 'prepayment'
    WHEN "account_group" = 'liability' AND "system_role" = 'accounts_payable' THEN 'payable'
    WHEN "account_group" = 'liability' AND "system_role" = 'salary_payable' THEN 'salary_payable'
    WHEN "account_group" = 'liability' AND "system_role" = 'tax_payable' THEN 'tax_payable'
    WHEN "account_group" = 'liability' AND "system_role" = 'payroll_deductions' THEN 'accrued'
    WHEN "account_group" = 'expense' AND "system_role" = 'salary_expense' THEN 'expense'
    WHEN "account_group" IN ('income', 'expense') AND "system_role" = 'fx_gain_loss' THEN 'fx'
    WHEN "account_group" = 'income' THEN 'revenue'
    WHEN "account_group" = 'expense' THEN 'expense'
    WHEN "account_group" = 'liability' AND "requires_owner_approval" THEN 'loan'
    WHEN "account_group" = 'equity' AND "is_oci" THEN 'other_equity'
    WHEN "account_group" = 'equity' AND "requires_owner_approval" THEN 'share_capital'
    WHEN "account_group" = 'equity' THEN 'retained_earnings'
  END)::text)::"account_statement_role" AS "role"
  FROM "ledger_accounts"
  WHERE "statement_role" IS NULL
),
filled AS (
  UPDATE "ledger_accounts" a SET "statement_role" = w."role"
  FROM wanted w
  WHERE a."id" = w."id" AND w."role" IS NOT NULL
  RETURNING a."code"
)
INSERT INTO "audit_log" ("actor_id", "action", "target_type", "target_id", "reason", "details")
SELECT NULL, 'finance.account.roles_backfilled', 'ledger_accounts', 'm10_statements',
  'Module 10: the statement role of existing accounts was filled in by the default rules; the accountant confirms each one',
  jsonb_build_object('count', count(*), 'codes', jsonb_agg("code" ORDER BY "code"))
FROM filled
HAVING count(*) > 0;
-- END role_backfill

-- The two updates above queue the deferred "Owner approval removal" check of Module 9 (it only looks at the Owner-approval flag, which
-- was not changed). PostgreSQL refuses to ALTER a table or add a trigger to it while trigger events are still queued ("cannot ALTER TABLE
-- because it has pending trigger events"), so run the queued checks now. Nothing is queued on a database with no accounts.
SET CONSTRAINTS ALL IMMEDIATE;

-- ---- 4. checks on ledger_accounts (added after the backfill, so the backfill is never refused) -------------------------------
-- The role must fit the group. Empty ("not mapped yet") is allowed. Same table as roleAllowedForGroup (R5).
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_role_group" CHECK (
  "statement_role" IS NULL
  OR ("account_group" = 'asset' AND "statement_role" IN ('cash', 'receivable', 'prepayment', 'tax_asset', 'other_asset', 'fixed_asset', 'accumulated_depreciation'))
  OR ("account_group" = 'liability' AND "statement_role" IN ('payable', 'salary_payable', 'tax_payable', 'accrued', 'customer_advance', 'other_liability', 'loan'))
  OR ("account_group" = 'equity' AND "statement_role" IN ('share_capital', 'retained_earnings', 'dividends', 'other_equity'))
  OR ("account_group" = 'income' AND "statement_role" IN ('revenue', 'other_income', 'fx'))
  OR ("account_group" = 'expense' AND "statement_role" IN ('expense', 'depreciation', 'finance_cost', 'fx'))
);
-- A bank account is cash.
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_bank_is_cash" CHECK (NOT "is_bank" OR COALESCE("statement_role" = 'cash', false));
-- Other comprehensive income lives on equity accounts only.
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_oci_is_equity" CHECK (NOT "is_oci" OR "account_group" = 'equity');

-- ---- 5. the mapping is locked once the account has posted lines in a closed month ------------------------------------------
-- Changing the role, the OCI flag or the bank flag would change figures of a closed month (and its snapshots), so it is refused.
-- The service checks the same thing first and answers 409 mapping_locked; this is the backstop.
CREATE FUNCTION "protect_account_mapping"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM journal_lines l
    JOIN journal_entries e ON e.id = l.entry_id
    JOIN finance_periods p ON p.month = to_char(e.entry_date, 'YYYY-MM')
    WHERE l.account_id = NEW.id AND e.status = 'posted' AND p.status = 'closed'
  ) THEN
    RAISE EXCEPTION 'account % has posted lines in a closed month, so its statement mapping cannot change (mapping_locked)', NEW.code USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ledger_accounts_role_locked" BEFORE UPDATE OF "statement_role", "is_oci", "is_bank" ON "ledger_accounts"
  FOR EACH ROW
  WHEN (OLD."statement_role" IS DISTINCT FROM NEW."statement_role" OR OLD."is_oci" IS DISTINCT FROM NEW."is_oci" OR OLD."is_bank" IS DISTINCT FROM NEW."is_bank")
  EXECUTE FUNCTION "protect_account_mapping"();

-- ---- 6. the two new tables (insert-only) -----------------------------------------------------------------------------------
-- CreateTable
CREATE TABLE "statement_snapshots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "month" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "statement_type" TEXT NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "finance_year_start_month" INTEGER NOT NULL,
    "usd_rate" DECIMAL(18,6),
    "usd_rate_date" DATE,
    "content" JSONB NOT NULL,
    "content_sha256" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "statement_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "statement_finals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "statement_type" TEXT NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "finance_year_start_month" INTEGER NOT NULL,
    "usd_rate" DECIMAL(18,6),
    "usd_rate_date" DATE,
    "content" JSONB NOT NULL,
    "content_sha256" TEXT NOT NULL,
    "marked_by" UUID NOT NULL,
    "marked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "statement_finals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "statement_snapshots_month_version_statement_type_key" ON "statement_snapshots"("month", "version", "statement_type");

-- CreateIndex
CREATE INDEX "statement_snapshots_month_statement_type_version_idx" ON "statement_snapshots"("month", "statement_type", "version" DESC);

-- CreateIndex
CREATE INDEX "statement_finals_statement_type_from_date_to_date_marked_at_idx" ON "statement_finals"("statement_type", "from_date", "to_date", "marked_at" DESC);

-- AddForeignKey (the Prisma model has no relation here, so the finished FinancePeriod model stays untouched)
ALTER TABLE "statement_snapshots" ADD CONSTRAINT "statement_snapshots_month_fkey" FOREIGN KEY ("month") REFERENCES "finance_periods"("month") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Checks. The statement types are the five statements; a snapshot is exactly one whole month; the hash is 64 hex characters;
-- the content is { sections: [...], checks: [...] } (design 3.5). COALESCE keeps a missing key from passing as NULL.
ALTER TABLE "statement_snapshots" ADD CONSTRAINT "statement_snapshots_values" CHECK (
  "month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
  AND "version" >= 1
  AND "statement_type" IN ('balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive')
  AND "finance_year_start_month" BETWEEN 1 AND 12
  AND ("usd_rate" IS NULL OR "usd_rate" > 0)
  AND ("usd_rate" IS NULL) = ("usd_rate_date" IS NULL)
  AND "content_sha256" ~ '^[0-9a-f]{64}$'
  AND "source" IN ('close', 'backfill')
  AND COALESCE(jsonb_typeof("content") = 'object' AND jsonb_typeof("content" -> 'sections') = 'array' AND jsonb_typeof("content" -> 'checks') = 'array', false)
);
ALTER TABLE "statement_snapshots" ADD CONSTRAINT "statement_snapshots_whole_month" CHECK (
  "from_date" = ("month" || '-01')::date
  AND "to_date" = (("month" || '-01')::date + INTERVAL '1 month' - INTERVAL '1 day')::date
);
ALTER TABLE "statement_finals" ADD CONSTRAINT "statement_finals_values" CHECK (
  "statement_type" IN ('balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive')
  AND "from_date" <= "to_date"
  AND "finance_year_start_month" BETWEEN 1 AND 12
  AND ("usd_rate" IS NULL OR "usd_rate" > 0)
  AND ("usd_rate" IS NULL) = ("usd_rate_date" IS NULL)
  AND "content_sha256" ~ '^[0-9a-f]{64}$'
  AND COALESCE(jsonb_typeof("content") = 'object' AND jsonb_typeof("content" -> 'sections') = 'array' AND jsonb_typeof("content" -> 'checks') = 'array', false)
);

-- Insert-only: no row is ever changed, removed or truncated (the function from the first migration, as the M4 and M7 tables use it).
CREATE TRIGGER "statement_snapshots_insert_only" BEFORE UPDATE OR DELETE ON "statement_snapshots"
  FOR EACH ROW EXECUTE FUNCTION "prevent_modification"();
CREATE TRIGGER "statement_snapshots_no_truncate" BEFORE TRUNCATE ON "statement_snapshots"
  FOR EACH STATEMENT EXECUTE FUNCTION "prevent_modification"();
CREATE TRIGGER "statement_finals_insert_only" BEFORE UPDATE OR DELETE ON "statement_finals"
  FOR EACH ROW EXECUTE FUNCTION "prevent_modification"();
CREATE TRIGGER "statement_finals_no_truncate" BEFORE TRUNCATE ON "statement_finals"
  FOR EACH STATEMENT EXECUTE FUNCTION "prevent_modification"();

-- Defence in depth (the service checks first and answers 409): a snapshot is only stored for a CLOSED month. A failing check does
-- not stop it: a snapshot is the record of what the books said, so it is stored and shown red.
CREATE FUNCTION "check_statement_snapshot"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM finance_periods p WHERE p.month = NEW.month AND p.status = 'closed') THEN
    RAISE EXCEPTION 'month % is not closed, so no statement snapshot can be stored (period_not_closed)', NEW.month USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "statement_snapshots_check_insert" BEFORE INSERT ON "statement_snapshots"
  FOR EACH ROW EXECUTE FUNCTION "check_statement_snapshot"();

-- Defence in depth: a statement is only marked final when EVERY month from its first to its last day is closed, and every check in
-- its content passed. A missing or malformed checks list counts as a failure.
CREATE FUNCTION "check_statement_final"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  open_month text;
BEGIN
  SELECT to_char(m, 'YYYY-MM') INTO open_month
  FROM generate_series(date_trunc('month', NEW.from_date::timestamp), date_trunc('month', NEW.to_date::timestamp), INTERVAL '1 month') AS m
  WHERE NOT EXISTS (SELECT 1 FROM finance_periods p WHERE p.month = to_char(m, 'YYYY-MM') AND p.status = 'closed')
  ORDER BY m
  LIMIT 1;
  IF open_month IS NOT NULL THEN
    RAISE EXCEPTION 'month % is not closed, so this statement cannot be marked final (period_not_closed)', open_month USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_typeof(NEW.content -> 'checks') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'a statement without its list of checks cannot be marked final (checks_failed)' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.content -> 'checks') AS c WHERE c -> 'pass' IS DISTINCT FROM 'true'::jsonb) THEN
    RAISE EXCEPTION 'a statement with a failing check cannot be marked final (checks_failed)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "statement_finals_check_insert" BEFORE INSERT ON "statement_finals"
  FOR EACH ROW EXECUTE FUNCTION "check_statement_final"();

-- ---- 7. the partial index the statements read through ----------------------------------------------------------------------
-- Prisma cannot express a partial index (like journal_entries_one_live_reversal, it exists only in SQL). No other migration may create it.
CREATE INDEX "journal_entries_posted_date" ON "journal_entries" ("entry_date") WHERE "status" = 'posted';
