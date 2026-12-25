import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import {
  seedTenant,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
} from "./helpers.js";

describe("Search core enhancements API (connector schema/introspect/dry-run + QU)", () => {
  it("exposes connector introspect, dry-run, project-schema, QU CRUD/CSV import/preview, and delivery endpoint", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/products/_mapping")) {
        return new Response(
          JSON.stringify({
            products: {
              mappings: {
                properties: {
                  sku_id: { type: "keyword" },
                  title: { type: "text", fields: { keyword: { type: "keyword" } } },
                  price_cent: { type: "long" },
                  sales_30d: { type: "integer" },
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/products/_search")) {
        return new Response(
          JSON.stringify({
            took: 2,
            hits: {
              total: { value: 1 },
              hits: [
                {
                  _id: "doc_1",
                  _score: 4.5,
                  _source: { sku_id: "S1", title: "Apple 16 Pro", price_cent: 799900, sales_30d: 90 },
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      fetchImpl,
    });
    const seeded = await seedTenant(api.db);
    const headers = {
      authorization: `Bearer ${seeded.token}`,
      "content-type": "application/json",
    };

    const introspectRes = await api.app.request("/api/platform/connectors/introspect", {
      method: "POST",
      headers,
      body: JSON.stringify({
        type: "elasticsearch",
        baseUrl: "https://es.test",
        index: "products",
      }),
    });
    expect(introspectRes.status).toBe(200);
    const introspect = (await introspectRes.json()) as {
      recommended_schema: Array<{ logical_name: string; transform?: { scale?: number } }>;
    };
    expect(introspect.recommended_schema.find((f) => f.logical_name === "price")?.transform?.scale).toBe(0.01);

    const conRes = await api.app.request("/api/platform/connectors", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "ES Test",
        type: "elasticsearch",
        config: {
          baseUrl: "https://es.test",
          index: "products",
          schema: introspect.recommended_schema,
        },
      }),
    });
    expect(conRes.status).toBe(201);
    const connector = ((await conRes.json()) as { item: { id: string } }).item;

    const projRes = await api.app.request("/api/platform/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Main",
        slug: "main",
        primary_connector_id: connector.id,
        is_default: true,
      }),
    });
    expect(projRes.status).toBe(201);
    const project = ((await projRes.json()) as { item: { id: string } }).item;

    const schemaRes = await api.app.request(
      `/api/platform/connectors/project-schema?project_id=${project.id}`,
      { headers },
    );
    expect(schemaRes.status).toBe(200);
    const projSchema = (await schemaRes.json()) as {
      connector_id: string;
      feature_eligible_fields: Array<{ logical_name: string }>;
    };
    expect(projSchema.connector_id).toBe(connector.id);
    expect(projSchema.feature_eligible_fields.some((f) => f.logical_name === "sales_30d")).toBe(true);

    const dryRunRes = await api.app.request("/api/platform/connectors/dry-run", {
      method: "POST",
      headers,
      body: JSON.stringify({ connector_id: connector.id, query: "iphone" }),
    });
    expect(dryRunRes.status).toBe(200);
    const dryRun = (await dryRunRes.json()) as { mapped_items: Array<{ price: number }> };
    expect(dryRun.mapped_items[0]?.price).toBe(7999);

    // QU config + CSV import + preview + delivery
    const quCfgRes = await api.app.request(`/api/qu/projects/${project.id}/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: true, mode: "builtin", min_recall_fallback: 2 }),
    });
    expect(quCfgRes.status).toBe(200);

    const importRes = await api.app.request(`/api/qu/projects/${project.id}/dictionary/import`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        csv: "term,entity_type,required,weight,target_fields\n苹果,brand,true,3,brand|title\n16 pro,model,true,3.5,title",
      }),
    });
    expect(importRes.status).toBe(200);
    expect(await importRes.json()).toMatchObject({ imported: 2, updated: 0, total: 2 });

    const previewRes = await api.app.request(`/api/qu/projects/${project.id}/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({ query: "苹果 16 pro 便宜" }),
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      parsed_query: { extracted_sort: { field: string; order: string } };
    };
    expect(preview.parsed_query.extracted_sort).toEqual({ field: "price", order: "asc" });

    const tokRes = await api.app.request("/api/platform/api-tokens", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "gw", scopes: ["delivery:read"] }),
    });
    const deliveryToken = ((await tokRes.json()) as { token: string }).token;
    const deliveryRes = await api.app.request(
      `/v1/rules/delivery/qu/active?project_id=${project.id}`,
      { headers: { authorization: `Bearer ${deliveryToken}` } },
    );
    expect(deliveryRes.status).toBe(200);
    const delivery = (await deliveryRes.json()) as { config: { enabled: boolean; dictionary: unknown[] } };
    expect(delivery.config.enabled).toBe(true);
    expect(delivery.config.dictionary).toHaveLength(2);
  });
});
