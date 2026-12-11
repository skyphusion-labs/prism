// Signup bot check: Cloudflare Turnstile, verified server side (prism#280,
// Part of prism#251 Sprint 3, ernst findings 12 / D2 / D7).
//
// Turnstile is the host's own platform, so it adds no third party. A self-host
// may leave it unconfigured and signup then works without it; a hosted
// instance that wants provisioning (prism#263) calls botCheckConfigured() and
// refuses to call the plane unless it reads true.
//
// FAIL CLOSED. When the check is configured, anything short of a clean
// siteverify answer means no user row: a missing token, a network error, a
// non-2xx or unparseable reply, success:false, a wrong hostname, a wrong
// action. When only ONE of the two settings is present (site key without the
// secret, or the reverse) the deployment is misconfigured; that is refused,
// never read as "off", because a misspelled secret name must not silently turn
// the check off on the hosted instance.

import type { Env } from "./env";

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
/** The action the signup widget is rendered with and siteverify must echo. */
export const SIGNUP_ACTION = "signup";
/** Upper bound on a token we will forward. Turnstile tokens are under 2048 chars. */
export const TOKEN_MAX_LENGTH = 2048;
const VERIFY_TIMEOUT_MS = 5000;

export type BotCheckMode = "off" | "on" | "misconfigured";

function present(v: string | undefined): boolean {
  return typeof v === "string" && v.trim().length > 0;
}

export function botCheckMode(env: Env): BotCheckMode {
  const secret = present(env.TURNSTILE_SECRET_KEY);
  const site = present(env.TURNSTILE_SITE_KEY);
  if (secret && site) return "on";
  if (!secret && !site) return "off";
  return "misconfigured";
}

/**
 * True only when BOTH the Turnstile secret and the site key are set. The one
 * gate that provisioning code (prism#263) must require before it calls the
 * control plane: "off" and "misconfigured" both read false.
 */
export function botCheckConfigured(env: Env): boolean {
  return botCheckMode(env) === "on";
}

export type BotCheckResult =
  | { ok: true }
  | { ok: false; reason: "missing_token" | "unavailable" | "rejected" | "hostname" | "action" };

interface SiteverifyReply {
  success?: unknown;
  hostname?: unknown;
  action?: unknown;
}

/**
 * Verify a Turnstile token with siteverify. `hostname` is the host the widget
 * was served from (the request's own host); a token minted for another host or
 * another action is refused.
 */
export async function verifyTurnstile(
  env: Env,
  token: unknown,
  hostname: string,
  action: string = SIGNUP_ACTION,
): Promise<BotCheckResult> {
  if (typeof token !== "string" || token.length === 0 || token.length > TOKEN_MAX_LENGTH) {
    return { ok: false, reason: "missing_token" };
  }
  let reply: SiteverifyReply;
  try {
    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: (env.TURNSTILE_SECRET_KEY ?? "").trim(), response: token }),
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, reason: "unavailable" };
    reply = (await res.json()) as SiteverifyReply;
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (!reply || typeof reply !== "object" || reply.success !== true) {
    return { ok: false, reason: "rejected" };
  }
  if (typeof reply.hostname !== "string" || reply.hostname.toLowerCase() !== hostname.toLowerCase()) {
    return { ok: false, reason: "hostname" };
  }
  if (reply.action !== action) return { ok: false, reason: "action" };
  return { ok: true };
}
