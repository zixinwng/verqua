import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import type {
  ItemMetricsInput,
  ItemMetricsItem,
  MetricsReader,
} from "@verqua/shared";
import {
  CasesService,
  OCCUPYING_ITEM_MAX_AVG_RANK,
  OCCUPYING_ITEM_MAX_CTR,
  OCCUPYING_ITEM_MIN_IMPRESSIONS,
  loadOccupyingItems,
} from "../src/index.js";
import { TENANT_ID, setupCasesDb } from "./helpers.js";

function itemMetrics(overrides: Partial<ItemMetricsItem>): ItemMetricsItem {
  return {
    item_id: "sku",
    query_hash: "qhash",
    known: true,
    viewable_impressions: 800,
    clicks: 2,
    conversions: 0,
    avg_rank: 1.5,
    raw_ctr: 0.0025,
    ipw_ctr: 0.003,
    ctr: 0.01,
    sources: ["embedded"],
    updated_at: "2026-12-23T12:00:00.000Z",
    ...overrides,
  };
}

function fakeReader(items: ItemMetricsItem[], calls: ItemMetricsInput[] = []): MetricsReader {
  return {
    async getQueryMetrics() {
      return { items: [] };
    },
    async getItemMetrics(input) {
      calls.push(input);
      return {
        from: input.from,
        to: input.to,
        granularity: "day",
        prior_ctr: 0.05,
        prior_strength: 50,
        items,
      };
    },
  };
}

const window = {
  from: "2026-12-17T00:00:00.000Z",
  to: "2026-12-24T00:00:00.000Z",
  days: 7,
  granularity: "day" as const,
};

