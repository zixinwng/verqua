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

describe("cases overview API with telemetry metrics", () => {
  it("uses live telemetry PV for tracked queries and stored PV fallback otherwise", async () => {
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
        events: Array.from({ length: 7 }, (_, index) => ({
          event_id: `evt_ov_${index}`,
          event_name: "search",
          occurred_at: "2026-12-23T10:00:00.000Z",
          unit_id: "u1",
          query: "降噪耳机",
          result_count: 5,
        })),
      });
      const ingest = await api.app.request("/api/cases/ingest/badcases", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          source: "manual",
          items: [
            {
              query: "降噪耳机",
              affected_pv: 500,
              severity: "high",
              signal_type: "low_relevance",
            },
            {
              query: "无遥测查询",
              affected_pv: 100,
              severity: "medium",
              signal_type: "zero_result",
            },
          ],
        }),
      });
      expect(ingest.status).toBe(200);

      const response = await api.app.request(
        `/api/cases/overview?project_id=${project.id}&days=7`,
        { headers: { authorization: `Bearer ${seeded.token}` } },
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        window: { days: number };
        kpis: {
          active_clusters: number;
          total_badcases: number;
          active_pv: number;
          live_metrics_clusters: number;
        };
        top_clusters: Array<{
          cluster_id: string;
          pv: number;
          pv_source: string;
          severity: string;
          representative_queries: Array<{ query: string }>;
          metrics: { known: boolean; pv: number | null; sources: string[] };
        }>;
        type_distribution: Array<{ signal_bucket: string; pv: number }>;
      };
      expect(body.window.days).toBe(7);
      expect(body.kpis).toMatchObject({
        active_clusters: 2,
        total_badcases: 2,
        active_pv: 107,
        live_metrics_clusters: 1,
      });
      const live = body.top_clusters.find((cluster) =>
        cluster.representative_queries.some((item) => item.query === "降噪耳机"),
      )!;
      expect(live).toMatchObject({
        pv: 7,
        pv_source: "live",
        severity: "high",
        metrics: { known: true, pv: 7, sources: ["embedded"] },
      });
      const stored = body.top_clusters.find((cluster) =>
        cluster.representative_queries.some((item) => item.query === "无遥测查询"),
      )!;
      expect(stored).toMatchObject({
        pv: 100,
        pv_source: "stored",
        severity: "medium",
        metrics: { known: false, pv: null },
      });
      expect(body.type_distribution.map((entry) => entry.signal_bucket).sort()).toEqual(
        ["low_relevance", "zero_result"],
      );
    } finally {
      await api.close();
    }
  });
});
