-- Module 11: the finance spreadsheet. Hand written, additive, and safe on a database that already holds ledger data.
--
--   1. the table sheet_views (saved views of the spreadsheet): checks on the name and on the definition, one name per owner
--      (ignoring capitals), an index on shared views, an index on the owner
--   2. the column journal_entries.corrects_id: the link from the CORRECTED COPY of a posted entry to the posted original it
--      replaces, with its foreign key, the shape check (manual source only, never itself) and the unique index that allows one
--      live corrected copy per original (a rejected copy does not block a new one)
--   3. the trigger that refuses to post a corrected copy before the reversal of its original is posted (correction_needs_reversal)
--   4. two partial indexes the spreadsheet filters read through (project and employee)
--
-- Nothing existing is changed: the new column is empty on every existing row, no existing check, trigger or index is touched, and
-- no row is updated. The partial index journal_entries_posted_date belongs to the Module 10 migration (20261218100000_m10_statements)
-- and is NOT created here. Prisma cannot express the partial and expression indexes, the checks or the trigger: they exist only in SQL.

-- ---- 1. sheet_views ------------------------------------------------------------------------------------------------------------
CREATE TABLE "sheet_views" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "owner_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "definition" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "sheet_views_pkey" PRIMARY KEY ("id")
);

-- The person who saved the view. Employees are archived, never deleted, so RESTRICT never gets in the way.
ALTER TABLE "sheet_views" ADD CONSTRAINT "sheet_views_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The name is 3 to 80 characters and is stored trimmed (so the unique index below cannot be got round with a trailing blank).
ALTER TABLE "sheet_views" ADD CONSTRAINT "sheet_views_name_length" CHECK (char_length(btrim("name")) BETWEEN 3 AND 80 AND "name" = btrim("name"));
-- The definition is one JSON object of at most 16 KB (measured on the text the database prints for it).
ALTER TABLE "sheet_views" ADD CONSTRAINT "sheet_views_definition_object" CHECK (jsonb_typeof("definition") = 'object');
ALTER TABLE "sheet_views" ADD CONSTRAINT "sheet_views_definition_size" CHECK (octet_length("definition"::text) <= 16384);

-- Two views of one person cannot share a name, whatever the capitals.
CREATE UNIQUE INDEX "sheet_views_owner_id_lower_name_key" ON "sheet_views" ("owner_id", lower("name"));
-- "Views others shared" reads only the shared rows.
CREATE INDEX "sheet_views_shared_idx" ON "sheet_views" ("shared") WHERE "shared";
-- "My views".
CREATE INDEX "sheet_views_owner_id_idx" ON "sheet_views"("owner_id");

-- ---- 2. journal_entries.corrects_id ----------------------------------------------------------------------------------------------
-- A posted entry is frozen by a trigger, so the link between an original and its corrected copy lives on the NEW entry (the copy);
-- "corrected by" is found by looking for the entry that points at the original. reversal_of_id cannot be used: Module 9 forces it to
-- be set only when source = 'reversal'.
ALTER TABLE "journal_entries" ADD COLUMN "corrects_id" UUID;
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_corrects_id_fkey" FOREIGN KEY ("corrects_id") REFERENCES "journal_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Only a manual entry can be a corrected copy, and never of itself. Every existing row has corrects_id NULL, so it passes.
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_correction_shape"
  CHECK ("corrects_id" IS NULL OR ("source" = 'manual' AND "corrects_id" <> "id"));

-- One live corrected copy per original; a rejected copy does not block a new one (the same idea as journal_entries_one_live_reversal).
CREATE UNIQUE INDEX "journal_entries_one_live_correction" ON "journal_entries" ("corrects_id")
  WHERE "corrects_id" IS NOT NULL AND "status" <> 'rejected';

-- ---- 3. the order of posting: reversal first, then the corrected copy --------------------------------------------------------------
-- Approving only the copy would count the entry twice in the books. The trigger acts only when a corrected copy (corrects_id set)
-- moves to posted; every other entry, and every other change of a corrected copy, is left to the Module 9 triggers (the move
-- draft -> pending approval -> posted, the immutability of a posted entry and the closed-month rule all still apply as they did).
CREATE FUNCTION "check_correction_order"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.corrects_id IS NOT NULL AND NEW.status = 'posted' AND OLD.status IS DISTINCT FROM 'posted'
     AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_id = NEW.corrects_id AND r.status = 'posted') THEN
    RAISE EXCEPTION 'the corrected copy % cannot be posted before the reversal of the entry it corrects is posted (correction_needs_reversal)', NEW.number USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "journal_entries_correction_order" BEFORE UPDATE ON "journal_entries"
  FOR EACH ROW WHEN (NEW."corrects_id" IS NOT NULL AND NEW."status" = 'posted' AND OLD."status" IS DISTINCT FROM 'posted')
  EXECUTE FUNCTION "check_correction_order"();

-- ---- 4. indexes for the spreadsheet filters --------------------------------------------------------------------------------------
-- (The posted-by-date index the insights read is journal_entries_posted_date, created by the Module 10 migration.)
-- (journal_entries.project_id already has its index, journal_entries_project_id_idx, from 20261213090000_foreign_key_indexes.)
CREATE INDEX "journal_lines_employee_id_idx" ON "journal_lines" ("employee_id") WHERE "employee_id" IS NOT NULL;
