-- Module 16, sales tool integrations (plan section 21): Apollo (read only), MillionVerifier and the outreach mailboxes.
-- ADDITIVE ONLY: two new values on the M15.3 activity-kind enum, new tables with their indexes, constraints and
-- triggers. No existing column, constraint or trigger is changed.
-- (The two new enum values are not used anywhere in this script: PostgreSQL allows using them only after it commits.)

-- AlterEnum
ALTER TYPE "sales_activity_kind" ADD VALUE 'bounce';
ALTER TYPE "sales_activity_kind" ADD VALUE 'email_check';

-- CreateTable
CREATE TABLE "integration_connections" (
    "tool" TEXT NOT NULL,
    "secret_enc" TEXT,
    "key_last4" TEXT,
    "key_set_at" TIMESTAMPTZ(3),
    "key_set_by" UUID,
    "tested_at" TIMESTAMPTZ(3),
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "sync_every_min" INTEGER NOT NULL DEFAULT 15,
    "connected_at" TIMESTAMPTZ(3),
    "connected_by" UUID,
    "sync_from" DATE,
    "last_success_at" TIMESTAMPTZ(3),
    "failing_since" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "next_sync_at" TIMESTAMPTZ(3),
    "locked_until" TIMESTAMPTZ(3),
    "calls_used" INTEGER,
    "calls_limit" INTEGER,
    "credits_left" INTEGER,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_connections_pkey" PRIMARY KEY ("tool")
);

-- CreateTable
CREATE TABLE "integration_mailboxes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "address" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "imap_host" TEXT NOT NULL,
    "secret_enc" TEXT,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "last_success_at" TIMESTAMPTZ(3),
    "failing_since" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "sync_state" JSONB NOT NULL DEFAULT '{}',
    "removed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_mailboxes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_tool_users" (
    "tool" TEXT NOT NULL,
    "external_user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "gone_at" TIMESTAMPTZ(3),

    CONSTRAINT "integration_tool_users_pkey" PRIMARY KEY ("tool","external_user_id")
);

-- CreateTable
CREATE TABLE "integration_user_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tool" TEXT NOT NULL,
    "external_user_id" TEXT NOT NULL,
    "employee_id" UUID NOT NULL,
    "linked_at" TIMESTAMPTZ(3) NOT NULL,
    "linked_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by" UUID,
    "close_reason" TEXT,

    CONSTRAINT "integration_user_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tool" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "external_user_id" TEXT,
    "employee_id" UUID,
    "mailbox_address" TEXT,
    "contact_email" TEXT,
    "lead_id" UUID,
    "activity_id" UUID,
    "duplicate_of_id" UUID,
    "excluded_at" TIMESTAMPTZ(3),
    "assigned_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_sync_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tool" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3),
    "items" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "unmatched" INTEGER NOT NULL DEFAULT 0,
    "result" TEXT NOT NULL DEFAULT 'running',
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "error" TEXT,
    "requested_by" UUID,

    CONSTRAINT "integration_sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_raw_responses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tool" TEXT NOT NULL,
    "run_id" UUID,
    "endpoint" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "fetched_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "integration_raw_responses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_email_checks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email_hash" TEXT NOT NULL,
    "result" "sales_email_check" NOT NULL,
    "checked_at" TIMESTAMPTZ(3) NOT NULL,
    "requested_by" UUID NOT NULL,
    "lead_id" UUID,

    CONSTRAINT "integration_email_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable: an address being checked right now, so two servers never pay for the same check.
CREATE TABLE "integration_check_claims" (
    "email_hash" TEXT NOT NULL,
    "claimed_until" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "integration_check_claims_pkey" PRIMARY KEY ("email_hash")
);

-- CreateTable
CREATE TABLE "integration_credit_readings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "at" TIMESTAMPTZ(3) NOT NULL,
    "credits_left" INTEGER NOT NULL,

    CONSTRAINT "integration_credit_readings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_alerts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tool" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subject" TEXT NOT NULL DEFAULT '',
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "raised_at" TIMESTAMPTZ(3) NOT NULL,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "integration_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_count_flags" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "item_id" UUID NOT NULL,
    "flagged_by" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "flagged_at" TIMESTAMPTZ(3) NOT NULL,
    "resolution" TEXT,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "note" TEXT,

    CONSTRAINT "integration_count_flags_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "integration_mailboxes_address_idx" ON "integration_mailboxes"("address");
