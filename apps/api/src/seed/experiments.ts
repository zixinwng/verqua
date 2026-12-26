import { DEMO_SKUS, getDemoProduct } from "@verqua/demo-search";
import { BUILTIN_METRICS } from "@verqua/experiments";
import type { PlatformDatabase } from "@verqua/platform";
import { queryHash } from "@verqua/shared";
import {
  DEMO_CLUSTER_PHONE_CASE,
  DEMO_CLUSTER_RANKING,
  DEMO_CLUSTER_SHOP_001,
  DEMO_CLUSTER_SYNONYM,
  DEMO_CLUSTER_TAIL_CTR,
  DEMO_CLUSTER_ZERO_SLEEVE,
  DEMO_EXPERIMENT_ID,
  DEMO_LAYER_MAIN_ID,
  DEMO_LAYER_PROMO_ID,
  DEMO_LAYER_RERANK_ID,
  DEMO_LAYER_SHOP_ID,
  DEMO_LTR_GMV_EXPERIMENT_ID,
  DEMO_MOBILE_BOOST_EXPERIMENT_ID,
  DEMO_OV_CAMPAIGN_RELEASE_V1,
  DEMO_OV_PHONE_RELEASE_V1,
  DEMO_OV_SYNONYM_RELEASE_V1,
  DEMO_PIPELINE_FAST_V1,
  DEMO_PIPELINE_LTR_GMV_V1,
  DEMO_PROJECT_ID,
  DEMO_QUERY_SET_ID,
  DEMO_RANKING_MODEL_GMV_ID,
  DEMO_RANKING_VERSION_GMV_V3_ID,
  DEMO_RELEASE_V1,
  DEMO_RERANK_EXPERIMENT_ID,
  DEMO_SHOP_EXPERIMENT_ID,
  DEMO_SHOP_PROJECT_ID,
  DEMO_SHOP_QUERY_SET_ID,
  DEMO_SHOP_RELEASE_V1,
  DEMO_SYNONYM_EXPERIMENT_ID,
  type DemoSeedContext,
} from "./constants.js";
import { insertBatch } from "./insert.js";
import {
  createNamedRng,
  dayStartAgo,
  HOUR_MS,
  splitIntegerByWeights,
  timestampWithinDay,
  utcDayBucket,
} from "./prng.js";

function isoAtDay(anchor: Date, days: number, hour = 10, minute = 0): string {
  return new Date(dayStartAgo(anchor, days).getTime() + hour * HOUR_MS + minute * 60_000).toISOString();
}

type Bucket = "head" | "torso" | "tail";
const BUCKETS: Bucket[] = ["head", "torso", "tail"];
const BUCKET_EXPOSURE_WEIGHTS = [0.45, 0.35, 0.2];
const CLICK_BUCKET_WEIGHTS = [0.5, 0.35, 0.15];
const QUERY_BY_BUCKET: Record<Bucket, string> = {
  head: "无线降噪耳机",
  torso: "机械键盘",
  tail: "折叠瑜伽垫加厚",
};
const ITEM_BY_BUCKET: Record<Bucket, string[]> = {
  head: [DEMO_SKUS.noiseHeadphoneHero, DEMO_SKUS.phone16Pro, DEMO_SKUS.phone16ProMax],
  torso: [DEMO_SKUS.mechanicalKeyboardHero, DEMO_SKUS.ergonomicChairHero, DEMO_SKUS.jacket3in1],
  tail: [DEMO_SKUS.campingLightHero, DEMO_SKUS.sunSleeveMen, DEMO_SKUS.childrenSunJacket],
};

interface VariantEventPlan {
  variantKey: string;
  isControl: boolean;
  rulesetVersion: string | null;
  dailyExposures: number[];
  totalClicks: number;
  totalConversions: number;
  totalZeroResults: number;
  totalRewrites: number;
  zeroBucketWeights: number[];
  clickRankWeights: number[]; // rank 1..6 weights
  latencyP95: number;
}

interface ExperimentEventPlan {
  experimentId: string;
  shortId: string;
  projectId: string;
  startDayOffset: number;
  endDayOffset: number;
  configVersion: number;
  variants: VariantEventPlan[];
}

function selectEvenly<T>(items: T[], count: number): T[] {
  if (count <= 0 || items.length === 0) return [];
  const capped = Math.min(count, items.length);
  const selected: T[] = [];
  for (let index = 0; index < capped; index += 1) {
    const position = Math.min(
      items.length - 1,
      Math.floor(((index + 0.5) * items.length) / capped),
    );
    selected.push(items[position]!);
  }
  return selected;
}

function buildLatencyValues(
  total: number,
  targetP95: number,
  seed: string,
): number[] {
  if (total <= 0) return [];
  const p95Index = Math.ceil(total * 0.95) - 1;
  const lowCount = Math.min(total, Math.floor(total * 0.9));
  const targetCount = Math.max(0, p95Index + 1 - lowCount);
  const highCount = Math.max(0, total - lowCount - targetCount);
  const values: number[] = [];
  for (let index = 0; index < lowCount; index += 1) {
    values.push(Math.max(18, 28 + (index % 17)));
  }
  for (let index = 0; index < targetCount; index += 1) {
    values.push(targetP95);
  }
  for (let index = 0; index < highCount; index += 1) {
    values.push(targetP95 + 1 + (index % 9));
  }
  const rng = createNamedRng(`latency:${seed}`);
  for (let index = values.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(rng() * (index + 1));
    const tmp = values[index]!;
    values[index] = values[swapIndex]!;
    values[swapIndex] = tmp;
  }
  return values;
}

