-- Edited copies of the financial statements (Module 10). Additive only: one new table, nothing else changes.
-- A copy is a document a person edits by hand and can delete. The books, snapshots and final marks are not touched by it.

CREATE TABLE "statement_copies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "statement_type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "compare_from" DATE,
    "compare_to" DATE,
    "content" JSONB NOT NULL,
    "auto_totals" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_by" UUID,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "statement_copies_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "statement_copies_statement_type_updated_at_idx" ON "statement_copies"("statement_type", "updated_at");

ALTER TABLE "statement_copies" ADD CONSTRAINT "statement_copies_values" CHECK (
  "statement_type" IN ('balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive')
  AND "from_date" <= "to_date"
  AND ("compare_from" IS NULL) = ("compare_to" IS NULL)
  AND char_length("title") BETWEEN 1 AND 160
  AND "version" >= 1
  AND ("deleted_at" IS NULL) = ("deleted_by" IS NULL)
  AND COALESCE(jsonb_typeof("content") = 'object' AND jsonb_typeof("content" -> 'sections') = 'array', false)
);
