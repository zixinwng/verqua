import { describe, expect, it } from "vitest";
import { createRulePilotClient } from "../src/index.js";
import { jsonResponse } from "./helpers.js";

describe("RulePilotClient personalization delivery", () => {
  it("fetches and caches active personalization delivery config with ETag and fail-open", async () => {
    let calls = 0;
    const client = createRulePilotClient({
      baseUrl: "https://cp.example.test",
      apiBasePath: "/v1/rules/delivery",
      deliveryToken: "tok",
      projectId: "proj_1",
      startPolling: false,
      fetch: (async (url: string) => {
        calls += 1;
        if (String(url).includes("/personalization/active")) {
          if (calls === 1) {
            return new Response(
              JSON.stringify({
                config: {
                  project_id: "proj_1",
                  enabled: true,
                  profile_merge_mode: "merge",
                  builtin_enabled: true,
                  builtin_fallback: true,
                  version: "pers-v1",
                  providers: [
                    {
                      id: "pp_1",
                      mode: "external_http",
                      endpoint_url: "https://ext.test/p",
                      auth_header: "Bearer secret",
                      timeout_ms: 40,
                      cache_ttl_sec: 60,
                      failure_policy: "fail_open",
                      status: "active",
                    },
                  ],
                },
              }),
              { status: 200, headers: { etag: '"pers-v1"' } },
            );
          }
          return new Response(null, { status: 304 });
        }
        throw new Error("unexpected url");
      }) as unknown as typeof fetch,
    });

    const first = await client.getActivePersonalizationDelivery();
    expect(first?.version).toBe("pers-v1");
    expect(first?.providers[0]?.auth_header).toBe("Bearer secret");
    expect(client.getCachedPersonalizationDelivery()?.version).toBe("pers-v1");
    // force refresh triggers ETag request, receives 304 and reuses cached config
    const second = await client.getActivePersonalizationDelivery(true);
    expect(second?.version).toBe("pers-v1");
    expect(calls).toBe(2);
    client.stop();
  });

  it("fetches builtin telemetry user profile and returns null on failure (fail-open)", async () => {
    const client = createRulePilotClient({
      baseUrl: "https://cp.example.test",
      apiBasePath: "/v1/rules/delivery",
      deliveryToken: "tok",
      projectId: "proj_1",
      startPolling: false,
      fetch: (async (url: string) => {
        if (String(url).includes("/personalization/profile")) {
          return jsonResponse({
            user_id_hash: "abc",
            known: true,
            updated_at: "2026-12-23T00:00:00.000Z",
            profile: {
              source: "telemetry_builtin",
              preferred_brands: [{ key: "Asics", weight: 1 }],
              preferred_categories: [],
              tags: [],
            },
          });
        }
        throw new Error("down");
      }) as unknown as typeof fetch,
    });
    const res = await client.getBuiltinUserProfile("abc");
    expect(res?.known).toBe(true);
    expect(res?.profile?.preferred_brands[0]?.key).toBe("Asics");
    expect(await client.getBuiltinUserProfile("")).toBeNull();
    client.stop();

    const failingClient = createRulePilotClient({
      baseUrl: "https://cp.example.test",
      deliveryToken: "tok",
      startPolling: false,
      fetch: (async () => {
        throw new Error("network down");
      }) as unknown as typeof fetch,
    });
    expect(await failingClient.getBuiltinUserProfile("abc")).toBeNull();
    failingClient.stop();
  });
});
