// prism#263: plane account at signup, close at deletion, the gate, F4/F5/F6 and D11, through the
// real fetch handler and local D1. The plane and siteverify are stubbed (no network). Every
// "no plane account" case asserts the stub was NOT called or no key was stored: the artifact, not
// the status code.

import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MODELS } from "../src/models";
import schemaSql from "../schema.sql?raw";
import { resolveControlPlane } from "../src/control-plane";
import { handleHealthDeep } from "../src/routes/health";
import { PENDING_CLOSE_DRAIN, closePlaneAccount, provisionPlaneAccount } from "../src/plane-signup";
import {
  canRemintProvisionedKey,
  loadUserPrefs,
  saveProvisionedKey,
  saveUserPrefs,
  saveUserPrefsCas,
} from "../src/user-prefs";

async function applySchema(db: D1Database): Promise<void> {
  const statements = schemaSql
    .split("\n").map((l) => l.replace(/--.*$/, "")).join("\n")
    .split(";").map((s) => s.trim()).filter(Boolean);
  for (const stmt of statements) {
    try { await db.prepare(stmt).run(); } catch (e) {
      if (/duplicate column name|already exists/i.test(String((e as { message?: string })?.message ?? e))) continue;
      throw e;
    }
  }
}

type AnyEnv = {
  AUTH_MODE?: string; TURNSTILE_SECRET_KEY?: string; TURNSTILE_SITE_KEY?: string;
  PLANE_SIGNUP_CREDENTIAL?: string; CONTROL_PLANE_URL?: string; PCP_KEY_ENCRYPTION_KEY?: string;
};
const anyEnv = env as unknown as AnyEnv;
const TEST_KEY = anyEnv.PCP_KEY_ENCRYPTION_KEY;
const CRED = "pcs_testid_testsecret";
const PCP = `pcp_${"0123456789abcdef"}_${"A".repeat(43)}`;
const PCP2 = `pcp_${"fedcba9876543210"}_${"B".repeat(43)}`;
const PLANE = "https://play-proxy.skyphusion.org";
const realFetch = globalThis.fetch;

type Reply = { status?: number; body?: unknown; throws?: boolean; raw?: string };
interface Call { url: string; auth: string | null; body: unknown; signal: boolean; redirect?: string }
const plane = {
  signup: { status: 201, body: { account: { id: "acc_x" }, key: PCP, trial: { granted: false } } } as Reply,
  close: { status: 200, body: { closed: true, already_closed: false } } as Reply,
  signupCalls: [] as Call[],
  closeCalls: [] as Call[],
  chatCalls: 0,
  userRowAtClose: [] as boolean[],
};

function reply(r: Reply): Response {
  if (r.throws) throw new Error("network down");
  return new Response(r.raw ?? JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
}

function installFetch(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    const rec = (): Call => ({
      url, auth: headers.get("authorization"), body: JSON.parse(String(init?.body ?? "null")),
      signal: init?.signal instanceof AbortSignal, redirect: init?.redirect,
    });
    if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
      const tok = (JSON.parse(String(init?.body)) as { response: string }).response;
      if (tok === "ok-signup") return new Response(JSON.stringify({ success: true, hostname: "prism.test", action: "signup" }));
      if (tok === "ok-provision") return new Response(JSON.stringify({ success: true, hostname: "prism.test", action: "provision" }));
      return new Response(JSON.stringify({ success: false }));
    }
    if (url.endsWith("/v1/signup/close")) {
      const c = rec();
      plane.closeCalls.push(c);
      const id = (c.body as { subject: string }).subject;
      const row = await env.DB.prepare(`SELECT id FROM users WHERE id = ?`).bind(id).first();
      plane.userRowAtClose.push(!!row);
      return reply(plane.close);
    }
    if (url.endsWith("/v1/signup")) { plane.signupCalls.push(rec()); return reply(plane.signup); }
    if (url.endsWith("/v1/chat/completions")) { plane.chatCalls++; return new Response("{}", { status: 500 }); }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
}

