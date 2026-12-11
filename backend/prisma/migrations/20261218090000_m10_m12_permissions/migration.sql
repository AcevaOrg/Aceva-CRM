-- Modules 10 to 12: two new permission keys. DATA ONLY: no table, column, constraint or trigger changes. On an empty
-- database (a fresh install) the grants and the audit row are no-ops; the seed then creates the same state from
-- permission-catalogue.ts. Every statement can be run twice without changing anything.
--
--   audit.export   export the audit log (CSV or printable page), with "confirm again": the CEO / Founder / Owner and the Director.
--   backup.manage  start a backup now and record a restore test: the Director and the CTO.
--
-- The CTO sees the audit integrity status and receives the alert, never the audit rows (no audit.view, no audit.export).
-- Descriptions use the same text the seed generates from the key ("<module>: <action>").

-- 1. The two permission rows.
INSERT INTO "permissions" ("key", "module", "description")
VALUES
  ('audit.export', 'audit', 'audit: export'),
  ('backup.manage', 'backup', 'backup: manage')
ON CONFLICT ("key") DO NOTHING;

-- 2. The grants. Owner and Director export the audit log; Director and CTO manage backups.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r.id, p.id FROM "roles" r JOIN "permissions" p ON p.key = 'audit.export'
WHERE r.key IN ('owner', 'director')
ON CONFLICT DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r.id, p.id FROM "roles" r JOIN "permissions" p ON p.key = 'backup.manage'
WHERE r.key IN ('director', 'cto')
ON CONFLICT DO NOTHING;

-- 3. One audit row, written once (a second run finds it and adds nothing).
INSERT INTO "audit_log" ("actor_id", "action", "target_type", "target_id", "reason", "details")
SELECT NULL, 'roles.permissions.changed', 'role_permissions', 'm10_m12_permissions',
  'Modules 10 to 12: audit.export for the Owner and the Director; backup.manage for the Director and the CTO',
  '{"added": {"owner": ["audit.export"], "director": ["audit.export", "backup.manage"], "cto": ["backup.manage"]}, "removed": {}}'::jsonb
WHERE EXISTS (SELECT 1 FROM "roles")
  AND NOT EXISTS (SELECT 1 FROM "audit_log" WHERE "action" = 'roles.permissions.changed' AND "target_id" = 'm10_m12_permissions');
