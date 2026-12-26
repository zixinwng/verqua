# Verqua Architecture Baseline

> Status: Wave 6E + overview-command-center-and-autopilot-cockpit (2026-12-24).
> This spec is the living source of truth for the 5-in-1 monorepo boundaries,
> table namespaces, internal event bus, tenant-level module switches,
> dual-layer UI architecture and cross-module data-flow contracts. Update it
> whenever those contracts change.

## 1. 5-in-1 Product Boundaries

Verqua merges five independent SearchLab repositories into one monorepo while
keeping their domain boundaries explicit.

| Verqua module | Origin project | Package(s) | Responsibility |
| --- | --- | --- | --- |
| `eval` | QueryJudge | `packages/eval`, `apps/web`, `apps/api` | Offline relevance evaluation, human labeling, QA sampling, LLM pre-labeling/calibration, regression gates (`gate_runs`) and acceptance. |
| `cases` | CaseLoop | `packages/cases` | Badcase collection, triage, ownership and lifecycle governance. |
| `rules` | RulePilot | `packages/rules` | Rule generation, compilation, sandbox replay and versioned delivery. |
| `experiments` | TrafficLab | `packages/experiments` | Online experiment configuration, assignment, telemetry and traffic analysis. |
| Data plane | SearchGateway | `packages/runtime`, `packages/adapters`, `packages/demo-search`, `apps/gateway` | Deterministic runtime kernel, search-engine adapters, demo search engine, and zero-intrusion online search takeover gateway (Node 22 + Cloudflare Workers). |
| Telemetry data plane | Verqua telemetry | `packages/telemetry`, `packages/sdk` | First-party behavior telemetry SDK/ingest (optional `latency_ms`), lightweight dual-dialect query-metrics rollups, provenance-aware `MetricsReader` (including 7-day project health summary with P95 latency and deltas), pluggable embedded/`http_pull` providers and project ingest keys. |

### Shared & Platform foundation

- `packages/shared` (`@verqua/shared`): cross-module contracts, shared types and schema primitives (including `TelemetryEventV1` with optional `latency_ms`, `MetricsReader` + `ProjectMetricsWindowInput`/`ProjectMetricsSummaryResult`/`ProjectMetricsDeltas`, query-metrics DTOs, and `AutopilotTriageBrief`/`AUTOPILOT_TRIAGE_TRACKS`/`AUTOPILOT_TRIAGE_BRIEF_EVENT`).
- `packages/platform` (`@verqua/platform`): tenants, auth, projects, tenant module switches, internal event bus, production change-request approval gate (`ChangeRequestService`), query-set provisioning helper `ensureClusterQuerySet` (used by Autopilot patrol/run context), dual-dialect database schema (`drizzle/` for SQLite/D1, `drizzle-pg/` for PostgreSQL) and migrations.
- `packages/telemetry` (`@verqua/telemetry`): platform data-plane telemetry storage/ingest (`tel_events.latency_ms`), query metrics rollups, `MetricsReader` provider (embedded reader implements `getProjectMetricsSummary`), pluggable telemetry drivers and read-only `http_pull` source sync (not tenant-module gated).
- `packages/sdk`, `packages/cli`, `packages/mcp`: public clients and automation surfaces over the Verqua API (`@verqua/sdk` also exposes browser/server-safe `createTelemetryClient` with batching, retries, sampling, queue storage, optional `latency_ms` forwarding and beacon flush).

### Cross-boundary rules

- Business modules must not reach into each other's internals; cross-module integration
  happens through `@verqua/shared` contracts or the internal event bus.
- The gateway/data plane may consume compiled rulesets and experiment assignment
  configs, but must not store business data or bypass module switches.
- UI uses a dual-layer architecture (see §5): Verqua's search-domain `ui-kit`
  (Field Instrument design system, AppShell, navigation primitives and search-domain
  components) plus Element Plus for rich form/feedback primitives, with Element Plus
  CSS variables and component surfaces mapped onto `tokens.css`. Navigation is a top
  Nav for module switching plus a left Sidebar for module pages.
- No legacy data migration. The baseline schema starts fresh at migration `0001_init`;
  demo data is seeded idempotently by `apps/api/src/seed/*` from the `demo-v2`
  catalog. Migration order is `platform -> telemetry -> eval ->
  cases -> rules -> experiments`; telemetry is platform data-plane infrastructure
  (like gateway) and is not controlled by `enabled_modules`.

### Data-plane pluggable stage pipeline (Wave 6F)

- `@verqua/runtime` executes online search and sandbox preview through one pipeline
  engine (`packages/runtime/src/pipeline/{types,definition,candidate,hooks,engine,providers}.ts`),
  replacing the duplicated `runtime.ts` / `sandbox-engine.ts` flows. `executeRuleset`
  is a thin wrapper preserving `RuntimeResult` (including `simulated_mode`) and maps
  canonical warnings to legacy sandbox codes where required.
- Pipeline definitions (`schema_version: "1.0"`) are ordered stages with kind
  `recall | rank | rerank | ad_mix | rule_hook`, unique `stage_id`, provider or hook
  binding, optional `max_candidates`, `timeout_ms`, `failure_policy`
  (`required` default for recall/rule_hook; `fail_open` default for
  rank/rerank/ad_mix), `tunables` and static `config`. `DEFAULT_PIPELINE`
  (`pipeline_id: "default"`, `pipeline_version: "pl-default-v1"`) reproduces the
  legacy flow: pre_recall rules → adapter recall → post_recall rules → score_adjust
  rules → baseline rank → finalize rules. Engine finalization truncates to `top_k`,
  rounds scores to 6 decimals and assigns continuous ranks `1..N`.
- Rules stay the deterministic override layer: `rewrite`/`synonym` at `pre_recall`;
  `block`/`fallback` at `post_recall`; `boost`/`bury` at `score_adjust`; `pin` at
  `finalize` (priority desc, `rule_id` asc). `conditions` (`device`, `category_l1`,
  `user_segment`) are evaluated identically online and in sandbox; omitted hooks skip
  only bound rules with `RULE_HOOK_OMITTED`. The global blocklist is enforced
  regardless of profile and wins over fallback, pin and ad candidates.
- Recall expansion uses adapter capability `capabilities.synonym_expansion`: true
  passes `extra.expanded_queries` in one upstream call; false/absent performs
  deterministic fan-out (max 3 expansions) and merge. Provider contracts
  (`RecallProvider`, `RankProvider`, `RerankProvider`, `AdMixProvider`) are pure-TS
  in runtime; HTTP implementations live in `@verqua/adapters` (`providers.ts`) and
  are wired only by `apps/gateway` (runtime core has no Node/adapters dependency).
- `ad_mix` is a deterministic placement stage (slots / `max_ads` / dedup / global
  blocklist, additive optional `source: "ad"` on ad items, fail-open organic-only);
  auction and pacing stay in the ad provider. Stage failures follow policy with
  `STAGE_FAILED_OPEN` warnings and compact per-stage `stage_traces`.
- Gateway supports optional top-level or per-project `pipeline` config with named
  profiles and provider bindings (`recall`, `rank`, `rerank`, `ad_mix`), validates
  provider bindings at load time, resolves `${ENV}` placeholders and redacts tokens
  via `redactConfig`. Response `meta` adds `pipeline_id`, `pipeline_version` and
  `stage_traces` without changing existing `SearchResultItem` fields (except the
  optional ad `source`). Example:

  ```yaml
  pipeline:
    default: default
    providers:
      recall:
        primary:
          type: adapter
      rank:
        ltr:
          type: rest_json
          endpoint: https://rank.example.test/rank
          token: ${RANK_TOKEN}
      rerank:
        ce:
          type: rest_json
          endpoint: https://rerank.example.test/rerank
          timeoutMs: 120
      ad_mix:
        ads:
          type: rest_json
          endpoint: https://ads.example.test/ads
          token: ${ADS_TOKEN}
    profiles:
      default:
        schema_version: "1.0"
        pipeline_id: default
        pipeline_version: pl-default-v1
        stages:
          - { stage_id: q, kind: rule_hook, hook: pre_recall }
          - { stage_id: recall, kind: recall, provider: primary }
          - { stage_id: rank, kind: rank, provider: ltr, tunables: { top_n: { type: number, default: 20, min: 1, max: 100 } } }
          - { stage_id: finalize, kind: rule_hook, hook: finalize }
  ```
- Experiment variants bind pipelines through existing `algorithm_params.pipeline =
  { profile, tunables }` (no schema change): unknown profiles warn
  `PIPELINE_PROFILE_UNKNOWN` and fall back to the default profile; invalid or
  non-allowlisted tunables warn `PIPELINE_TUNABLE_INVALID`; applied overrides derive
  the effective version `${base}@${sha256(canonical config)[0..8]}`.
- Golden vectors: `contracts/vectors/stage-pipeline.json` covers multi-recall merge,
  rerank fail-open, ad-mix slots, condition targeting, omitted hooks and required
  recall failures; existing vector files stay unchanged. Sandbox preview accepts
  optional `pipeline` / `providers` input.
- Console visibility under 「干预与规则」: ruleset detail rows show a derived execution
  hook badge (`rule_hook_for_type`, `filter` alias maps to `post_recall`) and readable
  condition badges; sandbox previews render `pipeline_id` / `pipeline_version` and an
  ordered `stage_traces` timeline (status, duration, input/output counts, warning code)
  from `RuntimeResult`; read-only `GET /rules/pipeline/catalog` (auth + `rules` module,
  no DB) returns the built-in `DEFAULT_PIPELINE` profile, hook mapping, stage kinds
  and provider slots, powering the `/rules/pipeline` "阶段管线" page with active-project
  rule counts grouped by hook. Custom profiles/providers remain gateway YAML config.