describe("cases occupying item diagnostics", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await setupCasesDb();
  });

  it("filters high viewable exposure, low CTR and top-rank occupying items with normalization", async () => {
    const calls: ItemMetricsInput[] = [];
    const hashMain = "a".repeat(64);
    const hashOther = "b".repeat(64);
    const diagnostic = await loadOccupyingItems(
      fakeReader(
        [
          itemMetrics({ item_id: "sku_occupy_1", query_hash: hashMain }),
          itemMetrics({
            item_id: "sku_occupy_2",
            query_hash: hashMain,
            viewable_impressions: 500,
            clicks: 0,
            raw_ctr: 0,
            avg_rank: 3,
          }),
          itemMetrics({
            item_id: "sku_low_exposure",
            query_hash: hashMain,
            viewable_impressions: OCCUPYING_ITEM_MIN_IMPRESSIONS - 1,
            clicks: 0,
            raw_ctr: 0,
          }),
          itemMetrics({
            item_id: "sku_good_ctr",
            query_hash: hashMain,
            clicks: 20,
            raw_ctr: 0.025,
          }),
          itemMetrics({
            item_id: "sku_bad_rank",
            query_hash: hashMain,
            avg_rank: OCCUPYING_ITEM_MAX_AVG_RANK + 0.1,
          }),
          itemMetrics({
            item_id: "sku_unknown",
            query_hash: hashMain,
            known: false,
            viewable_impressions: null,
            clicks: null,
            avg_rank: null,
            raw_ctr: null,
            ipw_ctr: null,
            ctr: null,
          }),
          itemMetrics({
            item_id: "sku_other_cluster",
            query_hash: hashOther,
            viewable_impressions: 9999,
          }),
        ],
        calls,
      ),
      {
        tenantId: TENANT_ID,
        projectId: "proj_cases_default",
        queryHashes: [hashMain],
        window,
        queryTextByHash: new Map([[hashMain, "占坑商品测试"]]),
      },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      queryHashes: [hashMain],
      includeQueryItems: true,
      includeItemAggregate: false,
    });
    expect(diagnostic.known).toBe(true);
    expect(diagnostic.thresholds).toEqual({
      min_viewable_impressions: 500,
      max_ctr: 0.01,
      max_avg_rank: 3,
    });
    expect(diagnostic.items.map((item) => item.item_id)).toEqual([
      "sku_occupy_1",
      "sku_occupy_2",
    ]);
    expect(diagnostic.items[0]).toMatchObject({
      query_hash: hashMain,
      query: "占坑商品测试",
      viewable_impressions: 800,
      clicks: 2,
      ctr: 0.0025,
      smoothed_ctr: 0.01,
      avg_rank: 1.5,
    });
    expect(OCCUPYING_ITEM_MAX_CTR).toBe(0.01);
  });

  it("reports known=false when no reader or no metric rows are available", async () => {
    const missing = await loadOccupyingItems(undefined, {
      tenantId: TENANT_ID,
      projectId: "proj_cases_default",
      queryHashes: ["a".repeat(64)],
      window,
    });
    expect(missing).toMatchObject({ known: false, items: [] });

    const empty = await loadOccupyingItems(fakeReader([]), {
      tenantId: TENANT_ID,
      projectId: "proj_cases_default",
      queryHashes: ["a".repeat(64)],
      window,
    });
    expect(empty).toMatchObject({ known: false, items: [] });

    const failing: MetricsReader = {
      async getQueryMetrics() {
        return { items: [] };
      },
      async getItemMetrics() {
        throw new Error("metrics down");
      },
    };
    const failed = await loadOccupyingItems(failing, {
      tenantId: TENANT_ID,
      projectId: "proj_cases_default",
      queryHashes: ["a".repeat(64)],
      window,
    });
    expect(failed).toMatchObject({ known: false, items: [] });
  });

  it("attaches occupying_items to cluster detail from the injected MetricsReader", async () => {
    const service = new CasesService({ db });
    await service.ingestBadcases(TENANT_ID, {
      source: "manual",
      items: [{ query: "占坑商品测试", affected_pv: 900 }],
    });
    const clusters = await service.listClusters(TENANT_ID);
    expect(clusters).toHaveLength(1);
    const cluster = clusters[0]!;
    const caseRow = await db.get<{ query_hash: string }>(
      "SELECT query_hash FROM case_items WHERE cluster_id = ? LIMIT 1",
      [cluster.cluster_id],
    );
    const hash = caseRow!.query_hash;

    const reader: MetricsReader = {
      async getQueryMetrics(input) {
        return {
          items: input.queryHashes!.map((queryHash) => ({
            query_hash: queryHash,
            query: "占坑商品测试",
            granularity: "day" as const,
            known: true,
            buckets: [
              {
                bucket_start: "2026-12-23T00:00:00.000Z",
                pv: 1000,
                zero_result_count: 0,
                clicks: 5,
                conversions: 1,
                ctr: 0.005,
                cvr: 0.001,
                zero_result_rate: 0,
                source: "embedded",
                updated_at: "2026-12-23T12:00:00.000Z",
              },
            ],
            provenance: { sources: ["embedded"], updated_at: "2026-12-23T12:00:00.000Z" },
          })),
        };
      },
      async getItemMetrics() {
        return {
          from: window.from,
          to: window.to,
          granularity: "day",
          prior_ctr: 0.05,
          prior_strength: 50,
          items: [
            itemMetrics({
              item_id: "sku_stuck",
              query_hash: hash,
              viewable_impressions: 600,
              clicks: 1,
              raw_ctr: 1 / 600,
              avg_rank: 2,
            }),
          ],
        };
      },
    };

    const detail = await service.getCluster(TENANT_ID, cluster.cluster_id, {
      metricsReader: reader,
      now: new Date("2026-12-23T12:00:00.000Z"),
    });
    expect(detail.metrics?.known).toBe(true);
    expect(detail.occupying_items_known).toBe(true);
    expect(detail.occupying_items).toHaveLength(1);
    expect(detail.occupying_items?.[0]).toMatchObject({
      item_id: "sku_stuck",
      query_hash: hash,
      query: "占坑商品测试",
      viewable_impressions: 600,
      clicks: 1,
      avg_rank: 2,
    });
    expect(detail.occupying_item_thresholds).toEqual({
      min_viewable_impressions: 500,
      max_ctr: 0.01,
      max_avg_rank: 3,
    });

    const withoutDiagnostics = await service.getCluster(TENANT_ID, cluster.cluster_id, {
      now: new Date("2026-12-23T12:00:00.000Z"),
    });
    expect(withoutDiagnostics.occupying_items_known).toBe(false);
    expect(withoutDiagnostics.occupying_items).toEqual([]);
  });
});
