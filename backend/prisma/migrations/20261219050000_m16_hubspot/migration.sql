-- Module 16: HubSpot as a read-only sales tool (plan docs/PLAN-HUBSPOT.md, slice 1).
-- FORWARD ONLY AND ADDITIVE: no row is rewritten, nothing is dropped except CHECK constraints that are re-created wider.
--   1. The naming rule accepts 'hubspot' (one HubSpot account, one connection).
--   2. HubSpot owners can be tool users (linked to an Emp-ID like Apollo users).
--   3. A new item kind 'meeting' (HubSpot meetings: shown, not counted toward any target).
--   4. A new timeline / activity source 'hubspot', and a new lead source 'hubspot'.
--   5. A table for HubSpot deals, shown read-only (never written into sales_deals).
--   6. The 'hubspot' connection row: no key and turned off, like every new connection.
-- Rollback: the previous code ignores the 'hubspot' row and the new table, so it runs against this schema unchanged.

-- 1. The same rule as isIntegrationTool in packages/contracts/src/integrations.ts. The helper is called by its full name
--    (see 20261218150000_restore_safe_tool_rule: pg_restore loads rows with an empty search_path).
CREATE OR REPLACE FUNCTION "integration_tool_ok"(t TEXT) RETURNS BOOLEAN LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT t IN ('millionverifier', 'mailboxes', 'hubspot') OR public."integration_apollo_tool_ok"(t)
$$;

-- 2. Tool users: the mailboxes, every Apollo account, and HubSpot.
ALTER TABLE "integration_tool_users" DROP CONSTRAINT "integration_tool_users_tool";
ALTER TABLE "integration_tool_users" ADD CONSTRAINT "integration_tool_users_tool" CHECK ("tool" IN ('mailboxes', 'hubspot') OR public."integration_apollo_tool_ok"("tool"));

-- 3. Item kinds.
ALTER TABLE "integration_items" DROP CONSTRAINT "integration_items_kind";
ALTER TABLE "integration_items" ADD CONSTRAINT "integration_items_kind" CHECK ("kind" IN ('email_sent', 'reply', 'bounce', 'call', 'email_check', 'new_contact', 'meeting'));

-- 4. Sources. The new enum value is not used in this migration (Postgres allows that only after the commit).
ALTER TABLE "sales_activities" DROP CONSTRAINT "sales_activities_source";
ALTER TABLE "sales_activities" ADD CONSTRAINT "sales_activities_source" CHECK ("source" IN ('manual', 'apollo', 'millionverifier', 'mailbox', 'hubspot'));
ALTER TYPE "sales_lead_source" ADD VALUE 'hubspot';

-- 5. HubSpot deals, as HubSpot last reported them. Only what the deals panel shows is kept: no contact, note or email.
--    The amount and its currency are kept as HubSpot gives them and are never converted or counted toward a target.
CREATE TABLE "integration_hubspot_deals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "hubspot_deal_id" TEXT NOT NULL,
    "owner_external_id" TEXT,
    "employee_id" UUID,
    "name" TEXT NOT NULL,
    "pipeline_id" TEXT,
    "pipeline_label" TEXT,
    "stage_id" TEXT,
    "stage_label" TEXT,
    "amount" NUMERIC(18,2),
    "currency_code" TEXT,
    "close_date" TIMESTAMPTZ(3),
    "is_closed" BOOLEAN NOT NULL DEFAULT false,
    "is_won" BOOLEAN NOT NULL DEFAULT false,
    "hubspot_updated_at" TIMESTAMPTZ(3),
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_hubspot_deals_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "integration_hubspot_deals_hubspot_deal_id_key" ON "integration_hubspot_deals"("hubspot_deal_id");
CREATE INDEX "integration_hubspot_deals_employee_id_idx" ON "integration_hubspot_deals"("employee_id");
ALTER TABLE "integration_hubspot_deals" ADD CONSTRAINT "integration_hubspot_deals_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "integration_hubspot_deals" ADD CONSTRAINT "integration_hubspot_deals_currency_code" CHECK ("currency_code" IS NULL OR "currency_code" ~ '^[A-Z]{3}$');
ALTER TABLE "integration_hubspot_deals" ADD CONSTRAINT "integration_hubspot_deals_won_is_closed" CHECK (NOT "is_won" OR "is_closed");

-- 6. The connection itself.
INSERT INTO "integration_connections" ("tool") VALUES ('hubspot') ON CONFLICT ("tool") DO NOTHING;
