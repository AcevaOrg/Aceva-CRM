-- Module 12, migration 3 of 3: backups. Hand written, additive, new tables only.
--
--   1. backup_runs: one row per backup run, kept forever as history. A run starts as "running" and moves to "succeeded" or "failed"
--      exactly once. A succeeded run must say where the encrypted database copy is, its SHA-256 and which key sealed it (without those
--      three a copy cannot be restored, so the database refuses to call the run a success). After that the row is frozen, with one
--      exception: retention may set pruned_at, once, when it removes the copy. Rows are never deleted.
--   2. backup_restore_tests: the record of a restore test, automatic (the server's own monthly check) or manual (a Director or CTO
--      recorded a real restore on a test server). Insert-only, and only about a run that succeeded.
--
-- The word lists below are the ones of packages/contracts/src/backup.ts (triggers, statuses, restore kinds); a pure test
-- (src/common/m12-sql-lists.test.ts) compares them with this file. The foreign keys to employees are in SQL only (a Prisma relation
-- would need a back-field on the finished Employee model). The columns match backend/src/backup/rules/backup-rules.ts (BackupRunFact):
-- is_monthly and pruned_at are there because the retention rules read them; "daily" and "monthly" (what the screen calls the kind) are
-- is_monthly false and true, and "scheduled" and "manual" are the trigger.

-- ---- 1. backup_runs --------------------------------------------------------------------------------------------------------------
CREATE TABLE "backup_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "trigger" TEXT NOT NULL,
    "is_monthly" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'running',
    "target" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "db_ref" TEXT,
    "files_ref" TEXT,
    "manifest_ref" TEXT,
    "db_bytes" BIGINT,
    "files_bytes" BIGINT,
    "db_sha256" TEXT,
    "files_sha256" TEXT,
    "files_count" INTEGER,
    "key_id" TEXT,
    "pg_dump_version" TEXT,
    "schema_migration" TEXT,
    "audit_head_seq" INTEGER,
    "audit_head_hash" TEXT,
    "error" TEXT,
    "triggered_by" UUID,
    "dedupe_key" TEXT NOT NULL,
    "pruned_at" TIMESTAMPTZ(3),

    CONSTRAINT "backup_runs_pkey" PRIMARY KEY ("id")
);

