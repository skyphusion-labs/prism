-- 0007: funnel counters in D1 (prism#259, Part of prism#251 Sprint 1).
--
-- WHY THIS IS A NUMBERED FILE IN migrations/: CI applies only migrations/ before
-- deploy. The Worker now updates users.first_output_at and writes funnel_daily;
-- both must exist when the new Worker starts. schema.sql carries the same DDL
-- for fresh databases.
--
-- The epic needs a baseline and AGENTS.md forbids third-party telemetry, so the
-- counts live here. Two pieces, split on purpose (ernst S1-8):
--
--   users.first_output_at   PER-ACCOUNT state, nullable. When this account first
--                           got a finished output. It lives on the users row so
--                           account deletion (src/auth.ts cascade) removes it
--                           with the account. Set once, by
--                           UPDATE ... WHERE first_output_at IS NULL.
--
--   funnel_daily            DURABLE aggregates, one row per UTC day. NO account
--                           id, no IP, no user agent, no model id, no
--                           conversation id, no text. It survives account
--                           deletion because it names no one.
--
-- Counts include bots until the signup bot check lands (Sprint 2). Access-mode
-- installs have no signups to count.

ALTER TABLE users ADD COLUMN first_output_at TEXT;

CREATE TABLE IF NOT EXISTS funnel_daily (
  day           TEXT PRIMARY KEY,               -- UTC date, YYYY-MM-DD
  signups       INTEGER NOT NULL DEFAULT 0,     -- accounts created that day
  first_outputs INTEGER NOT NULL DEFAULT 0,     -- accounts that got their first output that day
  -- Time from signup to first output, for the first_outputs of that day.
  -- The five buckets sum to first_outputs.
  ttfo_lt_1m    INTEGER NOT NULL DEFAULT 0,     -- under 60 s
  ttfo_1_5m     INTEGER NOT NULL DEFAULT 0,     -- 60 s up to 5 min
  ttfo_5_30m    INTEGER NOT NULL DEFAULT 0,     -- 5 up to 30 min
  ttfo_30m_24h  INTEGER NOT NULL DEFAULT 0,     -- 30 min up to 24 h
  ttfo_ge_24h   INTEGER NOT NULL DEFAULT 0      -- 24 h or more
);
