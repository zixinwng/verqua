import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createCaseLoopClient,
  createSearchLabRuntime,
  type CaseLoopClient,
} from "../src/index.js";
import { createFixtureAdapter, fixtureItem, jsonResponse } from "./helpers.js";

const SECRET = "caseloop-ingest-secret";

interface CapturedRequest {
  url: string;
  rawBody: string;
  headers: Headers;
  body: {
    source: string;
    batch_id: string;
    items: Array<Record<string, unknown>>;
  };
}

function captureFetch(captured: CapturedRequest[], delayMs = 0): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const rawBody = String(init?.body ?? "");
    captured.push({
      url: input.toString(),
      rawBody,
      headers: new Headers(init?.headers),
      body: JSON.parse(rawBody),
    });
    return jsonResponse({ ingested: 1, deduplicated: 0, cluster_ids: [] });
  }) as typeof fetch;
}

function zeroInput(query = "no results") {
  return {
    query,
    query_hash: "a".repeat(64),
    trace_id: "0190f000-0000-7000-8000-000000000001",
    experiment_id: "exp_101",
    variant_key: "treatment_a",
    ruleset_version: "rp-main-v12",
  };
}

function caseloopClient(fetchImpl: typeof fetch, overrides: Record<string, unknown> = {}): CaseLoopClient {
  return createCaseLoopClient({
    baseUrl: "https://caseloop.test",
    ingestToken: SECRET,
    startFlushTimer: false,
    flushIntervalMs: 0,
    random: () => 0,
    fetch: fetchImpl,
    ...overrides,
  });
}

