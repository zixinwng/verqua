import { beforeEach, describe, expect, it } from "vitest";
import {
  createPlatformRoutes,
  signSessionToken,
  type PlatformDatabase,
} from "../src/index.js";
import {
  createTestDb,
  seedTenant,
  TENANT_ID,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  OWNER_ID,
} from "./helpers.js";

async function setup() {
  const db = await createTestDb();
  await seedTenant(db);
  let current = new Date("2026-12-16T12:00:00.000Z");
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    fetchCalls.push({ url, ...(init ? { init } : {}) });
    return new Response(JSON.stringify({ invalidated: true, changed: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const app = createPlatformRoutes({
    db,
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
    fetchImpl,
    gatewayInternalToken: "gw-secret",
    now: () => current,
  });
  const token = signSessionToken(
    { userId: OWNER_ID, tenantId: TENANT_ID, role: "owner" },
    TEST_SESSION_SECRET,
  );
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  return {
    db,
    app,
    headers,
    fetchCalls,
    advance(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}

describe("platform gateway control plane", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it("upserts heartbeats and lists node status, versions and fail-open rate", async () => {
    const heartbeat = await ctx.app.request("/gateways/heartbeat", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({
        node_id: "node-1",
        host: "gw-1.internal",
        admin_url: "http://gw-1.internal:8787",
        project_slugs: ["main", "staging"],
        active_versions: { ruleset_version: "rp-main-v2", blocklist_version: "gb-v3" },
        blocklist_version: "gb-v3",
        fail_open_count: 2,
        total_requests: 20,
      }),
    });
    expect(heartbeat.status).toBe(200);
    expect(await heartbeat.json()).toMatchObject({
      item: {
        node_id: "node-1",
        status: "online",
        project_slugs: ["main", "staging"],
        active_versions: { ruleset_version: "rp-main-v2", blocklist_version: "gb-v3" },
        fail_open_rate: 0.1,
        fail_open_count: 2,
        total_requests: 20,
      },
    });

    // Second heartbeat updates the same row instead of duplicating.
    const second = await ctx.app.request("/gateways/heartbeat", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({
        node_id: "node-1",
        host: "gw-1.internal",
        project_slugs: ["main"],
        active_versions: { ruleset_version: "rp-main-v3" },
        blocklist_version: "gb-v4",
        fail_open_count: 1,
        total_requests: 10,
      }),
    });
    expect(second.status).toBe(200);

    const list = await ctx.app.request("/gateways", { headers: ctx.headers });
    expect(list.status).toBe(200);
    const body = (await list.json()) as { items: Array<{ id: string; node_id: string; status: string }> };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ node_id: "node-1", status: "online" });

    ctx.advance(120_000);
    const stale = await ctx.app.request("/gateways", { headers: ctx.headers });
    const staleBody = (await stale.json()) as { items: Array<{ status: string }> };
    expect(staleBody.items[0]?.status).toBe("stale");

    const rows = await ctx.db.all<{ total: number }>(
      "SELECT COUNT(*) AS total FROM gateway_nodes WHERE tenant_id = ?",
      [TENANT_ID],
    );
    expect(Number(rows[0]?.total)).toBe(1);
  });

  it("forwards cache invalidation to admin_url, writes audit log, and rejects missing admin_url", async () => {
    await ctx.app.request("/gateways/heartbeat", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({
        node_id: "node-2",
        host: "gw-2.internal",
        admin_url: "http://gw-2.internal:8787/",
      }),
    });
    const list = await ctx.app.request("/gateways", { headers: ctx.headers });
    const node = ((await list.json()) as { items: Array<{ id: string }> }).items[0]!;

    const invalidate = await ctx.app.request(`/gateways/${node.id}/invalidate`, {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({}),
    });
    expect(invalidate.status).toBe(200);
    expect(await invalidate.json()).toMatchObject({ invalidated: true, node_id: "node-2" });
    const call = ctx.fetchCalls.at(-1)!;
    expect(call.url).toBe("http://gw-2.internal:8787/internal/cache/invalidate");
    expect((call.init?.headers as Record<string, string>).authorization).toBe(
      "Bearer gw-secret",
    );

    const audit = await ctx.db.all<{ action: string; resource_id: string }>(
      "SELECT action, resource_id FROM audit_logs WHERE tenant_id = ? AND action = ?",
      [TENANT_ID, "gateway.invalidated"],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.resource_id).toBe(node.id);

    await ctx.app.request("/gateways/heartbeat", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({ node_id: "node-3", host: "gw-3.internal" }),
    });
    const list2 = await ctx.app.request("/gateways", { headers: ctx.headers });
    const noAdmin = ((await list2.json()) as { items: Array<{ id: string; node_id: string }> }).items.find(
      (item) => item.node_id === "node-3",
    )!;
    const missing = await ctx.app.request(`/gateways/${noAdmin.id}/invalidate`, {
      method: "POST",
      headers: ctx.headers,
    });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toEqual({ error: "admin_url_not_configured" });
  });
});
