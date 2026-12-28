import {
  queryHash as hashQuery,
  type MetricsReader,
  type QueryMetricsBucket,
  type QueryMetricsInput,
  type QueryMetricsItem,
  type QueryMetricsResult,
} from "@verqua/shared";
import { TEL_DEFAULT_ENV } from "./db/schema.shared.js";
import { TelemetryError } from "./errors.js";
import { queryItemMetrics } from "./item-metrics.js";
import type { TelQueryMetricsRow, TelemetryRuntime } from "./model.js";
import { getProjectMetricsSummary } from "./overview.js";

const QUERY_HASH_RE = /^[a-f0-9]{64}$/u;

export function normalizeMetricsWindow(from: string, to: string): {
  fromIso: string;
  toIso: string;
} {
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    throw new TelemetryError(
      422,
      "invalid_params",
      "from and to must be ISO-8601 timestamps",
    );
  }
  if (fromMs >= toMs) {
    throw new TelemetryError(422, "invalid_params", "from must be before to");
  }
  return { fromIso: new Date(fromMs).toISOString(), toIso: new Date(toMs).toISOString() };
}

function buildBucket(row: TelQueryMetricsRow): QueryMetricsBucket {
  const pv = Number(row.pv ?? 0);
  const zeroResultCount = Number(row.zero_result_count ?? 0);
  const clicks = Number(row.clicks ?? 0);
  const conversions = Number(row.conversions ?? 0);
  const rewriteCount = Number(row.rewrite_count ?? 0);
  return {
    bucket_start: row.bucket_start,
    pv,
    zero_result_count: zeroResultCount,
    clicks,
    conversions,
    ctr: pv > 0 ? clicks / pv : 0,
    cvr: pv > 0 ? conversions / pv : 0,
    zero_result_rate: pv > 0 ? zeroResultCount / pv : 0,
    rewrite_count: rewriteCount,
    rewrite_rate: pv > 0 ? rewriteCount / pv : 0,
    source: row.source,
    updated_at: row.updated_at,
  };
}

export async function queryQueryMetrics(
  runtime: TelemetryRuntime,
  input: QueryMetricsInput,
): Promise<QueryMetricsResult> {
  const { fromIso, toIso } = normalizeMetricsWindow(input.from, input.to);
  if (input.granularity !== "hour" && input.granularity !== "day") {
    throw new TelemetryError(422, "invalid_params", "granularity must be hour or day");
  }
  const table =
    input.granularity === "hour"
      ? "tel_query_metrics_hourly"
      : "tel_query_metrics_daily";
  const requested: string[] = [];
  for (const hash of input.queryHashes ?? []) {
    if (typeof hash !== "string" || !QUERY_HASH_RE.test(hash)) {
      throw new TelemetryError(422, "invalid_params", "query_hash must be sha256 hex");
    }
    if (!requested.includes(hash)) requested.push(hash);
  }
  if (typeof input.query === "string" && input.query.trim()) {
    const derived = hashQuery(input.query.trim());
    if (!requested.includes(derived)) requested.push(derived);
  }
  const env = input.env?.trim() || TEL_DEFAULT_ENV;
  const clauses = [
    "tenant_id = ?",
    "project_id = ?",
    "env = ?",
    "bucket_start >= ?",
    "bucket_start < ?",
  ];
  const params: unknown[] = [input.tenantId, input.projectId, env, fromIso, toIso];
  if (input.source) {
    clauses.push("source = ?");
    params.push(input.source);
  }
  if (requested.length > 0) {
    clauses.push(`query_hash IN (${requested.map(() => "?").join(", ")})`);
    params.push(...requested);
  }
  const rows = await runtime.db.all<TelQueryMetricsRow>(
    `SELECT * FROM ${table}
     WHERE ${clauses.join(" AND ")}
     ORDER BY query_hash ASC, bucket_start ASC, source ASC`,
    params,
  );
  const byHash = new Map<string, TelQueryMetricsRow[]>();
  for (const row of rows) {
    const list = byHash.get(row.query_hash) ?? [];
    list.push(row);
    byHash.set(row.query_hash, list);
  }

  const itemFor = (hash: string, queryOverride?: string | null): QueryMetricsItem => {
    const list = byHash.get(hash) ?? [];
    if (list.length === 0) {
      return {
        query_hash: hash,
        query: queryOverride ?? null,
        granularity: input.granularity,
        known: false,
        buckets: [],
        provenance: { sources: [], updated_at: null },
      };
    }
    const buckets = list.map(buildBucket);
    const sources = [...new Set(list.map((row) => row.source))].sort();
    const updatedAt = list.reduce<string | null>(
      (latest, row) => (latest === null || row.updated_at > latest ? row.updated_at : latest),
      null,
    );
    const query =
      queryOverride ?? list.find((row) => typeof row.query === "string" && row.query)?.query ?? null;
    return {
      query_hash: hash,
      query,
      granularity: input.granularity,
      known: true,
      buckets,
      provenance: { sources, updated_at: updatedAt },
    };
  };

  if (requested.length > 0) {
    return {
      items: requested.map((hash) =>
        itemFor(hash, input.query?.trim() || null),
      ),
    };
  }
  const hashes = [...byHash.keys()].sort();
  return {
    items: hashes.map((hash) => itemFor(hash)),
  };
}

export function createEmbeddedMetricsReader(runtime: TelemetryRuntime): MetricsReader {
  return {
    getQueryMetrics: (input) => queryQueryMetrics(runtime, input),
    getProjectMetricsSummary: (input) => getProjectMetricsSummary(runtime, input),
    getItemMetrics: (input) => queryItemMetrics(runtime, input),
  };
}
