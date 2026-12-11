// Per-user preferences stored in D1 (v0.164.0).
//
// JSON blob keyed by the caller's identity (Access email or public account
// id). Gateway fields are the first use case for a public demo deployment
// where each visitor brings their own AI Gateway.
//
// v1.1.0: account_id added. Being a key in the JSON blob, it needs no DDL;
// pre-v1.1.0 rows simply lack it and resolve as "account id required" in
// public mode (see resolveGateway in gateway-credentials.ts).
//
// prism#281 (ernst D8): pcp_ keys are sealed at rest (src/pcp-key-crypto.ts).
// The STORED blob holds `control_plane_key_enc` and
// `provisioned_control_plane_key_enc` envelopes; the in-memory UserPrefsJson
// below carries the opened plaintext. A legacy plain `control_plane_key` in a
// stored row is read as-is and sealed on the next access (lazy) or by
// scripts/pcp-key-encrypt-rows.mjs (one-shot). Nothing here ever writes a plain
// pcp_ key: with no usable key, a write that stores one throws.

import type { Env } from "./env";
import {
  isPcpEnvelope,
  loadPcpKeyConfig,
  openPcpKey,
  PcpKeyUnavailableError,
  sealPcpKey,
  type PcpKeyConfig,
  type PcpKeyField,
} from "./pcp-key-crypto";

export type PrefsEnv = Pick<Env, "DB" | "PCP_KEY_ENCRYPTION_KEY" | "PCP_KEY_ENCRYPTION_KEY_PREVIOUS">;

export interface UserPrefsJson {
  /** v1.1.0: Cloudflare account id (32 hex) that owns gateway_id. */
  account_id?: string;
  gateway_id?: string;
  cf_aig_token?: string;
  /**
   * User-entered client key `pcp_…`. When set, chat bills through
   * prism-control-plane (allowlisted origin from worker config, never a
   * user-supplied URL -- SSRF). Plaintext in memory only.
   */
  control_plane_key?: string;
  /**
   * prism#281: a key the playground minted for this user (prism#263). A SEPARATE
   * field from control_plane_key; the user-entered key wins when both exist.
   * Never returned to the browser, no preview. Plaintext in memory only.
   */
  provisioned_control_plane_key?: string;
  /** ISO time of the last mint; the seam for prism#263's once-a-day re-mint rule. */
  provisioned_control_plane_at?: string;
  /**
   * Read-side flag, never stored: a sealed key exists but could not be opened
   * (key missing, rotated away, or the row was tampered with). Fail closed.
   */
  control_plane_key_unreadable?: boolean;
  /**
   * Read-side flag, never stored: the key the USER entered is sealed but cannot be opened.
   * Chat must not fall through to the provisioned key or to BYOK then (prism#263 F4): that
   * would change the billing account without notice.
   */
  control_plane_user_key_unreadable?: boolean;
}

type RawPrefs = Record<string, unknown>;

const SECRET_FIELDS: { field: PcpKeyField; enc: string }[] = [
  { field: "control_plane_key", enc: "control_plane_key_enc" },
  { field: "provisioned_control_plane_key", enc: "provisioned_control_plane_key_enc" },
];

function parseRaw(raw: string | null | undefined): RawPrefs {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as RawPrefs;
  } catch {
    return {};
  }
}

interface Hydrated {
  prefs: UserPrefsJson;
  /** Fields whose envelope could not be opened. */
  unreadable: Set<PcpKeyField>;
  /** True when a stored plain key or an old-key envelope should be re-sealed. */
  needsRewrap: boolean;
}

async function hydrate(cfg: PcpKeyConfig, userId: string, raw: RawPrefs): Promise<Hydrated> {
  const prefs: UserPrefsJson = {};
  for (const k of ["account_id", "gateway_id", "cf_aig_token", "provisioned_control_plane_at"] as const) {
    if (typeof raw[k] === "string") prefs[k] = raw[k] as string;
  }
  const unreadable = new Set<PcpKeyField>();
  let needsRewrap = false;
  for (const { field, enc } of SECRET_FIELDS) {
    const sealed = raw[enc];
    if (isPcpEnvelope(sealed)) {
      const opened = await openPcpKey(cfg, userId, field, sealed);
      if (opened) {
        prefs[field] = opened.plaintext;
        if (opened.needsRewrap) needsRewrap = true;
        // A leftover legacy plain copy beside an envelope is dropped on rewrite.
        if (typeof raw[field] === "string") needsRewrap = true;
      } else {
        unreadable.add(field);
      }
    } else if (typeof raw[field] === "string" && (raw[field] as string).trim()) {
      // Legacy plain key (pre-prism#281 row, or a hand edit).
      prefs[field] = raw[field] as string;
      needsRewrap = true;
    }
  }
  if (unreadable.size) prefs.control_plane_key_unreadable = true;
  if (unreadable.has("control_plane_key")) prefs.control_plane_user_key_unreadable = true;
  return { prefs, unreadable, needsRewrap };
}

