# prism

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Typecheck](https://github.com/skyphusion-labs/prism/actions/workflows/typecheck.yml/badge.svg)](https://github.com/skyphusion-labs/prism/actions/workflows/typecheck.yml)
[![Voice chat](https://img.shields.io/badge/%F0%9F%8E%99%EF%B8%8F_voice_chat-speak_%26_hear_chat_models-6d8cff)](#voice-chat)

A multimodal AI playground deployed as a single Cloudflare Worker. **Live demo:** https://play.skyphusion.org (free signup, bring your own AI Gateway; a short list of demo capabilities is funded by the host, see [Who pays for what](#who-pays-for-what)). Catalog breadth is live at `GET /api/models` (and `src/models.ts`): **93** models (44 chat + 21 image + 19 video + 3 TTS + 4 STT + 1 music + 1 live voice); the tables under [Features](#features) list every id. Native clients hit the commercial plane ([prism-control-plane](https://github.com/skyphusion-labs/prism-control-plane)); this Worker is the playground surface (RAG, projects, compact, web search). **Hands-free voice chat**, cross-model artifact reuse, RAG, projects, Discord ingestion, web search, SSE streaming, and multi-turn conversations (with optional **compact**). One web UI with first-party accounts, per-user history, R2 for all binary artifacts.

```mermaid
flowchart TB
  subgraph browser["Browser / play.skyphusion.org"]
    UI["public/ app.js<br/>chat · image · video · voice"]
  end

  subgraph worker["Worker: skyphusion-llm"]
    Auth["AUTH_MODE public or access"]
    Chat["/api/chat · /api/chat/stream"]
    Multi["image · TTS · STT · video · music"]
    RAG["Vectorize + D1 RAG"]
    WF["LongRunWorkflow<br/>video · music"]
  end

  subgraph store["Bindings"]
    D1["D1 history + chunks"]
    R2["R2 artifacts"]
    VZ["Vectorize embeddings"]
  end

  subgraph ai["Cloudflare AI"]
    GW["AI Gateway"]
    Run["env.AI.run"]
  end

  subgraph native["Native apps optional"]
    iOS["prism-ios → play-proxy<br/>control plane not this Worker"]
  end

  UI --> Auth --> Chat
  Auth --> Multi
  Chat --> Run
  Multi --> Run
  Multi --> WF
  Chat --> RAG
  RAG --> VZ
  Chat --> D1
  Multi --> R2
  Run --> GW
  iOS -.->|"separate host<br/>play-proxy.skyphusion.org"| native
```

<p align="center">
  <img src="docs/screenshot-desktop.jpg" alt="Desktop UI: image generation with Nano Banana Pro" width="800"><br><br>
  <img src="docs/screenshot-mobile.jpg" alt="Mobile UI: image generation with Nano Banana Pro" width="280">
</p>

> ### 🎙️ Speak to the chat catalog, and hear it talk back
> Not one voice assistant: **any chat model in the picker**, by voice. Pick a
> model, tap the mic, and have a real spoken conversation: your speech is
> transcribed by Deepgram Flux, sent through the normal chat path, and the reply
> is **spoken back** with Aura-2 TTS, hands-free. End to end on Cloudflare, no
> third-party STT/TTS services. Claude, Llama, Grok, Gemini, GPT, Kimi, and the
> rest answer out loud; conversations save to history like any other chat. See
> [Voice chat](#voice-chat).

## What this is

A working template for the Cloudflare AI stack and a self-hosted multimodal playground. **Who this is for:** operators and builders who want one Worker covering chat, voice, image, video, music, RAG, and search on Cloudflare Unified Billing.

**Live:** https://play.skyphusion.org · **Skyphusion Labs:** https://skyphusion.org · **Org:** https://github.com/skyphusion-labs

One Worker, no framework, no build step beyond TypeScript. The interesting parts are the patterns, not the model count:

- **Unified `env.AI.run()` binding** drives every modality through one call surface: chat, vision input, image gen, TTS, STT, conversational STT + voice chat (Flux over a WebSocket), video gen, and music gen. Paid third-party models bill through **Cloudflare Unified Billing** on your AI Gateway. The binding can only reach the worker's own Cloudflare account, so in public mode (v1.1.0) the same `aiRun` seam swaps to the Cloudflare REST API (`/accounts/{account_id}/ai/run`) on each user's own account; see [Who pays for what](#who-pays-for-what).
- **Per-provider dispatch helpers** for Anthropic Claude, xAI Grok, and Google Gemini, each transforming our internal `messages` shape into the provider's native format while authorizing keylessly via `cf-aig-authorization`. OpenAI chat and Workers AI ride the `env.AI.run` binding directly. **Sole deployer BYOK carve-out (v0.174.0):** optional `OPENAI_API_KEY` lets `openai/gpt-image-*` call `api.openai.com` for transparent PNG (the CF proxy 7003-rejects `background`/`output_format`). When unset, those models stay opaque on Unified Billing. Public mode (`AUTH_MODE=public`) ignores the key even if set (v1.0.5, prism#193).
- **SSE streaming** (v0.13.0+) for chat models across providers: Anthropic native SSE, Workers AI / OpenAI-compatible SSE (incl. Moonshot K3), xAI, OpenAI Chat Completions and Responses API (v0.173.0), and Gemini.
- **AI Gateway** wraps every call for observability, caching, and rate-limiting.
- **D1** holds chat metadata, multi-turn conversation history, and RAG chunk text. **R2** holds all binary artifacts. **Vectorize** holds RAG embeddings (768-dim BGE-base). The chat row references R2 keys; nothing binary touches D1.
- **Cloudflare Workflows** owns long-running Unified Billing video and music generation (30s to 3min jobs). The `LongRunWorkflow` class holds the blocking `env.AI.run` call alive across step boundaries that `ctx.waitUntil` cannot.
- **Two auth modes, one identity seam.** An `AUTH_MODE` setting picks how the worker learns who you are: **public** mode (the hosted product) runs first-party username/password accounts behind an opaque server-side session cookie, while **access** mode (the default, for private self-host) trusts Cloudflare Access's `Cf-Access-Authenticated-User-Email`. Either way a single stable, opaque account id scopes history and R2 ownership (`customMetadata.user_email`), so cross-user access is impossible even if a UUID is guessed.
- **Client-side video keyframe extraction** sends 8 evenly-spaced frames to vision-capable chat models instead of uploading the full video file.
- **Searchable model picker** (v0.111.0) groups the live catalog from `GET /api/models` (chat + image + video + speech + music) with capability badges (vision, stream) inline; type to filter by name.

## Features

**Full model catalog (107 entries):** tables below are generated from `src/models.ts`. Live list always wins: `GET /api/models`. The commercial control plane ([prism-control-plane](https://github.com/skyphusion-labs/prism-control-plane)) mirrors the same ids in `src/catalog.ts`.

| Modality | Count |
| --- | ---: |
| Chat | 57 |
| Image | 23 |
| Video | 20 |
| Text-to-speech (TTS) | 2 |
| Speech-to-text (STT) | 3 |
| Music | 1 |
| Live voice (Flux) | 1 |
| **Total** | **107** |

#### Chat (57)

| Model id | Notes |
| --- | --- |
| `anthropic/claude-fable-5.2` | Anthropic; binding |
| `anthropic/claude-opus-5.5` | Anthropic; binding |
| `anthropic/claude-sonnet-5.5` | Anthropic; binding |
| `anthropic/claude-haiku-5.5` | Anthropic; binding |
| `anthropic/claude-fable-5` | Anthropic; binding |
| `anthropic/claude-sonnet-5` | Anthropic |
| `anthropic/claude-opus-5` | Anthropic |
| `anthropic/claude-opus-4-8` | Anthropic |
| `anthropic/claude-opus-4-7` | Anthropic |
| `anthropic/claude-opus-4-6` | Anthropic |
| `anthropic/claude-sonnet-4-6` | Anthropic |
| `anthropic/claude-haiku-4-5` | Anthropic |
| `xai/grok-4.7` | xAI; binding |
| `xai/grok-4.5` | xAI |
| `xai/grok-4.3` | xAI |
| `xai/grok-4.20-multi-agent-0309` | xAI multi-agent |
| `xai/grok-4.20-0309-reasoning` | xAI reasoning |
| `moonshotai/kimi-k3` | Moonshot UB |
| `moonshotai/kimi-k3.1-pro` | Moonshot UB |
| `alibaba/qwen3.8-max` | Alibaba UB |
| `deepseek/deepseek-v4-pro` | DeepSeek UB |
| `minimax/m3` | MiniMax UB |
| `@cf/deepseek-ai/deepseek-v4.1-flash-1017` | Workers AI, vision |
| `@cf/zai-org/glm-5.3` | Workers AI |
| `@cf/thinkingmachines/inkling-2-small` | Workers AI, vision |
| `@cf/openai/gpt-oss-120b` | Workers AI, reasoning |
| `@cf/meta/llama-4-scout-17b-16e-instruct` | Workers AI, vision |
| `@cf/google/gemma-4-26b-a4b-it` | Workers AI, vision |
| `@cf/openai/gpt-oss-20b` | Workers AI |
| `openai/gpt-5.5` | OpenAI UB |
| `openai/gpt-6.2-astra` | OpenAI UB |
| `openai/gpt-6.2-sol` | OpenAI UB |
| `openai/gpt-6.1-terra` | OpenAI UB |
| `openai/gpt-6-luna` | OpenAI UB |
| `openai/gpt-5.5-pro` | OpenAI Responses |
| `openai/gpt-5.6-sol` | OpenAI Responses |
| `openai/gpt-5.6-terra` | OpenAI Responses |
| `openai/gpt-5.6-luna` | OpenAI Responses |
| `openai/gpt-5.4` | OpenAI UB |
| `openai/gpt-5.4-mini` | OpenAI UB |
| `openai/o4-mini` | OpenAI reasoning |
| `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | Workers AI |
| `@cf/meta/llama-3.2-11b-vision-instruct` | Workers AI, vision |
| `@cf/qwen/qwen2.5-coder-32b-instruct` | Workers AI |
| `@cf/qwen/qwen3.8-27b` | Workers AI, vision |
| `@cf/mistralai/mistral-small-3.1-24b-instruct` | Workers AI, vision |
| `@cf/zai-org/glm-4.7-flash` | Workers AI |
| `@cf/aisingapore/gemma-sea-lion-v4-27b-it` | Workers AI |
| `google/gemini-3.1-pro` | Google Gemini, binding |
| `google/gemini-3.5-flash` | Google Gemini, binding |
| `google/gemini-3.6-flash` | Google Gemini, binding |
| `google/gemini-3.8-flash` | Google Gemini, binding |
| `google/gemini-4-argon` | Google Gemini, binding |
| `google/gemini-4-carbon` | Google Gemini, binding |
| `google/gemini-4-neon` | Google Gemini, binding |
| `google/gemini-4-hydrogen` | Google Gemini, binding |
| `@cf/ibm-granite/granite-4.0-h-micro` | Workers AI |

#### Image (22)

| Model id | Notes |
| --- | --- |
| `google/nano-banana-pro` | Google UB |
| `google/nano-banana-2` | Google UB |
| `google/nano-banana-2-lite` | Google UB |
| `google/nano-banana-2.1` | Google UB |
| `openai/gpt-image-1.5` | OpenAI UB; transparent PNG needs `OPENAI_API_KEY` |
| `openai/gpt-image-2` | OpenAI UB; transparent PNG needs `OPENAI_API_KEY` |
| `recraft/recraftv4` | Recraft UB |
| `recraft/recraftv4-1` | Recraft UB |
| `recraft/recraftv4-1-pro` | Recraft UB |
| `recraft/recraftv4-1-flash` | Recraft UB |
| `xai/grok-imagine-image` | xAI UB |
| `xai/grok-imagine-image-quality` | xAI UB |
| `xai/grok-imagine-image-2.0` | xAI UB |
| `bytedance/seedream-5-pro` | ByteDance UB |
| `bytedance/seedream-5-lite` | ByteDance UB |
| `bytedance/seedream-5.5` | ByteDance UB |
| `@cf/black-forest-labs/flux-2-klein-9b` | FLUX 2; up to 4 refs |
| `@cf/black-forest-labs/flux-2-klein-4b` | FLUX 2; up to 4 refs |
| `@cf/black-forest-labs/flux-2-dev` | FLUX 2 multi-reference |
| `@cf/black-forest-labs/flux-1-schnell` | FLUX-1 fast |
| `@cf/leonardo/lucid-origin` | Leonardo |
| `@cf/leonardo/phoenix-1.0` | Leonardo |

#### Video (20)

| Model id | Notes |
| --- | --- |
| `google/veo-3.1` | Workflow long-run |
| `google/veo-3.1-fast` | Workflow long-run |
| `bytedance/seedance-2.5` | Workflow long-run; i2v |
| `bytedance/seedance-2.0` | Workflow long-run |
| `bytedance/seedance-2.0-fast` | Workflow long-run |
| `bytedance/seedance-2.0-mini` | Workflow long-run |
| `minimax/hailuo-2.3` | i2v-required |
| `minimax/hailuo-2.3-fast` | i2v-required |
| `xai/grok-imagine-video` | ZDR upload_url |
| `xai/grok-imagine-video-1.5-preview` | ZDR upload_url |
| `runwayml/gen-4.5` | Workflow long-run |
| `alibaba/hh1-t2v` | HappyHorse 1.0 T2V |
| `alibaba/hh1-i2v` | HappyHorse 1.0 I2V |
| `alibaba/hh1.1-t2v` | HappyHorse 1.1 T2V |
| `alibaba/hh1.1-i2v` | HappyHorse 1.1 I2V |
| `alibaba/wan-2.7-i2v` | Wan 2.7 I2V |
| `pixverse/v6` | Workflow long-run |
| `pixverse/v5.6` | Workflow long-run |
| `vidu/q3-pro` | Workflow long-run |
| `vidu/q3-turbo` | Workflow long-run |

#### TTS (2)

| Model id | Notes |
| --- | --- |
| `@cf/deepgram/aura-2-en` | English |
| `@cf/deepgram/aura-2-es` | Spanish speakers |

#### STT (3)

| Model id | Notes |
| --- | --- |
| `@cf/openai/whisper-large-v3-turbo` | Best quality |
| `@cf/openai/whisper` | General |
| `@cf/deepgram/nova-3` | Accurate batch |

#### Music (1)

| Model id | Notes |
| --- | --- |
| `minimax/music-2.6` | Workflow long-run |

#### Live voice (1)

| Model id | Notes |
| --- | --- |
| `@cf/deepgram/flux` | Streaming STT over WebSocket |

**Voice chat: talk to any model, hear it reply (v0.118.0):** a mic button on any chat model starts a hands-free loop, your speech is transcribed by Flux, each finished turn is sent to the selected model through the normal chat path, and the reply is spoken back via Aura-2 TTS. Works with every chat model in the catalog; the conversation saves to history like any other, and the whole loop runs on Cloudflare (no third-party STT/TTS). See [Voice chat](#voice-chat).

**RAG (Vectorize):** upload files of any type via the sidebar (v0.23.0), or a `.zip` to import many files at once (v0.25.0, each inner file becomes its own document). PDFs get per-page extraction and spreadsheets (`.xlsx`/`.xls`) per-sheet; every other file is read as UTF-8 text (CSV, JSON, HTML, source code, logs, etc.). Binary formats that don't decode to text (e.g. `.docx`, images) are rejected. The worker chunks, embeds via BGE-base, and stores vectors in Vectorize plus text in D1. Toggle "use my docs" per turn to fold the top-5 nearest chunks into the system prompt before the LLM call.

**Projects and knowledge stores (v0.20.0+):** group documents and conversations under a named project with its own default system prompt and retrieval scope. A document can belong to multiple projects; selecting a project scopes "use my docs" retrieval to just that project's documents and applies the project's system prompt as the default for new chats. Conversations started while a project is active are tagged with it, and any conversation can be moved between projects from the sidebar. See [Projects and knowledge stores](#projects-and-knowledge-stores) below.

**Discord ingestion (v0.20.3+):** import a [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter) JSON export into a project. The worker parses the export, groups messages into conversation-aware chunks (by author, time gap, and channel), and embeds them into the project's retrieval scope, so you can ask questions across an archived Discord channel's history. Import is a file picker in the project's "manage documents" modal.

**Web search (v0.17.0):** opt-in retrieval source that queries the `skyphusion-search` Worker (service binding `SEARCH`) and Wikipedia (reference and lore) in parallel. Snippets folded into the system prompt the same way RAG chunks are. Per-turn toggle. Without the `SEARCH` binding that source reports absent; Wikipedia needs no setup. See [Web search](#web-search) below.

**Streaming (v0.13.0+):** `POST /api/chat/stream` returns SSE for any chat model flagged `streaming: true` in the catalog. Token deltas surface as `{ type: "delta", text: "..." }` events, terminal completion as `{ type: "done", ... }` with token counts, an estimated `cost_usd` (null when unknown; see [docs/cost-estimate.md](docs/cost-estimate.md)) and conversation IDs. Client disconnect aborts the upstream model call immediately.

**Multi-turn conversations:** `conversation_id` plus `turn_index` on chat rows. Continuing a conversation pulls prior completed chat turns and assembles them for the next call. Mixed-model conversations allowed (start with Llama, continue with Claude). Text-only on continuation; prior images, audio, and video are not re-sent.

**Conversation compact (v0.175.7):** long threads re-send every prior turn into the model context by default. The UI **compact** control (conversation header) asks a chat model to summarize older turns; the next call injects that summary into the system prompt and only re-sends the recent raw turns (default keep last 2). The full UI transcript is unchanged. **Expand** clears the summary so the next turn uses full history again. API: `POST` / `DELETE /api/conversations/:id/compact`; `GET /api/conversations/:id` returns `compact: null | { summary, through_turn_index, keep_recent, model, updated_at }`.

**UI (focus-mode redesign, v0.110.0+):** a single centered conversation column with a floating composer; the sidebar (searchable history, projects, documents) is a slide-in overlay; a searchable model picker (type to filter, v0.111.0); a ⚙ popover for the system prompt + retrieval toggles and an account menu in the top bar; a paperclip attach button and a voice-chat mic; conversation header **compact** / **expand** when a thread has enough turns (v0.175.7). Capability-aware mode switching (vision-only attachment types; image-mode re-skins to "negative prompt"; TTS / STT / video / music / voice hide irrelevant inputs), FLUX.2 reference-image attach UI (v0.16.0), per-turn web-search toggle (v0.17.0), per-user replay-able history with attachments and generated artifacts, Enter to send / Shift+Enter for newline. Mobile-optimized (safe-area insets, touch targets, no iOS zoom).

**Auth (two modes via `AUTH_MODE`):** **public** (the hosted product) is first-party username/password signup with an opaque session cookie and mandatory per-user BYOK: each user supplies their Cloudflare account ID, AI Gateway slug, and API token, and the worker ignores its own gateway and OpenAI secrets. A handful of Workers AI (`@cf/*`) paths that cannot ride a gateway still run on the host's `AI` binding and bill the host; see [Who pays for what](#who-pays-for-what). **access** (the default, for private self-host) puts Cloudflare Access on the worker URL and scopes per-user history and R2 ownership via `Cf-Access-Authenticated-User-Email` (free up to 50 seats on Zero Trust). See [Running the public service](#running-the-public-service).

## Stack

- One Worker, TypeScript, no framework
- `env.AI` unified binding routed through Cloudflare AI Gateway
- D1 for chat history rows, multi-turn conversations, and RAG chunk text
- R2 for input and output artifact bytes
- Vectorize for RAG embeddings (768-dim, cosine)
- Cloudflare Workflows for long-running Unified Billing video and music generation
- Static frontend served via Workers Assets
- Auth: first-party username/password accounts (public mode) or Cloudflare Access (private self-host mode)

Roughly 7800 LOC TypeScript in `src/index.ts` plus ~9000 LOC across the extracted modules (`src/providers/`, `src/parsers/`, `src/discord.ts`, `chunking.ts`, and friends), plus ~17,000 LOC vanilla JS / CSS / HTML in `public/`, plus schema.sql.

## Quickstart

> This quickstart sets up the **private, Access-gated self-host** (the default `AUTH_MODE=access`, where the deployer's own AI Gateway pays for inference). To run the **public, first-party-signup service** instead, see [Running the public service](#running-the-public-service): it turns Access off and has every user bring their own AI Gateway.

Prerequisites:

- Cloudflare account with Workers, D1, R2, AI Gateway, and Workers AI enabled
- Node.js 20 or later (CI runs on 22; Node 18 is end-of-life)
- Workers Paid plan if you plan to exceed the free Workers AI tier (10,000 neurons per day across all model usage), and required as of v0.11.0 for the `unpdf` bundle size

**Option A: scaffold from npm (recommended for a new deployment).** Ships a fresh prism tree into a new directory, no clone required (Node 20 or later):

```
npm create @skyphusion/prism my-prism
cd my-prism
npm install
npm run bootstrap
```

**Option B: clone the repo** (for contributors, or to track the source directly):

```
git clone https://github.com/skyphusion-labs/prism.git
cd prism
npm install
npm run bootstrap
```

`npm run bootstrap` copies `wrangler.example.toml` (the committed template) to `wrangler.toml` (your per-deployer config; gitignored). The committed template gains new bindings across versions; your `wrangler.toml` keeps your deployer-specific IDs across pulls. See [Upgrading across versions](#upgrading-across-versions) below for the convention.

### 1. Create the AI Gateway

Dashboard > AI > AI Gateway > Create Gateway. Name it anything. Copy the slug from the URL after creation. Then set it as a worker secret:

```
echo "your-gateway-slug" | npx wrangler secret put GATEWAY_ID
```

For local development, also add it to `.dev.vars` so `wrangler dev` picks it up:

```
echo "GATEWAY_ID=your-gateway-slug" >> .dev.vars
```

`.dev.vars` is gitignored.

### 1b. Unified Billing token (required for paid third-party models)

Anthropic, xAI, OpenAI chat, Google Gemini, and proxied image / video / music models authorize through Cloudflare Unified Billing. Set a gateway token with AI Gateway Run permission:

```
npx wrangler secret put CF_AIG_TOKEN
```

For local development, also add it to `.dev.vars`:

```
echo "CF_AIG_TOKEN=your-cloudflare-api-token" >> .dev.vars
```

Then enable Unified Billing for each provider you plan to use: Dashboard > AI > AI Gateway > your gateway > Settings. Without credits, proxied models fail with `2021: Invalid User Credentials`.

OpenAI chat never uses a deployer key. The **only** optional deployer secret is `OPENAI_API_KEY` (v0.174.0): when set, `openai/gpt-image-*` call `api.openai.com` for transparent PNG; when unset they stay opaque on Unified Billing. Public mode (`AUTH_MODE=public`) ignores the key even if set (v1.0.5, prism#193), so it cannot bill the host for a visitor's image.

> **Public service:** to run the open, first-party-signup instance instead (no worker gateway secrets; every user brings their own AI Gateway), see [Running the public service](#running-the-public-service), and skip steps 1, 1b, and 6.

### 2. Create the D1 database

```
npm run db:create
```

Paste the returned `database_id` into `wrangler.toml` at `[[d1_databases]] database_id`. Then apply the schema:

```
npm run db:migrate:remote
npm run db:migrate:local
```

### 3. Create the R2 buckets

```
npx wrangler r2 bucket create skyphusion-llm
```

The `R2` binding (`skyphusion-llm`) holds all binary artifacts (chat inputs plus generated images/audio/video), served back through `/api/artifact`. It's already in `wrangler.example.toml` (and therefore in your `wrangler.toml` after bootstrap).

Recommended: add an object-lifecycle rule that expires the `tmp/` prefix, where ZIP import (v0.26.0) stages archives and extracted files. The import workflow deletes these on the normal path; this rule sweeps any objects leaked by a workflow that errors before cleanup. 1 day is the finest R2 granularity and is plenty (live staged objects last seconds to minutes):

```
npx wrangler r2 bucket lifecycle add skyphusion-llm tmp-staging-cleanup tmp/ --expire-days 1 --force
```

Lifecycle rules are per-bucket account config, not declared in `wrangler.toml`, so this is a one-time setup step per deployment.

### 4. Create the Vectorize index

For RAG over PDFs and spreadsheets:

```
npx wrangler vectorize create skyphusion-llm-vec --dimensions=768 --metric=cosine
npx wrangler vectorize create-metadata-index skyphusion-llm-vec --property-name=user_email --type=string
```

The second command adds a `user_email` metadata index, which lets retrieval filter by user inside Vectorize
(`VEC_METADATA_FILTER = "on"`). Create it now, before any upload: an index added later does not cover
vectors already written, and those need the backfill in [MIGRATIONS.md](MIGRATIONS.md).

The `VEC` binding is already in the template. If you don't intend to use RAG, the worker still functions; the binding just goes unused.

### 5. First deploy

```
npm run deploy
```

You will get a `*.workers.dev` URL.

### 6. Cloudflare Access (access mode only)

This step applies to the default `AUTH_MODE=access` (private self-host). For the public, first-party-signup service, skip it entirely and follow [Running the public service](#running-the-public-service).

Cloudflare Access sits in front of the worker URL. Authenticated requests reach the worker with `Cf-Access-Authenticated-User-Email`, which scopes history, R2 artifacts, and per-user gateway prefs.

**Private install (team / personal):**

Dashboard > Zero Trust > Access > Applications > Add an application > Self-hosted. Application domain is your worker hostname (e.g. `skyphusion-llm.your-subdomain.workers.dev`). Under **Policies**, add:

| Field | Value |
|---|---|
| Action | **Allow** |
| Include | **Emails** (or **Emails ending in** for a domain) |

Add your address and anyone else who should have access. Cloudflare Zero Trust is free up to 50 users; see [pricing](https://developers.cloudflare.com/cloudflare-one/) if you need more.

For an open, self-serve **public service**, do not use Cloudflare Access at all: run the worker in public mode and let users sign up in-app. See [Running the public service](#running-the-public-service).

Do **not** use a **Bypass** policy on the main app URL. Bypass skips login, so the worker never receives a user email and everyone shares the `anonymous` bucket.

### 7. Optional: web search

Web search calls a `skyphusion-search` Worker through a service binding. search-mcp, which built that Worker, is retired, so the template ships the block commented out and web search is off by default (a replacement backend is tracked in #276). If you run that Worker, uncomment the block:

```toml
[[services]]
binding = "SEARCH"
service = "skyphusion-search"
entrypoint = "SearchEntrypoint"
```

Leave it commented out if you do not run a worker with that script name: `wrangler deploy` fails with error 10143 when the service does not exist. With the binding absent, the response says that source is `absent` and Wikipedia still runs. Wikipedia needs no config. See [Web search](#web-search) below.

### 8. Local development

`wrangler dev` does not run Cloudflare Access. The worker falls back to `user_email = 'anonymous'` for local runs. Do not expose your local dev port to the public internet.

```
npm run dev
```

## Running the public service

Run Prism as an open, self-serve service: anyone signs up with a username and password, and each user
brings their own Cloudflare account and AI Gateway for inference. A short list of Workers AI (`@cf/*`) paths
that cannot ride a gateway still run on your `AI` binding and bill you; see [Who pays for what](#who-pays-for-what). This
is how play.skyphusion.org runs. It is a **mode of the same worker** (`AUTH_MODE=public`), not a second
deployment.

### What changes vs the private install

| | Private install (access mode) | Public service (public mode) |
|---|---|---|
| `AUTH_MODE` | `access` (default; may be unset) | `public` |
| Sign-in | Cloudflare Access (email OTP / OAuth) | First-party username + password signup |
| Worker gateway secrets | `GATEWAY_ID` + `CF_AIG_TOKEN` (yours; you pay inference) | **None** (omit both; ignored even if set) |
| Who pays for inference | You (the deployer) | Each user, on their own Cloudflare account (v1.1.0), except the gateway-bypass Workers AI paths: you |
| Cloudflare Access app | Required | **Not used** |

Everything else (D1, R2, Vectorize, deploy) is the same as the [Quickstart](#quickstart): do steps 2 to
5, then the changes below in place of steps 1, 1b, and 6.

### 1. Turn on public mode

`AUTH_MODE` is a plain var (not a secret). Set it in `wrangler.toml`:

```toml
[vars]
AUTH_MODE = "public"
```

In public mode the worker runs its own username/password accounts and reads identity from an opaque
session cookie. It never reads `GATEWAY_ID` / `CF_AIG_TOKEN` / `OPENAI_API_KEY` (the last from v1.0.5), so a
stray deployer secret cannot make the host pay for a visitor's partner-model inference; gateway credentials
come only from each user's own settings.

### 2. Do not set worker gateway secrets, and do not put Access in front

Do **not** run:

```
npx wrangler secret put GATEWAY_ID
npx wrangler secret put CF_AIG_TOKEN
```

For local dev, leave those keys out of `.dev.vars` as well. Web search is the `SEARCH` service binding, not a secret. Omit that block when you have no `skyphusion-search` worker; Wikipedia still runs. Most public demos omit gateway secrets so visitors rely on their own gateway for paid models.

Do **not** create a Cloudflare Access application for a public-mode worker: the app has its own signup, and an Access gate in front would add a second login before it.

### Optional: a control plane account at signup (prism#263)

A hosted instance can give each new user a metered control-plane account (a stored `pcp_` key) so the
first chat needs no Cloudflare account. It is off unless the **playground credential** is set, a
Worker secret minted by the plane operator (`pcs_...`, from `POST /admin/signup-credentials`):

```
npx wrangler secret put PLANE_SIGNUP_CREDENTIAL
```

The playground calls the plane only when ALL hold: the Turnstile bot check is fully configured
(`TURNSTILE_SECRET_KEY` and `TURNSTILE_SITE_KEY`); this secret is set; the user's row passed the bot
check (`users.bot_checked_at`); and the `pcp_key_encryption` check of `/health/deep` is healthy. The
secret set with Turnstile off is refused (no plane call) and `/health/deep` reports `plane_signup` red.
Any plane answer but 201 (a closed door, a rate limit, a timeout) means no plane account; signup still
succeeds and BYOK works as before. Accounts made before the bot check, or while the door was closed, can
call `POST /api/account/provision {turnstile_token}` (action `provision`) to try again after a fresh
Turnstile pass. Deleting an account tells the plane first (`POST /v1/signup/close`); if the plane is
down the deletion still completes and the `usr_` id and a date wait in `plane_close_pending` until a
later signup or login retries the close. The plane URL is `CONTROL_PLANE_URL` (allowlisted), never user input.

### 3. Deploy

```
npm run deploy
```

### How users get set up (mandatory BYOK)

1. Open the URL and **sign up** with a username and password (no email, no Access login).
2. Open **Account > AI Gateway**; create a Cloudflare AI Gateway in the [Cloudflare dashboard](https://developers.cloudflare.com/ai-gateway/) if needed, and load Unified Billing credits on that account.
3. Paste the Cloudflare **account ID** (32 hex characters, from the dashboard), the gateway **slug**, and an API token scoped to that account with **Workers AI Read** (the REST API refuses a token that holds only AI Gateway permissions) and **AI Gateway Run** (the provider-native gateway endpoints). All three are required.
4. Run models. Until a user configures all three, every model fails closed with HTTP 412 and a code naming what is missing (`gateway_not_configured`, `gateway_account_id_required`, `cf_aig_token_required`). The gate controls who may run inference; it does not change which account the gateway-bypass paths bill (see below).

**Why the account ID is required (v1.1.0).** Before v1.1.0 a user stored only a slug and a token, and every call resolved that slug on the worker's own `AI` binding. Cloudflare pins a binding's gateway to the worker's account ("Must be in the same account as your Worker"), and an AI Gateway URL is `.../v1/{account_id}/{gateway_id}/{provider}`, so the account was always the host's: a user's own gateway was unreachable, and those calls either failed or billed the host, never the user. Users saved under that shape keep their slug and token but are refused with `gateway_account_id_required` until they add the account ID; nothing falls back to the host.

### Who pays for what

- **You (the host)** pay Cloudflare for Workers, D1, R2, and Vectorize: the storage and compute for the service itself.
- **Each user** pays for every call that goes through the `aiRun` seam or a provider-native gateway endpoint, on their own Cloudflare account and gateway (v1.1.0): all partner models (Anthropic, xAI, Google, OpenAI, and the other Unified Billing providers, including image, video, and music), Workers AI chat, TTS, Whisper STT, FLUX.1 / Lucid Origin image gen, and the RAG embeddings (`@cf/baai/bge-base-en-v1.5`) behind document upload and retrieval.
- **You (the host)** pay for the Workers AI paths that call the worker's `AI` binding directly because AI Gateway cannot proxy them, which means the user's account cannot be reached either: the four stream-incompatible image models (FLUX.2 Klein 9B / Klein 4B / Dev, Leonardo Phoenix 1.0), Deepgram file STT, and the live-voice Flux socket. Bound this with Workers AI limits on your account or remove those models from `src/models.ts` on your instance.
- **Control-plane users** (`pcp_` key) bill chat through prism-control-plane under its own metering, not through either account above. That plane stores no chat text. Media it generates, and reference images uploaded to it, are kept 30 days and then deleted ([its retention section](https://github.com/skyphusion-labs/prism-control-plane/blob/main/docs/CONTRACT.md)).

**How it works.** In `AUTH_MODE=public`, the host funds a named set of demo capabilities on purpose. Every other inference call bills the user's own Cloudflare account.

The 412 gate (`gateway_account_id_required`) decides who may run inference. It does not decide which account pays. The `AI` binding always runs on the worker's own account, and Cloudflare does not let a binding reach another account. The gateway-bypass paths use the binding, so they bill the host. The `aiRun` paths use the REST API with the user's token, so they bill the user.

This table was read from the code on `main` (v1.1.1). It shows what the code does, not what a deployed worker runs.

| Capability | Code path | Billed to |
|---|---|---|
| FLUX.2 Klein 9B, Klein 4B, Dev; Leonardo Phoenix 1.0 | `bypassGateway` in `src/routes/chat.ts` calls `env.AI.run` | **Host** |
| Deepgram Nova-3 file speech-to-text | `viaDeepgram` in `src/routes/chat.ts` calls `env.AI.run` | **Host** |
| Live voice (Deepgram Flux websocket) | `src/stt-session.ts` calls `env.AI.run` | **Host** |
| Workers AI chat, TTS, Whisper, FLUX.1 schnell, Lucid Origin | `aiRun`, which uses the REST API on the user's account | User |
| RAG embeddings (`@cf/baai/bge-base-en-v1.5`) | `aiRun` in `src/routes/rag.ts` | User |
| Partner models through `aiRun` (OpenAI, Anthropic, xAI, Google, video, music) | `aiRun`, including the long-run Workflow | User |
| Anthropic and xAI legacy provider-native path | `gatewayProviderUrl` builds the URL from the user's account ID | User |
| Control-plane chat (`pcp_` key) | prism-control-plane | Its own metering |

The Anthropic, xAI and `aiRun` partner-model rows were Unverified in PR #195. Reading `resolveGateway` closes them. In public mode it returns credentials only with an account ID, so those calls always carry the user's account.

**Review trigger.** If daily Workers AI neurons pass 5,000, a cap proposal gets written. Nothing enforces this number. It starts a decision and does not limit use. The free allocation is 10,000 neurons per day. Measured use was 8,635 neurons in the 30 days to 2026-10-08, so the cost today is zero. That window ran almost entirely before v1.1.0, when chat and embeddings also ran on the binding. v1.1.0 is deployed on play (`/health` reported `1.1.0` on 2026-10-08), so the host-funded set is now the three rows above. The 8,635 figure predates it and has not been re-measured against the new shape. `main` may be ahead of the deployed version.

### Abuse controls and policies

- Signup and login are rate-limited per IP (and per username on login) to blunt automated abuse; add Cloudflare Turnstile or WAF rules if you open the URL widely.
- Account deletion is in-app and cascades every trace of the account (chats, artifacts, documents, vectors, projects, prefs, sessions).
- If you operate a public instance, publish instance policies. Ours are [INSTANCE-PRIVACY.md](docs/legal/INSTANCE-PRIVACY.md) and [INSTANCE-ACCEPTABLE-USE.md](docs/legal/INSTANCE-ACCEPTABLE-USE.md); adapt them to your operation. Under AGPL-3.0 you must also offer your users the source of your running instance (see [License](#license)).

## Upgrading across versions

`wrangler.toml` is gitignored from v0.12.0 on. The repo ships `wrangler.example.toml` as the canonical template. When you pull a new release, your `wrangler.toml` is untouched, but the example template may have gained new bindings (e.g., v0.12.0 added `[[workflows]]` and `[observability]`). To apply those:

```
diff wrangler.toml wrangler.example.toml
```

Each version that touches `wrangler.example.toml` documents the exact TOML blocks to paste in the corresponding [CHANGELOG.md](CHANGELOG.md) entry under a "wrangler.toml migration" heading. Apply those blocks to your local `wrangler.toml` and redeploy.

For D1 **schema** changes, see [Migrating an existing deployment](#migrating-an-existing-deployment). The short version: `schema.sql` is for fresh databases only; upgrade an existing database with the per-version deltas, never by re-running `schema.sql`.

## Architecture

```
                  Browser (first-party login / CF Access)
                              |
                              v
                  Worker (single fetch handler)
        /        |       |        |       |          \
       AI       D1      R2     Vectorize Workflows  ASSETS
   (Gateway) (metadata)(bytes)  (RAG)   (long jobs) (static)
       |
   +---+---+
   |       |
 SEARCH   Wikipedia          (web search)
```

The worker is the only public surface. R2 is private; the worker streams objects through `GET /api/artifact/*` after verifying ownership via `customMetadata.user_email` on the R2 object.

### Routes

| Method | Path | Purpose |
|---|---|---|
| GET    | `/api/models`             | List available models with capability flags (`streaming`, `vision`, `group`); in public mode the envelope also carries `mode`, `authenticated`, and `user` for the signup gate |
| POST   | `/api/auth/signup`        | Public mode: create a username/password account and open a session |
| POST   | `/api/auth/login`         | Public mode: authenticate and set the session cookie |
| POST   | `/api/auth/logout`        | Public mode: revoke the current session |
| DELETE | `/api/account`            | Public mode: delete the account and cascade all its data (password re-entry required) |
| POST   | `/api/chat`               | Run a model. Dispatches by model type. |
| POST   | `/api/chat/stream`        | SSE streaming variant for chat models flagged `streaming: true` |
| GET/WS | `/api/stt/stream`         | WebSocket for conversational STT (Deepgram Flux via the `SttSession` DO); persists the transcript to history on close |
| POST   | `/api/tts`                | Synthesize text to speech (Aura-2) and stream the audio back (no history row); used by the voice-chat loop |
| GET    | `/api/conversations`      | List the caller's conversations (grouped by `conversation_id`, includes each conversation's `project_id`) |
| GET    | `/api/conversations/:id`  | Full transcript for a conversation; includes `compact` state when set (v0.175.7) |
| DELETE | `/api/conversations/:id`  | Cascade delete of all turns plus R2 artifacts (and compact state) |
| PATCH  | `/api/conversations/:id/project` | Move a conversation to a project, or clear it (`{project_id: number \| null}`) |
| POST   | `/api/conversations/:id/compact` | Summarize older turns for model context (`{ keep_recent?, model? }`; v0.175.7) |
| DELETE | `/api/conversations/:id/compact` | Clear compact summary; next turn uses full raw history (v0.175.7) |
| GET    | `/api/history/:id`        | One chat row with full attachment + output references |
| DELETE | `/api/history/:id`        | Delete a single chat row and clean up its R2 objects |
| GET    | `/api/job/:id`            | Poll an async video / music generation job's status |
| GET    | `/api/import/:id`         | Poll a durable `.zip` RAG import workflow's status (v0.26.0) |
| GET    | `/api/documents`          | List uploaded RAG documents (optional `?project_id=N` filter) |
| POST   | `/api/documents`          | Upload, chunk, embed, and store a doc (or a `.zip` to import many at once, v0.25.0) |
| GET    | `/api/documents/:id`      | Document metadata plus first chunks preview |
| DELETE | `/api/documents/:id`      | Cascade delete of doc, chunks, vectors, memberships, and original R2 file |
| GET    | `/api/projects`           | List the caller's projects with document counts |
| POST   | `/api/projects`           | Create a project (`{name, description?, system_prompt?}`) |
| GET    | `/api/projects/:id`       | Project metadata plus its attached documents |
| PATCH  | `/api/projects/:id`       | Update name / description / system prompt |
| DELETE | `/api/projects/:id`       | Delete a project; its documents are kept |
| POST   | `/api/projects/:pid/documents/:did` | Attach a document to a project |
| DELETE | `/api/projects/:pid/documents/:did` | Detach a document from a project |
| POST   | `/api/projects/:id/import-discord` | Import a DiscordChatExporter JSON export into a project |
| GET    | `/api/artifact/*`         | Stream an R2 object, gated by ownership |

### Model types

- `chat`: text generation. Accepts vision attachments on vision-capable models. Audio attachments are transcribed via Whisper. Video attachments are 8 client-extracted keyframes. Text-file attachments (v0.24.0) are inlined into the prompt as a fenced block (any chat model).
- `image`: text-to-image generation. The system prompt field becomes the negative prompt. FLUX.2 models additionally accept up to 4 reference images (v0.16.0). Output is a JPEG/PNG in R2. Proxied models are usually opaque on Unified Billing; `openai/gpt-image-*` can be transparent PNG when `OPENAI_API_KEY` is set (v0.174.0).
- `tts`: text-to-speech. Output is audio (MP3 or model-default container) in R2.
- `stt`: speech-to-text transcription. Input audio, output text.
- `voice`: conversational/streaming STT (Deepgram Flux). A live WebSocket session, not a request/response turn; powers the standalone `/stt.html` panel and the [voice chat](#voice-chat) loop. Special-cased on both routing and UI (the chat path rejects it with a pointer to `/api/stt/stream`).
- `video`: text-to-video generation. Long-running (30s-3min); see "Long-running jobs" below.
- `music`: text-to-music generation. Long-running (30s-90s); see "Long-running jobs" below.

### Long-running jobs

Video and music generation can take 1-3 minutes per call, which exceeds the ~30-second post-response budget that Cloudflare Workers gives to `ctx.waitUntil`. These paths use [Cloudflare Workflows](https://developers.cloudflare.com/workflows/) (`LongRunWorkflow` in `src/index.ts`) for durable execution.

**Bulk ZIP import** (v0.26.0) reuses the same `LongRunWorkflow` binding with `kind: "zip_import"`. The uploaded archive is staged to R2, then the workflow expands it and ingests each inner file in its own step. The win here is different from video/music: it's not about wall-clock time but about subrequest budget. Each file's embedding is several subrequests, so a large archive done in one request could approach the per-invocation limit; one step per file gives each ingest a fresh budget. The client polls `GET /api/import/:id` for the summary. See [RAG ZIP import](#constraints).

The `[[workflows]]` binding in `wrangler.toml` declares this (one binding serves all three kinds; no new binding was needed for ZIP import). Two operational notes:

- Workflows are not supported in `wrangler dev --remote`. Local dev mode is fine; deploy to test the Unified Billing video and music paths and ZIP import.
- To inspect a stuck job: `npx wrangler workflows instances describe skyphusion-longrun <job_id>` shows the per-step status, retry count, and any error messages.
- ZIP import stages archives under the `tmp/` prefix and deletes them in its `cleanup` step. Add an R2 lifecycle rule to sweep any leaks from a failed workflow: `npx wrangler r2 bucket lifecycle add <your-bucket> tmp-staging-cleanup tmp/ --expire-days 1 --force` (see [step 3 of the Quickstart](#3-create-the-r2-bucket)).

## Multimodal handling

**Images.** Native `image_url` content blocks to vision-capable chat models. Downscaled to 1280px max dimension client-side. 4 MB raw cap. FLUX.2 reference images (image-gen, not chat) use a separate 512px max-dim path.

**Audio.** Transcribed via `@cf/openai/whisper-large-v3-turbo` before the model call. Transcript text is prepended to the user message. Raw audio is dropped (not stored). 20 MB cap.

**Video.** Client-side keyframe extraction via HTML5 video + canvas. Eight evenly-spaced frames are pulled at upload time and sent as image content blocks to a vision-capable chat model. The original video file is never uploaded to the worker. This is sampled-frames understanding, not true temporal video reasoning. 100 MB cap on regular video uploads is a browser-side sanity limit.

**Text files (v0.24.0).** Attach any text-based file (yaml, json, csv, source code, logs, markdown, etc.) to a chat turn and its contents are inlined into the prompt as a fenced block for the model to analyze, on any chat model (no vision requirement). The frontend decodes the file to UTF-8 text; the worker rejects bytes that don't decode to usable text (binary formats) and truncates very large files at 200k chars to protect the context window. 2 MB browser-side upload cap. This is distinct from RAG document upload (sidebar): inline attachment puts the whole file in this one turn's context, whereas RAG embeds the file for retrieval across turns.

## Storage and cost

D1 holds metadata and structured JSON pointing to R2 keys. R2 holds binary bytes. Each R2 object carries `customMetadata.user_email` for ownership checks. `DELETE /api/history/:id` cleans up the corresponding R2 objects best-effort.

Workers AI billing is per-token / per-image / per-minute depending on model. Free tier is 10,000 neurons per day across all Workers AI usage. Image generation burns through neurons faster (roughly 1,600 to 6,400 per image). Beyond the free tier, the Workers Paid plan is required at $5/month, with usage at $0.011 per 1,000 neurons.

D1 is roughly $0.75/GB-month for storage. R2 is roughly $0.015/GB-month with no egress fees inside Cloudflare. Free tiers on D1 and R2 cover small personal use indefinitely.

Anthropic (Claude), xAI (Grok), OpenAI chat, Google Gemini, and proxied image / video / music models bill against your Cloudflare account via Unified Billing. Web search through the `SEARCH` service binding stays on your Cloudflare account (no third-party search API). Wikipedia is free. See per-provider sections below.

## Anthropic models (Unified Billing)

The Anthropic entries in the model menu (Claude Opus 4.8, Opus 4.7, Opus 4.6, Sonnet 4.6, Haiku 4.5) run on Cloudflare Unified Billing as of v0.93.0 (they were BYOK before that). The `env.AI.run()` binding doesn't carry Anthropic's native payload shape, so the worker hits the AI Gateway's Anthropic provider endpoint directly with Anthropic-native payloads, but keyless: it sends `cf-aig-authorization: Bearer <CF_AIG_TOKEN>` and no `x-api-key`, so Cloudflare provides the upstream credentials and bills the call. The gateway still wraps it for observability, caching, and rate-limiting.

All five Claude entries support SSE streaming (v0.13.0). Streaming events normalize to the same envelope as Workers AI / xAI / OpenAI streams, so the client doesn't see Anthropic's native event vocabulary.

### Setup

1. Enable Unified Billing for Anthropic on your gateway: Dashboard > AI > AI Gateway > select your gateway > turn on Unified Billing, and confirm a payment method is on the Cloudflare account.
2. Set the gateway token (also covers Authenticated Gateway if enabled):
   ```
   npx wrangler secret put CF_AIG_TOKEN
   ```
   The token must be a Cloudflare API token with AI Gateway Run authorization.
3. Redeploy: `npm run deploy`

`CF_AIG_TOKEN` is required; without it the Anthropic dispatch throws a clear error rather than silently failing auth. There is no `ANTHROPIC_API_KEY` anymore.

Billing: the call bills against your Cloudflare account at Anthropic's per-token rates through Unified Billing. Gateway caching can reduce duplicate-prompt costs.

## xAI / Grok models (Unified Billing)

Grok 4.3 and Grok 4.20 (Multi-Agent and Reasoning variants) run on Cloudflare Unified Billing. Like Anthropic, the worker hits the AI Gateway's xAI provider endpoint with `cf-aig-authorization: Bearer <CF_AIG_TOKEN>` and no deployer API key. xAI's chat API is OpenAI-compatible, so no message transform is needed beyond what `callXai` already handles.

All four Grok entries support SSE streaming as of v0.16.0. The streaming path requests `stream_options.include_usage: true` so token counts arrive in the final pre-`[DONE]` frame.

### Setup

Same as Anthropic: enable Unified Billing for xAI on your gateway, set `CF_AIG_TOKEN`, redeploy. There is no `XAI_API_KEY` secret for chat.

Note: Grok 4.x are reasoning models and expect `max_completion_tokens` rather than the legacy `max_tokens` field. The worker handles this internally. If you swap in older Grok variants (the grok-3 family was retired May 15, 2026), check xAI's docs for which field they expect.

Billing: the call bills against your Cloudflare account at xAI's per-token rates through Unified Billing.

## OpenAI models (Unified Billing)

GPT-5.5, GPT-5.4, GPT-5.4 mini, and o4-mini (a reasoning model) are routed through Cloudflare Unified Billing, not BYOK. Unlike the xAI chat provider, there is no OpenAI dispatch helper and no `OPENAI_API_KEY` secret for chat: these models ride the generic `env.AI.run("openai/<model>", { messages })` path, the same call surface as the Workers AI hosted chat models, and Cloudflare handles auth and billing against your CF credits.

This is a deliberate re-introduction. OpenAI chat shipped as BYOK in v0.11.0 and was removed in the v0.14.0 consolidation in favor of Unified Billing. These entries come back on the Unified Billing side of that same decision, so they are not a revert of v0.14.0; the BYOK chat path stays gone.

OpenAI **chat** stays Unified Billing only (no deployer key). OpenAI **image** has one optional carve-out (restored v0.174.0 after prism#93 retired it in v0.166.0): set `OPENAI_API_KEY` and `gpt-image-*` call `api.openai.com` with `background: "transparent"` + `output_format: "png"`, because the CF proxy schema is strictly `{ prompt, images, quality, size, style }` and 7003-rejects those fields. Unset key → opaque proxy. See the Image generation section below.

Responses-API catalog entries (`openai/gpt-5.5-pro`, `gpt-5.6-sol` / `terra` / `luna`, v0.173.0) use `api: "responses"` and `buildOpenAIResponsesBody` / the Responses SSE frames; Chat Completions models omit the flag.

Two current limitations:

- **Streaming (v0.21.1).** SSE works via `callOpenAIStream` (`src/providers/openai.ts`) + `interpretOpenAISSEFrame` (`src/parsers/openai-sse.ts`), the binding-based path shared with Workers AI rather than a direct provider endpoint. The interpreter tolerates both frame shapes the proxy may emit (OpenAI-native `{choices[].delta}` and CF-normalized `{response}`), so it is shape-agnostic. Confirmed live against gpt-5.5, including token-usage on the final frame. `POST /api/chat` (non-streaming) remains available as a fallback.
- **Text in / text out.** `capabilities` is empty, so the attach affordance stays off. Multimodal input through the proxied binding is unverified.

Like all Unified Billing models, these appear in the menu but will fail until you enable Unified Billing in the AI Gateway dashboard and fund it with credits. Output and token-usage parsing is handled by `extractOutput`/`extractUsage` in `src/output-extract.ts`, which cover both the OpenAI chat-completions (`{choices[]}`) and Responses API (`{output[]}`) shapes.

## Google Gemini models (Unified Billing)

Gemini 3.1 Pro (`google/gemini-3.1-pro`) is proxied through Unified Billing. Unlike the OpenAI proxied models, Gemini is **not** OpenAI-shaped through the binding, so it has its own provider module (`src/providers/google.ts`) with a transform in both directions, the same pattern as Anthropic:

- **Request:** the worker's internal OpenAI-style message array is transformed to Gemini's native `{ contents: [{ role, parts: [{ text }] }] }`. Roles map `assistant -> model` (Gemini has no "assistant"), and the system prompt is hoisted out of the turns into `systemInstruction` rather than sent as a `system` turn.
- **Response:** Gemini returns `{ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount, candidatesTokenCount } }`. `extractOutput`/`extractUsage` have branches for both.

Dispatch is unambiguous despite `provider: "google"` also being used for Veo (video) and Nano Banana (image): handlers dispatch on model type first, so a `type: "chat"` Google model only ever reaches `runChat`. Streaming as of v0.21.4 via `callGeminiStream` + `interpretGeminiSSEFrame`, with a dual-mode delta reconciler that handles incremental or cumulative chunks. Text-only (the model is multimodal, but vision input is deferred). Confirmed live against gemini-3.1-pro.

The rest of the Gemini family (`gemini-3-flash`, `gemini-2.5-pro/flash`, the flash-lites) share this exact request/response shape, so they are catalog-only additions on this module once each is spot-checked.

## Video generation (Unified Billing)

All 16 video models route through Unified Billing via `env.AI.run`. Cloudflare manages provider auth and bills your CF account directly. Enable Unified Billing in the AI Gateway dashboard and fund it with credits before using these models; otherwise calls fail with code `2021: Invalid User Credentials`.

Per CF docs, BYOK is not supported for third-party models called through the AI binding, so every partner model (including xAI Grok Imagine Video) uses the same Workflow-backed path.

### Model availability matrix

| Model | Works today | Notes |
|---|---|---|
| `xai/grok-imagine-video` | needs CF credits | 8s default |
| `google/veo-3.1`, `veo-3.1-fast` | needs CF credits | route through `env.AI.run` |
| `bytedance/seedance-2.0`, `seedance-2.0-fast` | needs CF credits | CF partner, no public API |
| `minimax/hailuo-2.3`, `hailuo-2.3-fast` | needs CF credits | CF partner, no public API |
| `runwayml/gen-4.5` | needs CF credits | CF partner |
| `alibaba/hh1-t2v` | needs CF credits | text-to-video |
| `alibaba/hh1-i2v` | needs CF credits | image-to-video; requires `image_url` (v0.21.5) |
| `pixverse/v6`, `v5.6` | needs CF credits | CF partner |
| `vidu/q3-pro`, `q3-turbo` | needs CF credits | CF partner |

The "needs CF credits" entries appear in the menu but will fail until you enable Unified Billing.

### Image-to-video (alibaba/hh1-i2v, v0.21.5; source flows v0.21.6)

`alibaba/hh1-i2v` animates a source image instead of generating from text alone. It's flagged `capabilities: ["image-input"]`, and `runVideo` requires a source image; without one the call 400s before a job is created. The param shape differs from text-to-video (image + integer `duration` + `720P`, no `aspect_ratio`/`generate_audio`), so `buildGenParams` (`src/longrun-params.ts`) selects the i2v shape when an image is present. Output is the same `{state, result:{video}}` envelope as the other video models, so it rides the existing workflow download-to-R2 step. Confirmed live (~100s for a 720P / 5s clip).

Three source flows (v0.21.6), resolved into one of two workflow params:
- **Uploaded attachment** -> stored to R2 (`r2Put`), the key passed through; resolved to a data URI in the workflow.
- **`image_key`** (an existing R2 key, e.g. a prior Nano Banana Pro output) -> same R2-key path. This is the chaining flow.
- **`image_url`** (a fetchable external URL) -> passed straight through.

The upstream accepts base64 `data:` URIs (it re-uploads them to its own object store), so no presigned-URL signer is needed: `r2KeyToDataUri` reads the R2 object and inlines it as a data URI. The resolution happens **inside the workflow step**, not at submit, so the multi-MB base64 never rides the Workflow event payload (~1 MiB cap); only the short key does. `r2KeyToDataUri` enforces the same ownership check as `/api/artifact` (the object's `customMetadata.user_email` must match the requester), so `image_key` can't reference another user's object.

**Cloudflare-side image-to-video pipeline:** generate an image with `google/nano-banana-pro`, take its `output_artifact.key`, and pass it as `image_key` to `alibaba/hh1-i2v`. The image never leaves R2 or becomes a public URL, and both stages bill through the one gateway. Confirmed live end to end.

Known follow-ups: a dimension check (hh1-i2v wants the source >=300x300, aspect 1:2.5 to 2.5:1) would fail fast at submit rather than ~100s into a job; a one-call "animate this artifact" convenience endpoint would skip re-specifying the model.

### Enabling Unified Billing

1. https://dash.cloudflare.com -> AI -> AI Gateway -> your gateway -> Settings
2. Find the Unified Billing section (open beta as of November 2025)
3. Enable it and purchase credits ($20 covers ~40-50 video gens depending on model)
4. No code change required; the existing `env.AI.run` path activates automatically once credits are available

### Architecture

Unified Billing video and music run through Cloudflare Workflows (v0.12.0+). The `LongRunWorkflow` class invokes the model, downloads the artifact, uploads to R2, and finalizes the D1 row across independently-retryable steps.

1. Client POSTs to `/api/chat` with a video model. Worker writes a `status='pending'` row to D1 and returns immediately with `{ id, status: "pending", job_id }`.
2. Background work: a Workflow instance starts; the `LongRunWorkflow` class blocks on `env.AI.run("provider/model", ...)` until the video is ready, then downloads and re-hosts.
3. When complete, the workflow uploads video bytes to your R2 bucket and updates the D1 row to `status='done'`.
4. Client polls `GET /api/job/:id` every 5 seconds. This endpoint reads D1 only (no provider calls per poll).
5. Frontend renders `<video controls>` pointing at `/api/artifact/:key` once `status='done'`.

If the job fails at any stage, the row gets `status='failed'` with a descriptive `job_error`. The history list shows a warning icon and the chat detail view shows the error message.

### Defaults

The worker submits with `duration: 8s`, `aspect_ratio: "16:9"`, `resolution: "720p"`, `generate_audio: true`. Per-model parameter customization is a backlog item; param-shape iteration for individual partners as each is exercised in production.

### Cost discipline

Video gen is the most expensive feature in this playground.

- The worker has no per-user rate limiting. If you make the URL public, add rate limits at the AI Gateway level.
- Each generation creates an R2 object (~5-30MB per 8s clip). Use `DELETE /api/history/:id` or `DELETE /api/conversations/:id` to clean up.
- Unified Billing prices: visible at https://dash.cloudflare.com under AI > Models > [model] > Pricing. CF marks up upstream provider costs.

## Speech-to-text (Whisper, standalone)

Attach an audio file, pick a Whisper model, click Run. The worker calls Whisper directly via `env.AI.run` (no async; Whisper completes in seconds) and stores the transcript as the chat's `output` text. The audio's bytes are not persisted; only the transcript is kept on the row's attachment record, same convention as the chat-path audio attachments.

Three one-shot models are exposed:
- `@cf/openai/whisper-large-v3-turbo` (default; best quality, multilingual)
- `@cf/openai/whisper` (general purpose, slightly older)
- `@cf/deepgram/nova-3` (Deepgram Nova-3; accurate)

All three are hosted on Workers AI (no Unified Billing needed). Cloudflare retired `@cf/openai/whisper-tiny-en` on 2026-11-20 and names Nova-3 as its replacement.

## Voice chat

Talk to any chat model in the catalog and hear it talk back, hands-free. This is
one of the headline features: a full **speech in, speech out** loop over any text
model on the list, running entirely on Cloudflare with no third-party STT/TTS.

**Use it:** select a chat model, click the mic button in the composer (it only
appears for chat models), and start talking. When you finish a thought, the model
answers in the transcript and the answer is spoken aloud. Then it resumes
listening. The mic pulses while live; click it again to stop. A status line shows
the state (listening / thinking / speaking). The conversation is saved to history
exactly like a typed chat, so you can scroll back or continue it by text later.

**How it works:**
- **STT (Deepgram Flux).** `@cf/deepgram/flux` is a WebSocket-only conversational
  STT model with built-in turn detection. The browser opens a WebSocket to
  `/api/stt/stream`, which the worker forwards to a per-session **`SttSession`
  Durable Object**. The DO opens the upstream Flux socket via
  `env.AI.run("@cf/deepgram/flux", { ... }, { websocket: true })` and bridges
  audio up (linear16 PCM @ 16 kHz) and turn events down. It accepts the browser
  socket with the **Hibernation API** and persists the final transcript to D1 on
  close (a plain Worker has no reliable post-101 hook to write history).
- **The loop.** On each `EndOfTurn` event, the client sends the utterance to the
  selected chat model through the normal send path (full conversation context,
  RAG, projects, web search all apply), then POSTs the reply to **`/api/tts`**,
  which synthesizes it with **Aura-2** and streams the audio straight back (no
  history row, since the loop speaks every reply). The mic is muted while the
  model is thinking/speaking so it does not transcribe its own voice.

**No setup:** both Flux and Aura-2 are Workers AI models on the `env.AI` binding,
so voice chat needs no extra keys or services beyond the base deploy.

A standalone transcription-only panel lives at `/stt.html` (same Flux engine,
saves transcripts to history). Conversational/voice models are surfaced as a
`type: "voice"` catalog entry, special-cased on both the routing and UI sides
(they are a live session, not a request/response turn).

## Music generation (MiniMax Music 2.6)

Same Workflow-based architecture as Unified Billing video gen, single model in the catalog: `minimax/music-2.6`. Generates full songs with vocals from a style/mood prompt and optional lyrics, or instrumental tracks. Output is an MP3 stored in R2.

Input fields:
- `user_input` -> `prompt` (style/mood/genre, ~10-300 chars). Example: `"Indie folk, melancholic, introspective, longing, solitary walk, coffee shop"`
- `system_prompt` -> `lyrics` (optional, ~10-3000 chars). Supports structure tags: `[Intro]`, `[Verse]`, `[Chorus]`, `[Bridge]`, `[Outro]`

This is a Cloudflare-proxied (third-party) model, so it requires Unified Billing on the gateway. It will fail with the same `2021: Invalid User Credentials` error as the other 14 Unified-Billing video models until credits are funded.

## Image generation

**23** image models in `src/models.ts` (or `GET /api/models?type=image`): Google Nano Banana Pro / 2 / 2.1 / 2 Lite, Imagen 4, GPT Image 1.5 / 2, Recraft V4 / V4.1 / V4.1 Pro / V4.1 Flash, xAI Grok Imagine Image (+ Quality, 2.0), ByteDance Seedream 5.5 / 5 Pro / 5 Lite, FLUX 2 Klein 9B/4B, FLUX 2 Dev, FLUX-1 schnell, Lucid Origin, Phoenix 1.0. The six FLUX/Leonardo models run through Workers AI (no Unified Billing required); the rest are proxied partner models on Unified Billing (need CF credits). GPT Image 1.5 / 2 are opaque on the proxy by default; **optional deployer BYOK (v0.174.0):** set `OPENAI_API_KEY` for transparent PNG via `api.openai.com` (ignored in public mode, v1.0.5).

### Google Nano Banana Pro (Unified Billing, v0.21.2)

`google/nano-banana-pro` is Google's higher-quality image model, proxied through Unified Billing rather than hosted on Workers AI. Its schema differs from the `@cf` models, so `runImage` has a dedicated `provider: "google"` branch (verified against the CF model page):

- **Input** is `{ prompt, output_format }` with `additionalProperties: false`. The `@cf` shape (`width`/`height`/`steps`/`negative_prompt`) is rejected, so `system_prompt` (which maps to `negative_prompt` for `@cf` models) is unused here.
- **Output** is a URL, not base64, in the same `{ state, result }` envelope as video/music: `{ state: "Completed", result: { image: "<url>" } }`. The worker fetches the URL and stores the bytes in R2.
- First pass is **text-to-image only**. The schema's `image_input[]` (up to 3 reference images for editing) is a later add, mirroring the FLUX.2 reference-image work.
- Generation is synchronous and observed around 20s. If a busier moment or a higher resolution pushes it past the worker's wall-clock budget, the fallback is to route it through `LongRunWorkflow` like video gen. `ai_gateway_log_id` stays null on the persisted row (the proxied response carries routing info in `gatewayMetadata` instead).

### Proxied image models (v0.22.0)

`runImage` routes every model with a `provider` field (Nano Banana, GPT Image 1.5 / 2, Recraft V4) through one proxied path; the `@cf` models have no `provider` and take the Workers AI path. Per-model request shape comes from `buildProxiedImageParams` (`src/proxied-image-params.ts`), because each proxied schema is `additionalProperties: false` and rejects the `@cf` `{ width, height, steps, negative_prompt }` shape.

- **Recraft V4** (`recraft/recraftv4`, Unified Billing) is opaque and art-directed (strong composition and text rendering). The CF proxy exposes no alpha control, only an opaque `background_color`. It returns WebP; the worker stores it with the response content-type, so no format is hardcoded.

- **GPT Image 1.5 / 2** (`openai/gpt-image-1.5`, `openai/gpt-image-2`) are opaque through the Unified Billing proxy by default (`{ prompt, quality, size }`; proxy 7003-rejects `background`/`output_format`). **Optional BYOK (v0.174.0):** when `OPENAI_API_KEY` is set, `runImage` calls `api.openai.com` via `src/providers/openai-image.ts` for transparent PNG. Public mode ignores the secret (v1.0.5, prism#193).
- **xAI Grok Imagine** (`xai/grok-imagine-image`, `-quality`): request `response_format: "b64_json"` on Unified Billing (CF-managed ZDR credentials reject URL format). `extractProxiedImageAsset` accepts URL or inline base64.
- **Recraft** (`recraft/recraftv4*`): bare `{ prompt }` only (v0.174.1/v0.174.2); legacy `style` enums and Pro `1024x1024` size are rejected upstream.

Proxied image models return a URL and/or inline base64 in the `{ state, result }` envelope. The worker stores bytes in R2 (fetching when `kind === "url"`, decoding when base64).

### FLUX.2 reference images (v0.16.0)

The three FLUX-2 models (Klein 9B, Klein 4B, Dev) accept up to 4 reference images for image-to-image generation. When you select a FLUX-2 model in the image-gen UI, an attach row appears alongside the prompt and negative-prompt fields. Pick up to 4 images; each is downscaled client-side to 512px max dimension (per the model spec) and sent as `input_image_0` through `input_image_3` multipart form fields.

FLUX-1 schnell, Lucid Origin, and Phoenix 1.0 are text-to-image only; no reference image input.

### Gateway routing quirks

As of 2026-Q1, three Workers AI image-gen models have transport-layer incompatibilities with the AI Gateway:

- **FLUX-2 family** requires multipart-form input. Gateway can't proxy stream input.
- **Phoenix 1.0** returns ReadableStream output. Gateway can't proxy stream output.

The worker detects these models and bypasses the gateway, calling `env.AI.run` directly. Cost: no AI Gateway observability/caching for these specific models (the persisted row's `ai_gateway_log_id` stays null). FLUX-1 schnell and Lucid Origin work through the gateway normally.

## Retrieval-Augmented Generation

Upload a file of any type via the sidebar (v0.23.0); the worker chunks it (~500 chars with 50-char overlap), embeds each chunk via `@cf/baai/bge-base-en-v1.5` (768-dim, free Workers AI), and upserts to a Vectorize index. Chunks are also stored in D1 keyed by their Vectorize vector_id so retrieval can look up source text from a vector hit.

### Using docs in a chat

Pick any chat model, check the "use my docs" box that appears next to the run button (only visible when you have at least one document uploaded), and hit Run. The worker embeds your prompt, queries Vectorize for the top 5 nearest chunks, looks up their text in D1, and folds them into the system prompt before calling the LLM.

The retrieved chunks appear above the model's response with filename, chunk index, and similarity score, so you can see exactly what context was used. Click the score row to expand the chunk's full text. The retrieved context is persisted with the chat row, so reloading from history shows the same chunks.

### Setup (one-time, before deploying for the first time)

```
# Create the Vectorize index (768 dimensions for BGE-base, cosine similarity)
npx wrangler vectorize create skyphusion-llm-vec --dimensions=768 --metric=cosine
# ...and its user_email metadata index, before any document is uploaded
npx wrangler vectorize create-metadata-index skyphusion-llm-vec --property-name=user_email --type=string

# Apply the full schema to a FRESH database. schema.sql is the canonical
# full schema for new deployments. Do NOT re-run it against a database that
# already has tables: it contains non-idempotent ALTER statements that abort
# the whole transaction on re-run. For an existing deployment, use the
# per-release delta files instead (see "Migrating an existing deployment").
npx wrangler d1 execute skyphusion-llm --remote --file=schema.sql
```

### Constraints

- **File types**: any file (v0.23.0). PDFs are extracted per page and spreadsheets (`.xlsx`/`.xls`) per sheet; every other file is read as UTF-8 text, which covers `.txt`/`.md` plus CSV, JSON, HTML, XML, source code, logs, config, and so on. Files whose bytes don't decode to usable text (binary formats like `.docx`, images) are rejected with a clear message rather than embedded as garbage. Scanned/image-only PDFs are still unsupported (they need OCR, deferred); modern PDFs created from Word/Pages/LaTeX/Google Docs export work fine.
- **ZIP import** (v0.25.0; durable via Workflows in v0.26.0): upload a `.zip` and the worker expands it, ingesting each inner file as its own document (using the in-zip path as the filename). Decompression is zero-dependency (a hand-rolled central-directory parser plus the Workers-native `DecompressionStream`); stored and deflate entries are supported, encrypted/zip64/other-method entries are skipped. Guards: 10 MB compressed cap (shared with regular uploads), and on expansion max 200 files, 50 MB total uncompressed, 10 MB per inner file. Unreadable inner files are skipped with a reason and reported, not fatal. As of v0.26.0 the import runs in a `LongRunWorkflow` (one step per file, each with a fresh subrequest budget), so large archives import without hitting the Worker per-invocation subrequest limit; the upload returns a `job_id` and the client polls `GET /api/import/:id`.
- **Max file size**: 10MB per upload.
- **Knowledge base**: per-user (scoped by `Cf-Access-Authenticated-User-Email`). By default all your uploaded docs are one corpus; selecting a project narrows retrieval to that project's documents (see [Projects and knowledge stores](#projects-and-knowledge-stores)).
- **Retrieval default**: top-K = 5 chunks. Change `RETRIEVE_TOP_K` in the worker if you want more or fewer.
- **Chunks store the raw text in D1**. R2 keeps the original file too for audit and potential re-processing on a future model swap.
- **Chunking boundaries**: For PDFs, chunks never cross page boundaries (so the "page X" metadata stays meaningful). For XLSX/XLS, chunks never cross sheet boundaries. For TXT/MD, no such boundary; chunks flow freely.
- **Source location**: Retrieved chunks show their page (PDFs) or sheet name (spreadsheets) in the UI, and that location is also included in the system prompt the model sees.
- **Deleting a document** cleans up: vector IDs in Vectorize, chunk rows in D1, the document row in D1, and the original file in R2.
- **Worker bundle size**: with `unpdf` (~500KB) and `xlsx` (~500KB) bundled, the compressed worker exceeds the free-tier 1MB limit. **Workers Paid plan ($5/month) is required as of v0.11.0.**

**Note on the xlsx dependency:** SheetJS stopped publishing to the npm registry several years ago; the `xlsx` name on npm is permanently stuck at 0.18.5. We install directly from SheetJS's CDN tarball URL (`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`), which gives us the current maintained version. The package still imports as `xlsx` so the code is unchanged. To upgrade, change the URL in `package.json` to point at the new version's tarball.

## Cross-model artifact reuse (v0.21.7)

A model can use what a previous model generated in the same conversation, without download/re-upload. Generate an image with `google/nano-banana-pro`, then switch to `alibaba/hh1-i2v` and the image is already the source; switch to a vision chat model and ask about it; switch to a FLUX.2 model and use it as a reference.

The mechanism is **attachment-by-reference**. An image or full-video attachment may carry an R2 `key` (an artifact already produced in the conversation) instead of inline `data`. `resolveAttachmentKeys` hydrates the key to data once, at the request dispatch boundary, before routing, via `r2KeyToDataUri`, so every consumer (vision chat, FLUX.2 reference, image-to-video) works unchanged. Ownership is enforced: the object's `customMetadata.user_email` must match the requester, so a client can't reference another user's artifact.

The frontend carries the most recent conversation image forward automatically when you switch to an image-consuming model (unless you attached your own). Image-to-video receives it via the `image_key` field; vision chat and FLUX.2 receive it as an attachment-by-key. Video-as-input carry-forward is supported on the backend but not yet auto-wired in the UI.

## Projects and knowledge stores

Projects (v0.20.0+) group documents and conversations under a named context with its own default system prompt and retrieval scope. The intended use is to separate organizational contexts: a legal-research project bundles case PDFs with a paralegal system prompt; a worldbuilding project bundles fiction notes and an in-character collaborator prompt. The same document can live in multiple projects.

**Creating and using a project.** The sidebar has a Projects section above Documents. Create a project (name, optional description, optional system prompt); it becomes active and shows as a chip next to the model picker. While a project is active:

- "use my docs" retrieval is scoped to just that project's attached documents, instead of your whole corpus.
- The project's system prompt becomes the default for new chats. A per-turn system prompt still overrides it; an empty per-turn prompt falls back to the project's.
- New conversations are tagged with the project. The sidebar shows a project chip on each tagged conversation, and any conversation can be moved between projects (or out of any project) via the move control on its row.

Click the active project's chip `x`, or click the active project again in the sidebar, to deactivate (back to full-corpus retrieval and no default prompt).

**Attaching documents.** The "docs" action on a project row opens a modal with a checkbox per uploaded document; checking attaches, unchecking detaches. Changes apply immediately. Deleting a project keeps its documents (they may belong to other projects); deleting a document removes it from every project.

**Scoping internals.** Retrieval with a project active over-fetches from Vectorize (3x top-K), then filters to the project's documents in D1 and caps at top-K, so a project with few matching documents still returns relevant chunks. All project data is per-user; cross-user reads return 404, cross-user writes are rejected.

### Discord ingestion (v0.20.3+)

Import an archived Discord channel into a project from a [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter) (DCE) JSON export.

**Exporting from Discord.** Use DCE's JSON format, and do **not** disable markdown processing (export *without* `--markdown false`). Markdown processing is what unwraps mentions to readable `@username` and custom emoji to `:name:`; leaving the raw `<@1234>` tokens in makes the text worse for retrieval. A single low-traffic channel or a date-bounded export keeps the file under the 10MB upload cap. CLI example:

```
DiscordChatExporter.Cli export -t <TOKEN> -c <CHANNEL_ID> -f Json \
  --after 2024-01-01 --before 2024-02-01 -o export.json
```

**Importing.** Open a project's "docs" modal; the "import a Discord export" section has a file picker and an "include bot messages" toggle (on by default; turn off if a dicebot or similar floods the channel). The export is parsed, chunked, embedded, and attached to the project as a document.

**How it's chunked.** Instead of the fixed-window splitter used for documents, Discord messages are grouped into conversation units: consecutive messages in the same channel within a time gap (default 15 minutes) form one unit, formatted as a readable transcript with a channel header and `Author (timestamp): text` lines. Units larger than the target size split on message boundaries with the header repeated. Each chunk records its channel, author set, and time range (the `channel`, `authors`, `sent_at_start`, `sent_at_end` columns on `chunks`), which v0.20.5 retrieval filters will use.

**What's kept and dropped.** Default and reply messages with text content are kept. System notifications (joins, pins, thread-created, calls) and empty-content messages (attachment-only) are dropped. Raw parsed messages are also stored in the `project_messages` table so the corpus can be re-chunked later (e.g. with an improved chunker) without re-uploading the export.

**Limits.** Exports over the 10MB worker request limit are not yet supported; split by date range or channel for now (presigned upload for large exports is planned for v0.20.6). The parser validates the export shape and rejects non-DCE JSON with a diagnostic error rather than producing garbage.

## Web search

An opt-in retrieval source (v0.17.0) that retrieves at request time and folds the snippets into the system prompt. Runs in parallel with RAG, so a single turn can pull from your uploaded docs, the skyphusion-search corpus, and Wikipedia. The corpus half is Skyphusion public repos, not the open web. Wikipedia is the reference half.

### How it works

When you check the "search the web" toggle next to the run button (chat models only), the worker fires two parallel queries on each turn:

1. **skyphusion-search** for corpus hits. A service binding (`SEARCH`, entrypoint `SearchEntrypoint`) calls `search(question)` on the `skyphusion-search` Worker and reads `{ chunks }`. With the binding absent, the chat response reports `sources.web.status` `absent`. A thrown call reports `failed`. When the RPC throws `empty_question`, `question_too_long`, `rate_limited`, or `search_unavailable`, the error string is that code. An empty `chunks` array reports `ok` and count 0. Those three are different.
2. **Wikipedia** for reference and lore. No API key needed. Returns titles + HTML-stripped snippets via the public MediaWiki search endpoint. Unchanged: it still answers when the web source fails or is absent.

Both have an 8-second per-source timeout. If one fails or times out, the other still returns its hits. The chat JSON (and the stream `done` event) includes `sources.web` and `sources.wikipedia`, each `{ status, count, error? }`. `web_search_error` is set only when the web source failed. Results are persisted in the same `retrieved_context` column alongside any RAG chunks from the same turn, with a `source_type` discriminator so the UI can render web results (title + clickable URL + snippet) distinctly from doc chunks.

Per-turn opt-in: the toggle is not sticky across turns. Each turn decides independently whether to search. Web search and RAG can be on simultaneously; the model sees both in the system prompt.

### Setup

Uncomment the service binding in your `wrangler.toml` (it ships commented out in `wrangler.example.toml`) and redeploy. Wikipedia needs no config.

```toml
[[services]]
binding = "SEARCH"
service = "skyphusion-search"
entrypoint = "SearchEntrypoint"
```

The binding calls the named entrypoint, not `POST /ask`. There is no Origin header and no Turnstile token. The search worker's script must export `SearchEntrypoint` (search-mcp). Keep the `[[services]]` block commented out if that worker is not on your account.

### Caveats worth knowing

- **Token budget.** Each turn with web search on adds roughly 2000-4000 tokens to the system prompt (up to 5 corpus snippets and 3 Wikipedia snippets). Long campaigns or document-heavy RAG turns may push against your model's context window.
- **Same-account call.** The binding does not leave your Cloudflare account and does not use a third-party search API. Search-every-turn would still burn context tokens, so the per-turn toggle is intentional.
- **The search worker can still refuse the call.** `search` throws `empty_question`, `question_too_long`, `rate_limited`, or `search_unavailable`. A refusal comes back as `sources.web.status` `failed` with that error code, and Wikipedia hits stay. An empty `chunks` array is `ok` with count 0.
- **No fact-checking.** Web snippets are supplementary context, not authoritative. The system prompt tells the model so. Verify anything that matters before quoting it.
- **Wikipedia User-Agent.** The worker identifies itself per Wikimedia's policy. If you fork to a different repo name, update the UA string in `searchWikipedia` so you're not lumped in with anonymous scrapers.

### When it shines

- **Worldbuilding lore**: "Norse trickster mythology," "Edo period yokai," "Welsh place name etymology." Wikipedia alone covers most of this.
- **This org's own docs**: how a Skyphusion repo is put together. That is what the corpus index holds. It is not a news search.
- **Mixed RAG + web**: your campaign uses a setting bible (uploaded as a doc) plus Wikipedia. Toggle both; the model sees both context blocks.
- **Niche reference**: "17th-century apothecary daily routine," "Victorian funeral customs," anything where you want flavor without writing it yourself.

### When to leave it off

- Timeless concepts (math, physics, philosophy). Adds latency and noise.
- Anything already covered by your RAG corpus where the model just needs to synthesize across it.
- Pure prose work (rewriting, formatting, translation) where retrieval isn't relevant.

If your use case is the legal-research pattern (citation accuracy matters, sources need to be verifiable in court), this is the wrong tool. Curated periodic ingest into Vectorize is the right shape for that, not query-time search.

## Streaming


Wire format:

```
data: {"type":"delta","text":"..."}
data: {"type":"done","row_id":N,"latency_ms":N,"tokens_in":N|null,
       "tokens_out":N|null,"cost_usd":N|null,"conversation_id":"...","turn_index":N}
```

Or, on error:

```
data: {"type":"error","message":"..."}
```

Provider-native event types (Anthropic's `message_start`/`content_block_delta`/etc., xAI/Workers AI/OpenAI OpenAI-style `data: [DONE]` sentinel, Gemini's candidate frames) are normalized server-side. The client sees only the envelope above.

Client disconnect aborts the upstream model call immediately via `AbortSignal`, stopping the token meter mid-generation. Partial responses are NOT persisted; only complete turns reach D1.

A reference client lives at `public/streaming-client.js` (drop-in vanilla-JS module). The frontend automatically picks the streaming endpoint when the selected model has `streaming: true`.

Note: AI Gateway does not surface `cf-aig-log-id` on proxied SSE responses, so streamed turns have `ai_gateway_log_id: null` in D1. Non-streamed turns still get the log ID.

## Editing the model menu

`MODELS` in `src/models.ts`. Each entry has:

- `id`: `@cf/{vendor}/{model}` for Workers AI, `anthropic/{model}` / `xai/{model}` / `openai/{model}` / `google/{model}` for Unified Billing chat, or `bytedance/{model}` / `minimax/{model}` / etc. for Unified Billing video and music partners.
- `label` for the picker
- `group` for the picker section heading
- `type`: `"chat"` | `"image"` | `"tts"` | `"video"` | `"stt"` | `"music"`
- `capabilities`: array. Currently only `"vision"` is recognized; applies to chat models only.
- `provider` (optional): `"workers-ai"` (default) | `"anthropic"` | `"xai"` | `"openai"` | `"google"` | `"moonshotai"` | `"bytedance"` | `"minimax"` | `"runwayml"` | `"alibaba"` | `"pixverse"` | `"vidu"` | `"recraft"` (Unified Billing). Drives the call dispatch.
- `api` (optional, OpenAI chat only): `"responses"` for Responses API models (v0.173.0); omit for Chat Completions.

Full Workers AI catalog: https://developers.cloudflare.com/workers-ai/models/. Skip anything tagged "Planned deprecation."

## Migrating an existing deployment

Upgrading an existing deployment? The full per-version migration runbook (delta
files, exact `wrangler d1 execute` commands, and the "never re-run `schema.sql`"
reasoning) lives in **[MIGRATIONS.md](MIGRATIONS.md)**.

## Local type check

```
npm run typecheck
```

Runs `tsc --noEmit`. The Workers build uses esbuild and skips type checking, so this script is the source of truth for type errors during development.

## See also

- **Write-up:** [Prism is open: sign up, bring your own Cloudflare AI Gateway](https://skyphusion.net/blog/prism-public/)
- **Labs hub:** [skyphusion.org](https://skyphusion.org) · **Blog:** [skyphusion.net](https://skyphusion.net)
- **Related:** [postern](https://github.com/skyphusion-labs/postern) (mailbox for humans and agents), [search-mcp](https://github.com/skyphusion-labs/search-mcp) (AI Search + ask widget), [vivijure](https://github.com/skyphusion-labs/vivijure) (AI film studio)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). PRs welcome. Current backlog items that would be especially welcome:

- **Tests for the parsers and transforms**: the SSE parsers are exercised by unit fixtures but not validated against real upstream responses. More golden fixtures from live captures would catch drift.
- **Discriminated-union refactor of `InputAttachment`**: currently a flat shape with optional fields; a proper tagged union would surface real assumptions in the code.
- **Provider-shared request builders**: `callXai` + `callXaiStream` share ~30 lines. Factor out URL/headers/body builders.
- **Upstream BYOK video poll throttle**: client polls every 5s; for long jobs the worker could throttle upstream status checks if a direct poll path is reintroduced.
- **Accessibility on the model picker**: keyboard-accessible (uses `<details>`) but missing `role="combobox"`, `aria-expanded`, `aria-controls`.
- **RAG chunking quality**: fixed-size chunking within page/sheet boundaries; recursive separator splitting would substantially improve retrieval on technical and legal docs.
- **True video understanding via Gemini routing**: the existing 8-keyframe sampling is a workaround; Gemini 2.5 / 3 Pro could handle real temporal video reasoning.
- **Additional Workers AI model entries**: new arrivals show up in the CF catalog regularly.

## Security

See [SECURITY.md](SECURITY.md) for vulnerability reporting.

## License

[AGPL-3.0-only](LICENSE). If you run this as a network service for users, AGPL-3.0 section 13 requires you to offer them the Corresponding Source of your running instance under the same license. The hosted instance at play.skyphusion.org satisfies this with a **Source code** link to this repository in the in-app account menu; if you run your own public instance, do the same (a visible in-app link to your source, plus this repository).

## Acknowledgements

Built and maintained by [SkyPhusion](https://x.com/rockrockenhaus).

Built on Cloudflare Workers, Workers AI, AI Gateway, D1, R2, Vectorize, Workflows, and Cloudflare Access. Image generation models courtesy of Black Forest Labs and Leonardo.Ai. Text-to-speech via Deepgram. Speech-to-text via OpenAI Whisper. Web search via the skyphusion-search Worker and Wikipedia.

## Hosted instance policies (play.skyphusion.org)

Prism is self-hosted software; run your own and you are the operator (see above). Separately,
Skyphusion Labs operates one public instance at **play.skyphusion.org** under its own instance
notices: [privacy](docs/legal/INSTANCE-PRIVACY.md) (what that instance retains and how to have it
cleared) and [acceptable use](docs/legal/INSTANCE-ACCEPTABLE-USE.md) (good-faith use, no wallet abuse,
and the CSAM / NCII bright line). These bind users of the hosted instance only, not self-hosters.
