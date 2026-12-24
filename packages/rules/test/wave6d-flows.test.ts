import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import { RulesService } from "../src/index.js";
import { APPROVER_ID, OWNER_ID, PROJECT_ID, TENANT_ID, setupRulesDb } from "./helpers.js";

describe("wave 6d rules closed-loop helpers", () => {
  let db: PlatformDatabase;
  let bus: DomainEventBus;
  let service: RulesService;

  beforeEach(async () => {
    db = await setupRulesDb();
    bus = new DomainEventBus({ db });
    service = new RulesService({ db, eventBus: bus });
  });

  it("accepts the attribute filter rule alias and stores it as a block rule", async () => {
    const ruleset = await service.createRuleset(TENANT_ID, { slug: "filter-check" });
    const created = await service.addRule(TENANT_ID, ruleset.id, {
      type: "filter",
      match: { mode: "contains", pattern: "手机" },
      priority: 50,
      payload: { scope: "attr", attr_key: "brand", values: ["Apple"] },
    });
    expect(created.type).toBe("block");
    expect(created.payload).toMatchObject({
      scope: "attr",
      attr_key: "brand",
      values: ["Apple"],
    });
  });

  it("carries source_cluster_id through autopilot release publication", async () => {
    const published: Array<Record<string, unknown>> = [];
    bus.on(
      "rules.ruleset.published",
      (event) => {
        published.push(event.payload as Record<string, unknown>);
      },
      "rules",
    );
    const ruleset = await service.createRuleset(TENANT_ID, { slug: "main" });
    const run = await service.startAutopilot(TENANT_ID, {
      ruleset_id: ruleset.id,
      source_cluster_id: "clu_wave6d",
      query: "降噪耳机",
      request_gate: true,
      mode: "semi_auto",
      actor_id: OWNER_ID,
    });
    expect(run.status).toBe("waiting_gate");
    expect(run.ruleset_version).toBe("rp-main-search-main-v1");

    await bus.publish({
      type: "eval.gate.completed",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "eval",
      payload: {
        gate_run_id: "gate_wave6d",
        verdict: "pass",
        ruleset_version: "rp-main-search-main-v1",
        mode: "fast_llm",
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const release = await service.getRelease(TENANT_ID, "rp-main-search-main-v1");
    expect(release.status).toBe("pending_approval");

    const approved = await service.approveRelease(TENANT_ID, "rp-main-search-main-v1", APPROVER_ID);
    expect(approved.release.status).toBe("published_experiment");
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      ruleset_version: "rp-main-search-main-v1",
      source_cluster_id: "clu_wave6d",
      cluster_ids: ["clu_wave6d"],
    });
  });
});
