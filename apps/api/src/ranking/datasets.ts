import type { PlatformDatabase } from "@verqua/platform";
import {
  computeUserIdHash,
  computeUserItemCrossFeatures,
  type UserProfileV1,
} from "@verqua/shared";
import {
  getTelemetryUserProfile,
  itemQueryFeatureKey,
  loadItemCtrFeatures,
  type ItemCtrFeatureResult,
  type TelemetryUserProfileSnapshot,
} from "@verqua/telemetry";
import { writeParquetTable, type ParquetColumnSpec } from "./parquet.js";

export type RankingObjectivePreset =
  | "ctr"
  | "cvr"
  | "gmv"
  | "aov"
  | "custom_multi_objective";

export interface RankingObjectiveWeights {
  ctr?: number;
  cvr?: number;
  gmv?: number;
  aov?: number;
}

export interface BuildRankingDatasetOptions {
  tenantId: string;
  projectId: string;
  days?: number;
  objectivePreset?: RankingObjectivePreset;
  customWeights?: RankingObjectiveWeights;
  minRelevanceGuardrail?: number;
  positionDebiasing?: boolean;
  includeGoldLabels?: boolean;
  clusterId?: string | null;
  limit?: number;
  now?: Date;
  includeUserContext?: boolean;
  loadUserProfiles?: DatasetProfileLoader;
}

export interface RankingDatasetRow {
  query: string;
  query_hash: string;
  trace_id: string;
  item_id: string;
  rank: number;
  position_weight: number;
  clicked: number;
  converted: number;
  gmv: number;
  dwell_ms: number;
  gold_grade: number;
  label: number;
  features: Record<string, unknown>;
  user_id_hash?: string | null;
  cohort?: string | null;
  user_profile_json?: string | null;
  recent_clicks_json?: string | null;
  base_score?: number | null;
  personalization_delta?: number | null;
  brand_match_score?: number | null;
  category_match_score?: number | null;
  price_zscore_to_user?: number | null;
}

export type DatasetProfileLoader = (
  userIdHashes: string[],
) => Promise<Map<string, TelemetryUserProfileSnapshot>>;

export interface RankingDatasetWarning {
  code: string;
  severity: "warning" | "info";
  message: string;
}

export interface RankingDatasetStats {
  days: number;
  window_from: string;
  window_to: string;
  total_rows: number;
  valid_queries: number;
  impression_count: number;
  click_count: number;
  conversion_count: number;
  gold_label_count: number;
  pos_neg_ratio: number;
  rank_completeness: number;
  feature_missing_rate: number;
  position_debiasing: boolean;
  objective_preset: RankingObjectivePreset;
  warnings: RankingDatasetWarning[];
  feature_preview: string[];
}

export interface RankingDatasetResult {
  rows: RankingDatasetRow[];
  stats: RankingDatasetStats;
}

interface RawEventRow {
  event_name: string;
  query: string | null;
  query_hash: string | null;
  trace_id: string | null;
  session_id: string | null;
  unit_id: string;
  item_id: string | null;
  rank: number | null;
  dwell_ms: number | null;
  value: number | null;
  props_json: string | null;
  context_json: string | null;
  occurred_at: string;
}

