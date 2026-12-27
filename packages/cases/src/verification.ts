import {
  CASES_CLUSTER_CLOSED_EVENT,
  type CasesClusterClosedEventPayload,
  type MetricsReader,
  type QueryMetricsItem,
} from "@verqua/shared";
import { getCluster, getClusterRow } from "./clustering.js";
import { CasesError } from "./errors.js";
import type { CaseAutoDiagnoser } from "./auto-diagnose.js";
import {
  insertHistory,
  isRecord,
  runtimeNow,
  safeJson,
  type CaseClusterRow,
  type CaseItemRow,
  type CasesActor,
  type CasesRuntime,
  type ClusterDto,
} from "./model.js";

export interface ClusterVerificationLinkInfo {
  ruleset_name?: string;
  ruleset_slug?: string;
  ruleset_status?: string;
  experiment_name?: string;
  experiment_status?: string;
}

export interface ClusterVerificationLinkResolver {
  resolveLinks(input: {
    tenantId: string;
    projectId: string;
    rulesetVersion: string | null;
    experimentId: string | null;
  }): Promise<ClusterVerificationLinkInfo | null>;
}

export interface ClusterVerificationTrendDay {
  date: string;
  known: boolean;
  pv: number | null;
  clicks: number | null;
  conversions: number | null;
  zero_result_count: number | null;
  ctr: number | null;
  cvr: number | null;
  zero_result_rate: number | null;
  sources: string[];
  updated_at: string | null;
}

export interface ClusterVerificationMetrics {
  known: boolean;
  coverage: number;
  pv: number | null;
  clicks: number | null;
  conversions: number | null;
  ctr: number | null;
  cvr: number | null;
  zero_result_rate: number | null;
  sources: string[];
  updated_at: string | null;
  reason?: string;
}

export interface ClusterSerpSample {
  type?: string;
  query: string;
  query_hash: string;
  env: string;
  sampled_at: string;
  result_count: number;
  effective_query?: string;
  expanded_queries?: string[];
  matched_rules?: Array<Record<string, unknown>>;
  connector?: { name?: string; type?: string } | null;
  ruleset_version?: string | null;
  warnings?: unknown[];
  snapshot_items: Array<Record<string, unknown>>;
}

export interface ClusterVerificationSummary {
  cluster_id: string;
  project_id: string;
  status: string;
  root_cause_category: string | null;
  severity: string;
  assignee_id: string | null;
  stored_affected_pv: number;
  linked: {
    ruleset_version: string | null;
    experiment_id: string | null;
    links?: ClusterVerificationLinkInfo;
  };
  window: { from: string; to: string; days: number; granularity: "day"; env?: string };
  metrics: ClusterVerificationMetrics;
  trend: ClusterVerificationTrendDay[];
  latest_serp_sample: ClusterSerpSample | null;
}

const METRICS_BATCH_SIZE = 200;
const MAX_DAYS = 90;

function utcDayWindow(days: number, now: Date): { from: string; to: string; dates: string[] } {
  const dayMs = 24 * 60 * 60 * 1000;
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const startMs = todayMs - (days - 1) * dayMs;
  const dates: string[] = [];
  for (let index = 0; index < days; index += 1) {
    dates.push(new Date(startMs + index * dayMs).toISOString().slice(0, 10));
  }
  return {
    from: new Date(startMs).toISOString(),
    to: new Date(todayMs + dayMs).toISOString(),
    dates,
  };
}

function emptyMetrics(reason?: string): ClusterVerificationMetrics {
  return {
    known: false,
    coverage: 0,
    pv: null,
    clicks: null,
    conversions: null,
    ctr: null,
    cvr: null,
    zero_result_rate: null,
    sources: [],
    updated_at: null,
    ...(reason ? { reason } : {}),
  };
}

function emptyTrendDay(date: string): ClusterVerificationTrendDay {
  return {
    date,
    known: false,
    pv: null,
    clicks: null,
    conversions: null,
    zero_result_count: null,
    ctr: null,
    cvr: null,
    zero_result_rate: null,
    sources: [],
    updated_at: null,
  };
}

function bestSourceBuckets(item: QueryMetricsItem): QueryMetricsItem["buckets"] {
  if (!item.known || item.buckets.length === 0) return [];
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
  return bySource.get(bestSource) ?? [];
}

function parseDays(raw: unknown, fallback = 7): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const parsed = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_DAYS) {
    throw new CasesError(422, "invalid_params", "days must be an integer between 1 and 90");
  }
  return parsed;
}

function parseEnv(raw: unknown): "primary" | "staging" | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (raw !== "primary" && raw !== "staging") {
    throw new CasesError(422, "invalid_params", "env must be primary or staging");
  }
  return raw;
}

