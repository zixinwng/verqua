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

describe("auto badcase diagnosis API", () => {
  it("pulls live snapshot and telemetry metrics into an auto-created badcase", async () => {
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
        events: Array.from({ length: 5 }, (_, index) => ({
          event_id: `evt_auto_${index}`,
          event_name: "search",
          occurred_at: "2026-12-23T10:00:00.000Z",
          unit_id: "u1",
          query: "蓝牙耳机",
          result_count: 5,
        })),
      });

      const response = await api.app.request(
        "/api/cases/auto-diagnose",
        {
          method: "POST",
          headers,
          body: JSON.stringify({ project_id: project.id, query: "蓝牙耳机" }),
        },
      );
      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        case: {
          id: string;
          query: string;
          affected_pv: number;
          snapshot_items: unknown[];
          metadata: {
            auto_diagnosed: boolean;
            metrics: {
              known: boolean;
              pv: number;
              clicks: number;
              ctr: number;
              sources: string[];
            };
            diagnosis_context: {
              connector: { name: string; type: string };
              env: string;
              result_count: number;
            };
          };
        };
        analysis: { source: string; fallback: boolean };
        evidence: { metrics: { known: boolean } };
      };
      expect(body.case).toMatchObject({
        query: "蓝牙耳机",
        affected_pv: 5,
        metadata: {
          auto_diagnosed: true,
          metrics: {
            known: true,
            pv: 5,
            clicks: 0,
            ctr: 0,
            sources: ["embedded"],
          },
          diagnosis_context: {
            connector: { name: "Demo", type: "demo" },
            env: "primary",
          },
        },
      });
      expect(Array.isArray(body.case.snapshot_items)).toBe(true);
      expect(body.case.snapshot_items.length).toBeGreaterThan(0);
      expect(body.analysis).toMatchObject({ source: "heuristic", fallback: true });
      expect(body.evidence.metrics.known).toBe(true);

      const stored = await api.app.request(`/api/cases/cases/${body.case.id}`, {
        headers: { authorization: `Bearer ${seeded.token}` },
      });
      expect(stored.status).toBe(200);
      expect(await stored.json()).toMatchObject({
        id: body.case.id,
        affected_pv: 5,
      });
    } finally {
      await api.close();
    }
  });

  it("keeps telemetry unknown explicit when no metrics exist", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date("2026-12-24T12:00:00.000Z"),
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const response = await api.app.request(
        "/api/cases/auto-diagnose",
        {
          method: "POST",
          headers,
          body: JSON.stringify({ project_id: project.id, query: "完全没有指标的查询" }),
        },
      );
      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        case: {
          affected_pv: number;
          metadata: { metrics: { known: boolean; reason: string } };
        };
        analysis: { source: string; fallback: boolean };
      };
      expect(body.case.affected_pv).toBe(0);
      expect(body.case.metadata.metrics).toMatchObject({
        known: false,
        reason: "no_data",
      });
      expect(body.analysis.source).toBe("heuristic");
    } finally {
      await api.close();
    }
  });
});
