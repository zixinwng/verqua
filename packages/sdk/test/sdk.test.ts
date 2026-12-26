import { describe, expect, it, vi } from "vitest";
import { bucketFor as runtimeBucketFor, queryHash as runtimeQueryHash } from "@verqua/runtime";
import {
  VerquaClient,
  VerquaSdkError,
  bucketFor,
  createVerquaClient,
  normalizeQuery,
  queryHash,
  resolveLocalAssignment,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeClient(fetchImpl: typeof fetch, overrides: Partial<ConstructorParameters<typeof VerquaClient>[0]> = {}) {
  return createVerquaClient({
    baseUrl: "https://api.verqua.test/",
    token: "vqt_test_token",
    fetchImpl,
    ...overrides,
  });
}

describe("sdk hashing and local bucketing", () => {
  it("reuses runtime queryHash / normalizeQuery / bucketFor semantics", async () => {
    expect(normalizeQuery("  iPhone   16 PRO ")).toBe("iphone 16 pro");
    expect(queryHash("iPhone 16 Pro")).toBe(runtimeQueryHash("iPhone 16 Pro"));
    expect(bucketFor("user-42", "layer_ui", "salt_123")).toBe(
      runtimeBucketFor("user-42", "layer_ui", "salt_123"),
    );
    expect(queryHash("iPhone 16 Pro")).toMatch(/^[a-f0-9]{64}$/);
  });

  it("resolves an assignment config locally with the runtime bucket function", () => {
    const salt = "salt_local";
    const layerId = "layer_local";
    let treatmentUnit = "";
    for (let index = 0; index < 20_000; index += 1) {
      const candidate = `user_${index}`;
      if (bucketFor(candidate, layerId, salt) >= 5000) {
        treatmentUnit = candidate;
        break;
      }
    }
    expect(treatmentUnit).not.toBe("");

    const config = {
      salt,
      layer: { id: layerId, name: "Search", salt },
      experiments: [
        {
          experiment_id: "exp_local",
          layer_id: layerId,
          name: "Ranking",
          status: "running",
          assignment_unit: "user" as const,
          config_version: 3,
          range_start: 0,
          range_end: 10000,
          unallocated: "control" as const,
          targeting: null,
          trigger: { type: "always" },
          query_set: null,
          requires_server_resolve: false,
          variants: [
            {
              variant_key: "control",
              sub_start: 0,
              sub_end: 5000,
              weight: 50,
              is_control: true,
              ruleset_version: null,
              payload: { ranking: "baseline" },
            },
            {
              variant_key: "treatment",
              sub_start: 5000,
              sub_end: 10000,
              weight: 50,
              is_control: false,
              ruleset_version: "rp-main-v2",
              payload: { ranking: "new" },
            },
          ],
        },
      ],
      config_version: 3,
    };

    const assignment = resolveLocalAssignment(config, {
      userId: treatmentUnit,
      query: "iPhone 16 Pro",
    });
    expect(assignment).toMatchObject({
      experiment_id: "exp_local",
      variant_key: "treatment",
      ruleset_version: "rp-main-v2",
      unit_id: treatmentUnit,
      layer_id: layerId,
      bucket: bucketFor(treatmentUnit, layerId, salt),
      source: "local",
    });
    expect(assignment?.config_version).toBe(3);
  });
});

describe("sdk VerquaClient", () => {
  it("search() posts to /v1/search with auth and returns typed response", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return jsonResponse({
        total: 1,
        took_ms: 4,
        items: [
          {
            item_id: "sku_1",
            title: "Phone",
            score: 1.2,
            rank: 1,
            category: "phone",
            brand: null,
            shop_id: null,
            price: 7999,
            image_url: null,
            attributes: {},
            raw: {},
          },
        ],
        meta: {
          trace_id: "trace_123",
          query_hash: queryHash("iphone"),
          experiment_id: null,
          variant_key: null,
          ruleset_version: "rp-main-v1",
          blocklist_version: "gb-v1",
          policy_blocked: false,
          applied_rules_count: 0,
          warnings: [],
          expanded_queries: [],
        },
      });
    }) as unknown as typeof fetch;

    const client = makeClient(fetchImpl);
    const response = await client.search({ query: "iphone", top_k: 3, trace_id: "trace_123" });
    expect(response.items).toHaveLength(1);
    expect(response.meta.trace_id).toBe("trace_123");
    expect(calls[0]!.url).toBe("https://api.verqua.test/v1/search");
    expect((calls[0]!.init as RequestInit).method).toBe("POST");
    const headers = new Headers((calls[0]!.init as RequestInit).headers);
    expect(headers.get("authorization")).toBe("Bearer vqt_test_token");
    expect(JSON.parse((calls[0]!.init as RequestInit).body as string)).toMatchObject({
      query: "iphone",
      top_k: 3,
      trace_id: "trace_123",
    });
  });

  it("trackExposure / trackZeroResult / trackClick / trackConversion post normalized events", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return jsonResponse({
        accepted: 1,
        invalid: 0,
        duplicates: 0,
        invalid_samples: [],
        alerts: [],
      });
    }) as unknown as typeof fetch;

    const client = makeClient(fetchImpl, { apiPrefix: "/api" });

    const exposure = await client.trackExposure({
      experimentId: "exp_1",
      variantKey: "treatment",
      unitId: "user_1",
      configVersion: 2,
      rulesetVersion: "rp-main-v2",
    });
    expect(exposure.accepted).toBe(1);

    const zero = await client.trackZeroResult({
      experimentId: "exp_1",
      variantKey: "treatment",
      unitId: "user_1",
      query: "iPhone 16 Pro",
      resultCount: 0,
      policyBlocked: false,
    });
    expect(zero.accepted).toBe(1);

    await client.trackClick({
      experimentId: "exp_1",
      variantKey: "treatment",
      unitId: "user_1",
      traceId: "trace_abc",
      rank: 2,
      itemId: "sku_9",
    });

    await client.trackConversion({
      experimentId: "exp_1",
      variantKey: "treatment",
      unitId: "user_1",
      traceId: "trace_abc",
      rank: 2,
      itemId: "sku_9",
      value: 199,
    });

    expect(calls).toHaveLength(4);
    expect(calls.every((call) => call.url === "https://api.verqua.test/api/experiments/events")).toBe(true);

    const events = calls.map((call) => (call.body.events as Array<Record<string, unknown>>)[0]!);
    expect(events[0]).toMatchObject({
      event_name: "exposure",
      experiment_id: "exp_1",
      variant_key: "treatment",
      unit_id: "user_1",
      config_version: 2,
      ruleset_version: "rp-main-v2",
    });
    expect(events[1]).toMatchObject({
      event_name: "zero_result",
      query_hash: queryHash("iPhone 16 Pro"),
      props: { result_count: 0, policy_blocked: false },
    });
    expect(events[2]).toMatchObject({
      event_name: "click",
      trace_id: "trace_abc",
      props: { rank: 2, item_id: "sku_9" },
    });
    expect(events[3]).toMatchObject({
      event_name: "conversion",
      props: { rank: 2, item_id: "sku_9", value: 199 },
    });
  });

  it("maps HTTP status and module_disabled to stable error codes", async () => {
    const unauthorized = makeClient((async () =>
      jsonResponse({ error: "unauthorized" }, 401)) as unknown as typeof fetch);
    await expect(unauthorized.request("GET", "/eval/rounds")).rejects.toMatchObject({
      code: "unauthorized",
      status: 401,
    });

    const disabled = makeClient((async () =>
      jsonResponse({ error: "module_disabled", module: "cases" }, 403)) as unknown as typeof fetch);
    await expect(disabled.request("GET", "/cases/clusters")).rejects.toMatchObject({
      code: "module_disabled",
      status: 403,
    });

    const notJson = makeClient((async () =>
      new Response("<html>oops</html>", { status: 200 })) as unknown as typeof fetch);
    await expect(notJson.request("GET", "/eval/rounds")).rejects.toBeInstanceOf(
      VerquaSdkError,
    );
    await expect(notJson.request("GET", "/eval/rounds")).rejects.toMatchObject({
      code: "invalid_response",
    });
  });

  it("rejects empty search queries before making a request", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const client = makeClient(fetchImpl);
    await expect(client.search({ query: "  " })).rejects.toMatchObject({
      code: "invalid_request",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("routes multi-project gateway methods with projectSlug and injects apiKey headers", async () => {
    const calls: Array<{ url: string; headers: Headers; body: unknown }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        headers: new Headers(init?.headers),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.endsWith("/search")) {
        return jsonResponse({ total: 1, items: [{ item_id: "s1" }], meta: { trace_id: "tr_1" } });
      }
      if (url.endsWith("/suggest")) {
        return jsonResponse({
          items: [{ text: "iphone 16", score: 0.9, source: "telemetry" }],
          meta: { provider_mode: "builtin", took_ms: 3, fail_open: false },
        });
      }
      if (url.endsWith("/ai-answer")) {
        return jsonResponse({
          eligible: true,
          trigger_reason: "manual",
          abstained: false,
          abstain_reason: null,
          answer_text: "Summary",
          citations: [],
          invalid_citations: [],
          sources_used: ["serp_top_k"],
          mode: "builtin_rag",
          profile_slug: "main",
          prompt_version: "ap-v1",
          ttft_ms: 10,
          total_ms: 25,
          token_count: 12,
          estimated_cost_usd: 0,
          warnings: [],
        });
      }
      if (url.endsWith("/events/click")) {
        return jsonResponse({ accepted: true, forwarded: true, event: "click" }, 202);
      }
      if (url.endsWith("/events/conversion")) {
        return jsonResponse({ accepted: true, forwarded: true, event: "conversion" }, 202);
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const client = createVerquaClient({
      baseUrl: "https://gw.verqua.test",
      projectSlug: "main-search",
      apiKey: "vq_live_secret123",
      fetchImpl,
    });

    await client.search({ query: "iphone" });
    const suggest = await client.suggest({ prefix: "iph", limit: 8 });
    const ai = await client.aiAnswer({ answer_token: "aat_123" });
    const click = await client.trackGatewayClick({ trace_id: "tr_1", item_id: "s1", rank: 1 });
    const conv = await client.trackGatewayConversion({ trace_id: "tr_1", value: 99 });

    expect(suggest.items[0]?.text).toBe("iphone 16");
    expect(ai.answer_text).toBe("Summary");
    expect(click.event).toBe("click");
    expect(conv.event).toBe("conversion");

    expect(calls.map((c) => c.url)).toEqual([
      "https://gw.verqua.test/v1/projects/main-search/search",
      "https://gw.verqua.test/v1/projects/main-search/suggest",
      "https://gw.verqua.test/v1/projects/main-search/ai-answer",
      "https://gw.verqua.test/v1/projects/main-search/events/click",
      "https://gw.verqua.test/v1/projects/main-search/events/conversion",
    ]);
    for (const call of calls) {
      expect(call.headers.get("authorization")).toBe("Bearer vq_live_secret123");
      expect(call.headers.get("x-verqua-api-key")).toBe("vq_live_secret123");
    }
  });

  it("streamAiAnswer parses chunked SSE events including meta, delta, citations, citation, abstain, and done", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      'event: meta\ndata: {"type":"meta","trace_id":"t1","profile_slug":"main","prompt_version":"v1","mode":"builtin_rag","trigger_reason":"auto"}\n\n',
      'event: delta\ndata: {"type":"delta","text":"Hello "}\n\n',
      'event: delta\ndata: {"type":"delta","text":"World"}\n\n',
      'event: citations\ndata: {"type":"citations","citations":[{"index":1,"item_id":"sku_1"}]}\n\n',
      'event: citation\ndata: {"citation":{"index":2,"item_id":"sku_2"}}\n\n',
      'event: abstain\ndata: {"type":"abstain","reason":"none"}\n\n',
      'event: done\ndata: {"type":"done","abstained":false,"ttft_ms":12,"total_ms":40,"token_count":5,"estimated_cost_usd":0,"citations_count":2,"sources_used":["serp"]}\n\n',
    ];
    // Split mid-frame to ensure buffering works across arbitrary chunk boundaries
    const full = chunks.join("");
    const splitPoints = [0, 23, 85, 190, 310, full.length];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://gw.verqua.test/v1/projects/main/ai-answer/stream");
      expect(new Headers(init?.headers).get("accept")).toBe("text/event-stream");
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < splitPoints.length - 1; i += 1) {
            controller.enqueue(encoder.encode(full.slice(splitPoints[i], splitPoints[i + 1])));
          }
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const client = createVerquaClient({
      baseUrl: "https://gw.verqua.test",
      projectSlug: "main",
      fetchImpl,
    });
    const received: Array<{ type: string }> = [];
    for await (const event of client.streamAiAnswer({ answer_token: "aat_xyz" })) {
      received.push(event);
    }
    expect(received.map((e) => e.type)).toEqual([
      "meta",
      "delta",
      "delta",
      "citations",
      "citation",
      "abstain",
      "done",
    ]);
  });

  it("streamAiAnswer surfaces HTTP errors and honors abort signals", async () => {
    const errorFetch = vi.fn(async () =>
      jsonResponse({ error: { code: "UNAUTHORIZED", message: "bad key" } }, 401),
    ) as unknown as typeof fetch;
    const errClient = createVerquaClient({ baseUrl: "https://gw.verqua.test", fetchImpl: errorFetch });
    const iter = errClient.streamAiAnswer({ query: "iphone" });
    await expect(iter.next()).rejects.toMatchObject({ code: "unauthorized", status: 401 });

    const abortController = new AbortController();
    abortController.abort();
    const slowFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      return new Response("", { status: 200 });
    }) as unknown as typeof fetch;
    const abortClient = createVerquaClient({ baseUrl: "https://gw.verqua.test", fetchImpl: slowFetch });
    await expect(
      abortClient.streamAiAnswer({ query: "iphone" }, { signal: abortController.signal }).next(),
    ).rejects.toMatchObject({ code: "timeout" });
  });
});
