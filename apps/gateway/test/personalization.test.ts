import { describe, expect, it } from "vitest";
import { sha256Hex } from "@verqua/shared";
import type { SearchAdapter } from "@verqua/runtime";
import { createGateway, loadConfigFromObject } from "../src/index.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function shoeAdapter(): SearchAdapter {
  const items = [
    { item_id: "nike_1", brand: "Nike", category: "running_shoes", score: 100 },
    { item_id: "asics_1", brand: "Asics", category: "running_shoes", score: 90 },
    { item_id: "adidas_1", brand: "Adidas", category: "running_shoes", score: 80 },
  ];
  return {
    async search() {
      return {
        total: items.length,
        took_ms: 1,
        items: items.map((i) => ({
          item_id: i.item_id,
          title: i.item_id,
          brand: i.brand,
          category: i.category,
          shop_id: null,
          price: 600,
          image_url: null,
          score: i.score,
          attributes: {},
          raw: {},
        })),
      };
    },
  };
}

describe("gateway personalization profile hydration", () => {
  it("falls back to builtin telemetry profile on external provider timeout and fails open on control-plane outage", async () => {
    let externalMode: "timeout" | "hit" | "down" = "timeout";
    const userHash = sha256Hex("user-123");

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/pipelines/active")) {
        return json({
          profiles: [
            {
              schema_version: "1.0",
              pipeline_id: "default",
              pipeline_version: "pl-default-v1",
              stages: [
                { stage_id: "recall", kind: "recall", provider: "adapter" },
                { stage_id: "rank", kind: "rank", provider: "baseline" },
                {
                  stage_id: "personalize",
                  kind: "rerank",
                  provider: "builtin_lightweight",
                  failure_policy: "fail_open",
                  config: { personalization_mode: "builtin_lightweight", blend_weight: 0.65, exact_intent_guard: false },
                },
              ],
            },
          ],
          experiment_versions: {},
        });
      }
      if (url.includes("/blocklist/active")) {
        return json({
          schema_version: "2.0",
          blocklist_version: "bl-v1",
          compiled_at: "2026-12-25T00:00:00.000Z",
          blocked_queries: [],
          blocked_items: [],
          blocked_categories: [],
          blocked_shops: [],
        });
      }
      if (url.includes("/rulesets/active")) return json({ error: "none" }, 404);
      if (url.includes("/personalization/active")) {
        if (externalMode === "down") throw new Error("control plane down");
        return json({
          config: {
            project_id: "proj_1",
            enabled: true,
            profile_merge_mode: "merge",
            builtin_enabled: true,
            builtin_fallback: true,
            version: "pers-1",
            providers: [
              {
                id: "pp_ext",
                mode: "external_http",
                endpoint_url: "https://ext-profile.internal/lookup",
                timeout_ms: 20,
                cache_ttl_sec: 60,
                failure_policy: "fail_open",
                status: "active",
              },
            ],
          },
        });
      }
      if (url.includes("/personalization/profile")) {
        return json({
          user_id_hash: userHash,
          known: true,
          updated_at: "2026-12-25T00:00:00.000Z",
          profile: {
            source: "telemetry_builtin",
            cohort: "active",
            interaction_count: 10,
            preferred_brands: [{ key: "Asics", weight: 1 }],
            preferred_categories: [],
            tags: [],
          },
          realtime_events: [],
        });
      }
      if (url === "https://ext-profile.internal/lookup") {
        if (externalMode === "down") return json({ error: "down" }, 500);
        if (externalMode === "timeout") {
          return await new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("too slow")), 500);
            init?.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        return json({
          profile: {
            source: "external_http",
            preferred_brands: [{ key: "Adidas", weight: 1 }],
            preferred_categories: [],
            tags: [],
          },
        });
      }
      return json({ error: "unexpected", url }, 404);
    }) as typeof fetch;

    const { config } = loadConfigFromObject({
      server: { host: "127.0.0.1", port: 8787, internalToken: "test-internal-token" },
      adapter: { type: "demo", mode: "in-process" },
      projectId: "proj_1",
      rulepilot: {
        baseUrl: "https://control.verqua.test",
        deliveryToken: "tok_delivery",
      },
    } as never);

    const gateway = createGateway(config, {
      fetch: fetchImpl,
      adapter: shoeAdapter(),
      startPolling: false,
    });

    // 1. External times out -> builtin telemetry profile from control-plane delivery -> Asics first
    const res1 = await gateway.app.request("/v1/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "跑鞋", top_k: 3, user_context: { user_id: "user-123" } }),
    });
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      items: Array<{ item_id: string }>;
      meta: { stage_traces: Array<{ stage_id: string; profile_status?: string; personalization_items?: unknown[] }> };
    };
    expect(body1.items[0]?.item_id).toBe("asics_1");
    const trace1 = body1.meta.stage_traces.find((t) => t.stage_id === "personalize");
    expect(trace1?.profile_status).toBe("timeout_fallback");
    expect(trace1?.personalization_items?.length).toBe(3);

    // 2. External returns Adidas preference -> external profile used, Adidas promoted
    externalMode = "hit";
    const res2 = await gateway.app.request("/v1/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "跑鞋", top_k: 3, user_context: { user_id: "user-456" } }),
    });
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as {
      items: Array<{ item_id: string }>;
      meta: { stage_traces: Array<{ stage_id: string; profile_status?: string }> };
    };
    expect(body2.items[0]?.item_id).toBe("adidas_1");
    expect(body2.meta.stage_traces.find((t) => t.stage_id === "personalize")?.profile_status).toBe("hit");

    // 3. Control plane + external fail -> search still returns HTTP 200
    externalMode = "down";
    const res3 = await gateway.app.request("/v1/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "跑鞋", top_k: 3, user_context: { user_id: "user-789" } }),
    });
    expect(res3.status).toBe(200);
  });
});
