-- Module 12: the rules of the bell. Hand written and additive. The `notifications` table already exists (Module 14's core, migration
-- 20261118090000_cycle3_foundation): this migration creates and alters NO table. It adds only:
--
--   1. a guard: the text, the link, the type and the recipient of a notice can never change after the row is written; the ONLY change
--      allowed is read_at going from empty to a time, once. A notice is never deleted or truncated. (A later retention job would need
--      its own migration.)
--   2. a partial index of the unread notices of a person, for the unread count the bell polls every minute (it exists only in SQL).

-- Only "mark read" may change a notice. One function for the three triggers (UPDATE, DELETE and TRUNCATE).
--   UPDATE: allowed only when the notice is unread, read_at gets a value, and every other column is unchanged (compared as JSON, so a
--           column added later is guarded too). A notice that was read can never change again, not even its read_at.
--   DELETE and TRUNCATE: always refused.
CREATE FUNCTION "notifications_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."read_at" IS NOT NULL THEN
      RAISE EXCEPTION 'a notification that was read cannot change again (notification_read_once)' USING ERRCODE = 'P0001';
    END IF;
    IF NEW."read_at" IS NULL OR (to_jsonb(NEW) - 'read_at') IS DISTINCT FROM (to_jsonb(OLD) - 'read_at') THEN
      RAISE EXCEPTION 'a notification can only be marked read: nothing else about it may change (notification_only_read_at)' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'notifications are never deleted (notification_no_delete)' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER "notifications_guard_update" BEFORE UPDATE ON "notifications"
  FOR EACH ROW EXECUTE FUNCTION "notifications_guard"();
CREATE TRIGGER "notifications_guard_delete" BEFORE DELETE ON "notifications"
  FOR EACH ROW EXECUTE FUNCTION "notifications_guard"();
CREATE TRIGGER "notifications_no_truncate" BEFORE TRUNCATE ON "notifications"
  FOR EACH STATEMENT EXECUTE FUNCTION "notifications_guard"();

-- The unread count the bell polls every minute: only the unread rows are in this index.
CREATE INDEX "notifications_unread_idx" ON "notifications"("recipient_id") WHERE "read_at" IS NULL;
