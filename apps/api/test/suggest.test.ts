import { describe, expect, it } from "vitest";
import { signSessionToken } from "@verqua/platform";
import { createApi } from "../src/index.js";
import {
  seedTenant,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
} from "./helpers.js";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("search autocomplete control-plane API & delivery", () => {
  async function setup(fetchImpl?: typeof fetch) {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    const seeded = await seedTenant(api.db);
    const headers = {
      authorization: `Bearer ${seeded.token}`,
      "content-type": "application/json",
    };

    const projRes = await api.app.request("/api/platform/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Main Search",
        slug: "main-search",
        is_default: true,
      }),
    });
    expect(projRes.status).toBe(201);
    const project = ((await projRes.json()) as { item: { id: string } }).item;

    // Seed a viewer user inside the same tenant
    await api.db.run(
      "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      ["usr_viewer", "viewer@example.com", "Viewer", "unused", "2026-12-15T00:00:00.000Z"],
    );
    await api.db.run(
      "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      ["mem_viewer", seeded.tenantId, "usr_viewer", "viewer", "2026-12-15T00:00:00.000Z"],
    );
    const viewerToken = signSessionToken(
      { userId: "usr_viewer", tenantId: seeded.tenantId, role: "viewer" },
      TEST_SESSION_SECRET,
    );
    const viewerHeaders = {
      authorization: `Bearer ${viewerToken}`,
      "content-type": "application/json",
    };

    // Seed a delivery:read API token
    const tokRes = await api.app.request("/api/platform/api-tokens", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "gw-delivery", scopes: ["delivery:read"] }),
    });
    expect(tokRes.status).toBe(201);
    const deliveryToken = ((await tokRes.json()) as { token: string }).token;

    return { api, seeded, headers, viewerHeaders, deliveryToken, project };
  }

  it("defaults to disabled, encrypts auth header, guards SSRF URLs, and blocks viewer mutations", async () => {
    const { api, headers, viewerHeaders, project } = await setup();

    // Default config is disabled
    const get0 = await api.app.request(`/api/suggest/projects/${project.id}/config`, {
      headers,
    });
    expect(get0.status).toBe(200);
    const cfg0 = ((await get0.json()) as { item: Record<string, unknown> }).item;
    expect(cfg0.enabled).toBe(false);
    expect(cfg0.mode).toBe("builtin");
    expect(cfg0.has_auth_secret).toBe(false);

    // Unsafe URLs rejected with 422
    for (const badUrl of [
      "file:///etc/passwd",
      "http://169.254.169.254/latest/meta-data",
    ]) {
      const badRes = await api.app.request(`/api/suggest/projects/${project.id}/config`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          enabled: true,
          mode: "external",
          external_endpoint_url: badUrl,
        }),
      });
      expect(badRes.status).toBe(422);
    }

    // Viewer cannot mutate config or dictionary
    const viewerPut = await api.app.request(`/api/suggest/projects/${project.id}/config`, {
      method: "PUT",
      headers: viewerHeaders,
      body: JSON.stringify({ enabled: true }),
    });
    expect(viewerPut.status).toBe(403);

    const viewerDict = await api.app.request(`/api/suggest/projects/${project.id}/dictionary`, {
      method: "POST",
      headers: viewerHeaders,
      body: JSON.stringify({ term: "耳机" }),
    });
    expect(viewerDict.status).toBe(403);

    // Valid external config encrypts secret and never returns plaintext or ciphertext
    const putRes = await api.app.request(`/api/suggest/projects/${project.id}/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        enabled: true,
        mode: "hybrid",
        external_endpoint_url: "https://suggest.example.test",
        provider_preset: "verqua_v1",
        auth_header: "Bearer super-secret-suggest",
        timeout_ms: 45,
      }),
    });
    expect(putRes.status).toBe(200);
    const saved = ((await putRes.json()) as { item: Record<string, unknown> }).item;
    expect(saved.enabled).toBe(true);
    expect(saved.mode).toBe("hybrid");
    expect(saved.has_auth_secret).toBe(true);
    expect(saved.auth_header).toBeUndefined();
    expect(saved.encrypted_auth_header).toBeUndefined();

    // Viewer can still read config
    const viewerGet = await api.app.request(`/api/suggest/projects/${project.id}/config`, {
      headers: viewerHeaders,
    });
    expect(viewerGet.status).toBe(200);
    const viewerCfg = ((await viewerGet.json()) as { item: Record<string, unknown> }).item;
    expect(viewerCfg.has_auth_secret).toBe(true);
    expect(viewerCfg.auth_header).toBeUndefined();
  });

  it("rebuilds snapshot from telemetry suppressing high zero-result queries, manages dictionary CRUD, and filters blocklist in preview", async () => {
    const { api, seeded, headers, project } = await setup();

    // Enable builtin mode with zero_result_guard_threshold 0.5
    await api.app.request(`/api/suggest/projects/${project.id}/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        enabled: true,
        mode: "builtin",
        zero_result_guard_threshold: 0.5,
        lookback_days: 30,
      }),
    });

    // Insert daily telemetry metrics (bucket within last 30 days)
    const bucket = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + "T00:00:00.000Z";
    const nowIso = new Date().toISOString();
    await api.db.run(
      `INSERT INTO tel_query_metrics_daily
        (id, tenant_id, project_id, env, query_hash, query, bucket_start, source, pv, zero_result_count, clicks, conversions, rewrite_count, updated_at)
       VALUES (?, ?, ?, 'production', ?, ?, ?, 'sdk', ?, ?, ?, 0, 0, ?)`,
      ["m1", seeded.tenantId, project.id, "h1", "无线降噪耳机", bucket, 120, 2, 35, nowIso],
    );
    await api.db.run(
      `INSERT INTO tel_query_metrics_daily
        (id, tenant_id, project_id, env, query_hash, query, bucket_start, source, pv, zero_result_count, clicks, conversions, rewrite_count, updated_at)
       VALUES (?, ?, ?, 'production', ?, ?, ?, 'sdk', ?, ?, ?, 0, 0, ?)`,
      ["m2", seeded.tenantId, project.id, "h2", "无货零结果词", bucket, 20, 16, 0, nowIso],
    );

    // Dictionary CRUD
    const createRes = await api.app.request(`/api/suggest/projects/${project.id}/dictionary`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        term: "降噪豆定制款",
        pinyin_override: "jzddzk",
        manual_boost: 3,
        category: "headphones",
      }),
    });
    expect(createRes.status).toBe(201);
    const createdEntry = ((await createRes.json()) as { item: { id: string } }).item;

    const patchRes = await api.app.request(
      `/api/suggest/projects/${project.id}/dictionary/${createdEntry.id}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ manual_boost: 5 }),
      },
    );
    expect(patchRes.status).toBe(200);

    const listRes = await api.app.request(`/api/suggest/projects/${project.id}/dictionary`, {
      headers,
    });
    expect(listRes.status).toBe(200);
    expect(((await listRes.json()) as { total: number }).total).toBe(1);

    // Rebuild snapshot
    const rebuildRes = await api.app.request(
      `/api/suggest/projects/${project.id}/snapshot/rebuild`,
      { method: "POST", headers },
    );
    expect(rebuildRes.status).toBe(200);
    const rebuilt = (await rebuildRes.json()) as {
      snapshot_count: number;
      suppressed_count: number;
      snapshot_version: string;
    };
    expect(rebuilt.snapshot_count).toBe(2);
    expect(rebuilt.suppressed_count).toBe(1);
    expect(rebuilt.snapshot_version).toBeTruthy();

    // Preview returns valid telemetry term + dictionary term, excludes suppressed zero-result term
    const prev1 = await api.app.request(`/api/suggest/projects/${project.id}/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({ prefix: "无线降" }),
    });
    expect(prev1.status).toBe(200);
    const prev1Body = (await prev1.json()) as { items: Array<{ text: string }> };
    expect(prev1Body.items.map((i) => i.text)).toEqual(["无线降噪耳机"]);

    const prevZero = await api.app.request(`/api/suggest/projects/${project.id}/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({ prefix: "无货" }),
    });
    expect(((await prevZero.json()) as { items: unknown[] }).items).toEqual([]);

    // Pinyin override matches dictionary entry
    const prevPinyin = await api.app.request(`/api/suggest/projects/${project.id}/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({ prefix: "jzd" }),
    });
    expect(((await prevPinyin.json()) as { items: Array<{ text: string }> }).items.map((i) => i.text)).toEqual([
      "降噪豆定制款",
    ]);

    // Delete dictionary entry
    const delRes = await api.app.request(
      `/api/suggest/projects/${project.id}/dictionary/${createdEntry.id}`,
      { method: "DELETE", headers },
    );
    expect(delRes.status).toBe(200);
  });

  it("tests external endpoint connectivity and delivers config via ETag/304 on /v1/rules/delivery/suggest/active", async () => {
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/healthz")) {
        return jsonResp({ ok: true });
      }
      return jsonResp({ items: [{ text: "耳机推荐", score: 0.9 }] });
    }) as typeof fetch;

    const { api, headers, deliveryToken, project } = await setup(mockFetch);

    await api.app.request(`/api/suggest/projects/${project.id}/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        enabled: true,
        mode: "external",
        external_endpoint_url: "https://suggest.example.test",
        auth_header: "Bearer gw-secret-123",
      }),
    });

    const testRes = await api.app.request(
      `/api/suggest/projects/${project.id}/test-connection`,
      { method: "POST", headers, body: JSON.stringify({}) },
    );
    expect(testRes.status).toBe(200);
    const testBody = (await testRes.json()) as { ok: boolean; latency_ms: number };
    expect(testBody.ok).toBe(true);
    expect(testBody.latency_ms).toBeGreaterThanOrEqual(0);

    // Delivery endpoint returns decrypted auth_header + ETag
    const deliv1 = await api.app.request(
      `/v1/rules/delivery/suggest/active?project_id=${project.id}`,
      { headers: { authorization: `Bearer ${deliveryToken}` } },
    );
    expect(deliv1.status).toBe(200);
    const etag = deliv1.headers.get("etag");
    expect(etag).toBeTruthy();
    const body1 = (await deliv1.json()) as {
      config: { enabled: boolean; mode: string; auth_header: string | null };
    };
    expect(body1.config.enabled).toBe(true);
    expect(body1.config.mode).toBe("external");
    expect(body1.config.auth_header).toBe("Bearer gw-secret-123");

    // Matching If-None-Match returns 304
    const deliv2 = await api.app.request(
      `/v1/rules/delivery/suggest/active?project_id=${project.id}`,
      {
        headers: {
          authorization: `Bearer ${deliveryToken}`,
          "if-none-match": etag!,
        },
      },
    );
    expect(deliv2.status).toBe(304);
  });
});