- Pipeline traffic overview: `apps/api/src/pipeline-overview.ts` composes rules
  profiles/releases/bindings/rules with experiments layers/ranges/variants and
  runtime resolution to back `GET /rules/pipeline/overview` (injected provider on
  rules routes; auth + rules module). It returns per-layer traffic branches (running
  experiments: variant `(sub_end - sub_start) / 100` share, default residual from
  uncovered experiment ranges), branch effective pipeline/version via
  `resolvePipelineForAssignment` (resolving `experiment_versions`; unknown or
  unpublished requested profiles fall back to default with reason), and
  per-pipeline `profile_id`, `bound_rulesets`, `pending_versions_count`, hook rule
  penetration (`ruleset_id`, `ruleset_name`, `ruleset_versions`) and skipped hooks.
  `/rules/pipeline`（「管线总览」）renders a global guardrail status strip (default
  pipeline, active rulesets, global blocklist link), clickable traffic-flow
  drilldown (branch → pipeline → stage → ruleset → rule), and a pipeline directory
  table distinguishing 系统预设 / 自定义 / 覆盖系统默认 / 草稿未生效; shares are
  configured plans, not real-time exposure attribution.
- Experiment creation (`ExperimentsNewPage.vue`) fetches `GET /rules/eligible-options`
  and replaces free-text `ruleset_version` and `pipeline.profile`/`pipeline.version`
  inputs with approved-only dropdown selectors (plus system preset `default`),
  alongside dynamic `pipeline.tunables` rows (stage id / key / value with
  number/boolean/string coercion) serialized into `algorithm_params.pipeline` while
  preserving other raw `algorithm_params` keys; incomplete tunable rows block submit.
- Pipeline & ruleset M:N bindings and unified governance: `packages/rules/src/pipelines.ts`
  persists profiles, ordered M:N ruleset bindings (`rule_pipeline_ruleset_bindings`,
  referencing `ruleset_id` and floating to each ruleset's `active_ruleset_version`
  at runtime; unique `(tenant_id, profile_id, ruleset_id)`, cross-project rejected
  with `400 cross_project_operation_forbidden`), and immutable pipeline versions
  (`rule_pipeline_versions`, snapshotting `ruleset_bindings: string[]` inside
  `definition_json`). Bidirectional `referencing_pipelines` is exposed on ruleset
  list/detail (`GET /rulesets`, `GET /rulesets/:id`). Pipeline versions share the
  same approval lifecycle as rulesets (`draft → pending_approval →
  published_experiment → active | superseded | rolled_back`) via
  `/pipeline/profiles/:id/releases`, `/pipeline/releases`, and
  `/pipeline/versions/:version/{submit-approval,approve,reject,activate,rollback}`;
  direct bypass `POST /pipeline/profiles/:id/publish` is removed. Approval policy is
  project-scoped (`projects.approval_policy_json`, default `dual_review`):
  `dual_review` rejects self-approval (`409 dual_approval_required`), `self_review`
  permits the requester to approve their own ruleset/pipeline release while still
  rejecting non-user actors (`403 human_approval_required` for API tokens, AI, system
  and automation), and `gate_auto_admit` auto-publishes a ruleset release when its
  eval gate completes `pass` with zero blocking/warning conflicts (approval status
  `auto_admitted`, release serialized with `auto_admitted: true`, `approved_by` null,
  audit `rules.release.auto_admitted` and `rules.ruleset.published` with
  `auto_admitted: true` + `projectId`), while pipeline versions still require human
  approval under that mode. Policy changes go through tenant-admin project PATCH and
  emit audit `project.approval_policy_updated` (before/after); self-approved ruleset
  and pipeline decisions audit `rules.release.self_approved` /
  `rules.pipeline.self_approved`. Publishing and rollback emit
  `rules.pipeline.published` / `rules.pipeline.rolled_back`; `experiments.concluded`
  carries optional `pipeline_version` so Rules activates/rolls back linked pipeline
  versions alongside rulesets.
- Runtime multi-ruleset merge & delivery: `GET /v1/rules/delivery/pipelines/active`
  (scope `delivery:read`, optional `project_id`, ETag/304) returns both active
  `profiles` and `experiment_versions` (`published_experiment`). `RulePilotClient`
  caches both with `activeTtlMs` TTL, ETag refresh and fail-open fallback.
  `@verqua/runtime` resolves `algorithm_params.pipeline.version` against
  `experiment_versions`, resolves bound rulesets in parallel and merges them via
  deterministic `mergeCompiledRulesets()` (`priority DESC, binding_order ASC,
  rule_id ASC`) tagging `source_ruleset_version`. Variant `ruleset_version`
  replaces matching bound rulesets or appends unbound ones; empty bindings preserve
  legacy single-ruleset behavior; global blocklist unconditionally bypasses
  bindings and wins over fallback, pin and ad candidates.
- Cross-module experiment admission guard: `packages/experiments` stays decoupled
  from `packages/rules` via an optional `validateVariantBindings` callback on
  `ExperimentRoutesDeps`, wired in `apps/api/src/app.ts` against `rulesService`.
  `POST /experiments` rejects unpublished/draft/pending/rolled-back/unknown
  `ruleset_version` (`422 ruleset_not_published`) and `algorithm_params.pipeline`
  (`422 pipeline_not_published`) and cross-project references (`400
  cross_project_operation_forbidden`), while allowing `published_experiment`,
  `active` and system preset `default` (`pl-default-v1`).
- Sandbox pipeline preview, batch replay & handoff: `POST /sandbox/preview` accepts
  `pipeline_profile_id` (or `pipeline_id` as fallback alias: profile id or
  profile slug, slug scoped to `project_id` when supplied),
  `pipeline_mode` (`draft | active | version`),
  `pipeline_version`, and `ruleset_ids[]`, automatically resolving bound rulesets
  and returning `applied_rulesets`, merged conflicts and `stage_traces`, plus
  additive `applied_rule_ids` / `applied_rules` (rule id, type, match, priority,
  group name and ruleset slug/version provenance from `RuntimeResult.applied_rule_ids`).
  `POST /sandbox/batch-preview` accepts exactly one of `cluster_id` or `query_set_id`
  (limit default 10, max 25) plus the same preview selection, resolving queries via
  `sandboxBatchResolver` injected in `apps/api/src/app.ts` (cases
  `getCluster().representative_queries` and platform `loadQuerySetQueries`), replaying
  sequentially through `executeRuleset` and returning per-query structured diffs
  (`outcome improved|unchanged|regressed`, `has_conflict`/`conflict_codes`, item
  movements `up|down|new|blocked|dropped|same` with rank/score deltas, `applied_rules`,
  blocked items, warnings) plus aggregate `summary` counts/coverage and movement
  totals (`packages/rules/src/sandbox-diff.ts` / `sandbox-batch.ts`).
  `POST /sandbox/release` snapshots a ruleset into a release draft and requests its
  offline gate in one call: it validates non-empty enabled rules, zero blocking
  conflicts and resolvable gate queries (explicit `queries[]` > cluster > query set >
  non-`any` rule match patterns) before writing, rejects with `422 ruleset_empty` /
  `409 blocking_conflicts` / `422 gate_queries_required` without side effects, reuses
  an identical latest `draft` release and idempotently returns an identical
  `pending_gate` release without duplicating `rules.gate.requested`, stores
  source/pipeline/env/top_k context in `preview_snapshot_json`, emits gate events
  with `projectId`/`source_ref` and writes `rules.release.handoff` audit.
  Under「干预与规则」, default entry is `/rules/pipeline`（「管线总览」）with sidebar
  order `管线总览` → `规则集管理` → `沙箱测试` → `发布与审批` → `全局黑名单`,
  dedicated detail pages `/rules/pipelines/:id` (3 tabs: stages editor, M:N
  bindings & Hook preview, versions/releases) and `/rules/rulesets/:id` (Hook
  filter tabs, diagnostics, referencing pipelines; rule modal uses structured
  condition key/value rows, `ElDatePicker` ISO date-times, structured pin
  item/position rows and searchable project-cluster selector, with legacy
  `rule-form-conditions`/`rule-payload-pins` only in a collapsed advanced fallback),
  unified dual-tab `/rules/releases` (`管线发布` / `规则集发布`; displays active
  project approval policy, allows self-approval only under `self_review`, renders
  `auto_admitted` badges, opens matching release from `?ruleset_version=`),
  pipeline-centric `/rules/sandbox` (single/cluster/query-set replay modes,
  structured `SerpDiffPanel` with movement badges/score deltas/rule provenance,
  batch summary/filter/expandable query cards, preserves `?cluster_id=` AI prefill
  and batch cluster context, supports `?query_set_id=`, and shows one-click release
  handoff CTA after AI adoption + replay with project/ruleset/cluster/query-set/
  pipeline context), and centered `ElDialog` modals for all creation/action forms.
  `/admin/projects` exposes the project approval-policy selector with localized
  descriptions and table column; bilingual `zh-CN`/`en-US` catalogs stay key- and
  placeholder-identical.

### Web console UX: telemetry admin, autopilot review, admin forms & onboarding

- `/admin/telemetry` (admin-only route + sidebar「遥测与埋点」) exposes three
  project-scoped tabs over `telemetryApi`: ingest keys (`GET/POST/DELETE
  /api/telemetry/ingest-keys`, one-time plaintext `vtk_` key dialog with copy
  and `@verqua/sdk` `createTelemetryClient` snippet), HTTP pull sources
  (`GET/POST/PATCH/DELETE /api/telemetry/sources`, draft edit/delete direct;
  activate/update/disable/sync call `POST /api/telemetry/sources/:id/
  {activate,update,disable,sync}` which create `change_requests` and show an
  `/admin/approvals` link; `GET .../sync-runs` lists watermark/status/result),
  and a query metrics explorer over `GET /api/telemetry/metrics/queries`
  showing PV/CTR/CVR/zero-result-rate with `source`/`known`/`updated_at`
  provenance (`known: false` renders explicit no-data, never zero-filled).
