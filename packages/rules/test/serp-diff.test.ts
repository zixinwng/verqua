import { describe, expect, it } from "vitest";
import type { RuntimeResult, SandboxSearchItem } from "@verqua/runtime";
import type { CompiledRulesetEnvelope } from "@verqua/shared";
import { buildSerpDiff } from "../src/serp-diff.js";

const item = (
  item_id: string,
  title: string,
  rank: number,
  score: number,
  extra: Partial<SandboxSearchItem> = {},
): SandboxSearchItem => ({
  item_id,
  title,
  rank,
  score,
  category: "数码/耳机",
  brand: "",
  shop_id: "",
  price: 100,
  image_url: "",
  attributes: {},
  raw: {},
  ...extra,
});

function ruleset(rules: CompiledRulesetEnvelope["rules"]): CompiledRulesetEnvelope {
  return {
    schema_version: "2.0",
    ruleset_id: "rs_1",
    ruleset_slug: "main",
    ruleset_version: "rp-main-v1",
    status: "draft",
    compiled_at: "2026-12-24T00:00:00.000Z",
    rules,
  };
}

describe("buildSerpDiff", () => {
  it("computes rank movements, score deltas, blocked and new items with rule hits", () => {
    const before = [
      item("a", "旧第一", 1, 10),
      item("b", "旧第二", 2, 8),
      item("c", "旧第三", 3, 6),
      item("blocked", "被屏蔽商品", 4, 5),
    ];
    const after = [
      item("b", "旧第二", 1, 12),
      item("d", "新增商品", 2, 7),
      item("a", "旧第一", 3, 9),
      item("c", "旧第三", 3, 6),
    ];
    const result: RuntimeResult = {
      items: after,
      total: 5,
      policy_blocked: false,
      blocklist_version: "gb-v1",
      ruleset_version: "rp-main-v1",
      effective_query: "降噪耳机",
      expanded_queries: ["主动降噪耳机"],
      warnings: [{ code: "pin_missing", rule_id: "r_boost" }],
      simulated_mode: "connector_query",
      blocked_item_ids: ["blocked"],
      pipeline_id: "default",
      pipeline_version: "pl-default-v1",
      stage_traces: [],
    };
    const diff = buildSerpDiff({
      query: "降噪耳机",
      before_items: before,
      result,
      ruleset: ruleset([
        {
          rule_id: "r_synonym",
          type: "synonym",
          match: { mode: "contains", pattern: "降噪耳机" },
          priority: 100,
          starts_at: null,
          expires_at: null,
          payload: { direction: "two_way", terms: ["降噪耳机", "主动降噪耳机"] },
        },
        {
          rule_id: "r_boost",
          type: "boost",
          match: { mode: "contains", pattern: "降噪耳机" },
          priority: 90,
          starts_at: null,
          expires_at: null,
          payload: { item_ids: ["b"], mode: "multiply", multiplier: 1.2 },
        },
        {
          rule_id: "r_block",
          type: "block",
          match: { mode: "any" },
          priority: 80,
          starts_at: null,
          expires_at: null,
          payload: { item_ids: ["blocked"] },
        },
      ]),
      conflicts: { blocking: [], warnings: [], conflicts: [] },
      now: new Date("2026-12-24T00:00:00.000Z"),
    });
    const byId = new Map(diff.items.map((entry) => [entry.item_id, entry]));
    expect(byId.get("b")?.movement).toBe("up");
    expect(byId.get("b")?.rank_delta).toBe(1);
    expect(byId.get("b")?.score_delta).toBe(4);
    expect(byId.get("b")?.matched_rules.map((hit) => hit.rule_id)).toEqual(
      expect.arrayContaining(["r_synonym", "r_boost"]),
    );
    expect(byId.get("a")?.movement).toBe("down");
    expect(byId.get("a")?.rank_delta).toBe(-2);
    expect(byId.get("d")?.movement).toBe("new");
    expect(diff.blocked_items).toHaveLength(1);
    expect(diff.blocked_items[0]).toMatchObject({
      item_id: "blocked",
      movement: "blocked",
      after_rank: null,
    });
    expect(diff.blocked_items[0]!.matched_rules.map((hit) => hit.rule_id)).toContain("r_block");
    expect(diff.matched_rules.map((hit) => hit.rule_id)).toEqual(
      expect.arrayContaining(["r_synonym", "r_boost"]),
    );
    expect(diff.effective_query).toBe("降噪耳机");
    expect(diff.expanded_queries).toEqual(["主动降噪耳机"]);
  });

  it("handles empty before items and legacy conflicts fallback", () => {
    const result: RuntimeResult = {
      items: [item("x", "X", 1, 1)],
      total: 1,
      policy_blocked: false,
      blocklist_version: "gb-v1",
      ruleset_version: "rp-main-v1",
      effective_query: "q",
      expanded_queries: [],
      warnings: [],
      simulated_mode: "local_rerank",
      blocked_item_ids: [],
      pipeline_id: "default",
      pipeline_version: "pl-default-v1",
      stage_traces: [],
    };
    const diff = buildSerpDiff({ query: "q", result });
    expect(diff.items[0]).toMatchObject({ movement: "new", before_rank: null, after_rank: 1 });
    expect(diff.conflicts).toEqual({ blocking: [], warnings: [], conflicts: [] });
  });
});
