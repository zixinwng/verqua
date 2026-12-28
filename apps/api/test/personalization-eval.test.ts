import { describe, expect, it } from "vitest";
import { ingestTelemetryEvents } from "@verqua/telemetry";
import { createApi } from "../src/index.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET, seedTenant } from "./helpers.js";

async function setup() {
  const api = await createApi({
    sqlite: ":memory:",
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
  });
  const seeded = await seedTenant(api.db);
  const headers = {
    authorization: `Bearer ${seeded.token}`,
    "content-type": "application/json",
  };
  const connRes = await api.app.request("/api/platform/connectors", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Demo", type: "demo", config: { mode: "in-process" }, is_default: true }),
  });
  const connector = ((await connRes.json()) as { item: { id: string } }).item;
  const projRes = await api.app.request("/api/platform/projects", {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Pers Eval",
      slug: "pers-eval",
      is_default: true,
      primary_connector_id: connector.id,
    }),
  });
  const project = ((await projRes.json()) as { item: { id: string } }).item;
  return { api, headers, project };
}

describe("Query × Persona end-to-end API integration", () => {
  it("samples personas from real telemetry profiles, creates Query × Persona round and computes dual metrics", async () => {
    const { api, headers, project } = await setup();

    // Seed telemetry user profiles for warm/active users so sampling has data
    const events = [0, 1, 2, 3].map((i) => ({
      event_id: `pe-seed-${i}`,
      event_name: "click",
      occurred_at: new Date().toISOString(),
      unit_id: `pers-eval-user-${i}`,
      item_id: `sku_${i}`,
      props: { brand: i % 2 === 0 ? "Sony" : "Asics", category: "耳机", price: 500 + i * 100 },
    }));
    await ingestTelemetryEvents({ db: api.db }, {
      tenantId: project.tenant_id,
      projectId: project.id,
      body: { events },
    });

    const sampleRes = await api.app.request(`/api/eval/projects/${project.id}/personas/sample`, {
      method: "POST",
      headers,
      body: JSON.stringify({ limit: 3 }),
    });
    expect(sampleRes.status).toBe(200);
    const sampled = ((await sampleRes.json()) as { items: Array<{ id: string; source: string; name: string }>; count: number }).items;
    expect(sampled.length).toBeGreaterThan(0);
    expect(sampled.every((p) => p.source === "telemetry_sampled")).toBe(true);

    // Also create two manual personas with known preferences for deterministic brand queries
    const manual1 = await (
      await api.app.request(`/api/eval/projects/${project.id}/personas`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Sony 偏好画像",
          cohort: "active",
          profile: { preferred_brands: [{ key: "Sony", weight: 1 }], preferred_categories: [] },
        }),
      })
    ).json() as { item: { id: string } };
    const manual2 = await (
      await api.app.request(`/api/eval/projects/${project.id}/personas`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Bose 偏好画像",
          cohort: "active",
          profile: { preferred_brands: [{ key: "Bose", weight: 1 }], preferred_categories: [] },
        }),
      })
    ).json() as { item: { id: string } };

    const roundRes = await api.app.request(`/api/eval/projects/${project.id}/rounds`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Persona 双维评测",
        source_mode: "connector",
        eval_mode: "persona",
        persona_ids: [manual1.item.id, manual2.item.id],
        queries: ["耳机", "降噪耳机"],
        top_k: 5,
      }),
    });
    expect(roundRes.status).toBe(201);
    const detail = (await roundRes.json()) as {
      round: { id: string };
      eval_mode?: string;
      personas?: Array<{ id: string; name: string }>;
      queries: Array<{ id: string; items: Array<{ id: string; item_row_id?: string; persona_id: string; item_id: string; rank: number }> }>;
    };
    expect(detail.eval_mode).toBe("persona");
    expect(detail.personas?.length).toBe(2);
    const allItems = detail.queries.flatMap((q) => q.items);
    expect(allItems.length).toBeGreaterThan(0);
    expect(new Set(allItems.map((i) => i.persona_id)).size).toBe(2);

    // Submit dual judgments on first few items with known relevance scores
    for (let idx = 0; idx < Math.min(6, allItems.length); idx += 1) {
      const item = allItems[idx]!;
      const jRes = await api.app.request("/api/eval/judgments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          round_id: detail.round.id,
          item_row_id: item.id,
          grade: item.rank === 1 ? 3 : idx % 3 === 0 ? 0 : 2,
          personalization_fit: idx % 3,
          reason: "标注测试",
        }),
      });
      expect(jRes.status).toBe(201);
      expect(((await jRes.json()) as { personalization_fit: number }).personalization_fit).toBe(idx % 3);
    }

    const metricsRes = await api.app.request(`/api/eval/rounds/${detail.round.id}/personalization-metrics`, {
      headers,
    });
    expect(metricsRes.status).toBe(200);
    const metrics = (await metricsRes.json()) as {
      known: boolean;
      ndcg_personalized_at_10: number | null;
      relevance_floor_violation_rate: number | null;
      pair_count: number;
    };
    expect(metrics.known).toBe(true);
    expect(metrics.ndcg_personalized_at_10).not.toBeNull();
    expect(metrics.relevance_floor_violation_rate).not.toBeNull();

    // Round detail also carries personalization_metrics
    const detailRes = await api.app.request(`/api/eval/rounds/${detail.round.id}`, { headers });
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as { personalization_metrics?: { known: boolean } };
    expect(detailBody.personalization_metrics?.known).toBe(true);
  });
});
