import { afterEach, describe, expect, it } from "vitest";
import { loadNodeConfig, startNodeGateway, type NodeGateway } from "../src/node.js";
import { baseConfig, trafficlabFetch, type TrafficFixture } from "./helpers.js";

const running: NodeGateway[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((gateway) => gateway.close()));
});

describe("Node 22 entry", () => {
  it("loads YAML from GATEWAY_CONFIG and lets env variables win", () => {
    const loaded = loadNodeConfig(
      { GATEWAY_CONFIG: "/virtual/gateway.yaml", GATEWAY_PORT: "9123" },
      {
        readFile: (path) => {
          expect(path).toBe("/virtual/gateway.yaml");
          return `
adapter:
  type: demo
server:
  port: 8787
  internalToken: yaml-token
`;
        },
      },
    );
    expect(loaded.config.server.port).toBe(9123);
    expect(loaded.config.server.internalToken).toBe("yaml-token");
  });

  it("starts a real HTTP listener and serves the search contract", async () => {
    const gateway = await startNodeGateway({
      config: baseConfig(),
      startPolling: false,
    });
    running.push(gateway);

    const health = await fetch(`${gateway.url}/healthz`);
    expect(health.status).toBe(200);

    const response = await fetch(`${gateway.url}/v1/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "iphone16pro", top_k: 3 }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.meta.trace_id).toBe(response.headers.get("x-searchlab-trace-id"));
  });

  it("drains the asynchronous waitUntil queue before shutting down", async () => {
    const traffic: TrafficFixture = { calls: [], events: [] };
    const gateway = await startNodeGateway({
      config: baseConfig({
        trafficlab: {
          baseUrl: "https://trafficlab.test",
          token: "tl-token",
          flushIntervalMs: 0,
          startPolling: false,
        },
      }),
      fetch: trafficlabFetch(traffic),
      startPolling: false,
    });
    running.push(gateway);

    const response = await fetch(`${gateway.url}/v1/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "phone" }),
    });
    expect(response.status).toBe(200);

    await gateway.close();
    running.splice(running.indexOf(gateway), 1);

    expect(traffic.events.length).toBeGreaterThan(0);
    expect(traffic.events.some((event) => event.event_name === "exposure")).toBe(true);
  });
});
