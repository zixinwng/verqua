/**
 * Telemetry and query-metrics contracts shared across SDK, data plane and
 * consuming modules.
 */

export const TELEMETRY_EVENT_NAMES = [
  "search",
  "impression",
  "click",
  "conversion",
  "zero_result",
  "feedback",
  "ai_answer_impression",
  "ai_answer_expand",
  "ai_answer_copy",
  "ai_answer_citation_click",
  "ai_answer_feedback",
  "ai_answer_followup",
  "error",
  "custom",
] as const;
export type TelemetryEventName = (typeof TELEMETRY_EVENT_NAMES)[number];

/** Optional diagnostic properties shared across experiment metrics consumers. */
export interface TelemetryEventDiagnosticProps {
  query_bucket?: "head" | "torso" | "tail";
  first_click_rank?: number;
  rewritten?: boolean;
  qu_filtered?: boolean;
  policy_blocked?: boolean;
  category?: string;
  /** Required on `custom` events: the business-defined event name (<=64 chars). */
  custom_event_name?: string;
}

export const TELEMETRY_LIMITS = {
  maxBatchEvents: 100,
  maxBatchBytes: 256 * 1024,
  maxIdChars: 128,
  maxQueryChars: 512,
  maxStringChars: 1024,
  maxItemIdChars: 256,
  maxTraceIdChars: 128,
  maxPropsBytes: 4096,
  maxContextBytes: 4096,
  maxResultCount: 1_000_000,
  maxDwellMs: 24 * 60 * 60 * 1000,
  maxLatencyMs: 10 * 60 * 1000,
  defaultRetentionDays: 30,
} as const;

export interface TelemetryEventV1 {
  event_id: string;
  event_name: TelemetryEventName;
  occurred_at: string;
  unit_id: string;
  session_id?: string;
  /** Raw query text allowed by product decision; servers derive query_hash. */
  query?: string;
  query_hash?: string;
  trace_id?: string;
  result_count?: number;
  rank?: number;
  item_id?: string;
  dwell_ms?: number;
  /** Optional end-to-end search latency in milliseconds. */
  latency_ms?: number;
  value?: number;
  experiment_id?: string;
  variant_key?: string;
  ruleset_version?: string;
  props?: Record<string, unknown>;
  context?: Record<string, unknown>;
  sample_weight?: number;
}

export interface TelemetryEventBatchV1 {
  events: TelemetryEventV1[];
}

export interface TelemetryIngestResult {
  accepted: number;
  invalid: number;
  duplicates: number;
  invalid_samples: unknown[];
}

export interface TelemetryEventShapeIssue {
  field: string;
  message: string;
}

