import { sha256Hex } from "@verqua/shared";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createPlatformRoutes,
  signSessionToken,
  type PlatformDatabase,
} from "../src/index.js";
import {
  addMember,
  createTestDb,
  seedTenant,
  TENANT_ID,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  OWNER_ID,
  EDITOR_ID,
  VIEWER_ID,
} from "./helpers.js";

async function setup() {
  const db = await createTestDb();
  await seedTenant(db);
  await addMember(db, {
    id: EDITOR_ID,
    email: "editor@example.com",
    role: "editor",
    passwordHash: "unused",
  });
  await addMember(db, {
    id: VIEWER_ID,
    email: "viewer@example.com",
    role: "viewer",
    passwordHash: "unused",
  });
  const at = "2026-12-16T12:00:00.000Z";
  let current = new Date(at);

  await db.run(
    `INSERT INTO projects (id, tenant_id, slug, name, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', 1, ?, ?)`,
    ["proj_main", TENANT_ID, "main-search", "Main Search", at, at],
  );
  await db.run(
    `INSERT INTO projects (id, tenant_id, slug, name, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', 0, ?, ?)`,
    ["proj_merchant", TENANT_ID, "merchant-search", "Merchant Search", at, at],
  );
  await db.run(
    `INSERT INTO project_memberships (id, tenant_id, project_id, user_id, role, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'project_admin', ?, ?)`,
    ["pmem_admin", TENANT_ID, "proj_merchant", EDITOR_ID, at, at],
  );

  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    fetchCalls.push({ url, ...(init ? { init } : {}) });
    if (url.endsWith("/internal/cache/invalidate")) {
      return new Response(JSON.stringify({ invalidated: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/v1/projects/") && url.endsWith("/search")) {
      return new Response(
        JSON.stringify({
          total: 2,
          took_ms: 9,
          items: [
            { item_id: "sku_1", title: "Headphones" },
            { item_id: "sku_2", title: "Earbuds" },
          ],
          meta: {
            trace_id: "tr_proxy_1",
            ruleset_version: "rp-main-v2",
            experiment_id: "exp_1",
            variant_key: "treatment",
            ai_answer: { eligible: true, answer_token: "aat_demo" },
          },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-searchlab-trace-id": "tr_hdr_1",
          },
        },
      );
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  };

  const app = createPlatformRoutes({
    db,
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
    fetchImpl,
    gatewayInternalToken: "gw-secret",
    now: () => current,
  });

  const makeHeaders = (userId: string, role: string) => ({
    authorization: `Bearer ${signSessionToken({ userId, tenantId: TENANT_ID, role }, TEST_SESSION_SECRET)}`,
    "content-type": "application/json",
  });

  return {
    db: db as PlatformDatabase,
    app,
    fetchCalls,
    ownerHeaders: makeHeaders(OWNER_ID, "owner"),
    editorHeaders: makeHeaders(EDITOR_ID, "editor"),
    viewerHeaders: makeHeaders(VIEWER_ID, "viewer"),
    advance(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}

describe("project gateway_public_url & search API keys", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it("persists, normalizes, clears and validates gateway_public_url on projects", async () => {
    const bad = await ctx.app.request("/projects/proj_main", {
      method: "PATCH",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ gateway_public_url: "ftp://invalid.example.com" }),
    });
    expect(bad.status).toBe(400);

    const updated = await ctx.app.request("/projects/proj_main", {
      method: "PATCH",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ gateway_public_url: "https://gw.verqua.example.com///" }),
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      item: {
        id: "proj_main",
        gateway_public_url: "https://gw.verqua.example.com",
      },
    });

    const cleared = await ctx.app.request("/projects/proj_main", {
      method: "PATCH",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ gateway_public_url: "" }),
    });
    expect(cleared.status).toBe(200);
    expect((await cleared.json()).item.gateway_public_url).toBeNull();
  });

  it("creates, lists, enforces RBAC, delivers active keys with ETag, and revokes with gateway invalidation", async () => {
    // Register online gateway matching main-search
    await ctx.app.request("/gateways/heartbeat", {
      method: "POST",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({
        node_id: "node-main",
        host: "gw-main.internal:8787",
        admin_url: "http://gw-main.internal:8787",
        project_slugs: ["main-search"],
      }),
    });

    // Viewer cannot create or list
    const viewerList = await ctx.app.request("/projects/proj_main/search-keys", {
      headers: ctx.viewerHeaders,
    });
    expect(viewerList.status).toBe(403);

    // Editor cannot manage main-search, but CAN manage merchant-search (project_admin)
    const editorDenied = await ctx.app.request("/projects/proj_main/search-keys", {
      method: "POST",
      headers: ctx.editorHeaders,
      body: JSON.stringify({ name: "Denied" }),
    });
    expect(editorDenied.status).toBe(403);

    const editorAllowed = await ctx.app.request("/projects/proj_merchant/search-keys", {
      method: "POST",
      headers: ctx.editorHeaders,
      body: JSON.stringify({ name: "Merchant App", scopes: ["search", "events"] }),
    });
    expect(editorAllowed.status).toBe(201);
    const merchantBody = (await editorAllowed.json()) as {
      key: string;
      item: { id: string; key_prefix: string; scopes: string[]; status: string };
    };
    expect(merchantBody.key.startsWith("vq_live_")).toBe(true);
    expect(merchantBody.key.length).toBe("vq_live_".length + 64);
    expect(merchantBody.item.key_prefix).toBe(merchantBody.key.slice(0, 16));
    expect(merchantBody.item.scopes).toEqual(["search", "events"]);
    expect(merchantBody.item.status).toBe("active");

    // Owner creates expiring key on main-search
    const createdRes = await ctx.app.request("/projects/proj_main/search-keys", {
      method: "POST",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({
        name: "Main App",
        expires_at: "2026-12-16T13:00:00.000Z",
      }),
    });
    expect(createdRes.status).toBe(201);
    const mainBody = (await createdRes.json()) as {
      key: string;
      item: { id: string; key_hash?: string };
    };
    expect(mainBody.item.key_hash).toBeUndefined();

    // List hides key_hash & plaintext
    const listRes = await ctx.app.request("/projects/proj_main/search-keys", {
      headers: ctx.ownerHeaders,
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { items: Array<Record<string, unknown>> };
    expect(listJson.items).toHaveLength(1);
    expect(listJson.items[0]?.key_hash).toBeUndefined();
    expect(listJson.items[0]?.key).toBeUndefined();

    // Create delivery token with delivery:read
    const tokRes = await ctx.app.request("/api-tokens", {
      method: "POST",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ name: "gw-delivery", scopes: ["delivery:read"] }),
    });
    const deliveryToken = ((await tokRes.json()) as { token: string }).token;
    const deliveryHeaders = { authorization: `Bearer ${deliveryToken}` };

    const del1 = await ctx.app.request("/delivery/search-keys/active", {
      headers: deliveryHeaders,
    });
    expect(del1.status).toBe(200);
    const etag = del1.headers.get("etag")!;
    const delBody = (await del1.json()) as {
      version: string;
      items: Array<{ key_hash: string; project_slug: string }>;
    };
    expect(delBody.items.map((i) => i.key_hash).sort()).toEqual(
      [sha256Hex(merchantBody.key), sha256Hex(mainBody.key)].sort(),
    );

    // ETag 304
    const del304 = await ctx.app.request("/delivery/search-keys/active", {
      headers: { ...deliveryHeaders, "if-none-match": etag },
    });
    expect(del304.status).toBe(304);

    // Filter by project_id
    const delMain = await ctx.app.request("/delivery/search-keys/active?project_id=proj_main", {
      headers: deliveryHeaders,
    });
    const delMainBody = (await delMain.json()) as {
      items: Array<{ key_hash: string; project_slug: string }>;
    };
    expect(delMainBody.items).toHaveLength(1);
    expect(delMainBody.items[0]?.project_slug).toBe("main-search");

    // Revoke key on main-search -> notifies matching online gateway
    const revokeRes = await ctx.app.request(
      `/projects/proj_main/search-keys/${mainBody.item.id}`,
      { method: "DELETE", headers: ctx.ownerHeaders },
    );
    expect(revokeRes.status).toBe(200);
    expect(await revokeRes.json()).toMatchObject({
      id: mainBody.item.id,
      revoked: true,
      invalidated_gateways: 1,
    });
    expect(ctx.fetchCalls.at(-1)?.url).toBe(
      "http://gw-main.internal:8787/internal/cache/invalidate",
    );

    // Revoked key excluded from delivery
    const afterRevoke = await ctx.app.request("/delivery/search-keys/active", {
      headers: deliveryHeaders,
    });
    const afterBody = (await afterRevoke.json()) as { items: Array<{ project_slug: string }> };
    expect(afterBody.items).toHaveLength(1);
    expect(afterBody.items[0]?.project_slug).toBe("merchant-search");

    // List reflects revoked status
    const listAfter = await ctx.app.request("/projects/proj_main/search-keys", {
      headers: ctx.ownerHeaders,
    });
    expect(((await listAfter.json()) as { items: Array<{ status: string }> }).items[0]?.status).toBe(
      "revoked",
    );
  });

  it("proxies test-search with SSRF allowlist protection", async () => {
    // Without any registered gateway or public URL -> 422
    const none = await ctx.app.request("/gateways/test-search", {
      method: "POST",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ project_id: "proj_main", query: "iphone" }),
    });
    expect(none.status).toBe(422);

    // Save gateway_public_url on project
    await ctx.app.request("/projects/proj_main", {
      method: "PATCH",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ gateway_public_url: "https://gw.verqua.internal" }),
    });

    // SSRF target rejected
    const ssrf = await ctx.app.request("/gateways/test-search", {
      method: "POST",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({
        project_id: "proj_main",
        query: "iphone",
        gateway_url: "http://169.254.169.254/latest/meta-data",
      }),
    });
    expect(ssrf.status).toBe(403);
    expect(await ssrf.json()).toMatchObject({ error: "ssrf_target_not_allowed" });

    // Allowed saved gateway_public_url succeeds and extracts summary + trace header
    const ok = await ctx.app.request("/gateways/test-search", {
      method: "POST",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({
        project_id: "proj_main",
        query: "headphones",
        top_k: 5,
        api_key: "vq_live_abc",
      }),
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      status: 200,
      target_url: "https://gw.verqua.internal/v1/projects/main-search/search",
      trace_id: "tr_hdr_1",
      summary: {
        took_ms: 9,
        total: 2,
        items_count: 2,
        ruleset_version: "rp-main-v2",
        experiment_id: "exp_1",
        variant_key: "treatment",
        ai_answer_eligible: true,
        has_ai_answer_ticket: true,
      },
    });
    const lastCall = ctx.fetchCalls.at(-1)!;
    const hdrs = lastCall.init?.headers as Record<string, string>;
    expect(hdrs.authorization).toBe("Bearer vq_live_abc");
    expect(hdrs["x-verqua-api-key"]).toBe("vq_live_abc");
  });
});
