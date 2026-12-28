import { createDemoSearchEngine, getDemoCatalog } from "@verqua/demo-search";
import type { PlatformDatabase } from "@verqua/platform";
import { queryHash, sha256Hex } from "@verqua/shared";
import { ipwWeightForRank } from "@verqua/telemetry";
import {
  DEMO_CATALOG_PRODUCTS,
  DEMO_MAIN_EVAL_QUERIES,
  DEMO_PROJECT_ID,
  DEMO_REALTIME_SOURCE_ID,
  DEMO_SHOP_EVAL_QUERIES,
  DEMO_SHOP_PROJECT_ID,
  DEMO_WAREHOUSE_SOURCE_ID,
  type DemoSeedContext,
} from "./constants.js";
import { insertBatch } from "./insert.js";
import {
  createNamedRng,
  dayStartAgo,
  DAY_MS,
  hashSeed,
  HOUR_MS,
  hourStartAgo,
  isWeekendUtc,
  pickWeighted,
  utcDateKey,
  utcDayBucket,
  utcDayStart,
  utcHourBucket,
  utcHourStart,
} from "./prng.js";

interface QueryMetricsProfile {
  key: string;
  query: string;
  projectId: string;
  category: string;
  basePv: number;
  zeroBefore: number;
  zeroAfter: number;
  ctrBefore: number;
  ctrAfter: number;
  cvrBefore: number;
  cvrAfter: number;
  rewriteBefore: number;
  rewriteAfter: number;
  improvedFrom: number | null;
}

function profile(
  key: string,
  query: string,
  projectId: string,
  category: string,
  basePv: number,
  values: {
    zeroBefore: number;
    zeroAfter: number;
    ctrBefore: number;
    ctrAfter: number;
    cvrBefore: number;
    cvrAfter: number;
    rewriteBefore?: number;
    rewriteAfter?: number;
    improvedFrom?: number | null;
  },
): QueryMetricsProfile {
  return {
    key,
    query,
    projectId,
    category,
    basePv,
    zeroBefore: values.zeroBefore,
    zeroAfter: values.zeroAfter,
    ctrBefore: values.ctrBefore,
    ctrAfter: values.ctrAfter,
    cvrBefore: values.cvrBefore,
    cvrAfter: values.cvrAfter,
    rewriteBefore: values.rewriteBefore ?? 0,
    rewriteAfter: values.rewriteAfter ?? 0,
    improvedFrom: values.improvedFrom === undefined ? 6 : values.improvedFrom,
  };
}

