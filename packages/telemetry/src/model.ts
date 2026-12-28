import type {
  EncryptionKeyInput,
  PlatformDatabase,
} from "@verqua/platform";
import type { MetricGranularity } from "@verqua/shared";
import type {
  TelMetricsSourceKind,
  TelMetricsSourceStatus,
  TelSyncRunStatus,
} from "./db/schema.shared.js";

export interface TelemetryRuntime {
  db: PlatformDatabase;
  encryptionKey?: EncryptionKeyInput;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  retentionDays?: number;
}

export function runtimeNow(runtime: { now?: () => Date }): string {
  return (runtime.now ? runtime.now() : new Date()).toISOString();
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/* ------------------------------------------------------------------ */
/* Row types                                                           */
/* ------------------------------------------------------------------ */

export interface TelIngestKeyRow {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  created_by: string | null;
  created_at: string;
  revoked_at: string | null;
}

export interface TelEventRow {
  id: string;
  tenant_id: string;
  project_id: string;
  event_id: string;
  event_name: string;
  occurred_at: string;
  received_at: string;
  unit_id: string;
  session_id: string | null;
  query: string | null;
  query_hash: string | null;
  trace_id: string | null;
  result_count: number | null;
  rank: number | null;
  item_id: string | null;
  dwell_ms: number | null;
  latency_ms: number | null;
  value: number | null;
  experiment_id: string | null;
  variant_key: string | null;
  ruleset_version: string | null;
  props_json: string | null;
  context_json: string | null;
  sample_weight: number;
  source: string;
}

export interface TelQueryMetricsRow {
  id: string;
  tenant_id: string;
  project_id: string;
  env: string;
  query_hash: string;
  query: string | null;
  bucket_start: string;
  source: string;
  pv: number;
  zero_result_count: number;
  clicks: number;
  conversions: number;
  rewrite_count: number;
  updated_at: string;
}

export interface TelItemDailyStatsRow {
  id: string;
  tenant_id: string;
  project_id: string;
  env: string;
  item_id: string;
  /** Empty string denotes the item-level aggregate across all queries. */
  query_hash: string;
  bucket_start: string;
  source: string;
  viewable_impressions: number;
  clicks: number;
  conversions: number;
  rank_sum: number;
  rank_count: number;
  impression_weight: number;
  click_weight: number;
  updated_at: string;
}

export interface TelMetricsSourceRow {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  kind: string;
  config_json: string;
  encrypted_secrets: string | null;
  status: string;
  watermark: string | null;
  last_sync_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface TelMetricsSyncRunRow {
  id: string;
  tenant_id: string;
  project_id: string;
  source_id: string;
  change_request_id: string | null;
  status: string;
  window_from: string;
  window_to: string;
  granularity: string;
  rows_upserted: number;
  watermark: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

/* ------------------------------------------------------------------ */
/* DTOs                                                                */
/* ------------------------------------------------------------------ */

export interface IngestKeyDto {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  key_prefix: string;
  created_by: string | null;
  created_at: string;
  revoked_at: string | null;
}

export interface CreatedIngestKeyResult {
  key: string;
  item: IngestKeyDto;
}

export interface TelemetrySourceDto {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  kind: TelMetricsSourceKind;
  config: Record<string, unknown>;
  has_secret: boolean;
  status: TelMetricsSourceStatus;
  watermark: string | null;
  last_sync_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface TelemetrySyncRunDto {
  id: string;
  tenant_id: string;
  project_id: string;
  source_id: string;
  change_request_id: string | null;
  status: TelSyncRunStatus;
  window_from: string;
  window_to: string;
  granularity: MetricGranularity;
  rows_upserted: number;
  watermark: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export function serializeIngestKey(row: TelIngestKeyRow): IngestKeyDto {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    name: row.name,
    key_prefix: row.key_prefix,
    created_by: row.created_by,
    created_at: row.created_at,
    revoked_at: row.revoked_at,
  };
}

export function serializeSource(row: TelMetricsSourceRow): TelemetrySourceDto {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    name: row.name,
    kind: row.kind as TelMetricsSourceKind,
    config: safeJson<Record<string, unknown>>(row.config_json, {}),
    has_secret: Boolean(row.encrypted_secrets),
    status: row.status as TelMetricsSourceStatus,
    watermark: row.watermark,
    last_sync_at: row.last_sync_at,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function serializeSyncRun(row: TelMetricsSyncRunRow): TelemetrySyncRunDto {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    source_id: row.source_id,
    change_request_id: row.change_request_id,
    status: row.status as TelSyncRunStatus,
    window_from: row.window_from,
    window_to: row.window_to,
    granularity: row.granularity as MetricGranularity,
    rows_upserted: Number(row.rows_upserted ?? 0),
    watermark: row.watermark,
    error: row.error,
    started_at: row.started_at,
    finished_at: row.finished_at,
  };
}
