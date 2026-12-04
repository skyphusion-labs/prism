#!/usr/bin/env node
// Daily catalog drift check (skyphusion-labs/prism#254, #255).
//
// Reads every model id from this repo's src/models.ts and from the prism-control-plane
// catalog (src/catalog.ts, src/aig-models.ts, src/nonchat-upstream.ts), then:
//   - @cf/ ids: must appear in the Workers AI model search API
//     (GET /accounts/{id}/ai/models/search, paginated).
//   - third-party Unified Billing ids (not in that API): the Cloudflare model page
//     https://developers.cloudflare.com/ai/models/<vendor>/<name>/ must exist. A deprecated,
//     removed or unknown model redirects to /ai/models/?unavailable=<id>.
// It then opens, updates or closes ONE GitHub issue. A check that could not run is reported as
// "could not check", never as passing. Dependency-free; Node 20+.
//
// Usage: node scripts/catalog-drift.mjs --prism . --cp ../prism-control-plane [--dry-run]
//   --api-fixture <json>    read the model-search pages from a saved file instead of the API
//   --pages-fixture <json>  { "<id>": "present" | "missing" | "unknown" } instead of live pages
// Env: CF_WORKERS_AI_READ_TOKEN, CLOUDFLARE_ACCOUNT_ID (live API); GITHUB_TOKEN,
//      GITHUB_REPOSITORY (issue filing). Exit 0 when clean or filed; 1 on a tool failure.

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const ISSUE_TITLE = "catalog drift: retired or missing model ids";
export const MARKER = "<!-- catalog-drift-check -->";
const DOCS = "https://developers.cloudflare.com/ai/models";
// AI Gateway provider slugs (used in control-plane `upstream:` values) that differ from the
// vendor segment of the Cloudflare model page URL.
const VENDOR_ALIAS = { grok: "xai", "google-ai-studio": "google" };

/** Drop full-line comments so ids named in prose never count. */
function stripComments(text) {
  return text
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l))
    .join("\n");
}

/** Catalog entries: `id: "..."` or `upstream: "..."` at the start of a line or after `{`. */
export function extractEntryIds(text) {
  const out = new Set();
  const re = /^\s*(?:\{\s*)?(?:id|upstream):\s*"([^"]+)"/gm;
  for (const m of stripComments(text).matchAll(re)) out.add(m[1]);
  return [...out];
}

/**
 * Exact id string literals in code files. `startsWith("prefix")` arguments are prefixes, not
 * ids, so they are removed first. Third-party ids only count for the given vendors.
 */
export function extractLiteralIds(text, vendors) {
  const code = stripComments(text).replace(/startsWith\(\s*"[^"]*"\s*\)/g, "startsWith()");
  const out = new Set();
  for (const m of code.matchAll(/"(@cf\/[A-Za-z0-9._-]+\/[A-Za-z0-9._\/-]+)"/g)) out.add(m[1]);
  for (const v of vendors) {
    const re = new RegExp(`"(${v}\\/[A-Za-z0-9._-]+)"`, "g");
    for (const m of code.matchAll(re)) out.add(m[1]);
  }
  return [...out];
}

/** id -> sorted list of "repo:file" sources. */
export function collectIds({ prismDir, cpDir }) {
  const map = new Map();
  const add = (ids, src) => {
    for (const id of ids) {
      if (!map.has(id)) map.set(id, new Set());
      map.get(id).add(src);
    }
  };
  const read = (dir, rel) => {
    const p = join(dir, rel);
    if (!existsSync(p)) throw new Error(`missing catalog file: ${p}`);
    return readFileSync(p, "utf8");
  };
  const models = read(prismDir, "src/models.ts");
  add(extractEntryIds(models), "prism:src/models.ts");
  const cat = read(cpDir, "src/catalog.ts");
  add(extractEntryIds(cat), "prism-control-plane:src/catalog.ts");
  const vendors = new Set();
  for (const id of map.keys()) if (!id.startsWith("@cf/") && id.includes("/")) vendors.add(id.split("/")[0]);
  for (const f of ["src/aig-models.ts", "src/nonchat-upstream.ts"]) {
    add(extractLiteralIds(read(cpDir, f), vendors), `prism-control-plane:${f}`);
  }
  return new Map([...map].map(([id, s]) => [id, [...s].sort()]));
}

/** Pull model names out of one page of the search API. */
export function namesFromPage(page) {
  const rows = Array.isArray(page?.result) ? page.result : [];
  return rows.map((r) => r?.name).filter((n) => typeof n === "string");
}

export async function fetchWorkersAiNames({ accountId, token, fetchImpl = fetch, fixture }) {
  const names = new Set();
  if (fixture) {
    for (const p of fixture) for (const n of namesFromPage(p)) names.add(n);
    return names;
  }
  const perPage = 100;
  for (let page = 1; page <= 50; page++) {
    const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/models/search?page=${page}&per_page=${perPage}`;
    const res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`model search HTTP ${res.status} (page ${page})`);
    const body = await res.json();
    if (body?.success === false) throw new Error(`model search success=false (page ${page})`);
    const got = namesFromPage(body);
    for (const n of got) names.add(n);
    const total = body?.result_info?.total_count;
    if (got.length === 0 || (typeof total === "number" && names.size >= total)) break;
  }
  return names;
}

/** "present" | "missing" | "unknown" for one third-party id, from its Cloudflare model page. */
export async function checkPage(id, fetchImpl = fetch) {
  const [vendor, ...rest] = id.split("/");
  const canon = `${VENDOR_ALIAS[vendor] ?? vendor}/${rest.join("/")}`;
  const variants = [canon, canon.replace(/(\d)-(\d)/g, "$1.$2")];
  let sawMissing = false;
  let sawUnknown = false;
  for (const v of [...new Set(variants)]) {
    let verdict = "unknown";
    for (let attempt = 0; attempt < 3 && verdict === "unknown"; attempt++) {
      try {
        const res = await fetchImpl(`${DOCS}/${v}/`, { redirect: "manual" });
        const loc = res.headers.get("location") ?? "";
        if (res.status === 200) verdict = "present";
        else if (res.status >= 300 && res.status < 400 && loc.includes("unavailable=")) verdict = "missing";
      } catch {
        /* network error: retry */
      }
      if (verdict === "unknown") await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
    if (verdict === "present") return "present";
    if (verdict === "unknown") sawUnknown = true;
    else sawMissing = true;
  }
  // Missing only when every variant answered "missing"; any failed variant leaves it unchecked.
  return sawUnknown || !sawMissing ? "unknown" : "missing";
}

export function evaluate({ ids, cfNames, pageVerdicts }) {
  const drifted = [];
  const unchecked = [];
  for (const [id, sources] of ids) {
    if (id.startsWith("@cf/")) {
      if (!cfNames.has(id)) drifted.push({ id, sources, why: "not in the Workers AI model list" });
    } else {
      const v = pageVerdicts.get(id) ?? "unknown";
      if (v === "missing") drifted.push({ id, sources, why: "Cloudflare model page is deprecated, removed or missing" });
      else if (v === "unknown") unchecked.push({ id, sources, why: "model page check failed" });
    }
  }
  return { drifted, unchecked };
}

export function renderBody({ drifted, unchecked, total, checkedAt }) {
  const rows = (list) => list.map((d) => `- \`${d.id}\` (${d.why}): ${d.sources.join(", ")}`).join("\n");
  let b = `${MARKER}\nDaily catalog drift check, ${checkedAt}. ${total} distinct ids read.\n`;
  b += `\n### Drifted (${drifted.length})\n${drifted.length ? rows(drifted) : "none"}\n`;
  if (unchecked.length) b += `\n### Could not check (${unchecked.length})\nThese are NOT passing; the check did not complete.\n${rows(unchecked)}\n`;
  b += `\nSource: scripts/catalog-drift.mjs (workflow catalog-drift). Fix the catalog, then the next run closes this issue.\n`;
  return b;
}

async function gh(path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
    },
  });
  if (!res.ok) throw new Error(`github ${init.method ?? "GET"} ${path} -> ${res.status}`);
  return res.status === 204 ? null : res.json();
}

