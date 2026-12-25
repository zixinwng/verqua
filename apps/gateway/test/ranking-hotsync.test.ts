import { describe, expect, it } from "vitest";
import { createGateway, loadConfigFromObject } from "../src/index.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("gateway ranking endpoint hot-sync", () => {
  it("syncs active control-plane endpoints, overrides static slugs, and fails open on error", async () => {
    let rankerShouldFail = false;
    const calledUrls: string[] = [];

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("/v1/delivery/pipelines/active")) {
        return json({
          profiles: [
            {
              schema_version: "1.0",
              pipeline_id: "default",
              pipeline_version: "pl-default-v1",
              stages: [
                { stage_id: "recall", kind: "recall", provider: "adapter" },
                { stage_id: "rank", kind: "rank", provider: "dynamic_ltr", timeout_ms: 100, failure_policy: "fail_open" },
              ],
            },
          ],
          experiment_versions: {},
        });
      }
      if (url.includes("/v1/delivery/ranking/endpoints/active")) {
        return json({
          endpoints: [
            {
              slug: "dynamic_ltr",
              stage_kind: "rank",
              provider_mode: "verqua_ranker",
              endpoint_url: "https://dynamic-ranker.internal/v1/score",
              timeout_ms: 100,
              failure_policy: "fail_open",
              feature_fields: [],
            },
          ],
        });
      }
      if (url.includes("/v1/delivery/blocklist/active")) {
        return json({
          schema_version: "2.0",
          blocklist_version: "bl-v1",
          compiled_at: "2026-12-25T00:00:00.000Z",
          blocked_queries: [],
          blocked_item_ids: [],
          blocked_categories: [],
          blocked_shops: [],
        });
      }
      if (url.includes("/v1/delivery/rulesets/active")) {
        return json({ error: "none" }, 404);
      }
      if (url === "https://dynamic-ranker.internal/v1/score") {
        if (rankerShouldFail) return json({ error: "down" }, 500);
        const body = JSON.parse(String(init?.body)) as { candidates: Array<{ item_id: string }> };
        const reversed = [...body.candidates].reverse().map((c, idx) => ({
          item_id: c.item_id,
          score: 100 - idx,
          sub_scores: { ctr: 0.25 },
        }));
        return json({ model_version: "dyn-v1", order: reversed });
      }
      return json({ error: "unexpected", url }, 404);
    }) as typeof fetch;

    const { config } = loadConfigFromObject({
      server: { host: "127.0.0.1", port: 8787, internalToken: "test-internal-token" },
      adapter: { type: "demo", mode: "in-process" },
      rulepilot: {
        baseUrl: "https://control.verqua.test",
        deliveryToken: "tok_delivery",
      },
      pipeline: {
        default: "default",
        providers: {
          recall: { adapter: { type: "adapter" } },
          rank: {
            baseline: { type: "baseline" },
            dynamic_ltr: { type: "rest_json", endpoint: "https://old-static.internal/score" },
          },
        },
        profiles: {
          default: {
            schema_version: "1.0",
            pipeline_id: "default",
            pipeline_version: "pl-default-v1",
            stages: [
              { stage_id: "recall", kind: "recall", provider: "adapter" },
              { stage_id: "rank", kind: "rank", provider: "dynamic_ltr", timeout_ms: 100, failure_policy: "fail_open" },
            ],
          },
        },
      },
    });

    const gateway = createGateway(config, { fetch: fetchImpl, startPolling: false });
    const res1 = await gateway.runtime.search({ query: "耳机", top_k: 5 });
    expect(calledUrls).toContain("https://dynamic-ranker.internal/v1/score");
    expect(calledUrls).not.toContain("https://old-static.internal/score");
    expect(res1.items.length).toBeGreaterThan(0);
    expect(res1.items[0]?.sub_scores).toEqual({ ctr: 0.25 });

    // Verify fail-open when synced ranker returns 500
    rankerShouldFail = true;
    const res2 = await gateway.runtime.search({ query: "耳机", top_k: 5 });
    expect(res2.items.length).toBeGreaterThan(0);
    expect(res2.meta.stage_traces.find((t) => t.stage_id === "rank")?.status).toBe("failed_open");
    gateway.runtime.close();
    gateway.stopHeartbeat();
  });
});