const MAIN_METRIC_PROFILES: QueryMetricsProfile[] = [
  profile("iphone16pro", "iphone16pro", DEMO_PROJECT_ID, "手机", 4200, {
    zeroBefore: 0.46, zeroAfter: 0.01, ctrBefore: 0.05, ctrAfter: 0.21, cvrBefore: 0.015, cvrAfter: 0.045, rewriteBefore: 0.02, rewriteAfter: 0.35,
  }),
  profile("sun_sleeve", "防晒冰袖男", DEMO_PROJECT_ID, "服饰", 1600, {
    zeroBefore: 0.95, zeroAfter: 0.012, ctrBefore: 0.04, ctrAfter: 0.2, cvrBefore: 0.01, cvrAfter: 0.04, rewriteBefore: 0, rewriteAfter: 0.85,
  }),
  profile("anc_headphone", "主动降噪耳机", DEMO_PROJECT_ID, "数码", 2100, {
    zeroBefore: 0.8, zeroAfter: 0.012, ctrBefore: 0.045, ctrAfter: 0.22, cvrBefore: 0.012, cvrAfter: 0.045, rewriteBefore: 0, rewriteAfter: 0.55,
  }),
  profile("delonghi", "Delonghi咖啡机", DEMO_PROJECT_ID, "家电", 900, {
    zeroBefore: 0.62, zeroAfter: 0.58, ctrBefore: 0.04, ctrAfter: 0.05, cvrBefore: 0.01, cvrAfter: 0.012, improvedFrom: null,
  }),
  profile("keyboard", "机械键盘", DEMO_PROJECT_ID, "数码", 2600, {
    zeroBefore: 0.05, zeroAfter: 0.04, ctrBefore: 0.065, ctrAfter: 0.075, cvrBefore: 0.015, cvrAfter: 0.02, improvedFrom: 6,
  }),
  profile("camping_light", "户外露营灯", DEMO_PROJECT_ID, "户外", 1200, {
    zeroBefore: 0.28, zeroAfter: 0.26, ctrBefore: 0.055, ctrAfter: 0.06, cvrBefore: 0.012, cvrAfter: 0.013, improvedFrom: null,
  }),
  profile("kids_sun", "儿童防晒衣", DEMO_PROJECT_ID, "服饰", 1900, {
    zeroBefore: 0.22, zeroAfter: 0.2, ctrBefore: 0.06, ctrAfter: 0.065, cvrBefore: 0.014, cvrAfter: 0.015, improvedFrom: null,
  }),
  profile("fake_headphone", "高仿耳机", DEMO_PROJECT_ID, "数码", 1100, {
    zeroBefore: 0.04, zeroAfter: 0.04, ctrBefore: 0.05, ctrAfter: 0.05, cvrBefore: 0.01, cvrAfter: 0.01, improvedFrom: null,
  }),
  profile("violation", "违禁测试词", DEMO_PROJECT_ID, "违禁测试类目", 60, {
    zeroBefore: 0.95, zeroAfter: 0.95, ctrBefore: 0, ctrAfter: 0, cvrBefore: 0, cvrAfter: 0, improvedFrom: null,
  }),
  profile("wireless_anc", "无线降噪耳机", DEMO_PROJECT_ID, "数码", 3400, {
    zeroBefore: 0.03, zeroAfter: 0.02, ctrBefore: 0.16, ctrAfter: 0.18, cvrBefore: 0.03, cvrAfter: 0.035, rewriteAfter: 0.1, improvedFrom: 6,
  }),
  profile("coffee", "咖啡机", DEMO_PROJECT_ID, "家电", 1700, {
    zeroBefore: 0.04, zeroAfter: 0.03, ctrBefore: 0.17, ctrAfter: 0.18, cvrBefore: 0.03, cvrAfter: 0.035, improvedFrom: 6,
  }),
  profile("speaker", "蓝牙音箱", DEMO_PROJECT_ID, "数码", 3900, {
    zeroBefore: 0.02, zeroAfter: 0.02, ctrBefore: 0.18, ctrAfter: 0.19, cvrBefore: 0.032, cvrAfter: 0.035, improvedFrom: 6,
  }),
  profile("running_shoes", "运动跑鞋男", DEMO_PROJECT_ID, "运动", 3600, {
    zeroBefore: 0.03, zeroAfter: 0.025, ctrBefore: 0.17, ctrAfter: 0.18, cvrBefore: 0.03, cvrAfter: 0.033, improvedFrom: 6,
  }),
  profile("ergo_chair", "人体工学椅", DEMO_PROJECT_ID, "家居", 2800, {
    zeroBefore: 0.04, zeroAfter: 0.035, ctrBefore: 0.15, ctrAfter: 0.16, cvrBefore: 0.025, cvrAfter: 0.028, improvedFrom: 6,
  }),
  profile("jacket", "冲锋衣三合一", DEMO_PROJECT_ID, "服饰", 2000, {
    zeroBefore: 0.03, zeroAfter: 0.025, ctrBefore: 0.16, ctrAfter: 0.17, cvrBefore: 0.03, cvrAfter: 0.032, improvedFrom: 6,
  }),
  profile("iphone16pro_en", "iPhone 16 Pro", DEMO_PROJECT_ID, "手机", 3800, {
    zeroBefore: 0.05, zeroAfter: 0.015, ctrBefore: 0.09, ctrAfter: 0.2, cvrBefore: 0.02, cvrAfter: 0.04, improvedFrom: 6,
  }),
  profile("sunscreen", "防晒霜", DEMO_PROJECT_ID, "美妆", 3300, {
    zeroBefore: 0.03, zeroAfter: 0.025, ctrBefore: 0.15, ctrAfter: 0.16, cvrBefore: 0.028, cvrAfter: 0.03, improvedFrom: 6,
  }),
  profile("lipstick", "口红", DEMO_PROJECT_ID, "美妆", 2500, {
    zeroBefore: 0.02, zeroAfter: 0.02, ctrBefore: 0.14, ctrAfter: 0.15, cvrBefore: 0.025, cvrAfter: 0.028, improvedFrom: 6,
  }),
  profile("balance_bike", "儿童平衡车三岁", DEMO_PROJECT_ID, "母婴", 420, {
    zeroBefore: 0.35, zeroAfter: 0.33, ctrBefore: 0.06, ctrAfter: 0.065, cvrBefore: 0.01, cvrAfter: 0.012, improvedFrom: null,
  }),
  profile("yoga_mat", "折叠瑜伽垫加厚", DEMO_PROJECT_ID, "运动", 380, {
    zeroBefore: 0.18, zeroAfter: 0.17, ctrBefore: 0.055, ctrAfter: 0.06, cvrBefore: 0.01, cvrAfter: 0.011, improvedFrom: null,
  }),
  profile("backpack", "旅行双肩包防盗", DEMO_PROJECT_ID, "箱包", 520, {
    zeroBefore: 0.15, zeroAfter: 0.14, ctrBefore: 0.06, ctrAfter: 0.065, cvrBefore: 0.012, cvrAfter: 0.013, improvedFrom: null,
  }),
  profile("nonstick_pan", "不粘锅电磁炉通用", DEMO_PROJECT_ID, "家居", 460, {
    zeroBefore: 0.12, zeroAfter: 0.11, ctrBefore: 0.07, ctrAfter: 0.075, cvrBefore: 0.015, cvrAfter: 0.016, improvedFrom: null,
  }),
];