function buildRankList(total: number, weights: number[], seed: string): number[] {
  const counts = splitIntegerByWeights(total, weights);
  const ranks: number[] = [];
  for (let rankIndex = 0; rankIndex < counts.length; rankIndex += 1) {
    for (let cursor = 0; cursor < counts[rankIndex]!; cursor += 1) {
      ranks.push(rankIndex + 1);
    }
  }
  const rng = createNamedRng(`ranks:${seed}`);
  for (let index = ranks.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(rng() * (index + 1));
    const tmp = ranks[index]!;
    ranks[index] = ranks[swapIndex]!;
    ranks[swapIndex] = tmp;
  }
  return ranks;
}

interface ExposureRecord {
  variantKey: string;
  bucket: Bucket;
  unitId: string;
  traceId: string;
  occurredAt: string;
  dayOffset: number;
  latencyMs: number;
  rewritten: number;
  resultCount: number;
  clickRank: number | null;
  clicked: boolean;
  itemId: string | null;
  converted: boolean;
  zeroResult: boolean;
}

function buildExperimentEventRows(
  ctx: DemoSeedContext,
  plan: ExperimentEventPlan,
  variantRulesetMap: Record<string, string | null>,
): Array<Array<unknown>> {
  const rows: Array<Array<unknown>> = [];
  let sequence = 0;
  const pushRow = (input: {
    variantKey: string;
    eventName: string;
    unitId: string;
    traceId: string;
    occurredAt: string;
    rulesetVersion: string | null;
    queryBucket: Bucket | null;
    rank: number | null;
    itemId: string | null;
    resultCount: number | null;
    firstClickRank: number | null;
    latencyMs: number | null;
    rewritten: number | null;
    props: Record<string, unknown>;
  }) => {
    sequence += 1;
    const seq = String(sequence).padStart(6, "0");
    rows.push([
      `expev_demo_${plan.shortId}_${seq}`,
      ctx.ids.tenantId,
      plan.projectId,
      plan.experimentId,
      input.variantKey,
      input.eventName,
      input.unitId,
      `evt_demo_exp_${plan.shortId}_${seq}`,
      plan.configVersion,
      input.rulesetVersion,
      input.queryBucket ? queryHash(QUERY_BY_BUCKET[input.queryBucket]) : null,
      input.traceId,
      input.rank,
      input.itemId,
      input.resultCount,
      input.latencyMs === null ? null : Math.round(input.latencyMs),
      input.firstClickRank,
      input.latencyMs,
      input.rewritten,
      input.queryBucket,
      JSON.stringify(input.props),
      "{}",
      input.occurredAt,
      input.occurredAt,
    ]);
  };

  for (const variant of plan.variants) {
    const rulesetVersion =
      variant.rulesetVersion ?? variantRulesetMap[variant.variantKey] ?? null;
    const dayOffsets: number[] = [];
    for (let offset = plan.startDayOffset; offset >= plan.endDayOffset; offset -= 1) {
      dayOffsets.push(offset);
    }
    if (variant.dailyExposures.length !== dayOffsets.length) {
      throw new Error(
        `dailyExposures length mismatch for ${plan.experimentId}/${variant.variantKey}`,
      );
    }
    const exposures: ExposureRecord[] = [];
    for (let dayIndex = 0; dayIndex < dayOffsets.length; dayIndex += 1) {
      const offset = dayOffsets[dayIndex]!;
      const dayStart = dayStartAgo(ctx.anchor, offset);
      const count = variant.dailyExposures[dayIndex]!;
      const bucketCounts = splitIntegerByWeights(count, BUCKET_EXPOSURE_WEIGHTS);
      let indexInDay = 0;
      for (let bucketIndex = 0; bucketIndex < BUCKETS.length; bucketIndex += 1) {
        const bucket = BUCKETS[bucketIndex]!;
        for (let cursor = 0; cursor < bucketCounts[bucketIndex]!; cursor += 1) {
          const fraction = (indexInDay + 0.5) / Math.max(1, count);
          indexInDay += 1;
          const sequenceNumber = exposures.length + 1;
          const occurredAt = timestampWithinDay(dayStart, ctx.anchor, fraction);
          exposures.push({
            variantKey: variant.variantKey,
            bucket,
            unitId: `u_exp_${plan.shortId}_${variant.variantKey}_${String(sequenceNumber).padStart(4, "0")}`,
            traceId: `trace_exp_${plan.shortId}_${variant.variantKey}_${sequenceNumber}`,
            occurredAt,
            dayOffset: offset,
            latencyMs: 0,
            rewritten: 0,
            resultCount: 10,
            clickRank: null,
            clicked: false,
            itemId: null,
            converted: false,
            zeroResult: false,
          });
        }
      }
    }
    const totalExposures = exposures.length;
    const latencies = buildLatencyValues(
      totalExposures,
      variant.latencyP95,
      `${plan.experimentId}:${variant.variantKey}`,
    );
    exposures.forEach((exposure, index) => {
      exposure.latencyMs = latencies[index] ?? variant.latencyP95;
    });

    const exposuresByBucket = new Map<Bucket, ExposureRecord[]>(
      BUCKETS.map((bucket) => [bucket, exposures.filter((entry) => entry.bucket === bucket)]),
    );

    // Select zero-result exposures from unclicked pools later; first select clicks.
    const clickCounts = splitIntegerByWeights(variant.totalClicks, CLICK_BUCKET_WEIGHTS);
    const clickedByBucket = new Map<Bucket, ExposureRecord[]>();
    for (let bucketIndex = 0; bucketIndex < BUCKETS.length; bucketIndex += 1) {
      const bucket = BUCKETS[bucketIndex]!;
      const pool = exposuresByBucket.get(bucket) ?? [];
      const chosen = selectEvenly(pool, clickCounts[bucketIndex]!);
      for (const entry of chosen) entry.clicked = true;
      clickedByBucket.set(bucket, chosen);
    }

    const zeroCounts = splitIntegerByWeights(
      variant.totalZeroResults,
      variant.zeroBucketWeights,
    );
    for (let bucketIndex = 0; bucketIndex < BUCKETS.length; bucketIndex += 1) {
      const bucket = BUCKETS[bucketIndex]!;
      const candidates = (exposuresByBucket.get(bucket) ?? []).filter((entry) => !entry.clicked);
      const zeroCount = Math.min(zeroCounts[bucketIndex]!, candidates.length);
      const chosen = selectEvenly(candidates, zeroCount);
      for (const entry of chosen) entry.zeroResult = true;
    }
    // If clamping dropped zero-result events, move them to buckets with room.
    let assignedZeros = exposures.filter((entry) => entry.zeroResult).length;
    if (assignedZeros < variant.totalZeroResults) {
      for (const exposure of exposures) {
        if (assignedZeros >= variant.totalZeroResults) break;
        if (exposure.clicked || exposure.zeroResult) continue;
        exposure.zeroResult = true;
        assignedZeros += 1;
      }
    }

    const rewriteIndices = new Set(
      selectEvenly(
        exposures.map((_, index) => index),
        variant.totalRewrites,
      ),
    );
    exposures.forEach((exposure, index) => {
      exposure.rewritten = rewriteIndices.has(index) ? 1 : 0;
      if (exposure.zeroResult) exposure.resultCount = 0;
      else exposure.resultCount = 10 + (index % 7);
    });

    const ranks = buildRankList(
      variant.totalClicks,
      variant.clickRankWeights,
      `${plan.experimentId}:${variant.variantKey}`,
    );
    const allClicked: ExposureRecord[] = [];
    for (const bucket of BUCKETS) {
      const list = clickedByBucket.get(bucket) ?? [];
      allClicked.push(...list);
    }
    allClicked.sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
    allClicked.forEach((exposure, index) => {
      exposure.clickRank = ranks[index] ?? 1;
      const items = ITEM_BY_BUCKET[exposure.bucket];
      exposure.itemId = items[index % items.length] ?? DEMO_SKUS.phone16Pro;
    });

    const conversionCounts = splitIntegerByWeights(
      variant.totalConversions,
      CLICK_BUCKET_WEIGHTS,
    );
    for (let bucketIndex = 0; bucketIndex < BUCKETS.length; bucketIndex += 1) {
      const bucket = BUCKETS[bucketIndex]!;
      const clicked = clickedByBucket.get(bucket) ?? [];
      const desired = conversionCounts[bucketIndex]!;
      const chosen = selectEvenly(clicked, Math.min(desired, clicked.length));
      for (const entry of chosen) entry.converted = true;
    }
    let conversionsAssigned = exposures.filter((entry) => entry.converted).length;
    if (conversionsAssigned < variant.totalConversions) {
      for (const exposure of allClicked) {
        if (conversionsAssigned >= variant.totalConversions) break;
        if (exposure.converted) continue;
        exposure.converted = true;
        conversionsAssigned += 1;
      }
    }

    for (const exposure of exposures) {
      pushRow({
        variantKey: exposure.variantKey,
        eventName: "exposure",
        unitId: exposure.unitId,
        traceId: exposure.traceId,
        occurredAt: exposure.occurredAt,
        rulesetVersion,
        queryBucket: exposure.bucket,
        rank: null,
        itemId: null,
        resultCount: exposure.resultCount,
        firstClickRank: null,
        latencyMs: exposure.latencyMs,
        rewritten: exposure.rewritten,
        props: {
          query: QUERY_BY_BUCKET[exposure.bucket],
          query_bucket: exposure.bucket,
          result_count: exposure.resultCount,
          latency_ms: Math.round(exposure.latencyMs),
        },
      });
      if (exposure.zeroResult) {
        pushRow({
          variantKey: exposure.variantKey,
          eventName: "zero_result",
          unitId: exposure.unitId,
          traceId: exposure.traceId,
          occurredAt: exposure.occurredAt,
          rulesetVersion,
          queryBucket: exposure.bucket,
          rank: null,
          itemId: null,
          resultCount: 0,
          firstClickRank: null,
          latencyMs: null,
          rewritten: null,
          props: { result_count: 0, policy_blocked: false },
        });
      }
      if (exposure.clicked) {
        const itemId = exposure.itemId ?? DEMO_SKUS.phone16Pro;
        const rank = exposure.clickRank ?? 1;
        pushRow({
          variantKey: exposure.variantKey,
          eventName: "click",
          unitId: exposure.unitId,
          traceId: exposure.traceId,
          occurredAt: exposure.occurredAt,
          rulesetVersion,
          queryBucket: exposure.bucket,
          rank,
          itemId,
          resultCount: null,
          firstClickRank: rank,
          latencyMs: null,
          rewritten: null,
          props: { rank, item_id: itemId, trace_id: exposure.traceId },
        });
        if (exposure.converted) {
          const product = getDemoProduct(itemId);
          pushRow({
            variantKey: exposure.variantKey,
            eventName: "conversion",
            unitId: exposure.unitId,
            traceId: exposure.traceId,
            occurredAt: exposure.occurredAt,
            rulesetVersion,
            queryBucket: exposure.bucket,
            rank,
            itemId,
            resultCount: null,
            firstClickRank: null,
            latencyMs: null,
            rewritten: null,
            props: { item_id: itemId, value: product?.price ?? 199 },
          });
        }
      }
    }
  }
  return rows;
}

