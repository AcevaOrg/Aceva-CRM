-- Module 12: the off-site copy of the backups (the second copy on the owner's own server). Hand written, additive: one new table.
--
--   backup_offsite_copies: one row per attempt, kept forever as history (insert-only).
--     action 'copy'    the run's three objects were sent to the second server. verified true: every one of them is there with the same
--                      SHA-256 as the local copy. verified false: the attempt failed, and error says why in a fixed, secret-free sentence.
--     action 'remove'  retention removed the local copy, so the run's three objects were removed from the second server too.
--                      verified true: they are gone. verified false: the removal failed (it is tried again).
--   destination: a fingerprint of where it went (server, port, user and folder), never the address itself. A copy counts only for the
--   place it was really sent to.
--
-- A row only ever concerns a run that succeeded, and a removal only a run whose local copy retention has already removed (pruned_at).
-- At most one verified copy and one verified removal per run and destination. The foreign key is the Prisma relation.

CREATE TABLE "backup_offsite_copies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "run_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "verified" BOOLEAN NOT NULL,
    "destination" TEXT NOT NULL,
    "copied_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "error" TEXT,

    CONSTRAINT "backup_offsite_copies_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "backup_offsite_copies_run_id_copied_at_idx" ON "backup_offsite_copies"("run_id", "copied_at" DESC);
-- Prisma cannot express a partial unique index: it exists only here.
CREATE UNIQUE INDEX "backup_offsite_copies_verified_once" ON "backup_offsite_copies"("run_id", "destination", "action") WHERE "verified";

ALTER TABLE "backup_offsite_copies" ADD CONSTRAINT "backup_offsite_copies_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "backup_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "backup_offsite_copies" ADD CONSTRAINT "backup_offsite_copies_action" CHECK ("action" IN ('copy', 'remove'));
ALTER TABLE "backup_offsite_copies" ADD CONSTRAINT "backup_offsite_copies_destination" CHECK ("destination" ~ '^[0-9a-f]{16}$');
-- A failed attempt says why; a verified one has no error.
ALTER TABLE "backup_offsite_copies" ADD CONSTRAINT "backup_offsite_copies_result" CHECK ("verified" = ("error" IS NULL));
ALTER TABLE "backup_offsite_copies" ADD CONSTRAINT "backup_offsite_copies_error" CHECK ("error" IS NULL OR (char_length("error") BETWEEN 1 AND 300 AND "error" !~ '[[:cntrl:]]'));

CREATE TRIGGER "backup_offsite_copies_insert_only" BEFORE UPDATE OR DELETE ON "backup_offsite_copies"
  FOR EACH ROW EXECUTE FUNCTION "prevent_modification"();
CREATE TRIGGER "backup_offsite_copies_no_truncate" BEFORE TRUNCATE ON "backup_offsite_copies"
  FOR EACH STATEMENT EXECUTE FUNCTION "prevent_modification"();

-- Defence in depth (the service checks first). A run that does not exist is left to the foreign key.
CREATE FUNCTION "check_backup_offsite_copy"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "backup_runs" r WHERE r."id" = NEW."run_id" AND r."status" <> 'succeeded') THEN
    RAISE EXCEPTION 'only a backup that succeeded has an off-site copy (offsite_run_not_copyable)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."action" = 'remove' AND EXISTS (SELECT 1 FROM "backup_runs" r WHERE r."id" = NEW."run_id" AND r."pruned_at" IS NULL) THEN
    RAISE EXCEPTION 'an off-site copy is removed only after retention removed the local copy (offsite_run_not_pruned)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "backup_offsite_copies_check_insert" BEFORE INSERT ON "backup_offsite_copies"
  FOR EACH ROW EXECUTE FUNCTION "check_backup_offsite_copy"();
