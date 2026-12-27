import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import {
  confirmConclusion,
  createExperiment,
  createLayer,
  interpretConclusion,
  planExperiment,
} from "../src/index.js";
import {
  createExperimentTestDb,
  makeFakeLlmClient,
  seedExperimentTenant,
  TENANT_ID,
} from "./helpers.js";

describe("experiment AI planning and conclusion interpretation", () => {
  it("degrades deterministically without an LLM and accepts valid LLM plans", async () => {
    const fallback = await planExperiment({
      goal: "提升搜索召回质量",
      rulesetVersion: "rp-main-v7",
    });
    expect(fallback).toMatchObject({
      source: "heuristic",
      degraded: true,
      degraded_reason: "not_configured",
    });
    expect(fallback.plan.variants).toHaveLength(2);
    expect(fallback.plan.variants.find((variant) => variant.is_control)?.key).toBe(
      "control",
    );
    expect(fallback.plan.guardrail_zero_result_max).toBe(0.08);
    expect(fallback.plan.variants[1]!.ruleset_version).toBe("rp-main-v7");

    const llmPlan = {
      name: "搜索排序实验",
      hypothesis: "新排序模型可提升转化率",
      assignment_unit: "user",
      traffic_share: 20,
      variants: [
        { key: "control", name: "对照组", share: 50, is_control: true, ruleset_version: null },
        {
          key: "treatment",
          name: "实验组",
          share: 50,
          is_control: false,
          ruleset_version: "rp-main-v7",
        },
      ],
      primary_metric_id: "metric_cvr",
      guardrail_metric_ids: ["metric_zero"],
      guardrail_zero_result_max: 0.05,
      analysis: {
        alpha: 0.05,
        power: 0.8,
        mde_rel: 0.05,
        variance_reduction: "none",
        multiple_testing: "holm",
      },
      rationale: ["基于历史指标提出假设"],
      risks: ["样本量不足"],
    };
    const client = makeFakeLlmClient(() => llmPlan);
    const result = await planExperiment(
      { goal: "提升搜索召回质量" },
      { llmClient: client },
    );
    expect(result.source).toBe("llm");
    expect(result.degraded).toBe(false);
    expect(result.plan).toMatchObject({
      name: "搜索排序实验",
      guardrail_zero_result_max: 0.05,
    });

    const badClient = makeFakeLlmClient(() => ({ not_a_plan: true }));
    const bad = await planExperiment({ goal: "x" }, { llmClient: badClient });
    expect(bad.source).toBe("heuristic");
    expect(bad.degraded).toBe(true);
    expect(bad.degraded_reason).toBe("invalid_output");
  });

  it("normalizes natural LLM variations instead of falling back", async () => {
    const naturalPlan = {
      name: "multi-recall 管线实验",
      hypothesis: "验证多路召回对 CTR 的提升",
      assignment_unit: "user",
      traffic_share: 0.2,
      variants: [
        { key: "control", name: "对照组", share: 0.5, is_control: true, ruleset_version: null },
        { key: "treatment", name: "实验组", share: 0.5, is_control: false, ruleset_version: "v2" },
      ],
      primary_metric_id: "metric_cvr",
      guardrail_metric_ids: ["metric_zero"],
      guardrail_configs: {
        metric_zero: {
          operator: "max",
          threshold: 0.05,
          severity: "critical",
          min_sample_per_arm: 50,
        },
      },
      guardrail_zero_result_max: 0.05,
      analysis: "Use alpha 0.05, power 0.8, mde 5%",
      rationale: "多路召回可提升召回覆盖率",
      risks: "需关注 P95 延迟",
    };
    const client = makeFakeLlmClient(() => naturalPlan);
    const result = await planExperiment(
      { goal: "测试 multi-recall 管线", rulesetVersion: "v2" },
      { llmClient: client },
    );
    expect(result.source).toBe("llm");
    expect(result.degraded).toBe(false);
    expect(result.plan).toMatchObject({
      traffic_share: 20,
      rationale: ["多路召回可提升召回覆盖率"],
      risks: ["需关注 P95 延迟"],
      analysis: {
        alpha: 0.05,
        power: 0.8,
        mde_rel: 0.05,
        variance_reduction: "none",
        multiple_testing: "holm",
      },
    });
    expect(result.plan.variants.map((variant) => variant.share)).toEqual([50, 50]);
    expect(result.plan.guardrail_configs).toEqual([
      {
        metric_key: "metric_zero",
        operator: "max",
        threshold: 0.05,
        severity: "critical",
        min_sample_per_arm: 50,
      },
    ]);
  });

  it("normalizes natural conclusion interpretations", async () => {
    const client = makeFakeLlmClient(() => ({
      recommendation: "rollout",
      variant_key: "treatment",
      confidence: "high",
      reasons: "主指标显著提升",
      slice_highlights: "treatment",
    }));
    const result = await interpretConclusion(
      {
        deterministic: { type: "rollout", variant_key: "treatment" },
        guardrailBreached: false,
      },
      { llmClient: client },
    );
    expect(result).toMatchObject({
      source: "llm",
      degraded: false,
      recommendation: "rollout",
      reasons: ["主指标显著提升"],
      slice_highlights: ["treatment"],
    });
  });

  it("interprets conclusions deterministically and never lets the LLM overrule guardrails", async () => {
    const deterministic = await interpretConclusion({
      deterministic: {
        type: "rollout",
        variant_key: "treatment",
        reason: "转化率显著提升",
      },
      guardrailBreached: false,
    });
    expect(deterministic).toMatchObject({
      recommendation: "rollout",
      variant_key: "treatment",
      source: "deterministic",
      degraded: true,
      degraded_reason: "not_configured",
      overridden: false,
    });

    const rolloutClient = makeFakeLlmClient(() => ({
      recommendation: "rollout",
      variant_key: "treatment",
      confidence: "high",
      reasons: ["主指标显著提升"],
      slice_highlights: [],
    }));
    const accepted = await interpretConclusion(
      {
        deterministic: {
          type: "rollout",
          variant_key: "treatment",
          reason: "转化率显著提升",
        },
        guardrailBreached: false,
      },
      { llmClient: rolloutClient },
    );
    expect(accepted).toMatchObject({
      recommendation: "rollout",
      variant_key: "treatment",
      source: "llm",
      degraded: false,
      overridden: false,
    });

    const guarded = await interpretConclusion(
      {
        deterministic: {
          type: "rollback",
          variant_key: "treatment",
          reason: "零结果护栏触发",
        },
        guardrailBreached: true,
      },
      { llmClient: rolloutClient },
    );
    expect(guarded).toMatchObject({
      recommendation: "rollback",
      source: "deterministic",
      overridden: true,
    });
  });
});

