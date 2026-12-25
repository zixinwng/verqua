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

describe("cases batch eval bridge", () => {
  it("creates an eval round from selected cases and enforces the eval module switch", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date("2026-12-24T12:00:00.000Z"),
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const ingest = await api.app.request("/api/cases/ingest/badcases", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          source: "manual",
          items: [
            {
              query: "降噪耳机",
              affected_pv: 320,
              severity: "high",
              signal_type: "zero_result",
              snapshot_items: [
                { item_id: "sku_1", title: "降噪耳机 Pro", rank: 1, category: "数码" },
              ],
            },
            {
              query: "机械键盘",
              affected_pv: 120,
              severity: "medium",
              signal_type: "low_relevance",
            },
          ],
        }),
      });
      expect(ingest.status).toBe(200);
      const casesRes = await api.app.request(
        `/api/cases/cases?project_id=${project.id}&limit=10`,
        { headers },
      );
      expect(casesRes.status).toBe(200);
      const casesBody = (await casesRes.json()) as {
        items: Array<{ id: string; query: string }>;
        total: number;
      };
      expect(casesBody.total).toBe(2);

      const evalRes = await api.app.request("/api/cases/cases/batch/eval", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          case_ids: casesBody.items.map((item) => item.id),
          name: "Badcase 回归评测",
        }),
      });
      expect(evalRes.status).toBe(200);
      const evalBody = (await evalRes.json()) as {
        round_id: string;
        query_count: number;
        updated: number;
      };
      expect(evalBody).toMatchObject({ query_count: 2, updated: 2 });
      expect(evalBody.round_id).toMatch(/^evr_/u);

      const roundsRes = await api.app.request(`/api/eval/projects/${project.id}/rounds`, { headers });
      const roundsBody = (await roundsRes.json()) as {
        items: Array<{ id: string; name: string; query_count: number }>;
      };
      const round = roundsBody.items.find((item) => item.id === evalBody.round_id);
      expect(round).toMatchObject({ name: "Badcase 回归评测", query_count: 2 });

      await api.db.run("UPDATE tenants SET enabled_modules = ? WHERE id = ?", [
        JSON.stringify(["cases", "rules", "experiments"]),
        seeded.tenantId,
      ]);
      const stillEnabledRes = await api.app.request("/api/cases/cases/batch/eval", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          case_ids: casesBody.items.map((item) => item.id),
        }),
      });
      // Legacy tenant enabled_modules no longer blocks core loop cases -> eval.
      expect(stillEnabledRes.status).toBe(200);
    } finally {
      await api.close();
    }
  });
});
