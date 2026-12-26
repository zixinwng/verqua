import { createSearchLabRuntime, sha256Hex, type RuntimeLogger, type SearchAdapter } from "@verqua/runtime";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig, redactConfig, type GatewayConfig } from "../src/config.js";
import { createSearchKeyStore } from "../src/search-keys.js";

function stubAdapter(): SearchAdapter {
  return {
    async search() {
      return {
        took_ms: 3,
        total: 1,
        items: [{ item_id: "sku_1", title: "Demo Headphones", score: 1, rank: 1 }],
      };
    },
    async healthCheck() {
      return { healthy: true };
    },
  };
}

function makeGateway(
  authMode: GatewayConfig["server"]["authMode"],
  overrides: Partial<GatewayConfig> = {},
) {
  const adapterMain = stubAdapter();
  const adapterShop = stubAdapter();
  const runtimeMain = createSearchLabRuntime({ adapter: adapterMain });
  const runtimeShop = createSearchLabRuntime({ adapter: adapterShop });
  const warnings: Array<{ event: string; meta?: Record<string, unknown> }> = [];
  const logger: RuntimeLogger = {
    warn(event, meta) {
      warnings.push({ event, meta });
    },
  };
  const config: GatewayConfig = {
    defaultProject: "main",
    adapter: { type: "demo" },
    server: {
      host: "127.0.0.1",
      port: 0,
      internalToken: "int-secret",
      allowOverrideRulesetVersion: false,
      ...(authMode !== undefined ? { authMode } : {}),
    },
    projects: {
      main: { adapter: { type: "demo" }, apiKeys: ["vq_live_main_key"] },
      shop: { adapter: { type: "demo" }, apiKeys: ["vq_live_shop_key"] },
    },
    ...overrides,
  };
  const app = createApp({
    config,
    runtime: runtimeMain,
    adapter: adapterMain,
    projects: {
      main: { adapter: adapterMain, runtime: runtimeMain },
      shop: { adapter: adapterShop, runtime: runtimeShop },
    },
    defaultProject: "main",
    logger,
  });
  return { app, config, warnings };
}