async function loadLatestSerpSample(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
): Promise<ClusterSerpSample | null> {
  const row = await runtime.db.get<{ payload_json: string | null }>(
    `SELECT payload_json FROM case_history_events
     WHERE tenant_id = ? AND cluster_id = ? AND kind = 'snapshot'
       AND payload_json LIKE '%verification_serp_sample%'
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [tenantId, clusterId],
  );
  if (!row?.payload_json) return null;
  const payload = safeJson<Record<string, unknown> | null>(row.payload_json, null);
  if (!isRecord(payload) || payload.type !== "verification_serp_sample") return null;
  return payload as unknown as ClusterSerpSample;
}

export async function getClusterVerification(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
  options: {
    days?: number;
    env?: "primary" | "staging";
    metricsReader?: MetricsReader;
    linkResolver?: ClusterVerificationLinkResolver;
  } = {},
): Promise<ClusterVerificationSummary> {
  const cluster = await getClusterRow(runtime, tenantId, clusterId);
  const days = parseDays(options.days);
  const env = parseEnv(options.env);
  const now = runtime.now ? runtime.now() : new Date();
  const dayWindow = utcDayWindow(days, now);
  const window = {
    from: dayWindow.from,
    to: dayWindow.to,
    days,
    granularity: "day" as const,
    ...(env ? { env } : {}),
  };
  const members = await runtime.db.all<CaseItemRow>(
    `SELECT * FROM case_items
     WHERE tenant_id = ? AND cluster_id = ?
     ORDER BY affected_pv DESC, id ASC LIMIT 500`,
    [tenantId, clusterId],
  );
  const hashes = [...new Set(members.map((member) => member.query_hash).filter(Boolean))];
  const latestSerp = await loadLatestSerpSample(runtime, tenantId, clusterId);

  let linkedLinks: ClusterVerificationLinkInfo | undefined;
  if (options.linkResolver) {
    try {
      const resolved = await options.linkResolver.resolveLinks({
        tenantId,
        projectId: cluster.project_id,
        rulesetVersion: cluster.linked_ruleset_version,
        experimentId: cluster.linked_experiment_id,
      });
      if (resolved && Object.keys(resolved).length > 0) linkedLinks = resolved;
    } catch {
      // Link enrichment is best-effort.
    }
  }
  const linked = {
    ruleset_version: cluster.linked_ruleset_version,
    experiment_id: cluster.linked_experiment_id,
    ...(linkedLinks ? { links: linkedLinks } : {}),
  };

  const buildResult = (
    metrics: ClusterVerificationMetrics,
    trend: ClusterVerificationTrendDay[],
  ): ClusterVerificationSummary => ({
    cluster_id: cluster.id,
    project_id: cluster.project_id,
    status: cluster.status,
    root_cause_category: cluster.root_cause_category,
    severity: cluster.severity,
    assignee_id: cluster.assignee_id,
    stored_affected_pv: Number(cluster.affected_pv ?? 0),
    linked,
    window,
    metrics,
    trend,
    latest_serp_sample: latestSerp,
  });

  if (!options.metricsReader) {
    return buildResult(emptyMetrics("no_metrics_reader"), dayWindow.dates.map(emptyTrendDay));
  }
  if (hashes.length === 0) {
    return buildResult(emptyMetrics("no_queries"), dayWindow.dates.map(emptyTrendDay));
  }
  const itemsByHash = new Map<string, QueryMetricsItem>();
  try {
    for (let offset = 0; offset < hashes.length; offset += METRICS_BATCH_SIZE) {
      const chunk = hashes.slice(offset, offset + METRICS_BATCH_SIZE);
      const result = await options.metricsReader.getQueryMetrics({
        tenantId,
        projectId: cluster.project_id,
        queryHashes: chunk,
        from: dayWindow.from,
        to: dayWindow.to,
        granularity: "day",
        ...(env ? { env } : {}),
      });
      for (const item of result.items) itemsByHash.set(item.query_hash, item);
    }
  } catch {
    return buildResult(
      emptyMetrics("metrics_unavailable"),
      dayWindow.dates.map(emptyTrendDay),
    );
  }
  interface DayAccumulator {
    pv: number;
    clicks: number;
    conversions: number;
    zeroResults: number;
    sources: Set<string>;
    updatedAt: string | null;
  }
  const byDay = new Map<string, DayAccumulator>();
  let knownHashes = 0;
  let totalPv = 0;
  let totalClicks = 0;
  let totalConversions = 0;
  let totalZero = 0;
  const allSources = new Set<string>();
  let latestUpdated: string | null = null;
  for (const hash of hashes) {
    const item = itemsByHash.get(hash);
    if (!item) continue;
    const buckets = bestSourceBuckets(item);
    if (buckets.length === 0) continue;
    knownHashes += 1;
    for (const bucket of buckets) {
      const date = bucket.bucket_start.slice(0, 10);
      const day = byDay.get(date) ?? {
        pv: 0,
        clicks: 0,
        conversions: 0,
        zeroResults: 0,
        sources: new Set<string>(),
        updatedAt: null,
      };
      day.pv += bucket.pv;
      day.clicks += bucket.clicks;
      day.conversions += bucket.conversions;
      day.zeroResults += bucket.zero_result_count;
      day.sources.add(bucket.source);
      if (bucket.updated_at && (!day.updatedAt || bucket.updated_at > day.updatedAt)) {
        day.updatedAt = bucket.updated_at;
      }
      byDay.set(date, day);
      totalPv += bucket.pv;
      totalClicks += bucket.clicks;
      totalConversions += bucket.conversions;
      totalZero += bucket.zero_result_count;
      allSources.add(bucket.source);
      if (bucket.updated_at && (!latestUpdated || bucket.updated_at > latestUpdated)) {
        latestUpdated = bucket.updated_at;
      }
    }
  }
  const trend: ClusterVerificationTrendDay[] = dayWindow.dates.map((date) => {
    const day = byDay.get(date);
    if (!day) return emptyTrendDay(date);
    return {
      date,
      known: true,
      pv: day.pv,
      clicks: day.clicks,
      conversions: day.conversions,
      zero_result_count: day.zeroResults,
      ctr: day.pv > 0 ? day.clicks / day.pv : 0,
      cvr: day.pv > 0 ? day.conversions / day.pv : 0,
      zero_result_rate: day.pv > 0 ? day.zeroResults / day.pv : 0,
      sources: [...day.sources].sort(),
      updated_at: day.updatedAt,
    };
  });
  if (knownHashes === 0) {
    return buildResult(emptyMetrics("no_data"), trend);
  }
  const metrics: ClusterVerificationMetrics = {
    known: true,
    coverage: knownHashes / hashes.length,
    pv: totalPv,
    clicks: totalClicks,
    conversions: totalConversions,
    ctr: totalPv > 0 ? totalClicks / totalPv : 0,
    cvr: totalPv > 0 ? totalConversions / totalPv : 0,
    zero_result_rate: totalPv > 0 ? totalZero / totalPv : 0,
    sources: [...allSources].sort(),
    updated_at: latestUpdated,
  };
  return buildResult(metrics, trend);
}

export async function sampleClusterSerp(
  runtime: CasesRuntime,
  diagnoser: CaseAutoDiagnoser | undefined,
  tenantId: string,
  clusterId: string,
  raw: unknown,
  actor: CasesActor = { type: "system", id: "cases" },
): Promise<ClusterSerpSample> {
  if (!diagnoser) {
    throw new CasesError(503, "auto_diagnosis_unavailable", "Auto diagnosis provider is not configured");
  }
  const body = raw === undefined || raw === null ? {} : raw;
  if (!isRecord(body)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  let requestedQuery: string | undefined;
  if (body.query !== undefined && body.query !== null) {
    if (typeof body.query !== "string" || !body.query.trim()) {
      throw new CasesError(422, "invalid_params", "query must be a non-empty string");
    }
    requestedQuery = body.query.trim();
  }
  const env = parseEnv(body.env) ?? "primary";
  const cluster = await getClusterRow(runtime, tenantId, clusterId);
  const members = await runtime.db.all<CaseItemRow>(
    `SELECT * FROM case_items
     WHERE tenant_id = ? AND cluster_id = ?
     ORDER BY affected_pv DESC, id ASC LIMIT 50`,
    [tenantId, clusterId],
  );
  const queries = [...new Set(members.map((member) => member.query))];
  if (queries.length === 0) {
    throw new CasesError(422, "invalid_params", "Cluster has no member queries");
  }
  const query = requestedQuery ?? queries[0]!;
  if (!queries.includes(query)) {
    throw new CasesError(422, "invalid_params", "query must belong to the cluster");
  }
  let evidence;
  try {
    evidence = await diagnoser.diagnose({
      tenantId,
      projectId: cluster.project_id,
      query,
      env,
    });
  } catch (error) {
    if (error instanceof CasesError) throw error;
    throw new CasesError(
      502,
      "diagnosis_failed",
      error instanceof Error ? error.message : "diagnosis failed",
    );
  }
  const sampledAt = runtimeNow(runtime);
  const payload: ClusterSerpSample = {
    type: "verification_serp_sample",
    query,
    query_hash: evidence.query_hash,
    env,
    sampled_at: sampledAt,
    result_count: evidence.result_count,
    ...(evidence.effective_query !== undefined ? { effective_query: evidence.effective_query } : {}),
    ...(evidence.expanded_queries !== undefined ? { expanded_queries: evidence.expanded_queries } : {}),
    ...(evidence.matched_rules !== undefined ? { matched_rules: evidence.matched_rules } : {}),
    connector: evidence.connector ?? null,
    ruleset_version: evidence.ruleset_version ?? null,
    ...(evidence.warnings !== undefined ? { warnings: evidence.warnings } : {}),
    snapshot_items: evidence.snapshot_items.slice(0, 20),
  };
  await insertHistory(runtime, {
    tenantId,
    projectId: cluster.project_id,
    clusterId,
    actorType: actor.type,
    actorId: actor.userId ?? actor.id ?? null,
    kind: "snapshot",
    payload,
    createdAt: sampledAt,
  });
  return payload;
}

export async function confirmClusterClosure(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
  raw: unknown,
  actor: CasesActor = { type: "system", id: "cases" },
  options: {
    metricsReader?: MetricsReader;
    linkResolver?: ClusterVerificationLinkResolver;
  } = {},
): Promise<{
  cluster: ClusterDto;
  verification: ClusterVerificationSummary;
  already_closed: boolean;
}> {
  const body = raw === undefined || raw === null ? {} : raw;
  if (!isRecord(body)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  let note: string | undefined;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== "string") {
      throw new CasesError(422, "invalid_params", "note must be a string");
    }
    note = body.note.trim();
    if (note.length > 1000) {
      throw new CasesError(422, "invalid_params", "note exceeds 1000 characters");
    }
    if (!note) note = undefined;
  }
  const clusterRow = await getClusterRow(runtime, tenantId, clusterId);
  const verification = await getClusterVerification(runtime, tenantId, clusterId, {
    ...(options.metricsReader ? { metricsReader: options.metricsReader } : {}),
    ...(options.linkResolver ? { linkResolver: options.linkResolver } : {}),
  });
  if (clusterRow.status === "closed") {
    const current = await getCluster(runtime, tenantId, clusterId);
    return { cluster: current, verification, already_closed: true };
  }
  if (clusterRow.status !== "fixing" && clusterRow.status !== "verified") {
    throw new CasesError(
      409,
      "invalid_state_transition",
      "Cluster must be in fixing or verified state to confirm closure",
    );
  }
  const now = runtimeNow(runtime);
  await runtime.db.run(
    "UPDATE case_clusters SET status = 'closed', updated_at = ? WHERE id = ? AND tenant_id = ?",
    [now, clusterId, tenantId],
  );
  await insertHistory(runtime, {
    tenantId,
    projectId: clusterRow.project_id,
    clusterId,
    actorType: actor.type,
    actorId: actor.userId ?? actor.id ?? null,
    kind: "transition",
    fromStatus: clusterRow.status,
    toStatus: "closed",
    payload: {
      type: "cluster.closure_confirmed",
      note: note ?? null,
      linked_ruleset_version: clusterRow.linked_ruleset_version,
      linked_experiment_id: clusterRow.linked_experiment_id,
      metrics_snapshot: {
        known: verification.metrics.known,
        pv: verification.metrics.pv,
        zero_result_rate: verification.metrics.zero_result_rate,
        ctr: verification.metrics.ctr,
        sources: verification.metrics.sources,
        updated_at: verification.metrics.updated_at,
      },
      latest_serp_sample: verification.latest_serp_sample
        ? {
            query: verification.latest_serp_sample.query,
            sampled_at: verification.latest_serp_sample.sampled_at,
            result_count: verification.latest_serp_sample.result_count,
          }
        : null,
    },
    createdAt: now,
  });
  if (runtime.eventBus) {
    const payload: CasesClusterClosedEventPayload = {
      cluster_id: clusterId,
      project_id: clusterRow.project_id,
      source: "closure_confirmed",
      note: note ?? null,
      closed_by: actor.userId ?? actor.id ?? null,
      closed_at: now,
    };
    await runtime.eventBus
      .publish({
        type: CASES_CLUSTER_CLOSED_EVENT,
        tenantId,
        projectId: clusterRow.project_id,
        source: "cases",
        payload,
      })
      .catch(() => undefined);
  }
  const updated = await getCluster(runtime, tenantId, clusterId);
  const verificationAfter = await getClusterVerification(runtime, tenantId, clusterId, {
    ...(options.metricsReader ? { metricsReader: options.metricsReader } : {}),
    ...(options.linkResolver ? { linkResolver: options.linkResolver } : {}),
  });
  return { cluster: updated, verification: verificationAfter, already_closed: false };
}
