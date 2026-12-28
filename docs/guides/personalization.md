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

## 7. Test Persona Library (`eval_personas`, Change 2)

Project-scoped personas live in `eval_personas` and are managed under **个性化配置 → 测试画像库** (or API `/v1/eval/projects/:projectId/personas` and `/api/eval/...`):

- `GET` / `POST /projects/:id/personas`, `PATCH` / `DELETE /personas/:personaId`: manual CRUD with PII-stripped profiles and weights clamped to `[0,1]`. Reads require project membership; writes require editor/project_admin.
- `POST /projects/:id/personas/generate`: generates 5–10 typical personas (`source: "ai_generated"`). Uses a real configured LLM when available, otherwise deterministic archetype templates (always works with zero LLM configuration).
- `POST /projects/:id/personas/sample`: samples de-identified user profiles from `tel_user_profiles` (optionally filtered by `cohort`) via an injected port (`source: "telemetry_sampled"`). Returns empty `items` with `count: 0` when no profiles exist.

## 8. `Query × Persona` offline evaluation and dual scoring

Create a round with `eval_mode: "persona"` and `persona_ids` (via round creation wizard **评测维度 → 个性化评估（Query × Persona）** or API):

- Pairs each selected Persona with each query and fetches SERPs via project preview (default active pipeline + Persona `user_context`), or connector adapter with Persona `user_context`.
- `eval_items.persona_id` (`NOT NULL DEFAULT ''`) plus unique index `(round_id, query_id, item_id, persona_id)` allows the same SKU under multiple personas without collisions; non-persona rounds use `persona_id = ''` with unchanged uniqueness.
- Items store `_personalization.base_rank` and reason breakdown inside `attrs` after fingerprint computation, so cross-persona fingerprints match normal items and gold relevance reuse (`grade`) never copies another persona's `personalization_fit`.

### Dual dimensions

- **Relevance**: existing `grade` (`0..grading_levels-1`, default `0–3`) — hard relevance floor.
- **Personalization fit**: `personalization_fit` integer `0..2` (nullable) on `eval_judgments` — stored by human judgment (`POST /judgments` or workbench task submit with `personalization_fit`), arbitration, and LLM pre-annotation (`preannotateRound` injects Persona card and fit instructions only for persona items; non-persona locked prompt hashes and output shapes are unchanged).

### Four offline metrics and gate thresholds

Round detail (`getRound` for persona rounds) and `GET /eval/rounds/:id/personalization-metrics` return `personalization_metrics` with provenance (`source`, `known`, `updated_at`) and `null` (never zero-filled) for insufficient dimensions:

| Metric | Definition |
| --- | --- |
| `ndcg_personalized_at_10` | Mean NDCG@10 using joint gain `(2^rel - 1) * (1 + 0.25 * fit)` for `rel > 0` |
| `relevance_floor_violation_rate` | Share of judged Top-5 slots with relevance `grade <= 1` |
| `inter_persona_diversity` | Mean pairwise Top-10 difference rate `1 - overlap/min(10, maxLen)` across personas per query (null when <2 personas) |
| `cold_start_parity` | Cold-start Persona relevance NDCG@10 minus baseline order (from stored `base_rank`) relevance NDCG@10 (signed delta) |

Gate `thresholds` accept optional `max_relevance_floor_violation_rate` (hard block even when generic NDCG passes), `min_inter_persona_diversity`, and `max_cold_start_parity_drop` (`cold_start_parity < -threshold` fails). Failed checks are named after the threshold keys.

## 9. Online experiment personalization slices and guardrails (Change 2)

`computeExperimentReport` includes `personalization_slices` with three dimensions (`user_maturity` = `cold_start`/`warm`/`active`, `profile_coverage` = `profile_hit`/`profile_miss`/`profile_fallback`, `query_intent` = `broad`/`specific`). Each row exposes CTR, CVR, GMV mean, zero-result rate and `vs_control` Welch t-test `p_value` and `ci95_low`/`ci95_high` computed from per-unit observations. Clicks/conversions inherit exposure `profile_status`/`cohort`/`query` via `trace_id`; cohorts fall back to `tel_user_profiles` hashed `unit_id` lookup. Gateway runtime adds `profile_status`/`cohort` to exposure event `props` when personalization ran.

Personalization guardrail metrics (auto-seeded for all projects, pass binding validation):

- `profile_fallback_rate` (`max` 0.02 default): share of profile-status-reported exposures in `timeout_fallback`.
- `cold_start_ctr_drop` / `cold_start_cvr_drop` (`relative_drop_max` 0.03 default): evaluate cold-start bucket rate vs control and **breach only when drop exceeds threshold AND two-proportion z-test `p < alpha`**; cold sub-bucket exposure must meet `min_sample_per_arm`.
- `top20_exposure_concentration` (`relative_rise_max` 0.2 default): relative rise of Top-20 item impression share vs control.

Ready-to-apply rules: `GET /v1/experiments/metrics/guardrail-templates/personalization` (or `/api`). Breaches flow into existing `guardrail_results`, `exp_alerts` and `guardrail_auto_pause`.

## 10. Badcase snapshots, replay and personalization root causes (Change 2)

`case_items` adds nullable `user_context_snapshot_json` and `personalization_trace_json`, exposed on `CaseDto` as `user_context_snapshot` and `personalization_trace`. Ingest items may include `user_context` or `user_context_snapshot` and `personalization_trace`: snapshots are sanitized to hashed `user_id_hash` + `cohort` + non-PII `profile` + bounded `realtime_events`, and trace entries are whitelisted to score/rank deltas and reason strings (never raw `user_id`, email or phone).