function safeJsonRecord(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function computePositionWeight(rank: number | null, enabled: boolean): number {
  if (!enabled || !rank || rank <= 0) return 1;
  const propensity = 1 / Math.pow(rank, 0.7);
  return Math.min(5, Math.round((1 / propensity) * 10_000) / 10_000);
}

export function computeMultiObjectiveLabel(input: {
  preset: RankingObjectivePreset;
  clicked: number;
  converted: number;
  gmv: number;
  goldGrade: number;
  customWeights?: RankingObjectiveWeights;
  minRelevanceGuardrail: number;
}): number {
  const { preset, clicked, converted, gmv, goldGrade, customWeights, minRelevanceGuardrail } = input;
  const baseRel = goldGrade >= 0 ? goldGrade : converted > 0 ? 3 : clicked > 0 ? 1 : 0;

  if (preset === "ctr") {
    return goldGrade >= 0 ? Math.max(clicked, Math.min(1, goldGrade / 3)) : clicked;
  }
  if (preset === "cvr") {
    if (converted > 0) return 3;
    if (clicked > 0) return 1;
    return goldGrade >= 0 ? goldGrade : 0;
  }
  if (preset === "gmv") {
    if (converted > 0 && gmv > 0) {
      return Math.round(Math.log1p(gmv) * 10_000) / 10_000;
    }
    if (clicked > 0) return 0.5;
    return goldGrade >= 0 ? Math.round((goldGrade * 0.25) * 10_000) / 10_000 : 0;
  }
  if (preset === "aov") {
    // Relevance guardrail prevents promoting irrelevant high-price items.
    const passesGuardrail =
      baseRel >= minRelevanceGuardrail || converted > 0 || clicked > 0;
    if (!passesGuardrail) return 0;
    if (converted > 0 && gmv > 0) {
      return Math.round((1 + Math.log1p(gmv) * 0.5) * 10_000) / 10_000;
    }
    if (clicked > 0) return 0.4;
    return Math.round((Math.max(0, baseRel) * 0.2) * 10_000) / 10_000;
  }

  // custom_multi_objective
  const wCtr = customWeights?.ctr ?? 0.3;
  const wCvr = customWeights?.cvr ?? 0.3;
  const wGmv = customWeights?.gmv ?? 0.25;
  const wAov = customWeights?.aov ?? 0.15;
  const totalW = Math.max(0.0001, wCtr + wCvr + wGmv + wAov);
  const gmvTerm = converted > 0 && gmv > 0 ? Math.log1p(gmv) / 8 : 0;
  const aovTerm =
    converted > 0 && gmv > 0 && baseRel >= minRelevanceGuardrail ? Math.min(1, gmv / 2000) : 0;
  const raw =
    (wCtr * clicked + wCvr * converted + wGmv * gmvTerm + wAov * aovTerm) / totalW;
  const withGold = goldGrade >= 0 ? Math.max(raw, Math.min(1, goldGrade / 3) * 0.5) : raw;
  return Math.round(withGold * 10_000) / 10_000;
}

const DEFAULT_FEATURE_KEYS = [
  "base_score",
  "price",
  "sales_30d",
  "ctr_7d",
  "ctr_30d",
  "query_item_ctr",
  "cvr_7d",
  "rating",
  "in_stock",
  "category",
  "brand",
];

function extractCandidateFeatures(
  props: Record<string, unknown>,
  context: Record<string, unknown>,
  mappedFields: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const allowedKeys = new Set([...DEFAULT_FEATURE_KEYS, ...mappedFields]);
  for (const key of allowedKeys) {
    if (key in props && props[key] !== undefined && props[key] !== null) {
      out[key] = props[key];
    }
  }
  if (typeof props.features === "object" && props.features !== null && !Array.isArray(props.features)) {
    Object.assign(out, props.features as Record<string, unknown>);
  }
  if (typeof context.device === "string" && context.device) {
    out.device = context.device;
  }
  return out;
}

export async function buildRankingDataset(
  db: PlatformDatabase,
  options: BuildRankingDatasetOptions,
): Promise<RankingDatasetResult> {
  const now = options.now ?? new Date();
  const days = Math.max(1, Math.min(180, Math.trunc(options.days ?? 30)));
  const windowTo = now.toISOString();
  const windowFrom = new Date(now.getTime() - days * 86_400_000).toISOString();
  const objectivePreset: RankingObjectivePreset = options.objectivePreset ?? "ctr";
  const positionDebiasing = options.positionDebiasing !== false;
  const includeGoldLabels = options.includeGoldLabels !== false;
  const minRelevanceGuardrail =
    typeof options.minRelevanceGuardrail === "number" &&
    Number.isFinite(options.minRelevanceGuardrail)
      ? Math.max(0, Math.min(3, options.minRelevanceGuardrail))
      : 1;
  const limit = Math.max(1, Math.min(100_000, Math.trunc(options.limit ?? 50_000)));

  // Optional cluster query filter (e.g. from Autopilot model_track_recommended)
  let clusterQueryHashes: Set<string> | null = null;
  if (options.clusterId && options.clusterId.trim()) {
    try {
      const caseRows = await db.all<{ query_hash: string }>(
        `SELECT DISTINCT query_hash FROM case_items
         WHERE tenant_id = ? AND project_id = ? AND cluster_id = ? AND query_hash IS NOT NULL`,
        [options.tenantId, options.projectId, options.clusterId.trim()],
      );
      if (caseRows.length > 0) {
        clusterQueryHashes = new Set(caseRows.map((r) => r.query_hash));
      }
    } catch {
      // cases module tables may not exist in minimal unit tests.
    }
  }

  // Project field mapping + primary connector schema for automatic feature discovery
  let mappedFields: string[] = [];
  try {
    const project = await db.get<{ field_mapping_json: string; primary_connector_id?: string | null }>(
      "SELECT field_mapping_json, primary_connector_id FROM projects WHERE id = ? AND tenant_id = ?",
      [options.projectId, options.tenantId],
    );
    const mapping = safeJsonRecord(project?.field_mapping_json);
    const fieldSet = new Set<string>(Object.keys(mapping).filter((k) => k.trim() !== ""));
    if (project?.primary_connector_id) {
      const connector = await db.get<{ config_json: string }>(
        "SELECT config_json FROM connectors WHERE id = ? AND tenant_id = ?",
        [project.primary_connector_id, options.tenantId],
      );
      if (connector) {
        const cfg = safeJsonRecord(connector.config_json);
        if (Array.isArray(cfg.schema)) {
          for (const entry of cfg.schema) {
            if (
              entry &&
              typeof entry === "object" &&
              (entry as { feature_eligible?: boolean }).feature_eligible === true &&
              typeof (entry as { logical_name?: string }).logical_name === "string"
            ) {
              const name = (entry as { logical_name: string }).logical_name.trim();
              if (name) fieldSet.add(name);
            }
          }
        }
      }
    }
    mappedFields = [...fieldSet];
  } catch {
    mappedFields = [];
  }

  const events = await db.all<RawEventRow>(
    `SELECT event_name, query, query_hash, trace_id, session_id, unit_id, item_id,
            rank, dwell_ms, value, props_json, context_json, occurred_at
     FROM tel_events
     WHERE tenant_id = ? AND project_id = ? AND occurred_at >= ? AND occurred_at <= ?
       AND item_id IS NOT NULL AND query_hash IS NOT NULL
     ORDER BY occurred_at ASC
     LIMIT ?`,
    [options.tenantId, options.projectId, windowFrom, windowTo, limit],
  );

  interface Bucket {
    query: string;
    query_hash: string;
    trace_id: string;
    item_id: string;
    rank: number;
    has_rank: boolean;
    impressed: boolean;
    clicked: number;
    converted: number;
    gmv: number;
    dwell_ms: number;
    gold_grade: number;
    features: Record<string, unknown>;
    unit_id: string;
    user_id_hash: string | null;
    brand: string | null;
    category: string | null;
    price: number | null;
    base_score: number | null;
    personalization_delta: number | null;
    cohort: string | null;
  }

  const buckets = new Map<string, Bucket>();
  const queryHashes = new Set<string>();
  const discoveredFeatures = new Set<string>();

  for (const ev of events) {
    if (!ev.item_id || !ev.query_hash) continue;
    if (clusterQueryHashes && !clusterQueryHashes.has(ev.query_hash)) continue;
    const groupId = ev.trace_id || ev.session_id || ev.unit_id;
    const key = `${groupId}\0${ev.query_hash}\0${ev.item_id}`;
    queryHashes.add(ev.query_hash);

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        query: ev.query ?? "",
        query_hash: ev.query_hash,
        trace_id: groupId,
        item_id: ev.item_id,
        rank: 0,
        has_rank: false,
        impressed: false,
        clicked: 0,
        converted: 0,
        gmv: 0,
        dwell_ms: 0,
        gold_grade: -1,
        features: {},
        unit_id: ev.unit_id ?? "",
        user_id_hash: null,
        brand: null,
        category: null,
        price: null,
        base_score: null,
        personalization_delta: null,
        cohort: null,
      };
      buckets.set(key, bucket);
    }

    if (!bucket.query && ev.query) bucket.query = ev.query;
    if (typeof ev.rank === "number" && Number.isFinite(ev.rank) && ev.rank > 0) {
      if (!bucket.has_rank || ev.rank < bucket.rank) {
        bucket.rank = Math.trunc(ev.rank);
        bucket.has_rank = true;
      }
    }

    const name = ev.event_name.toLowerCase();
    if (name === "impression" || name === "exposure" || name === "search") {
      bucket.impressed = true;
    } else if (name === "click") {
      bucket.clicked = 1;
      if (typeof ev.dwell_ms === "number" && ev.dwell_ms > bucket.dwell_ms) {
        bucket.dwell_ms = Math.trunc(ev.dwell_ms);
      }
    } else if (name === "conversion" || name === "purchase" || name === "order") {
      bucket.converted = 1;
      bucket.clicked = 1;
      if (typeof ev.value === "number" && Number.isFinite(ev.value) && ev.value > 0) {
        bucket.gmv += ev.value;
      }
    }

    const props = safeJsonRecord(ev.props_json);
    const context = safeJsonRecord(ev.context_json);
    if (!bucket.user_id_hash) {
      const rawHash = props.user_id_hash ?? context.user_id_hash;
      if (typeof rawHash === "string" && rawHash.trim()) {
        bucket.user_id_hash = computeUserIdHash(rawHash);
      } else if (ev.unit_id) {
        bucket.user_id_hash = computeUserIdHash(ev.unit_id);
      }
    }
    const strProp = (...vals: unknown[]): string | null => {
      for (const v of vals) if (typeof v === "string" && v.trim()) return v;
      return null;
    };
    const numProp = (...vals: unknown[]): number | null => {
      for (const v of vals) if (typeof v === "number" && Number.isFinite(v)) return v;
      return null;
    };
    bucket.brand = strProp(props.brand, bucket.brand);
    bucket.category = strProp(props.category, bucket.category);
    bucket.price = numProp(props.price, bucket.price);
    bucket.base_score = numProp(props.base_score, props.score, bucket.base_score);
    bucket.personalization_delta = numProp(props.personalization_delta, bucket.personalization_delta);
    bucket.cohort = strProp(context.cohort, props.cohort, bucket.cohort);
    const extracted = extractCandidateFeatures(props, context, mappedFields);
    for (const [k, v] of Object.entries(extracted)) {
      bucket.features[k] = v;
      discoveredFeatures.add(k);
    }
  }

  // Optional eval gold labels merge
  let goldLabelCount = 0;
  if (includeGoldLabels) {
    try {
      const activeFlag = db.dialect === "pg" ? true : 1;
      const goldRows = await db.all<{
        query: string;
        query_hash: string;
        item_id: string;
        grade: number;
        category: string | null;
        price: string | number | null;
      }>(
        `SELECT q.text AS query, q.query_hash, g.item_id, g.grade, g.category, g.price
         FROM eval_gold_labels g
         INNER JOIN eval_queries q ON q.id = g.query_id
         WHERE g.tenant_id = ? AND g.project_id = ? AND g.active = ?
           AND g.item_id IS NOT NULL AND g.grade IS NOT NULL
         LIMIT 5000`,
        [options.tenantId, options.projectId, activeFlag],
      );
      const telemetryIndex = new Map<string, Bucket[]>();
      for (const bucket of buckets.values()) {
        const key = `${bucket.query_hash}\0${bucket.item_id}`;
        const list = telemetryIndex.get(key);
        if (list) list.push(bucket);
        else telemetryIndex.set(key, [bucket]);
      }
      for (const gold of goldRows) {
        if (clusterQueryHashes && !clusterQueryHashes.has(gold.query_hash)) continue;
        queryHashes.add(gold.query_hash);
        const grade = Number(gold.grade);
        let priceFeature: number | string | undefined;
        if (typeof gold.price === "number" && Number.isFinite(gold.price)) {
          priceFeature = gold.price;
        } else if (typeof gold.price === "string" && gold.price.trim() !== "") {
          const numericPrice = Number(gold.price);
          priceFeature = Number.isFinite(numericPrice) ? numericPrice : gold.price.trim();
        }
        const matchedBuckets = telemetryIndex.get(`${gold.query_hash}\0${gold.item_id}`);
        if (matchedBuckets && matchedBuckets.length > 0) {
          for (const bucket of matchedBuckets) {
            bucket.gold_grade = grade;
            if (gold.category && bucket.features.category === undefined) {
              bucket.features.category = gold.category;
              discoveredFeatures.add("category");
            }
            if (priceFeature !== undefined && bucket.features.price === undefined) {
              bucket.features.price = priceFeature;
              discoveredFeatures.add("price");
            }
          }
        } else {
          const features: Record<string, unknown> = { gold_source: "eval" };
          if (gold.category) features.category = gold.category;
          if (priceFeature !== undefined) features.price = priceFeature;
          discoveredFeatures.add("gold_source");
          if (gold.category) discoveredFeatures.add("category");
          if (priceFeature !== undefined) discoveredFeatures.add("price");
          buckets.set(`gold\0${gold.query_hash}\0${gold.item_id}`, {
            query: gold.query,
            query_hash: gold.query_hash,
            trace_id: "eval_gold",
            item_id: gold.item_id,
            rank: 0,
            has_rank: false,
            impressed: false,
            clicked: 0,
            converted: 0,
            gmv: 0,
            dwell_ms: 0,
            gold_grade: grade,
            features,
            unit_id: "",
            user_id_hash: null,
            brand: null,
            category: gold.category ?? null,
            price: typeof priceFeature === "number" && Number.isFinite(priceFeature) ? priceFeature : null,
            base_score: null,
            personalization_delta: null,
            cohort: null,
          });
        }
        goldLabelCount += 1;
      }
    } catch {
      // eval tables or columns may vary/not be populated; skip gracefully.
    }
  }

  // Enrich candidate features with item-level viewable CTR history
  // (`ctr_7d`, `ctr_30d`, `query_item_ctr`) from `tel_item_daily_stats`.
  let itemCtrFeatures: ItemCtrFeatureResult | null = null;
  try {
    itemCtrFeatures = await loadItemCtrFeatures(
      { db },
      {
        tenantId: options.tenantId,
        projectId: options.projectId,
        now,
        limit: 50_000,
      },
    );
  } catch {
    // Minimal unit tests or deployments without the item stats table degrade gracefully.
    itemCtrFeatures = null;
  }

  const rows: RankingDatasetRow[] = [];
  let impressionCount = 0;
  let clickCount = 0;
  let conversionCount = 0;
  let withRank = 0;
  let withAnyFeature = 0;
  let positiveCount = 0;

  const profileMap = new Map<string, TelemetryUserProfileSnapshot>();
  if (options.includeUserContext) {
    const hashes = new Set<string>();
    for (const b of buckets.values()) {
      const h = b.user_id_hash ?? (b.unit_id ? computeUserIdHash(b.unit_id) : null);
      if (h) hashes.add(h);
      if (hashes.size >= 2000) break;
    }
    const hashList = [...hashes];
    if (options.loadUserProfiles) {
      const loaded = await options.loadUserProfiles(hashList);
      for (const [k, v] of loaded) profileMap.set(k, v);
    } else {
      for (let i = 0; i < hashList.length; i += 32) {
        const chunk = hashList.slice(i, i + 32);
        const results = await Promise.all(
          chunk.map((userIdHash) =>
            getTelemetryUserProfile(db, {
              tenantId: options.tenantId,
              projectId: options.projectId,
              userIdHash,
              now,
            }).catch(() => null),
          ),
        );
        results.forEach((snap, idx) => {
          if (snap) profileMap.set(hashList[i + idx]!, snap);
        });
      }
    }
  }

  for (const b of buckets.values()) {
    if (itemCtrFeatures) {
      const itemFeature = itemCtrFeatures.item_features.get(b.item_id);
      if (typeof itemFeature?.ctr_7d === "number") {
        b.features.ctr_7d = itemFeature.ctr_7d;
        discoveredFeatures.add("ctr_7d");
      }
      if (typeof itemFeature?.ctr_30d === "number") {
        b.features.ctr_30d = itemFeature.ctr_30d;
        discoveredFeatures.add("ctr_30d");
      }
      const pairFeature = itemCtrFeatures.query_item_features.get(
        itemQueryFeatureKey(b.query_hash, b.item_id),
      );
      if (typeof pairFeature?.query_item_ctr === "number") {
        b.features.query_item_ctr = pairFeature.query_item_ctr;
        discoveredFeatures.add("query_item_ctr");
      }
    }
    if (b.impressed || b.has_rank) impressionCount += 1;
    if (b.clicked > 0) clickCount += 1;
    if (b.converted > 0) conversionCount += 1;
    if (b.has_rank) withRank += 1;
    if (Object.keys(b.features).length > 0) withAnyFeature += 1;

    const positionWeight = computePositionWeight(b.has_rank ? b.rank : null, positionDebiasing);
    const label = computeMultiObjectiveLabel({
      preset: objectivePreset,
      clicked: b.clicked,
      converted: b.converted,
      gmv: b.gmv,
      goldGrade: b.gold_grade,
      ...(options.customWeights ? { customWeights: options.customWeights } : {}),
      minRelevanceGuardrail,
    });
    if (label > 0) positiveCount += 1;

    const row: RankingDatasetRow = {
      query: b.query,
      query_hash: b.query_hash,
      trace_id: b.trace_id,
      item_id: b.item_id,
      rank: b.has_rank ? b.rank : 0,
      position_weight: positionWeight,
      clicked: b.clicked,
      converted: b.converted,
      gmv: Math.round(b.gmv * 100) / 100,
      dwell_ms: b.dwell_ms,
      gold_grade: b.gold_grade,
      label,
      features: b.features,
    };
    if (options.includeUserContext) {
      const userHash = b.user_id_hash ?? (b.unit_id ? computeUserIdHash(b.unit_id) : null);
      const snap = userHash ? profileMap.get(userHash) : undefined;
      const profile = snap?.profile ?? null;
      const cross = computeUserItemCrossFeatures(profile, {
        brand: b.brand ?? (typeof b.features.brand === "string" ? b.features.brand : null),
        category: b.category ?? (typeof b.features.category === "string" ? b.features.category : null),
        price: b.price,
      });
      const recentSource = snap?.recent_interactions ?? [];
      const recentClicks = recentSource.filter((r) => r.event === "click").slice(0, 5);
      row.user_id_hash = userHash;
      row.cohort = snap?.cohort ?? b.cohort ?? null;
      row.user_profile_json = profile ? JSON.stringify(profile) : null;
      row.recent_clicks_json = snap
        ? JSON.stringify(recentClicks.length > 0 ? recentClicks : recentSource.slice(0, 5))
        : null;
      row.base_score = b.base_score;
      row.personalization_delta = b.personalization_delta;
      row.brand_match_score = cross.brand_match_score;
      row.category_match_score = cross.category_match_score;
      row.price_zscore_to_user = cross.price_zscore_to_user;
    }
    rows.push(row);
  }

  const totalRows = rows.length;
  const negativeCount = Math.max(0, totalRows - positiveCount);
  const rankCompleteness =
    totalRows > 0 ? Math.round((withRank / totalRows) * 10_000) / 10_000 : 0;
  const featureMissingRate =
    totalRows > 0 ? Math.round(((totalRows - withAnyFeature) / totalRows) * 10_000) / 10_000 : 1;
  const posNegRatio =
    negativeCount > 0
      ? Math.round((positiveCount / negativeCount) * 10_000) / 10_000
      : positiveCount > 0
        ? positiveCount
        : 0;

  const warnings: RankingDatasetWarning[] = [];
  if (clickCount < 2000) {
    warnings.push({
      code: "low_click_volume",
      severity: "warning",
      message: `Only ${clickCount} click samples in the selected window (< 2,000 recommended). Consider extending the window or mixing in eval gold labels.`,
    });
  }
  if (totalRows > 0 && rankCompleteness < 0.8) {
    warnings.push({
      code: "low_rank_completeness",
      severity: "warning",
      message: `Rank field completeness is ${Math.round(rankCompleteness * 100)}% (< 80%). Position debiasing (IPW) may be less accurate.`,
    });
  }
  if (totalRows > 0 && featureMissingRate > 0.3) {
    warnings.push({
      code: "high_feature_missing_rate",
      severity: "warning",
      message: `Feature missing rate is ${Math.round(featureMissingRate * 100)}% (> 30%). Ensure telemetry events attach item props or configure project field_mapping.`,
    });
  }

  const featurePreview = [...new Set([...discoveredFeatures, ...DEFAULT_FEATURE_KEYS])].slice(0, 16);

  return {
    rows,
    stats: {
      days,
      window_from: windowFrom,
      window_to: windowTo,
      total_rows: totalRows,
      valid_queries: queryHashes.size,
      impression_count: impressionCount,
      click_count: clickCount,
      conversion_count: conversionCount,
      gold_label_count: goldLabelCount,
      pos_neg_ratio: posNegRatio,
      rank_completeness: rankCompleteness,
      feature_missing_rate: featureMissingRate,
      position_debiasing: positionDebiasing,
      objective_preset: objectivePreset,
      warnings,
      feature_preview: featurePreview,
    },
  };
}

