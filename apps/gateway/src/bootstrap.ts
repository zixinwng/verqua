import {
  createDemoAdapter,
  createElasticsearchAdapter,
  createHttpAdMixProvider,
  createHttpRankProvider,
  createHttpRerankProvider,
  createOpenSearchAdapter,
  createRestJsonAdapter,
} from "@verqua/adapters";
import {
  BASELINE_RANK_PROVIDER,
  createAdapterRecallProvider,
  createRulePilotClient,
  createSearchLabRuntime,
  createUserProfileResolver,
  type DeliveredRankingEndpoint,
  type FetchLike,
  type ProviderRegistry,
  type RuntimeLogger,
  type RuntimePipelineConfig,
  type SearchAdapter,
  type SearchLabRuntime,
} from "@verqua/runtime";
import { createApp, type GatewayAppDependencies, type GatewayMetricsSnapshot } from "./app.js";
import type {
  GatewayAdapterConfig,
  GatewayConfig,
  GatewayHeartbeatConfig,
  GatewayPipelineConfig,
  GatewayProjectConfig,
} from "./config.js";
import { createSearchKeyStore, type SearchKeyStore } from "./search-keys.js";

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
  metrics: GatewayMetricsSnapshot;
  searchKeyStore: SearchKeyStore;
  reportHeartbeat(): Promise<boolean>;
  stopHeartbeat(): void;
  stopSearchKeys(): void;
}

export interface GatewayHeartbeatReportInput {
  heartbeat?: GatewayHeartbeatConfig;
  config?: GatewayConfig;
  node_id?: string;
  host?: string;
  admin_url?: string | null;
  project_slugs?: string[];
  active_versions?: Record<string, unknown>;
  blocklist_version?: string | null;
  fail_open_count?: number;
  total_requests?: number;
  fetch?: FetchLike;
  now?: () => number;
}

/**
 * Posts one heartbeat payload to the configured platform control plane.
 * Returns `true` when the endpoint answered 2xx, `false` otherwise.
 */