const TABLES = ["users", "sessions", "auth_attempts", "user_prefs", "plane_close_pending", "chats", "funnel_daily"];
beforeEach(async () => {
  await applySchema(env.DB);
  for (const t of TABLES) await env.DB.prepare(`DELETE FROM ${t}`).run();
  anyEnv.AUTH_MODE = "public";
  anyEnv.TURNSTILE_SECRET_KEY = "s";
  anyEnv.TURNSTILE_SITE_KEY = "k";
  anyEnv.PLANE_SIGNUP_CREDENTIAL = CRED;
  anyEnv.PCP_KEY_ENCRYPTION_KEY = TEST_KEY;
  delete anyEnv.CONTROL_PLANE_URL;
  plane.signup = { status: 201, body: { account: { id: "acc_x" }, key: PCP, trial: { granted: false } } };
  plane.close = { status: 200, body: { closed: true, already_closed: false } };
  plane.signupCalls = []; plane.closeCalls = []; plane.chatCalls = 0; plane.userRowAtClose = [];
  installFetch();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ["AUTH_MODE", "TURNSTILE_SECRET_KEY", "TURNSTILE_SITE_KEY", "PLANE_SIGNUP_CREDENTIAL", "CONTROL_PLANE_URL"] as const) delete anyEnv[k];
  anyEnv.PCP_KEY_ENCRYPTION_KEY = TEST_KEY;
});

