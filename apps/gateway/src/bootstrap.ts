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
import type {
  GatewayAdapterConfig,
  GatewayConfig,
  GatewayProjectConfig,
} from "./config.js";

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

export interface GatewayProjectRuntime {
  slug: string;
  projectId?: string;
  adapter: SearchAdapter;
  runtime: SearchLabRuntime;
}

export interface Gateway {
  config: GatewayConfig;
  adapter: SearchAdapter;
  runtime: SearchLabRuntime;
  projects: Record<string, GatewayProjectRuntime>;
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

function buildRuntimeForProject(
  proj: GatewayProjectConfig,
  server: GatewayConfig["server"],
  options: GatewayBootstrapOptions,
  overrideAdapter?: SearchAdapter,
): { adapter: SearchAdapter; runtime: SearchLabRuntime } {
  const adapter = overrideAdapter ?? createAdapterFromConfig(proj.adapter, options);
  const startPolling = options.startPolling ?? true;
  const runtime = createSearchLabRuntime({
    adapter,
    ...(proj.trafficlab
      ? {
          trafficlab: {
            ...proj.trafficlab,
            startPolling: proj.trafficlab.startPolling ?? startPolling,
            ...(options.fetch ? { fetch: options.fetch } : {}),
            ...(options.logger ? { logger: options.logger } : {}),
            ...(options.now ? { now: options.now } : {}),
          },
        }
      : {}),
    ...(proj.rulepilot
      ? {
          rulepilot: {
            ...proj.rulepilot,
            startPolling: proj.rulepilot.startPolling ?? startPolling,
            ...(options.fetch ? { fetch: options.fetch } : {}),
            ...(options.logger ? { logger: options.logger } : {}),
            ...(options.now ? { now: options.now } : {}),
          },
        }
      : {}),
    ...(proj.caseloop
      ? {
          caseloop: {
            ...proj.caseloop,
            startFlushTimer: startPolling,
            ...(options.fetch ? { fetch: options.fetch } : {}),
            ...(options.logger ? { logger: options.logger } : {}),
            ...(options.now ? { now: options.now } : {}),
          },
        }
      : {}),
    ...(server.upstreamTimeoutMs !== undefined
      ? { upstreamTimeoutMs: server.upstreamTimeoutMs }
      : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  return { adapter, runtime };
}

export function createGateway(
  config: GatewayConfig,
  options: GatewayBootstrapOptions = {},
): Gateway {
  const projects: Record<string, GatewayProjectRuntime> = {};
  const defaultSlug = config.defaultProject ?? (config.projects ? Object.keys(config.projects)[0] ?? "default" : "default");

  if (config.projects && Object.keys(config.projects).length > 0) {
    for (const [slug, projConfig] of Object.entries(config.projects)) {
      const built = buildRuntimeForProject(
        projConfig,
        config.server,
        options,
        slug === defaultSlug ? options.adapter : undefined,
      );
      projects[slug] = {
        slug,
        ...(projConfig.projectId ? { projectId: projConfig.projectId } : {}),
        adapter: built.adapter,
        runtime: built.runtime,
      };
    }
  } else {
    const built = buildRuntimeForProject(
      {
        adapter: config.adapter,
        ...(config.trafficlab ? { trafficlab: config.trafficlab } : {}),
        ...(config.rulepilot ? { rulepilot: config.rulepilot } : {}),
        ...(config.caseloop ? { caseloop: config.caseloop } : {}),
      },
      config.server,
      options,
      options.adapter,
    );
    projects[defaultSlug] = {
      slug: defaultSlug,
      adapter: built.adapter,
      runtime: built.runtime,
    };
  }

  const primary = projects[defaultSlug]!;
  const appDependencies: GatewayAppDependencies = {
    config,
    runtime: primary.runtime,
    adapter: primary.adapter,
    projects,
    defaultProject: defaultSlug,
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.waitUntil ? { waitUntil: options.waitUntil } : {}),
  };
  const app = createApp(appDependencies);

  return { config, adapter: primary.adapter, runtime: primary.runtime, projects, app };
}
