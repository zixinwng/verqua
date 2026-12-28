/**
 * Semantic tool output projection and context-budget guard for the built-in
 * Verqua AI Assistant. Pure TypeScript with zero Node-only imports so it
 * remains compatible with Node 22 and Cloudflare Workers.
 */

export const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 6000;
const MAX_ERROR_DETAILS_CHARS = 800;
const FALLBACK_ARRAY_MAX_ITEMS = 8;
const FALLBACK_STRING_MAX_CHARS = 240;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(num)));
}

function truncateString(value: unknown, maxChars: number): unknown {
  if (typeof value !== "string") return value;
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}…`;
}

function roundRatio(value: unknown): unknown {
  if (typeof value !== "number" || !Number.isFinite(value)) return value;
  return Math.round(value * 10000) / 10000;
}

function pick<T extends string>(obj: JsonRecord, keys: readonly T[]): JsonRecord {
  const out: JsonRecord = {};
  for (const key of keys) {
    if (key in obj && obj[key] !== undefined) {
      out[key] = obj[key];
    }
  }
  return out;
}

function sliceWithMeta<T>(
  list: unknown,
  maxItems: number,
  mapper: (item: unknown) => T,
): { items: T[]; truncated?: true; omitted?: number } {
  if (!Array.isArray(list)) return { items: [] };
  const mapped = list.slice(0, maxItems).map(mapper);
  if (list.length > maxItems) {
    return { items: mapped, truncated: true, omitted: list.length - maxItems };
  }
  return { items: mapped };
}

/**
 * Applies safe default and upper bounds to list/preview tool arguments before
 * dispatching to the in-process MCP bridge so a single call cannot request an
 * unbounded payload.
 */
export function normalizeToolInput(
  toolName: string,
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  const args: Record<string, unknown> = { ...rawArgs };
  switch (toolName) {
    case "list_clusters":
      args.limit = clampInt(args.limit, 8, 1, 15);
      break;
    case "list_approval_inbox":
      args.limit = clampInt(args.limit, 10, 1, 20);
      break;
    case "list_change_requests":
      args.limit = clampInt(args.limit, 10, 1, 20);
      break;
    case "preview_sandbox":
      args.top_k = clampInt(args.top_k, 5, 1, 10);
      break;
    case "generate_eval_personas":
      args.count = clampInt(args.count, 8, 5, 10);
      break;
    case "preview_personalized_serp":
      args.top_k = clampInt(args.top_k, 8, 1, 10);
      break;
  }
  return args;
}

function projectInboxItem(item: unknown): unknown {
  if (!isRecord(item)) return item;
  return {
    ...pick(item, [
      "id",
      "category",
      "sub_type",
      "priority",
      "title",
      "project_id",
      "project_name",
      "status",
      "can_act",
      "target_route",
      "created_at",
    ]),
    ...(item.summary !== undefined ? { summary: truncateString(item.summary, 160) } : {}),
  };
}

function projectRepresentativeQuery(entry: unknown): unknown {
  if (typeof entry === "string") return truncateString(entry, 80);
  if (!isRecord(entry)) return entry;
  const query = typeof entry.query === "string" ? truncateString(entry.query, 80) : undefined;
  const pv =
    typeof entry.pv === "number" && Number.isFinite(entry.pv)
      ? entry.pv
      : typeof entry.daily_pv === "number" && Number.isFinite(entry.daily_pv)
        ? entry.daily_pv
        : undefined;
  if (query !== undefined && pv !== undefined) return { query, pv };
  if (query !== undefined) return query;
  return pick(entry, ["query", "pv", "daily_pv"]);
}

function extractPendingSuggestionId(cluster: JsonRecord): string | undefined {
  const provenance = isRecord(cluster.provenance) ? cluster.provenance : null;
  if (provenance) {
    if (typeof provenance.pending_suggestion_id === "string") {
      return provenance.pending_suggestion_id;
    }
    const links = Array.isArray(provenance.disposition_links)
      ? provenance.disposition_links
      : [];
    for (const link of links) {
      if (isRecord(link) && (link.kind === "suggestion" || link.kind === "ai_suggestion")) {
        if (typeof link.target_id === "string") return link.target_id;
      }
    }
  }
  const stage = isRecord(cluster.stage) ? cluster.stage : null;
  const stageLinks = stage && Array.isArray(stage.links) ? stage.links : [];
  for (const link of stageLinks) {
    if (isRecord(link) && (link.kind === "suggestion" || link.kind === "ai_suggestion")) {
      if (typeof link.target_id === "string") return link.target_id;
    }
  }
  return undefined;
}

function projectCluster(item: unknown): unknown {
  if (!isRecord(item)) return item;
  const metrics = isRecord(item.metrics)
    ? {
        known: item.metrics.known,
        pv: item.metrics.pv,
        ctr: roundRatio(item.metrics.ctr),
        cvr: roundRatio(item.metrics.cvr),
        zero_result_rate: roundRatio(item.metrics.zero_result_rate),
      }
    : item.metrics;
  const offlineMetrics = isRecord(item.offline_metrics)
    ? {
        known: item.offline_metrics.known,
        avg_ndcg: roundRatio(item.offline_metrics.avg_ndcg),
        topk_avg_score: roundRatio(item.offline_metrics.topk_avg_score),
        low_score_rate: roundRatio(item.offline_metrics.low_score_rate),
        avg_relevance_score: roundRatio(item.offline_metrics.avg_relevance_score),
      }
    : item.offline_metrics;
  const stage = isRecord(item.stage)
    ? pick(item.stage, ["key", "track", "main_status", "sub_stage", "reason", "ticket_status"])
    : item.stage;
  const representativeQueries = Array.isArray(item.representative_queries)
    ? item.representative_queries.slice(0, 3).map(projectRepresentativeQuery)
    : undefined;
  const pendingSuggestionId = extractPendingSuggestionId(item);

  return {
    ...pick(item, [
      "cluster_id",
      "title",
      "severity",
      "status",
      "signal_bucket",
      "root_cause_category",
      "case_count",
      "pv",
      "pv_source",
      "affected_pv",
      "assignee_id",
      "linked_ruleset_version",
      "linked_experiment_id",
    ]),
    ...(item.root_cause_summary !== undefined
      ? { root_cause_summary: truncateString(item.root_cause_summary, 180) }
      : {}),
    ...(item.recommendation !== undefined
      ? { recommendation: truncateString(item.recommendation, 180) }
      : {}),
    ...(metrics !== undefined ? { metrics } : {}),
    ...(offlineMetrics !== undefined ? { offline_metrics: offlineMetrics } : {}),
    ...(stage !== undefined ? { stage } : {}),
    ...(representativeQueries !== undefined ? { representative_queries: representativeQueries } : {}),
    ...(pendingSuggestionId ? { pending_suggestion_id: pendingSuggestionId } : {}),
  };
}

function projectListClusters(data: JsonRecord): JsonRecord {
  const sliced = sliceWithMeta(data.items, 15, projectCluster);
  return {
    ...pick(data, [
      "total",
      "limit",
      "offset",
      "queue_counts",
      "pending_unclustered_badcases",
      "window",
    ]),
    items: sliced.items,
    ...(sliced.truncated ? { _truncated: true, _omitted_items: sliced.omitted } : {}),
  };
}

function projectTelemetrySnapshot(snap: unknown): unknown {
  if (!isRecord(snap)) return snap;
  return {
    ...pick(snap, ["known", "pv", "clicks", "conversions", "zero_results", "p95_latency_ms"]),
    ...(snap.ctr !== undefined ? { ctr: roundRatio(snap.ctr) } : {}),
    ...(snap.cvr !== undefined ? { cvr: roundRatio(snap.cvr) } : {}),
    ...(snap.zero_result_rate !== undefined
      ? { zero_result_rate: roundRatio(snap.zero_result_rate) }
      : {}),
  };
}

function projectOverviewSummary(data: JsonRecord): JsonRecord {
  const rawHealth = isRecord(data.health) ? data.health : null;
  let health: JsonRecord | undefined;
  if (rawHealth) {
    const rawTelemetry = isRecord(rawHealth.telemetry) ? rawHealth.telemetry : null;
    const telemetry = rawTelemetry
      ? {
          ...pick(rawTelemetry, ["known", "metrics_known", "latency_known"]),
          ...(rawTelemetry.current !== undefined
            ? { current: projectTelemetrySnapshot(rawTelemetry.current) }
            : {}),
          ...(rawTelemetry.previous !== undefined
            ? { previous: projectTelemetrySnapshot(rawTelemetry.previous) }
            : {}),
          ...(rawTelemetry.deltas !== undefined ? { deltas: rawTelemetry.deltas } : {}),
        }
      : rawHealth.telemetry;

    const alertsSliced = sliceWithMeta(rawHealth.guardrail_alerts, 5, (alert) =>
      isRecord(alert)
        ? pick(alert, ["alert_id", "experiment_id", "experiment_name", "metric", "severity", "message", "status"])
        : alert,
    );
    health = {
      ...pick(rawHealth, ["offline_eval", "ctr", "cvr", "zero_result_rate"]),
      ...(telemetry !== undefined ? { telemetry } : {}),
      ...(Array.isArray(rawHealth.guardrail_alerts)
        ? {
            guardrail_alerts: alertsSliced.items,
            ...(alertsSliced.truncated
              ? { _guardrail_alerts_omitted: alertsSliced.omitted }
              : {}),
          }
        : {}),
    };
  }

  const experimentsSliced = sliceWithMeta(data.active_experiments, 5, (exp) =>
    isRecord(exp)
      ? pick(exp, ["experiment_id", "id", "name", "status", "traffic_percent", "guardrail_status", "ctr_lift"])
      : exp,
  );

  const rawInbox = isRecord(data.inbox) ? data.inbox : null;
  const inboxSliced = rawInbox ? sliceWithMeta(rawInbox.items, 8, projectInboxItem) : null;
  const inbox = rawInbox
    ? {
        ...pick(rawInbox, ["total", "counts"]),
        items: inboxSliced?.items ?? [],
        ...(inboxSliced?.truncated ? { _omitted_items: inboxSliced.omitted } : {}),
      }
    : undefined;

  return {
    ...pick(data, ["project_id", "scope", "window", "llm_available", "degraded_sections", "funnel"]),
    ...(health !== undefined ? { health } : {}),
    ...(Array.isArray(data.active_experiments)
      ? {
          active_experiments: experimentsSliced.items,
          ...(experimentsSliced.truncated
            ? { _active_experiments_omitted: experimentsSliced.omitted }
            : {}),
        }
      : {}),
    ...(inbox !== undefined ? { inbox } : {}),
  };
}

function projectApprovalInbox(data: JsonRecord): JsonRecord {
  const sliced = sliceWithMeta(data.items, 15, projectInboxItem);
  return {
    ...pick(data, ["total", "counts", "degraded_categories"]),
    items: sliced.items,
    ...(sliced.truncated ? { _truncated: true, _omitted_items: sliced.omitted } : {}),
  };
}

function computeQueryMetricsTotalPv(item: unknown): number {
  if (!isRecord(item) || !Array.isArray(item.buckets)) return 0;
  let total = 0;
  for (const bucket of item.buckets) {
    if (isRecord(bucket) && typeof bucket.pv === "number" && Number.isFinite(bucket.pv)) {
      total += bucket.pv;
    }
  }
  return total;
}

function projectQueryMetricsItem(item: unknown, maxBuckets: number): unknown {
  if (!isRecord(item)) return item;
  const rawBuckets = Array.isArray(item.buckets) ? item.buckets.filter(isRecord) : [];
  const isDay = item.granularity !== "hour";
  let pv = 0;
  let clicks = 0;
  let conversions = 0;
  let zeroResultCount = 0;
  let rewriteCount = 0;
  for (const b of rawBuckets) {
    if (typeof b.pv === "number" && Number.isFinite(b.pv)) pv += b.pv;
    if (typeof b.clicks === "number" && Number.isFinite(b.clicks)) clicks += b.clicks;
    if (typeof b.conversions === "number" && Number.isFinite(b.conversions)) {
      conversions += b.conversions;
    }
    if (typeof b.zero_result_count === "number" && Number.isFinite(b.zero_result_count)) {
      zeroResultCount += b.zero_result_count;
    }
    if (typeof b.rewrite_count === "number" && Number.isFinite(b.rewrite_count)) {
      rewriteCount += b.rewrite_count;
    }
  }
  const recentBuckets = rawBuckets.slice(-maxBuckets).map((b) => ({
    t:
      isDay && typeof b.bucket_start === "string" && b.bucket_start.length >= 10
        ? b.bucket_start.slice(0, 10)
        : b.bucket_start,
    pv: b.pv,
    ctr: roundRatio(b.ctr),
    zr: roundRatio(b.zero_result_rate),
  }));

  return {
    ...pick(item, ["query", "granularity", "known"]),
    summary: {
      pv,
      clicks,
      conversions,
      zero_result_count: zeroResultCount,
      ctr: pv > 0 ? roundRatio(clicks / pv) : null,
      cvr: pv > 0 ? roundRatio(conversions / pv) : null,
      zero_result_rate: pv > 0 ? roundRatio(zeroResultCount / pv) : null,
      rewrite_rate: pv > 0 ? roundRatio(rewriteCount / pv) : null,
      bucket_count: rawBuckets.length,
    },
    buckets: recentBuckets,
    ...(rawBuckets.length > maxBuckets
      ? { _omitted_buckets: rawBuckets.length - maxBuckets }
      : {}),
  };
}

function projectQueryMetrics(data: JsonRecord): JsonRecord {
  const rawItems = Array.isArray(data.items) ? [...data.items] : [];
  if (rawItems.length > 1) {
    rawItems.sort((a, b) => computeQueryMetricsTotalPv(b) - computeQueryMetricsTotalPv(a));
  }
  const maxBuckets = rawItems.length <= 2 ? 7 : rawItems.length <= 5 ? 5 : 3;
  const sliced = sliceWithMeta(rawItems, 10, (item) =>
    projectQueryMetricsItem(item, maxBuckets),
  );
  return {
    items: sliced.items,
    ...(sliced.truncated ? { _truncated: true, _omitted_items: sliced.omitted } : {}),
  };
}

function projectListItems(data: JsonRecord, fields: readonly string[], maxItems = 12): JsonRecord {
  const sliced = sliceWithMeta(data.items, maxItems, (item) =>
    isRecord(item) ? pick(item, fields) : item,
  );
  return {
    ...pick(data, ["total", "limit", "offset"]),
    items: sliced.items,
    ...(sliced.truncated ? { _truncated: true, _omitted_items: sliced.omitted } : {}),
  };
}

function projectQuerySets(data: JsonRecord): JsonRecord {
  const sliced = sliceWithMeta(data.items, 12, (item) => {
    if (!isRecord(item)) return item;
    const queries = Array.isArray(item.queries) ? item.queries : [];
    const sampleQueries = queries.slice(0, 3).map((q) => {
      if (typeof q === "string") return truncateString(q, 80);
      if (isRecord(q) && typeof q.query === "string") return truncateString(q.query, 80);
      return truncateString(String(q ?? ""), 80);
    });
    const queryCount =
      typeof item.query_count === "number" ? item.query_count : queries.length;
    return {
      ...pick(item, ["id", "project_id", "name", "kind", "method", "updated_at"]),
      query_count: queryCount,
      ...(item.description !== undefined
        ? { description: truncateString(item.description, 160) }
        : {}),
      ...(sampleQueries.length > 0 ? { sample_queries: sampleQueries } : {}),
    };
  });
  return {
    ...pick(data, ["total"]),
    items: sliced.items,
    ...(sliced.truncated ? { _truncated: true, _omitted_items: sliced.omitted } : {}),
  };
}

function projectTopItem(item: unknown): unknown {
  if (!isRecord(item)) return item;
  return {
    ...pick(item, ["id", "sku", "sku_id", "score", "rank", "before_rank", "after_rank", "delta", "status"]),
    ...(item.title !== undefined ? { title: truncateString(item.title, 80) } : {}),
  };
}

function projectEvalRound(data: JsonRecord): JsonRecord {
  const roundObj = isRecord(data.round) ? data.round : data;
  const rawQueries = Array.isArray(data.queries)
    ? data.queries
    : Array.isArray(roundObj.queries)
      ? roundObj.queries
      : null;

  const base = pick(roundObj, [
    "id",
    "round_id",
    "project_id",
    "name",
    "mode",
    "status",
    "env",
    "top_k",
    "query_set_id",
    "query_count",
    "summary",
    "metrics",
    "created_at",
    "updated_at",
  ]);
  if (!rawQueries) return base;

  const sorted = [...rawQueries].sort((a, b) => {
    const scoreA =
      isRecord(a) && typeof a.score === "number"
        ? a.score
        : isRecord(a) && typeof a.avg_score === "number"
          ? a.avg_score
          : Number.POSITIVE_INFINITY;
    const scoreB =
      isRecord(b) && typeof b.score === "number"
        ? b.score
        : isRecord(b) && typeof b.avg_score === "number"
          ? b.avg_score
          : Number.POSITIVE_INFINITY;
    return scoreA - scoreB;
  });

  const sliced = sliceWithMeta(sorted, 10, (q) => {
    if (!isRecord(q)) return q;
    const items = Array.isArray(q.items)
      ? q.items
      : Array.isArray(q.top_k_items)
        ? q.top_k_items
        : undefined;
    return {
      ...pick(q, ["id", "query_id", "query", "score", "avg_score", "ndcg", "label", "status"]),
      ...(items ? { items: items.slice(0, 3).map(projectTopItem) } : {}),
    };
  });

  return {
    ...base,
    queries: sliced.items,
    ...(sliced.truncated ? { _truncated: true, _omitted_queries: sliced.omitted } : {}),
  };
}

function projectPreviewSandbox(data: JsonRecord): JsonRecord {
  const out = pick(data, ["query", "summary", "stats", "warnings", "conflicts"]);
  if (Array.isArray(data.matched_rules)) {
    const rulesSliced = sliceWithMeta(data.matched_rules, 8, (r) =>
      isRecord(r) ? pick(r, ["id", "rule_id", "type", "hook", "name", "reason"]) : r,
    );
    out.matched_rules = rulesSliced.items;
    if (rulesSliced.truncated) out._omitted_matched_rules = rulesSliced.omitted;
  }
  for (const key of ["before", "after", "items", "serp_diff"] as const) {
    if (Array.isArray(data[key])) {
      const sliced = sliceWithMeta(data[key], 5, projectTopItem);
      out[key] = sliced.items;
      if (sliced.truncated) out[`_omitted_${key}`] = sliced.omitted;
    }
  }
  return out;
}

function recursiveCompact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[nested]";
  if (typeof value === "string") return truncateString(value, FALLBACK_STRING_MAX_CHARS);
  if (Array.isArray(value)) {
    const mapped = value
      .slice(0, FALLBACK_ARRAY_MAX_ITEMS)
      .map((entry) => recursiveCompact(entry, depth + 1));
    if (value.length > FALLBACK_ARRAY_MAX_ITEMS) {
      return {
        items: mapped,
        _truncated_items: value.length - FALLBACK_ARRAY_MAX_ITEMS,
      };
    }
    return mapped;
  }
  if (isRecord(value)) {
    const out: JsonRecord = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = recursiveCompact(v, depth + 1);
    }
    return out;
  }
  return value;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return String(value);
  }
}

const LIST_STRING_SHRINK_LIMITS = [120, 90, 64, 44, 32, 24] as const;
const LIST_SLICE_STRING_LIMIT = LIST_STRING_SHRINK_LIMITS[LIST_STRING_SHRINK_LIMITS.length - 1];

function truncateStringsDeep(value: unknown, maxChars: number): unknown {
  if (typeof value === "string") return truncateString(value, maxChars);
  if (Array.isArray(value)) {
    return value.map((entry) => truncateStringsDeep(entry, maxChars));
  }
  if (isRecord(value)) {
    const out: JsonRecord = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = truncateStringsDeep(entry, maxChars);
    }
    return out;
  }
  return value;
}

function pruneNullishDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => pruneNullishDeep(entry));
  if (isRecord(value)) {
    const out: JsonRecord = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === null || entry === undefined) continue;
      out[key] = pruneNullishDeep(entry);
    }
    return out;
  }
  return value;
}

/**
 * Keeps list tool outputs as valid, structured JSON when they exceed the
 * context budget. It first drops null placeholders and shortens long prose
 * fields so every item can stay visible, then falls back to a structured item
 * prefix with pagination metadata instead of cutting the raw JSON string
 * mid-object.
 */
function fitStructuredListToBudget(
  projected: JsonRecord,
  maxChars: number,
): JsonRecord | null {
  const rawItems = projected.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) return null;

  const pruned = pruneNullishDeep(projected);
  const prunedRecord = isRecord(pruned) ? pruned : projected;
  const prunedItems = Array.isArray(prunedRecord.items) ? prunedRecord.items : rawItems;
  if (safeStringify(prunedRecord).length <= maxChars) return prunedRecord;

  const base: JsonRecord = {};
  for (const [key, value] of Object.entries(prunedRecord)) {
    if (key !== "items") base[key] = value;
  }

  for (const limit of LIST_STRING_SHRINK_LIMITS) {
    const candidate: JsonRecord = {
      ...base,
      items: prunedItems.map((item) => truncateStringsDeep(item, limit)),
    };
    if (safeStringify(candidate).length <= maxChars) return candidate;
  }

  const existingOmitted =
    typeof prunedRecord._omitted_items === "number" &&
    Number.isFinite(prunedRecord._omitted_items)
      ? Math.max(0, Math.floor(prunedRecord._omitted_items))
      : 0;
  const offset =
    typeof prunedRecord.offset === "number" && Number.isFinite(prunedRecord.offset)
      ? Math.floor(prunedRecord.offset)
      : null;
  const baseWithoutPaging: JsonRecord = {};
  for (const [key, value] of Object.entries(prunedRecord)) {
    if (
      key === "items" ||
      key === "_truncated" ||
      key === "_omitted_items" ||
      key === "_next_offset" ||
      key === "_hint"
    ) {
      continue;
    }
    baseWithoutPaging[key] = value;
  }
  const preparedItems = prunedItems.map((item) =>
    truncateStringsDeep(item, LIST_SLICE_STRING_LIMIT),
  );
  const buildSliced = (count: number): JsonRecord => ({
    ...baseWithoutPaging,
    items: preparedItems.slice(0, count),
    _truncated: true,
    _omitted_items: existingOmitted + (prunedItems.length - count),
    ...(offset !== null ? { _next_offset: offset + count } : {}),
    _hint: "Output trimmed to fit context budget; pass offset/limit to inspect the remaining items.",
  });

  let low = 1;
  let high = prunedItems.length;
  let best: JsonRecord | null = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = buildSliced(mid);
    if (safeStringify(candidate).length <= maxChars) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/**
 * Projects a tool's raw API response down to high-signal fields for the LLM and
 * enforces a hard serialized character budget so context never explodes.
 */
export function compactToolOutput(
  toolName: string,
  rawOutput: unknown,
  maxChars = DEFAULT_MAX_TOOL_OUTPUT_CHARS,
): unknown {
  if (rawOutput === null || rawOutput === undefined) return rawOutput;

  if (isRecord(rawOutput) && rawOutput.ok === false) {
    const errOut: JsonRecord = pick(rawOutput, ["ok", "error", "status", "message"]);
    if (rawOutput.details !== undefined) {
      const serializedDetails = safeStringify(rawOutput.details);
      errOut.details =
        serializedDetails.length <= MAX_ERROR_DETAILS_CHARS
          ? rawOutput.details
          : `${serializedDetails.slice(0, MAX_ERROR_DETAILS_CHARS)}…`;
    }
    return errOut;
  }

  let projected: unknown = rawOutput;
  if (isRecord(rawOutput)) {
    switch (toolName) {
      case "list_clusters":
        projected = projectListClusters(rawOutput);
        break;
      case "get_overview_summary":
        projected = projectOverviewSummary(rawOutput);
        break;
      case "list_approval_inbox":
        projected = projectApprovalInbox(rawOutput);
        break;
      case "get_query_metrics":
        projected = projectQueryMetrics(rawOutput);
        break;
      case "list_eval_rounds":
        projected = projectListItems(rawOutput, [
          "id",
          "round_id",
          "project_id",
          "name",
          "mode",
          "status",
          "env",
          "query_count",
          "summary",
          "created_at",
          "updated_at",
        ]);
        break;
      case "list_rulesets":
        projected = projectListItems(rawOutput, [
          "id",
          "ruleset_id",
          "project_id",
          "name",
          "slug",
          "status",
          "active_version",
          "rule_count",
          "updated_at",
        ]);
        break;
      case "list_experiment_metrics":
        projected = projectListItems(rawOutput, [
          "id",
          "metric_key",
          "name",
          "source_kind",
          "capability_scope",
          "category",
          "stat_type",
          "unit_scope",
          "direction",
          "value_format",
          "is_default_guardrail",
          "default_guardrail_config",
          "is_archived",
        ]);
        break;
      case "list_experiments":
        projected = projectListItems(rawOutput, [
          "id",
          "experiment_id",
          "project_id",
          "layer_id",
          "name",
          "status",
          "traffic_percent",
          "guardrail_status",
          "ruleset_version",
          "updated_at",
        ]);
        break;
      case "list_change_requests":
        projected = projectListItems(rawOutput, [
          "id",
          "project_id",
          "kind",
          "status",
          "title",
          "submitted_by",
          "created_at",
          "updated_at",
        ]);
        break;
      case "list_projects":
        projected = projectListItems(rawOutput, [
          "id",
          "slug",
          "name",
          "status",
          "is_default",
          "approval_policy",
        ]);
        break;
      case "list_ranking_models":
        projected = projectListItems(rawOutput, [
          "id",
          "project_id",
          "name",
          "slug",
          "source_type",
          "framework",
          "objective_preset",
          "active_version_id",
          "updated_at",
        ]);
        break;
      case "list_ranking_endpoints":
        projected = projectListItems(rawOutput, [
          "id",
          "project_id",
          "name",
          "slug",
          "stage_kind",
          "provider_mode",
          "status",
          "last_health_status",
          "last_latency_ms",
          "failure_policy",
          "bound_model_id",
          "bound_version_id",
          "updated_at",
        ]);
        break;
      case "list_query_sets":
        projected = projectQuerySets(rawOutput);
        break;
      case "get_eval_round":
        projected = projectEvalRound(rawOutput);
        break;
      case "preview_sandbox":
        projected = projectPreviewSandbox(rawOutput);
        break;
      case "get_personalization_status":
      case "preview_personalized_serp":
        projected = rawOutput;
        break;
      case "list_eval_personas":
      case "generate_eval_personas":
        projected = projectListItems(rawOutput, [
          "id",
          "name",
          "description",
          "cohort",
          "source",
          "profile",
        ]);
        break;
      case "get_ai_answer_resolution_metrics":
      case "compare_ai_answer_sandbox":
      case "run_ai_answer_eval_round":
        projected = rawOutput;
        break;
      case "list_ai_answer_versions":
        projected = projectListItems(rawOutput, [
          "id",
          "slug",
          "name",
          "active_version",
          "versions",
        ]);
        break;
    }
  }

  const serialized = safeStringify(projected);
  if (serialized.length <= maxChars) return projected;

  const compacted = recursiveCompact(projected);
  const compactedSerialized = safeStringify(compacted);
  if (compactedSerialized.length <= maxChars) return compacted;

  if (isRecord(projected)) {
    const fittedList = fitStructuredListToBudget(projected, maxChars);
    if (fittedList) return fittedList;
  }

  const hint =
    "Tool output exceeded context budget. Narrow filters (e.g. query, status, smaller limit) to inspect specific items.";
  const baseOverhead = safeStringify({
    _truncated: true,
    _original_chars: serialized.length,
    _hint: hint,
    preview: "",
  }).length;
  let previewLen = Math.max(0, Math.min(compactedSerialized.length, maxChars - baseOverhead));
  let result: JsonRecord = {
    _truncated: true,
    _original_chars: serialized.length,
    _hint: hint,
    preview: compactedSerialized.slice(0, previewLen),
  };
  // JSON escaping of quotes/backslashes inside `preview` expands its serialized length.
  while (previewLen > 0 && safeStringify(result).length > maxChars) {
    const overshoot = safeStringify(result).length - maxChars;
    previewLen = Math.max(0, previewLen - Math.max(32, Math.ceil(overshoot)));
    result = {
      _truncated: true,
      _original_chars: serialized.length,
      _hint: hint,
      preview: compactedSerialized.slice(0, previewLen),
    };
  }
  return result;
}
