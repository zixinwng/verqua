import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import { CasesService, createCasesRoutes } from "../src/index.js";
import {
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  ownerToken,
  postJson,
  setupCasesDb,
} from "./helpers.js";

const owner = { type: "user" as const, id: "u1", userId: "u1" };

describe("AI merge suggestions", () => {
  let db: PlatformDatabase;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    service = new CasesService({ db, eventBus: new DomainEventBus({ db }) });
  });

  async function seedSimilarClusters() {
    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [
        { query: "降噪耳机", affected_pv: 500, severity: "high" },
        { query: "主动降噪耳机", affected_pv: 300, severity: "medium" },
      ],
    });
    const initial = await service.listClusters(TENANT_ID, { project_id: PROJECT_ID });
    const source = initial[0]!;
    const members = await service.listCases(TENANT_ID, { project_id: PROJECT_ID });
    const splitCase = members.find((item) => item.query === "主动降噪耳机") ?? members[0]!;
    await service.splitCluster(TENANT_ID, {
      cluster_id: source.cluster_id,
      case_ids: [splitCase.id],
      title: "主动降噪耳机",
    });
    const clusters = await service.listClusters(TENANT_ID, { project_id: PROJECT_ID });
    return clusters;
  }

  it("generates paired cards, excludes decided suggestions and updates queue counts", async () => {
    const clusters = await seedSimilarClusters();
    expect(clusters).toHaveLength(2);
    const refreshed = await service.refreshMergeSuggestions(TENANT_ID, {
      project_id: PROJECT_ID,
    });
    expect(refreshed.generated).toBe(1);
    expect(refreshed.items).toHaveLength(1);
    const card = refreshed.items[0]!;
    expect(card.status).toBe("pending");
    expect(card.similarity).toBeGreaterThanOrEqual(0.82);
    expect(card.reason_code).toBe("high_centroid_similarity");
    expect([card.a.cluster_id, card.b.cluster_id].sort()).toEqual(
      clusters.map((cluster) => cluster.cluster_id).sort(),
    );
    expect(card.a.representative_queries.length + card.b.representative_queries.length).toBeGreaterThan(0);
    expect(card.target_cluster_id).toBe(
      card.a.affected_pv >= card.b.affected_pv ? card.a.cluster_id : card.b.cluster_id,
    );

    const secondRefresh = await service.refreshMergeSuggestions(TENANT_ID, {
      project_id: PROJECT_ID,
    });
    expect(secondRefresh.generated).toBe(0);

    const page = await service.listClustersPage(TENANT_ID, {
      project_id: PROJECT_ID,
      queue: "merge_suggestion",
    });
    expect(page.items.map((cluster) => cluster.cluster_id).sort()).toEqual(
      clusters.map((cluster) => cluster.cluster_id).sort(),
    );
    expect(page.queue_counts.merge_suggestion).toBe(2);

    const ignored = await service.ignoreMergeSuggestion(TENANT_ID, card.suggestion_id, {
      projectKey: PROJECT_ID,
      actor: owner,
    });
    expect(ignored).toMatchObject({ suggestion_id: card.suggestion_id, status: "ignored" });
    const afterIgnore = await service.listMergeSuggestions(TENANT_ID, {
      project_id: PROJECT_ID,
    });
    expect(afterIgnore.items).toHaveLength(0);
    expect(afterIgnore.total).toBe(0);
    const countsAfterIgnore = await service.listClustersPage(TENANT_ID, {
      project_id: PROJECT_ID,
    });
    expect(countsAfterIgnore.queue_counts.merge_suggestion).toBe(0);
    expect(await service.listClusters(TENANT_ID, { project_id: PROJECT_ID })).toHaveLength(2);
    await expect(
      service.ignoreMergeSuggestion(TENANT_ID, card.suggestion_id),
    ).rejects.toMatchObject({ status: 409, code: "suggestion_already_decided" });
  });

  it("confirms a suggestion by merging clusters and recording the decision", async () => {
    const clusters = await seedSimilarClusters();
    const refreshed = await service.refreshMergeSuggestions(TENANT_ID, {
      project_id: PROJECT_ID,
    });
    const card = refreshed.items[0]!;
    const response = await service.confirmMergeSuggestion(TENANT_ID, card.suggestion_id, {
      projectKey: PROJECT_ID,
      actor: owner,
    });
    expect(response.status).toBe("accepted");
    expect(response.merge.moved_cases).toBe(1);
    const target = await service.getCluster(TENANT_ID, response.merge.target.cluster_id);
    expect(target.case_count).toBe(2);
    expect(target.affected_pv).toBe(800);
    const remaining = clusters.filter((cluster) => cluster.cluster_id !== target.cluster_id);
    for (const cluster of remaining) {
      const closed = await service.getCluster(TENANT_ID, cluster.cluster_id);
      expect(closed.status).toBe("closed");
    }
    expect(
      (await service.listMergeSuggestions(TENANT_ID, { project_id: PROJECT_ID })).items,
    ).toHaveLength(0);
    const counts = await service.listClustersPage(TENANT_ID, { project_id: PROJECT_ID });
    expect(counts.queue_counts.merge_suggestion).toBe(0);
    const decisions = await db.all<{ payload_json: string; actor_id: string | null }>(
      "SELECT payload_json, actor_id FROM case_history_events WHERE payload_json LIKE '%ai_merge_suggestion_decision%'",
    );
    expect(decisions).toHaveLength(1);
    expect(JSON.parse(decisions[0]!.payload_json)).toMatchObject({
      type: "ai_merge_suggestion_decision",
      suggestion_id: card.suggestion_id,
      status: "accepted",
    });
    expect(decisions[0]!.actor_id).toBe("u1");
  });

  it("keeps legacy merge suggestion history readable and exposes the routes", async () => {
    const clusters = await seedSimilarClusters();
    await db.run(
      `INSERT INTO case_history_events
        (id, tenant_id, project_id, case_id, cluster_id, actor_type, actor_id, kind, from_status, to_status, payload_json, created_at)
       VALUES (?, ?, ?, NULL, ?, 'system', NULL, 'note', NULL, NULL, ?, ?)`,
      [
        "che_legacy_single",
        TENANT_ID,
        PROJECT_ID,
        clusters[0]!.cluster_id,
        JSON.stringify({ type: "ai_merge_suggestion", status: "pending" }),
        "2026-12-20T00:00:00.000Z",
      ],
    );
    const queue = await service.listClustersPage(TENANT_ID, {
      project_id: PROJECT_ID,
      queue: "merge_suggestion",
    });
    expect(queue.items.map((cluster) => cluster.cluster_id)).toEqual([clusters[0]!.cluster_id]);
    expect(queue.queue_counts.merge_suggestion).toBe(1);
    expect(
      (await service.listMergeSuggestions(TENANT_ID, { project_id: PROJECT_ID })).items,
    ).toHaveLength(0);

    const app = createCasesRoutes({ db, sessionSecret: TEST_SESSION_SECRET, service });
    const auth = { headers: { authorization: `Bearer ${ownerToken()}` } };
    const refresh = await app.request(
      "/clusters/merge-suggestions/refresh",
      postJson({ project_id: PROJECT_ID }, ownerToken()),
    );
    expect(refresh.status).toBe(200);
    const refreshBody = (await refresh.json()) as { generated: number; items: unknown[] };
    expect(refreshBody.generated).toBe(1);
    expect(refreshBody.items).toHaveLength(1);
    const listed = await app.request(
      `/clusters/merge-suggestions?project_id=${PROJECT_ID}`,
      auth,
    );
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as { items: Array<{ suggestion_id: string }> };
    const id = listedBody.items[0]!.suggestion_id;
    const ignored = await app.request(
      `/clusters/merge-suggestions/${id}/ignore`,
      postJson({ project_id: PROJECT_ID }, ownerToken()),
    );
    expect(ignored.status).toBe(200);
    expect(await ignored.json()).toMatchObject({ suggestion_id: id, status: "ignored" });

    const invalid = await app.request(
      "/clusters/merge-suggestions/refresh",
      postJson({ project_id: PROJECT_ID, threshold: 2 }, ownerToken()),
    );
    expect(invalid.status).toBe(422);
  });
});
