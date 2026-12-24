import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import { CasesService, createCasesRoutes } from "../src/index.js";
import { PROJECT_ID, TENANT_ID, TEST_SESSION_SECRET, ownerToken, setupCasesDb } from "./helpers.js";

describe("cases server-side filters, totals and queue counts", () => {
  let db: PlatformDatabase;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    service = new CasesService({ db, eventBus: new DomainEventBus({ db }) });
  });

  it("filters cases by search, signal_type and severity with exact paginated total", async () => {
    const items = Array.from({ length: 12 }, (_, index) => ({
      query: `降噪耳机 ${index}`,
      signal_type: "low_ctr",
      severity: "high",
      affected_pv: 100 + index,
      title: index === 3 ? "特别标题匹配" : `标题 ${index}`,
    }));
    items.push({
      query: "机械键盘",
      signal_type: "zero_result",
      severity: "critical",
      affected_pv: 900,
      title: "键盘",
    });
    await service.ingestBadcases(TENANT_ID, { project_id: PROJECT_ID, items });

    const page = await service.listCasesPage(TENANT_ID, {
      project_id: PROJECT_ID,
      signal_type: "low_ctr",
      severity: "high",
      search: "降噪",
      limit: 5,
      offset: 5,
    });
    expect(page.total).toBe(12);
    expect(page.items).toHaveLength(5);
    expect(page.items.every((item) => item.signal_type === "low_ctr" && item.severity === "high")).toBe(
      true,
    );

    const titleSearch = await service.listCasesPage(TENANT_ID, {
      project_id: PROJECT_ID,
      search: "特别标题",
    });
    expect(titleSearch.total).toBe(1);
    expect(titleSearch.items[0]?.title).toBe("特别标题匹配");

    const idSearch = await service.listCasesPage(TENANT_ID, {
      project_id: PROJECT_ID,
      search: titleSearch.items[0]!.id,
    });
    expect(idSearch.total).toBe(1);

    const all = await service.listCasesPage(TENANT_ID, { project_id: PROJECT_ID, limit: 5, offset: 0 });
    expect(all.total).toBe(13);
    expect(all.items).toHaveLength(5);
    expect(await service.listCases(TENANT_ID, { project_id: PROJECT_ID, severity: "critical" })).toHaveLength(1);
  });

  it("validates invalid case filters and preserves route total response", async () => {
    const app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
    });
    const token = ownerToken();
    const auth = { headers: { authorization: `Bearer ${token}` } };

    const invalidSeverity = await app.request("/cases?severity=urgent", auth);
    expect(invalidSeverity.status).toBe(422);
    expect(await invalidSeverity.json()).toMatchObject({ error: "invalid_params" });

    const invalidSignal = await app.request("/cases?signal_type=nope", auth);
    expect(invalidSignal.status).toBe(422);

    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [
        { query: "降噪耳机 A", severity: "high", signal_type: "low_ctr" },
        { query: "降噪耳机 B", severity: "low", signal_type: "zero_result" },
      ],
    });
    const response = await app.request(
      `/cases?project_id=${PROJECT_ID}&severity=high&search=${encodeURIComponent("降噪")}&limit=1&offset=0`,
      auth,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ total: 1, limit: 1, offset: 0 });
  });

  it("filters clusters server-side and returns real-time queue counts", async () => {
    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [
        { query: "降噪耳机", severity: "high", signal_type: "zero_result" },
        { query: "机械键盘", severity: "medium", signal_type: "low_relevance" },
        { query: "防晒衣", severity: "low", signal_type: "low_ctr" },
      ],
    });
    const clusters = await service.listClusters(TENANT_ID, { project_id: PROJECT_ID });
    expect(clusters).toHaveLength(3);
    const byQuery = (query: string) =>
      clusters.find((cluster) =>
        cluster.representative_queries.some((rep) => rep.query === query),
      )!;
    const headphones = byQuery("降噪耳机");
    const keyboard = byQuery("机械键盘");
    const jacket = byQuery("防晒衣");
    await db.run(
      "UPDATE case_clusters SET root_cause_category = ?, severity = ?, status = ? WHERE id = ?",
      ["synonym", "high", "attributed", headphones!.cluster_id],
    );
    await db.run(
      "UPDATE case_clusters SET root_cause_category = ?, severity = ?, status = ? WHERE id = ?",
      ["ranking", "medium", "fixing", keyboard!.cluster_id],
    );
    await db.run(
      "UPDATE case_clusters SET root_cause_category = ?, severity = ?, status = ? WHERE id = ?",
      ["data", "low", "open", jacket!.cluster_id],
    );
    const at = "2026-12-20T00:00:00.000Z";
    await db.run(
      `INSERT INTO case_history_events
        (id, tenant_id, project_id, case_id, cluster_id, actor_type, actor_id, kind, from_status, to_status, payload_json, created_at)
       VALUES (?, ?, ?, NULL, ?, 'system', NULL, 'note', NULL, NULL, ?, ?)`,
      [
        "che_filter_merge",
        TENANT_ID,
        PROJECT_ID,
        headphones!.cluster_id,
        JSON.stringify({ type: "ai_merge_suggestion", status: "pending" }),
        at,
      ],
    );
    await db.run(
      `INSERT INTO case_history_events
        (id, tenant_id, project_id, case_id, cluster_id, actor_type, actor_id, kind, from_status, to_status, payload_json, created_at)
       VALUES (?, ?, ?, NULL, ?, 'user', 'u1', 'note', NULL, NULL, ?, ?)`,
      [
        "che_filter_handoff",
        TENANT_ID,
        PROJECT_ID,
        keyboard!.cluster_id,
        JSON.stringify({ type: "cluster.handoff" }),
        at,
      ],
    );

    const filtered = await service.listClusters(TENANT_ID, {
      project_id: PROJECT_ID,
      signal: "zero_result",
      root_cause: "synonym",
      severity: "high",
      search: "降噪",
    });
    expect(filtered.map((cluster) => cluster.cluster_id)).toEqual([headphones!.cluster_id]);

    const page = await service.listClustersPage(TENANT_ID, {
      project_id: PROJECT_ID,
      limit: 2,
      offset: 0,
    });
    expect(page.total).toBe(3);
    expect(page.items).toHaveLength(2);
    expect(page.queue_counts).toEqual({
      all: 3,
      pending_attribution: 1,
      merge_suggestion: 1,
      handoff_sent: 1,
      to_verify: 1,
    });

    const searchRepresentative = await service.listClusters(TENANT_ID, {
      project_id: PROJECT_ID,
      search: "机械",
    });
    expect(searchRepresentative.map((cluster) => cluster.cluster_id)).toEqual([keyboard!.cluster_id]);

    const route = createCasesRoutes({ db, sessionSecret: TEST_SESSION_SECRET, service });
    const response = await route.request(
      `/clusters?project_id=${PROJECT_ID}&signal_bucket=zero_result&root_cause_category=synonym&severity=high&search=${encodeURIComponent("降噪")}`,
      { headers: { authorization: `Bearer ${ownerToken()}` } },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: unknown[];
      total: number;
      queue_counts: Record<string, number>;
    };
    expect(body.total).toBe(1);
    expect(body.items).toHaveLength(1);
    expect(body.queue_counts.all).toBe(1);

    const invalid = await route.request("/clusters?root_cause=invalid", {
      headers: { authorization: `Bearer ${ownerToken()}` },
    });
    expect(invalid.status).toBe(422);
  });
});