-- backup.nightly:<Pakistan day> or backup.manual:<uuid>: two servers racing for the same night make one run.
CREATE UNIQUE INDEX "backup_runs_dedupe_key_key" ON "backup_runs"("dedupe_key");
CREATE INDEX "backup_runs_started_at_idx" ON "backup_runs"("started_at" DESC);
CREATE INDEX "backup_runs_status_started_at_idx" ON "backup_runs"("status", "started_at" DESC);

ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_triggered_by_fkey" FOREIGN KEY ("triggered_by") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_trigger" CHECK ("trigger" IN ('scheduled', 'manual'));
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_status" CHECK ("status" IN ('running', 'succeeded', 'failed'));
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_target" CHECK ("target" ~ '^[a-z][a-z0-9_-]{0,39}$');
-- A nightly run is started by the server (nobody), a manual run by a person; the key says which, and for which night or run.
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_trigger_shape" CHECK (
  ("trigger" = 'scheduled' AND "triggered_by" IS NULL AND "dedupe_key" ~ '^backup\.nightly:[0-9]{4}-[0-9]{2}-[0-9]{2}$')
  OR ("trigger" = 'manual' AND "triggered_by" IS NOT NULL AND "dedupe_key" ~ '^backup\.manual:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
);
-- A running run has not finished; every other run has, and not before it started.
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_finished" CHECK (
  ("status" = 'running') = ("finished_at" IS NULL)
  AND ("finished_at" IS NULL OR "finished_at" >= "started_at")
);
-- THE rule: a succeeded run can be restored. It has the database object, its checksum and the key that sealed it.
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_succeeded_complete" CHECK (
  "status" <> 'succeeded' OR ("db_ref" IS NOT NULL AND "db_sha256" IS NOT NULL AND "key_id" IS NOT NULL)
);
-- Object keys are what the target stores: parts of letters, digits, dot, dash and underscore that start with a letter or digit,
-- separated by "/" (so no "..", no leading slash, no empty part), at most 200 characters.
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_refs" CHECK (
  ("db_ref" IS NULL OR (char_length("db_ref") <= 200 AND "db_ref" ~ '^[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*)*$'))
  AND ("files_ref" IS NULL OR (char_length("files_ref") <= 200 AND "files_ref" ~ '^[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*)*$'))
  AND ("manifest_ref" IS NULL OR (char_length("manifest_ref") <= 200 AND "manifest_ref" ~ '^[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*)*$'))
);
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_checksums" CHECK (
  ("db_sha256" IS NULL OR "db_sha256" ~ '^[0-9a-f]{64}$')
  AND ("files_sha256" IS NULL OR "files_sha256" ~ '^[0-9a-f]{64}$')
  AND ("files_ref" IS NULL) = ("files_sha256" IS NULL)
);
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_sizes" CHECK (
  ("db_bytes" IS NULL OR "db_bytes" >= 0) AND ("files_bytes" IS NULL OR "files_bytes" >= 0) AND ("files_count" IS NULL OR "files_count" >= 0)
);
-- The audit chain head at backup time (the outside anchor): a number and a hash, or neither.
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_audit_head" CHECK (
  ("audit_head_seq" IS NULL) = ("audit_head_hash" IS NULL)
  AND ("audit_head_seq" IS NULL OR "audit_head_seq" >= 1)
  AND ("audit_head_hash" IS NULL OR "audit_head_hash" ~ '^[0-9a-f]{64}$')
);
-- key_id names the key that sealed the copy (a fingerprint or the label of BACKUP_ENCRYPTION_KEY_ID), never the key.
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_texts" CHECK (
  ("key_id" IS NULL OR "key_id" ~ '^[A-Za-z0-9._-]{1,64}$')
  AND ("pg_dump_version" IS NULL OR char_length("pg_dump_version") BETWEEN 1 AND 40)
  AND ("schema_migration" IS NULL OR char_length("schema_migration") BETWEEN 1 AND 120)
  AND ("error" IS NULL OR (char_length("error") BETWEEN 1 AND 1000 AND "error" !~ '[[:cntrl:]]'))
);
-- Only a copy that exists can be pruned, and not before it started.
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_pruned" CHECK ("pruned_at" IS NULL OR ("status" = 'succeeded' AND "pruned_at" >= "started_at"));

-- The state machine. One function for UPDATE, DELETE and TRUNCATE.
--   DELETE and TRUNCATE: refused (a run is history).
--   UPDATE of a running run: it must move to succeeded or failed (not stay running), and may change only the result columns; who,
--     when it started, where it goes (trigger, target, started_at, triggered_by, dedupe_key) and pruned_at stay as they were.
--   UPDATE of a finished run: refused, except that a succeeded run which is not yet pruned may get pruned_at (once) and nothing else.
-- "Compared as JSON" means a column added later is frozen too, unless this list is changed on purpose.
CREATE FUNCTION "backup_runs_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  result_columns text[] := ARRAY['status', 'finished_at', 'is_monthly', 'db_ref', 'files_ref', 'manifest_ref', 'db_bytes', 'files_bytes',
    'db_sha256', 'files_sha256', 'files_count', 'key_id', 'pg_dump_version', 'schema_migration', 'audit_head_seq', 'audit_head_hash', 'error'];
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'backup runs are history and are never deleted (backup_run_no_delete)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD."status" = 'running' THEN
    IF NEW."status" = 'running' THEN
      RAISE EXCEPTION 'a running backup can only move to succeeded or failed (backup_run_final_once)' USING ERRCODE = 'P0001';
    END IF;
    IF (to_jsonb(NEW) - result_columns) IS DISTINCT FROM (to_jsonb(OLD) - result_columns) THEN
      RAISE EXCEPTION 'a backup run cannot change who started it, when, or where it goes (backup_run_identity)' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'succeeded' AND OLD."pruned_at" IS NULL AND NEW."pruned_at" IS NOT NULL
     AND (to_jsonb(NEW) - 'pruned_at') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'pruned_at') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'a finished backup run cannot change (backup_run_immutable)' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER "backup_runs_guard_update" BEFORE UPDATE ON "backup_runs"
  FOR EACH ROW EXECUTE FUNCTION "backup_runs_guard"();
