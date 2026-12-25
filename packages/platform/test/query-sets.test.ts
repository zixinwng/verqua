import { beforeEach, describe, expect, it } from "vitest";
import {
  createPlatformRoutes,
  loadQuerySetQueries,
  signSessionToken,
  type PlatformDatabase,
} from "../src/index.js";
import {
  createTestDb,
  seedTenant,
  TENANT_ID,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
} from "./helpers.js";

async function setup() {
  const db = await createTestDb();
  await seedTenant(db);
  const at = "2026-12-16T00:00:00.000Z";
  await db.run(
    `INSERT INTO connectors (id, tenant_id, name, type, config_json, is_default, created_at, updated_at)
     VALUES (?, ?, ?, 'demo', '{}', 1, ?, ?)`,
    ["con_demo", TENANT_ID, "Demo", at, at],
  );
  await db.run(
    `INSERT INTO projects (id, tenant_id, slug, name, primary_connector_id, field_mapping_json, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, '{}', 'active', 1, ?, ?)`,
    ["proj_main", TENANT_ID, "main", "Main", "con_demo", at, at],
  );
  const app = createPlatformRoutes({
    db,
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
  });
  const token = signSessionToken(
    { userId: "usr_owner", tenantId: TENANT_ID, role: "owner" },
    TEST_SESSION_SECRET,
  );
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  return { db, app, headers };
}

describe("platform query sets", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it("creates, versions, exports and deletes project-scoped query sets", async () => {
    const create = await ctx.app.request("/query-sets", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({
        project_id: "proj_main",
        name: "Regression Set",
        slug: "regression-set",
        kind: "regression",
        queries: ["蓝牙耳机", { query: "降噪耳机", category: "3C", daily_pv: 120, tags: ["hot"] }],
      }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json()) as {
      item: { id: string; version: number; item_count: number };
      items: Array<{ query: string; query_hash: string }>;
    };
    expect(created.item.version).toBe(1);
    expect(created.item.item_count).toBe(2);
    expect(created.items.map((item) => item.query).sort()).toEqual(["降噪耳机", "蓝牙耳机"].sort());
    const setId = created.item.id;

    const detail = await ctx.app.request(`/query-sets/${setId}`, { headers: ctx.headers });
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as { item: { version: number }; items: unknown[] };
    expect(detailBody.item.version).toBe(1);
    expect(detailBody.items).toHaveLength(2);

    const add = await ctx.app.request(`/query-sets/${setId}/items`, {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({ queries: ["耳机套", "降噪耳机"] }),
    });
    expect(add.status).toBe(200);
    const added = (await add.json()) as {
      item: { version: number; item_count: number };
      added: number;
      updated: number;
    };
    expect(added.item.version).toBe(2);
    expect(added.item.item_count).toBe(3);
    expect(added.added).toBe(1);
    expect(added.updated).toBe(1);

    const exported = await ctx.app.request(`/query-sets/${setId}/export`, {
      headers: ctx.headers,
    });
    expect(exported.status).toBe(200);
    expect(await exported.json()).toMatchObject({
      queries: expect.arrayContaining(["蓝牙耳机", "降噪耳机", "耳机套"]),
    });

    const list = await ctx.app.request("/query-sets?project_id=proj_main&kind=regression", {
      headers: ctx.headers,
    });
    const listBody = (await list.json()) as { items: Array<{ id: string }> };
    expect(listBody.items.map((item) => item.id)).toEqual([setId]);

    const itemId = (detailBody.items as Array<{ id: string; query: string }>).find(
      (item) => item.query === "蓝牙耳机",
    )!.id;
    const removeItem = await ctx.app.request(`/query-sets/${setId}/items/${itemId}`, {
      method: "DELETE",
      headers: ctx.headers,
    });
    expect(removeItem.status).toBe(200);
    expect(await removeItem.json()).toMatchObject({ deleted: true, version: 3 });

    const removeSet = await ctx.app.request(`/query-sets/${setId}`, {
      method: "DELETE",
      headers: ctx.headers,
    });
    expect(removeSet.status).toBe(200);
    const gone = await ctx.app.request(`/query-sets/${setId}`, { headers: ctx.headers });
    expect(gone.status).toBe(404);
  });

  it("loads ordered query-set queries with an optional limit for read-only consumers", async () => {
    const create = await ctx.app.request("/query-sets", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({
        project_id: "proj_main",
        name: "Batch Set",
        slug: "batch-set",
        kind: "regression",
        queries: ["first", "second", "third"],
      }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json()) as { item: { id: string } };

    const ordered = await ctx.db.all<{ query: string }>(
      "SELECT query FROM query_set_items WHERE query_set_id = ? ORDER BY created_at ASC, id ASC",
      [created.item.id],
    );
    const all = await loadQuerySetQueries(ctx.db, TENANT_ID, created.item.id);
    expect(all?.queries).toEqual(ordered.map((row) => row.query));
    expect(all?.queries).toHaveLength(3);
    const limited = await loadQuerySetQueries(ctx.db, TENANT_ID, created.item.id, 2);
    expect(limited?.queries).toEqual(ordered.slice(0, 2).map((row) => row.query));
    expect(limited?.querySet.item_count).toBe(3);
    expect(await loadQuerySetQueries(ctx.db, TENANT_ID, "missing")).toBeNull();
  });

  it("rejects duplicate slugs, invalid kinds, and cross-project listing leakage", async () => {
    const badKind = await ctx.app.request("/query-sets", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({ project_id: "proj_main", name: "Bad", slug: "bad", kind: "nope" }),
    });
    expect(badKind.status).toBe(400);

    const first = await ctx.app.request("/query-sets", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({ project_id: "proj_main", name: "Head", slug: "head", kind: "head" }),
    });
    expect(first.status).toBe(201);
    const duplicate = await ctx.app.request("/query-sets", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({ project_id: "proj_main", name: "Head 2", slug: "head", kind: "head" }),
    });
    expect(duplicate.status).toBe(409);

    const at = "2026-12-16T00:00:00.000Z";
    await ctx.db.run(
      `INSERT INTO projects (id, tenant_id, slug, name, field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, '{}', 'active', 0, ?, ?)`,
      ["proj_other", TENANT_ID, "other", "Other", at, at],
    );
    const other = await ctx.app.request("/query-sets?project_id=proj_other", {
      headers: ctx.headers,
    });
    expect(await other.json()).toEqual({ items: [] });
  });

  it("filters query sets case-insensitively by search across name, slug, and description", async () => {
    const firstRes = await ctx.app.request("/query-sets", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({
        project_id: "proj_main",
        name: "Electronics Head",
        slug: "elec-head",
        kind: "head",
        description: "Top phone queries",
      }),
    });
    expect(firstRes.status).toBe(201);
    const secondRes = await ctx.app.request("/query-sets", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({
        project_id: "proj_main",
        name: "Apparel Tail",
        slug: "apparel-tail",
        kind: "tail",
        description: "Seasonal coats",
      }),
    });
    expect(secondRes.status).toBe(201);

    const byName = await ctx.app.request("/query-sets?search=ELECTRONICS", {
      headers: ctx.headers,
    });
    const byNameBody = (await byName.json()) as { items: Array<{ slug: string }> };
    expect(byNameBody.items.map((item) => item.slug)).toEqual(["elec-head"]);

    const byDesc = await ctx.app.request("/query-sets?search=coats", {
      headers: ctx.headers,
    });
    const byDescBody = (await byDesc.json()) as { items: Array<{ slug: string }> };
    expect(byDescBody.items.map((item) => item.slug)).toEqual(["apparel-tail"]);
  });
});
