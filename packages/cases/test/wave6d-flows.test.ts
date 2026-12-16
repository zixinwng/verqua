import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import { CasesService } from "../src/index.js";
import { PROJECT_ID, TENANT_ID, setupCasesDb } from "./helpers.js";

describe("wave 6d cases queues and ruleset linking", () => {
  let db: PlatformDatabase;
  let bus: DomainEventBus;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    bus = new DomainEventBus({ db });
    service = new CasesService({ db, eventBus: bus });
  });

  it("filters attention queues for attribution, merge suggestion, handoff and verification", async () => {
    await service.ingestBadcases(TENANT_ID, {
      source: "manual",
      items: [{ query: "降噪耳机", affected_pv: 3200 }],
    });
    const clusters = await service.listClusters(TENANT_ID);
    expect(clusters).toHaveLength(1);
    const clusterId = clusters[0]!.cluster_id;

    const pending = await service.listClusters(TENANT_ID, { queue: "pending_attribution" });
    expect(pending.map((cluster) => cluster.cluster_id)).toContain(clusterId);

    await service.handoffCluster(TENANT_ID, clusterId);
    const handoff = await service.listClusters(TENANT_ID, { queue: "handoff_sent" });
    expect(handoff.map((cluster) => cluster.cluster_id)).toContain(clusterId);

    await db.run(
      `INSERT INTO case_history_events
        (id, tenant_id, project_id, case_id, cluster_id, actor_type, actor_id, kind, from_status, to_status, payload_json, created_at)
       VALUES (?, ?, ?, NULL, ?, 'system', NULL, 'note', NULL, NULL, ?, ?)`,
      [
        "che_wave6d_merge",
        TENANT_ID,
        PROJECT_ID,
        clusterId,
        JSON.stringify({ type: "ai_merge_suggestion", status: "pending" }),
        "2026-12-15T08:00:00.000Z",
      ],
    );
    const merge = await service.listClusters(TENANT_ID, { queue: "merge_suggestion" });
    expect(merge.map((cluster) => cluster.cluster_id)).toContain(clusterId);

    await service.updateClusterStatus(TENANT_ID, clusterId, "fixing");
    const verify = await service.listClusters(TENANT_ID, { queue: "to_verify" });
    expect(verify.map((cluster) => cluster.cluster_id)).toContain(clusterId);
  });

  it("links clusters on rules.ruleset.published when only source_cluster_id is present", async () => {
    await service.ingestBadcases(TENANT_ID, {
      source: "manual",
      items: [{ query: "降噪耳机", affected_pv: 3200 }],
    });
    const cluster = (await service.listClusters(TENANT_ID))[0]!;
    await bus.publish({
      type: "rules.ruleset.published",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "rules",
      payload: {
        ruleset_version: "rp-main-v1",
        source_cluster_id: cluster.cluster_id,
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const updated = await service.getCluster(TENANT_ID, cluster.cluster_id);
    expect(updated.status).toBe("fixing");
    expect(updated.linked_ruleset_version).toBe("rp-main-v1");
  });

  it("isolates cases and clusters by project_id and forbids cross-project cluster merges", async () => {
    const at = "2026-12-15T00:00:00.000Z";
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
      ["proj_shop", TENANT_ID, "shop-search", "Shop Search", false, at, at],
    );

    const resMain = await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      source: "manual",
      items: [{ query: "降噪耳机", affected_pv: 100 }],
    });
    const resShop = await service.ingestBadcases(TENANT_ID, {
      project_id: "proj_shop",
      source: "manual",
      items: [{ query: "降噪耳机", affected_pv: 200 }],
    });
    expect(resMain.cluster_ids[0]).not.toBe(resShop.cluster_ids[0]);

    const mainClusters = await service.listClusters(TENANT_ID, { project_id: PROJECT_ID });
    const shopClusters = await service.listClusters(TENANT_ID, { project_id: "proj_shop" });
    expect(mainClusters).toHaveLength(1);
    expect(shopClusters).toHaveLength(1);
    expect(mainClusters[0]!.project_id).toBe(PROJECT_ID);
    expect(shopClusters[0]!.project_id).toBe("proj_shop");

    await expect(
      service.mergeClusters(TENANT_ID, {
        cluster_ids: [resMain.cluster_ids[0]!, resShop.cluster_ids[0]!],
      }),
    ).rejects.toMatchObject({ code: "cross_project_operation_forbidden", status: 400 });
  });
});
