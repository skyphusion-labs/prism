// prism#281 (ernst D8): pcp_ keys sealed at rest in D1, through the real fetch handler and the
// real D1 (workerd, local Miniflare). The sealing key is the test binding set in
// vitest.workers.config.ts; tests override it on `env` to exercise missing, short and rotated keys.

import { env, SELF } from "cloudflare:test";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import schemaSql from "../schema.sql?raw";
import { resolveControlPlane } from "../src/control-plane";
import { handleHealthDeep } from "../src/routes/health";
import { canRemintProvisionedKey, loadUserPrefs, saveProvisionedKey, saveUserPrefs } from "../src/user-prefs";

function statementsOf(sql: string): string[] {
  return sql.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n").split(";").map((s) => s.trim()).filter(Boolean);
}
async function applyAll(db: D1Database, sql: string): Promise<void> {
  for (const stmt of statementsOf(sql)) {
    try {
      await db.prepare(stmt).run();
    } catch (e) {
      if (/duplicate column name|already exists/i.test(String((e as { message?: string })?.message ?? e))) continue;
      throw e;
    }
  }
}

const anyEnv = env as unknown as { AUTH_MODE?: string; PCP_KEY_ENCRYPTION_KEY?: string; PCP_KEY_ENCRYPTION_KEY_PREVIOUS?: string };
const TEST_KEY = anyEnv.PCP_KEY_ENCRYPTION_KEY;
const PCP = `pcp_${"0123456789abcdef"}_${"A".repeat(43)}`;
const PCP2 = `pcp_${"fedcba9876543210"}_${"B".repeat(43)}`;
const U1 = "usr_111111111111111111111111";
const U2 = "usr_222222222222222222222222";
const k = () => randomBytes(32).toString("base64");

async function raw(user: string): Promise<string | null> {
  const r = await env.DB.prepare(`SELECT prefs_json FROM user_prefs WHERE user_email = ?`).bind(user).first<{ prefs_json: string }>();
  return r?.prefs_json ?? null;
}
async function putRaw(user: string, obj: unknown): Promise<void> {
  await env.DB.prepare(`INSERT OR REPLACE INTO user_prefs (user_email, prefs_json) VALUES (?, ?)`).bind(user, JSON.stringify(obj)).run();
}

