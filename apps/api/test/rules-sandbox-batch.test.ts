import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET, seedTenant } from "./helpers.js";

describe("apps/api sandbox batch resolver wiring", () => {
  it("resolves real clusters and query sets for batch preview and handoff", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const at = "2026-12-15T00:00:00.000Z";
      await api.db.run(
        `INSERT INTO connectors
          (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
         VALUES (?, ?, 'Demo Batch', 'demo', '{}', NULL, 0, ?, ?)`,
        ["con_batch", seeded.tenantId, at, at],
      );
      await api.db.run(
        `INSERT INTO projects
          (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
           field_mapping_json, status, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ["proj_batch", seeded.tenantId, "batch", "Batch Project", null, "con_batch", null, "{}", "active", true, at, at],
      );
      await api.db.run(
        `INSERT INTO case_clusters
          (id, tenant_id, project_id, cluster_key, title, status, signal_bucket, affected_pv, case_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'open', 'zero_result', ?, ?, ?, ?)`,
        ["clu_batch", seeded.tenantId, "proj_batch", "k-batch", "耳机问题簇", 1200, 2, at, at],
      );
      for (const [id, query, pv] of [
        ["case_b1", "耳机", 800],
        ["case_b2", "蓝牙耳机", 400],
      ] as const) {
        await api.db.run(
          `INSERT INTO case_items
            (id, tenant_id, project_id, query, query_hash, source, status, severity, signal_type,
             affected_pv, occurrence_count, recurrence_count, created_at, updated_at, cluster_id)
           VALUES (?, ?, ?, ?, ?, 'manual', 'new', 'medium', 'zero_result', ?, 1, 0, ?, ?, ?)`,
          [id, seeded.tenantId, "proj_batch", query, `hash-${id}`, pv, at, at, "clu_batch"],
        );
      }

      const ruleset = await api.services.rules.createRuleset(seeded.tenantId, {
        project_id: "proj_batch",
        slug: "main",
        name: "主规则集",
      });
      await api.services.rules.addRule(seeded.tenantId, ruleset.id, {
        type: "rewrite",
        match: { mode: "contains", pattern: "耳机" },
        priority: 100,
        payload: { target_query: "降噪耳机" },
      });

      const qsRes = await api.app.request("/api/platform/query-sets", {
        method: "POST",
        headers: {
          authorization: `Bearer ${seeded.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          project_id: "proj_batch",
          name: "批量集合",
          slug: "batch-set",
          queries: ["耳机", "蓝牙耳机"],
        }),
      });
      expect(qsRes.status).toBe(201);
      const qsBody = (await qsRes.json()) as { item: { id: string } };

      const clusterRes = await api.app.request("/api/rules/sandbox/batch-preview", {
        method: "POST",
        headers: {
          authorization: `Bearer ${seeded.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          project_id: "proj_batch",
          cluster_id: "clu_batch",
          ruleset_id: ruleset.id,
          top_k: 5,
        }),
      });
      if (clusterRes.status !== 200) {
        throw new Error(`batch preview failed: ${clusterRes.status} ${await clusterRes.clone().text()}`);
      }
      expect(clusterRes.status).toBe(200);
      const clusterBody = (await clusterRes.json()) as {
        source: { type: string; id: string; title: string; query_count: number };
        queries: Array<{ query: string; applied_rules: Array<{ ruleset_slug: string }> }>;
      };
      expect(clusterBody.source).toMatchObject({
        type: "cluster",
        id: "clu_batch",
        title: "耳机问题簇",
        query_count: 2,
      });
      expect(clusterBody.queries.map((entry) => entry.query)).toEqual(["耳机", "蓝牙耳机"]);
      expect(clusterBody.queries[0]!.applied_rules[0]!.ruleset_slug).toBe("main");

      const querySetRes = await api.app.request("/api/rules/sandbox/batch-preview", {
        method: "POST",
        headers: {
          authorization: `Bearer ${seeded.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          project_id: "proj_batch",
          query_set_id: qsBody.item.id,
          ruleset_id: ruleset.id,
          limit: 1,
        }),
      });
      expect(querySetRes.status).toBe(200);
      const querySetBody = (await querySetRes.json()) as {
        source: { type: string; name: string; query_count: number };
        queries: Array<{ query: string }>;
      };
      expect(querySetBody.source).toMatchObject({
        type: "query_set",
        name: "批量集合",
        query_count: 1,
      });
      expect(querySetBody.queries).toHaveLength(1);
      expect(["耳机", "蓝牙耳机"]).toContain(querySetBody.queries[0]!.query);

      const handoffRes = await api.app.request("/api/rules/sandbox/release", {
        method: "POST",
        headers: {
          authorization: `Bearer ${seeded.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          project_id: "proj_batch",
          cluster_id: "clu_batch",
          ruleset_id: ruleset.id,
        }),
      });
      expect(handoffRes.status).toBe(200);
      const handoff = (await handoffRes.json()) as {
        release: { ruleset_version: string; status: string; preview_snapshot: { source: { cluster_id: string } } };
        source: { cluster_id: string; query_count: number };
      };
      expect(handoff.release.status).toBe("pending_gate");
      expect(handoff.release.ruleset_version).toMatch(/^rp-batch-main-v1$/);
      expect(handoff.release.preview_snapshot.source.cluster_id).toBe("clu_batch");
      expect(handoff.source).toMatchObject({ cluster_id: "clu_batch", query_count: 2 });

      const policyRes = await api.app.request(`/api/platform/projects/proj_batch`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${seeded.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ approval_policy: { mode: "self_review" } }),
      });
      expect(policyRes.status).toBe(200);
      const projectBody = (await policyRes.json()) as {
        item: { approval_policy: { mode: string } };
      };
      expect(projectBody.item.approval_policy).toEqual({ mode: "self_review" });
    } finally {
      await api.close();
    }
  });
});
