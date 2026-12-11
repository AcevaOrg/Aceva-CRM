-- A saved copy of the database could not be restored. pg_restore loads the rows with an empty search_path, and
-- "integration_tool_ok" (the CHECK on the connection tables) called its helper by its short name, so loading the first
-- row failed with "function integration_apollo_tool_ok(text) does not exist" and the whole restore was undone.
-- The same rule with the helper's full name. No table, row or constraint changes.
CREATE OR REPLACE FUNCTION "integration_tool_ok"(t TEXT) RETURNS BOOLEAN LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT t IN ('millionverifier', 'mailboxes') OR public."integration_apollo_tool_ok"(t)
$$;
