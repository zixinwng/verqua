import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import { CasesService } from "../src/index.js";
import { PROJECT_ID, TENANT_ID, setupCasesDb } from "./helpers.js";

describe("cases internal event bus integration", () => {
  let db: PlatformDatabase;
  let bus: DomainEventBus;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    bus = new DomainEventBus({ db });
    service = new CasesService({ db, eventBus: bus });
  });

  it("syncs low-score queries from eval.round.completed into the pool", async () => {
    await bus.publish({
      type: "eval.round.completed",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "eval",
      payload: {
        round_id: "rnd_001",
        low_score_max_score: 1.5,
        low_score_queries: [
          {
            query: "iphone16pro",
            avg_score: 0.5,
            daily_pv: 120,
            zero_result: true,
            symptom_tags: ["category_mismatch"],
            reasons: ["首位返回手机壳配件"],
            top_k_items: [{ rank: 1, item_id: "sku_991", title: "手机壳" }],
          },
          { query: "高分查询", avg_score: 3.0, daily_pv: 80 },
        ],
      },
    });
    const items = await service.listCases(TENANT_ID);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      query: "iphone16pro",
      source: "queryjudge",
      signal_type: "zero_result",
      severity: "high",
      affected_pv: 120,
      source_round_id: "rnd_001",
    });
    expect(items[0]!.symptom_tags).toEqual(["category_mismatch"]);
    expect(items[0]!.snapshot_items).toHaveLength(1);
  });

  it("updates linked_ruleset_version and advances to fixing on ruleset events", async () => {
    await service.ingestBadcases(TENANT_ID, {
      source: "manual",
      items: [{ query: "iphone16pro", affected_pv: 100 }],
    });
    const item = (await service.listCases(TENANT_ID))[0]!;
    const clusterId = item.cluster_id!;

    await bus.publish({
      type: "rules.ruleset.published",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "rules",
      payload: {
        ruleset_id: "rs_main",
        ruleset_version: "rp-main-v12",
        cluster_ids: [clusterId],
        case_ids: [item.id],
      },
    });
    let cluster = await service.getCluster(TENANT_ID, clusterId);
    let updatedCase = await service.getCase(TENANT_ID, item.id);
    expect(cluster.status).toBe("fixing");
    expect(cluster.linked_ruleset_version).toBe("rp-main-v12");
    expect(updatedCase.status).toBe("fixing");
    expect(updatedCase.linked_ruleset_version).toBe("rp-main-v12");

    await bus.publish({
      type: "experiments.concluded",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "experiments",
      payload: {
        experiment_id: "exp_101",
        decision: "rollout",
        ruleset_version: "rp-main-v12",
        human_confirmed: true,
      },
    });
    cluster = await service.getCluster(TENANT_ID, clusterId);
    updatedCase = await service.getCase(TENANT_ID, item.id);
    expect(cluster.status).toBe("verified");
    expect(updatedCase.status).toBe("verified");

    await bus.publish({
      type: "experiments.concluded",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "experiments",
      payload: {
        experiment_id: "exp_101",
        decision: "rollback",
        ruleset_version: "rp-main-v12",
      },
    });
    cluster = await service.getCluster(TENANT_ID, clusterId);
    updatedCase = await service.getCase(TENANT_ID, item.id);
    expect(cluster.status).toBe("attributed");
    expect(updatedCase.status).toBe("attributed");
  });

  it("does not regress attributed, verified or closed clusters on ruleset rollback", async () => {
    await service.ingestBadcases(TENANT_ID, {
      source: "manual",
      items: [{ query: "rollback-query", affected_pv: 50 }],
    });
    const item = (await service.listCases(TENANT_ID))[0]!;
    const clusterId = item.cluster_id!;

    await bus.publish({
      type: "rules.ruleset.published",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "rules",
      payload: {
        ruleset_id: "rs_main",
        ruleset_version: "rp-main-v1",
        cluster_ids: [clusterId],
        case_ids: [item.id],
      },
    });
    await bus.publish({
      type: "experiments.concluded",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "experiments",
      payload: { experiment_id: "exp_rb", decision: "rollout", ruleset_version: "rp-main-v1" },
    });
    expect((await service.getCluster(TENANT_ID, clusterId)).status).toBe("verified");

    await bus.publish({
      type: "rules.ruleset.rolled_back",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "rules",
      payload: {
        ruleset_id: "rs_main",
        ruleset_version: "rp-main-v1",
        cluster_ids: [clusterId],
        case_ids: [item.id],
      },
    });
    expect((await service.getCluster(TENANT_ID, clusterId)).status).toBe("verified");
    expect((await service.getCase(TENANT_ID, item.id)).status).toBe("verified");
  });

  it("links experiment ids from experiments.concluded and handles explicit cluster/case ids", async () => {
    await service.ingestBadcases(TENANT_ID, {
      source: "manual",
      items: [{ query: "linked-query", affected_pv: 90 }],
    });
    const item = (await service.listCases(TENANT_ID))[0]!;
    const clusterId = item.cluster_id!;

    await bus.publish({
      type: "experiments.concluded",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "experiments",
      payload: {
        experiment_id: "exp_explicit",
        decision: "rollout",
        cluster_ids: [clusterId],
        case_ids: [item.id],
      },
    });
    const cluster = await service.getCluster(TENANT_ID, clusterId);
    const updated = await service.getCase(TENANT_ID, item.id);
    expect(cluster.status).toBe("verified");
    expect(cluster.linked_experiment_id).toBe("exp_explicit");
    expect(updated.status).toBe("verified");
    expect(updated.linked_experiment_id).toBe("exp_explicit");

    await bus.publish({
      type: "experiments.concluded",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "experiments",
      payload: {
        experiment_id: "exp_explicit",
        decision: "rollback",
        cluster_ids: [clusterId],
        case_ids: [item.id],
      },
    });
    expect((await service.getCluster(TENANT_ID, clusterId)).status).toBe("attributed");
    expect((await service.getCase(TENANT_ID, item.id)).status).toBe("attributed");
  });

  it("publishes cases.cluster.handoff when pushing a cluster to RulePilot", async () => {
    await service.ingestBadcases(TENANT_ID, {
      source: "manual",
      items: [
        {
          query: "iphone16pro",
          affected_pv: 1820,
          signal_type: "low_relevance",
          symptom_tags: ["category_mismatch"],
        },
      ],
    });
    const cluster = (await service.listClusters(TENANT_ID))[0]!;
    await service.attributeCluster(TENANT_ID, cluster.cluster_id, { forceRule: true });

    const received: unknown[] = [];
    bus.on("cases.cluster.handoff", (event) => {
      received.push(event.payload);
    });
    const result = await service.handoffCluster(
      TENANT_ID,
      cluster.cluster_id,
      { type: "user", id: "usr_owner" },
    );
    expect(result.published).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      event: "cluster.handoff",
      cluster_id: cluster.cluster_id,
      affected_pv: 1820,
      case_count: 1,
      triggered_by: "usr_owner",
    });
    expect((received[0] as { representative_queries: unknown[] }).representative_queries).toHaveLength(1);
  });

  it("skips module events when enabledModules override disables cases", async () => {
    const disabledDb = await setupCasesDb({ enabledModules: ["eval", "rules", "experiments"] });
    const disabledBus = new DomainEventBus({ db: disabledDb });
    const disabledService = new CasesService({ db: disabledDb, eventBus: disabledBus });
    const result = await disabledBus.publish({
      type: "cases.cluster.handoff",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      enabledModules: ["eval", "rules", "experiments"],
      payload: {
        event: "cluster.handoff",
        cluster_id: "clu_x",
      },
    });
    expect(result.skipped).toBe(true);
    expect(result.skippedReason).toBe("module_disabled");
    expect(await disabledService.listCases(TENANT_ID)).toHaveLength(0);
  });
});
