import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The v1.4.0 deploy failed with Cloudflare error 10143 because the template bound
// the skyphusion-search Worker, which no longer exists (search-mcp retired, #244).
// The deploy renders wrangler.toml from this template, so an active binding to a
// missing Worker fails every deploy. Web search stays opt-in until #276 lands.
describe("wrangler.example.toml web search binding", () => {
  const toml = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../wrangler.example.toml"),
    "utf8",
  );
  const active = toml.split("\n").filter((l) => !l.trim().startsWith("#"));

  it("control: the commented-out block is still there for operators who run the Worker", () => {
    expect(toml).toMatch(/^# \[\[services\]\]$/m);
    expect(toml).toMatch(/^# service = "skyphusion-search"$/m);
  });

  it("binds no skyphusion-search service by default", () => {
    expect(active.some((l) => l.includes("skyphusion-search"))).toBe(false);
    expect(active.some((l) => l.trim() === "[[services]]")).toBe(false);
  });

  it("still renders the sections the deploy depends on", () => {
    expect(active.some((l) => l.trim() === "[assets]")).toBe(true);
    expect(toml).toContain('# AUTH_MODE = "public"');
    expect(toml).toContain('# VEC_METADATA_FILTER = "on"');
  });
});
