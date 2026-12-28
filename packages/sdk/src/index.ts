/**
 * `@verqua/sdk` — browser/edge-safe TypeScript client for Verqua.
 *
 * - Local deterministic helpers re-exported from `@verqua/runtime`:
 *   `bucketFor`, `resolveUnitId`, `queryHash`, `normalizeQuery`
 * - Local assignment resolution against `experiments/assignment/config`
 * - `VerquaClient.search()` for the `/v1/search` gateway contract
 * - Telemetry helpers: `trackExposure` / `trackZeroResult` / `trackClick` /
 *   `trackConversion` posting to the experiments event ingest endpoint
 * - Item-level viewable impression tracking via `createViewableImpressionTracker`
 */
export const PACKAGE_NAME = "@verqua/sdk";

export * from "./errors.js";
export * from "./local.js";
export * from "./client.js";
export * from "./telemetry.js";
export * from "./viewability.js";
