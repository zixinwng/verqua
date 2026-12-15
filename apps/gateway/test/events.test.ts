import { describe, expect, it } from "vitest";
import { createTestApp, type TrafficFixture } from "./helpers.js";

function post(app: ReturnType<typeof createTestApp>["app"], path: string, body: unknown) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function trafficFixture(): TrafficFixture {
  return { calls: [], events: [] };
}

describe("user telemetry routes", () => {
  it("forwards a click with a trace id and injects the server token", async () => {
    const traffic = trafficFixture();
    const pending: Array<Promise<unknown>> = [];
    const { app } = createTestApp({
      traffic,
      waitUntil: (task) => pending.push(task),
    });

    const response = await post(app, "/v1/events/click", {
      trace_id: "0190f4c0-0000-7000-8000-000000000002",
      item_id: "sku_1",
      rank: 1,
    });

    expect(response.status).toBe(202);
    const body = (await response.json()) as any;
    expect(body).toMatchObject({ accepted: true, forwarded: true, event: "click" });
    expect(JSON.stringify(body)).not.toContain("tl-server-token");
    expect(pending.length).toBeGreaterThan(0);
    await Promise.all(pending);

    expect(traffic.events).toHaveLength(1);
    expect(traffic.events[0]).toMatchObject({
      event_name: "click",
      unit_id: "0190f4c0-0000-7000-8000-000000000002",
      props: { item_id: "sku_1", rank: 1 },
      context: { trace_id: "0190f4c0-0000-7000-8000-000000000002" },
    });
    expect(typeof traffic.events[0]?.ts).toBe("number");
    const eventCall = traffic.calls.find((call) => call.url.includes("/v1/events"));
    expect(eventCall).toBeDefined();
    const headers = eventCall?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer tl-server-token");
  });

  it("accepts the experiment identity fallback for a conversion", async () => {
    const traffic = trafficFixture();
    const pending: Array<Promise<unknown>> = [];
    const { app } = createTestApp({ traffic, waitUntil: (task) => pending.push(task) });

    const response = await post(app, "/v1/events/conversion", {
      experiment_id: "exp_101",
      variant_key: "treatment_a",
      rank: 3,
      item_id: "sku_2",
    });

    expect(response.status).toBe(202);
    expect(((await response.json()) as any).event).toBe("conversion");
    await Promise.all(pending);
    expect(traffic.events[0]).toMatchObject({
      event_name: "conversion",
      experiment_id: "exp_101",
      variant_id: "treatment_a",
      props: { rank: 3, item_id: "sku_2" },
    });
    expect(typeof traffic.events[0]?.ts).toBe("number");
  });

  it.each([
    ["no identifiers", { item_id: "sku_1", rank: 1 }],
    ["partial experiment identity", { experiment_id: "exp_1", variant_key: "control", item_id: "sku_1" }],
    ["rank without item", { experiment_id: "exp_1", variant_key: "control", rank: 1 }],
    ["missing trace on otherwise empty body", {}],
  ])("rejects an event without enough tracking identifiers: %s", async (_label, body) => {
    const { app } = createTestApp({ traffic: trafficFixture() });
    const response = await post(app, "/v1/events/click", body);
    expect(response.status).toBe(400);
    const payload = (await response.json()) as any;
    expect(payload.error.code).toBe("INVALID_EVENT");
  });

  it("accepts events but does not forward when TrafficLab is not configured", async () => {
    const { app } = createTestApp();
    const response = await post(app, "/v1/events/click", {
      trace_id: "0190f4c0-0000-7000-8000-000000000003",
      item_id: "sku_1",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(body).toMatchObject({
      accepted: true,
      forwarded: false,
      reason: "trafficlab_not_configured",
    });
  });

  it("rejects malformed JSON with a structured 400", async () => {
    const { app } = createTestApp();
    const response = await app.request("/v1/events/click", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "nope",
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as any).error.code).toBe("INVALID_EVENT");
  });
});
