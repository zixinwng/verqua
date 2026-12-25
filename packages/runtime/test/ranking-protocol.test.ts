import { describe, expect, it } from "vitest";
import { executeRuleset, type PipelineDefinition, type SandboxSearchAdapter } from "../src/index.js";

const adapter: SandboxSearchAdapter = {
  async search() {
    return {
      total: 2,
      took_ms: 3,
      items: [
        {
          item_id: "sku_1",
          title: "Item One",
          score: 10,
          rank: 1,
          category: "cat",
          brand: "b1",
          shop_id: "s1",
          price: 100,
          image_url: "",
          attributes: { sales_30d: 50, secret_blob: "omit-me" },
          raw: {},
        },
        {
          item_id: "sku_2",
          title: "Item Two",
          score: 8,
          rank: 2,
          category: "cat",
          brand: "b2",
          shop_id: "s2",
          price: 200,
          image_url: "",
          attributes: { sales_30d: 300, secret_blob: "omit-me" },
          raw: {},
        },
      ],
    };
  },
};

const emptyRuleset = {
  schema_version: "2.0" as const,
  ruleset_id: "rs_1",
  ruleset_slug: "main",
  ruleset_version: "rp-main-v1",
  status: "active",
  compiled_at: "2026-12-25T00:00:00.000Z",
  rules: [],
};

const emptyBlocklist = {
  schema_version: "2.0" as const,
  blocklist_version: "bl-v1",
  compiled_at: "2026-12-25T00:00:00.000Z",
  blocked_queries: [],
  blocked_item_ids: [],
  blocked_categories: [],
  blocked_shops: [],
};

describe("ranking protocol & fail-open behavior", () => {
  it("propagates sub_scores and filters attributes without mutating downstream items", async () => {
    let receivedAttrs: Record<string, unknown> | undefined;
    const pipeline: PipelineDefinition = {
      schema_version: "1.0",
      pipeline_id: "rank-proto",
      pipeline_version: "pl-rank-proto-v1",
      stages: [
        { stage_id: "recall", kind: "recall", provider: "adapter" },
        {
          stage_id: "ltr",
          kind: "rank",
          provider: "ext_ranker",
          failure_policy: "fail_open",
          timeout_ms: 200,
          config: { feature_fields: ["sales_30d"] },
        },
      ],
    };

    const result = await executeRuleset({
      request: { query: "test", top_k: 5 },
      ruleset: emptyRuleset,
      blocklist: emptyBlocklist,
      adapter,
      now: new Date("2026-12-25T00:00:00.000Z"),
      pipeline,
      providers: {
        rank: {
          ext_ranker: {
            async rank(input) {
              receivedAttrs = input.candidates[0]?.attributes;
              return {
                order: [
                  { item_id: "sku_2", score: 0.99, sub_scores: { ctr: 0.22, gmv: 44.0 } },
                  { item_id: "sku_1", score: 0.5 },
                ],
              };
            },
          },
        },
      },
    });

    expect(receivedAttrs).toEqual({ sales_30d: 50 });
    expect(result.items[0]?.item_id).toBe("sku_2");
    expect(result.items[0]?.sub_scores).toEqual({ ctr: 0.22, gmv: 44.0 });
    // Downstream item keeps original non-whitelisted attributes intact
    expect(result.items[0]?.attributes.secret_blob).toBe("omit-me");
  });

  it("fails open to baseline ordering on timeout, error or invalid score", async () => {
    const pipeline: PipelineDefinition = {
      schema_version: "1.0",
      pipeline_id: "rank-failopen",
      pipeline_version: "pl-rank-failopen-v1",
      stages: [
        { stage_id: "recall", kind: "recall", provider: "adapter" },
        {
          stage_id: "ltr",
          kind: "rank",
          provider: "broken",
          failure_policy: "fail_open",
          timeout_ms: 30,
        },
      ],
    };

    for (const rankFn of [
      () => new Promise<never>(() => {}),
      async () => {
        throw new Error("boom 500");
      },
      async () => ({ order: [{ item_id: "sku_1", score: Number.NaN }] }),
    ]) {
      const result = await executeRuleset({
        request: { query: "test", top_k: 5 },
        ruleset: emptyRuleset,
        blocklist: emptyBlocklist,
        adapter,
        now: new Date("2026-12-25T00:00:00.000Z"),
        pipeline,
        providers: { rank: { broken: { rank: rankFn } } },
      });
      expect(result.items.map((i) => i.item_id)).toEqual(["sku_1", "sku_2"]);
      expect(result.stage_traces.find((t) => t.stage_id === "ltr")?.status).toBe("failed_open");
    }
  });
});
