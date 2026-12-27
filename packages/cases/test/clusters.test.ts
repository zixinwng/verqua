import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import type { LlmClient } from "@verqua/platform";
import { CasesService } from "../src/index.js";
import { TENANT_ID, setupCasesDb } from "./helpers.js";

describe("cases L2 clustering and L3 attribution", () => {
  let db: PlatformDatabase;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    service = new CasesService({ db });
  });

  async function seedClusters() {
    await service.ingestBadcases(TENANT_ID, {
      source: "manual",
      items: [
        { query: "iphone16pro", affected_pv: 100 },
        { query: "iPhone 16 Pro", affected_pv: 50 },
        { query: "洗衣机 滚筒", affected_pv: 40 },
      ],
    });
    return service.listClusters(TENANT_ID);
  }

  it("assigns similar queries to the same cluster and lists by affected_pv desc", async () => {
    const clusters = await seedClusters();
    expect(clusters).toHaveLength(2);
    expect(clusters[0]!.affected_pv).toBeGreaterThanOrEqual(clusters[1]!.affected_pv);
    const iphoneCluster = clusters.find((cluster) => cluster.title.includes("iphone"));
    expect(iphoneCluster).toBeDefined();
    expect(iphoneCluster!.case_count).toBe(2);
    expect(iphoneCluster!.representative_queries).toHaveLength(2);
    expect(iphoneCluster!.representative_queries[0]!.affected_pv).toBe(100);
    expect(iphoneCluster!.linked_ruleset_version).toBeNull();
    expect(iphoneCluster!.linked_experiment_id).toBeNull();

    const detail = await service.getCluster(TENANT_ID, iphoneCluster!.cluster_id);
    expect(detail.case_count).toBe(2);
  });

  it("supports split, merge and recluster transactions plus attention filtering", async () => {
    const clusters = await seedClusters();
    const source = clusters.find((cluster) => cluster.case_count === 2)!;
    const cases = await service.listCases(TENANT_ID, { cluster_id: source.cluster_id });
    expect(cases).toHaveLength(2);

    const split = await service.splitCluster(TENANT_ID, {
      cluster_id: source.cluster_id,
      case_ids: [cases[0]!.id],
      title: "split cluster",
    });
    expect(split.moved_cases).toBe(1);
    expect(split.created_cluster_id).toBeTruthy();
    const afterSplit = await service.getCluster(TENANT_ID, source.cluster_id);
    expect(afterSplit.case_count).toBe(1);
    const newCluster = await service.getCluster(TENANT_ID, split.created_cluster_id!);
    expect(newCluster.case_count).toBe(1);

    const merge = await service.mergeClusters(TENANT_ID, {
      cluster_ids: [source.cluster_id, split.created_cluster_id!],
      target_cluster_id: source.cluster_id,
    });
    expect(merge.moved_cases).toBe(1);
    expect(merge.source_cluster_ids).toEqual([split.created_cluster_id]);
    expect(merge.target.case_count).toBe(2);
    const closedSource = await service.getCluster(TENANT_ID, split.created_cluster_id!);
    expect(closedSource.status).toBe("closed");

    const recluster = await service.reclusterCluster(TENANT_ID, source.cluster_id);
    expect(recluster.processed).toBe(2);
    expect(recluster.cluster_id).toBe(source.cluster_id);

    const other = clusters.find((cluster) => cluster.cluster_id !== source.cluster_id)!;
    await service.updateClusterStatus(TENANT_ID, other.cluster_id, "closed");
    const attention = await service.listClusters(TENANT_ID, { attention: true });
    expect(attention.map((cluster) => cluster.cluster_id)).toContain(source.cluster_id);
    expect(attention.map((cluster) => cluster.cluster_id)).not.toContain(other.cluster_id);
  });

  it("falls back to deterministic rule attribution when no LLM is configured", async () => {
    const clusters = await seedClusters();
    const cluster = clusters.find((entry) => entry.title.includes("iphone"))!;
    await service.ingestBadcases(TENANT_ID, {
      source: "online_signal",
      items: [
        {
          query: "iphone16pro",
          signal_type: "zero_result",
          reasons: ["未召回任何商品"],
          symptom_tags: ["zero_result"],
        },
      ],
    });
    const result = await service.attributeCluster(TENANT_ID, cluster.cluster_id);
    expect(result.fallback).toBe(true);
    expect(result.root_cause_category).toBe("recall");
    expect(result.status).toBe("attributed");
    expect(result.attribution.proposed_by).toBe("rule");
    expect(result.attribution.category).toBe("recall");
    const row = await db.get<{ category: string }>(
      "SELECT category FROM case_attributions WHERE cluster_id = ?",
      [cluster.cluster_id],
    );
    expect(row?.category).toBe("recall");
  });

  it("uses the platform LlmClient for cluster attribution when configured", async () => {
    const llm: LlmClient = {
      provider: "openai_compatible",
      model: "fake-model",
      async generateStructured<T>(request: {
        parse?: (value: unknown) => T;
      }) {
        const raw = {
          title: "品牌缩写同义词缺失",
          root_cause_category: "synonym",
          root_cause_summary: "iphone16pro 未扩展到苹果16 Pro",
          confidence: 88,
          evidence_refs: [],
          recommendation: "建立双向同义词扩展",
        };
        return {
          data: request.parse ? request.parse(raw) : (raw as T),
          raw: JSON.stringify(raw),
          provider: "openai_compatible",
          model: "fake-model",
          latencyMs: 5,
        };
      },
    };
    await seedClusters();
    const llmService = new CasesService({ db, llmClient: llm });
    const clusters = await llmService.listClusters(TENANT_ID);
    const result = await llmService.attributeCluster(TENANT_ID, clusters[0]!.cluster_id);
    expect(result.fallback).toBe(false);
    expect(result.root_cause_category).toBe("synonym");
    expect(result.confidence).toBe(88);
    expect(result.attribution.proposed_by).toBe("agent");
  });

  it("resolves attribution LLM lazily through llmClientResolver", async () => {
    const llm: LlmClient = {
      provider: "openai_compatible",
      model: "lazy-model",
      async generateStructured<T>(request: { parse?: (value: unknown) => T }) {
        const raw = {
          title: "品牌缩写同义词缺失",
          root_cause_category: "synonym",
          root_cause_summary: "iphone16pro 未扩展到苹果16 Pro",
          confidence: 88,
          evidence_refs: [],
          recommendation: "建立双向同义词扩展",
        };
        return {
          data: request.parse ? request.parse(raw) : (raw as T),
          raw: JSON.stringify(raw),
          provider: "openai_compatible",
          model: "lazy-model",
          latencyMs: 5,
        };
      },
    };
    await seedClusters();
    let resolvedTenantId = "";
    const llmService = new CasesService({
      db,
      llmClientResolver: async (tenantId) => {
        resolvedTenantId = tenantId;
        return llm;
      },
    });
    const clusters = await llmService.listClusters(TENANT_ID);
    const result = await llmService.attributeCluster(TENANT_ID, clusters[0]!.cluster_id);
    expect(resolvedTenantId).toBe(TENANT_ID);
    expect(result.fallback).toBe(false);
    expect(result.attribution.evidence).toMatchObject({
      attribution_model: "lazy-model",
      attribution_provider: "openai_compatible",
    });
  });
});
