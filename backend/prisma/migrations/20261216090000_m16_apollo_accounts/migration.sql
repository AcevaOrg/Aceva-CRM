-- Module 16, Option B: more than one Apollo account (one per sales team), and MillionVerifier's "disposable" result.
-- FORWARD ONLY AND NON-DESTRUCTIVE: no row is rewritten and no key, index or primary key changes. The first Apollo
-- account keeps the name 'apollo', so its key, users, links, items, runs and alerts stay exactly as they are.
--   1. One naming rule for connection names, used by every table that stores one (relaxes the fixed lists).
--   2. Three nullable columns on integration_connections: an Apollo account's team name, and when it was removed.
--   3. A new email-check result, 'disposable' (before, a disposable address was saved as 'invalid').
-- Rollback: the previous code ignores rows other than the three fixed ones, so it runs against this schema unchanged.

-- 1. The naming rule (the same as isApolloTool / isIntegrationTool in packages/contracts/src/integrations.ts):
--    'apollo', or 'apollo-' plus 2 to 20 lowercase letters, digits and single hyphens, starting and ending with a letter
--    or digit; or one of the other two connections.
CREATE FUNCTION "integration_apollo_tool_ok"(t TEXT) RETURNS BOOLEAN LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT t = 'apollo' OR (t ~ '^apollo-[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(t) BETWEEN 9 AND 27)
$$;
CREATE FUNCTION "integration_tool_ok"(t TEXT) RETURNS BOOLEAN LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT t IN ('millionverifier', 'mailboxes') OR "integration_apollo_tool_ok"(t)
$$;

ALTER TABLE "integration_connections" DROP CONSTRAINT "integration_connections_tool";
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_tool" CHECK ("integration_tool_ok"("tool"));

ALTER TABLE "integration_tool_users" DROP CONSTRAINT "integration_tool_users_tool";
ALTER TABLE "integration_tool_users" ADD CONSTRAINT "integration_tool_users_tool" CHECK ("tool" = 'mailboxes' OR "integration_apollo_tool_ok"("tool"));

ALTER TABLE "integration_items" DROP CONSTRAINT "integration_items_tool";
ALTER TABLE "integration_items" ADD CONSTRAINT "integration_items_tool" CHECK ("integration_tool_ok"("tool"));

ALTER TABLE "integration_sync_runs" DROP CONSTRAINT "integration_sync_runs_tool";
ALTER TABLE "integration_sync_runs" ADD CONSTRAINT "integration_sync_runs_tool" CHECK ("integration_tool_ok"("tool"));

ALTER TABLE "integration_alerts" DROP CONSTRAINT "integration_alerts_tool";
ALTER TABLE "integration_alerts" ADD CONSTRAINT "integration_alerts_tool" CHECK ("integration_tool_ok"("tool"));

-- 2. An Apollo account's team name, and its removal. Only an added account ('apollo-...') can be removed; a removed one
--    holds no key and is off. removed_by holds an employee UUID, like key_set_by (not a foreign key).
ALTER TABLE "integration_connections" ADD COLUMN "display_name" TEXT;
ALTER TABLE "integration_connections" ADD COLUMN "removed_at" TIMESTAMPTZ(3);
ALTER TABLE "integration_connections" ADD COLUMN "removed_by" UUID;

ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_display_name" CHECK (
  "display_name" IS NULL OR ("integration_apollo_tool_ok"("tool") AND char_length("display_name") BETWEEN 2 AND 60)
);
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_removed" CHECK (
  ("removed_at" IS NULL AND "removed_by" IS NULL)
  OR ("removed_at" IS NOT NULL AND "tool" LIKE 'apollo-%' AND "secret_enc" IS NULL AND NOT "enabled")
);

-- 3. MillionVerifier's disposable result (a temporary-address provider), kept as it is instead of as 'invalid'.
ALTER TYPE "sales_email_check" ADD VALUE IF NOT EXISTS 'disposable' BEFORE 'catch_all';
