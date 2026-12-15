import { describe, expect, it } from "vitest";
import { SearchError } from "@verqua/runtime";
import {
  AdapterError,
  createRestJsonAdapter,
  resolvePath,
  type RestJsonAdapterConfig,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const minimalConfig: RestJsonAdapterConfig = {
  request: { url: "https://search.test/v1/search" },
  response: { items_path: "data.hits", fields: { item_id: "id" } },
};

const payload = { data: { hits: [{ id: "sku_a", name: "A" }], total: 1 } };

describe("AdapterError", () => {
  it("is a structured SearchError so the runtime keeps its fail-open contract", () => {
    const cause = new Error("boom");
    const error = new AdapterError("http_error", "upstream exploded", {
      status: 502,
      retryable: true,
      details: { summary: "bad gateway" },
      cause,
    });

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(SearchError);
    expect(error.name).toBe("AdapterError");
    expect(error.code).toBe("http_error");
    expect(error.status).toBe(502);
    expect(error.retryable).toBe(true);
    expect(error.details).toEqual({ summary: "bad gateway" });
    expect(error.cause).toBe(cause);
  });

  it("defaults retryable to false", () => {
    expect(new AdapterError("config_error", "bad config").retryable).toBe(false);
  });
});

describe("adapter protocol", () => {
  it("declares capabilities and omits fetchByIds when unsupported", () => {
    const adapter = createRestJsonAdapter(minimalConfig);

    expect(adapter.capabilities).toMatchObject({
      fetchByIds: false,
      exclude_item_ids: false,
      synonym_expansion: false,
      category_filter: false,
    });
    expect(adapter.fetchByIds).toBeUndefined();
    expect(typeof adapter.search).toBe("function");
    expect(typeof adapter.healthCheck).toBe("function");
  });

  it("advertises category filter push-down only when filters are mapped", () => {
    const adapter = createRestJsonAdapter({
      ...minimalConfig,
      request: { ...minimalConfig.request, body: { filters: "$.filters" } },
    });

    expect(adapter.capabilities).toMatchObject({ category_filter: true });
  });

  it("reports a healthy probe and an unhealthy probe without throwing", async () => {
    let status = 200;
    const adapter = createRestJsonAdapter({
      ...minimalConfig,
      health_url: "https://search.test/healthz",
      fetch: (async () => new Response("ok", { status })) as typeof fetch,
    });

    await expect(adapter.healthCheck!()).resolves.toMatchObject({
      healthy: true,
      details: { status: 200, probe: "https://search.test/healthz" },
    });

    status = 503;
    await expect(adapter.healthCheck!()).resolves.toMatchObject({ healthy: false });
  });

  it("keeps the configured health probe optional", async () => {
    const adapter = createRestJsonAdapter({
      ...minimalConfig,
      fetch: (async () => jsonResponse(payload)) as typeof fetch,
    });

    await expect(adapter.healthCheck!()).resolves.toMatchObject({
      healthy: true,
      details: { probe: "not_configured" },
    });
  });

  it("maps an upstream timeout to a retryable AdapterError", async () => {
    const adapter = createRestJsonAdapter({
      ...minimalConfig,
      timeoutMs: 5,
      fetch: (async () => new Promise<Response>(() => {})) as typeof fetch,
    });

    const error = await adapter.search({ query: "手机" }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AdapterError);
    expect((error as AdapterError).code).toBe("timeout");
    expect((error as AdapterError).retryable).toBe(true);
  });

  it("maps a non-2xx response to an http_error with the status and a body summary", async () => {
    const adapter = createRestJsonAdapter({
      ...minimalConfig,
      fetch: (async () => new Response("upstream is down", { status: 500 })) as typeof fetch,
    });

    const error = await adapter.search({ query: "手机" }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AdapterError);
    expect((error as AdapterError).code).toBe("http_error");
    expect((error as AdapterError).status).toBe(500);
    expect((error as AdapterError).retryable).toBe(true);
    expect((error as AdapterError).details).toMatchObject({ status: 500, summary: "upstream is down" });
  });

  it("treats a 4xx response as non-retryable", async () => {
    const adapter = createRestJsonAdapter({
      ...minimalConfig,
      fetch: (async () => new Response("bad request", { status: 400 })) as typeof fetch,
    });

    const error = await adapter.search({ query: "手机" }).catch((cause: unknown) => cause);
    expect((error as AdapterError).code).toBe("http_error");
    expect((error as AdapterError).retryable).toBe(false);
  });

  it("maps malformed JSON to invalid_response", async () => {
    const adapter = createRestJsonAdapter({
      ...minimalConfig,
      fetch: (async () => new Response("{not json", { status: 200 })) as typeof fetch,
    });

    const error = await adapter.search({ query: "手机" }).catch((cause: unknown) => cause);
    expect((error as AdapterError).code).toBe("invalid_response");
  });

  it("maps transport failures to request_failed", async () => {
    const adapter = createRestJsonAdapter({
      ...minimalConfig,
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });

    const error = await adapter.search({ query: "手机" }).catch((cause: unknown) => cause);
    expect((error as AdapterError).code).toBe("request_failed");
    expect((error as AdapterError).retryable).toBe(true);
  });

  it("decodes dot paths, array indexes and the JSONPath prefix", () => {
    const source = { data: { hits: [{ id: "a" }] }, total: { value: 3 } };

    expect(resolvePath(source, "data.hits.0.id")).toBe("a");
    expect(resolvePath(source, "data.hits[0].id")).toBe("a");
    expect(resolvePath(source, "$.data.hits[0].id")).toBe("a");
    expect(resolvePath(source, "total.value")).toBe(3);
    expect(resolvePath(source, "missing.path")).toBeUndefined();
    expect(resolvePath(null, "a.b")).toBeUndefined();
  });
});
