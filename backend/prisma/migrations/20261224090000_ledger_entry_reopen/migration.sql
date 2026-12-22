-- Finance module (docs/FINANCE-MODULE.md): the maker of a hand-made journal entry may open it again, to change or delete it.
--
-- FORWARD ONLY AND NON-DESTRUCTIVE: one trigger function is replaced. No table, row or value changes.
--
-- Until now a posted entry could never change. It may now go back to draft, and only that: the move changes the status and the
-- approval marks, nothing else, so the figures are changed afterwards as on any draft (and finalized or approved again). An entry
-- with a reversal, an entry the system created and an entry of a closed month stay as they are. An entry waiting for approval may
-- be taken back the same way.

CREATE OR REPLACE FUNCTION "protect_journal_entry"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'journal entries are never deleted; reverse a posted entry instead' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.status <> 'draft' THEN
    RAISE EXCEPTION 'a journal entry starts as a draft (invalid_transition)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.status = 'rejected' OR (OLD.status = 'posted' AND NEW.status <> 'draft')) THEN
    RAISE EXCEPTION 'a % journal entry can never be edited (reverse it instead)', OLD.status USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status = 'pending_approval')
    OR (OLD.status = 'draft' AND NEW.status = 'rejected' AND NEW.removed_at IS NOT NULL)
    OR (OLD.status = 'pending_approval' AND NEW.status IN ('posted', 'rejected'))
    OR (OLD.status IN ('posted', 'pending_approval') AND NEW.status = 'draft')) THEN
    RAISE EXCEPTION 'a journal entry cannot go from % to % (invalid_transition)', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  -- Opening again: hand-made entries only, nothing but the status and the approval marks, and never once it has been reversed.
  IF TG_OP = 'UPDATE' AND OLD.status IN ('posted', 'pending_approval') AND NEW.status = 'draft' THEN
    IF OLD.source::text NOT IN ('manual', 'reversal', 'transfer', 'opening')
       OR NEW.source <> OLD.source OR NEW.number <> OLD.number OR NEW.maker_id <> OLD.maker_id
       OR NEW.entry_date <> OLD.entry_date OR NEW.currency <> OLD.currency OR NEW.exchange_rate <> OLD.exchange_rate
       OR NEW.total_base <> OLD.total_base OR NEW.description <> OLD.description
       OR NEW.reversal_of_id IS DISTINCT FROM OLD.reversal_of_id OR NEW.corrects_id IS DISTINCT FROM OLD.corrects_id
       OR NEW.approved_by IS NOT NULL OR NEW.finalized_by IS NOT NULL
    THEN
      RAISE EXCEPTION 'opening an entry again changes nothing else about it (invalid_transition)' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_id = OLD.id AND r.status <> 'rejected') THEN
      RAISE EXCEPTION 'this entry has been reversed and stays as it is (already_reversed)' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'pending_approval' AND NEW.status <> 'draft' AND (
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
