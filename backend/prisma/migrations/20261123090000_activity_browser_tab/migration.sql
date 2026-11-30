-- Module 4 add-on: what the browser tab does inside Aceva (in front, in the background, which tab of a screen is open).
-- One new kind of activity record. The activity tables stay insert-only; nothing else changes.
ALTER TYPE "activity_action" ADD VALUE IF NOT EXISTS 'browser';
