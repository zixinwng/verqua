# Connectors, Telemetry SDK & Integration Guide

Connect Verqua to your search engine, LLM provider, telemetry pipeline, online gateway, CLI, and AI agents.

## 1. Search Engine Connectors

Configure connectors in the console at **Admin → Connectors** (`/admin/connectors`). The structured form dynamically renders fields per connector `type` and includes a collapsible **Advanced JSON Mode** for custom fields.

| Type | Key `config` Fields | Optional `secrets` |
| :--- | :--- | :--- |
| `demo` | `baseUrl`, `timeoutMs` | — |
| `elasticsearch` / `opensearch` | `baseUrl`, `index`, `timeoutMs` | `{ "api_key": "..." }` or `{ "username": "...", "password": "..." }` |
| `rest_json` | `request.url` (or `endpoint`), `request.method`, `response.items_path`, `response.fields`, `headers`, `timeoutMs` | `{ "token": "..." }` or `{ "api_key": "..." }` |

Example via HTTP API (requires an admin session token):

```bash
TOKEN=$(curl -s http://127.0.0.1:8790/api/platform/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@verqua.dev","password":"verqua123","tenant_slug":"demo"}' \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).token))')

curl -s http://127.0.0.1:8790/api/platform/connectors \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"name":"Local Demo Search","type":"demo","config":{"baseUrl":"http://127.0.0.1:7801"},"is_default":false}'
```

Click **Test Connection** in the console (or call `POST /api/platform/connectors/:id/test`) to verify connectivity.

## 2. LLM Providers & Heuristic Fallback

Verqua does **not** seed fake API keys by default. To enable LLM-powered clustering, auto-diagnosis, pre-annotation, and rule suggestions, add an OpenAI-compatible provider at **Admin → LLM Providers** (`/admin/llm`) and run **Test Connection** (`POST /api/platform/llm-providers/:id/test`, `owner`/`admin`, 8s timeout, sends a minimal `max_tokens: 1` probe returning `{ ok, latency_ms, model, error?, status? }`). The first usable provider is automatically marked as the tenant default (and deleting the default promotes the next usable provider); you can also toggle the default manually.

The tenant's default provider is resolved dynamically and used by autopilot/rule suggestions, case clustering/diagnosis, smart diagnosis, workbench diagnosis, experiment AI planning/conclusion interpretation, eval LLM judging and AI answers. Reasoning-enabled models are allowed: structured calls default to a 4096-token completion budget, hard-capped at 8192 tokens, with a 60s timeout. When no usable default LLM provider is configured, the overview, Autopilot cockpit, and smart case creation dialog show a non-blocking banner and gracefully fall back to deterministic heuristics.

## 3. Telemetry Ingestion with `@verqua/sdk`

`@verqua/sdk` is separately licensed under **Apache-2.0** (`packages/sdk/LICENSE`) so application services and browsers can integrate without copyleft contagion.

### Create a Project Ingest Key

Go to **Admin → Telemetry & Events** (`/admin/telemetry`) or call the API (plaintext `vtk_...` is returned once):

```bash
curl -s http://127.0.0.1:8790/api/telemetry/ingest-keys \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"project_id":"proj_demo_main","name":"web-sdk"}'
# → { "key": "vtk_...", "item": { ... } }
```

### Track Events (Browser or Node 22)

```ts
import { createTelemetryClient } from "@verqua/sdk";

const telemetry = createTelemetryClient({
  baseUrl: "http://127.0.0.1:8790",
  ingestKey: process.env.VERQUA_INGEST_KEY!, // vtk_...
  batchSize: 20,
});

await telemetry.track({
  event_name: "search",
  unit_id: "user_42",
  query: "noise cancelling headphones",
  result_count: 12,
  latency_ms: 42,
});
await telemetry.track({
  event_name: "zero_result",
  unit_id: "user_42",
  query: "cooling sleeve men",
  result_count: 0,
});
await telemetry.flush(); // In browsers, wire telemetry.flushOnHide()
```

- Sends batches to `POST ${baseUrl}/v1/telemetry/events` with header `x-verqua-ingest-key`.
- Supported event names: `search`, `impression`, `click`, `conversion`, `zero_result`, `feedback`, `error`, `custom` (`custom` requires `props.custom_event_name`).
- Raw `query` text is accepted and hashed server-side into `query_hash`.
- `event_id` is idempotent: retries increment `duplicates` without double-counting.
- Fail-open bounded queue with automatic retries and optional `sampleRate`.

### Item-Level Viewable Impressions (Item Viewable CTR)

Reuse the `impression` event for truly viewable item cards. The SDK ships an `IntersectionObserver`-based tracker that reports at most one impression per `(trace_id, item_id)` pair after the card has been visible for at least 300ms and ≥50% in view:

```ts
import {
  createTelemetryClient,
  createViewableImpressionTracker,
} from "@verqua/sdk";

const telemetry = createTelemetryClient({ baseUrl, ingestKey });
const tracker = createViewableImpressionTracker({
  telemetry,
  threshold: 0.5, // visible area ratio
  dwellMs: 300, // continuous visibility before reporting
  unitId: "user_42",
});

for (const [rank, item] of serp.items.entries()) {
  const el = document.querySelector(`[data-sku="${item.item_id}"]`)!;
  tracker.observe({
    element: el,
    traceId: serp.trace_id,
    query: "noise cancelling headphones",
    itemId: item.item_id,
    rank: rank + 1,
  });
}
// On route/unmount: tracker.disconnect(); telemetry.flushOnHide();
```

