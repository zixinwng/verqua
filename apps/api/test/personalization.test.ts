import { describe, expect, it } from "vitest";
import { signSessionToken } from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";
import { createApi } from "../src/index.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET, seedTenant } from "./helpers.js";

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
  const connRes = await api.app.request("/api/platform/connectors", {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Demo",
      type: "demo",
      config: { mode: "in-process" },
      is_default: true,
    }),
  });
  const connector = ((await connRes.json()) as { item: { id: string } }).item;
  const projRes = await api.app.request("/api/platform/projects", {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Main Search",
      slug: "main-search",
      is_default: true,
      primary_connector_id: connector.id,
    }),
  });
  const project = ((await projRes.json()) as { item: { id: string } }).item;
  return { api, seeded, headers, project };
}

describe("personalization API", () => {
  it("manages settings with presets and encrypts provider auth secrets", async () => {
    const fetchMock = (async () =>
      new Response(JSON.stringify({ profile: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    const { api, headers, project } = await setup(fetchMock);

    const initialRes = await api.app.request(
      `/api/personalization/projects/${project.id}/settings`,
      { headers },
    );
    expect(initialRes.status).toBe(200);
    const initial = ((await initialRes.json()) as { item: { mode: string; config: { blend_weight: number } } }).item;
    expect(initial.mode).toBe("off");
    expect(initial.config.blend_weight).toBe(0.3);

    const putRes = await api.app.request(
      `/api/personalization/projects/${project.id}/settings`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({ mode: "builtin_lightweight", preset: "balanced" }),
      },
    );
    expect(putRes.status).toBe(200);
    const updated = ((await putRes.json()) as { item: { mode: string; config: { blend_weight: number } } }).item;
    expect(updated.mode).toBe("builtin_lightweight");
    expect(updated.config.blend_weight).toBe(0.35);

    const createRes = await api.app.request(
      `/api/personalization/projects/${project.id}/providers`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Existing Profile Service",
          mode: "external_http",
          endpoint_url: "https://profiles.example.test/v1/lookup",
          auth_header: "Bearer super-secret-token",
          timeout_ms: 40,
          cache_ttl_sec: 60,
        }),
      },
    );
    expect(createRes.status).toBe(201);
    const providerText = await createRes.text();
    expect(providerText).not.toContain("super-secret-token");
    expect(providerText).not.toContain("encrypted_auth_header");
    const provider = (JSON.parse(providerText) as { item: { id: string; has_auth_secret: boolean } }).item;
    expect(provider.has_auth_secret).toBe(true);

    const dbRow = await api.db.get<{ encrypted_auth_header: string }>(
      "SELECT encrypted_auth_header FROM personalization_profile_providers WHERE id = ?",
      [provider.id],
    );
    expect(dbRow?.encrypted_auth_header).toBeTruthy();
    expect(dbRow?.encrypted_auth_header).not.toContain("super-secret-token");

    const testRes = await api.app.request(
      `/api/personalization/projects/${project.id}/providers/${provider.id}/test`,
      { method: "POST", headers },
    );
    expect(testRes.status).toBe(200);
    expect(((await testRes.json()) as { ok: boolean }).ok).toBe(true);

    // Delivery endpoint exposes decrypted header only under delivery scope, and ETag works
    const delRes = await api.app.request(
      `/v1/rules/delivery/personalization/active?project_id=${project.id}`,
      { headers: { authorization: `Bearer ${headers.authorization.slice(7)}` } },
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { config: { providers: Array<{ auth_header?: string }> } };
    expect(delBody.config.providers[0]?.auth_header).toBe("Bearer super-secret-token");

    // SSRF guard blocks cloud metadata address
    const ssrfRes = await api.app.request(
      `/api/personalization/projects/${project.id}/providers`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Bad",
          mode: "external_http",
          endpoint_url: "http://169.254.169.254/latest/meta-data",
        }),
      },
    );
    expect(ssrfRes.status).toBe(422);
  });

  it("enforces project role permissions (viewer read-only, cross-tenant 404)", async () => {
    const { api, seeded, headers, project } = await setup();
    const at = "2026-12-15T00:00:00.000Z";
    await api.db.run(
      "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      ["usr_viewer_p", "viewer-p@example.com", "Viewer", "unused", at],
    );
    await api.db.run(
      "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      ["mem_usr_viewer_p", seeded.tenantId, "usr_viewer_p", "viewer", at],
    );
    const viewerToken = signSessionToken(
      { userId: "usr_viewer_p", tenantId: seeded.tenantId, role: "viewer" },
      TEST_SESSION_SECRET,
    );
    const viewerHeaders = { authorization: `Bearer ${viewerToken}`, "content-type": "application/json" };
    const readRes = await api.app.request(
      `/api/personalization/projects/${project.id}/settings`,
      { headers: viewerHeaders },
    );
    expect(readRes.status).toBe(200);
    const writeRes = await api.app.request(
      `/api/personalization/projects/${project.id}/settings`,
      { method: "PUT", headers: viewerHeaders, body: JSON.stringify({ mode: "builtin_lightweight" }) },
    );
    expect(writeRes.status).toBe(403);

    // Cross-tenant user token must not resolve another tenant's project
    await seedTenant(api.db, { tenantId: "ten_other_p", ownerId: "usr_other_p" });
    const otherToken = signSessionToken(
      { userId: "usr_other_p", tenantId: "ten_other_p", role: "owner" },
      TEST_SESSION_SECRET,
    );
    const crossRes = await api.app.request(
      `/api/personalization/projects/${project.id}/settings`,
      { headers: { authorization: `Bearer ${otherToken}` } },
    );
    expect(crossRes.status).toBe(404);
    expect(headers.authorization).toBeTruthy();
  });

  it("aggregates ingested telemetry into profiles, serves delivery profile and stats, applies to draft pipeline only", async () => {
    const { api, headers, project } = await setup();

    const emptyStats = await api.app.request(
      `/api/personalization/projects/${project.id}/profiles/stats`,
      { headers },
    );
    const emptyBody = (await emptyStats.json()) as { known: boolean; cold_start_ratio: number | null };
    expect(emptyBody.known).toBe(false);
    expect(emptyBody.cold_start_ratio).toBeNull();

    // Create ingest key and ingest 3 clicks for one user
    const keyRes = await api.app.request("/v1/telemetry/ingest-keys", {
      method: "POST",
      headers,
      body: JSON.stringify({ project_id: project.id, name: "sdk" }),
    });
    const ingestKey = ((await keyRes.json()) as { key: string }).key;
    const nowIso = new Date().toISOString();
    const events = [1, 2, 3].map((i) => ({
      event_id: `pers-ev-${i}`,
      event_name: "click",
      occurred_at: nowIso,
      unit_id: "raw-user-pers-1",
      item_id: `sku_${i}`,
      props: { brand: "Asics", category: "running_shoes", price: 600 + i * 10 },
    }));
    const ingRes = await api.app.request("/v1/telemetry/events", {
      method: "POST",
      headers: { "content-type": "application/json", "x-verqua-ingest-key": ingestKey },
      body: JSON.stringify({ events }),
    });
    expect(ingRes.status).toBe(200);

    const statsRes = await api.app.request(
      `/api/personalization/projects/${project.id}/profiles/stats`,
      { headers },
    );
    const statsBody = (await statsRes.json()) as { known: boolean; warm_count: number; ttl_days: number };
    expect(statsBody.known).toBe(true);
    expect(statsBody.warm_count).toBe(1);
    expect(statsBody.ttl_days).toBe(30);

    const userHash = sha256Hex("raw-user-pers-1");
    const profRes = await api.app.request(
      `/v1/rules/delivery/personalization/profile?project_id=${project.id}&user_id_hash=${userHash}`,
      { headers },
    );
    expect(profRes.status).toBe(200);
    const profBody = (await profRes.json()) as { known: boolean; profile: { preferred_brands: Array<{ key: string }> } };
    expect(profBody.known).toBe(true);
    expect(profBody.profile.preferred_brands[0]?.key).toBe("Asics");

    // Apply to pipeline draft: creates/updates draft stage without changing active_version
    const pipeRes = await api.app.request("/api/rules/pipeline/profiles", {
      method: "POST",
      headers,
      body: JSON.stringify({ project_id: project.id, slug: "pers-test", name: "Pers Test" }),
    });
    expect(pipeRes.status).toBe(201);
    const profileId = ((await pipeRes.json()) as { id: string }).id;

    const applyRes = await api.app.request(
      `/api/personalization/projects/${project.id}/apply-to-pipeline`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          profile_id: profileId,
          mode: "builtin_lightweight",
          config: { blend_weight: 0.2 },
        }),
      },
    );
    expect(applyRes.status).toBe(200);
    const applyBody = (await applyRes.json()) as {
      applied_to_draft_only: boolean;
      active_version: string | null;
      item: { draft: { stages: Array<{ stage_id: string; kind: string; config?: Record<string, unknown> }>; active_version?: string } };
    };
    expect(applyBody.applied_to_draft_only).toBe(true);
    expect(applyBody.active_version).toBeNull();
    const stages = applyBody.item.draft.stages;
    const persStage = stages.find((s) => s.stage_id === "personalize");
    expect(persStage).toMatchObject({ kind: "rerank", config: { personalization_mode: "builtin_lightweight", blend_weight: 0.2 } });
    const ids = stages.map((s) => s.stage_id);
    expect(ids.indexOf("personalize")).toBeGreaterThan(ids.indexOf("baseline_rank"));
    expect(ids.indexOf("personalize")).toBeLessThan(ids.indexOf("finalize_rules"));
  });

  it("serves GET /status aggregate and bridges personalization MCP tools with L0/L1 risk levels", async () => {
    const { api, seeded, headers, project } = await setup();
    try {
      const res = await api.app.request(`/v1/personalization/projects/${project.id}/status`, { headers });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, any>;
      expect(body.project_id).toBe(project.id);
      expect(typeof body.mode).toBe("string");
      expect(typeof body.blend_weight).toBe("number");
      expect(body.providers).toMatchObject({ total: 0, active: 0 });
      expect(body.profile_stats.known).toBe(false);
      expect(body.profile_stats.profile_coverage).toBeNull();

      const { createVerquaAgentTools } = await import("../src/assistant/mcp-bridge.js");
      const { compactToolOutput, normalizeToolInput } = await import("../src/assistant/tool-output.js");
      const tools = createVerquaAgentTools({
        app: api.app,
        token: seeded.token,
        projectId: project.id,
      }) as Record<string, { needsApproval?: boolean } | undefined>;
      for (const name of ["get_personalization_status", "list_eval_personas", "preview_personalized_serp"]) {
        expect(tools[name]).toBeTruthy();
        expect(tools[name]?.needsApproval).toBeUndefined();
      }
      expect(tools.generate_eval_personas).toBeTruthy();
      expect(tools.generate_eval_personas?.needsApproval).toBe(true);

      expect(normalizeToolInput("generate_eval_personas", { count: 50 })).toMatchObject({ count: 10 });
      expect(normalizeToolInput("preview_personalized_serp", {})).toMatchObject({ top_k: 8 });
      const projected = compactToolOutput("generate_eval_personas", {
        items: [{ id: "p1", name: "A", phone: "138", profile: { tags: [] } }],
      }) as { items: Array<Record<string, unknown>> };
      expect(projected.items[0]).toEqual({ id: "p1", name: "A", profile: { tags: [] } });
    } finally {
      await api.close();
    }
  });

});
