# Proposal

## Why

Following [docs/backlog.md](../../../docs/backlog.md) and [docs/open-search-autocomplete-requirements.md](../../../docs/open-search-autocomplete-requirements.md), after ranking model integration and the home AI assistant settle down, Verqua needs a low-coupling, low-risk incremental capability to validate its open dual-track extension pattern (control-plane registration, gateway hot-sync, and Opt-in zero-intrusion UI) before tackling heavier full-funnel changes like search AI answers. Search autocomplete (`POST /v1/suggest`) operates independently of the main `/v1/search` pipeline with strict low latency and `fail_open` isolation, making it the ideal first step.

## What Changes

This change delivers **Change 1 (`open-search-autocomplete-core`)** of the autocomplete roadmap:

- **Define `Verqua Suggest Protocol v1`**: Standard request/response contract for autocomplete (`prefix`, `limit` default 8 / max 20, `locale`, `user_context`, returning `items[]` with `text`, `score`, `source`, optional `tag`/`metadata`, and `meta` with `provider_mode`, `took_ms`, `fail_open`), plus external provider presets (`verqua_v1`, `es_completion`, `custom_json_mapping`).
- **Add pure-TS runtime suggest engine & external adapter (`packages/runtime/src/suggest/`)**:
  - Built-in lightweight engine with zero Node-only dependencies (Node 22 and Cloudflare Workers compatible): prefix matching, substring fallback, lightweight Chinese pinyin/initials matching (with optional `pinyin_override`), weighted PV/CTR/manual-boost ranking, high zero-result-rate demotion/circuit-breaking, and mandatory two-level (`global` + `project`) blocklist filtering.
  - External HTTP provider adapter supporting `verqua_v1`, `es_completion`, and `custom_json_mapping` presets, bounded `timeout_ms` (default 40ms), and strict `fail_open` fallback (returning empty items in `external` mode or built-in fill in `hybrid` mode, never returning HTTP 500).
- **Add control-plane persistence & APIs (`packages/platform`, `apps/api/src/suggest/`, `packages/rules`)**:
  - Dual-dialect tables (5-file sync + `pnpm build:pg`): `suggest_configs` (default `enabled: false`, Opt-in) and `suggest_dictionary_entries`.
  - Control-plane CRUD endpoints for project config and manual dictionary entries, telemetry-backed snapshot rebuild (`tel_query_metrics_daily` + dictionary), external endpoint SSRF-guarded connectivity test with encrypted auth header (`encryptSecret`), live preview endpoint, and `delivery:read` + `ETag/304` delivery route `GET /rules/delivery/suggest/active` (mirroring `/delivery/ranking/endpoints/active`).
- **Add gateway hot-sync & isolated `/v1/suggest` endpoints (`packages/runtime/src/clients/rulepilot.ts`, `apps/gateway`)**:
  - Extend `RulePilotClient` to hot-sync active suggest config and compact dictionary snapshots via TTL + ETag with fail-open cache retention.
  - Mount `POST /v1/suggest` and `POST /v1/projects/:projectSlug/suggest` in `@verqua/gateway` as an isolated low-latency path that never blocks or alters `/v1/search`.
- **Add web console management & live preview page (`apps/web`)**:
  - Add `搜索补全` (`/rules/suggest`) under `质量治理 → 策略干预` (preserving the 4 top-nav areas, eyebrow `质量治理`, zero forbidden terms).
  - Support Opt-in enable toggle, mode switch (`builtin` / `external` / `hybrid`), built-in weight/lookback/zero-result guard configuration, manual dictionary CRUD in centered `ElDialog`, one-click snapshot rebuild, external endpoint setup with `has_auth_secret` and connection test, and a live preview panel showing returned items, source, score, and latency.

**Non-Goals / Deferred to Change 2 (`search-autocomplete-interventions-and-telemetry`)**:
- Prefix operational intervention rules table (`suggest_interventions`: `pin` / `block` / `synonym_hint`).
- Telemetry event extensions (`suggest_impression`, `suggest_click`), adoption/zero-result-after-suggest rollup metrics, and one-click push of anomalous terms to `cases`.
- Read-only MCP tools (`get_suggest_metrics`, `preview_suggest`).
- Built-in vector/semantic model training or real-time personalized ranking.

## Capabilities

### New Capabilities
- `search-autocomplete`: Open dual-track search autocomplete protocol, Opt-in project config, pure-TS built-in lightweight index engine, external provider adapter with `fail_open`, two-level blocklist enforcement, control-plane APIs, ETag hot-sync delivery, and isolated gateway `/v1/suggest` endpoints.
- `web-console/search-autocomplete`: Console navigation entry under `质量治理 → 策略干预` and the `/rules/suggest` page for configuring built-in/external/hybrid autocomplete, managing dictionary entries, rebuilding snapshots, testing external endpoints, and running live prefix previews.

### Modified Capabilities
<!-- None: existing /v1/search pipeline, ranking, rules, and navigation structure requirements remain intact (only adding one sidebar item under existing governance rules group). -->

## Impact

- **Packages**: `packages/platform` (2 new tables across 5 dual-dialect files + idempotent migrations + types), `packages/runtime` (new `src/suggest/` module + `RulePilotClient` suggest sync + runtime `suggest()` method).
- **Apps**: `apps/api` (new `src/suggest/{service,routes}.ts`, mounted on `/api` and `/v1`, wired into `deliverySuggestConfig` on rules routes), `apps/gateway` (new `POST /v1/suggest` and `POST /v1/projects/:projectSlug/suggest` routes), `apps/web` (new `api/suggest.ts`, `pages/rules/RulesSuggestPage.vue`, route/sidebar entry, mirrored `zh-CN.ts`/`en-US.ts` keys).
- **Risk & Isolation**: Zero impact on `/v1/search` latency or behavior; projects with `suggest_configs.enabled = false` (default) return empty suggestions without side effects or console noise.
