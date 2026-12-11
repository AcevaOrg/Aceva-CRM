-- Alert rules saved from the Settings page were kept in "module_settings". The settings module keeps them in
-- "system_settings". Copy them over once, without replacing anything that is already there. No table changes.
INSERT INTO "system_settings" ("section", "values", "created_at", "created_by", "updated_at", "updated_by")
SELECT 'alert-rules', "value", "updated_at", "updated_by", "updated_at", "updated_by"
FROM "module_settings"
WHERE "module" = 'alert_rules'
ON CONFLICT ("section") DO NOTHING;