- Autopilot review (`/overview/autopilot`): suggestion rows resolve target
  cluster titles/queries, ruleset names, rule types and readable payload
  summaries; pending suggestions offer accept (centered `ElDialog` choosing
  and confirming the target ruleset, `POST /api/rules/ai/suggestions/:id/
  accept`) and dismiss (confirm dialog, `/dismiss`). Run rows map ruleset ids
  to names and show localized current step/status; the detail drawer renders
  `source`/`preview_snapshot`/`error` as structured cards with raw JSON under
  a default-collapsed debug section.
- Experiments new page: traffic range uses percentage inputs/sliders (0–100%)
  bidirectionally converted to `range_start`/`range_end` (0–10000), while raw
  bucket inputs live in a collapsible advanced section; inline ` · `
  separators are generated via `utils/separator.ts` to prevent mojibake.
- Admin connectors form renders structured inputs per type (`demo`,
  `elasticsearch`, `opensearch`, `rest_json`) with create-mode default
  templates on type switch and preserves an advanced JSON mode for arbitrary
  config/secrets; `/admin/approvals` expands into a readable summary (kind,
  target resource, field before→after, execution status/result) with raw
  `diff`/`payload`/`apply_result` in a collapsed debug area. Overview inbox
  adds「待审批发布与变更」aggregating pending pipeline/ruleset releases and,
  for admins only, pending `change_requests` (non-admins never call the
  change-request API), with links to `/rules/releases` and `/admin/approvals`.
- Onboarding: root `README.md` documents positioning, five-step loop, quick
  start, demo accounts + dual-approval switching, connector/telemetry
  examples, env vars and Docker deployment; `pnpm dev:fullstack`
  (`scripts/dev-fullstack.mjs`, env-overridable ports) boots demo-search
  (7801), api (8790) and web Vite (5173), prints URLs/accounts and cleans up
  children on SIGINT/SIGTERM. When no DB env (`VERQUA_SQLITE_PATH`,
  `VERQUA_DATABASE_URL`, `VERQUA_PG_URL`, `DATABASE_URL`) is explicit it
  defaults `VERQUA_SQLITE_PATH` to git-ignored `.local/verqua-dev.sqlite`
  (parent directory created), supports `--reset` / `VERQUA_RESET_DB=1` to
  remove local SQLite files + sidecars before migrations/seed, and prints the
  database path plus reset hint. Admin console adds `POST
  /llm-providers/:id/test` (admin-only minimal `max_tokens: 1` probe with
  bounded timeout and `{ ok, latency_ms, model, error?, status? }` feedback)
  with a 「测试连接」 action on `/admin/llm`, plus a non-blocking heuristic
  fallback banner on overview/autopilot/smart-add when no usable default LLM
  exists (admin-only link to `/admin/llm`). Tenant and project member removal
  in `/admin/members` require `ElMessageBox.confirm` dialogs naming the
  member/email and impact scope. Specs:
  `web-console/telemetry-and-autopilot` and
  `web-console/admin-forms-and-onboarding`.

### Overview command center & Autopilot cockpit (overview-command-center-and-autopilot-cockpit)

- **Overview aggregation (`GET /api/overview` + `/v1/overview`)**: auth + project
  scope (`project_id?`, `scope=project|all`, `days=1..90`), composes telemetry
  `getProjectMetricsSummary`, latest eval gate NDCG (`candidate_ndcg ??
  baseline_ndcg`), Cases `getLoopFunnel`, running experiments with computed core
  lift/guardrail light, `getEvalPendingCounts` (side-effect-free), rules
  pending-approval/autopilot inbox counts (`getAutopilotInboxCounts`), open
  experiment alerts, and admin-only pending `change_requests`. Per-section
  failures are captured in `degraded_sections` without failing the request;
  `llm_available` exposes whether Rules has an LLM client. `OverviewPage.vue`
  consumes only `overviewApi.getOverview`, renders the 65/35 layout, preserves
  `overview-scope-toggle`/`kpi-eval`/inbox selectors, and keeps disabled-module
  sections hidden/empty.
- **Autopilot settings/schema/patrol**: `rule_autopilot_settings` (table) and
  `rule_autopilot_runs.triage_json` (column) are present across the five schema/
  migration locations of `packages/rules`; `tel_events.latency_ms` across the five
  locations of `packages/telemetry`. `GET/PATCH /api/rules/autopilot/settings`
  returns/saves `{ mode, last_patrol_at, last_patrol_summary, llm_available }`
  (defaults `suggest`, user project role >= editor). `POST
  /api/rules/autopilot/patrol` resolves the project default ruleset via injected
  `AutopilotPorts` (cluster context + `ensureClusterQuerySet`), scans active
  clusters, deduplicates in-flight decisions (`skipped_existing`), counts
  unattributed clusters (`skipped_needs_attribution`), classifies `ranking|recall`
  → model track and `data|frontend` → engineering track (`model_track_recommended`
  without generating rules), and runs `suggest` (stop `awaiting_adoption`),
  `semi_auto` (auto-adopt + gate request → `waiting_gate`), or `guarded_auto`
  (subject to low-risk gate-pass auto-submit to `pending_approval`, never
  auto-approve/start traffic). Manual `POST /api/rules/autopilot/runs` defaults to
  human-in-the-loop `awaiting_adoption`, accepts `force_rule` for temporary
  fallback rules, and keeps resume/cancel.
- **Visual SERP diff**: `packages/rules/src/serp-diff.ts` builds normalized
  multi-query diffs (up to 5 representative queries) with ranks, movement
  (`up|down|new|same|blocked`), score deltas, matched-rule provenance, conflicts,
  warnings and policy-blocked flag; Rules sandbox preview returns `serp_diff` and
  Autopilot preview snapshots use schema v2 `queries[]` plus legacy fields (UI
  derives a single diff from legacy snapshots). Shared
  `apps/web/src/components/rules/SerpDiffPanel.vue` (root `.diff-panel`) renders
  query tabs, before/after rows, movement/score badges, matched rules, conflicts
  and blocked items in Autopilot decision cards/detail drawer and Rules Sandbox.
- **Decision actions & handoff**: `POST /api/rules/autopilot/runs/:id/{adopt,tune,
  dismiss,submit-approval,experiment-link,triage}` enforce state transitions,
  editor project role, project isolation and idempotency. Gate pass sets
  `gate_passed` + `gate_run_id` (fail stays `gate_failed`); `submit-approval`
  idempotently ensures the release `pending_approval` request; the run DTO
  enriches `cluster_context`, `suggestion`, `triage`, `decision_context`
  (pipeline profile/version from active binding else default/`pl-default-v1`,
  `query_set_id`, experiment eligibility only for `published_experiment|active`,
  otherwise `blocked_reason:"approval_required"` + `/rules/releases`). `triage`
  supports `generate_brief` (optional LLM + deterministic fallback, persists
  `triage.brief`/`brief_sync`, emits `rules.autopilot.triage_brief_created`,
  status `model_brief_created`) and `temporary_rule` (deterministic fallback rules
  with `temporary_mitigation`, status `awaiting_adoption`). `AutopilotPage.vue`
  shows the patrol/mode bar, decision-package cards stream with centered
  `ElDialog` actions, visual SERP diff, triage guard warning for model/engineering
  tracks, brief sync status/cluster link, temporary-rule badge, secondary legacy
  AI suggestions table, collapsed history with six-stage pipeline tracker and
  wide centered run detail dialog (readable sections + raw JSON collapsed), and reuses
  `LlmFallbackBanner`. `ExperimentsNewPage.vue` applies `ruleset_version` to the
  treatment variant, loads `query_set_id` via Platform API with raw data
  collapsed, resolves `cluster_id` via Cases, preserves pipeline profile/version
  prefill, and calls `POST /rules/autopilot/runs/:id/experiment-link` best-effort
  after create when `autopilot_run_id` is present. `CasesClusterDetailPage.vue`
  renders `brief` timeline events with localized summaries and collapsed raw JSON.
- **i18n**: baseline `zh-CN`/`en-US` catalogs, `LocaleToggle`, `verqua-locale`
  persistence and `i18n.test.ts` parity/no-CJK checks are preserved; all new
  Overview/Autopilot/nextAction/SerpDiff/rule-tune/Cases-brief keys exist in both
  dictionaries.

### Self-hosted deployment (Docker / Compose)

- Multi-target `Dockerfile`: default/final `gateway` stage (non-root `node`
  user, port 8787, unchanged gateway env contract), `api` (runs
  `node apps/api/dist/node.js`, binds `VERQUA_HOST=0.0.0.0` on 8790, defaults
  `VERQUA_SQLITE_PATH=/app/data/verqua.sqlite` with a writable `/app/data`
  volume and supports PostgreSQL via `VERQUA_PG_URL`), `web` (nginx serving the
  `pnpm --filter @verqua/web build` static bundle with SPA fallback and
  reverse proxy `/api` + `/v1` to `${API_UPSTREAM}`), and `demo-search`
  (`demo-v2` 396-item catalog HTTP engine on 7801).
- `docker-compose.yml` defines `api` (named volume `verqua-data` mounted at
  `/app/data`), `web` (`depends_on: api`, `API_UPSTREAM`), `gateway`
  (`depends_on: api`, env-driven demo adapter/RulePilot/TrafficLab/CaseLoop
  wiring), and `demo-search` under `profiles: ["demo"]`; `.env.example`
  documents port mappings, secrets, SQLite/PostgreSQL settings, gateway
  tokens and token scopes. `pnpm check:selfhost`
  (`scripts/validate-selfhost.mjs`) statically validates Dockerfile
  stages/`COPY --from` refs, Compose services/targets/named volume/profiles/
  environment references, `.env.example` coverage and the nginx template
  without a Docker daemon; real `docker build` / `docker compose config`
  require Docker.

