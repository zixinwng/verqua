import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import {
  createExperiment,
  createExperimentRoutes,
  createLayer,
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

const VALID_PLAN = {
  name: "搜索排序实验",
  hypothesis: "新排序模型可提升转化率",
  assignment_unit: "user",
  traffic_share: 20,
  variants: [
    { key: "control", name: "对照组", share: 50, is_control: true, ruleset_version: null },
    { key: "treatment", name: "实验组", share: 50, is_control: false, ruleset_version: "rp-v2" },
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

const VALID_INTERPRET = {
  recommendation: "rollout",
  variant_key: "treatment",
  confidence: "high",
  reasons: ["主指标显著提升"],
  slice_highlights: [],
};

async function setAiCapabilities(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  capabilities: Record<string, boolean>,
): Promise<void> {
  await db.run(
    "UPDATE projects SET ai_capabilities_json = ? WHERE id = ? AND tenant_id = ?",
    [JSON.stringify(capabilities), projectId, tenantId],
  );
}

describe("experiment AI capability guards", () => {
  let db: PlatformDatabase;
  let tenantId: string;
  let token: string;
  let defaultProjectId: string;
  let secondProjectId: string;
  let defaultExperimentId: string;
  let secondExperimentId: string;
  let llmCalls: Array<{ system: string; user: string }>;
  let app: ReturnType<typeof createExperimentRoutes>;

  beforeEach(async () => {
    db = await createExperimentTestDb();
    const seeded = await seedExperimentTenant(db);
    tenantId = seeded.tenantId;
    token = seeded.token;
    defaultProjectId = `proj_${tenantId}`;
    secondProjectId = `proj_${tenantId}_b`;
    const at = "2026-12-15T00:00:00.000Z";
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
      [secondProjectId, tenantId, "merchant-search", "Merchant Search", false, at, at],
    );

    const layerA = await createLayer(db, {
      tenantId,
      projectId: defaultProjectId,
      name: "main-layer",
    });
    const expA = await createExperiment(db, {
      tenantId,
      projectId: defaultProjectId,
      layerId: layerA.id,
      name: "Main Experiment",
      status: "running",
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });
    defaultExperimentId = expA.id;

    const layerB = await createLayer(db, {
      tenantId,
      projectId: secondProjectId,
      name: "merchant-layer",
    });
    const expB = await createExperiment(db, {
      tenantId,
      projectId: secondProjectId,
      layerId: layerB.id,
      name: "Merchant Experiment",
      status: "running",
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });
    secondExperimentId = expB.id;

    llmCalls = [];
    const llmClient = makeFakeLlmClient((system) => {
      if (system.includes("experiment") && system.includes("interpret")) {
        return VALID_INTERPRET;
      }
      return system.includes("plan") || system.includes("假设") || system.includes("实验方案")
        ? VALID_PLAN
        : VALID_INTERPRET;
    }, llmCalls);
    app = createExperimentRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      llmClient,
    });
  });

  it("blocks /ai/plan and /ai/interpret with master_disabled: false when experiment_assist is disabled", async () => {
    await setAiCapabilities(db, tenantId, defaultProjectId, {
      enabled: true,
      experiment_assist: false,
    });

    const planByDefault = await app.request("/ai/plan", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ goal: "提升点击率" }),
    });
    expect(planByDefault.status).toBe(403);
    expect(await planByDefault.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: defaultProjectId,
      capability: "experiment_assist",
      master_disabled: false,
    });

    const planByProject = await app.request("/ai/plan", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ projectId: "main-search", goal: "提升点击率" }),
    });
    expect(planByProject.status).toBe(403);
    expect(await planByProject.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: defaultProjectId,
      capability: "experiment_assist",
      master_disabled: false,
    });

    const interpretByExp = await app.request("/ai/interpret", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        experiment_id: defaultExperimentId,
        deterministic: { type: "rollout", variant_key: "treatment", reason: "显著提升" },
      }),
    });
    expect(interpretByExp.status).toBe(403);
    expect(await interpretByExp.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: defaultProjectId,
      capability: "experiment_assist",
      master_disabled: false,
    });

    const interpretByDefault = await app.request("/ai/interpret", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        deterministic: { type: "rollout", variant_key: "treatment", reason: "显著提升" },
      }),
    });
    expect(interpretByDefault.status).toBe(403);
    expect(await interpretByDefault.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: defaultProjectId,
      capability: "experiment_assist",
      master_disabled: false,
    });

    const interpretByCamelExp = await app.request("/ai/interpret", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        experimentId: defaultExperimentId,
        deterministic: { type: "rollout", variant_key: "treatment", reason: "显著提升" },
      }),
    });
    expect(interpretByCamelExp.status).toBe(403);
    expect(await interpretByCamelExp.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: defaultProjectId,
      capability: "experiment_assist",
      master_disabled: false,
    });

    expect(llmCalls).toHaveLength(0);
  });

  it("blocks /ai/plan and /ai/interpret with master_disabled: true when master switch is disabled", async () => {
    await setAiCapabilities(db, tenantId, defaultProjectId, {
      enabled: false,
      experiment_assist: true,
    });

    const planRes = await app.request("/ai/plan", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: defaultProjectId, goal: "提升转化率" }),
    });
    expect(planRes.status).toBe(403);
    expect(await planRes.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: defaultProjectId,
      capability: "experiment_assist",
      master_disabled: true,
    });

    const interpretRes = await app.request("/ai/interpret", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        experiment_id: defaultExperimentId,
        deterministic: { type: "extend", reason: "样本不足" },
      }),
    });
    expect(interpretRes.status).toBe(403);
    expect(await interpretRes.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: defaultProjectId,
      capability: "experiment_assist",
      master_disabled: true,
    });

    expect(llmCalls).toHaveLength(0);
  });

  it("returns 404 when explicit project_id is not found", async () => {
    const planRes = await app.request("/ai/plan", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: "missing-project", goal: "提升点击率" }),
    });
    expect(planRes.status).toBe(404);
    expect(await planRes.json()).toEqual({ error: "project_not_found" });

    const interpretRes = await app.request("/ai/interpret", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: "missing-project",
        deterministic: { type: "extend", reason: "样本不足" },
      }),
    });
    expect(interpretRes.status).toBe(404);
    expect(await interpretRes.json()).toEqual({ error: "project_not_found" });

    expect(llmCalls).toHaveLength(0);
  });

  it("isolates projects and keeps non-AI experiment endpoints working", async () => {
    await setAiCapabilities(db, tenantId, defaultProjectId, {
      enabled: false,
      experiment_assist: false,
    });

    const blockedPlan = await app.request("/ai/plan", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: defaultProjectId, goal: "提升点击率" }),
    });
    expect(blockedPlan.status).toBe(403);
    expect(llmCalls).toHaveLength(0);

    const allowedPlan = await app.request("/ai/plan", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: secondProjectId, goal: "提升点击率" }),
    });
    expect(allowedPlan.status).toBe(200);
    expect(llmCalls).toHaveLength(1);

    const allowedInterpret = await app.request("/ai/interpret", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        experiment_id: secondExperimentId,
        deterministic: { type: "rollout", variant_key: "treatment", reason: "显著提升" },
      }),
    });
    expect(allowedInterpret.status).toBe(200);
    expect(llmCalls).toHaveLength(2);

    const layerRes = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: defaultProjectId, name: "post-disable-layer" }),
    });
    expect(layerRes.status).toBe(201);
    const layer = (await layerRes.json()) as { id: string };

    const createExpRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: defaultProjectId,
        layer_id: layer.id,
        name: "Manual Experiment",
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50 },
        ],
      }),
    });
    expect(createExpRes.status).toBe(201);
    const createdExp = (await createExpRes.json()) as { id: string };

    const getExpRes = await app.request(`/experiments/${createdExp.id}`, {
      headers: auth(token),
    });
    expect(getExpRes.status).toBe(200);
    expect(((await getExpRes.json()) as { name: string }).name).toBe("Manual Experiment");
  });
});
