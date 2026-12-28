import type {
  DeliveredPersonalizationConfig,
  DeliveredQuConfig,
  DeliveredUserProfileResponse,
} from "@verqua/shared";
import { SearchError } from "../errors.js";
import { validatePipelineDefinition } from "../pipeline/definition.js";
import type { DeliveredRankingEndpoint, PipelineDefinition } from "../pipeline/types.js";
import type { DeliveredSuggestConfig } from "../suggest/types.js";
import type { DeliveredAiAnswerConfig } from "../ai-answer/types.js";
import { fetchWithTimeout, joinUrl, readJson, unrefTimer } from "../http.js";
import {
  isValidBlocklistVersion,
  isValidRulesetVersion,
  validateBlocklist,
  validateRuleset,
} from "../rules.js";
import type {
  CompiledBlocklist,
  CompiledRuleset,
  FetchLike,
  RuntimeLogger,
} from "../types.js";

export interface RulePilotClientOptions {
  baseUrl: string;
  /** Path prefix for delivery endpoints. Defaults to `/v1/delivery`. */
  apiBasePath?: string;
  deliveryToken: string;
  rulesetId?: string;
  defaultRulesetSlug?: string;
  /** Optional project scope for pipeline profile delivery. */
  projectId?: string;
  blocklistPollMs?: number;
  activeTtlMs?: number;
  rulesetCacheSize?: number;
  requestTimeoutMs?: number;
  startPolling?: boolean;
  fetch?: FetchLike;
  now?: () => number;
  logger?: RuntimeLogger;
}

export interface GetRulesetOptions {
  fallbackToLatest?: boolean;
}

export interface RulePilotClient {
  getRuleset(version: string, options?: GetRulesetOptions): Promise<CompiledRuleset>;
  getActiveRulesetVersion(forceRefresh?: boolean): Promise<string | null>;
  getActiveRulesetVersionFor(
    selector: { rulesetId?: string; rulesetSlug?: string },
    forceRefresh?: boolean,
  ): Promise<string | null>;
  getBlocklist(): Promise<CompiledBlocklist | null>;
  invalidateBlocklist(): Promise<CompiledBlocklist | null>;
  getActivePipelines(forceRefresh?: boolean): Promise<Record<string, PipelineDefinition> | null>;
  getExperimentPipelines(forceRefresh?: boolean): Promise<Record<string, PipelineDefinition> | null>;
  getActiveRankingEndpoints(forceRefresh?: boolean): Promise<DeliveredRankingEndpoint[] | null>;
  getCachedRankingEndpoints(): DeliveredRankingEndpoint[] | null;
  getActiveSuggestConfig(forceRefresh?: boolean): Promise<DeliveredSuggestConfig | null>;
  getCachedSuggestConfig(): DeliveredSuggestConfig | null;
  getActiveQuConfig(forceRefresh?: boolean): Promise<DeliveredQuConfig | null>;
  getCachedQuConfig(): DeliveredQuConfig | null;
  getActiveAiAnswerConfig(forceRefresh?: boolean): Promise<DeliveredAiAnswerConfig | null>;
  getCachedAiAnswerConfig(): DeliveredAiAnswerConfig | null;
  getActivePersonalizationDelivery(forceRefresh?: boolean): Promise<DeliveredPersonalizationConfig | null>;
  getCachedPersonalizationDelivery(): DeliveredPersonalizationConfig | null;
  getBuiltinUserProfile(userIdHash: string): Promise<DeliveredUserProfileResponse | null>;
  getCachedPipelines(): Record<string, PipelineDefinition> | null;
  getCachedExperimentPipelines(): Record<string, PipelineDefinition> | null;
  getCachedActiveRulesetVersion(): string | null;
  getCachedRuleset(version: string): CompiledRuleset | null;
  getCachedBlocklist(): CompiledBlocklist | null;
  start(): void;
  stop(): void;
}