CREATE INDEX "integration_user_links_tool_external_user_id_idx" ON "integration_user_links"("tool", "external_user_id");
CREATE INDEX "integration_user_links_employee_id_idx" ON "integration_user_links"("employee_id");
CREATE UNIQUE INDEX "integration_items_tool_external_id_key" ON "integration_items"("tool", "external_id");
CREATE INDEX "integration_items_employee_id_occurred_at_idx" ON "integration_items"("employee_id", "occurred_at");
CREATE INDEX "integration_items_tool_external_user_id_idx" ON "integration_items"("tool", "external_user_id");
CREATE INDEX "integration_items_mailbox_address_occurred_at_idx" ON "integration_items"("mailbox_address", "occurred_at");
CREATE INDEX "integration_items_created_at_idx" ON "integration_items"("created_at");
CREATE INDEX "integration_sync_runs_tool_started_at_idx" ON "integration_sync_runs"("tool", "started_at");
CREATE INDEX "integration_raw_responses_fetched_at_idx" ON "integration_raw_responses"("fetched_at");
CREATE INDEX "integration_email_checks_email_hash_checked_at_idx" ON "integration_email_checks"("email_hash", "checked_at");
CREATE INDEX "integration_credit_readings_at_idx" ON "integration_credit_readings"("at");
CREATE INDEX "integration_alerts_tool_kind_subject_idx" ON "integration_alerts"("tool", "kind", "subject");
CREATE INDEX "integration_count_flags_item_id_idx" ON "integration_count_flags"("item_id");
CREATE INDEX "integration_count_flags_flagged_by_idx" ON "integration_count_flags"("flagged_by");

-- AddForeignKey
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_connected_by_fkey" FOREIGN KEY ("connected_by") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "integration_user_links" ADD CONSTRAINT "integration_user_links_tool_external_user_id_fkey" FOREIGN KEY ("tool", "external_user_id") REFERENCES "integration_tool_users"("tool", "external_user_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "integration_user_links" ADD CONSTRAINT "integration_user_links_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "integration_items" ADD CONSTRAINT "integration_items_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "integration_items" ADD CONSTRAINT "integration_items_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "sales_leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "integration_items" ADD CONSTRAINT "integration_items_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "sales_activities"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "integration_items" ADD CONSTRAINT "integration_items_duplicate_of_id_fkey" FOREIGN KEY ("duplicate_of_id") REFERENCES "integration_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "integration_email_checks" ADD CONSTRAINT "integration_email_checks_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "integration_email_checks" ADD CONSTRAINT "integration_email_checks_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "sales_leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "integration_count_flags" ADD CONSTRAINT "integration_count_flags_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "integration_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "integration_count_flags" ADD CONSTRAINT "integration_count_flags_flagged_by_fkey" FOREIGN KEY ("flagged_by") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "integration_count_flags" ADD CONSTRAINT "integration_count_flags_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ======================================================================================================================
-- Hand-written rules (Prisma cannot express them).

-- Only these tools exist (Salesforce is not connectable).
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_tool" CHECK ("tool" IN ('apollo', 'millionverifier', 'mailboxes'));
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_every" CHECK ("sync_every_min" IN (15, 30));
-- A key is only ever stored encrypted ("keyId:iv:tag:ciphertext"), with at most its last 4 characters in clear; the
-- mailboxes keep their logins on their own rows.
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_secret" CHECK (
  ("secret_enc" IS NULL AND "key_last4" IS NULL)
  OR ("tool" <> 'mailboxes' AND "secret_enc" ~ '^[^:]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$' AND char_length("key_last4") <= 4)
);
-- Nothing is switched on without a key to use.
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_enabled" CHECK (NOT "enabled" OR "tool" = 'mailboxes' OR "secret_enc" IS NOT NULL);
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_numbers" CHECK (
  "attempt" >= 0 AND ("calls_used" IS NULL OR "calls_used" >= 0) AND ("calls_limit" IS NULL OR "calls_limit" >= 0) AND ("credits_left" IS NULL OR "credits_left" >= 0)
);

