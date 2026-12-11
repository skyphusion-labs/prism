// The pcp_ key encryption health probe (prism#281), shared by /health/deep and by the
// provisioning gate (prism#263): one definition of "healthy", so the two cannot drift.

import type { Env } from "./env";
import { loadPcpKeyConfig } from "./pcp-key-crypto";
import type { HealthCheckResult } from "./routes/health";

/**
 * plain_rows counts rows still holding a plain pcp_ key, user-entered or provisioned (F6: a plain
 * provisioned field is counted too, though no code writes one). Red when the sealing key is set
 * but unusable, or when sealed rows exist and no key can open them (those users' keys fail
 * closed). Counts only, never a value.
 */
export async function probePcpKeyEncryption(env: Env): Promise<HealthCheckResult> {
  const t0 = Date.now();
  try {
    const cfg = await loadPcpKeyConfig(env);
    const counts = await env.DB.prepare(
      `SELECT
         COALESCE(SUM(prefs_json LIKE '%"control_plane_key_enc"%' OR prefs_json LIKE '%"provisioned_control_plane_key_enc"%'), 0) AS sealed,
         COALESCE(SUM(prefs_json LIKE '%"control_plane_key":%' OR prefs_json LIKE '%"provisioned_control_plane_key":%'), 0) AS plain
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
    return {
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
    return { ok: false, latency_ms: Date.now() - t0, error: m };
  }
}
