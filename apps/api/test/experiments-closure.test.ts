import { describe, expect, it } from "vitest";
import { createExperiment, createLayer } from "@verqua/experiments";
import { createApi } from "../src/index.js";
import {
  seedTenant,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
} from "./helpers.js";

const PROJECT_ID = "proj_exp_closure";
const OTHER_PROJECT_ID = "proj_exp_other";

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function seedClosureFixtures() {
  const api = await createApi({
    sqlite: ":memory:",
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
  });
  const seeded = await seedTenant(api.db, { withApprover: true });
  const tenantId = seeded.tenantId;
  const at = "2026-12-15T00:00:00.000Z";
  for (const [id, slug] of [
    [PROJECT_ID, "exp-closure"],
    [OTHER_PROJECT_ID, "exp-other"],
  ] as const) {
    await api.db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
      [id, tenantId, slug, slug, id === PROJECT_ID, at, at],
    );
  }
  // Query sets
  for (const [id, projectId] of [
    ["qs_main", PROJECT_ID],
    ["qs_other", OTHER_PROJECT_ID],
  ] as const) {
    await api.db.run(
      `INSERT INTO query_sets
        (id, tenant_id, project_id, name, slug, kind, version, method, spec_json, description, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'head', 1, 'manual', NULL, NULL, NULL, ?, ?)`,
      [id, tenantId, projectId, id, id, at, at],
    );
  }
  // Case clusters
  for (const [id, projectId, status] of [
    ["clu_main", PROJECT_ID, "fixing"],
    ["clu_unapproved", PROJECT_ID, "fixing"],
    ["clu_no_activate", PROJECT_ID, "fixing"],
    ["clu_rollback", PROJECT_ID, "fixing"],
    ["clu_other", OTHER_PROJECT_ID, "open"],
  ] as const) {
    await api.db.run(
      `INSERT INTO case_clusters
        (id, tenant_id, project_id, cluster_key, title, status, signal_bucket, affected_pv, case_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'zero_result', 100, 1, ?, ?)`,
      [id, tenantId, projectId, id, `Cluster ${id}`, status, at, at],
    );
  }
  // Rulesets + releases
  await api.db.run(
    `INSERT INTO rule_sets
      (id, tenant_id, project_id, slug, name, kind, active_ruleset_version, next_seq, created_at, updated_at)
     VALUES (?, ?, ?, 'main', 'Main', 'main', NULL, 5, ?, ?)`,
    ["rs_main", tenantId, PROJECT_ID, at, at],
  );
  for (const [version, seq, status] of [
    ["rp-main-v1", 1, "published_experiment"],
    ["rp-main-v2", 2, "draft"],
    ["rp-main-v3", 3, "published_experiment"],
  ] as const) {
    await api.db.run(
      `INSERT INTO rule_releases
        (id, tenant_id, project_id, ruleset_id, ruleset_slug, ruleset_version, seq, target, status,
         compiled_payload_json, conflict_summary_json, created_at)
       VALUES (?, ?, ?, 'rs_main', 'main', ?, ?, 'trafficlab', ?, '{}', '{}', ?)`,
      [`rel_${version}`, tenantId, PROJECT_ID, version, seq, status, at],
    );
  }
  // Pipeline profile + versions
  await api.db.run(
    `INSERT INTO rule_pipeline_profiles
      (id, tenant_id, project_id, slug, name, description, draft_definition_json, active_version, next_seq, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'rerank', 'Rerank', NULL, '{}', NULL, 3, NULL, ?, ?)`,
    ["prof_rerank", tenantId, PROJECT_ID, at, at],
  );
  for (const [version, seq, status] of [
    ["pl-rerank-v1", 1, "published_experiment"],
    ["pl-rerank-v2", 2, "draft"],
  ] as const) {
    await api.db.run(
      `INSERT INTO rule_pipeline_versions
        (id, tenant_id, project_id, profile_id, slug, pipeline_version, seq, definition_json, status, created_at)
       VALUES (?, ?, ?, 'prof_rerank', 'rerank', ?, ?, '{}', ?, ?)`,
      [`plv_${version}`, tenantId, PROJECT_ID, version, seq, status, at],
    );
  }
  const layerRes = await api.app.request("/v1/experiments/layers", {
    method: "POST",
    headers: auth(seeded.token),
    body: JSON.stringify({ project_id: PROJECT_ID, name: "closure-layer" }),
  });
  const layer = (await layerRes.json()) as { id: string };
  return { api, seeded, layerId: layer.id };
}