Every impression carries `trace_id`, `query_hash` (derived from `query` if omitted), `item_id`, `rank`, and `unit_id`. The telemetry ingest aggregates `tel_item_daily_stats` with Bayesian-smoothed, rank-IPW item CTR; query it via `GET /v1/telemetry/metrics/items?project_id=...&days=7` (supports `item_id`, `query_hash`, `include_query_items`, `prior_ctr`, `prior_strength`).

### Query Metrics with Provenance

```bash
curl -s "http://127.0.0.1:8790/v1/telemetry/metrics/queries?project_id=proj_demo_main&query=headphones&from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z&granularity=day" \
  -H "authorization: Bearer $TOKEN"
```

Responses always include `source`, `known`, and `updated_at`. Missing windows return `known: false` and are never zero-filled. Activating, modifying, disabling, or syncing external `http_pull` sources requires submitting a request in **Admin → Approvals** (`/admin/approvals`).

## 4. Online Search Gateway (`@verqua/gateway`) & Search API Keys

The fail-open gateway runs identically on Node 22 and Cloudflare Workers. See [`apps/gateway/README.md`](../../apps/gateway/README.md) and YAML templates in [`examples/`](../../examples/) (`ruleset-only.yaml`, `trafficlab-only.yaml`, `full-stack.yaml`).

| Method | Path | Description |
| :--- | :--- | :--- |
| `POST` | `/v1/search` | Primary search proxy executing rules, A/B bucketing, stage pipeline, and optional `meta.stage_traces`. Echoes `x-searchlab-trace-id`. |
| `POST` | `/v1/suggest` | Low-latency autocomplete endpoint (built-in dictionary/pinyin/popularity or external HTTP takeover). |
| `POST` | `/v1/ai-answer` | Search AI Answer endpoint (JSON response). |
| `POST` | `/v1/ai-answer/stream` | Search AI Answer endpoint (SSE streaming response). |
| `POST` | `/v1/events/click` | Async click forwarding with server-side token injection. |
| `POST` | `/v1/events/conversion` | Async conversion forwarding. |
| `POST` | `/v1/projects/:projectSlug/*` | Project-scoped aliases for `search`, `suggest`, `ai-answer`, `ai-answer/stream`, `events/click`, and `events/conversion`. |
| `POST` | `/internal/cache/invalidate` | Idempotent blocklist/cache invalidation (`Authorization: Bearer <internalToken>`). |
| `GET` | `/healthz` / `/readyz` | Liveness and readiness (reports active config, ruleset, and blocklist versions). |

Upstream timeouts map to `504`, upstream errors to `502`; control-plane outages degrade **fail-open** (`200` with diagnostic warnings).

### Search API Keys (`vq_live_...`) & Serving Integration

Open **Admin → Gateways** (`/admin/gateways`) for the interactive integration panel: endpoint docs, copyable cURL / TypeScript / Python snippets, live test-search (`POST /api/platform/gateways/test-search`), and project Search API Key management (`GET/POST/DELETE /api/platform/projects/:projectId/search-keys`).

- Keys use the `vq_live_` prefix, are stored SHA-256 hashed, and support scopes `search`, `suggest`, `ai_answer`, and `events`.
- The gateway syncs active hashes from `GET /v1/platform/delivery/search-keys/active` (with ETag caching and static fallback) and enforces them according to `server.authMode` (`none` | `optional` | `required`).

```ts
import { createVerquaClient } from "@verqua/sdk";

const client = createVerquaClient({
  baseUrl: "http://127.0.0.1:8787",
  apiKey: process.env.VERQUA_SEARCH_API_KEY!, // vq_live_...
  projectSlug: "main",
});

const serp = await client.search({ query: "noise cancelling headphones", page_size: 10 });
const suggestions = await client.suggest({ query: "noise" });
const answer = await client.aiAnswer({ query: "noise cancelling headphones" });

for await (const event of client.streamAiAnswer({ query: "noise cancelling headphones" })) {
  console.log(event);
}
```

## 5. CLI & MCP Agent Interface

- **`@verqua/cli`**: Global `--project <id>` (or `VERQUA_PROJECT_ID`) for managing projects, cases, auto-diagnosis (`verqua case diagnose <query>`), telemetry metrics (`verqua metrics queries ...`), rules, evaluation gates, and experiments.
- **`@verqua/mcp`**: stdio JSON-RPC Model Context Protocol server exposing search quality read/write workflows (`list_projects`, `list_clusters`, `auto_diagnose_query`, `get_query_metrics`, `preview_sandbox`, `start_autopilot_run`, `list_experiment_metrics`, `list_change_requests`, etc.). See [`packages/mcp/SKILL.md`](../../packages/mcp/SKILL.md) for client setup and safety boundaries — agents may propose changes, never approve production `change_requests`.
