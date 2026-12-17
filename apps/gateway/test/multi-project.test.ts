import { describe, expect, it } from "vitest";
import { createGateway, loadConfig } from "../src/index.js";

describe("Gateway Multi-Project Configuration & Routing", () => {
  it("loads multi-project YAML config and routes /v1/projects/:projectSlug/search and /v1/search", async () => {
    const loaded = loadConfig({
      yaml: `
defaultProject: main-search
projects:
  main-search:
    projectId: proj_main
    adapter:
      type: demo
      mode: in-process
  shop-search:
    projectId: proj_shop
    adapter:
      type: rest_json
      request:
        method: POST
        url: https://shop.example.test/search
        body:
          q: "$.query"
      response:
        items_path: items
        total_path: total
        fields:
          item_id: item_id
          title: title
server:
  internalToken: test-internal
`,
    });

    const gateway = createGateway(loaded.config, {
      startPolling: false,
      fetch: async () =>
        new Response(
          JSON.stringify({
            total: 1,
            items: [{ item_id: "shop_sku_1", title: "Shop Search Result", price: 50 }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    const defaultRes = await gateway.app.request("/v1/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "耳机", top_k: 5 }),
    });
    expect(defaultRes.status).toBe(200);
    const defaultBody = (await defaultRes.json()) as { items: Array<{ item_id: string }> };
    expect(defaultBody.items.length).toBeGreaterThan(0);

    const shopRes = await gateway.app.request("/v1/projects/shop-search/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "咖啡机", top_k: 5 }),
    });
    expect(shopRes.status).toBe(200);
    const shopBody = (await shopRes.json()) as { items: Array<{ item_id: string }> };
    expect(shopBody.items[0]?.item_id).toBe("shop_sku_1");

    const missingRes = await gateway.app.request("/v1/projects/unknown/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "咖啡机", top_k: 5 }),
    });
    expect(missingRes.status).toBe(404);
  });
});
