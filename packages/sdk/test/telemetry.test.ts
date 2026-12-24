import { describe, expect, it } from "vitest";
import {
  VerquaSdkError,
  createTelemetryClient,
  type TelemetryQueueStorage,
} from "../src/index.js";

interface FetchCall {
  url: string;
  init?: RequestInit;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeStorage(): TelemetryQueueStorage & { value: string | null } {
  const storage = {
    value: null as string | null,
    get() {
      return storage.value;
    },
    set(next: string | null) {
      storage.value = next;
    },
  };
  return storage;
}

const fixedNow = () => new Date("2026-12-23T12:00:00.000Z");

describe("sdk general telemetry client", () => {
  it("validates options and builds default endpoint", () => {
    expect(() => createTelemetryClient({ ingestKey: "" } as never)).toThrow(VerquaSdkError);
    expect(() => createTelemetryClient({ baseUrl: "not a url", ingestKey: "vtk_1" })).toThrow(
      VerquaSdkError,
    );
    expect(() => createTelemetryClient({ baseUrl: "https://api.test", ingestKey: "vtk_1" })).not.toThrow();
  });

  it("batches events, forwards raw query text and flushes with ingest key header", async () => {
    const calls: FetchCall[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), ...(init ? { init } : {}) });
      return jsonResponse({ accepted: 2, invalid: 0, duplicates: 0, invalid_samples: [] });
    };
    const client = createTelemetryClient({
      baseUrl: "https://api.verqua.test/",
      ingestKey: "vtk_ingest_key",
      fetchImpl,
      now: fixedNow,
      batchSize: 2,
    });

    await client.track({
      event_name: "search",
      unit_id: "unit_1",
      query: "降噪耳机",
      result_count: 8,
      latency_ms: 180,
    });
    expect(calls).toHaveLength(0);
    await client.track({
      event_name: "click",
      unit_id: "unit_1",
      query: "降噪耳机",
      rank: 1,
      item_id: "sku_1",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.verqua.test/v1/telemetry/events");
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers["x-verqua-ingest-key"]).toBe("vtk_ingest_key");
    const body = JSON.parse(String(calls[0]!.init?.body)) as {
      events: Array<Record<string, unknown>>;
    };
    expect(body.events).toHaveLength(2);
    expect(body.events[0]).toMatchObject({
      event_name: "search",
      occurred_at: "2026-12-23T12:00:00.000Z",
      unit_id: "unit_1",
      query: "降噪耳机",
      latency_ms: 180,
    });
    expect(String(body.events[0]!.event_id)).toMatch(/^evt_/u);
    await client.track({
      event_name: "search",
      unit_id: "unit_1",
      query: "降噪耳机",
      result_count: 8,
    });
    expect(client.queuedCount()).toBe(1);
    await client.flush();
    expect(calls).toHaveLength(2);
    expect(client.queuedCount()).toBe(0);
  });

  it("retries transient failures without regenerating event ids", async () => {
    let attempt = 0;
    const receivedIds: string[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      attempt += 1;
      if (attempt === 1) throw new Error("network down");
      const body = JSON.parse(String(init?.body)) as {
        events: Array<{ event_id: string }>;
      };
      receivedIds.push(...body.events.map((event) => event.event_id));
      return jsonResponse({ accepted: 1, invalid: 0, duplicates: 0, invalid_samples: [] });
    };
    const client = createTelemetryClient({
      baseUrl: "https://api.verqua.test",
      ingestKey: "vtk_key",
      fetchImpl,
      batchSize: 1,
      retryDelaysMs: [0],
      sleep: async () => undefined,
    });
    await client.track({ event_name: "feedback", unit_id: "u1", query: "降噪耳机" });
    expect(attempt).toBe(2);
    expect(receivedIds).toHaveLength(1);
    expect(client.queuedCount()).toBe(0);
  });

  it("fails open when the collector is unavailable and bounds the queue", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error("collector offline");
    };
    const client = createTelemetryClient({
      baseUrl: "https://api.verqua.test",
      ingestKey: "vtk_key",
      fetchImpl,
      batchSize: 1,
      maxQueueSize: 2,
      retryDelaysMs: [0],
      sleep: async () => undefined,
    });
    await expect(
      client.track({ event_name: "search", unit_id: "u1", query: "a" }),
    ).resolves.toBeUndefined();
    await expect(
      client.track({ event_name: "search", unit_id: "u1", query: "b" }),
    ).resolves.toBeUndefined();
    await expect(
      client.track({ event_name: "search", unit_id: "u1", query: "c" }),
    ).resolves.toBeUndefined();
    await expect(client.flush()).resolves.toBeUndefined();
    expect(client.queuedCount()).toBeLessThanOrEqual(2);
    expect(client.queuedCount()).toBe(2);
  });

  it("samples events with weight, trims oversized props and generates single search capture", async () => {
    const bodies: Array<{ events: Array<Record<string, unknown>> }> = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return jsonResponse({ accepted: 1, invalid: 0, duplicates: 0, invalid_samples: [] });
    };
    let randomValue = 0.9;
    const client = createTelemetryClient({
      baseUrl: "https://api.verqua.test",
      ingestKey: "vtk_key",
      fetchImpl,
      batchSize: 1,
      sampleRate: 0.5,
      random: () => randomValue,
      now: fixedNow,
    });
    await client.track({ event_name: "search", unit_id: "u1", query: "sampled_out" });
    expect(client.queuedCount()).toBe(0);
    randomValue = 0.1;
    await client.track({
      event_name: "search",
      unit_id: "u1",
      query: "降噪耳机",
      props: { small: "keep", huge: "x".repeat(5000) },
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.events[0]).toMatchObject({
      query: "降噪耳机",
      sample_weight: 2,
      props: { small: "keep" },
    });
    expect(JSON.stringify(bodies[0]!.events[0]!.props)).not.toContain("xxxxx");

    await client.captureSearch({
      unit_id: "u1",
      query: "zero",
      result_count: 0,
    });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.events).toHaveLength(1);
    expect(bodies[1]!.events[0]).toMatchObject({
      event_name: "search",
      result_count: 0,
    });
  });

  it("persists queued events through injected storage and flushes with beacon fallback", async () => {
    const storage = makeStorage();
    const calls: FetchCall[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), ...(init ? { init } : {}) });
      return jsonResponse({ accepted: 1, invalid: 0, duplicates: 0, invalid_samples: [] });
    };
    const first = createTelemetryClient({
      baseUrl: "https://api.verqua.test",
      ingestKey: "vtk_key",
      fetchImpl: async () => jsonResponse({}),
      storage,
      batchSize: 5,
    });
    await first.track({ event_name: "search", unit_id: "u1", query: "降噪耳机" });
    expect(storage.get()).toContain("降噪耳机");

    const second = createTelemetryClient({
      baseUrl: "https://api.verqua.test",
      ingestKey: "vtk_key",
      fetchImpl,
      storage,
      batchSize: 5,
    });
    expect(second.queuedCount()).toBe(1);
    await second.flush({ beacon: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init?.keepalive).toBe(true);
    expect(second.queuedCount()).toBe(0);
    expect(storage.get()).toBeNull();
  });

  it("drops permanently rejected batches without throwing", async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({ error: "invalid_ingest_key" }, 401);
    const client = createTelemetryClient({
      baseUrl: "https://api.verqua.test",
      ingestKey: "vtk_bad",
      fetchImpl,
      batchSize: 1,
    });
    await client.track({ event_name: "search", unit_id: "u1", query: "a" });
    expect(client.queuedCount()).toBe(0);
  });
});
