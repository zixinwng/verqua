import { describe, expect, it } from "vitest";
import { createGateway } from "../src/bootstrap.js";
import type { GatewayConfig } from "../src/config.js";
import type { SearchAdapter } from "@verqua/runtime";

function stubAdapter(): SearchAdapter {
  return {
    name: "stub",
    async search() {
      return {
        items: [{ item_id: "i1", title: "Demo Item", score: 1 }],
        total: 1,
      };
    },
    async healthCheck() {
      return { healthy: true };
    },
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("gateway /v1/suggest & multi-project isolation", () => {
  it("validates payload, returns 404 for unknown project, and returns disabled response without fail_open", async () => {
    const config: GatewayConfig = {
      server: {
        host: "127.0.0.1",
        port: 0,
        internalToken: "int-tok",
        allowOverrideRulesetVersion: false,
      },
      adapter: { type: "demo" },
      defaultProject: "alpha",
      projects: {
        alpha: {
          projectId: "proj_alpha",
          adapter: { type: "demo" },
        },
      },
    };
    const gw = createGateway(config, { adapter: stubAdapter(), startPolling: false });

    const disabledRes = await gw.app.request("/v1/suggest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix: "耳机" }),
    });
    expect(disabledRes.status).toBe(200);
    expect(await disabledRes.json()).toMatchObject({
      items: [],
      meta: { provider_mode: "disabled", fail_open: false },
    });

    const badPrefix = await gw.app.request("/v1/suggest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix: 123 }),
    });
    expect(badPrefix.status).toBe(400);

    const badLimit = await gw.app.request("/v1/suggest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix: "耳机", limit: 99 }),
    });
    expect(badLimit.status).toBe(400);

    const unknownProj = await gw.app.request("/v1/projects/unknown/suggest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix: "耳机" }),
    });
    expect(unknownProj.status).toBe(404);
    gw.runtime.close();
  });

  it("hot-syncs per-project suggest configs, enforces blocklist, and fails open on external timeout", async () => {
    const etags: Record<string, string> = {
      proj_alpha: '"sg-alpha-1"',
      proj_beta: '"sg-beta-1"',
    };
    let alphaCalls = 0;

    const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.includes("/v1/delivery/suggest/active")) {
        const isAlpha = url.includes("proj_alpha");
        const projId = isAlpha ? "proj_alpha" : "proj_beta";
        if (isAlpha) alphaCalls += 1;
        const reqHeaders = new Headers(init?.headers);
        if (reqHeaders.get("if-none-match") === etags[projId]) {
          return new Response(null, { status: 304 });
        }
        if (isAlpha) {
          return jsonResponse(
            {
              config: {
                project_id: "proj_alpha",
                enabled: true,
                mode: "builtin",
                external_endpoint_url: null,
                provider_preset: "verqua_v1",
                auth_header: null,
                transform_config: {},
                timeout_ms: 40,
                failure_policy: "fail_open",
                weights: { pv: 0.55, ctr: 0.25, manual: 0.2 },
                zero_result_guard_threshold: 0.5,
                lookback_days: 30,
                snapshot_version: "sgs-alpha",
                snapshot: [
                  { text: "无线降噪耳机", source: "telemetry", pv: 100, ctr: 0.3, manual_boost: 0 },
                  { text: "违禁耳机", source: "dictionary", pv: 0, ctr: 0, manual_boost: 5 },
                ],
              },
            },
            200,
            { etag: etags.proj_alpha! },
          );
        }
        return jsonResponse(
          {
            config: {
              project_id: "proj_beta",
              enabled: true,
              mode: "external",
              external_endpoint_url: "https://slow-suggest.example.test",
              provider_preset: "verqua_v1",
              auth_header: null,
              transform_config: {},
              timeout_ms: 25,
              failure_policy: "fail_open",
              weights: { pv: 0.55, ctr: 0.25, manual: 0.2 },
              zero_result_guard_threshold: 0.5,
              lookback_days: 30,
              snapshot_version: null,
              snapshot: [],
            },
          },
          200,
          { etag: etags.proj_beta! },
        );
      }

      if (url.includes("/v1/delivery/blocklist/active")) {
        return jsonResponse({
          schema_version: "2.0",
          blocklist_version: "gb-v1",
          compiled_at: "2026-12-25T00:00:00.000Z",
          blocked_queries: [{ entry_id: "bl_1", pattern: "违禁", mode: "contains" }],
          blocked_items: [],
          blocked_categories: [],
          blocked_shops: [],
        });
      }

      if (url.includes("slow-suggest.example.test")) {
        return new Promise<Response>((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("should abort")), 500);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("aborted", "AbortError"));
          });
        });
      }

      return new Response("not found", { status: 404 });
    };

    const config: GatewayConfig = {
      server: {
        host: "127.0.0.1",
        port: 0,
        internalToken: "int-tok",
        allowOverrideRulesetVersion: false,
      },
      adapter: { type: "demo" },
      defaultProject: "alpha",
      projects: {
        alpha: {
          projectId: "proj_alpha",
          adapter: { type: "demo" },
          rulepilot: {
            baseUrl: "https://api.example.test",
            deliveryToken: "deliv-tok",
            projectId: "proj_alpha",
            startPolling: false,
          },
        },
        beta: {
          projectId: "proj_beta",
          adapter: { type: "demo" },
          rulepilot: {
            baseUrl: "https://api.example.test",
            deliveryToken: "deliv-tok",
            projectId: "proj_beta",
            startPolling: false,
          },
        },
      },
    };

    const gw = createGateway(config, {
      adapter: stubAdapter(),
      fetch: fakeFetch,
      startPolling: false,
    });

    // Alpha returns built-in item and strips blocked item
    const alphaRes = await gw.app.request("/v1/projects/alpha/suggest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix: "无线" }),
    });
    expect(alphaRes.status).toBe(200);
    const alphaBody = (await alphaRes.json()) as {
      items: Array<{ text: string }>;
      meta: { provider_mode: string; fail_open: boolean };
    };
    expect(alphaBody.items.map((i) => i.text)).toEqual(["无线降噪耳机"]);
    expect(alphaBody.meta.provider_mode).toBe("builtin");
    expect(alphaBody.meta.fail_open).toBe(false);

    const alphaBlocked = await gw.app.request("/v1/projects/alpha/suggest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix: "违禁" }),
    });
    expect(((await alphaBlocked.json()) as { items: unknown[] }).items).toEqual([]);

    // ETag refresh returns 304 and preserves cached config
    await gw.projects.alpha!.runtime.rulepilot!.getActiveSuggestConfig(true);
    expect(alphaCalls).toBe(2);

    // Beta fails open on slow external provider
    const betaRes = await gw.app.request("/v1/projects/beta/suggest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix: "耳机" }),
    });
    expect(betaRes.status).toBe(200);
    const betaBody = (await betaRes.json()) as {
      items: unknown[];
      meta: { provider_mode: string; fail_open: boolean };
    };
    expect(betaBody.items).toEqual([]);
    expect(betaBody.meta.provider_mode).toBe("external");
    expect(betaBody.meta.fail_open).toBe(true);

    // Main /v1/search remains unaffected
    const searchRes = await gw.app.request("/v1/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "耳机" }),
    });
    expect(searchRes.status).toBe(200);

    gw.projects.alpha!.runtime.close();
    gw.projects.beta!.runtime.close();
  });
});
