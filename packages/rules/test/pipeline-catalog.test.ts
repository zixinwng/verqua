import { describe, expect, it } from "vitest";
import { validatePipelineDefinition } from "@verqua/runtime";
import { createRulesRoutes, findPipelineTemplate } from "../src/index.js";
import { sessionToken, setupRulesDb, TEST_SESSION_SECRET } from "./helpers.js";

describe("rules pipeline catalog", () => {
  it("serves the built-in pipeline catalog for authenticated rules users", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET });
    const response = await app.request("/pipeline/catalog", {
      headers: { authorization: `Bearer ${sessionToken()}` },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      source: string;
      default_profile: string;
      profiles: Array<{ pipeline_id: string; pipeline_version: string; stages: Array<{ stage_id: string }> }>;
      templates: Array<{
        id: string;
        definition: {
          stages: Array<{ stage_id: string; kind: string; provider?: string; parallel_group?: string }>;
        };
      }>;
      stage_kinds: string[];
      hooks: Array<{ hook: string; rule_types: string[] }>;
      provider_slots: Array<{ kind: string; builtin: string[]; external: string[] }>;
      config_source: string;
    };
    expect(body.source).toBe("builtin");
    expect(body.default_profile).toBe("default");
    expect(body.config_source).toBe("gateway_yaml");
    expect(body.stage_kinds).toContain("fusion");
    expect(body.profiles[0]).toMatchObject({
      pipeline_id: "default",
      pipeline_version: "pl-default-v1",
    });
    expect(body.profiles[0]!.stages.map((stage) => stage.stage_id)).toContain("primary_recall");
    expect(body.hooks).toEqual([
      { hook: "pre_recall", rule_types: ["rewrite", "synonym"] },
      { hook: "post_recall", rule_types: ["block", "fallback"] },
      { hook: "score_adjust", rule_types: ["boost", "bury"] },
      { hook: "finalize", rule_types: ["pin"] },
    ]);
    expect(body.provider_slots).toEqual([
      { kind: "recall", builtin: ["adapter", "adapter_broad"], external: [] },
      { kind: "fusion", builtin: ["rrf", "weighted", "max_score"], external: [] },
      { kind: "rank", builtin: ["baseline"], external: ["rest_json"] },
      { kind: "rerank", builtin: ["builtin_lightweight"], external: ["rest_json"] },
      { kind: "ad_mix", builtin: [], external: ["rest_json"] },
    ]);
    const multiRecall = body.templates.find((tpl) => tpl.id === "multi-recall-fusion");
    expect(multiRecall).toBeDefined();
    expect(
      multiRecall!.definition.stages.filter((s) => s.parallel_group === "main_recall").map((s) => s.provider),
    ).toEqual(["adapter", "adapter_broad"]);
    expect(multiRecall!.definition.stages.find((s) => s.kind === "fusion")).toMatchObject({
      provider: "rrf",
    });

    // Validate all 4 built-in templates structurally and semantically.
    for (const tpl of body.templates) {
      expect(() => validatePipelineDefinition(tpl.definition)).not.toThrow();
    }

    const ecommerce = body.templates.find((tpl) => tpl.id === "ecommerce-standard")!;
    expect(ecommerce.definition.stages.find((s) => s.stage_id === "primary_recall")).toMatchObject({
      failure_policy: "required",
      timeout_ms: 800,
    });
    expect(ecommerce.definition.stages.find((s) => s.stage_id === "baseline_rank")).toMatchObject({
      timeout_ms: 80,
    });

    const content = body.templates.find((tpl) => tpl.id === "content-retrieval")!;
    const contentIds = content.definition.stages.map((s) => s.stage_id);
    expect(contentIds.indexOf("score_rules")).toBeLessThan(contentIds.indexOf("baseline_rank"));
    expect(contentIds.indexOf("baseline_rank")).toBeLessThan(contentIds.indexOf("semantic_rerank"));
    expect(
      (content.definition.stages.find((s) => s.stage_id === "semantic_rerank") as { config?: Record<string, unknown> }).config,
    ).toMatchObject({ top_n: 30 });

    const adMix = body.templates.find((tpl) => tpl.id === "ad-mix-search")!;
    expect(
      (adMix.definition.stages.find((s) => s.stage_id === "ad_mix_stage") as { config?: Record<string, unknown> }).config,
    ).toMatchObject({ slots: [2, 5], max_ads: 2 });

    // Cloned templates must deep-clone nested config objects.
    const cloneA = findPipelineTemplate("multi-recall-fusion")!;
    const cloneB = findPipelineTemplate("multi-recall-fusion")!;
    const fusionA = cloneA.definition.stages.find((s) => s.kind === "fusion")!;
    const fusionB = cloneB.definition.stages.find((s) => s.kind === "fusion")!;
    (fusionA.config!.weights as Record<string, number>).broad_recall = 0.1;
    expect((fusionB.config!.weights as Record<string, number>).broad_recall).toBe(0.7);
  });

  it("rejects unauthenticated catalog requests", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET });
    const response = await app.request("/pipeline/catalog");
    expect(response.status).toBe(401);
  });
});
