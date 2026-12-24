import { SearchError } from "../errors.js";
import { validatePipelineDefinition } from "../pipeline/definition.js";
import type { PipelineDefinition } from "../pipeline/types.js";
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

  function start(): void {
    if (stopped || blocklistPollMs <= 0) return;
    void getBlocklist();
    pollTimer = setInterval(() => {
      void getBlocklist();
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
    getCachedPipelines: () => pipelineProfiles,
    getCachedExperimentPipelines: () => pipelineExperimentVersions,
    getCachedActiveRulesetVersion: () => activePointer?.version ?? null,
    getCachedRuleset: (version) => rulesetCache.get(version)?.ruleset ?? null,
    getCachedBlocklist: () => blocklist,
    start,
    stop,
  };
}
