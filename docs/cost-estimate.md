# Cost per chat row (estimate)

Each finished chat turn stores `chats.cost_usd` and returns it as `cost_usd` on
`POST /api/chat` and on the `done` event of `POST /api/chat/stream`.

**It is an estimate, not a bill.** It is for display. It is never an input to a
limit, a quota or a charge. In BYOK mode your own Cloudflare bill is the truth.

## How it is computed

- Rates live on the chat entries in `src/models.ts` as `pricing`: integer
  micro-USD per 1M tokens, plus `priced_at`, the date the rate was read from
  the model's Cloudflare page. Rates are copied by hand and go stale.
- `cost = ceil((tokens_in * in_rate + tokens_out * out_rate) / 1,000,000)` in
  integer micro-USD, one rounding step, up, done in BigInt. The USD figure is
  that integer divided by 1,000,000 once.
- `src/pricing.ts` has the code. `tests/pricing.test.ts` pins the arithmetic.

## When the value is null

Null means "unknown". It never means zero. A zero is stored only for a real
zero count on a priced model.

- The model has no `pricing` (all image, video, speech and music models; see
  prism#261).
- Either token count is missing, not an integer, negative, or above 10,000,000.
- The row is not a finished chat row.
- The model has a long-context price tier and the prompt is above the base-tier
  ceiling (`max_in_tokens`). Only the base tier is priced.
- Any pricing fault. A pricing error never fails the chat write.

## Known limits

- The cached-input rate is not applied. No stream parser reads a cached token
  count yet, so every input token is priced at the full input rate. A turn that
  hit the cache is over-estimated.
- Gemini thinking tokens are left out of the output count, so a Gemini thinking
  turn is under-estimated.
- Where a model page lists several providers, the first (preferred) provider's
  rate is used.
- Where a page names a short and a long tier without a boundary, the ceiling is
  128,000 prompt tokens (`TIER_UNSTATED`), below any plausible boundary.

## Control-plane path

When chat goes through the prism control plane, `cost_usd` is the plane's own
charge: the `prism-usage-micro-usd` response header, read only when
`prism-metered` is `true`. If the plane did not meter the request, or the header
is absent or malformed, `cost_usd` is null. It is never priced from the
playground catalog, because operator price overrides, rounding and later
reconcile can make the two differ.

## Migration

`migrations/0006_chat_cost.sql` adds `chats.cost_usd REAL` (nullable, no
default). CI applies it before deploy. See `MIGRATIONS.md`.

The web transcript shows each completed chat reply's estimated USD cost.
The conversation header adds the stored amounts. If any reply has an unknown price,
the header labels the sum as the known cost estimate. Older replies without a stored
amount show `price unknown`.


## Media estimates

The web transcript also shows estimates for completed image, video, music and speech outputs.
The catalog lists rates for the Cloudflare request shapes Prism can price. Flat rates apply to one
output. Video uses the requested duration in the Workflow. Aura-2 uses the input character count.
Rates come from the Cloudflare model pages and can change. Requests with variable, unmeasured rates,
in-flight jobs started on earlier versions, and older rows can show `price unknown`. The short
`/api/tts` playback route has no transcript row.