const SHOP_METRIC_PROFILES: QueryMetricsProfile[] = [
  profile("shop_apple", "苹果官方旗舰店", DEMO_SHOP_PROJECT_ID, "手机", 2200, {
    zeroBefore: 0.02, zeroAfter: 0.015, ctrBefore: 0.18, ctrAfter: 0.2, cvrBefore: 0.035, cvrAfter: 0.04, improvedFrom: 3,
  }),
  profile("shop_sony", "索尼旗舰店", DEMO_SHOP_PROJECT_ID, "数码", 1400, {
    zeroBefore: 0.03, zeroAfter: 0.02, ctrBefore: 0.16, ctrAfter: 0.18, cvrBefore: 0.03, cvrAfter: 0.034, improvedFrom: 3,
  }),
  profile("shop_delonghi", "德龙官方店", DEMO_SHOP_PROJECT_ID, "家电", 980, {
    zeroBefore: 0.08, zeroAfter: 0.04, ctrBefore: 0.12, ctrAfter: 0.15, cvrBefore: 0.022, cvrAfter: 0.028, improvedFrom: 3,
  }),
  profile("shop_banxia", "蕉下防晒旗舰店", DEMO_SHOP_PROJECT_ID, "服饰", 760, {
    zeroBefore: 0.04, zeroAfter: 0.025, ctrBefore: 0.15, ctrAfter: 0.17, cvrBefore: 0.03, cvrAfter: 0.034, improvedFrom: 3,
  }),
  profile("shop_flagship", "官方旗舰店", DEMO_SHOP_PROJECT_ID, "综合", 3000, {
    zeroBefore: 0.03, zeroAfter: 0.03, ctrBefore: 0.08, ctrAfter: 0.085, cvrBefore: 0.015, cvrAfter: 0.016, improvedFrom: null,
  }),
  profile("shop_sports", "运动鞋专营店", DEMO_SHOP_PROJECT_ID, "运动", 520, {
    zeroBefore: 0.05, zeroAfter: 0.045, ctrBefore: 0.09, ctrAfter: 0.095, cvrBefore: 0.02, cvrAfter: 0.021, improvedFrom: null,
  }),
];

const ALL_METRIC_PROFILES = [...MAIN_METRIC_PROFILES, ...SHOP_METRIC_PROFILES];

const HOURLY_CORE_KEYS = [
  "iphone16pro",
  "sun_sleeve",
  "anc_headphone",
  "wireless_anc",
  "keyboard",
  "camping_light",
  "kids_sun",
  "coffee",
  "speaker",
  "sunscreen",
];

const DIURNAL_FACTORS = [
  0.35, 0.28, 0.24, 0.22, 0.22, 0.25, 0.35, 0.55, 0.75, 0.95, 1.1, 1.25,
  1.45, 1.5, 1.3, 1.15, 1.1, 1.15, 1.3, 1.55, 1.85, 1.95, 1.55, 0.9,
];

function ratesAt(profile: QueryMetricsProfile, dayOffset: number) {
  const improved = profile.improvedFrom !== null && dayOffset <= profile.improvedFrom;
  return {
    zero: improved ? profile.zeroAfter : profile.zeroBefore,
    ctr: improved ? profile.ctrAfter : profile.ctrBefore,
    cvr: improved ? profile.cvrAfter : profile.cvrBefore,
    rewrite: improved ? profile.rewriteAfter : profile.rewriteBefore,
  };
}

function buildDailyMetrics(
  ctx: DemoSeedContext,
): Array<Array<unknown>> {
  const rng = createNamedRng("telemetry-daily-v2");
  const rows: Array<Array<unknown>> = [];
  for (let profileIndex = 0; profileIndex < ALL_METRIC_PROFILES.length; profileIndex += 1) {
    const item = ALL_METRIC_PROFILES[profileIndex]!;
    const hash = queryHash(item.query);
    for (let dayOffset = 13; dayOffset >= 0; dayOffset -= 1) {
      const dayStart = dayStartAgo(ctx.anchor, dayOffset);
      const weekendFactor = isWeekendUtc(dayStart) ? 1 + (0.18 + rng() * 0.07) : 1;
      const noise = 0.92 + rng() * 0.16;
      const pv = Math.max(12, Math.round(item.basePv * weekendFactor * noise));
      const rates = ratesAt(item, dayOffset);
      const zeroResultCount = Math.min(pv, Math.round(pv * rates.zero));
      const clicks = Math.min(pv, Math.round(pv * rates.ctr));
      const conversions = Math.min(clicks, Math.round(pv * rates.cvr));
      const rewriteCount = Math.min(pv, Math.round(pv * rates.rewrite));
      const bucketStart = utcDayBucket(dayStart);
      const updatedAt =
        dayOffset === 0
          ? ctx.at
          : new Date(dayStart.getTime() + 23 * HOUR_MS).toISOString();
      const projectKey = item.projectId === DEMO_PROJECT_ID ? "main" : "shop";
      rows.push([
        `tqm_daily_${projectKey}_${String(profileIndex + 1).padStart(2, "0")}_${utcDateKey(dayStart)}`,
        ctx.ids.tenantId,
        item.projectId,
        "production",
        hash,
        item.query,
        bucketStart,
        "embedded",
        pv,
        zeroResultCount,
        clicks,
        conversions,
        rewriteCount,
        updatedAt,
      ]);
    }
  }
  return rows;
}

