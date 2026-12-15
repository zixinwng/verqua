import { describe, expect, it } from "vitest";
import { createSearchLabRuntime } from "@verqua/runtime";
import { AdapterError } from "@verqua/adapters";
import { createApp } from "../src/app.js";
import {
  baseConfig,
  blocklistOf,
  createTestApp,
  rulesetOf,
  rule,
  stubAdapter,
} from "./helpers.js";

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function post(app: ReturnType<typeof createTestApp>["app"], body: unknown, headers: Record<string, string> = {}) {
  return app.request("/v1/search", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("POST /v1/search", () => {
  it("returns the final items and the complete meta envelope", async () => {
    const { app } = createTestApp();
    const response = await post(app, { query: "iphone 16 pro", top_k: 10 });

    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(body.total).toBe(1);
    expect(body.items[0].item_id).toBe("sku_1");
    expect(body.took_ms).toBeGreaterThanOrEqual(0);
    expect(body.meta).toMatchObject({
      query_hash: expect.stringMatching(/^[0-9a-f]{64}$/u),
      experiment_id: null,
      variant_key: null,
      ruleset_version: null,
      blocklist_version: null,
      policy_blocked: false,
      applied_rules_count: 0,
      warnings: [],
      expanded_queries: [],
    });
    expect(body.meta.took_ms).toBe(body.took_ms);
    expect(body.meta.trace_id).toMatch(UUID_V7);
    expect(response.headers.get("x-searchlab-trace-id")).toBe(body.meta.trace_id);
  });

  it("echoes a caller supplied trace id in meta and the response header", async () => {
    const { app } = createTestApp();
    const traceId = "0190f4c0-0000-7000-8000-000000000001";
    const response = await post(app, { query: "phone" }, { "x-searchlab-trace-id": traceId });

    expect(response.status).toBe(200);
    expect(response.headers.get("x-searchlab-trace-id")).toBe(traceId);
    expect(((await response.json()) as any).meta.trace_id).toBe(traceId);
  });

  it("short-circuits a globally blocked query without touching the upstream adapter", async () => {
    const adapter = stubAdapter();
    const { app } = createTestApp({
      adapter,
      delivery: {
        blocklist: blocklistOf({
          blocked_queries: [{ entry_id: "gbe_1", mode: "exact", pattern: "违禁测试词" }],
        }),
      },
    });

    const response = await post(app, { query: "违禁测试词" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(body.total).toBe(0);
    expect(body.items).toEqual([]);
    expect(body.meta.policy_blocked).toBe(true);
    expect(body.meta.blocklist_version).toBe("gb-v1");
    expect(adapter.calls).toHaveLength(0);
  });

  it.each([
    ["missing query", { top_k: 10 }],
    ["blank query", { query: "   " }],
    ["zero top_k", { query: "phone", top_k: 0 }],
    ["negative top_k", { query: "phone", top_k: -1 }],
    ["float top_k", { query: "phone", top_k: 1.5 }],
    ["string top_k", { query: "phone", top_k: "10" }],
    ["negative offset", { query: "phone", offset: -2 }],
    ["non-array excludes", { query: "phone", exclude_item_ids: "sku_1" }],
  ])("rejects an invalid request body: %s", async (_label, body) => {
    const { app, adapter } = createTestApp({ adapter: stubAdapter() });
    const response = await post(app, body);

    expect(response.status).toBe(400);
    const payload = (await response.json()) as any;
    expect(payload.error.code).toBe("INVALID_REQUEST");
    expect(payload.error.message).toEqual(expect.any(String));
    expect((adapter as ReturnType<typeof stubAdapter>).calls).toHaveLength(0);
  });

  it("rejects malformed JSON with a structured 400", async () => {
    const { app } = createTestApp();
    const response = await app.request("/v1/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as any).error.code).toBe("INVALID_REQUEST");
  });

  it("honours override_ruleset_version only when the internal switch is enabled", async () => {
    const calls: string[] = [];
    const { app } = createTestApp({
      config: baseConfig({
        server: {
          port: 0,
          host: "127.0.0.1",
          internalToken: "test-internal-token",
          allowOverrideRulesetVersion: true,
        },
      }),
      delivery: {
        ruleset: rulesetOf([], "rp-main-v9"),
        calls,
      },
    });

    const response = await post(app, {
      query: "phone",
      override_ruleset_version: "rp-main-v9",
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as any).meta.ruleset_version).toBe("rp-main-v9");
    expect(calls.some((url) => url.includes("/v1/delivery/rulesets/rp-main-v9"))).toBe(true);
  });

  it("drops override_ruleset_version for untrusted callers", async () => {
    const calls: string[] = [];
    const { app } = createTestApp({
      delivery: { ruleset: rulesetOf([], "rp-main-v2"), calls },
    });

    const response = await post(app, {
      query: "phone",
      override_ruleset_version: "rp-main-v9",
    });
    expect(response.status).toBe(200);
    expect(calls.some((url) => url.includes("rp-main-v9"))).toBe(false);
  });

  it("applies rules and exposes the compiler metadata", async () => {
    const { app } = createTestApp({
      delivery: {
        ruleset: rulesetOf([
          rule({
            rule_id: "rul_synonym",
            type: "synonym",
            match: { mode: "exact", pattern: "phone" },
            payload: { direction: "one_way", terms: ["mobile"] },
          }),
        ]),
      },
    });
    const response = await post(app, { query: "phone" });
    const body = (await response.json()) as any;
    expect(body.meta.ruleset_version).toBe("rp-main-v1");
    expect(body.meta.expanded_queries).toEqual(["mobile"]);
    expect(body.meta.applied_rules_count).toBe(1);
  });

  it("maps upstream timeouts to 504 and other adapter failures to 502", async () => {
    const timeoutAdapter = stubAdapter({
      async search() {
        throw new AdapterError("timeout", "upstream timed out", { retryable: true });
      },
    });
    const { app: timeoutApp } = createTestApp({ adapter: timeoutAdapter });
    const timeoutResponse = await post(timeoutApp, { query: "phone" });
    expect(timeoutResponse.status).toBe(504);
    expect(((await timeoutResponse.json()) as any).error.code).toBe("timeout");

    const failedAdapter = stubAdapter({
      async search() {
        throw new AdapterError("http_error", "upstream 500", { status: 500 });
      },
    });
    const { app: failedApp } = createTestApp({ adapter: failedAdapter });
    const failedResponse = await post(failedApp, { query: "phone" });
    expect(failedResponse.status).toBe(502);
    expect(((await failedResponse.json()) as any).error.code).toBe("http_error");
  });

  it("keeps searching when RulePilot is unreachable", async () => {
    const adapter = stubAdapter();
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: (async () => {
          throw new Error("network down");
        }) as unknown as typeof fetch,
      },
    });
    const app = createApp({ config: baseConfig(), runtime, adapter });
    try {
      const response = await post(app, { query: "phone" });
      expect(response.status).toBe(200);
      const body = (await response.json()) as any;
      expect(body.items).toHaveLength(1);
      expect(body.meta.ruleset_version).toBeNull();
      expect(body.meta.blocklist_version).toBeNull();
    } finally {
      runtime.close();
    }
  });

  it("returns a structured 404 for unknown routes", async () => {
    const { app } = createTestApp();
    const response = await app.request("/nope");
    expect(response.status).toBe(404);
    expect(((await response.json()) as any).error.code).toBe("NOT_FOUND");
  });
});