function req(path: string, o: { method?: string; body?: unknown; cookie?: string; ip?: string } = {}): Promise<Response> {
  const headers = new Headers({ "cf-connecting-ip": o.ip ?? "203.0.113.9" });
  if (o.body !== undefined) headers.set("content-type", "application/json");
  if (o.cookie) headers.set("cookie", o.cookie);
  return SELF.fetch(`https://prism.test${path}`, { method: o.method ?? "GET", headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
}
async function signup(name: string, token: string | undefined = "ok-signup"): Promise<{ res: Response; cookie: string; id: string }> {
  const res = await req("/api/auth/signup", { method: "POST", body: { username: name, password: "password123", ...(token ? { turnstile_token: token } : {}) } });
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const row = await env.DB.prepare(`SELECT id FROM users WHERE username_lc = ?`).bind(name).first<{ id: string }>();
  return { res, cookie, id: row?.id ?? "" };
}
async function storedPrefs(id: string): Promise<string | null> {
  return (await env.DB.prepare(`SELECT prefs_json FROM user_prefs WHERE user_email = ?`).bind(id).first<{ prefs_json: string }>())?.prefs_json ?? null;
}
const pending = async () => (await env.DB.prepare(`SELECT user_id, created_at FROM plane_close_pending ORDER BY user_id`).all<{ user_id: string; created_at: string }>()).results;
const fakeId = (n: number) => `usr_${n.toString(16).padStart(24, "0")}`;

describe("provisioning at signup: the gate", () => {
  it("all legs hold: one plane call, sealed key stored, never returned", async () => {
    const { res, cookie, id } = await signup("amy");
    expect(res.status).toBe(201);
    expect(plane.signupCalls).toHaveLength(1);
    const c = plane.signupCalls[0];
    expect(c.url).toBe(`${PLANE}/v1/signup`);
    expect(c.auth).toBe(`Bearer ${CRED}`);
    expect(c.body).toEqual({ provider: "playground", subject: id, platform: "web" });
    expect(c.signal).toBe(true); // bounded timeout
    expect(c.redirect).toBe("manual"); // the bearer never follows a redirect (workerd has no "error")
    const stored = (await storedPrefs(id))!;
    expect(stored).not.toContain(PCP);
    expect(JSON.parse(stored).provisioned_control_plane_key_enc).toMatch(/^pcpk1\./);
    const prefs = await loadUserPrefs(env, id);
    expect(prefs?.provisioned_control_plane_key).toBe(PCP);
    expect(resolveControlPlane(prefs, env)?.clientKey).toBe(PCP);
    const get = await (await req("/api/prefs", { cookie })).text();
    expect(get).not.toContain(PCP);
    expect(JSON.parse(get).control_plane_provisioned).toBe(true);
  });

  it("credential set, Turnstile off: no plane call, signup works, /health/deep says why", async () => {
    delete anyEnv.TURNSTILE_SECRET_KEY; delete anyEnv.TURNSTILE_SITE_KEY;
    const { res, id } = await signup("ben", undefined);
    expect(res.status).toBe(201);
    expect(plane.signupCalls).toHaveLength(0);
    expect(await storedPrefs(id)).toBeNull();
    const health = (await (await handleHealthDeep(env as never)).json()) as { checks: Record<string, { ok: boolean; error?: string }> };
    expect(health.checks.plane_signup.ok).toBe(false);
    expect(health.checks.plane_signup.error).toMatch(/Turnstile/);
  });

  it("credential unset: no plane call, health green", async () => {
    delete anyEnv.PLANE_SIGNUP_CREDENTIAL;
    const { res } = await signup("cat");
    expect(res.status).toBe(201);
    expect(plane.signupCalls).toHaveLength(0);
    const health = (await (await handleHealthDeep(env as never)).json()) as { checks: Record<string, { ok: boolean }> };
    expect(health.checks.plane_signup.ok).toBe(true);
  });

  it("credential not shaped pcs_: no plane call", async () => {
    anyEnv.PLANE_SIGNUP_CREDENTIAL = "pcp_wrong";
    await signup("dan");
    expect(plane.signupCalls).toHaveLength(0);
  });

  it("encryption key missing: signup works, no plane call", async () => {
    delete anyEnv.PCP_KEY_ENCRYPTION_KEY;
    const { res } = await signup("eve");
    expect(res.status).toBe(201);
    expect(plane.signupCalls).toHaveLength(0);
  });

  it("plane URL comes from config and is allowlisted: a foreign host gets no call", async () => {
    anyEnv.CONTROL_PLANE_URL = "https://evil.example.com";
    await signup("fay");
    expect(plane.signupCalls).toHaveLength(0);
  });

  it("row with NULL bot_checked_at: the gate refuses, no call", async () => {
    const id = fakeId(0xabc);
    await env.DB.prepare(`INSERT INTO users (id, username, username_lc, password_hash) VALUES (?, 'old', 'old', 'x')`).bind(id).run();
    const r = await provisionPlaneAccount(env as never, id);
    expect(r).toEqual({ status: "skipped", reason: "not_bot_checked" });
    expect(plane.signupCalls).toHaveLength(0);
  });
});

describe("any answer but 201 means no plane account", () => {
  const cases: [string, Reply][] = [
    ["503 closed door", { status: 503, body: { error: { code: "signup_closed" } } }],
    ["429", { status: 429, body: {} }],
    ["200 instead of 201", { status: 200, body: { key: PCP } }],
    ["network error", { throws: true }],
    ["unparseable body", { status: 201, raw: "<html>" }],
    ["201 with no key", { status: 201, body: { account: {} } }],
    ["201 with a malformed key", { status: 201, body: { key: "pcp_short" } }],
  ];
  for (const [name, r] of cases) {
    it(`${name}: signup 201, nothing stored, BYOK still saves`, async () => {
      plane.signup = r;
      const { res, cookie, id } = await signup("u" + Math.abs(name.length * 7919 % 9999));
      expect(res.status).toBe(201);
      expect(plane.signupCalls).toHaveLength(1);
      expect(await storedPrefs(id)).toBeNull();
      const p = await req("/api/prefs", { method: "PATCH", cookie, body: { gateway_id: "gw" } });
      expect(p.status).toBe(200);
    });
  }
});

describe("POST /api/account/provision (existing account, fresh Turnstile)", () => {
  async function oldAccount(): Promise<{ cookie: string; id: string }> {
    delete anyEnv.PLANE_SIGNUP_CREDENTIAL; // made while the door was closed
    const a = await signup("gus");
    anyEnv.PLANE_SIGNUP_CREDENTIAL = CRED;
    await env.DB.prepare(`UPDATE users SET bot_checked_at = NULL WHERE id = ?`).bind(a.id).run();
    return a;
  }
  it("bad token: 403, no plane call, bot_checked_at stays NULL", async () => {
    const { cookie, id } = await oldAccount();
    const r = await req("/api/account/provision", { method: "POST", cookie, body: { turnstile_token: "nope" } });
    expect(r.status).toBe(403);
    expect(plane.signupCalls).toHaveLength(0);
    expect((await env.DB.prepare(`SELECT bot_checked_at AS b FROM users WHERE id = ?`).bind(id).first<{ b: string | null }>())?.b).toBeNull();
  });
  it("a signup-action token does not pass for provision", async () => {
    const { cookie } = await oldAccount();
    const r = await req("/api/account/provision", { method: "POST", cookie, body: { turnstile_token: "ok-signup" } });
    expect(r.status).toBe(403);
    expect(plane.signupCalls).toHaveLength(0);
  });
  it("fresh pass: recorded, then provisioned", async () => {
    const { cookie, id } = await oldAccount();
    const r = await req("/api/account/provision", { method: "POST", cookie, body: { turnstile_token: "ok-provision" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ provisioned: true });
    expect(plane.signupCalls).toHaveLength(1);
    expect((await env.DB.prepare(`SELECT bot_checked_at AS b FROM users WHERE id = ?`).bind(id).first<{ b: string | null }>())?.b).not.toBeNull();
    expect((await loadUserPrefs(env, id))?.provisioned_control_plane_key).toBe(PCP);
    // A second call the same day makes no second plane call.
    await req("/api/account/provision", { method: "POST", cookie, body: { turnstile_token: "ok-provision" } });
    expect(plane.signupCalls).toHaveLength(1);
  });
  it("feature off: answers unavailable without touching Turnstile or the plane", async () => {
    const { cookie } = await oldAccount();
    delete anyEnv.PLANE_SIGNUP_CREDENTIAL;
    const r = await req("/api/account/provision", { method: "POST", cookie, body: { turnstile_token: "ok-provision" } });
    expect(await r.json()).toEqual({ provisioned: false, reason: "unavailable" });
    expect(plane.signupCalls).toHaveLength(0);
  });
  it("needs a session", async () => {
    expect((await req("/api/account/provision", { method: "POST", body: { turnstile_token: "ok-provision" } })).status).toBe(401);
  });
});

describe("account deletion closes the plane account first", () => {
  async function del(cookie: string): Promise<Response> {
    return req("/api/account", { method: "DELETE", cookie, body: { password: "password123" } });
  }
  async function userGone(id: string): Promise<boolean> {
    return !(await env.DB.prepare(`SELECT id FROM users WHERE id = ?`).bind(id).first());
  }
  it("close 200: called with the subject BEFORE the cascade, nothing pending", async () => {
    const { cookie, id } = await signup("hal");
    expect((await del(cookie)).status).toBe(200);
    expect(plane.closeCalls).toHaveLength(1);
    expect(plane.closeCalls[0].body).toEqual({ subject: id });
    expect(plane.closeCalls[0].auth).toBe(`Bearer ${CRED}`);
    expect(plane.userRowAtClose).toEqual([true]);
    expect(await userGone(id)).toBe(true);
    expect(await pending()).toHaveLength(0);
  });
  it("close 404 is done; a second close answering 200 already_closed is done", async () => {
    plane.close = { status: 404, body: { error: { code: "not_found" } } };
    const a = await signup("ida");
    expect((await del(a.cookie)).status).toBe(200);
    expect(await pending()).toHaveLength(0);
    plane.close = { status: 200, body: { closed: true, already_closed: true } };
    const b = await signup("jon", "ok-signup");
    expect((await del(b.cookie)).status).toBe(200);
    expect(plane.closeCalls).toHaveLength(2);
    expect(await pending()).toHaveLength(0);
  });
  for (const [name, r] of [["plane down", { throws: true }], ["500", { status: 500 }], ["429", { status: 429 }], ["403", { status: 403 }]] as [string, Reply][]) {
    it(`${name}: deletion completes, pending row holds the id and a date only`, async () => {
      const { cookie, id } = await signup("kim");
      plane.close = r;
      expect((await del(cookie)).status).toBe(200);
      expect(await userGone(id)).toBe(true);
      const rows = await pending();
      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0]).sort()).toEqual(["created_at", "user_id"]);
      expect(rows[0].user_id).toBe(id);
      const cols = (await env.DB.prepare(`PRAGMA table_info(plane_close_pending)`).all<{ name: string }>()).results.map((c) => c.name);
      expect(cols.sort()).toEqual(["created_at", "user_id"]);
    });
  }
  it("credential unset and never provisioned: no plane call, no pending row", async () => {
    delete anyEnv.PLANE_SIGNUP_CREDENTIAL;
    const { cookie } = await signup("lee");
    expect((await del(cookie)).status).toBe(200);
    expect(plane.closeCalls).toHaveLength(0);
    expect(await pending()).toHaveLength(0);
  });
  it("credential removed after a provision: the close waits as a pending row", async () => {
    const { cookie, id } = await signup("max");
    delete anyEnv.PLANE_SIGNUP_CREDENTIAL;
    expect((await del(cookie)).status).toBe(200);
    expect(plane.closeCalls).toHaveLength(0);
    expect((await pending()).map((r) => r.user_id)).toEqual([id]);
  });
});

