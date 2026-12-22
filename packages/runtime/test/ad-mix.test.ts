import { describe, expect, it } from "vitest";
import {
  createDefaultProviders,
  executePipeline,
  mergeProviderRegistries,
  type AdMixProvider,
  type PipelineDefinition,
  type PipelineRunInput,
  type SearchWarning,
} from "../src/index.js";
import { compiledBlocklistOf, createFixtureAdapter, fixtureItem } from "./helpers.js";

function adPipeline(provider: string, config: Record<string, unknown>): PipelineDefinition {
  return {
    schema_version: "1.0",
    pipeline_id: "ad-test",
    pipeline_version: "pl-ad-test-v1",
    stages: [
      { stage_id: "recall", kind: "recall", provider: "adapter" },
      { stage_id: "ads", kind: "ad_mix", provider, config },
    ],
  };
}

function input(overrides: Partial<PipelineRunInput>): PipelineRunInput {
  const adapter = overrides.adapter ?? createFixtureAdapter({ candidates: [] });
  return {
    definition: adPipeline("ads", { slots: [2], max_ads: 1 }),
    request: { query: "phone", top_k: 10 },
    adapter,
    top_k: 10,
    normalized_query: "phone",
    trace_id: "t",
    query_hash: "h",
    assignment: null,
    ruleset: null,
    blocklist: null,
    warnings: [],
    applied: new Set<string>(),
    ...overrides,
    providers: mergeProviderRegistries(createDefaultProviders(adapter), overrides.providers),
  };
}

const organicAdapter = () =>
  createFixtureAdapter({
    candidates: [
      fixtureItem({ item_id: "a", score: 5 }),
      fixtureItem({ item_id: "b", score: 4 }),
      fixtureItem({ item_id: "c", score: 3 }),
      fixtureItem({ item_id: "d", score: 2 }),
    ],
  });

describe("ad_mix stage", () => {
  it("inserts ads at configured slots, skips organic duplicates, truncates to top_k and marks source", async () => {
    const ads: AdMixProvider = {
      async fetchAds() {
        return {
          items: [
            fixtureItem({ item_id: "x", score: 1 }),
            fixtureItem({ item_id: "b", score: 1 }),
            fixtureItem({ item_id: "y", score: 1 }),
          ],
        };
      },
    };
    const result = await executePipeline(
      input({
        definition: adPipeline("ads", { slots: [2, 4], max_ads: 2 }),
        adapter: organicAdapter(),
        providers: { ad_mix: { ads } },
        top_k: 5,
      }),
    );
    expect(result.items.map((item) => [item.item_id, item.source ?? null])).toEqual([
      ["a", null],
      ["x", "ad"],
      ["b", null],
      ["y", "ad"],
      ["c", null],
    ]);
    expect(result.items.map((item) => item.rank)).toEqual([1, 2, 3, 4, 5]);
  });

  it("enforces slot uniqueness and quota", async () => {
    const ads: AdMixProvider = {
      async fetchAds() {
        return {
          items: [
            fixtureItem({ item_id: "x" }),
            fixtureItem({ item_id: "y" }),
          ],
        };
      },
    };
    const result = await executePipeline(
      input({
        definition: adPipeline("ads", { slots: [2, 2], max_ads: 5 }),
        adapter: organicAdapter(),
        providers: { ad_mix: { ads } },
      }),
    );
    expect(result.items.filter((item) => item.source === "ad").map((item) => item.item_id)).toEqual([
      "x",
    ]);
  });

  it("excludes globally blocked ads and reports blocked_item_ids", async () => {
    const ads: AdMixProvider = {
      async fetchAds() {
        return {
          items: [
            fixtureItem({ item_id: "blocked_ad" }),
            fixtureItem({ item_id: "ok_ad" }),
          ],
        };
      },
    };
    const result = await executePipeline(
      input({
        definition: adPipeline("ads", { slots: [2], max_ads: 2 }),
        adapter: organicAdapter(),
        blocklist: compiledBlocklistOf({ blocked_items: ["blocked_ad"] }),
        providers: { ad_mix: { ads } },
      }),
    );
    expect(result.items.some((item) => item.item_id === "blocked_ad")).toBe(false);
    expect(result.items.find((item) => item.item_id === "ok_ad")?.source).toBe("ad");
    expect(result.blocked_item_ids).toContain("blocked_ad");
  });

  it("fails open to organic results when the ad provider throws", async () => {
    const ads: AdMixProvider = {
      async fetchAds() {
        throw new Error("ads unavailable");
      },
    };
    const warnings: SearchWarning[] = [];
    const result = await executePipeline(
      input({
        adapter: organicAdapter(),
        providers: { ad_mix: { ads } },
        warnings,
      }),
    );
    expect(result.items.map((item) => item.item_id)).toEqual(["a", "b", "c", "d"]);
    expect(result.items.every((item) => item.source === undefined)).toBe(true);
    expect(warnings.map((warning) => warning.code)).toEqual(["STAGE_FAILED_OPEN"]);
    expect(result.stage_traces.find((trace) => trace.stage_id === "ads")).toMatchObject({
      status: "failed_open",
      warning_code: "STAGE_FAILED_OPEN",
    });
  });
});
