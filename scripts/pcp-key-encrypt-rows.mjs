#!/usr/bin/env node
// One-shot, bounded sealing of stored pcp_ keys (prism#281, ernst D8).
//
// WHY. user_prefs rows saved before prism#281 hold the pcp_ key as plain text in
// prefs_json. The Worker seals such a row lazily the next time its user is
// loaded, but an idle user's row would stay plain. A SQL migration cannot do
// this (it has no access to the sealing key), so this script does it: it reads
// the key from your shell, seals every plain key under it, and writes the row
// back with a compare-and-set (a row that changed under us is skipped and counted).
// With --rewrap it also re-seals rows sealed under another key id (rotation).
//
// The envelope MUST match src/pcp-key-crypto.ts; tests/pcp-key-crypto.test.ts opens this
// script's output with the Worker code. The script never prints a key, an id or a value:
// counts only.
//
// Usage (the keys come from the environment, never argv):
//   PCP_KEY_ENCRYPTION_KEY=<base64> [PCP_KEY_ENCRYPTION_KEY_PREVIOUS=<base64>] \
//   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
//     node scripts/pcp-key-encrypt-rows.mjs --d1 <database uuid> [--rewrap] [--dry-run] [--limit 200]
// --limit bounds rows examined per run (default 200, max 5000); re-run until it reports 0 remaining.
// Token needs D1 Edit. Exit: 0 nothing left to seal; 1 rows remain or were skipped; 2 refused.

import { webcrypto } from "node:crypto";
import { pathToFileURL } from "node:url";

const subtle = webcrypto.subtle;
const API = "https://api.cloudflare.com/client/v4";
const FIELDS = [
  { field: "control_plane_key", enc: "control_plane_key_enc" },
  { field: "provisioned_control_plane_key", enc: "provisioned_control_plane_key_enc" },
];

const b64 = (s) => Buffer.from(s.trim().replace(/-/g, "+").replace(/_/g, "/"), "base64");
const b64url = (buf) => Buffer.from(buf).toString("base64url");

export async function importKey(raw) {
  if (!raw?.trim()) return null;
  const bytes = b64(raw);
  if (bytes.length !== 32) throw new Error("key must be 32 bytes, base64");
  const digest = Buffer.from(await subtle.digest("SHA-256", bytes));
  return { kid: digest.subarray(0, 4).toString("hex"), key: await subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]) };
}

const aad = (userId, field) => new TextEncoder().encode(`pcpk1|${userId}|${field}`);

export async function seal(entry, userId, field, plaintext) {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(userId, field) }, entry.key, new TextEncoder().encode(plaintext));
  return `pcpk1.${entry.kid}.${b64url(iv)}.${b64url(new Uint8Array(ct))}`;
}

async function open(entries, userId, field, envelope) {
  const [tag, kid, iv, ct] = String(envelope).split(".");
  const entry = entries.find((e) => e.kid === kid);
  if (tag !== "pcpk1" || !entry) return null;
  try {
    const pt = await subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(iv, "base64url"), additionalData: aad(userId, field) }, entry.key, Buffer.from(ct, "base64url"));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

/**
 * Seal one stored prefs_json text. Returns { next, sealed, rewrapped, unreadable }; next is null
 * when nothing changed. Plain keys are always sealed; envelopes under another kid only with rewrap.
 */
