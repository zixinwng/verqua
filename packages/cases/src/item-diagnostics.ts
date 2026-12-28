import type { ItemMetricsItem, MetricsReader } from "@verqua/shared";
import type { MetricsWindow } from "./metrics.js";

/** Default "high viewable exposure" threshold from the product memo. */
export const OCCUPYING_ITEM_MIN_IMPRESSIONS = 500;
/** Default "very low click-through" threshold (< 1%). */
export const OCCUPYING_ITEM_MAX_CTR = 0.01;
/** Default "occupies top slots" average-rank threshold. */
export const OCCUPYING_ITEM_MAX_AVG_RANK = 3;
export const OCCUPYING_ITEM_DEFAULT_LIMIT = 10;

export interface OccupyingItemThresholds {
  min_viewable_impressions: number;
  max_ctr: number;
  max_avg_rank: number;
}

export function defaultOccupyingItemThresholds(): OccupyingItemThresholds {
  return {
    min_viewable_impressions: OCCUPYING_ITEM_MIN_IMPRESSIONS,
    max_ctr: OCCUPYING_ITEM_MAX_CTR,
    max_avg_rank: OCCUPYING_ITEM_MAX_AVG_RANK,
  };
}

export interface OccupyingItemDiagnostic {
  item_id: string;
  query_hash: string;
  query: string | null;
  viewable_impressions: number;
  clicks: number;
  /** Observed click-through rate on viewable impressions (used for thresholding). */
  ctr: number;
  /** Bayesian-smoothed, rank-debiased CTR for context. */
  smoothed_ctr: number | null;
  avg_rank: number | null;
  sources: string[];
  updated_at: string | null;
}

export interface OccupyingItemsDiagnostic {
  known: boolean;
  thresholds: OccupyingItemThresholds;
  items: OccupyingItemDiagnostic[];
  /** Query hashes that had at least one query-item metric row in the window. */
  query_hashes_with_data: string[];
}

function toDiagnostic(
  item: ItemMetricsItem,
  query: string | null,
  thresholds: OccupyingItemThresholds,
): OccupyingItemDiagnostic | null {
  if (!item.known || !item.query_hash) return null;
  if (
    typeof item.viewable_impressions !== "number" ||
    item.viewable_impressions < thresholds.min_viewable_impressions
  ) {
    return null;
  }
  if (typeof item.clicks !== "number") return null;
  if (typeof item.raw_ctr !== "number" || item.raw_ctr >= thresholds.max_ctr) return null;
  if (typeof item.avg_rank !== "number" || item.avg_rank > thresholds.max_avg_rank) return null;
  return {
    item_id: item.item_id,
    query_hash: item.query_hash,
    query,
    viewable_impressions: item.viewable_impressions,
    clicks: item.clicks,
    ctr: item.raw_ctr,
    smoothed_ctr: item.ctr,
    avg_rank: item.avg_rank,
    sources: item.sources,
    updated_at: item.updated_at,
  };
}

export async function loadOccupyingItems(
  reader: MetricsReader | undefined,
  input: {
    tenantId: string;
    projectId: string;
    queryHashes: string[];
    window: MetricsWindow;
    queryTextByHash?: Map<string, string | null>;
    thresholds?: Partial<OccupyingItemThresholds>;
    limit?: number;
  },
): Promise<OccupyingItemsDiagnostic> {
  const thresholds: OccupyingItemThresholds = {
    ...defaultOccupyingItemThresholds(),
    ...(input.thresholds ?? {}),
  };
  const queryHashes = [...new Set(input.queryHashes.filter((hash) => Boolean(hash)))];
  if (!reader?.getItemMetrics || queryHashes.length === 0) {
    return { known: false, thresholds, items: [], query_hashes_with_data: [] };
  }
  let result;
  try {
    result = await reader.getItemMetrics({
      tenantId: input.tenantId,
      projectId: input.projectId,
      from: input.window.from,
      to: input.window.to,
      queryHashes,
      includeQueryItems: true,
      includeItemAggregate: false,
      limit: 5000,
    });
  } catch {
    return { known: false, thresholds, items: [], query_hashes_with_data: [] };
  }
  const requestedHashes = new Set(queryHashes);
  const knownItems = result.items.filter(
    (item) =>
      item.known &&
      typeof item.query_hash === "string" &&
      requestedHashes.has(item.query_hash),
  );
  const queryHashesWithData = [
    ...new Set(
      knownItems
        .map((item) => item.query_hash)
        .filter((hash): hash is string => typeof hash === "string" && hash.length > 0),
    ),
  ];
  const items: OccupyingItemDiagnostic[] = [];
  for (const item of knownItems) {
    const diagnostic = toDiagnostic(
      item,
      input.queryTextByHash?.get(item.query_hash ?? "") ?? null,
      thresholds,
    );
    if (diagnostic) items.push(diagnostic);
  }
  items.sort((left, right) => {
    if (left.viewable_impressions !== right.viewable_impressions) {
      return right.viewable_impressions - left.viewable_impressions;
    }
    if (left.ctr !== right.ctr) return left.ctr - right.ctr;
    if ((left.avg_rank ?? 99) !== (right.avg_rank ?? 99)) {
      return (left.avg_rank ?? 99) - (right.avg_rank ?? 99);
    }
    return left.item_id.localeCompare(right.item_id);
  });
  const limit = Math.max(1, input.limit ?? OCCUPYING_ITEM_DEFAULT_LIMIT);
  return {
    known: queryHashesWithData.length > 0,
    thresholds,
    items: items.slice(0, limit),
    query_hashes_with_data: queryHashesWithData,
  };
}