export function isTelemetryEventName(value: unknown): value is TelemetryEventName {
  return (
    typeof value === "string" &&
    (TELEMETRY_EVENT_NAMES as readonly string[]).includes(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function serializedBytes(value: unknown): number {
  const json = JSON.stringify(value);
  return typeof json === "string" ? new TextEncoder().encode(json).length : 0;
}

function optionalString(
  record: Record<string, unknown>,
  field: string,
  maxChars: number,
  required: boolean,
  issues: TelemetryEventShapeIssue[],
): void {
  const value = record[field];
  if (value === undefined || value === null) {
    if (required) issues.push({ field, message: "required" });
    return;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    issues.push({ field, message: "must be a non-empty string" });
    return;
  }
  if (value.length > maxChars) {
    issues.push({ field, message: `exceeds ${maxChars} characters` });
  }
}

function optionalNumber(
  record: Record<string, unknown>,
  field: string,
  options: { integer?: boolean; min?: number; max?: number },
  issues: TelemetryEventShapeIssue[],
): void {
  const value = record[field];
  if (value === undefined || value === null) return;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    issues.push({ field, message: "must be a finite number" });
    return;
  }
  if (options.integer && !Number.isInteger(value)) {
    issues.push({ field, message: "must be an integer" });
  }
  if (options.min !== undefined && value < options.min) {
    issues.push({ field, message: `must be >= ${options.min}` });
  }
  if (options.max !== undefined && value > options.max) {
    issues.push({ field, message: `must be <= ${options.max}` });
  }
}

function optionalObject(
  record: Record<string, unknown>,
  field: string,
  maxBytes: number,
  issues: TelemetryEventShapeIssue[],
): void {
  const value = record[field];
  if (value === undefined || value === null) return;
  if (!isRecord(value)) {
    issues.push({ field, message: "must be an object" });
    return;
  }
  if (serializedBytes(value) > maxBytes) {
    issues.push({ field, message: `exceeds ${maxBytes} bytes` });
  }
}

/**
 * Validates the transport-level shape of a TelemetryEventV1 payload. Returns
 * an empty array when valid. Deeper semantics (server-derived query_hash,
 * dedupe) belong to the data plane.
 */
export function validateTelemetryEventShape(
  value: unknown,
): TelemetryEventShapeIssue[] {
  const issues: TelemetryEventShapeIssue[] = [];
  if (!isRecord(value)) {
    return [{ field: "event", message: "must be an object" }];
  }
  optionalString(value, "event_id", TELEMETRY_LIMITS.maxIdChars, true, issues);
  if (!isTelemetryEventName(value.event_name)) {
    issues.push({ field: "event_name", message: "unknown telemetry event name" });
  }
  const occurredAt = value.occurred_at;
  if (
    typeof occurredAt !== "string" ||
    !occurredAt.trim() ||
    !Number.isFinite(Date.parse(occurredAt))
  ) {
    issues.push({ field: "occurred_at", message: "must be an ISO-8601 timestamp" });
  }
  optionalString(value, "unit_id", TELEMETRY_LIMITS.maxIdChars, true, issues);
  optionalString(value, "session_id", TELEMETRY_LIMITS.maxIdChars, false, issues);
  optionalString(value, "query", TELEMETRY_LIMITS.maxQueryChars, false, issues);
  if (value.query_hash !== undefined && value.query_hash !== null) {
    if (
      typeof value.query_hash !== "string" ||
      !/^[a-f0-9]{64}$/u.test(value.query_hash)
    ) {
      issues.push({
        field: "query_hash",
        message: "must be a 64-character lowercase hex digest",
      });
    }
  }
  optionalString(value, "trace_id", TELEMETRY_LIMITS.maxTraceIdChars, false, issues);
  optionalString(value, "item_id", TELEMETRY_LIMITS.maxItemIdChars, false, issues);
  optionalString(
    value,
    "experiment_id",
    TELEMETRY_LIMITS.maxIdChars,
    false,
    issues,
  );
  optionalString(value, "variant_key", TELEMETRY_LIMITS.maxStringChars, false, issues);
  optionalString(
    value,
    "ruleset_version",
    TELEMETRY_LIMITS.maxStringChars,
    false,
    issues,
  );
  optionalNumber(
    value,
    "result_count",
    { integer: true, min: 0, max: TELEMETRY_LIMITS.maxResultCount },
    issues,
  );
  optionalNumber(value, "rank", { integer: true, min: 1 }, issues);
  optionalNumber(
    value,
    "dwell_ms",
    { min: 0, max: TELEMETRY_LIMITS.maxDwellMs },
    issues,
  );
  optionalNumber(
    value,
    "latency_ms",
    { min: 0, max: TELEMETRY_LIMITS.maxLatencyMs },
    issues,
  );
  optionalNumber(value, "value", { min: 0 }, issues);
  optionalNumber(value, "sample_weight", { min: 0 }, issues);
  optionalObject(value, "props", TELEMETRY_LIMITS.maxPropsBytes, issues);
  optionalObject(value, "context", TELEMETRY_LIMITS.maxContextBytes, issues);
  if (value.event_name === "custom") {
    const props = isRecord(value.props) ? value.props : null;
    const customName = props?.custom_event_name;
    if (
      typeof customName !== "string" ||
      customName.trim().length === 0 ||
      customName.length > 64
    ) {
      issues.push({
        field: "props.custom_event_name",
        message: "custom events require a non-empty custom_event_name (<=64 chars)",
      });
    }
  }
  return issues;
}

/* ------------------------------------------------------------------ */
/* Platform/query metrics contracts                                    */
/* ------------------------------------------------------------------ */

export type MetricGranularity = "hour" | "day";

export interface QueryMetricsBucket {
  bucket_start: string;
  pv: number;
  zero_result_count: number;
  clicks: number;
  conversions: number;
  ctr: number;
  cvr: number;
  zero_result_rate: number;
  rewrite_count?: number;
  rewrite_rate?: number;
  source: string;
  updated_at: string;
}

export interface QueryMetricsProvenance {
  sources: string[];
  updated_at: string | null;
}

export interface QueryMetricsItem {
  query_hash: string;
  query: string | null;
  granularity: MetricGranularity;
  known: boolean;
  buckets: QueryMetricsBucket[];
  provenance: QueryMetricsProvenance;
}

export interface QueryMetricsResult {
  items: QueryMetricsItem[];
}

export interface QueryMetricsInput {
  tenantId: string;
  projectId: string;
  queryHashes?: string[];
  query?: string;
  from: string;
  to: string;
  granularity: MetricGranularity;
  env?: string;
  source?: string;
}

export interface ProjectMetricsWindowInput {
  tenantId: string;
  projectId?: string;
  days?: number;
  now?: Date;
  env?: string;
}

/* ------------------------------------------------------------------ */
/* Item-level viewable CTR contracts                                   */
/* ------------------------------------------------------------------ */

export interface ItemMetricsInput {
  tenantId: string;
  projectId: string;
  from: string;
  to: string;
  /** Restrict to specific item ids (bounded by the caller). */
  itemIds?: string[];
  /**
   * Restrict query-item rows to these query hashes. When supplied, item-level
   * aggregate rows are excluded unless `includeItemAggregate` is true.
   */
  queryHashes?: string[];
  env?: string;
  source?: string;
  /** Override the Bayesian prior mean; defaults to the window's weighted CTR. */
  priorCtr?: number;
  /** Override the Bayesian prior strength (pseudo-exposures). Defaults to 50. */
  priorStrength?: number;
  /** Include query-item rows. Defaults to true. */
  includeQueryItems?: boolean;
  /** Include item-level aggregate rows (query_hash = null). */
  includeItemAggregate?: boolean;
  limit?: number;
}

export interface ItemMetricsItem {
  item_id: string;
  /** `null` denotes the item-level aggregate across all queries. */
  query_hash: string | null;
  known: boolean;
  viewable_impressions: number | null;
  clicks: number | null;
  conversions: number | null;
  avg_rank: number | null;
  /** `clicks / viewable_impressions` before rank debiasing or smoothing. */
  raw_ctr: number | null;
  /** Inverse-propensity-weighted CTR before Bayesian smoothing. */
  ipw_ctr: number | null;
  /** Bayesian-smoothed, rank-debiased CTR used for features and diagnostics. */
  ctr: number | null;
  sources: string[];
  updated_at: string | null;
}

export interface ItemMetricsResult {
  from: string;
  to: string;
  granularity: "day";
  prior_ctr: number;
  prior_strength: number;
  /** Provenance-aware: an item with no rows is returned with `known: false`. */
  items: ItemMetricsItem[];
}

export interface ProjectMetricsWindowRange {
  from: string;
  to: string;
  days: number;
  granularity: "day";
}

export interface ProjectMetricsSnapshot {
  known: boolean;
  pv: number | null;
  clicks: number | null;
  conversions: number | null;
  zero_results: number | null;
  ctr: number | null;
  cvr: number | null;
  zero_result_rate: number | null;
  p95_latency_ms: number | null;
  latency_known: boolean;
  latency_samples: number;
  sources: string[];
  updated_at: string | null;
}

export interface ProjectMetricDelta {
  absolute: number | null;
  percent: number | null;
}

export interface ProjectMetricsDeltas {
  pv: ProjectMetricDelta;
  ctr: ProjectMetricDelta;
  cvr: ProjectMetricDelta;
  zero_result_rate: ProjectMetricDelta;
  p95_latency_ms: ProjectMetricDelta;
}

export interface ProjectMetricsSummaryResult {
  window: ProjectMetricsWindowRange;
  previous_window: ProjectMetricsWindowRange;
  known: boolean;
  metrics_known: boolean;
  latency_known: boolean;
  current: ProjectMetricsSnapshot;
  previous: ProjectMetricsSnapshot | null;
  deltas: ProjectMetricsDeltas;
  sources: string[];
  updated_at: string | null;
  reason?: "no_data" | "metrics_unavailable";
}

/**
 * Provenance-aware metrics read interface. Implementations MUST return
 * `known: false` with no buckets when no metric rows exist, and MUST NOT
 * fabricate zero-valued metrics for unknown queries.
 */
export interface MetricsReader {
  getQueryMetrics(input: QueryMetricsInput): Promise<QueryMetricsResult>;
  getProjectMetricsSummary?(
    input: ProjectMetricsWindowInput,
  ): Promise<ProjectMetricsSummaryResult>;
  /** Optional item-level viewable metric reader (Item Viewable CTR). */
  getItemMetrics?(input: ItemMetricsInput): Promise<ItemMetricsResult>;
}