describe("pending closes are retried on a write path, a few at a time", () => {
  async function seed(n: number): Promise<void> {
    for (let i = 1; i <= n; i++) await env.DB.prepare(`INSERT INTO plane_close_pending (user_id) VALUES (?)`).bind(fakeId(i)).run();
  }
  it("login drains PENDING_CLOSE_DRAIN rows when the plane answers 200/404", async () => {
    const { id: _id } = await signup("ned");
    await seed(5);
    plane.closeCalls = [];
    const r = await req("/api/auth/login", { method: "POST", body: { username: "ned", password: "password123" } });
    expect(r.status).toBe(200);
    expect(plane.closeCalls).toHaveLength(PENDING_CLOSE_DRAIN);
    expect(await pending()).toHaveLength(5 - PENDING_CLOSE_DRAIN);
    plane.close = { status: 404 };
    await req("/api/auth/login", { method: "POST", body: { username: "ned", password: "password123" } });
    expect(await pending()).toHaveLength(0);
  });
  it("plane still down: rows stay, signup and login still succeed", async () => {
    await seed(2);
    plane.close = { throws: true };
    const { res } = await signup("oli");
    expect(res.status).toBe(201);
    expect(await pending()).toHaveLength(2);
  });
  it("credential unset: no retry calls", async () => {
    await seed(2);
    delete anyEnv.PLANE_SIGNUP_CREDENTIAL;
    await signup("pat");
    expect(plane.closeCalls).toHaveLength(0);
    expect(await pending()).toHaveLength(2);
  });
});