CREATE TRIGGER "backup_runs_guard_delete" BEFORE DELETE ON "backup_runs"
  FOR EACH ROW EXECUTE FUNCTION "backup_runs_guard"();
CREATE TRIGGER "backup_runs_no_truncate" BEFORE TRUNCATE ON "backup_runs"
  FOR EACH STATEMENT EXECUTE FUNCTION "backup_runs_guard"();

-- ---- 2. backup_restore_tests -----------------------------------------------------------------------------------------------------
-- An automatic test is by the server (no person) and lists what it checked; a manual record is by a person and has no checks.
-- note is 3 to 500 characters (what was checked), duration_min 0 to 600.
CREATE TABLE "backup_restore_tests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "run_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "tested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tested_by" UUID,
    "ok" BOOLEAN NOT NULL,
    "duration_min" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT NOT NULL,
    "checks" JSONB,

    CONSTRAINT "backup_restore_tests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "backup_restore_tests_tested_at_idx" ON "backup_restore_tests"("tested_at" DESC);
CREATE INDEX "backup_restore_tests_run_id_idx" ON "backup_restore_tests"("run_id");

ALTER TABLE "backup_restore_tests" ADD CONSTRAINT "backup_restore_tests_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "backup_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "backup_restore_tests" ADD CONSTRAINT "backup_restore_tests_tested_by_fkey" FOREIGN KEY ("tested_by") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "backup_restore_tests" ADD CONSTRAINT "backup_restore_tests_kind" CHECK ("kind" IN ('automatic', 'manual'));
ALTER TABLE "backup_restore_tests" ADD CONSTRAINT "backup_restore_tests_kind_shape" CHECK (
  ("kind" = 'automatic' AND "tested_by" IS NULL AND ("checks" IS NULL OR jsonb_typeof("checks") = 'object'))
  OR ("kind" = 'manual' AND "tested_by" IS NOT NULL AND "checks" IS NULL)
);
ALTER TABLE "backup_restore_tests" ADD CONSTRAINT "backup_restore_tests_duration" CHECK ("duration_min" BETWEEN 0 AND 600);
ALTER TABLE "backup_restore_tests" ADD CONSTRAINT "backup_restore_tests_note" CHECK (char_length("note") BETWEEN 3 AND 500 AND "note" !~ '[[:cntrl:]]');

CREATE TRIGGER "backup_restore_tests_insert_only" BEFORE UPDATE OR DELETE ON "backup_restore_tests"
  FOR EACH ROW EXECUTE FUNCTION "prevent_modification"();
CREATE TRIGGER "backup_restore_tests_no_truncate" BEFORE TRUNCATE ON "backup_restore_tests"
  FOR EACH STATEMENT EXECUTE FUNCTION "prevent_modification"();

-- Defence in depth (the service checks first and answers 409 run_not_restorable): a test is only about a run that succeeded. A run
-- that does not exist is left to the foreign key.
CREATE FUNCTION "check_backup_restore_test"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "backup_runs" r WHERE r."id" = NEW."run_id" AND r."status" <> 'succeeded') THEN
    RAISE EXCEPTION 'a restore test can only be about a backup run that succeeded (run_not_restorable)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "backup_restore_tests_check_insert" BEFORE INSERT ON "backup_restore_tests"
  FOR EACH ROW EXECUTE FUNCTION "check_backup_restore_test"();
