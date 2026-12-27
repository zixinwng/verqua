import { beforeEach, describe, expect, it } from "vitest";
import type { LlmClient, PlatformDatabase } from "@verqua/platform";
import { CasesService, organizeCases } from "../src/index.js";
import { PROJECT_ID, TENANT_ID, setupCasesDb } from "./helpers.js";

function fakeLlm(answer: unknown, raw?: string): LlmClient {
  return {
    provider: "openai_compatible",
    model: "fake-clusterer",
    async generateStructured<T>(request: { parse?: (value: unknown) => T }) {
      const rawText = raw ?? JSON.stringify(answer);
      const parsed = JSON.parse(rawText) as unknown;
      const data = request.parse ? request.parse(parsed) : (parsed as T);
      return { data, raw: rawText, provider: "openai_compatible", model: "fake-clusterer", latencyMs: 1 };
    },
  };
}

describe("cases AI cluster organization", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await setupCasesDb();
  });

  it("organizes imported cases into new and existing semantic clusters", async () => {
    const seedService = new CasesService({ db });
    // Create an existing cluster from a pre-existing case.
    await seedService.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      batch_id: "seed_batch",
      items: [{ query: "降噪耳机", affected_pv: 100 }],
    });
    const existingCluster = (await seedService.listClusters(TENANT_ID))[0]!;

    await seedService.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      batch_id: "batch_eval",
      items: [
        { query: "主动降噪耳机", affected_pv: 50, signal_type: "zero_result" },
        { query: "头戴式降噪耳机", affected_pv: 40, signal_type: "zero_result" },
        { query: "儿童防晒衣", affected_pv: 30, signal_type: "low_relevance" },
      ],
    });
    const cases = await db.all<{ id: string; query: string }>(
      "SELECT id, query FROM case_items WHERE tenant_id = ? AND batch_id = 'batch_eval'",
      [TENANT_ID],
    );
    const byQuery = new Map(cases.map((row) => [row.query, row.id]));
    const runtime = {
      db,
      llmClient: fakeLlm({
        clusters: [
          {
            title: "降噪耳机同义表达未召回",
            summary: "主动降噪/头戴式降噪属于同一语义问题",
            existing_cluster_id: existingCluster.cluster_id,
            case_ids: [byQuery.get("主动降噪耳机"), byQuery.get("头戴式降噪耳机")],
          },
          {
            title: "童装防晒衣排序靠后",
            summary: "防晒衣类目排序问题",
            case_ids: [byQuery.get("儿童防晒衣")],
          },
        ],
      }),
    };
    const result = await organizeCases(runtime, TENANT_ID, {
      projectId: PROJECT_ID,
      batchId: "batch_eval",
    });
    expect(result).toMatchObject({ applied: true, source: "ai", fallback: false });
    expect(result.clusters).toHaveLength(2);
    expect(result.clusters[0]).toMatchObject({
      cluster_id: existingCluster.cluster_id,
      created: false,
    });
    expect(result.clusters[1]?.created).toBe(true);
    expect(result.clusters[1]?.title).toBe("童装防晒衣排序靠后");
    const updated = await db.all<{ query: string; cluster_id: string }>(
      "SELECT query, cluster_id FROM case_items WHERE tenant_id = ? AND batch_id = 'batch_eval'",
      [TENANT_ID],
    );
    const clusterByQuery = new Map(updated.map((row) => [row.query, row.cluster_id]));
    expect(clusterByQuery.get("主动降噪耳机")).toBe(existingCluster.cluster_id);
    expect(clusterByQuery.get("头戴式降噪耳机")).toBe(existingCluster.cluster_id);
    expect(clusterByQuery.get("儿童防晒衣")).toBe(result.clusters[1]?.cluster_id);
    const newCluster = await db.get<{ title: string; case_count: number; affected_pv: number }>(
      "SELECT title, case_count, affected_pv FROM case_clusters WHERE id = ?",
      [result.clusters[1]!.cluster_id],
    );
    expect(newCluster).toMatchObject({ title: "童装防晒衣排序靠后", case_count: 1, affected_pv: 30 });
  });

  it("falls back deterministically when the LLM is unavailable or returns invalid output", async () => {
    const service = new CasesService({ db });
    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      batch_id: "batch_fallback",
      items: [{ query: "降噪耳机" }, { query: "蓝牙耳机" }],
    });
    const noLlm = await organizeCases({ db }, TENANT_ID, {
      projectId: PROJECT_ID,
      batchId: "batch_fallback",
    });
    expect(noLlm).toMatchObject({
      applied: false,
      source: "deterministic",
      fallback: true,
      llm_error: "llm_not_configured",
    });
    expect(noLlm.clusters.length).toBeGreaterThan(0);

    const badLlm = await organizeCases(
      { db, llmClient: fakeLlm(null, '{"clusters":[{"title":"x","case_ids":["missing"]}]}') },
      TENANT_ID,
      { projectId: PROJECT_ID, batchId: "batch_fallback" },
    );
    expect(badLlm).toMatchObject({ applied: false, fallback: true, source: "deterministic" });
    expect(badLlm.llm_error).toBeTruthy();
  });

  it("resolves a tenant LLM client lazily through llmClientResolver", async () => {
    const service = new CasesService({ db });
    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      batch_id: "batch_resolver",
      items: [{ query: "降噪耳机" }, { query: "蓝牙耳机" }],
    });
    const rows = await db.all<{ id: string }>(
      "SELECT id FROM case_items WHERE tenant_id = ? AND batch_id = 'batch_resolver'",
      [TENANT_ID],
    );
    let resolvedTenantId = "";
    const result = await organizeCases(
      {
        db,
        llmClientResolver: async (tenantId) => {
          resolvedTenantId = tenantId;
          return fakeLlm({
            clusters: [
              {
                title: "耳机类目语义归簇",
                summary: "由租户默认 LLM 归并",
                case_ids: rows.map((row) => row.id),
              },
            ],
          });
        },
      },
      TENANT_ID,
      { projectId: PROJECT_ID, batchId: "batch_resolver" },
    );
    expect(resolvedTenantId).toBe(TENANT_ID);
    expect(result).toMatchObject({ applied: true, source: "ai", fallback: false });
    expect(result.clusters[0]?.title).toBe("耳机类目语义归簇");
  });
});