export function serializeDatasetJsonl(rows: RankingDatasetRow[]): string {
  return rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
}

const DATASET_PARQUET_COLUMNS: ParquetColumnSpec[] = [
  { name: "query", type: "BYTE_ARRAY", utf8: true },
  { name: "query_hash", type: "BYTE_ARRAY", utf8: true },
  { name: "trace_id", type: "BYTE_ARRAY", utf8: true },
  { name: "item_id", type: "BYTE_ARRAY", utf8: true },
  { name: "rank", type: "INT64" },
  { name: "position_weight", type: "DOUBLE" },
  { name: "clicked", type: "INT64" },
  { name: "converted", type: "INT64" },
  { name: "gmv", type: "DOUBLE" },
  { name: "dwell_ms", type: "INT64" },
  { name: "gold_grade", type: "DOUBLE" },
  { name: "label", type: "DOUBLE" },
  { name: "features_json", type: "BYTE_ARRAY", utf8: true },
];

const DATASET_PARQUET_USER_CONTEXT_COLUMNS: ParquetColumnSpec[] = [
  { name: "user_id_hash", type: "BYTE_ARRAY", utf8: true },
  { name: "cohort", type: "BYTE_ARRAY", utf8: true },
  { name: "user_profile_json", type: "BYTE_ARRAY", utf8: true },
  { name: "recent_clicks_json", type: "BYTE_ARRAY", utf8: true },
  { name: "base_score", type: "DOUBLE" },
  { name: "personalization_delta", type: "DOUBLE" },
  { name: "brand_match_score", type: "DOUBLE" },
  { name: "category_match_score", type: "DOUBLE" },
  { name: "price_zscore_to_user", type: "DOUBLE" },
];

