# Architecture & Design Overview

Verqua consolidates five core search-quality capabilities — offline evaluation, badcase governance, rules/pipeline/ranking governance, online A/B experiments, and online search takeover — into a single TypeScript monorepo.

## 1. Monorepo Topology

| Layer | Workspaces | Responsibility |
| :--- | :--- | :--- |
| **Data Plane** (always enabled) | `packages/shared`, `packages/runtime`, `packages/adapters`, `packages/demo-search`, `packages/telemetry`, `apps/gateway` | Pure contracts/hashing/signing (`TelemetryEventV1`, `MetricsReader`), pluggable stage pipeline kernel (`recall`/`rank`/`rerank`/`ad_mix`/`rule_hook`), search engine adapters & HTTP rank/rerank/ad-mix providers, `demo-v2` 396-item catalog & HTTP server, telemetry storage & query/item metric rollups (`tel_*`), and Node 22 / Cloudflare Workers fail-open gateway. |
| **Platform Core** | `packages/platform` | Tenants, users/sessions, search projects (including release `approval_policy_json`), module switches (`enabled_modules`), API tokens, connectors, LLM provider abstraction, `DomainEventBus` + outbound webhooks, human-only production `change_requests`, and dual-dialect DB clients & migrations. |
| **Business Modules** | `packages/eval`, `packages/cases`, `packages/rules`, `packages/experiments` | Offline evaluation & regression gates (`eval_*`), badcase collection/clustering/attribution/routing (`case_*`), rules/pipelines/QU/autocomplete/LTR/AI answers (`rule_*`), and online A/B experiments/metrics/guardrails (`exp_*`). |
| **Apps & Clients** | `apps/api`, `apps/web`, `packages/sdk`, `packages/cli`, `packages/mcp` | Hono API host mounting `/v1` and `/api`, Vue 3 + Pinia + Vue I18n + Element Plus console, Apache-2.0 client SDK, unified CLI, and Model Context Protocol (MCP) stdio server. |

### Cross-Module Boundaries
- Business modules (`eval`, `cases`, `rules`, `experiments`) never import each other's internal implementations or Drizzle schemas.
- Cross-module collaboration goes strictly through `@verqua/shared` contracts, injected service ports wired in `apps/api/src/app.ts`, or `DomainEventBus` events (`<module>.<aggregate>.<action>`).
- Business module events must include a non-empty `projectId` and declare the owning module on subscribers; delivery is at-least-once so consumers must be idempotent.
- Core runtime kernels (`shared`, `runtime`, `adapters`, `sdk`, gateway core) stay **pure TypeScript with zero Node-only imports** so they run identically in Node 22, Cloudflare Workers, and browsers. Node entrypoints live in isolated files (`cli.ts`, `./server`, `node.ts`).

## 2. Dual-Dialect Database Architecture

Verqua supports **SQLite / Cloudflare D1** and **PostgreSQL** from the same codebase:

- Fixed migration order in `apps/api/src/bootstrap.ts`:
  `platform → telemetry → eval → cases → rules → experiments`
- Table prefixing enforces domain ownership:
  - Platform tables: unprefixed (e.g. `tenants`, `projects`, `change_requests`)
  - Telemetry data plane: `tel_*`
  - Business modules: `eval_*`, `case_*`, `rule_*`, `exp_*`
- **Never edit published migrations** (`0001_init` or earlier `000N_*.sql`). Applied migrations are tracked per package in `_verqua_migrations` (`<pkg>:<step_id>`). Pre-ledger databases that already contain a package's sentinel `baselineTable` adopt `0001_init` automatically and run only `0002+`.
- For every schema change, add a new numbered migration in the owning package across five synchronized locations:
  1. `src/db/schema.sqlite.ts`
  2. `src/db/schema.pg.ts`
  3. `drizzle/000N_<desc>.sql` (plus `drizzle/meta/_journal.json`)
  4. `drizzle-pg/000N_<desc>.sql` (plus `drizzle-pg/meta/_journal.json`)
  5. Inline SQL constant and `*_MIGRATIONS` array entry in `src/db/migrations.ts`
