// Model catalog.
//
// Extracted from src/index.ts for navigability. This file is the single
// authoritative list of models the worker exposes; adding or removing
// entries here flows automatically to GET /api/models and the frontend
// model picker.
//
// Each entry's `id` is the routing key. The worker's dispatch logic uses
// the `provider` field (defaulting to "workers-ai") to pick a code path.
// The `type` field controls which dispatcher runs (chat / image / tts /
// video / stt / music). The `capabilities` array is mostly UI-driven (vision
// toggles the attach affordance for vision-capable chat models). The
// `streaming` flag opts chat models in to POST /api/chat/stream.
//
// Catalog conventions for adding a new model:
//   - Use the upstream's canonical ID for the prefix
//     (anthropic/, xai/, openai/, google/, @cf/<vendor>/, etc.)
//   - Keep labels clean: do NOT put billing markers like "BYOK" or "needs CF
//     credits" in the label (they were removed in v0.111.0)
//   - Set streaming: true if the model can stream and your provider's
//     stream parser handles it (Anthropic, xAI, OpenAI, Google, Workers AI
//     are all covered)

import { mediaPrice, type MediaPricing, px, TIER_200K, TIER_512K, TIER_UNSTATED, type ModelPricing } from "./pricing";

// "voice" = conversational/streaming STT (a live WebSocket session, not a
// one-shot request like "stt"); handled out of /api/chat via /api/stt/stream.
export type ModelType = "chat" | "image" | "tts" | "video" | "stt" | "music" | "voice";
export type Provider =
  | "workers-ai"
  | "anthropic"
  | "xai"
  | "google"
  | "openai"
  | "bytedance"
  | "minimax"
  | "runwayml"
  | "alibaba"
  | "pixverse"
  | "vidu"
  | "recraft"
  | "moonshotai"
  | "deepseek";

// 2026-12 refresh: third-party Unified Billing chat providers whose Cloudflare catalog
// request format is Chat Completions ({ messages } in, OpenAI-compatible SSE
// out). They share one dispatch path: env.AI.run with { messages } for
// POST /api/chat, and callOpenAIStream for POST /api/chat/stream. A provider
// here must list "Chat Completions" under "Request formats" on its CF model
// page. alibaba and minimax also carry video/music entries; this set only
// governs type "chat".
export const OPENAI_COMPAT_CHAT_PROVIDERS: ReadonlySet<Provider> = new Set<Provider>([
  "moonshotai",
  "alibaba",
  "deepseek",
  "minimax",
]);

export interface ModelEntry {
  id: string;
  label: string;
  group: string;
  type: ModelType;
  // "vision" = accepts image input in chat; "image-input" = image-to-video
  // source image required (e.g. alibaba/hh1-i2v, v0.21.5).
  capabilities: Array<"vision" | "image-input">;
  provider?: Provider; // defaults to "workers-ai" when omitted
  // v0.13.0: when true, the model can be invoked via POST /api/chat/stream
  // (server-sent events). Covers Anthropic, Workers AI, xAI, OpenAI, and
  // Google. Chat models only - irrelevant for image/tts/video/stt/music types.
  streaming?: boolean;
  // v0.169.0 / v0.170.0: when true, dispatch through the env.AI.run binding
  // (the new CF Unified Billing catalog surface) instead of the legacy AI
  // Gateway provider-fetch path. Used when the frozen legacy allowlist would
  // forward an unknown id keyless (provider 401). See anthropic.ts / xai.ts.
  binding?: boolean;
  // v0.173.0: OpenAI request surface. Default (omitted) is Chat Completions
  // ({ messages }). "responses" uses the Responses API ({ input, instructions,
  // max_output_tokens }) for models that only ship that format (gpt-5.6-*,
  // gpt-5.5-pro). See src/providers/openai.ts.
  api?: "responses";
  // prism#258: chat only. Integer micro-USD per 1M tokens, read from the model's
  // Cloudflare page on pricing.priced_at. Absent = unpriced = cost_usd null.
  // An ESTIMATE for display; see src/pricing.ts for its limits.
  pricing?: ModelPricing;
  mediaPricing?: MediaPricing;
}

