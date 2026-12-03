# Model catalog audit

## 2026-12-03 refresh

Sources, read live on 2026-12-03:

- Unified catalog: https://developers.cloudflare.com/ai/models/ (324 models, Workers AI and third-party)
- Workers AI catalog: https://developers.cloudflare.com/workers-ai/models/ (76 models)
- Each model page (`.../index.md`) for the model id, the `Deprecated` / `Beta` tags, and "Request formats"
- CF changelog 2026-11-05, "Planned model deprecations on Workers AI"

Verdict: 13 catalog entries were dead (HTTP 410, error 5028, since 2026-11-20). The compact default was one of them. Removed 13, added 27. Net 93 -> 107.

### Removed (CF retired 2026-11-20)

| Id | CF replacement |
|---|---|
| `@cf/deepseek-ai/deepseek-r1-distill-qwen-32b`, `@cf/nvidia/nemotron-3-120b-a12b`, `@cf/qwen/qwq-32b`, `@cf/qwen/qwen3-30b-a3b-fp8`, `@cf/moonshotai/kimi-k2.6`, `@cf/moonshotai/kimi-k2.7-code`, `@cf/zai-org/glm-5.2` | `@cf/deepseek-ai/deepseek-v4.1-flash-1017`, `@cf/zai-org/glm-5.3` (frontier) |
| `@cf/meta/llama-3.2-1b-instruct`, `@cf/meta/llama-3.2-3b-instruct` | `@cf/google/gemma-4-26b-a4b-it`, `@cf/qwen/qwen3.8-27b` (small) |
| `@cf/stabilityai/stable-diffusion-xl-base-1.0`, `@cf/lykon/dreamshaper-8-lcm` | `@cf/black-forest-labs/flux-2-klein-9b` (in catalog) |
| `@cf/myshell-ai/melotts` | `@cf/deepgram/aura-2-en` (in catalog) |
| `@cf/openai/whisper-tiny-en` | `@cf/deepgram/nova-3` (in catalog) |

### Added (data-only, or one shared-path line)

See the `## Unreleased` entry in `CHANGELOG.md` for the list. Rules applied:

- Anthropic and xAI ids new on the CF catalog take the dotted CF form and `binding: true`.
- OpenAI ids that list "Chat Completions" take the default path. Responses-only ids take `api: "responses"` (none new this round).
- Google chat ids were checked for the native `contents` usage shape.
- Third-party chat providers that list "Chat Completions" join `OPENAI_COMPAT_CHAT_PROVIDERS`.
- Image ids were checked against the fields `buildProxiedImageParams` sends for their provider.
- Curation: only the newest model of each tier. Skipped `claude-fable-5.1` (5.2 is newer), `grok-4.6` (4.7), `gpt-6-sol` and `gpt-6.1-sol` (6.2), `gpt-6-astra` (6.2), `kimi-k3.1-pro-highspeed`.

### Deferred (needs new dispatch code, or fails curation)

| Upstream | Why |
|---|---|
| TTS: `elevenlabs/*`, `inworld/*`, `minimax/speech-*`, `openai/tts-1*`, `google/gemini-3.8-flash-tts`, `xai/grok-tts` | `runTts` covers Workers AI Aura only. TTS fell to 2 English/Spanish voices when MeloTTS retired. Highest-value follow-up. |
| STT: `assemblyai/universal-3.5-pro`, `elevenlabs/scribe-v3`, `openai/gpt-4o-transcribe`, `xai/grok-stt` | `runStt` covers Workers AI only |
| Music: `google/lyria-3.5`, `elevenlabs/music-v2` | Music dispatch covers MiniMax only |
| Video: `klingai/*`, `minimax/h3*`, `alibaba/wan-3.0*`, `lightricks/*`, `pruna/p-video*`, `veed/*`, `black-forest-labs/flux-3-video`, `runwayml/aleph-2`, `alibaba/hh1.1-r2v` | New providers, or per-model param shapes not verified against `buildGenParams` |
| Image: `openai/gpt-image-2.5-*`, `openai/gpt-image-2.6-*` | Proxy shape fits. The optional `OPENAI_API_KEY` direct path sends the bare id to OpenAI, and the OpenAI-native name is not confirmed. |
| Image: `black-forest-labs/flux-2-max`, `flux-2-flex`, `flux-3-image-klein`, `krea/*`, `bria/*`, `klingai/kling-v4-image`, `minimax/h3-image*`, `alibaba/qwen-image-3.0-pro`, `alibaba/wan-2.6-image`, `pruna/*`, `topaz/*` | New image provider cases and output shapes |
| Chat: `meta/muse-spark-1.3`, `muse-wonder-1.0` | Responses-only on a non-OpenAI provider |
| Chat: `thinkingmachines/inkling*` | Anthropic Messages format on a non-Anthropic provider |
| Chat: `xiaomi/mimo-v2.6-pro`, `reflection-ai/beam-1.0`, `fireworks/ember-1`, `particle/particle-1`, `z-ai/glm-5.3`, `unbiased/pareto` | Chat Completions, so `OPENAI_COMPAT_CHAT_PROVIDERS` can carry them. Curation: held to keep the picker readable. `z-ai/glm-5.3` duplicates the Workers AI id. |
| Workers AI: `@cf/cloudflare/clef*`, `@cf/cloudflare/clairic*` | Typed decision/estimation models, not chat |
| Workers AI: `@cf/moondream/moondream3.1-9B-A2B` | Image-to-Text task, not the chat message shape |
| Workers AI: `@cf/swiss-ai/apertus-v1.5-8b`, `@cf/utter-project/eurollm-9b-it`, `@cf/daily-co/phonellm-mini-alpha-2` | Gated access form, or alpha |

