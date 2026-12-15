import {
  createDemoAdapter,
  createElasticsearchAdapter,
  createOpenSearchAdapter,
  createRestJsonAdapter,
} from "@verqua/adapters";
import {
  createSearchLabRuntime,
  type FetchLike,
  type RuntimeLogger,
  type SearchAdapter,
  type SearchLabRuntime,
} from "@verqua/runtime";
import { createApp, type GatewayAppDependencies } from "./app.js";
import type { GatewayAdapterConfig, GatewayConfig } from "./config.js";

export interface GatewayBootstrapOptions {
  fetch?: FetchLike;
  logger?: RuntimeLogger;
  now?: () => number;
  /** Disable background polling (used by the Workers runtime and tests). */
  startPolling?: boolean;
  /** Inject an adapter instead of building it from config. */
  adapter?: SearchAdapter;
  waitUntil?: (task: Promise<unknown>) => void;
}

export interface Gateway {
  config: GatewayConfig;
  adapter: SearchAdapter;
  runtime: SearchLabRuntime;
  app: ReturnType<typeof createApp>;
}

export function createAdapterFromConfig(
  config: GatewayAdapterConfig,
  options: { fetch?: FetchLike } = {},
): SearchAdapter {
  switch (config.type) {
    case "demo": {
      const { type: _type, ...rest } = config;
      return createDemoAdapter({ ...rest, ...(options.fetch ? { fetch: options.fetch } : {}) });
    }
    case "rest_json": {
      const { type: _type, ...rest } = config;
      return createRestJsonAdapter({ ...rest, ...(options.fetch ? { fetch: options.fetch } : {}) });
    }
    case "elasticsearch": {
      const { type: _type, ...rest } = config;
      return createElasticsearchAdapter({ ...rest, ...(options.fetch ? { fetch: options.fetch } : {}) });
    }
    case "opensearch": {
      const { type: _type, ...rest } = config;
      return createOpenSearchAdapter({ ...rest, ...(options.fetch ? { fetch: options.fetch } : {}) });
    }
  }
}

export function createGateway(
  config: GatewayConfig,
  options: GatewayBootstrapOptions = {},
): Gateway {
  const adapter = options.adapter ?? createAdapterFromConfig(config.adapter, options);
  const startPolling = options.startPolling ?? true;
  const runtime = createSearchLabRuntime({
    adapter,
    ...(config.trafficlab
      ? {
          trafficlab: {
            ...config.trafficlab,
            startPolling: config.trafficlab.startPolling ?? startPolling,
            ...(options.fetch ? { fetch: options.fetch } : {}),
            ...(options.logger ? { logger: options.logger } : {}),
            ...(options.now ? { now: options.now } : {}),
          },
        }
      : {}),
    ...(config.rulepilot
      ? {
          rulepilot: {
            ...config.rulepilot,
            startPolling: config.rulepilot.startPolling ?? startPolling,
            ...(options.fetch ? { fetch: options.fetch } : {}),
            ...(options.logger ? { logger: options.logger } : {}),
            ...(options.now ? { now: options.now } : {}),
          },
        }
      : {}),
    ...(config.caseloop
      ? {
          caseloop: {
            ...config.caseloop,
            startFlushTimer: startPolling,
            ...(options.fetch ? { fetch: options.fetch } : {}),
            ...(options.logger ? { logger: options.logger } : {}),
            ...(options.now ? { now: options.now } : {}),
          },
        }
      : {}),
    ...(config.server.upstreamTimeoutMs !== undefined
      ? { upstreamTimeoutMs: config.server.upstreamTimeoutMs }
      : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.now ? { now: options.now } : {}),
  });

  const appDependencies: GatewayAppDependencies = {
    config,
    runtime,
    adapter,
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.waitUntil ? { waitUntil: options.waitUntil } : {}),
  };
  const app = createApp(appDependencies);

  return { config, adapter, runtime, app };
}
