import { afterEach, describe, expect, it } from "vitest";
import { botCheckConfigured, botCheckMode, verifyTurnstile } from "../src/bot-check";
import type { Env } from "../src/env";

const mk = (o: Partial<Env>): Env => o as unknown as Env;
const ON = mk({ TURNSTILE_SECRET_KEY: "s", TURNSTILE_SITE_KEY: "k" });

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
function stub(reply: unknown, status = 200): { calls: number } {
  const st = { calls: 0 };
  globalThis.fetch = (async () => {
    st.calls++;
    return new Response(JSON.stringify(reply), { status });
  }) as typeof fetch;
  return st;
}

describe("botCheckMode / botCheckConfigured", () => {
  it("is off with neither, on with both", () => {
    expect(botCheckMode(mk({}))).toBe("off");
    expect(botCheckMode(ON)).toBe("on");
    expect(botCheckConfigured(mk({}))).toBe(false);
    expect(botCheckConfigured(ON)).toBe(true);
  });

  it("reads exactly one of the two as misconfigured, never off, and not configured", () => {
    for (const e of [mk({ TURNSTILE_SECRET_KEY: "s" }), mk({ TURNSTILE_SITE_KEY: "k" })]) {
      expect(botCheckMode(e)).toBe("misconfigured");
      expect(botCheckConfigured(e)).toBe(false);
    }
  });

  it("treats blank values as unset", () => {
    expect(botCheckMode(mk({ TURNSTILE_SECRET_KEY: "  ", TURNSTILE_SITE_KEY: "" }))).toBe("off");
  });
});

describe("verifyTurnstile secret handling", () => {
  it("sends the secret trimmed, so a trailing newline does not break every signup", async () => {
    let sent: { secret?: string } = {};
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ success: true, hostname: "play.example", action: "signup" }));
    }) as typeof fetch;
    const env = mk({ TURNSTILE_SECRET_KEY: "s3cret\n", TURNSTILE_SITE_KEY: "k" });
    expect(await verifyTurnstile(env, "tok", "play.example")).toEqual({ ok: true });
    expect(sent.secret).toBe("s3cret");
  });
});

describe("verifyTurnstile fails closed", () => {
  it("accepts success with the right hostname and action", async () => {
    stub({ success: true, hostname: "play.example", action: "signup" });
    expect(await verifyTurnstile(ON, "tok", "play.example")).toEqual({ ok: true });
  });

  it("refuses a missing, empty or oversize token without calling siteverify", async () => {
    const st = stub({ success: true, hostname: "play.example", action: "signup" });
    for (const t of [undefined, "", 5, "x".repeat(2049)]) {
      expect(await verifyTurnstile(ON, t, "play.example")).toEqual({ ok: false, reason: "missing_token" });
    }
    expect(st.calls).toBe(0);
  });

  it("refuses success:false", async () => {
    stub({ success: false, "error-codes": ["invalid-input-response"] });
    expect(await verifyTurnstile(ON, "tok", "play.example")).toEqual({ ok: false, reason: "rejected" });
  });

  it("refuses a wrong hostname and a wrong action", async () => {
    stub({ success: true, hostname: "evil.example", action: "signup" });
    expect(await verifyTurnstile(ON, "tok", "play.example")).toEqual({ ok: false, reason: "hostname" });
    stub({ success: true, hostname: "play.example", action: "login" });
    expect(await verifyTurnstile(ON, "tok", "play.example")).toEqual({ ok: false, reason: "action" });
    stub({ success: true, hostname: "play.example" });
    expect(await verifyTurnstile(ON, "tok", "play.example")).toEqual({ ok: false, reason: "action" });
  });

  it("refuses a network error, a non-2xx and an unparseable reply", async () => {
    globalThis.fetch = (async () => {
      throw new Error("boom");
    }) as typeof fetch;
    expect(await verifyTurnstile(ON, "tok", "play.example")).toEqual({ ok: false, reason: "unavailable" });
    stub({ success: true }, 500);
    expect(await verifyTurnstile(ON, "tok", "play.example")).toEqual({ ok: false, reason: "unavailable" });
    globalThis.fetch = (async () => new Response("<html>", { status: 200 })) as typeof fetch;
    expect(await verifyTurnstile(ON, "tok", "play.example")).toEqual({ ok: false, reason: "unavailable" });
  });
});
