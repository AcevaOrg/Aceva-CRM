-- Fixed salary payroll (replaces the approval-chain payroll). Adds only: a note on a payroll line, the record of a salary
-- being paid, and one relaxed rule: a LOCKED month may be opened again while no salary in it is marked paid.
-- Nothing is deleted; existing runs, lines, advances, payslips and tax slabs stay as they are. The one data change: a run that
-- was still waiting for approval (stage prepared or reviewed) goes back to draft, so it is open in the new payroll and can be
-- locked there (the approval steps no longer exist).

ALTER TABLE "payroll_lines" ADD COLUMN "note" TEXT;

CREATE TABLE "payroll_payments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "line_id" UUID NOT NULL,
  "paid_on" DATE NOT NULL,
  "method" TEXT NOT NULL,
  "reference" TEXT,
  "recorded_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payroll_payments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "payroll_payments_line_id_key" ON "payroll_payments"("line_id");
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "payroll_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_method_check" CHECK ("method" IN ('bank_transfer', 'cash', 'cheque', 'other'));

UPDATE "payroll_runs" SET "stage" = 'draft', "returned_note" = 'Moved back to open when payroll became the fixed salary payroll' WHERE "stage" IN ('prepared', 'reviewed');

-- A locked month (stage approved) never changes, except that it may go back to draft (opened again) while none of its
-- salaries is marked paid. Everything else of the earlier rule stays: no deletes, month and number never change, and the
-- ledger-entry columns of an approved run follow the earlier retry rule.
CREATE OR REPLACE FUNCTION "protect_payroll_run"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payroll runs are never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.stage = 'approved' THEN
    IF NEW.stage = 'draft' THEN
      IF NEW.month <> OLD.month OR NEW.number <> OLD.number
         OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id OR NEW.payment_entry_id IS DISTINCT FROM OLD.payment_entry_id THEN
        RAISE EXCEPTION 'a payroll month that is opened again keeps its month, number and ledger entries' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.journal_entry_id IS NOT NULL OR OLD.payment_entry_id IS NOT NULL THEN
        RAISE EXCEPTION 'a payroll month the earlier payroll posted to the ledger cannot be opened again' USING ERRCODE = 'P0001';
      END IF;
      IF EXISTS (SELECT 1 FROM "payroll_payments" p JOIN "payroll_lines" l ON l.id = p.line_id WHERE l.run_id = OLD.id) THEN
        RAISE EXCEPTION 'a payroll month with salaries marked paid cannot be opened again' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.stage <> OLD.stage OR NEW.month <> OLD.month OR NEW.number <> OLD.number
       OR NEW.working_days IS DISTINCT FROM OLD.working_days OR NEW.tax_slab_set_id IS DISTINCT FROM OLD.tax_slab_set_id
       OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
      RAISE EXCEPTION 'a locked payroll month cannot be changed; open it again first' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id
       AND NOT (OLD.journal_entry_id IS NOT NULL AND EXISTS (SELECT 1 FROM "journal_entries" e WHERE e.id = OLD.journal_entry_id AND e.status = 'rejected')) THEN
      RAISE EXCEPTION 'a locked payroll month cannot be changed: its salary entry can only be replaced after the ledger rejected it' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.payment_entry_id IS NOT NULL AND NEW.payment_entry_id IS DISTINCT FROM OLD.payment_entry_id
       AND NOT EXISTS (SELECT 1 FROM "journal_entries" e WHERE e.id = OLD.payment_entry_id AND e.status = 'rejected') THEN
      RAISE EXCEPTION 'a locked payroll month cannot be changed: its payment entry can only be replaced after the ledger rejected it' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
