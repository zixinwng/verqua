import { beforeEach, describe, expect, it } from "vitest";
import type { LlmClient, PlatformDatabase } from "@verqua/platform";
import { createEvalRoutes } from "../src/index.js";
import { generatePersonaDrafts } from "../src/personas.js";
import {
  OTHER_TENANT_ID,
  SESSION_SECRET,
  TENANT_ID,
  createEvalTestDb,
  seedEvalPlatformProject,
  seedEvalTenant,
} from "./helpers.js";

const PROJECT_ID = "proj_persona_test";

describe("eval personas library", () => {
  let db: PlatformDatabase;
  let token: string;
  let app: ReturnType<typeof createEvalRoutes>;

  beforeEach(async () => {
    db = await createEvalTestDb();
    const seeded = await seedEvalTenant(db);
    token = seeded.token;
    await seedEvalPlatformProject(db, { projectId: PROJECT_ID });
    app = createEvalRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      sampleTelemetryProfiles: async (_tenantId, _projectId, opts) =>
        opts.cohort === "active" ? [] : [
          {
            user_id_hash: "a".repeat(64),
            cohort: opts.cohort ?? "warm",
            profile: {
              source: "telemetry_builtin",
              preferred_brands: [{ key: "Asics", weight: 1 }],
              preferred_categories: [{ key: "running_shoes", weight: 0.8 }],
              price_band: { min: 400, max: 800, median: 600 },
              tags: [],
            },
          },
        ],
    });
  });

  const headers = () => ({
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  });

  it("supports manual CRUD with sanitized weights and PII-stripped custom fields", async () => {
    const createRes = await app.request(`/projects/${PROJECT_ID}/personas`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        name: "跑者画像A",
        cohort: "warm",
        description: "测试",
        profile: {
          preferred_brands: [{ key: "Asics", weight: 5 }],
          preferred_categories: [{ key: "running_shoes", weight: 0.7 }],
          price_band: { min: 400, max: 800, median: 600 },
          custom_features: { vip: 1, phone: "13800000000" },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { item: { id: string; profile: Record<string, unknown>; source: string } }).item;
    expect(created.source).toBe("manual");
    expect(created.profile.preferred_brands).toEqual([{ key: "Asics", weight: 1 }]);
    expect(JSON.stringify(created.profile)).not.toContain("13800000000");

    const listRes = await app.request(`/projects/${PROJECT_ID}/personas`, { headers: headers() });
    expect(((await listRes.json()) as { items: unknown[] }).items.length).toBe(1);

    const patchRes = await app.request(`/personas/${created.id}`, {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ name: "跑者画像B", cohort: "active" }),
    });
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as { item: { name: string; cohort: string } }).item).toMatchObject({
      name: "跑者画像B",
      cohort: "active",
    });

    const delRes = await app.request(`/personas/${created.id}`, { method: "DELETE", headers: headers() });
    expect(delRes.status).toBe(200);
    const afterList = await app.request(`/projects/${PROJECT_ID}/personas`, { headers: headers() });
    expect(((await afterList.json()) as { items: unknown[] }).items.length).toBe(0);
  });

  it("generates 5-10 template personas when no real LLM is configured, and samples telemetry profiles", async () => {
    const genRes = await app.request(`/projects/${PROJECT_ID}/personas/generate`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ count: 8 }),
    });
    expect(genRes.status).toBe(200);
    const genBody = (await genRes.json()) as { items: Array<{ source: string; name: string; profile: { preferred_brands: unknown[] } }> };
    expect(genBody.items.length).toBeGreaterThanOrEqual(5);
    expect(genBody.items.length).toBeLessThanOrEqual(10);
    expect(genBody.items.every((p) => p.source === "ai_generated")).toBe(true);
    expect(new Set(genBody.items.map((p) => p.name)).size).toBe(genBody.items.length);

    const sampleRes = await app.request(`/projects/${PROJECT_ID}/personas/sample`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ cohort: "warm", limit: 3 }),
    });
    expect(sampleRes.status).toBe(200);
    const sampleBody = (await sampleRes.json()) as { items: Array<{ source: string; cohort: string }> };
    expect(sampleBody.items.length).toBe(1);
    expect(sampleBody.items[0]).toMatchObject({ source: "telemetry_sampled", cohort: "warm" });

    const emptySample = await app.request(`/projects/${PROJECT_ID}/personas/sample`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ cohort: "active" }),
    });
    expect(emptySample.status).toBe(200);
    expect(((await emptySample.json()) as { count: number }).count).toBe(0);
  });

  it("rejects cross-tenant access to personas", async () => {
    const created = (await (
      await app.request(`/projects/${PROJECT_ID}/personas`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ name: "租户A画像" }),
      })
    ).json()) as { item: { id: string } };

    const otherSeeded = await seedEvalTenant(db, {
      tenantId: OTHER_TENANT_ID,
      ownerId: "usr_other_persona",
    });
    const otherHeaders = { authorization: `Bearer ${otherSeeded.token}` };
    const crossPatch = await app.request(`/personas/${created.item.id}`, {
      method: "PATCH",
      headers: { ...otherHeaders, "content-type": "application/json" },
      body: JSON.stringify({ name: "hack" }),
    });
    expect([403, 404]).toContain(crossPatch.status);
    expect(TENANT_ID).not.toBe(OTHER_TENANT_ID);
  });

  it("generatePersonaDrafts parses real LLM structured personas and falls back on error", async () => {
    const fakeClient = {
      provider: "openai_compatible",
      model: "fake",
      async generateStructured() {
        return {
          data: {
            personas: Array.from({ length: 6 }, (_, i) => ({
              name: `AI Persona ${i + 1}`,
              description: "LLM generated",
              cohort: i % 2 === 0 ? "active" : "cold_start",
              profile: {
                preferred_brands: [{ key: `Brand${i}`, weight: 0.9 }],
                preferred_categories: [],
              },
              realtime_events: [],
            })),
          },
        };
      },
    } as unknown as LlmClient;

    const drafts = await generatePersonaDrafts(
      { categories: ["running_shoes"], hotQueries: ["跑鞋"] },
      { count: 6, llmClient: fakeClient },
    );
    expect(drafts.length).toBe(6);
    expect(drafts[0]?.name).toBe("AI Persona 1");

    const failingClient = {
      ...fakeClient,
      async generateStructured() {
        throw new Error("LLM timeout");
      },
    } as unknown as LlmClient;
    const fallback = await generatePersonaDrafts(
      { categories: ["coffee"], hotQueries: ["咖啡豆"] },
      { count: 7, llmClient: failingClient },
    );
    expect(fallback.length).toBe(7);
  });
});