describe("F4: an unreadable user key never falls through to the provisioned key", () => {
  const U1 = fakeId(1), U2 = fakeId(2);
  it("resolver returns null and chat answers 412 control_plane_key_unreadable", async () => {
    await saveUserPrefs(env, U1, { control_plane_key: PCP });
    await saveProvisionedKey(env, U2, PCP2);
    const own = JSON.parse((await storedPrefs(U2))!);
    const foreign = JSON.parse((await storedPrefs(U1))!);
    // U2's own user-key slot holds an envelope sealed for U1: it cannot open.
    await env.DB.prepare(`UPDATE user_prefs SET prefs_json = ? WHERE user_email = ?`)
      .bind(JSON.stringify({ ...own, control_plane_key_enc: foreign.control_plane_key_enc }), U2).run();
    const prefs = await loadUserPrefs(env, U2);
    expect(prefs?.provisioned_control_plane_key).toBe(PCP2);
    expect(prefs?.control_plane_user_key_unreadable).toBe(true);
    expect(resolveControlPlane(prefs, env)).toBeNull();

    await env.DB.prepare(`INSERT INTO users (id, username, username_lc, password_hash, bot_checked_at) VALUES (?, 'q', 'q', 'x', NULL)`).bind(U2).run();
    const { createSession, buildSessionCookie } = await import("../src/session");
    const cookie = buildSessionCookie(await createSession(env.DB, U2)).split(";")[0];
    const model = MODELS.find((m) => m.type === "chat" && !m.provider)!.id;
    const r = await req("/api/chat", { method: "POST", cookie, body: { model, user_input: "hi" } });
    expect(r.status).toBe(412);
    expect(((await r.json()) as { code: string }).code).toBe("control_plane_key_unreadable");
    expect(plane.chatCalls).toBe(0);

    // Positive control: clear the unreadable key and chat now reaches the plane on the provisioned key.
    await req("/api/prefs", { method: "PATCH", cookie, body: { clear_control_plane_key: true } });
    await req("/api/chat", { method: "POST", cookie, body: { model, user_input: "hi" } });
    expect(plane.chatCalls).toBe(1);
  });
});

