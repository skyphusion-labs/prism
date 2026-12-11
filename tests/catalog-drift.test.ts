// scripts/catalog-drift.mjs (prism#254, #255): id extraction, API pagination, page verdicts and the
// drift decision. The positive control is the point: an injected retired id MUST be reported.
import { describe, expect, it } from "vitest";
import {
  checkPage,
  evaluate,
  extractEntryIds,
  extractLiteralIds,
  fetchWorkersAiNames,
  renderBody,
} from "../scripts/catalog-drift.mjs";

const cat = `
// { id: "@cf/commented/out" }
  { id: "@cf/meta/a", label: "a" },
  {
    id: "anthropic/claude-x",
    upstream: "grok/grok-1",
  }
  id: string;
`;

describe("extraction", () => {
  it("reads id and upstream entries, skips comments and type declarations", () => {
    expect(extractEntryIds(cat).sort()).toEqual(["@cf/meta/a", "anthropic/claude-x", "grok/grok-1"]);
  });
  it("literal scan skips startsWith prefixes", () => {
    const code = `if (m.startsWith("@cf/black-forest-labs/flux-2")) {} m === "@cf/black-forest-labs/flux-2-dev"; "google/nano-banana-2"`;
    expect(extractLiteralIds(code, ["google"]).sort()).toEqual(["@cf/black-forest-labs/flux-2-dev", "google/nano-banana-2"]);
  });
});

describe("API pagination", () => {
  it("walks pages until total_count is reached", async () => {
    const calls: string[] = [];
    const pages = [
      { success: true, result: [{ name: "@cf/a/1" }, { name: "@cf/a/2" }], result_info: { total_count: 3 } },
      { success: true, result: [{ name: "@cf/a/3" }], result_info: { total_count: 3 } },
    ];
    const f = (async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify(pages[calls.length - 1]));
    }) as unknown as typeof fetch;
    const names = await fetchWorkersAiNames({ accountId: "acc", token: "t", fetchImpl: f });
    expect([...names].sort()).toEqual(["@cf/a/1", "@cf/a/2", "@cf/a/3"]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("/accounts/acc/ai/models/search?page=1");
  });
  it("throws on an HTTP error rather than reporting an empty catalog", async () => {
    const f = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
    await expect(fetchWorkersAiNames({ accountId: "a", token: "t", fetchImpl: f })).rejects.toThrow("403");
  });
});

describe("page check", () => {
  const mk = (map: Record<string, [number, string?]>) =>
    (async (url: string) => {
      const key = url.replace("https://developers.cloudflare.com/ai/models/", "");
      const [status, loc] = map[key] ?? [500];
      return new Response(null, { status, headers: loc ? { location: loc } : {} });
    }) as unknown as typeof fetch;
  it("present, via the dotted variant, and via a gateway vendor alias", async () => {
    const f = mk({ "anthropic/claude-haiku-4.5/": [200], "xai/grok-4.5/": [200] });
    expect(await checkPage("anthropic/claude-haiku-4-5", f)).toBe("present");
    expect(await checkPage("grok/grok-4.5", f)).toBe("present");
  });
  it("missing when both variants redirect to ?unavailable=", async () => {
    const f = mk({
      "google/gone-model/": [302, "/ai/models/?unavailable=google%2Fgone-model"],
    });
    expect(await checkPage("google/gone-model", f)).toBe("missing");
  });
  it("unknown, not passing, when the site keeps failing", async () => {
    expect(await checkPage("xai/grok-9", mk({}))).toBe("unknown");
  }, 15000);
});

describe("drift decision", () => {
  const ids = new Map<string, string[]>([
    ["@cf/ok/model", ["prism:src/models.ts"]],
    ["@cf/myshell-ai/melotts", ["prism-control-plane:src/catalog.ts"]],
    ["openai/gone", ["prism:src/models.ts"]],
    ["openai/flaky", ["prism:src/models.ts"]],
  ]);
  const r = evaluate({
    ids,
    cfNames: new Set(["@cf/ok/model"]),
    pageVerdicts: new Map([["openai/gone", "missing"], ["openai/flaky", "unknown"]]),
  });
  it("reports the injected retired id with its repo and file", () => {
    expect(r.drifted.map((d) => d.id).sort()).toEqual(["@cf/myshell-ai/melotts", "openai/gone"]);
    expect(renderBody({ ...r, total: 4, checkedAt: "t" })).toContain("`@cf/myshell-ai/melotts`");
    expect(renderBody({ ...r, total: 4, checkedAt: "t" })).toContain("prism-control-plane:src/catalog.ts");
  });
  it("a page that could not be checked is listed apart, never as passing", () => {
    expect(r.unchecked.map((d) => d.id)).toEqual(["openai/flaky"]);
  });
  it("clean input yields no findings", () => {
    const c = evaluate({ ids: new Map([["@cf/ok/model", ["x"]]]), cfNames: new Set(["@cf/ok/model"]), pageVerdicts: new Map() });
    expect(c.drifted).toHaveLength(0);
    expect(c.unchecked).toHaveLength(0);
  });
});
