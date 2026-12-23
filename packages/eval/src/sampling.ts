import type { PlatformDatabase } from "@verqua/platform";
import { EvalError } from "./errors.js";
import { getProject } from "./projects.js";
import type { EvalQueryLibraryRow } from "./queries.js";

export type SamplingMethod = "random" | "stratified" | "pps";

export interface SamplingFilters {
  category?: string | string[];
  query_type?: string | string[];
  q?: string;
  min_pv?: number;
  max_pv?: number;
}

export interface ManualStratumBoundary {
  key: string;
  min_freq: number;
}

export interface SamplingSpec {
  method: SamplingMethod;
  size?: number;
  seed?: number;
  filters?: SamplingFilters;
  strata?: {
    mode: "auto_quantile" | "manual";
    boundaries?: ManualStratumBoundary[];
    quota?: Record<string, number>;
  };
}

export interface SampledQueryItem {
  query_id: string;
  query: string;
  category: string | null;
  daily_pv: number | null;
  stratum: string | null;
  inclusion_prob: number;
}

export interface SamplingStats {
  frameSize: number;
  excludedNullFrequency: number;
  strata: Array<{ key: string; population: number; quota: number }>;
  boundaries?: ManualStratumBoundary[];
}

export interface SamplingResult {
  stats: SamplingStats;
  estimated_size: number;
  sampled: SampledQueryItem[];
  normalized_spec: SamplingSpec & { seed: number };
}

/** Mulberry32 deterministic PRNG (pure TS, Workers-safe). */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

function normalizeMultiFilter(value: string | string[] | undefined): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

async function loadFrame(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  filters: SamplingFilters = {},
): Promise<EvalQueryLibraryRow[]> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");

  const clauses = ["tenant_id = ?", "project_id = ?"];
  const params: unknown[] = [tenantId, project.id];
  const categories = normalizeMultiFilter(filters.category);
  if (categories.length === 1) {
    clauses.push("category = ?");
    params.push(categories[0]);
  } else if (categories.length > 1) {
    clauses.push(`category IN (${categories.map(() => "?").join(", ")})`);
    params.push(...categories);
  }
  const queryTypes = normalizeMultiFilter(filters.query_type);
  if (queryTypes.length === 1) {
    clauses.push("query_type = ?");
    params.push(queryTypes[0]);
  } else if (queryTypes.length > 1) {
    clauses.push(`query_type IN (${queryTypes.map(() => "?").join(", ")})`);
    params.push(...queryTypes);
  }
  if (filters.q && filters.q.trim() !== "") {
    clauses.push("LOWER(text) LIKE ?");
    params.push(`%${filters.q.trim().toLowerCase()}%`);
  }
  if (typeof filters.min_pv === "number" && Number.isFinite(filters.min_pv)) {
    clauses.push("daily_pv IS NOT NULL AND daily_pv >= ?");
    params.push(filters.min_pv);
  }
  if (typeof filters.max_pv === "number" && Number.isFinite(filters.max_pv)) {
    clauses.push("daily_pv IS NOT NULL AND daily_pv <= ?");
    params.push(filters.max_pv);
  }

  const rows = await db.all<EvalQueryLibraryRow>(
    `SELECT id, tenant_id, project_id, text, query_hash, category, query_type, daily_pv, created_at
     FROM eval_queries WHERE ${clauses.join(" AND ")}
     ORDER BY COALESCE(daily_pv, -1) DESC, id ASC`,
    params,
  );
  return rows.map((row) => ({
    ...row,
    daily_pv: row.daily_pv === null ? null : Number(row.daily_pv),
  }));
}

function assignAutoQuantileStrata(rows: EvalQueryLibraryRow[]): {
  buckets: Map<string, EvalQueryLibraryRow[]>;
  excludedNullFrequency: number;
  boundaries: ManualStratumBoundary[];
} {
  const withPv = rows
    .filter((r) => r.daily_pv !== null && r.daily_pv >= 0)
    .sort((a, b) => (b.daily_pv ?? 0) - (a.daily_pv ?? 0) || a.id.localeCompare(b.id));
  const withoutPv = rows.filter((r) => r.daily_pv === null || r.daily_pv < 0);

  const buckets = new Map<string, EvalQueryLibraryRow[]>([
    ["head", []],
    ["mid", []],
    ["tail", []],
  ]);
  if (withoutPv.length > 0) buckets.set("unknown", withoutPv);

  const n = withPv.length;
  const headCut = Math.max(n > 0 ? 1 : 0, Math.ceil(n * 0.2));
  const midCut = Math.max(headCut, Math.ceil(n * 0.5));
  for (let i = 0; i < n; i += 1) {
    if (i < headCut) buckets.get("head")!.push(withPv[i]!);
    else if (i < midCut) buckets.get("mid")!.push(withPv[i]!);
    else buckets.get("tail")!.push(withPv[i]!);
  }

  const boundaries: ManualStratumBoundary[] = [];
  if (buckets.get("head")!.length > 0) {
    const list = buckets.get("head")!;
    boundaries.push({ key: "head", min_freq: list[list.length - 1]!.daily_pv ?? 0 });
  }
  if (buckets.get("mid")!.length > 0) {
    const list = buckets.get("mid")!;
    boundaries.push({ key: "mid", min_freq: list[list.length - 1]!.daily_pv ?? 0 });
  }
  if (buckets.get("tail")!.length > 0) {
    const list = buckets.get("tail")!;
    boundaries.push({ key: "tail", min_freq: list[list.length - 1]!.daily_pv ?? 0 });
  }

  return { buckets, excludedNullFrequency: withoutPv.length, boundaries };
}

