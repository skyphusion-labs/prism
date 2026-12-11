// prism#281 (ernst D8): the envelope for pcp_ keys at rest, and the one-shot sealing script.
import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { loadPcpKeyConfig, openPcpKey, sealPcpKey, PcpKeyUnavailableError } from "../src/pcp-key-crypto";
import { importKey, parseArgs, run, sealRow, seal, strictB64 } from "../scripts/pcp-key-encrypt-rows.mjs";

const k = () => randomBytes(32).toString("base64");
const PCP = `pcp_${"0123456789abcdef"}_${"A".repeat(43)}`;
const USER = "usr_aaaaaaaaaaaaaaaaaaaaaaaa";

describe("pcp key envelope", () => {
  it("round trips and never contains the plaintext", async () => {
    const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: k() });
    const env = await sealPcpKey(cfg, USER, "control_plane_key", PCP);
    expect(env.startsWith("pcpk1.")).toBe(true);
    expect(env).not.toContain(PCP);
    const opened = await openPcpKey(cfg, USER, "control_plane_key", env);
    expect(opened).toEqual({ plaintext: PCP, needsRewrap: false });
  });

  it("uses a fresh IV per write", async () => {
    const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: k() });
    const a = await sealPcpKey(cfg, USER, "control_plane_key", PCP);
    const b = await sealPcpKey(cfg, USER, "control_plane_key", PCP);
    expect(a).not.toBe(b);
    expect(a.split(".")[2]).not.toBe(b.split(".")[2]);
  });

  it("a different user id as additional data fails to decrypt", async () => {
    const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: k() });
    const env = await sealPcpKey(cfg, USER, "control_plane_key", PCP);
    expect(await openPcpKey(cfg, "usr_bbbbbbbbbbbbbbbbbbbbbbbb", "control_plane_key", env)).toBeNull();
  });

  it("moving a user key into the provisioned field fails to decrypt", async () => {
    const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: k() });
    const env = await sealPcpKey(cfg, USER, "control_plane_key", PCP);
    expect(await openPcpKey(cfg, USER, "provisioned_control_plane_key", env)).toBeNull();
  });

  it("tampered ciphertext fails to decrypt", async () => {
    const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: k() });
    const parts = (await sealPcpKey(cfg, USER, "control_plane_key", PCP)).split(".");
    const ct = parts[3];
    parts[3] = (ct[0] === "A" ? "B" : "A") + ct.slice(1);
    expect(await openPcpKey(cfg, USER, "control_plane_key", parts.join("."))).toBeNull();
  });

  it("a missing key fails closed: no seal, status unset", async () => {
    const cfg = await loadPcpKeyConfig({});
    expect(cfg.status).toBe("unset");
    await expect(sealPcpKey(cfg, USER, "control_plane_key", PCP)).rejects.toBeInstanceOf(PcpKeyUnavailableError);
  });

  it("a short or non-base64 key fails closed", async () => {
    for (const bad of [randomBytes(16).toString("base64"), randomBytes(33).toString("base64"), "not base64 !!"]) {
      const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: bad });
      expect(cfg.status).toBe("invalid");
      await expect(sealPcpKey(cfg, USER, "control_plane_key", PCP)).rejects.toBeInstanceOf(PcpKeyUnavailableError);
    }
  });

  it("an envelope cannot be opened with no key", async () => {
    const good = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: k() });
    const env = await sealPcpKey(good, USER, "control_plane_key", PCP);
    expect(await openPcpKey(await loadPcpKeyConfig({}), USER, "control_plane_key", env)).toBeNull();
  });

  it("rotation: the previous key still opens and flags a re-seal; the current does not", async () => {
    const oldK = k();
    const newK = k();
    const old = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: oldK });
    const env = await sealPcpKey(old, USER, "control_plane_key", PCP);
    const rotated = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: newK, PCP_KEY_ENCRYPTION_KEY_PREVIOUS: oldK });
    expect(await openPcpKey(rotated, USER, "control_plane_key", env)).toEqual({ plaintext: PCP, needsRewrap: true });
    // Without the previous key the old envelope is unreadable.
    const noPrev = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: newK });
    expect(await openPcpKey(noPrev, USER, "control_plane_key", env)).toBeNull();
  });

  it("a previous key with no current key is a misconfiguration", async () => {
    expect((await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY_PREVIOUS: k() })).status).toBe("invalid");
  });
});

