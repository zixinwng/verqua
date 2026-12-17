import { describe, expect, it } from "vitest";
import { createProjectAdapterResolver } from "@verqua/platform";
import { createEvalRoutes } from "../src/index.js";
import { createEvalTestDb, seedEvalTenant, SESSION_SECRET, TENANT_ID } from "./helpers.js";

const TEST_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async function setupEvalConnectorFixture(options: { failQuery?: string } = {}) {
  const db = await createEvalTestDb();
  const seeded = await seedEvalTenant(db);
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO connectors (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
     VALUES ('con_eval_demo', ?, 'Eval Demo', 'demo', '{}', NULL, 1, ?, ?)`,
    [TENANT_ID, now, now],
  );
  await db.run(
    `INSERT INTO connectors (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
     VALUES ('con_eval_rest', ?, 'Eval REST', 'rest_json', ?, NULL, 0, ?, ?)`,
    [
      TENANT_ID,
      JSON.stringify({
        request: { method: "POST", url: "https://eval.example.test/search", body: { q: "$.query" } },
        response: { items_path: "items", total_path: "total", fields: { item_id: "item_id", title: "title" } },
      }),
      now,
      now,
    ],
  );
  await db.run(
    `INSERT INTO projects (id, tenant_id, slug, name, primary_connector_id, staging_connector_id, field_mapping_json, status, is_default, created_at, updated_at)
     VALUES ('proj_eval_conn', ?, 'eval-conn', 'Eval Conn', 'con_eval_demo', 'con_eval_rest', '{}', 'active', 0, ?, ?)`,
    [TENANT_ID, now, now],
  );
  await db.run(
    `INSERT INTO projects (id, tenant_id, slug, name, primary_connector_id, staging_connector_id, field_mapping_json, status, is_default, created_at, updated_at)
     VALUES ('proj_eval_empty', ?, 'eval-empty', 'Eval Empty', NULL, NULL, '{}', 'active', 0, ?, ?)`,
    [TENANT_ID, now, now],
  );

  const resolver = createProjectAdapterResolver({
    db,
    encryptionKey: TEST_ENCRYPTION_KEY,
    fetchImpl: async (_url, init) => {
      const parsed = init?.body ? (JSON.parse(String(init.body)) as { q?: string }) : {};
      if (options.failQuery && parsed.q === options.failQuery) {
        return new Response("upstream error", { status: 502 });
      }
      return new Response(
        JSON.stringify({
          total: 1,
          items: [{ item_id: `sku_${parsed.q ?? "x"}`, title: `Hit for ${parsed.q ?? "x"}`, price: 88 }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  const app = createEvalRoutes({
    db,
    sessionSecret: SESSION_SECRET,
    adapterResolver: resolver,
    registerEvents: false,
  });

  return { db, app, token: seeded.token };
}

describe("Eval Connector SERP Fetch Rounds", () => {
  it("creates round in connector mode using project primary demo connector", async () => {
    const { db, app, token } = await setupEvalConnectorFixture();
    try {
      const res = await app.request("/projects/proj_eval_conn/rounds", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Connector Demo Round",
          source_mode: "connector",
          top_k: 5,
          queries: ["耳机", "咖啡机"],
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        round: { source_mode: string; connector_id: string | null };
        queries: Array<{ text: string; items: Array<{ item_id: string }> }>;
        failed_queries: Array<{ query: string; error: string }>;
        connector: { id: string; type: string };
      };
      expect(body.round.source_mode).toBe("connector");
      expect(body.round.connector_id).toBe("con_eval_demo");
      expect(body.connector).toMatchObject({ id: "con_eval_demo", type: "demo" });
      expect(body.failed_queries).toEqual([]);
      expect(body.queries).toHaveLength(2);
      expect(body.queries[0]!.items.length).toBeGreaterThan(0);
    } finally {
      await db.close();
    }
  });

  it("records failed_queries when one query fails on staging rest_json connector", async () => {
    const { db, app, token } = await setupEvalConnectorFixture({ failQuery: "bad-query" });
    try {
      const res = await app.request("/projects/proj_eval_conn/rounds", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Connector Partial Failure Round",
          source_mode: "connector",
          env: "staging",
          queries: ["good-query", "bad-query"],
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        round: { connector_id: string | null };
        queries: Array<{ text: string; items: Array<{ item_id: string }> }>;
        failed_queries: Array<{ query: string; error: string }>;
      };
      expect(body.round.connector_id).toBe("con_eval_rest");
      expect(body.failed_queries).toHaveLength(1);
      expect(body.failed_queries[0]?.query).toBe("bad-query");
      const good = body.queries.find((q) => q.text === "good-query");
      expect(good?.items[0]?.item_id).toBe("sku_good-query");
    } finally {
      await db.close();
    }
  });

  it("returns 422 project_connector_not_configured when project has no connector", async () => {
    const { db, app, token } = await setupEvalConnectorFixture();
    try {
      const res = await app.request("/projects/proj_eval_empty/rounds", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "No Connector Round",
          source_mode: "connector",
          queries: ["耳机"],
        }),
      });
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ error: "project_connector_not_configured" });
    } finally {
      await db.close();
    }
  });
});
