import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import {
  CasesError,
  CasesService,
  createCasesRoutes,
  type CaseEvalRoundCreator,
} from "../src/index.js";
import {
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  ownerToken,
  postJson,
  setupCasesDb,
} from "./helpers.js";

const owner = { type: "user" as const, id: "u1", userId: "u1" };

describe("cases batch operations", () => {
  let db: PlatformDatabase;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    service = new CasesService({ db, eventBus: new DomainEventBus({ db }) });
  });

  async function seedTwoClusters() {
    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [
        {
          query: "蓝牙耳机",
          affected_pv: 100,
          snapshot_items: [
            { item_id: "sku_1", title: "蓝牙耳机 Pro", rank: 1, category: "数码" },
            { item_id: "sku_2", title: "耳机盒", rank: 2 },
          ],
        },
        { query: "机械键盘", affected_pv: 50 },
        { query: "防晒衣", affected_pv: 30 },
      ],
    });
    const cases = (await service.listCasesPage(TENANT_ID, { project_id: PROJECT_ID })).items;
    const clusters = await service.listClusters(TENANT_ID, { project_id: PROJECT_ID });
    return { cases, clusters };
  }

  it("batch assigns cases to a cluster, recomputes aggregates and records history", async () => {
    const { cases, clusters } = await seedTwoClusters();
    const target = clusters.find((cluster) =>
      cluster.representative_queries.some((query) => query.query === "蓝牙耳机"),
    )!;
    const moving = cases.filter((item) => item.cluster_id !== target.cluster_id);
    expect(moving.length).toBeGreaterThan(0);
    const result = await service.batchAssignCluster(
      TENANT_ID,
      { project_id: PROJECT_ID, case_ids: moving.map((item) => item.id), cluster_id: target.cluster_id },
      owner,
    );
    expect(result.updated).toBe(moving.length);
    expect(result.target_cluster_id).toBe(target.cluster_id);
    expect(result.affected_cluster_ids).toContain(target.cluster_id);

    const updated = await service.getCluster(TENANT_ID, target.cluster_id);
    expect(updated.case_count).toBe(3);
    const histories = await db.all<{ payload_json: string; actor_id: string | null; kind: string }>(
      "SELECT payload_json, actor_id, kind FROM case_history_events WHERE payload_json LIKE '%batch_assign_cluster%'",
    );
    expect(histories.length).toBe(moving.length);
    expect(histories[0]?.actor_id).toBe("u1");
    expect(JSON.parse(histories[0]!.payload_json)).toMatchObject({
      type: "batch_assign_cluster",
      to_cluster_id: target.cluster_id,
    });

    const repeat = await service.batchAssignCluster(
      TENANT_ID,
      { project_id: PROJECT_ID, case_ids: moving.map((item) => item.id), cluster_id: target.cluster_id },
      owner,
    );
    expect(repeat.updated).toBe(0);
    expect(repeat.skipped).toBe(moving.length);
  });

  it("batch closes or ignores cases with metadata marker and history", async () => {
    const { cases } = await seedTwoClusters();
    const targetIds = cases.slice(0, 2).map((item) => item.id);
    const result = await service.batchCloseCases(
      TENANT_ID,
      { project_id: PROJECT_ID, case_ids: targetIds, mode: "ignore", reason: "duplicate complaint" },
      owner,
    );
    expect(result).toMatchObject({ mode: "ignore", updated: 2, skipped: 0 });
    const rows = await db.all<{ id: string; status: string; metadata_json: string }>(
      "SELECT id, status, metadata_json FROM case_items WHERE id IN (?, ?)",
      targetIds,
    );
    for (const row of rows) {
      expect(row.status).toBe("closed");
      expect(JSON.parse(row.metadata_json)).toMatchObject({
        ignored: true,
        ignored_reason: "duplicate complaint",
      });
    }
    const events = await db.all<{ from_status: string; to_status: string; payload_json: string }>(
      "SELECT from_status, to_status, payload_json FROM case_history_events WHERE to_status = 'closed' AND payload_json LIKE '%batch_case_ignored%'",
    );
    expect(events.length).toBe(2);
    expect(JSON.parse(events[0]!.payload_json)).toMatchObject({
      mode: "ignore",
      reason: "duplicate complaint",
    });

    const again = await service.batchCloseCases(
      TENANT_ID,
      { project_id: PROJECT_ID, case_ids: targetIds },
      owner,
    );
    expect(again.updated).toBe(0);
    expect(again.skipped).toBe(2);
  });

  it("validates batch inputs and rejects cross-project operations atomically", async () => {
    const { cases, clusters } = await seedTwoClusters();
    await expect(
      service.batchCloseCases(TENANT_ID, { case_ids: [] }, owner),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service.batchCloseCases(
        TENANT_ID,
        { case_ids: Array.from({ length: 501 }, (_, index) => `cas_${index}`) },
        owner,
      ),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service.batchCloseCases(TENANT_ID, { case_ids: ["cas_missing"] }, owner),
    ).rejects.toMatchObject({ status: 404 });

    const at = "2026-12-15T00:00:00.000Z";
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
      ["proj_other", TENANT_ID, "other", "Other", false, at, at],
    );
    await service.ingestBadcases(TENANT_ID, {
      project_id: "proj_other",
      items: [{ query: "其他项目查询", affected_pv: 10 }],
    });
    const otherCase = (await service.listCasesPage(TENANT_ID, { project_id: "proj_other" })).items[0]!;
    const otherCluster = (await service.listClusters(TENANT_ID, { project_id: "proj_other" }))[0]!;

    await expect(
      service.batchCloseCases(
        TENANT_ID,
        { case_ids: [cases[0]!.id, otherCase.id] },
        owner,
      ),
    ).rejects.toMatchObject({ code: "cross_project_operation_forbidden", status: 400 });
    const stillOpen = await service.getCase(TENANT_ID, cases[0]!.id);
    expect(stillOpen.status).not.toBe("closed");

    await expect(
      service.batchAssignCluster(
        TENANT_ID,
        { case_ids: [cases[0]!.id], cluster_id: otherCluster.cluster_id },
        owner,
      ),
    ).rejects.toMatchObject({ code: "cross_project_operation_forbidden", status: 400 });

    const closedCluster = clusters[0]!;
    await db.run("UPDATE case_clusters SET status = 'closed' WHERE id = ?", [closedCluster.cluster_id]);
    await expect(
      service.batchAssignCluster(
        TENANT_ID,
        { case_ids: [cases[0]!.id], cluster_id: closedCluster.cluster_id },
        owner,
      ),
    ).rejects.toMatchObject({ status: 409, code: "cluster_closed" });
  });

  it("batch creates an eval round through the bridge and exposes the route", async () => {
    const { cases } = await seedTwoClusters();
    const calls: Array<Record<string, unknown>> = [];
    const bridge: CaseEvalRoundCreator = {
      async createRound(input) {
        calls.push(input as unknown as Record<string, unknown>);
        return { round_id: "evr_batch", query_count: input.queries.length };
      },
    };
    const result = await service.batchCreateEval(
      TENANT_ID,
      {
        project_id: PROJECT_ID,
        case_ids: cases.slice(0, 2).map((item) => item.id),
        name: "批量回归评测",
      },
      owner,
      bridge,
    );
    expect(result).toMatchObject({ round_id: "evr_batch", query_count: 2, updated: 2 });
    expect(calls[0]).toMatchObject({
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      name: "批量回归评测",
    });
    const queries = calls[0]!.queries as Array<{ query: string; items?: unknown[]; daily_pv?: number }>;
    expect(queries).toHaveLength(2);
    const withSnapshot = queries.find((entry) => entry.query === "蓝牙耳机");
    expect(withSnapshot?.items?.[0]).toMatchObject({
      item_id: "sku_1",
      title: "蓝牙耳机 Pro",
      rank: 1,
    });
    expect(withSnapshot?.daily_pv).toBe(100);
    const history = await db.all<{ payload_json: string }>(
      "SELECT payload_json FROM case_history_events WHERE payload_json LIKE '%batch_created_eval%'",
    );
    expect(history.length).toBe(2);
    expect(JSON.parse(history[0]!.payload_json)).toMatchObject({
      type: "batch_created_eval",
      round_id: "evr_batch",
    });

    await expect(
      service.batchCreateEval(TENANT_ID, { case_ids: [cases[0]!.id] }, owner),
    ).rejects.toMatchObject({ status: 503, code: "eval_bridge_unavailable" });

    const disabledBridge: CaseEvalRoundCreator = {
      async createRound() {
        throw new CasesError(403, "module_disabled", "Eval module is disabled");
      },
    };
    await expect(
      service.batchCreateEval(
        TENANT_ID,
        { case_ids: [cases[0]!.id] },
        owner,
        disabledBridge,
      ),
    ).rejects.toMatchObject({ status: 403, code: "module_disabled" });

    const app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      evalRounds: bridge,
    });
    const response = await app.request(
      "/cases/batch/eval",
      postJson(
        { project_id: PROJECT_ID, case_ids: cases.slice(0, 2).map((item) => item.id), name: "Route eval" },
        ownerToken(),
      ),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ round_id: "evr_batch", query_count: 2 });

    const assign = await app.request(
      "/cases/batch/assign-cluster",
      postJson(
        {
          project_id: PROJECT_ID,
          case_ids: [cases[0]!.id],
          cluster_id: cases[0]!.cluster_id,
        },
        ownerToken(),
      ),
    );
    expect(assign.status).toBe(200);
  });
});