describe("CaseLoop zero-result reporting", () => {
  it("signs and posts standard online_signal batches with unique delivery ids", async () => {
    const captured: CapturedRequest[] = [];
    const client = caseloopClient(captureFetch(captured), { zeroResultSampleRate: 1 });

    client.report(zeroInput());
    await client.flush();

    expect(captured).toHaveLength(1);
    const request = captured[0]!;
    expect(request.url).toBe("https://caseloop.test/v1/ingest/badcases");
    expect(request.body.source).toBe("online_signal");
    expect(request.body.batch_id).toMatch(/^ing_/);
    expect(request.body.items).toHaveLength(1);
    expect(request.body.items[0]).toMatchObject({
      query: "no results",
      signal_type: "zero_result",
      severity: "high",
      affected_pv: 1,
      symptom_tags: ["zero_result"],
      reasons: ["未召回任何商品"],
      experiment_id: "exp_101",
      variant_key: "treatment_a",
      ruleset_version: "rp-main-v12",
      round_id: null,
      snapshot_items: [],
      metadata: { trace_id: "0190f000-0000-7000-8000-000000000001" },
    });

    const expectedSignature = createHmac("sha256", SECRET)
      .update(request.rawBody)
      .digest("hex");
    expect(request.headers.get("x-searchlab-signature")).toBe(`sha256=${expectedSignature}`);
    expect(request.headers.get("x-searchlab-delivery-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(request.headers.get("content-type")).toContain("application/json");
    client.stop();
  });

  it("honours a custom apiBasePath for the unified Verqua API mount", async () => {
    const captured: CapturedRequest[] = [];
    const client = caseloopClient(captureFetch(captured), {
      zeroResultSampleRate: 1,
      apiBasePath: "/v1/cases",
    });
    client.report(zeroInput());
    await client.flush();
    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe("https://caseloop.test/v1/cases/ingest/badcases");
    client.stop();
  });

  it("respects the sample rate and never reports at rate 0", async () => {
    const captured: CapturedRequest[] = [];
    const skipping = caseloopClient(captureFetch(captured), {
      zeroResultSampleRate: 0.1,
      random: () => 0.9,
    });
    skipping.report(zeroInput());
    await skipping.flush();
    expect(captured).toHaveLength(0);

    const disabled = caseloopClient(captureFetch(captured), { zeroResultSampleRate: 0 });
    disabled.report(zeroInput());
    await disabled.flush();
    expect(captured).toHaveLength(0);
    skipping.stop();
    disabled.stop();
  });

  it("aggregates by sliding window threshold before sending", async () => {
    const captured: CapturedRequest[] = [];
    const client = caseloopClient(captureFetch(captured), {
      zeroResultSampleRate: 1,
      windowThreshold: 2,
    });
    client.report(zeroInput("same query"));
    await client.flush();
    expect(captured).toHaveLength(0);

    client.report(zeroInput("same query"));
    await client.flush();
    expect(captured).toHaveLength(1);
    expect(captured[0]!.body.items[0]).toMatchObject({
      query: "same query",
      affected_pv: 2,
    });
    client.stop();
  });

  it("splits more than 200 samples into multiple batches", async () => {
    const captured: CapturedRequest[] = [];
    const client = caseloopClient(captureFetch(captured), {
      zeroResultSampleRate: 1,
      queueLimit: 1000,
    });
    for (let index = 0; index < 205; index += 1) {
      client.report(zeroInput(`q${index}`));
    }
    await client.flush();

    const totalItems = captured.reduce((sum, request) => sum + request.body.items.length, 0);
    expect(totalItems).toBe(205);
    for (const request of captured) {
      expect(request.body.items.length).toBeLessThanOrEqual(200);
    }
    const deliveryIds = new Set(
      captured.map((request) => request.headers.get("x-searchlab-delivery-id")),
    );
    expect(deliveryIds.size).toBe(captured.length);
    client.stop();
  });

  it("drops the oldest samples when the queue is full", async () => {
    const client = caseloopClient(captureFetch([]), {
      zeroResultSampleRate: 1,
      queueLimit: 2,
    });
    client.report(zeroInput("a"));
    client.report(zeroInput("b"));
    client.report(zeroInput("c"));
    expect(client.getDroppedCount()).toBe(1);
    expect(client.getPendingCount()).toBe(2);
    client.stop();
  });

  it("never throws and never blocks search when CaseLoop is down", async () => {
    const failing = (async () => {
      throw new TypeError("connect ECONNREFUSED");
    }) as typeof fetch;
    const client = caseloopClient(failing, { zeroResultSampleRate: 1 });
    client.report(zeroInput());
    await expect(client.flush()).resolves.toBe(0);
    client.stop();

    const slowFetchImpl = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      return jsonResponse({ ingested: 1 });
    }) as typeof fetch;
    const adapter = createFixtureAdapter({ candidates: [] });
    const runtime = createSearchLabRuntime({
      adapter,
      caseloop: {
        baseUrl: "https://caseloop.test",
        ingestToken: SECRET,
        zeroResultSampleRate: 1,
        startFlushTimer: false,
        flushIntervalMs: 0,
        random: () => 0,
        fetch: slowFetchImpl,
      },
    });
    const started = performance.now();
    await runtime.search({ query: "empty" });
    expect(performance.now() - started).toBeLessThan(250);
    runtime.close();
  });

  it("does not report non-zero results or policy-blocked queries", async () => {
    const captured: CapturedRequest[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url.includes("/v1/ingest/badcases")) {
        captured.push({
          url,
          rawBody: String(init?.body ?? ""),
          headers: new Headers(init?.headers),
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return jsonResponse({ ingested: 1 });
      }
      return jsonResponse({
        schema_version: "2.0",
        blocklist_version: "gb-v2",
        compiled_at: "2026-12-13T06:00:00Z",
        blocked_queries: [{ entry_id: "gbe_1", mode: "exact", pattern: "blocked" }],
        blocked_items: [],
        blocked_categories: [],
        blocked_shops: [],
      });
    }) as typeof fetch;

    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "a" })] });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: fetchImpl,
      },
      caseloop: {
        baseUrl: "https://caseloop.test",
        ingestToken: SECRET,
        zeroResultSampleRate: 1,
        startFlushTimer: false,
        flushIntervalMs: 0,
        random: () => 0,
        fetch: fetchImpl,
      },
    });

    await runtime.search({ query: "has results" });
    await runtime.caseloop?.flush();
    expect(captured).toHaveLength(0);

    await runtime.search({ query: "blocked" });
    await runtime.caseloop?.flush();
    expect(captured).toHaveLength(0);
    runtime.close();
  });

  it("stays disabled without caseloop configuration", async () => {
    const adapter = createFixtureAdapter({ candidates: [] });
    const runtime = createSearchLabRuntime({ adapter });
    await runtime.search({ query: "empty" });
    expect(runtime.caseloop).toBeNull();
    runtime.close();
  });
});
