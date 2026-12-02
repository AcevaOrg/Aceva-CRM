-- Journal entries get a Notes box: a longer free-text note the maker writes when composing an entry.
--
-- ADDITIVE only: one new nullable column on "journal_entries". No existing row changes (every existing entry has no note)
-- and no existing rule changes. A posted entry still cannot be edited (the "journal_entries_protect" trigger): the note is
-- written with the entry and changed only while it is a draft. The length limit matches the API (2000 characters).

ALTER TABLE "journal_entries" ADD COLUMN "notes" TEXT;

ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_notes_length" CHECK ("notes" IS NULL OR char_length("notes") <= 2000);
