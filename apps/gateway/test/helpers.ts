import {
  createSearchLabRuntime,
  type CompiledBlocklist,
  type CompiledRuleset,
  type RuntimeLogger,
  type SearchAdapter,
  type SearchAdapterResponse,
  type SearchRequest,
  type TrafficLabClientOptions,
  type RulePilotClientOptions,
} from "@verqua/runtime";
import { createApp } from "../src/app.js";
import type { GatewayConfig } from "../src/config.js";

export interface GatewayTestConfig extends GatewayConfig {
  adapter: { type: "demo"; mode?: "in-process" | "http"; baseUrl?: string };
}

export function baseConfig(overrides: Partial<GatewayConfig> = {}): GatewayTestConfig {
  return {
    adapter: { type: "demo", mode: "in-process" },
    server: {
      port: 0,
      host: "127.0.0.1",
      internalToken: "test-internal-token",
      allowOverrideRulesetVersion: false,
    },
    ...overrides,
  } as GatewayTestConfig;
}

export function jsonResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

export interface DeliveryFixture {
  ruleset?: CompiledRuleset;
  blocklist?: CompiledBlocklist;
  calls?: string[];
}

export function deliveryFetch(fixture: DeliveryFixture): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fixture.calls?.push(url);
    if (url.includes("/v1/delivery/blocklist/active")) {
      return jsonResponse(fixture.blocklist ?? blocklistOf());
    }
    if (url.includes("/v1/delivery/pipelines/active")) {
      return jsonResponse({ profiles: [] });
    }
    if (url.includes("/v1/delivery/rulesets/active")) {
      return jsonResponse({
        ruleset_id: "rs_main",
        ruleset_version: fixture.ruleset?.ruleset_version ?? "rp-main-v1",
      });
    }
    if (url.includes("/v1/delivery/rulesets/")) {
      return jsonResponse(fixture.ruleset ?? rulesetOf([]));
    }
    return jsonResponse({ error: "not_found" }, { status: 404 });
  }) as typeof fetch;
}

export interface TrafficFixture {
  calls: Array<{ url: string; init?: RequestInit }>;
  events: Array<Record<string, unknown>>;
}

export function trafficlabFetch(fixture: TrafficFixture): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fixture.calls.push({ url, init });
    if (url.includes("/v1/assignment/config")) {
      return jsonResponse({ config_version: 1, experiments: [] }, { headers: { etag: '"cfg-1"' } });
    }
    if (url.includes("/v1/assignment/resolve")) {
      return jsonResponse({ variant_key: "control" });
    }
    if (url.includes("/v1/events")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { events?: Array<Record<string, unknown>> };
      fixture.events.push(...(body.events ?? []));
      return jsonResponse({ accepted: true });
    }
    return jsonResponse({ error: "not_found" }, { status: 404 });
  }) as typeof fetch;
}

export function rulesetOf(rules: CompiledRuleset["rules"], version = "rp-main-v1"): CompiledRuleset {
  return {
    schema_version: "2.0",
    ruleset_id: "rs_main",
    ruleset_slug: "main",
    ruleset_version: version,
    status: "active",
    compiled_at: "2026-12-13T06:00:00Z",
    rules,
  };
}

export function blocklistOf(partial: Partial<CompiledBlocklist> = {}): CompiledBlocklist {
  return {
    schema_version: "2.0",
    blocklist_version: "gb-v1",
    compiled_at: "2026-12-13T06:00:00Z",
    blocked_queries: [],
    blocked_items: [],
    blocked_categories: [],
    blocked_shops: [],
    ...partial,
  };
}

export function rule(
  partial: Partial<CompiledRuleset["rules"][number]> & {
    rule_id: string;
    type: CompiledRuleset["rules"][number]["type"];
  },
): CompiledRuleset["rules"][number] {
  return {
    match: { mode: "any" },
    priority: 100,
    starts_at: null,
    expires_at: null,
    payload: {},
    ...partial,
  } as CompiledRuleset["rules"][number];
}

export function stubAdapter(overrides: Partial<SearchAdapter> = {}, payload?: SearchAdapterResponse): SearchAdapter & {
  calls: SearchRequest[];
} {
  const calls: SearchRequest[] = [];
  return {
    calls,
    async search(request: SearchRequest) {
      calls.push(request);
      return (
        payload ?? {
          total: 1,
          took_ms: 3,
          items: [
            {
              item_id: "sku_1",
              title: "Apple iPhone 16 Pro",
              score: 10,
              category: "手机",
              brand: "Apple",
            },
          ],
        }
      );
    },
    async healthCheck() {
      return { healthy: true, details: { adapter: "stub" } };
    },
    ...overrides,
  };
}

export interface TestAppOptions {
  adapter?: SearchAdapter;
  config?: GatewayConfig;
  delivery?: DeliveryFixture;
  traffic?: TrafficFixture;
  waitUntil?: (task: Promise<unknown>) => void;
  logger?: RuntimeLogger;
  now?: () => number;
  startPolling?: boolean;
}

export function createTestApp(options: TestAppOptions = {}) {
  const adapter = options.adapter ?? stubAdapter();
  const config = options.config ?? baseConfig();
  const rulepilot: RulePilotClientOptions | undefined = options.delivery
    ? {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "rp-delivery-token",
        startPolling: false,
        fetch: deliveryFetch(options.delivery),
      }
    : undefined;
  const trafficlab: TrafficLabClientOptions | undefined = options.traffic
    ? {
        baseUrl: "https://trafficlab.test",
        token: "tl-server-token",
        flushIntervalMs: 0,
        startPolling: false,
        fetch: trafficlabFetch(options.traffic),
      }
    : undefined;
  const now = options.now ?? (() => 1_700_000_000_000);
  const runtime = createSearchLabRuntime({
    adapter,
    ...(rulepilot ? { rulepilot } : {}),
    ...(trafficlab ? { trafficlab } : {}),
    now,
    ...(options.logger ? { logger: options.logger } : {}),
  });
  const app = createApp({
    config,
    runtime,
    adapter,
    now,
    ...(options.waitUntil ? { waitUntil: options.waitUntil } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  });
  return { app, runtime, adapter, config };
}
