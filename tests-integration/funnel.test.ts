// prism#259: funnel counters in D1, end to end through the real handler (workerd,
// local D1, upstream fetch stubbed). Covers the ernst S1-8 / S1-9 controls:
// count a signup only after the insert, first output once and only for a done
// row, a counter fault never fails a signup or a chat, account deletion leaves
// no row naming the account, and the DOCUMENTED operator queries (read from
// docs/funnel-metrics.md) return the 7-day median on a seeded local D1, with a
// valid zero-row baseline alongside.

import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import schemaSql from "../schema.sql?raw";
import docSql from "../docs/funnel-metrics.md?raw";
import { recordFirstOutput } from "../src/funnel";
import { persistChat } from "../src/routes/chat";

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

const anyEnv = env as unknown as { AUTH_MODE?: string };
const USER_ACCT = "0123456789abcdef0123456789abcdef";
const SONNET = "anthropic/claude-sonnet-4-6";
const realFetch = globalThis.fetch;

beforeEach(async () => {
  await applySchema(env.DB);
  for (const t of ["chats", "user_prefs", "users", "sessions", "auth_attempts", "conversation_compact", "funnel_daily"]) {
    await env.DB.prepare(`DELETE FROM ${t}`).run();
  }
  anyEnv.AUTH_MODE = "public";
  let n = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith("https://gateway.ai.cloudflare.com/") || url.startsWith("https://api.cloudflare.com/")) {
      n += 1;
      const message = {
        id: `msg_${n}`, type: "message", role: "assistant", model: "stub",
        content: [{ type: "text", text: "hello" }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 5 },
      };
      const payload = url.startsWith("https://api.cloudflare.com/") ? { success: true, errors: [], result: message } : message;
      return new Response(JSON.stringify(payload), { headers: { "content-type": "application/json" } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete anyEnv.AUTH_MODE;
});

function req(path: string, opts: { method?: string; body?: unknown; cookie?: string; ip?: string } = {}): Promise<Response> {
  const headers = new Headers();
  if (opts.body !== undefined) headers.set("content-type", "application/json");
  if (opts.cookie) headers.set("cookie", opts.cookie);
  headers.set("cf-connecting-ip", opts.ip ?? "203.0.113.20");
  return SELF.fetch(`https://prism.test${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}

async function signup(username: string): Promise<{ cookie: string; id: string }> {
  const res = await req("/api/auth/signup", { method: "POST", body: { username, password: "password123" }, ip: `198.51.100.${Math.floor(Math.random() * 200) + 1}` });
  expect(res.status).toBe(201);
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  const u = await env.DB.prepare(`SELECT id FROM users WHERE username_lc = ?`).bind(username).first<{ id: string }>();
  return { cookie, id: u!.id };
}

async function configure(cookie: string): Promise<void> {
  const r = await req("/api/prefs", { method: "PATCH", cookie, body: { account_id: USER_ACCT, gateway_id: "gw", cf_aig_token: "tok" } });
  expect(r.status).toBe(200);
}

async function chat(cookie: string): Promise<Response> {
  return req("/api/chat", { method: "POST", cookie, body: { model: SONNET, user_input: "hi" } });
}

interface Daily {
  signups: number; first_outputs: number;
  ttfo_lt_1m: number; ttfo_1_5m: number; ttfo_5_30m: number; ttfo_30m_24h: number; ttfo_ge_24h: number;
}
async function daily(): Promise<Daily> {
  const r = await env.DB.prepare(
    `SELECT COALESCE(SUM(signups),0) signups, COALESCE(SUM(first_outputs),0) first_outputs,
            COALESCE(SUM(ttfo_lt_1m),0) ttfo_lt_1m, COALESCE(SUM(ttfo_1_5m),0) ttfo_1_5m,
            COALESCE(SUM(ttfo_5_30m),0) ttfo_5_30m, COALESCE(SUM(ttfo_30m_24h),0) ttfo_30m_24h,
            COALESCE(SUM(ttfo_ge_24h),0) ttfo_ge_24h FROM funnel_daily`,
  ).first<Daily>();
  return r!;
}

describe("signup counting (S1-9)", () => {
  it("counts a signup after the insert succeeds, once per account", async () => {
    expect((await daily()).signups).toBe(0);
    await signup("amy");
    await signup("ben");
    expect((await daily()).signups).toBe(2);
  });

  it("a refused signup (taken username, bad input) is not counted", async () => {
    await signup("cat");
    const dup = await req("/api/auth/signup", { method: "POST", body: { username: "cat", password: "password123" }, ip: "198.51.100.150" });
    expect(dup.status).toBe(409);
    const bad = await req("/api/auth/signup", { method: "POST", body: { username: "x", password: "1" }, ip: "198.51.100.151" });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect((await daily()).signups).toBe(1);
  });
});

describe("first output (S1-9)", () => {
  it("sets first_output_at once, counts once, and buckets the time from signup", async () => {
    const { cookie, id } = await signup("dee");
    await configure(cookie);
    // Age the account so the signup-to-first-output time is about 3 minutes.
    await env.DB.prepare(`UPDATE users SET created_at = datetime('now', '-3 minutes') WHERE id = ?`).bind(id).run();

    expect((await chat(cookie)).status).toBe(200);
    const u1 = await env.DB.prepare(`SELECT first_output_at FROM users WHERE id = ?`).bind(id).first<{ first_output_at: string | null }>();
    expect(u1!.first_output_at).not.toBeNull();
    let d = await daily();
    expect(d.first_outputs).toBe(1);
    expect(d.ttfo_1_5m).toBe(1);

    // A second and third output change nothing.
    expect((await chat(cookie)).status).toBe(200);
    expect((await chat(cookie)).status).toBe(200);
    const u2 = await env.DB.prepare(`SELECT first_output_at FROM users WHERE id = ?`).bind(id).first<{ first_output_at: string | null }>();
    expect(u2!.first_output_at).toBe(u1!.first_output_at);
    d = await daily();
    expect(d.first_outputs).toBe(1);
    expect(d.ttfo_1_5m + d.ttfo_lt_1m + d.ttfo_5_30m + d.ttfo_30m_24h + d.ttfo_ge_24h).toBe(1);
  });

  it("a concurrent burst of outputs still counts the account once", async () => {
    const { id } = await signup("eve");
    await Promise.all(Array.from({ length: 8 }, () => recordFirstOutput(env as never, id)));
    expect((await daily()).first_outputs).toBe(1);
  });

  it("a failed turn is not a first output", async () => {
    const { cookie, id } = await signup("fox");
    await configure(cookie);
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith("https://gateway.ai.cloudflare.com/") || url.startsWith("https://api.cloudflare.com/")) {
        return new Response(JSON.stringify({ error: "boom" }), { status: 500 });
      }
      return realFetch(input, init);
    }) as typeof fetch;
    const res = await chat(cookie);
    expect(res.status).toBeGreaterThanOrEqual(400);
    const u = await env.DB.prepare(`SELECT first_output_at FROM users WHERE id = ?`).bind(id).first<{ first_output_at: string | null }>();
    expect(u!.first_output_at).toBeNull();
    expect((await daily()).first_outputs).toBe(0);
  });

  it("only a done row with output counts: pending and failed rows do not", async () => {
    const { id } = await signup("gil");
    const base = {
      userEmail: id, model: "m", model_type: "video" as const, system_prompt: null, user_input: "x",
      output: "", output_artifact: null, attachments: [], tokens_in: null, tokens_out: null,
      latency_ms: 0, ai_gateway_log_id: null,
    };
    await persistChat(env as never, { ...base, status: "pending" });
    await persistChat(env as never, { ...base, status: "failed", output: "partial" });
    expect((await daily()).first_outputs).toBe(0);
    await persistChat(env as never, { ...base, status: "done", output: "real output" });
    expect((await daily()).first_outputs).toBe(1);
  });

  it("no users row (access mode): nothing is counted and nothing throws", async () => {
    await recordFirstOutput(env as never, "someone@example.com");
    expect((await daily()).first_outputs).toBe(0);
  });
});

describe("a counter fault never fails a signup or a chat (S1-9)", () => {
  it("with funnel_daily gone, signup still 201 and chat still 200 and the row still persists", async () => {
    await env.DB.prepare(`ALTER TABLE funnel_daily RENAME TO funnel_daily_off`).run();
    try {
      const { cookie } = await signup("gus");
      await configure(cookie);
      const res = await chat(cookie);
      expect(res.status).toBe(200);
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM chats`).first<{ n: number }>();
      expect(n!.n).toBe(1);
    } finally {
      await env.DB.prepare(`ALTER TABLE funnel_daily_off RENAME TO funnel_daily`).run();
    }
  });
});