export function createRulePilotClient(options: RulePilotClientOptions): RulePilotClient {
  const baseUrl = options.baseUrl;
  const apiBasePath =
    (options.apiBasePath ?? "/v1/delivery").trim().replace(/\/+$/u, "") || "/v1/delivery";
  const deliveryToken = options.deliveryToken;
  const rulesetId = options.rulesetId;
  const defaultRulesetSlug = options.defaultRulesetSlug;
  const projectId = options.projectId;
  let pipelineProfiles: Record<string, PipelineDefinition> | null = null;
  let pipelineExperimentVersions: Record<string, PipelineDefinition> | null = null;
  let pipelineEtag: string | null = null;
  let pipelineExpiresAt = 0;
  let pipelineInFlight: Promise<Record<string, PipelineDefinition> | null> | null = null;
  let rankingEndpoints: DeliveredRankingEndpoint[] | null = null;
  let rankingEndpointsEtag: string | null = null;
  let rankingEndpointsExpiresAt = 0;
  let rankingEndpointsInFlight: Promise<DeliveredRankingEndpoint[] | null> | null = null;
  let suggestConfig: DeliveredSuggestConfig | null = null;
  let suggestConfigLoaded = false;
  let suggestConfigEtag: string | null = null;
  let suggestConfigExpiresAt = 0;
  let suggestConfigInFlight: Promise<DeliveredSuggestConfig | null> | null = null;
  let quConfig: DeliveredQuConfig | null = null;
  let quConfigLoaded = false;
  let quConfigEtag: string | null = null;
  let quConfigExpiresAt = 0;
  let quConfigInFlight: Promise<DeliveredQuConfig | null> | null = null;
  let aiAnswerConfig: DeliveredAiAnswerConfig | null = null;
  let aiAnswerConfigLoaded = false;
  let aiAnswerConfigEtag: string | null = null;
  let aiAnswerConfigExpiresAt = 0;
  let aiAnswerConfigInFlight: Promise<DeliveredAiAnswerConfig | null> | null = null;
  let personalizationConfig: DeliveredPersonalizationConfig | null = null;
  let personalizationLoaded = false;
  let personalizationEtag: string | null = null;
  let personalizationExpiresAt = 0;
  let personalizationInFlight: Promise<DeliveredPersonalizationConfig | null> | null = null;
  const builtinProfileCache = new Map<string, { response: DeliveredUserProfileResponse; expiresAt: number }>();
  const activePointerBySelector = new Map<
    string,
    { version: string; etag: string | null; expiresAt: number }
  >();
  const blocklistPollMs = options.blocklistPollMs ?? 5_000;
  const activeTtlMs = options.activeTtlMs ?? 60_000;
  const rulesetCacheSize = Math.max(1, options.rulesetCacheSize ?? 32);
  const requestTimeoutMs = options.requestTimeoutMs ?? 1_000;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const logger = options.logger;
  const startPolling = options.startPolling ?? true;

  const rulesetCache = new Map<string, { ruleset: CompiledRuleset; etag: string | null }>();
  let lastRuleset: CompiledRuleset | null = null;
  let blocklist: CompiledBlocklist | null = null;
  let blocklistEtag: string | null = null;
  let blocklistInFlight: Promise<CompiledBlocklist | null> | null = null;
  let activePointer: { version: string; etag: string | null; expiresAt: number } | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const authHeaders: Record<string, string> = {
    authorization: `Bearer ${deliveryToken}`,
    accept: "application/json",
  };

  function cacheRuleset(version: string, ruleset: CompiledRuleset, etag: string | null): void {
    rulesetCache.delete(version);
    rulesetCache.set(version, { ruleset, etag });
    while (rulesetCache.size > rulesetCacheSize) {
      const oldest = rulesetCache.keys().next().value;
      if (oldest === undefined) break;
      rulesetCache.delete(oldest);
    }
    lastRuleset = ruleset;
  }

  async function getRuleset(
    version: string,
    getOptions: GetRulesetOptions = {},
  ): Promise<CompiledRuleset> {
    if (!isValidRulesetVersion(version)) {
      throw new SearchError("INVALID_RULESET_VERSION", `invalid ruleset_version: ${version}`, {
        details: { version },
      });
    }
    const cached = rulesetCache.get(version);
    if (cached) {
      rulesetCache.delete(version);
      rulesetCache.set(version, cached);
      return cached.ruleset;
    }

    try {
      const headers: Record<string, string> = { ...authHeaders };
      const response = await fetchWithTimeout(
        fetchImpl,
        joinUrl(baseUrl, `${apiBasePath}/rulesets/${encodeURIComponent(version)}`),
        { method: "GET", headers },
        requestTimeoutMs,
      );
      if (!response.ok) {
        throw new SearchError("RULESET_UNAVAILABLE", `ruleset ${version} status ${response.status}`, {
          status: response.status,
          retryable: response.status >= 500,
        });
      }
      const ruleset = validateRuleset(await readJson(response, "RULESET_INVALID"), {
        nowMs: now(),
      });
      if (ruleset.ruleset_version !== version) {
        throw new SearchError(
          "RULESET_INVALID",
          `requested ${version} but received ${ruleset.ruleset_version}`,
        );
      }
      cacheRuleset(version, ruleset, response.headers.get("etag"));
      return ruleset;
    } catch (error) {
      if (getOptions.fallbackToLatest && lastRuleset) {
        logger?.warn?.("rulepilot.ruleset_fallback", {
          requested: version,
          using: lastRuleset.ruleset_version,
        });
        return lastRuleset;
      }
      throw error instanceof SearchError
        ? error
        : new SearchError("RULESET_UNAVAILABLE", `ruleset ${version} fetch failed`, {
            cause: error,
            retryable: true,
          });
    }
  }

  async function getActiveRulesetVersion(forceRefresh = false): Promise<string | null> {
    if (!forceRefresh && activePointer && now() < activePointer.expiresAt) {
      return activePointer.version;
    }
    try {
      const headers: Record<string, string> = { ...authHeaders };
      if (activePointer?.etag) headers["if-none-match"] = activePointer.etag;
      const activeSelector = rulesetId
        ? `ruleset_id=${encodeURIComponent(rulesetId)}`
        : defaultRulesetSlug
          ? `ruleset_slug=${encodeURIComponent(defaultRulesetSlug)}`
          : "ruleset_id=rs_main";
      const response = await fetchWithTimeout(
        fetchImpl,
        `${joinUrl(baseUrl, `${apiBasePath}/rulesets/active`)}?${activeSelector}`,
        { method: "GET", headers },
        requestTimeoutMs,
      );
      if (response.status === 304 && activePointer) {
        activePointer.expiresAt = now() + activeTtlMs;
        return activePointer.version;
      }
      if (!response.ok) {
        throw new SearchError("RULESET_POINTER_UNAVAILABLE", `active pointer ${response.status}`, {
          status: response.status,
          retryable: response.status >= 500,
        });
      }
      const parsed = await readJson(response, "RULESET_INVALID");
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        typeof (parsed as { ruleset_version?: unknown }).ruleset_version !== "string"
      ) {
        throw new SearchError("RULESET_INVALID", "active pointer missing ruleset_version");
      }
      const version = (parsed as { ruleset_version: string }).ruleset_version;
      if (!isValidRulesetVersion(version)) {
        throw new SearchError("RULESET_INVALID", `active pointer invalid version: ${version}`);
      }
      activePointer = {
        version,
        etag: response.headers.get("etag"),
        expiresAt: now() + activeTtlMs,
      };
      return version;
    } catch (error) {
      logger?.warn?.("rulepilot.active_pointer_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return activePointer?.version ?? null;
    }
  }

  async function fetchBlocklist(): Promise<CompiledBlocklist | null> {
    try {
      const headers: Record<string, string> = { ...authHeaders };
      if (blocklistEtag) headers["if-none-match"] = blocklistEtag;
      const response = await fetchWithTimeout(
        fetchImpl,
        joinUrl(baseUrl, `${apiBasePath}/blocklist/active`),
        { method: "GET", headers },
        requestTimeoutMs,
      );
      if (response.status === 304 && blocklist) {
        return blocklist;
      }
      if (!response.ok) {
        throw new SearchError("BLOCKLIST_UNAVAILABLE", `blocklist ${response.status}`, {
          status: response.status,
          retryable: response.status >= 500,
        });
      }
      const parsed = validateBlocklist(await readJson(response, "BLOCKLIST_INVALID"));
      if (!isValidBlocklistVersion(parsed.blocklist_version)) {
        throw new SearchError("BLOCKLIST_INVALID", "invalid blocklist version");
      }
      blocklist = parsed;
      blocklistEtag = response.headers.get("etag");
      return blocklist;
    } catch (error) {
      logger?.warn?.("rulepilot.blocklist_failed", {
        error: error instanceof Error ? error.message : String(error),
        retained: blocklist?.blocklist_version ?? null,
      });
      return blocklist;
    }
  }

  function getBlocklist(): Promise<CompiledBlocklist | null> {
    if (blocklistInFlight) return blocklistInFlight;
    return fetchBlocklist();
  }

  function invalidateBlocklist(): Promise<CompiledBlocklist | null> {
    if (blocklistInFlight) return blocklistInFlight;
    blocklistInFlight = fetchBlocklist().finally(() => {
      blocklistInFlight = null;
    });
    return blocklistInFlight;
  }

  async function getActiveRulesetVersionFor(
    selector: { rulesetId?: string; rulesetSlug?: string },
    forceRefresh = false,
  ): Promise<string | null> {
    const queryKey = selector.rulesetId
      ? `ruleset_id=${encodeURIComponent(selector.rulesetId)}`
      : selector.rulesetSlug
        ? `ruleset_slug=${encodeURIComponent(selector.rulesetSlug)}`
        : "ruleset_id=rs_main";
    const cached = activePointerBySelector.get(queryKey) ?? null;
    if (!forceRefresh && cached && now() < cached.expiresAt) {
      return cached.version;
    }
    try {
      const headers: Record<string, string> = { ...authHeaders };
      if (cached?.etag) headers["if-none-match"] = cached.etag;
      const response = await fetchWithTimeout(
        fetchImpl,
        `${joinUrl(baseUrl, `${apiBasePath}/rulesets/active`)}?${queryKey}`,
        { method: "GET", headers },
        requestTimeoutMs,
      );
      if (response.status === 304 && cached) {
        cached.expiresAt = now() + activeTtlMs;
        return cached.version;
      }
      if (!response.ok) {
        throw new SearchError("RULESET_POINTER_UNAVAILABLE", `active pointer ${response.status}`, {
          status: response.status,
          retryable: response.status >= 500,
        });
      }
      const parsed = await readJson(response, "RULESET_INVALID");
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        typeof (parsed as { ruleset_version?: unknown }).ruleset_version !== "string"
      ) {
        throw new SearchError("RULESET_INVALID", "active pointer missing ruleset_version");
      }
      const version = (parsed as { ruleset_version: string }).ruleset_version;
      if (!isValidRulesetVersion(version)) {
        throw new SearchError("RULESET_INVALID", `active pointer invalid version: ${version}`);
      }
      const next = {
        version,
        etag: response.headers.get("etag"),
        expiresAt: now() + activeTtlMs,
      };
      activePointerBySelector.set(queryKey, next);
      return version;
    } catch (error) {
      logger?.warn?.("rulepilot.active_pointer_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return cached?.version ?? null;
    }
  }

  async function fetchActivePipelines(): Promise<Record<string, PipelineDefinition> | null> {
    try {
      const headers: Record<string, string> = { ...authHeaders };
      if (pipelineEtag) headers["if-none-match"] = pipelineEtag;
      const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
      const response = await fetchWithTimeout(
        fetchImpl,
        joinUrl(baseUrl, `${apiBasePath}/pipelines/active`) + query,
        { method: "GET", headers },
        requestTimeoutMs,
      );
      if (response.status === 304 && pipelineProfiles) {
        pipelineExpiresAt = now() + activeTtlMs;
        return pipelineProfiles;
      }
      if (!response.ok) {
        throw new SearchError(
          "PIPELINE_PROFILES_UNAVAILABLE",
          `pipeline profiles ${response.status}`,
          { status: response.status, retryable: response.status >= 500 },
        );
      }
      const parsed = await readJson(response, "PIPELINE_PROFILES_INVALID");
      if (
        !parsed ||
        typeof parsed !== "object" ||
        !Array.isArray((parsed as { profiles?: unknown }).profiles)
      ) {
        throw new SearchError(
          "PIPELINE_PROFILES_INVALID",
          "pipeline delivery payload must contain a profiles array",
        );
      }
      const next: Record<string, PipelineDefinition> = {};
      for (const raw of (parsed as { profiles: unknown[] }).profiles) {
        try {
          const definition = validatePipelineDefinition(raw);
          next[definition.pipeline_id] = definition;
        } catch (error) {
          logger?.warn?.("rulepilot.pipeline_profile_invalid", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const nextExp: Record<string, PipelineDefinition> = {};
      const rawExp = (parsed as { experiment_versions?: unknown }).experiment_versions;
      if (rawExp && typeof rawExp === "object" && !Array.isArray(rawExp)) {
        for (const [key, raw] of Object.entries(rawExp as Record<string, unknown>)) {
          try {
            const definition = validatePipelineDefinition(raw);
            nextExp[key] = definition;
          } catch (error) {
            logger?.warn?.("rulepilot.pipeline_experiment_version_invalid", {
              version: key,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
      pipelineProfiles = next;
      pipelineExperimentVersions = nextExp;
      pipelineEtag = response.headers.get("etag");
      pipelineExpiresAt = now() + activeTtlMs;
      return next;
    } catch (error) {
      logger?.warn?.("rulepilot.pipeline_profiles_failed", {
        error: error instanceof Error ? error.message : String(error),
        retained: pipelineProfiles ? Object.keys(pipelineProfiles) : [],
      });
      return pipelineProfiles;
    }
  }

  function getActivePipelines(
    forceRefresh = false,
  ): Promise<Record<string, PipelineDefinition> | null> {
    if (!forceRefresh && pipelineProfiles !== null && now() < pipelineExpiresAt) {
      return Promise.resolve(pipelineProfiles);
    }
    if (pipelineInFlight) return pipelineInFlight;
    pipelineInFlight = fetchActivePipelines().finally(() => {
      pipelineInFlight = null;
    });
    return pipelineInFlight;
  }

  async function getExperimentPipelines(
    forceRefresh = false,
  ): Promise<Record<string, PipelineDefinition> | null> {
    await getActivePipelines(forceRefresh);
    return pipelineExperimentVersions;
  }

  async function fetchActiveRankingEndpoints(): Promise<DeliveredRankingEndpoint[] | null> {
    try {
      const headers: Record<string, string> = { ...authHeaders };
      if (rankingEndpointsEtag) headers["if-none-match"] = rankingEndpointsEtag;
      const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
      const response = await fetchWithTimeout(
        fetchImpl,
        joinUrl(baseUrl, `${apiBasePath}/ranking/endpoints/active`) + query,
        { method: "GET", headers },
        requestTimeoutMs,
      );
      if (response.status === 304 && rankingEndpoints) {
        rankingEndpointsExpiresAt = now() + activeTtlMs;
        return rankingEndpoints;
      }
      if (!response.ok) {
        if (response.status === 404) {
          rankingEndpointsExpiresAt = now() + activeTtlMs;
          return rankingEndpoints;
        }
        throw new SearchError(
          "RANKING_ENDPOINTS_UNAVAILABLE",
          `ranking endpoints ${response.status}`,
          { status: response.status, retryable: response.status >= 500 },
        );
      }
      const parsed = await readJson(response, "RANKING_ENDPOINTS_INVALID");
      if (
        !parsed ||
        typeof parsed !== "object" ||
        !Array.isArray((parsed as { endpoints?: unknown }).endpoints)
      ) {
        throw new SearchError(
          "RANKING_ENDPOINTS_INVALID",
          "ranking endpoints payload must contain an endpoints array",
        );
      }
      const next: DeliveredRankingEndpoint[] = [];
      for (const raw of (parsed as { endpoints: unknown[] }).endpoints) {
        if (!raw || typeof raw !== "object") continue;
        const entry = raw as Record<string, unknown>;
        if (typeof entry.slug !== "string" || !entry.slug.trim()) continue;
        if (entry.stage_kind !== "rank" && entry.stage_kind !== "rerank") continue;
        if (typeof entry.endpoint_url !== "string" || !entry.endpoint_url.trim()) continue;
        next.push({
          slug: entry.slug.trim(),
          stage_kind: entry.stage_kind,
          provider_mode:
            entry.provider_mode === "verqua_ranker" ||
            entry.provider_mode === "triton_v2" ||
            entry.provider_mode === "cohere_compatible"
              ? entry.provider_mode
              : "external_http",
          endpoint_url: entry.endpoint_url.trim(),
          auth_header: typeof entry.auth_header === "string" ? entry.auth_header : null,
          timeout_ms:
            typeof entry.timeout_ms === "number" && Number.isFinite(entry.timeout_ms)
              ? Math.max(10, Math.trunc(entry.timeout_ms))
              : 150,
          failure_policy: entry.failure_policy === "required" ? "required" : "fail_open",
          feature_fields: Array.isArray(entry.feature_fields)
            ? entry.feature_fields.filter((f): f is string => typeof f === "string" && f.trim() !== "")
            : [],
          supports_personalization: entry.supports_personalization === true,
          profile_fields: Array.isArray(entry.profile_fields)
            ? entry.profile_fields.filter((f): f is string => typeof f === "string" && f.trim() !== "")
            : [],
          ...(entry.transform_config &&
          typeof entry.transform_config === "object" &&
          !Array.isArray(entry.transform_config)
            ? { transform_config: entry.transform_config as Record<string, unknown> }
            : {}),
          model_version: typeof entry.model_version === "string" ? entry.model_version : null,
        });
      }
      rankingEndpoints = next;
      rankingEndpointsEtag = response.headers.get("etag");
      rankingEndpointsExpiresAt = now() + activeTtlMs;
      return next;
    } catch (error) {
      logger?.warn?.("rulepilot.ranking_endpoints_failed", {
        error: error instanceof Error ? error.message : String(error),
        retained: rankingEndpoints ? rankingEndpoints.map((e) => e.slug) : [],
      });
      return rankingEndpoints;
    }
  }

  function getActiveRankingEndpoints(
    forceRefresh = false,
  ): Promise<DeliveredRankingEndpoint[] | null> {
    if (!forceRefresh && rankingEndpoints !== null && now() < rankingEndpointsExpiresAt) {
      return Promise.resolve(rankingEndpoints);
    }
    if (rankingEndpointsInFlight) return rankingEndpointsInFlight;
    rankingEndpointsInFlight = fetchActiveRankingEndpoints().finally(() => {
      rankingEndpointsInFlight = null;
    });
    return rankingEndpointsInFlight;
  }

  async function fetchActiveSuggestConfig(): Promise<DeliveredSuggestConfig | null> {
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${deliveryToken}`,
        accept: "application/json",
      };
      if (suggestConfigEtag) headers["if-none-match"] = suggestConfigEtag;
      const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
      const response = await fetchWithTimeout(
        fetchImpl,
        joinUrl(baseUrl, `${apiBasePath}/suggest/active`) + query,
        { method: "GET", headers },
        requestTimeoutMs,
      );
      if (response.status === 304 && suggestConfigLoaded) {
        suggestConfigExpiresAt = now() + activeTtlMs;
        return suggestConfig;
      }
      if (!response.ok) {
        if (response.status === 404) {
          suggestConfigLoaded = true;
          suggestConfigExpiresAt = now() + activeTtlMs;
          return suggestConfig;
        }
        throw new SearchError(
          "SUGGEST_CONFIG_UNAVAILABLE",
          `suggest config ${response.status}`,
        );
      }
      const payload = (await readJson(response, "SUGGEST_CONFIG_INVALID")) as {
        config?: DeliveredSuggestConfig | null;
      };
      suggestConfig = payload.config ?? null;
      suggestConfigLoaded = true;
      suggestConfigEtag = response.headers.get("etag");
      suggestConfigExpiresAt = now() + activeTtlMs;
      return suggestConfig;
    } catch (error) {
      logger?.warn?.("rulepilot.suggest_config_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return suggestConfig;
    }
  }

  function getActiveSuggestConfig(
    forceRefresh = false,
  ): Promise<DeliveredSuggestConfig | null> {
    if (!forceRefresh && suggestConfigLoaded && now() < suggestConfigExpiresAt) {
      return Promise.resolve(suggestConfig);
    }
    if (suggestConfigInFlight) return suggestConfigInFlight;
    suggestConfigInFlight = fetchActiveSuggestConfig().finally(() => {
      suggestConfigInFlight = null;
    });
    return suggestConfigInFlight;
  }

  async function fetchActiveQuConfig(): Promise<DeliveredQuConfig | null> {
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${deliveryToken}`,
        accept: "application/json",
      };
      if (quConfigEtag) headers["if-none-match"] = quConfigEtag;
      const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
      const response = await fetchWithTimeout(
        fetchImpl,
        joinUrl(baseUrl, `${apiBasePath}/qu/active`) + query,
        { method: "GET", headers },
        requestTimeoutMs,
      );
      if (response.status === 304 && quConfigLoaded) {
        quConfigExpiresAt = now() + activeTtlMs;
        return quConfig;
      }
      if (!response.ok) {
        if (response.status === 404) {
          quConfigLoaded = true;
          quConfigExpiresAt = now() + activeTtlMs;
          return quConfig;
        }
        throw new SearchError("QU_CONFIG_UNAVAILABLE", `qu config ${response.status}`);
      }
      const payload = (await readJson(response, "QU_CONFIG_INVALID")) as {
        config?: DeliveredQuConfig | null;
      };
      quConfig = payload.config ?? null;
      quConfigLoaded = true;
      quConfigEtag = response.headers.get("etag");
      quConfigExpiresAt = now() + activeTtlMs;
      return quConfig;
    } catch (error) {
      logger?.warn?.("rulepilot.qu_config_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return quConfig;
    }
  }

  function getActiveQuConfig(
    forceRefresh = false,
  ): Promise<DeliveredQuConfig | null> {
    if (!forceRefresh && quConfigLoaded && now() < quConfigExpiresAt) {
      return Promise.resolve(quConfig);
    }
    if (quConfigInFlight) return quConfigInFlight;
    quConfigInFlight = fetchActiveQuConfig().finally(() => {
      quConfigInFlight = null;
    });
    return quConfigInFlight;
  }

  async function fetchActiveAiAnswerConfig(): Promise<DeliveredAiAnswerConfig | null> {
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${deliveryToken}`,
        accept: "application/json",
      };
      if (aiAnswerConfigEtag) headers["if-none-match"] = aiAnswerConfigEtag;
      const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
      const response = await fetchWithTimeout(
        fetchImpl,
        joinUrl(baseUrl, `${apiBasePath}/ai-answer`) + query,
        { method: "GET", headers },
        requestTimeoutMs,
      );
      if (response.status === 304 && aiAnswerConfigLoaded) {
        aiAnswerConfigExpiresAt = now() + activeTtlMs;
        return aiAnswerConfig;
      }
      if (!response.ok) {
        if (response.status === 404) {
          aiAnswerConfigLoaded = true;
          aiAnswerConfigExpiresAt = now() + activeTtlMs;
          return aiAnswerConfig;
        }
        throw new SearchError(
          "AI_ANSWER_CONFIG_UNAVAILABLE",
          `ai-answer config ${response.status}`,
        );
      }
      const payload = (await readJson(response, "AI_ANSWER_CONFIG_INVALID")) as {
        config?: DeliveredAiAnswerConfig | null;
      };
      aiAnswerConfig = payload.config ?? null;
      aiAnswerConfigLoaded = true;
      aiAnswerConfigEtag = response.headers.get("etag");
      aiAnswerConfigExpiresAt = now() + activeTtlMs;
      return aiAnswerConfig;
    } catch (error) {
      logger?.warn?.("rulepilot.ai_answer_config_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return aiAnswerConfig;
    }
  }

  function getActiveAiAnswerConfig(
    forceRefresh = false,
  ): Promise<DeliveredAiAnswerConfig | null> {
    if (!forceRefresh && aiAnswerConfigLoaded && now() < aiAnswerConfigExpiresAt) {
      return Promise.resolve(aiAnswerConfig);
    }
    if (aiAnswerConfigInFlight) return aiAnswerConfigInFlight;
    aiAnswerConfigInFlight = fetchActiveAiAnswerConfig().finally(() => {
      aiAnswerConfigInFlight = null;
    });
    return aiAnswerConfigInFlight;
  }

  async function fetchActivePersonalization(): Promise<DeliveredPersonalizationConfig | null> {
    try {
      const headers: Record<string, string> = { ...authHeaders };
      if (personalizationEtag) headers["if-none-match"] = personalizationEtag;
      const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";
      const response = await fetchWithTimeout(
        fetchImpl,
        joinUrl(baseUrl, `${apiBasePath}/personalization/active`) + query,
        { method: "GET", headers },
        requestTimeoutMs,
      );
      if (response.status === 304 && personalizationLoaded) {
        personalizationExpiresAt = now() + activeTtlMs;
        return personalizationConfig;
      }
      if (!response.ok) {
        if (response.status === 404) {
          personalizationLoaded = true;
          personalizationExpiresAt = now() + activeTtlMs;
          return personalizationConfig;
        }
        throw new SearchError("PERSONALIZATION_UNAVAILABLE", `personalization config ${response.status}`);
      }
      const payload = (await readJson(response, "PERSONALIZATION_INVALID")) as {
        config?: DeliveredPersonalizationConfig | null;
      };
      personalizationConfig = payload.config ?? null;
      personalizationLoaded = true;
      personalizationEtag = response.headers.get("etag");
      personalizationExpiresAt = now() + activeTtlMs;
      return personalizationConfig;
    } catch (error) {
      logger?.warn?.("rulepilot.personalization_config_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return personalizationConfig;
    }
  }

  function getActivePersonalizationDelivery(
    forceRefresh = false,
  ): Promise<DeliveredPersonalizationConfig | null> {
    if (!forceRefresh && personalizationLoaded && now() < personalizationExpiresAt) {
      return Promise.resolve(personalizationConfig);
    }
    if (personalizationInFlight) return personalizationInFlight;
    personalizationInFlight = fetchActivePersonalization().finally(() => {
      personalizationInFlight = null;
    });
    return personalizationInFlight;
  }

  async function getBuiltinUserProfile(
    userIdHash: string,
  ): Promise<DeliveredUserProfileResponse | null> {
    if (!userIdHash || !userIdHash.trim()) return null;
    const key = userIdHash.trim();
    const cached = builtinProfileCache.get(key);
    if (cached && cached.expiresAt > now()) return cached.response;
    try {
      const params = new URLSearchParams({ user_id_hash: key });
      if (projectId) params.set("project_id", projectId);
      const response = await fetchWithTimeout(
        fetchImpl,
        `${joinUrl(baseUrl, `${apiBasePath}/personalization/profile`)}?${params.toString()}`,
        { method: "GET", headers: authHeaders },
        Math.min(requestTimeoutMs, 300),
      );
      if (!response.ok) return cached?.response ?? null;
      const parsed = (await readJson(response, "USER_PROFILE_INVALID")) as DeliveredUserProfileResponse;
      if (!parsed || typeof parsed.user_id_hash !== "string") return cached?.response ?? null;
      builtinProfileCache.delete(key);
      builtinProfileCache.set(key, { response: parsed, expiresAt: now() + 10_000 });
      while (builtinProfileCache.size > 500) {
        const oldest = builtinProfileCache.keys().next().value;
        if (oldest === undefined) break;
        builtinProfileCache.delete(oldest);
      }
      return parsed;
    } catch {
      return cached?.response ?? null;
    }
  }

  function start(): void {
    if (stopped || blocklistPollMs <= 0) return;
    void getBlocklist();
    void getActiveAiAnswerConfig();
    pollTimer = setInterval(() => {
      void getBlocklist();
      void getActiveAiAnswerConfig();
    }, blocklistPollMs);
    unrefTimer(pollTimer as unknown as ReturnType<typeof setTimeout>);
  }

  function stop(): void {
    stopped = true;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  if (startPolling) {
    start();
  }

  return {
    getRuleset,
    getActiveRulesetVersion,
    getActiveRulesetVersionFor,
    getBlocklist,
    invalidateBlocklist,
    getActivePipelines,
    getExperimentPipelines,
    getActiveRankingEndpoints,
    getCachedRankingEndpoints: () => rankingEndpoints,
    getActiveSuggestConfig,
    getCachedSuggestConfig: () => suggestConfig,
    getActiveQuConfig,
    getCachedQuConfig: () => quConfig,
    getActiveAiAnswerConfig,
    getCachedAiAnswerConfig: () => aiAnswerConfig,
    getActivePersonalizationDelivery,
    getCachedPersonalizationDelivery: () => personalizationConfig,
    getBuiltinUserProfile,
    getCachedPipelines: () => pipelineProfiles,
    getCachedExperimentPipelines: () => pipelineExperimentVersions,
    getCachedActiveRulesetVersion: () => activePointer?.version ?? null,
    getCachedRuleset: (version) => rulesetCache.get(version)?.ruleset ?? null,
    getCachedBlocklist: () => blocklist,
    start,
    stop,
  };
}