describe("F5: the provisioned key and stamp survive a concurrent save", () => {
  const U = fakeId(9);
  function racyEnv(onFirstRead: () => Promise<void>): { e: typeof env; reads: () => number } {
    let reads = 0, fired = false;
    const db = new Proxy(env.DB, {
      get(t, p) {
        if (p !== "prepare") { const v = (t as never)[p]; return typeof v === "function" ? v.bind(t) : v; }
        return (sql: string) => {
          const st = t.prepare(sql);
          if (!/SELECT prefs_json FROM user_prefs/.test(sql)) return st;
          return new Proxy(st, {
            get(s, q) {
              if (q !== "bind") { const v = (s as never)[q]; return typeof v === "function" ? v.bind(s) : v; }
              return (...a: unknown[]) => {
                const b = s.bind(...a);
                return new Proxy(b, {
                  get(bb, r) {
                    if (r === "first") return async (...x: unknown[]) => {
                      const v = await (bb as never as { first: (...y: unknown[]) => Promise<unknown> }).first(...x);
                      reads++;
                      if (!fired) { fired = true; await onFirstRead(); }
                      return v;
                    };
                    const v = (bb as never)[r]; return typeof v === "function" ? v.bind(bb) : v;
                  },
                });
              };
            },
          });
        };
      },
    });
    return { e: { ...env, DB: db } as typeof env, reads: () => reads };
  }
  it("a PATCH that read before the mint and writes after it drops nothing", async () => {
    await saveUserPrefs(env, U, { gateway_id: "old" });
    const { e, reads } = racyEnv(async () => { await saveProvisionedKey(env, U, PCP); });
    const out = await saveUserPrefs(e, U, { gateway_id: "gw" });
    expect(out.gateway_id).toBe("gw");
    expect(reads()).toBeGreaterThanOrEqual(2); // the first write matched no row; it re-read
    const p = await loadUserPrefs(env, U);
    expect(p?.provisioned_control_plane_key).toBe(PCP);
    expect(p?.gateway_id).toBe("gw");
    expect(canRemintProvisionedKey(p)).toBe(false);
  });
  it("a mint that began before a newer mint landed does not overwrite it", async () => {
    const early = new Date(Date.now() - 1000);
    expect(await saveProvisionedKey(env, U, PCP)).toBe(true);
    expect(await saveProvisionedKey(env, U, PCP2, new Date(), early)).toBe(false);
    expect((await loadUserPrefs(env, U))?.provisioned_control_plane_key).toBe(PCP);
  });
  it("the guard refusing stores nothing", async () => {
    const r = await saveUserPrefsCas(env, U, { gateway_id: "zz" }, () => false);
    expect(r.saved).toBe(false);
    expect(await storedPrefs(U)).toBeNull();
  });
});

