import { parse as parseYaml } from "yaml";
import {
  validateRestJsonConfig,
  type DemoAdapterConfig,
  type RestJsonAdapterConfig,
  type SearchEngineAdapterConfig,
} from "@verqua/adapters";
import {
  FUSION_STRATEGIES,
  PipelineDefinitionError,
  validatePipelineDefinition,
  type FusionStrategy,
  type PipelineDefinition,
} from "@verqua/runtime";

export type EnvMap = Record<string, string | undefined>;

export interface ConfigIssue {
  path: string;
  message: string;
}

export type ConfigSource = "default" | "yaml" | "env";
export type ConfigSources = Partial<
  Record<
    "adapter" | "trafficlab" | "rulepilot" | "caseloop" | "heartbeat" | "server" | "pipeline",
    ConfigSource
  >
>;

export type GatewayAdapterConfig =
  | ({ type: "demo" } & Omit<DemoAdapterConfig, "fetch">)
  | ({ type: "rest_json" } & Omit<RestJsonAdapterConfig, "fetch">)
  | ({ type: "elasticsearch" | "opensearch" } & Omit<SearchEngineAdapterConfig, "fetch">);

export interface TrafficLabConfig {
  baseUrl: string;
  /** Optional path prefix for the unified Verqua API (e.g. `/v1/experiments`). */
  apiBasePath?: string;
  token: string;
  layerId?: string;
  pollIntervalMs?: number;
  resolveTimeoutMs?: number;
  requestTimeoutMs?: number;
  flushIntervalMs?: number;
  maxBatchSize?: number;
  bufferLimit?: number;
  startPolling?: boolean;
}

export interface RulePilotConfig {
  baseUrl: string;
  /** Optional path prefix for the unified Verqua API (e.g. `/v1/rules/delivery`). */
  apiBasePath?: string;
  deliveryToken: string;
  rulesetId?: string;
  defaultRulesetSlug?: string;
  /** Optional project scope for control-plane pipeline profile delivery. */
  projectId?: string;
  blocklistPollMs?: number;
  activeTtlMs?: number;
  rulesetCacheSize?: number;
  startPolling?: boolean;
}

export interface CaseLoopConfig {
  baseUrl: string;
  /** Optional path prefix for badcase ingest (defaults to `/v1`, e.g. `/v1/cases`). */
  apiBasePath?: string;
  ingestToken: string;
  zeroResultSampleRate?: number;
  windowThreshold?: number;
  windowMs?: number;
  maxBatchSize?: number;
  ingestTimeoutMs?: number;
}

export interface GatewayRemoteProviderConfig {
  type: "rest_json";
  endpoint: string;
  token?: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export interface GatewayPipelineProvidersConfig {
  recall?: Record<string, { type: "adapter" }>;
  rank?: Record<string, { type: "baseline" } | GatewayRemoteProviderConfig>;
  rerank?: Record<string, GatewayRemoteProviderConfig>;
  ad_mix?: Record<string, GatewayRemoteProviderConfig>;
}

export interface GatewayPipelineConfig {
  default: string;
  providers?: GatewayPipelineProvidersConfig;
  profiles: Record<string, PipelineDefinition>;
}

export interface GatewayHeartbeatConfig {
  url: string;
  token: string;
  nodeId?: string;
  adminUrl?: string;
  intervalMs?: number;
}

export type GatewayAuthMode = "none" | "optional" | "required";

export interface GatewayServerConfig {
  port: number;
  host: string;
  internalToken: string;
  allowOverrideRulesetVersion: boolean;
  upstreamTimeoutMs?: number;
  authMode?: GatewayAuthMode;
  searchKeysPollMs?: number;
}

export interface GatewayProjectConfig {
  projectId?: string;
  apiKeys?: string[];
  adapter: GatewayAdapterConfig;
  trafficlab?: TrafficLabConfig;
  rulepilot?: RulePilotConfig;
  caseloop?: CaseLoopConfig;
  pipeline?: GatewayPipelineConfig;
}

export interface GatewayConfig {
  defaultProject?: string;
  apiKeys?: string[];
  projects?: Record<string, GatewayProjectConfig>;
  adapter: GatewayAdapterConfig;
  trafficlab?: TrafficLabConfig;
  rulepilot?: RulePilotConfig;
  caseloop?: CaseLoopConfig;
  pipeline?: GatewayPipelineConfig;
  heartbeat?: GatewayHeartbeatConfig;
  server: GatewayServerConfig;
}

export interface LoadedConfig {
  config: GatewayConfig;
  sources: ConfigSources;
}

export class ConfigError extends Error {
  readonly issues: ConfigIssue[];

