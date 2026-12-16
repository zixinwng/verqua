import { describe, expect, it } from "vitest";
import { createWorker, type WorkerExecutionContext } from "../src/worker.js";
import { baseConfig, stubAdapter, trafficlabFetch, type TrafficFixture } from "./helpers.js";

function searchRequest(query = "iphone16pro"): Request {
  return new Request("https://gateway.example.com/v1/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, top_k: 3 }),
  });
}

describe("Cloudflare Workers entry", () => {
  it("serves fetch(request, ctx) with the same response contract as Node", async () => {
    const worker = createWorker(baseConfig(), { startPolling: false });
    const response = await worker.fetch(searchRequest(), {
      waitUntil() {
        // no async work configured in this scenario
      },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(body.meta).toHaveProperty("trace_id");
    expect(body.meta).toHaveProperty("ruleset_version");
    expect(body.meta).toHaveProperty("blocklist_version");
    expect(body.meta).toHaveProperty("took_ms");
    worker.close();
  });

  it("pushes asynchronous telemetry into ctx.waitUntil without delaying the response", async () => {
    const traffic: TrafficFixture = { calls: [], events: [] };
    const pending: Array<Promise<unknown>> = [];
    const worker = createWorker(
      baseConfig({
        trafficlab: {
          baseUrl: "https://trafficlab.test",
          token: "tl-token",
          flushIntervalMs: 0,
          startPolling: false,
        },
      }),
      { fetch: trafficlabFetch(traffic), startPolling: false },
    );

    const executionCtx: WorkerExecutionContext = {
      waitUntil(task) {
        pending.push(task);
      },
    };

    const response = await worker.fetch(searchRequest(), executionCtx);
    expect(response.status).toBe(200);
    expect(pending.length).toBeGreaterThan(0);

    await Promise.all(pending);
    expect(traffic.events.some((event) => event.event_name === "exposure")).toBe(true);
    worker.close();
  });

  it("schedules caseloop.flush via ctx.waitUntil for non-timer Workers", async () => {
    const pending: Array<Promise<unknown>> = [];
    const ingestCalls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      ingestCalls.push(url);
      return new Response(JSON.stringify({ ingested: 1, deduplicated: 0, cluster_ids: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const worker = createWorker(
      baseConfig({
        caseloop: {
          baseUrl: "https://api.verqua.test",
          apiBasePath: "/v1/cases",
          ingestToken: "cl-token",
          zeroResultSampleRate: 1,
        },
      }),
      {
        fetch: fetchImpl,
        startPolling: false,
        adapter: stubAdapter({}, { total: 0, took_ms: 1, items: [] }),
      },
    );
    const response = await worker.fetch(searchRequest("empty query"), {
      waitUntil(task) {
        pending.push(task);
      },
    });
    expect(response.status).toBe(200);
    expect(pending.length).toBeGreaterThan(0);
    await Promise.all(pending);
    expect(ingestCalls.some((url) => url.endsWith("/v1/cases/ingest/badcases"))).toBe(true);
    worker.close();
  });

  it("default export constructs the app from Workers env bindings", async () => {
    const module = await import("../src/worker.js");
    const env = {
      GATEWAY_CONFIG_JSON: JSON.stringify({
        adapter: { type: "demo" },
        server: { internalToken: "worker-internal-token" },
      }),
    };
    const pending: Array<Promise<unknown>> = [];
    const response = await module.default.fetch(searchRequest("防晒冰袖男"), env, {
      waitUntil(task: Promise<unknown>) {
        pending.push(task);
      },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(body).toHaveProperty("items");
    expect(body.meta).toHaveProperty("trace_id");
    await Promise.all(pending);
  });
});
