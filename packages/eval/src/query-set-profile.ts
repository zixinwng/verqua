import type { PlatformDatabase } from "@verqua/platform";
import { EvalError } from "./errors.js";
import { getProject } from "./projects.js";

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

interface QuerySetItemProfileRow {
  query: string;
  query_hash: string;
  category: string | null;
  daily_pv: number | string | null;
  stratum: string | null;
  tags_json: string | null;
}

const KNOWN_QUERY_TYPES = new Set(["brand", "category", "attribute", "scenario"]);

function roundRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10000) / 10000;
}

function parseTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

function normalizeTag(value: string): string {
  return value.trim().toLowerCase();
}

function resolveQueryTypeFromTags(tags: string[]): string | null {
  for (const tag of tags) {
    const normalized = normalizeTag(tag);
    if (KNOWN_QUERY_TYPES.has(normalized)) return normalized;
    if (normalized.startsWith("query_type:")) {
      const value = normalized.slice("query_type:".length).trim();
      if (value) return value;
    }
  }
  return null;
}

function resolveStratum(
  row: QuerySetItemProfileRow,
  dailyPv: number | null,
  tags: string[],
): QuerySetProfileStratumKey | null {
  const declared = normalizeTag(row.stratum ?? "");
  if (declared === "head" || declared === "mid" || declared === "tail" || declared === "zero_result") {
    return declared;
  }
  if (declared === "torso") return "mid";
  if (declared === "zero-result" || declared === "zeroresult") return "zero_result";
  if (tags.some((tag) => normalizeTag(tag) === "zero_result" || normalizeTag(tag) === "zero-result")) {
    return "zero_result";
  }
  if (dailyPv === null) return null;
  if (dailyPv <= 0) return "zero_result";
  if (dailyPv >= 2000) return "head";
  if (dailyPv >= 500) return "mid";
  return "tail";
}

export async function getQuerySetProfile(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  querySetId: string,
): Promise<QuerySetProfile> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");
  const querySet = await db.get<{ id: string; project_id: string }>(
    "SELECT id, project_id FROM query_sets WHERE id = ? AND tenant_id = ?",
    [querySetId, tenantId],
  );
  if (!querySet) throw new EvalError(404, "query_set_not_found");
  if (querySet.project_id !== project.id) {
    throw new EvalError(
      400,
      "cross_project_operation_forbidden",
      "query set belongs to another project",
    );
  }
  const rows = await db.all<QuerySetItemProfileRow>(
    `SELECT query, query_hash, category, daily_pv, stratum, tags_json
     FROM query_set_items
     WHERE tenant_id = ? AND query_set_id = ?
     ORDER BY created_at ASC, id ASC`,
    [tenantId, querySet.id],
  );

  const queryTypeRows = await db.all<{ query_hash: string; query_type: string | null }>(
    "SELECT query_hash, query_type FROM eval_queries WHERE tenant_id = ? AND project_id = ?",
    [tenantId, project.id],
  );
  const queryTypeByHash = new Map(
    queryTypeRows.map((row) => [row.query_hash, row.query_type]),
  );
  const libraryRow = await db.get<{ total: number | string | null; count: number | string | null }>(
    `SELECT SUM(daily_pv) AS total, COUNT(*) AS count
     FROM eval_queries WHERE tenant_id = ? AND project_id = ? AND daily_pv IS NOT NULL`,
    [tenantId, project.id],
  );
  const libraryCount = Number(libraryRow?.count ?? 0);
  const libraryTotal = Number(libraryRow?.total ?? 0);
  const libraryDailyPv = libraryCount > 0 && Number.isFinite(libraryTotal) && libraryTotal > 0
    ? libraryTotal
    : null;

  type MutableStratum = {
    key: QuerySetProfileStratumKey;
    count: number;
    samples: string[];
  };
  const strataMap = new Map<QuerySetProfileStratumKey, MutableStratum>([
    ["head", { key: "head", count: 0, samples: [] }],
    ["mid", { key: "mid", count: 0, samples: [] }],
    ["tail", { key: "tail", count: 0, samples: [] }],
    ["zero_result", { key: "zero_result", count: 0, samples: [] }],
    ["unknown", { key: "unknown", count: 0, samples: [] }],
  ]);
  const categoryCounts = new Map<string, number>();
  const queryTypeCounts = new Map<string, number>();
  const missing = { pv: 0, category: 0, stratum: 0, query_type: 0 };
  let pvKnownCount = 0;
  let totalDailyPv = 0;

  for (const row of rows) {
    const dailyPv =
      row.daily_pv === null || row.daily_pv === undefined || row.daily_pv === ""
        ? null
        : Number(row.daily_pv);
    const safePv = dailyPv !== null && Number.isFinite(dailyPv) ? dailyPv : null;
    if (safePv === null) {
      missing.pv += 1;
    } else {
      pvKnownCount += 1;
      totalDailyPv += safePv;
    }
    const tags = parseTags(row.tags_json);
    if (!row.stratum) missing.stratum += 1;

    const stratumKey = resolveStratum(row, safePv, tags) ?? "unknown";
    const bucket = strataMap.get(stratumKey)!;
    bucket.count += 1;
    if (bucket.samples.length < 3 && !bucket.samples.includes(row.query)) {
      bucket.samples.push(row.query);
    }

    const category = row.category?.trim() || null;
    if (category) {
      categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
    } else {
      missing.category += 1;
    }

    const queryTypeRaw =
      queryTypeByHash.get(row.query_hash)?.trim() || resolveQueryTypeFromTags(tags);
    if (queryTypeRaw) {
      const normalized = normalizeTag(queryTypeRaw);
      queryTypeCounts.set(normalized, (queryTypeCounts.get(normalized) ?? 0) + 1);
    } else {
      missing.query_type += 1;
      queryTypeCounts.set("unknown", (queryTypeCounts.get("unknown") ?? 0) + 1);
    }
  }

  const total = rows.length;
  const ratio = (count: number) => (total > 0 ? roundRatio(count / total) : 0);
  const strata: QuerySetProfileStratum[] = [];
  for (const key of ["head", "mid", "tail", "zero_result"] as const) {
    const entry = strataMap.get(key)!;
    strata.push({ key, count: entry.count, ratio: ratio(entry.count), samples: entry.samples });
  }
  const unknownBucket = strataMap.get("unknown")!;
  if (unknownBucket.count > 0) {
    strata.push({
      key: "unknown",
      count: unknownBucket.count,
      ratio: ratio(unknownBucket.count),
      samples: unknownBucket.samples,
    });
  }

  const toBuckets = (map: Map<string, number>, limit?: number): QuerySetProfileBucket[] => {
    const list = [...map.entries()]
      .map(([key, count]) => ({ key, count, ratio: ratio(count) }))
      .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));
    return limit !== undefined ? list.slice(0, limit) : list;
  };

  return {
    query_set_id: querySet.id,
    total_queries: total,
    pv_known_count: pvKnownCount,
    pv_coverage_ratio: ratio(pvKnownCount),
    total_daily_pv: Math.round(totalDailyPv * 100) / 100,
    library_daily_pv: libraryDailyPv,
    traffic_share:
      libraryDailyPv && libraryDailyPv > 0
        ? roundRatio(totalDailyPv / libraryDailyPv)
        : null,
    strata,
    categories: toBuckets(categoryCounts, 5),
    category_count: categoryCounts.size,
    query_types: toBuckets(queryTypeCounts),
    missing,
  };
}