describe("gateway Search API Key authentication", () => {
  it("loads GATEWAY_AUTH_MODE and projects.<slug>.apiKeys and redacts secrets", () => {
    const loaded = loadConfig({
      yaml: `
server:
  internalToken: int-secret
projects:
  main:
    apiKeys:
      - vq_live_secret_main
    adapter:
      type: demo
`,
      env: { GATEWAY_AUTH_MODE: "required" },
    });
    expect(loaded.config.server.authMode).toBe("required");
    expect(loaded.config.projects?.main?.apiKeys).toEqual(["vq_live_secret_main"]);
    expect(loaded.sources.server).toBe("env");
    const redacted = redactConfig(loaded.config);
    expect(
      ((redacted.projects as Record<string, Record<string, unknown>>).main as Record<string, unknown>)
        .apiKeys,
    ).toBe("[redacted]");
  });

  it("keeps auth disabled by default (backward compatible)", async () => {
    const { app } = makeGateway(undefined);
    const res = await app.request("/v1/projects/main/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "headphones" }),
    });
    expect(res.status).toBe(200);
  });

  it("enforces required auth with 401/403/200 across all protected routes and exempts probes", async () => {
    const { app } = makeGateway("required");

    // Probes remain open
    expect((await app.request("/healthz")).status).toBe(200);
    expect((await app.request("/readyz")).status).toBe(200);

    // Missing key -> 401
    const missing = await app.request("/v1/projects/main/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "headphones" }),
    });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });

    // Invalid key -> 401
    const bad = await app.request("/v1/projects/main/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer vq_live_wrong",
      },
      body: JSON.stringify({ query: "headphones" }),
    });
    expect(bad.status).toBe(401);

    // Cross-project key -> 403 PROJECT_FORBIDDEN
    const cross = await app.request("/v1/projects/shop/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer vq_live_main_key",
      },
      body: JSON.stringify({ query: "headphones" }),
    });
    expect(cross.status).toBe(403);
    expect(await cross.json()).toMatchObject({ error: { code: "PROJECT_FORBIDDEN" } });

    // Valid Bearer key -> 200 on search, suggest, ai-answer, ai-answer/stream, events
    const bearerHeaders = {
      "content-type": "application/json",
      authorization: "Bearer vq_live_main_key",
    };
    expect(
      (
        await app.request("/v1/projects/main/search", {
          method: "POST",
          headers: bearerHeaders,
          body: JSON.stringify({ query: "headphones" }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/v1/projects/main/suggest", {
          method: "POST",
          headers: bearerHeaders,
          body: JSON.stringify({ prefix: "hea" }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/v1/projects/main/ai-answer", {
          method: "POST",
          headers: bearerHeaders,
          body: JSON.stringify({ query: "headphones" }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/v1/projects/main/ai-answer/stream", {
          method: "POST",
          headers: bearerHeaders,
          body: JSON.stringify({ query: "headphones" }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/v1/projects/main/events/click", {
          method: "POST",
          headers: bearerHeaders,
          body: JSON.stringify({ trace_id: "tr_1", item_id: "sku_1", rank: 1 }),
        })
      ).status,
    ).toBe(200);

    // X-Verqua-Api-Key header works too
    expect(
      (
        await app.request("/v1/projects/shop/events/conversion", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-verqua-api-key": "vq_live_shop_key",
          },
          body: JSON.stringify({ trace_id: "tr_1", value: 99 }),
        })
      ).status,
    ).toBe(200);
  });

  it("allows requests in optional mode while warning on invalid keys", async () => {
    const { app, warnings } = makeGateway("optional");
    const noKey = await app.request("/v1/projects/main/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "headphones" }),
    });
    expect(noKey.status).toBe(200);
    expect(warnings).toHaveLength(0);

    const invalidKey = await app.request("/v1/projects/main/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer bad-key",
      },
      body: JSON.stringify({ query: "headphones" }),
    });
    expect(invalidKey.status).toBe(200);
    expect(warnings.some((w) => w.event === "gateway.search_key_invalid")).toBe(true);
  });

  it("polls dynamic keys with ETag, fails open on outage, enforces scopes/expiry, and invalidates immediately", async () => {
    const dynamicKey = "vq_live_dynamic_key";
    let mode: "active" | "down" | "revoked" = "active";
    let currentMs = Date.parse("2026-12-16T12:00:00.000Z");

    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (mode === "down") throw new Error("control plane unreachable");
      const reqHeaders = new Headers(init?.headers);
      if (mode === "active") {
        if (reqHeaders.get("if-none-match") === '"sak-v1"') {
          return new Response(null, { status: 304 });
        }
        return new Response(
          JSON.stringify({
            version: "sak-v1",
            items: [
              {
                key_hash: sha256Hex(dynamicKey),
                project_slug: "main",
                scopes: ["search"],
                expires_at: "2026-12-16T13:00:00.000Z",
              },
            ],
          }),
          {
            status: 200,
            headers: { "content-type": "application/json", etag: '"sak-v1"' },
          },
        );
      }
      return new Response(JSON.stringify({ version: "sak-v2", items: [] }), {
        status: 200,
        headers: { "content-type": "application/json", etag: '"sak-v2"' },
      });
    });

    const config: GatewayConfig = {
      defaultProject: "main",
      adapter: { type: "demo" },
      rulepilot: {
        baseUrl: "https://api.verqua.test",
        apiBasePath: "/v1/rules/delivery",
        deliveryToken: "vqt_del",
        startPolling: false,
      },
      server: {
        host: "127.0.0.1",
        port: 0,
        internalToken: "int-secret",
        allowOverrideRulesetVersion: false,
        authMode: "required",
      },
    };
    const searchKeyStore = createSearchKeyStore({
      config,
      fetch: fetchImpl as unknown as typeof fetch,
      now: () => currentMs,
      startPolling: false,
    });
    const adapter = stubAdapter();
    const runtime = createSearchLabRuntime({ adapter });
    const app = createApp({
      config,
      runtime,
      adapter,
      searchKeyStore,
      now: () => currentMs,
    });

    // Allowed for search scope
    expect(
      (
        await app.request("/v1/projects/main/search", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${dynamicKey}`,
          },
          body: JSON.stringify({ query: "headphones" }),
        })
      ).status,
    ).toBe(200);

    // Denied for suggest scope (key only has ["search"])
    expect(
      (
        await app.request("/v1/projects/main/suggest", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${dynamicKey}`,
          },
          body: JSON.stringify({ prefix: "h" }),
        })
      ).status,
    ).toBe(403);

    // ETag 304 keeps cached key
    expect(await searchKeyStore.refresh(false)).toBe(false);

    // Control plane outage -> fail-open retains cached key
    mode = "down";
    await searchKeyStore.refresh(false);
    expect(
      (
        await app.request("/v1/projects/main/search", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${dynamicKey}`,
          },
          body: JSON.stringify({ query: "headphones" }),
        })
      ).status,
    ).toBe(200);

    // Revoked key immediately rejected after /internal/cache/invalidate
    mode = "revoked";
    const inv = await app.request("/internal/cache/invalidate", {
      method: "POST",
      headers: { authorization: "Bearer int-secret" },
    });
    expect(inv.status).toBe(200);
    expect(await inv.json()).toMatchObject({
      invalidated: true,
      changed: true,
      search_keys_version: "sak-v2",
    });
    expect(
      (
        await app.request("/v1/projects/main/search", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${dynamicKey}`,
          },
          body: JSON.stringify({ query: "headphones" }),
        })
      ).status,
    ).toBe(401);

    searchKeyStore.stop();
  });
});