  constructor(issues: ConfigIssue[]) {
    super(`invalid gateway configuration: ${issues.map((issue) => issue.path).join(", ")}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "127.0.0.1";
const ADAPTER_TYPES = new Set(["demo", "rest_json", "elasticsearch", "opensearch"]);
const SECRET_KEY = /token|secret|password|authorization|api_?key/iu;
const ENV_PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/gu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => clone(entry)) as T;
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) result[key] = clone(entry);
    return result as T;
  }
  return value;
}

function expandEnvPlaceholders(value: unknown, env: EnvMap): unknown {
  if (typeof value === "string") {
    return value.replace(ENV_PLACEHOLDER, (_match, name: string) => env[name] ?? "");
  }
  if (Array.isArray(value)) return value.map((entry) => expandEnvPlaceholders(entry, env));
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = expandEnvPlaceholders(entry, env);
    }
    return result;
  }
  return value;
}

function readBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return undefined;
}

function readNumber(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function ensureRecord(
  target: Record<string, unknown>,
  key: string,
  issues: ConfigIssue[],
): Record<string, unknown> | undefined {
  const existing = target[key];
  if (existing === undefined) {
    const created: Record<string, unknown> = {};
    target[key] = created;
    return created;
  }
  if (!isRecord(existing)) {
    issues.push({ path: key, message: `${key} must be an object` });
    return undefined;
  }
  return existing;
}

function applyServerEnv(raw: Record<string, unknown>, env: EnvMap, sources: ConfigSources): void {
  const port = readNumber(env.GATEWAY_PORT ?? env.PORT);
  const host = env.GATEWAY_HOST;
  const internalToken = env.GATEWAY_INTERNAL_TOKEN ?? env.INTERNAL_TOKEN;
  const allowOverride = readBoolean(env.GATEWAY_ALLOW_OVERRIDE_RULESET_VERSION);
  const upstreamTimeoutMs = readNumber(env.GATEWAY_UPSTREAM_TIMEOUT_MS);
  const authMode = env.GATEWAY_AUTH_MODE?.trim().toLowerCase();
  const searchKeysPollMs = readNumber(env.GATEWAY_SEARCH_KEYS_POLL_MS);
  if (
    port === undefined &&
    host === undefined &&
    internalToken === undefined &&
    allowOverride === undefined &&
    upstreamTimeoutMs === undefined &&
    !authMode &&
    searchKeysPollMs === undefined
  ) {
    return;
  }
  const server = ensureRecord(raw, "server", []);
  if (!server) return;
  if (port !== undefined) server.port = port;
  if (host !== undefined) server.host = host;
  if (internalToken !== undefined) server.internalToken = internalToken;
  if (allowOverride !== undefined) server.allowOverrideRulesetVersion = allowOverride;
  if (upstreamTimeoutMs !== undefined) server.upstreamTimeoutMs = upstreamTimeoutMs;
  if (authMode) server.authMode = authMode;
  if (searchKeysPollMs !== undefined) server.searchKeysPollMs = searchKeysPollMs;
  sources.server = "env";
}

function applyAdapterEnv(raw: Record<string, unknown>, env: EnvMap, sources: ConfigSources): void {
  const type = env.SEARCH_ADAPTER;
  const demoUrl = env.DEMO_SEARCH_URL;
  const baseUrl = env.SEARCH_BASE_URL ?? env.SEARCH_ADAPTER_BASE_URL;
  const index = env.SEARCH_INDEX;
  const apiKey = env.SEARCH_API_KEY;
  if (!type && !demoUrl && !baseUrl && !index && !apiKey) return;

  const current = isRecord(raw.adapter) ? raw.adapter : {};
  let adapter: Record<string, unknown> = { ...current };

  if (type) {
    if (!ADAPTER_TYPES.has(type)) {
      throw new ConfigError([{ path: "adapter.type", message: `unsupported adapter type: ${type}` }]);
    }
    if (current.type !== type) adapter = { type };
    else adapter.type = type;
  }
  if (demoUrl) {
    adapter = { ...adapter, type: "demo", mode: "http", baseUrl: demoUrl };
  } else if (baseUrl) {
    adapter.baseUrl = baseUrl;
    if (adapter.type === "demo" && adapter.mode === undefined) adapter.mode = "http";
  }
  if (index) adapter.index = index;
  if (apiKey) adapter.auth = { type: "api_key", apiKey };

  raw.adapter = adapter;
  sources.adapter = "env";
}

function applyClientEnv(
  raw: Record<string, unknown>,
  key: "trafficlab" | "rulepilot" | "caseloop",
  env: EnvMap,
  sources: ConfigSources,
): void {
  const baseUrl =
    key === "trafficlab"
      ? env.TRAFFICLAB_BASE_URL
      : key === "rulepilot"
        ? env.RULEPILOT_BASE_URL
        : env.CASELOOP_BASE_URL;
  const token =
    key === "trafficlab"
      ? env.TRAFFICLAB_TOKEN
      : key === "rulepilot"
        ? (env.RULEPILOT_DELIVERY_TOKEN ?? env.RULEPILOT_TOKEN)
        : (env.CASELOOP_INGEST_TOKEN ?? env.CASELOOP_TOKEN);
  const layerId = key === "trafficlab" ? env.TRAFFICLAB_LAYER_ID : undefined;
  const rulesetId = key === "rulepilot" ? env.RULEPILOT_RULESET_ID : undefined;
  const defaultSlug = key === "rulepilot" ? env.RULEPILOT_DEFAULT_SLUG : undefined;

  if (!baseUrl && !token && !layerId && !rulesetId && !defaultSlug) return;
  const block = ensureRecord(raw, key, []);
  if (!block) return;
  if (baseUrl) block.baseUrl = baseUrl;
  if (token) {
    if (key === "trafficlab") block.token = token;
    else block[key === "rulepilot" ? "deliveryToken" : "ingestToken"] = token;
  }
  if (layerId) block.layerId = layerId;
  if (rulesetId) block.rulesetId = rulesetId;
  if (defaultSlug) block.defaultRulesetSlug = defaultSlug;
  sources[key] = "env";
}

function applyHeartbeatEnv(
  raw: Record<string, unknown>,
  env: EnvMap,
  sources: ConfigSources,
): void {
  const url = env.GATEWAY_HEARTBEAT_URL;
  const token = env.GATEWAY_HEARTBEAT_TOKEN;
  const nodeId = env.GATEWAY_NODE_ID;
  const adminUrl = env.GATEWAY_ADMIN_URL;
  const intervalRaw = env.GATEWAY_HEARTBEAT_INTERVAL_MS;
  if (!url && !token && !nodeId && !adminUrl && !intervalRaw) return;
  const block = ensureRecord(raw, "heartbeat", []);
  if (!block) return;
  if (url) block.url = url;
  if (token) block.token = token;
  if (nodeId) block.nodeId = nodeId;
  if (adminUrl) block.adminUrl = adminUrl;
  const intervalMs = readNumber(intervalRaw);
  if (intervalMs !== undefined) block.intervalMs = intervalMs;
  sources.heartbeat = "env";
}

function applyEnvOverrides(raw: Record<string, unknown>, env: EnvMap, sources: ConfigSources): void {
  applyAdapterEnv(raw, env, sources);
  applyServerEnv(raw, env, sources);
  applyClientEnv(raw, "trafficlab", env, sources);
  applyClientEnv(raw, "rulepilot", env, sources);
  applyClientEnv(raw, "caseloop", env, sources);
  applyHeartbeatEnv(raw, env, sources);
}

function requireString(
  record: Record<string, unknown>,
  key: string,
  path: string,
  issues: ConfigIssue[],
): string | undefined {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    issues.push({ path, message: `${path} is required` });
    return undefined;
  }
  return value;
}

function optionalNumber(
  record: Record<string, unknown>,
  key: string,
  path: string,
  issues: ConfigIssue[],
  options: { min?: number; integer?: boolean } = {},
): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    (options.integer === true && !Number.isInteger(value)) ||
    (options.min !== undefined && value < options.min)
  ) {
    issues.push({ path, message: `${path} must be a valid number` });
    return undefined;
  }
  return value;
}

function normalizeAdapter(raw: unknown, issues: ConfigIssue[]): GatewayAdapterConfig | undefined {
  const record = isRecord(raw) ? raw : { type: "demo" };
  const type = record.type ?? "demo";
  if (typeof type !== "string" || !ADAPTER_TYPES.has(type)) {
    issues.push({ path: "adapter.type", message: "adapter.type must be demo, rest_json, elasticsearch or opensearch" });
    return undefined;
  }

  if (type === "demo") {
    const mode = record.mode ?? (record.baseUrl ? "http" : "in-process");
    if (mode !== "in-process" && mode !== "http") {
      issues.push({ path: "adapter.mode", message: 'adapter.mode must be "in-process" or "http"' });
    }
    if (mode === "http" && (typeof record.baseUrl !== "string" || record.baseUrl.trim() === "")) {
      issues.push({ path: "adapter.baseUrl", message: "adapter.baseUrl is required in http mode" });
    }
    optionalNumber(record, "timeoutMs", "adapter.timeoutMs", issues, { min: 1 });
    return { ...record, type, mode } as GatewayAdapterConfig;
  }

  if (type === "rest_json") {
    const adapterIssues = validateRestJsonConfig(record as unknown as RestJsonAdapterConfig);
    issues.push(...adapterIssues.map((issue) => ({ path: `adapter.${issue.path}`, message: issue.message })));
    return { ...record, type } as GatewayAdapterConfig;
  }

  requireString(record, "baseUrl", "adapter.baseUrl", issues);
  requireString(record, "index", "adapter.index", issues);
  const auth = record.auth;
  if (auth !== undefined) {
    if (!isRecord(auth)) {
      issues.push({ path: "adapter.auth", message: "adapter.auth must be an object" });
    } else if (auth.type === "basic") {
      requireString(auth, "username", "adapter.auth.username", issues);
      requireString(auth, "password", "adapter.auth.password", issues);
    } else if (auth.type === "api_key") {
      requireString(auth, "apiKey", "adapter.auth.apiKey", issues);
    } else {
      issues.push({ path: "adapter.auth.type", message: "adapter.auth.type must be basic or api_key" });
    }
  }
  optionalNumber(record, "timeoutMs", "adapter.timeoutMs", issues, { min: 1 });
  return { ...record, type } as GatewayAdapterConfig;
}

function validateApiBasePath(
  record: Record<string, unknown>,
  path: string,
  issues: ConfigIssue[],
): void {
  const value = record.apiBasePath;
  if (value === undefined) return;
  if (typeof value !== "string" || !value.trim().startsWith("/")) {
    issues.push({
      path: `${path}.apiBasePath`,
      message: `${path}.apiBasePath must be a path starting with "/"`,
    });
  }
}

function normalizeTrafficLab(raw: unknown, issues: ConfigIssue[]): TrafficLabConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    issues.push({ path: "trafficlab", message: "trafficlab must be an object" });
    return undefined;
  }
  const baseUrl = requireString(raw, "baseUrl", "trafficlab.baseUrl", issues);
  const token = requireString(raw, "token", "trafficlab.token", issues);
  validateApiBasePath(raw, "trafficlab", issues);
  optionalNumber(raw, "pollIntervalMs", "trafficlab.pollIntervalMs", issues, { min: 0 });
  optionalNumber(raw, "resolveTimeoutMs", "trafficlab.resolveTimeoutMs", issues, { min: 1 });
  optionalNumber(raw, "requestTimeoutMs", "trafficlab.requestTimeoutMs", issues, { min: 1 });
  optionalNumber(raw, "flushIntervalMs", "trafficlab.flushIntervalMs", issues, { min: 0 });
  optionalNumber(raw, "maxBatchSize", "trafficlab.maxBatchSize", issues, { min: 1, integer: true });
  optionalNumber(raw, "bufferLimit", "trafficlab.bufferLimit", issues, { min: 1, integer: true });
  return { ...raw, baseUrl: baseUrl ?? "", token: token ?? "" } as TrafficLabConfig;
}

function normalizeRulePilot(raw: unknown, issues: ConfigIssue[]): RulePilotConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    issues.push({ path: "rulepilot", message: "rulepilot must be an object" });
    return undefined;
  }
  const baseUrl = requireString(raw, "baseUrl", "rulepilot.baseUrl", issues);
  const deliveryToken = requireString(raw, "deliveryToken", "rulepilot.deliveryToken", issues);
  validateApiBasePath(raw, "rulepilot", issues);
  if (
    raw.projectId !== undefined &&
    (typeof raw.projectId !== "string" || raw.projectId.trim() === "")
  ) {
    issues.push({
      path: "rulepilot.projectId",
      message: "rulepilot.projectId must be a non-empty string",
    });
  }
  optionalNumber(raw, "blocklistPollMs", "rulepilot.blocklistPollMs", issues, { min: 0 });
  optionalNumber(raw, "activeTtlMs", "rulepilot.activeTtlMs", issues, { min: 0 });
  optionalNumber(raw, "rulesetCacheSize", "rulepilot.rulesetCacheSize", issues, { min: 1, integer: true });
  return { ...raw, baseUrl: baseUrl ?? "", deliveryToken: deliveryToken ?? "" } as RulePilotConfig;
}

function normalizeCaseLoop(raw: unknown, issues: ConfigIssue[]): CaseLoopConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    issues.push({ path: "caseloop", message: "caseloop must be an object" });
    return undefined;
  }
  const baseUrl = requireString(raw, "baseUrl", "caseloop.baseUrl", issues);
  const ingestToken = requireString(raw, "ingestToken", "caseloop.ingestToken", issues);
  validateApiBasePath(raw, "caseloop", issues);
  optionalNumber(raw, "zeroResultSampleRate", "caseloop.zeroResultSampleRate", issues, { min: 0 });
  optionalNumber(raw, "windowThreshold", "caseloop.windowThreshold", issues, { min: 0 });
  optionalNumber(raw, "windowMs", "caseloop.windowMs", issues, { min: 0 });
  optionalNumber(raw, "maxBatchSize", "caseloop.maxBatchSize", issues, { min: 1, integer: true });
  optionalNumber(raw, "ingestTimeoutMs", "caseloop.ingestTimeoutMs", issues, { min: 1 });
  return { ...raw, baseUrl: baseUrl ?? "", ingestToken: ingestToken ?? "" } as CaseLoopConfig;
}

function normalizeHeartbeat(raw: unknown, issues: ConfigIssue[]): GatewayHeartbeatConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    issues.push({ path: "heartbeat", message: "heartbeat must be an object" });
    return undefined;
  }
  const url = requireString(raw, "url", "heartbeat.url", issues);
  const token = requireString(raw, "token", "heartbeat.token", issues);
  if (raw.nodeId !== undefined && (typeof raw.nodeId !== "string" || raw.nodeId.trim() === "")) {
    issues.push({ path: "heartbeat.nodeId", message: "heartbeat.nodeId must be a non-empty string" });
  }
  if (raw.adminUrl !== undefined && (typeof raw.adminUrl !== "string" || raw.adminUrl.trim() === "")) {
    issues.push({ path: "heartbeat.adminUrl", message: "heartbeat.adminUrl must be a non-empty string" });
  }
  optionalNumber(raw, "intervalMs", "heartbeat.intervalMs", issues, { min: 1 });
  return {
    url: url ?? "",
    token: token ?? "",
    ...(typeof raw.nodeId === "string" && raw.nodeId.trim() !== ""
      ? { nodeId: raw.nodeId.trim() }
      : {}),
    ...(typeof raw.adminUrl === "string" && raw.adminUrl.trim() !== ""
      ? { adminUrl: raw.adminUrl.trim() }
      : {}),
    ...(raw.intervalMs !== undefined ? { intervalMs: raw.intervalMs as number } : {}),
  };
}

function normalizeServer(raw: unknown, issues: ConfigIssue[]): GatewayServerConfig {
  const record = isRecord(raw) ? raw : {};
  const portValue = record.port ?? DEFAULT_PORT;
  if (typeof portValue !== "number" || !Number.isInteger(portValue) || portValue < 0 || portValue > 65_535) {
    issues.push({ path: "server.port", message: "server.port must be an integer between 0 and 65535" });
  }
  const hostValue = record.host ?? DEFAULT_HOST;
  if (typeof hostValue !== "string" || hostValue.trim() === "") {
    issues.push({ path: "server.host", message: "server.host must be a non-empty string" });
  }
  const internalToken = requireString(record, "internalToken", "server.internalToken", issues);
  const allowOverrideRaw = record.allowOverrideRulesetVersion ?? false;
  if (typeof allowOverrideRaw !== "boolean") {
    issues.push({
      path: "server.allowOverrideRulesetVersion",
      message: "server.allowOverrideRulesetVersion must be a boolean",
    });
  }
  optionalNumber(record, "upstreamTimeoutMs", "server.upstreamTimeoutMs", issues, { min: 1 });
  const authModeRaw = record.authMode ?? "none";
  if (
    authModeRaw !== "none" &&
    authModeRaw !== "optional" &&
    authModeRaw !== "required"
  ) {
    issues.push({
      path: "server.authMode",
      message: 'server.authMode must be "none", "optional" or "required"',
    });
  }
  optionalNumber(record, "searchKeysPollMs", "server.searchKeysPollMs", issues, { min: 0 });
  return {
    port: portValue as number,
    host: hostValue as string,
    internalToken: internalToken ?? "",
    allowOverrideRulesetVersion: allowOverrideRaw === true,
    authMode:
      authModeRaw === "optional" || authModeRaw === "required"
        ? authModeRaw
        : "none",
    ...(record.upstreamTimeoutMs !== undefined
      ? { upstreamTimeoutMs: record.upstreamTimeoutMs as number }
      : {}),
    ...(record.searchKeysPollMs !== undefined
      ? { searchKeysPollMs: record.searchKeysPollMs as number }
      : {}),
  };
}

function normalizeRemoteProvider(
  raw: unknown,
  path: string,
  issues: ConfigIssue[],
): GatewayRemoteProviderConfig | undefined {
  if (!isRecord(raw)) {
    issues.push({ path, message: `${path} must be an object` });
    return undefined;
  }
  const start = issues.length;
  if (raw.type !== "rest_json") {
    issues.push({ path: `${path}.type`, message: `${path}.type must be "rest_json"` });
  }
  const endpoint = requireString(raw, "endpoint", `${path}.endpoint`, issues);
  if (raw.token !== undefined && (typeof raw.token !== "string" || raw.token.trim() === "")) {
    issues.push({ path: `${path}.token`, message: `${path}.token must be a non-empty string` });
  }
  optionalNumber(raw, "timeoutMs", `${path}.timeoutMs`, issues, { min: 1 });
  let headers: Record<string, string> | undefined;
  if (raw.headers !== undefined) {
    if (
      !isRecord(raw.headers) ||
      Object.values(raw.headers).some((value) => typeof value !== "string")
    ) {
      issues.push({ path: `${path}.headers`, message: `${path}.headers must map strings to strings` });
    } else {
      headers = { ...(raw.headers as Record<string, string>) };
    }
  }
  if (issues.length > start) return undefined;
  return {
    type: "rest_json",
    endpoint: endpoint as string,
    ...(typeof raw.token === "string" ? { token: raw.token } : {}),
    ...(typeof raw.timeoutMs === "number" ? { timeoutMs: raw.timeoutMs } : {}),
    ...(headers ? { headers } : {}),
  };
}

function normalizePipelineProviders(
  raw: unknown,
  issues: ConfigIssue[],
): GatewayPipelineProvidersConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    issues.push({ path: "pipeline.providers", message: "pipeline.providers must be an object" });
    return undefined;
  }
  const providers: GatewayPipelineProvidersConfig = {};
  for (const kind of ["recall", "rank", "rerank", "ad_mix"] as const) {
    const block = raw[kind];
    if (block === undefined) continue;
    if (!isRecord(block)) {
      issues.push({ path: `pipeline.providers.${kind}`, message: `pipeline.providers.${kind} must be an object` });
      continue;
    }
    if (kind === "recall") {
      const recall: Record<string, { type: "adapter" }> = {};
      for (const [name, entry] of Object.entries(block)) {
        if (!isRecord(entry) || entry.type !== "adapter") {
          issues.push({
            path: `pipeline.providers.recall.${name}`,
            message: 'recall providers must have type "adapter"',
          });
          continue;
        }
        recall[name] = { type: "adapter" };
      }
      providers.recall = recall;
    } else if (kind === "rank") {
      const rank: NonNullable<GatewayPipelineProvidersConfig["rank"]> = {};
      for (const [name, entry] of Object.entries(block)) {
        if (isRecord(entry) && entry.type === "baseline") {
          rank[name] = { type: "baseline" };
        } else if (isRecord(entry) && entry.type === "rest_json") {
          const parsed = normalizeRemoteProvider(entry, `pipeline.providers.rank.${name}`, issues);
          if (parsed) rank[name] = parsed;
        } else {
          issues.push({
            path: `pipeline.providers.rank.${name}`,
            message: 'rank providers must have type "baseline" or "rest_json"',
          });
        }
      }
      providers.rank = rank;
    } else {
      const parsedBlock: Record<string, GatewayRemoteProviderConfig> = {};
      for (const [name, entry] of Object.entries(block)) {
        const parsed = normalizeRemoteProvider(entry, `pipeline.providers.${kind}.${name}`, issues);
        if (parsed) parsedBlock[name] = parsed;
      }
      if (kind === "rerank") providers.rerank = parsedBlock;
      else providers.ad_mix = parsedBlock;
    }
  }
  return providers;
}

function normalizePipeline(raw: unknown, issues: ConfigIssue[]): GatewayPipelineConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    issues.push({ path: "pipeline", message: "pipeline must be an object" });
    return undefined;
  }
  const start = issues.length;
  const providers = normalizePipelineProviders(raw.providers, issues);
  const defaultProfile = requireString(raw, "default", "pipeline.default", issues);
  const profiles: Record<string, PipelineDefinition> = {};
  if (raw.profiles === undefined || !isRecord(raw.profiles) || Object.keys(raw.profiles).length === 0) {
    issues.push({ path: "pipeline.profiles", message: "pipeline.profiles must be a non-empty object" });
    return undefined;
  }
  for (const [key, rawDefinition] of Object.entries(raw.profiles)) {
    let definition: PipelineDefinition;
    try {
      definition = validatePipelineDefinition(rawDefinition);
    } catch (error) {
      if (error instanceof PipelineDefinitionError) {
        for (const issue of error.issues) {
          issues.push({ path: `pipeline.profiles.${key}`, message: issue });
        }
      } else {
        issues.push({
          path: `pipeline.profiles.${key}`,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      continue;
    }
    for (const stage of definition.stages) {
      if (stage.kind === "rule_hook") continue;
      const provider = stage.provider ?? "";
      let known = false;
      if (stage.kind === "recall") {
        known =
          provider === "adapter" ||
          provider === "adapter_broad" ||
          Boolean(providers?.recall?.[provider]);
      } else if (stage.kind === "fusion") {
        known = FUSION_STRATEGIES.includes(provider as FusionStrategy);
      } else if (stage.kind === "rank") {
        known = provider === "baseline" || Boolean(providers?.rank?.[provider]);
      } else if (stage.kind === "rerank") {
        known = Boolean(providers?.rerank?.[provider]);
      } else if (stage.kind === "ad_mix") {
        known = Boolean(providers?.ad_mix?.[provider]);
      }
      if (!known) {
        issues.push({
          path: `pipeline.profiles.${key}.stages.${stage.stage_id}`,
          message: `provider '${provider}' is not configured for ${stage.kind}`,
        });
      }
    }
    profiles[key] = definition;
  }
  if (defaultProfile && !profiles[defaultProfile]) {
    issues.push({
      path: "pipeline.default",
      message: `unknown pipeline profile '${defaultProfile}'`,
    });
  }
  if (issues.length > start) {
    // Still return whatever parsed so callers can inspect, loader will throw on issues.
  }
  return {
    default: defaultProfile ?? "",
    ...(providers ? { providers } : {}),
    profiles,
  };
}

export function loadConfigFromObject(input: unknown, env: EnvMap = {}): LoadedConfig {
  if (!isRecord(input)) {
    throw new ConfigError([{ path: "config", message: "configuration root must be an object" }]);
  }
  const raw = expandEnvPlaceholders(clone(input), env) as Record<string, unknown>;
  const sources: ConfigSources = {};
  for (const key of ["adapter", "trafficlab", "rulepilot", "caseloop", "heartbeat", "server", "pipeline"] as const) {
    if (raw[key] !== undefined) sources[key] = "yaml";
  }

  applyEnvOverrides(raw, env, sources);

  const issues: ConfigIssue[] = [];
  const server = normalizeServer(raw.server, issues);

  let projects: Record<string, GatewayProjectConfig> | undefined;
  let defaultProject: string | undefined;
  if (raw.projects !== undefined) {
    if (!isRecord(raw.projects)) {
      issues.push({ path: "projects", message: "projects must be an object keyed by project slug" });
    } else {
      const parsedProjects: Record<string, GatewayProjectConfig> = {};
      for (const [slug, entry] of Object.entries(raw.projects)) {
        if (!isRecord(entry)) {
          issues.push({ path: `projects.${slug}`, message: "project config must be an object" });
          continue;
        }
        const projAdapter = normalizeAdapter(entry.adapter, issues);
        const projTraffic = normalizeTrafficLab(entry.trafficlab, issues);
        const projRulepilot = normalizeRulePilot(entry.rulepilot, issues);
        const projCaseloop = normalizeCaseLoop(entry.caseloop, issues);
        const projPipeline = normalizePipeline(entry.pipeline, issues);
        if (projPipeline && sources.pipeline === undefined) sources.pipeline = "yaml";
        if (entry.projectId !== undefined && (typeof entry.projectId !== "string" || entry.projectId.trim() === "")) {
          issues.push({ path: `projects.${slug}.projectId`, message: "projectId must be a non-empty string" });
        }
        let projApiKeys: string[] | undefined;
        if (entry.apiKeys !== undefined) {
          if (
            !Array.isArray(entry.apiKeys) ||
            !entry.apiKeys.every((item) => typeof item === "string" && item.trim() !== "")
          ) {
            issues.push({
              path: `projects.${slug}.apiKeys`,
              message: "apiKeys must be an array of non-empty strings",
            });
          } else {
            projApiKeys = entry.apiKeys.map((item) => (item as string).trim());
          }
        }
        if (projAdapter) {
          parsedProjects[slug] = {
            ...(typeof entry.projectId === "string" && entry.projectId.trim() !== ""
              ? { projectId: entry.projectId.trim() }
              : {}),
            ...(projApiKeys ? { apiKeys: projApiKeys } : {}),
            adapter: projAdapter,
            ...(projTraffic ? { trafficlab: projTraffic } : {}),
            ...(projRulepilot ? { rulepilot: projRulepilot } : {}),
            ...(projCaseloop ? { caseloop: projCaseloop } : {}),
            ...(projPipeline ? { pipeline: projPipeline } : {}),
          };
        }
      }
      const slugs = Object.keys(parsedProjects);
      if (slugs.length === 0) {
        issues.push({ path: "projects", message: "projects must define at least one project" });
      } else {
        if (raw.defaultProject !== undefined) {
          if (typeof raw.defaultProject !== "string" || raw.defaultProject.trim() === "") {
            issues.push({ path: "defaultProject", message: "defaultProject must be a non-empty string" });
          } else if (!parsedProjects[raw.defaultProject.trim()]) {
            issues.push({ path: "defaultProject", message: `defaultProject '${raw.defaultProject}' is not in projects` });
          } else {
            defaultProject = raw.defaultProject.trim();
          }
        } else {
          defaultProject = slugs[0];
        }
      }
      projects = parsedProjects;
    }
  }

  const defaultEntry = projects && defaultProject ? projects[defaultProject] : undefined;
  const adapter = raw.adapter !== undefined || !defaultEntry
    ? normalizeAdapter(raw.adapter, issues)
    : defaultEntry.adapter;
  const trafficlab = raw.trafficlab !== undefined || !defaultEntry
    ? normalizeTrafficLab(raw.trafficlab, issues)
    : defaultEntry.trafficlab;
  const rulepilot = raw.rulepilot !== undefined || !defaultEntry
    ? normalizeRulePilot(raw.rulepilot, issues)
    : defaultEntry.rulepilot;
  const caseloop = raw.caseloop !== undefined || !defaultEntry
    ? normalizeCaseLoop(raw.caseloop, issues)
    : defaultEntry.caseloop;
  const pipeline = raw.pipeline !== undefined
    ? normalizePipeline(raw.pipeline, issues)
    : defaultEntry?.pipeline;
  const heartbeat = normalizeHeartbeat(raw.heartbeat, issues);
  let topLevelApiKeys: string[] | undefined;
  if (raw.apiKeys !== undefined) {
    if (
      !Array.isArray(raw.apiKeys) ||
      !raw.apiKeys.every((item) => typeof item === "string" && item.trim() !== "")
    ) {
      issues.push({ path: "apiKeys", message: "apiKeys must be an array of non-empty strings" });
    } else {
      topLevelApiKeys = raw.apiKeys.map((item) => (item as string).trim());
    }
  }

  if (raw.adapter === undefined && sources.adapter === undefined) sources.adapter = "default";
  if (raw.server === undefined && sources.server === undefined) sources.server = "default";

  if (issues.length > 0 || !adapter) throw new ConfigError(issues);

  return {
    config: {
      ...(defaultProject ? { defaultProject } : {}),
      ...(topLevelApiKeys ? { apiKeys: topLevelApiKeys } : {}),
      ...(projects ? { projects } : {}),
      adapter,
      ...(trafficlab ? { trafficlab } : {}),
      ...(rulepilot ? { rulepilot } : {}),
      ...(caseloop ? { caseloop } : {}),
      ...(pipeline ? { pipeline } : {}),
      ...(heartbeat ? { heartbeat } : {}),
      server,
    },
    sources,
  };
}

export interface LoadConfigOptions {
  yaml?: string;
  env?: EnvMap;
  raw?: unknown;
}

export function loadConfig(options: LoadConfigOptions = {}): LoadedConfig {
  const env = options.env ?? {};
  let raw: unknown = options.raw ?? {};
  if (options.raw === undefined && options.yaml !== undefined && options.yaml.trim() !== "") {
    try {
      raw = parseYaml(options.yaml);
    } catch (error) {
      throw new ConfigError([
        {
          path: "yaml",
          message: `could not parse YAML: ${error instanceof Error ? error.message : String(error)}`,
        },
      ]);
    }
  }
  return loadConfigFromObject(raw, env);
}

export function loadWorkerConfig(env: EnvMap): LoadedConfig {
  const rawJson = env.GATEWAY_CONFIG_JSON;
  const rawYaml = env.GATEWAY_CONFIG_YAML;
  if (rawJson !== undefined && rawJson.trim() !== "") {
    let raw: unknown;
    try {
      raw = JSON.parse(rawJson);
    } catch (error) {
      throw new ConfigError([
        {
          path: "GATEWAY_CONFIG_JSON",
          message: `could not parse JSON binding: ${error instanceof Error ? error.message : String(error)}`,
        },
      ]);
    }
    return loadConfigFromObject(raw, env);
  }
  if (rawYaml !== undefined && rawYaml.trim() !== "") {
    return loadConfig({ yaml: rawYaml, env });
  }
  return loadConfigFromObject({}, env);
}

export function redactConfig(config: GatewayConfig): Record<string, unknown> {
  const redact = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map((entry) => redact(entry));
    if (isRecord(value)) {
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        result[key] = SECRET_KEY.test(key) ? "[redacted]" : redact(entry);
      }
      return result;
    }
    return value;
  };
  return redact(config) as Record<string, unknown>;
}
