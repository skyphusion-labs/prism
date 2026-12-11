-- 0008: record when the signup bot check passed (prism#280, Part of prism#251 Sprint 3).
--
-- WHY THIS IS A NUMBERED FILE IN migrations/: CI applies only migrations/ before
-- deploy. The Worker now writes users.bot_checked_at on every signup, so the
-- column must exist when the new Worker starts. schema.sql carries the same
-- column for fresh databases. Never re-run schema.sql on a populated database.
--
-- NULL means no bot check ran for this account: it was made before the check
-- existed, or on a deployment that leaves Turnstile off. Existing rows stay
-- NULL and are never back-filled. Provisioning (prism#263) runs only for a
-- non-NULL row; any other account must pass a fresh check first.

ALTER TABLE users ADD COLUMN bot_checked_at TEXT;