export async function reportGatewayHeartbeat(
  input: GatewayHeartbeatReportInput,
): Promise<boolean> {
  const heartbeat = input.heartbeat ?? input.config?.heartbeat;
  if (!heartbeat) return false;
  const fetchImpl = input.fetch ?? fetch;
  const nodeId =
    input.node_id ??
    heartbeat.nodeId ??
    `${input.config?.server.host ?? "gateway"}:${input.config?.server.port ?? 0}`;
  const host = input.host ?? input.config?.server.host ?? "127.0.0.1";
  const adminUrl =
    input.admin_url !== undefined
      ? input.admin_url
      : heartbeat.adminUrl ??
        `http://${host}:${input.config?.server.port ?? 8787}`;
  const payload = {
    node_id: nodeId,
    host,
    admin_url: adminUrl,
    project_slugs: input.project_slugs ?? [],
    active_versions: input.active_versions ?? {},
    blocklist_version: input.blocklist_version ?? null,
    fail_open_count: input.fail_open_count ?? 0,
    total_requests: input.total_requests ?? 0,
  };
  try {
    const response = await fetchImpl(heartbeat.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${heartbeat.token}`,
      },
      body: JSON.stringify(payload),
    });
    return response.ok;
  } catch {
    return false;
  }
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

function buildRuntimePipeline(
  pipeline: GatewayPipelineConfig | undefined,
  adapter: SearchAdapter,
  server: GatewayConfig["server"],
  options: GatewayBootstrapOptions,
): RuntimePipelineConfig | undefined {
  if (!pipeline) return undefined;
  const timeoutMs = server.upstreamTimeoutMs ?? 800;
  const providers: ProviderRegistry = { recall: {}, rank: {}, rerank: {}, ad_mix: {} };
  for (const [name] of Object.entries(pipeline.providers?.recall ?? {})) {
    providers.recall![name] = createAdapterRecallProvider(adapter, timeoutMs);
  }
  for (const [name, config] of Object.entries(pipeline.providers?.rank ?? {})) {
    if (config.type === "baseline") {
      providers.rank![name] = BASELINE_RANK_PROVIDER;
    } else {
      providers.rank![name] = createHttpRankProvider({
        endpoint: config.endpoint,
        ...(config.token ? { token: config.token } : {}),
        ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
        ...(config.headers ? { headers: config.headers } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
    }
  }
  for (const [name, config] of Object.entries(pipeline.providers?.rerank ?? {})) {
    providers.rerank![name] = createHttpRerankProvider({
      endpoint: config.endpoint,
      ...(config.token ? { token: config.token } : {}),
      ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
      ...(config.headers ? { headers: config.headers } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }
  for (const [name, config] of Object.entries(pipeline.providers?.ad_mix ?? {})) {
    providers.ad_mix![name] = createHttpAdMixProvider({
      endpoint: config.endpoint,
      ...(config.token ? { token: config.token } : {}),
      ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
      ...(config.headers ? { headers: config.headers } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }
  return {
    profiles: pipeline.profiles,
    defaultProfile: pipeline.default,
    providers,
  };
}

function parseDeliveredAuth(authHeader: string | null | undefined): {
  token?: string;
  headers?: Record<string, string>;
} {
  if (!authHeader || !authHeader.trim()) return {};
  const trimmed = authHeader.trim();
  const bearer = /^Bearer\s+(.+)$/iu.exec(trimmed);
  if (bearer?.[1]) return { token: bearer[1].trim() };
  const colon = trimmed.indexOf(":");
  if (colon > 0) {
    const key = trimmed.slice(0, colon).trim();
    const val = trimmed.slice(colon + 1).trim();
    if (key && val) return { headers: { [key]: val } };
  }
  return { token: trimmed };
}

function buildDynamicRankingProviders(
  endpoints: DeliveredRankingEndpoint[],
  options: GatewayBootstrapOptions,
): ProviderRegistry {
  const registry: ProviderRegistry = { rank: {}, rerank: {} };
  for (const endpoint of endpoints) {
    const auth = parseDeliveredAuth(endpoint.auth_header);
    const config = {
      endpoint: endpoint.endpoint_url,
      ...auth,
      timeoutMs: endpoint.timeout_ms,
      providerMode: endpoint.provider_mode,
      ...(endpoint.feature_fields.length > 0 ? { featureFields: endpoint.feature_fields } : {}),
      supportsPersonalization: endpoint.supports_personalization === true,
      profileFields: endpoint.profile_fields ?? [],
      ...(endpoint.model_version ? { modelVersion: endpoint.model_version } : {}),
      ...(endpoint.transform_config ? { transformConfig: endpoint.transform_config } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    };
    if (endpoint.stage_kind === "rerank") {
      registry.rerank![endpoint.slug] = createHttpRerankProvider(config);
    } else {
      registry.rank![endpoint.slug] = createHttpRankProvider(config);
    }
  }
  return registry;
}

function buildRuntimeForProject(
  proj: GatewayProjectConfig,
  server: GatewayConfig["server"],
  options: GatewayBootstrapOptions,
  overrideAdapter?: SearchAdapter,
  pipelineOverride?: GatewayPipelineConfig,
): { adapter: SearchAdapter; runtime: SearchLabRuntime } {
  const adapter = overrideAdapter ?? createAdapterFromConfig(proj.adapter, options);
  const startPolling = options.startPolling ?? true;
  const pipeline = buildRuntimePipeline(
    pipelineOverride ?? proj.pipeline,
    adapter,
    server,
    options,
  );
  const profileResolver = (() => {
    const rpCfg = proj.rulepilot;
    if (!rpCfg) return undefined;
    const deliveryProjectId = rpCfg.projectId ?? proj.projectId;
    const client = createRulePilotClient({
      baseUrl: rpCfg.baseUrl,
      deliveryToken: rpCfg.deliveryToken,
      ...(rpCfg.apiBasePath ? { apiBasePath: rpCfg.apiBasePath } : {}),
      ...(deliveryProjectId ? { projectId: deliveryProjectId } : {}),
      startPolling: false,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
    });
    return createUserProfileResolver({
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.now ? { now: options.now } : {}),
      getConfig: () => client.getActivePersonalizationDelivery(),
      builtinProfileLoader: async (userIdHash) => {
        const res = await client.getBuiltinUserProfile(userIdHash);
        return res?.profile
          ? {
              profile: res.profile,
              ...(res.realtime_events ? { realtime_events: res.realtime_events } : {}),
            }
          : null;
      },
    });
  })();

  const runtime = createSearchLabRuntime({
    adapter,
    ...(pipeline ? { pipeline } : {}),
    ...(profileResolver ? { profileResolver } : {}),
    rankingProviderFactory: (endpoints) => buildDynamicRankingProviders(endpoints, options),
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
            ...(proj.rulepilot.projectId
              ? {}
              : proj.projectId
                ? { projectId: proj.projectId }
                : {}),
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
        projConfig.pipeline ?? (slug === defaultSlug ? config.pipeline : undefined),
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
        ...(config.pipeline ? { pipeline: config.pipeline } : {}),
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
  const metrics: GatewayMetricsSnapshot = {
    total_requests: 0,
    fail_open_count: 0,
  };
  const searchKeyStore = createSearchKeyStore({
    config,
    defaultProject: defaultSlug,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.now ? { now: options.now } : {}),
    startPolling: options.startPolling ?? true,
  });
  const appDependencies: GatewayAppDependencies = {
    config,
    runtime: primary.runtime,
    adapter: primary.adapter,
    projects,
    defaultProject: defaultSlug,
    searchKeyStore,
    metrics,
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.waitUntil ? { waitUntil: options.waitUntil } : {}),
  };
  const app = createApp(appDependencies);

  const primaryRuntime = primary.runtime;
  const reportHeartbeat = async (): Promise<boolean> => {
    const blocklistVersion =
      primaryRuntime.rulepilot?.getCachedBlocklist()?.blocklist_version ?? null;
    const rulesetVersion =
      primaryRuntime.rulepilot?.getCachedActiveRulesetVersion() ?? null;
    return reportGatewayHeartbeat({
      config,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      project_slugs: Object.keys(projects),
      active_versions: {
        ruleset_version: rulesetVersion,
        blocklist_version: blocklistVersion,
      },
      blocklist_version: blocklistVersion,
      fail_open_count: metrics.fail_open_count,
      total_requests: metrics.total_requests,
    });
  };

  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  if (config.heartbeat && (options.startPolling ?? true)) {
    const intervalMs = config.heartbeat.intervalMs ?? 30_000;
    heartbeatTimer = setInterval(() => {
      void reportHeartbeat();
    }, intervalMs);
    (heartbeatTimer as unknown as { unref?: () => void }).unref?.();
  }
  const stopSearchKeys = (): void => {
    searchKeyStore.stop();
  };
  const stopHeartbeat = (): void => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    stopSearchKeys();
  };

  return {
    config,
    adapter: primary.adapter,
    runtime: primary.runtime,
    projects,
    app,
    metrics,
    searchKeyStore,
    reportHeartbeat,
    stopHeartbeat,
    stopSearchKeys,
  };
}
