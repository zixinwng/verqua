import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import {
  AUTOPILOT_TRIAGE_BRIEF_EVENT,
  type AutopilotTriageBrief,
} from "@verqua/shared";
import { CasesService } from "../src/service.js";
import { PROJECT_ID, TENANT_ID, setupCasesDb } from "./helpers.js";

function brief(overrides: Partial<AutopilotTriageBrief> = {}): AutopilotTriageBrief {
  return {
    brief_id: "bri_1",
    run_id: "run_1",
    project_id: PROJECT_ID,
    cluster_id: "clu_brief",
    track: "model",
    root_cause_category: "ranking",
    root_cause_summary: "排序权重问题",
    title: "相关性排序偏差",
    summary: "Model optimization needed",
    problem_patterns: ["ranking"],
    affected_pv: 1200,
    case_count: 2,
    representative_queries: ["防晒衣"],
    evidence: [{ label: "PV", detail: "1200" }],
    recommended_actions: ["Assign algorithm owner"],
    temporary_mitigation: true,
    source: "heuristic",
    generated_at: "2026-12-24T00:00:00.000Z",
    generated_by: OWNER,
    ...overrides,
  };
}
const OWNER = "usr_owner";

describe("cases autopilot triage brief consumer", () => {
  let db: PlatformDatabase;
  let bus: DomainEventBus;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    await db.run(
      `INSERT INTO case_clusters (
         id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
         root_cause_category, root_cause_summary, confidence, recommendation,
         affected_pv, case_count, centroid_embedding_json, assignee_id,
         linked_ruleset_version, linked_experiment_id, created_at, updated_at
       ) VALUES (?, ?, ?, 'ck', '相关性排序偏差', 'attributed', 'low_relevance',
         'ranking', '排序权重问题', 80, NULL, 1200, 2, NULL, NULL, NULL, NULL,
         '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z')`,
      ["clu_brief", TENANT_ID, PROJECT_ID],
    );
    bus = new DomainEventBus({ db });
    service = new CasesService({ db, eventBus: bus });
  });

  it("appends one readable brief history event idempotently", async () => {
    const payload = { brief: brief(), run_id: "run_1", cluster_id: "clu_brief", track: "model" };
    await bus.publish({
      type: AUTOPILOT_TRIAGE_BRIEF_EVENT,
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "rules",
      payload,
    });
    await bus.publish({
      type: AUTOPILOT_TRIAGE_BRIEF_EVENT,
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "rules",
      payload,
    });
    const events = await service.listClusterEvents(TENANT_ID, "clu_brief");
    const briefEvents = events.filter((event) => event.kind === "brief");
    expect(briefEvents).toHaveLength(1);
    expect(briefEvents[0]!.payload).toMatchObject({
      type: "autopilot.triage_brief",
      brief_id: "bri_1",
      track: "model",
      title: "相关性排序偏差",
      affected_pv: 1200,
    });
  });

  it("skips when getEnabledModules disables cases", async () => {
    const disabledDb = await setupCasesDb({ enabledModules: ["rules", "eval", "experiments"] });
    await disabledDb.run(
      `INSERT INTO case_clusters (
         id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
         root_cause_category, root_cause_summary, confidence, recommendation,
         affected_pv, case_count, centroid_embedding_json, assignee_id,
         linked_ruleset_version, linked_experiment_id, created_at, updated_at
       ) VALUES (?, ?, ?, 'ck2', 'Title', 'attributed', 'low_relevance',
         'ranking', NULL, NULL, NULL, 100, 1, NULL, NULL, NULL, NULL,
         '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z')`,
      ["clu_disabled", TENANT_ID, PROJECT_ID],
    );
    const disabledBus = new DomainEventBus({
      db: disabledDb,
      getEnabledModules: async () => ["rules", "eval", "experiments"],
    });
    const disabledService = new CasesService({ db: disabledDb, eventBus: disabledBus });
    const result = await disabledBus.publish({
      type: AUTOPILOT_TRIAGE_BRIEF_EVENT,
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "rules",
      payload: { brief: brief({ cluster_id: "clu_disabled" }), cluster_id: "clu_disabled" },
    });
    expect(result.handled).toBe(0);
    expect(await disabledService.listClusterEvents(TENANT_ID, "clu_disabled")).toHaveLength(0);
    disabledService.stop();
  });
});
