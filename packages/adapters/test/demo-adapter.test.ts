import { afterEach, describe, expect, it } from "vitest";
import { createDemoSearchEngine } from "@verqua/demo-search";
import { startDemoSearchServer, type DemoSearchServer } from "@verqua/demo-search/server";
import { AdapterError, createDemoAdapter } from "../src/index.js";

let server: DemoSearchServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function startServer(): Promise<string> {
  server = await startDemoSearchServer({ port: 0 });
  return server.url;
}

describe("demo adapter", () => {
  it("works in-process with zero configuration", async () => {
    const adapter = createDemoAdapter();

    expect(adapter.capabilities).toMatchObject({
      fetchByIds: true,
      exclude_item_ids: true,
      synonym_expansion: true,
      category_filter: true,
    });

    const response = await adapter.search({ query: "手机壳", top_k: 3 });
    expect(response.total).toBeGreaterThan(0);
    expect(response.items[0]!.category).toBe("配件");

    const item = await adapter.fetchByIds!([response.items[0]!.item_id]);
    expect(item).toHaveLength(1);

    await expect(adapter.healthCheck!()).resolves.toMatchObject({
      healthy: true,
      details: { mode: "in-process", catalog_version: "demo-v2" },
    });
  });

  it("accepts an injected engine instance", async () => {
    const engine = createDemoSearchEngine();
    const adapter = createDemoAdapter({ engine });

    const response = await adapter.search({ query: "防晒冰袖男" });
    expect(response).toEqual({ total: 0, took_ms: expect.any(Number), items: [] });
  });

  it("matches the in-process results over HTTP", async () => {
    const baseUrl = await startServer();
    const inProcess = createDemoAdapter();
    const overHttp = createDemoAdapter({ mode: "http", baseUrl });

    for (const query of ["手机壳", "iphone16pro", "冰袖 男士 防晒", "违禁测试词"]) {
      const [local, remote] = await Promise.all([
        inProcess.search({ query, top_k: 10 }),
        overHttp.search({ query, top_k: 10 }),
      ]);
      expect(remote.total, query).toBe(local.total);
      expect(remote.items.map((item) => item.item_id), query).toEqual(
        local.items.map((item) => item.item_id),
      );
      expect(remote.items[0]?.score, query).toBe(local.items[0]?.score);
    }

    const ids = (await inProcess.search({ query: "手机壳", top_k: 2 })).items.map((item) => item.item_id);
    const localById = await inProcess.fetchByIds!([...ids, "sku_missing"]);
    const remoteById = await overHttp.fetchByIds!([...ids, "sku_missing"]);

    expect(remoteById.map((item) => item.item_id)).toEqual(localById.map((item) => item.item_id));
    await expect(overHttp.healthCheck!()).resolves.toMatchObject({ healthy: true });
  });

  it("forwards synonym expansions to the demo engine", async () => {
    const adapter = createDemoAdapter();

    const raw = await adapter.search({ query: "iphone16pro", top_k: 20 });
    const expanded = await adapter.search({
      query: "iphone16pro",
      top_k: 20,
      extra: { expanded_queries: ["iphone 16 pro"] },
    });

    const rawPhone = raw.items.find((item) => item.category === "手机");
    const expandedPhone = expanded.items.find((item) => item.category === "手机");

    expect(raw.items[0]!.category).toBe("配件");
    expect(rawPhone?.score).toBe(2);
    expect(expandedPhone?.score).toBe(3);
    expect(expanded.total).toBeGreaterThanOrEqual(raw.total);
  });

  it("maps HTTP transport failures to AdapterError", async () => {
    const adapter = createDemoAdapter({ mode: "http", baseUrl: "http://127.0.0.1:9", timeoutMs: 50 });

    const error = await adapter.search({ query: "手机" }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AdapterError);
    expect((error as AdapterError).code).toBe("request_failed");
  });

  it("rejects an HTTP configuration without a base URL", () => {
    let captured: unknown;
    try {
      createDemoAdapter({ mode: "http" });
    } catch (error) {
      captured = error;
    }

    expect(captured).toBeInstanceOf(AdapterError);
    expect((captured as AdapterError).code).toBe("config_error");
    expect(((captured as AdapterError).details as { issues: Array<{ path: string }> }).issues[0]!.path).toBe(
      "baseUrl",
    );
  });
});