describe("F6", () => {
  it("plain_rows counts a plain provisioned field", async () => {
    await env.DB.prepare(`INSERT INTO user_prefs (user_email, prefs_json) VALUES (?, ?)`).bind(fakeId(5), JSON.stringify({ provisioned_control_plane_key: PCP })).run();
    const h = (await (await handleHealthDeep(env as never)).json()) as { checks: Record<string, { plain_rows?: number }> };
    expect(h.checks.pcp_key_encryption.plain_rows).toBe(1);
  });
  it("PATCH of one key field reports the other field as unreadable", async () => {
    const { cookie, id } = await signup("rae");
    const sealedForOther = JSON.parse((await storedPrefs(id))!).provisioned_control_plane_key_enc as string;
    await saveUserPrefs(env, fakeId(6), { control_plane_key: PCP });
    // The provisioned slot of this user holds an envelope sealed for another user and field.
    const other = JSON.parse((await storedPrefs(fakeId(6)))!).control_plane_key_enc as string;
    expect(sealedForOther).toBeTruthy();
    await env.DB.prepare(`UPDATE user_prefs SET prefs_json = ? WHERE user_email = ?`).bind(JSON.stringify({ provisioned_control_plane_key_enc: other }), id).run();
    const r = await req("/api/prefs", { method: "PATCH", cookie, body: { control_plane_key: PCP2 } });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { control_plane_key_unreadable: boolean; control_plane_key_set: boolean };
    expect(body.control_plane_key_unreadable).toBe(true);
    expect(body.control_plane_key_set).toBe(true);
  });
});

describe("D11: a plane key buys chat only", () => {
  const ALICE = "alice@example.com";
  const NON_CHAT = MODELS.filter((m) => m.type !== "chat" && m.type !== "voice");
  it("harness control: every non-chat type is in the population", () => {
    const types = new Set(MODELS.filter((m) => m.type !== "chat").map((m) => m.type));
    for (const t of ["image", "tts", "stt", "video", "music", "voice"]) expect(types.has(t as never)).toBe(true);
  });
  for (const m of NON_CHAT) {
    it(`${m.type} ${m.id}: 412 with a plane key and no gateway`, async () => {
      anyEnv.AUTH_MODE = "access";
      await saveProvisionedKey(env, ALICE, PCP);
      const r = await SELF.fetch("https://prism.test/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-access-authenticated-user-email": ALICE },
        body: JSON.stringify({ model: m.id, user_input: "a cat", attachments: [{ type: "audio", mime: "audio/wav", data: "AAAA" }] }),
      });
      expect(r.status).toBe(412);
      expect(plane.chatCalls).toBe(0);
    });
  }
  it("voice (WebSocket upgrade): 412 with a plane key and no gateway", async () => {
    anyEnv.AUTH_MODE = "access";
    await saveProvisionedKey(env, ALICE, PCP);
    const r = await SELF.fetch("https://prism.test/api/stt/stream", { headers: { Upgrade: "websocket", "cf-access-authenticated-user-email": ALICE } });
    expect(r.status).toBe(412);
  });
  it("positive control: a chat model with the same key is not refused (it reaches the plane)", async () => {
    anyEnv.AUTH_MODE = "access";
    await saveProvisionedKey(env, ALICE, PCP);
    const model = MODELS.find((m) => m.type === "chat" && !m.provider)!.id;
    await SELF.fetch("https://prism.test/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-access-authenticated-user-email": ALICE },
      body: JSON.stringify({ model, user_input: "hi" }),
    });
    expect(plane.chatCalls).toBe(1);
  });
});

