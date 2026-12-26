<p align="center">
  <img src="./docs/assets/verqua-logo.svg" alt="Verqua" width="367" height="80" />
</p>

<p align="center">
  <strong>End-to-end Search Quality &amp; Relevance Operations Platform</strong><br />
  Eval, Badcase Governance, Rules &amp; LTR, A/B Experiments, AI Answers &amp; Fail-Open Gateway.
</p>

<p align="center">
  <a href="./README.md">简体中文</a> | <strong>English</strong>
</p>

<p align="center">
  <!-- Once the repo is public on GitHub, restore the live status badge: https://github.com/zixinwng/verqua/actions/workflows/ci.yml/badge.svg -->
  <a href="./.github/workflows/ci.yml"><img src="https://img.shields.io/badge/CI-GitHub%20Actions-2088FF?logo=githubactions&amp;logoColor=white" alt="CI: GitHub Actions" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License: AGPL-3.0" /></a>
  <a href="./packages/sdk/LICENSE"><img src="https://img.shields.io/badge/sdk%20license-Apache--2.0-green.svg" alt="SDK License: Apache-2.0" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg" alt="Node >= 22.12" /></a>
  <a href="./docker-compose.yml"><img src="https://img.shields.io/badge/docker-compose%20ready-2496ED.svg" alt="Docker Compose" /></a>
</p>

---

## Live Demo & Visual Preview

