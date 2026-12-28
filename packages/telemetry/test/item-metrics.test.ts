import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import { queryHash } from "@verqua/shared";
import { ingestTelemetryEvents } from "../src/ingest.js";
import {
  ITEM_CTR_DEFAULT_PRIOR_STRENGTH,
  ipwWeightForRank,
  itemMetricsDayWindow,
  loadItemCtrFeatures,
  queryItemMetrics,
  smoothItemCtr,
} from "../src/item-metrics.js";
import { createEmbeddedMetricsReader } from "../src/metrics.js";
import { PROJECT_ID, TENANT_ID, searchEvent, setupTelemetryDb } from "./helpers.js";

describe("item-level viewable CTR aggregation and smoothing", () => {
  let db: PlatformDatabase;
  const runtime = () => ({ db, now: () => new Date("2026-12-23T12:00:00.000Z") });
  const hashHeadphone = queryHash("降噪耳机");
  const hashSpeaker = queryHash("蓝牙音箱");

  beforeEach(async () => {
    db = await setupTelemetryDb();
  });

  async function ingest(events: unknown[]) {
    return ingestTelemetryEvents(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: { events },
    });
  }

  it("increments hourly-agnostic item daily stats on ingest and respects event_id idempotency", async () => {
    const events = [
      searchEvent({ event_id: "s_1" }),
      searchEvent({
        event_id: "imp_1",
        event_name: "impression",
        occurred_at: "2026-12-23T10:00:00.000Z",
        query: "降噪耳机",
        trace_id: "tr_1",
        rank: 3,
        item_id: "sku_1",
      }),
      searchEvent({
        event_id: "imp_2",
        event_name: "impression",
        occurred_at: "2026-12-23T10:01:00.000Z",
        query: "降噪耳机",
        trace_id: "tr_2",
        rank: 1,
        item_id: "sku_1",
      }),
      searchEvent({
        event_id: "imp_3",
        event_name: "impression",
        occurred_at: "2026-12-23T10:02:00.000Z",
        query: "蓝牙音箱",
        trace_id: "tr_3",
        rank: 1,
        item_id: "sku_1",
      }),
      searchEvent({
        event_id: "click_1",
        event_name: "click",
        occurred_at: "2026-12-23T10:00:05.000Z",
        query: "降噪耳机",
        trace_id: "tr_1",
        rank: 3,
        item_id: "sku_1",
      }),
      searchEvent({
        event_id: "conv_1",
        event_name: "conversion",
        occurred_at: "2026-12-23T10:02:00.000Z",
        query: "降噪耳机",
        rank: 3,
        item_id: "sku_1",
        value: 99,
      }),
      searchEvent({
        event_id: "imp_bad_no_item",
        event_name: "impression",
        occurred_at: "2026-12-23T10:03:00.000Z",
        query: "降噪耳机",
        trace_id: "tr_4",
        rank: 1,
      }),
    ];
    const first = await ingest(events);
    expect(first).toMatchObject({ accepted: 7, invalid: 0, duplicates: 0 });
    const duplicate = await ingest(events);
    expect(duplicate).toMatchObject({ accepted: 0, duplicates: 7 });

    const itemRow = await db.get<Record<string, number | string>>(
      `SELECT * FROM tel_item_daily_stats
       WHERE tenant_id = ? AND project_id = ? AND item_id = 'sku_1' AND query_hash = ''`,
      [TENANT_ID, PROJECT_ID],
    );
    expect(itemRow).toMatchObject({
      env: "production",
      bucket_start: "2026-12-23T00:00:00.000Z",
      source: "embedded",
      viewable_impressions: 3,
      clicks: 1,
      conversions: 1,
      rank_count: 3,
    });
    expect(Number(itemRow?.rank_sum)).toBe(5);
    expect(Number(itemRow?.impression_weight)).toBeCloseTo(
      ipwWeightForRank(3) + ipwWeightForRank(1) + ipwWeightForRank(1),
      8,
    );
    expect(Number(itemRow?.click_weight)).toBeCloseTo(ipwWeightForRank(3), 8);

    const queryRow = await db.get<Record<string, number | string>>(
      `SELECT * FROM tel_item_daily_stats
       WHERE tenant_id = ? AND project_id = ? AND item_id = 'sku_1' AND query_hash = ?`,
      [TENANT_ID, PROJECT_ID, hashHeadphone],
    );
    expect(queryRow).toMatchObject({
      viewable_impressions: 2,
      clicks: 1,
      conversions: 1,
      rank_count: 2,
    });
    expect(Number(queryRow?.rank_sum)).toBe(4);

    const speakerRow = await db.get<Record<string, number | string>>(
      `SELECT * FROM tel_item_daily_stats
       WHERE tenant_id = ? AND project_id = ? AND item_id = 'sku_1' AND query_hash = ?`,
      [TENANT_ID, PROJECT_ID, hashSpeaker],
    );
    expect(speakerRow).toMatchObject({ viewable_impressions: 1, clicks: 0 });
  });

  it("applies Bayesian smoothing and rank IPW weighting", () => {
    expect(ipwWeightForRank(null)).toBe(1);
    expect(ipwWeightForRank(1)).toBe(1);
    expect(ipwWeightForRank(4)).toBeCloseTo(Math.pow(4, 0.7), 8);

    const scarce = smoothItemCtr({
      clicks: 0,
      impressions: 1,
      priorCtr: 0.1,
      priorStrength: 100,
    });
    expect(scarce.raw_ctr).toBe(0);
    expect(scarce.ctr).toBeCloseTo(10 / 101, 8);

    const rich = smoothItemCtr({
      clicks: 500,
      impressions: 1000,
      priorCtr: 0.1,
      priorStrength: 100,
    });
    expect(rich.raw_ctr).toBe(0.5);
    expect(rich.ctr).toBeCloseTo(510 / 1100, 8);

    const debiased = smoothItemCtr({
      clicks: 1,
      impressions: 2,
      weightedClicks: ipwWeightForRank(4),
      weightedImpressions: ipwWeightForRank(1) + ipwWeightForRank(4),
      priorCtr: 0.05,
      priorStrength: 0,
    });
    expect(debiased.raw_ctr).toBe(0.5);
    expect(debiased.ipw_ctr).toBeCloseTo(
      ipwWeightForRank(4) / (1 + ipwWeightForRank(4)),
      8,
    );
    expect(
      smoothItemCtr({ clicks: 2, impressions: 0, priorCtr: 0.1 }).ctr,
    ).toBeNull();
  });

  it("queries item metrics with provenance and never fills unknown items with zero", async () => {
    await ingest([
      searchEvent({
        event_id: "imp_1",
        event_name: "impression",
        occurred_at: "2026-12-23T10:00:00.000Z",
        query: "降噪耳机",
        trace_id: "tr_1",
        rank: 3,
        item_id: "sku_1",
      }),
      searchEvent({
        event_id: "imp_2",
        event_name: "impression",
        occurred_at: "2026-12-23T10:01:00.000Z",
        query: "降噪耳机",
        trace_id: "tr_2",
        rank: 1,
        item_id: "sku_1",
      }),
      searchEvent({
        event_id: "click_1",
        event_name: "click",
        occurred_at: "2026-12-23T10:00:05.000Z",
        query: "降噪耳机",
        trace_id: "tr_1",
        rank: 3,
        item_id: "sku_1",
      }),
      searchEvent({
        event_id: "imp_sku2",
        event_name: "impression",
        occurred_at: "2026-12-23T10:04:00.000Z",
        query: "蓝牙音箱",
        trace_id: "tr_5",
        rank: 1,
        item_id: "sku_2",
      }),
      searchEvent({
        event_id: "click_sku2",
        event_name: "click",
        occurred_at: "2026-12-23T10:04:05.000Z",
        query: "蓝牙音箱",
        trace_id: "tr_5",
        rank: 1,
        item_id: "sku_2",
      }),
    ]);

    const result = await queryItemMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      itemIds: ["sku_1", "missing_item"],
      includeQueryItems: false,
    });
    expect(result.granularity).toBe("day");
    expect(result.prior_strength).toBe(ITEM_CTR_DEFAULT_PRIOR_STRENGTH);
    const sku1 = result.items.find((item) => item.item_id === "sku_1");
    expect(sku1).toMatchObject({
      query_hash: null,
      known: true,
      viewable_impressions: 2,
      clicks: 1,
      conversions: 0,
      sources: ["embedded"],
      updated_at: "2026-12-23T12:00:00.000Z",
    });
    expect(sku1?.avg_rank).toBe(2);
    expect(sku1?.raw_ctr).toBe(0.5);
    const expectedClickWeight = ipwWeightForRank(3);
    const expectedImpressionWeight = ipwWeightForRank(3) + ipwWeightForRank(1);
    expect(sku1?.ipw_ctr).toBeCloseTo(expectedClickWeight / expectedImpressionWeight, 8);
    expect(sku1?.ctr).toBeCloseTo(
      (expectedClickWeight + 50 * result.prior_ctr) /
        (expectedImpressionWeight + 50),
      8,
    );
    const missing = result.items.find((item) => item.item_id === "missing_item");
    expect(missing).toEqual({
      item_id: "missing_item",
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
    const empty = await queryItemMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-02T00:00:00.000Z",
    });
    expect(empty.items).toEqual([]);

    const queryScoped = await queryItemMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      queryHashes: [hashHeadphone],
    });
    expect(queryScoped.items).toHaveLength(1);
    expect(queryScoped.items[0]).toMatchObject({
      item_id: "sku_1",
      query_hash: hashHeadphone,
      viewable_impressions: 2,
      clicks: 1,
      avg_rank: 2,
    });

    const reader = createEmbeddedMetricsReader(runtime());
    expect(reader.getItemMetrics).toBeTypeOf("function");
    const viaReader = await reader.getItemMetrics!({
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      queryHashes: [hashSpeaker],
    });
    expect(viaReader.items[0]).toMatchObject({
      item_id: "sku_2",
      query_hash: hashSpeaker,
      viewable_impressions: 1,
      clicks: 1,
    });
  });

  it("computes ctr_7d, ctr_30d and query_item_ctr feature maps", async () => {
    await ingest([
      searchEvent({
        event_id: "old_imp",
        event_name: "impression",
        occurred_at: "2026-12-13T10:00:00.000Z",
        query: "降噪耳机",
        trace_id: "tr_old",
        rank: 1,
        item_id: "sku_1",
      }),
      searchEvent({
        event_id: "new_imp_1",
        event_name: "impression",
        occurred_at: "2026-12-23T10:00:00.000Z",
        query: "降噪耳机",
        trace_id: "tr_new_1",
        rank: 1,
        item_id: "sku_1",
      }),
      searchEvent({
        event_id: "new_imp_2",
        event_name: "impression",
        occurred_at: "2026-12-23T10:01:00.000Z",
        query: "降噪耳机",
        trace_id: "tr_new_2",
        rank: 2,
        item_id: "sku_1",
      }),
      searchEvent({
        event_id: "new_click",
        event_name: "click",
        occurred_at: "2026-12-23T10:00:05.000Z",
        query: "降噪耳机",
        trace_id: "tr_new_1",
        rank: 1,
        item_id: "sku_1",
      }),
    ]);
    const features = await loadItemCtrFeatures(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      now: new Date("2026-12-23T12:00:00.000Z"),
    });
    expect(features.windows.ctr_7d).toMatchObject({
      from: "2026-12-17T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      days: 7,
    });
    expect(features.windows.ctr_30d).toMatchObject({
      from: "2026-11-24T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      days: 30,
    });
    expect(features.windows.query_item_ctr.days).toBe(30);
    const sku = features.item_features.get("sku_1");
    expect(sku?.ctr_7d).not.toBeNull();
    expect(sku?.ctr_30d).not.toBeNull();
    // 7d has 2 impressions / 1 click; 30d includes an older impression with no click.
    expect(sku!.ctr_7d!).toBeGreaterThan(sku!.ctr_30d!);
    const pair = features.query_item_features.get(`${hashHeadphone}\u0000sku_1`);
    expect(pair?.query_item_ctr).not.toBeNull();
    expect(
      features.query_item_features.has(`${hashSpeaker}\u0000sku_1`),
    ).toBe(false);

    const w = itemMetricsDayWindow(new Date("2026-12-23T12:00:00.000Z"), 7);
    expect(w).toEqual({
      from: "2026-12-17T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      days: 7,
      granularity: "day",
    });
  });
});