// prism#263 ernst R1/R3: through the REAL workerd fetch (no replaced globalThis.fetch). The plane
// is the outboundService in vitest.workers.config.ts, below the runtime, so workerd itself
// validates the request init (it refuses redirect: "error"). Subjects ending in ff get a 302.
describe("real workerd fetch (R1)", () => {
  const counts = async () => (await (await realFetch("https://probe.test/")).json()) as { signup: number; close: number; redirectTarget: number };
  async function seedUser(n: number): Promise<string> {
    const id = fakeId(n);
    await env.DB.prepare(`INSERT INTO users (id, username, username_lc, password_hash, bot_checked_at) VALUES (?, ?, ?, 'x', datetime('now'))`)
      .bind(id, `u${n}`, `u${n}`).run();
    return id;
  }
  beforeEach(async () => {
    globalThis.fetch = realFetch;
    await realFetch("https://probe-reset.test/");
  });

  it("signup: the call is accepted by workerd, 201 stores the key", async () => {
    const id = await seedUser(0x1234);
    expect(await provisionPlaneAccount(env as never, id)).toEqual({ status: "provisioned" });
    expect((await counts()).signup).toBe(1);
    expect((await loadUserPrefs(env, id))?.provisioned_control_plane_key).toBe(PCP);
  });

  it("signup: a 302 gives no account and no second request", async () => {
    const id = await seedUser(0xff);
    expect(await provisionPlaneAccount(env as never, id)).toEqual({ status: "none", reason: "http_302" });
    const c = await counts();
    expect(c.signup).toBe(1);
    expect(c.redirectTarget).toBe(0);
    expect(await storedPrefs(id)).toBeNull();
  });

  it("close: the call is accepted by workerd, 200 is done", async () => {
    expect(await closePlaneAccount(env as never, fakeId(0x1234))).toBe("done");
    expect((await counts()).close).toBe(1);
  });

  it("close: a 302 is failed and no second request is made", async () => {
    expect(await closePlaneAccount(env as never, fakeId(0xff))).toBe("failed");
    const c = await counts();
    expect(c.close).toBe(1);
    expect(c.redirectTarget).toBe(0);
  });
});

describe("/health/deep plane_signup when the gate refuses every call (R3)", () => {
  type H = { checks: Record<string, { ok: boolean; configured?: boolean; error?: string }> };
  const health = async () => (await (await handleHealthDeep(env as never)).json()) as H;

  it("control: all legs good reads ok and configured", async () => {
    const h = await health();
    expect(h.checks.plane_signup).toMatchObject({ ok: true, configured: true });
  });

  it("PCP_KEY_ENCRYPTION_KEY unset: not ok, reason encryption_unhealthy", async () => {
    delete anyEnv.PCP_KEY_ENCRYPTION_KEY;
    const h = await health();
    expect(h.checks.plane_signup.ok).toBe(false);
    expect(h.checks.plane_signup.configured).toBe(false);
    expect(h.checks.plane_signup.error).toMatch(/encryption_unhealthy/);
  });

  it("CONTROL_PLANE_URL not allowlisted: not ok, reason no_plane_url", async () => {
    anyEnv.CONTROL_PLANE_URL = "https://evil.example.com";
    const h = await health();
    expect(h.checks.plane_signup.ok).toBe(false);
    expect(h.checks.plane_signup.configured).toBe(false);
    expect(h.checks.plane_signup.error).toMatch(/no_plane_url/);
  });

  it("credential unset stays ok and unconfigured (feature off by design)", async () => {
    delete anyEnv.PLANE_SIGNUP_CREDENTIAL;
    delete anyEnv.PCP_KEY_ENCRYPTION_KEY;
    expect((await health()).checks.plane_signup).toMatchObject({ ok: true, configured: false });
  });
});