async function syncIssue({ repo, body, clean }) {
  let open = null;
  for (let page = 1; page <= 10 && !open; page++) {
    const list = await gh(`/repos/${repo}/issues?state=open&per_page=100&page=${page}`);
    if (!list.length) break;
    open = list.find((i) => !i.pull_request && i.title === ISSUE_TITLE) ?? null;
  }
  if (clean) {
    if (open) {
      await gh(`/repos/${repo}/issues/${open.number}/comments`, { method: "POST", body: JSON.stringify({ body: "Catalog is clean again; closing." }) });
      await gh(`/repos/${repo}/issues/${open.number}`, { method: "PATCH", body: JSON.stringify({ state: "closed", state_reason: "completed" }) });
      return `closed #${open.number}`;
    }
    return "clean; no issue";
  }
  if (open) {
    if (open.body !== body) await gh(`/repos/${repo}/issues/${open.number}`, { method: "PATCH", body: JSON.stringify({ body }) });
    return `updated #${open.number}`;
  }
  const made = await gh(`/repos/${repo}/issues`, { method: "POST", body: JSON.stringify({ title: ISSUE_TITLE, body }) });
  return `opened #${made.number}`;
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const prismDir = arg("--prism") ?? ".";
  const cpDir = arg("--cp");
  if (!cpDir) throw new Error("--cp <prism-control-plane checkout> is required");
  const ids = collectIds({ prismDir, cpDir });
  if (ids.size < 20) throw new Error(`only ${ids.size} ids parsed; the extractor is broken, refusing to report`);

  const apiFixture = arg("--api-fixture");
  const cfNames = await fetchWorkersAiNames({
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    token: process.env.CF_WORKERS_AI_READ_TOKEN,
    fixture: apiFixture ? JSON.parse(readFileSync(apiFixture, "utf8")) : undefined,
  });
  if (cfNames.size < 10) throw new Error(`model search returned ${cfNames.size} names; refusing to treat that as the catalog`);

  const pagesFixture = arg("--pages-fixture");
  const pageVerdicts = new Map();
  const fx = pagesFixture ? JSON.parse(readFileSync(pagesFixture, "utf8")) : null;
  for (const id of ids.keys()) {
    if (id.startsWith("@cf/")) continue;
    pageVerdicts.set(id, fx ? (fx[id] ?? "present") : await checkPage(id));
  }

  const { drifted, unchecked } = evaluate({ ids, cfNames, pageVerdicts });
  const clean = drifted.length === 0 && unchecked.length === 0;
  const body = renderBody({ drifted, unchecked, total: ids.size, checkedAt: new Date().toISOString() });
  console.log(`ids=${ids.size} cf_listed=${cfNames.size} drifted=${drifted.length} unchecked=${unchecked.length}`);
  if (dryRun) {
    console.log(clean ? "(clean: no issue would be filed)" : `--- issue body ---\n${body}`);
    return;
  }
  console.log(await syncIssue({ repo: process.env.GITHUB_REPOSITORY, body, clean }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((e) => {
    console.error(`catalog-drift: ${e.message}`);
    process.exit(1);
  });
}