-- One live mailbox per address; a removed mailbox keeps no password.
CREATE UNIQUE INDEX "integration_mailboxes_live_address_key" ON "integration_mailboxes"("address") WHERE "removed_at" IS NULL;
ALTER TABLE "integration_mailboxes" ADD CONSTRAINT "integration_mailboxes_address_lower" CHECK ("address" = lower("address") AND position('@' IN "address") > 1);
ALTER TABLE "integration_mailboxes" ADD CONSTRAINT "integration_mailboxes_secret" CHECK (("removed_at" IS NULL) = ("secret_enc" IS NOT NULL));
ALTER TABLE "integration_mailboxes" ADD CONSTRAINT "integration_mailboxes_secret_form" CHECK (
  "secret_enc" IS NULL OR "secret_enc" ~ '^[^:]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$'
);

ALTER TABLE "integration_tool_users" ADD CONSTRAINT "integration_tool_users_tool" CHECK ("tool" IN ('apollo', 'mailboxes'));

-- A tool user belongs to one person at a time.
CREATE UNIQUE INDEX "integration_user_links_open_key" ON "integration_user_links"("tool", "external_user_id") WHERE "closed_at" IS NULL;
ALTER TABLE "integration_user_links" ADD CONSTRAINT "integration_user_links_close" CHECK (
  ("closed_at" IS NULL AND "close_reason" IS NULL AND "closed_by" IS NULL)
  OR ("closed_at" IS NOT NULL AND "close_reason" IN ('unlinked', 'relinked', 'employee_left') AND "closed_at" >= "linked_at")
);
-- "Their history stays": a link is only ever closed, never edited or removed.
CREATE FUNCTION "keep_integration_link_history"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Tool user links are never removed (integration_link_history)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD."closed_at" IS NOT NULL
     OR NEW."tool" IS DISTINCT FROM OLD."tool" OR NEW."external_user_id" IS DISTINCT FROM OLD."external_user_id"
     OR NEW."employee_id" IS DISTINCT FROM OLD."employee_id" OR NEW."linked_at" IS DISTINCT FROM OLD."linked_at"
     OR NEW."linked_by" IS DISTINCT FROM OLD."linked_by" THEN
    RAISE EXCEPTION 'A tool user link is only closed, never changed (integration_link_history)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "integration_user_links_history" BEFORE UPDATE OR DELETE ON "integration_user_links"
  FOR EACH ROW EXECUTE FUNCTION "keep_integration_link_history"();

ALTER TABLE "integration_items" ADD CONSTRAINT "integration_items_tool" CHECK ("tool" IN ('apollo', 'millionverifier', 'mailboxes'));
ALTER TABLE "integration_items" ADD CONSTRAINT "integration_items_kind" CHECK ("kind" IN ('email_sent', 'reply', 'bounce', 'call', 'email_check', 'new_contact'));
ALTER TABLE "integration_items" ADD CONSTRAINT "integration_items_external_id" CHECK (char_length("external_id") BETWEEN 1 AND 300);
ALTER TABLE "integration_items" ADD CONSTRAINT "integration_items_not_own_duplicate" CHECK ("duplicate_of_id" IS DISTINCT FROM "id");
-- What happened is a record: the tool, its id, the kind and the time never change, and the row is never removed. What
-- may change: who it is given to (once), the lead and timeline entry it was matched to, the duplicate and excluded
-- marks, and the other side's address (only to clear it).
CREATE FUNCTION "keep_integration_item"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Tool items are never removed (integration_item_record)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."tool" IS DISTINCT FROM OLD."tool" OR NEW."external_id" IS DISTINCT FROM OLD."external_id"
     OR NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."occurred_at" IS DISTINCT FROM OLD."occurred_at"
     OR NEW."external_user_id" IS DISTINCT FROM OLD."external_user_id"
     OR (OLD."employee_id" IS NOT NULL AND NEW."employee_id" IS DISTINCT FROM OLD."employee_id")
     OR (NEW."contact_email" IS NOT NULL AND NEW."contact_email" IS DISTINCT FROM OLD."contact_email") THEN
    RAISE EXCEPTION 'A tool item is not rewritten (integration_item_record)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "integration_items_record" BEFORE UPDATE OR DELETE ON "integration_items"
  FOR EACH ROW EXECUTE FUNCTION "keep_integration_item"();

