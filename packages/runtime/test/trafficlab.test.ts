import { describe, expect, it, vi } from "vitest";
import {
  bucketFor,
  createSearchLabRuntime,
  createTrafficLabClient,
  queryHash,
  SearchError,
  type AssignmentConfig,
  type TrafficLabClient,
} from "../src/index.js";
import { createFixtureAdapter, fixtureItem, jsonResponse } from "./helpers.js";

function configOf(
  experiments: AssignmentConfig["experiments"],
  configVersion = 1,
): AssignmentConfig {
  return { config_version: configVersion, experiments };
}

function experiment(partial: Partial<AssignmentConfig["experiments"][number]> = {}) {
  return {
    experiment_id: "exp_101",
    layer_id: "layer_search",
    salt: "salt_v1",
    assignment_unit: "user" as const,
    variants: [
      { variant_key: "control", weight: 50, ruleset_version: null },
      { variant_key: "treatment_a", weight: 50, ruleset_version: "rp-main-v12" },
    ],
    ...partial,
  };
}

function clientWith(fetchImpl: typeof fetch, overrides: Record<string, unknown> = {}): TrafficLabClient {
  return createTrafficLabClient({
    baseUrl: "https://trafficlab.test",
    token: "secret-token",
    startPolling: false,
    flushIntervalMs: 0,
    fetch: fetchImpl,
    ...overrides,
  });
}

/** Exact wire shape returned by a real TrafficLab `/v1/assignment/config` server. */
const realTrafficLabConfig = {
  salt: "d93b569168400647",
  experiments: [
    {
      id: "387d960d-a619-43d0-adf4-e28ccd795cf8",
      name: "Wave2 Search Full-Loop Exp",
      status: "running",
      experimentMode: "ab",
      rangeStart: 0,
      rangeEnd: 10000,
      unallocated: "control",
      configVersion: 2,
      requiresServerResolve: false,
      variants: [
        {
          key: "control",
          subStart: 0,
          subEnd: 5000,
          payload: {},
          isControl: true,
          rulesetVersion: "rp-main-v1",
        },
        {
          key: "treatment",
          subStart: 5000,
          subEnd: 10000,
          payload: {},
          isControl: false,
          rulesetVersion: "rp-main-v2",
        },
      ],
      assignmentUnit: "user",
      targeting: null,
      trigger: null,
      querySet: null,
    },
  ],
};

