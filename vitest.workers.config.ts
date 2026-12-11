import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";

// prism#263 (ernst R1): a REAL-workerd-fetch stand-in for the control plane. The outbound service
// sits below the runtime's fetch, so the worker's own init (redirect mode, signal) is validated by
// workerd before it reaches here. Answers are keyed on the request body subject so a test can pick
// one with no shared state; counters live host-side and are read back via https://probe.test.
const FAKE_KEY = ["pcp", "0123456789abcdef", "A".repeat(43)].join("_");
const planeHits = { signup: 0, close: 0, redirectTarget: 0 };
async function planeOutbound(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname === "probe.test") return Response.json(planeHits);
  if (url.hostname === "probe-reset.test") {
    planeHits.signup = planeHits.close = planeHits.redirectTarget = 0;
    return new Response("ok");
  }
  if (url.hostname === "elsewhere.test") {
    planeHits.redirectTarget++;
    return Response.json({ key: FAKE_KEY }, { status: 201 });
  }
  if (url.hostname === "play-proxy.skyphusion.org") {
    const body = (await request.json().catch(() => ({}))) as { subject?: string };
    const redirect = (body.subject ?? "").endsWith("ff");
    if (url.pathname === "/v1/signup") planeHits.signup++;
    else if (url.pathname === "/v1/signup/close") planeHits.close++;
    if (redirect) return new Response(null, { status: 302, headers: { location: "https://elsewhere.test" + url.pathname } });
    if (url.pathname === "/v1/signup") {
      return Response.json({ account: { id: "acc_x" }, key: FAKE_KEY }, { status: 201 });
    }
    return Response.json({ closed: true }, { status: 200 });
  }
  return fetch(request);
}

// Workers-runtime integration suite (v0.164.4, issue #84).
//
// Runs the actual worker fetch handler (src/index.ts) inside workerd via
// @cloudflare/vitest-pool-workers, so routing, getUserEmail, per-user D1
// scoping, the R2 ownership gate, /api/prefs, and the gateway 412 path are
// under CI instead of verified only by live wrangler dev smoke.
//
// Bindings are Miniflare-local and fork-safe (no secrets, no network):
//   - DB (D1) and R2 are real local Miniflare simulators; the schema is
//     applied per test from schema.sql (see tests-integration/worker.test.ts).
//   - AI, VEC and LONGRUN are inert JSON stubs. The routes under test never
//     reach them: the gateway credential gate short-circuits before any
//     env.AI.run, so no Workers AI / gateway network call is ever made. That
//     is asserted rather than assumed -- see the inference-gate suites, which
//     fail if any path dispatches before resolving credentials.
//   - STT_SESSION is a real SQLite-backed Durable Object (class SttSession),
//     mirroring wrangler.example.toml, so the live-voice upgrade path is
//     reachable from a test at all.
//   - ASSETS is a mock Fetcher returning 404, so the "no route matched"
//     fallthrough is observable without shipping the public/ tree into the
//     runtime.
//
// compatibilityDate mirrors wrangler.example.toml so the module parses under
// the same runtime semantics as production.
export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./src/index.ts",
      miniflare: {
        compatibilityDate: "2026-05-01",
        outboundService: planeOutbound,
        d1Databases: ["DB"],
        r2Buckets: ["R2"],
        bindings: {
          AI: {},
          VEC: {},
          LONGRUN: {},
          // prism#281: sealing key for stored pcp_ keys (test-only value, 32 bytes base64).
          PCP_KEY_ENCRYPTION_KEY: Buffer.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ012345").toString("base64"),
        },
        // STT_SESSION is a REAL Durable Object here, not a JSON stub, mirroring
        // the [[durable_objects.bindings]] block in wrangler.example.toml
        // (class SttSession, SQLite-backed). The live-voice upgrade path runs
        // inside the DO, so a stub binding made that path structurally
        // untestable: nothing could reach the code under test. AI stays an
        // inert stub, so a session that gets past the credential gate fails at
        // the upstream open -- which is what makes the gate's refusal
        // distinguishable from a dispatch failure.
        durableObjects: {
          STT_SESSION: { className: "SttSession", useSQLite: true },
        },
        serviceBindings: {
          ASSETS: () => new Response("assets-fallthrough", { status: 404 }),
        },
      },
    }),
  ],
  test: {
    name: "workers",
    include: ["tests-integration/**/*.test.ts"],
  },
});
