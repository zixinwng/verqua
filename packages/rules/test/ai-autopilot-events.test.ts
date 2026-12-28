import { beforeEach, describe, expect, it } from "vitest";
import {
  DomainEventBus,
  type LlmClient,
  type PlatformDatabase,
} from "@verqua/platform";
import { randomId } from "@verqua/platform";
import { RulesService } from "../src/index.js";
import { PROJECT_ID, TENANT_ID, setupRulesDb } from "./helpers.js";

function fakeLlm(raw: unknown): LlmClient {
  return {
    provider: "openai_compatible",
    model: "fake-model",
    async generateStructured<T>() {
      return {
        data: raw as T,
        raw: JSON.stringify(raw),
        provider: "openai_compatible",
        model: "fake-model",
        latencyMs: 3,
      };
    },
  };
}

describe("rules AI cockpit and autopilot orchestration", () => {
  let db: PlatformDatabase;
  let bus: DomainEventBus;

  beforeEach(async () => {
    db = await setupRulesDb();
    bus = new DomainEventBus({ db });
  });

  it("degrades to deterministic suggestions without LLM and accepts them into a ruleset", async () => {
    const service = new RulesService({ db });
    const suggestion = await service.generateSuggestion(TENANT_ID, {
      source_cluster_id: "clu_01",
      query: "iphone16pro",
      cluster_context: {
        root_cause_category: "synonym",
        representative_queries: [{ query: "iphone16pro" }],
      },
      actor_id: "usr_owner",
    });
    expect(suggestion.provider).toBe("rule-fallback");
    expect(suggestion.status).toBe("ready");
    expect(suggestion.origin).toBe("sandbox_manual");
    expect(suggestion.enqueue_autopilot).toBe(false);
    expect(suggestion.source_cluster_id).toBe("clu_01");
    expect(suggestion.rules.length).toBeGreaterThan(0);
    expect(suggestion.rules[0]!.type).toBe("synonym");
    expect(suggestion.warnings.join(" ")).toContain("llm_not_configured");

    const accepted = await service.acceptSuggestion(TENANT_ID, suggestion.suggestion_id);
    expect(accepted.duplicate).toBe(false);
    expect(accepted.accepted_rule_ids).toHaveLength(suggestion.rules.length);
    const ruleset = await service.getRuleset(TENANT_ID, accepted.ruleset_id);
    expect(ruleset.slug).toBe("main");
    const rules = await service.listRules(TENANT_ID, accepted.ruleset_id);
    expect(rules).toHaveLength(suggestion.rules.length);
    expect(rules[0]!.source_cluster_id).toBe("clu_01");
    const again = await service.acceptSuggestion(TENANT_ID, suggestion.suggestion_id);
    expect(again.duplicate).toBe(true);

    const dismissedSource = await service.generateSuggestion(TENANT_ID, {
      query: "洗衣机",
      source_cluster_id: "clu_02",
    });
    const dismissed = await service.dismissSuggestion(TENANT_ID, dismissedSource.suggestion_id);
    expect(dismissed.status).toBe("dismissed");
  });

  it("uses the configured LLM and drops invalid candidate rules with warnings", async () => {
    const llm = fakeLlm({
      rules: [
        {
          type: "rewrite",
          match: { mode: "contains", pattern: "iphone16pro" },
          priority: 100,
          payload: { target_query: "苹果16 pro" },
          confidence: 0.9,
          reason: "同义词归一",
        },
        {
          type: "synonym",
          match: { mode: "contains", pattern: "bad" },
          payload: { direction: "two_way", terms: ["only-one"] },
          confidence: 0.2,
          reason: "invalid payload",
        },
      ],
    });
    const service = new RulesService({ db, llmClient: llm });
    const suggestion = await service.generateSuggestion(TENANT_ID, {
      query: "iphone16pro",
      ruleset_id: undefined,
    });
    expect(suggestion.provider).toBe("openai_compatible");
    expect(suggestion.model).toBe("fake-model");
    expect(suggestion.rules).toHaveLength(1);
    expect(suggestion.rules[0]!.confidence).toBe(0.9);
    expect(suggestion.warnings.some((warning) => warning.startsWith("invalid_rule:"))).toBe(true);
  });

  it("generates a suggestion when cases.cluster.handoff is published on the event bus", async () => {
    const service = new RulesService({ db, eventBus: bus });
    await bus.publish({
      type: "cases.cluster.handoff",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "cases",
      payload: {
        event: "cluster.handoff",
        cluster_id: "clu_evt",
        title: "品牌同义词缺失",
        root_cause_category: "synonym",
        root_cause_summary: "iphone16pro 未扩展至苹果16 Pro",
        recommendation: "建立双向同义词",
        affected_pv: 1820,
        case_count: 14,
        representative_queries: [
          { case_id: "cas_01", query: "iphone16pro", affected_pv: 620, symptom_tags: [] },
        ],
        triggered_by: "usr_01",
      },
    });
    const suggestions = await service.listSuggestions(TENANT_ID, {
      source_cluster_id: "clu_evt",
    });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.source_query).toBe("iphone16pro");
    expect(suggestions[0]!.status).toBe("ready");
    expect(suggestions[0]!.origin).toBe("autopilot");
    expect(suggestions[0]!.enqueue_autopilot).toBe(true);
    expect(suggestions[0]!.rules[0]!.type).toBe("synonym");
  });

  it("runs autopilot end-to-end, is idempotent and completes on eval.gate.completed", async () => {
    const service = new RulesService({ db, eventBus: bus });
    const ruleset = await service.createRuleset(TENANT_ID, { slug: "main" });
    const run = await service.startAutopilot(TENANT_ID, {
      ruleset_id: ruleset.id,
      query: "iphone16pro",
      mode: "semi_auto",
      cluster_context: {
        root_cause_category: "synonym",
        representative_queries: [{ query: "iphone16pro" }],
      },
      idempotency_key: "run-idem-1",
      actor_id: "usr_owner",
    });
    expect(run.status).toBe("waiting_gate");
    expect(run.ruleset_version).toBe("rp-main-search-main-v1");
    expect(run.suggestion_id).toBeTruthy();
    expect(run.preview_snapshot).not.toBeNull();
    expect((run.preview_snapshot as { result: unknown }).result).toBeDefined();
    expect(run.steps.find((step) => step.name === "gate")?.status).toBe("running");

    const duplicate = await service.startAutopilot(TENANT_ID, {
      ruleset_id: ruleset.id,
      query: "iphone16pro",
      mode: "semi_auto",
      idempotency_key: "run-idem-1",
      actor_id: "usr_owner",
    });
    expect(duplicate.run_id).toBe(run.run_id);

    const rules = await service.listRules(TENANT_ID, ruleset.id);
    expect(rules).toHaveLength(1);
    const release = await service.getRelease(TENANT_ID, "rp-main-search-main-v1");
    expect(release.status).toBe("pending_gate");
    expect(release.preview_snapshot).not.toBeNull();

    await bus.publish({
      type: "eval.gate.completed",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "eval",
      payload: {
        gate_run_id: "gate_auto_1",
        verdict: "pass",
        ruleset_version: "rp-main-search-main-v1",
        mode: "fast_llm",
      },
    });
    const completed = await service.getAutopilotRun(TENANT_ID, run.run_id);
    expect(completed.status).toBe("gate_passed");
    expect(completed.gate_run_id).toBe("gate_auto_1");
    expect(completed.steps.every((step) => step.status === "succeeded")).toBe(true);
    const awaiting = await service.getRelease(TENANT_ID, "rp-main-search-main-v1");
    expect(awaiting.status).toBe("pending_approval");
  });

  it("persists failures and resumes from the failed step", async () => {
    const conflictLlm = fakeLlm({
      rules: [
        {
          type: "rewrite",
          match: { mode: "exact", pattern: "foo" },
          priority: 10,
          payload: { target_query: "a" },
          confidence: 0.9,
          reason: "a",
        },
        {
          type: "rewrite",
          match: { mode: "exact", pattern: "foo" },
          priority: 10,
          payload: { target_query: "b" },
          confidence: 0.9,
          reason: "b",
        },
      ],
    });
    const llmService = new RulesService({ db, llmClient: conflictLlm, eventBus: bus });
    const ruleset = await llmService.createRuleset(TENANT_ID, { slug: "main" });
    const suggestion = await llmService.generateSuggestion(TENANT_ID, {
      query: "foo",
      ruleset_id: ruleset.id,
    });
    expect(suggestion.rules).toHaveLength(2);
    const failed = await llmService.startAutopilot(TENANT_ID, {
      ruleset_id: ruleset.id,
      suggestion_id: suggestion.suggestion_id,
      query: "foo",
      actor_id: "usr_owner",
    });
    expect(failed.status).toBe("validation_failed");
    expect(failed.error).toMatchObject({ code: "blocking_conflicts", step: "validating" });
    expect(failed.steps.find((step) => step.name === "validating")?.status).toBe("failed");

    const validRules = JSON.stringify([suggestion.rules[0]]);
    await db.run(
      "UPDATE rule_autopilot_runs SET rules_json = ? WHERE id = ?",
      [validRules, suggestion.suggestion_id],
    );
    const resumed = await llmService.resumeAutopilot(
      TENANT_ID,
      failed.run_id,
      "usr_owner",
      { forceGate: true },
    );
    expect(resumed.status).toBe("waiting_gate");
    expect(resumed.ruleset_version).toBe("rp-main-search-main-v1");
    expect(resumed.error).toBeNull();
    expect(resumed.steps.find((step) => step.name === "validating")?.attempts).toBe(2);
    expect((await llmService.listRules(TENANT_ID, ruleset.id)).length).toBe(1);
    await llmService.cancelAutopilotRun(TENANT_ID, failed.run_id);
    expect((await llmService.getAutopilotRun(TENANT_ID, failed.run_id)).status).toBe("cancelled");
  });

  it("enforces project isolation on requestGate, acceptSuggestion, and startAutopilot", async () => {
    const service = new RulesService({ db, bus });
    const at = "2026-12-15T00:00:00.000Z";
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
      ["proj_shop_iso", TENANT_ID, "shop-iso", "Shop Iso", false, at, at],
    );
    const defaultRs = await service.createRuleset(TENANT_ID, { slug: "main", name: "Default Main" });
    const shopRs = await service.createRuleset(TENANT_ID, {
      project_id: "proj_shop_iso",
      slug: "shop-rs",
      name: "Shop RS",
    });
    await service.addRule(TENANT_ID, shopRs.id, {
      type: "rewrite",
      match: { mode: "exact", pattern: "奶茶" },
      priority: 100,
      payload: { target_query: "鲜奶茶" },
    });
    const rel = await service.createReleaseDraft(TENANT_ID, shopRs.id);
    await expect(
      service.requestGate(TENANT_ID, rel.ruleset_version, "usr_owner", {
        projectId: defaultRs.project_id,
      }),
    ).rejects.toMatchObject({ code: "cross_project_operation_forbidden" });

    // acceptSuggestion rejects cross-project ruleset and falls back to suggestion's own project main ruleset
    const shopSug = await service.generateSuggestion(TENANT_ID, {
      project_id: "proj_shop_iso",
      query: "咖啡",
    });
    await expect(
      service.acceptSuggestion(TENANT_ID, shopSug.suggestion_id, { ruleset_id: defaultRs.id }),
    ).rejects.toMatchObject({ code: "cross_project_operation_forbidden" });

    const accepted = await service.acceptSuggestion(TENANT_ID, shopSug.suggestion_id);
    expect(accepted.ruleset_id).not.toBe(defaultRs.id);
    const createdMain = await service.getRuleset(TENANT_ID, accepted.ruleset_id);
    expect(createdMain.project_id).toBe("proj_shop_iso");
    expect(createdMain.slug).toBe("main");

    // startAutopilot infers project from ruleset_id when project_id omitted, and rejects cross-project suggestion
    const defaultSug = await service.generateSuggestion(TENANT_ID, {
      project_id: defaultRs.project_id,
      query: "耳机",
    });
    await expect(
      service.startAutopilot(TENANT_ID, {
        ruleset_id: shopRs.id,
        suggestion_id: defaultSug.suggestion_id,
        actor_id: "usr_owner",
      }),
    ).rejects.toMatchObject({ code: "cross_project_operation_forbidden" });

    const inferredRun = await service.startAutopilot(TENANT_ID, {
      ruleset_id: shopRs.id,
      query: "果茶",
      actor_id: "usr_owner",
      request_gate: false,
    });
    const runRow = await db.get<{ project_id: string }>(
      "SELECT project_id FROM rule_autopilot_runs WHERE id = ?",
      [inferredRun.run_id],
    );
    expect(runRow?.project_id).toBe("proj_shop_iso");
  });
});
