// Funnel counters (prism#259, Part of prism#251 Sprint 1).
//
// First-party counts in D1, no third-party telemetry. Signup, first output, and
// the time between them. See docs/funnel-metrics.md for the operator query.
//
// Privacy shape (ernst S1-8):
//   - Per-account state is one nullable column on the users row
//     (users.first_output_at). Account deletion removes the row, so it removes
//     this with it.
//   - The durable numbers are funnel_daily: one row per UTC day, no account id,
//     IP, user agent, model id, conversation id or text.
//
// Integrity (ernst S1-9):
//   - A signup is counted only after the users INSERT succeeded.
//   - First output is set once, by UPDATE ... WHERE first_output_at IS NULL, and
//     the daily counter moves only when that UPDATE changed a row. So a second
//     output, a retry or a race cannot count twice.
//   - A counter error NEVER fails a signup or a chat: every entry point catches
//     and logs counts only (no id, no text).
//
// Access mode (AUTH_MODE=access) has no users rows, so there is nothing to count
// and these are no-ops there.

import type { Env } from "./env";

type Bucket = "ttfo_lt_1m" | "ttfo_1_5m" | "ttfo_5_30m" | "ttfo_30m_24h" | "ttfo_ge_24h";

/** Bucket for a signup-to-first-output time in seconds. Negative (clock skew) counts as 0. */
export function ttfoBucket(seconds: number): Bucket {
  const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  if (s < 60) return "ttfo_lt_1m";
  if (s < 300) return "ttfo_1_5m";
  if (s < 1800) return "ttfo_5_30m";
  if (s < 86400) return "ttfo_30m_24h";
  return "ttfo_ge_24h";
}

// SQLite datetime('now') form: "YYYY-MM-DD HH:MM:SS", UTC.
function sqliteUtcToMs(s: string): number {
  return Date.parse(`${s.replace(" ", "T")}Z`);
}

function logCounterError(which: string, err: unknown): void {
  // Counts and a reason class only: never an account id, username or text.
  const reason = err instanceof Error ? err.name : "unknown";
  console.warn(`funnel counter ${which} failed (${reason})`);
}

/** Count one signup. Call only AFTER the users INSERT succeeded. Never throws. */
export async function recordSignup(env: Env): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO funnel_daily (day, signups) VALUES (date('now'), 1)
       ON CONFLICT(day) DO UPDATE SET signups = signups + 1`,
    ).run();
  } catch (err) {
    logCounterError("signup", err);
  }
}

// Column names come from ttfoBucket's closed set, never from input.
const BUCKET_SQL: Record<Bucket, string> = {
  ttfo_lt_1m: `INSERT INTO funnel_daily (day, first_outputs, ttfo_lt_1m) VALUES (date('now'), 1, 1)
               ON CONFLICT(day) DO UPDATE SET first_outputs = first_outputs + 1, ttfo_lt_1m = ttfo_lt_1m + 1`,
  ttfo_1_5m: `INSERT INTO funnel_daily (day, first_outputs, ttfo_1_5m) VALUES (date('now'), 1, 1)
              ON CONFLICT(day) DO UPDATE SET first_outputs = first_outputs + 1, ttfo_1_5m = ttfo_1_5m + 1`,
  ttfo_5_30m: `INSERT INTO funnel_daily (day, first_outputs, ttfo_5_30m) VALUES (date('now'), 1, 1)
               ON CONFLICT(day) DO UPDATE SET first_outputs = first_outputs + 1, ttfo_5_30m = ttfo_5_30m + 1`,
  ttfo_30m_24h: `INSERT INTO funnel_daily (day, first_outputs, ttfo_30m_24h) VALUES (date('now'), 1, 1)
                 ON CONFLICT(day) DO UPDATE SET first_outputs = first_outputs + 1, ttfo_30m_24h = ttfo_30m_24h + 1`,
  ttfo_ge_24h: `INSERT INTO funnel_daily (day, first_outputs, ttfo_ge_24h) VALUES (date('now'), 1, 1)
                ON CONFLICT(day) DO UPDATE SET first_outputs = first_outputs + 1, ttfo_ge_24h = ttfo_ge_24h + 1`,
};

/**
 * Record the account's first finished output, once. Call only for a row
 * persisted as done. The daily counter moves only if this call is the one that
 * set users.first_output_at. No users row (access mode) means no change and no
 * count. Never throws.
 */
export async function recordFirstOutput(env: Env, userId: string): Promise<void> {
  try {
    const set = await env.DB.prepare(
      `UPDATE users SET first_output_at = datetime('now')
       WHERE id = ? AND first_output_at IS NULL
       RETURNING created_at, first_output_at`,
    )
      .bind(userId)
      .first<{ created_at: string; first_output_at: string }>();
    if (!set) return; // already counted, or no such account
    const seconds = (sqliteUtcToMs(set.first_output_at) - sqliteUtcToMs(set.created_at)) / 1000;
    await env.DB.prepare(BUCKET_SQL[ttfoBucket(seconds)]).run();
  } catch (err) {
    logCounterError("first_output", err);
  }
}
