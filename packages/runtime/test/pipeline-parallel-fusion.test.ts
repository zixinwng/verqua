import { describe, expect, it } from "vitest";
import {
  DEFAULT_BROAD_SCORE_SCALE,
  FUSION_STRATEGIES,
  PipelineDefinitionError,
  SearchError,
  createBroadAdapterRecallProvider,
  createDefaultProviders,
  deriveBroadSubQueries,
  executePipeline,
  resolvePipelineForAssignment,
  validatePipelineDefinition,
  type PipelineDefinition,
  type RecallProvider,
  type SearchWarning,
} from "../src/index.js";
import { createFixtureAdapter, fixtureItem } from "./helpers.js";

describe("parallel_group and fusion validation", () => {
  it("exports fusion strategies and validates contiguous parallel_group + fusion stages", () => {
    expect(FUSION_STRATEGIES).toEqual(["rrf", "weighted", "max_score"]);
    const def = validatePipelineDefinition({
      schema_version: "1.0",
      pipeline_id: "multi-recall",
      pipeline_version: "pl-multi-recall-v1",
      stages: [
        { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
        { stage_id: "primary_recall", kind: "recall", provider: "adapter", parallel_group: "main_recall" },
        { stage_id: "broad_recall", kind: "recall", provider: "adapter_broad", parallel_group: "main_recall", failure_policy: "fail_open" },
        { stage_id: "recall_fusion", kind: "fusion" },
        { stage_id: "baseline_rank", kind: "rank", provider: "baseline" },
      ],
    });
    expect(def.stages[1]?.parallel_group).toBe("main_recall");
    expect(def.stages[2]?.parallel_group).toBe("main_recall");
    expect(def.stages[3]?.provider).toBe("rrf");
  });

  it("rejects parallel_group on non-recall stages", () => {
    expect(() =>
      validatePipelineDefinition({
        schema_version: "1.0",
        pipeline_id: "bad-group",
        pipeline_version: "pl-bad-group-v1",
        stages: [
          { stage_id: "primary_recall", kind: "recall", provider: "adapter" },
          { stage_id: "baseline_rank", kind: "rank", provider: "baseline", parallel_group: "g1" },
        ],
      }),
    ).toThrow(PipelineDefinitionError);
  });

  it("rejects non-contiguous reuse of the same parallel_group", () => {
    expect(() =>
      validatePipelineDefinition({
        schema_version: "1.0",
        pipeline_id: "split-group",
        pipeline_version: "pl-split-group-v1",
        stages: [
          { stage_id: "r1", kind: "recall", provider: "adapter", parallel_group: "main_recall" },
          { stage_id: "mid", kind: "rule_hook", hook: "post_recall" },
          { stage_id: "r2", kind: "recall", provider: "adapter_broad", parallel_group: "main_recall" },
        ],
      }),
    ).toThrow(/non-contiguous parallel_group/);
  });

  it("rejects invalid fusion strategy provider", () => {
    expect(() =>
      validatePipelineDefinition({
        schema_version: "1.0",
        pipeline_id: "bad-fusion",
        pipeline_version: "pl-bad-fusion-v1",
        stages: [
          { stage_id: "r1", kind: "recall", provider: "adapter" },
          { stage_id: "f1", kind: "fusion", provider: "unknown_strategy" },
        ],
      }),
    ).toThrow(PipelineDefinitionError);
  });
});

describe("adapter_broad built-in recall provider", () => {
  it("derives relaxed sub-queries for CJK, spaced Latin, and alphanumeric queries", () => {
    expect(deriveBroadSubQueries("无线降噪耳机").length).toBeGreaterThan(0);
    expect(deriveBroadSubQueries("iphone16pro")).toContain("iphone 16 pro");
    expect(deriveBroadSubQueries("wireless noise headphones").length).toBeGreaterThan(0);
    expect(deriveBroadSubQueries("")).toEqual([]);
  });

  it("deduplicates items across sub-queries and scales scores by score_scale", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "sku_1", score: 10 }),
        fixtureItem({ item_id: "sku_2", score: 5 }),
      ],
    });
    const provider = createBroadAdapterRecallProvider(adapter, 500);
    const result = await provider.search({
      query: "无线降噪耳机",
      expanded_queries: [],
      top_k: 10,
      offset: 0,
      request: { query: "无线降噪耳机" },
      stage: { stage_id: "broad_recall", kind: "recall", provider: "adapter_broad", config: { score_scale: 0.8 } },
    });
    expect(adapter.searchCalls.length).toBeGreaterThanOrEqual(2);
    expect(result.items).toHaveLength(2);
    expect(result.items[0]?.item_id).toBe("sku_1");
    expect(result.items[0]?.score).toBe(8);
    expect(result.items[1]?.score).toBe(4);

    const defaultScaled = await provider.search({
      query: "防晒冰袖男",
      expanded_queries: [],
      top_k: 10,
      offset: 0,
      request: { query: "防晒冰袖男" },
      stage: { stage_id: "broad_recall", kind: "recall", provider: "adapter_broad" },
    });
    expect(defaultScaled.items[0]?.score).toBeCloseTo(10 * DEFAULT_BROAD_SCORE_SCALE, 5);
  });

  it("registers adapter_broad in createDefaultProviders", () => {
    const adapter = createFixtureAdapter({ candidates: [] });
    const registry = createDefaultProviders(adapter);
    expect(registry.recall?.adapter).toBeDefined();
    expect(registry.recall?.adapter_broad).toBeDefined();
  });
});

