import { beforeEach, describe, expect, it } from "vitest";
import { CasesService, createCasesRoutes } from "../src/index.js";
import type { LlmClient, PlatformDatabase } from "@verqua/platform";
import {
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  ownerToken,
  postJson,
  setupCasesDb,
} from "./helpers.js";

function clusterLlm(groups: unknown[]): LlmClient {
  return {
    provider: "openai_compatible",
    model: "fake-clusterer",
    async generateStructured<T>(request: { parse?: (value: unknown) => T }) {
      const raw = JSON.stringify({ clusters: groups });
      const parsed = JSON.parse(raw) as unknown;
      return {
        data: request.parse ? request.parse(parsed) : (parsed as T),
        raw,
        provider: "openai_compatible",
        model: "fake-clusterer",
        latencyMs: 1,
      };
    },
  };
}

describe("eval import into cases with AI organization", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await setupCasesDb();
  });

  it("imports eval low-score candidates with snapshot and PV, then organizes clusters", async () => {
    // Seed a case first so an existing cluster can be reused.
    const seed = new CasesService({ db });
    await seed.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      batch_id: "seed",
      items: [{ query: "降噪耳机", affected_pv: 500 }],
    });
    const existingCluster = (await seed.listClusters(TENANT_ID))[0]!;
    const service = new CasesService({
      db,
      llmClient: clusterLlm([
        {
          title: "降噪耳机同义词问题",
          summary: "口语化降噪表达",
          existing_cluster_id: existingCluster.cluster_id,
          case_ids: ["__placeholder__"],
        },
      ]),
    });
    // The organizer resolves case ids from the imported batch; patch the LLM by
    // using a dynamic client that targets imported ids.
    let lastCases: Array<{ id: string; query: string }> = [];
    const dynamicLlm: LlmClient = {
      provider: "openai_compatible",
      model: "dynamic-clusterer",
      async generateStructured<T>(request: { user: string; parse?: (value: unknown) => T }) {
        lastCases = (
          JSON.parse(request.user) as { cases: Array<{ id: string; query: string }> }
        ).cases;
        const byQuery = new Map(lastCases.map((row) => [row.query, row.id]));
        const raw = JSON.stringify({
          clusters: [
            {
              title: "降噪耳机同义词问题",
              summary: "口语化降噪表达",
              existing_cluster_id: existingCluster.cluster_id,
              case_ids: [byQuery.get("主动降噪耳机")],
            },
            {
              title: "防晒衣排序问题",
              summary: "童装防晒衣相关性差",
              case_ids: [byQuery.get("儿童防晒衣")],
            },
          ],
        });
        const parsed = JSON.parse(raw) as unknown;
        return {
          data: request.parse ? request.parse(parsed) : (parsed as T),
          raw,
          provider: "openai_compatible",
          model: "dynamic-clusterer",
          latencyMs: 1,
        };
      },
    };
    service.runtime.llmClient = dynamicLlm;

    const app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
    });
    const token = ownerToken();
    const response = await app.request(
      "/import/eval",
      postJson(
        {
          project_id: PROJECT_ID,
          round_id: "evr_1",
          queries: [
            {
              query: "主动降噪耳机",
              avg_score: 0.4,
              zero_result: true,
              daily_pv: 1200,
              symptom_tags: ["zero_result", "synonym_missing"],
              reasons: ["零结果"],
              top_k_items: [
                { rank: 1, item_id: "sku_1", title: "主动降噪蓝牙耳机", grade: 3 },
              ],
            },
            {
              query: "儿童防晒衣",
              avg_score: 1.1,
              daily_pv: 300,
              top_k_items: [
                { rank: 1, item_id: "sku_2", title: "儿童防晒衣", grade: 2 },
              ],
            },
          ],
        },
        token,
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ingest: { ingested: number; deduplicated: number; batch_id: string };
      organization: {
        applied: boolean;
        source: string;
        clusters: Array<{ cluster_id: string; title: string; created: boolean }>;
      };
    };
    expect(body.ingest).toMatchObject({
      ingested: 2,
      deduplicated: 0,
      batch_id: "eval_round_evr_1",
    });
    expect(body.organization).toMatchObject({ applied: true, source: "ai" });
    expect(body.organization.clusters).toHaveLength(2);
    expect(body.organization.clusters[0]?.cluster_id).toBe(existingCluster.cluster_id);
    expect(body.organization.clusters[1]).toMatchObject({
      title: "防晒衣排序问题",
      created: true,
    });
    expect(lastCases).toHaveLength(2);

    const cases = await db.all<{
      query: string;
      source: string;
      signal_type: string;
      severity: string;
      affected_pv: number;
      source_round_id: string;
      snapshot_items_json: string;
      metadata_json: string;
    }>(
      "SELECT query, source, signal_type, severity, affected_pv, source_round_id, snapshot_items_json, metadata_json FROM case_items WHERE batch_id = ? ORDER BY query",
      ["eval_round_evr_1"],
    );
    const noisy = cases.find((row) => row.query === "主动降噪耳机")!;
    expect(noisy).toMatchObject({
      source: "queryjudge",
      signal_type: "zero_result",
      severity: "high",
      affected_pv: 1200,
      source_round_id: "evr_1",
    });
    expect(JSON.parse(noisy.snapshot_items_json)).toEqual([
      expect.objectContaining({ rank: 1, item_id: "sku_1", title: "主动降噪蓝牙耳机" }),
    ]);
    expect(JSON.parse(noisy.metadata_json)).toMatchObject({
      eval_import: true,
      round_id: "evr_1",
      avg_score: 0.4,
    });
  });

  it("falls back deterministically and supports manual organize endpoint", async () => {
    const service = new CasesService({ db });
    const app = createCasesRoutes({ db, sessionSecret: TEST_SESSION_SECRET, service });
    const token = ownerToken();
    const imported = await app.request(
      "/import/eval",
      postJson(
        {
          project_id: PROJECT_ID,
          round_id: "evr_fallback",
          gate_run_id: "gate_9",
          queries: [{ query: "蓝牙耳机", avg_score: 0.8, daily_pv: 80 }],
        },
        token,
      ),
    );
    expect(imported.status).toBe(200);
    const body = (await imported.json()) as {
      organization: { applied: boolean; source: string; fallback: boolean };
    };
    expect(body.organization).toMatchObject({
      applied: false,
      source: "deterministic",
      fallback: true,
    });
    const importedRow = await db.get<{ metadata_json: string }>(
      "SELECT metadata_json FROM case_items WHERE batch_id = ? AND query = ?",
      ["eval_round_evr_fallback", "蓝牙耳机"],
    );
    expect(JSON.parse(importedRow!.metadata_json)).toMatchObject({ gate_run_id: "gate_9" });

    const organize = await app.request(
      "/organize",
      postJson({ project_id: PROJECT_ID, batch_id: "eval_round_evr_fallback" }, token),
    );
    expect(organize.status).toBe(200);
    expect(await organize.json()).toMatchObject({
      applied: false,
      source: "deterministic",
      fallback: true,
    });
    expect(
      (await app.request("/organize", postJson({ project_id: PROJECT_ID }, "bad-token"))).status,
    ).toBe(401);
  });
});
