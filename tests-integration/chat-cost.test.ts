// prism#258: cost_usd on the D1 chat row and on the stream `done` event, end to
// end through the real fetch handler (workerd, local D1), with upstream fetch
// stubbed. Covers: BYOK non-stream, BYOK stream, an unpriced/no-usage turn
// (null, not 0), and the control-plane path where cost comes from the plane
// header and NOT from the playground catalog (ernst S1-2). Also proves the
// migration lands where CI applies it (S1-1).

import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MODELS } from "../src/models";
import { LongRunWorkflow } from "../src/routes/workflow";
import schemaSql from "../schema.sql?raw";

const migrationFiles = import.meta.glob("../migrations/*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

function statementsOf(sql: string): string[] {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

async function applyAll(db: D1Database, sql: string): Promise<void> {
  for (const stmt of statementsOf(sql)) {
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
const PCP_KEY = `pcp_${"0123456789abcdef"}_${"A".repeat(43)}`;
const SONNET = "anthropic/claude-sonnet-4-6"; // legacy gateway path, priced $3 in / $15 out
const realFetch = globalThis.fetch;

function cookieFrom(res: Response): string {
  return res.headers.get("set-cookie")!.split(";")[0];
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

async function signupAndConfigure(username: string, prefs: Record<string, unknown>): Promise<string> {
  const res = await req("/api/auth/signup", { method: "POST", body: { username, password: "password123" } });
  expect(res.status).toBe(201);
  const cookie = cookieFrom(res);
  const p = await req("/api/prefs", { method: "PATCH", cookie, body: prefs });
  expect(p.status).toBe(200);
  return cookie;
}

const BYOK = { account_id: USER_ACCT, gateway_id: "gw", cf_aig_token: "tok" };

interface UpstreamCall { url: string }
let calls: UpstreamCall[];
let upstream: (url: string) => Response | null;

beforeEach(async () => {
  await applyAll(env.DB, schemaSql);
  for (const t of ["chats", "user_prefs", "users", "sessions", "auth_attempts", "conversation_compact"]) {
    await env.DB.prepare(`DELETE FROM ${t}`).run();
  }
  anyEnv.AUTH_MODE = "public";
  calls = [];
  upstream = () => null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const r = upstream(url);
    if (r) {
      calls.push({ url });
      return r;
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete anyEnv.AUTH_MODE;
});

function anthropicJson(usage: unknown, url = "https://api.cloudflare.com/"): Response {
  const message = {
    id: "msg_1", type: "message", role: "assistant", model: "stub",
    content: [{ type: "text", text: "hello" }], stop_reason: "end_turn", usage,
  };
  // The REST (account-scoped) door wraps the message; the gateway door does not.
  const wrapped = url.startsWith("https://api.cloudflare.com/") ? { success: true, errors: [], result: message } : message;
  return new Response(JSON.stringify(wrapped), { headers: { "content-type": "application/json" } });
}

function anthropicSse(inTok: unknown, outTok: unknown): Response {
  const frames = [
    ["message_start", { type: "message_start", message: { id: "m", role: "assistant", usage: { input_tokens: inTok, output_tokens: 1 } } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: outTok } }],
    ["message_stop", { type: "message_stop" }],
  ];
  const body = frames.map(([ev, d]) => `event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`).join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

async function sseEvents(res: Response): Promise<Array<Record<string, unknown>>> {
  const text = await res.text();
  return text
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>);
}

async function lastRow(): Promise<{ cost_usd: number | null; tokens_in: number | null; tokens_out: number | null; model: string }> {
  const r = await env.DB.prepare(`SELECT cost_usd, tokens_in, tokens_out, model FROM chats ORDER BY id DESC LIMIT 1`).first();
  return r as never;
}

describe("migration location (S1-1)", () => {
  it("the column ships as a numbered file in migrations/ (where CI applies it) and in schema.sql", async () => {
    const names = Object.keys(migrationFiles).sort();
    expect(names.some((n) => n.endsWith("0006_chat_cost.sql"))).toBe(true);
    // CI applies only migrations/. Assert the file there adds exactly the column
    // the Worker binds, nullable with no default.
    const m = names.find((n) => n.endsWith("0006_chat_cost.sql"))!;
    expect(statementsOf(migrationFiles[m])).toEqual(["ALTER TABLE chats ADD COLUMN cost_usd REAL"]);
    // schema.sql (fresh DB) carries the same column.
    const cols = (await env.DB.prepare(`PRAGMA table_info(chats)`).all()).results as Array<{ name: string; notnull: number; dflt_value: unknown }>;
    const c = cols.find((x) => x.name === "cost_usd")!;
    expect(c).toBeDefined();
    expect(c.notnull).toBe(0);
    expect(c.dflt_value).toBeNull();
  });
});

describe("BYOK non-stream /api/chat", () => {
  it("a priced chat model: the D1 row and the response carry cost_usd", async () => {
    upstream = (u) => (u.startsWith("https://gateway.ai.cloudflare.com/") || u.startsWith("https://api.cloudflare.com/") ? anthropicJson({ input_tokens: 1000, output_tokens: 500 }, u) : null);
    const cookie = await signupAndConfigure("cora", BYOK);
    const res = await req("/api/chat", { method: "POST", cookie, body: { model: SONNET, user_input: "hi" } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { cost_usd: number | null };
    expect(body.cost_usd).toBe(0.0105); // 1000 * $3/M + 500 * $15/M
    const row = await lastRow();
    expect(row).toMatchObject({ model: SONNET, tokens_in: 1000, tokens_out: 500, cost_usd: 0.0105 });
  });

  it("a missing or unsafe token count stores null, not 0, and the chat still succeeds", async () => {
    upstream = (u) => anthropicJson({ input_tokens: "lots", output_tokens: -4 }, u);
    const cookie = await signupAndConfigure("dax", BYOK);
    const res = await req("/api/chat", { method: "POST", cookie, body: { model: SONNET, user_input: "hi" } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { cost_usd: unknown }).cost_usd).toBeNull();
    expect((await lastRow()).cost_usd).toBeNull();
    // No usage object at all.
    upstream = (u) => anthropicJson(undefined, u);
    const res2 = await req("/api/chat", { method: "POST", cookie, body: { model: SONNET, user_input: "again" } });
    expect(res2.status).toBe(200);
    expect((await lastRow()).cost_usd).toBeNull();
  });
});

describe("BYOK stream /api/chat/stream", () => {
  it("the done event and the D1 row both carry cost_usd", async () => {
    upstream = (u) => (u.startsWith("https://gateway.ai.cloudflare.com/") || u.startsWith("https://api.cloudflare.com/") ? anthropicSse(2000, 1000) : null);
    const cookie = await signupAndConfigure("eli", BYOK);
    const res = await req("/api/chat/stream", { method: "POST", cookie, body: { model: SONNET, user_input: "hi" } });
    expect(res.status).toBe(200);
    const done = (await sseEvents(res)).find((e) => e.type === "done")!;
    expect(done).toBeDefined();
    expect(done.tokens_in).toBe(2000);
    expect(done.tokens_out).toBe(1000);
    expect(done.cost_usd).toBe(0.021); // 2000 * $3/M + 1000 * $15/M = 6000 + 15000 micro
    expect((await lastRow()).cost_usd).toBe(0.021);
  });

  it("no usage in the stream: done carries null (not 0) and so does the row", async () => {
    upstream = () => new Response(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "x" } })}\n\n`, { headers: { "content-type": "text/event-stream" } });
    const cookie = await signupAndConfigure("fay", BYOK);
    const res = await req("/api/chat/stream", { method: "POST", cookie, body: { model: SONNET, user_input: "hi" } });
    const done = (await sseEvents(res)).find((e) => e.type === "done")!;
    expect(done).toBeDefined();
    expect(done.cost_usd).toBeNull();
    expect((await lastRow()).cost_usd).toBeNull();
  });
});

describe("control-plane path: the plane's charge, not the catalog (S1-2)", () => {
  const PLANE = "https://play-proxy.skyphusion.org/v1/chat/completions";
  function plane(headers: Record<string, string>, usage: unknown = { prompt_tokens: 1000, completion_tokens: 500 }) {
    return (u: string) =>
      u === PLANE
        ? new Response(JSON.stringify({ model: SONNET, choices: [{ message: { role: "assistant", content: "from plane" } }], usage }), {
            headers: { "content-type": "application/json", "prism-request-id": "req_1", ...headers },
          })
        : null;
  }
  const CATALOG_PRICE = 0.0105; // what the playground list price would give for 1000 in + 500 out

  it("non-stream: cost_usd is the header figure, which differs from the catalog price", async () => {
    upstream = plane({ "prism-metered": "true", "prism-usage-micro-usd": "123456" });
    const cookie = await signupAndConfigure("gus", { control_plane_key: PCP_KEY });
    const res = await req("/api/chat", { method: "POST", cookie, body: { model: SONNET, user_input: "hi" } });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual([PLANE]);
    const body = (await res.json()) as { cost_usd: number | null };
    expect(body.cost_usd).toBe(0.123456);
    expect(body.cost_usd).not.toBe(CATALOG_PRICE);
    expect((await lastRow()).cost_usd).toBe(0.123456);
  });

  it("stream: the done event carries the same plane figure", async () => {
    upstream = plane({ "prism-metered": "true", "prism-usage-micro-usd": "777" });
    const cookie = await signupAndConfigure("hal", { control_plane_key: PCP_KEY });
    const res = await req("/api/chat/stream", { method: "POST", cookie, body: { model: SONNET, user_input: "hi" } });
    const done = (await sseEvents(res)).find((e) => e.type === "done")!;
    expect(done.cost_usd).toBe(0.000777);
    expect((await lastRow()).cost_usd).toBe(0.000777);
  });

  it("header absent: null on the row and on done, even though the catalog could price it", async () => {
    upstream = plane({});
    const cookie = await signupAndConfigure("ivy", { control_plane_key: PCP_KEY });
    const res = await req("/api/chat/stream", { method: "POST", cookie, body: { model: SONNET, user_input: "hi" } });
    const done = (await sseEvents(res)).find((e) => e.type === "done")!;
    expect(done.cost_usd).toBeNull();
    expect((await lastRow()).cost_usd).toBeNull();
  });

  it("prism-metered false: null, not the header's 0", async () => {
    upstream = plane({ "prism-metered": "false", "prism-usage-micro-usd": "0" });
    const cookie = await signupAndConfigure("jon", { control_plane_key: PCP_KEY });
    const res = await req("/api/chat", { method: "POST", cookie, body: { model: SONNET, user_input: "hi" } });
    expect(((await res.json()) as { cost_usd: unknown }).cost_usd).toBeNull();
    expect((await lastRow()).cost_usd).toBeNull();
  });
});

describe("a pricing fault never fails the chat write", () => {
  it("a model with corrupt pricing still persists the row, with null cost", async () => {
    const m = MODELS.find((x) => x.id === SONNET)!;
    const saved = m.pricing;
    m.pricing = { in_micro_per_mtok: Number.NaN, out_micro_per_mtok: 1, priced_at: "2026-12-04" };
    try {
      upstream = (u) => anthropicJson({ input_tokens: 10, output_tokens: 10 }, u);
      const cookie = await signupAndConfigure("kit", BYOK);
      const res = await req("/api/chat", { method: "POST", cookie, body: { model: SONNET, user_input: "hi" } });
      expect(res.status).toBe(200);
      const row = await lastRow();
      expect(row.tokens_in).toBe(10);
      expect(row.cost_usd).toBeNull();
    } finally {
      m.pricing = saved;
    }
  });
});

describe("media cost persistence (#261)", () => {
  it("stores and exposes the flat price of a successful image output", async () => {
    upstream = () => Response.json({ state: "Completed", result: { image: "data:image/png;base64,AA==" } });
    const cookie = await signupAndConfigure("image-cost", BYOK);
    const response = await req("/api/chat", {
      method: "POST", cookie, body: { model: "recraft/recraftv4", user_input: "a cat" },
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { conversation_id: string; cost_usd: number };
    expect(body.cost_usd).toBe(0.04);
    const conversation = await req(`/api/conversations/${body.conversation_id}`, { cookie });
    expect(await conversation.json()).toMatchObject({ turns: [{ cost_usd: 0.04 }] });
  });

  it("stores the Aura-2 price for the input characters", async () => {
    upstream = () => new Response(new Uint8Array([0, 1]), { headers: { "content-type": "audio/mpeg" } });
    const cookie = await signupAndConfigure("tts-cost", BYOK);
    const response = await req("/api/chat", {
      method: "POST", cookie, body: { model: "@cf/deepgram/aura-2-en", user_input: "hello" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ cost_usd: 0.00015 });
    expect((await lastRow()).cost_usd).toBe(0.00015);
  });

  it.each([false, true])("finalizes a video using the Workflow result (legacy URL: %s)", async (legacyStep) => {
    const videoUrl = "https://example.test/video.mp4";
    upstream = (url) => url === videoUrl
      ? new Response(new Uint8Array([0, 1]), { headers: { "content-type": "video/mp4" } })
      : Response.json({ state: "Completed", result: { video: videoUrl } });
    const cookie = await signupAndConfigure("video-cost", BYOK);
    const me = await req("/api/models", { cookie });
    const { user } = await me.json() as { user: string };
    const startedAtIso = new Date().toISOString();
    const modelId = "google/veo-3.1-fast";
    const row = await env.DB.prepare(
      "INSERT INTO chats (created_at, user_email, model, model_type, user_input, status) VALUES (?, ?, ?, 'video', 'test', 'pending') RETURNING id",
    ).bind(startedAtIso, user, modelId).first<{ id: number }>();
    const workflow = Object.assign(Object.create(LongRunWorkflow.prototype), { env }) as LongRunWorkflow;
    const step = {
      do: async (name: string, _config: unknown, run: () => Promise<unknown>) =>
        legacyStep && name === "invoke-model" ? videoUrl : run(),
    } as Parameters<LongRunWorkflow["runGen"]>[1];

    await workflow.runGen({
      rowId: row!.id, userEmail: user, modelId, kind: "video", prompt: "test", startedAtIso,
    }, step);
    const response = await req(`/api/job/${row!.id}`, { cookie });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "done",
      cost_usd: legacyStep ? null : 0.8,
    });
  });
});