function buildHourlyMetrics(ctx: DemoSeedContext): Array<Array<unknown>> {
  const rng = createNamedRng("telemetry-hourly-v2");
  const rows: Array<Array<unknown>> = [];
  const anchorDayStart = utcDayStart(ctx.anchor);
  for (let hourIndex = 0; hourIndex < 48; hourIndex += 1) {
    const hoursBack = 47 - hourIndex;
    const bucket = hourStartAgo(ctx.anchor, hoursBack);
    const bucketStart = utcHourBucket(bucket);
    const hourOfDay = bucket.getUTCHours();
    const dayOffset = Math.max(
      0,
      Math.round((anchorDayStart.getTime() - utcDayStart(bucket).getTime()) / DAY_MS),
    );
    const factor = DIURNAL_FACTORS[hourOfDay] ?? 1;
    for (let profileIndex = 0; profileIndex < HOURLY_CORE_KEYS.length; profileIndex += 1) {
      const item = MAIN_METRIC_PROFILES.find((entry) => entry.key === HOURLY_CORE_KEYS[profileIndex])!;
      const rates = ratesAt(item, dayOffset);
      const noise = 0.88 + rng() * 0.24;
      const pv = Math.max(
        4,
        Math.round((item.basePv / 24) * factor * noise),
      );
      const zeroResultCount = Math.min(pv, Math.round(pv * rates.zero));
      const clicks = Math.min(pv, Math.round(pv * rates.ctr));
      const conversions = Math.min(clicks, Math.round(pv * rates.cvr));
      const rewriteCount = Math.min(pv, Math.round(pv * rates.rewrite));
      const updatedAt =
        hoursBack === 0
          ? ctx.at
          : new Date(bucket.getTime() + HOUR_MS).toISOString();
      rows.push([
        `tqm_hourly_${String(profileIndex + 1).padStart(2, "0")}_${utcDateKey(bucket)}T${String(hourOfDay).padStart(2, "0")}`,
        ctx.ids.tenantId,
        DEMO_PROJECT_ID,
        "production",
        queryHash(item.query),
        item.query,
        bucketStart,
        "embedded",
        pv,
        zeroResultCount,
        clicks,
        conversions,
        rewriteCount,
        updatedAt,
      ]);
    }
  }
  return rows;
}

function buildIngestKeyRows(ctx: DemoSeedContext): Array<Array<unknown>> {
  const entries: Array<{
    id?: string;
    projectId: string;
    name: string;
    secret: string;
    createdAt: string;
    revokedAt: string | null;
  }> = [
    {
      projectId: DEMO_PROJECT_ID,
      name: "web-search-sdk",
      secret: "vtk_demo_web_search_sdk_2026",
      createdAt: new Date(dayStartAgo(ctx.anchor, 13).getTime() + 10 * HOUR_MS).toISOString(),
      revokedAt: null,
    },
    {
      projectId: DEMO_PROJECT_ID,
      name: "old-mobile-sdk",
      secret: "vtk_demo_old_mobile_sdk_2025",
      createdAt: new Date(dayStartAgo(ctx.anchor, 13).getTime() + 10 * HOUR_MS).toISOString(),
      revokedAt: new Date(dayStartAgo(ctx.anchor, 8).getTime() + 12 * HOUR_MS).toISOString(),
    },
    {
      projectId: DEMO_SHOP_PROJECT_ID,
      name: "shop-web-sdk",
      secret: "vtk_demo_shop_web_sdk_2026",
      createdAt: new Date(dayStartAgo(ctx.anchor, 10).getTime() + 11 * HOUR_MS).toISOString(),
      revokedAt: null,
    },
  ];
  return entries.map((entry) => {
    const hash = sha256Like(entry.secret);
    return [
      `tik_${hash.slice(0, 20)}`,
      ctx.ids.tenantId,
      entry.projectId,
      entry.name,
      entry.secret.slice(0, 12),
      hash,
      ctx.ids.adminId,
      entry.createdAt,
      entry.revokedAt,
    ];
  });
}

function sha256Like(value: string): string {
  return sha256Hex(value);
}

function buildSourceConfig(url: string, method: "GET" | "POST"): Record<string, unknown> {
  return {
    url,
    method,
    headers: { accept: "application/json" },
    query: { from: "{{from}}", to: "{{to}}", granularity: "{{granularity}}" },
    ...(method === "POST"
      ? { body: { from: "{{from}}", to: "{{to}}", granularity: "{{granularity}}" } }
      : {}),
    response: {
      items_path: "data.items",
      mapping: {
        query: "query",
        query_hash: "query_hash",
        bucket_start: "bucket_start",
        pv: "pv",
        zero_result_count: "zero_result_count",
        clicks: "clicks",
        conversions: "conversions",
      },
    },
    timeout_ms: 5000,
  };
}

function buildSourceRows(ctx: DemoSeedContext): Array<Array<unknown>> {
  const warehouseLastSync = new Date(ctx.anchor.getTime() - 2 * HOUR_MS).toISOString();
  const warehouseWatermark = utcDayBucket(dayStartAgo(ctx.anchor, 1));
  return [
    [
      DEMO_WAREHOUSE_SOURCE_ID,
      ctx.ids.tenantId,
      DEMO_PROJECT_ID,
      "数仓离线查询指标（日级）",
      "http_pull",
      JSON.stringify(buildSourceConfig("https://metrics.demo.local/v1/query-metrics", "GET")),
      null,
      "active",
      warehouseWatermark,
      warehouseLastSync,
      ctx.ids.adminId,
      new Date(dayStartAgo(ctx.anchor, 13).getTime() + 10 * HOUR_MS).toISOString(),
      warehouseLastSync,
    ],
    [
      DEMO_REALTIME_SOURCE_ID,
      ctx.ids.tenantId,
      DEMO_PROJECT_ID,
      "实时点击流拉数源（待启用）",
      "http_pull",
      JSON.stringify(buildSourceConfig("https://realtime.demo.local/v1/clickstream/query-metrics", "POST")),
      null,
      "draft",
      null,
      null,
      ctx.ids.opsId,
      new Date(dayStartAgo(ctx.anchor, 2).getTime() + 11 * HOUR_MS).toISOString(),
      new Date(dayStartAgo(ctx.anchor, 1).getTime() + 9 * HOUR_MS).toISOString(),
    ],
  ];
}

