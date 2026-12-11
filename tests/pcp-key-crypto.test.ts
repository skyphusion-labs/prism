// prism#281 (ernst D8): the envelope for pcp_ keys at rest, and the one-shot sealing script.
import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { loadPcpKeyConfig, openPcpKey, sealPcpKey, PcpKeyUnavailableError } from "../src/pcp-key-crypto";
import { importKey, parseArgs, run, sealRow, seal } from "../scripts/pcp-key-encrypt-rows.mjs";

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

  it("run: seals rows with a compare-and-set, counts a conflict, prints no values, and is bounded", async () => {
    const key = k();
    const rows = new Map<string, string>([
      ["u1", JSON.stringify({ control_plane_key: PCP })],
      ["u2", JSON.stringify({ control_plane_key: PCP })],
      ["u3", JSON.stringify({ gateway_id: "x" })],
    ]);
    const api = {
      async query(_db: string, sql: string, params: unknown[] = []) {
        if (sql.startsWith("SELECT user_email")) {
          const after = String(params[0]);
          const lim = Number(params[1]);
          const hits = [...rows].filter(([id, j]) => id > after && j.includes('"control_plane_key":')).sort().slice(0, lim);
          return { results: hits.map(([user_email, prefs_json]) => ({ user_email, prefs_json })) };
        }
        if (sql.startsWith("UPDATE")) {
          const [next, id, was] = params as string[];
          if (id === "u2") return { results: [], meta: { changes: 0 } }; // raced
          if (rows.get(id) !== was) return { results: [], meta: { changes: 0 } };
          rows.set(id, next);
          return { results: [], meta: { changes: 1 } };
        }
        const n = [...rows.values()].filter((j) => j.includes('"control_plane_key":')).length;
        return { results: [{ n }] };
      },
    };
    const r = await run(api, parseArgs(["--d1", "db"]), { current: key });
    expect(r.counts).toMatchObject({ examined: 2, sealed: 1, conflicts: 1, remaining: 1 });
    expect(r.code).toBe(1);
    expect(JSON.stringify(r)).not.toContain("A".repeat(20));
    expect(rows.get("u1")).not.toContain(PCP);
    // Dry run writes nothing.
    const before = new Map(rows);
    await run(api, parseArgs(["--d1", "db", "--dry-run"]), { current: key });
    expect(rows).toEqual(before);
    // No key: refused.
    expect((await run(api, parseArgs(["--d1", "db"]), {})).code).toBe(2);
  });
});