export const MODELS: ModelEntry[] = [
  // ---- Chat (text generation) ----
  // Anthropic (Unified Billing via cf-aig-authorization, routed through AI Gateway)
  // v0.13.0: streaming: true makes these eligible for POST /api/chat/stream.
  // v0.165.0 catalog refresh (#81): Claude 5 family added.
  // v0.169.0 (#169): claude-fable-5 re-added via the env.AI.run binding
  // (binding: true). CF moved new-model onboarding to the Unified Billing
  // catalog surface; the legacy AI Gateway anthropic allowlist is frozen and
  // forwards this id keyless (provider 401, surfaced as a 502). The binding
  // path injects credentials. Dispatch lives in src/providers/anthropic.ts.
  // 2026-12 catalog refresh: Claude 5.x family. New CF Unified Billing ids use
  // the dotted CF form (anthropic/claude-opus-5.5), so they need binding: true
  // (the binding path passes the full CF id; the legacy path strips the prefix
  // and sends Anthropic's native name).
  { id: "anthropic/claude-fable-5.2",                   label: "Claude Fable 5.2 (Anthropic)",         group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, binding: true, pricing: px(8000000, 40000000) },
  { id: "anthropic/claude-opus-5.5",                    label: "Claude Opus 5.5 (Anthropic)",          group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, binding: true, pricing: px(4000000, 20000000) },
  { id: "anthropic/claude-sonnet-5.5",                  label: "Claude Sonnet 5.5 (Anthropic)",        group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, binding: true, pricing: px(2000000, 10000000) },
  { id: "anthropic/claude-haiku-5.5",                   label: "Claude Haiku 5.5 (Anthropic)",         group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, binding: true, pricing: px(100000, 500000, TIER_UNSTATED) },
  { id: "anthropic/claude-fable-5",                     label: "Claude Fable 5 (Anthropic)",           group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, binding: true, pricing: px(10000000, 50000000) },
  { id: "anthropic/claude-sonnet-5",                    label: "Claude Sonnet 5 (Anthropic)",          group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, pricing: px(2000000, 10000000) },
  // v0.170.0: Claude Opus 5 (near-Fable intelligence, lower price). New CF
  // Unified Billing onboarding; binding path required (legacy allowlist frozen).
  { id: "anthropic/claude-opus-5",                      label: "Claude Opus 5 (Anthropic)",            group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, binding: true, pricing: px(5000000, 25000000) },
  { id: "anthropic/claude-opus-4-8",                    label: "Claude Opus 4.8 (Anthropic)",          group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, pricing: px(5000000, 25000000) },
  { id: "anthropic/claude-opus-4-7",                    label: "Claude Opus 4.7 (Anthropic)",          group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, pricing: px(5000000, 25000000) },
  { id: "anthropic/claude-opus-4-6",                    label: "Claude Opus 4.6 (Anthropic)",          group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, pricing: px(5000000, 25000000) },
  { id: "anthropic/claude-sonnet-4-6",                  label: "Claude Sonnet 4.6 (Anthropic)",        group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, pricing: px(3000000, 15000000) },
  { id: "anthropic/claude-haiku-4-5",                   label: "Claude Haiku 4.5 (Anthropic)",         group: "Chat \u00b7 Anthropic", type: "chat", capabilities: ["vision"], provider: "anthropic", streaming: true, pricing: px(1000000, 5000000) },

  // xAI / Grok (Unified Billing via cf-aig-authorization, routed through AI Gateway)
  // v0.170.0: grok-4.5 re-added via env.AI.run binding (binding: true). CF docs
  // now list it on the Unified Billing catalog with working env.AI.run examples;
  // legacy gateway allowlist remains frozen for new ids.
  // 2026-12 refresh: grok-4.7 (Chat Completions on the CF catalog); binding path, as grok-4.5.
  { id: "xai/grok-4.7",                                 label: "Grok 4.7 (xAI)",                       group: "Chat \u00b7 xAI",       type: "chat", capabilities: ["vision"], provider: "xai", streaming: true, binding: true, pricing: px(2000000, 6000000, TIER_200K) },
  { id: "xai/grok-4.5",                                 label: "Grok 4.5 (xAI)",                       group: "Chat \u00b7 xAI",       type: "chat", capabilities: ["vision"], provider: "xai", streaming: true, binding: true, pricing: px(2000000, 6000000, TIER_200K) },
  { id: "xai/grok-4.3",                                 label: "Grok 4.3 (xAI)",                       group: "Chat \u00b7 xAI",       type: "chat", capabilities: ["vision"], provider: "xai", streaming: true, pricing: px(1250000, 2500000) },
  { id: "xai/grok-4.20-multi-agent-0309",               label: "Grok 4.20 Multi-Agent (xAI)",          group: "Chat \u00b7 xAI",       type: "chat", capabilities: ["vision"], provider: "xai", streaming: true, pricing: px(2000000, 6000000) },
  { id: "xai/grok-4.20-0309-reasoning",                 label: "Grok 4.20 Reasoning (xAI)",            group: "Chat \u00b7 xAI",       type: "chat", capabilities: ["vision"], provider: "xai", streaming: true, pricing: px(2000000, 6000000) },
  // blocked (v0.169.0): xai/grok-build-0.1 is absent from the new CF Unified
  // Billing catalog, and the legacy AI Gateway allowlist is frozen (forwards
  // unknown ids keyless -> provider 401). Re-add when
  // env.AI.run("xai/grok-build-0.1") resolves, not when a docs page updates.

  // Frontier
  // v0.171.0: Kimi K3 is third-party Unified Billing (moonshotai/*), not Workers
  // AI (@cf/moonshotai/*). Chat Completions via env.AI.run; stream reuses the
  // OpenAI-compatible SSE path (callOpenAIStream). Vision claimed upstream;
  // multimodal-in through the proxy is unsmoked, so caps stay empty like OpenAI.
  { id: "moonshotai/kimi-k3",                           label: "Kimi K3 (Moonshot, 1M ctx)",  group: "Chat \u00b7 Frontier", type: "chat", capabilities: [], provider: "moonshotai", streaming: true, pricing: px(3000000, 15000000) },
  { id: "moonshotai/kimi-k3.1-pro",                     label: "Kimi K3.1 Pro (Moonshot, 1M ctx)", group: "Chat \u00b7 Frontier", type: "chat", capabilities: [], provider: "moonshotai", streaming: true, pricing: px(2000000, 10000000) },
  // 2026-12 refresh: more Chat Completions providers on OPENAI_COMPAT_CHAT_PROVIDERS.
  // Caps stay empty: multimodal-in through the proxy is unsmoked (K3 convention).
  { id: "alibaba/qwen3.8-max",                          label: "Qwen 3.8 Max (Alibaba)",       group: "Chat \u00b7 Frontier", type: "chat", capabilities: [], provider: "alibaba", streaming: true, pricing: px(2000000, 6000000) },
  { id: "deepseek/deepseek-v4-pro",                     label: "DeepSeek V4 Pro (DeepSeek)",   group: "Chat \u00b7 Frontier", type: "chat", capabilities: [], provider: "deepseek", streaming: true, pricing: px(1740000, 3480000) },
  { id: "minimax/m3",                                   label: "MiniMax M3 (1M ctx)",          group: "Chat \u00b7 Frontier", type: "chat", capabilities: [], provider: "minimax", streaming: true, pricing: px(300000, 1200000, TIER_512K) },
  // 2026-12 refresh: Workers AI replacements CF recommends for the models it retired on
  // 2026-11-20 (HTTP 410, error 5028): deepseek-v4.1-flash and glm-5.3 for
  // frontier needs, qwen3.8-27b (and gemma-4, below) for smaller needs.
  { id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",     label: "DeepSeek V4.1 Flash (1M ctx, vision)", group: "Chat \u00b7 Frontier", type: "chat", capabilities: ["vision"], streaming: true, pricing: px(300000, 1200000) },
  { id: "@cf/zai-org/glm-5.3",                          label: "GLM-5.3 (Z.AI, agentic coding)", group: "Chat \u00b7 Frontier", type: "chat", capabilities: [], streaming: true, pricing: px(1400000, 4400000) },
  { id: "@cf/thinkingmachines/inkling-2-small",         label: "Inkling 2 Small (Thinking Machines, vision)", group: "Chat \u00b7 Frontier", type: "chat", capabilities: ["vision"], streaming: true, pricing: px(300000, 1000000) },
  { id: "@cf/openai/gpt-oss-120b",                      label: "GPT-OSS 120B (reasoning)",     group: "Chat \u00b7 Frontier", type: "chat", capabilities: [], streaming: true, pricing: px(350000, 750000) },
  { id: "@cf/meta/llama-4-scout-17b-16e-instruct",      label: "Llama 4 Scout (MoE, vision)",  group: "Chat \u00b7 Frontier", type: "chat", capabilities: ["vision"], streaming: true, pricing: px(270000, 850000) },
  { id: "@cf/google/gemma-4-26b-a4b-it",                label: "Gemma 4 26B (vision)",         group: "Chat \u00b7 Frontier", type: "chat", capabilities: ["vision"], streaming: true, pricing: px(100000, 300000) },
  // OpenAI open weights
  { id: "@cf/openai/gpt-oss-20b",                       label: "GPT-OSS 20B",                  group: "Chat \u00b7 OpenAI",   type: "chat", capabilities: [], streaming: true, pricing: px(200000, 300000) },
  // OpenAI proxied via AI Gateway unified billing (v0.21.0; streaming added
  // v0.21.1). Routed through env.AI.run("openai/<model>", { messages }) on the
  // generic chat path; extractOutput handles both the chat-completions
  // ({choices}) and Responses API ({output[].content[]}) shapes. streaming: true
  // uses callOpenAIStream + interpretOpenAISSEFrame (which tolerates both the
  // OpenAI-native delta and CF-normalized flat frame shapes); confirmed live
  // against gpt-5.5 in v0.21.1, including token-usage on the final frame.
  // capabilities is empty: multimodal-in through the proxied binding is
  // unverified, so the attach affordance stays off.
  { id: "openai/gpt-5.5",                               label: "GPT-5.5 (OpenAI)",          group: "Chat \u00b7 OpenAI",   type: "chat", capabilities: [], provider: "openai", streaming: true, pricing: px(5000000, 30000000) },
  // 2026-12 refresh: GPT-6 generation. The CF pages list Chat Completions and Responses,
  // so the default Chat Completions path applies (no api flag).
  { id: "openai/gpt-6.2-astra",                         label: "GPT-6.2 Astra (OpenAI)",    group: "Chat \u00b7 OpenAI",   type: "chat", capabilities: [], provider: "openai", streaming: true, pricing: px(8000000, 40000000, TIER_UNSTATED) },
  { id: "openai/gpt-6.2-sol",                           label: "GPT-6.2 Sol (OpenAI)",      group: "Chat \u00b7 OpenAI",   type: "chat", capabilities: [], provider: "openai", streaming: true, pricing: px(2000000, 10000000, TIER_UNSTATED) },
  { id: "openai/gpt-6.1-terra",                         label: "GPT-6.1 Terra (OpenAI)",    group: "Chat \u00b7 OpenAI",   type: "chat", capabilities: [], provider: "openai", streaming: true, pricing: px(1000000, 5000000, TIER_UNSTATED) },
  { id: "openai/gpt-6-luna",                            label: "GPT-6 Luna (OpenAI)",       group: "Chat \u00b7 OpenAI",   type: "chat", capabilities: [], provider: "openai", streaming: true, pricing: px(100000, 500000, TIER_UNSTATED) },
  // v0.173.0: Responses API only (not Chat Completions). Flagged api:"responses".
  { id: "openai/gpt-5.5-pro",                           label: "GPT-5.5 Pro (OpenAI, Responses)", group: "Chat \u00b7 OpenAI", type: "chat", capabilities: [], provider: "openai", streaming: true, api: "responses", pricing: px(30000000, 180000000) },
  { id: "openai/gpt-5.6-sol",                           label: "GPT-5.6 Sol (OpenAI, Responses)", group: "Chat \u00b7 OpenAI", type: "chat", capabilities: [], provider: "openai", streaming: true, api: "responses", pricing: px(5000000, 30000000, TIER_UNSTATED) },
  { id: "openai/gpt-5.6-terra",                         label: "GPT-5.6 Terra (OpenAI, Responses)", group: "Chat \u00b7 OpenAI", type: "chat", capabilities: [], provider: "openai", streaming: true, api: "responses", pricing: px(2000000, 12000000, TIER_UNSTATED) },
  { id: "openai/gpt-5.6-luna",                          label: "GPT-5.6 Luna (OpenAI, Responses)", group: "Chat \u00b7 OpenAI", type: "chat", capabilities: [], provider: "openai", streaming: true, api: "responses", pricing: px(200000, 1200000, TIER_UNSTATED) },
  { id: "openai/gpt-5.4",                               label: "GPT-5.4 (OpenAI)",          group: "Chat \u00b7 OpenAI",   type: "chat", capabilities: [], provider: "openai", streaming: true, pricing: px(2500000, 15000000) },
  { id: "openai/gpt-5.4-mini",                          label: "GPT-5.4 mini (OpenAI)",     group: "Chat \u00b7 OpenAI",   type: "chat", capabilities: [], provider: "openai", streaming: true, pricing: px(750000, 4500000) },
  { id: "openai/o4-mini",                               label: "o4-mini (OpenAI, reasoning)", group: "Chat \u00b7 OpenAI", type: "chat", capabilities: [], provider: "openai", streaming: true, pricing: px(1100000, 4400000) },
  // Meta
  { id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",     label: "Llama 3.3 70B (fp8)",          group: "Chat \u00b7 Meta",     type: "chat", capabilities: [], streaming: true, pricing: px(293000, 2253000) },
  { id: "@cf/meta/llama-3.2-11b-vision-instruct",       label: "Llama 3.2 11B (vision)",       group: "Chat \u00b7 Meta",     type: "chat", capabilities: ["vision"], streaming: true, pricing: px(48500, 676000) },
  // Qwen
  { id: "@cf/qwen/qwen2.5-coder-32b-instruct",          label: "Qwen2.5 Coder 32B",            group: "Chat \u00b7 Qwen",     type: "chat", capabilities: [], streaming: true, pricing: px(660000, 1000000) },
  { id: "@cf/qwen/qwen3.8-27b",                         label: "Qwen 3.8 27B (vision)",        group: "Chat \u00b7 Qwen",     type: "chat", capabilities: ["vision"], streaming: true, pricing: px(450000, 3200000) },
  // Other
  { id: "@cf/mistralai/mistral-small-3.1-24b-instruct", label: "Mistral Small 3.1 (vision)",   group: "Chat \u00b7 Other",    type: "chat", capabilities: ["vision"], streaming: true, pricing: px(351000, 555000) },
  { id: "@cf/zai-org/glm-4.7-flash",                    label: "GLM-4.7 Flash (Z.AI, 100+ lang)", group: "Chat \u00b7 Other", type: "chat", capabilities: [], streaming: true, pricing: px(60500, 400000) },
  { id: "@cf/aisingapore/gemma-sea-lion-v4-27b-it",     label: "SEA-LION v4 27B (SE Asian langs)", group: "Chat \u00b7 Other", type: "chat", capabilities: [], streaming: true, pricing: px(351000, 555000) },
  // Gemini proxied via Unified Billing (v0.21.3; streaming v0.21.4). NOT
  // OpenAI-shaped: native contents/candidates format, transformed by
  // src/providers/google.ts. Streaming via callGeminiStream +
  // interpretGeminiSSEFrame, with a dual-mode delta reconciler (handles
  // incremental or cumulative chunks). Text-only (multimodal vision deferred).
  { id: "google/gemini-3.1-pro",                        label: "Gemini 3.1 Pro (Google)", group: "Chat \u00b7 Google",   type: "chat", capabilities: [], provider: "google", streaming: true, pricing: px(2000000, 12000000, TIER_200K) },
  { id: "google/gemini-3.5-flash",                      label: "Gemini 3.5 Flash (Google)", group: "Chat \u00b7 Google",   type: "chat", capabilities: [], provider: "google", streaming: true, pricing: px(1500000, 9000000) },
  // v0.170.0: newer Flash tier; same Generate Content / google dispatcher path.
  { id: "google/gemini-3.6-flash",                      label: "Gemini 3.6 Flash (Google)", group: "Chat \u00b7 Google",   type: "chat", capabilities: [], provider: "google", streaming: true, pricing: px(1500000, 7500000) },
  // 2026-12 refresh: same native contents/candidates shape as 3.6 (verified on the CF
  // model pages), so the google dispatcher covers them.
  { id: "google/gemini-3.8-flash",                      label: "Gemini 3.8 Flash (Google)", group: "Chat \u00b7 Google",   type: "chat", capabilities: [], provider: "google", streaming: true, pricing: px(750000, 3750000) },
  { id: "google/gemini-4-argon",                        label: "Gemini 4 Argon (Google, frontier)", group: "Chat \u00b7 Google", type: "chat", capabilities: [], provider: "google", streaming: true, pricing: px(4000000, 20000000) },
  { id: "google/gemini-4-carbon",                       label: "Gemini 4 Carbon (Google, reasoning)", group: "Chat \u00b7 Google", type: "chat", capabilities: [], provider: "google", streaming: true, pricing: px(4000000, 20000000) },
  { id: "google/gemini-4-neon",                         label: "Gemini 4 Neon (Google)",    group: "Chat \u00b7 Google",   type: "chat", capabilities: [], provider: "google", streaming: true, pricing: px(3000000, 15000000) },
  { id: "google/gemini-4-hydrogen",                     label: "Gemini 4 Hydrogen (Google, fast)", group: "Chat \u00b7 Google", type: "chat", capabilities: [], provider: "google", streaming: true, pricing: px(1500000, 7500000) },
  // @cf/google/gemma-3-12b-it removed v0.165.0: marked Deprecated on the
  // Workers AI model list; gemma-4-26b-a4b-it (above) is the current Gemma.
  { id: "@cf/ibm-granite/granite-4.0-h-micro",          label: "Granite 4.0 Micro (IBM)",      group: "Chat \u00b7 Other",    type: "chat", capabilities: [], streaming: true, pricing: px(17000, 112000) },
  // @hf/nousresearch/hermes-2-pro-mistral-7b removed v0.165.0: marked
  // Deprecated (and Beta) on the Workers AI model list.

  // ---- Image generation ----
  // Google proxied (Unified Billing): URL-returning, different schema from the
  // @cf models; handled by the provider:"google" branch in runImage (v0.21.2).
  { id: "google/nano-banana-pro",                       label: "Nano Banana Pro (Google)",   group: "Image Gen",            type: "image", capabilities: [], provider: "google" },
  // v0.165.0 catalog refresh (#81): newer Google image models, same URL-returning
  // proxied path as nano-banana-pro.
  { id: "google/nano-banana-2",                         label: "Nano Banana 2 (Google)",     group: "Image Gen",            type: "image", capabilities: [], provider: "google" },
  // v0.172.0: fast/cheap Nano Banana sibling; same google proxied image path.
  { id: "google/nano-banana-2-lite",                    label: "Nano Banana 2 Lite (Google)", group: "Image Gen",            type: "image", capabilities: [], provider: "google" },
  // 2026-12 refresh: same { prompt, output_format: "png" } schema; google image path.
  { id: "google/nano-banana-2.1",                       label: "Nano Banana 2.1 (Google)",   group: "Image Gen",            type: "image", capabilities: [], provider: "google" },
  { id: "google/imagen-4",                              label: "Imagen 4 (Google)",          group: "Image Gen",            type: "image", capabilities: [], provider: "google" },
  // gpt-image-1.5 (v0.22.0). Opaque on CF proxy by default ({ prompt, quality,
  // size }; proxy 7003-rejects background/output_format). Optional OPENAI_API_KEY
  // BYOK (restored v0.174.0 after prism#93 / v0.166.0) for transparent PNG.
  { id: "openai/gpt-image-1.5",                         label: "GPT Image 1.5 (OpenAI)",     group: "Image Gen", type: "image", capabilities: [], provider: "openai" },
  // gpt-image-2 (v0.165.0): same opaque-proxy / optional transparent BYOK split.
  { id: "openai/gpt-image-2",                           label: "GPT Image 2 (OpenAI)",       group: "Image Gen", type: "image", capabilities: [], provider: "openai" },
  // recraftv4 is opaque and art-directed. Strong text rendering; returns webp.
  // buildProxiedImageParams sends bare { prompt } (v0.174.1+); V4/V4.1 reject
  // legacy style enums and V4.1 Pro rejects 1024x1024.
  { id: "recraft/recraftv4",                            label: "Recraft V4 (art-directed, opaque)", group: "Image Gen", type: "image", capabilities: [], provider: "recraft", mediaPricing: mediaPrice("output", 40_000) },
  // v0.172.0: standard-res V4.1 (pro is 2048px+); same recraft dispatcher.
  { id: "recraft/recraftv4-1",                          label: "Recraft V4.1 (art-directed, opaque)", group: "Image Gen", type: "image", capabilities: [], provider: "recraft", mediaPricing: mediaPrice("output", 35_000) },
  { id: "recraft/recraftv4-1-pro",                      label: "Recraft V4.1 Pro (art-directed, opaque)", group: "Image Gen", type: "image", capabilities: [], provider: "recraft", mediaPricing: mediaPrice("output", 210_000) },
  // 2026-12 refresh: fast/cheap V4.1 raster; bare { prompt }, recraft path.
  { id: "recraft/recraftv4-1-flash",                    label: "Recraft V4.1 Flash (fast, opaque)", group: "Image Gen", type: "image", capabilities: [], provider: "recraft" },
  // v0.171.0: xAI / ByteDance image via buildProxiedImageParams +
  // extractProxiedImageAsset. Seedream: result.images[]; Grok Imagine:
  // b64_json (ZDR) or URL, normalized by extractProxiedImageAsset.
  { id: "xai/grok-imagine-image",                       label: "Grok Imagine Image (xAI)",     group: "Image Gen", type: "image", capabilities: [], provider: "xai", mediaPricing: mediaPrice("output", 20_000) },
  // v0.172.0: higher-fidelity Grok Imagine sibling; same xai image path.
  { id: "xai/grok-imagine-image-quality",               label: "Grok Imagine Image Quality (xAI)", group: "Image Gen", type: "image", capabilities: [], provider: "xai", mediaPricing: mediaPrice("output", 50_000) },
  // 2026-12 refresh: accepts response_format b64_json, as its siblings; xai image path.
  { id: "xai/grok-imagine-image-2.0",                   label: "Grok Imagine Image 2.0 (xAI)", group: "Image Gen", type: "image", capabilities: [], provider: "xai" },
  { id: "bytedance/seedream-5-pro",                     label: "Seedream 5 Pro (ByteDance)",   group: "Image Gen", type: "image", capabilities: [], provider: "bytedance", mediaPricing: mediaPrice("output", 45_000) },
  // v0.172.0: lighter/faster Seedream; same bytedance image path (images[]).
  { id: "bytedance/seedream-5-lite",                    label: "Seedream 5 Lite (ByteDance)",  group: "Image Gen", type: "image", capabilities: [], provider: "bytedance", mediaPricing: mediaPrice("output", 35_000) },
  // 2026-12 refresh: same bare { prompt } shape; bytedance image path.
  { id: "bytedance/seedream-5.5",                       label: "Seedream 5.5 (ByteDance)",     group: "Image Gen", type: "image", capabilities: [], provider: "bytedance" },
  { id: "@cf/black-forest-labs/flux-2-klein-9b",        label: "FLUX 2 Klein 9B (frontier)",   group: "Image Gen",            type: "image", capabilities: [] },
  { id: "@cf/black-forest-labs/flux-2-klein-4b",        label: "FLUX 2 Klein 4B (faster)",     group: "Image Gen",            type: "image", capabilities: [] },
  { id: "@cf/black-forest-labs/flux-2-dev",             label: "FLUX 2 Dev (multi-reference)", group: "Image Gen",            type: "image", capabilities: [] },
  { id: "@cf/black-forest-labs/flux-1-schnell",         label: "FLUX-1 schnell (fast)",        group: "Image Gen",            type: "image", capabilities: [] },
  { id: "@cf/leonardo/lucid-origin",                    label: "Lucid Origin (Leonardo)",      group: "Image Gen",            type: "image", capabilities: [] },
  { id: "@cf/leonardo/phoenix-1.0",                     label: "Phoenix 1.0 (Leonardo)",       group: "Image Gen",            type: "image", capabilities: [] },

  // ---- Text-to-speech ----
  { id: "@cf/deepgram/aura-2-en",                       label: "Aura-2 English (Deepgram)",    group: "TTS",                  type: "tts",   capabilities: [], mediaPricing: mediaPrice("character", 30) },
  { id: "@cf/deepgram/aura-2-es",                       label: "Aura-2 Spanish (Deepgram)",    group: "TTS",                  type: "tts",   capabilities: [], mediaPricing: mediaPrice("character", 30) },

  // ---- Speech-to-text ----
  // Attach an audio file, pick a model, get the transcript. Audio file is
  // required; everything else (prompt, system prompt) is ignored. Whisper and
  // Deepgram have different input/output contracts; runStt adapts per model.
  { id: "@cf/openai/whisper-large-v3-turbo",            label: "Whisper Large v3 Turbo (best)", group: "Speech-to-text",      type: "stt",   capabilities: [] },
  { id: "@cf/openai/whisper",                           label: "Whisper (general purpose)",    group: "Speech-to-text",       type: "stt",   capabilities: [] },
  { id: "@cf/deepgram/nova-3",                          label: "Deepgram Nova-3 (accurate)",   group: "Speech-to-text",       type: "stt",   capabilities: [] },
  // @cf/deepgram/flux is websocket-only (error 8006 over the request/response
  // binding), so it is NOT a one-shot "stt" model. It is a live "voice" session:
  // selecting it opens the mic streamer (/api/stt/stream), not the /api/chat
  // composer. type "voice" is special-cased on both the routing and UI sides.
  { id: "@cf/deepgram/flux",                            label: "Deepgram Flux (live mic)",     group: "Speech-to-text",       type: "voice", capabilities: [], provider: "workers-ai" },

  // ---- Music generation (Unified Billing only) ----
  { id: "minimax/music-2.6",                            label: "MiniMax Music 2.6", group: "Music Gen",     type: "music", capabilities: [], provider: "minimax", mediaPricing: mediaPrice("output", 150_000) },

  // ---- Video generation (Cloudflare Unified Billing via env.AI.run) ----
  // All routed through env.AI.run("provider/model", ...) - CF handles auth and
  // billing. Includes xAI Grok Imagine Video (v0.164.0: moved off BYOK).
  { id: "google/veo-3.1",                               label: "Veo 3.1 (Google)",               group: "Video Gen", type: "video", capabilities: [], provider: "google", mediaPricing: mediaPrice("second", 400_000) },
  { id: "google/veo-3.1-fast",                          label: "Veo 3.1 Fast (Google)",          group: "Video Gen", type: "video", capabilities: [], provider: "google", mediaPricing: mediaPrice("second", 100_000) },
  // google/veo-3 and google/veo-3-fast: CF returns 7010 deprecated
  // ("use google/veo-3.1-fast instead"); removed from catalog 2026-08-04.
  // 2026-12 refresh: Seedance 2.5 shares the 2.0 i2v schema (image, integer duration,
  // resolution, aspect_ratio, fps 24); see imageToVideoParams.
  { id: "bytedance/seedance-2.5",                       label: "Seedance 2.5 (ByteDance)",       group: "Video Gen", type: "video", capabilities: ["image-input"], provider: "bytedance" },
  { id: "bytedance/seedance-2.0",                       label: "Seedance 2.0 (ByteDance)",       group: "Video Gen", type: "video", capabilities: ["image-input"], provider: "bytedance", mediaPricing: mediaPrice("second", 150_000) },
  { id: "bytedance/seedance-2.0-fast",                  label: "Seedance 2.0 Fast (ByteDance)",  group: "Video Gen", type: "video", capabilities: ["image-input"], provider: "bytedance", mediaPricing: mediaPrice("second", 120_000) },
  // v0.170.0: compact/cost-efficient Seedance sibling; same t2v/i2v param shape.
  { id: "bytedance/seedance-2.0-mini",                  label: "Seedance 2.0 Mini (ByteDance)",  group: "Video Gen", type: "video", capabilities: ["image-input"], provider: "bytedance", mediaPricing: mediaPrice("second", 90_000) },
  { id: "minimax/hailuo-2.3",                           label: "Hailuo 2.3 (MiniMax)",           group: "Video Gen", type: "video", capabilities: ["image-input"], provider: "minimax" },
  { id: "minimax/hailuo-2.3-fast",                      label: "Hailuo 2.3 Fast (MiniMax)",      group: "Video Gen", type: "video", capabilities: ["image-input"], provider: "minimax" },
  { id: "xai/grok-imagine-video",                       label: "Grok Imagine Video (xAI)",                   group: "Video Gen", type: "video", capabilities: [], provider: "xai" },
  // v0.165.0: CF gateway id keeps the -preview suffix (xAI's own docs list it
  // as grok-imagine-video-1.5); we route via the gateway, so use CF's id.
  { id: "xai/grok-imagine-video-1.5-preview",           label: "Grok Imagine Video 1.5 (xAI, preview)",      group: "Video Gen", type: "video", capabilities: [], provider: "xai" },
  { id: "runwayml/gen-4.5",                             label: "Gen-4.5 (RunwayML)",             group: "Video Gen", type: "video", capabilities: ["image-input"], provider: "runwayml", mediaPricing: mediaPrice("second", 120_000) },
  { id: "alibaba/hh1-t2v",                              label: "HappyHorse 1.0 T2V (Alibaba)", group: "Video Gen", type: "video", capabilities: [], provider: "alibaba" },
  // Image-to-video (v0.21.5): requires a source image. Flagged "image-input";
  // runVideo requires body.image_url, and buildGenParams sends the i2v shape.
  { id: "alibaba/hh1-i2v",                              label: "HappyHorse 1.0 I2V (Alibaba, image-to-video)", group: "Video Gen", type: "video", capabilities: ["image-input"], provider: "alibaba", mediaPricing: mediaPrice("second", 140_000) },
  // v0.165.0 catalog refresh (#81): HappyHorse 1.1 siblings + Wan 2.7 i2v. The
  // i2v pair uses the same { image, resolution, duration } schema as hh1-i2v
  // (verified against the CF model pages), so buildGenParams' alibaba/default
  // shape covers them. hh1.1-r2v (reference-to-video) is deferred: it needs
  // reference-input plumbing the worker does not have.
  { id: "alibaba/hh1.1-t2v",                            label: "HappyHorse 1.1 T2V (Alibaba)", group: "Video Gen", type: "video", capabilities: [], provider: "alibaba" },
  { id: "alibaba/hh1.1-i2v",                            label: "HappyHorse 1.1 I2V (Alibaba, image-to-video)", group: "Video Gen", type: "video", capabilities: ["image-input"], provider: "alibaba", mediaPricing: mediaPrice("second", 140_000) },
  { id: "alibaba/wan-2.7-i2v",                          label: "Wan 2.7 I2V (Alibaba, image-to-video)", group: "Video Gen", type: "video", capabilities: ["image-input"], provider: "alibaba", mediaPricing: mediaPrice("second", 100_000) },
  { id: "pixverse/v6",                                  label: "PixVerse v6",                   group: "Video Gen", type: "video", capabilities: [], provider: "pixverse" },
  { id: "pixverse/v5.6",                                label: "PixVerse v5.6",                 group: "Video Gen", type: "video", capabilities: [], provider: "pixverse" },
  { id: "vidu/q3-pro",                                  label: "Vidu Q3 Pro",                   group: "Video Gen", type: "video", capabilities: [], provider: "vidu" },
  { id: "vidu/q3-turbo",                                label: "Vidu Q3 Turbo",                 group: "Video Gen", type: "video", capabilities: [], provider: "vidu" },
];