function assignManualStrata(
  rows: EvalQueryLibraryRow[],
  rawBoundaries: ManualStratumBoundary[],
): {
  buckets: Map<string, EvalQueryLibraryRow[]>;
  excludedNullFrequency: number;
  boundaries: ManualStratumBoundary[];
} {
  if (!Array.isArray(rawBoundaries) || rawBoundaries.length === 0) {
    throw new EvalError(400, "invalid_spec", "manual strata require boundaries");
  }
  const seen = new Set<string>();
  const boundaries = [...rawBoundaries]
    .map((b) => ({ key: String(b.key ?? "").trim(), min_freq: Number(b.min_freq) }))
    .sort((a, b) => b.min_freq - a.min_freq);
  for (const b of boundaries) {
    if (!b.key || !Number.isFinite(b.min_freq) || b.min_freq < 0) {
      throw new EvalError(400, "invalid_spec", "invalid stratum boundary");
    }
    if (seen.has(b.key)) {
      throw new EvalError(400, "invalid_spec", `duplicate stratum key: ${b.key}`);
    }
    seen.add(b.key);
  }
  const buckets = new Map<string, EvalQueryLibraryRow[]>();
  for (const b of boundaries) buckets.set(b.key, []);
  const unknown: EvalQueryLibraryRow[] = [];

  for (const row of rows) {
    if (row.daily_pv === null || row.daily_pv < 0) {
      unknown.push(row);
      continue;
    }
    const match = boundaries.find((b) => row.daily_pv! >= b.min_freq);
    if (match) buckets.get(match.key)!.push(row);
    else unknown.push(row);
  }
  if (unknown.length > 0) buckets.set("unknown", unknown);
  return { buckets, excludedNullFrequency: unknown.length, boundaries };
}

