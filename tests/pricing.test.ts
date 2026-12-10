// prism#258: chat cost estimate. Pins the arithmetic (integer micro-USD, one
// rounding step, no float drift), the null-not-zero rules, the input checks
// (ernst S1-3) and the control-plane header source (S1-2).
import { describe, expect, it } from "vitest";
import { MODELS } from "../src/models";
import {
  MAX_PLANE_MICRO_USD,
  MAX_PRICED_TOKENS,
  PRICED_AT,
  TIER_200K,
  chatCostUsd,
  costMicroUsd,
  mediaCostUsd,
  mediaPrice,
  microToUsd,
  planeCostUsd,
  px,
} from "../src/pricing";

const byId = (id: string) => MODELS.find((m) => m.id === id)!;

describe("costMicroUsd arithmetic", () => {
  const sonnet46 = px(3_000_000, 15_000_000); // $3 in, $15 out per 1M

  it("0 tokens costs 0 (a priced model, a real count of zero)", () => {
    expect(costMicroUsd(sonnet46, 0, 0)).toBe(0);
    expect(chatCostUsd(sonnet46, 0, 0)).toBe(0);
  });

  it("1 token at the lowest catalog rate rounds UP to 1 micro-USD, never down to 0", () => {
    const rates = MODELS.filter((m) => m.pricing).flatMap((m) => [m.pricing!.in_micro_per_mtok, m.pricing!.out_micro_per_mtok]);
    const lowest = Math.min(...rates.filter((r) => r > 0));
    expect(lowest).toBe(17_000); // granite-4.0-h-micro input, $0.017 per 1M
    expect(costMicroUsd(px(lowest, lowest), 1, 0)).toBe(1);
    expect(costMicroUsd(px(lowest, lowest), 0, 1)).toBe(1);
    expect(chatCostUsd(px(lowest, lowest), 1, 0)).toBe(0.000001);
  });

  it("a known figure: 1000 in + 500 out on $3/$15 is 10500 micro-USD = $0.0105", () => {
    expect(costMicroUsd(sonnet46, 1000, 500)).toBe(10_500);
    expect(chatCostUsd(sonnet46, 1000, 500)).toBe(0.0105);
  });

  it("rounds once, up, on the TOTAL (not per side)", () => {
    // 3 in at 293000/M = 0.879 micro; 7 out at 2253000/M = 15.771 micro. Per-side
    // round-up would give 1 + 16 = 17; one round on the total 16.65 gives 17 too,
    // so also pin a case where the two differ: 1 in + 1 out at 400000/M each is
    // 0.4 + 0.4 = 0.8 total -> 1, while per-side round-up would give 2.
    expect(costMicroUsd(px(293_000, 2_253_000), 3, 7)).toBe(17);
    expect(costMicroUsd(px(400_000, 400_000), 1, 1)).toBe(1);
  });

  it("a case that breaks naive float math is exact here", () => {
    // $0.10 + $0.20 per 1M, one million tokens each: 0.1 + 0.2 is 0.30000000000000004 in floats.
    expect(0.1 + 0.2).not.toBe(0.3); // the instrument: the naive path really does drift
    expect(costMicroUsd(px(100_000, 200_000), 1_000_000, 1_000_000)).toBe(300_000);
    expect(chatCostUsd(px(100_000, 200_000), 1_000_000, 1_000_000)).toBe(0.3);
  });

  it("the largest priced input stays exact in integer math", () => {
    const p = px(180_000_000, 180_000_000); // $180 per 1M, the highest catalog rate
    expect(costMicroUsd(p, MAX_PRICED_TOKENS, MAX_PRICED_TOKENS)).toBe(3_600_000_000);
  });

  it("microToUsd is one division", () => {
    expect(microToUsd(1)).toBe(0.000001);
    expect(microToUsd(1_234)).toBe(0.001234);
  });
});

describe("null, never 0 (S1-5) and input checks (S1-3)", () => {
  const p = px(3_000_000, 15_000_000);

  it("unpriced model gives null", () => {
    expect(costMicroUsd(undefined, 10, 10)).toBeNull();
    expect(chatCostUsd(undefined, 10, 10)).toBeNull();
  });

  it("a missing count on either side gives null", () => {
    expect(chatCostUsd(p, null, 5)).toBeNull();
    expect(chatCostUsd(p, 5, null)).toBeNull();
    expect(chatCostUsd(p, undefined, undefined)).toBeNull();
  });

  it("strings, negatives, floats, NaN, Infinity and over-cap values give null", () => {
    for (const bad of ["12", -1, 1.5, NaN, Infinity, -Infinity, MAX_PRICED_TOKENS + 1, Number.MAX_SAFE_INTEGER + 2, {}, true]) {
      expect(chatCostUsd(p, bad, 5)).toBeNull();
      expect(chatCostUsd(p, 5, bad)).toBeNull();
    }
    expect(chatCostUsd(p, MAX_PRICED_TOKENS, MAX_PRICED_TOKENS)).not.toBeNull(); // the cap itself is allowed
  });

  it("a corrupt rate gives null, not NaN", () => {
    expect(chatCostUsd({ ...p, in_micro_per_mtok: NaN }, 1, 1)).toBeNull();
    expect(chatCostUsd({ ...p, out_micro_per_mtok: -5 }, 1, 1)).toBeNull();
    expect(chatCostUsd({ ...p, in_micro_per_mtok: 1.5 }, 1, 1)).toBeNull();
  });

  it("a long-context prompt on a tiered model gives null, not a base-tier guess", () => {
    const tiered = px(2_000_000, 6_000_000, TIER_200K);
    expect(chatCostUsd(tiered, TIER_200K, 10)).not.toBeNull();
    expect(chatCostUsd(tiered, TIER_200K + 1, 10)).toBeNull();
  });

  it("chatCostUsd never throws, whatever it is handed", () => {
    expect(() => chatCostUsd({} as never, 1, 1)).not.toThrow();
    expect(() => chatCostUsd(null as never, 1n as never, 1)).not.toThrow();
  });
});