Badcase detail shows de-identified persona tags and rank-delta highlights, with **在沙箱按此画像复现** navigating to `/rules/sandbox?persona_context=...`. Sandbox pre-fills `user_context` (with a dismissible banner) and runs `builtin_lightweight` preview.

New root causes `personalization_overfit` and `cold_start_degradation` are supported by attribution validation, `CATEGORY_RECOMMENDATIONS` (concrete `min_base_score_ratio`/`blend_weight` guardrail adjustments for overfit) and LLM attribution prompt. Routing: `personalization_overfit → rules`, `cold_start_degradation → model` (both in `trackForRootCause` and Autopilot `classifyTriageTrack`, avoiding fallback to `rules`).

## 11. External ranking personalization passthrough (PERS-04, Change 3)

`ranking_endpoints` adds `supports_personalization` (boolean, default `false`) and `profile_fields_json` (string array JSON, default `'[]'`), surfaced on DTOs and `GET /v1/rules/delivery/ranking/endpoints/active` (plus `profile_fields` array) as `supports_personalization` / `profile_fields`. Both fields participate in `computeRankingEndpointsEtag` (alongside `transform_config`), so endpoint edits invalidate gateway/RulePilot cached delivery.

In the endpoint registration/edit dialog (`RankingEndpointOrOnnxDialog`) toggle **支持个性化画像透传** and optionally enter a comma-separated profile allowlist:

- `supports_personalization = false`: `user_context.profile`, `realtime_events` and `extra` are stripped before HTTP scoring requests; non-PII context fields (`user_id`/`user_id_hash`/`session_id`/`device`/`locale`/`market`/`cohort`) are kept.
- `supports_personalization = true` with non-empty `profile_fields`: `profile` is filtered to only whitelisted keys plus `source` (`preferred_categories`, `preferred_brands`, `price_band`, `tags`, `custom_features`, `interaction_count`, `cohort`); `realtime_events` and base context pass through.
- `supports_personalization = true` with empty `profile_fields`: full `profile` is sent (empty allowlist = all profile fields, matching `feature_fields` semantics). Unspecified `supports_personalization` on direct in-process provider calls keeps legacy pass-through.
- Protocol branches: default and custom `request_query_path`/`request_candidates_path` payloads carry filtered `user_context` (custom path previously dropped it). `cohere_compatible` and `triton_v2` only include context when `supports_personalization` is explicitly `true` (`user_context` for Cohere, `parameters.user_context_json` for Triton v2) so generic Cohere/Triton contracts never change.

## 12. De-identified training and cluster sample export (Change 3)

Cross features come from `computeUserItemCrossFeatures(profile, item)` (`@verqua/shared`): `brand_match_score` and `category_match_score` are matched preference weights in `[0,1]` (`0` on miss/unknown), and `price_zscore_to_user` is `(price - median) / scale` (scale from IQR `p75-p25`/1.349, else `(max-min)/4`, else 20% of median, min 1; `null` when unknown).

- Ranking dataset export `POST /v1/platform/projects/:projectId/ranking/datasets/export` accepts `include_user_context: true` (default `false`, existing JSONL fields and Parquet schema unchanged). When enabled, rows add `user_id_hash` (SHA-256 hex hash only — raw `unit_id` is hashed and `props.user_id_hash` re-hashed/idempotent), `cohort`, `user_profile_json`, `recent_clicks_json`, `base_score`, `personalization_delta` and the three cross features. Profiles are loaded from `tel_user_profiles` via `getTelemetryUserProfile` (batched, up to 2,000 unique users). Parquet export writes matching `BYTE_ARRAY (utf8)` and `DOUBLE` columns; because the zero-dependency Parquet writer uses `REPETITION_REQUIRED`, absent strings serialize as `""` and absent numbers as `0` (JSONL preserves `null`).
- Cluster sample export `GET /v1/cases/clusters/:id/exports/samples` (and `exportClusterSamples`) accepts `include_user_context=true` (default `false`). JSONL and CSV add the same nine fields derived from the case's sanitized `user_context_snapshot` and `personalization_trace` — raw `user_id`, phone and email never appear.

## 13. Three-track model sandbox and MCP tools (Change 3)

`POST /v1/rules/sandbox/personalization-compare` supports `mode: "models"` with required `external_endpoint_slug` (`422` if missing). It returns columns `["generic", "external", "builtin"]` under the same `user_context`: `generic` runs the base pipeline with `rerank` stages removed (pure generic order), `external` adds the external rerank provider slug with `personalization_mode: "external_model"`, and `builtin` adds `builtin_lightweight`. The sandbox **多画像对照** dialog exposes this mode as **三轨模型对比** with an external slug input.

New read-only aggregate endpoint: `GET /v1/personalization/projects/:projectId/status` (and `/api`) returns mode, blend/guardrail thresholds, provider total/active counts and `profile_stats` (`known`, `total_profiles`, `profile_coverage`, `cold_start_ratio`, `updated_at`).

MCP now exposes **37 tools** (`packages/mcp/SKILL.md`): `get_personalization_status` (`read`), `list_eval_personas` (`read`), `generate_eval_personas` (`write_confirm`) and `preview_personalized_serp` (`read`). `preview_personalized_serp` resolves `persona_id` from the persona library (or uses inline `profile`/`user_id_hash`) and returns a compact `{ baseline, personalized, moved_count, profile_status }` summary without raw `stage_traces`. The built-in AI assistant auto-registers the three L0 tools as auto-executing and `generate_eval_personas` as an L1 `needsApproval` tool, with input caps and field-projected outputs in `assistant/tool-output.ts`.
