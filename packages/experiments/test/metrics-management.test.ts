import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import {
  BUILTIN_METRICS,
  createExperimentRoutes,
  listProjectMetrics,
} from "../src/index.js";
import {
  createExperimentTestDb,
  makeFakeLlmClient,
  seedExperimentTenant,
  SESSION_SECRET,
} from "./helpers.js";

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function jsonBody(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

const VALID_PLAN = {
  name: "搜索排序实验",
  hypothesis: "新排序模型可提升转化率",
  assignment_unit: "user",
  traffic_share: 20,
  variants: [
    { key: "control", name: "对照组", share: 50, is_control: true, ruleset_version: null },
    { key: "treatment", name: "实验组", share: 50, is_control: false, ruleset_version: "rp-v2" },
  ],
  primary_metric_id: "ctr",
  secondary_metric_ids: ["conversion_rate"],
  guardrail_metric_ids: ["zero_result_rate"],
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

describe("experiment metric library", () => {
  let db: PlatformDatabase;
  let token: string;
  let tenantId: string;
  let projectId: string;
  let app: ReturnType<typeof createExperimentRoutes>;
  let layerId: string;

  async function setAiCapabilities(enabled: boolean) {
    await db.run(
      "UPDATE projects SET ai_capabilities_json = ? WHERE id = ? AND tenant_id = ?",
      [JSON.stringify({ enabled: true, search_ai_answer: enabled }), projectId, tenantId],
    );
  }

  beforeEach(async () => {
    db = await createExperimentTestDb();
    const seeded = await seedExperimentTenant(db);
    token = seeded.token;
    tenantId = seeded.tenantId;
    projectId = `proj_${tenantId}`;
    app = createExperimentRoutes({ db, sessionSecret: SESSION_SECRET });
    const layerRes = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: projectId, name: "metrics-layer" }),
    });
    const layer = await jsonBody(layerRes);
    layerId = layer.id as string;
  });

  it("seeds built-in metrics and hides the AI Answer package until search_ai_answer is enabled", async () => {
    const listRes = await app.request(`/metrics?project_id=${projectId}`, {
      headers: auth(token),
    });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as {
      items: Array<{
        metric_key: string;
        source_kind: string;
        capability_scope: string;
        is_default_guardrail: boolean;
        default_guardrail_config: Record<string, unknown> | null;
      }>;
    };
    const keys = list.items.map((metric) => metric.metric_key);
    expect(keys).toEqual(
      expect.arrayContaining([
        "ctr",
        "conversion_rate",
        "first_click_mrr",
        "gmv_per_search",
        "zero_result_rate",
        "no_click_rate",
        "rewrite_rate",
        "p95_latency_ms",
        "error_rate",
      ]),
    );
    expect(keys).not.toContain("session_resolution_rate");
    expect(keys).not.toContain("anti_siphoning_health");
    const ctr = list.items.find((metric) => metric.metric_key === "ctr")!;
    expect(ctr).toMatchObject({
      source_kind: "builtin",
      capability_scope: "core_search",
      is_default_guardrail: true,
      default_guardrail_config: {
        metric_key: "ctr",
        operator: "relative_drop_max",
        threshold: 0.05,
        severity: "critical",
        min_sample_per_arm: 100,
      },
    });

    const templatesRes = await app.request(`/metrics/templates?project_id=${projectId}`, {
      headers: auth(token),
    });
    expect(templatesRes.status).toBe(200);
    const templates = (await templatesRes.json()) as {
      items: Array<{
        profile: string;
        primary_metric_id: string;
        guardrail_configs: Array<{ metric_key: string }>;
      }>;
    };
    expect(templates.items.map((template) => template.profile)).toEqual(["pure_search"]);
    expect(templates.items[0]!.primary_metric_id).toBe("ctr");
    expect(templates.items[0]!.guardrail_configs.map((rule) => rule.metric_key)).toEqual(
      expect.arrayContaining(["ctr", "zero_result_rate", "p95_latency_ms", "error_rate"]),
    );

    await setAiCapabilities(true);
    const aiListRes = await app.request(`/metrics?project_id=${projectId}`, {
      headers: auth(token),
    });
    const aiList = (await aiListRes.json()) as {
      items: Array<{ metric_key: string; capability_scope: string }>;
    };
    const aiKeys = aiList.items.map((metric) => metric.metric_key);
    expect(aiKeys).toEqual(
      expect.arrayContaining([
        "session_resolution_rate",
        "anti_siphoning_health",
        "query_reformulation_rate",
        "ai_p95_ttft_ms",
        "ai_avg_cost_usd",
      ]),
    );

    const aiTemplatesRes = await app.request(`/metrics/templates?project_id=${projectId}`, {
      headers: auth(token),
    });
    const aiTemplates = (await aiTemplatesRes.json()) as {
      items: Array<{
        profile: string;
        primary_metric_id: string;
        secondary_metric_ids: string[];
        guardrail_configs: Array<{ metric_key: string; severity: string }>;
      }>;
    };
    const aiTemplate = aiTemplates.items.find((template) => template.profile === "ai_answer")!;
    expect(aiTemplate.primary_metric_id).toBe("session_resolution_rate");
    expect(aiTemplate.secondary_metric_ids).toEqual(
      expect.arrayContaining(["ai_trigger_rate", "ai_p95_ttft_ms", "ai_avg_cost_usd"]),
    );
    const aiGuardrails = aiTemplate.guardrail_configs.map((rule) => rule.metric_key);
    expect(aiGuardrails).toEqual(
      expect.arrayContaining([
        "anti_siphoning_health",
        "query_reformulation_rate",
        "ai_p95_ttft_ms",
        "ai_avg_cost_usd",
      ]),
    );
    expect(aiGuardrails).not.toContain("ctr");
  });

  it("does not replay built-in metric upserts on repeated reads", async () => {
    const originalRun = db.run.bind(db);
    let metricInserts = 0;
    db.run = async (query, params) => {
      if (/INSERT\s+(?:OR\s+IGNORE\s+)?INTO\s+exp_metrics/iu.test(query)) {
        metricInserts += 1;
      }
      return originalRun(query, params);
    };

    const first = await listProjectMetrics(db, tenantId, projectId, { aiEnabled: true });
    expect(first.filter((metric) => metric.source_kind === "builtin")).toHaveLength(
      BUILTIN_METRICS.length,
    );
    const firstInserts = metricInserts;
    expect(firstInserts).toBeGreaterThan(0);

    await listProjectMetrics(db, tenantId, projectId, { aiEnabled: true });
    expect(metricInserts).toBe(firstInserts);
  });

  it("supports custom metric CRUD, definition validation, archival and in-use protection", async () => {
    const createRes = await app.request("/metrics", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: projectId,
        metric_key: "top3_ctr",
        name: "Top3 点击率",
        category: "quality",
        stat_type: "proportion",
        unit_scope: "exposure",
        direction: "higher_is_better",
        value_format: "percent",
        definition: {
          numerator_event: "click",
          numerator_filters: [{ field: "rank", op: "lte", value: 3 }],
          aggregation: "count",
          denominator_mode: "exposures",
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = await jsonBody(createRes);
    expect(created).toMatchObject({
      metric_key: "top3_ctr",
      name: "Top3 点击率",
      source_kind: "custom",
      capability_scope: "custom",
      definition: {
        numerator_event: "click",
        numerator_filters: [{ field: "rank", op: "lte", value: 3 }],
        aggregation: "count",
        denominator_mode: "exposures",
      },
      is_archived: false,
    });
    const metricId = created.id as string;

    const invalidDefinition = await app.request("/metrics", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: projectId,
        metric_key: "bad_metric",
        name: "Bad",
        category: "quality",
        stat_type: "proportion",
        definition: { numerator_event: "click", aggregation: "count", denominator_mode: "exposures", evil: "1; drop table" },
      }),
    });
    expect(invalidDefinition.status).toBe(400);
    expect(await jsonBody(invalidDefinition)).toMatchObject({ error: "invalid_definition" });

    const duplicate = await app.request("/metrics", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: projectId,
        metric_key: "top3_ctr",
        name: "Duplicate",
        category: "quality",
        stat_type: "proportion",
        definition: { numerator_event: "click", aggregation: "count", denominator_mode: "exposures" },
      }),
    });
    expect(duplicate.status).toBe(409);
    expect(await jsonBody(duplicate)).toMatchObject({ error: "metric_key_exists" });

    const patchRes = await app.request(`/metrics/${metricId}`, {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({
        name: "Top3 点击率（优化）",
        definition: {
          numerator_event: "click",
          numerator_filters: [{ field: "rank", op: "lte", value: 5 }],
          aggregation: "count",
          denominator_mode: "exposures",
        },
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(await jsonBody(patchRes)).toMatchObject({
      name: "Top3 点击率（优化）",
      definition: { numerator_filters: [{ field: "rank", op: "lte", value: 5 }] },
    });

    const metrics = (await listProjectMetrics(db, tenantId, projectId)).filter(
      (metric) => metric.source_kind === "builtin",
    );
    const builtinCtr = metrics.find((metric) => metric.metric_key === "ctr")!;
    const builtinPatch = await app.request(`/metrics/${builtinCtr.id}`, {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({ name: "Hacked" }),
    });
    expect(builtinPatch.status).toBe(400);
    expect(await jsonBody(builtinPatch)).toMatchObject({ error: "builtin_metric_protected" });
    const builtinGuardrailPatch = await app.request(`/metrics/${builtinCtr.id}`, {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({
        is_default_guardrail: false,
      }),
    });
    expect(builtinGuardrailPatch.status).toBe(200);
    expect(await jsonBody(builtinGuardrailPatch)).toMatchObject({ is_default_guardrail: false });

    const builtinDelete = await app.request(`/metrics/${builtinCtr.id}`, {
      method: "DELETE",
      headers: auth(token),
    });
    expect(builtinDelete.status).toBe(400);
    expect(await jsonBody(builtinDelete)).toMatchObject({ error: "builtin_metric_protected" });

    const expRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: projectId,
        layer_id: layerId,
        name: "Top3 experiment",
        status: "running",
        primary_metric_id: "top3_ctr",
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50 },
        ],
      }),
    });
    expect(expRes.status).toBe(201);
    const exp = await jsonBody(expRes);
    expect(exp).toMatchObject({
      experiment_profile: "pure_search",
      primary_metric_id: "top3_ctr",
    });

    const inUseDelete = await app.request(`/metrics/${metricId}`, {
      method: "DELETE",
      headers: auth(token),
    });
    expect(inUseDelete.status).toBe(409);
    expect(await jsonBody(inUseDelete)).toMatchObject({ error: "metric_in_use" });

    await db.run("UPDATE exp_experiments SET status = 'concluded' WHERE id = ?", [exp.id]);
    const archivedRes = await app.request(`/metrics/${metricId}`, {
      method: "DELETE",
      headers: auth(token),
    });
    expect(archivedRes.status).toBe(200);
    expect(await jsonBody(archivedRes)).toMatchObject({ is_archived: true });
    const afterArchive = (await (await app.request(`/metrics?project_id=${projectId}`, {
      headers: auth(token),
    })).json()) as { items: Array<{ metric_key: string }> };
    expect(afterArchive.items.map((metric) => metric.metric_key)).not.toContain("top3_ctr");
    const withArchived = (await (await app.request(
      `/metrics?project_id=${projectId}&include_archived=true`,
      { headers: auth(token) },
    )).json()) as { items: Array<{ metric_key: string; is_archived: boolean }> };
    expect(withArchived.items.find((metric) => metric.metric_key === "top3_ctr")).toMatchObject({
      is_archived: true,
    });
  });

  it("validates experiment metric bindings and synchronizes structured guardrails with legacy columns", async () => {
    const legacyRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: projectId,
        layer_id: layerId,
        name: "Legacy guardrail experiment",
        guardrail_zero_result_max: 0.05,
        guardrail_p95_latency_max_ms: 500,
        guardrail_ctr_drop_max_rel: 0.1,
        guardrail_error_rate_max: 0.03,
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50 },
        ],
      }),
    });
    expect(legacyRes.status).toBe(201);
    const legacy = await jsonBody(legacyRes);
    expect(legacy).toMatchObject({
      experiment_profile: "pure_search",
      primary_metric_id: "ctr",
      secondary_metric_ids: [],
      guardrail_zero_result_max: 0.05,
      guardrail_p95_latency_max_ms: 500,
      guardrail_ctr_drop_max_rel: 0.1,
      guardrail_error_rate_max: 0.03,
    });
    expect(legacy.guardrail_configs).toEqual([
      { metric_key: "zero_result_rate", operator: "max", threshold: 0.05, severity: "critical", min_sample_per_arm: 0 },
      { metric_key: "p95_latency_ms", operator: "max", threshold: 500, severity: "critical", min_sample_per_arm: 0 },
      { metric_key: "ctr", operator: "relative_drop_max", threshold: 0.1, severity: "critical", min_sample_per_arm: 0 },
      { metric_key: "error_rate", operator: "max", threshold: 0.03, severity: "critical", min_sample_per_arm: 0 },
    ]);

    const structuredRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: projectId,
        layer_id: layerId,
        name: "Structured guardrail experiment",
        primary_metric_id: "conversion_rate",
        secondary_metric_ids: ["first_click_mrr", "zero_result_rate"],
        guardrail_configs: [
          {
            metric_key: "zero_result_rate",
            operator: "max",
            threshold: 0.03,
            severity: "critical",
            min_sample_per_arm: 50,
          },
          {
            metric_key: "p95_latency_ms",
            operator: "max",
            threshold: 400,
            severity: "warning",
            min_sample_per_arm: 60,
          },
        ],
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50 },
        ],
      }),
    });
    expect(structuredRes.status).toBe(201);
    const structured = await jsonBody(structuredRes);
    expect(structured).toMatchObject({
      primary_metric_id: "conversion_rate",
      secondary_metric_ids: ["first_click_mrr", "zero_result_rate"],
      guardrail_zero_result_max: 0.03,
      guardrail_p95_latency_max_ms: 400,
      guardrail_ctr_drop_max_rel: null,
      guardrail_error_rate_max: null,
    });
    expect(structured.guardrail_configs).toEqual([
      {
        metric_key: "zero_result_rate",
        operator: "max",
        threshold: 0.03,
        severity: "critical",
        min_sample_per_arm: 50,
      },
      {
        metric_key: "p95_latency_ms",
        operator: "max",
        threshold: 400,
        severity: "warning",
        min_sample_per_arm: 60,
      },
    ]);

    const aiDisabledRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: projectId,
        layer_id: layerId,
        name: "AI blind bind",
        experiment_profile: "ai_answer",
        primary_metric_id: "session_resolution_rate",
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50 },
        ],
      }),
    });
    expect(aiDisabledRes.status).toBe(400);
    expect(await jsonBody(aiDisabledRes)).toMatchObject({ error: "metric_not_available" });

    const unknownMetricRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: projectId,
        layer_id: layerId,
        name: "Unknown metric",
        primary_metric_id: "does_not_exist",
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50 },
        ],
      }),
    });
    expect(unknownMetricRes.status).toBe(400);
    expect(await jsonBody(unknownMetricRes)).toMatchObject({ error: "metric_not_available" });

    await setAiCapabilities(true);
    const aiEnabledRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: projectId,
        layer_id: layerId,
        name: "AI answer experiment",
        experiment_profile: "ai_answer",
        primary_metric_id: "session_resolution_rate",
        secondary_metric_ids: ["ai_trigger_rate", "ai_avg_cost_usd"],
        guardrail_configs: [
          {
            metric_key: "anti_siphoning_health",
            operator: "anti_siphoning",
            threshold: null,
            severity: "critical",
            min_sample_per_arm: 100,
          },
          {
            metric_key: "ai_p95_ttft_ms",
            operator: "max",
            threshold: 1500,
            severity: "critical",
            min_sample_per_arm: 50,
          },
        ],
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          {
            variant_key: "treatment",
            weight: 50,
            algorithm_params: { ai_answer_version: "ap-main-answer-v2" },
          },
        ],
      }),
    });
    expect(aiEnabledRes.status).toBe(201);
    expect(await jsonBody(aiEnabledRes)).toMatchObject({
      experiment_profile: "ai_answer",
      primary_metric_id: "session_resolution_rate",
      secondary_metric_ids: ["ai_trigger_rate", "ai_avg_cost_usd"],
      guardrail_ctr_drop_max_rel: null,
      guardrail_configs: [
        {
          metric_key: "anti_siphoning_health",
          operator: "anti_siphoning",
          threshold: null,
          severity: "critical",
          min_sample_per_arm: 100,
        },
        {
          metric_key: "ai_p95_ttft_ms",
          operator: "max",
          threshold: 1500,
          severity: "critical",
          min_sample_per_arm: 50,
        },
      ],
    });
  });

  it("injects the project metric catalog into AI planning and falls back when the model invents metrics", async () => {
    const heuristicRes = await app.request("/ai/plan", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: projectId, goal: "提升搜索点击率" }),
    });
    expect(heuristicRes.status).toBe(200);
    const heuristic = await jsonBody(heuristicRes);
    const heuristicPlan = heuristic.plan as {
      primary_metric_id: string;
      secondary_metric_ids: string[];
      guardrail_metric_ids: string[];
      guardrail_configs: Array<{ metric_key: string }>;
    };
    expect(heuristicPlan.primary_metric_id).toBe("ctr");
    expect(heuristicPlan.guardrail_metric_ids).toEqual(
      expect.arrayContaining(["ctr", "zero_result_rate"]),
    );
    expect(heuristicPlan.guardrail_configs.map((rule) => rule.metric_key)).not.toContain(
      "session_resolution_rate",
    );

    const validLlm = createExperimentRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      llmClient: makeFakeLlmClient(() => VALID_PLAN),
    });
    const llmRes = await validLlm.request("/ai/plan", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: projectId, goal: "提升搜索点击率" }),
    });
    expect(llmRes.status).toBe(200);
    const llm = await jsonBody(llmRes);
    expect(llm).toMatchObject({ source: "llm", degraded: false });
    expect(llm.plan).toMatchObject({
      primary_metric_id: "ctr",
      secondary_metric_ids: ["conversion_rate"],
      guardrail_metric_ids: ["zero_result_rate"],
    });

    const invalidLlm = createExperimentRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      llmClient: makeFakeLlmClient(() => ({
        ...VALID_PLAN,
        primary_metric_id: "invented_metric",
      })),
    });
    const invalidRes = await invalidLlm.request("/ai/plan", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: projectId, goal: "提升搜索点击率" }),
    });
    expect(invalidRes.status).toBe(200);
    const fallback = await jsonBody(invalidRes);
    expect(fallback).toMatchObject({ source: "heuristic", degraded: true });
    expect((fallback.plan as { primary_metric_id: string }).primary_metric_id).toBe("ctr");
  });

  it("resolves the tenant LLM lazily for AI plan and interpret when no static client is injected", async () => {
    const resolvedTenants: string[] = [];
    const validInterpret = {
      recommendation: "rollback",
      variant_key: "treatment",
      confidence: "high",
      reasons: ["核心指标下降，建议回滚"],
      slice_highlights: [],
    };
    const lazyApp = createExperimentRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      llmClientResolver: async (tenantId) => {
        resolvedTenants.push(tenantId);
        return makeFakeLlmClient((system) => {
          if (system.includes("interpret")) return validInterpret;
          return VALID_PLAN;
        });
      },
    });
    const planRes = await lazyApp.request("/ai/plan", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: projectId, goal: "提升搜索点击率" }),
    });
    expect(planRes.status).toBe(200);
    expect(await jsonBody(planRes)).toMatchObject({ source: "llm", degraded: false });

    const interpretRes = await lazyApp.request("/ai/interpret", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: projectId,
        deterministic: {
          type: "rollback",
          variant_key: "treatment",
          reason: "核心指标下降",
        },
      }),
    });
    expect(interpretRes.status).toBe(200);
    expect(await jsonBody(interpretRes)).toMatchObject({
      source: "llm",
      degraded: false,
      recommendation: "rollback",
    });
    expect(resolvedTenants).toEqual([tenantId, tenantId]);
  });
});