describe("concurrent parallel recall waves and fusion engine", () => {
  it("runs parallel recall branches concurrently and isolates fail_open branch failure", async () => {
    const started: string[] = [];
    const branchA: RecallProvider = {
      async search() {
        started.push("a");
        await new Promise((r) => setTimeout(r, 20));
        return {
          items: [
            fixtureItem({ item_id: "item_1", score: 10 }),
            fixtureItem({ item_id: "item_2", score: 5 }),
          ],
        };
      },
    };
    const branchB: RecallProvider = {
      async search() {
        started.push("b");
        throw new Error("secondary down");
      },
    };
    const adapter = createFixtureAdapter({ candidates: [] });
    const warnings: SearchWarning[] = [];
    const definition: PipelineDefinition = {
      schema_version: "1.0",
      pipeline_id: "parallel-test",
      pipeline_version: "pl-parallel-test-v1",
      stages: [
        { stage_id: "r_primary", kind: "recall", provider: "branch_a", parallel_group: "main_recall", failure_policy: "required" },
        { stage_id: "r_secondary", kind: "recall", provider: "branch_b", parallel_group: "main_recall", failure_policy: "fail_open" },
        { stage_id: "fuse", kind: "fusion", provider: "rrf", config: { rrf_k: 60 } },
      ],
    };
    const res = await executePipeline({
      definition,
      request: { query: "test" },
      providers: { recall: { branch_a: branchA, branch_b: branchB } },
      adapter,
      top_k: 10,
      normalized_query: "test",
      trace_id: "trc_1",
      query_hash: "qh_1",
      assignment: null,
      ruleset: null,
      blocklist: null,
      warnings,
      applied: new Set(),
    });
    expect(started).toEqual(["a", "b"]);
    expect(res.items.map((item) => item.item_id)).toEqual(["item_1", "item_2"]);
    expect(res.stage_traces.find((t) => t.stage_id === "r_primary")).toMatchObject({
      status: "ok",
      parallel_group: "main_recall",
      output_count: 2,
    });
    expect(res.stage_traces.find((t) => t.stage_id === "r_secondary")).toMatchObject({
      status: "failed_open",
      parallel_group: "main_recall",
      warning_code: "STAGE_FAILED_OPEN",
      output_count: 0,
    });
    expect(warnings.some((w) => w.code === "STAGE_FAILED_OPEN")).toBe(true);
  });

  it("aborts the wave with a structured SearchError when a required branch fails", async () => {
    const branchA: RecallProvider = {
      async search() {
        throw new Error("primary failed");
      },
    };
    const branchB: RecallProvider = {
      async search() {
        return { items: [fixtureItem({ item_id: "item_1", score: 1 })] };
      },
    };
    const adapter = createFixtureAdapter({ candidates: [] });
    await expect(
      executePipeline({
        definition: {
          schema_version: "1.0",
          pipeline_id: "parallel-req",
          pipeline_version: "pl-parallel-req-v1",
          stages: [
            { stage_id: "r_primary", kind: "recall", provider: "branch_a", parallel_group: "g", failure_policy: "required" },
            { stage_id: "r_secondary", kind: "recall", provider: "branch_b", parallel_group: "g", failure_policy: "fail_open" },
          ],
        },
        request: { query: "test" },
        providers: { recall: { branch_a: branchA, branch_b: branchB } },
        adapter,
        top_k: 10,
        normalized_query: "test",
        trace_id: "trc_2",
        query_hash: "qh_2",
        assignment: null,
        ruleset: null,
        blocklist: null,
        warnings: [],
        applied: new Set(),
      }),
    ).rejects.toBeInstanceOf(SearchError);
  });

  it("computes deterministic rrf, weighted, and max_score fusion with tunable overrides", async () => {
    const branchA: RecallProvider = {
      async search() {
        return {
          items: [
            fixtureItem({ item_id: "only_a", score: 100 }),
            fixtureItem({ item_id: "both", score: 50 }),
          ],
        };
      },
    };
    const branchB: RecallProvider = {
      async search() {
        return {
          items: [
            fixtureItem({ item_id: "both", score: 10 }),
            fixtureItem({ item_id: "only_b", score: 9 }),
          ],
        };
      },
    };
    const adapter = createFixtureAdapter({ candidates: [] });
    const baseDef: PipelineDefinition = {
      schema_version: "1.0",
      pipeline_id: "rrf-test",
      pipeline_version: "pl-rrf-test-v1",
      stages: [
        { stage_id: "b_a", kind: "recall", provider: "a", parallel_group: "g" },
        { stage_id: "b_b", kind: "recall", provider: "b", parallel_group: "g" },
        {
          stage_id: "fuse",
          kind: "fusion",
          provider: "rrf",
          config: { rrf_k: 60 },
          tunables: { rrf_k: { type: "number", default: 60, min: 10, max: 200 } },
        },
      ],
    };

    const resolved = resolvePipelineForAssignment(
      { "rrf-test": baseDef },
      "rrf-test",
      { pipeline: { profile: "rrf-test", tunables: { fuse: { rrf_k: 10 } } } },
    );
    expect(resolved.effective_version).toMatch(/^pl-rrf-test-v1@[0-9a-f]{8}$/);

    const rrfRes = await executePipeline({
      definition: resolved.definition,
      request: { query: "q" },
      providers: { recall: { a: branchA, b: branchB } },
      adapter,
      top_k: 10,
      normalized_query: "q",
      trace_id: "trc_rrf",
      query_hash: "qh_rrf",
      assignment: null,
      ruleset: null,
      blocklist: null,
      warnings: [],
      applied: new Set(),
    });
    // "both" appears at rank 2 in A and rank 1 in B -> wins RRF over rank-1-only "only_a".
    expect(rrfRes.items[0]?.item_id).toBe("both");
    // Expected with rrf_k = 10: 1/12 + 1/11 ≈ 0.174242
    expect(rrfRes.items[0]?.score).toBeCloseTo(1 / 12 + 1 / 11, 5);

    const weightedRes = await executePipeline({
      definition: {
        ...baseDef,
        stages: [
          baseDef.stages[0]!,
          baseDef.stages[1]!,
          { stage_id: "fuse", kind: "fusion", provider: "weighted", config: { weights: { b_a: 0.2, b_b: 5 } } },
        ],
      },
      request: { query: "q" },
      providers: { recall: { a: branchA, b: branchB } },
      adapter,
      top_k: 10,
      normalized_query: "q",
      trace_id: "trc_w",
      query_hash: "qh_w",
      assignment: null,
      ruleset: null,
      blocklist: null,
      warnings: [],
      applied: new Set(),
    });
    expect(weightedRes.items[0]?.item_id).toBe("both"); // 50*0.2 + 10*5 = 60
    expect(weightedRes.items[0]?.score).toBe(60);

    const maxRes = await executePipeline({
      definition: {
        ...baseDef,
        stages: [
          baseDef.stages[0]!,
          baseDef.stages[1]!,
          { stage_id: "fuse", kind: "fusion", provider: "max_score" },
        ],
      },
      request: { query: "q" },
      providers: { recall: { a: branchA, b: branchB } },
      adapter,
      top_k: 10,
      normalized_query: "q",
      trace_id: "trc_max",
      query_hash: "qh_max",
      assignment: null,
      ruleset: null,
      blocklist: null,
      warnings: [],
      applied: new Set(),
    });
    expect(maxRes.items[0]?.item_id).toBe("only_a");
    expect(maxRes.items[0]?.score).toBe(100);
  });

  it("falls back to mergeCandidateBatch when no fusion stage follows a parallel wave", async () => {
    const adapter = createFixtureAdapter({
      candidates: [fixtureItem({ item_id: "x", score: 10 })],
    });
    const res = await executePipeline({
      definition: {
        schema_version: "1.0",
        pipeline_id: "no-fusion",
        pipeline_version: "pl-no-fusion-v1",
        stages: [
          { stage_id: "p1", kind: "recall", provider: "adapter", parallel_group: "g" },
          { stage_id: "p2", kind: "recall", provider: "adapter_broad", parallel_group: "g" },
          { stage_id: "r", kind: "rank", provider: "baseline" },
        ],
      },
      request: { query: "无线降噪耳机" },
      providers: createDefaultProviders(adapter),
      adapter,
      top_k: 5,
      normalized_query: "无线降噪耳机",
      trace_id: "trc_nf",
      query_hash: "qh_nf",
      assignment: null,
      ruleset: null,
      blocklist: null,
      warnings: [],
      applied: new Set(),
    });
    expect(res.items[0]?.item_id).toBe("x");
    expect(res.items[0]?.score).toBe(10);
  });

  it("retains ALL contiguous sequential recall branches before a fusion stage", async () => {
    const branchA: RecallProvider = {
      async search() {
        return {
          items: [
            fixtureItem({ item_id: "only_a", score: 100 }),
            fixtureItem({ item_id: "shared", score: 50 }),
          ],
        };
      },
    };
    const branchB: RecallProvider = {
      async search() {
        return {
          items: [
            fixtureItem({ item_id: "shared", score: 20 }),
            fixtureItem({ item_id: "only_b", score: 10 }),
          ],
        };
      },
    };
    const adapter = createFixtureAdapter({ candidates: [] });
    const res = await executePipeline({
      definition: {
        schema_version: "1.0",
        pipeline_id: "seq-fusion",
        pipeline_version: "pl-seq-fusion-v1",
        stages: [
          { stage_id: "r_a", kind: "recall", provider: "a" },
          { stage_id: "r_b", kind: "recall", provider: "b" },
          { stage_id: "fuse", kind: "fusion", provider: "rrf", config: { rrf_k: 60 } },
        ],
      },
      request: { query: "q" },
      providers: { recall: { a: branchA, b: branchB } },
      adapter,
      top_k: 10,
      normalized_query: "q",
      trace_id: "trc_seq",
      query_hash: "qh_seq",
      assignment: null,
      ruleset: null,
      blocklist: null,
      warnings: [],
      applied: new Set(),
    });
    // Both sequential branches contributed: "shared" appears in both -> ranks first in RRF,
    // and "only_a" from the FIRST branch is preserved.
    expect(res.items.map((item) => item.item_id)).toEqual(["shared", "only_a", "only_b"]);
    expect(res.stage_traces.find((t) => t.stage_id === "fuse")?.input_count).toBe(4);
  });
});
