// Catalog pins for the 2026-12 catalog refresh.
//
// Why: Cloudflare retired 24 Workers AI models on 2026-11-20. Requests to them
// fail with HTTP 410 and error 5028. These pins keep a retired id from coming
// back into the picker, and keep the new entries on a dispatcher that serves
// them.

import { describe, it, expect } from "vitest";
import { MODELS, OPENAI_COMPAT_CHAT_PROVIDERS } from "../src/models";
import { DEFAULT_COMPACT_MODEL } from "../src/routes/conversations";
import { buildGenParams } from "../src/longrun-params";

const byId = (id: string) => MODELS.find((m) => m.id === id);

// The CF changelog 2026-11-05 "Planned model deprecations on Workers AI" list.
const RETIRED_2026_11_20 = [
  "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b",
  "@cf/nvidia/nemotron-3-120b-a12b",
  "@cf/deepseek-ai/deepseek-v4-pro-0813",
  "@cf/deepseek-ai/deepseek-v4-flash-0731",
  "@cf/qwen/qwq-32b",
  "@cf/qwen/qwen3-30b-a3b-fp8",
  "@cf/moonshotai/kimi-k2.6",
  "@cf/moonshotai/kimi-k2.7-code",
  "@cf/zai-org/glm-5.2",
  "@cf/zai-org/glm-5.3-flash",
  "@cf/meta-llama/llama-2-7b-chat-hf-lora",
  "@cf/google/gemma-2b-it-lora",
  "@cf/google/gemma-7b-it-lora",
  "@cf/meta/llama-3.1-8b-instruct-fp8",
  "@cf/meta/llama-3.2-1b-instruct",
  "@cf/meta/llama-3.2-3b-instruct",
  "@cf/myshell-ai/melotts",
  "@cf/stabilityai/stable-diffusion-xl-base-1.0",
  "@cf/runwayml/stable-diffusion-v1-5-inpainting",
  "@cf/bytedance/stable-diffusion-xl-lightning",
  "@cf/lykon/dreamshaper-8-lcm",
  "@cf/openai/whisper-tiny-en",
  "@cf/llava-hf/llava-1.5-7b-hf",
  "@cf/google/embeddinggemma-300m",
];

describe("2026-12 catalog refresh", () => {
  it("carries no model that Cloudflare retired on 2026-11-20", () => {
    for (const id of RETIRED_2026_11_20) expect(byId(id), id).toBeUndefined();
  });

  it("has no duplicate ids", () => {
    const ids = MODELS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("compacts with a live catalog chat model by default", () => {
    const m = byId(DEFAULT_COMPACT_MODEL);
    expect(m?.type).toBe("chat");
    expect(m?.provider).toBeUndefined(); // Workers AI, no Unified Billing spend
  });

  it("puts new dotted Claude ids on the binding path", () => {
    for (const id of [
      "anthropic/claude-fable-5.2",
      "anthropic/claude-opus-5.5",
      "anthropic/claude-sonnet-5.5",
      "anthropic/claude-haiku-5.5",
    ]) {
      const m = byId(id);
      expect(m?.provider, id).toBe("anthropic");
      expect(m?.binding, id).toBe(true);
      expect(m?.streaming, id).toBe(true);
    }
  });

  it("puts grok-4.7 on the xAI binding path", () => {
    expect(byId("xai/grok-4.7")?.binding).toBe(true);
  });

  it("routes new third-party chat providers through the OpenAI-compatible path", () => {
    for (const id of ["alibaba/qwen3.8-max", "deepseek/deepseek-v4-pro", "minimax/m3", "moonshotai/kimi-k3.1-pro"]) {
      const m = byId(id);
      expect(m?.type, id).toBe("chat");
      expect(OPENAI_COMPAT_CHAT_PROVIDERS.has(m!.provider!), id).toBe(true);
      expect(m?.capabilities, id).toEqual([]);
    }
  });

  it("keeps GPT-6 ids on Chat Completions (no Responses flag)", () => {
    for (const id of ["openai/gpt-6.2-astra", "openai/gpt-6.2-sol", "openai/gpt-6.1-terra", "openai/gpt-6-luna"]) {
      expect(byId(id)?.api, id).toBeUndefined();
    }
  });

  it("adds the Workers AI replacements CF recommends", () => {
    for (const id of [
      "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
      "@cf/zai-org/glm-5.3",
      "@cf/qwen/qwen3.8-27b",
      "@cf/google/gemma-4-26b-a4b-it",
    ]) {
      const m = byId(id);
      expect(m?.type, id).toBe("chat");
      expect(m?.provider, id).toBeUndefined();
    }
  });

  it("sends Seedance 2.5 image-to-video the Seedance 2.0 shape", () => {
    const p25 = buildGenParams("video", { prompt: "pan", imageUrl: "https://x/i.png", modelId: "bytedance/seedance-2.5" });
    const p20 = buildGenParams("video", { prompt: "pan", imageUrl: "https://x/i.png", modelId: "bytedance/seedance-2.0" });
    expect(p25).toEqual(p20);
    expect(p25.image).toBe("https://x/i.png");
  });
});