describe("scripts/pcp-key-encrypt-rows.mjs", () => {
  it("its envelope opens with the Worker code (the two formats stay in step)", async () => {
    const key = k();
    const entry = (await importKey(key))!;
    const env = await seal(entry, USER, "control_plane_key", PCP);
    const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: key });
    expect((await openPcpKey(cfg, USER, "control_plane_key", env))?.plaintext).toBe(PCP);
    // And the other way: a Worker envelope is recognised as current by the script.
    const wenv = await sealPcpKey(cfg, USER, "control_plane_key", PCP);
    const row = JSON.stringify({ control_plane_key_enc: wenv });
    expect((await sealRow(row, USER, entry, null, { rewrap: true })).next).toBeNull();
  });

  it("seals a plain key and leaves other fields alone", async () => {
    const key = k();
    const entry = (await importKey(key))!;
    const out = await sealRow(JSON.stringify({ gateway_id: "gw", control_plane_key: PCP }), USER, entry, null);
    expect(out.sealed).toBe(1);
    const next = JSON.parse(out.next!);
    expect(next.gateway_id).toBe("gw");
    expect(next.control_plane_key).toBeUndefined();
    const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: key });
    expect((await openPcpKey(cfg, USER, "control_plane_key", next.control_plane_key_enc))?.plaintext).toBe(PCP);
  });

  it("rewrap moves an old-key envelope to the current key only with --rewrap", async () => {
    const oldKey = k();
    const newKey = k();
    const oldE = (await importKey(oldKey))!;
    const newE = (await importKey(newKey))!;
    const row = JSON.stringify({ control_plane_key_enc: await seal(oldE, USER, "control_plane_key", PCP) });
    expect((await sealRow(row, USER, newE, oldE)).next).toBeNull();
    const out = await sealRow(row, USER, newE, oldE, { rewrap: true });
    expect(out.rewrapped).toBe(1);
    const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: newKey });
    const opened = await openPcpKey(cfg, USER, "control_plane_key", JSON.parse(out.next!).control_plane_key_enc);
    expect(opened).toEqual({ plaintext: PCP, needsRewrap: false });
  });
});

// A small in-memory stand-in for the D1 REST seam. It reads the SQL shapes the script issues
// (it is NOT SQLite), so the convergence tests prove the script's loop, and the SQL text is
// pinned by the shape checks below.
function fakeD1(rows: Map<string, string>) {
  const log: string[] = [];
  return {
    log,
    rows,
    async query(_db: string, sql: string, params: unknown[] = []) {
      log.push(sql);
      const tags = (params as string[]).filter((p) => typeof p === "string" && p.startsWith('%_enc":"pcpk1.'));
      if (sql.startsWith("SELECT user_email")) {
        const lim = Number(params[params.length - 1]);
        const after = String(params[params.length - 2]);
        const like = tags[0]?.slice(1, -1);
        const hits = [...rows]
          .filter(([id, j]) => id > after && (j.includes('"control_plane_key":') || (like && j.includes(like))))
          .sort((x, y) => (x[0] < y[0] ? -1 : 1))
          .slice(0, lim);
        return { results: hits.map(([user_email, prefs_json]) => ({ user_email, prefs_json })) };
      }
      if (sql.startsWith("UPDATE")) {
        const [next, id, was] = params as string[];
        if (rows.get(id) !== was) return { results: [], meta: { changes: 0 } };
        rows.set(id, next);
        return { results: [], meta: { changes: 1 } };
      }
      const all = [...rows.values()];
      let n: number;
      if (sql.includes("REPLACE(")) {
        n = all.filter((j) => (params as string[]).reduce((acc, t) => acc.split(t).join(""), j).includes('_enc":"pcpk1.')).length;
      } else if (sql.includes("prefs_json LIKE ? OR") || (sql.includes("prefs_json LIKE ?") && !sql.includes("pcpk1.%'"))) {
        n = all.filter((j) => tags.some((t) => j.includes(t.slice(1, -1)))).length;
      } else if (sql.includes("pcpk1.%'")) {
        n = all.filter((j) => j.includes('_enc":"pcpk1.')).length;
      } else {
        n = all.filter((j) => j.includes('"control_plane_key":')).length;
      }
      return { results: [{ n }] };
    },
  };
}