describe("account deletion leaves nothing that names the account (S1-8)", () => {
  async function tablesNaming(id: string): Promise<string[]> {
    const tables = (await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`).all<{ name: string }>()).results ?? [];
    const hits: string[] = [];
    for (const t of tables) {
      const rows = (await env.DB.prepare(`SELECT * FROM "${t.name}"`).all()).results ?? [];
      if (JSON.stringify(rows).includes(id)) hits.push(t.name);
    }
    return hits;
  }

  it("deleting the account removes first_output_at with it; funnel_daily keeps the anonymous counts", async () => {
    const { cookie, id } = await signup("hal");
    await configure(cookie);
    expect((await chat(cookie)).status).toBe(200);

    // Precondition: the instrument can see the account id where it lives.
    const before = await tablesNaming(id);
    expect(before).toContain("users");
    expect(before).toContain("chats");
    const u = await env.DB.prepare(`SELECT first_output_at FROM users WHERE id = ?`).bind(id).first<{ first_output_at: string | null }>();
    expect(u!.first_output_at).not.toBeNull();
    const dayRow = JSON.stringify((await env.DB.prepare(`SELECT * FROM funnel_daily`).all()).results);
    expect(dayRow).not.toContain(id); // the durable table never held it

    const del = await req("/api/account", { method: "DELETE", cookie, body: { password: "password123" } });
    expect(del.status).toBe(200);

    expect(await tablesNaming(id)).toEqual([]);
    const gone = await env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE id = ?`).bind(id).first<{ n: number }>();
    expect(gone!.n).toBe(0);
    // Positive control: the aggregates survived (the table was not wiped with the account).
    const d = await daily();
    expect(d.signups).toBe(1);
    expect(d.first_outputs).toBe(1);
  });

  it("funnel_daily has no column that could hold an identity", async () => {
    const cols = ((await env.DB.prepare(`PRAGMA table_info(funnel_daily)`).all<{ name: string }>()).results ?? []).map((c) => c.name).sort();
    expect(cols).toEqual(["day", "first_outputs", "signups", "ttfo_30m_24h", "ttfo_5_30m", "ttfo_1_5m", "ttfo_ge_24h", "ttfo_lt_1m"].sort());
  });
});

