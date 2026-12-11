// prism#280: Turnstile on POST /api/auth/signup, against the real fetch handler
// and local D1. siteverify is stubbed (no network). Each refusal asserts that no
// users row exists, which is the control: the row, not the status code.

import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import schemaSql from "../schema.sql?raw";

async function applySchema(db: D1Database): Promise<void> {
  const statements = schemaSql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const stmt of statements) {
    try {
      await db.prepare(stmt).run();
    } catch (e) {
      const msg = String((e as { message?: string })?.message ?? e);
      if (/duplicate column name|already exists/i.test(msg)) continue;
      throw e;
    }
  }
}

const anyEnv = env as unknown as {
  AUTH_MODE?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_SITE_KEY?: string;
};
const realFetch = globalThis.fetch;
let verifyCalls = 0;
let verifyBody: { secret?: string; response?: string } | null = null;

type Reply = { status?: number; body?: unknown; throws?: boolean };
function stubSiteverify(reply: Reply): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://challenges.cloudflare.com/turnstile/v0/siteverify")) {
      verifyCalls++;
      verifyBody = JSON.parse(String(init?.body ?? "{}"));
      if (reply.throws) throw new Error("network down");
      return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
}

const GOOD = { success: true, hostname: "prism.test", action: "signup" };

beforeEach(async () => {
  await applySchema(env.DB);
  for (const t of ["users", "sessions", "auth_attempts"]) await env.DB.prepare(`DELETE FROM ${t}`).run();
  anyEnv.AUTH_MODE = "public";
  anyEnv.TURNSTILE_SECRET_KEY = "test-secret";
  anyEnv.TURNSTILE_SITE_KEY = "test-site";
  verifyCalls = 0;
  verifyBody = null;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete anyEnv.AUTH_MODE;
  delete anyEnv.TURNSTILE_SECRET_KEY;
  delete anyEnv.TURNSTILE_SITE_KEY;
});

function signup(body: Record<string, unknown>, ip = "203.0.113.7"): Promise<Response> {
  return SELF.fetch("https://prism.test/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify({ username: "alice", password: "password123", ...body }),
  });
}

async function userRow(): Promise<{ username: string; bot_checked_at: string | null } | null> {
  return env.DB.prepare(`SELECT username, bot_checked_at FROM users`).first();
}

