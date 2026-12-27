import { beforeEach, describe, expect, it } from "vitest";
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

function evidence(overrides: Partial<AutoDiagnosisEvidence> = {}): AutoDiagnosisEvidence {
  return {
    query: "降噪耳机",
    query_hash: "a".repeat(64),
    env: "primary",
    snapshot_items: [
      { rank: 1, item_id: "sku_1", title: "主动降噪蓝牙耳机", score: 0.9, category: "数码" },
      { rank: 2, item_id: "sku_2", title: "手机壳", score: 0.1, category: "配件" },
    ],
    result_count: 2,
    effective_query: "降噪耳机",
    expanded_queries: [],
    matched_rules: [{ id: "rule_1", type: "boost" }],
    connector: { name: "Demo", type: "demo" },
    ruleset_version: null,
    metrics: {
      known: true,
      pv: 1200,
      clicks: 12,
      conversions: 1,
      ctr: 0.01,
      cvr: 0.0008,
      zero_result_rate: 0.1,
      sources: ["embedded"],
      window: {
        from: "2026-12-17T00:00:00.000Z",
        to: "2026-12-24T00:00:00.000Z",
        granularity: "day",
      },
      updated_at: "2026-12-23T12:00:00.000Z",
    },
    ...overrides,
  };
}

function analysisLlm(answer: unknown): LlmClient {
  return {
    provider: "openai_compatible",
    model: "fake-diagnoser",
    async generateStructured<T>(request: { parse?: (value: unknown) => T }) {
      const raw = JSON.stringify(answer);
      const parsed = JSON.parse(raw) as unknown;
      return {
        data: request.parse ? request.parse(parsed) : (parsed as T),
        raw,
        provider: "openai_compatible",
        model: "fake-diagnoser",
        latencyMs: 1,
      };
    },
  };
}

describe("auto badcase diagnosis", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await setupCasesDb();
  });

  it("collects snapshot and telemetry metrics, runs LLM analysis and ingests the case", async () => {
    const diagnoser: CaseAutoDiagnoser = {
      diagnose: async () => evidence(),
    };
    const service = new CasesService({
      db,
      llmClient: analysisLlm({
        title: "降噪耳机 CTR 偏低",
        description: "实时结果首条相关但点击率仅 1%。",
        signal_type: "low_ctr",
        severity: "high",
        symptom_tags: ["low_ctr", "ranking_bias"],
        reasons: ["CTR 偏低", "低相关配件排在次位"],
      }),
    });
    const app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      autoDiagnosis: diagnoser,
    });
    const response = await app.request(
      "/auto-diagnose",
      postJson({ project_id: PROJECT_ID, query: "降噪耳机" }, ownerToken()),
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      case: {
        id: string;
        query: string;
        title: string;
        signal_type: string;
        severity: string;
        affected_pv: number;
        snapshot_items: unknown[];
        metadata: Record<string, unknown>;
      };
      analysis: { source: string; fallback: boolean };
      evidence: { metrics: { known: boolean; pv: number } };
    };
    expect(body.analysis).toMatchObject({ source: "llm", fallback: false });
    expect(body.evidence.metrics).toMatchObject({ known: true, pv: 1200 });
    expect(body.case).toMatchObject({
      query: "降噪耳机",
      title: "降噪耳机 CTR 偏低",
      signal_type: "low_ctr",
      severity: "high",
      affected_pv: 1200,
    });
    expect(body.case.snapshot_items).toHaveLength(2);
    expect(body.case.metadata).toMatchObject({
      auto_diagnosed: true,
      analysis_source: "llm",
      analysis_fallback: false,
      metrics: { known: true, pv: 1200, sources: ["embedded"] },
      diagnosis_context: {
        env: "primary",
        effective_query: "降噪耳机",
        connector: { name: "Demo", type: "demo" },
        result_count: 2,
      },
    });
  });

  it("resolves the diagnosis LLM lazily through llmClientResolver", async () => {
    let resolvedTenantId = "";
    const service = new CasesService({
      db,
      llmClientResolver: async (tenantId) => {
        resolvedTenantId = tenantId;
        return analysisLlm({
          title: "降噪耳机 CTR 偏低",
          description: "租户默认 LLM 生成诊断摘要。",
          signal_type: "low_ctr",
          severity: "high",
          symptom_tags: ["low_ctr"],
          reasons: ["CTR 偏低"],
        });
      },
    });
    const result = await service.autoDiagnoseBadcase(
      { diagnose: async () => evidence() },
      { tenantId: TENANT_ID, projectKey: PROJECT_ID, query: "降噪耳机" },
    );
    expect(resolvedTenantId).toBe(TENANT_ID);
    expect(result.analysis).toMatchObject({
      source: "llm",
      fallback: false,
      model: "fake-diagnoser",
    });
  });

  it("falls back to heuristic analysis and keeps unknown metrics explicit", async () => {
    const diagnoser: CaseAutoDiagnoser = {
      diagnose: async () =>
        evidence({
          snapshot_items: [],
          result_count: 0,
          metrics: {
            known: false,
            pv: null,
            clicks: null,
            conversions: null,
            ctr: null,
            cvr: null,
            zero_result_rate: null,
            sources: [],
            window: null,
            updated_at: null,
            reason: "no_data",
          },
        }),
    };
    const service = new CasesService({ db });
    const app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      autoDiagnosis: diagnoser,
    });
    const response = await app.request(
      "/auto-diagnose",
      postJson({ project_id: PROJECT_ID, query: "从未出现过的查询" }, ownerToken()),
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      case: {
        signal_type: string;
        severity: string;
        affected_pv: number;
        description: string;
        metadata: Record<string, unknown>;
      };
      analysis: { source: string; fallback: boolean; llm_error: string };
    };
    expect(body.analysis).toMatchObject({
      source: "heuristic",
      fallback: true,
      llm_error: "llm_not_configured",
    });
    expect(body.case).toMatchObject({
      signal_type: "zero_result",
      severity: "high",
      affected_pv: 0,
    });
    expect(body.case.description).toContain("暂无遥测指标数据");
    expect(body.case.metadata).toMatchObject({
      metrics: { known: false, reason: "no_data" },
    });
  });

  it("falls back when LLM output is invalid and validates request/provider errors", async () => {
    const service = new CasesService({
      db,
      llmClient: analysisLlm({ title: "", description: "", signal_type: "unknown" }),
    });
    let called = 0;
    const app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      autoDiagnosis: {
        diagnose: async () => {
          called += 1;
          return evidence();
        },
      },
    });
    const token = ownerToken();
    const badOutput = await app.request(
      "/auto-diagnose",
      postJson({ project_id: PROJECT_ID, query: "降噪耳机" }, token),
    );
    expect(badOutput.status).toBe(201);
    expect(((await badOutput.json()) as { analysis: { fallback: boolean } }).analysis.fallback).toBe(
      true,
    );

    const missingQuery = await app.request(
      "/auto-diagnose",
      postJson({ project_id: PROJECT_ID, query: "  " }, token),
    );
    expect(missingQuery.status).toBe(422);

    const noProvider = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
    });
    const unavailable = await noProvider.request(
      "/auto-diagnose",
      postJson({ project_id: PROJECT_ID, query: "x" }, token),
    );
    expect(unavailable.status).toBe(503);
    expect(called).toBe(1);
  });
});