describe("scripts/pcp-key-encrypt-rows.mjs run()", () => {
  it("seals plain rows with a compare-and-set, counts a conflict, prints no values, and honours --dry-run", async () => {
    const key = k();
    const rows = new Map<string, string>([
      ["u1", JSON.stringify({ control_plane_key: PCP })],
      ["u2", JSON.stringify({ control_plane_key: PCP })],
      ["u3", JSON.stringify({ gateway_id: "x" })],
    ]);
    const api = fakeD1(rows);
    const realQuery = api.query.bind(api);
    api.query = async (db, sql, params = []) => {
      if (sql.startsWith("UPDATE") && params[1] === "u2") return { results: [], meta: { changes: 0 } }; // raced
      return realQuery(db, sql, params);
    };
    const r = await run(api, parseArgs(["--d1", "db"]), { current: key });
    expect(r.counts).toMatchObject({ examined: 2, sealed: 1, conflicts: 1, remaining: 1 });
    expect(r.code).toBe(1);
    expect(JSON.stringify(r)).not.toContain("A".repeat(20));
    expect(rows.get("u1")).not.toContain(PCP);
    const before = new Map(rows);
    await run(api, parseArgs(["--d1", "db", "--dry-run"]), { current: key });
    expect(rows).toEqual(before);
    expect((await run(api, parseArgs(["--d1", "db"]), {})).code).toBe(2);
  });

  it("F1: --rewrap with more old-kid rows than --limit exits 1 until a later run finishes them, and converges", async () => {
    const oldK = k();
    const newK = k();
    const oldE = (await importKey(oldK))!;
    const rows = new Map<string, string>();
    for (let i = 0; i < 250; i++) {
      const id = `u${String(i).padStart(4, "0")}`;
      rows.set(id, JSON.stringify({ control_plane_key_enc: await seal(oldE, id, "control_plane_key", PCP) }));
    }
    const api = fakeD1(rows);
    const opts = parseArgs(["--d1", "db", "--rewrap", "--limit", "100"]);
    const codes: number[] = [];
    const left: number[] = [];
    for (let pass = 0; pass < 6; pass++) {
      const r = await run(api, opts, { current: newK, previous: oldK });
      codes.push(r.code);
      left.push(r.counts.remaining_old_kid);
      if (r.code === 0) break;
    }
    expect(codes).toEqual([1, 1, 0]);
    expect(left).toEqual([150, 50, 0]);
    // Every row now opens under the new key only.
    const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: newK });
    for (const [id, j] of rows) {
      expect((await openPcpKey(cfg, id, "control_plane_key", JSON.parse(j).control_plane_key_enc))?.plaintext).toBe(PCP);
    }
  });

  it("a row unreadable under both keys does not stop later rows, and keeps the exit non-zero", async () => {
    const oldK = k();
    const newK = k();
    const thirdK = k();
    const oldE = (await importKey(oldK))!;
    const thirdE = (await importKey(thirdK))!;
    const rows = new Map<string, string>([
      ["a", JSON.stringify({ control_plane_key_enc: await seal(thirdE, "a", "control_plane_key", PCP) })],
      ["b", JSON.stringify({ control_plane_key_enc: await seal(oldE, "b", "control_plane_key", PCP) })],
    ]);
    const r = await run(fakeD1(rows), parseArgs(["--d1", "db", "--rewrap"]), { current: newK, previous: oldK });
    expect(r.counts).toMatchObject({ rewrapped: 1, remaining_old_kid: 0, unreadable_rows: 1 });
    expect(r.code).toBe(1);
  });

  it("F3: refuses to write when the database holds sealed rows and none is under the given key", async () => {
    const real = (await importKey(k()))!;
    const rows = new Map<string, string>([
      ["u1", JSON.stringify({ control_plane_key_enc: await seal(real, "u1", "control_plane_key", PCP) })],
      ["u2", JSON.stringify({ control_plane_key: PCP })],
    ]);
    const before = new Map(rows);
    const r = await run(fakeD1(rows), parseArgs(["--d1", "db"]), { current: k() });
    expect(r.code).toBe(2);
    expect(r.refusal).toMatch(/not the deployed key/);
    expect(rows).toEqual(before);
  });

  it("N1: a cf_aig_token containing pcpk1. is not an envelope (no refusal, no exit 1)", async () => {
    const trap = JSON.stringify({ cf_aig_token: 'x"_enc":"pcpk1.zz.' + "pcpk1.deadbeef.a.b" });
    // Only the trap row: nothing to seal, nothing unreadable, and no refusal.
    const only = await run(fakeD1(new Map([["u1", trap]])), parseArgs(["--d1", "db", "--rewrap"]), { current: k(), previous: k() });
    expect(only.code).toBe(0);
    expect(only.counts.unreadable_rows).toBe(0);
    // With a real plain row beside it: sealed, exit 0.
    const rows = new Map([["u1", trap], ["u2", JSON.stringify({ control_plane_key: PCP })]]);
    const r = await run(fakeD1(rows), parseArgs(["--d1", "db"]), { current: k() });
    expect(r.code).toBe(0);
    expect(r.counts.sealed).toBe(1);
  });

  it("prints the kid it derived, and it matches the Worker's", async () => {
    const key = k();
    const r = await run(fakeD1(new Map()), parseArgs(["--d1", "db"]), { current: key });
    const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: key });
    expect(r.kid).toBe(cfg.current!.kid);
    expect(r.code).toBe(0);
  });
});