- Account self-service, role-aware landing & bilingual console:
  - Platform auth adds `POST /auth/change-password` for user sessions:
    `{ current_password, new_password }`; verifies the current password
    (`400 invalid_current_password`, intentionally not 401), enforces
    8–128 chars with at least one ASCII letter and one digit
    (`400 weak_password` + `reason`), updates `users.password_hash`, audits
    `user.password_changed`, and returns a rotated `vqsess.` session token
    (`{ ok, token, token_type, expires_in }`). API tokens receive
    `403 { error: "forbidden", reason: "user_session_required" }`; session tokens are
    stateless so prior tokens remain valid until their own expiry.
  - `GET /auth/me` includes `project_roles: Array<{ project_id,
    project_slug, project_name, role }>` for user sessions, covering every
    tenant project via `resolveProjectRole` precedence (owner/admin implicit
    `project_admin`, explicit `project_memberships` override, otherwise
    tenant-role mapping); API-token actors receive `project_roles: []`.
  - Web `useAuthStore` mirrors `projectRoles` and rotates the persisted token
    after `changePassword`; clicking the header username
    (`data-test="user-name"`) opens a centered account `ElDialog` with
    identity, tenant role, project permission list and password form
    (`account.*` keys).
  - `resolveLandingPath` in `apps/web/src/router.ts` sends `annotator` users
    to `/eval/tasks` when the tenant has `eval` enabled and no explicit
    internal `redirect` is present; all other roles/configurations land on
    `/overview`; external redirects (`//...`, `https://...`) are ignored.
  - Web localization: `src/i18n.ts` registers `zh-CN` + `en-US`, persists the
    locale under `localStorage["verqua-locale"]`, updates
    `document.documentElement.lang`, and defaults to `zh-CN`;
    `components/LocaleToggle.vue` (`data-test="locale-toggle"`) appears in the
    console header, login page and landing page. `locales/en-US.ts` must
    mirror every `zh-CN.ts` key and interpolation placeholder (enforced by
    `src/i18n.test.ts`, including no residual CJK in en-US); parallel branches
    adding zh-CN keys must add matching en-US translations. Specs:
    `account-self-service` and `web-console/account-and-i18n`.

### Agent ecosystem (MCP / CLI)

- `packages/mcp` exposes the closed-loop tool surface over stdio JSON-RPC
  (`tools/list`, `tools/call`): project-scoped `list_clusters`,
  `ingest_badcases`, `suggest_rules`, `preview_sandbox` and `create_experiment`
  accept `project_id` and forward it as query (`list_clusters`) or JSON body
  (others); existing `create_regression_gate`/`get_regression_gate`,
  `handoff_cluster` and `conclude_experiment` remain backward compatible. New
  tools map 1:1 to APIs: `list_projects` (`GET /v1/platform/projects`),
  `auto_diagnose_query` (`POST /v1/cases/auto-diagnose`), `get_query_metrics`
  (`GET /v1/telemetry/metrics/queries`, required `project_id`/`from`/`to`),
  `get_eligible_options` (`GET /v1/rules/eligible-options`),
  `start_autopilot_run`/`get_autopilot_run` (`POST/GET
  /v1/rules/autopilot/runs`), and read-only `list_change_requests`
  (`GET /v1/platform/change-requests`). `preview_sandbox` accepts
  `pipeline_id` and `pipeline_version`; `create_experiment`'s `inputSchema`
  documents `project_id`, top-level/variant `ruleset_version`, `query_set`,
  `guardrail_zero_result_max` and `algorithm_params.pipeline = { profile,
  version?, tunables? }` (profile/version from `get_eligible_options`).
- `packages/mcp/SKILL.md` is the customer-facing AI agent guide: MCP stdio
  client configuration (`node packages/mcp/dist/index.js` or `verqua-mcp`,
  env `VERQUA_BASE_URL`/`VERQUA_API_URL` and `VERQUA_TOKEN`/`VERQUA_API_TOKEN`),
  standard search-quality SOP (`get_query_metrics` → `auto_diagnose_query` →
  `list_clusters`/`handoff_cluster` → `suggest_rules` → `get_eligible_options`
  → `preview_sandbox` → `create_experiment`/`start_autopilot_run`/
  `list_change_requests`) and the safety boundary: production-impacting
  changes require human confirmation via `change_requests` (single human
  `owner`/`admin` or project admin); agents only submit suggestions/requests
  and API tokens, system, AI/automation cannot approve.
- `packages/cli` resolves project scope from global `--project <id>` (higher
  precedence) or `VERQUA_PROJECT_ID` and forwards `project_id` to supported
  project-scoped subcommands (`gate create/list`, `cluster list/ingest`,
  `rule list/suggest/preview/gate`, `exp list/create`; file bodies only get
  `project_id` when not already present). New commands: `project list
  [--status active|archived]` (`GET /v1/platform/projects`), `case diagnose
  <query> [--env primary|staging]` (`POST /v1/cases/auto-diagnose`), and
  `metrics queries --from <iso> --to <iso> [--granularity hour|day] [--query
  <text>] [--query-hash <hash>] [--env <env>] [--source <source>]` (`GET
  /v1/telemetry/metrics/queries`; project from `--project`/env).

## 2. Database Dialects and Table Namespaces

Both SQLite / Cloudflare D1 and PostgreSQL are first-class dialects, inheriting
QueryJudge's `drizzle/` + `drizzle-pg/` layout and `pnpm build:pg` validation gate.

| Namespace | Owner | Examples |
| --- | --- | --- |
| `eval_*` | `eval` module | `eval_project_configs`, `eval_queries`, `eval_rounds`, `eval_gate_runs`, `eval_rater_qualifications`, `eval_exam_attempts`, `eval_golden_assignments`, `eval_golden_results`, `eval_resample_tasks` |
| `case_*` | `cases` module | `case_clusters`, `case_items`, `case_attributions`, `case_history_events`, `case_action_tickets` |
| `rule_*` | `rules` module | `rule_sets`, `rule_items`, `rule_releases`, `rule_approvals`, `rule_blocklist_entries`, `rule_autopilot_runs` (plus `triage_json`), `rule_autopilot_settings`, `rule_pipeline_profiles`, `rule_pipeline_versions`, `rule_pipeline_ruleset_bindings` |
| `exp_*` | `experiments` module | `exp_layers`, `exp_experiments`, `exp_variants`, `exp_events`, `exp_alerts`, `exp_lifecycle_events`, `exp_conclusions`, `exp_metrics` |
| `tel_*` | `telemetry` data plane | `tel_events`, `tel_ingest_keys`, `tel_query_metrics_hourly`, `tel_query_metrics_daily`, `tel_metrics_sources`, `tel_metrics_sync_runs` |
| No prefix | Platform | `tenants`, `users`, `memberships`, `api_tokens`, `audit_logs`, `connectors`, `llm_providers`, `outbound_webhooks`, `webhook_deliveries`, `projects`, `change_requests` |

Conventions:

- Domain tables always carry their module prefix (`eval_*`, `case_*`, `rule_*`, `exp_*`);
  telemetry data-plane tables use `tel_*`; only platform-owned tables are unprefixed.
- Table names use `snake_case` and plural nouns.
- Both dialects stay structurally equivalent; cross-dialect type checks and migration
  validation are enforced by `pnpm build:pg`.
- Baseline migration is `0001_init`; no historical data backfill is required.
- **Telemetry and approval gate**:
  - `tel_ingest_keys` stores write-only project ingest keys (`vtk_<secret>`, SHA-256 hash + prefix, optional `revoked_at`), created/revoked only by human owner/admin sessions and sent via `x-verqua-ingest-key` to `POST /v1/telemetry/events` (`/api` alias). `tel_events` holds append-only raw events with `UNIQUE(tenant_id, project_id, event_id)` for retry idempotency and retention pruning, plus nullable `latency_ms` for P95 aggregation; `tel_query_metrics_hourly`/`tel_query_metrics_daily` hold per `(tenant_id, project_id, env, query_hash, bucket_start, source)` counters (`pv`, `zero_result_count`, `clicks`, `conversions`, `rewrite_count`) with rates (`ctr`, `cvr`, `zero_result_rate`, `rewrite_rate`) derived at read time. `MetricsReader` buckets expose optional `rewrite_count`/`rewrite_rate`; `rewrite_count` increments for `search` events whose `props.rewritten === true` or `props.rewrite_count > 0`, while `known: false` queries still return no buckets and no fabricated rates.
  - `GET /v1/telemetry/metrics/queries` (project viewer role) and the shared `MetricsReader` contract return per-query buckets with `source` provenance and explicit `known: false` when no rows exist (never zero-filled). `MetricsReader.getProjectMetricsSummary?` / `GET /v1/telemetry/metrics/overview?project_id=&days=` return current vs previous UTC-day windows (PV/CTR/CVR/zero-result-rate/P95 latency, period deltas, provenance `sources`/`updated_at`); rollups pick the best source per `query_hash` to avoid double counting, missing metrics stay null with `known:false`/`metrics_known:false`, and P95 over raw `tel_events.latency_ms` reports `latency_known:false` when no samples exist. Embedded provider is the default; `http_pull` sources store encrypted secrets in `tel_metrics_sources` and pull absolute snapshots into `pull:<source_id>` rollups with `tel_metrics_sync_runs` ledgers. Heavy distributed drivers are interfaces only in v1.
  - `change_requests` (platform) and `ChangeRequestService` implement `pending -> approved | rejected | expired` and `approved -> applied | failed` with expiry, idempotency keys, handler validation/idempotent apply and audit logs (`change_request.*`). A single human user with tenant `owner`/`admin` (or matching `project_admin`) may approve/reject; API tokens, system, AI and automation are rejected (no dual control required in v1). Telemetry source activation/config updates/disable and external pull syncs must be submitted as pending change requests (`telemetry.source.activate|update|disable|sync`); direct edits to active sources return `409 change_request_required`; only approved+applied requests invoke side effects. Embedded ingestion/rollups and metrics reads are ungated.