/** Re-seal every key in `raw` under the current key. Caller checked cfg.status === "ok". */
async function resealed(cfg: PcpKeyConfig, userId: string, raw: RawPrefs, h: Hydrated): Promise<RawPrefs> {
  const next: RawPrefs = { ...raw };
  for (const { field, enc } of SECRET_FIELDS) {
    const plain = h.prefs[field];
    if (plain === undefined) continue;
    next[enc] = await sealPcpKey(cfg, userId, field, plain);
    delete next[field];
  }
  return next;
}

export async function loadUserPrefs(env: PrefsEnv, userEmail: string): Promise<UserPrefsJson | null> {
  const row = await env.DB.prepare(
    `SELECT prefs_json FROM user_prefs WHERE user_email = ?`,
  )
    .bind(userEmail)
    .first<{ prefs_json: string }>();
  if (!row) return null;
  const cfg = await loadPcpKeyConfig(env);
  const raw = parseRaw(row.prefs_json);
  const h = await hydrate(cfg, userEmail, raw);
  if (h.needsRewrap && cfg.status === "ok") {
    // Lazy seal / rotation re-seal. Compare-and-set on the stored text, so a
    // concurrent PATCH wins and the next read retries. Best effort: a failure
    // here never fails the read (the key is still returned).
    try {
      const next = await resealed(cfg, userEmail, raw, h);
      await env.DB.prepare(
        `UPDATE user_prefs SET prefs_json = ?, updated_at = datetime('now')
         WHERE user_email = ? AND prefs_json = ?`,
      )
        .bind(JSON.stringify(next), userEmail, row.prefs_json)
        .run();
    } catch {
      console.warn("pcp key lazy re-seal failed");
    }
  }
  return h.prefs;
}

/** Attempts at the compare-and-set below before a save gives up (prism#263 F5). */
const SAVE_ATTEMPTS = 4;

export interface SaveOutcome {
  /** False only when `guard` refused the write; nothing was stored. */
  saved: boolean;
  prefs: UserPrefsJson;
}

/**
 * Read, merge, write as a compare-and-set on the stored text (prism#263 F5). A concurrent save
 * that lands between our read and our write makes the write match no row; we re-read and merge
 * again, so a PATCH can never drop a provisioned key or its stamp (and a second mint the same
 * day stays refused). `guard` sees the freshly read prefs on every attempt; returning false
 * stores nothing.
 */