function buildSyncRunRows(ctx: DemoSeedContext): Array<Array<unknown>> {
  const rows: Array<Array<unknown>> = [];
  const offsets = [5, 4, 3, 2, 1];
  for (let index = 0; index < offsets.length; index += 1) {
    const offset = offsets[index]!;
    const failed = offset === 3;
    const startedAt = new Date(dayStartAgo(ctx.anchor, offset).getTime() + 2 * HOUR_MS).toISOString();
    const finishedAt = failed
      ? new Date(Date.parse(startedAt) + 5_000).toISOString()
      : new Date(Date.parse(startedAt) + 18_000).toISOString();
    const windowFrom = utcDayBucket(dayStartAgo(ctx.anchor, offset + 1));
    const windowTo = utcDayBucket(dayStartAgo(ctx.anchor, offset));
    rows.push([
      `tsr_demo_sync_${String(index + 1).padStart(3, "0")}`,
      ctx.ids.tenantId,
      DEMO_PROJECT_ID,
      DEMO_WAREHOUSE_SOURCE_ID,
      null,
      failed ? "failed" : "success",
      windowFrom,
      windowTo,
      "day",
      failed ? 0 : 28,
      failed ? null : windowTo,
      failed ? "Pull request failed: request timeout after 5000ms" : null,
      startedAt,
      finishedAt,
    ]);
  }
  return rows;
}

interface ClickableItem {
  item_id: string;
  price: number;
}

async function buildClickItemMap(): Promise<Map<string, ClickableItem[]>> {
  const engine = createDemoSearchEngine();
  const map = new Map<string, ClickableItem[]>();
  const fallbacks: Record<string, string> = {
    防晒冰袖男: "冰袖 男士 防晒",
    主动降噪耳机: "无线降噪耳机",
    Delonghi咖啡机: "咖啡机",
  };
  const uniqueQueries = [...new Set(ALL_METRIC_PROFILES.map((entry) => entry.query))];
  for (const query of uniqueQueries) {
    let response = await engine.search({ query, top_k: 20 });
    if (response.items.length === 0) {
      const fallbackQuery = fallbacks[query] ?? "手机";
      response = await engine.search({ query: fallbackQuery, top_k: 20 });
    }
    if (response.items.length === 0) {
      const fallbackProducts = DEMO_CATALOG_PRODUCTS.slice(0, 20).map((product) => ({
        item_id: product.item_id,
        price: product.price,
      }));
      map.set(query, fallbackProducts);
      continue;
    }
    map.set(
      query,
      response.items.map((item) => ({
        item_id: item.item_id,
        price: typeof item.price === "number" ? item.price : 99,
      })),
    );
  }
  return map;
}

const CLICK_RANK_WEIGHTS = [
  { value: 1, weight: 30 },
  { value: 2, weight: 25 },
  { value: 3, weight: 15 },
  { value: 4, weight: 10 },
  { value: 5, weight: 8 },
  { value: 6, weight: 5 },
  { value: 7, weight: 4 },
  { value: 8, weight: 3 },
];

const DEMO_PRODUCT_BY_ID = new Map(
  getDemoCatalog().map((product) => [product.item_id, product] as const),
);

function demoItemFeatureProps(
  itemId: string,
  fallbackPrice?: number | null,
): Record<string, unknown> {
  const product = DEMO_PRODUCT_BY_ID.get(itemId);
  const hash = hashSeed(`${itemId}:demo-features`);
  const price =
    product?.price ??
    (typeof fallbackPrice === "number" && Number.isFinite(fallbackPrice)
      ? fallbackPrice
      : 99);
  const sales30d = 120 + (hash % 3800);
  const ctr7d = Number((0.04 + (((hash >>> 8) % 1000) / 1000) * 0.13).toFixed(4));
  const cvr7d = Number((0.012 + (((hash >>> 18) % 1000) / 1000) * 0.038).toFixed(4));
  const rating = Number((4.2 + ((hash >>> 5) % 7) * 0.1).toFixed(1));
  const baseScore = Number((1.5 + (((hash >>> 12) % 1000) / 1000) * 3).toFixed(2));
  return {
    price,
    category: product?.category ?? "综合",
    brand: product?.brand ?? "Verqua",
    sales_30d: sales30d,
    ctr_7d: ctr7d,
    cvr_7d: cvr7d,
    rating,
    in_stock: true,
    base_score: baseScore,
  };
}

