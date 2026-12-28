import { describe, expect, it } from "vitest";
import { signSessionToken } from "@verqua/platform";
import { createApi } from "../src/index.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

const NOW = "2026-12-25T12:00:00.000Z";

async function setupProject(
  api: Awaited<ReturnType<typeof createApi>>,
  token: string,
  overrides: { approval_policy?: { mode: string } } = {},
) {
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
  const project = ((await projectRes.json()) as { item: { id: string } }).item;
  if (overrides.approval_policy) {
    const patchRes = await api.app.request(`/v1/platform/projects/${project.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ approval_policy: overrides.approval_policy }),
    });
    expect(patchRes.status).toBe(200);
  }
  return { headers, project };
}

async function createUserToken(
  api: Awaited<ReturnType<typeof createApi>>,
  tenantId: string,
  userId: string,
  email: string,
  role: "owner" | "admin" | "editor" | "annotator" | "viewer",
  projectId?: string,
  projectRole?: "project_admin" | "editor" | "annotator" | "viewer",
) {
  const at = "2026-12-20T00:00:00.000Z";
  await api.db.run(
    `INSERT INTO users (id, email, name, password_hash, created_at)
     VALUES (?, ?, ?, 'hash', ?)`,
    [userId, email, userId, at],
  );
  await api.db.run(
    `INSERT INTO memberships (id, tenant_id, user_id, role, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [`mem_${userId}`, tenantId, userId, role === "annotator" ? "viewer" : role, at],
  );
  if (projectId && projectRole) {
    await api.db.run(
      `INSERT INTO project_memberships (id, tenant_id, project_id, user_id, role, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [`pm_${userId}`, tenantId, projectId, userId, projectRole, at, at],
    );
  }
  return signSessionToken(
    { userId, tenantId, role: role === "annotator" ? "viewer" : role },
    TEST_SESSION_SECRET,
  );
}

describe("approval inbox BFF API", () => {
  it("aggregates strictly the 4 high-signal categories, excludes cases/eval, and sorts P0 > P1 > P2", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(NOW),
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const at = "2026-12-24T10:00:00.000Z";
      const earlier = "2026-12-23T10:00:00.000Z";

      // Noise that MUST be excluded: open cases cluster + eval arbitration
      await api.db.run(
        `INSERT INTO case_clusters (
           id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
           affected_pv, case_count, created_at, updated_at
         ) VALUES ('clu_noise', ?, ?, 'k_noise', '噪声簇', 'open', 'zero_result', 999, 3, ?, ?)`,
        [seeded.tenantId, project.id, at, at],
      );

      // P0 Guardrail alert
      const layerRes = await api.app.request("/api/experiments/layers", {
        method: "POST",
        headers,
        body: JSON.stringify({ project_id: project.id, name: "main" }),
      });
      const layer = ((await layerRes.json()) as { id: string });
      const expRes = await api.app.request("/api/experiments/experiments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          layer_id: layer.id,
          name: "排序实验",
          status: "running",
          range_start: 0,
          range_end: 2000,
          variants: [
            { variant_key: "control", name: "Control", weight: 50, is_control: true },
            { variant_key: "treatment", name: "Treatment", weight: 50, is_control: false },
          ],
        }),
      });
      const experiment = ((await expRes.json()) as { id: string });
      await api.db.run(
        `INSERT INTO exp_alerts (
           id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key,
           message, details, suggested_conclusion, status, created_at, updated_at
         ) VALUES ('alert_p0', ?, ?, ?, 'zero_result_guardrail', 'critical', 'treatment', 'zero result breached', '{}', 'rollback', 'open', ?, ?),
                  ('alert_handled', ?, ?, ?, 'ctr_drop_guardrail', 'warning', 'treatment', 'old ctr dip', '{}', 'investigate', 'acknowledged', ?, ?)`,
        [
          seeded.tenantId, project.id, experiment.id, earlier, earlier,
          seeded.tenantId, project.id, experiment.id, earlier, at,
        ],
      );

      // P1 Ruleset release (self-submitted by seeded owner under dual_review) + Pipeline release
      const rulesetRes = await api.app.request("/api/rules/rulesets", {
        method: "POST",
        headers,
        body: JSON.stringify({ project_id: project.id, slug: "main", name: "Main" }),
      });
      const ruleset = ((await rulesetRes.json()) as { id: string });
      await api.db.run(
        `INSERT INTO rule_releases (
           id, tenant_id, project_id, ruleset_id, ruleset_slug, ruleset_version, seq, target, status,
           compiled_payload_json, conflict_summary_json, approval_requested_by, created_at
         ) VALUES ('rel_1', ?, ?, ?, 'main', 'rp-main-search-main-v1', 1, 'trafficlab', 'pending_approval', '{}', '{}', ?, ?)`,
        [seeded.tenantId, project.id, ruleset.id, seeded.ownerId, at],
      );
      const validPipeDef = JSON.stringify({
        schema_version: "1.0",
        pipeline_id: "alt",
        pipeline_version: "pl-alt-v1",
        stages: [
          { stage_id: "primary_recall", kind: "recall", provider: "adapter" },
          { stage_id: "baseline_rank", kind: "rank", provider: "baseline" },
        ],
      });
      await api.db.run(
        `INSERT INTO rule_pipeline_profiles (
           id, tenant_id, project_id, slug, name, description, draft_definition_json, is_default, next_seq, created_at, updated_at
         ) VALUES ('pp_1', ?, ?, 'alt', 'Alt Pipe', '', ?, 0, 2, ?, ?)`,
        [seeded.tenantId, project.id, validPipeDef, at, at],
      );
      await api.db.run(
        `INSERT INTO rule_pipeline_versions (
           id, tenant_id, project_id, profile_id, slug, pipeline_version, seq, definition_json,
           status, approval_requested_by, created_at
         ) VALUES ('pv_1', ?, ?, 'pp_1', 'alt', 'pl-alt-v1', 1, ?, 'pending_approval', 'other_user', ?)`,
        [seeded.tenantId, project.id, validPipeDef, at],
      );

      // P1 Change request
      await api.db.run(
        `INSERT INTO change_requests (
           id, tenant_id, project_id, kind, risk_level, title, summary, diff_json, payload_json,
           proposer_type, status, created_at, updated_at
         ) VALUES ('chr_1', ?, ?, 'telemetry.source.activate', 'medium', '启用仓库源', 'activate', '{}', '{}', 'automation', 'pending', ?, ?)`,
        [seeded.tenantId, project.id, at, at],
      );

      // P2 Autopilot decision + legacy pending suggestion + unqueued manual draft (excluded)
      await api.db.run(
        `INSERT INTO rule_autopilot_runs (
           id, tenant_id, project_id, kind, status, source_cluster_id, source_ref_json, created_by, created_at, updated_at
         ) VALUES ('apr_1', ?, ?, 'run', 'awaiting_adoption', 'clu_noise', '{}', 'ai', ?, ?),
                  ('aps_1', ?, ?, 'suggestion', 'pending', 'clu_noise', '{}', 'ai', ?, ?),
                  ('aps_manual', ?, ?, 'suggestion', 'pending', 'clu_noise', '{"origin":"sandbox_manual","enqueue_autopilot":false}', 'user', ?, ?)`,
        [
          seeded.tenantId,
          project.id,
          at,
          at,
          seeded.tenantId,
          project.id,
          earlier,
          earlier,
          seeded.tenantId,
          project.id,
          earlier,
          earlier,
        ],
      );

      // Summary via /api and /v1
      const sumRes = await api.app.request(`/api/inbox/summary?project_id=${project.id}`, { headers });
      expect(sumRes.status).toBe(200);
      const sum = (await sumRes.json()) as {
        total_pending: number;
        urgent_count: number;
        counts: Record<string, number>;
        degraded_categories: string[];
      };
      expect(sum.counts).toEqual({
        guardrail: 1,
        release: 2,
        change_request: 1,
        autopilot: 2,
      });
      expect(sum.total_pending).toBe(6);
      expect(sum.urgent_count).toBe(1);
      expect(sum.degraded_categories).toEqual([]);

      const v1Res = await api.app.request(`/v1/inbox/items?project_id=${project.id}`, { headers });
      expect(v1Res.status).toBe(200);
      const itemsPayload = (await v1Res.json()) as {
        total: number;
        items: Array<{
          id: string;
          category: string;
          priority: string;
          can_act: boolean;
          cannot_act_reason?: string;
        }>;
      };
      expect(itemsPayload.total).toBe(6);
      expect(itemsPayload.items.map((i) => i.priority)).toEqual(["P0", "P1", "P1", "P1", "P2", "P2"]);
      expect(itemsPayload.items[0]!.id).toBe("guardrail:alert_p0");

      const selfRel = itemsPayload.items.find((i) => i.id === "release:rp-main-search-main-v1")!;
      expect(selfRel.can_act).toBe(false);
      expect(selfRel.cannot_act_reason).toBe("dual_review_self_submitted");

      const otherPipe = itemsPayload.items.find((i) => i.id === "pipeline_release:pl-alt-v1")!;
      expect(otherPipe.can_act).toBe(true);

      // Handled filter returns last 7 days
      const handledRes = await api.app.request(
        `/api/inbox/items?project_id=${project.id}&state=handled`,
        { headers },
      );
      expect(handledRes.status).toBe(200);
      const handledPayload = (await handledRes.json()) as { items: Array<{ id: string }> };
      expect(handledPayload.items.some((i) => i.id === "guardrail:alert_handled")).toBe(true);
    } finally {
      await api.close();
    }
  });

  it("enforces role scoping (editor skips change_request, annotator gets silent 0) and skips disabled modules", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(NOW),
    });
    try {
      const seeded = await seedTenant(api.db);
      const { project } = await setupProject(api, seeded.token, {
        approval_policy: { mode: "self_review" },
      });
      const at = "2026-12-24T10:00:00.000Z";

      await api.db.run(
        `INSERT INTO change_requests (
           id, tenant_id, project_id, kind, risk_level, title, summary, diff_json, payload_json,
           proposer_type, status, created_at, updated_at
         ) VALUES ('chr_ed', ?, ?, 'telemetry.source.activate', 'medium', 'CR', 's', '{}', '{}', 'automation', 'pending', ?, ?)`,
        [seeded.tenantId, project.id, at, at],
      );
      await api.db.run(
        `INSERT INTO rule_autopilot_runs (
           id, tenant_id, project_id, kind, status, created_by, created_at, updated_at
         ) VALUES ('apr_ed', ?, ?, 'run', 'awaiting_adoption', 'ai', ?, ?)`,
        [seeded.tenantId, project.id, at, at],
      );

      const editorToken = await createUserToken(
        api,
        seeded.tenantId,
        "u_editor",
        "editor@example.com",
        "editor",
        project.id,
        "editor",
      );
      const annotatorToken = await createUserToken(
        api,
        seeded.tenantId,
        "u_annotator",
        "annotator@example.com",
        "viewer",
        project.id,
        "annotator",
      );

      const edRes = await api.app.request(`/api/inbox/items?project_id=${project.id}`, {
        headers: { authorization: `Bearer ${editorToken}` },
      });
      expect(edRes.status).toBe(200);
      const edBody = (await edRes.json()) as {
        counts: Record<string, number>;
        items: Array<{ id: string }>;
      };
      expect(edBody.counts.change_request).toBe(0);
      expect(edBody.counts.autopilot).toBe(1);
      expect(edBody.items.map((i) => i.id)).toEqual(["autopilot:apr_ed"]);

      const annRes = await api.app.request(`/api/inbox/summary?project_id=${project.id}`, {
        headers: { authorization: `Bearer ${annotatorToken}` },
      });
      expect(annRes.status).toBe(200);
      const annBody = (await annRes.json()) as { total_pending: number };
      expect(annBody.total_pending).toBe(0);

      // Legacy enabled_modules no longer hides core rules/autopilot inbox items.
      await api.db.run("UPDATE tenants SET enabled_modules = ? WHERE id = ?", [
        JSON.stringify(["eval", "cases"]),
        seeded.tenantId,
      ]);
      const stillVisibleRes = await api.app.request(`/api/inbox/summary?project_id=${project.id}`, {
        headers: { authorization: `Bearer ${editorToken}` },
      });
      expect(stillVisibleRes.status).toBe(200);
      const stillVisibleBody = (await stillVisibleRes.json()) as { total_pending: number };
      expect(stillVisibleBody.total_pending).toBe(1);
    } finally {
      await api.close();
    }
  });

  it("isolates single-category failures into degraded_categories", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(NOW),
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const at = "2026-12-24T10:00:00.000Z";
      await api.db.run(
        `INSERT INTO rule_autopilot_runs (
           id, tenant_id, project_id, kind, status, created_by, created_at, updated_at
         ) VALUES ('apr_ok', ?, ?, 'run', 'awaiting_adoption', 'ai', ?, ?)`,
        [seeded.tenantId, project.id, at, at],
      );
      // Force change_requests listing failure
      const origList = api.services.platform?.changeRequests;
      void origList;
      await api.db.run("DROP TABLE change_requests");

      const res = await api.app.request(`/api/inbox/items?project_id=${project.id}`, { headers });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        counts: Record<string, number>;
        degraded_categories: string[];
        items: Array<{ id: string }>;
      };
      expect(body.degraded_categories).toContain("change_request");
      expect(body.counts.autopilot).toBe(1);
      expect(body.items.map((i) => i.id)).toEqual(["autopilot:apr_ok"]);
    } finally {
      await api.close();
    }
  });
});
