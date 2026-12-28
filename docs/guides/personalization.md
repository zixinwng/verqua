# Search Personalization Guide

Verqua search personalization is dual-track by design:

- **Teams with algorithm/profile infrastructure** can pass `profile` inline on `POST /v1/search`, register an external `UserProfileProvider` HTTP endpoint, and plug external personalized `rerank` models into pipelines.
- **Teams with no algorithm engineers** can enable the built-in `builtin_lightweight` reranker and rely on user profiles aggregated from Verqua telemetry (`tel_user_profiles`) with zero extra infrastructure.

All personalization defaults to **off** and is **fail-open**: missing profiles, provider timeouts or model errors never break search and fall back to generic ranking.

## 1. `UserContext` contract

`SearchRequest.user_context` keeps its original optional fields (`user_id`, `session_id`, `device`, `locale`, `market`) and adds optional fields:

```json
{
  "user_id_hash": "<64-char sha256 hex or caller hash>",
  "cohort": "active",
  "profile": {
    "source": "request_inline",
    "preferred_categories": [{ "key": "running_shoes", "weight": 0.85 }],
    "preferred_brands": [{ "key": "Asics", weight": 0.72 }],
    "price_band": { "min": 400, "max": 900, "median": 620, "p25": 480, "p75": 780 },
    "tags": ["marathon"]
  },
  "realtime_events": [
    { "event": "click", "item_id": "sku_204", "category": "running_shoes", "brand": "Asics", "price": 799, "ts": "2026-12-27T15:20:00Z" }
  ]
}
```

Scoring Protocol v1 HTTP `rank`/`rerank` payloads forward `user_context` to external models (default branch).

### Identity hashing (`computeUserIdHash`)

- Raw IDs are hashed with SHA-256 (pure TS, byte-identical across Node/Workers/browser).
- Inputs that already look like a 64-char hex digest are lowercased and kept **idempotent** (no double hashing).
- `tel_user_profiles.user_id_hash` only ever stores a 64-char SHA-256 hex key. Raw user IDs, emails, phone numbers and names are never persisted in profile snapshots, and `sanitizeUserProfile` strips PII keys from `custom_features`.

## 2. Three-tier profile resolution (`UserProfileResolver`)

Profile hydration runs in `@verqua/runtime` before pipeline execution when the effective pipeline contains an active personalization `rerank` stage:

1. **Inline request `profile`**: used directly under `override` merge mode (no remote call), or merged on top of the fetched profile under `merge` mode.
2. **Active external `UserProfileProvider` (`external_http`)**: HTTP POST within `timeout_ms` (default 40 ms) with an in-memory LRU + TTL cache (`cache_ttl_sec`, default 60 s).
3. **Built-in telemetry fallback (`telemetry_builtin`)**: fetched from `tel_user_profiles` via control-plane delivery `/v1/rules/delivery/personalization/profile` on gateway, or direct DB lookup inside control-plane API.

Delivery config `/v1/rules/delivery/personalization/active` uses `delivery:read` scope, ETag caching and fail-open client caching. Profile DB secrets are AES-GCM encrypted at rest (`encrypted_auth_header`); control-plane CRUD DTOs only return `has_auth_secret`. External provider URLs pass SSRF validation (metadata/link-local hosts blocked).

`meta.stage_traces` personalization entries carry `profile_status`:

- `hit`: profile resolved from inline, external, or builtin source without external degradation.
- `miss`: no profile resolved (search continues with generic order).
- `timeout_fallback`: external provider timed out or failed and the system degraded to builtin/none.

## 3. Telemetry lightweight profiles (`tel_user_profiles`)

`ingestTelemetryEvents` aggregates accepted non-duplicate events (`click`, `conversion`, `search`) in the same DB transaction; experiment-ingested events mirrored into `tel_events` also update profiles through the `onTelemetryMirrored` hook.

- **Decay**: 7-day half-life (`0.5 ** (elapsedDays / 7)`), applied on both writes and reads.
- **Weights**: normal click `1`, long-dwell click (`dwell_ms >= 30000`) `2`, conversion `4`.
- **Output**: Top-5 categories and brands (weights normalized to strongest affinity = `1`), price quantiles `P25 / median / P75` plus `min/max` from bounded recent price samples (60), last 10 interactions, purchased item IDs (50), and `cohort`:
  - `cold_start`: `< 3` effective item interactions
  - `warm`: `3–19`
  - `active`: `>= 20`