describe("signup with Turnstile configured", () => {
  it("writes the row with bot_checked_at set when siteverify passes", async () => {
    stubSiteverify({ body: GOOD });
    const res = await signup({ turnstile_token: "tok-1" });
    expect(res.status).toBe(201);
    const row = await userRow();
    expect(row?.username).toBe("alice");
    expect(row?.bot_checked_at).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    expect(verifyCalls).toBe(1);
    expect(verifyBody).toEqual({ secret: "test-secret", response: "tok-1" });
  });

  it("no token: no row, and siteverify is never called", async () => {
    stubSiteverify({ body: GOOD });
    const res = await signup({});
    expect(res.status).toBe(403);
    expect(await userRow()).toBeNull();
    expect(verifyCalls).toBe(0);
  });

  it("siteverify network error: no row (503)", async () => {
    stubSiteverify({ throws: true });
    const res = await signup({ turnstile_token: "t" });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe("bot_check_unavailable");
    expect(await userRow()).toBeNull();
  });

  it("siteverify success:false: no row (403)", async () => {
    stubSiteverify({ body: { success: false, "error-codes": ["invalid-input-response"] } });
    const res = await signup({ turnstile_token: "t" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("bot_check_failed");
    expect(await userRow()).toBeNull();
  });

  it("wrong hostname: no row", async () => {
    stubSiteverify({ body: { ...GOOD, hostname: "elsewhere.example" } });
    expect((await signup({ turnstile_token: "t" })).status).toBe(403);
    expect(await userRow()).toBeNull();
  });

  it("wrong action: no row", async () => {
    stubSiteverify({ body: { ...GOOD, action: "login" } });
    expect((await signup({ turnstile_token: "t" })).status).toBe(403);
    expect(await userRow()).toBeNull();
  });

  it("rate limit runs BEFORE siteverify: an exhausted bucket gets 429 and no siteverify call", async () => {
    stubSiteverify({ body: GOOD });
    await env.DB.prepare(
      `INSERT INTO auth_attempts (bucket_key, count, window_start) VALUES ('signup:203.0.113.7', 10, datetime('now'))`,
    ).run();
    const res = await signup({ turnstile_token: "t" });
    expect(res.status).toBe(429);
    expect(verifyCalls).toBe(0);
    expect(await userRow()).toBeNull();
  });

  it("the username lookup runs AFTER siteverify: a taken name with a bad token is a bot failure, not a 409", async () => {
    stubSiteverify({ body: GOOD });
    expect((await signup({ turnstile_token: "t" })).status).toBe(201);
    stubSiteverify({ body: { success: false } });
    const res = await signup({ turnstile_token: "t" }, "203.0.113.8");
    expect(res.status).toBe(403);
  });

  it("an IPv6 client is limited per /64, not per address", async () => {
    stubSiteverify({ body: GOOD });
    await env.DB.prepare(
      `INSERT INTO auth_attempts (bucket_key, count, window_start) VALUES ('signup:2001:db8:1:2/64', 10, datetime('now'))`,
    ).run();
    // A different host address in the same /64 is already out of budget.
    const sameNet = await signup({ username: "bob", turnstile_token: "t" }, "2001:db8:1:2:dead:beef:0:1");
    expect(sameNet.status).toBe(429);
    // A neighbouring /64 is not.
    const other = await signup({ username: "carol", turnstile_token: "t" }, "2001:db8:1:3::1");
    expect(other.status).toBe(201);
  });
});

describe("signup with Turnstile unset or half-set", () => {
  it("unset: signup works, bot_checked_at is NULL, siteverify never called", async () => {
    delete anyEnv.TURNSTILE_SECRET_KEY;
    delete anyEnv.TURNSTILE_SITE_KEY;
    stubSiteverify({ body: GOOD });
    const res = await signup({});
    expect(res.status).toBe(201);
    expect((await userRow())?.bot_checked_at).toBeNull();
    expect(verifyCalls).toBe(0);
  });

  it("secret set, site key missing: refused (not read as off), no row", async () => {
    delete anyEnv.TURNSTILE_SITE_KEY;
    stubSiteverify({ body: GOOD });
    const res = await signup({ turnstile_token: "t" });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe("bot_check_misconfigured");
    expect(await userRow()).toBeNull();
  });

  it("site key set, secret missing: refused, no row", async () => {
    delete anyEnv.TURNSTILE_SECRET_KEY;
    expect((await signup({})).status).toBe(503);
    expect(await userRow()).toBeNull();
  });
});

describe("boot envelope, CSP and /health/deep", () => {
  it("exposes the site key only when fully configured", async () => {
    const on = (await (await SELF.fetch("https://prism.test/api/models")).json()) as { turnstile_site_key: string | null };
    expect(on.turnstile_site_key).toBe("test-site");
    delete anyEnv.TURNSTILE_SECRET_KEY;
    const half = (await (await SELF.fetch("https://prism.test/api/models")).json()) as { turnstile_site_key: string | null };
    expect(half.turnstile_site_key).toBeNull();
  });

  it("reports bot_check in /health/deep: configured, off, and misconfigured (red)", async () => {
    const deep = async () => {
      const r = await SELF.fetch("https://prism.test/health/deep");
      return { status: r.status, body: (await r.json()) as { checks: { bot_check: { ok: boolean; configured?: boolean } } } };
    };
    expect((await deep()).body.checks.bot_check).toMatchObject({ ok: true, configured: true });
    delete anyEnv.TURNSTILE_SECRET_KEY;
    delete anyEnv.TURNSTILE_SITE_KEY;
    expect((await deep()).body.checks.bot_check).toMatchObject({ ok: true, configured: false });
    anyEnv.TURNSTILE_SECRET_KEY = "x";
    const bad = await deep();
    expect(bad.body.checks.bot_check).toMatchObject({ ok: false, configured: false });
    expect(bad.status).toBe(503);
  });
});
