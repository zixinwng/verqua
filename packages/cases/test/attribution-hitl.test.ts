import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import { CasesService, createCasesRoutes, recomputeCluster } from "../src/index.js";
import {
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  ownerToken,
  postJson,
  setupCasesDb,
} from "./helpers.js";

const owner = { type: "user" as const, id: "u1", userId: "u1" };

describe("human attribution confirmation and override", () => {
  let db: PlatformDatabase;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    service = new CasesService({ db, eventBus: new DomainEventBus({ db }) });
  });

  async function attributedCluster() {
    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [{ query: "降噪耳机", affected_pv: 300, severity: "high", signal_type: "zero_result" }],
    });
    const cluster = (await service.listClusters(TENANT_ID, { project_id: PROJECT_ID }))[0]!;
    const attributed = await service.attributeCluster(TENANT_ID, cluster.cluster_id, {
      forceRule: true,
    });
    expect(attributed.root_cause_category).toBeTruthy();
    return attributed;
  }

  it("confirms AI attribution without mutating AI rows and records human evidence", async () => {
    const attributed = await attributedCluster();
    const aiRowsBefore = await db.all<Record<string, unknown>>(
      "SELECT * FROM case_attributions WHERE cluster_id = ? AND proposed_by <> 'human'",
      [attributed.cluster_id],
    );
    expect(aiRowsBefore.length).toBe(1);

    const result = await service.confirmClusterAttribution(
      TENANT_ID,
      attributed.cluster_id,
      { note: "确认 AI 归因" },
      owner,
    );
    expect(result.override).toBe(false);
    expect(result.changed_fields).toEqual([]);
    expect(result.status).toBe("attributed");
    expect(result.root_cause_category).toBe(attributed.root_cause_category);
    expect(result.attribution).toMatchObject({
      proposed_by: "human",
      status: "confirmed",
      category: attributed.root_cause_category,
    });
    expect(result.attribution.evidence).toMatchObject({
      type: "human_attribution_confirmed",
      changed_fields: [],
      note: "确认 AI 归因",
      ai_snapshot: {
        category: attributed.root_cause_category,
        summary: attributed.root_cause_summary,
      },
    });
    const aiRowsAfter = await db.all<Record<string, unknown>>(
      "SELECT * FROM case_attributions WHERE cluster_id = ? AND proposed_by <> 'human'",
      [attributed.cluster_id],
    );
    expect(aiRowsAfter).toEqual(aiRowsBefore);
    const events = await db.all<{ payload_json: string; actor_id: string | null }>(
      "SELECT payload_json, actor_id FROM case_history_events WHERE cluster_id = ? AND kind = 'attribution' ORDER BY created_at ASC",
      [attributed.cluster_id],
    );
    const humanEvent = events.find(
      (event) => (JSON.parse(event.payload_json) as { type?: string }).type === "human_attribution_confirmed",
    );
    expect(humanEvent).toBeTruthy();
    expect(humanEvent?.actor_id).toBe("u1");

    const detail = await service.getCluster(TENANT_ID, attributed.cluster_id);
    const withAttributions = detail as unknown as { attributions: Array<{ proposed_by: string }> };
    expect(withAttributions.attributions.length).toBe(2);
    expect(withAttributions.attributions[0]?.proposed_by).toBe("human");
  });

  it("overrides root cause, severity, summary, recommendation and owner with audit snapshot", async () => {
    const attributed = await attributedCluster();
    const result = await service.confirmClusterAttribution(
      TENANT_ID,
      attributed.cluster_id,
      {
        root_cause_category: "data",
        severity: "critical",
        root_cause_summary: "人工确认是商品数据缺失",
        recommendation: "补齐商品属性",
        assignee_id: "usr_data_owner",
        note: "人工修正",
      },
      owner,
    );
    expect(result.override).toBe(true);
    expect(result.changed_fields.sort()).toEqual(
      ["assignee_id", "recommendation", "root_cause_category", "root_cause_summary", "severity"].sort(),
    );
    expect(result).toMatchObject({
      root_cause_category: "data",
      severity: "critical",
      severity_source: "human",
      root_cause_summary: "人工确认是商品数据缺失",
      recommendation: "补齐商品属性",
      assignee_id: "usr_data_owner",
    });
    expect(result.attribution.confidence).toBeNull();
    const evidence = result.attribution.evidence as {
      type: string;
      ai_snapshot: { category: string; severity: string };
      changed_fields: string[];
      previous_values: { root_cause_category: string | null };
      effective_values: { root_cause_category: string };
    };
    expect(evidence.type).toBe("human_attribution_override");
    expect(evidence.ai_snapshot.category).toBe(attributed.root_cause_category);
    expect(evidence.changed_fields).toContain("root_cause_category");
    expect(evidence.effective_values.root_cause_category).toBe("data");

    const overrideEvents = await db.all<{ payload_json: string }>(
      "SELECT payload_json FROM case_history_events WHERE cluster_id = ? AND kind = 'attribution'",
      [attributed.cluster_id],
    );
    const override = overrideEvents
      .map((row) => JSON.parse(row.payload_json) as Record<string, unknown>)
      .find((payload) => payload.type === "human_attribution_override");
    expect(override).toMatchObject({
      category: "data",
      previous_category: attributed.root_cause_category,
      severity: "critical",
      changed_fields: expect.arrayContaining(["root_cause_category", "severity"]),
    });

    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [{ query: "另一条同簇案例", affected_pv: 10, severity: "low" }],
    });
    await recomputeCluster(service.runtime, TENANT_ID, attributed.cluster_id);
    const preserved = await service.getCluster(TENANT_ID, attributed.cluster_id);
    expect(preserved.severity).toBe("critical");
    expect(preserved.severity_source).toBe("human");

    const overview = await service.getOverview(TENANT_ID, PROJECT_ID, { days: 7 });
    const top = overview.top_clusters.find((entry) => entry.cluster_id === attributed.cluster_id)!;
    expect(top.severity).toBe("critical");
  });

  it("validates confirmations, enforces project/tenant isolation and exposes the route", async () => {
    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [{ query: "降噪耳机", affected_pv: 100 }],
    });
    const open = (await service.listClusters(TENANT_ID, { project_id: PROJECT_ID }))[0]!;
    await expect(
      service.confirmClusterAttribution(TENANT_ID, open.cluster_id, {}, owner),
    ).rejects.toMatchObject({ status: 422, code: "invalid_params" });
    await expect(
      service.confirmClusterAttribution(
        TENANT_ID,
        open.cluster_id,
        { root_cause_category: "invalid" },
        owner,
      ),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service.confirmClusterAttribution(
        TENANT_ID,
        open.cluster_id,
        { root_cause_category: "synonym", severity: "urgent" },
        owner,
      ),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service.confirmClusterAttribution(
        "other_tenant" as string,
        open.cluster_id,
        { root_cause_category: "synonym" },
        owner,
      ),
    ).rejects.toMatchObject({ status: 404 });

    const app = createCasesRoutes({ db, sessionSecret: TEST_SESSION_SECRET, service });
    const response = await app.request(
      `/clusters/${open.cluster_id}/attribution/confirm`,
      postJson({ root_cause_category: "ranking", severity: "high", assignee_id: "u2" }, ownerToken()),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      root_cause_category: string;
      severity: string;
      severity_source: string;
      changed_fields: string[];
    };
    expect(body).toMatchObject({
      root_cause_category: "ranking",
      severity: "high",
      severity_source: "human",
    });
    expect(body.changed_fields).toEqual(
      expect.arrayContaining(["root_cause_category", "severity", "assignee_id"]),
    );
  });
});