- **System-level Search Projects (`projects`)**: `projects` is platform-owned (unique `(tenant_id, slug)`, single atomic `is_default` per tenant, `primary_connector_id` / `staging_connector_id` referencing tenant `connectors`, `approval_policy_json` defaulting to `{}` → `dual_review` with admin-only validated updates + `project.approval_policy_updated` audit, `DELETE /connectors/:id` guarded by `409 connector_in_use`). Every business module scopes its aggregates by `project_id`:
  - `eval`: `eval_project_configs` (`UNIQUE(tenant_id, project_id)`) lazily stores per-project grading/QC/symptom settings including `qc_config` (exam/golden-mix/circuit-breaker policy) and `judge_config` JSON (`scoring_guidelines`, `llm_prompt`, `locked_prompt` snapshot of a passing calibration run incl. prompt version/hash/model/kappa); `eval_queries` serves as the project query library (`query_type`, `daily_pv`, `category`); `eval_rounds` carries `source_mode`, `connector_id`, optional `query_set_id` / `reuse_gold_labels`, and JSON `config` (`comparison` target/baseline round metadata, `prompt_version`/`prompt_source`, hidden companion baseline flags); `eval_gold_labels` separates curated standard-bank entries (`is_standard = true`, used for LLM calibration, qualification exams, and in-task opaque QC mixing) from round-completed reuse labels (`is_standard = false`); `eval_rater_qualifications`, `eval_exam_attempts`, `eval_golden_assignments`, `eval_golden_results`, and `eval_resample_tasks` back qualification exams, in-task golden mixing, circuit-breaker suspension, and resample QC. Regression gates (`eval_gate_runs`) support `query_set_id` auto-SERP replay via injected `GateReplayResolver` wired in `apps/api`.
  - `platform` query sets: `query_sets` carries `method` (`manual | random | stratified | pps`) and `spec_json`; `query_set_items` carries `stratum` and `inclusion_prob`; `loadQuerySetQueries(db, tenantId, id, limit?)` exports ordered query strings for rules batch preview/handoff and `approval_policy_json` is normalized/read through `normalizeProjectApprovalPolicy` / `getProjectApprovalPolicy` (platform base helpers imported by rules, preserving module boundaries).
  - `cases`: `case_clusters`, `case_items`, `case_attributions`, `case_history_events`, `case_action_tickets` all carry `project_id NOT NULL`; cross-project cluster merge/split returns `400 cross_project_operation_forbidden`. `case_clusters` also stores `severity` (`low|medium|high|critical`) and `severity_source` (`derived|human`), where recompute derives max member severity but preserves human overrides; `case_action_tickets` stores frozen disposition briefs, assignee, status, external ref, optional QuerySet id and outbound webhook outcome for model optimization / data-engineering tickets.
  - `rules`: `rule_sets` (`UNIQUE(tenant_id, project_id, slug)`), `rule_releases`, `rule_approvals`, `rule_autopilot_runs` (with nullable `triage_json` storing triage track/decision/temporary/brief/brief_sync/approval/experiment timestamps) and `rule_autopilot_settings` (`UNIQUE(tenant_id, project_id)`, persisted `mode: suggest|semi_auto|guarded_auto`, `last_patrol_at`, `last_patrol_summary_json`) carry `project_id NOT NULL`; release versions follow `rp-<project_slug>-<ruleset_slug>-v<n>`; Autopilot statuses additionally include `gate_passed`, `model_track_recommended`, `model_brief_created`, `dismissed`, `experiment_created`. `rule_blocklist_entries` uses a two-tier model (`project_id IS NULL` = org-wide compliance blocklist, `owner`/`admin` write-only; `project_id = <id>` = project business blocklist), deterministically merged per project on compilation and delivery, bypassing pipeline/ruleset bindings. Pipeline profiles use `rule_pipeline_profiles` (`UNIQUE(tenant_id, project_id, slug)`, editable draft, nullable `active_version`, `next_seq`), ordered M:N bindings `rule_pipeline_ruleset_bindings` (`UNIQUE(tenant_id, profile_id, ruleset_id)` referencing `ruleset_id`), and immutable `rule_pipeline_versions` (`UNIQUE(tenant_id, pipeline_version)`, `UNIQUE(tenant_id, profile_id, seq)`, lifecycle status `draft | pending_approval | published_experiment | active | superseded | rolled_back`, plus approval/lifecycle audit columns `approval_requested_by`, `approved_by`, `approval_comment`, `requested_at`, `decided_at`, `published_at`, `rolled_back_at`, `linked_experiment_id`), with versions `pl-<slug>-v<n>` snapshotting `ruleset_bindings` in `definition_json`.
  - `experiments`: `exp_layers` (`UNIQUE(tenant_id, project_id, name)`), `exp_experiments` (`experiment_profile`/`primary_metric_id`/`secondary_metric_ids_json`/`guardrail_configs_json` plus legacy guardrail columns), `exp_metrics` (`exp_metrics_tenant_project_key_unique (tenant_id, project_id, metric_key)` and scope/archive index; L1 core / L2 AI answer gated by `search_ai_answer` / L3 custom DSL), `exp_events`, `exp_alerts`, `exp_lifecycle_events`, `exp_conclusions` carry `project_id NOT NULL`; cross-project `layer_id`, `ruleset_version`, `query_set_id` or `cluster_ids` references return `400 cross_project_operation_forbidden` (missing linked entities return `422 linked_entity_not_found`). `exp_experiments` persists multi-guardrail thresholds (`guardrail_zero_result_max`, `guardrail_p95_latency_max_ms`, `guardrail_ctr_drop_max_rel`, `guardrail_error_rate_max`, `guardrail_auto_pause`), `analysis_params_json`, `query_set_id` and `linked_cluster_ids_json`; `exp_alerts` stores `acknowledged_by/at`, `resolved_by/at`, `resolution_note`; `exp_lifecycle_events` stores ordered lifecycle audit rows (`started`, `paused`, `resumed`, `ramped`, `auto_paused`, `concluded`). Unified experiment event spine: `POST /events` writes `exp_events` and normalizes into `tel_events` (`source='exp_api'`); reports prefer `tel_events` and fall back to `exp_events`; structured guardrails enforce `min_sample_per_arm` before alerts/auto-pause; `suggested_conclusion` follows SRM → critical guardrails → primary metric direction/significance with AI Answer anti-siphoning statistical gates; `/ai/plan` constrains metrics to the project catalog and MCP exposes `list_experiment_metrics`.

## 3. Internal Event Bus Contract

The internal event bus decouples modules without direct package coupling.

### Envelope

Every event uses a stable envelope:

```ts
type VerquaEventEnvelope<T = unknown> = {
  id: string;              // unique event id (idempotency key)
  type: string;            // "<module>.<aggregate>.<action>"
  tenantId: string;        // tenant scope
  projectId?: string;      // required on business-module events; optional on platform.*
  occurredAt: string;      // ISO-8601 timestamp
  source: string;          // producer package/route
  payload: T;              // module-owned payload
};
```

### Naming and routing rules

- Event type format: `<module>.<aggregate>.<action>`, e.g. `eval.gate.completed`,
  `cases.item.created`, `rules.ruleset.published`, `experiments.assignment.updated`.
- Module-owned events must be delivered only when the target module is enabled for
  the tenant (`enabled_modules` check at publish and consume time). In addition,
  `DomainEventBus` checks every subscriber's owning module before executing its
  handler: disabling `cases`, `rules`, `eval` or `experiments` skips subscribers
  belonging to that module even when the event's own target module is enabled.
- Platform events (e.g. `platform.tenant.updated`) may be observed by any enabled module. `projectId` is optional on `platform.*` events and mandatory (non-empty) on all business-module events (`eval.*`, `cases.*`, `rules.*`, `experiments.*`), enforced by `DomainEventBus.publish()`.
- Delivery is at-least-once with idempotent consumers keyed by `envelope.id`.
- Consumer failures must be isolated (no rollback of the producer transaction); use the
  platform outbox for durable retries.

### Cross-module data-flow fixes (Wave 6A)

- **EventBus subscriber guards**: consumers declare their owning module
  (`eval`, `cases`, `rules`, `experiments`) when subscribing; publish evaluates
  the tenant's `enabled_modules` and skips handlers for disabled subscriber
  modules in addition to disabling events targeting disabled modules.
- **Eval → Cases explicit push & gate isolation**: `POST /rounds/:id/preannotate`
  runs LLM pre-annotation (tenant default provider / `llm_config_id`, with a
  deterministic fallback when unconfigured) and returns updated progress counts.
  `POST /rounds/:id/ai-insights` returns structured `summary`,
  `degradation_patterns`, `recommended_actions` and `source` (`llm` or
  `heuristic`). `POST /rounds/:id/push-to-cases` explicitly pushes selected or
  filtered low-score queries to Cases (`{ pushed, cluster_ids }`). Gate synthetic
  rounds (`config.gate_run_id`) never auto-publish `eval.round.completed` on
  completion, so they cannot pollute Cases.
- **Rules rollback & Experiments closure → Cases**: `rules.ruleset.rolled_back`
  records an audit event without regressing `attributed` / `verified` / `closed`
  cases or clusters back to `fixing`. `experiments.concluded` carries
  `cluster_ids` / `case_ids` from conclusion evidence metadata; Cases writes
  `linked_experiment_id` and transitions matched clusters/cases to `verified`
  (rollout) or `attributed` (rollback). Rules activates/rolls back releases from
  the same conclusion event.
- **Autopilot triage brief → Cases**: `rules.autopilot.triage_brief_created`
  carries mandatory `projectId` and payload `{ brief: AutopilotTriageBrief,
  run_id, cluster_id, track }`. Cases subscribes with module `"cases"`, appends
  at most one `case_history_events` row of kind `brief` per `brief_id`
  (idempotent across redelivery), and records a readable payload (`type:
  "autopilot.triage_brief"`, `brief_id`, `run_id`, `track`, `title`, `summary`,
  `root_cause_category`, `affected_pv`, `recommended_actions`, `source`,
  `detail`). When the cases module or subscriber is disabled, the bus returns
  `skipped` and Rules persists `triage.brief_sync.status = "skipped"` without
  failing the triage action.