export async function seedExperimentsData(
  tx: PlatformDatabase,
  ctx: DemoSeedContext,
): Promise<void> {
  const { anchor, ids } = ctx;
  const tenantId = ids.tenantId;

  const marker = await tx.get<{ id: string }>(
    "SELECT id FROM exp_layers WHERE tenant_id = ? LIMIT 1",
    [ids.tenantId],
  );
  if (marker) return;

  /* Metric library (L1 core-search builtins + one custom Top3 CTR) ------- */
  const metricRows: Array<Array<unknown>> = BUILTIN_METRICS.filter(
    (metric) => metric.capability_scope === "core_search",
  ).map((seed) => [
    `expm_demo_${seed.metric_key}`,
    tenantId,
    DEMO_PROJECT_ID,
    seed.metric_key,
    seed.name,
    seed.description,
    "builtin",
    seed.capability_scope,
    seed.category,
    seed.stat_type,
    seed.unit_scope,
    seed.direction,
    seed.value_format,
    JSON.stringify(seed.definition),
    seed.default_guardrail_config !== null,
    seed.default_guardrail_config ? JSON.stringify(seed.default_guardrail_config) : null,
    false,
    ids.adminId,
    ctx.at,
    ctx.at,
  ]);
  metricRows.push([
    "expm_demo_top3_ctr",
    tenantId,
    DEMO_PROJECT_ID,
    "top3_ctr",
    "Top3 点击率",
    "点击位次 <= 3 的点击次数 / 曝光次数（示例自定义指标）",
    "custom",
    "custom",
    "quality",
    "proportion",
    "exposure",
    "higher_is_better",
    "percent",
    JSON.stringify({
      numerator_event: "click",
      numerator_filters: [{ field: "rank", op: "lte", value: 3 }],
      aggregation: "count",
      denominator_mode: "exposures",
    }),
    false,
    null,
    false,
    ids.adminId,
    ctx.at,
    ctx.at,
  ]);
  await insertBatch(
    tx,
    "exp_metrics",
    [
      "id",
      "tenant_id",
      "project_id",
      "metric_key",
      "name",
      "description",
      "source_kind",
      "capability_scope",
      "category",
      "stat_type",
      "unit_scope",
      "direction",
      "value_format",
      "definition_json",
      "is_default_guardrail",
      "default_guardrail_config_json",
      "is_archived",
      "created_by",
      "created_at",
      "updated_at",
    ],
    metricRows,
  );

  /* Layers ----------------------------------------------------------- */
  const layerRows = [
    [DEMO_LAYER_MAIN_ID, tenantId, DEMO_PROJECT_ID, "main_search_layer", "主搜流量分层实验", "0123456789abcdef", 5, isoAtDay(anchor, 13, 9, 0), anchor.toISOString()],
    [DEMO_LAYER_RERANK_ID, tenantId, DEMO_PROJECT_ID, "rerank_explore_layer", "语义重排探索流量层", "2233445566778899", 1, isoAtDay(anchor, 5, 9, 0), isoAtDay(anchor, 4, 9, 0)],
    [DEMO_LAYER_PROMO_ID, tenantId, DEMO_PROJECT_ID, "promo_layer", "移动端大促策略流量层", "aabbccddeeff0011", 1, isoAtDay(anchor, 6, 9, 0), isoAtDay(anchor, 3, 17, 0)],
    [DEMO_LAYER_SHOP_ID, tenantId, DEMO_SHOP_PROJECT_ID, "shop_search_layer", "商家搜索流量分层实验", "fedcba9876543210", 1, isoAtDay(anchor, 13, 9, 5), anchor.toISOString()],
  ];
  await insertBatch(
    tx,
    "exp_layers",
    ["id", "tenant_id", "project_id", "name", "description", "salt", "allocation_version", "created_at", "updated_at"],
    layerRows,
  );

  /* Experiments ------------------------------------------------------ */
  const analysisParams = JSON.stringify({
    alpha: 0.05,
    power: 0.8,
    mde_rel: 0.1,
    primary_metric_id: "ctr",
    variance_reduction: "none",
    multiple_testing: "none",
  });
  const experimentRows: Array<Array<unknown>> = [
    [
      DEMO_EXPERIMENT_ID,
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_LAYER_MAIN_ID,
      "主搜规则 v2 综合优化实验",
      "验证 v2 规则集对搜索点击率、转化率与零结果率的影响（50/50 分流，主搜全量流量）",
      "running",
      0,
      10000,
      "control",
      "user",
      "{}",
      JSON.stringify({ type: "always" }),
      null,
      2,
      0.08,
      120,
      0.15,
      0.02,
      false,
      analysisParams,
      DEMO_QUERY_SET_ID,
      JSON.stringify([DEMO_CLUSTER_SYNONYM, DEMO_CLUSTER_RANKING]),
      null,
      ids.adminId,
      isoAtDay(anchor, 9, 8, 0),
      null,
      isoAtDay(anchor, 10, 9, 0),
      anchor.toISOString(),
    ],
    [
      DEMO_RERANK_EXPERIMENT_ID,
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_LAYER_RERANK_ID,
      "激进改写与语义重排探索实验",
      "探索激进改写 + 语义重排对长尾零结果率的影响，零结果护栏阈值 8%",
      "running",
      0,
      5000,
      "control",
      "user",
      "{}",
      JSON.stringify({ type: "always" }),
      null,
      1,
      0.08,
      null,
      null,
      null,
      false,
      analysisParams,
      DEMO_QUERY_SET_ID,
      JSON.stringify([DEMO_CLUSTER_RANKING]),
      null,
      ids.opsId,
      isoAtDay(anchor, 4, 9, 0),
      null,
      isoAtDay(anchor, 5, 9, 0),
      anchor.toISOString(),
    ],
    [
      DEMO_SYNONYM_EXPERIMENT_ID,
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_LAYER_MAIN_ID,
      "同义词与手机壳降权一期实验",
      "验证 iphone16pro 同义词扩展 + 配件降权 + 冰袖改写一期方案（已人工确认 rollout）",
      "concluded",
      0,
      10000,
      "control",
      "user",
      "{}",
      JSON.stringify({ type: "always" }),
      null,
      1,
      0.05,
      100,
      0.2,
      0.02,
      false,
      analysisParams,
      DEMO_QUERY_SET_ID,
      JSON.stringify([DEMO_CLUSTER_PHONE_CASE, DEMO_CLUSTER_ZERO_SLEEVE]),
      "rollout",
      ids.adminId,
      isoAtDay(anchor, 13, 8, 0),
      isoAtDay(anchor, 7, 17, 30),
      isoAtDay(anchor, 13, 8, 0),
      isoAtDay(anchor, 7, 17, 30),
    ],
    [
      DEMO_MOBILE_BOOST_EXPERIMENT_ID,
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_LAYER_PROMO_ID,
      "移动端大促置顶策略实验",
      "验证大促期间移动端置顶策略对点击率的提升，样本量尚不显著（已暂停）",
      "paused",
      0,
      3000,
      "control",
      "user",
      "{}",
      JSON.stringify({ type: "always" }),
      null,
      1,
      0.12,
      100,
      0.2,
      0.02,
      false,
      analysisParams,
      DEMO_QUERY_SET_ID,
      JSON.stringify([DEMO_CLUSTER_RANKING]),
      null,
      ids.adminId,
      isoAtDay(anchor, 6, 9, 0),
      null,
      isoAtDay(anchor, 6, 9, 0),
      isoAtDay(anchor, 3, 17, 0),
    ],
    [
      DEMO_SHOP_EXPERIMENT_ID,
      tenantId,
      DEMO_SHOP_PROJECT_ID,
      DEMO_LAYER_SHOP_ID,
      "官方旗舰店加权实验",
      "验证商家搜索中官方旗舰店加权与违规店铺屏蔽策略（草稿待启动）",
      "draft",
      0,
      10000,
      "control",
      "user",
      "{}",
      JSON.stringify({ type: "always" }),
      null,
      1,
      0.08,
      120,
      0.15,
      0.02,
      false,
      analysisParams,
      DEMO_SHOP_QUERY_SET_ID,
      JSON.stringify([DEMO_CLUSTER_SHOP_001]),
      null,
      ids.reviewerId,
      null,
      null,
      isoAtDay(anchor, 2, 10, 0),
      isoAtDay(anchor, 2, 10, 0),
    ],
    [
      DEMO_LTR_GMV_EXPERIMENT_ID,
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_LAYER_MAIN_ID,
      "主搜 GMV 精排模型 v3 灰度实验",
      "验证主搜多目标 GMV 精排 v3 与语义重排双阶段管线相对当前线上规则的 CTR/CVR/GMV 表现（草稿待启动）",
      "draft",
      0,
      10000,
      "control",
      "user",
      "{}",
      JSON.stringify({ type: "always" }),
      null,
      1,
      0.08,
      120,
      0.15,
      0.02,
      false,
      analysisParams,
      DEMO_QUERY_SET_ID,
      JSON.stringify([DEMO_CLUSTER_TAIL_CTR]),
      null,
      ids.adminId,
      null,
      null,
      isoAtDay(anchor, 2, 10, 30),
      isoAtDay(anchor, 2, 10, 30),
    ],
  ];
  const experimentRowsWithMetrics = experimentRows.map((row) => {
    const zero = row[15] as number | null;
    const p95 = row[16] as number | null;
    const ctr = row[17] as number | null;
    const error = row[18] as number | null;
    const rules: Array<Record<string, unknown>> = [];
    if (zero !== null && zero !== undefined) {
      rules.push({ metric_key: "zero_result_rate", operator: "max", threshold: zero, severity: "critical", min_sample_per_arm: 50 });
    }
    if (p95 !== null && p95 !== undefined) {
      rules.push({ metric_key: "p95_latency_ms", operator: "max", threshold: p95, severity: "critical", min_sample_per_arm: 50 });
    }
    if (ctr !== null && ctr !== undefined) {
      rules.push({ metric_key: "ctr", operator: "relative_drop_max", threshold: ctr, severity: "critical", min_sample_per_arm: 100 });
    }
    if (error !== null && error !== undefined) {
      rules.push({ metric_key: "error_rate", operator: "max", threshold: error, severity: "critical", min_sample_per_arm: 50 });
    }
    const isLtr = row[0] === DEMO_LTR_GMV_EXPERIMENT_ID;
    const primary = isLtr ? "conversion_rate" : "ctr";
    const secondary = isLtr
      ? ["ctr", "first_click_mrr", "zero_result_rate"]
      : ["conversion_rate", "first_click_mrr", "zero_result_rate"];
    return [
      ...row,
      "pure_search",
      primary,
      JSON.stringify(secondary),
      JSON.stringify(rules),
    ];
  });
  await insertBatch(
    tx,
    "exp_experiments",
    [
      "id",
      "tenant_id",
      "project_id",
      "layer_id",
      "name",
      "description",
      "status",
      "range_start",
      "range_end",
      "unallocated",
      "assignment_unit",
      "targeting",
      "trigger",
      "query_set",
      "config_version",
      "guardrail_zero_result_max",
      "guardrail_p95_latency_max_ms",
      "guardrail_ctr_drop_max_rel",
      "guardrail_error_rate_max",
      "guardrail_auto_pause",
      "analysis_params_json",
      "query_set_id",
      "linked_cluster_ids_json",
      "decision",
      "created_by",
      "started_at",
      "concluded_at",
      "created_at",
      "updated_at",
      "experiment_profile",
      "primary_metric_id",
      "secondary_metric_ids_json",
      "guardrail_configs_json",
    ],
    experimentRowsWithMetrics,
  );

  /* Variants --------------------------------------------------------- */
  const variantRows: Array<Array<unknown>> = [
    ["exp_var_demo_control", DEMO_EXPERIMENT_ID, "control", "对照组（当前线上 v1）", 0, 5000, true, DEMO_RELEASE_V1, "{}", "{}", isoAtDay(anchor, 10, 9, 0)],
    ["exp_var_demo_v2", DEMO_EXPERIMENT_ID, "v2", "实验组（Main v1 + 手机壳优化包）", 5000, 10000, false, DEMO_RELEASE_V1, "{}", JSON.stringify({ overlay_ruleset_version: DEMO_OV_PHONE_RELEASE_V1 }), isoAtDay(anchor, 10, 9, 0)],
    ["exp_var_rerank_control", DEMO_RERANK_EXPERIMENT_ID, "control", "对照组（当前线上）", 0, 2500, true, DEMO_RELEASE_V1, "{}", "{}", isoAtDay(anchor, 5, 9, 0)],
    ["exp_var_rerank_v2", DEMO_RERANK_EXPERIMENT_ID, "rerank_v2", "实验组（激进改写 + 极速词法管线）", 2500, 5000, false, DEMO_RELEASE_V1, JSON.stringify({ aggressive_rewrite: true }), JSON.stringify({ pipeline: { profile: "fast-lexical", version: DEMO_PIPELINE_FAST_V1 } }), isoAtDay(anchor, 5, 9, 0)],
    ["exp_var_synonym_control", DEMO_SYNONYM_EXPERIMENT_ID, "control", "对照组（一期前线上）", 0, 5000, true, null, "{}", "{}", isoAtDay(anchor, 13, 8, 0)],
    ["exp_var_synonym_v1", DEMO_SYNONYM_EXPERIMENT_ID, "v1", "实验组（同义词 + 手机壳降权 + 冰袖改写）", 5000, 10000, false, DEMO_RELEASE_V1, "{}", "{}", isoAtDay(anchor, 13, 8, 0)],
    ["exp_var_mobile_control", DEMO_MOBILE_BOOST_EXPERIMENT_ID, "control", "对照组（常规排序）", 0, 1500, true, DEMO_RELEASE_V1, "{}", "{}", isoAtDay(anchor, 6, 9, 0)],
    ["exp_var_mobile_promo", DEMO_MOBILE_BOOST_EXPERIMENT_ID, "promo_v1", "实验组（大促临时加权活动包）", 1500, 3000, false, DEMO_RELEASE_V1, JSON.stringify({ promo: true }), JSON.stringify({ overlay_ruleset_version: DEMO_OV_CAMPAIGN_RELEASE_V1, pipeline: { profile: "default" } }), isoAtDay(anchor, 6, 9, 0)],
    ["exp_var_shop_control", DEMO_SHOP_EXPERIMENT_ID, "control", "对照组（当前线上）", 0, 5000, true, DEMO_SHOP_RELEASE_V1, "{}", "{}", isoAtDay(anchor, 2, 10, 0)],
    ["exp_var_shop_flagship", DEMO_SHOP_EXPERIMENT_ID, "flagship_v1", "实验组（官方旗舰店加权）", 5000, 10000, false, DEMO_SHOP_RELEASE_V1, JSON.stringify({ flagship_boost: true }), "{}", isoAtDay(anchor, 2, 10, 0)],
    ["exp_var_ltr_gmv_control", DEMO_LTR_GMV_EXPERIMENT_ID, "control", "对照组（当前线上）", 0, 5000, true, DEMO_RELEASE_V1, "{}", "{}", isoAtDay(anchor, 2, 10, 30)],
    ["exp_var_ltr_gmv_v3", DEMO_LTR_GMV_EXPERIMENT_ID, "ltr_gmv_v3", "实验组（GMV 精排 v3 + 语义重排）", 5000, 10000, false, DEMO_RELEASE_V1, JSON.stringify({ ranking_model_id: DEMO_RANKING_MODEL_GMV_ID, ranking_model_version_id: DEMO_RANKING_VERSION_GMV_V3_ID }), JSON.stringify({ pipeline: { profile: "ltr-gmv-rank", version: DEMO_PIPELINE_LTR_GMV_V1 } }), isoAtDay(anchor, 2, 10, 30)],
  ];
  await insertBatch(
    tx,
    "exp_variants",
    ["id", "experiment_id", "variant_key", "name", "sub_start", "sub_end", "is_control", "ruleset_version", "payload", "algorithm_params_json", "created_at"],
    variantRows,
  );

  /* Events ----------------------------------------------------------- */
  const rankPlan: ExperimentEventPlan = {
    experimentId: DEMO_EXPERIMENT_ID,
    shortId: "rank",
    projectId: DEMO_PROJECT_ID,
    startDayOffset: 9,
    endDayOffset: 0,
    configVersion: 2,
    variants: [
      {
        variantKey: "control",
        isControl: true,
        rulesetVersion: DEMO_RELEASE_V1,
        dailyExposures: [118, 122, 120, 121, 119, 123, 117, 120, 122, 118],
        totalClicks: 178,
        totalConversions: 35,
        totalZeroResults: 37,
        totalRewrites: 0,
        zeroBucketWeights: [0.35, 0.35, 0.3],
        clickRankWeights: [35, 26, 13, 10, 9, 7],
        latencyP95: 46,
      },
      {
        variantKey: "v2",
        isControl: false,
        rulesetVersion: DEMO_OV_PHONE_RELEASE_V1,
        dailyExposures: [118, 122, 120, 121, 119, 123, 117, 120, 122, 118],
        totalClicks: 235,
        totalConversions: 54,
        totalZeroResults: 11,
        totalRewrites: 96,
        zeroBucketWeights: [0.3, 0.4, 0.3],
        clickRankWeights: [55, 27, 10, 5, 2, 1],
        latencyP95: 49,
      },
    ],
  };
  const rerankPlan: ExperimentEventPlan = {
    experimentId: DEMO_RERANK_EXPERIMENT_ID,
    shortId: "rerank",
    projectId: DEMO_PROJECT_ID,
    startDayOffset: 4,
    endDayOffset: 0,
    configVersion: 1,
    variants: [
      {
        variantKey: "control",
        isControl: true,
        rulesetVersion: DEMO_RELEASE_V1,
        dailyExposures: [58, 62, 60, 61, 59],
        totalClicks: 45,
        totalConversions: 8,
        totalZeroResults: 3,
        totalRewrites: 0,
        zeroBucketWeights: [0.3, 0.4, 0.3],
        clickRankWeights: [35, 26, 13, 10, 9, 7],
        latencyP95: 48,
      },
      {
        variantKey: "rerank_v2",
        isControl: false,
        rulesetVersion: DEMO_RELEASE_V1,
        dailyExposures: [58, 62, 60, 61, 59],
        totalClicks: 48,
        totalConversions: 10,
        totalZeroResults: 44,
        totalRewrites: 72,
        zeroBucketWeights: [0.02, 0.1, 0.88],
        clickRankWeights: [30, 24, 16, 12, 10, 8],
        latencyP95: 58,
      },
    ],
  };
  const synonymPlan: ExperimentEventPlan = {
    experimentId: DEMO_SYNONYM_EXPERIMENT_ID,
    shortId: "syn",
    projectId: DEMO_PROJECT_ID,
    startDayOffset: 13,
    endDayOffset: 7,
    configVersion: 1,
    variants: [
      {
        variantKey: "control",
        isControl: true,
        rulesetVersion: null,
        dailyExposures: [92, 94, 93, 91, 95, 93, 93],
        totalClicks: 130,
        totalConversions: 16,
        totalZeroResults: 30,
        totalRewrites: 0,
        zeroBucketWeights: [0.35, 0.35, 0.3],
        clickRankWeights: [35, 26, 13, 10, 9, 7],
        latencyP95: 44,
      },
      {
        variantKey: "v1",
        isControl: false,
        rulesetVersion: DEMO_RELEASE_V1,
        dailyExposures: [92, 94, 93, 91, 95, 93, 93],
        totalClicks: 167,
        totalConversions: 22,
        totalZeroResults: 8,
        totalRewrites: 45,
        zeroBucketWeights: [0.35, 0.35, 0.3],
        clickRankWeights: [48, 27, 12, 7, 4, 2],
        latencyP95: 46,
      },
    ],
  };
  const mobilePlan: ExperimentEventPlan = {
    experimentId: DEMO_MOBILE_BOOST_EXPERIMENT_ID,
    shortId: "mobile",
    projectId: DEMO_PROJECT_ID,
    startDayOffset: 6,
    endDayOffset: 3,
    configVersion: 1,
    variants: [
      {
        variantKey: "control",
        isControl: true,
        rulesetVersion: DEMO_RELEASE_V1,
        dailyExposures: [38, 42, 41, 39],
        totalClicks: 24,
        totalConversions: 4,
        totalZeroResults: 6,
        totalRewrites: 0,
        zeroBucketWeights: [0.35, 0.35, 0.3],
        clickRankWeights: [35, 26, 13, 10, 9, 7],
        latencyP95: 50,
      },
      {
        variantKey: "promo_v1",
        isControl: false,
        rulesetVersion: DEMO_RELEASE_V1,
        dailyExposures: [38, 42, 41, 39],
        totalClicks: 25,
        totalConversions: 5,
        totalZeroResults: 5,
        totalRewrites: 18,
        zeroBucketWeights: [0.35, 0.35, 0.3],
        clickRankWeights: [36, 26, 13, 10, 8, 7],
        latencyP95: 52,
      },
    ],
  };

  const eventRows = [
    ...buildExperimentEventRows(ctx, rankPlan, {
      control: DEMO_RELEASE_V1,
      v2: DEMO_OV_PHONE_RELEASE_V1,
    }),
    ...buildExperimentEventRows(ctx, rerankPlan, {
      control: DEMO_RELEASE_V1,
      rerank_v2: DEMO_RELEASE_V1,
    }),
    ...buildExperimentEventRows(ctx, synonymPlan, {
      control: null,
      v1: DEMO_RELEASE_V1,
    }),
    ...buildExperimentEventRows(ctx, mobilePlan, {
      control: DEMO_RELEASE_V1,
      promo_v1: DEMO_RELEASE_V1,
    }),
  ];
  await insertBatch(
    tx,
    "exp_events",
    [
      "id",
      "tenant_id",
      "project_id",
      "experiment_id",
      "variant_key",
      "event_name",
      "unit_id",
      "event_id",
      "config_version",
      "ruleset_version",
      "query_hash",
      "trace_id",
      "rank",
      "item_id",
      "result_count",
      "took_ms",
      "first_click_rank",
      "latency_ms",
      "rewritten",
      "query_bucket",
      "props",
      "context",
      "occurred_at",
      "received_at",
    ],
    eventRows,
    { maxParams: 600 },
  );

  /* Guardrail alert -------------------------------------------------- */
  const rerankExposures = 300;
  const rerankZeros = 44;
  const rerankRate = rerankZeros / rerankExposures;
  const alertAt = isoAtDay(anchor, 1, 16, 20);
  await insertBatch(
    tx,
    "exp_alerts",
    [
      "id",
      "tenant_id",
      "project_id",
      "experiment_id",
      "alert_type",
      "severity",
      "variant_key",
      "message",
      "details",
      "suggested_conclusion",
      "status",
      "acknowledged_by",
      "acknowledged_at",
      "resolved_by",
      "resolved_at",
      "resolution_note",
      "created_at",
      "updated_at",
    ],
    [
      [
        "expa_demo_rerank_critical",
        tenantId,
        DEMO_PROJECT_ID,
        DEMO_RERANK_EXPERIMENT_ID,
        "zero_result_guardrail",
        "critical",
        "rerank_v2",
        `实验组 rerank_v2 零结果率 ${(rerankRate * 100).toFixed(2)}% 超过护栏阈值 ${(0.08 * 100).toFixed(2)}%`,
        JSON.stringify({
          threshold: 0.08,
          rate: Number(rerankRate.toFixed(6)),
          exposure_count: rerankExposures,
          zero_result_count: rerankZeros,
          variant_key: "rerank_v2",
          experiment_id: DEMO_RERANK_EXPERIMENT_ID,
        }),
        "rollback",
        "open",
        null,
        null,
        null,
        null,
        null,
        alertAt,
        alertAt,
      ],
    ],
  );

  /* Conclusion & lifecycle events ------------------------------------ */
  const conclusionAt = isoAtDay(anchor, 7, 17, 30);
  await insertBatch(
    tx,
    "exp_conclusions",
    ["id", "tenant_id", "project_id", "experiment_id", "decision", "variant_key", "ruleset_version", "reason", "human_confirmed", "decided_by", "evidence", "created_at"],
    [
      [
        "expc_demo_synonym_v1",
        tenantId,
        DEMO_PROJECT_ID,
        DEMO_SYNONYM_EXPERIMENT_ID,
        "rollout",
        "v1",
        DEMO_RELEASE_V1,
        "同义词与手机壳降权一期实验 CTR 相对提升 28% 且零结果率显著下降，人工确认全量上线。",
        true,
        ids.opsId,
        JSON.stringify({
          cluster_ids: [DEMO_CLUSTER_PHONE_CASE, DEMO_CLUSTER_ZERO_SLEEVE],
          activate_winner: true,
          ruleset_version: DEMO_RELEASE_V1,
          overlay_ruleset_version: DEMO_OV_SYNONYM_RELEASE_V1,
          ctr_relative_lift: 0.284,
          z_test_p_value: 0.0146,
          zero_result_rate: { control: 0.0461, treatment: 0.0123 },
        }),
        conclusionAt,
      ],
    ],
  );

  const lifecycleRows: Array<Array<unknown>> = [
    [
      "exple_demo_001",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_EXPERIMENT_ID,
      "started",
      "user",
      ids.adminId,
      "启动主搜规则 v2 综合优化实验（50/50 分流，覆盖主搜全量流量）",
      "draft",
      "running",
      0,
      10000,
      JSON.stringify({ traffic_pct: 100, variants: ["control", "v2"] }),
      isoAtDay(anchor, 9, 8, 0),
    ],
    [
      "exple_demo_002",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_RERANK_EXPERIMENT_ID,
      "started",
      "user",
      ids.opsId,
      "启动语义重排探索实验，设置零结果护栏阈值 8%",
      "draft",
      "running",
      0,
      5000,
      JSON.stringify({ traffic_pct: 50, variants: ["control", "rerank_v2"] }),
      isoAtDay(anchor, 4, 9, 0),
    ],
    [
      "exple_demo_004",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_SYNONYM_EXPERIMENT_ID,
      "started",
      "user",
      ids.adminId,
      "启动同义词与手机壳降权一期实验",
      "draft",
      "running",
      0,
      10000,
      JSON.stringify({ traffic_pct: 100, variants: ["control", "v1"] }),
      isoAtDay(anchor, 13, 8, 0),
    ],
    [
      "exple_demo_005",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_SYNONYM_EXPERIMENT_ID,
      "concluded",
      "user",
      ids.opsId,
      "同义词与手机壳降权一期实验 CTR 显著提升，人工确认 rollout",
      "running",
      "concluded",
      null,
      null,
      JSON.stringify({
        decision: "rollout",
        variant_key: "v1",
        ruleset_version: DEMO_RELEASE_V1,
        cluster_ids: [DEMO_CLUSTER_PHONE_CASE, DEMO_CLUSTER_ZERO_SLEEVE],
        activate_winner: true,
      }),
      conclusionAt,
    ],
    [
      "exple_demo_003",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_MOBILE_BOOST_EXPERIMENT_ID,
      "started",
      "user",
      ids.adminId,
      "启动移动端大促置顶策略实验",
      "draft",
      "running",
      0,
      3000,
      JSON.stringify({ traffic_pct: 30, variants: ["control", "promo_v1"] }),
      isoAtDay(anchor, 6, 9, 0),
    ],
    [
      "exple_demo_006",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_MOBILE_BOOST_EXPERIMENT_ID,
      "paused",
      "user",
      ids.opsId,
      "大促预热窗口结束，样本量暂不足以判定胜负，先暂停实验",
      "running",
      "paused",
      0,
      3000,
      JSON.stringify({ reason_code: "insufficient_sample" }),
      isoAtDay(anchor, 3, 17, 0),
    ],
  ];
  lifecycleRows.sort((left, right) => String(left[13]).localeCompare(String(right[13])));
  await insertBatch(
    tx,
    "exp_lifecycle_events",
    [
      "id",
      "tenant_id",
      "project_id",
      "experiment_id",
      "event_type",
      "actor_type",
      "actor_id",
      "reason",
      "from_status",
      "to_status",
      "range_start",
      "range_end",
      "payload_json",
      "created_at",
    ],
    lifecycleRows,
  );
  void utcDayBucket;
}
