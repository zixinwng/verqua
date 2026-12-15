import { describe, expect, it } from "vitest";
import { createTestApp, blocklistOf, rulesetOf, stubAdapter, type TrafficFixture } from "./helpers.js";

function invalidate(app: ReturnType<typeof createTestApp>["app"], token?: string) {
  return app.request("/internal/cache/invalidate", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: "{}",
  });
}

function trafficFixture(): TrafficFixture {
  return { calls: [], events: [] };
}

describe("POST /internal/cache/invalidate", () => {
  it("rejects a missing or wrong token without refreshing the blocklist", async () => {
    const calls: string[] = [];
    const { app } = createTestApp({ delivery: { calls } });

    const missing = await invalidate(app);
    expect(missing.status).toBe(401);
    expect(((await missing.json()) as any).error.code).toBe("UNAUTHORIZED");

    const wrong = await invalidate(app, "wrong-token");
    expect(wrong.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("refreshes the blocklist and is idempotent for duplicate notifications", async () => {
    const calls: string[] = [];
    const { app } = createTestApp({
      delivery: { blocklist: blocklistOf({ blocklist_version: "gb-v42" }), calls },
    });

    const first = await invalidate(app, "test-internal-token");
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as any;
    expect(firstBody).toMatchObject({
      invalidated: true,
      changed: true,
      blocklist_version: "gb-v42",
    });

    const second = await invalidate(app, "test-internal-token");
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as any;
    expect(secondBody).toMatchObject({
      invalidated: true,
      changed: false,
      blocklist_version: "gb-v42",
    });
    expect(calls.filter((url) => url.includes("/v1/delivery/blocklist/active")).length).toBe(2);
  });

  it("stays successful when RulePilot is not configured", async () => {
    const { app } = createTestApp();
    const response = await invalidate(app, "test-internal-token");
    expect(response.status).toBe(200);
    expect(((await response.json()) as any).blocklist_version).toBeNull();
  });
});

describe("GET /healthz and GET /readyz", () => {
  it("reports ready with the three cached version fields", async () => {
    const traffic = trafficFixture();
    const { app, runtime } = createTestApp({
      traffic,
      delivery: { ruleset: rulesetOf([], "rp-main-v7"), blocklist: blocklistOf() },
    });

    await runtime.trafficlab?.refreshConfig();
    await runtime.rulepilot?.getActiveRulesetVersion();
    await runtime.rulepilot?.getBlocklist();

    const health = await app.request("/healthz");
    expect(health.status).toBe(200);
    expect(((await health.json()) as any).status).toBe("ok");

    const ready = await app.request("/readyz");
    expect(ready.status).toBe(200);
    const body = (await ready.json()) as any;
    expect(body).toMatchObject({
      status: "ready",
      config_version: 1,
      ruleset_version: "rp-main-v7",
      blocklist_version: "gb-v1",
    });
    expect(body.adapter.healthy).toBe(true);

    runtime.close();
  });

  it("returns 503 from readyz while healthz still reports liveness", async () => {
    const adapter = stubAdapter({
      async healthCheck() {
        return { healthy: false, details: { error: "down" } };
      },
    });
    const { app, runtime } = createTestApp({ adapter });

    const health = await app.request("/healthz");
    expect(health.status).toBe(200);

    const ready = await app.request("/readyz");
    expect(ready.status).toBe(503);
    const body = (await ready.json()) as any;
    expect(body.status).toBe("not_ready");
    expect(body.adapter.healthy).toBe(false);
    expect(body).toHaveProperty("config_version");
    expect(body).toHaveProperty("ruleset_version");
    expect(body).toHaveProperty("blocklist_version");

    runtime.close();
  });
});