- **Gateway & runtime seams**: `CaseLoopClient` supports configurable
  `apiBasePath` (building `${apiBasePath}/ingest/badcases`) and `caseloop.flush()`
  is scheduled via the gateway background task seam alongside
  `trafficlab.flushEvents()` in Workers/non-timer mode. `RulePilotClient` sends
  `ruleset_slug` when `defaultRulesetSlug` is configured (active delivery route
  supports `ruleset_slug`). `POST /assignment/resolve` returns both
  `variant_key` and `assignment` and resolves trigger-based experiments
  server-side; telemetry persists `ruleset_version` from top-level or event
  `props` into `exp_events.ruleset_version`.

## 4. Tenant-level Module Switches

Each tenant carries an explicit module enablement set:

```ts
type ModuleKey = "eval" | "cases" | "rules" | "experiments";
type EnabledModules = ModuleKey[];
```

`enabled_modules` is enforced consistently in four layers:

1. **Top Nav**: only enabled modules appear in the top-level navigation.
2. **Frontend route guard**: navigating to a disabled module route is blocked/redirected
   to an enabled module or an access-denied state.
3. **Backend API middleware**: API routes owned by a disabled module reject requests
   with a deterministic error (`module_disabled`) before handler execution.
4. **Internal event bus**: events targeting a disabled module are not dispatched to its
   consumers; enabling the module later does not replay skipped historical events.

Gateway/data-plane capabilities are platform infrastructure and are not part of
`enabled_modules`. Module switches must be evaluated per tenant, never per user session
cache that could leak across tenants.

## 5. Dual-layer UI Architecture & Navigation

- **Design System — Field Instrument**: mineral-paper canvas, deep pine ink,
  verdigris action accent and coral/amber relevance signals; light and dark themes
  share one token set (`--bg`, `--surface`, `--ink`, `--accent`, `--signal`,
  `--highlight`, semantic and relevance-grade tokens). Display/UI type uses bundled
  `@fontsource-variable/bricolage-grotesque`; identifiers/code use bundled
  `@fontsource-variable/geist-mono`; Chinese text falls back to system CJK fonts.
- **Layer 1 — Verqua `ui-kit`**: design tokens (`tokens.css`), app shell
  (`AppShell.vue`), navigation primitives (icon-enhanced top nav / sidebar) and
  search-domain components (`MetricTile`, `CoverageBar`, `CascadeFunnel`, `DiffPanel`,
  `AiInsightCard`, plus baseline buttons/inputs/tables/status components). Pure UI
  props/slots/emits with no business store or API coupling.
- **Global UX standards foundation**: `ui-kit` exports `TimeRangeFilter` +
  `TimeWindowBadge` (`windowLabel` on `MetricTile`), semantic-width/sticky
  `DataTable` (`semantic` presets, `DATA_TABLE_COLUMN_WIDTHS`, ellipsis tooltip and
  >=8-column auto horizontal scroll/pinned first+last), `FormSection`,
  `AdvancedJsonDisclosure` (default-collapsed native details) and
  `PercentRangeControl` (integrated dual-handle percent/bucket control). Shared
  utilities `utils/timeWindow.ts` and `composables/useTimeWindow.ts` provide UTC
  inclusive day windows/previous-window math and localized labels (7/14/30/90/180
  presets; pages only enable presets supported by their API). Container policy:
  centered `ElDialog` for create/edit/confirm/wizard tasks, independent pages for
  heavy detail workspaces, and `ElDrawer` allowlisted to the read-only
  `AdminAuditPage.vue` (source guard in `global-ux-standards.test.ts`). `.sl-card
  .sl-card` and `.sl-surface-muted .sl-card` are flattened to borderless muted
  surfaces; `.sl-form-section` provides semantic grouping. Foundation adopters:
  Overview health `/api/overview` `days` selector; Cases overview and cluster
  verification window selectors; `/experiments/layers` independent layer page with
  centered create dialog; `/eval/gates/:id` independent gate detail page; centered
  dialogs for Eval judgment drilldown, Autopilot run detail (wide, full-width
  `SerpDiffPanel`), and member project-role assignment; sectioned create-gate,
  rule-editor, project-dialog and new-experiment forms with integrated range/raw
  JSON disclosures. Spec: `web-console/global-ux-standards`.
- **Layer 2 — Element Plus**: `element-plus` with `@element-plus/icons-vue` for
  rich form/feedback primitives. `main.ts` registers Element Plus and imports
  `element-plus/dist/index.css`, `element-plus/theme-chalk/dark/css-vars.css`
  and `ui-kit/el-overrides.css`. `el-overrides.css` maps Element Plus ramps,
  surfaces, controls, tables, dialogs, drawers, messages, tabs, pagination, steps
  and `html.dark` variables onto `tokens.css` so both layers read as one product.
- **Top Nav**: module switcher (one entry per enabled module) with icons, active
  ink capsule, tenant/user controls, theme toggle and logout. The Admin entry is
  visible only to `owner` / `admin` roles; `meta.admin` routes enforce the same
  role guard.
- **Left Sidebar**: secondary pages scoped to the active module with icons and an
  active indicator bar. `/overview/autopilot` is gated by the `rules` module via
  `meta.module = "rules"`.
- **Overview**: command center backed solely by `GET /api/overview` & `/v1/overview`
  (`apps/api/src/overview-command-center.ts`): 7-day telemetry health strip
  (PV/CTR/CVR/zero-result/P95 latency + deltas + latest offline eval NDCG, or
  onboarding guide when `known:false`), hero next-action card driven by pure
  i18n-key `utils/nextAction.ts`, clickable five-stage governance funnel
  (`pending_governance → attributed_pending (rule/model split) → gate_or_approval →
  experiments_running → closed_recent (recovered PV)`), running-experiment strip
  (traffic %, core lift, guardrail status), and role-aware Action Inbox
  (`pending_approvals` combines pending ruleset/pipeline releases and admin-only
  change requests; non-admin queries skip change requests; disabled modules omit
  entries/no dead links). Removed the legacy four-counter/module-status/quick-links
  cards.
- **Landing / Login**: `/` presents the query-diagnosis sample panel, five-stage
  loop matrix and Demo one-click entry; `/login` uses a split brand/form layout
  with Demo credentials and shortcut login.
- **Typed API client**: `src/api/types.ts` carries exact backend DTOs and
  `src/api/client.ts` exposes the full Platform / Eval / Cases / Rules /
  Experiments endpoint surface.
- **Admin full CRUD (Wave 6B)**: `pages/admin/*.vue` provides Element Plus
  tables/centered dialogs plus the allowlisted read-only audit drawer for connectors, LLM providers, API tokens (one-time
  plaintext token dialog), outbound webhooks, filtered/paginated audit logs,
  tenant settings/module switches and the production change approval queue
  (`/admin/approvals`, owner/admin only; pending/resolved filters, diff/payload
  detail, approve/reject with note and apply approved requests), combined with
  `ui-kit` page/state components and centralized `zh-CN` copy. The LLM provider
  create dialog offers built-in quick-fill presets for common
  OpenAI-compatible providers (OpenAI, DeepSeek, Kimi/Moonshot, OpenCode,
  通义千问, 智谱 GLM, 硅基流动), including editable base URL and default model
  fields.
- **Deterministic 14-day demo data (`redesign-demo-data`)**: `apps/api/src/seed.ts`
  is a thin entry over `apps/api/src/seed/{constants,prng,insert,platform,telemetry,eval,cases,rules,experiments}.ts`
  using a fixed-seed Mulberry32 PRNG and anchor-relative UTC timeline (`T-13 ~ T-0`
  daily + 48h hourly). All catalog references come from `@verqua/demo-search`
  `demo-v2` (`getDemoCatalog()` / `DEMO_SKUS`): 396 items, 13 categories, structured
  `shop_name`/`shop_type` and seven planted badcase families. The seed populates
  four demo accounts (owner/editor/viewer+annotator/admin), project memberships,
  gateway nodes, API tokens, disabled alert webhook + deliveries, three change
  requests (pending/applied/rejected), 18 audit logs across 14 days, 28-query
  daily metrics with T-6 improvement inflection, 10-query hourly metrics, ~1,900
  raw funnel events, ingest keys/sources/sync runs, 24+6 eval queries, four
  rounds (active round 8 unjudged/5 agreed/3 disagreements), 40+10 gold labels,
  two calibrations, exam/QC/resample history, three gates, nine clusters across
  all five lifecycle states (including `policy_risk` bucket and
  `gateway_zero_result` source), 22 catalog-linked cases, 10+3 rules across all
  seven rule types, aligned org/project blocklists, pending v2 ruleset + pipeline
  approvals, dual pipelines (semantic-rerank / fast-lexical), Autopilot
  suggestions/runs, four statistical experiments + shop draft with multi-day
  events, critical guardrail alert and human-confirmed rollout conclusion. Each
  module guards marker rows so repeated startups leave all table counts unchanged.
