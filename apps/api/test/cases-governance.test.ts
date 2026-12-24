import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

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

describe("cases governance API integration", () => {
  it("scans telemetry anomalies and runs verification, SERP sampling and closure", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date("2026-12-24T12:00:00.000Z"),
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      await api.services.telemetry.ingestEvents(seeded.tenantId, project.id, {
        events: Array.from({ length: 10 }, (_, index) => ({
          event_id: `evt_scan_${index}`,
          event_name: "search",
          occurred_at: "2026-12-23T10:00:00.000Z",
          unit_id: "u1",
          query: "蓝牙耳机",
          result_count: 0,
          props: index < 3 ? { rewritten: true } : undefined,
        })),
      });

      const scanRes = await api.app.request("/api/cases/scan/telemetry", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          days: 7,
          min_pv: 10,
          thresholds: { zero_result_rate: 0.3, high_rewrite_rate: 0.2 },
        }),
      });
      expect(scanRes.status).toBe(200);
      const scanBody = (await scanRes.json()) as {
        ingested: number;
        scan_key: string;
        candidates: Array<{ query: string; rewrite_rate: number; anomaly_flags: Array<{ code: string }> }>;
      };
      expect(scanBody.ingested).toBe(1);
      expect(scanBody.candidates[0]).toMatchObject({
        query: "蓝牙耳机",
        rewrite_rate: 0.3,
      });
      expect(scanBody.candidates[0]!.anomaly_flags.map((flag) => flag.code)).toEqual(
        expect.arrayContaining(["zero_result_rate", "high_rewrite_rate"]),
      );
      const repeatRes = await api.app.request("/api/cases/scan/telemetry", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          days: 7,
          min_pv: 10,
          thresholds: { zero_result_rate: 0.3, high_rewrite_rate: 0.2 },
        }),
      });
      expect(await repeatRes.json()).toMatchObject({
        ingested: 0,
        skipped_duplicates: 1,
        scan_key: scanBody.scan_key,
      });

      const clustersRes = await api.app.request(
        `/api/cases/clusters?project_id=${project.id}`,
        { headers },
      );
      const clustersBody = (await clustersRes.json()) as {
        items: Array<{ cluster_id: string; severity: string }>;
      };
      const clusterId = clustersBody.items[0]!.cluster_id;
      const statusRes = await api.app.request(`/api/cases/clusters/${clusterId}/status`, {
        method: "POST",
        headers,
        body: JSON.stringify({ status: "fixing" }),
      });
      expect(statusRes.status).toBe(200);

      const at = "2026-12-24T00:00:00.000Z";
      await api.db.run(
        `INSERT INTO rule_sets
          (id, tenant_id, project_id, slug, name, active_ruleset_version, next_seq, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ["rs_link", seeded.tenantId, project.id, "main", "主搜核心规则集", "rp-main-search-main-v1", 2, at, at],
      );
      await api.db.run(
        `INSERT INTO rule_releases
          (id, tenant_id, project_id, ruleset_id, ruleset_slug, ruleset_version, seq, target, status, compiled_payload_json, conflict_summary_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'trafficlab', 'active', '{}', '{}', ?)`,
        ["rel_link", seeded.tenantId, project.id, "rs_link", "main", "rp-main-search-main-v1", 1, at],
      );
      await api.db.run(
        "UPDATE case_clusters SET linked_ruleset_version = ?, linked_experiment_id = ? WHERE id = ?",
        ["rp-main-search-main-v1", null, clusterId],
      );

      const verificationRes = await api.app.request(
        `/api/cases/clusters/${clusterId}/verification?days=7`,
        { headers },
      );
      expect(verificationRes.status).toBe(200);
      const verification = (await verificationRes.json()) as {
        linked: {
          ruleset_version: string | null;
          experiment_id: string | null;
          links?: { ruleset_name?: string; ruleset_status?: string };
        };
        metrics: { known: boolean; pv: number | null; sources: string[]; zero_result_rate: number | null };
        trend: Array<{ date: string; known: boolean; pv: number | null }>;
      };
      expect(verification.linked).toMatchObject({
        ruleset_version: "rp-main-search-main-v1",
        links: { ruleset_name: "主搜核心规则集", ruleset_status: "active" },
      });
      expect(verification.metrics).toMatchObject({
        known: true,
        pv: 10,
        sources: ["embedded"],
        zero_result_rate: 1,
      });
      expect(verification.trend.find((day) => day.date === "2026-12-23")).toMatchObject({
        known: true,
        pv: 10,
      });
      expect(verification.trend.find((day) => day.date === "2026-12-22")).toMatchObject({
        known: false,
        pv: null,
      });

      const serpRes = await api.app.request(
        `/api/cases/clusters/${clusterId}/verification/serp`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ env: "primary" }),
        },
      );
      expect(serpRes.status).toBe(200);
      const serp = (await serpRes.json()) as { query: string; snapshot_items: unknown[] };
      expect(serp.query).toBe("蓝牙耳机");
      expect(serp.snapshot_items.length).toBeGreaterThan(0);

      const closureRes = await api.app.request(
        `/api/cases/clusters/${clusterId}/confirm-closure`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ note: "指标恢复，确认闭环" }),
        },
      );
      expect(closureRes.status).toBe(200);
      const closure = (await closureRes.json()) as {
        cluster: { status: string };
        already_closed: boolean;
      };
      expect(closure.cluster.status).toBe("closed");
      expect(closure.already_closed).toBe(false);
      const eventsRes = await api.app.request(`/api/cases/clusters/${clusterId}/events`, {
        headers,
      });
      const eventsBody = (await eventsRes.json()) as {
        items: Array<{ kind: string; payload: Record<string, unknown> }>;
      };
      const snapshot = eventsBody.items.find((event) => event.kind === "snapshot");
      expect(snapshot?.payload).toMatchObject({
        type: "verification_serp_sample",
        query: "蓝牙耳机",
      });
      const closureEvent = eventsBody.items.find(
        (event) => event.payload?.type === "cluster.closure_confirmed",
      );
      expect(closureEvent?.payload).toMatchObject({
        type: "cluster.closure_confirmed",
        note: "指标恢复，确认闭环",
      });
    } finally {
      await api.close();
    }
  });
});
