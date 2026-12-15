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
    await expect(unauthorized.request("GET", "/eval/projects")).rejects.toMatchObject({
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
    await expect(notJson.request("GET", "/eval/projects")).rejects.toBeInstanceOf(
      VerquaSdkError,
    );
    await expect(notJson.request("GET", "/eval/projects")).rejects.toMatchObject({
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
});