- **Item attributes** in events: `props.category`, `props.brand`, `props.price` (or `context` equivalents).
- **TTL & stats**: default retention `ttl_days = 30` days based on `last_event_at`; cleanup via API `POST /personalization/projects/:projectId/profiles/cleanup`. Stats return `source: "tel_user_profiles"`, `known`, `updated_at`, and `null` ratios when `known: false` (never fabricated zeros).

## 4. Pipeline integration, relevance floor and explainability

Personalization uses the existing `rerank` stage kind with `provider: "builtin_lightweight"` (or an external rerank endpoint slug). Place it **after `baseline_rank` and before `finalize` rule_hook** so rule priority is:

`global blocklist > manual pin/block rules > relevance floor > personalization rerank > generic rank`

`POST /personalization/projects/:projectId/apply-to-pipeline` writes stage config into a pipeline **draft** only — publishing still goes through the existing release + human approval flow (`approval_policy_json`, dual review, human-only approval).

### Stage config parameters

| Parameter | Default | Meaning |
| --- | --- | --- |
| `personalization_mode` | `off` | `off` / `builtin_lightweight` / `external_model` / `hybrid` |
| `blend_weight` (α) | `0.3` | `final = (1 - α_eff) * norm(base_score) + α_eff * norm(personalization_score)` |
| `min_base_score_ratio` | `0.55` | Items with `base_score < ratio * top1BaseScore` cannot enter promotion pool or overtake floor-eligible items |
| `max_rank_boost` | `10` | Max positions an item may climb (`final_rank >= base_rank - max_rank_boost`) |
| `exact_intent_guard` | `true` | Attenuates α for brand/model/SKU queries |
| `exact_intent_factor` | `0.25` | Multiplier on α when exact intent is detected |
| `category_weight` / `brand_weight` / `price_band_weight` / `session_intent_weight` | `0.35 / 0.35 / 0.15 / 0.15` | Four built-in affinity dimensions |
| `purchased_demote_weight` | `0` | Optional demotion for items already converted in session |

Presets (`PERSONALIZATION_PRESETS`): `conservative` (α 0.2), `balanced` (α 0.35), `exploratory` (α 0.5).

Cold-start users (`cohort === "cold_start"`) skip builtin reranking with `skipped_reason: "cold_start"` in `stage_traces` and keep generic order.

### Per-item trace (`personalization_items`)

Each executed personalization stage trace includes:

- `item_id`, `base_rank`, `final_rank`, `rank_delta` (`base_rank - final_rank`, positive = moved up)
- `base_score`, `personalization_score`, `personalization_delta`
- `personalization_reasons` (e.g. `brand_affinity:Asics(+0.35)`, `price_band_match(+0.15)`), and `relevance_floor_blocked` + `floor_blocked: true` when constrained by the floor.

## 5. Sandbox multi-persona comparison

- `POST /rules/sandbox/preview` accepts `user_context` and optional inline `personalization` config.
- `POST /rules/sandbox/personalization-compare` supports:
  - `mode: "personas"` (up to 4 inline personas, anonymous baseline column first, or `user_id_hash` replay loaded from `tel_user_profiles`)
  - `mode: "strategy"` (generic `baseline` column vs `candidate` personalization column under the same persona).
- In Web, open **沙箱测试 → 多画像对照** to compare anonymous, preset/custom brand personas, or a `user_id_hash` replay side-by-side.

## 6. Web entry and API summary

**质量治理 → 策略干预 → 个性化配置** (`/rules/personalization`):

- Tab 接入与策略: mode, presets, guardrail & affinity sliders, merge/fallback toggles, external profile provider CRUD + connection tests, and applying to a selected pipeline draft.
- Tab 内置画像状态: profile totals, non-cold-start share, cohort ratios, last aggregation time, TTL setting and manual cleanup.

All endpoints exist under both `/v1/personalization/...` and `/api/personalization/...` (except rules delivery under `/v1/rules/delivery/personalization/...`).