async function runSampling(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  rawSpec: SamplingSpec,
  enforceNonEmptyDraw: boolean,
): Promise<SamplingResult> {
  if (!rawSpec || !["random", "stratified", "pps"].includes(rawSpec.method)) {
    throw new EvalError(400, "invalid_spec", "method must be random, stratified, or pps");
  }
  const seed =
    typeof rawSpec.seed === "number" && Number.isFinite(rawSpec.seed)
      ? Math.trunc(rawSpec.seed)
      : Math.floor(Math.random() * 2 ** 31);
  const frame = await loadFrame(db, tenantId, projectId, rawSpec.filters);
  const rng = createRng(seed);
  const normalizedSpec: SamplingSpec & { seed: number } = {
    ...rawSpec,
    seed,
  };
  if (frame.length === 0) {
    if (enforceNonEmptyDraw) {
      throw new EvalError(400, "empty_frame", "no queries match the sampling filters");
    }
    return {
      stats: {
        frameSize: 0,
        excludedNullFrequency: 0,
        strata: [],
      },
      estimated_size: 0,
      sampled: [],
      normalized_spec: normalizedSpec,
    };
  }

  if (rawSpec.method === "random") {
    const requestedSize = Number(rawSpec.size ?? 0);
    if (!Number.isInteger(requestedSize) || requestedSize < 1 || requestedSize > 50000) {
      throw new EvalError(400, "invalid_spec", "size must be an integer between 1 and 50000");
    }
    const drawCount = Math.min(requestedSize, frame.length);
    const prob = drawCount / frame.length;
    const picked = shuffle(frame, rng).slice(0, drawCount);
    return {
      stats: {
        frameSize: frame.length,
        excludedNullFrequency: 0,
        strata: [{ key: "all", population: frame.length, quota: drawCount }],
      },
      estimated_size: drawCount,
      sampled: picked.map((row) => ({
        query_id: row.id,
        query: row.text,
        category: row.category,
        daily_pv: row.daily_pv,
        stratum: null,
        inclusion_prob: prob,
      })),
      normalized_spec: normalizedSpec,
    };
  }

  if (rawSpec.method === "pps") {
    const requestedSize = Number(rawSpec.size ?? 0);
    if (!Number.isInteger(requestedSize) || requestedSize < 1 || requestedSize > 50000) {
      throw new EvalError(400, "invalid_spec", "size must be an integer between 1 and 50000");
    }
    const eligible = frame.filter((row) => row.daily_pv !== null && row.daily_pv > 0);
    const excluded = frame.length - eligible.length;
    if (eligible.length === 0) {
      if (enforceNonEmptyDraw) {
        throw new EvalError(400, "empty_frame", "no queries have positive daily_pv for PPS sampling");
      }
      return {
        stats: {
          frameSize: frame.length,
          excludedNullFrequency: excluded,
          strata: [{ key: "pps", population: 0, quota: 0 }],
        },
        estimated_size: 0,
        sampled: [],
        normalized_spec: normalizedSpec,
      };
    }
    const drawCount = Math.min(requestedSize, eligible.length);
    const totalWeight = eligible.reduce((sum, row) => sum + (row.daily_pv ?? 0), 0);
    const pool = [...eligible];
    const sampled: SampledQueryItem[] = [];
    for (let k = 0; k < drawCount; k += 1) {
      const remainingWeight = pool.reduce((sum, row) => sum + (row.daily_pv ?? 0), 0);
      let r = rng() * remainingWeight;
      let chosenIdx = pool.length - 1;
      for (let i = 0; i < pool.length; i += 1) {
        r -= pool[i]!.daily_pv ?? 0;
        if (r <= 0) {
          chosenIdx = i;
          break;
        }
      }
      const chosen = pool.splice(chosenIdx, 1)[0]!;
      const approxProb = Math.min(1, ((chosen.daily_pv ?? 0) * drawCount) / Math.max(1, totalWeight));
      sampled.push({
        query_id: chosen.id,
        query: chosen.text,
        category: chosen.category,
        daily_pv: chosen.daily_pv,
        stratum: null,
        inclusion_prob: approxProb,
      });
    }
    return {
      stats: {
        frameSize: frame.length,
        excludedNullFrequency: excluded,
        strata: [{ key: "pps", population: eligible.length, quota: drawCount }],
      },
      estimated_size: drawCount,
      sampled,
      normalized_spec: normalizedSpec,
    };
  }

  // Stratified
  const strataConfig = rawSpec.strata ?? { mode: "auto_quantile", quota: {} };
  const assigned =
    strataConfig.mode === "manual"
      ? assignManualStrata(frame, strataConfig.boundaries ?? [])
      : assignAutoQuantileStrata(frame);
  const quotas = strataConfig.quota ?? {};

  const strataStats: Array<{ key: string; population: number; quota: number }> = [];
  const clampedQuotas: Record<string, number> = {};
  const hasExplicitQuotas = Object.keys(quotas).length > 0;
  let totalQuota = 0;
  const sampled: SampledQueryItem[] = [];

  for (const [key, list] of assigned.buckets.entries()) {
    const rawQ = quotas[key];
    let q = hasExplicitQuotas
      ? typeof rawQ === "number" && Number.isFinite(rawQ)
        ? Math.trunc(rawQ)
        : 0
      : !enforceNonEmptyDraw
        ? Math.min(2, list.length)
        : 0;
    if (q < 0) {
      throw new EvalError(400, "invalid_spec", `negative quota for stratum ${key}`);
    }
    if (q > list.length) {
      if (enforceNonEmptyDraw) {
        throw new EvalError(
          400,
          "quota_exceeds_population",
          `quota ${q} exceeds population ${list.length} for stratum ${key}`,
        );
      }
      q = list.length;
    }
    clampedQuotas[key] = q;
    strataStats.push({ key, population: list.length, quota: q });
    totalQuota += q;
    if (q > 0) {
      const prob = q / list.length;
      const picked = shuffle(list, rng).slice(0, q);
      for (const row of picked) {
        sampled.push({
          query_id: row.id,
          query: row.text,
          category: row.category,
          daily_pv: row.daily_pv,
          stratum: key,
          inclusion_prob: prob,
        });
      }
    }
  }

  if (enforceNonEmptyDraw && totalQuota === 0) {
    throw new EvalError(400, "invalid_spec", "total stratified quota must be at least 1");
  }

  return {
    stats: {
      frameSize: frame.length,
      excludedNullFrequency: assigned.excludedNullFrequency,
      strata: strataStats,
      boundaries: assigned.boundaries,
    },
    estimated_size: totalQuota,
    sampled,
    normalized_spec: {
      ...normalizedSpec,
      strata: {
        ...strataConfig,
        quota: clampedQuotas,
      },
    },
  };
}

export function previewQuerySetSampling(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  spec: SamplingSpec,
): Promise<SamplingResult> {
  return runSampling(db, tenantId, projectId, spec, false);
}

export function drawQuerySetSample(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  spec: SamplingSpec,
): Promise<SamplingResult> {
  return runSampling(db, tenantId, projectId, spec, true);
}