describe("experiment conclusion closure integration", () => {
  it("rejects cross-project linked clusters and query sets on creation", async () => {
    const { api, seeded, layerId } = await seedClosureFixtures();
    try {
      const crossCluster = await api.app.request("/v1/experiments/experiments", {
        method: "POST",
        headers: auth(seeded.token),
        body: JSON.stringify({
          project_id: PROJECT_ID,
          layer_id: layerId,
          name: "Cross cluster",
          cluster_ids: ["clu_other"],
          variants: [
            { variant_key: "control", weight: 50, is_control: true },
            { variant_key: "treatment", weight: 50 },
          ],
        }),
      });
      expect(crossCluster.status).toBe(400);
      expect(((await crossCluster.json()) as { error: string }).error).toBe(
        "cross_project_operation_forbidden",
      );

      const crossQuerySet = await api.app.request("/v1/experiments/experiments", {
        method: "POST",
        headers: auth(seeded.token),
        body: JSON.stringify({
          project_id: PROJECT_ID,
          layer_id: layerId,
          name: "Cross query set",
          query_set_id: "qs_other",
          variants: [
            { variant_key: "control", weight: 50, is_control: true },
            { variant_key: "treatment", weight: 50 },
          ],
        }),
      });
      expect(crossQuerySet.status).toBe(400);
      expect(((await crossQuerySet.json()) as { error: string }).error).toBe(
        "cross_project_operation_forbidden",
      );

      const missing = await api.app.request("/v1/experiments/experiments", {
        method: "POST",
        headers: auth(seeded.token),
        body: JSON.stringify({
          project_id: PROJECT_ID,
          layer_id: layerId,
          name: "Missing cluster",
          cluster_ids: ["clu_missing"],
          variants: [
            { variant_key: "control", weight: 50, is_control: true },
            { variant_key: "treatment", weight: 50 },
          ],
        }),
      });
      expect(missing.status).toBe(422);
      expect(((await missing.json()) as { error: string }).error).toBe(
        "linked_entity_not_found",
      );
    } finally {
      await api.close();
    }
  });

  it("activates approved winners, advances clusters to to_verify, respects activate_winner and rollback", async () => {
    const { api, seeded, layerId } = await seedClosureFixtures();
    try {
      const created = await api.app.request("/v1/experiments/experiments", {
        method: "POST",
        headers: auth(seeded.token),
        body: JSON.stringify({
          project_id: PROJECT_ID,
          layer_id: layerId,
          name: "Rollout candidate",
          status: "running",
          range_start: 0,
          range_end: 1000,
          query_set_id: "qs_main",
          cluster_ids: ["clu_main"],
          guardrail_p95_latency_max_ms: 500,
          guardrail_auto_pause: true,
          analysis_params: { alpha: 0.05, power: 0.8, mde_rel: 0.05, primary_metric_id: "ctr" },
          variants: [
            { variant_key: "control", weight: 50, is_control: true },
            {
              variant_key: "treatment",
              weight: 50,
              ruleset_version: "rp-main-v1",
              algorithm_params: { pipeline: { profile: "rerank", version: "pl-rerank-v1" } },
            },
          ],
        }),
      });
      expect(created.status).toBe(201);
      const experiment = (await created.json()) as { id: string; linked_cluster_ids: string[] };
      expect(experiment.linked_cluster_ids).toEqual(["clu_main"]);

      const conclusion = await api.app.request(
        `/v1/experiments/experiments/${experiment.id}/conclusions`,
        {
          method: "POST",
          headers: auth(seeded.token),
          body: JSON.stringify({
            decision: "rollout",
            variant_key: "treatment",
            reason: "指标显著提升",
            human_confirmed: true,
            cluster_ids: ["clu_main", "clu_unapproved", "clu_no_activate"],
          }),
        },
      );
      expect(conclusion.status).toBe(201);
      const conclusionBody = (await conclusion.json()) as {
        closure: { ruleset_version: string; pipeline_version: string; cluster_ids: string[] };
      };
      expect(conclusionBody.closure).toMatchObject({
        ruleset_version: "rp-main-v1",
        pipeline_version: "pl-rerank-v1",
        cluster_ids: ["clu_main", "clu_unapproved", "clu_no_activate"],
      });

      const release = await api.db.get<{ status: string }>(
        "SELECT status FROM rule_releases WHERE tenant_id = ? AND ruleset_version = 'rp-main-v1'",
        [seeded.tenantId],
      );
      expect(release?.status).toBe("active");
      const pipelineVersion = await api.db.get<{ status: string }>(
        "SELECT status FROM rule_pipeline_versions WHERE tenant_id = ? AND pipeline_version = 'pl-rerank-v1'",
        [seeded.tenantId],
      );
      expect(pipelineVersion?.status).toBe("active");

      const cluster = await api.db.get<{
        status: string;
        linked_experiment_id: string | null;
        linked_ruleset_version: string | null;
      }>(
        "SELECT status, linked_experiment_id, linked_ruleset_version FROM case_clusters WHERE id = 'clu_main'",
      );
      expect(cluster).toMatchObject({
        status: "verified",
        linked_experiment_id: experiment.id,
        linked_ruleset_version: "rp-main-v1",
      });
      const queueRes = await api.app.request(
        `/v1/cases/clusters?project_id=${PROJECT_ID}&queue=to_verify`,
        { headers: auth(seeded.token) },
      );
      const queueItems = ((await queueRes.json()) as { items: Array<{ cluster_id: string }> })
        .items;
      expect(queueItems.map((item) => item.cluster_id)).toContain("clu_main");

      // Unapproved draft version must not activate.
      const unapproved = await createExperiment(api.db, {
        tenantId: seeded.tenantId,
        projectId: PROJECT_ID,
        layerId,
        name: "Unapproved winner",
        status: "running",
        rangeStart: 1000,
        rangeEnd: 2000,
        clusterIds: ["clu_unapproved"],
        variants: [
          { variantKey: "control", weight: 50, isControl: true },
          { variantKey: "treatment", weight: 50, rulesetVersion: "rp-main-v2" },
        ],
      });
      const unapprovedConclusion = await api.app.request(
        `/v1/experiments/experiments/${unapproved.id}/conclusions`,
        {
          method: "POST",
          headers: auth(seeded.token),
          body: JSON.stringify({
            decision: "rollout",
            variant_key: "treatment",
            reason: "尝试发布",
            human_confirmed: true,
          }),
        },
      );
      expect(unapprovedConclusion.status).toBe(201);
      const draftRelease = await api.db.get<{ status: string }>(
        "SELECT status FROM rule_releases WHERE tenant_id = ? AND ruleset_version = 'rp-main-v2'",
        [seeded.tenantId],
      );
      expect(draftRelease?.status).toBe("draft");

      // activate_winner false leaves approved version in published_experiment.
      const noActivate = await createExperiment(api.db, {
        tenantId: seeded.tenantId,
        projectId: PROJECT_ID,
        layerId,
        name: "No activate",
        status: "running",
        rangeStart: 2000,
        rangeEnd: 3000,
        clusterIds: ["clu_no_activate"],
        variants: [
          { variantKey: "control", weight: 50, isControl: true },
          { variantKey: "treatment", weight: 50, rulesetVersion: "rp-main-v3" },
        ],
      });
      const noActivateConclusion = await api.app.request(
        `/v1/experiments/experiments/${noActivate.id}/conclusions`,
        {
          method: "POST",
          headers: auth(seeded.token),
          body: JSON.stringify({
            decision: "rollout",
            variant_key: "treatment",
            reason: "仅记录结论",
            human_confirmed: true,
            activate_winner: false,
          }),
        },
      );
      expect(noActivateConclusion.status).toBe(201);
      const v3 = await api.db.get<{ status: string }>(
        "SELECT status FROM rule_releases WHERE tenant_id = ? AND ruleset_version = 'rp-main-v3'",
        [seeded.tenantId],
      );
      expect(v3?.status).toBe("published_experiment");

      // Rollback a fresh active experiment.
      const rollbackRelease = await api.db.get<{ status: string }>(
        "SELECT status FROM rule_releases WHERE ruleset_version = 'rp-main-v1'",
      );
      expect(rollbackRelease?.status).toBe("active");
      const rollbackExp = await createExperiment(api.db, {
        tenantId: seeded.tenantId,
        projectId: PROJECT_ID,
        layerId,
        name: "Rollback candidate",
        status: "running",
        rangeStart: 3000,
        rangeEnd: 4000,
        clusterIds: ["clu_rollback"],
        variants: [
          { variantKey: "control", weight: 50, isControl: true },
          { variantKey: "treatment", weight: 50, rulesetVersion: "rp-main-v1" },
        ],
      });
      const rollback = await api.app.request(
        `/v1/experiments/experiments/${rollbackExp.id}/conclusions`,
        {
          method: "POST",
          headers: auth(seeded.token),
          body: JSON.stringify({
            decision: "rollback",
            variant_key: "treatment",
            reason: "指标退化",
            human_confirmed: true,
          }),
        },
      );
      expect(rollback.status).toBe(201);
      const rolledBackCluster = await api.db.get<{ status: string }>(
        "SELECT status FROM case_clusters WHERE id = 'clu_rollback'",
      );
      expect(rolledBackCluster?.status).toBe("attributed");
      const rolledBackRelease = await api.db.get<{ status: string }>(
        "SELECT status FROM rule_releases WHERE ruleset_version = 'rp-main-v1'",
      );
      expect(rolledBackRelease?.status).toBe("rolled_back");
      const history = await api.db.all<{ payload_json: string }>(
        "SELECT payload_json FROM case_history_events WHERE cluster_id = 'clu_rollback'",
      );
      expect(history.some((row) => row.payload_json.includes("rollback"))).toBe(true);

      // Cross-project cluster rejected on conclusion.
      const crossConclusion = await api.app.request(
        `/v1/experiments/experiments/${experiment.id}/conclusions`,
        {
          method: "POST",
          headers: auth(seeded.token),
          body: JSON.stringify({
            decision: "rollback",
            reason: "测试",
            human_confirmed: true,
            cluster_ids: ["clu_other"],
          }),
        },
      );
      expect(crossConclusion.status).toBe(400);
      expect(((await crossConclusion.json()) as { error: string }).error).toBe(
        "cross_project_operation_forbidden",
      );
    } finally {
      await api.close();
    }
  });
});
