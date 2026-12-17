import { describe, expect, it } from "vitest";
import { createProjectAdapterResolver } from "@verqua/platform";
import { createRulesRoutes, RulesService } from "../src/index.js";
import {
  OWNER_ID,
  PROJECT_ID,
  sessionToken,
  setupRulesDb,
  TENANT_ID,
  TEST_SESSION_SECRET,
} from "./helpers.js";

const TEST_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async function setupSandboxFixture() {
  const db = await setupRulesDb();
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO connectors (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
     VALUES ('con_main', ?, 'Main Search', 'demo', '{}', NULL, 1, ?, ?)`,
    [TENANT_ID, now, now],
  );
  await db.run(
    `INSERT INTO connectors (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
     VALUES ('con_staging', ?, 'Staging REST', 'rest_json', ?, NULL, 0, ?, ?)`,
    [
      TENANT_ID,
      JSON.stringify({
        request: { method: "POST", url: "https://staging.example.test/search", body: { q: "$.query" } },
        response: { items_path: "items", total_path: "total", fields: { item_id: "item_id", title: "title" } },
      }),
      now,
      now,
    ],
  );
  await db.run(
    `INSERT INTO projects (id, tenant_id, slug, name, primary_connector_id, staging_connector_id, field_mapping_json, status, is_default, created_at, updated_at)
     VALUES ('proj_shop', ?, 'shop', 'Shop', 'con_main', 'con_staging', '{}', 'active', 0, ?, ?)`,
    [TENANT_ID, now, now],
  );
  await db.run(
    `INSERT INTO projects (id, tenant_id, slug, name, primary_connector_id, staging_connector_id, field_mapping_json, status, is_default, created_at, updated_at)
     VALUES ('proj_noconn', ?, 'no-conn', 'No Connector', NULL, NULL, '{}', 'active', 0, ?, ?)`,
    [TENANT_ID, now, now],
  );
  await db.run(
    `UPDATE projects SET primary_connector_id = 'con_main' WHERE id = ?`,
    [PROJECT_ID],
  );

  const resolver = createProjectAdapterResolver({
    db,
    encryptionKey: TEST_ENCRYPTION_KEY,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          total: 1,
          items: [{ item_id: "sku_staging_1", title: "Staging Product", price: 199 }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });

  const service = new RulesService({ db, adapterResolver: resolver });
  const app = createRulesRoutes({
    db,
    sessionSecret: TEST_SESSION_SECRET,
    service,
  });
  const token = sessionToken();
  return { db, service, app, token };
}

describe("Rules Sandbox with ProjectAdapterResolver & Two-Tier Blocklist", () => {
  it("uses project primary connector and merges org + project blocklist", async () => {
    const { db, service, app, token } = await setupSandboxFixture();
    try {
      await service.addBlocklistEntries(TENANT_ID, {
        project_id: null,
        entries: [{ dimension: "blocked_query", value: "违禁词" }],
      });
      await service.addBlocklistEntries(TENANT_ID, {
        project_id: "proj_shop",
        entries: [{ dimension: "blocked_query", value: "刷单店" }],
      });

      const res = await app.request("/sandbox/preview", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          project_id: "proj_shop",
          query: "违禁词",
          rules: [],
        }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        connector: { id: string; name: string; type: string };
        blocklist: { blocked_queries: Array<{ pattern: string }> };
        result: { items: unknown[]; total: number };
      };
      expect(body.connector).toEqual({ id: "con_main", name: "Main Search", type: "demo" });
      expect(body.blocklist.blocked_queries.map((q) => q.pattern).sort()).toEqual(["刷单店", "违禁词"]);
      expect(body.result.items).toEqual([]);
      expect(body.result.total).toBe(0);
    } finally {
      await db.close();
    }
  });

  it("supports env: 'staging' to preview against staging connector", async () => {
    const { db, app, token } = await setupSandboxFixture();
    try {
      const res = await app.request("/sandbox/preview", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          project_id: "proj_shop",
          env: "staging",
          query: "耳机",
          rules: [],
        }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        connector: { id: string; type: string };
        result: { items: Array<{ item_id: string }> };
      };
      expect(body.connector).toMatchObject({ id: "con_staging", type: "rest_json" });
      expect(body.result.items[0]?.item_id).toBe("sku_staging_1");
    } finally {
      await db.close();
    }
  });

  it("returns 422 project_connector_not_configured when project has no connector", async () => {
    const { db, app, token } = await setupSandboxFixture();
    try {
      const res = await app.request("/sandbox/preview", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          project_id: "proj_noconn",
          query: "耳机",
          rules: [],
        }),
      });
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ error: "project_connector_not_configured" });
    } finally {
      await db.close();
    }
  });
});
