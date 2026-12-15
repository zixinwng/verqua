import { afterEach, describe, expect, it } from "vitest";
import { startDemoSearchServer, type DemoSearchServer } from "../src/server.js";

let server: DemoSearchServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(): Promise<string> {
  server = await startDemoSearchServer({ port: 0 });
  return server.url;
}

describe("demo-search HTTP server", () => {
  it("binds an ephemeral port and answers health checks", async () => {
    const base = await start();

    expect(server!.port).toBeGreaterThan(0);
    const response = await fetch(`${base}/healthz`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok", catalog_version: "demo-v1" });
  });

  it("serves searches over POST /v1/search", async () => {
    const base = await start();

    const response = await fetch(`${base}/v1/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "手机壳", top_k: 3 }),
    });
    const payload = (await response.json()) as {
      total: number;
      items: Array<{ item_id: string; category: string }>;
    };

    expect(response.status).toBe(200);
    expect(payload.total).toBeGreaterThan(0);
    expect(payload.items).toHaveLength(3);
    expect(payload.items[0]!.category).toBe("配件");
  });

  it("serves metadata lookups over POST and GET /v1/items", async () => {
    const base = await start();
    const search = (await (
      await fetch(`${base}/v1/search`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "手机壳", top_k: 1 }),
      })
    ).json()) as { items: Array<{ item_id: string }> };
    const id = search.items[0]!.item_id;

    const post = await fetch(`${base}/v1/items`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [id, "sku_missing"] }),
    });
    const get = await fetch(`${base}/v1/items?ids=${encodeURIComponent(id)},sku_missing`);

    for (const response of [post, get]) {
      expect(response.status).toBe(200);
      const payload = (await response.json()) as { items: Array<{ item_id: string }> };
      expect(payload.items.map((item) => item.item_id)).toEqual([id]);
    }
  });

  it("reports catalog statistics", async () => {
    const base = await start();

    const response = await fetch(`${base}/v1/stats`);
    const payload = (await response.json()) as { total: number; catalog_version: string };

    expect(payload.catalog_version).toBe("demo-v1");
    expect(payload.total).toBeGreaterThanOrEqual(200);
  });

  it("rejects malformed bodies and unknown routes", async () => {
    const base = await start();

    const badBody = await fetch(`${base}/v1/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    const missingRoute = await fetch(`${base}/nope`);

    expect(badBody.status).toBe(400);
    expect(missingRoute.status).toBe(404);
  });
});