export function serializeDatasetParquet(
  rows: RankingDatasetRow[],
  options: { includeUserContext?: boolean } = {},
): Uint8Array {
  const withContext = options.includeUserContext === true;
  const columns = withContext
    ? [...DATASET_PARQUET_COLUMNS, ...DATASET_PARQUET_USER_CONTEXT_COLUMNS]
    : DATASET_PARQUET_COLUMNS;
  return writeParquetTable(
    columns,
    rows.map((row) => ({
      query: row.query,
      query_hash: row.query_hash,
      trace_id: row.trace_id,
      item_id: row.item_id,
      rank: row.rank,
      position_weight: row.position_weight,
      clicked: row.clicked,
      converted: row.converted,
      gmv: row.gmv,
      dwell_ms: row.dwell_ms,
      gold_grade: row.gold_grade,
      label: row.label,
      features_json: JSON.stringify(row.features),
      ...(withContext
        ? {
            user_id_hash: row.user_id_hash ?? "",
            cohort: row.cohort ?? "",
            user_profile_json: row.user_profile_json ?? "",
            recent_clicks_json: row.recent_clicks_json ?? "",
            base_score: row.base_score ?? 0,
            personalization_delta: row.personalization_delta ?? 0,
            brand_match_score: row.brand_match_score ?? 0,
            category_match_score: row.category_match_score ?? 0,
            price_zscore_to_user: row.price_zscore_to_user ?? 0,
          }
        : {}),
    })),
  );
}