export async function sealRow(prefsJson, userId, current, previous, { rewrap = false } = {}) {
  let raw;
  try {
    raw = JSON.parse(prefsJson);
  } catch {
    return { next: null, sealed: 0, rewrapped: 0, unreadable: 0 };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { next: null, sealed: 0, rewrapped: 0, unreadable: 0 };
  let sealed = 0, rewrapped = 0, unreadable = 0;
  for (const { field, enc } of FIELDS) {
    const envelope = raw[enc];
    if (typeof envelope === "string" && envelope.startsWith("pcpk1.")) {
      if (envelope.split(".")[1] === current.kid) {
        if (typeof raw[field] === "string") { delete raw[field]; sealed++; } // stale plain twin
        continue;
      }
      if (!rewrap) continue;
      const pt = await open([current, ...(previous ? [previous] : [])], userId, field, envelope);
      if (pt === null) { unreadable++; continue; }
      raw[enc] = await seal(current, userId, field, pt);
      delete raw[field];
      rewrapped++;
    } else if (typeof raw[field] === "string" && raw[field].trim()) {
      raw[enc] = await seal(current, userId, field, raw[field].trim());
      delete raw[field];
      sealed++;
    }
  }
  return { next: sealed + rewrapped ? JSON.stringify(raw) : null, sealed, rewrapped, unreadable };
}

export function parseArgs(argv) {
  const o = { d1: "", rewrap: false, dryRun: false, limit: 200 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--d1") o.d1 = argv[++i] ?? "";
    else if (a === "--rewrap") o.rewrap = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--limit") o.limit = Number(argv[++i]);
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.d1) throw new Error("--d1 (the D1 database uuid) is required");
  if (!Number.isInteger(o.limit) || o.limit < 1 || o.limit > 5000) throw new Error("--limit must be 1..5000");
  return o;
}

/** REST D1 client; `fetchImpl` is the only seam tests replace. */
export function client({ token, accountId, fetchImpl = fetch }) {
  return {
    async query(db, sql, params = []) {
      const res = await fetchImpl(`${API}/accounts/${accountId}/d1/database/${encodeURIComponent(db)}/query`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ sql, params }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body || body.success === false) throw new Error(`D1 query failed, HTTP ${res.status}`);
      const first = Array.isArray(body.result) ? body.result[0] : null;
      if (!first || !Array.isArray(first.results)) throw new Error("D1 query returned no result set");
      return first;
    },
  };
}

/** The run. Returns { code, counts, refusal }. Never logs a key, id or value. */
export async function run(api, opts, keys) {
  const counts = { examined: 0, sealed: 0, rewrapped: 0, conflicts: 0, unreadable: 0, remaining: 0 };
  const current = await importKey(keys.current);
  if (!current) return { code: 2, counts, refusal: "PCP_KEY_ENCRYPTION_KEY is required" };
  const previous = await importKey(keys.previous);
  const where = opts.rewrap
    ? `(prefs_json LIKE '%"control_plane_key":%' OR prefs_json LIKE '%control_plane_key_enc%') AND user_email > ?`
    : `prefs_json LIKE '%"control_plane_key":%' AND user_email > ?`;
  let cursor = "";
  while (counts.examined < opts.limit) {
    const r = await api.query(opts.d1, `SELECT user_email, prefs_json FROM user_prefs WHERE ${where} ORDER BY user_email LIMIT ?`, [cursor, Math.min(50, opts.limit - counts.examined)]);
    if (!r.results.length) break;
    for (const row of r.results) {
      cursor = String(row.user_email);
      counts.examined++;
      const out = await sealRow(String(row.prefs_json), cursor, current, previous, { rewrap: opts.rewrap });
      counts.unreadable += out.unreadable;
      if (!out.next) continue;
      if (opts.dryRun) { counts.sealed += out.sealed; counts.rewrapped += out.rewrapped; continue; }
      const w = await api.query(opts.d1, "UPDATE user_prefs SET prefs_json = ?, updated_at = datetime('now') WHERE user_email = ? AND prefs_json = ?", [out.next, cursor, String(row.prefs_json)]);
      if (Number(w.meta?.changes ?? 0) === 1) { counts.sealed += out.sealed; counts.rewrapped += out.rewrapped; }
      else counts.conflicts++;
    }
  }
  const left = await api.query(opts.d1, `SELECT COUNT(*) AS n FROM user_prefs WHERE prefs_json LIKE '%"control_plane_key":%'`);
  counts.remaining = Number(left.results[0]?.n ?? 0);
  const ok = counts.conflicts === 0 && counts.unreadable === 0 && (opts.dryRun || counts.remaining === 0);
  return { code: ok ? 0 : 1, counts, refusal: null };
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`pcp-key-encrypt-rows: ${e.message}`);
    process.exit(2);
  }
  const token = process.env.CLOUDFLARE_API_TOKEN ?? "";
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
  if (!token || !accountId) {
    console.error("pcp-key-encrypt-rows: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required");
    process.exit(2);
  }
  let r;
  try {
    r = await run(client({ token, accountId }), opts, { current: process.env.PCP_KEY_ENCRYPTION_KEY, previous: process.env.PCP_KEY_ENCRYPTION_KEY_PREVIOUS });
  } catch (e) {
    console.error(`pcp-key-encrypt-rows: ${e.message}`);
    process.exit(2);
  }
  console.log(`@event pcp_key_encrypt.result ${JSON.stringify({ dry_run: opts.dryRun, code: r.code, ...r.counts })}`);
  if (r.refusal) console.error(`REFUSED: ${r.refusal}`);
  process.exit(r.code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
