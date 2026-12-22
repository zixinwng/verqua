import { describe, expect, it } from "vitest";
import {
  createDefaultProviders,
  executePipeline,
  mergeProviderRegistries,
  type PipelineDefinition,
  type PipelineRunInput,
  type SearchWarning,
} from "../src/index.js";
import {
  compiledBlocklistOf,
  compiledRulesetOf,
  createFixtureAdapter,
  fixtureItem,
  ruleOf,
} from "./helpers.js";

function baseInput(overrides: Partial<PipelineRunInput>): PipelineRunInput {
  const adapter = overrides.adapter ?? createFixtureAdapter({ candidates: [] });
  return {
    definition: {
      schema_version: "1.0",
      pipeline_id: "default",
      pipeline_version: "pl-default-v1",
      stages: [
        { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
        { stage_id: "recall", kind: "recall", provider: "adapter" },
        { stage_id: "recall_rules", kind: "rule_hook", hook: "post_recall" },
        { stage_id: "score_rules", kind: "rule_hook", hook: "score_adjust" },
        {
          stage_id: "baseline_rank",
          kind: "rank",
          provider: "baseline",
        },
        { stage_id: "finalize_rules", kind: "rule_hook", hook: "finalize" },
      ],
    },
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

describe("shared rule hooks", () => {
  it("applies conditions targeting from user_context and filters", async () => {
    const adapter = createFixtureAdapter({
      candidates: [fixtureItem({ item_id: "a", score: 1 })],
    });
    const ruleset = compiledRulesetOf([
      ruleOf({
        rule_id: "rul_ios",
        type: "boost",
        priority: 100,
        payload: { item_ids: ["a"], mode: "add", add: 10 },
        conditions: { device: ["ios"] },
      }),
    ]);
    const ios = await executePipeline(
      baseInput({
        adapter,
        ruleset,
        request: { query: "phone", top_k: 10, user_context: { device: "ios" } },
      }),
    );
    const android = await executePipeline(
      baseInput({
        adapter,
        ruleset,
        request: { query: "phone", top_k: 10, user_context: { device: "android" } },
      }),
    );
    expect(ios.items[0]?.score).toBe(11);
    expect(android.items[0]?.score).toBe(1);
  });

  it("warns when a hook is omitted and skips only bound rules", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "a", score: 1 }),
        fixtureItem({ item_id: "b", score: 2 }),
      ],
    });
    const ruleset = compiledRulesetOf([
      ruleOf({
        rule_id: "rul_pin",
        type: "pin",
        priority: 100,
        payload: { pins: [{ item_id: "a", position: 1 }] },
      }),
    ]);
    const warnings: SearchWarning[] = [];
    const applied = new Set<string>();
    const definition: PipelineDefinition = {
      schema_version: "1.0",
      pipeline_id: "no-finalize",
      pipeline_version: "pl-no-finalize-v1",
      stages: [
        { stage_id: "recall", kind: "recall", provider: "adapter" },
        { stage_id: "rank", kind: "rank", provider: "baseline" },
      ],
    };
    const result = await executePipeline(
      baseInput({ definition, adapter, ruleset, warnings, applied }),
    );
    expect(result.items.map((item) => item.item_id)).toEqual(["b", "a"]);
    expect(warnings.map((warning) => warning.code)).toEqual(["RULE_HOOK_OMITTED"]);
    expect(applied.size).toBe(0);
  });

  it("lets the global blocklist win over fallback and pin", async () => {
    const adapter = createFixtureAdapter({
      candidates: [fixtureItem({ item_id: "ok", score: 5 })],
      byId: { blocked: fixtureItem({ item_id: "blocked", score: 99 }) },
    });
    const ruleset = compiledRulesetOf([
      ruleOf({
        rule_id: "rul_pin",
        type: "pin",
        priority: 100,
        payload: { pins: [{ item_id: "blocked", position: 1 }] },
      }),
      ruleOf({
        rule_id: "rul_fallback",
        type: "fallback",
        priority: 100,
        payload: { min_results: 2, strategy: "inject_items", fallback_item_ids: ["blocked"] },
      }),
    ]);
    const blocklist = compiledBlocklistOf({ blocked_items: ["blocked"] });
    const warnings: SearchWarning[] = [];
    const result = await executePipeline(
      baseInput({ adapter, ruleset, blocklist, warnings }),
    );
    expect(result.items.map((item) => item.item_id)).toEqual(["ok"]);
    expect(warnings.map((warning) => warning.code)).toContain("GLOBAL_BLOCKLIST_OVERRIDES_PIN");
  });

  it("applies rules in priority order with rule_id tie-breaking", async () => {
    const adapter = createFixtureAdapter({
      candidates: [fixtureItem({ item_id: "a", score: 1 })],
    });
    const ruleset = compiledRulesetOf([
      ruleOf({
        rule_id: "rul_b",
        type: "boost",
        priority: 100,
        payload: { item_ids: ["a"], mode: "add", add: 2 },
      }),
      ruleOf({
        rule_id: "rul_a",
        type: "boost",
        priority: 200,
        payload: { item_ids: ["a"], mode: "multiply", multiplier: 3 },
      }),
    ]);
    const result = await executePipeline(baseInput({ adapter, ruleset }));
    // priority 200 multiplies 1 -> 3, then priority 100 adds 2 -> 5
    expect(result.items[0]?.score).toBe(5);
  });
});
