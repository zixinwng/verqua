import { apiRequest, type EvalGoldLabel, type QuerySetItem } from "../client";

export type QuerySetProfileStratumKey =
  | "head"
  | "mid"
  | "tail"
  | "zero_result"
  | "unknown";

export interface QuerySetProfileStratum {
  key: QuerySetProfileStratumKey;
  count: number;
  ratio: number;
  samples: string[];
}

export interface QuerySetProfileBucket {
  key: string;
  count: number;
  ratio: number;
}

export interface QuerySetProfile {
  query_set_id: string;
  total_queries: number;
  pv_known_count: number;
  pv_coverage_ratio: number;
  total_daily_pv: number;
  library_daily_pv: number | null;
  traffic_share: number | null;
  strata: QuerySetProfileStratum[];
  categories: QuerySetProfileBucket[];
  category_count: number;
  query_types: QuerySetProfileBucket[];
  missing: {
    pv: number;
    category: number;
    stratum: number;
    query_type: number;
  };
}

export type StandardCandidateSource =
  | "arbitration"
  | "human_consistent"
  | "llm_high"
  | "llm_low";

export interface StandardBankCandidate {
  item_row_id: string;
  round_id: string;
  round_name: string;
  query_id: string;
  query: string;
  item_id: string;
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  rank: number;
  grade: number;
  reason: string | null;
  confidence: number | null;
  source: string;
  candidate_source: StandardCandidateSource;
  symptom_tags: string[];
  already_standard: boolean;
}

export interface StandardBankCandidateCounts {
  total: number;
  by_source: Record<StandardCandidateSource, number>;
  by_grade: Record<string, number>;
  with_symptom_tags: number;
}

export interface StandardBankCandidatesResult {
  round_id: string;
  total: number;
  counts: StandardBankCandidateCounts;
  items: StandardBankCandidate[];
}

export interface ProductLookupResult {
  found: boolean;
  source: "round_snapshot" | "gold_label" | "connector" | null;
  item_id: string;
  title: string | null;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: unknown;
  query: string | null;
}

export interface StandardBankPromoteItem {
  item_row_id: string;
  grade?: number;
  rationale?: string | null;
  symptom_tags?: string[];
}

const KNOWN_QUERY_TYPES = new Set(["brand", "category", "attribute", "scenario"]);

function seg(value: string): string {
  return encodeURIComponent(value);
}

function roundRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10000) / 10000;
}

function fallbackStratum(item: QuerySetItem): QuerySetProfileStratumKey {
  const declared = (item.stratum ?? "").trim().toLowerCase();
  if (declared === "head" || declared === "mid" || declared === "tail" || declared === "zero_result") {
    return declared;
  }
  if (declared === "torso") return "mid";
  const tags = (item.tags ?? []).map((tag) => tag.trim().toLowerCase());
  if (tags.includes("zero_result") || tags.includes("zero-result")) return "zero_result";
  if (item.daily_pv === null || item.daily_pv === undefined) return "unknown";
  if (item.daily_pv <= 0) return "zero_result";
  if (item.daily_pv >= 2000) return "head";
  if (item.daily_pv >= 500) return "mid";
  return "tail";
}

function fallbackQueryType(item: QuerySetItem): string | null {
  for (const tag of item.tags ?? []) {
    const normalized = tag.trim().toLowerCase();
    if (KNOWN_QUERY_TYPES.has(normalized)) return normalized;
    if (normalized.startsWith("query_type:")) {
      const value = normalized.slice("query_type:".length).trim();
      if (value) return value;
    }
  }
  return null;
}

