// Playground account provisioning on the control plane (prism#263, Part of prism#251 Sprint 3).
//
// At public-mode signup (or later, from POST /api/account/provision) the playground asks the plane
// for an account for this user, with the `pcs_` playground credential, and stores the returned
// `pcp_` key sealed (src/user-prefs.ts, prism#281). Account deletion closes that plane account.
// Contract: skyphusion-labs/prism-control-plane docs/CONTRACT.md, "Self-signup".
//
// The rules this file holds (ernst threat model, prism#251 comment 7613272175: D2, D6, D7):
//  - GATE. No plane call unless ALL hold: public auth mode; the Turnstile bot check fully
//    configured; the credential set (and shaped like a pcs_ credential); the plane origin
//    allowlisted; the user row has a non-NULL bot_checked_at; the pcp_key_encryption check
//    healthy. The plane URL comes from worker config, never from a user.
//  - ANY ANSWER BUT 201 means no plane account. Signup still succeeds and BYOK still works. The
//    call has a bounded timeout, and a network error or a malformed body is the same refusal.
//  - CLOSE BEFORE CASCADE. Close is NOT behind the gate (deletion must work whatever the
//    config). 200 and 404 are done. Anything else leaves a pending row (the usr_ id and a date,
//    nothing else) that is retried on a write path, a few rows at a time (prism has no cron).
//  - The credential is a Worker secret. It is never logged and never in a [vars] block; logs here
//    carry fixed strings and a reason code only.

import type { Env } from "./env";
import { botCheckConfigured } from "./bot-check";
import { controlPlaneOriginFromEnv, looksLikeClientKey } from "./control-plane";
import { PcpKeyUnavailableError } from "./pcp-key-crypto";
import { probePcpKeyEncryption } from "./pcp-key-health";
import { canRemintProvisionedKey, loadUserPrefs, saveProvisionedKey } from "./user-prefs";

/** Bound on every plane call from the playground. */
export const PLANE_CALL_TIMEOUT_MS = 4000;
/** Pending closes retried per write-path hit. */
export const PENDING_CLOSE_DRAIN = 3;
/** The plane accepts only usr_ plus exactly 24 lowercase hex (contract, "The web subject"). */
const SUBJECT_RE = /^usr_[0-9a-f]{24}$/;

function credential(env: Env): string {
  return (env.PLANE_SIGNUP_CREDENTIAL ?? "").trim();
}

export type PlaneSignupMode = "off" | "on" | "blocked_no_bot_check" | "bad_credential";

/** Config-only reading of the signup switch, for /health/deep (no I/O). */
export function planeSignupMode(env: Env): PlaneSignupMode {
  const cred = credential(env);
  if (!cred) return "off";
  if (!cred.startsWith("pcs_")) return "bad_credential";
  if (!botCheckConfigured(env)) return "blocked_no_bot_check";
  return "on";
}

export type GateReason =
  | "not_public"
  | "bot_check_off"
  | "no_credential"
  | "bad_credential"
  | "no_plane_url"
  | "not_bot_checked"
  | "encryption_unhealthy";

export type Gate = { ok: true; base: string } | { ok: false; reason: GateReason };

/** The config-only legs of the gate (no user, no I/O). Shared with /health/deep so they cannot drift. */
export function planeConfigGate(env: Env): Gate {
  if (env.AUTH_MODE !== "public") return { ok: false, reason: "not_public" };
  if (!botCheckConfigured(env)) return { ok: false, reason: "bot_check_off" };
  const cred = credential(env);
  if (!cred) return { ok: false, reason: "no_credential" };
  if (!cred.startsWith("pcs_")) return { ok: false, reason: "bad_credential" };
  const base = controlPlaneOriginFromEnv(env);
  if (!base) return { ok: false, reason: "no_plane_url" };
  return { ok: true, base };
}

/** Every leg of the provisioning gate. Cheap checks first; the D1 scan last. */
export async function provisionGate(env: Env, userId: string): Promise<Gate> {
  const cfg = planeConfigGate(env);
  if (!cfg.ok) return cfg;
  const base = cfg.base;
  if (!SUBJECT_RE.test(userId)) return { ok: false, reason: "not_bot_checked" };
  const row = await env.DB.prepare(`SELECT bot_checked_at FROM users WHERE id = ?`)
    .bind(userId)
    .first<{ bot_checked_at: string | null }>();
  if (!row?.bot_checked_at) return { ok: false, reason: "not_bot_checked" };
  const enc = await probePcpKeyEncryption(env);
  if (!enc.ok || !enc.configured) return { ok: false, reason: "encryption_unhealthy" };
  return { ok: true, base };
}

export type ProvisionResult =
  | { status: "provisioned" }
  | { status: "skipped"; reason: GateReason | "already_provisioned" | "minted_today" }
  | { status: "none"; reason: string };

function planeHeaders(cred: string): HeadersInit {
  return {
    authorization: `Bearer ${cred}`,
    "content-type": "application/json",
    accept: "application/json",
  };
}

/**
 * Ask the plane for an account for `userId` and store the key. Never throws: every failure is a
 * `none` or `skipped` result, and the caller carries on (signup succeeds, BYOK works).
 */
