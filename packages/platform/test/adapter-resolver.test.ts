import { describe, expect, it } from "vitest";
import {
  createProjectAdapterResolver,
  encryptSecret,
  ProjectAdapterError,
} from "../src/index.js";
import { createTestDb, TEST_ENCRYPTION_KEY } from "./helpers.js";

const ENC_KEY = TEST_ENCRYPTION_KEY;

async function setupFixture() {
  const db = await createTestDb();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
     VALUES ('ten_1', 'demo', 'Demo', '["eval","cases","rules","experiments"]', '{}', ?, ?)`,
    [now, now],
  );
  await db.run(
    `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
     VALUES ('ten_2', 'other', 'Other', '["eval"]', '{}', ?, ?)`,
    [now, now],
  );
  await db.run(
    `INSERT INTO connectors (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
     VALUES ('con_demo', 'ten_1', 'Main Demo', 'demo', '{}', NULL, 1, ?, ?)`,
    [now, now],
  );
  const restSecrets = await encryptSecret(ENC_KEY, JSON.stringify({ token: "secret-rest-token" }));
  await db.run(
    `INSERT INTO connectors (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
     VALUES ('con_rest', 'ten_1', 'Staging REST', 'rest_json', ?, ?, 0, ?, ?)`,
    [
      JSON.stringify({
        request: { method: "POST", url: "https://search.example.test/search", body: { q: "$.query" } },
        response: { items_path: "items", total_path: "total" },
      }),
      restSecrets,
      now,
      now,
    ],
  );
  await db.run(
    `INSERT INTO projects (id, tenant_id, slug, name, primary_connector_id, staging_connector_id, field_mapping_json, status, is_default, created_at, updated_at)
     VALUES ('proj_1', 'ten_1', 'main', 'Main', 'con_demo', 'con_rest', '{}', 'active', 1, ?, ?)`,
    [now, now],
  );
  await db.run(
    `INSERT INTO projects (id, tenant_id, slug, name, primary_connector_id, staging_connector_id, field_mapping_json, status, is_default, created_at, updated_at)
     VALUES ('proj_empty', 'ten_1', 'empty', 'Empty', NULL, NULL, '{}', 'active', 0, ?, ?)`,
    [now, now],
  );
  return db;
}

describe("ProjectAdapterResolver", () => {
  it("resolves primary demo connector and executes search", async () => {
    const db = await setupFixture();
    try {
      const resolver = createProjectAdapterResolver({ db, encryptionKey: ENC_KEY });
      const resolved = await resolver.resolve({ tenantId: "ten_1", projectId: "proj_1" });
      expect(resolved.connector).toEqual({ id: "con_demo", name: "Main Demo", type: "demo" });
      const res = await resolved.adapter.search({ query: "耳机", top_k: 5 });
      expect(res.items.length).toBeGreaterThan(0);
    } finally {
      await db.close();
    }
  });

  it("resolves staging rest_json connector with decrypted bearer secret", async () => {
    const db = await setupFixture();
    try {
      let seenAuth = "";
      const resolver = createProjectAdapterResolver({
        db,
        encryptionKey: ENC_KEY,
        fetchImpl: async (_url, init) => {
          seenAuth = new Headers(init?.headers).get("authorization") ?? "";
          return new Response(
            JSON.stringify({
              total: 1,
              items: [{ item_id: "sku_1", title: "Staging Hit", price: 99 }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      });
      const resolved = await resolver.resolve({
        tenantId: "ten_1",
        projectId: "proj_1",
        env: "staging",
      });
      expect(resolved.connector).toEqual({
        id: "con_rest",
        name: "Staging REST",
        type: "rest_json",
      });
      const res = await resolved.adapter.search({ query: "耳机", top_k: 5 });
      expect(seenAuth).toBe("Bearer secret-rest-token");
      expect(res.items[0]?.item_id).toBe("sku_1");
    } finally {
      await db.close();
    }
  });

  it("throws 422 project_connector_not_configured when project has no connector", async () => {
    const db = await setupFixture();
    try {
      const resolver = createProjectAdapterResolver({ db, encryptionKey: ENC_KEY });
      await expect(
        resolver.resolve({ tenantId: "ten_1", projectId: "proj_empty" }),
      ).rejects.toMatchObject({
        status: 422,
        code: "project_connector_not_configured",
      });
    } finally {
      await db.close();
    }
  });

  it("throws 404 project_not_found for cross-tenant projects", async () => {
    const db = await setupFixture();
    try {
      const resolver = createProjectAdapterResolver({ db, encryptionKey: ENC_KEY });
      await expect(
        resolver.resolve({ tenantId: "ten_2", projectId: "proj_1" }),
      ).rejects.toBeInstanceOf(ProjectAdapterError);
      await expect(
        resolver.resolve({ tenantId: "ten_2", projectId: "proj_1" }),
      ).rejects.toMatchObject({ status: 404, code: "project_not_found" });
    } finally {
      await db.close();
    }
  });
});
