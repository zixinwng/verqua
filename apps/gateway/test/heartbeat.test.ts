import { describe, expect, it } from "vitest";
import { createGateway } from "../src/bootstrap.js";
import { loadConfig, redactConfig } from "../src/config.js";
import { baseConfig } from "./helpers.js";

describe("gateway heartbeat and metrics", () => {
  it("parses heartbeat config from YAML and env overrides", () => {
    const loaded = loadConfig({
      yaml: `
adapter:
  type: demo
heartbeat:
  url: https://api.verqua.test/v1/platform/gateways/heartbeat
  token: yaml-heartbeat-token
  nodeId: node-yaml
  adminUrl: http://127.0.0.1:8787
  intervalMs: 5000
server:
  internalToken: internal
`,
      env: { GATEWAY_HEARTBEAT_TOKEN: "env-heartbeat-token" },
    });
    expect(loaded.config.heartbeat).toMatchObject({
      url: "https://api.verqua.test/v1/platform/gateways/heartbeat",
      token: "env-heartbeat-token",
      nodeId: "node-yaml",
      adminUrl: "http://127.0.0.1:8787",
      intervalMs: 5000,
    });
    expect(loaded.sources.heartbeat).toBe("env");
    expect(JSON.stringify(redactConfig(loaded.config))).not.toContain(
      "env-heartbeat-token",
    );
  });

  it("tracks total/fail-open counters and posts heartbeat payloads", async () => {
    const heartbeatCalls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("heartbeat.test")) {
        heartbeatCalls.push({ url, ...(init ? { init } : {}) });
        return new Response(JSON.stringify({ item: { status: "online" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      // RulePilot unreachable → runtime Fail-Open should keep serving results.
      throw new TypeError("ECONNREFUSED");
    }) as typeof fetch;

    const config = baseConfig({
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "rp-token",
        startPolling: false,
      },
      heartbeat: {
        url: "https://heartbeat.test/v1/platform/gateways/heartbeat",
        token: "hb-token",
        nodeId: "node-1",
        adminUrl: "http://gw-1:8787",
        intervalMs: 60_000,
      },
    });
    const gateway = createGateway(config, {
      fetch: fetchImpl,
      startPolling: false,
    });

    const res = await gateway.app.request("/v1/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "耳机" }),
    });
    expect(res.status).toBe(200);
    expect(gateway.metrics.total_requests).toBe(1);
    expect(gateway.metrics.fail_open_count).toBe(1);

    const ok = await gateway.reportHeartbeat();
    expect(ok).toBe(true);
    expect(heartbeatCalls).toHaveLength(1);
    const call = heartbeatCalls[0]!;
    expect(call.url).toBe("https://heartbeat.test/v1/platform/gateways/heartbeat");
    expect((call.init?.headers as Record<string, string>).authorization).toBe(
      "Bearer hb-token",
    );
    expect(JSON.parse(String(call.init?.body))).toMatchObject({
      node_id: "node-1",
      host: "127.0.0.1",
      admin_url: "http://gw-1:8787",
      project_slugs: ["default"],
      fail_open_count: 1,
      total_requests: 1,
    });

    gateway.stopHeartbeat();
    gateway.runtime.close();
  });
});