### Follow-up in this repo

- `src/routes/chat.ts` still carries the SDXL and Dreamshaper image branches. They are dead code now.
- Deploy smoke for every added id.

---

## 2026-08-04 follow-up

### Sprint 1 (v0.170.0)

| Action | Id | Notes |
|---|---|---|
| Added | `xai/grok-4.5` | Unblocked; `binding: true` |
| Added | `anthropic/claude-opus-5` | `binding: true` |
| Added | `google/gemini-3.6-flash` | google dispatcher |
| Added | `bytedance/seedance-2.0-mini` | Seedance i2v case |

### Sprint 2 (v0.171.0)

| Action | Id | Notes |
|---|---|---|
| Added | `moonshotai/kimi-k3` | New provider; OpenAI-compat stream path |
| Added | `xai/grok-imagine-image` | Proxied image (`result.image`) |
| Added | `bytedance/seedream-5-pro` | Proxied image (`result.images[]`) |

### Sprint 3 (v0.172.0)

Data-only image siblings on existing dispatchers:

| Action | Id | Notes |
|---|---|---|
| Added | `google/nano-banana-2-lite` | google image path |
| Added | `recraft/recraftv4-1` | recraft path |
| Added | `xai/grok-imagine-image-quality` | xai image path |
| Added | `bytedance/seedream-5-lite` | bytedance image path |

### Sprint 4 (v0.173.0)

OpenAI Responses API path (`api: "responses"`):

| Action | Id |
|---|---|
| Added | `openai/gpt-5.5-pro`, `openai/gpt-5.6-sol`, `openai/gpt-5.6-terra`, `openai/gpt-5.6-luna` |

### Image Unified Billing notes (v0.174.0)

- REST/third-party calls must pin the gateway: `cf-aig-gateway-id: skyphusion-llm`
  (that gateway is not the account default). Worker `env.AI.run` already does this
  via `{ gateway: { id } }`.
- `xai/grok-imagine-*` require `response_format: "b64_json"` on Unified Billing
  (URL format rejected by CF-managed ZDR xAI credentials). Handled in
  `buildProxiedImageParams` as of v0.174.0.
- OpenAI transparent PNG remains impossible on the proxy; optional `OPENAI_API_KEY`
  is the only deployer BYOK carve-out.

Deferred (later): `hh1.1-r2v`, Aleph-2, new TTS providers, multimodal caps on K3,
deploy smokes for Sprints 1-4.


---

# Model catalog audit (#81), 2026-07-18

Comparison of upstream availability vs `src/models.ts`, per issue #81. All upstream columns were
checked LIVE on 2026-07-18 against:

- Workers AI models: https://developers.cloudflare.com/workers-ai/models/ (and per-model pages)
- AI Gateway Unified Billing: https://developers.cloudflare.com/ai-gateway/features/unified-billing/
- AI Gateway supported models: https://developers.cloudflare.com/ai-gateway/supported-models/
- CF AI models directory: https://developers.cloudflare.com/ai/models/ (partner model pages)
- xAI model list: https://docs.x.ai/docs/models

Verdict up front: the catalog was already current. Two deprecated Workers AI entries removed, zero
renames, zero broken IDs, 14 data-only adds against existing dispatchers, and a defer list that
needs new dispatch code. Shipped as v0.165.0.

## Actions taken (v0.165.0)

### Removed (2)