export async function saveUserPrefsCas(
  env: PrefsEnv,
  userEmail: string,
  patch: UserPrefsJson,
  guard?: (current: UserPrefsJson) => boolean,
): Promise<SaveOutcome> {
  const cfg = await loadPcpKeyConfig(env);
  for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
    const row = await env.DB.prepare(
      `SELECT prefs_json FROM user_prefs WHERE user_email = ?`,
    )
      .bind(userEmail)
      .first<{ prefs_json: string }>();
    const raw = parseRaw(row?.prefs_json);
    const h = await hydrate(cfg, userEmail, raw);
    if (guard && !guard(h.prefs)) return { saved: false, prefs: h.prefs };
    const merged: UserPrefsJson = { ...h.prefs };

    if (patch.account_id !== undefined) {
      // Callers validate before saving; stored lowercase so comparisons and
      // the URL builder see one canonical form.
      const trimmed = patch.account_id.trim().toLowerCase();
      if (trimmed) merged.account_id = trimmed;
      else delete merged.account_id;
    }
    if (patch.gateway_id !== undefined) {
      const trimmed = patch.gateway_id.trim();
      if (trimmed) merged.gateway_id = trimmed;
      else delete merged.gateway_id;
    }
    if (patch.cf_aig_token !== undefined) {
      const trimmed = patch.cf_aig_token.trim();
      if (trimmed) merged.cf_aig_token = trimmed;
      else delete merged.cf_aig_token;
    }

    // Secret fields: a patch that stores a key needs a usable encryption key,
    // checked BEFORE anything is written (fail closed, no plain write).
    const patched = new Set<PcpKeyField>();
    for (const { field } of SECRET_FIELDS) {
      const v = patch[field];
      if (v === undefined) continue;
      const trimmed = v.trim();
      if (trimmed) {
        if (cfg.status !== "ok") throw new PcpKeyUnavailableError(cfg.problem ?? "no usable key");
        merged[field] = trimmed;
      } else {
        delete merged[field];
      }
      patched.add(field);
    }
    if (patch.provisioned_control_plane_at !== undefined) {
      if (patch.provisioned_control_plane_at) merged.provisioned_control_plane_at = patch.provisioned_control_plane_at;
      else delete merged.provisioned_control_plane_at;
    }
    delete merged.control_plane_key_unreadable;
    delete merged.control_plane_user_key_unreadable;

    // Build the stored blob: non-secret fields from merged, secrets sealed.
    const out: RawPrefs = {};
    for (const k of ["account_id", "gateway_id", "cf_aig_token", "provisioned_control_plane_at"] as const) {
      if (merged[k] !== undefined) out[k] = merged[k];
    }
    for (const { field, enc } of SECRET_FIELDS) {
      const plain = merged[field];
      if (patched.has(field)) {
        if (plain !== undefined) out[enc] = await sealPcpKey(cfg, userEmail, field, plain);
      } else if (h.unreadable.has(field)) {
        out[enc] = raw[enc]; // keep the opaque envelope; we cannot open it, and never drop it silently
      } else if (plain !== undefined) {
        if (cfg.status === "ok") out[enc] = await sealPcpKey(cfg, userEmail, field, plain);
        else if (isPcpEnvelope(raw[enc])) out[enc] = raw[enc];
        else out[field] = plain; // pre-existing legacy plain row, unchanged; never a new plain write
      }
    }

    const text = JSON.stringify(out);
    const written = row
      ? await env.DB.prepare(
          `UPDATE user_prefs SET prefs_json = ?, updated_at = datetime('now')
           WHERE user_email = ? AND prefs_json = ?`,
        )
          .bind(text, userEmail, row.prefs_json)
          .run()
      : await env.DB.prepare(
          `INSERT INTO user_prefs (user_email, prefs_json, updated_at)
           VALUES (?, ?, datetime('now'))
           ON CONFLICT(user_email) DO NOTHING`,
        )
          .bind(userEmail, text)
          .run();
    if (Number(written.meta?.changes ?? 0) !== 1) continue; // lost the race: re-read, merge again

    // A sealed field this save did not touch stays unreadable; say so in the result (F6).
    const stillUnreadable = [...h.unreadable].filter((f) => !patched.has(f));
    return {
      saved: true,
      prefs: {
        ...merged,
        ...(stillUnreadable.length ? { control_plane_key_unreadable: true } : {}),
        ...(stillUnreadable.includes("control_plane_key") ? { control_plane_user_key_unreadable: true } : {}),
      },
    };
  }
  throw new Error("user prefs save lost the race repeatedly");
}

export async function saveUserPrefs(
  env: PrefsEnv,
  userEmail: string,
  patch: UserPrefsJson,
): Promise<UserPrefsJson> {
  return (await saveUserPrefsCas(env, userEmail, patch)).prefs;
}

/**
 * Seam for prism#263: store a plane-minted key for this user. Refuses (throws
 * PcpKeyUnavailableError) with no usable encryption key, so no provisioned key
 * is ever stored in plain text. Stamps provisioned_control_plane_at. Returns false when a newer
 * mint already landed (nothing written).
 */
export async function saveProvisionedKey(
  env: PrefsEnv,
  userId: string,
  key: string,
  now: Date = new Date(),
  mintStartedAt: Date = now,
): Promise<boolean> {
  // A concurrent mint that finished after this one began wins: the plane revokes the
  // other keys of a web account on every repeat signup, so overwriting would store a dead key.
  const { saved } = await saveUserPrefsCas(
    env,
    userId,
    {
      provisioned_control_plane_key: key,
      provisioned_control_plane_at: now.toISOString(),
    },
    (cur) => {
      const at = cur.provisioned_control_plane_at ? Date.parse(cur.provisioned_control_plane_at) : NaN;
      return !(Number.isFinite(at) && at >= mintStartedAt.getTime());
    },
  );
  return saved;
}

/** Seam for prism#263: the plane allows 3 mints a day per subject; the playground uses at most 1. */
export const PROVISIONED_REMINT_MIN_MS = 24 * 60 * 60 * 1000;

export function canRemintProvisionedKey(prefs: UserPrefsJson | null, now: Date = new Date()): boolean {
  const at = prefs?.provisioned_control_plane_at ? Date.parse(prefs.provisioned_control_plane_at) : NaN;
  if (!Number.isFinite(at)) return true;
  return now.getTime() - at >= PROVISIONED_REMINT_MIN_MS;
}
