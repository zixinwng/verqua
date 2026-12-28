import type {
  ItemMetricsInput,
  ItemMetricsItem,
  ItemMetricsResult,
} from "@verqua/shared";
import { TEL_DEFAULT_ENV } from "./db/schema.shared.js";
import { TelemetryError } from "./errors.js";
import type { TelItemDailyStatsRow, TelemetryRuntime } from "./model.js";

/** Inverse propensity weight exponent for rank debiasing (matches ranking IPW). */
export const ITEM_CTR_RANK_EXPONENT = 0.7;
/** Fallback Bayesian prior mean when the project window has no item data. */
export const ITEM_CTR_DEFAULT_PRIOR = 0.05;
/** Default number of pseudo-exposures in the Beta prior. */
export const ITEM_CTR_DEFAULT_PRIOR_STRENGTH = 50;
export const ITEM_CTR_7D_DAYS = 7;
export const ITEM_CTR_30D_DAYS = 30;
export const QUERY_ITEM_CTR_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 10_000;
const MAX_LIMIT = 50_000;

export function ipwWeightForRank(
  rank: number | null | undefined,
  exponent = ITEM_CTR_RANK_EXPONENT,
): number {
  if (typeof rank !== "number" || !Number.isFinite(rank) || rank <= 0) return 1;
  return Math.pow(rank, exponent);
}