| Catalog id | Reason |
|---|---|
| `@cf/google/gemma-3-12b-it` | Marked Deprecated on the Workers AI model list; `@cf/google/gemma-4-26b-a4b-it` stays as the current Gemma |
| `@hf/nousresearch/hermes-2-pro-mistral-7b` | Marked Beta + Deprecated on the Workers AI model list |

### Added (14, all data-only; no new provider code)

| Modality | New id | Notes |
|---|---|---|
| chat | `anthropic/claude-fable-5` | Claude 5 family; anthropic dispatcher, vision + streaming |
| chat | `anthropic/claude-sonnet-5` | Claude 5 family; anthropic dispatcher, vision + streaming |
| chat | `xai/grok-4.5` | On xAI's own list; CF's supported-models page lags it (as it lags the working `grok-build-0.1`), verify on deploy smoke |
| chat | `google/gemini-3.5-flash` | google dispatcher; text-only caps per the existing Gemini convention |
| chat | `@cf/zai-org/glm-5.2` | Verified id + streaming on the per-model page |
| chat | `@cf/moonshotai/kimi-k2.7-code` | Verified id, vision + streaming, on the per-model page |
| image | `google/nano-banana-2` | Same URL-returning proxied path as nano-banana-pro |
| image | `google/imagen-4` | Same path |
| image | `openai/gpt-image-2` | Same dispatch split as gpt-image-1.5: BYOK direct when `OPENAI_API_KEY` is set, opaque proxy otherwise |
| image | `recraft/recraftv4-1-pro` | Existing recraft proxied path |
| video | `alibaba/hh1.1-t2v` | Generic t2v shape |
| video | `alibaba/hh1.1-i2v` | Verified same `{ image, resolution, duration }` schema as hh1-i2v; rides the existing buildGenParams alibaba case |
| video | `alibaba/wan-2.7-i2v` | Schema verified on the CF model page: `image` (required), resolution 720P/1080P, integer duration; same alibaba case |
| video | `xai/grok-imagine-video-1.5-preview` | CF gateway id keeps `-preview`; xAI's own docs list `grok-imagine-video-1.5`. We route via the gateway, so the CF id wins |

### Kept after explicit verification

- `xai/grok-build-0.1`: absent from CF's supported-models page but live on xAI's own model list
  (dedicated coding model, 256k context). CF's page also omits other ids that work; treated as
  page lag, not removal evidence. Re-check on deploy smoke alongside `grok-4.5`.
- `alibaba/hh1-t2v` / `hh1-i2v`: HappyHorse 1.0 still returns 200 on the CF model pages (kept
  upstream as "older versions"). The 1.1 ids are siblings, not renames.
- `recraft/recraftv4`: still listed; "previous generation" but live.
- `@cf/stabilityai/stable-diffusion-xl-base-1.0`: deliberate keep (long-standing catalog note).

## Deferred (needs new dispatch code or fails curation)

| Upstream | Why deferred |
|---|---|
| `openai/gpt-5.5-pro` | Requires the Responses API dispatch path, not the current chat-completions-shaped proxy call |
| `alibaba/hh1.1-r2v` | Reference-to-video: needs reference-input plumbing the worker does not have |
| `runwayml/aleph-2` | Video-edit / input-video semantics; not a fit for the current t2v/i2v param builders |
| Krea, Pruna image; xAI grok-imagine-image | New image provider dispatchers |
| MiniMax M3, Alibaba Qwen3-max/3.5, Groq chat | New chat provider dispatchers (chat path only wires workers-ai / anthropic / xai / openai / google) |
| `google/gemini-3.1-flash-lite`, `openai/gpt-5.4-nano`, `xai/grok-4.20-0309-non-reasoning` | Curation: low-value tier siblings of models already carried |
| `@cf/deepgram/aura-1` | Older generation; aura-2 already covers TTS |

## Flag review

- `streaming` flags: verified correct for all chat entries (only LLaVA 1.5 is single-shot and
  unflagged); no non-chat entry carries the flag.
- `vision` flags on @cf chat models all match upstream. The empty `capabilities` on the proxied
  OpenAI/Gemini chat entries is deliberate (multimodal-in through the proxy is unverified; see the
  comments in `src/models.ts`); the new Claude 5 / grok-4.5 entries follow their group's existing
  convention instead. Revisit item, not a defect.

## Post-refresh counts

39 chat (38 streaming) + 15 image + 20 video + 3 tts + 4 stt + 1 voice + 1 music = 83 catalog
entries across 7 modalities and 12 routed providers.