describe("F3: the script refuses what the Worker refuses", () => {
  const good = randomBytes(32).toString("base64");
  const cases = [
    good,
    ` ${good} `,
    `"${good}"`,
    `'${good}'`,
    good.replace(/=+$/, ""),
    good + "=",
    good.slice(0, 10) + " " + good.slice(10),
    good.slice(0, 10) + "\n" + good.slice(10),
    good.slice(0, 20) + "=" + good.slice(21),
    good.slice(0, -1) + "!",
    good.slice(0, 43),
    randomBytes(16).toString("base64"),
    "",
  ];
  it("anything the script accepts, the Worker accepts with the same 32 bytes", async () => {
    for (const c of cases) {
      const s = strictB64(c);
      const cfg = await loadPcpKeyConfig({ PCP_KEY_ENCRYPTION_KEY: c });
      if (s && s.length === 32) {
        expect(cfg.status, JSON.stringify(c)).toBe("ok");
        expect(cfg.current?.kid).toBe((await importKey(c))!.kid);
      }
    }
  });
  it("control: it refuses the dirty ones the Buffer decoder let through", async () => {
    expect(strictB64(`"${good}"`)).toBeNull();
    expect(strictB64(good.slice(0, 10) + " " + good.slice(10))).toBeNull();
    expect(strictB64(good.slice(0, -1) + "!")).toBeNull();
    expect(strictB64(good.slice(0, 20) + "=" + good.slice(21))).toBeNull();
    expect(strictB64(good)?.length).toBe(32);
    await expect(importKey(`"${good}"`)).rejects.toThrow();
  });
});
