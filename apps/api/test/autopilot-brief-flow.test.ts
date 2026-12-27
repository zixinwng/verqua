import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

const NOW = "2026-12-24T12:00:00.000Z";

async function setupProject(api: Awaited<ReturnType<typeof createApi>>, token: string) {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const connectorRes = await api.app.request("/v1/platform/connectors", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Demo", type: "demo", is_default: true }),
  });
  expect(connectorRes.status).toBe(201);
  const connector = ((await connectorRes.json()) as { item: { id: string } }).item;
  const projectRes = await api.app.request("/v1/platform/projects", {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Main Search",
      slug: "main-search",
      primary_connector_id: connector.id,
      is_default: true,
    }),
  });
  expect(projectRes.status).toBe(201);
  return {
    headers,
    project: ((await projectRes.json()) as { item: { id: string } }).item,
  };
}

describe("autopilot triage brief to cases integration", () => {
  it("publishes the brief event and exposes a single idempotent cluster timeline entry", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(NOW),
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const at = "2026-12-22T00:00:00.000Z";
      await api.db.run(
        `INSERT INTO case_clusters (
           id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
           root_cause_category, root_cause_summary, confidence, recommendation,
           affected_pv, case_count, centroid_embedding_json, assignee_id,
           linked_ruleset_version, linked_experiment_id, created_at, updated_at
         ) VALUES ('clu_brief_api', ?, ?, 'brief-api', '机械键盘排序靠后', 'attributed', 'low_relevance',
           'ranking', '排序模型偏好旧商品', 74, '模型优化', 1500, 3, NULL, NULL, NULL, NULL, ?, ?)`,
        [seeded.tenantId, project.id, at, at],
      );
      await api.db.run(
        `INSERT INTO case_items (
           id, tenant_id, project_id, query, query_hash, title, description, source, status,
           severity, signal_type, affected_pv, occurrence_count, recurrence_count,
           snapshot_items_json, metadata_json, batch_id, cluster_id, created_at, updated_at
         ) VALUES ('case_brief_api', ?, ?, '机械键盘', 'hash_brief', '机械键盘排序靠后', NULL, 'queryjudge',
           'open', 'medium', 'low_relevance', 1500, 1, 0, '[]', '{}', 'batch_brief',
           'clu_brief_api', ?, ?)`,
        [seeded.tenantId, project.id, at, at],
      );

      const runRes = await api.app.request("/api/rules/autopilot/runs", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          source_cluster_id: "clu_brief_api",
          query: "机械键盘",
          mode: "suggest",
        }),
      });
      expect(runRes.status).toBe(201);
      const run = (await runRes.json()) as {
        run_id: string;
        status: string;
        source: Record<string, unknown>;
      };
      expect(run.status).toBe("model_track_recommended");
      expect(run.source.cluster_context).toMatchObject({
        cluster_id: "clu_brief_api",
        root_cause_category: "ranking",
      });
      expect(typeof (run.source.cluster_context as Record<string, unknown>).query_set_id).toBe(
        "string",
      );

      const triageRes = await api.app.request(
        `/api/rules/autopilot/runs/${run.run_id}/triage`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ action: "generate_brief" }),
        },
      );
      expect(triageRes.status).toBe(200);
      const briefed = (await triageRes.json()) as {
        status: string;
        triage: {
          brief: { brief_id: string; track: string; source: string };
          brief_sync: { status: string; event_id?: string };
        };
      };
      expect(briefed.status).toBe("model_brief_created");
      expect(briefed.triage.brief.track).toBe("model");
      expect(briefed.triage.brief.source).toBe("heuristic");
      expect(briefed.triage.brief_sync.status).toBe("synced");
      expect(briefed.triage.brief_sync.event_id).toBeTruthy();

      const eventsRes = await api.app.request("/api/cases/clusters/clu_brief_api/events", {
        headers,
      });
      expect(eventsRes.status).toBe(200);
      const eventsBody = (await eventsRes.json()) as {
        items: Array<{ id: string; kind: string; payload: Record<string, unknown> }>;
      };
      const briefEvents = eventsBody.items.filter((event) => event.kind === "brief");
      expect(briefEvents).toHaveLength(1);
      expect(briefEvents[0]?.payload).toMatchObject({
        type: "autopilot.triage_brief",
        brief_id: briefed.triage.brief.brief_id,
        run_id: run.run_id,
        track: "model",
        root_cause_category: "ranking",
        title: "机械键盘排序靠后",
        affected_pv: 1500,
      });

      // Idempotent repeat returns the same brief and does not append another event.
      const repeatRes = await api.app.request(
        `/api/rules/autopilot/runs/${run.run_id}/triage`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ action: "generate_brief" }),
        },
      );
      expect(repeatRes.status).toBe(200);
      const repeated = (await repeatRes.json()) as typeof briefed;
      expect(repeated.triage.brief.brief_id).toBe(briefed.triage.brief.brief_id);

      const eventsAfterRes = await api.app.request(
        "/api/cases/clusters/clu_brief_api/events",
        { headers },
      );
      const eventsAfter = (await eventsAfterRes.json()) as typeof eventsBody;
      expect(eventsAfter.items.filter((event) => event.kind === "brief")).toHaveLength(1);

      // Routing endpoint exposes synced autopilot_brief
      const routingRes = await api.app.request("/api/cases/clusters/clu_brief_api/routing", {
        headers,
      });
      expect(routingRes.status).toBe(200);
      const routingBody = (await routingRes.json()) as {
        autopilot_brief: { brief_id: string; run_id: string; track: string; title: string } | null;
      };
      expect(routingBody.autopilot_brief).toMatchObject({
        brief_id: briefed.triage.brief.brief_id,
        run_id: run.run_id,
        track: "model",
        title: "机械键盘排序靠后",
      });

      // Manual complete closes the run and appends a completion note on Cases timeline
      const completeRes = await api.app.request(
        `/api/rules/autopilot/runs/${run.run_id}/complete`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ note: "已替换为新排序模型", external_ref: "JIRA-42" }),
        },
      );
      expect(completeRes.status).toBe(200);
      const completedBody = (await completeRes.json()) as {
        status: string;
        triage: { completion_source: string; completion_ref: string; completion_note: string };
      };
      expect(completedBody.status).toBe("completed");
      expect(completedBody.triage).toMatchObject({
        completion_source: "manual",
        completion_ref: "JIRA-42",
        completion_note: "已替换为新排序模型",
      });

      const eventsFinalRes = await api.app.request(
        "/api/cases/clusters/clu_brief_api/events",
        { headers },
      );
      const eventsFinal = (await eventsFinalRes.json()) as typeof eventsBody;
      expect(
        eventsFinal.items.some((event) => event.payload?.type === "autopilot.brief_completed"),
      ).toBe(true);
    } finally {
      await api.close();
    }
  });

  it("auto-completes brief run when a Cases action ticket is resolved", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(NOW),
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const at = "2026-12-22T00:00:00.000Z";
      await api.db.run(
        `INSERT INTO case_clusters (
           id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
           root_cause_category, root_cause_summary, confidence, recommendation,
           affected_pv, case_count, centroid_embedding_json, assignee_id,
           linked_ruleset_version, linked_experiment_id, created_at, updated_at
         ) VALUES ('clu_brief_auto', ?, ?, 'brief-auto', '属性索引错挂', 'attributed', 'zero_result',
           'data', '类目属性不一致', 82, '工程修复', 900, 1, NULL, NULL, NULL, NULL, ?, ?)`,
        [seeded.tenantId, project.id, at, at],
      );
      await api.db.run(
        `INSERT INTO case_items (
           id, tenant_id, project_id, query, query_hash, title, description, source, status,
           severity, signal_type, affected_pv, occurrence_count, recurrence_count,
           snapshot_items_json, metadata_json, batch_id, cluster_id, created_at, updated_at
         ) VALUES ('case_brief_auto', ?, ?, '蓝牙音箱', 'hash_auto', '属性索引错挂', NULL, 'queryjudge',
           'open', 'medium', 'zero_result', 900, 1, 0, '[]', '{}', 'batch_auto',
           'clu_brief_auto', ?, ?)`,
        [seeded.tenantId, project.id, at, at],
      );
      const runRes = await api.app.request("/api/rules/autopilot/runs", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          source_cluster_id: "clu_brief_auto",
          query: "蓝牙音箱",
          mode: "suggest",
        }),
      });
      const run = (await runRes.json()) as { run_id: string };
      const triageRes = await api.app.request(
        `/api/rules/autopilot/runs/${run.run_id}/triage`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ action: "generate_brief" }),
        },
      );
      expect(triageRes.status).toBe(200);

      const ticketRes = await api.app.request("/api/cases/clusters/clu_brief_auto/tickets", {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "修复属性索引" }),
      });
      expect(ticketRes.status).toBe(201);
      const ticket = ((await ticketRes.json()) as { ticket: { id: string } }).ticket;

      const resolveRes = await api.app.request(`/api/cases/tickets/${ticket.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ status: "resolved" }),
      });
      expect(resolveRes.status).toBe(200);

      const runAfterRes = await api.app.request(`/api/rules/autopilot/runs/${run.run_id}`, {
        headers,
      });
      const runAfter = (await runAfterRes.json()) as {
        status: string;
        triage: { completion_source: string; completion_ref: string };
      };
      expect(runAfter.status).toBe("completed");
      expect(runAfter.triage).toMatchObject({
        completion_source: "ticket_resolved",
        completion_ref: ticket.id,
      });
    } finally {
      await api.close();
    }
  });
});
