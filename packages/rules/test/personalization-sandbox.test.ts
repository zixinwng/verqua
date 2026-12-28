import { beforeEach, describe, expect, it } from "vitest";
import type { SearchAdapter } from "@verqua/runtime";
import { createRulesRoutes, RulesService } from "../src/index.js";
import { applyPersonalizationToPipeline } from "../src/sandbox-personalization.js";
import { DEFAULT_PIPELINE } from "@verqua/runtime";
import { PROJECT_ID, TEST_SESSION_SECRET, sessionToken, setupRulesDb } from "./helpers.js";

function shoesAdapter(): SearchAdapter {
  const items = [
    { item_id: "nike_1", title: "Nike Pegasus", brand: "Nike", category: "running_shoes", price: 600, score: 100 },
    { item_id: "asics_1", title: "Asics Gel Kayano", brand: "Asics", category: "running_shoes", price: 700, score: 90 },
    { item_id: "adidas_1", title: "Adidas Ultraboost", brand: "Adidas", category: "running_shoes", price: 800, score: 80 },
  ];
  return {
    capabilities: {},
    async search(request) {
      const q = request.query.toLowerCase();
      const filtered = q.includes("跑鞋") || q.includes("shoe")
        ? items
        : items.filter((i) => i.title.toLowerCase().includes(q));
      return {
        total: filtered.length,
        took_ms: 1,
        items: filtered.map((i) => ({
          item_id: i.item_id,
          title: i.title,
          score: i.score,
          brand: i.brand,
          category: i.category,
          shop_id: "shop_1",
          price: i.price,
          image_url: null,
          attributes: {},
          raw: {},
        })),
      };
    },
  };
}

