// Chat cost estimate (prism#258, Part of prism#251 Sprint 1).
//
// DISPLAY ONLY. cost_usd is never an input to a limit, a charge, or a quota.
// It is an ESTIMATE of what a chat turn cost at the model's published list
// rate, not a bill:
//   - Rates are copied by hand from each model's Cloudflare model page and go
//     stale. `priced_at` on every entry says when they were read.
//   - The cached-input rate is NOT applied: no stream parser reads a cached
//     token count yet, so every input token is priced at the full input rate.
//   - Gemini thinking tokens are left out of the output count upstream
//     (src/output-extract.ts), so a thinking turn is under-counted.
//   - Some models have a long-context tier. Only the base tier is priced, and
//     only when the prompt is at or under `max_in_tokens`; above it the cost
//     is null (unknown), never a base-tier guess.
//   - On the control-plane path the plane's own charge is used instead (see
//     planeCostUsd). In BYOK mode the user's Cloudflare bill is the truth.
//
// Rates are INTEGER micro-USD per 1M tokens ($1.00 per 1M = 1_000_000). Cost is
// integer math with ONE rounding step, UP on the total (as the plane does,
// prism-control-plane src/meter.ts), done in BigInt so no float is ever in the
// arithmetic. The result is converted to USD once, by a single division.
//
// Null is not zero. Zero means free and exists only for a real zero rate. An
// unpriced model, a missing or unsafe token count, a non-chat row and a failed
// row all give null.

/** Date the rates in src/models.ts were read from the Cloudflare model pages. */
export const PRICED_AT = "2026-12-04";

/** Largest token count on either side that we will price (10M). Above it: null. */
export const MAX_PRICED_TOKENS = 10_000_000;

/** Largest plane charge we will show, micro-USD ($1000). Above it: null. */
export const MAX_PLANE_MICRO_USD = 1_000_000_000;

/** Base-tier ceilings for models with a long-context tier. */
export const TIER_200K = 200_000;
export const TIER_512K = 512_000;
/** The model page names a short and a long tier but not the boundary: price only below a conservative 128k. */
export const TIER_UNSTATED = 128_000;

export interface ModelPricing {
  /** Input rate, integer micro-USD per 1M tokens. */
  in_micro_per_mtok: number;
  /** Output rate, integer micro-USD per 1M tokens. */
  out_micro_per_mtok: number;
  /** Date the rate was read from the model page (YYYY-MM-DD). */
  priced_at: string;
  /** Base tier only: when the prompt has more tokens than this, cost is null. */
  max_in_tokens?: number;
}

/** Catalog helper: integer micro-USD per 1M tokens, stamped with PRICED_AT. */
export function px(inMicro: number, outMicro: number, maxInTokens?: number): ModelPricing {
  const p: ModelPricing = { in_micro_per_mtok: inMicro, out_micro_per_mtok: outMicro, priced_at: PRICED_AT };
  if (maxInTokens !== undefined) p.max_in_tokens = maxInTokens;
  return p;
}

function isCount(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= MAX_PRICED_TOKENS;
}

function isRate(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

/**
 * Cost in integer micro-USD, or null when it cannot be priced honestly.
 * Both counts must be safe non-negative integers at or under MAX_PRICED_TOKENS.
 */
export function costMicroUsd(
  pricing: ModelPricing | undefined,
  tokensIn: unknown,
  tokensOut: unknown,
): number | null {
  if (!pricing) return null;
  if (!isCount(tokensIn) || !isCount(tokensOut)) return null;
  if (!isRate(pricing.in_micro_per_mtok) || !isRate(pricing.out_micro_per_mtok)) return null;
  if (pricing.max_in_tokens !== undefined && tokensIn > pricing.max_in_tokens) return null;
  const total =
    BigInt(tokensIn) * BigInt(pricing.in_micro_per_mtok) +
    BigInt(tokensOut) * BigInt(pricing.out_micro_per_mtok);
  const micro = (total + 999_999n) / 1_000_000n; // one rounding step, up
  return Number(micro);
}

export interface MediaPricing {
  unit: "output" | "second" | "character";
  micro_usd_per_unit: number;
  priced_at: string;
}

export function mediaPrice(unit: MediaPricing["unit"], microUsd: number): MediaPricing {
  return { unit, micro_usd_per_unit: microUsd, priced_at: "2026-12-06" };
}

/** A display estimate for one successful invocation. Rates match the dispatched request shape. */
export function mediaCostUsd(pricing: MediaPricing | undefined, input?: number | string): number | null {
  if (!pricing || !Number.isSafeInteger(pricing.micro_usd_per_unit) || pricing.micro_usd_per_unit < 0) {
    return null;
  }
  let units: number;
  if (pricing.unit === "output") {
    units = 1;
  } else if (pricing.unit === "character" && typeof input === "string") {
    units = Array.from(input).length;
  } else if (pricing.unit === "second") {
    units = typeof input === "number" ? input
      : typeof input === "string" && /^\d+s$/.test(input) ? Number(input.slice(0, -1)) : NaN;
  } else {
    return null;
  }
  const microUsd = units * pricing.micro_usd_per_unit;
  return Number.isSafeInteger(microUsd) && Number.isSafeInteger(units) && units > 0
    ? microToUsd(microUsd)
    : null;
}

/** Integer micro-USD to USD: one division, so the value prints as a clean 6-decimal figure. */
export function microToUsd(micro: number): number {
  return micro / 1_000_000;
}

/**
 * Catalog-priced USD for a chat turn, or null. Never throws: a pricing error
 * must not fail the chat write, so any fault becomes null.
 */
export function chatCostUsd(
  pricing: ModelPricing | undefined,
  tokensIn: unknown,
  tokensOut: unknown,
): number | null {
  try {
    const micro = costMicroUsd(pricing, tokensIn, tokensOut);
    return micro === null ? null : microToUsd(micro);
  } catch {
    return null;
  }
}

/**
 * Control-plane path: the plane already charged the user and says how much in
 * `prism-usage-micro-usd`, with `prism-metered: true`. That figure is the cost.
 * If the plane did not meter the request, or the header is absent or malformed,
 * the cost is null. Never the playground list price: operator overrides,
 * rounding and later reconcile make the two differ.
 */
export function planeCostUsd(headers: Headers): number | null {
  try {
    if ((headers.get("prism-metered") ?? "").trim().toLowerCase() !== "true") return null;
    const raw = (headers.get("prism-usage-micro-usd") ?? "").trim();
    if (!/^\d{1,10}$/.test(raw)) return null;
    const micro = Number(raw);
    if (!Number.isSafeInteger(micro) || micro > MAX_PLANE_MICRO_USD) return null;
    return microToUsd(micro);
  } catch {
    return null;
  }
}
