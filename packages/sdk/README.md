# @verqua/sdk

Browser-, edge- (Cloudflare Workers), and Node 22-safe TypeScript SDK for Verqua search serving, local deterministic experiment bucketing, and telemetry ingestion.

## Features

- **`VerquaClient`** (`createVerquaClient` / `initVerqua`): typed client for data-plane gateway endpoints with project-level Search API Key (`vq_live_...`) and optional `projectSlug` routing (`/v1/projects/:slug/...`):
  - `search()` — `POST /v1/search` (or `/v1/projects/:slug/search`)
  - `suggest()` — `POST /v1/suggest` autocomplete
  - `aiAnswer()` / `streamAiAnswer()` — JSON & SSE `AsyncGenerator` clients for Search AI Answers
  - `trackGatewayClick()` / `trackGatewayConversion()` — gateway event forwarding
  - `getAssignmentConfig()` / `resolveLocalAssignment()` — experiment bucketing
- **`createTelemetryClient`**: fail-open, batched, retrying telemetry client using write-only project ingest keys (`vtk_...`) over `POST /v1/telemetry/events`.
- **`createViewableImpressionTracker`**: `IntersectionObserver`-based viewable item impression capture (`threshold` 0.5, `dwellMs` 300 by default) with `(trace_id, item_id)` dedupe and required `trace_id` / `query_hash` / `item_id` / `rank` fields; also `trackImpression()` on the telemetry client.
- **Local deterministic helpers**: re-exported from `@verqua/runtime` (`bucketFor`, `resolveUnitId`, `queryHash`, `normalizeQuery`).
- **Experiment telemetry helpers**: `trackEvents`, `trackExposure`, `trackZeroResult`, `trackClick`, and `trackConversion`.

## Quick Start

### Search Serving (`VerquaClient`)

```ts
import { createVerquaClient } from "@verqua/sdk";

const client = createVerquaClient({
  baseUrl: "https://your-gateway.example.com",
  apiKey: process.env.VERQUA_SEARCH_API_KEY!, // vq_live_...
  projectSlug: "main",
});

const serp = await client.search({ query: "noise cancelling headphones", page_size: 10 });
const suggestions = await client.suggest({ query: "noise" });

for await (const event of client.streamAiAnswer({ query: "noise cancelling headphones" })) {
  console.log(event);
}
```

### Telemetry Ingestion (`createTelemetryClient`)

```ts
import { createTelemetryClient } from "@verqua/sdk";

const telemetry = createTelemetryClient({
  baseUrl: "https://your-verqua-instance.example.com",
  ingestKey: process.env.VERQUA_INGEST_KEY!, // vtk_...
  batchSize: 20,
});

await telemetry.track({
  event_name: "search",
  unit_id: "user_42",
  query: "noise cancelling headphones",
  result_count: 12,
});

await telemetry.flush(); // In browsers, call telemetry.flushOnHide() on pagehide/visibilitychange.
```

See the [Connectors & SDK Integration Guide](../../docs/guides/connectors-and-sdk.md) for full API details, Search API Key scopes, ingest key management, and supported event types.

## License

`@verqua/sdk` is separately licensed under the **Apache License 2.0** (see [`./LICENSE`](./LICENSE)).

The core Verqua platform repository (server, console, gateway, and domain modules) is licensed under **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)**. Licensing the client SDK under Apache-2.0 allows applications to integrate Verqua telemetry, search, and local bucketing without copyleft obligations on client code.