// The operator queries are the ones in docs/funnel-metrics.md, extracted from
// the doc text so the test cannot drift from what the operator copies.
function documentedQuery(name: string): string {
  const m = docSql.match(new RegExp(`<!-- query:${name} -->\\s*\`\`\`sql\\n([\\s\\S]*?)\`\`\``));
  if (!m) throw new Error(`documented query ${name} not found in docs/funnel-metrics.md`);
  return m[1];
}

describe("documented operator queries (the Done-when)", () => {
  it("harness control: the three documented queries are found in the doc", () => {
    for (const q of ["median-exact", "median-bucket", "totals"]) expect(documentedQuery(q).length).toBeGreaterThan(20);
  });

  it("0-row baseline: no accounts gives samples 0 and a null median, not an error and not 0", async () => {
    const exact = await env.DB.prepare(documentedQuery("median-exact")).first<{ samples: number; median_seconds: number | null }>();
    expect(exact).toEqual({ samples: 0, median_seconds: null });
    const bucket = await env.DB.prepare(documentedQuery("median-bucket")).first<{ first_outputs: number; median_bucket: string | null }>();
    expect(bucket).toEqual({ first_outputs: 0, median_bucket: null });
    const totals = await env.DB.prepare(documentedQuery("totals")).first();
    expect(totals).toEqual({ signups: 0, first_outputs: 0 });
  });

  async function seedUser(name: string, createdAgo: string, firstOutputAgo: string | null): Promise<void> {
    await env.DB.prepare(
      `INSERT INTO users (id, username, username_lc, password_hash, created_at, first_output_at)
       VALUES (?, ?, ?, 'x', datetime('now', ?), ${firstOutputAgo ? "datetime('now', ?)" : "NULL"})`,
    ).bind(...[`usr_${name}`, name, name, createdAgo, ...(firstOutputAgo ? [firstOutputAgo] : [])]).run();
  }

  it("seeded: the 7-day median is returned, excluding old and not-yet-output accounts", async () => {
    // Time to first output: 30 s, 120 s, 600 s, 7200 s -> median (120 + 600) / 2 = 360.
    await seedUser("a", "-1 hours", "-3570 seconds");
    await seedUser("b", "-1 hours", "-3480 seconds");
    await seedUser("c", "-2 hours", "-6600 seconds");
    await seedUser("d", "-5 hours", "-3 hours");
    // Excluded: first output 10 days ago (5 s), and an account with no output yet.
    await seedUser("old", "-10 days", "-9 days");
    await env.DB.prepare(`UPDATE users SET first_output_at = datetime('now', '-10 days', '+5 seconds'), created_at = datetime('now', '-10 days') WHERE id = 'usr_old'`).run();
    await seedUser("none", "-1 hours", null);

    const exact = await env.DB.prepare(documentedQuery("median-exact")).first<{ samples: number; median_seconds: number | null }>();
    expect(exact).toEqual({ samples: 4, median_seconds: 360 });

    // Durable daily rows: today 4 outputs spread across buckets, plus an old day that must be excluded.
    await env.DB.prepare(
      `INSERT INTO funnel_daily (day, signups, first_outputs, ttfo_lt_1m, ttfo_1_5m, ttfo_5_30m, ttfo_30m_24h)
       VALUES (date('now'), 6, 4, 1, 1, 1, 1)`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO funnel_daily (day, signups, first_outputs, ttfo_ge_24h) VALUES (date('now', '-20 days'), 99, 99, 99)`,
    ).run();
    const bucket = await env.DB.prepare(documentedQuery("median-bucket")).first();
    expect(bucket).toEqual({ first_outputs: 4, median_bucket: "1 to 5 min" });
    const totals = await env.DB.prepare(documentedQuery("totals")).first();
    expect(totals).toEqual({ signups: 6, first_outputs: 4 });
  });

  it("odd sample count: the median is the middle value", async () => {
    await seedUser("p", "-1 hours", "-3570 seconds"); // 30 s
    await seedUser("q", "-1 hours", "-3300 seconds"); // 300 s
    await seedUser("r", "-1 hours", "-2400 seconds"); // 1200 s
    const exact = await env.DB.prepare(documentedQuery("median-exact")).first();
    expect(exact).toEqual({ samples: 3, median_seconds: 300 });
  });
});
