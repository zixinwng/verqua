# @verqua/sdk

Browser-, edge- (Cloudflare Workers), and Node 22-safe TypeScript SDK for Verqua public APIs, local deterministic experiment bucketing, search gateway requests, and telemetry ingestion.

## Features

- **`VerquaClient`**: typed client for the `/v1/search` gateway contract and experiment assignment config endpoints.
- **`createTelemetryClient`**: fail-open, batched, retrying telemetry client using write-only project ingest keys (`vtk_...`) over `POST /v1/telemetry/events`.
- **Local deterministic helpers**: re-exported from `@verqua/runtime` (`bucketFor`, `resolveUnitId`, `queryHash`, `normalizeQuery`).
- **Experiment telemetry helpers**: `trackExposure`, `trackZeroResult`, `trackClick`, and `trackConversion`.

## Quick Start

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

See the [Connectors & SDK Integration Guide](../../docs/guides/connectors-and-sdk.md) for full API details, ingest key management, and supported event types.

## License

`@verqua/sdk` is separately licensed under the **Apache License 2.0** (see [`./LICENSE`](./LICENSE)).

The core Verqua platform repository (server, console, gateway, and domain modules) is licensed under **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)**. Licensing the client SDK under Apache-2.0 allows applications to integrate Verqua telemetry, search, and local bucketing without copyleft obligations on client code.
