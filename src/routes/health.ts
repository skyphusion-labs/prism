// Deep health check (/health/deep): exercises D1, the D1 schema, R2, Vectorize,
// and confirms AI gateway configuration, returning 503 if any check fails. The
// cheap liveness /health probe stays inline in index.ts.

import type { Env } from "../env";
import { probeD1Schema } from "../health-schema";
import { VERSION } from "../version";
import { botCheckMode } from "../bot-check";
import { loadPcpKeyConfig } from "../pcp-key-crypto";
import { json } from "./shared";

// ---------- Health checks ----------
//
// /health is a liveness probe: no binding access, always 200. Use for
// frequent (60s) uptime polling.
//
// /health/deep exercises each external dependency once. Each check is timed
// independently; the response body includes per-check ok/latency/error so
// a partial outage is visible even though the overall HTTP status is 503.
// Use for slower (5min) polling.
//
// Both endpoints sit behind Cloudflare Access. For Kuma to reach them you
// need either an Access service token (recommended) or a bypass policy on
// /health* in the Access app config.

export interface HealthCheckResult {
  ok: boolean;
  latency_ms: number;
  error?: string;
  /** bot_check only: true when Turnstile is fully configured (prism#280). */
  configured?: boolean;
  /** pcp_key_encryption only (prism#281): row counts, never a value. */
  sealed_rows?: number;
  plain_rows?: number;
  /** Rows with a sealed key under a kid this Worker does not hold (cannot be opened). */
  unreadable_rows?: number;
  /** Non-secret key ids (4 bytes of SHA-256 of the key); match to the script's printed kid. */
  kid?: string | null;
  previous_kid?: string | null;
}

export async function handleHealthDeep(env: Env): Promise<Response> {
  const checks: Record<string, HealthCheckResult> = {};

  // D1: SELECT 1 round-trip. Verifies the binding works and the database
  // is reachable. Doesn't touch any user data.
  {
    const t0 = Date.now();
    try {
      await env.DB.prepare(`SELECT 1 AS ok`).first();
      checks.d1 = { ok: true, latency_ms: Date.now() - t0 };
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      checks.d1 = { ok: false, latency_ms: Date.now() - t0, error: m };
    }
  }

  // D1 schema: required tables for the deployed worker (v0.164.3). Catches
  // schema drift when code ships before a migration runs (e.g. missing user_prefs).
  {
    const t0 = Date.now();
    try {
      const schema = await probeD1Schema(env.DB);
      checks.d1_schema = schema.ok
        ? { ok: true, latency_ms: Date.now() - t0 }
        : { ok: false, latency_ms: Date.now() - t0, error: `missing tables: ${schema.missing.join(", ")}` };
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      checks.d1_schema = { ok: false, latency_ms: Date.now() - t0, error: m };
    }
  }

  // R2: HEAD on a key that doesn't exist. Returns null on a working binding
  // (no error). Validates auth and bucket reachability without creating or
  // reading user data.
  {
    const t0 = Date.now();
    try {
      await env.R2.head("__healthcheck_nonexistent_key__");
      checks.r2 = { ok: true, latency_ms: Date.now() - t0 };
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      checks.r2 = { ok: false, latency_ms: Date.now() - t0, error: m };
    }
  }

  // Vectorize: describe() returns index metadata. Cheap, no vector ops.
  {
    const t0 = Date.now();
    try {
      await env.VEC.describe();
      checks.vectorize = { ok: true, latency_ms: Date.now() - t0 };
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      checks.vectorize = { ok: false, latency_ms: Date.now() - t0, error: m };
    }
  }

  // AI binding: confirm worker-level gateway config, or note per-user mode.
  // We deliberately do NOT run an actual model here; even the cheapest model
  // call burns neurons and a per-minute health probe would add up.
  {
    const t0 = Date.now();
    if (env.GATEWAY_ID?.trim()) {
      checks.ai_config = { ok: true, latency_ms: Date.now() - t0 };
    } else {
      // Public demo: users supply gateway slug + token via /api/prefs.
      checks.ai_config = { ok: true, latency_ms: Date.now() - t0 };
    }
  }

  // Signup bot check (prism#280). Unset is fine (self-host); exactly one of the
  // two settings is a misconfiguration and reads red, so a misspelled secret
  // name cannot hide.
  {
    const mode = botCheckMode(env);
    checks.bot_check =
      mode === "misconfigured"
        ? { ok: false, latency_ms: 0, configured: false, error: "set both TURNSTILE_SECRET_KEY and TURNSTILE_SITE_KEY, or neither" }
        : { ok: true, latency_ms: 0, configured: mode === "on" };
  }

  // pcp_ key encryption (prism#281). plain_rows counts legacy user-entered plain keys only
  // (no code writes a plain provisioned key). Red when the sealing key is set but unusable, or when
  // sealed rows exist and no key can open them (those users' keys fail closed). Counts only.
  {
    const t0 = Date.now();
    try {
      const cfg = await loadPcpKeyConfig(env);
      const counts = await env.DB.prepare(
        `SELECT
           COALESCE(SUM(prefs_json LIKE '%"control_plane_key_enc"%' OR prefs_json LIKE '%"provisioned_control_plane_key_enc"%'), 0) AS sealed,
           COALESCE(SUM(prefs_json LIKE '%"control_plane_key":%'), 0) AS plain
         FROM user_prefs`,
      ).first<{ sealed: number; plain: number }>();
      // Envelopes under neither the current nor the previous kid. With no usable current key, every sealed row.
      const kids = [cfg.current?.kid, cfg.previous?.kid].filter((x): x is string => !!x);
      let strip = "prefs_json";
      for (let i = 0; i < kids.length; i++) strip = `REPLACE(${strip}, ?, '')`;
      const unread = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM user_prefs WHERE ${strip} LIKE '%_enc":"pcpk1.%'`,
      )
        .bind(...kids.map((k) => `_enc":"pcpk1.${k}.`))
        .first<{ n: number }>();
      const unreadable = Number(unread?.n ?? 0);
      const sealed = Number(counts?.sealed ?? 0);
      const plain = Number(counts?.plain ?? 0);
      let error: string | undefined;
      if (cfg.status === "invalid") error = cfg.problem;
      else if (cfg.status === "unset" && sealed > 0) error = `${sealed} sealed row(s) cannot be read: PCP_KEY_ENCRYPTION_KEY is not set`;
      else if (unreadable > 0) error = `${unreadable} row(s) hold a sealed key under a key id this Worker does not hold`;
      else if (cfg.problem && cfg.status === "ok" && sealed > 0) error = cfg.problem;
      checks.pcp_key_encryption = {
        ok: !error,
        latency_ms: Date.now() - t0,
        configured: cfg.status === "ok",
        sealed_rows: sealed,
        plain_rows: plain,
        unreadable_rows: unreadable,
        kid: cfg.current?.kid ?? null,
        previous_kid: cfg.previous?.kid ?? null,
        ...(error ? { error } : {}),
      };
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      checks.pcp_key_encryption = { ok: false, latency_ms: Date.now() - t0, error: m };
    }
  }

  const allOk = Object.values(checks).every((c) => c.ok);
  // `version` rides on the readiness payload too, and it matters most when this
  // endpoint is answering 503: a readiness probe goes red for reasons that have
  // nothing to do with which build is running, and that is exactly the moment an
  // operator needs to know which build it is.
  return json(
    { ok: allOk, ts: Date.now(), version: VERSION, checks },
    { status: allOk ? 200 : 503 }
  );
}

