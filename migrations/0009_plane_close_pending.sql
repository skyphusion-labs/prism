-- 0009: pending control-plane account closes (prism#263, Part of prism#251 Sprint 3).
--
-- WHY THIS IS A NUMBERED FILE IN migrations/: CI applies only migrations/ before deploy, and the
-- Worker writes this table on account deletion. schema.sql carries the same table for fresh
-- databases. Never re-run schema.sql on a populated database.
--
-- A row exists only when the control plane could not be told that a playground account was
-- deleted. It holds the usr_ id and a date and NOTHING else; it is removed once the plane
-- answers 200 or 404 to the close. Additive; no existing row changes.

CREATE TABLE IF NOT EXISTS plane_close_pending (
  user_id    TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
