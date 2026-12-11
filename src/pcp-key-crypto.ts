// Encryption at rest for control-plane (pcp_) client keys (prism#281, ernst D8).
//
// A pcp_ key is a spend credential. Before this, it sat as plain text in
// user_prefs.prefs_json, so one database read was every account. Now each key
// is AES-256-GCM sealed under a key held ONLY as a Worker secret
// (PCP_KEY_ENCRYPTION_KEY, 32 random bytes, base64) and used for nothing else.
//
// Envelope (one string, stored in the prefs JSON):
//   pcpk1.<kid>.<iv>.<ciphertext+tag>      (kid hex; iv and ciphertext base64url)
//   - kid: first 4 bytes of SHA-256(key), so a rotation finds the right key.
//   - iv: 96 random bits, fresh on every write.
//   - AAD: "pcpk1|<user id>|<field name>". A row copied to another user, or a
//     user key moved into the provisioned field, fails to decrypt.
//
// Fail closed: a missing or wrong-length key is never papered over. Writes of
// a pcp_ key refuse (PcpKeyUnavailableError); reads of an encrypted row return
// no key. Rotation: PCP_KEY_ENCRYPTION_KEY_PREVIOUS stays readable; a row
// sealed under it is re-sealed under the current key on read.

export interface PcpKeyEnv {
  PCP_KEY_ENCRYPTION_KEY?: string;
  PCP_KEY_ENCRYPTION_KEY_PREVIOUS?: string;
}

export type PcpKeyField = "control_plane_key" | "provisioned_control_plane_key";

interface KeyEntry {
  kid: string;
  key: CryptoKey;
}

export interface PcpKeyConfig {
  /** "unset": no current key (self-host default). "invalid": a key is set but unusable. */
  status: "ok" | "unset" | "invalid";
  current: KeyEntry | null;
  previous: KeyEntry | null;
  /** Operator-facing reason when status is not ok, or when only the previous key is bad. */
  problem?: string;
}

export class PcpKeyUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(`pcp key encryption unavailable: ${reason}`);
    this.name = "PcpKeyUnavailableError";
  }
}

const ENVELOPE_PREFIX = "pcpk1";
const enc = new TextEncoder();
const dec = new TextDecoder();

function b64ToBytes(s: string): Uint8Array | null {
  try {
    const std = s.trim().replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(std);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function bytesToB64url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlToBytes(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  return b64ToBytes(s);
}

async function importEntry(raw: string | undefined): Promise<KeyEntry | "bad" | null> {
  if (raw === undefined || !raw.trim()) return null;
  const bytes = b64ToBytes(raw);
  if (!bytes || bytes.length !== 32) return "bad";
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const kid = Array.from(digest.slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
  const key = await crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  return { kid, key };
}

export async function loadPcpKeyConfig(env: PcpKeyEnv): Promise<PcpKeyConfig> {
  const cur = await importEntry(env.PCP_KEY_ENCRYPTION_KEY);
  const prev = await importEntry(env.PCP_KEY_ENCRYPTION_KEY_PREVIOUS);
  if (cur === "bad") {
    return { status: "invalid", current: null, previous: null, problem: "PCP_KEY_ENCRYPTION_KEY must be 32 random bytes, base64" };
  }
  if (cur === null) {
    if (prev !== null) {
      return { status: "invalid", current: null, previous: null, problem: "PCP_KEY_ENCRYPTION_KEY_PREVIOUS is set but PCP_KEY_ENCRYPTION_KEY is not" };
    }
    return { status: "unset", current: null, previous: null, problem: "PCP_KEY_ENCRYPTION_KEY is not set" };
  }
  if (prev === "bad") {
    return { status: "ok", current: cur, previous: null, problem: "PCP_KEY_ENCRYPTION_KEY_PREVIOUS must be 32 random bytes, base64; rows sealed under it cannot be read" };
  }
  return { status: "ok", current: cur, previous: prev };
}

function aad(userId: string, field: PcpKeyField): Uint8Array {
  return enc.encode(`${ENVELOPE_PREFIX}|${userId}|${field}`);
}

export function isPcpEnvelope(s: unknown): s is string {
  return typeof s === "string" && s.startsWith(`${ENVELOPE_PREFIX}.`);
}

/** Seal a pcp_ key. Throws PcpKeyUnavailableError when there is no usable current key. */
export async function sealPcpKey(
  cfg: PcpKeyConfig,
  userId: string,
  field: PcpKeyField,
  plaintext: string,
): Promise<string> {
  if (cfg.status !== "ok" || !cfg.current) {
    throw new PcpKeyUnavailableError(cfg.problem ?? "no usable key");
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad(userId, field) },
      cfg.current.key,
      enc.encode(plaintext),
    ),
  );
  return `${ENVELOPE_PREFIX}.${cfg.current.kid}.${bytesToB64url(iv)}.${bytesToB64url(ct)}`;
}

export interface OpenedPcpKey {
  plaintext: string;
  /** True when sealed under the previous key: the caller should re-seal under current. */
  needsRewrap: boolean;
}

/** Open an envelope; null for any failure (no key, wrong kid, wrong user, tampering). */
export async function openPcpKey(
  cfg: PcpKeyConfig,
  userId: string,
  field: PcpKeyField,
  envelope: string,
): Promise<OpenedPcpKey | null> {
  const parts = envelope.split(".");
  if (parts.length !== 4 || parts[0] !== ENVELOPE_PREFIX) return null;
  const [, kid, ivS, ctS] = parts;
  const entry = cfg.current?.kid === kid ? cfg.current : cfg.previous?.kid === kid ? cfg.previous : null;
  if (!entry) return null;
  const iv = b64urlToBytes(ivS);
  const ct = b64urlToBytes(ctS);
  if (!iv || iv.length !== 12 || !ct) return null;
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aad(userId, field) },
      entry.key,
      ct,
    );
    return { plaintext: dec.decode(pt), needsRewrap: cfg.current?.kid !== kid };
  } catch {
    return null;
  }
}