async function buildRawEventRows(ctx: DemoSeedContext): Promise<Array<Array<unknown>>> {
  const rng = createNamedRng("telemetry-events-v2");
  const clickItems = await buildClickItemMap();
  const rows: Array<Array<unknown>> = [];
  let sequence = 0;
  let sessionSequence = 0;
  const shopProfiles = SHOP_METRIC_PROFILES;
  const mainProfiles = MAIN_METRIC_PROFILES;
  let mainCursor = 0;
  let shopCursor = 0;

  const pushEvent = (input: {
    projectId: string;
    eventName: string;
    occurredAt: string;
    unitId: string;
    sessionId: string;
    query: string;
    traceId: string;
    resultCount: number | null;
    rank: number | null;
    itemId: string | null;
    dwellMs: number | null;
    latencyMs: number | null;
    value: number | null;
    experimentId: string | null;
    variantKey: string | null;
    rulesetVersion: string | null;
    props: Record<string, unknown> | null;
    context: Record<string, unknown>;
  }) => {
    sequence += 1;
    const seq = String(sequence).padStart(6, "0");
    rows.push([
      `tev_demo_tel_${seq}`,
      ctx.ids.tenantId,
      input.projectId,
      `evt_demo_tel_${seq}`,
      input.eventName,
      input.occurredAt,
      input.occurredAt,
      input.unitId,
      input.sessionId,
      input.query,
      queryHash(input.query),
      input.traceId,
      input.resultCount,
      input.rank,
      input.itemId,
      input.dwellMs,
      input.latencyMs,
      input.value,
      input.experimentId,
      input.variantKey,
      input.rulesetVersion,
      input.props ? JSON.stringify(input.props) : null,
      JSON.stringify(input.context),
      1,
      "sdk",
    ]);
  };

  for (let dayOffset = 13; dayOffset >= 0; dayOffset -= 1) {
    const dayStart = dayStartAgo(ctx.anchor, dayOffset);
    for (let sessionSlot = 0; sessionSlot < 78; sessionSlot += 1) {
      const isShop = sessionSlot < 12;
      const projectId = isShop ? DEMO_SHOP_PROJECT_ID : DEMO_PROJECT_ID;
      const profiles = isShop ? shopProfiles : mainProfiles;
      let selected: QueryMetricsProfile;
      if (isShop) {
        selected = profiles[shopCursor % profiles.length]!;
        shopCursor += 1;
      } else {
        selected = profiles[mainCursor % profiles.length]!;
        mainCursor += 1;
      }
      sessionSequence += 1;
      const userNumber =
        sessionSequence <= 240
          ? sessionSequence
          : 1 + Math.floor(rng() * 240);
      const unitId = `u_demo_${String(userNumber).padStart(3, "0")}`;
      const sessionId = `sess_demo_${String(sessionSequence).padStart(5, "0")}`;
      const traceId = `trace_tel_${String(sessionSequence).padStart(5, "0")}`;
      const occurredAt = timestampWithinDayForTelemetry(dayStart, ctx.anchor, rng());
      const rates = ratesAt(selected, dayOffset);
      const zero = rng() < rates.zero;
      const resultCount = zero ? 0 : 10 + Math.floor(rng() * 9);
      const rewritten = rng() < rates.rewrite;
      const device = rng() < 0.68 ? "mobile" : "desktop";
      const context = { env: "production", device };

      // Demo telemetry rows feed the project/query metrics spine. Experiment
      // outcome rollups for the search demo are seeded exclusively in
      // `exp_events` (see seed/experiments.ts); only the AI Answer demo
      // experiment writes experiment-scoped rows into `tel_events`.
      const experimentId: string | null = null;
      const variantKey: string | null = null;
      const rulesetVersion: string | null = null;

      pushEvent({
        projectId,
        eventName: "search",
        occurredAt,
        unitId,
        sessionId,
        query: selected.query,
        traceId,
        resultCount,
        rank: null,
        itemId: null,
        dwellMs: null,
        latencyMs: 30 + Math.round(rng() * 110),
        value: null,
        experimentId,
        variantKey,
        rulesetVersion,
        props: { rewritten, rewrite_count: rewritten ? 1 : 0 },
        context,
      });

      if (zero) {
        pushEvent({
          projectId,
          eventName: "zero_result",
          occurredAt,
          unitId,
          sessionId,
          query: selected.query,
          traceId,
          resultCount: 0,
          rank: null,
          itemId: null,
          dwellMs: null,
          latencyMs: null,
          value: null,
          experimentId,
          variantKey,
          rulesetVersion,
          props: {
            policy_blocked: selected.query === "违禁测试词",
            reason: selected.query === "违禁测试词" ? "blocklist" : "no_match",
          },
          context,
        });
        if (rng() < 0.22) {
          pushEvent({
            projectId,
            eventName: "feedback",
            occurredAt,
            unitId,
            sessionId,
            query: selected.query,
            traceId,
            resultCount: 0,
            rank: null,
            itemId: null,
            dwellMs: null,
            latencyMs: null,
            value: null,
            experimentId,
            variantKey,
            rulesetVersion,
            props: { rating: "down", reason: "zero_result" },
            context,
          });
        }
        continue;
      }

      const items = clickItems.get(selected.query) ?? [];
      const topThree: Array<{ item_id: string; price: number }> = [];
      for (const item of items) {
        if (topThree.length >= 3) break;
        if (!topThree.some((entry) => entry.item_id === item.item_id)) topThree.push(item);
      }
      for (const product of DEMO_CATALOG_PRODUCTS) {
        if (topThree.length >= 3) break;
        if (!topThree.some((entry) => entry.item_id === product.item_id)) {
          topThree.push({ item_id: product.item_id, price: product.price });
        }
      }
      const topItem = topThree[0] ?? { item_id: DEMO_CATALOG_PRODUCTS[0]!.item_id, price: 99 };
      for (let index = 0; index < topThree.length; index += 1) {
        const entry = topThree[index]!;
        pushEvent({
          projectId,
          eventName: "impression",
          occurredAt,
          unitId,
          sessionId,
          query: selected.query,
          traceId,
          resultCount,
          rank: index + 1,
          itemId: entry.item_id,
          dwellMs: null,
          latencyMs: null,
          value: null,
          experimentId,
          variantKey,
          rulesetVersion,
          props: {
            position: index + 1,
            result_count: resultCount,
            ...demoItemFeatureProps(entry.item_id, entry.price),
          },
          context,
        });
      }

      const clicked = rng() < rates.ctr;
      if (clicked) {
        const rank = pickWeighted(rng, CLICK_RANK_WEIGHTS);
        const item = items[Math.min(rank - 1, Math.max(0, items.length - 1))] ?? topItem;
        const dwellMs = 900 + Math.round(rng() * 6500);
        pushEvent({
          projectId,
          eventName: "click",
          occurredAt,
          unitId,
          sessionId,
          query: selected.query,
          traceId,
          resultCount,
          rank,
          itemId: item.item_id,
          dwellMs,
          latencyMs: null,
          value: null,
          experimentId,
          variantKey,
          rulesetVersion,
          props: {
            rank,
            item_id: item.item_id,
            dwell_ms: dwellMs,
            ...demoItemFeatureProps(item.item_id, item.price),
          },
          context,
        });
        const conditionalConversion = Math.min(1, rates.cvr / Math.max(rates.ctr, 0.001));
        if (rng() < conditionalConversion) {
          pushEvent({
            projectId,
            eventName: "conversion",
            occurredAt,
            unitId,
            sessionId,
            query: selected.query,
            traceId,
            resultCount,
            rank,
            itemId: item.item_id,
            dwellMs: null,
            latencyMs: null,
            value: item.price,
            experimentId,
            variantKey,
            rulesetVersion,
            props: {
              value: item.price,
              item_id: item.item_id,
              ...demoItemFeatureProps(item.item_id, item.price),
            },
            context,
          });
        }
      }
      if (rng() < 0.1) {
        pushEvent({
          projectId,
          eventName: "feedback",
          occurredAt,
          unitId,
          sessionId,
          query: selected.query,
          traceId,
          resultCount,
          rank: null,
          itemId: null,
          dwellMs: null,
          latencyMs: null,
          value: null,
          experimentId,
          variantKey,
          rulesetVersion,
          props: { rating: rng() < 0.65 ? "up" : "down", reason: "relevance_feedback" },
          context,
        });
      }
    }
  }
  return rows;
}