function req(path: string, opts: { method?: string; body?: unknown; cookie?: string } = {}): Promise<Response> {
  const headers = new Headers();
  if (opts.body !== undefined) headers.set("content-type", "application/json");
  if (opts.cookie) headers.set("cookie", opts.cookie);
  headers.set("cf-connecting-ip", "203.0.113.9");
  return SELF.fetch(`https://prism.test${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}

beforeEach(async () => {
  await applyAll(env.DB, schemaSql);
  for (const t of ["user_prefs", "users", "sessions", "auth_attempts"]) await env.DB.prepare(`DELETE FROM ${t}`).run();
  anyEnv.AUTH_MODE = "public";
  anyEnv.PCP_KEY_ENCRYPTION_KEY = TEST_KEY;
  delete anyEnv.PCP_KEY_ENCRYPTION_KEY_PREVIOUS;
});
afterEach(() => {
  delete anyEnv.AUTH_MODE;
  anyEnv.PCP_KEY_ENCRYPTION_KEY = TEST_KEY;
  delete anyEnv.PCP_KEY_ENCRYPTION_KEY_PREVIOUS;
});

async function signup(name: string): Promise<string> {
  const res = await req("/api/auth/signup", { method: "POST", body: { username: name, password: "password123" } });
  expect(res.status).toBe(201);
  return res.headers.get("set-cookie")!.split(";")[0];
}

describe("storing a user-entered key", () => {
  it("is sealed in D1, read back as plaintext, and previewed by the API", async () => {
    const cookie = await signup("amy");
    const res = await req("/api/prefs", { method: "PATCH", cookie, body: { control_plane_key: PCP } });
    expect(res.status).toBe(200);
    const id = (await env.DB.prepare(`SELECT user_email FROM user_prefs`).first<{ user_email: string }>())!.user_email;
    const stored = (await raw(id))!;
    expect(stored).not.toContain(PCP);
    expect(stored).not.toContain("A".repeat(20));
    expect(JSON.parse(stored).control_plane_key_enc).toMatch(/^pcpk1\./);
    expect((await loadUserPrefs(env, id))?.control_plane_key).toBe(PCP);
    const get = (await (await req("/api/prefs", { cookie })).json()) as Record<string, unknown>;
    expect(get.control_plane_key_set).toBe(true);
    expect(get.control_plane_configured).toBe(true);
  });

  it("missing key: the PATCH answers 503 and nothing is written in plain", async () => {
    const cookie = await signup("ben");
    delete anyEnv.PCP_KEY_ENCRYPTION_KEY;
    const res = await req("/api/prefs", { method: "PATCH", cookie, body: { control_plane_key: PCP } });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe("pcp_key_encryption_unavailable");
    const rows = await env.DB.prepare(`SELECT prefs_json FROM user_prefs`).all<{ prefs_json: string }>();
    expect(rows.results.some((r) => r.prefs_json.includes(PCP))).toBe(false);
    // Other prefs and clearing still work with no key.
    const ok = await req("/api/prefs", { method: "PATCH", cookie, body: { gateway_id: "gw" } });
    expect(ok.status).toBe(200);
    expect((await req("/api/prefs", { method: "PATCH", cookie, body: { clear_control_plane_key: true } })).status).toBe(200);
  });

  it("short key: the PATCH answers 503 and nothing is stored", async () => {
    const cookie = await signup("cat");
    anyEnv.PCP_KEY_ENCRYPTION_KEY = randomBytes(16).toString("base64");
    const res = await req("/api/prefs", { method: "PATCH", cookie, body: { control_plane_key: PCP } });
    expect(res.status).toBe(503);
    const rows = await env.DB.prepare(`SELECT prefs_json FROM user_prefs`).all<{ prefs_json: string }>();
    expect(rows.results.some((r) => r.prefs_json.includes("pcp_"))).toBe(false);
  });
});

describe("reading", () => {
  it("a row copied to another user does not open (user id is additional data)", async () => {
    await saveUserPrefs(env, U1, { control_plane_key: PCP });
    await putRaw(U2, JSON.parse((await raw(U1))!));
    const p = await loadUserPrefs(env, U2);
    expect(p?.control_plane_key).toBeUndefined();
    expect(p?.control_plane_key_unreadable).toBe(true);
    expect(resolveControlPlane(p, env)).toBeNull();
  });

  it("an encrypted row with no key fails closed, and a later gateway PATCH keeps the envelope", async () => {
    await saveUserPrefs(env, U1, { control_plane_key: PCP });
    const before = JSON.parse((await raw(U1))!).control_plane_key_enc as string;
    delete anyEnv.PCP_KEY_ENCRYPTION_KEY;
    const p = await loadUserPrefs(env, U1);
    expect(p?.control_plane_key).toBeUndefined();
    expect(p?.control_plane_key_unreadable).toBe(true);
    await saveUserPrefs(env, U1, { gateway_id: "gw" });
    expect(JSON.parse((await raw(U1))!).control_plane_key_enc).toBe(before);
    // Key back: readable again.
    anyEnv.PCP_KEY_ENCRYPTION_KEY = TEST_KEY;
    expect((await loadUserPrefs(env, U1))?.control_plane_key).toBe(PCP);
  });

  it("rotation: previous key reads, the row is re-sealed under the current key on read", async () => {
    const oldK = k();
    const newK = k();
    anyEnv.PCP_KEY_ENCRYPTION_KEY = oldK;
    await saveUserPrefs(env, U1, { control_plane_key: PCP });
    const oldEnv = JSON.parse((await raw(U1))!).control_plane_key_enc as string;
    anyEnv.PCP_KEY_ENCRYPTION_KEY = newK;
    anyEnv.PCP_KEY_ENCRYPTION_KEY_PREVIOUS = oldK;
    expect((await loadUserPrefs(env, U1))?.control_plane_key).toBe(PCP);
    const after = JSON.parse((await raw(U1))!).control_plane_key_enc as string;
    expect(after).not.toBe(oldEnv);
    expect(after.split(".")[1]).not.toBe(oldEnv.split(".")[1]);
    // The previous key can now be dropped.
    delete anyEnv.PCP_KEY_ENCRYPTION_KEY_PREVIOUS;
    expect((await loadUserPrefs(env, U1))?.control_plane_key).toBe(PCP);
  });
});

describe("legacy plain rows", () => {
  it("are returned, and sealed in D1 on first load", async () => {
    await putRaw(U1, { gateway_id: "gw", control_plane_key: PCP });
    expect((await loadUserPrefs(env, U1))?.control_plane_key).toBe(PCP);
    const stored = (await raw(U1))!;
    expect(stored).not.toContain(PCP);
    expect(JSON.parse(stored)).toMatchObject({ gateway_id: "gw" });
    expect((await loadUserPrefs(env, U1))?.control_plane_key).toBe(PCP);
  });

  it("are sealed on the next write of any pref", async () => {
    await putRaw(U1, { control_plane_key: PCP });
    await saveUserPrefs(env, U1, { gateway_id: "gw2" });
    const stored = (await raw(U1))!;
    expect(stored).not.toContain(PCP);
    expect((await loadUserPrefs(env, U1))?.control_plane_key).toBe(PCP);
  });

  it("with no sealing key stay as they were (no new plain write, no loss)", async () => {
    delete anyEnv.PCP_KEY_ENCRYPTION_KEY;
    await putRaw(U1, { control_plane_key: PCP });
    await saveUserPrefs(env, U1, { gateway_id: "gw" });
    expect((await loadUserPrefs(env, U1))?.control_plane_key).toBe(PCP);
  });
});

describe("provisioned key (the prism#263 seam)", () => {
  it("is sealed in its own field, wins only when no user key exists, and never reaches the browser", async () => {
    const cookie = await signup("dee");
    const id = (await env.DB.prepare(`SELECT id FROM users LIMIT 1`).first<{ id: string }>())!.id;
    await saveProvisionedKey(env, id, PCP);
    const stored = (await raw(id))!;
    expect(stored).not.toContain(PCP);
    expect(JSON.parse(stored).provisioned_control_plane_key_enc).toMatch(/^pcpk1\./);

    const text = await (await req("/api/prefs", { cookie })).text();
    expect(text).not.toContain(PCP);
    expect(text).not.toContain("AAAAAAAAAA");
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(body.control_plane_provisioned).toBe(true);
    expect(body.control_plane_key_set).toBe(false);
    expect(body.control_plane_key_preview).toBeNull();
    expect(body.control_plane_configured).toBe(true);
    // The PATCH response is also free of it, and a user-entered key then wins.
    const patchText = await (await req("/api/prefs", { method: "PATCH", cookie, body: { control_plane_key: PCP2 } })).text();
    expect(patchText).not.toContain("AAAAAAAAAA");
    const prefs = await loadUserPrefs(env, id);
    expect(resolveControlPlane(prefs, env)?.clientKey).toBe(PCP2);
    expect(prefs?.provisioned_control_plane_key).toBe(PCP);
    // /api/boot style status carries no key either.
    const boot = await (await req("/api/models", { cookie })).text();
    expect(boot).not.toContain("AAAAAAAAAA");
  });

  it("refuses to store with no sealing key", async () => {
    delete anyEnv.PCP_KEY_ENCRYPTION_KEY;
    await expect(saveProvisionedKey(env, U1, PCP)).rejects.toThrow(/unavailable/);
    expect(await raw(U1)).toBeNull();
  });

  it("re-mint is allowed once a day", async () => {
    const t0 = new Date("2026-12-11T12:00:00Z");
    expect(canRemintProvisionedKey(null, t0)).toBe(true);
    await saveProvisionedKey(env, U1, PCP, t0);
    const p = await loadUserPrefs(env, U1);
    expect(canRemintProvisionedKey(p, new Date(t0.getTime() + 3600_000))).toBe(false);
    expect(canRemintProvisionedKey(p, new Date(t0.getTime() + 24 * 3600_000))).toBe(true);
  });
});

describe("/health/deep pcp_key_encryption", () => {
  async function check(): Promise<{ ok: boolean; error?: string; sealed_rows?: number; plain_rows?: number; unreadable_rows?: number; configured?: boolean }> {
    const body = (await (await handleHealthDeep(env)).json()) as { checks: Record<string, never> };
    return body.checks.pcp_key_encryption as never;
  }

  it("is green with a good key and counts rows", async () => {
    await saveUserPrefs(env, U1, { control_plane_key: PCP });
    await putRaw(U2, { control_plane_key: PCP2 });
    const c = await check();
    expect(c).toMatchObject({ ok: true, configured: true, sealed_rows: 1, plain_rows: 1 });
  });

  it("goes red when sealed rows exist and the key is missing", async () => {
    await saveUserPrefs(env, U1, { control_plane_key: PCP });
    delete anyEnv.PCP_KEY_ENCRYPTION_KEY;
    const c = await check();
    expect(c.ok).toBe(false);
    expect(c.error).toMatch(/cannot be read/);
  });

  it("F2: goes red when a sealed row is under a kid the Worker does not hold, green again with the previous key", async () => {
    const third = k();
    anyEnv.PCP_KEY_ENCRYPTION_KEY = third;
    await saveUserPrefs(env, U1, { control_plane_key: PCP });
    anyEnv.PCP_KEY_ENCRYPTION_KEY = TEST_KEY;
    await saveUserPrefs(env, U2, { control_plane_key: PCP2 });
    const c = await check();
    expect(c).toMatchObject({ ok: false, unreadable_rows: 1, sealed_rows: 2 });
    expect(c.error).toMatch(/key id/);
    anyEnv.PCP_KEY_ENCRYPTION_KEY_PREVIOUS = third;
    expect(await check()).toMatchObject({ ok: true, unreadable_rows: 0 });
  });

  it("N1: a cf_aig_token containing pcpk1. is not an envelope: health stays green; kid ids are reported", async () => {
    await saveUserPrefs(env, U1, { cf_aig_token: 'x"_enc":"pcpk1.zz.pcpk1.deadbeef.a.b' });
    await saveUserPrefs(env, U2, { control_plane_key: PCP });
    const c = (await check()) as { ok: boolean; unreadable_rows?: number; sealed_rows?: number; kid?: string | null; previous_kid?: string | null };
    expect(c).toMatchObject({ ok: true, unreadable_rows: 0, sealed_rows: 1 });
    expect(c.kid).toMatch(/^[0-9a-f]{8}$/);
    expect(c.previous_kid).toBeNull();
    // Control: with the token row alone and no key, still green (no sealed rows).
    await env.DB.prepare(`DELETE FROM user_prefs WHERE user_email = ?`).bind(U2).run();
    delete anyEnv.PCP_KEY_ENCRYPTION_KEY;
    expect((await check()).ok).toBe(true);
  });

  it("goes red on a short key, and stays green with no key and no sealed rows (self-host)", async () => {
    anyEnv.PCP_KEY_ENCRYPTION_KEY = randomBytes(8).toString("base64");
    expect((await check()).ok).toBe(false);
    delete anyEnv.PCP_KEY_ENCRYPTION_KEY;
    expect((await check()).ok).toBe(true);
  });
});