- Run `pnpm build:pg` after any schema edit to replay every migration sequence (`0001..000N`) and verify cross-dialect equivalence, inline SQL parity, and globally unique table names.

## 3. Closed-Loop Data Flow

1. **Serve**: Client calls `@verqua/gateway` (`POST /v1/search`, `POST /v1/suggest`, AI Answer SSE). The gateway applies deterministic A/B bucketing, executes the shared `@verqua/runtime` stage pipeline (with Query Understanding, merged versioned rulesets, global blocklist, and optional rank/rerank/ad-mix providers), and returns `meta.stage_traces` + `x-searchlab-trace-id`. Control-plane outages degrade **fail-open** without breaking search.
2. **Observe**: `@verqua/sdk` and the gateway emit idempotent telemetry events (`search`, `impression`, `click`, `conversion`, `zero_result`, `feedback`, `error`, `custom`). Data is aggregated into UTC hourly/daily rollups plus item-level viewable CTR daily stats (`tel_item_daily_stats`: viewable impressions, clicks, conversions, avg rank, rank-IPW weighted clicks/impressions) with explicit `source`, `known`, and `updated_at` provenance — missing data is never zero-filled. Item CTR is Bayesian-smoothed and serves ranking dataset features (`ctr_7d`, `ctr_30d`, `query_item_ctr`) and Cases occupying-item diagnostics; it is intentionally not an experiment primary metric.
3. **Evaluate**: `eval` builds query sets (including telemetry-backed Top PV / zero-result / low CTR presets), runs human + LLM pre-annotation with blind calibration and locked prompts, and executes baseline-vs-candidate regression gates.
4. **Govern**: `cases` ingests low-score eval queries, telemetry anomaly scans, and zero-result streams; clusters issues semantically; runs AI/heuristic root-cause diagnosis; requires human attribution confirmation; and routes fixes down Rules, Ranking/Recall Model, or Data Engineering tracks.
5. **Change & Validate**: `rules` compiles rulesets into deterministic pipeline hooks, validates them via single/batch Before/After SERP diff sandbox replay, pushes releases through approval policies, and binds approved versions into `experiments` with SRM checks, Welch t-tests, Wald 95% confidence intervals, and automated guardrail alerts/auto-pause.

## 4. Security, RBAC & Governance Model

- **Tenant Module Switches (`enabled_modules`)**: Independently toggles `eval`, `cases`, `rules`, and `experiments` across navigation, frontend routes, backend middleware (`403 module_disabled`), and event bus subscribers. Gateway and telemetry are always-on data-plane infrastructure.
- **Role-Based Access Control**: Tenant roles (`owner`, `admin`, `editor`, `viewer`) combine with explicit project-level memberships (`project_admin`, `editor`, `annotator`, `viewer`). Admin routes (`/admin/*`) require `owner`/`admin`.
- **Two-Tier Release Approval (`approval_policy_json`)**:
  - `dual_review` (default): author cannot self-approve (`409 dual_approval_required`).
  - `self_review`: author may approve their own submission.
  - `gate_auto_admit`: rulesets passing regression gates with zero blocking/warning conflicts can auto-admit to `published_experiment` (pipeline versions still require human approval).
  - API tokens, automation, AI, and system identities are always rejected (`403 human_approval_required`).
- **Production Change Queue (`change_requests`)**: Changes with production impact (activating/modifying/disabling external `http_pull` telemetry sources, triggering remote pulls, etc.) must be submitted as `change_requests` and confirmed/applied by a human `owner`/`admin` or `project_admin`. Single human review suffices; execution is idempotent.
- **Audit & Secrets**: Connector/telemetry/LLM credentials are encrypted at rest with `VERQUA_ENCRYPTION_KEY`. All security-relevant mutations record structured audit events.

## 5. Golden Vectors

`contracts/vectors/` defines shared contract baselines across `@verqua/shared`, `@verqua/runtime`, and `@verqua/gateway` (`query-hash.json`, `bucketing.json`, `pipeline.json`, `fail-open.json`, `stage-pipeline.json`). After modifying hashing or bucketing logic, regenerate deterministic vectors with:

```bash
node scripts/generate-vectors.mjs
```