/** Client-side approximation used only when the profile endpoint is unavailable. */
export function buildLocalQuerySetProfile(
  querySetId: string,
  items: QuerySetItem[],
): QuerySetProfile {
  const total = items.length;
  const ratio = (count: number) => (total > 0 ? roundRatio(count / total) : 0);
  const strataMap = new Map<QuerySetProfileStratumKey, QuerySetProfileStratum>([
    ["head", { key: "head", count: 0, ratio: 0, samples: [] }],
    ["mid", { key: "mid", count: 0, ratio: 0, samples: [] }],
    ["tail", { key: "tail", count: 0, ratio: 0, samples: [] }],
    ["zero_result", { key: "zero_result", count: 0, ratio: 0, samples: [] }],
    ["unknown", { key: "unknown", count: 0, ratio: 0, samples: [] }],
  ]);
  const categories = new Map<string, number>();
  const types = new Map<string, number>();
  const missing = { pv: 0, category: 0, stratum: 0, query_type: 0 };
  let pvKnownCount = 0;
  let totalDailyPv = 0;
  for (const item of items) {
    const dailyPv =
      item.daily_pv === null || item.daily_pv === undefined ? null : Number(item.daily_pv);
    if (dailyPv === null || !Number.isFinite(dailyPv)) {
      missing.pv += 1;
    } else {
      pvKnownCount += 1;
      totalDailyPv += dailyPv;
    }
    if (!item.stratum) missing.stratum += 1;
    const key = fallbackStratum(item);
    const bucket = strataMap.get(key)!;
    bucket.count += 1;
    if (bucket.samples.length < 3 && item.query && !bucket.samples.includes(item.query)) {
      bucket.samples.push(item.query);
    }
    const category = item.category?.trim();
    if (category) categories.set(category, (categories.get(category) ?? 0) + 1);
    else missing.category += 1;
    const type = fallbackQueryType(item);
    if (type) types.set(type, (types.get(type) ?? 0) + 1);
    else {
      missing.query_type += 1;
      types.set("unknown", (types.get("unknown") ?? 0) + 1);
    }
  }
  const strata = (["head", "mid", "tail", "zero_result"] as const).map((key) => {
    const bucket = strataMap.get(key)!;
    return { ...bucket, ratio: ratio(bucket.count) };
  });
  const unknown = strataMap.get("unknown")!;
  if (unknown.count > 0) {
    strata.push({ ...unknown, ratio: ratio(unknown.count) });
  }
  const toBuckets = (map: Map<string, number>, limit?: number): QuerySetProfileBucket[] => {
    const list = [...map.entries()]
      .map(([key, count]) => ({ key, count, ratio: ratio(count) }))
      .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));
    return limit !== undefined ? list.slice(0, limit) : list;
  };
  return {
    query_set_id: querySetId,
    total_queries: total,
    pv_known_count: pvKnownCount,
    pv_coverage_ratio: ratio(pvKnownCount),
    total_daily_pv: Math.round(totalDailyPv * 100) / 100,
    library_daily_pv: null,
    traffic_share: null,
    strata,
    categories: toBuckets(categories, 5),
    category_count: categories.size,
    query_types: toBuckets(types),
    missing,
  };
}

export function isQuerySetProfile(value: unknown): value is QuerySetProfile {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.total_queries === "number" &&
    Array.isArray(record.strata) &&
    Array.isArray(record.categories) &&
    Array.isArray(record.query_types)
  );
}

export const evalUxApi = {
  getQuerySetProfile(projectId: string, querySetId: string) {
    return apiRequest<QuerySetProfile>(
      `/api/eval/projects/${seg(projectId)}/query-sets/${seg(querySetId)}/profile`,
    );
  },
  listStandardBankCandidates(
    projectId: string,
    query: {
      round_id: string;
      source?: string;
      grade?: number;
      has_symptom_tags?: boolean;
      q?: string;
    },
  ) {
    return apiRequest<StandardBankCandidatesResult>(
      `/api/eval/projects/${seg(projectId)}/standard-bank/candidates`,
      {
        query: {
          round_id: query.round_id,
          source: query.source,
          grade: query.grade,
          has_symptom_tags: query.has_symptom_tags,
          q: query.q,
        },
      },
    );
  },
  promoteStandardBankCandidates(
    projectId: string,
    body: { items: StandardBankPromoteItem[] },
  ) {
    return apiRequest<{ upserted: number; items: EvalGoldLabel[] }>(
      `/api/eval/projects/${seg(projectId)}/standard-bank/promote`,
      { method: "POST", body },
    );
  },
  bulkPromoteGoldLabels(projectId: string, ids: string[]) {
    return apiRequest<{ promoted: number; items: EvalGoldLabel[] }>(
      `/api/eval/projects/${seg(projectId)}/gold-labels/bulk-promote`,
      { method: "POST", body: { ids } },
    );
  },
  lookupProductMetadata(
    projectId: string,
    query: { item_id: string; query?: string },
  ) {
    return apiRequest<ProductLookupResult>(
      `/api/eval/projects/${seg(projectId)}/products/lookup`,
      { query: { item_id: query.item_id, query: query.query } },
    );
  },
};
