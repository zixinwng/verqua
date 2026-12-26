import { describe, expect, it } from "vitest";
import { createRulesRoutes } from "../src/index.js";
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
      { kind: "rerank", builtin: [], external: ["rest_json"] },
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
  });

  it("rejects unauthenticated catalog requests", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET });
    const response = await app.request("/pipeline/catalog");
    expect(response.status).toBe(401);
  });
});