- **Eval closed-loop UI (Wave 6C, updated for global project scope)**: The legacy `/eval/projects` list/CRUD page and backend `GET/POST /eval/projects`, `GET/PATCH /eval/projects/:id` endpoints have been removed. Search projects are managed exclusively in `/admin/projects` and selected via the global top-bar project switcher (`useProjectStore`). Top-level Eval navigation defaults to `/eval/rounds`; `/eval/settings` (last in the Eval sidebar) edits only the active project's grading/QC/fingerprint/symptom configuration via `GET/PATCH /eval/projects/:id/config`. `/eval/rounds` (`GET /eval/rounds?project_id=...`), `/eval/query-sets`, `/eval/calibration`, and `/eval/gates` (`GET /eval/gates?project_id=...`) all scope strictly to `activeProjectId` with no per-page project filters or selectors. `RoundCreateWizard` (`components/eval/RoundCreateWizard.vue`) creates rounds under `activeProjectId` (`POST /projects/:id/rounds`) and optionally triggers pre-annotation.
  Eval streamlined workflow (bilingual zh-CN/en-US console): `/eval/query-sets`
  and `RoundCreateWizard` Step 1 expose a Telemetry dialog backed by
  `POST /projects/:id/query-sets/telemetry/preview` and `POST
  /projects/:id/query-sets/telemetry` (shared `MetricsReader` window/preset
  top-PV/zero-result/low-CTR filters, optional Cases cluster scope via injected
  resolver, source/known/updated_at provenance without zero-fill, persisted as
  platform Query Set `method: "telemetry"` with spec metadata). `RoundCreateWizard`
  is 3 steps (queries, mode/comparison, review-and-submit) with enriched mode
  cards and an optional connector comparison target (published/active ruleset
  version or pipeline profile/version validated by `apps/api` replay resolver
  using `rulesService.preview`; candidate round items are target-preview results
  and a hidden companion baseline round is linked through round `config.comparison`,
  pre-annotated together, omitted from list endpoints but retrievable by id).
  `/eval/rounds/:id` (`meta.module = "eval"`) provides a linear state stepper
  (`draft → llm_preannotating → human_review → completed`), one state-driven
  primary action plus a More-actions menu keeping secondary `data-test`
  selectors, Overview KPIs + `CoverageBar` + cascade `CascadeFunnel`, AI insights
  (`POST /rounds/:id/ai-insights`) + low-score triage (`GET
  /rounds/:id/low-score-queries`), save-as-Query-Set (`POST
  /rounds/:id/query-sets`, `method: "low_score"`, spec source round metadata),
  push-to-cases by `query_ids` with cluster links, and experiment handoff via
  `/experiments/new?query_set_id=<id>` (no JSON in URL; Experiments new page
  resolves `query_set_id` via platform API); metrics comparison against a
  baseline round (auto-selecting linked comparison baseline) with JSON/CSV
  export, SERP side-by-side diff modal and centered judgment drilldown dialog with manual
  judgment submission. The eval HTTP read model exposes judgments and comparison
  metadata inside `GET /rounds/:id` and via `GET /rounds/:id/judgments`.
  Judge prompt config (`scoring_guidelines`, `llm_prompt`, derived `prompt_version`)
  is edited in `/eval/settings`; calibration runs store prompt version/hash/snapshot
  metadata and failed runs link to settings with context; `POST
  /projects/:id/calibrations/:runId/lock` locks a passing current-prompt run
  (422 failed, 409 stale prompt) and `DELETE /projects/:id/calibrations/lock`
  unlocks; pre-annotation and `fast_llm` gate grading use the locked snapshot
  (falling back to current config when unlocked), legacy calibration runs without
  prompt metadata remain gate-compatible but cannot be locked. `/eval/gates`
  lists real verdicts/status/source_ref/metrics, creates gate runs (`POST
  /projects/:id/gates`, persisting optional `source_ref.query_set_id`) and polls
  gate detail page `/eval/gates/:id` (`GET /gates/:gate_run_id`, independent page with
  polling cleanup); pass verdicts show release
  approval (`/rules/releases?tab=rulesets&version=...`) and prefilled experiment
  actions, fail verdicts make regressed queries open a baseline/candidate SERP
  diff dialog (or explicit unavailable state), push selected/all regressed
  queries to Cases via `POST /gates/:gate_run_id/push-to-cases` (apps/api seam to
  `casesService.importFromEval`, `metadata.gate_run_id`; synthetic gate rounds
  never auto-publish `eval.round.completed`) and deep-link to
  `/rules/sandbox?ruleset_id=...&query=...`. Eval sidebar is grouped into
  执行 (Rounds + merged 标注与仲裁 entry with live workbench summary badge from
  `GET /projects/:id/workbench/summary`), 门禁 (Gates) and a collapsible/default-
  collapsed 基础配置 group (Query Sets, Calibration, Settings); merged entry
  aliases `/eval/arbitration` and `/eval/exam` while existing routes/deep links
  remain valid, and tasks/arbitration pages render workbench tabs preserving
  `round_id`. All new console strings live in both `zh-CN.ts` and `en-US.ts` with
  matching placeholders.

- **Cases + Rules + Autopilot closed-loop UI (Wave 6D)**:
  - `/cases/clusters` adds attention queue tabs
    (`pending_attribution`, `merge_suggestion`, `handoff_sent`, `to_verify`),
    status/sort filters, pagination and multi-select merge
    (`POST /clusters/merge`); rows navigate to `/cases/clusters/:id`
    (`meta.module = "cases"`). Cluster detail renders `AiInsightCard`
    attribution (`POST /clusters/:id/attribute` with polling), lifecycle
    transitions (`POST /clusters/:id/status`), handoff (`POST
    /clusters/:id/handoff`) with `/rules/sandbox` and `/overview/autopilot`
    deep links, `POST /clusters/:id/split`, `POST /clusters/:id/recluster`,
    member case table and `GET /clusters/:id/events` timeline. "Create
    Regression Eval Round" navigates to `/eval/rounds?cluster_id=...`;
    `RoundCreateWizard` accepts `cluster_id` and prefills representative
    queries. `/cases/items` supports status/cluster filters, pagination,
    "Add Badcase" (`POST /ingest/badcases`) and detail drawer (`GET
    /cases/:id`). `/cases/import` fixes the import contract to
    `{ format: "csv" | "jsonl", content, dry_run, skip_invalid }`, supports
    file upload or paste, dry-run preview/issue tables and confirm import.
  - **Cases governance dual-track & attribution HITL**: `GET /api/cases/cases` returns `{ items, total, limit, offset }` and `GET /api/cases/clusters` returns `{ items, total, limit, offset, queue_counts }` with server-side filtering (`search`, `signal_type`, `severity`, `status`, `cluster_id`, plus cluster `signal`/`signal_bucket`/`signal_type`, `root_cause`/`root_cause_category`, `severity`); Web `/cases/items` and `/cases/clusters` send filters server-side, bind pagination to server `total`, show real-time counts on all five queue tabs and render paired merge suggestion cards (A/B cluster summaries, similarity, reason, representative queries, confirm/ignore dialogs) backed by `/clusters/merge-suggestions` list/refresh/confirm/ignore endpoints and history decision events. `POST /api/cases/scan/telemetry` scans project telemetry via `MetricsReader` (configurable days, zero-result rate, relative low-CTR ratio, rewrite rate, min PV), supports dry-run, skip-unknown, scan-key dedupe and ingests `online_signal` cases with telemetry snapshot metadata; the Web scan dialog is reachable from `/cases/overview` and `/cases/items`. Batch endpoints `POST /api/cases/cases/batch/{assign-cluster,close,eval}` support multi-select operations with transactional updates, history, and an apps/api eval bridge (respecting the `eval` module switch). `POST /api/cases/clusters/:id/attribution/confirm` confirms or overrides root cause, severity, summary, recommendation and owner while preserving AI attribution rows, recording a human attribution row with before/after evidence, and the detail page exposes confirm/override centered dialogs and readable timeline summaries. `GET /api/cases/clusters/:id/routing` maps root cause to rules / model optimization / data-engineering / pending tracks and returns model briefs (representative queries, positive/negative samples, feature/score evidence, expected PV) or data briefs (abnormal items, SERP snapshots, repro queries); tickets are persisted in `case_action_tickets`, optional project QuerySets are saved via platform query sets, samples export as JSONL/CSV, briefs export as Markdown/JSON, and `cases.routing.ticket_created` events (with `projectId`) drive outbound webhooks. `GET /api/cases/clusters/:id/verification` returns linked ruleset/experiment IDs with optional resolved labels, stored PV and a 7-day per-day trend with `known:false` null days from `MetricsReader`; `POST .../verification/serp` reuses the injected auto-diagnoser and persists snapshot history; `POST .../confirm-closure` closes `fixing`/`verified` clusters recording verification evidence in history; Web detail renders the verification panel, structured SERP sample and centered confirm-closure dialog for `fixing`/`to_verify`/`verified` clusters. All new labels live in zh-CN and en-US locale dictionaries with placeholder parity.
  - **Cases workflow improvements (evidence/auto-triage)**: `POST
    /api/cases/import/eval` accepts selected eval low-score candidates
    (`round_id`, `avg_score`, `zero_result`, `top_k_items`, `daily_pv`) and
    maps them to `source=queryjudge` cases with snapshot/PV/round metadata;
    ingest is followed by AI semantic cluster organization
    (`packages/cases/src/organize.ts`, LLM groups with existing open cluster
    reuse, validated case ids, transaction + history, aggregate recompute;
    deterministic fallback when no LLM/invalid output). `POST
    /api/cases/organize` exposes manual re-organization, and
    `eval.round.completed` consumption also triggers best-effort organization.
    `POST /api/cases/auto-diagnose` takes only a query: apps/api
    (`apps/api/src/auto-diagnosis.ts`) pulls live adapter/rules preview
    snapshot, attaches telemetry query metrics (7-day PV/CTR/CVR/zero-result
    with `known` + source provenance; unknown not zero-filled) and runs
    LLM/heuristic badcase drafting before ingest. `GET /api/cases/overview?
    project_id=&days=` (cases `overview.ts`, injected shared `MetricsReader`
    via apps/api telemetry reader) aggregates project KPIs, signal-bucket
    distribution, lifecycle progress and top active clusters; live PV is
    queried for member query hashes over a UTC day window (7/14/30 days) with
    `pv_source: live|stored` fallback to `affected_pv`, cluster `severity`
    (`low|medium|high|critical`) and metric provenance. Web `/cases/overview`
    (问题治理 independent homepage; top-nav default) renders KPI cards,
    PV-sized/severity-colored bubble map, PV-share type bars, stage progress
    links and top clusters table with refresh/window selector.
    Multi-source import is now a dialog (`CasesImportDialog.vue`) opened from
    `/cases/items` (offline eval/file method tabs) and `/cases/import`
    redirects to `/cases/items?import=1`; `/cases/items` also adds smart-add
    and renders structured evidence rows, metric provenance and diagnosis
    context with raw JSON collapsible. 归纳与治理 are merged into the single
    `/cases/clusters` workspace (all queues, merge action, detail lifecycle
    actions); `/cases/governance` redirects to
    `/cases/clusters?queue=pending_attribution`. Sidebar order is 问题概览
    (`/cases/overview`), 发现问题 (`/cases/items`), 问题簇
    (`/cases/clusters`); `CasesStageNav` shows two steps `发现问题 →
    归纳与治理问题`.
  - `/rules/*` (updated by `refactor-rules-pipeline-governance`, superseding the
    earlier Wave 6D rules drawer layout; see §1): `/rules/pipeline` is the default
    「管线总览」entry; sidebar order is `管线总览` → `规则集管理` → `沙箱测试` →
    `发布与审批` → `全局黑名单`. Ruleset and pipeline editing move to dedicated
    detail pages (`/rules/pipelines/:id`, `/rules/rulesets/:id`), `/rules/releases`
    hosts both `管线发布` and `规则集发布` tabs, `/rules/sandbox` is
    pipeline-centric with AI suggestion in a secondary tab (preserving
    `?cluster_id=`), `/rules/blocklist` adds a global-override notice banner, and
    all creation/action forms use centered `ElDialog` modals.
  - `/experiments/new`: variant `ruleset_version` and `pipeline.profile` /
    `pipeline.version` fields are populated exclusively from approved/active options
    via `GET /rules/eligible-options` (plus system preset `default`).
  - `/overview/autopilot` starts runs (`ruleset_id`, `source_cluster_id` or
    `query`, `request_gate`), shows run/suggestion bindings (`run_id`,
    `suggestion_id`), a wide centered run detail dialog with timeline/SERP diff/raw
  debug disclosure, resume/cancel actions
    and auto-polling while runs are active. Backend: `rules` accepts `filter`
    as `block`, and Autopilot propagates `source_cluster_id` into
    `rules.ruleset.published` / `rules.ruleset.rolled_back` payloads so
    `cases` links and transitions the source cluster; `cases` cluster list
    supports the four attention queues.