export async function provisionPlaneAccount(env: Env, userId: string): Promise<ProvisionResult> {
  try {
    const gate = await provisionGate(env, userId);
    if (!gate.ok) return { status: "skipped", reason: gate.reason };

    const prefs = await loadUserPrefs(env, userId);
    // A readable provisioned key already exists: nothing to do. An unreadable sealed one (key lost
    // or rotated away) may be re-minted, at most once a day.
    if (prefs?.provisioned_control_plane_key?.trim()) return { status: "skipped", reason: "already_provisioned" };
    if (!canRemintProvisionedKey(prefs)) return { status: "skipped", reason: "minted_today" };

    const mintStartedAt = new Date();
    let res: Response;
    try {
      res = await fetch(`${gate.base}/v1/signup`, {
        method: "POST",
        headers: planeHeaders(credential(env)),
        body: JSON.stringify({ provider: "playground", subject: userId, platform: "web" }),
        signal: AbortSignal.timeout(PLANE_CALL_TIMEOUT_MS),
        // The bearer must never follow a redirect to another host. workerd refuses "error", so
        // "manual": a 3xx comes back as a plain non-201 and no second request is made.
        redirect: "manual",
      });
    } catch {
      return failed("network");
    }
    if (res.status !== 201) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      return failed(`http_${res.status}`);
    }
    let key: unknown;
    try {
      key = ((await res.json()) as { key?: unknown })?.key;
    } catch {
      return failed("malformed");
    }
    if (typeof key !== "string" || !looksLikeClientKey(key)) return failed("malformed");

    try {
      await saveProvisionedKey(env, userId, key.trim(), new Date(), mintStartedAt);
    } catch (e) {
      return failed(e instanceof PcpKeyUnavailableError ? "encryption_unavailable" : "store_failed");
    }
    return { status: "provisioned" };
  } catch {
    return failed("error");
  }
}

function failed(reason: string): ProvisionResult {
  // Fixed string plus a reason code: no id, no key, no body.
  console.warn("plane signup: no plane account", reason);
  return { status: "none", reason };
}

// ---------- close (account deletion) ----------

export type CloseResult = "done" | "failed" | "skipped";

/** POST /v1/signup/close. 200 and 404 are done; any other answer is `failed`. */
export async function closePlaneAccount(env: Env, userId: string): Promise<CloseResult> {
  const cred = credential(env);
  const base = controlPlaneOriginFromEnv(env);
  if (!cred.startsWith("pcs_") || !base) return "skipped";
  if (!SUBJECT_RE.test(userId)) return "skipped"; // not a playground id the plane could hold
  try {
    const res = await fetch(`${base}/v1/signup/close`, {
      method: "POST",
      headers: planeHeaders(cred),
      body: JSON.stringify({ subject: userId }),
      signal: AbortSignal.timeout(PLANE_CALL_TIMEOUT_MS),
      redirect: "manual", // workerd has no "error"; a 3xx is a non-200/404, so `failed`
    });
    try { await res.body?.cancel(); } catch { /* ignore */ }
    return res.status === 200 || res.status === 404 ? "done" : "failed";
  } catch {
    return "failed";
  }
}

/**
 * Called by account deletion BEFORE the local cascade. Never throws and never blocks the
 * deletion. When the plane cannot be told, the usr_ id and a date (nothing else) go to
 * plane_close_pending for a later retry.
 */
export async function closePlaneAccountForDeletion(env: Env, userId: string): Promise<void> {
  try {
    let result = await closePlaneAccount(env, userId);
    if (result === "skipped") {
      // No usable credential or URL here. A plane account may still exist if this user was
      // provisioned earlier: remember it so a later deploy with the credential can close it.
      const prefs = await loadUserPrefs(env, userId);
      if (!prefs?.provisioned_control_plane_at && !prefs?.provisioned_control_plane_key) return;
      result = "failed";
    }
    if (result === "failed") await queuePendingClose(env, userId);
  } catch {
    // Deletion must complete. Best effort to remember the close, then carry on.
    try { await queuePendingClose(env, userId); } catch { /* ignore */ }
  }
}

async function queuePendingClose(env: Env, userId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO plane_close_pending (user_id, created_at) VALUES (?, datetime('now'))
     ON CONFLICT(user_id) DO NOTHING`,
  )
    .bind(userId)
    .run();
}

/**
 * Retry a few pending closes (oldest first). Called on existing write paths (signup, login):
 * prism has no cron. Never throws. A row is removed only on 200 or 404.
 */
export async function drainPendingCloses(env: Env, limit: number = PENDING_CLOSE_DRAIN): Promise<number> {
  try {
    const cred = credential(env);
    if (!cred.startsWith("pcs_") || !controlPlaneOriginFromEnv(env)) return 0;
    const rows = await env.DB.prepare(
      `SELECT user_id FROM plane_close_pending ORDER BY created_at, user_id LIMIT ?`,
    )
      .bind(limit)
      .all<{ user_id: string }>();
    const ids = (rows.results ?? []).map((r) => r.user_id);
    const done = await Promise.all(
      ids.map(async (id): Promise<number> => {
        const r = await closePlaneAccount(env, id);
        // A row whose id the plane could never hold is junk: drop it rather than retry forever.
        if (r === "done" || r === "skipped") {
          await env.DB.prepare(`DELETE FROM plane_close_pending WHERE user_id = ?`).bind(id).run();
          return r === "done" ? 1 : 0;
        }
        return 0;
      }),
    );
    return done.reduce((a, b) => a + b, 0);
  } catch {
    return 0;
  }
}
