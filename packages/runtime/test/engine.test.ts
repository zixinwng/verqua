import { describe, expect, it } from "vitest";
import {
  SearchError,
  createDefaultProviders,
  executePipeline,
  mergeProviderRegistries,
  type PipelineDefinition,
  type PipelineRunInput,
  type ProviderRegistry,
  type RecallProvider,
  type RerankProvider,
  type SearchWarning,
} from "../src/index.js";
import { createFixtureAdapter, fixtureItem } from "./helpers.js";

function definition(partial: Partial<PipelineDefinition> & { stages: PipelineDefinition["stages"] }): PipelineDefinition {
  return {
    schema_version: "1.0",
    pipeline_id: "test-pipeline",
    pipeline_version: "pl-test-v1",
    ...partial,
  };
}

function runInput(overrides: Partial<PipelineRunInput>): PipelineRunInput {
  const adapter = overrides.adapter ?? createFixtureAdapter({ candidates: [] });
  return {
    definition: definition({
      stages: [{ stage_id: "recall", kind: "recall", provider: "adapter" }],
    }),
    request: { query: "phone", top_k: 10 },
    adapter,
    top_k: 10,
    normalized_query: "phone",
    trace_id: "trace",
    query_hash: "hash",
    assignment: null,
    ruleset: null,
    blocklist: null,
    warnings: [],
    applied: new Set<string>(),
    ...overrides,
    providers: mergeProviderRegistries(createDefaultProviders(adapter), overrides.providers),
  };
}

describe("pipeline engine execution", () => {
  it("merges multiple recall providers deterministically and dedupes by highest score", async () => {
    const providerA: RecallProvider = {
      async search() {
        return {
          items: [
            fixtureItem({ item_id: "a", score: 2 }),
            fixtureItem({ item_id: "b", score: 1 }),
          ],
        };
      },
    };
    const providerB: RecallProvider = {
      async search() {
        return {
          items: [
            fixtureItem({ item_id: "a", score: 5 }),
            fixtureItem({ item_id: "c", score: 3 }),
          ],
        };
      },
    };
    const providers: ProviderRegistry = {
      recall: { p1: providerA, p2: providerB },
      rank: {
        baseline: {
          async rank(input) {
            return {
              order: [...input.candidates]
                .sort((l, r) => r.score - l.score || l.source_order - r.source_order)
                .map((candidate) => ({ item_id: candidate.item_id, score: candidate.score })),
            };
          },
        },
      },
    };
    const warnings: SearchWarning[] = [];
    const result = await executePipeline(
      runInput({
        definition: definition({
          stages: [
            { stage_id: "r1", kind: "recall", provider: "p1" },
            { stage_id: "r2", kind: "recall", provider: "p2", max_candidates: 10 },
            { stage_id: "rank", kind: "rank", provider: "baseline" },
          ],
        }),
        providers,
        warnings,
      }),
    );
    expect(result.items.map((item) => [item.item_id, item.score])).toEqual([
      ["a", 5],
      ["c", 3],
      ["b", 1],
    ]);
    expect(result.items.map((item) => item.rank)).toEqual([1, 2, 3]);
    expect(result.total_candidates).toBe(3);
    expect(result.stage_traces.map((trace) => trace.stage_id)).toEqual(["r1", "r2", "rank"]);
    expect(warnings).toEqual([]);
  });

  it("fails open when a rerank provider times out", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "a", score: 5 }),
        fixtureItem({ item_id: "b", score: 4 }),
      ],
    });
    const hangingRerank: RerankProvider = {
      rerank() {
        return new Promise(() => {});
      },
    };
    const warnings: SearchWarning[] = [];
    const result = await executePipeline(
      runInput({
        definition: definition({
          stages: [
            { stage_id: "recall", kind: "recall", provider: "adapter" },
            {
              stage_id: "rerank",
              kind: "rerank",
              provider: "slow",
              timeout_ms: 5,
              failure_policy: "fail_open",
            },
          ],
        }),
        providers: { rerank: { slow: hangingRerank } },
        adapter,
        warnings,
      }),
    );
    expect(result.items.map((item) => item.item_id)).toEqual(["a", "b"]);
    expect(warnings.map((warning) => warning.code)).toEqual(["STAGE_FAILED_OPEN"]);
    expect(result.stage_traces.find((trace) => trace.stage_id === "rerank")).toMatchObject({
      status: "failed_open",
      warning_code: "STAGE_FAILED_OPEN",
      input_count: 2,
      output_count: 2,
    });
  });

  it("raises a structured SearchError when a required recall stage fails", async () => {
    const failing: RecallProvider = {
      async search() {
        throw new Error("socket hang up");
      },
    };
    await expect(
      executePipeline(
        runInput({
          providers: { recall: { adapter: failing } },
        }),
      ),
    ).rejects.toMatchObject({ name: "SearchError", code: "STAGE_FAILED" });
  });

  it("applies stage max_candidates caps before final truncation", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "a", score: 5 }),
        fixtureItem({ item_id: "b", score: 4 }),
        fixtureItem({ item_id: "c", score: 3 }),
      ],
    });
    const result = await executePipeline(
      runInput({
        definition: definition({
          stages: [{ stage_id: "recall", kind: "recall", provider: "adapter", max_candidates: 1 }],
        }),
        adapter,
        top_k: 5,
      }),
    );
    expect(result.items.map((item) => item.item_id)).toEqual(["a"]);
    expect(result.total_candidates).toBe(1);
  });

  it("keeps SearchError instances from required stages intact", async () => {
    const failing: RecallProvider = {
      async search() {
        throw new SearchError("UPSTREAM_TIMEOUT", "timed out", { retryable: true });
      },
    };
    await expect(
      executePipeline(runInput({ providers: { recall: { adapter: failing } } })),
    ).rejects.toMatchObject({ code: "UPSTREAM_TIMEOUT" });
  });
});