describe("TrafficLab assignment client", () => {
  it("sends capabilities=local_resolve and honours ETag/304 without resetting config_version", async () => {
    const urls: string[] = [];
    const ifNoneMatch: Array<string | null> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      urls.push(url);
      ifNoneMatch.push(new Headers(init?.headers).get("if-none-match"));
      if (ifNoneMatch.length === 1) {
        return jsonResponse(configOf([experiment()]), { headers: { etag: '"cfg-1"' } });
      }
      return new Response(null, { status: 304 });
    }) as typeof fetch;

    const client = clientWith(fetchImpl);
    expect(await client.refreshConfig()).toBe(true);
    expect(client.getConfigVersion()).toBe(1);

    expect(await client.refreshConfig()).toBe(true);
    expect(client.getConfigVersion()).toBe(1);
    expect(urls[0]).toContain("capabilities=local_resolve");
    expect(ifNoneMatch[1]).toBe('"cfg-1"');
    client.stop();
  });

  it("honours a custom apiBasePath for unified Verqua API mounts", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      urls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.includes("/assignment/config")) return jsonResponse(configOf([experiment()]));
      return jsonResponse({ accepted: 1, invalid: 0, invalid_samples: [] });
    }) as typeof fetch;

    const client = clientWith(fetchImpl, {
      baseUrl: "https://api.verqua.test",
      apiBasePath: "/v1/experiments/",
    });
    expect(await client.refreshConfig()).toBe(true);
    client.trackEvent({
      event: "exposure",
      experiment_id: "exp_101",
      variant_key: "control",
      query_hash: queryHash("phone"),
      trace_id: "trace",
      unit_id: "u_1",
    });
    expect(await client.flushEvents()).toBe(1);

    expect(urls).toEqual([
      "GET https://api.verqua.test/v1/experiments/assignment/config?layer_id=default&capabilities=local_resolve",
      "POST https://api.verqua.test/v1/experiments/events",
    ]);
    client.stop();
  });

  it("sends layer_id with capabilities and parses the real TrafficLab camelCase config", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      urls.push(input.toString());
      return jsonResponse(realTrafficLabConfig);
    }) as typeof fetch;

    const client = clientWith(fetchImpl, { layerId: "layer search" });
    expect(await client.refreshConfig()).toBe(true);
    expect(urls[0]).toContain("layer_id=layer%20search");
    expect(urls[0]).toContain("capabilities=local_resolve");

    const snapshot = client.getSnapshot();
    expect(snapshot?.config_version).toBe(2);
    const parsed = snapshot?.experiments[0];
    expect(parsed).toMatchObject({
      experiment_id: "387d960d-a619-43d0-adf4-e28ccd795cf8",
      layer_id: "layer search",
      salt: "d93b569168400647",
      assignment_unit: "user",
      status: "running",
      range_start: 0,
      range_end: 10000,
      experiment_mode: "ab",
      requiresServerResolve: false,
    });
    expect(parsed?.variants.map((variant) => variant.variant_key)).toEqual([
      "control",
      "treatment",
    ]);
    expect(parsed?.variants[0]).toMatchObject({
      sub_start: 0,
      sub_end: 5000,
      is_control: true,
      ruleset_version: "rp-main-v1",
    });
    expect(parsed?.variants[1]).toMatchObject({
      sub_start: 5000,
      sub_end: 10000,
      is_control: false,
      ruleset_version: "rp-main-v2",
    });

    const assignment = client.assign({
      query: "iphone 16 pro",
      queryHash: queryHash("iphone 16 pro"),
      traceId: "trace",
      userContext: { user_id: "u_1" },
    });
    expect(assignment).toMatchObject({
      experiment_id: "387d960d-a619-43d0-adf4-e28ccd795cf8",
      config_version: 2,
      unit_id: "u_1",
      layer_id: "layer search",
    });
    expect(assignment?.variant_key).toBe(assignment!.bucket < 5000 ? "control" : "treatment");
    expect(assignment?.ruleset_version).toBe(
      assignment!.bucket < 5000 ? "rp-main-v1" : "rp-main-v2",
    );
    client.stop();
  });

  it("honours camelCase querySet query hashes and holdout exclusions", async () => {
    const included = queryHash("included");
    const heldOut = queryHash("held out");
    const config = {
      salt: "salt_v1",
      experiments: [
        {
          ...realTrafficLabConfig.experiments[0],
          querySet: {
            id: "qs_1",
            version: 3,
            queryHashes: [included, heldOut],
            holdoutHashes: [heldOut],
          },
        },
      ],
    };
    const client = clientWith((async () => jsonResponse(config)) as typeof fetch);
    await client.refreshConfig();

    expect(
      client.assign({ query: "included", queryHash: included, traceId: "t" })?.experiment_id,
    ).toBe("387d960d-a619-43d0-adf4-e28ccd795cf8");
    expect(client.assign({ query: "held out", queryHash: heldOut, traceId: "t" })).toBeNull();
    expect(
      client.assign({ query: "other", queryHash: queryHash("other"), traceId: "t" }),
    ).toBeNull();
    client.stop();
  });

  it("maps buffered telemetry to the real TrafficLab events envelope", async () => {
    const bodies: Array<{ events: Array<Record<string, unknown>> }> = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return jsonResponse({ accepted: 2, invalid: 0, invalid_samples: [] });
    }) as typeof fetch;

    const client = clientWith(fetchImpl);
    const hash = queryHash("phone");
    client.trackEvent({
      event: "exposure",
      experiment_id: "exp_101",
      variant_key: "treatment_a",
      config_version: 2,
      ruleset_version: "rp-main-v2",
      query_hash: hash,
      result_count: 5,
      took_ms: 3,
      trace_id: "trace",
      unit_id: "u_1",
    });
    client.trackEvent({
      event: "zero_result",
      experiment_id: "exp_101",
      variant_key: "control",
      config_version: 2,
      query_hash: hash,
      result_count: 0,
      took_ms: 1,
      trace_id: "trace",
      unit_id: "u_1",
    });
    expect(await client.flushEvents()).toBe(2);

    const events = bodies.at(-1)?.events ?? [];
    expect(events[0]).toMatchObject({
      event_name: "exposure",
      unit_id: "u_1",
      experiment_id: "exp_101",
      variant_id: "treatment_a",
      config_version: 2,
      props: { result_count: 5, took_ms: 3, ruleset_version: "rp-main-v2" },
      context: { query_hash: hash, trace_id: "trace" },
    });
    expect(typeof events[0]?.ts).toBe("number");
    expect(events[1]).toMatchObject({
      event_name: "zero_result",
      unit_id: "u_1",
      experiment_id: "exp_101",
      variant_id: "control",
      props: { result_count: 0, policy_blocked: false },
      context: { query_hash: hash, trace_id: "trace" },
    });
    expect(typeof events[1]?.ts).toBe("number");
    client.stop();
  });

  it("grows exponential backoff on repeated 5xx and keeps the last valid snapshot", async () => {
    let mode: "ok" | "fail" = "ok";
    const fetchImpl = (async () => {
      if (mode === "ok") return jsonResponse(configOf([experiment()], 7));
      return new Response("boom", { status: 503 });
    }) as typeof fetch;

    const client = clientWith(fetchImpl);
    await client.refreshConfig();
    expect(client.getConfigVersion()).toBe(7);

    mode = "fail";
    expect(await client.refreshConfig()).toBe(false);
    const first = client.getRetryDelayMs();
    expect(await client.refreshConfig()).toBe(false);
    const second = client.getRetryDelayMs();
    expect(second).toBeGreaterThan(first);
    expect(client.getConfigVersion()).toBe(7);
    client.stop();
  });

  it("buckets all four assignment units deterministically", async () => {
    const inputBase = {
      query: "iPhone 16 Pro",
      queryHash: queryHash("iphone 16 pro"),
      traceId: "0190f000-0000-7000-8000-000000000001",
      userContext: { user_id: "u_1", session_id: "s_1" },
    };

    for (const unit of ["user", "session", "query", "request"] as const) {
      const client = clientWith(
        (async () =>
          jsonResponse(
            configOf([
              experiment({
                experiment_id: `exp_${unit}`,
                assignment_unit: unit,
                variants: [{ variant_key: "treatment_a", weight: 100, ruleset_version: "rp-main-v12" }],
              }),
            ]),
          )) as typeof fetch,
      );
      await client.refreshConfig();
      const assignment = client.assign(inputBase);
      expect(assignment?.experiment_id).toBe(`exp_${unit}`);
      expect(assignment?.variant_key).toBe("treatment_a");
      expect(assignment?.bucket).toBeGreaterThanOrEqual(0);
      expect(assignment?.bucket).toBeLessThan(10000);

      const expectedUnitId =
        unit === "query"
          ? inputBase.queryHash
          : unit === "request"
            ? inputBase.traceId
            : unit === "user"
              ? "u_1"
              : "s_1";
      expect(assignment?.unit_id).toBe(expectedUnitId);
      expect(assignment?.bucket).toBe(bucketFor(expectedUnitId, "layer_search", "salt_v1"));
      client.stop();
    }
  });

  it("supports exact, contains, regex and query_set_hashes targeting", async () => {
    const cases: Array<{ targeting: NonNullable<AssignmentConfig["experiments"][number]["targeting"]>; query: string; expected: boolean }> = [
      { targeting: { query_match: { mode: "exact", patterns: ["iphone 16 pro"] } }, query: "iPhone   16 Pro", expected: true },
      { targeting: { query_match: { mode: "contains", patterns: ["iphone"] } }, query: "buy iPhone 16", expected: true },
      { targeting: { query_match: { mode: "regex", patterns: ["^iphone\\s+16"] } }, query: "iphone 16 pro", expected: true },
      {
        targeting: { query_match: { mode: "query_set_hashes", query_hashes: [queryHash("iphone 16 pro")] } },
        query: "iphone 16 pro",
        expected: true,
      },
    ];

    for (const testCase of cases) {
      const client = clientWith(
        (async () =>
          jsonResponse(configOf([experiment({ targeting: testCase.targeting })]))) as typeof fetch,
      );
      await client.refreshConfig();
      const assignment = client.assign({
        query: testCase.query,
        queryHash: queryHash(testCase.query),
        traceId: "trace",
        userContext: { user_id: "u_1" },
      });
      expect(Boolean(assignment), JSON.stringify(testCase.targeting)).toBe(testCase.expected);
      client.stop();
    }

    const invalid = clientWith(
      (async () =>
        jsonResponse(
          configOf([
            experiment({ targeting: { query_match: { mode: "regex", patterns: ["("] } } }),
          ]),
        )) as typeof fetch,
    );
    await invalid.refreshConfig();
    expect(
      invalid.assign({ query: "anything", queryHash: queryHash("anything"), traceId: "t" }),
    ).toBeNull();
    invalid.stop();
  });

  it("uses the server resolve result within the timeout budget", async () => {
    const config = configOf([
      experiment({
        requiresServerResolve: true,
        variants: [
          { variant_key: "control", weight: 50, ruleset_version: null },
          { variant_key: "treatment_a", weight: 50, ruleset_version: "rp-main-v12" },
        ],
      }),
    ]);
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/v1/assignment/resolve")) {
        return jsonResponse({
          experiment_id: "exp_101",
          variant_key: "treatment_a",
          config_version: 9,
          ruleset_version: "rp-main-v12",
        });
      }
      return jsonResponse(config);
    }) as typeof fetch;

    const client = clientWith(fetchImpl);
    await client.refreshConfig();
    const assignment = await client.assignForRequest({
      query: "phone",
      queryHash: queryHash("phone"),
      traceId: "trace",
      userContext: { user_id: "u_1" },
    });
    expect(assignment?.variant_key).toBe("treatment_a");
    expect(assignment?.config_version).toBe(9);
    expect(assignment?.source).toBe("server");
    client.stop();
  });

  it("accepts the aligned { variant_key, assignment } resolve response shape", async () => {
    const config = configOf([
      experiment({
        requiresServerResolve: true,
        trigger: { type: "result_diff" },
      }),
    ]);
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/v1/assignment/resolve")) {
        return jsonResponse({
          variant_key: "treatment_a",
          assignment: {
            experiment_id: "exp_101",
            variant_key: "treatment_a",
            config_version: 9,
            ruleset_version: "rp-main-v12",
            payload: { note: "server" },
          },
        });
      }
      return jsonResponse(config);
    }) as typeof fetch;

    const client = clientWith(fetchImpl);
    await client.refreshConfig();
    const assignment = await client.assignForRequest({
      query: "phone",
      queryHash: queryHash("phone"),
      traceId: "trace",
      userContext: { user_id: "u_1" },
    });
    expect(assignment).toMatchObject({
      experiment_id: "exp_101",
      variant_key: "treatment_a",
      config_version: 9,
      ruleset_version: "rp-main-v12",
      payload: { note: "server" },
      source: "server",
    });
    client.stop();
  });

  it("falls back to the control group when resolve exceeds 150ms", async () => {
    const config = configOf([experiment({ requiresServerResolve: true })]);
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/v1/assignment/resolve")) {
        return new Promise<Response>(() => undefined);
      }
      return jsonResponse(config);
    }) as typeof fetch;

    const client = clientWith(fetchImpl, { resolveTimeoutMs: 20 });
    await client.refreshConfig();
    const assignment = await client.assignForRequest({
      query: "phone",
      queryHash: queryHash("phone"),
      traceId: "trace",
      userContext: { user_id: "u_1" },
    });
    expect(assignment?.variant_key).toBe("control");
    expect(assignment?.source).toBe("fallback");
    client.stop();
  });

  it("batches events, drops the oldest on overflow and keeps click/conversion passthrough", async () => {
    const bodies: Array<{ events: Array<Record<string, unknown>> }> = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return jsonResponse({ accepted: 1 });
    }) as typeof fetch;

    const client = clientWith(fetchImpl, { maxBatchSize: 100, bufferLimit: 4 });
    const baseEvent = {
      event: "exposure" as const,
      experiment_id: "exp_101",
      variant_key: "treatment_a",
      config_version: 1,
      ruleset_version: "rp-main-v12",
      query_hash: queryHash("phone"),
      result_count: 1,
      took_ms: 3,
      trace_id: "trace",
    };
    for (let index = 0; index < 5; index += 1) {
      client.trackEvent({ ...baseEvent, exposure_index: index });
    }
    expect(client.getDroppedCount()).toBe(1);
    expect(client.getBufferSize()).toBe(4);

    await client.flushEvents();
    expect(bodies.at(-1)?.events).toHaveLength(4);

    const batchClient = clientWith(fetchImpl, { maxBatchSize: 2, bufferLimit: 10 });
    batchClient.trackEvent(baseEvent);
    batchClient.trackEvent(baseEvent);
    await vi.waitFor(() => expect(bodies.at(-1)?.events).toHaveLength(2));
    batchClient.stop();

    expect(() => client.submitUserEvent({ event: "click", trace_id: "trace" })).not.toThrow();
    expect(() => client.submitUserEvent({ event: "click" })).toThrow(SearchError);
    expect(() =>
      client.submitUserEvent({
        event: "conversion",
        experiment_id: "exp_101",
        variant_key: "treatment_a",
        rank: 1,
        item_id: "sku_a",
      }),
    ).not.toThrow();
    client.stop();
  });

  it("emits exposure and zero_result automatically, but never zero_result for policy blocks", async () => {
    const bodies: Array<{ events: Array<Record<string, unknown>> }> = [];
    const config = configOf([experiment()]);
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url.includes("/v1/assignment/config")) return jsonResponse(config);
      if (url.includes("/v1/events")) {
        bodies.push(JSON.parse(String(init?.body)));
        return jsonResponse({ accepted: 1 });
      }
      if (url.includes("/v1/delivery/blocklist/active")) {
        return jsonResponse({
          schema_version: "2.0",
          blocklist_version: "gb-v2",
          compiled_at: "2026-12-13T06:00:00Z",
          blocked_queries: [{ entry_id: "gbe_1", mode: "exact", pattern: "blocked" }],
          blocked_items: [],
          blocked_categories: [],
          blocked_shops: [],
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const adapter = createFixtureAdapter({ candidates: [] });
    const runtime = createSearchLabRuntime({
      adapter,
      trafficlab: {
        baseUrl: "https://trafficlab.test",
        token: "secret-token",
        startPolling: false,
        flushIntervalMs: 0,
        fetch: fetchImpl,
      },
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: fetchImpl,
      },
    });
    await runtime.trafficlab?.refreshConfig();
    await runtime.search({ query: "no results" });
    await runtime.trafficlab?.flushEvents();
    const zeroResultEvents = bodies
      .flatMap((body) => body.events)
      .filter((event) => event.event_name === "zero_result");
    expect(zeroResultEvents).toHaveLength(1);
    expect(zeroResultEvents[0]).toMatchObject({
      props: { result_count: 0, policy_blocked: false },
      context: { query_hash: queryHash("no results") },
    });
    expect(typeof zeroResultEvents[0]?.unit_id).toBe("string");
    expect(zeroResultEvents[0]?.unit_id).not.toBe("");

    bodies.length = 0;
    await runtime.search({ query: "Blocked" });
    await runtime.trafficlab?.flushEvents();
    const allEvents = bodies.flatMap((body) => body.events);
    expect(allEvents.some((event) => event.event_name === "exposure")).toBe(true);
    expect(allEvents.some((event) => event.event_name === "zero_result")).toBe(false);
    runtime.close();
  });

  it("stays completely disabled when trafficlab is not configured", async () => {
    const fetchSpy = vi.fn();
    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "a" })] });
    const runtime = createSearchLabRuntime({ adapter });
    const response = await runtime.search({ query: "phone" });
    expect(response.meta.experiment_id).toBeNull();
    expect(response.meta.variant_key).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(runtime.trafficlab).toBeNull();
    runtime.close();
  });
});