describe("sandbox personalization", () => {
  const authHeaders = { authorization: `Bearer ${sessionToken()}` };

  it("registers builtin_lightweight in pipeline catalog rerank providers", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET });
    const res = await app.request("/pipeline/catalog", { headers: authHeaders });
    const body = (await res.json()) as { provider_slots: Array<{ kind: string; builtin: string[] }> };
    const rerank = body.provider_slots.find((s) => s.kind === "rerank");
    expect(rerank?.builtin).toContain("builtin_lightweight");
  });

  it("applyPersonalizationToPipeline inserts builtin_lightweight before finalize hook", () => {
    const next = applyPersonalizationToPipeline(DEFAULT_PIPELINE, {
      personalization_mode: "builtin_lightweight",
      blend_weight: 0.35,
    });
    const ids = next.stages.map((s) => s.stage_id);
    const stage = next.stages.find((s) => s.stage_id === "personalize");
    expect(stage).toMatchObject({ kind: "rerank", provider: "builtin_lightweight" });
    expect(stage?.config?.personalization_mode).toBe("builtin_lightweight");
    expect(ids.indexOf("personalize")).toBeGreaterThan(ids.indexOf("baseline_rank"));
    expect(ids.indexOf("personalize")).toBeLessThan(ids.indexOf("finalize_rules"));
  });

  it("sandbox preview forwards user_context and personalization override into engine traces", async () => {
    const db = await setupRulesDb();
    const service = new RulesService({ db, adapter: shoesAdapter() });
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET, service });
    const res = await app.request("/sandbox/preview", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        project_id: PROJECT_ID,
        query: "跑鞋",
        rules: [],
        top_k: 10,
        user_context: {
          cohort: "active",
          profile: {
            source: "request_inline",
            preferred_brands: [{ key: "Asics", weight: 1 }],
            preferred_categories: [],
            tags: [],
          },
        },
        personalization: {
          personalization_mode: "builtin_lightweight",
          blend_weight: 0.65,
          exact_intent_guard: false,
        },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: {
        items: Array<{ item_id: string }>;
        stage_traces: Array<{ stage_id: string; personalization_items?: Array<{ item_id: string; rank_delta: number }> }>;
      };
    };
    expect(body.result.items[0]?.item_id).toBe("asics_1");
    const pTrace = body.result.stage_traces.find((t) => t.stage_id === "personalize");
    expect(pTrace?.personalization_items?.length).toBe(3);
  });

  it("compares anonymous baseline against multiple personas and supports hash replay", async () => {
    const db = await setupRulesDb();
    const service = new RulesService({ db, adapter: shoesAdapter() });
    const app = createRulesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      loadSandboxUserProfile: async (_tenantId, _projectId, userIdHash) =>
        userIdHash === "u_replay_hash"
          ? {
              profile: {
                source: "telemetry_builtin",
                cohort: "warm",
                interaction_count: 5,
                preferred_brands: [{ key: "Adidas", weight: 1 }],
                preferred_categories: [],
                tags: [],
              },
              realtime_events: [],
            }
          : null,
    });
    const res = await app.request("/sandbox/personalization-compare", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        project_id: PROJECT_ID,
        query: "跑鞋",
        mode: "personas",
        top_k: 3,
        personalization: { blend_weight: 0.7, exact_intent_guard: false },
        personas: [
          {
            name: "Asics Fan",
            profile: {
              source: "request_inline",
              preferred_brands: [{ key: "Asics", weight: 1 }],
              preferred_categories: [],
              tags: [],
            },
            cohort: "active",
          },
          { name: "Replay Adidas", user_id_hash: "u_replay_hash" },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      baseline_key: string;
      columns: Array<{
        key: string;
        items: Array<{ item_id: string }>;
        personalization_items: Array<{ item_id: string; rank_delta: number }>;
        profile_status?: string;
      }>;
    };
    expect(body.baseline_key).toBe("anonymous");
    expect(body.columns.length).toBe(3);
    expect(body.columns[0]?.key).toBe("anonymous");
    expect(body.columns[0]?.personalization_items).toEqual([]);
    expect(body.columns[1]?.items[0]?.item_id).toBe("asics_1");
    expect(body.columns[1]?.profile_status).toBe("hit");
    expect(body.columns[2]?.items[0]?.item_id).toBe("adidas_1");

    // >4 personas rejected with 422
    const tooMany = await app.request("/sandbox/personalization-compare", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        project_id: PROJECT_ID,
        query: "跑鞋",
        mode: "personas",
        personas: Array.from({ length: 5 }, () => ({ name: "p" })),
      }),
    });
    expect(tooMany.status).toBe(422);
  });

  it("compares baseline vs candidate strategy under the same persona", async () => {
    const db = await setupRulesDb();
    const service = new RulesService({ db, adapter: shoesAdapter() });
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET, service });
    const res = await app.request("/sandbox/personalization-compare", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        project_id: PROJECT_ID,
        query: "跑鞋",
        mode: "strategy",
        user_context: {
          cohort: "active",
          profile: {
            source: "request_inline",
            preferred_brands: [{ key: "Asics", weight: 1 }],
            preferred_categories: [],
            tags: [],
          },
        },
        personalization: { personalization_mode: "builtin_lightweight", blend_weight: 0.7, exact_intent_guard: false },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      baseline_key: string;
      columns: Array<{ key: string; items: Array<{ item_id: string }>; personalization_items: unknown[] }>;
    };
    expect(body.columns.map((c) => c.key)).toEqual(["baseline", "candidate"]);
    expect(body.columns[0]?.items[0]?.item_id).toBe("nike_1");
    expect(body.columns[0]?.personalization_items).toEqual([]);
    expect(body.columns[1]?.items[0]?.item_id).toBe("asics_1");
  });

  it("serves personalization delivery config and builtin profile endpoints with ETag", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      deliveryPersonalizationConfig: async (_tenantId, projectId) => ({
        config: {
          project_id: projectId ?? PROJECT_ID,
          enabled: true,
          profile_merge_mode: "merge",
          builtin_enabled: true,
          builtin_fallback: true,
          version: "pv_123",
          providers: [],
        },
        etag: '"pv_123"',
      }),
      deliveryUserProfile: async (_tenantId, _projectId, userIdHash) => ({
        user_id_hash: userIdHash,
        known: true,
        updated_at: "2026-12-23T00:00:00.000Z",
        profile: {
          source: "telemetry_builtin",
          preferred_brands: [{ key: "Asics", weight: 1 }],
          preferred_categories: [],
          tags: [],
        },
      }),
    });
    const res1 = await app.request(
      `/delivery/personalization/active?project_id=${PROJECT_ID}`,
      { headers: authHeaders },
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get("etag")).toBe('"pv_123"');
    const json1 = (await res1.json()) as { config: { version: string } };
    expect(json1.config.version).toBe("pv_123");
    const notMod = await app.request(
      `/delivery/personalization/active?project_id=${PROJECT_ID}`,
      { headers: { ...authHeaders, "if-none-match": '"pv_123"' } },
    );
    expect(notMod.status).toBe(304);

    const res2 = await app.request(
      `/delivery/personalization/profile?project_id=${PROJECT_ID}&user_id_hash=h_123`,
      { headers: authHeaders },
    );
    expect(res2.status).toBe(200);
    const json2 = (await res2.json()) as { user_id_hash: string; known: boolean; profile: { source: string } };
    expect(json2.user_id_hash).toBe("h_123");
    expect(json2.known).toBe(true);
    expect(json2.profile.source).toBe("telemetry_builtin");
  });

  it("personalization-compare models mode returns generic, external and builtin tracks", async () => {
    const db = await setupRulesDb();
    const service = new RulesService({ db, adapter: shoesAdapter() });
    const app = createRulesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      resolveRankingProviders: async () => ({
        rerank: {
          ext_pers: {
            async rerank(input: { candidates: Array<{ item_id: string; score: number }> }) {
              const sorted = [...input.candidates].sort((a, b) =>
                a.item_id === "adidas_1" ? -1 : b.item_id === "adidas_1" ? 1 : 0,
              );
              return { order: sorted.map((c, idx) => ({ item_id: c.item_id, score: 100 - idx })) };
            },
          },
        },
      }),
    });

    const missingSlug = await app.request("/sandbox/personalization-compare", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ project_id: PROJECT_ID, query: "跑鞋", mode: "models" }),
    });
    expect(missingSlug.status).toBe(422);

    const res = await app.request("/sandbox/personalization-compare", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        project_id: PROJECT_ID,
        query: "跑鞋",
        mode: "models",
        top_k: 3,
        external_endpoint_slug: "ext_pers",
        user_context: {
          cohort: "active",
          profile: {
            source: "request_inline",
            preferred_brands: [{ key: "Asics", weight: 1 }],
            preferred_categories: [{ key: "running_shoes", weight: 0.8 }],
            tags: [],
          },
        },
        personalization: { blend_weight: 1, exact_intent_guard: false },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      mode: string;
      baseline_key: string;
      columns: Array<{
        key: string;
        items: Array<{ item_id: string }>;
        personalization_items: Array<{ item_id: string }>;
      }>;
    };
    expect(body.mode).toBe("models");
    expect(body.baseline_key).toBe("generic");
    expect(body.columns.map((c) => c.key)).toEqual(["generic", "external", "builtin"]);
    const genericIds = body.columns[0]!.items.map((i) => i.item_id);
    expect(genericIds).toEqual(["nike_1", "asics_1", "adidas_1"]);
    expect(body.columns[1]!.items[0]?.item_id).toBe("adidas_1");
    expect(body.columns[1]!.personalization_items.length).toBeGreaterThan(0);
    expect(body.columns[2]!.items[0]?.item_id).toBe("asics_1");
  });

});