export interface SmoothedItemCtr {
  raw_ctr: number | null;
  ipw_ctr: number | null;
  ctr: number | null;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * Bayesian-smoothed, IPW-debiased CTR: `(weightedClicks + m * prior) /
 * (weightedImpressions + m)` where `m` is the prior strength. Weighted counts
 * use inverse rank propensity `rank^0.7` to counter position bias.
 */
export function smoothItemCtr(input: {
  clicks: number;
  impressions: number;
  weightedClicks?: number;
  weightedImpressions?: number;
  priorCtr?: number;
  priorStrength?: number;
}): SmoothedItemCtr {
  const impressions = Number.isFinite(input.impressions) ? Math.max(0, input.impressions) : 0;
  const clicks = Number.isFinite(input.clicks) ? Math.max(0, input.clicks) : 0;
  const weightedImpressions =
    typeof input.weightedImpressions === "number" &&
    Number.isFinite(input.weightedImpressions) &&
    input.weightedImpressions > 0
      ? input.weightedImpressions
      : impressions;
  const weightedClicks =
    typeof input.weightedClicks === "number" &&
    Number.isFinite(input.weightedClicks) &&
    input.weightedClicks > 0
      ? input.weightedClicks
      : clicks;
  if (impressions <= 0 && weightedImpressions <= 0) {
    return { raw_ctr: null, ipw_ctr: null, ctr: null };
  }
  const rawCtr = impressions > 0 ? clicks / impressions : null;
  const ipwCtr = weightedImpressions > 0 ? weightedClicks / weightedImpressions : null;
  const prior =
    typeof input.priorCtr === "number" && Number.isFinite(input.priorCtr)
      ? clamp01(input.priorCtr)
      : ITEM_CTR_DEFAULT_PRIOR;
  const strength =
    typeof input.priorStrength === "number" &&
    Number.isFinite(input.priorStrength) &&
    input.priorStrength >= 0
      ? input.priorStrength
      : ITEM_CTR_DEFAULT_PRIOR_STRENGTH;
  const smoothed =
    weightedImpressions > 0
      ? (weightedClicks + strength * prior) / (weightedImpressions + strength)
      : null;
  return { raw_ctr: rawCtr, ipw_ctr: ipwCtr, ctr: smoothed };
}

export function normalizeItemMetricsWindow(from: string, to: string): {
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

/** UTC day window that includes today and the previous `days - 1` days. */
export function itemMetricsDayWindow(
  now: Date,
  days: number,
): { from: string; to: string; days: number; granularity: "day" } {
  const normalizedDays = Math.max(1, Math.min(90, Math.trunc(days)));
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const from = new Date(todayMs - (normalizedDays - 1) * DAY_MS).toISOString();
  const to = new Date(todayMs + DAY_MS).toISOString();
  return { from, to, days: normalizedDays, granularity: "day" };
}

function uniqueStrings(values: string[] | undefined): string[] {
  const out: string[] = [];
  for (const raw of values ?? []) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

async function resolvePriorCtr(
  runtime: TelemetryRuntime,
  input: {
    tenantId: string;
    projectId: string;
    env: string;
    source?: string;
    fromIso: string;
    toIso: string;
    priorCtr?: number;
  },
): Promise<number> {
  if (
    typeof input.priorCtr === "number" &&
    Number.isFinite(input.priorCtr)
  ) {
    return clamp01(input.priorCtr);
  }
  const baseClauses = [
    "tenant_id = ?",
    "project_id = ?",
    "env = ?",
    "bucket_start >= ?",
    "bucket_start < ?",
  ];
  const baseParams: unknown[] = [
    input.tenantId,
    input.projectId,
    input.env,
    input.fromIso,
    input.toIso,
  ];
  if (input.source) {
    baseClauses.push("source = ?");
    baseParams.push(input.source);
  }
  const aggregate = async (
    extraClause?: string,
  ): Promise<{ weightedImpressions: number; weightedClicks: number; impressions: number; clicks: number }> => {
    const clauses = [...baseClauses];
    if (extraClause) clauses.push(extraClause);
    const row = await runtime.db.get<{
      weighted_impressions: number | null;
      weighted_clicks: number | null;
      impressions: number | null;
      clicks: number | null;
    }>(
      `SELECT
         COALESCE(SUM(impression_weight), 0) AS weighted_impressions,
         COALESCE(SUM(click_weight), 0) AS weighted_clicks,
         COALESCE(SUM(viewable_impressions), 0) AS impressions,
         COALESCE(SUM(clicks), 0) AS clicks
       FROM tel_item_daily_stats
       WHERE ${clauses.join(" AND ")}`,
      baseParams,
    );
    return {
      weightedImpressions: Number(row?.weighted_impressions ?? 0),
      weightedClicks: Number(row?.weighted_clicks ?? 0),
      impressions: Number(row?.impressions ?? 0),
      clicks: Number(row?.clicks ?? 0),
    };
  };

  // Prefer item-level aggregate rows to avoid double counting query-item rows.
  const itemAggregate = await aggregate("query_hash = ''");
  if (itemAggregate.weightedImpressions > 0) {
    return clamp01(itemAggregate.weightedClicks / itemAggregate.weightedImpressions);
  }
  if (itemAggregate.impressions > 0) {
    return clamp01(itemAggregate.clicks / itemAggregate.impressions);
  }
  // Fallback for projects that only have query-item rows.
  const queryItems = await aggregate("query_hash <> ''");
  if (queryItems.weightedImpressions > 0) {
    return clamp01(queryItems.weightedClicks / queryItems.weightedImpressions);
  }
  if (queryItems.impressions > 0) {
    return clamp01(queryItems.clicks / queryItems.impressions);
  }
  return ITEM_CTR_DEFAULT_PRIOR;
}

interface GroupedRow {
  itemId: string;
  queryHash: string;
  viewableImpressions: number;
  clicks: number;
  conversions: number;
  rankSum: number;
  rankCount: number;
  impressionWeight: number;
  clickWeight: number;
  sources: Set<string>;
  updatedAt: string | null;
}

export async function queryItemMetrics(
  runtime: TelemetryRuntime,
  input: ItemMetricsInput,
): Promise<ItemMetricsResult> {
  const { fromIso, toIso } = normalizeItemMetricsWindow(input.from, input.to);
  const env = input.env?.trim() || TEL_DEFAULT_ENV;
  const priorStrength =
    typeof input.priorStrength === "number" &&
    Number.isFinite(input.priorStrength) &&
    input.priorStrength >= 0
      ? input.priorStrength
      : ITEM_CTR_DEFAULT_PRIOR_STRENGTH;
  const limit =
    typeof input.limit === "number" && Number.isFinite(input.limit)
      ? Math.max(1, Math.min(MAX_LIMIT, Math.trunc(input.limit)))
      : DEFAULT_LIMIT;

  const itemIds = uniqueStrings(input.itemIds);
  const queryHashes = uniqueStrings(input.queryHashes);
  const includeQueryItems = input.includeQueryItems !== false;
  const hasQueryFilter = queryHashes.length > 0;
  const includeItems =
    input.includeItemAggregate ?? (!hasQueryFilter || !includeQueryItems);

  const priorCtr = await resolvePriorCtr(runtime, {
    tenantId: input.tenantId,
    projectId: input.projectId,
    env,
    ...(input.source ? { source: input.source } : {}),
    fromIso,
    toIso,
    ...(input.priorCtr !== undefined ? { priorCtr: input.priorCtr } : {}),
  });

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
  if (itemIds.length > 0) {
    clauses.push(`item_id IN (${placeholders(itemIds.length)})`);
    params.push(...itemIds);
  }
  if (!includeQueryItems) {
    clauses.push("query_hash = ''");
  } else if (!includeItems) {
    if (hasQueryFilter) {
      clauses.push(`query_hash IN (${placeholders(queryHashes.length)})`);
      params.push(...queryHashes);
    } else {
      clauses.push("query_hash <> ''");
    }
  } else if (hasQueryFilter) {
    clauses.push(`(query_hash = '' OR query_hash IN (${placeholders(queryHashes.length)}))`);
    params.push(...queryHashes);
  }

  const rows =
    includeItems || includeQueryItems
      ? await runtime.db.all<TelItemDailyStatsRow>(
          `SELECT * FROM tel_item_daily_stats
           WHERE ${clauses.join(" AND ")}
           ORDER BY item_id ASC, query_hash ASC, bucket_start ASC, source ASC
           LIMIT ?`,
          [...params, limit],
        )
      : [];

  const groups = new Map<string, GroupedRow>();
  for (const row of rows) {
    const key = `${row.item_id}\u0000${row.query_hash}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        itemId: row.item_id,
        queryHash: row.query_hash,
        viewableImpressions: 0,
        clicks: 0,
        conversions: 0,
        rankSum: 0,
        rankCount: 0,
        impressionWeight: 0,
        clickWeight: 0,
        sources: new Set<string>(),
        updatedAt: null,
      };
      groups.set(key, group);
    }
    group.viewableImpressions += Number(row.viewable_impressions ?? 0);
    group.clicks += Number(row.clicks ?? 0);
    group.conversions += Number(row.conversions ?? 0);
    group.rankSum += Number(row.rank_sum ?? 0);
    group.rankCount += Number(row.rank_count ?? 0);
    group.impressionWeight += Number(row.impression_weight ?? 0);
    group.clickWeight += Number(row.click_weight ?? 0);
    if (row.source) group.sources.add(row.source);
    if (
      row.updated_at &&
      (group.updatedAt === null || row.updated_at > group.updatedAt)
    ) {
      group.updatedAt = row.updated_at;
    }
  }

  const items: ItemMetricsItem[] = [];
  for (const group of groups.values()) {
    const ctr = smoothItemCtr({
      clicks: group.clicks,
      impressions: group.viewableImpressions,
      weightedClicks: group.clickWeight,
      weightedImpressions: group.impressionWeight,
      priorCtr,
      priorStrength,
    });
    items.push({
      item_id: group.itemId,
      query_hash: group.queryHash === "" ? null : group.queryHash,
      known: true,
      viewable_impressions: group.viewableImpressions,
      clicks: group.clicks,
      conversions: group.conversions,
      avg_rank: group.rankCount > 0 ? group.rankSum / group.rankCount : null,
      raw_ctr: ctr.raw_ctr,
      ipw_ctr: ctr.ipw_ctr,
      ctr: ctr.ctr,
      sources: [...group.sources].sort(),
      updated_at: group.updatedAt,
    });
  }

  if (includeItems && !hasQueryFilter && itemIds.length > 0) {
    const presentItems = new Set(
      items.filter((item) => item.query_hash === null).map((item) => item.item_id),
    );
    for (const itemId of itemIds) {
      if (presentItems.has(itemId)) continue;
      items.push({
        item_id: itemId,
        query_hash: null,
        known: false,
        viewable_impressions: null,
        clicks: null,
        conversions: null,
        avg_rank: null,
        raw_ctr: null,
        ipw_ctr: null,
        ctr: null,
        sources: [],
        updated_at: null,
      });
    }
  }

  items.sort((a, b) => {
    if (a.item_id !== b.item_id) return a.item_id < b.item_id ? -1 : 1;
    if (a.query_hash === b.query_hash) return 0;
    if (a.query_hash === null) return -1;
    if (b.query_hash === null) return 1;
    return a.query_hash < b.query_hash ? -1 : 1;
  });

  return {
    from: fromIso,
    to: toIso,
    granularity: "day",
    prior_ctr: priorCtr,
    prior_strength: priorStrength,
    items,
  };
}

export interface ItemCtrFeatureInput {
  tenantId: string;
  projectId: string;
  now?: Date;
  env?: string;
  source?: string;
  priorCtr?: number;
  priorStrength?: number;
  ctr7dDays?: number;
  ctr30dDays?: number;
  queryItemDays?: number;
  limit?: number;
}

export interface ItemCtrFeatureWindow {
  from: string;
  to: string;
  days: number;
}

export interface ItemCtrFeatureResult {
  generated_at: string;
  prior_ctr: number;
  windows: {
    ctr_7d: ItemCtrFeatureWindow;
    ctr_30d: ItemCtrFeatureWindow;
    query_item_ctr: ItemCtrFeatureWindow;
  };
  item_features: Map<string, { ctr_7d: number | null; ctr_30d: number | null }>;
  query_item_features: Map<string, { query_item_ctr: number | null }>;
}

export function itemQueryFeatureKey(queryHash: string, itemId: string): string {
  return `${queryHash}\u0000${itemId}`;
}

/**
 * Computes the item-level CTR feature payload consumed by ranking datasets:
 * `ctr_7d`, `ctr_30d` (item level across queries) and `query_item_ctr`
 * (query-item pair over 30 days).
 */
export async function loadItemCtrFeatures(
  runtime: TelemetryRuntime,
  input: ItemCtrFeatureInput,
): Promise<ItemCtrFeatureResult> {
  const now = input.now ?? (runtime.now ? runtime.now() : new Date());
  const w7 = itemMetricsDayWindow(now, input.ctr7dDays ?? ITEM_CTR_7D_DAYS);
  const w30 = itemMetricsDayWindow(now, input.ctr30dDays ?? ITEM_CTR_30D_DAYS);
  const wQuery = itemMetricsDayWindow(now, input.queryItemDays ?? QUERY_ITEM_CTR_DAYS);
  const common = {
    tenantId: input.tenantId,
    projectId: input.projectId,
    ...(input.env ? { env: input.env } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.priorCtr !== undefined ? { priorCtr: input.priorCtr } : {}),
    ...(input.priorStrength !== undefined ? { priorStrength: input.priorStrength } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  };

  const result7d = await queryItemMetrics(runtime, {
    ...common,
    from: w7.from,
    to: w7.to,
    includeItemAggregate: true,
    includeQueryItems: false,
  });
  const result30d = await queryItemMetrics(runtime, {
    ...common,
    from: w30.from,
    to: w30.to,
    includeItemAggregate: true,
    includeQueryItems: true,
  });
  const sameQueryWindow =
    wQuery.from === w30.from && wQuery.to === w30.to;
  const queryResult = sameQueryWindow
    ? result30d
    : await queryItemMetrics(runtime, {
        ...common,
        from: wQuery.from,
        to: wQuery.to,
        includeItemAggregate: false,
        includeQueryItems: true,
      });

  const itemFeatures = new Map<string, { ctr_7d: number | null; ctr_30d: number | null }>();
  const ensureItem = (itemId: string) => {
    let entry = itemFeatures.get(itemId);
    if (!entry) {
      entry = { ctr_7d: null, ctr_30d: null };
      itemFeatures.set(itemId, entry);
    }
    return entry;
  };
  for (const item of result7d.items) {
    if (item.query_hash !== null || !item.known) continue;
    ensureItem(item.item_id).ctr_7d = item.ctr;
  }
  for (const item of result30d.items) {
    if (item.query_hash !== null || !item.known) continue;
    ensureItem(item.item_id).ctr_30d = item.ctr;
  }
  const queryItemFeatures = new Map<string, { query_item_ctr: number | null }>();
  for (const item of queryResult.items) {
    if (item.query_hash === null || !item.known) continue;
    queryItemFeatures.set(itemQueryFeatureKey(item.query_hash, item.item_id), {
      query_item_ctr: item.ctr,
    });
  }

  return {
    generated_at: now.toISOString(),
    prior_ctr: result30d.prior_ctr,
    windows: {
      ctr_7d: { from: w7.from, to: w7.to, days: w7.days },
      ctr_30d: { from: w30.from, to: w30.to, days: w30.days },
      query_item_ctr: { from: wQuery.from, to: wQuery.to, days: wQuery.days },
    },
    item_features: itemFeatures,
    query_item_features: queryItemFeatures,
  };
}