describe("experiment conclusion confirmation", () => {
  let db: PlatformDatabase;
  let experimentId: string;

  beforeEach(async () => {
    db = await createExperimentTestDb();
    await seedExperimentTenant(db);
    const layer = await createLayer(db, { tenantId: TENANT_ID, name: "conclusion-layer" });
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Conclusion experiment",
      status: "running",
      variants: [
        {
          variantKey: "control",
          weight: 50,
          isControl: true,
          rulesetVersion: "rp-control-v1",
        },
        {
          variantKey: "treatment",
          weight: 50,
          rulesetVersion: "rp-main-v8",
        },
      ],
    });
    experimentId = experiment.id;
  });

  it("publishes experiments.concluded only for human-confirmed rollout/rollback", async () => {
    const bus = new DomainEventBus({ db });
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    bus.subscribe("experiments.concluded", (event) => events.push(event));

    const notConfirmed = await confirmConclusion(
      db,
      { bus },
      {
        tenantId: TENANT_ID,
        experimentId,
        decision: "rollout",
        variantKey: "treatment",
        reason: "CTR +3.2%",
        humanConfirmed: false,
        decidedBy: "usr_exp_owner",
      },
    );
    expect(notConfirmed.event_published).toBe(false);
    expect(notConfirmed.conclusion.human_confirmed).toBe(false);
    expect(events).toHaveLength(0);

    const nonTerminal = await confirmConclusion(
      db,
      { bus },
      {
        tenantId: TENANT_ID,
        experimentId,
        decision: "extend",
        reason: "继续观察",
        humanConfirmed: true,
        decidedBy: "usr_exp_owner",
      },
    );
    expect(nonTerminal.event_published).toBe(false);
    expect(events).toHaveLength(0);

    const confirmed = await confirmConclusion(
      db,
      { bus },
      {
        tenantId: TENANT_ID,
        experimentId,
        decision: "rollout",
        variantKey: "treatment",
        reason: "CTR +3.2% (p<0.01)，零结果护栏通过",
        humanConfirmed: true,
        decidedBy: "usr_exp_owner",
      },
    );
    expect(confirmed.event_published).toBe(true);
    expect(confirmed.conclusion).toMatchObject({
      experiment_id: experimentId,
      decision: "rollout",
      variant_key: "treatment",
      ruleset_version: "rp-main-v8",
      human_confirmed: true,
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe("experiments.concluded");
    expect(events[0]!.payload).toMatchObject({
      event: "experiment.concluded",
      experiment_id: experimentId,
      experiment_name: "Conclusion experiment",
      status: "concluded",
      decision: "rollout",
      variant_key: "treatment",
      ruleset_version: "rp-main-v8",
      human_confirmed: true,
    });
    const experiment = await db.get<{ status: string; decision: string }>(
      "SELECT status, decision FROM exp_experiments WHERE id = ?",
      [experimentId],
    );
    expect(experiment).toMatchObject({ status: "concluded", decision: "rollout" });
  });
});
