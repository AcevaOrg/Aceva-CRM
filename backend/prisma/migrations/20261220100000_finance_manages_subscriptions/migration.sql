-- Subscriptions: the Finance duty adds and changes subscriptions like the Director (subscriptions.manage: add, edit,
-- renewal decisions, usage readings). DATA ONLY: no table, column, constraint or trigger changes. Every statement can be
-- run twice without changing anything. On an empty database (a fresh install) the grant and the audit row are no-ops;
-- the seed then creates the same state from permission-catalogue.ts.

-- 1. The grant (the permission row exists since Module 13).
INSERT INTO "duty_permissions" ("duty_id", "permission_id")
SELECT d.id, p.id FROM "duties" d JOIN "permissions" p ON p.key = 'subscriptions.manage'
WHERE d.key = 'finance'
ON CONFLICT DO NOTHING;

-- 2. One audit row, written once (a second run finds it and adds nothing).
INSERT INTO "audit_log" ("actor_id", "action", "target_type", "target_id", "reason", "details")
SELECT NULL, 'roles.permissions.changed', 'duty_permissions', 'finance_manages_subscriptions',
  'Subscriptions: the Finance duty adds and changes subscriptions like the Director',
  '{"added": {"duty:finance": ["subscriptions.manage"]}, "removed": {}}'::jsonb
WHERE EXISTS (SELECT 1 FROM "duties")
  AND NOT EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'roles.permissions.changed' AND "target_id" = 'finance_manages_subscriptions');