function timestampWithinDayForTelemetry(dayStart: Date, anchor: Date, fraction: number): string {
  const isToday = utcDateKey(dayStart) === utcDateKey(anchor);
  if (isToday) {
    const window = Math.max(60_000, anchor.getTime() - dayStart.getTime());
    return new Date(dayStart.getTime() + Math.min(window - 1, Math.floor(fraction * window))).toISOString();
  }
  const start = dayStart.getTime() + 8 * HOUR_MS;
  const end = dayStart.getTime() + 22 * HOUR_MS;
  return new Date(start + Math.floor(fraction * (end - start))).toISOString();
}

function buildItemDailyStatsRows(eventRows: Array<Array<unknown>>): Array<Array<unknown>> {
  interface Group {
    tenantId: string;
    projectId: string;
    env: string;
    itemId: string;
    queryHash: string;
    bucketStart: string;
    viewableImpressions: number;
    clicks: number;
    conversions: number;
    rankSum: number;
    rankCount: number;
    impressionWeight: number;
    clickWeight: number;
    updatedAt: string | null;
  }
  const groups = new Map<string, Group>();
  for (const row of eventRows) {
    const eventName = typeof row[4] === "string" ? row[4] : "";
    if (eventName !== "impression" && eventName !== "click" && eventName !== "conversion") {
      continue;
    }
    const itemId = typeof row[14] === "string" ? row[14] : "";
    if (!itemId) continue;
    const tenantId = String(row[1]);
    const projectId = String(row[2]);
    const occurredAt = String(row[5]);
    const bucketStart = `${occurredAt.slice(0, 10)}T00:00:00.000Z`;
    const queryHashValue = typeof row[10] === "string" && row[10] ? row[10] : "";
    let env = "production";
    if (typeof row[22] === "string") {
      try {
        const parsed = JSON.parse(row[22]) as { env?: unknown };
        if (typeof parsed.env === "string" && parsed.env.trim()) env = parsed.env.trim();
      } catch {
        // ignore malformed context
      }
    }
    const factorRaw = Number(row[23] ?? 1);
    const factor = Number.isFinite(factorRaw) && factorRaw > 0 ? Math.max(1, Math.round(factorRaw)) : 0;
    if (factor <= 0) continue;
    const rank =
      typeof row[13] === "number" && Number.isFinite(row[13]) && row[13] > 0
        ? row[13]
        : null;
    const apply = (rowQueryHash: string): void => {
      const key = `${projectId}\u0000${env}\u0000${itemId}\u0000${rowQueryHash}\u0000${bucketStart}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          tenantId,
          projectId,
          env,
          itemId,
          queryHash: rowQueryHash,
          bucketStart,
          viewableImpressions: 0,
          clicks: 0,
          conversions: 0,
          rankSum: 0,
          rankCount: 0,
          impressionWeight: 0,
          clickWeight: 0,
          updatedAt: null,
        };
        groups.set(key, group);
      }
      if (eventName === "impression") {
        group.viewableImpressions += factor;
        const weight = ipwWeightForRank(rank);
        group.impressionWeight += weight * factor;
        if (rank !== null) {
          group.rankSum += rank * factor;
          group.rankCount += factor;
        }
      } else if (eventName === "click") {
        group.clicks += factor;
        group.clickWeight += ipwWeightForRank(rank) * factor;
      } else {
        group.conversions += factor;
      }
      if (!group.updatedAt || occurredAt > group.updatedAt) group.updatedAt = occurredAt;
    };
    apply("");
    if (queryHashValue) apply(queryHashValue);
  }
  return [...groups.values()].map((group, index) => [
    `tis_demo_${String(index + 1).padStart(5, "0")}`,
    group.tenantId,
    group.projectId,
    group.env,
    group.itemId,
    group.queryHash,
    group.bucketStart,
    "embedded",
    group.viewableImpressions,
    group.clicks,
    group.conversions,
    group.rankSum,
    group.rankCount,
    group.impressionWeight,
    group.clickWeight,
    group.updatedAt ?? "",
  ]);
}

export async function seedTelemetryData(
  tx: PlatformDatabase,
  ctx: DemoSeedContext,
): Promise<void> {
  const marker = await tx.get<{ id: string }>(
    "SELECT id FROM tel_query_metrics_daily WHERE tenant_id = ? LIMIT 1",
    [ctx.ids.tenantId],
  );
  if (marker) return;

  const dailyRows = buildDailyMetrics(ctx);
  await insertBatch(
    tx,
    "tel_query_metrics_daily",
    [
      "id",
      "tenant_id",
      "project_id",
      "env",
      "query_hash",
      "query",
      "bucket_start",
      "source",
      "pv",
      "zero_result_count",
      "clicks",
      "conversions",
      "rewrite_count",
      "updated_at",
    ],
    dailyRows,
  );

  const hourlyRows = buildHourlyMetrics(ctx);
  await insertBatch(
    tx,
    "tel_query_metrics_hourly",
    [
      "id",
      "tenant_id",
      "project_id",
      "env",
      "query_hash",
      "query",
      "bucket_start",
      "source",
      "pv",
      "zero_result_count",
      "clicks",
      "conversions",
      "rewrite_count",
      "updated_at",
    ],
    hourlyRows,
  );

  const eventRows = await buildRawEventRows(ctx);
  await insertBatch(
    tx,
    "tel_events",
    [
      "id",
      "tenant_id",
      "project_id",
      "event_id",
      "event_name",
      "occurred_at",
      "received_at",
      "unit_id",
      "session_id",
      "query",
      "query_hash",
      "trace_id",
      "result_count",
      "rank",
      "item_id",
      "dwell_ms",
      "latency_ms",
      "value",
      "experiment_id",
      "variant_key",
      "ruleset_version",
      "props_json",
      "context_json",
      "sample_weight",
      "source",
    ],
    eventRows,
  );

  await insertBatch(
    tx,
    "tel_item_daily_stats",
    [
      "id",
      "tenant_id",
      "project_id",
      "env",
      "item_id",
      "query_hash",
      "bucket_start",
      "source",
      "viewable_impressions",
      "clicks",
      "conversions",
      "rank_sum",
      "rank_count",
      "impression_weight",
      "click_weight",
      "updated_at",
    ],
    buildItemDailyStatsRows(eventRows),
  );

  await insertBatch(
    tx,
    "tel_ingest_keys",
    ["id", "tenant_id", "project_id", "name", "key_prefix", "key_hash", "created_by", "created_at", "revoked_at"],
    buildIngestKeyRows(ctx),
  );

  await insertBatch(
    tx,
    "tel_metrics_sources",
    [
      "id",
      "tenant_id",
      "project_id",
      "name",
      "kind",
      "config_json",
      "encrypted_secrets",
      "status",
      "watermark",
      "last_sync_at",
      "created_by",
      "created_at",
      "updated_at",
    ],
    buildSourceRows(ctx),
  );

  await insertBatch(
    tx,
    "tel_metrics_sync_runs",
    [
      "id",
      "tenant_id",
      "project_id",
      "source_id",
      "change_request_id",
      "status",
      "window_from",
      "window_to",
      "granularity",
      "rows_upserted",
      "watermark",
      "error",
      "started_at",
      "finished_at",
    ],
    buildSyncRunRows(ctx),
  );
}

// Re-exported for tests/other modules to reference the canonical metric query list.
export { ALL_METRIC_PROFILES, MAIN_METRIC_PROFILES, SHOP_METRIC_PROFILES };
void DEMO_MAIN_EVAL_QUERIES;
void DEMO_SHOP_EVAL_QUERIES;
void getDemoCatalog;