ALTER TABLE "integration_sync_runs" ADD CONSTRAINT "integration_sync_runs_tool" CHECK ("tool" IN ('apollo', 'millionverifier', 'mailboxes'));
ALTER TABLE "integration_sync_runs" ADD CONSTRAINT "integration_sync_runs_trigger" CHECK ("trigger" IN ('schedule', 'manual', 'retry'));
ALTER TABLE "integration_sync_runs" ADD CONSTRAINT "integration_sync_runs_result" CHECK ("result" IN ('running', 'ok', 'retrying', 'failed'));

ALTER TABLE "integration_email_checks" ADD CONSTRAINT "integration_email_checks_hash" CHECK ("email_hash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "integration_email_checks" ADD CONSTRAINT "integration_email_checks_result" CHECK ("result" <> 'unchecked');
-- A paid check is a record.
CREATE TRIGGER "integration_email_checks_insert_only" BEFORE UPDATE OF "email_hash", "result", "checked_at", "requested_by" OR DELETE ON "integration_email_checks"
  FOR EACH ROW EXECUTE FUNCTION "prevent_modification"();

ALTER TABLE "integration_credit_readings" ADD CONSTRAINT "integration_credit_readings_left" CHECK ("credits_left" >= 0);

ALTER TABLE "integration_alerts" ADD CONSTRAINT "integration_alerts_tool" CHECK ("tool" IN ('apollo', 'millionverifier', 'mailboxes'));
ALTER TABLE "integration_alerts" ADD CONSTRAINT "integration_alerts_kind" CHECK ("kind" IN ('sync_failed', 'failing', 'low_credits', 'bounce_rate', 'unlinked_user', 'key_rotation'));
ALTER TABLE "integration_alerts" ADD CONSTRAINT "integration_alerts_severity" CHECK ("severity" IN ('warning', 'danger'));
CREATE UNIQUE INDEX "integration_alerts_open_key" ON "integration_alerts"("tool", "kind", "subject") WHERE "resolved_at" IS NULL;

-- A flag is decided once, by someone else (maker-checker), and is never removed; one open flag per item.
CREATE UNIQUE INDEX "integration_count_flags_open_key" ON "integration_count_flags"("item_id") WHERE "resolved_at" IS NULL;
ALTER TABLE "integration_count_flags" ADD CONSTRAINT "integration_count_flags_decision" CHECK (
  ("resolved_at" IS NULL AND "resolution" IS NULL AND "resolved_by" IS NULL AND "note" IS NULL)
  OR ("resolved_at" IS NOT NULL AND "resolution" IN ('kept', 'excluded') AND "resolved_by" IS NOT NULL AND "note" IS NOT NULL)
);
ALTER TABLE "integration_count_flags" ADD CONSTRAINT "integration_count_flags_other_person" CHECK ("resolved_by" IS DISTINCT FROM "flagged_by");
CREATE FUNCTION "keep_integration_flag"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Count flags are never removed (integration_flag_record)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD."resolved_at" IS NOT NULL OR NEW."item_id" IS DISTINCT FROM OLD."item_id" OR NEW."flagged_by" IS DISTINCT FROM OLD."flagged_by"
     OR NEW."reason" IS DISTINCT FROM OLD."reason" OR NEW."flagged_at" IS DISTINCT FROM OLD."flagged_at" THEN
    RAISE EXCEPTION 'A count flag is decided once and not rewritten (integration_flag_record)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "integration_count_flags_record" BEFORE UPDATE OR DELETE ON "integration_count_flags"
  FOR EACH ROW EXECUTE FUNCTION "keep_integration_flag"();

-- The three connections exist from the start, all off.
INSERT INTO "integration_connections" ("tool") VALUES ('apollo'), ('millionverifier'), ('mailboxes');