- **Online Demo**: [Verqua Live Demo Console](https://verqua.wangzixin1113.workers.dev/) *(shared public environment — do not enter real API keys or sensitive data)*
- **Demo Credentials**: Tenant `demo` · Email `admin@verqua.dev` · Password `verqua123` (lands on AI Assistant `/assistant`)
  - Other seeded accounts (same password): `reviewer@verqua.dev` (`editor`), `annotator@verqua.dev` (`viewer`; `annotator` on main search, lands on `/eval/tasks`), `ops@verqua.dev` (`admin`) — useful for [dual-review & multi-role demos](./docs/guides/demo-walkthrough.md).

### Visual Preview

Captured from the seeded `demo` tenant in English UI and Light mode at 2× Retina resolution (`3840px` wide). Click any image to view the full-resolution original. For Chinese-UI screenshots, see [简体中文 README](./README.md#界面预览).

**AI Assistant (Default Post-Login Home)** — natural-language triage with multi-round read-only tool traces, an executive metric snapshot, P0 guardrail/latency analysis, and an explicit human-only production action boundary (`/assistant`):

[![AI Assistant](./docs/assets/ai-assistant.png)](./docs/assets/ai-assistant.png)

**Command Center Overview** — windowed health metrics, unified priority action center, 5-stage governance funnel, and running experiments (`/overview`):

[![Command Center Overview](./docs/assets/hero-overview.png)](./docs/assets/hero-overview.png)

**Offline Evaluation & Regression Gates** — baseline-vs-candidate NDCG@10, threshold checks, and regressed query triage (`/eval/gates/:id`):

[![Offline Evaluation & Regression Gate](./docs/assets/eval-workbench.png)](./docs/assets/eval-workbench.png)

**Rules Sandbox Before/After SERP Diff** — `iphone16pro` replay showing synonym expansion, accessory demotion, rank deltas, and matched-rule provenance (`/rules/sandbox`):

[![Rules Sandbox Before/After SERP Diff](./docs/assets/rules-sandbox.png)](./docs/assets/rules-sandbox.png)

**A/B Experiment Report & Guardrails** — 95% confidence intervals, significance testing, guardrail breach detection, and rollback recommendation (`/experiments/:id`):

[![A/B Experiment Report & Guardrails](./docs/assets/experiments-ai-answer.png)](./docs/assets/experiments-ai-answer.png)

---

## Architecture & Why Verqua

- **Engine-neutral quality layer**: Sits cleanly above **Elasticsearch**, **OpenSearch**, or any **REST JSON** search backend — no engine rewrite or vendor lock-in required.
- **Complete 5-step closed loop**: Connects offline evaluation, badcase triage, rule/pipeline/LTR/AI-answer iteration, online A/B experimentation, and live traffic serving with full traceability from query to release.
- **Zero-intrusion & human-governed**: Serves online requests through a fail-open Node 22 / Cloudflare Workers gateway while requiring human approval for production-impacting changes and releases.

```mermaid
flowchart LR
  subgraph Online["Online Data Plane (Fail-Open)"]
    Client["App / Browser / @verqua/sdk"] --> GW["@verqua/gateway\n(Node 22 / Cloudflare Workers)"]
    GW --> Engine["Upstream Search Engine\n(Elasticsearch / OpenSearch / REST / Demo)"]
    GW --> Extras["QU / Rules / Open LTR /\nAutocomplete (/v1/suggest) / AI Answer SSE"]
    Extras --> GW
  end

  subgraph Loop["Quality Control Plane (5-Step Closed Loop)"]
    Tel["Telemetry & Rollups\n(tel_*, known provenance)"] --> Eval["1. Offline Eval & Gates\n(eval)"]
    Eval --> Cases["2. Badcase Governance\n(cases)"]
    Cases --> Strategy["3. Rules, Pipelines, LTR,\nAutocomplete & AI Answers (rules)"]
    Strategy --> Exp["4. Online A/B Experiments\n& Guardrails (experiments)"]
    Exp --> Approve["Human Approval & Audit\n(dual_review / change_requests)"]
  end

  Client -. "POST /v1/telemetry/events" .-> Tel
  GW -. "Exposure / Zero-result / Latency" .-> Tel
  Approve -. "Active Ruleset & Pipeline Delivery" .-> GW
  Engine -. "Live Connector" .-> Eval
  Engine -. "Sandbox Replay" .-> Strategy
```

---

## Core Capabilities

| Domain | Capabilities |
| :--- | :--- |
| **AI Assistant (Default Home `/assistant`)** | Natural-language cross-module Q&A and diagnosis backed by shared `@verqua/mcp` tools inheriting caller RBAC and project scope; multi-round tool-call traces, conversation history, quick prompts & live pulse metrics; `write_confirm` actions pause for in-chat human approval, `restricted` L2 production approval/activation/conclusion tools are never exposed, and AI Answer tools are strictly opt-in per project. |
| **Offline Evaluation & Gates (`eval`)** | Query sets (telemetry Top-PV/zero-result/low-CTR presets, low-score exports), human + LLM pre-annotation, arbitration workbench, blind calibration with locked prompts, baseline-vs-candidate regression gates. |
| **Badcase Governance (`cases`)** | Telemetry anomaly scan, single-query AI auto-diagnosis, semantic clustering with merge suggestions, human attribution confirmation, dual-track routing (rules / model / data tickets), and 7-day post-fix SERP & metric verification. |
| **Rules, Pipelines, QU, Autocomplete & Open LTR (`rules`)** | Pluggable stage pipelines (`recall` / `rank` / `rerank` / `ad_mix` / `rule_hook`), versioned rulesets & org/project blocklists, Query Understanding, low-latency `/v1/suggest` autocomplete (built-in or external HTTP), open ranking model registration & Auto-LTR, single/batch Before/After SERP diff sandbox. |
| **Search AI Answers** | Multi-source RAG with SSE streaming, trigger policies & versioned prompts, 5-dimension quality evaluation, session resolution tracking, and anti-cannibalization guardrails. |
| **Online A/B Experiments (`experiments`)** | Orthogonal traffic layers & bucket conflict checks, custom metrics catalog (`core_search` / `ai_answer` / custom), Welch's t-test, Wald 95% CIs, SRM checks, automated guardrail alerts & auto-pause, winner rollout closure. |
| **Fail-Open Gateway, SDK, CLI & MCP** | Dual-runtime Node 22 / Cloudflare Workers proxy, **Apache-2.0** `@verqua/sdk` (`createTelemetryClient`, local bucketing), unified `@verqua/cli`, and `@verqua/mcp` stdio server for AI-agent workflows. |
| **Governance & Multi-Tenancy** | Tenant module switches (`eval` / `cases` / `rules` / `experiments`), project-scoped RBAC, dual-review releases (`dual_review` / `self_review` / `gate_auto_admit`), human-only production `change_requests`, encrypted secrets, audit logs, and bilingual `zh-CN` / `en-US` UI. |

---

## Quick Start (3 Minutes)

### Option 1: Docker Compose (Recommended for Self-Hosting)

```bash
cp .env.example .env
# Generate strong random secrets before exposing publicly: openssl rand -hex 32
# Include built-in demo-v2 engine (396 items) so eval/sandbox/experiments work out of the box
docker compose --profile demo up -d --build
```

- Web Console: `http://127.0.0.1:8080`
- API Server: `http://127.0.0.1:8790`
- Gateway Proxy: `http://127.0.0.1:8787`
- `--profile demo` starts the built-in `demo-v2` engine; omit it when connecting your own Elasticsearch / OpenSearch / REST backend via connectors. See [Self-Hosting Guide](./docs/guides/self-hosting.md) for PostgreSQL and Cloudflare Workers deployment.

### Option 2: Local Fullstack (Development & Exploration)

Requires **Node.js >= 22.12** and **pnpm 10** (`corepack enable`).

```bash
pnpm install
pnpm dev:fullstack
```

- Web Console: `http://127.0.0.1:5173` (default login: `demo` / `admin@verqua.dev` / `verqua123`)
- API Server: `http://127.0.0.1:8790` (persisted SQLite at `.local/verqua-dev.sqlite`)
- Demo Search: `http://127.0.0.1:7801` (396 items, 13 categories, 7 planted badcase scenarios)
- Reset local demo state anytime with `pnpm dev:fullstack --reset`.

---

## Documentation Map

| Guide | Contents |
| :--- | :--- |
| [Docs Index](./docs/README.md) | Complete index of user guides, assets, backlog, and historical archive. |
| [Self-Hosting & Deployment](./docs/guides/self-hosting.md) | Docker targets, Compose, PostgreSQL, full env-var table, Cloudflare Workers + D1, verification commands. |
| [Architecture Overview](./docs/guides/architecture.md) | Monorepo layers, dual-dialect DB (SQLite/D1 + PG), closed-loop data flow, RBAC & approval model. |
| [Connectors, SDK & Gateway](./docs/guides/connectors-and-sdk.md) | ES/OpenSearch/REST connectors, LLM test & fallback, `@verqua/sdk` telemetry, gateway, CLI & MCP. |
| [Demo Walkthrough](./docs/guides/demo-walkthrough.md) | 4 demo accounts, `demo-v2` dataset, dual-review & production approval walkthrough, i18n. |
| [Design System](./DESIGN.md) | High-contrast monochrome + Geist design tokens, layout rules, and global UX standards. |
| [Security Policy](./SECURITY.md) | Private vulnerability reporting instructions. |

---

## Status & License

Built primarily for real-world search quality operations and as a showcase of end-to-end system architecture. Issues and technical discussions are welcome.

- **License & Commercial Licensing**: The main repository is open-sourced under **`AGPL-3.0-only`** ([`LICENSE`](./LICENSE)), while the client SDK (`packages/sdk`) is separately licensed under **`Apache-2.0`** ([`packages/sdk/LICENSE`](./packages/sdk/LICENSE)). For closed-source commercial use or enterprise licensing, please contact the author via GitHub.
- **Trademark Notice**: The "Verqua" name and brand marks are reserved; redistributions must not misrepresent themselves as official releases.
