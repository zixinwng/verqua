import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmClient, PlatformDatabase } from "@verqua/platform";
import {
  CasesService,
  createCasesRoutes,
  type AutoDiagnosisEvidence,
  type CaseAutoDiagnoser,
} from "../src/index.js";
import {
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  ownerToken,
  postJson,
  setupCasesDb,
} from "./helpers.js";

const PROJECT_B_ID = "proj_cases_b";

function sampleEvidence(query = "降噪耳机"): AutoDiagnosisEvidence {
  return {
    query,
    query_hash: "a".repeat(64),
    env: "primary",
    snapshot_items: [
      { rank: 1, item_id: "sku_1", title: "主动降噪蓝牙耳机", score: 0.9, category: "数码" },
    ],
    result_count: 1,
    effective_query: query,
    expanded_queries: [],
    matched_rules: [],
    connector: { name: "Demo", type: "demo" },
    ruleset_version: null,
    metrics: {
      known: true,
      pv: 500,
      clicks: 5,
      conversions: 0,
      ctr: 0.01,
      cvr: 0,
      zero_result_rate: 0,
      sources: ["embedded"],
      window: {
        from: "2026-12-17T00:00:00.000Z",
        to: "2026-12-24T00:00:00.000Z",
        granularity: "day",
      },
      updated_at: "2026-12-23T12:00:00.000Z",
    },
  };
}

function createSpyLlm() {
  const generateStructured = vi.fn(async <T>(request: { parse?: (value: unknown) => T }) => {
    const payload = {
      title: "LLM 诊断标题",
      description: "LLM 诊断描述",
      signal_type: "low_ctr",
      severity: "high",
      symptom_tags: ["low_ctr"],
      reasons: ["CTR 偏低"],
      category: "ranking",
      root_cause_category: "ranking",
      summary: "LLM 归因摘要",
      recommendation: "调整权重",
      confidence: 0.8,
      clusters: [],
      queries: [{ query: "主动降噪耳机", reasons: ["同义词"] }],
    };
    const raw = JSON.stringify(payload);
    return {
      data: request.parse ? request.parse(payload) : (payload as T),
      raw,
      provider: "openai_compatible" as const,
      model: "spy-model",
      latencyMs: 1,
    };
  });
  const llmClient: LlmClient = {
    provider: "openai_compatible",
    model: "spy-model",
    generateStructured,
  };
  return { llmClient, generateStructured };
}

async function setAiCapabilities(
  db: PlatformDatabase,
  projectId: string,
  capabilities: Record<string, unknown>,
) {
  await db.run(
    "UPDATE projects SET ai_capabilities_json = ? WHERE id = ? AND tenant_id = ?",
    [JSON.stringify(capabilities), projectId, TENANT_ID],
  );
}

