import { sha256Hex } from "@verqua/shared";
import { describe, expect, it } from "vitest";
import { createApi } from "../src/app.js";

describe("search serving integration API wiring", () => {
  it("exposes search key CRUD and serves active keys on both platform and rules delivery routes", async () => {
    const api = await createApi({
      sessionSecret: "test-secret-0123456789abcdef",
      encryptionKey: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    });

    const bootstrapRes = await api.app.request("/v1/platform/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "nonexistent@verqua.dev", password: "wrong" }),
    });
    expect(bootstrapRes.status).toBe(401);

    // Seed tenant, owner, project directly
    const at = new Date().toISOString();
    await api.db.run(
      `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
       VALUES ('t_int', 'int', 'Integration', '["eval","cases","rules","experiments"]', '{}', ?, ?)`,
      [at, at],
    );
    await api.db.run(
      `INSERT INTO projects (id, tenant_id, slug, name, status, is_default, created_at, updated_at)
       VALUES ('p_int', 't_int', 'shop', 'Shop', 'active', 1, ?, ?)`,
      [at, at],
    );
    const { hashPassword, signSessionToken } = await import("@verqua/platform");
    await api.db.run(
      `INSERT INTO users (id, email, name, password_hash, created_at)
       VALUES ('u_int', 'owner@int.test', 'Owner', ?, ?)`,
      [await hashPassword("pass123"), at],
    );
    await api.db.run(
      `INSERT INTO memberships (id, tenant_id, user_id, role, created_at)
       VALUES ('m_int', 't_int', 'u_int', 'owner', ?)`,
      [at],
    );
    const ownerToken = signSessionToken(
      { userId: "u_int", tenantId: "t_int", role: "owner" },
      "test-secret-0123456789abcdef",
    );
    const ownerHeaders = {
      authorization: `Bearer ${ownerToken}`,
      "content-type": "application/json",
    };

    // Create a Search API key
    const created = await api.app.request("/v1/platform/projects/p_int/search-keys", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ name: "Web Search" }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { key: string; item: { id: string } };
    expect(createdBody.key.startsWith("vq_live_")).toBe(true);

    // Create delivery token
    const tokenRes = await api.app.request("/v1/platform/api-tokens", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ name: "gateway", scopes: ["delivery:read"] }),
    });
    const deliveryToken = ((await tokenRes.json()) as { token: string }).token;
    const deliveryHeaders = { authorization: `Bearer ${deliveryToken}` };

    const platDelivery = await api.app.request("/v1/platform/delivery/search-keys/active", {
      headers: deliveryHeaders,
    });
    expect(platDelivery.status).toBe(200);
    const rulesDelivery = await api.app.request("/v1/rules/delivery/search-keys/active", {
      headers: deliveryHeaders,
    });
    expect(rulesDelivery.status).toBe(200);

    const platJson = (await platDelivery.json()) as {
      version: string;
      items: Array<{ key_hash: string; project_slug: string }>;
    };
    const rulesJson = (await rulesDelivery.json()) as {
      version: string;
      items: Array<{ key_hash: string; project_slug: string }>;
    };
    expect(rulesJson).toEqual(platJson);
    expect(platJson.items).toHaveLength(1);
    expect(platJson.items[0]).toMatchObject({
      key_hash: sha256Hex(createdBody.key),
      project_slug: "shop",
    });

    await api.db.close();
  });
});
