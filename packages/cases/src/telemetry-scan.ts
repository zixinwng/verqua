import type { MetricsReader, QueryMetricsItem } from "@verqua/shared";
import { queryHash, sha256Hex } from "@verqua/shared";
import type { CaseSeverity, CaseSignalType } from "./db/schema.shared.js";
import { CasesError } from "./errors.js";
import { ingestBadcases } from "./ingest.js";
import {
  isRecord,
  resolveCasesProjectId,
  runtimeNow,
  safeJson,
  type CasesActor,
  type CasesRuntime,
} from "./model.js";

export interface TelemetryScanThresholds {
  zero_result_rate: number;
  low_ctr_ratio: number;
  high_rewrite_rate: number;
}

export interface TelemetryAnomalyFlag {
  code: "zero_result_rate" | "low_ctr_ratio" | "high_rewrite_rate";
  value: number;
  threshold: number;
}

export interface TelemetryScanCandidate {
  query: string;
  query_hash: string;
  signal_type: CaseSignalType;
  severity: CaseSeverity;
  affected_pv: number;
  pv: number;
  clicks: number;
  conversions: number;
  zero_result_count: number;
  ctr: number;
  zero_result_rate: number;
  rewrite_count: number | null;
  rewrite_rate: number | null;
  sources: string[];
  updated_at: string | null;
  anomaly_flags: TelemetryAnomalyFlag[];
  reasons: string[];
  title: string;
  description: string;
  duplicate?: boolean;
}

export interface TelemetryScanInput {
  tenantId: string;
  projectKey?: string;
  days?: number;
  env?: string;
  thresholds?: Partial<TelemetryScanThresholds>;
  min_pv?: number;
  limit?: number;
  dryRun?: boolean;
  idempotencyKey?: string;
  actor?: CasesActor;
  metricsReader?: MetricsReader;
}

export interface TelemetryScanResult {
  project_id: string;
  generated_at: string;
  window: { from: string; to: string; days: number; granularity: "day"; env?: string };
  thresholds: TelemetryScanThresholds;
  baseline_ctr: number;
  scan_key: string;
  scan: {
    scanned: number;
    known: number;
    unknown: number;
    skipped_no_query: number;
    eligible: number;
    skipped_duplicates: number;
    reason?: string;
  };
  candidates: TelemetryScanCandidate[];
  ingested: number;
  deduplicated: number;
  reopened?: number;
  skipped_duplicates: number;
  skipped_unknown: number;
  cluster_ids: string[];
  batch_id: string;
  dry_run: boolean;
}

const DEFAULT_THRESHOLDS: TelemetryScanThresholds = {
  zero_result_rate: 0.3,
  low_ctr_ratio: 0.5,
  high_rewrite_rate: 0.2,
};
const DEFAULT_MIN_PV = 100;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

function optionalNumber(
  value: unknown,
  field: string,
  options: { min: number; max: number; integer?: boolean },
): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new CasesError(422, "invalid_params", `${field} must be a finite number`);
  }
  if (options.integer && !Number.isInteger(value)) {
    throw new CasesError(422, "invalid_params", `${field} must be an integer`);
  }
  if (value < options.min || value > options.max) {
    throw new CasesError(
      422,
      "invalid_params",
      `${field} must be between ${options.min} and ${options.max}`,
    );
  }
  return value;
}

