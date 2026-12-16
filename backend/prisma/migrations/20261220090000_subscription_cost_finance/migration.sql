-- Subscription costs: the Finance duty records what a subscription cost in a month, and the invoice is optional.
-- Every statement can be run twice without changing anything. On an empty database (a fresh install) the grants and
-- the audit row are no-ops; the seed then creates the same state from permission-catalogue.ts.
--
--   subscriptions.cost   record a month's cost: the Director and the Finance duty. Adding, editing and renewing
--                        subscriptions stays subscriptions.manage (the Director only).
--
-- An actual cost no longer needs a Module 9 bill or the provider's invoice reference: both stay optional columns.

-- 1. The invoice is optional: drop the rule that an actual cost must be backed by a bill or a reference.
ALTER TABLE "subscription_costs" DROP CONSTRAINT IF EXISTS "subscription_costs_actual_is_backed";

-- 2. The permission row. The description uses the same text the seed generates from the key ("<module>: <action>").
INSERT INTO "permissions" ("key", "module", "description")
VALUES ('subscriptions.cost', 'subscriptions', 'subscriptions: cost')
ON CONFLICT ("key") DO NOTHING;

-- 3. The grants: the Director (role) and the Finance duty.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r.id, p.id FROM "roles" r JOIN "permissions" p ON p.key = 'subscriptions.cost'
WHERE r.key = 'director'
ON CONFLICT DO NOTHING;

INSERT INTO "duty_permissions" ("duty_id", "permission_id")
SELECT d.id, p.id FROM "duties" d JOIN "permissions" p ON p.key = 'subscriptions.cost'
WHERE d.key = 'finance'
ON CONFLICT DO NOTHING;

-- 4. One audit row, written once (a second run finds it and adds nothing).
INSERT INTO "audit_log" ("actor_id", "action", "target_type", "target_id", "reason", "details")
SELECT NULL, 'roles.permissions.changed', 'role_permissions', 'subscription_cost_finance',
  'Subscription costs: the Director and the Finance duty record a month''s cost; the invoice is optional',
  '{"added": {"director": ["subscriptions.cost"], "duty:finance": ["subscriptions.cost"]}, "removed": {}}'::jsonb
WHERE EXISTS (SELECT 1 FROM "roles")
  AND NOT EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'roles.permissions.changed' AND "target_id" = 'subscription_cost_finance');