describe("planeCostUsd (S1-2): the plane's charge, from its header", () => {
  const h = (o: Record<string, string>) => new Headers(o);

  it("metered true with an integer micro-USD header is the cost", () => {
    expect(planeCostUsd(h({ "prism-metered": "true", "prism-usage-micro-usd": "1234" }))).toBe(0.001234);
    expect(planeCostUsd(h({ "prism-metered": "true", "prism-usage-micro-usd": "0" }))).toBe(0);
  });

  it("metered false, absent, or malformed is null, not 0", () => {
    expect(planeCostUsd(h({ "prism-metered": "false", "prism-usage-micro-usd": "0" }))).toBeNull();
    expect(planeCostUsd(h({ "prism-usage-micro-usd": "1234" }))).toBeNull(); // no metered flag
    expect(planeCostUsd(h({ "prism-metered": "true" }))).toBeNull(); // no amount
    expect(planeCostUsd(h({}))).toBeNull();
    for (const bad of ["", "-5", "1.5", "1e3", "abc", "12 34", "99999999999"]) {
      expect(planeCostUsd(h({ "prism-metered": "true", "prism-usage-micro-usd": bad }))).toBeNull();
    }
    expect(planeCostUsd(h({ "prism-metered": "true", "prism-usage-micro-usd": String(MAX_PLANE_MICRO_USD + 1) }))).toBeNull();
    expect(planeCostUsd(h({ "prism-metered": "true", "prism-usage-micro-usd": String(MAX_PLANE_MICRO_USD) }))).toBe(1000);
  });
});

describe("catalog pricing (S1-6)", () => {
  const chat = MODELS.filter((m) => m.type === "chat");

  it("every priced entry has integer rates and a priced_at date; only chat entries carry pricing", () => {
    for (const m of MODELS.filter((x) => x.pricing)) {
      expect(m.type, m.id).toBe("chat");
      expect(Number.isSafeInteger(m.pricing!.in_micro_per_mtok), m.id).toBe(true);
      expect(Number.isSafeInteger(m.pricing!.out_micro_per_mtok), m.id).toBe(true);
      expect(m.pricing!.priced_at, m.id).toBe(PRICED_AT);
      expect(m.pricing!.priced_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(chat.every((m) => m.pricing)).toBe(true); // every chat model was priced from its Cloudflare page
  });

  it("spot checks against the Cloudflare model pages read on priced_at", () => {
    expect(byId("anthropic/claude-opus-5.5").pricing).toMatchObject({ in_micro_per_mtok: 4_000_000, out_micro_per_mtok: 20_000_000 });
    expect(byId("@cf/meta/llama-3.2-11b-vision-instruct").pricing).toMatchObject({ in_micro_per_mtok: 48_500, out_micro_per_mtok: 676_000 });
    expect(byId("openai/o4-mini").pricing).toMatchObject({ in_micro_per_mtok: 1_100_000, out_micro_per_mtok: 4_400_000 });
    expect(byId("xai/grok-4.7").pricing).toMatchObject({ in_micro_per_mtok: 2_000_000, out_micro_per_mtok: 6_000_000, max_in_tokens: TIER_200K });
  });

  it("non-chat entries are unpriced here (image, video and speech cost is prism#261)", () => {
    expect(MODELS.filter((m) => m.type !== "chat").every((m) => m.pricing === undefined)).toBe(true);
  });
});

describe("media cost estimates", () => {
  it("uses the requested duration, flat output rates, and Unicode character counts", () => {
    expect(mediaCostUsd(mediaPrice("second", 90_000), 5)).toBe(0.45);
    expect(mediaCostUsd(mediaPrice("second", 100_000), "8s")).toBe(0.8);
    expect(mediaCostUsd(mediaPrice("output", 150_000))).toBe(0.15);
    expect(mediaCostUsd(mediaPrice("character", 30), "a😀")).toBe(0.00006);
    expect(mediaCostUsd(mediaPrice("second", 90_000), "unknown")).toBeNull();
    expect(mediaCostUsd(undefined, 5)).toBeNull();
  });
});