export function parseTelemetryScanInput(raw: unknown): {
  projectKey?: string;
  days: number;
  env?: string;
  thresholds: TelemetryScanThresholds;
  minPv: number;
  limit: number;
  dryRun: boolean;
  idempotencyKey?: string;
} {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  const days = optionalNumber(raw.days, "days", { min: 1, max: 90, integer: true }) ?? 7;
  const minPv = optionalNumber(raw.min_pv, "min_pv", {
    min: 0,
    max: 1_000_000_000,
    integer: true,
  }) ?? DEFAULT_MIN_PV;
  const limit =
    optionalNumber(raw.limit, "limit", { min: 1, max: MAX_LIMIT, integer: true }) ?? DEFAULT_LIMIT;
  if (raw.dry_run !== undefined && typeof raw.dry_run !== "boolean") {
    throw new CasesError(422, "invalid_params", "dry_run must be a boolean");
  }
  const env =
    typeof raw.env === "string" && raw.env.trim()
      ? raw.env.trim().slice(0, 64)
      : undefined;
  if (raw.env !== undefined && raw.env !== null && typeof raw.env !== "string") {
    throw new CasesError(422, "invalid_params", "env must be a string");
  }
  const projectKey =
    typeof raw.project_id === "string" && raw.project_id.trim()
      ? raw.project_id.trim()
      : undefined;
  if (raw.project_id !== undefined && raw.project_id !== null && typeof raw.project_id !== "string") {
    throw new CasesError(422, "invalid_params", "project_id must be a string");
  }
  const idempotencyKey =
    typeof raw.idempotency_key === "string" && raw.idempotency_key.trim()
      ? raw.idempotency_key.trim().slice(0, 200)
      : undefined;
  const thresholds: TelemetryScanThresholds = { ...DEFAULT_THRESHOLDS };
  if (raw.thresholds !== undefined && raw.thresholds !== null) {
    if (!isRecord(raw.thresholds)) {
      throw new CasesError(422, "invalid_params", "thresholds must be an object");
    }
    const zr = optionalNumber(raw.thresholds.zero_result_rate, "thresholds.zero_result_rate", {
      min: 0,
      max: 1,
    });
    if (zr !== undefined) thresholds.zero_result_rate = zr;
    const lc = optionalNumber(raw.thresholds.low_ctr_ratio, "thresholds.low_ctr_ratio", {
      min: 0,
      max: 1,
    });
    if (lc !== undefined) thresholds.low_ctr_ratio = lc;
    const rw = optionalNumber(raw.thresholds.high_rewrite_rate, "thresholds.high_rewrite_rate", {
      min: 0,
      max: 1,
    });
    if (rw !== undefined) thresholds.high_rewrite_rate = rw;
  }
  return {
    ...(projectKey ? { projectKey } : {}),
    days,
    ...(env ? { env } : {}),
    thresholds,
    minPv,
    limit,
    dryRun: raw.dry_run === true,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
}

function utcDayWindow(days: number, now: Date): { from: string; to: string } {
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const dayMs = 24 * 60 * 60 * 1000;
  return {
    from: new Date(todayMs - (days - 1) * dayMs).toISOString(),
    to: new Date(todayMs + dayMs).toISOString(),
  };
}

interface SourceAggregate {
  pv: number;
  clicks: number;
  conversions: number;
  zeroResults: number;
  rewriteCount: number;
  rewriteKnown: boolean;
  sources: string[];
  updatedAt: string | null;
}

function aggregateItemBySource(item: QueryMetricsItem): SourceAggregate | null {
  if (!item.known || item.buckets.length === 0) return null;
  const bySource = new Map<string, QueryMetricsItem["buckets"]>();
  for (const bucket of item.buckets) {
    const list = bySource.get(bucket.source) ?? [];
    list.push(bucket);
    bySource.set(bucket.source, list);
  }
  let bestSource = "";
  let bestPv = -1;
  for (const [source, buckets] of bySource) {
    const pv = buckets.reduce((sum, bucket) => sum + bucket.pv, 0);
    if (pv > bestPv || (pv === bestPv && source < bestSource)) {
      bestPv = pv;
      bestSource = source;
    }
  }
  const buckets = bySource.get(bestSource) ?? [];
  let rewriteKnown = false;
  let rewriteCount = 0;
  let updatedAt: string | null = null;
  for (const bucket of buckets) {
    if (typeof bucket.rewrite_count === "number" && Number.isFinite(bucket.rewrite_count)) {
      rewriteKnown = true;
      rewriteCount += bucket.rewrite_count;
    } else if (typeof bucket.rewrite_rate === "number" && Number.isFinite(bucket.rewrite_rate)) {
      rewriteKnown = true;
      rewriteCount += bucket.rewrite_rate * bucket.pv;
    }
    if (bucket.updated_at && (!updatedAt || bucket.updated_at > updatedAt)) {
      updatedAt = bucket.updated_at;
    }
  }
  return {
    pv: buckets.reduce((sum, bucket) => sum + bucket.pv, 0),
    clicks: buckets.reduce((sum, bucket) => sum + bucket.clicks, 0),
    conversions: buckets.reduce((sum, bucket) => sum + bucket.conversions, 0),
    zeroResults: buckets.reduce((sum, bucket) => sum + bucket.zero_result_count, 0),
    rewriteCount,
    rewriteKnown,
    sources: [bestSource],
    updatedAt,
  };
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export async function scanTelemetryBadcases(
  runtime: CasesRuntime,
  input: TelemetryScanInput,
): Promise<TelemetryScanResult> {
  const parsed = parseTelemetryScanInput({
    ...(input.projectKey ? { project_id: input.projectKey } : {}),
    ...(input.days !== undefined ? { days: input.days } : {}),
    ...(input.env !== undefined ? { env: input.env } : {}),
    ...(input.thresholds !== undefined ? { thresholds: input.thresholds } : {}),
    ...(input.min_pv !== undefined ? { min_pv: input.min_pv } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
    ...(input.idempotencyKey !== undefined ? { idempotency_key: input.idempotencyKey } : {}),
  });
  const projectId = await resolveCasesProjectId(runtime.db, input.tenantId, parsed.projectKey);
  const now = runtime.now ? runtime.now() : new Date();
  const windowBase = utcDayWindow(parsed.days, now);
  const window = {
    ...windowBase,
    days: parsed.days,
    granularity: "day" as const,
    ...(parsed.env ? { env: parsed.env } : {}),
  };
  const scanKey = sha256Hex(
    JSON.stringify({
      project_id: projectId,
      from: windowBase.from,
      to: windowBase.to,
      thresholds: parsed.thresholds,
      min_pv: parsed.minPv,
      env: parsed.env ?? null,
      idempotency_key: parsed.idempotencyKey ?? null,
    }),
  );
  const batchId = `telemetry_scan_${scanKey.slice(0, 24)}`;
  const baseResult: TelemetryScanResult = {
    project_id: projectId,
    generated_at: runtimeNow(runtime),
    window,
    thresholds: parsed.thresholds,
    baseline_ctr: 0,
    scan_key: scanKey,
    scan: {
      scanned: 0,
      known: 0,
      unknown: 0,
      skipped_no_query: 0,
      eligible: 0,
      skipped_duplicates: 0,
    },
    candidates: [],
    ingested: 0,
    deduplicated: 0,
    skipped_duplicates: 0,
    skipped_unknown: 0,
    cluster_ids: [],
    batch_id: batchId,
    dry_run: parsed.dryRun,
  };
  if (!input.metricsReader) {
    baseResult.scan.reason = "no_metrics_reader";
    return baseResult;
  }
  let items: QueryMetricsItem[];
  try {
    const result = await input.metricsReader.getQueryMetrics({
      tenantId: input.tenantId,
      projectId,
      from: windowBase.from,
      to: windowBase.to,
      granularity: "day",
      ...(parsed.env ? { env: parsed.env } : {}),
    });
    items = result.items;
  } catch {
    baseResult.scan.reason = "metrics_unavailable";
    return baseResult;
  }

  let totalPv = 0;
  let totalClicks = 0;
  interface Measured {
    query: string;
    queryHash: string;
    aggregate: SourceAggregate;
    ctr: number;
    zeroRate: number;
    rewriteRate: number | null;
  }
  const measured: Measured[] = [];
  for (const item of items) {
    baseResult.scan.scanned += 1;
    const aggregate = aggregateItemBySource(item);
    if (!aggregate) {
      baseResult.scan.unknown += 1;
      continue;
    }
    baseResult.scan.known += 1;
    const query = item.query?.trim();
    if (!query) {
      baseResult.scan.skipped_no_query += 1;
      continue;
    }
    if (aggregate.pv <= 0) {
      baseResult.scan.unknown += 1;
      continue;
    }
    totalPv += aggregate.pv;
    totalClicks += aggregate.clicks;
    measured.push({
      query,
      queryHash: item.query_hash,
      aggregate,
      ctr: aggregate.clicks / aggregate.pv,
      zeroRate: aggregate.zeroResults / aggregate.pv,
      rewriteRate: aggregate.rewriteKnown ? aggregate.rewriteCount / aggregate.pv : null,
    });
  }
  const baselineCtr = totalPv > 0 ? totalClicks / totalPv : 0;
  baseResult.baseline_ctr = baselineCtr;

  const candidates: TelemetryScanCandidate[] = [];
  for (const entry of measured) {
    const { aggregate, query, queryHash, ctr, zeroRate, rewriteRate } = entry;
    if (aggregate.pv < parsed.minPv) continue;
    const flags: TelemetryAnomalyFlag[] = [];
    const reasons: string[] = [];
    if (zeroRate >= parsed.thresholds.zero_result_rate) {
      flags.push({
        code: "zero_result_rate",
        value: zeroRate,
        threshold: parsed.thresholds.zero_result_rate,
      });
      reasons.push(
        `零结果率 ${percent(zeroRate)} 达到阈值 ${percent(parsed.thresholds.zero_result_rate)}`,
      );
    }
    if (baselineCtr > 0 && ctr <= baselineCtr * parsed.thresholds.low_ctr_ratio) {
      const threshold = baselineCtr * parsed.thresholds.low_ctr_ratio;
      flags.push({ code: "low_ctr_ratio", value: ctr, threshold });
      reasons.push(
        `CTR ${percent(ctr)} 低于大盘 ${percent(baselineCtr)} 的 ${percent(parsed.thresholds.low_ctr_ratio)} 阈值（${percent(threshold)}）`,
      );
    }
    if (rewriteRate !== null && rewriteRate >= parsed.thresholds.high_rewrite_rate) {
      flags.push({
        code: "high_rewrite_rate",
        value: rewriteRate,
        threshold: parsed.thresholds.high_rewrite_rate,
      });
      reasons.push(
        `改写率 ${percent(rewriteRate)} 达到阈值 ${percent(parsed.thresholds.high_rewrite_rate)}`,
      );
    }
    if (flags.length === 0) continue;
    const primaryCode = flags[0]!.code;
    const signalType: CaseSignalType =
      primaryCode === "zero_result_rate"
        ? "zero_result"
        : primaryCode === "low_ctr_ratio"
          ? "low_ctr"
          : "low_relevance";
    const severity: CaseSeverity =
      aggregate.pv >= 1000 || (primaryCode === "zero_result_rate" && zeroRate >= 0.6)
        ? "high"
        : "medium";
    const suffix =
      primaryCode === "zero_result_rate"
        ? "零结果率偏高"
        : primaryCode === "low_ctr_ratio"
          ? "点击率偏低"
          : "改写率偏高";
    const affectedPv = Math.min(1_000_000_000, Math.max(0, Math.round(aggregate.pv)));
    const title = `${query.slice(0, 80)} · ${suffix}`.slice(0, 1000);
    const description =
      `近 ${parsed.days} 天遥测扫描：PV ${Math.round(aggregate.pv)}，CTR ${percent(ctr)}，零结果率 ${percent(zeroRate)}` +
      (rewriteRate !== null ? `，改写率 ${percent(rewriteRate)}` : "") +
      `。触发：${reasons.join("；")}。`;
    const metadata = {
      telemetry_scan: true,
      scan_key: scanKey,
      scan: {
        project_id: projectId,
        window,
        thresholds: parsed.thresholds,
        baseline_ctr: baselineCtr,
        generated_at: baseResult.generated_at,
        sources: aggregate.sources,
        updated_at: aggregate.updatedAt,
        metrics: {
          pv: aggregate.pv,
          clicks: aggregate.clicks,
          conversions: aggregate.conversions,
          zero_result_count: aggregate.zeroResults,
          ctr,
          zero_result_rate: zeroRate,
          rewrite_count: aggregate.rewriteKnown ? aggregate.rewriteCount : null,
          rewrite_rate: rewriteRate,
          updated_at: aggregate.updatedAt,
        },
      },
      anomaly_flags: flags,
    };
    candidates.push({
      query,
      query_hash: queryHash,
      signal_type: signalType,
      severity,
      affected_pv: affectedPv,
      pv: aggregate.pv,
      clicks: aggregate.clicks,
      conversions: aggregate.conversions,
      zero_result_count: aggregate.zeroResults,
      ctr,
      zero_result_rate: zeroRate,
      rewrite_count: aggregate.rewriteKnown ? aggregate.rewriteCount : null,
      rewrite_rate: rewriteRate,
      sources: aggregate.sources,
      updated_at: aggregate.updatedAt,
      anomaly_flags: flags,
      reasons,
      title,
      description: description.slice(0, 10_000),
    });
    if (candidates.length >= parsed.limit) break;
  }
  candidates.sort(
    (left, right) => right.affected_pv - left.affected_pv || left.query_hash.localeCompare(right.query_hash),
  );
  baseResult.scan.eligible = candidates.length;

  const existingRows = await runtime.db.all<{
    query_hash: string;
    metadata_json: string | null;
  }>(
    `SELECT query_hash, metadata_json FROM case_items
     WHERE tenant_id = ? AND project_id = ? AND status <> 'closed' AND metadata_json IS NOT NULL`,
    [input.tenantId, projectId],
  );
  const scannedHashes = new Set<string>();
  for (const row of existingRows) {
    const metadata = safeJson<Record<string, unknown> | null>(row.metadata_json, null);
    if (metadata && metadata.telemetry_scan === true && metadata.scan_key === scanKey) {
      scannedHashes.add(row.query_hash);
    }
  }
  let duplicateCount = 0;
  for (const candidate of candidates) {
    candidate.duplicate =
      scannedHashes.has(candidate.query_hash) || scannedHashes.has(queryHash(candidate.query));
    if (candidate.duplicate) duplicateCount += 1;
  }
  baseResult.skipped_duplicates = duplicateCount;
  baseResult.scan.skipped_duplicates = duplicateCount;
  baseResult.skipped_unknown = baseResult.scan.unknown;
  baseResult.candidates = candidates;
  if (parsed.dryRun) {
    return baseResult;
  }
  const fresh = candidates.filter((candidate) => !candidate.duplicate);
  if (fresh.length === 0) {
    return baseResult;
  }
  const ingest = await ingestBadcases(
    runtime,
    input.tenantId,
    {
      project_id: projectId,
      source: "online_signal",
      batch_id: batchId,
      items: fresh.map((candidate) => ({
        query: candidate.query,
        source: "online_signal",
        signal_type: candidate.signal_type,
        severity: candidate.severity,
        affected_pv: candidate.affected_pv,
        title: candidate.title,
        description: candidate.description,
        symptom_tags: candidate.anomaly_flags.map((flag) => flag.code),
        reasons: candidate.reasons,
        metadata: {
          telemetry_scan: true,
          scan_key: scanKey,
          scan: {
            project_id: projectId,
            window,
            thresholds: parsed.thresholds,
            baseline_ctr: baselineCtr,
            generated_at: baseResult.generated_at,
            sources: candidate.sources,
            updated_at: candidate.updated_at,
            metrics: {
              pv: candidate.pv,
              clicks: candidate.clicks,
              conversions: candidate.conversions,
              zero_result_count: candidate.zero_result_count,
              ctr: candidate.ctr,
              zero_result_rate: candidate.zero_result_rate,
              rewrite_count: candidate.rewrite_count,
              rewrite_rate: candidate.rewrite_rate,
              updated_at: candidate.updated_at,
            },
          },
          anomaly_flags: candidate.anomaly_flags,
        },
      })),
    },
    input.actor ?? { type: "system", id: "telemetry_scan" },
  );
  baseResult.ingested = ingest.ingested;
  baseResult.deduplicated = ingest.deduplicated;
  baseResult.cluster_ids = ingest.cluster_ids;
  baseResult.batch_id = ingest.batch_id;
  if (ingest.reopened !== undefined) baseResult.reopened = ingest.reopened;
  return baseResult;
}