- **Experiments AI closed-loop UI (Wave 6E)**:
  - `/experiments/layers` is the independent experiment-layer management page
    (centered create dialog calling `GET /layers`/`POST /layers` with
    `name`/`description`/`salt`, salt and per-layer occupancy summary); `/experiments/list`
    keeps layer filter select and adds an experiments table with semantic widths,
    status badge, layer name, traffic range (`range_start`-`range_end`), decision
    badge, draft-only start action (`POST /experiments/:id/start`) and links to
    `/experiments/:id`. `/experiments/new` groups fields into semantic `FormSection`s,
    uses one `PercentRangeControl` and default-collapsed `AdvancedJsonDisclosure`s
    for raw bucket/query/variant JSON.
  - `/experiments/new` accepts `ruleset_version`, `query_set` and
    `cluster_id` route query params. The AI planner takes a goal, optional
    `ruleset_version` and `primary_metric_id`, calls `POST /ai/plan`, renders
    `AiInsightCard` with source/hypothesis/assignment unit/traffic share/
    variants/zero-result guardrail threshold/analysis parameters/rationale/
    risks, and "Apply AI Plan to Form" populates the creation form. The
    validated form posts `POST /experiments` with required `layer_id`
    dropdown (from `GET /layers`), name/description, assignment unit,
    traffic range, zero-result guardrail threshold, query-set JSON/tags and
    a dynamic variants editor defaulting to `control`/`treatment` at 50/50,
    enforcing non-empty variants, unique keys and exactly one control,
    with optional per-variant `ruleset_version`.
  - `/experiments/:id` (`meta.module = "experiments"`) shows header status
    badge, start, refresh, `暂停实验` (confirmed via `ElMessageBox` warning that
    assignment stops) for running experiments and `恢复实验` for paused
    experiments; report KPIs via `MetricTile`, a variant comparison table
    from `GET /experiments/:id/report` (impressions, clicks, CTR, conversions,
    conversion rate, `guardrail_zero_result` state, treatment-relative
    CTR/CVR lift `+/-x.xx%`, p-value and significance badges
    `显著正向/显著负向/不显著/样本不足`, control shown as 基准) plus
    `suggested_conclusion` summary; the report tab renders a dependency-free
    inline SVG `daily_series` trend chart (CTR/CVR/zero-result metric toggle,
    distinct control/treatment lines and legend, empty state); guardrail alerts from
    `GET /experiments/:id/alerts` (`alert_type`, `severity`, `variant_key`,
    `message`, `suggested_conclusion`); an `AiInsightCard` conclusion
    interpreter calling `POST /ai/interpret` with deterministic report flags
    (`guardrail_breached`, `srm_breached`, `underpowered`) and an "Adopt
    Recommendation" action that prefills the human-confirmed conclusion
    dialog; the conclusion dialog replaces comma-separated ids with a
    project-scoped problem-cluster multi-select (`GET /cases/clusters`, title
    + ID, failure tolerated), optional structured `关键指标` and `结论备注`
    inputs, and a default-collapsed advanced raw evidence JSON section;
    `POST /experiments/:id/conclusions` requires `reason`, sends
    `human_confirmed: true`, optional `evidence` (merged with `key_metrics`,
    `note` and `cluster_ids`) and top-level `cluster_ids` so Cases transitions
    linked clusters; and a button sending experiment/guardrail/query context
    to `/eval/rounds` to open `RoundCreateWizard` with prefilled queries and
    verification round name.
  - Experiment lifecycle and report backend (`packages/experiments`):
    `POST /experiments/:id/{start,pause,resume,ramp}` enforce state
    transitions (`draft -> running`, `running <-> paused`, ramp only in
    `running|paused`; invalid transitions `409 invalid_state_transition`),
    require non-empty reasons for pause/resume/ramp, preserve `started_at`,
    increment `config_version` and layer `allocation_version`, recompute
    variant sub-ranges proportionally on ramp, append `exp_lifecycle_events`
    plus audit logs (`experiment.*`) and publish
    `experiments.experiment.{started,paused,resumed,ramped,auto_paused}`
    events with `projectId`; paused experiments are excluded from
    `GET /assignment/config` and gateway local assignment. Mutating routes
    require an editor+ human member or an API token with
    `experiments:write`. `GET /layers/:id/occupancy` reports running/paused
    bucket occupancy segments/free ranges/suggested range; create/start/
    resume/ramp reject overlaps with `409 bucket_conflict` details.
    `GET /experiments/:id/lifecycle-events` returns newest-first audit rows.
    Metric reports add `significance` (`control`, `significant_positive`,
    `significant_negative`, `not_significant`, `insufficient_sample` with a
    20-exposure-per-arm minimum and null `z`/`p_value`/CI when insufficient),
    absolute/relative 95% Wald CI fields, pooled `summary`, planner-based
    `sample_size`, UTC `day`/`hour` `trend_series` (plus legacy
    `daily_series`, excluding `policy_blocked` zero results) and multi-guardrail
    `guardrails` breakdown. Ingestion accepts `error` events, evaluates all
    configured guardrails, upserts `exp_alerts` per type
    (`zero_result_guardrail`, `p95_latency_guardrail`, `ctr_drop_guardrail`,
    `error_rate_guardrail`), optionally auto-pauses on critical breach
    (`auto_paused_experiments`), and supports alert filters,
    `PATCH /alerts/:id` handling transitions and
    `POST /alerts/:id/pause-experiment`. `GET /summaries` returns list-page
    summaries (running days, bound policy versions, lift preview, guardrail
    health). Conclusion confirmation accepts top-level `cluster_ids` and
    `activate_winner`, validates linked clusters, records a `concluded`
    lifecycle event/audit, returns a `closure` summary and publishes
    `experiments.concluded` with `activate_winner`; Rules activates only
    approved (`published_experiment`) winners when `activate_winner !== false`
    and Cases advances linked clusters to `verified` (`to_verify` queue) or
    `attributed` with linked experiment/ruleset history.
  - `/experiments/new` prefills route context (`project_id`, `cluster_id`,
    `query_set_id`, `ruleset_version` into planner and treatment variant,
    `pipeline_profile`/`pipeline_version`), auto-selects a sole layer, shows
    bucket occupancy with auto-allocation/conflict blocking, keeps raw query
    set/algorithm params JSON in collapsed advanced sections and exposes
    structured multi-guardrail/auto-pause controls. `/experiments/:id` adds
    centered `ElDialog` pause/resume/ramp controls with reasons, lifecycle
    timeline, CI/significance/sample-size progress, day/hour trend toggle,
    pooled summary KPIs, segment CTR comparison, conclusion variant-version
    summary and closure panel (one-click activation through existing Rules
    activation endpoints for `published_experiment` versions, link to
    `/rules/releases` otherwise, cluster verification via Cases status API);
    send-to-eval passes entity IDs/`query_set_id` instead of URL JSON.
    `/experiments/list` formats traffic as `P% (start-end)` and shows bound
    policy versions, running days, lift preview and guardrail health.
  - `/experiments/guardrails` adds status/severity filters, localized labels
    with raw enum annotations, acknowledge/resolve actions and centered
    one-click pause dialog; `RoundCreateWizard` gains optional `defaultName`,
    `prefillQueries` and `defaultQuerySetId` props so Eval rounds can be
    prefilled from experiment/guardrail context.