describe("cases diagnosis AI capability guards", () => {
  let db: PlatformDatabase;
  let spyLlm: ReturnType<typeof createSpyLlm>;
  let service: CasesService;
  let diagnoser: CaseAutoDiagnoser;
  let app: ReturnType<typeof createCasesRoutes>;

  beforeEach(async () => {
    db = await setupCasesDb();
    const at = "2026-12-15T00:00:00.000Z";
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
      [PROJECT_B_ID, TENANT_ID, "merchant-search", "Merchant Search", false, at, at],
    );
    spyLlm = createSpyLlm();
    service = new CasesService({ db, llmClient: spyLlm.llmClient });
    diagnoser = {
      diagnose: vi.fn(async (input) => sampleEvidence(input.query)),
    };
    app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      autoDiagnosis: diagnoser,
    });
  });

  async function seedClusterAndCase(projectId: string, query = "降噪耳机") {
    await service.ingestBadcases(TENANT_ID, {
      project_id: projectId,
      items: [{ query, affected_pv: 300, severity: "high", signal_type: "zero_result" }],
    });
    const cases = await service.listCases(TENANT_ID, { project_id: projectId });
    const caseId = cases[0]!.id;
    const clusters = await service.listClusters(TENANT_ID, { project_id: projectId });
    const clusterId = clusters[0]!.cluster_id;
    return { caseId, clusterId };
  }

  it("blocks /auto-diagnose and /clusters/:id/attribute with 403 when diagnosis is disabled", async () => {
    const { clusterId } = await seedClusterAndCase(PROJECT_ID);
    await setAiCapabilities(db, PROJECT_ID, { enabled: true, diagnosis: false });

    const autoRes = await app.request(
      "/auto-diagnose",
      postJson({ project_id: PROJECT_ID, query: "蓝牙耳机" }, ownerToken()),
    );
    expect(autoRes.status).toBe(403);
    expect(await autoRes.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: PROJECT_ID,
      capability: "diagnosis",
      master_disabled: false,
    });

    const defaultAutoRes = await app.request(
      "/auto-diagnose",
      postJson({ query: "蓝牙耳机" }, ownerToken()),
    );
    expect(defaultAutoRes.status).toBe(403);
    expect(await defaultAutoRes.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: PROJECT_ID,
      capability: "diagnosis",
      master_disabled: false,
    });

    const attrRes = await app.request(
      `/clusters/${clusterId}/attribute`,
      postJson({}, ownerToken()),
    );
    expect(attrRes.status).toBe(403);
    expect(await attrRes.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: PROJECT_ID,
      capability: "diagnosis",
      master_disabled: false,
    });

    expect(spyLlm.generateStructured).toHaveBeenCalledTimes(0);
    expect(diagnoser.diagnose).toHaveBeenCalledTimes(0);
  });

  it("sets master_disabled: true when master enabled is false", async () => {
    const { clusterId } = await seedClusterAndCase(PROJECT_ID);
    await setAiCapabilities(db, PROJECT_ID, { enabled: false, diagnosis: true });

    const autoRes = await app.request(
      "/auto-diagnose",
      postJson({ project_id: PROJECT_ID, query: "蓝牙耳机" }, ownerToken()),
    );
    expect(autoRes.status).toBe(403);
    expect(await autoRes.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: PROJECT_ID,
      capability: "diagnosis",
      master_disabled: true,
    });

    const attrRes = await app.request(
      `/clusters/${clusterId}/attribute`,
      postJson({}, ownerToken()),
    );
    expect(attrRes.status).toBe(403);
    expect(await attrRes.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: PROJECT_ID,
      capability: "diagnosis",
      master_disabled: true,
    });

    expect(spyLlm.generateStructured).toHaveBeenCalledTimes(0);
  });

  it("forces deterministic clustering on /organize and skips LLM on discover-similar when diagnosis is disabled", async () => {
    const { caseId, clusterId } = await seedClusterAndCase(PROJECT_ID, "无线降噪耳机");
    await setAiCapabilities(db, PROJECT_ID, { enabled: true, diagnosis: false });

    const organizeRes = await app.request(
      "/organize",
      postJson({ project_id: PROJECT_ID, case_ids: [caseId] }, ownerToken()),
    );
    expect(organizeRes.status).toBe(200);
    const organizeBody = (await organizeRes.json()) as { source: string; fallback: boolean };
    expect(organizeBody.source).toBe("deterministic");

    const organizeDefaultRes = await app.request(
      "/organize",
      postJson({ case_ids: [caseId] }, ownerToken()),
    );
    expect(organizeDefaultRes.status).toBe(200);
    expect(((await organizeDefaultRes.json()) as { source: string }).source).toBe("deterministic");

    const caseDiscoverRes = await app.request(
      `/cases/${caseId}/discover-similar`,
      postJson({ limit: 3 }, ownerToken()),
    );
    expect(caseDiscoverRes.status).toBe(200);
    const caseDiscoverBody = (await caseDiscoverRes.json()) as {
      expansion_source: string;
      fallback: boolean;
      llm_error?: string;
    };
    expect(caseDiscoverBody.expansion_source).toBe("heuristic");
    expect(caseDiscoverBody.fallback).toBe(true);
    expect(caseDiscoverBody.llm_error).toBe("ai_capability_disabled");

    const clusterDiscoverRes = await app.request(
      `/clusters/${clusterId}/discover-similar`,
      postJson({ limit: 3 }, ownerToken()),
    );
    expect(clusterDiscoverRes.status).toBe(200);
    const clusterDiscoverBody = (await clusterDiscoverRes.json()) as {
      expansion_source: string;
      fallback: boolean;
      llm_error?: string;
    };
    expect(clusterDiscoverBody.expansion_source).toBe("heuristic");
    expect(clusterDiscoverBody.fallback).toBe(true);
    expect(clusterDiscoverBody.llm_error).toBe("ai_capability_disabled");

    expect(spyLlm.generateStructured).toHaveBeenCalledTimes(0);
  });

  it("still allows /clusters/:id/attribution/confirm when diagnosis is disabled", async () => {
    const { clusterId } = await seedClusterAndCase(PROJECT_ID);
    await service.attributeCluster(TENANT_ID, clusterId, { forceRule: true });
    await setAiCapabilities(db, PROJECT_ID, { enabled: true, diagnosis: false });

    const confirmRes = await app.request(
      `/clusters/${clusterId}/attribution/confirm`,
      postJson(
        {
          root_cause_category: "data",
          severity: "critical",
          note: "人工确认",
        },
        ownerToken(),
      ),
    );
    expect(confirmRes.status).toBe(200);
    const body = (await confirmRes.json()) as {
      status: string;
      root_cause_category: string;
      severity: string;
    };
    expect(body).toMatchObject({
      status: "attributed",
      root_cause_category: "data",
      severity: "critical",
    });
    expect(spyLlm.generateStructured).toHaveBeenCalledTimes(0);
  });

  it("isolates diagnosis capability per project", async () => {
    const a = await seedClusterAndCase(PROJECT_ID, "耳机A");
    const b = await seedClusterAndCase(PROJECT_B_ID, "耳机B");
    await setAiCapabilities(db, PROJECT_ID, { enabled: true, diagnosis: false });
    await setAiCapabilities(db, PROJECT_B_ID, { enabled: true, diagnosis: true });

    const blockedA = await app.request(
      "/auto-diagnose",
      postJson({ project_id: PROJECT_ID, query: "测试A" }, ownerToken()),
    );
    expect(blockedA.status).toBe(403);

    const blockedAttrA = await app.request(
      `/clusters/${a.clusterId}/attribute`,
      postJson({}, ownerToken()),
    );
    expect(blockedAttrA.status).toBe(403);

    const allowedB = await app.request(
      "/auto-diagnose",
      postJson({ project_id: PROJECT_B_ID, query: "测试B" }, ownerToken()),
    );
    expect(allowedB.status).toBe(201);

    const allowedDiscoverB = await app.request(
      `/cases/${b.caseId}/discover-similar`,
      postJson({ limit: 3 }, ownerToken()),
    );
    expect(allowedDiscoverB.status).toBe(200);
    expect(((await allowedDiscoverB.json()) as { expansion_source: string }).expansion_source).toBe(
      "llm",
    );

    expect(spyLlm.generateStructured.mock.calls.length).toBeGreaterThan(0);
  });
});
