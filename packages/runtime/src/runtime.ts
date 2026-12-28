import type { DeliveredQuConfig, PaginationMode, ParsedQuery, ProfileResolutionStatus } from "@verqua/shared";
import type { UserProfileResolver } from "./personalization/profile-resolver.js";
import { normalizeQuery, queryHash } from "./query-hash.js";
import { SearchError } from "./errors.js";
import { decodeCursor, encodeCursor } from "./pagination/cursor.js";
import {
  DEFAULT_MAX_DEEP_PAGE_OFFSET,
  DEFAULT_SESSION_CACHE_TTL_SEC,
  createInMemorySessionCache,
  type SessionCache,
} from "./pagination/session-cache.js";
import { createHttpQuProvider, type QuProvider } from "./qu/external.js";
import {
  composeMainWithOverlays,
  isValidRulesetVersion,
} from "./rules.js";
import {
  createCaseLoopClient,
  type CaseLoopClient,
  type CaseLoopClientOptions,
} from "./clients/caseloop.js";
import {
  createRulePilotClient,
  type RulePilotClient,
  type RulePilotClientOptions,
} from "./clients/rulepilot.js";
import {
  createTrafficLabClient,
  type TrafficLabClient,
  type TrafficLabClientOptions,
} from "./clients/trafficlab.js";
import type {
  CompiledBlocklist,
  CompiledRuleset,
  LocalAssignment,
  RuntimeLogger,
  RuntimeSearchRequest,
  SearchAdapter,
  SearchItem,
  SearchResponse,
  SearchWarning,
  UserContext,
} from "./types.js";
import {
  DEFAULT_PIPELINE,
  DEFAULT_PIPELINE_ID,
  DEFAULT_PIPELINE_VERSION,
  clonePipelineDefinition,
  resolvePipelineForAssignment,
  validatePipelineDefinition,
} from "./pipeline/definition.js";
import { executePipeline } from "./pipeline/engine.js";
import { isBlockedQuery } from "./pipeline/hooks.js";
import {
  createDefaultProviders,
  mergeProviderRegistries,
} from "./pipeline/providers.js";
import type {
  DeliveredRankingEndpoint,
  PipelineDefinition,
  ProviderRegistry,
  RuntimePipelineConfig,
  StageTrace,
} from "./pipeline/types.js";
import { executeSuggest } from "./suggest/index.js";
import type { SuggestRequest, SuggestResponse } from "./suggest/types.js";
import {
  encodeAiAnswerToken,
  evaluateAiAnswerTrigger,
  generateAiAnswer as runGenerateAiAnswer,
  streamAiAnswer as runStreamAiAnswer,
  type AiAnswerGenerateResult,
  type AiAnswerRequest,
  type AiAnswerStreamEvent,
  type DeliveredAiAnswerConfig,
} from "./ai-answer/index.js";

export interface RuntimeOptions {
  adapter: SearchAdapter;
  trafficlab?: TrafficLabClientOptions;
  rulepilot?: RulePilotClientOptions;
  caseloop?: CaseLoopClientOptions;
  candidateMultiplier?: number;
  candidateCap?: number;
  upstreamTimeoutMs?: number;
  now?: () => number;
  logger?: RuntimeLogger;
  pipeline?: RuntimePipelineConfig;
  /** Optional factory to materialize HTTP providers for control-plane synced ranking endpoints. */
  rankingProviderFactory?: (endpoints: DeliveredRankingEndpoint[]) => ProviderRegistry;
  /** Optional Tier 1 pagination session cache (defaults to in-memory LRU+TTL). */
  sessionCache?: SessionCache;
  /** Optional static QU config overriding delivery fetch. */
  quConfig?: DeliveredQuConfig | null;
  /** Optional external QU provider instance. */
  quProvider?: QuProvider | null;
  /** Optional static AI Answer config override (used when running standalone/in tests). */
  aiAnswer?: DeliveredAiAnswerConfig;
  /** Optional user profile resolver for three-tier profile hydration when personalization stages run. */
  profileResolver?: UserProfileResolver;
}

export interface SearchLabRuntime {
  search(request: RuntimeSearchRequest): Promise<SearchResponse>;
  suggest(request: SuggestRequest): Promise<SuggestResponse>;
  streamAiAnswer(request: AiAnswerRequest): AsyncGenerator<AiAnswerStreamEvent, void, void>;
  generateAiAnswer(request: AiAnswerRequest): Promise<AiAnswerGenerateResult>;
  close(): void;
  readonly trafficlab: TrafficLabClient | null;
  readonly rulepilot: RulePilotClient | null;
  readonly caseloop: CaseLoopClient | null;
}

const DEFAULT_TOP_K = 20;
const DEFAULT_MULTIPLIER = 2;
const DEFAULT_CANDIDATE_CAP = 100;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 800;

export function generateTraceId(timestamp = Date.now()): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let value = BigInt(timestamp);
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = Number(value & 0xffn);
    value >>= 8n;
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function normalizeWarning(
  code: string,
  message: string,
  extra: { item_id?: string; rule_id?: string } = {},
): SearchWarning {
  return { code, message, ...extra };
}

function buildProfiles(options: RuntimeOptions): {
  profiles: Record<string, PipelineDefinition>;
  defaultProfileId: string;
} {
  const rawProfiles = options.pipeline?.profiles;
  if (!rawProfiles || Object.keys(rawProfiles).length === 0) {
    return {
      profiles: { [DEFAULT_PIPELINE_ID]: clonePipelineDefinition(DEFAULT_PIPELINE) },
      defaultProfileId: options.pipeline?.defaultProfile ?? DEFAULT_PIPELINE_ID,
    };
  }
  const profiles: Record<string, PipelineDefinition> = {};
  for (const [id, definition] of Object.entries(rawProfiles)) {
    profiles[id] = validatePipelineDefinition(definition);
  }
  const defaultProfileId =
    options.pipeline?.defaultProfile ??
    (profiles[DEFAULT_PIPELINE_ID] ? DEFAULT_PIPELINE_ID : Object.keys(profiles)[0]!);
  return { profiles, defaultProfileId };
}

export function createSearchLabRuntime(options: RuntimeOptions): SearchLabRuntime {
  if (!options || !options.adapter || typeof options.adapter.search !== "function") {
    throw new TypeError("createSearchLabRuntime requires an adapter with a search() method");
  }

  const adapter = options.adapter;
  const now = options.now ?? Date.now;
  const logger = options.logger;
  const candidateMultiplier = options.candidateMultiplier ?? DEFAULT_MULTIPLIER;
  const candidateCap = options.candidateCap ?? DEFAULT_CANDIDATE_CAP;
  const upstreamTimeoutMs = options.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;

  const { profiles, defaultProfileId } = buildProfiles(options);
  const sessionCache = options.sessionCache ?? createInMemorySessionCache({ now });
  const providers: ProviderRegistry = mergeProviderRegistries(
    createDefaultProviders(adapter, upstreamTimeoutMs),
    options.pipeline?.providers,
  );

  const trafficlab = options.trafficlab
    ? createTrafficLabClient({ ...options.trafficlab, logger: options.trafficlab.logger ?? logger })
    : null;
  const rulepilot = options.rulepilot
    ? createRulePilotClient({ ...options.rulepilot, logger: options.rulepilot.logger ?? logger })
    : null;
  const caseloop = options.caseloop
    ? createCaseLoopClient({ ...options.caseloop, logger: options.caseloop.logger ?? logger })
    : null;

  async function assignmentFor(
    request: RuntimeSearchRequest,
    traceId: string,
    hash: string,
  ): Promise<LocalAssignment | null> {
    if (!trafficlab) return null;
    try {
      return await trafficlab.assignForRequest({
        query: request.query,
        queryHash: hash,
        traceId,
        userContext: request.user_context,
      });
    } catch (error) {
      logger?.warn?.("runtime.assignment_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  function collectOverlayVersions(
    request: RuntimeSearchRequest,
    assignment: LocalAssignment | null,
    warnings: SearchWarning[],
  ): string[] {
    const raw: string[] = [];
    if (Array.isArray(request.override_overlay_ruleset_versions)) {
      raw.push(...request.override_overlay_ruleset_versions);
    }
    if (request.override_overlay_ruleset_version) {
      raw.push(request.override_overlay_ruleset_version);
    }
    if (raw.length === 0) {
      if (assignment?.overlay_ruleset_version) {
        raw.push(assignment.overlay_ruleset_version);
      }
      const algParams = assignment?.algorithm_params;
      if (algParams && typeof algParams === "object" && !Array.isArray(algParams)) {
        const record = algParams as Record<string, unknown>;
        if (Array.isArray(record.overlay_ruleset_versions)) {
          for (const entry of record.overlay_ruleset_versions) {
            if (typeof entry === "string" && entry.trim() !== "") raw.push(entry.trim());
          }
        }
        if (
          typeof record.overlay_ruleset_version === "string" &&
          record.overlay_ruleset_version.trim() !== ""
        ) {
          raw.push(record.overlay_ruleset_version.trim());
        }
      }
    }
    const valid: string[] = [];
    const seen = new Set<string>();
    for (const candidate of raw) {
      const ver = candidate.trim();
      if (!ver || seen.has(ver)) continue;
      if (!isValidRulesetVersion(ver)) {
        warnings.push(
          normalizeWarning(
            "INVALID_RULESET_VERSION",
            `overlay ruleset_version is not rp-<slug>-v<seq>: ${ver}`,
          ),
        );
        continue;
      }
      seen.add(ver);
      valid.push(ver);
    }
    return valid;
  }

  async function resolveRuleset(
    request: RuntimeSearchRequest,
    assignment: LocalAssignment | null,
    warnings: SearchWarning[],
  ): Promise<{
    ruleset: CompiledRuleset | null;
    mainVersion: string | null;
    overlayVersions: string[];
  }> {
    if (!rulepilot) {
      return { ruleset: null, mainVersion: null, overlayVersions: [] };
    }

    let overrideVersion: string | null = null;
    if (request.override_ruleset_version) {
      if (isValidRulesetVersion(request.override_ruleset_version)) {
        overrideVersion = request.override_ruleset_version;
      } else {
        warnings.push(
          normalizeWarning(
            "INVALID_RULESET_VERSION",
            `override_ruleset_version is not rp-<slug>-v<seq>: ${request.override_ruleset_version}`,
          ),
        );
        return { ruleset: null, mainVersion: null, overlayVersions: [] };
      }
    }
    if (!overrideVersion && assignment?.ruleset_version) {
      if (isValidRulesetVersion(assignment.ruleset_version)) {
        overrideVersion = assignment.ruleset_version;
      } else {
        warnings.push(
          normalizeWarning(
            "INVALID_RULESET_VERSION",
            `experiment variant ruleset_version is invalid: ${assignment.ruleset_version}`,
          ),
        );
        return { ruleset: null, mainVersion: null, overlayVersions: [] };
      }
    }

    const explicitOverlayVersions = collectOverlayVersions(request, assignment, warnings);
    if (explicitOverlayVersions.length > 0) {
      const mainVersion = overrideVersion ?? (await rulepilot.getActiveRulesetVersion());
      let mainRuleset: CompiledRuleset | null = null;
      if (mainVersion) {
        try {
          mainRuleset = await rulepilot.getRuleset(mainVersion, {
            fallbackToLatest: !overrideVersion,
          });
        } catch (error) {
          const code = error instanceof SearchError ? error.code : "RULESET_UNAVAILABLE";
          warnings.push(
            normalizeWarning(
              code === "RULESET_INVALID" || code === "RULE_CONFLICT"
                ? "RULESET_INVALID"
                : "RULESET_UNAVAILABLE",
              `ruleset ${mainVersion} could not be used: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
          logger?.warn?.("runtime.ruleset_skipped", { version: mainVersion, code });
        }
      }
      const overlays: CompiledRuleset[] = [];
      for (const ovVersion of explicitOverlayVersions) {
        if (mainRuleset && ovVersion === mainRuleset.ruleset_version) continue;
        try {
          const loaded = await rulepilot.getRuleset(ovVersion, { fallbackToLatest: false });
          overlays.push(loaded);
        } catch (error) {
          const code = error instanceof SearchError ? error.code : "RULESET_UNAVAILABLE";
          warnings.push(
            normalizeWarning(
              code === "RULESET_INVALID" || code === "RULE_CONFLICT"
                ? "RULESET_INVALID"
                : "RULESET_UNAVAILABLE",
              `overlay ruleset ${ovVersion} could not be used: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
          logger?.warn?.("runtime.overlay_ruleset_skipped", { version: ovVersion, code });
        }
      }
      const composed = composeMainWithOverlays(mainRuleset, overlays);
      return {
        ruleset: composed,
        mainVersion: mainRuleset?.ruleset_version ?? null,
        overlayVersions: overlays.map((ov) => ov.ruleset_version),
      };
    }

    let version = overrideVersion;
    if (!version) {
      version = await rulepilot.getActiveRulesetVersion();
    }
    if (!version) {
      return { ruleset: null, mainVersion: null, overlayVersions: [] };
    }

    let loaded: CompiledRuleset;
    try {
      loaded = await rulepilot.getRuleset(version, { fallbackToLatest: true });
    } catch (error) {
      const code = error instanceof SearchError ? error.code : "RULESET_UNAVAILABLE";
      warnings.push(
        normalizeWarning(
          code === "RULESET_INVALID" || code === "RULE_CONFLICT"
            ? "RULESET_INVALID"
            : "RULESET_UNAVAILABLE",
          `ruleset ${version} could not be used: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      logger?.warn?.("runtime.ruleset_skipped", { version, code });
      return { ruleset: null, mainVersion: null, overlayVersions: [] };
    }

    if (loaded.ruleset_kind === "overlay") {
      const activeMainVersion = await rulepilot.getActiveRulesetVersion();
      if (activeMainVersion && activeMainVersion !== loaded.ruleset_version) {
        try {
          const activeMain = await rulepilot.getRuleset(activeMainVersion, {
            fallbackToLatest: false,
          });
          if (activeMain.ruleset_id !== loaded.ruleset_id) {
            const composed = composeMainWithOverlays(activeMain, [loaded]);
            return {
              ruleset: composed,
              mainVersion: activeMain.ruleset_version,
              overlayVersions: [loaded.ruleset_version],
            };
          }
        } catch (error) {
          logger?.warn?.("runtime.active_main_unavailable", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return {
        ruleset: loaded,
        mainVersion: null,
        overlayVersions: [loaded.ruleset_version],
      };
    }

    return {
      ruleset: loaded,
      mainVersion: loaded.ruleset_version,
      overlayVersions: [],
    };
  }

  async function search(request: RuntimeSearchRequest): Promise<SearchResponse> {
    if (!request || typeof request.query !== "string") {
      throw new SearchError("INVALID_REQUEST", "search request requires a string query");
    }
    const startedAt = now();
    const traceId = request.trace_id || generateTraceId(now());
    const normalizedQuery = normalizeQuery(request.query);
    const hash = queryHash(request.query);
    const warnings: SearchWarning[] = [];
    const applied = new Set<string>();
    const topK = Math.max(1, Number.isInteger(request.top_k) ? (request.top_k as number) : DEFAULT_TOP_K);

    const assignment = await assignmentFor(request, traceId, hash);
    let deliveredPipelines: Record<string, PipelineDefinition> | null = null;
    let experimentPipelines: Record<string, PipelineDefinition> | null = null;
    let effectiveProviders: ProviderRegistry = providers;
    if (rulepilot) {
      try {
        deliveredPipelines = await rulepilot.getActivePipelines();
        experimentPipelines = rulepilot.getCachedExperimentPipelines();
      } catch (error) {
        logger?.warn?.("runtime.pipeline_profiles_unavailable", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (options.rankingProviderFactory) {
        try {
          const syncedEndpoints = await rulepilot.getActiveRankingEndpoints();
          if (syncedEndpoints && syncedEndpoints.length > 0) {
            const dynamicProviders = options.rankingProviderFactory(syncedEndpoints);
            effectiveProviders = mergeProviderRegistries(providers, dynamicProviders);
          }
        } catch (error) {
          logger?.warn?.("runtime.ranking_endpoints_unavailable", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    const effectiveProfiles = deliveredPipelines
      ? { ...profiles, ...deliveredPipelines }
      : profiles;
    const pipelineResolution = resolvePipelineForAssignment(
      effectiveProfiles,
      defaultProfileId,
      assignment?.algorithm_params,
      experimentPipelines,
    );
    for (const warning of pipelineResolution.warnings) {
      warnings.push(normalizeWarning(warning.code, warning.message));
    }
    const hasPersonalizationStage = pipelineResolution.definition.stages.some(
      (s) =>
        s.kind === "rerank" &&
        (s.provider === "builtin_lightweight" ||
          (s.config &&
            typeof s.config.personalization_mode === "string" &&
            s.config.personalization_mode !== "off")),
    );
    let effectiveSearchRequest: RuntimeSearchRequest = request;
    let profileStatus: ProfileResolutionStatus | undefined;
    if (hasPersonalizationStage) {
      if (options.profileResolver) {
        try {
          const outcome = await options.profileResolver.resolve(request.user_context);
          if (outcome.user_context) {
            effectiveSearchRequest = { ...request, user_context: outcome.user_context };
          }
          profileStatus = outcome.profile_status;
        } catch (error) {
          logger?.warn?.("runtime.profile_resolve_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
          profileStatus = request.user_context?.profile ? "hit" : "miss";
        }
      } else {
        profileStatus = request.user_context?.profile ? "hit" : "miss";
      }
    }

    let blocklist: CompiledBlocklist | null = null;
    let activeQuConfig: DeliveredQuConfig | null = options.quConfig ?? null;
    if (rulepilot) {
      try {
        blocklist = await rulepilot.getBlocklist();
      } catch (error) {
        logger?.warn?.("runtime.blocklist_unavailable", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (!activeQuConfig) {
        try {
          activeQuConfig = await rulepilot.getActiveQuConfig();
        } catch (error) {
          logger?.warn?.("runtime.qu_config_unavailable", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    const blocklistVersion = blocklist?.blocklist_version ?? null;
    const effectiveQuProvider: QuProvider | null =
      options.quProvider ??
      (activeQuConfig?.enabled &&
      (activeQuConfig.mode === "external" || activeQuConfig.mode === "hybrid") &&
      activeQuConfig.external_endpoint_url
        ? createHttpQuProvider({
            endpoint_url: activeQuConfig.external_endpoint_url,
            auth_header: activeQuConfig.auth_header ?? null,
            timeout_ms: activeQuConfig.timeout_ms,
            ...(options.rulepilot?.fetch ? { fetch: options.rulepilot.fetch } : {}),
          })
        : null);

    let policyBlocked = false;
    let ruleset: CompiledRuleset | null = null;
    let mainRulesetVersion: string | null = null;
    let overlayRulesetVersions: string[] = [];
    let expandedQueries: string[] = [];
    let items: SearchItem[] = [];
    let stageTraces: StageTrace[] = [];
    let nextCursor: string | null = null;
    let hasMore = false;
    let paginationMode: PaginationMode =
      !request.cursor && (request.offset ?? 0) > 0 ? "offset_legacy" : "rank_window_cache";
    let parsedQuery: ParsedQuery | null = null;
    let esDslPreview: Record<string, unknown> | null = null;
    const supportsCursor = adapter.capabilities?.cursor_pagination === true;
    const cacheTtlSec =
      pipelineResolution.definition.budget?.session_cache_ttl_sec ??
      DEFAULT_SESSION_CACHE_TTL_SEC;
    const maxDeepPageOffset =
      pipelineResolution.definition.budget?.max_deep_page_offset ??
      DEFAULT_MAX_DEEP_PAGE_OFFSET;

    if (blocklist && isBlockedQuery(blocklist, normalizedQuery)) {
      policyBlocked = true;
    } else {
      const resolvedRuleset = await resolveRuleset(request, assignment, warnings);
      ruleset = resolvedRuleset.ruleset;
      mainRulesetVersion = resolvedRuleset.mainVersion;
      overlayRulesetVersions = resolvedRuleset.overlayVersions;

      const decodedCursor = request.cursor ? decodeCursor(request.cursor) : null;
      let handledFromCache = false;

      if (decodedCursor?.mode === "cache") {
        paginationMode = "rank_window_cache";
        const cached = await sessionCache.get(decodedCursor.session_key);
        if (cached && decodedCursor.next_offset < cached.items.length) {
          const sliceStart = decodedCursor.next_offset;
          const sliceEnd = sliceStart + topK;
          items = cached.items.slice(sliceStart, sliceEnd).map((item, idx) => ({
            ...item,
            rank: sliceStart + idx + 1,
          }));
          expandedQueries = [...cached.expanded_queries];
          parsedQuery = cached.parsed_query ?? null;
          esDslPreview = cached.es_dsl_preview ?? null;
          if (sliceEnd < cached.items.length) {
            hasMore = true;
            nextCursor = encodeCursor({
              v: 1,
              mode: "cache",
              session_key: decodedCursor.session_key,
              next_offset: sliceEnd,
              query_hash: hash,
              ...(cached.es_sort_values ? { sort_values: cached.es_sort_values } : {}),
              ...(cached.pit_id ? { pit_id: cached.pit_id } : {}),
            });
          } else if (
            supportsCursor &&
            cached.es_sort_values &&
            cached.total > cached.items.length &&
            sliceEnd < maxDeepPageOffset
          ) {
            hasMore = true;
            nextCursor = encodeCursor({
              v: 1,
              mode: "search_after",
              sort_values: cached.es_sort_values,
              ...(cached.pit_id ? { pit_id: cached.pit_id } : {}),
              offset: sliceEnd,
              query_hash: hash,
              seen_ids: cached.items.slice(0, 200).map((it) => it.item_id),
            });
          } else {
            hasMore = false;
            nextCursor = null;
          }
          handledFromCache = true;
        } else if (decodedCursor.sort_values && supportsCursor) {
          // Graceful cache-miss degradation to search_after cursor
          paginationMode = "cursor_deep_page";
          if (decodedCursor.next_offset >= maxDeepPageOffset) {
            items = [];
            hasMore = false;
            nextCursor = null;
            handledFromCache = true;
          } else {
            const deepResult = await executePipeline({
              definition: pipelineResolution.definition,
              request: effectiveSearchRequest,
              ...(profileStatus ? { profileStatus } : {}),
              providers: effectiveProviders,
              adapter,
              top_k: topK,
              normalized_query: normalizedQuery,
              trace_id: traceId,
              query_hash: hash,
              assignment,
              ruleset,
              blocklist,
              warnings,
              applied,
              candidate_multiplier: candidateMultiplier,
              candidate_cap: candidateCap,
              upstream_timeout_ms: upstreamTimeoutMs,
              qu_config: activeQuConfig,
              qu_provider: effectiveQuProvider,
              deep_page: true,
              search_after: decodedCursor.sort_values,
              ...(decodedCursor.pit_id ? { pit_id: decodedCursor.pit_id } : {}),
              cursor_pagination: true,
              now,
              logger,
            });
            items = deepResult.items.map((item, idx) => ({
              ...item,
              rank: decodedCursor.next_offset + idx + 1,
            }));
            expandedQueries = deepResult.expanded_queries;
            stageTraces = deepResult.stage_traces;
            parsedQuery = deepResult.parsed_query ?? null;
            esDslPreview = deepResult.es_dsl_preview ?? null;
            const nextOffset = decodedCursor.next_offset + items.length;
            if (
              items.length > 0 &&
              deepResult.es_sort_values &&
              nextOffset < maxDeepPageOffset &&
              nextOffset < deepResult.upstream_total
            ) {
              hasMore = true;
              nextCursor = encodeCursor({
                v: 1,
                mode: "search_after",
                sort_values: deepResult.es_sort_values,
                ...(deepResult.pit_id ? { pit_id: deepResult.pit_id } : {}),
                offset: nextOffset,
                query_hash: hash,
              });
            }
            handledFromCache = true;
          }
        }
      } else if (decodedCursor?.mode === "search_after") {
        paginationMode = "cursor_deep_page";
        if (decodedCursor.offset >= maxDeepPageOffset) {
          items = [];
          hasMore = false;
          nextCursor = null;
          handledFromCache = true;
        } else {
          const deepResult = await executePipeline({
            definition: pipelineResolution.definition,
            request: effectiveSearchRequest,
            ...(profileStatus ? { profileStatus } : {}),
            providers: effectiveProviders,
            adapter,
            top_k: topK,
            normalized_query: normalizedQuery,
            trace_id: traceId,
            query_hash: hash,
            assignment,
            ruleset,
            blocklist,
            warnings,
            applied,
            candidate_multiplier: candidateMultiplier,
            candidate_cap: candidateCap,
            upstream_timeout_ms: upstreamTimeoutMs,
            qu_config: activeQuConfig,
            qu_provider: effectiveQuProvider,
            deep_page: true,
            search_after: decodedCursor.sort_values,
            ...(decodedCursor.pit_id ? { pit_id: decodedCursor.pit_id } : {}),
            ...(decodedCursor.seen_ids ? { seen_ids: decodedCursor.seen_ids } : {}),
            cursor_pagination: true,
            now,
            logger,
          });
          items = deepResult.items.map((item, idx) => ({
            ...item,
            rank: decodedCursor.offset + idx + 1,
          }));
          expandedQueries = deepResult.expanded_queries;
          stageTraces = deepResult.stage_traces;
          parsedQuery = deepResult.parsed_query ?? null;
          esDslPreview = deepResult.es_dsl_preview ?? null;
          const nextOffset = decodedCursor.offset + items.length;
          if (
            items.length > 0 &&
            deepResult.es_sort_values &&
            nextOffset < maxDeepPageOffset &&
            nextOffset < deepResult.upstream_total
          ) {
            hasMore = true;
            nextCursor = encodeCursor({
              v: 1,
              mode: "search_after",
              sort_values: deepResult.es_sort_values,
              ...(deepResult.pit_id ? { pit_id: deepResult.pit_id } : {}),
              offset: nextOffset,
              query_hash: hash,
              ...(decodedCursor.seen_ids ? { seen_ids: decodedCursor.seen_ids } : {}),
            });
          }
          handledFromCache = true;
        }
      }

      if (!handledFromCache) {
        const isLegacyOffset = !request.cursor && (request.offset ?? 0) > 0;
        const missedCacheOffset =
          decodedCursor?.mode === "cache" ? decodedCursor.next_offset : 0;
        const effectiveTopK =
          missedCacheOffset > 0 ? missedCacheOffset + topK : topK;
        const result = await executePipeline({
          definition: pipelineResolution.definition,
          request:
            missedCacheOffset > 0
              ? { ...effectiveSearchRequest, cursor: undefined, offset: 0 }
              : effectiveSearchRequest,
          ...(profileStatus ? { profileStatus } : {}),
          providers: effectiveProviders,
          adapter,
          top_k: effectiveTopK,
          normalized_query: normalizedQuery,
          trace_id: traceId,
          query_hash: hash,
          assignment,
          ruleset,
          blocklist,
          warnings,
          applied,
          candidate_multiplier: candidateMultiplier,
          candidate_cap:
            missedCacheOffset > 0
              ? Math.max(candidateCap, effectiveTopK)
              : candidateCap,
          upstream_timeout_ms: upstreamTimeoutMs,
          qu_config: activeQuConfig,
          qu_provider: effectiveQuProvider,
          cursor_pagination: !isLegacyOffset && supportsCursor,
          now,
          logger,
        });
        expandedQueries = result.expanded_queries;
        stageTraces = result.stage_traces;
        parsedQuery = result.parsed_query ?? null;
        esDslPreview = result.es_dsl_preview ?? null;

        if (isLegacyOffset) {
          items = result.items;
          paginationMode = "offset_legacy";
          hasMore = (request.offset ?? 0) + items.length < result.upstream_total;
          nextCursor = null;
        } else {
          paginationMode = "rank_window_cache";
          const sessionKey =
            request.session_id && request.session_id.trim().length > 0
              ? `${request.session_id.trim()}:${hash}:${traceId}`
              : `${hash}:${traceId}`;
          if (result.all_candidates.length > 0) {
            await sessionCache.set(
              sessionKey,
              {
                items: result.all_candidates,
                total: result.upstream_total,
                ...(result.es_sort_values ? { es_sort_values: result.es_sort_values } : {}),
                ...(result.pit_id ? { pit_id: result.pit_id } : {}),
                effective_query: result.effective_query,
                expanded_queries: [...result.expanded_queries],
                ruleset_version: ruleset?.ruleset_version ?? null,
                blocklist_version: blocklistVersion,
                pipeline_id: pipelineResolution.profile_id,
                pipeline_version: pipelineResolution.effective_version,
                parsed_query: parsedQuery,
                es_dsl_preview: esDslPreview,
                created_at_ms: now(),
              },
              cacheTtlSec,
            );
          }
          const sliceStart = missedCacheOffset;
          const sliceEnd = sliceStart + topK;
          items =
            sliceStart > 0
              ? result.all_candidates.slice(sliceStart, sliceEnd).map((item, idx) => ({
                  ...item,
                  rank: sliceStart + idx + 1,
                }))
              : result.items;
          if (result.all_candidates.length > sliceEnd) {
            hasMore = true;
            nextCursor = encodeCursor({
              v: 1,
              mode: "cache",
              session_key: sessionKey,
              next_offset: sliceEnd,
              query_hash: hash,
              ...(result.es_sort_values ? { sort_values: result.es_sort_values } : {}),
              ...(result.pit_id ? { pit_id: result.pit_id } : {}),
            });
          } else if (
            supportsCursor &&
            result.es_sort_values &&
            result.upstream_total > sliceEnd &&
            sliceEnd < maxDeepPageOffset
          ) {
            hasMore = true;
            nextCursor = encodeCursor({
              v: 1,
              mode: "search_after",
              sort_values: result.es_sort_values,
              ...(result.pit_id ? { pit_id: result.pit_id } : {}),
              offset: sliceEnd,
              query_hash: hash,
              seen_ids: result.all_candidates.slice(0, 200).map((it) => it.item_id),
            });
          } else {
            hasMore = false;
            nextCursor = null;
          }
        }
      }
    }

    const tookMs = Math.max(0, now() - startedAt);
    const aiAnswerConfig = options.aiAnswer ?? rulepilot?.getCachedAiAnswerConfig() ?? null;
    let aiAnswerTicket: import("./ai-answer/types.js").AiAnswerTicket | undefined;
    if (aiAnswerConfig?.enabled && aiAnswerConfig.profile?.enabled && !policyBlocked) {
      const algParams =
        assignment?.algorithm_params &&
        typeof assignment.algorithm_params === "object" &&
        !Array.isArray(assignment.algorithm_params)
          ? (assignment.algorithm_params as Record<string, unknown>)
          : null;
      const variantAiVersion =
        typeof algParams?.ai_answer_version === "string" &&
        algParams.ai_answer_version.trim().length > 0
          ? algParams.ai_answer_version.trim()
          : null;
      const variantSnapshot =
        variantAiVersion && aiAnswerConfig.versions?.[variantAiVersion]
          ? aiAnswerConfig.versions[variantAiVersion]
          : null;
      const effectivePromptVersion =
        variantSnapshot?.version ??
        variantAiVersion ??
        aiAnswerConfig.profile.active_version ??
        null;
      const effectivePolicy = variantSnapshot?.trigger_policy
        ? { ...aiAnswerConfig.profile.trigger_policy, ...variantSnapshot.trigger_policy }
        : aiAnswerConfig.profile.trigger_policy;
      const hasExternalKnowledgeSource = (aiAnswerConfig.knowledge_sources ?? []).some(
        (src) =>
          src.enabled &&
          (src.source_type === "external_http_retriever" ||
            src.source_type === "structured_tool_source"),
      );
      const evaluated = evaluateAiAnswerTrigger({
        query: request.query,
        policy: effectivePolicy,
        enabled: aiAnswerConfig.profile.enabled,
        ...(hasExternalKnowledgeSource ? {} : { serpItems: items }),
        profileSlug: aiAnswerConfig.profile.slug,
        promptVersion: effectivePromptVersion,
        experimentVariant: assignment?.variant_key ?? null,
        routingKey: assignment?.unit_id ?? hash,
        usageToday: aiAnswerConfig.usage_today,
        qpsScopeKey: `${aiAnswerConfig.profile.slug}`,
        nowMs: now(),
      });
      if (evaluated.eligible) {
        const answerToken = encodeAiAnswerToken({
          query: request.query,
          trace_id: traceId,
          profile_slug: aiAnswerConfig.profile.slug,
          prompt_version: effectivePromptVersion,
          experiment_id: assignment?.experiment_id ?? null,
          variant_key: assignment?.variant_key ?? null,
          trigger_reason: evaluated.trigger_reason,
          serp_items_compact: items.slice(0, 8).map((item) => ({
            item_id: item.item_id,
            title: item.title,
            score: item.score,
            category: item.category,
            brand: item.brand,
            price: item.price,
            attributes: item.attributes,
          })),
          issued_at: now(),
        });
        aiAnswerTicket = { ...evaluated, answer_token: answerToken };
      } else {
        aiAnswerTicket = evaluated;
      }
    }

    const meta = {
      trace_id: traceId,
      query_hash: hash,
      experiment_id: assignment?.experiment_id ?? null,
      variant_key: assignment?.variant_key ?? null,
      ruleset_version: ruleset?.ruleset_version ?? null,
      main_ruleset_version: mainRulesetVersion,
      overlay_ruleset_versions: overlayRulesetVersions,
      blocklist_version: blocklistVersion,
      policy_blocked: policyBlocked,
      applied_rules_count: applied.size,
      warnings,
      expanded_queries: expandedQueries,
      pipeline_id: pipelineResolution.profile_id,
      pipeline_version: pipelineResolution.effective_version,
      stage_traces: stageTraces,
      next_cursor: nextCursor,
      has_more: hasMore,
      pagination_mode: paginationMode,
      ...(parsedQuery ? { parsed_query: parsedQuery } : {}),
      ...(esDslPreview ? { es_dsl_preview: esDslPreview } : {}),
      ...(aiAnswerTicket ? { ai_answer: aiAnswerTicket } : {}),
    };

    if (trafficlab) {
      const baseEvent = {
        experiment_id: meta.experiment_id,
        variant_key: meta.variant_key,
        unit_id: assignment?.unit_id ?? null,
        config_version: assignment?.config_version ?? null,
        ruleset_version: meta.ruleset_version,
        query_hash: hash,
        trace_id: traceId,
      };
      const exposureProps: Record<string, unknown> = {
        ...(profileStatus ? { profile_status: profileStatus } : {}),
        ...(effectiveSearchRequest.user_context?.cohort
          ? { cohort: effectiveSearchRequest.user_context.cohort }
          : effectiveSearchRequest.user_context?.profile?.cohort
            ? { cohort: effectiveSearchRequest.user_context.profile.cohort }
            : {}),
      };
      trafficlab.trackEvent({
        ...baseEvent,
        event: "exposure",
        result_count: items.length,
        took_ms: tookMs,
        ...(Object.keys(exposureProps).length > 0 ? { props: exposureProps } : {}),
      });
      if (items.length === 0 && !policyBlocked) {
        trafficlab.trackEvent({
          ...baseEvent,
          event: "zero_result",
          result_count: 0,
          took_ms: tookMs,
          policy_blocked: false,
        });
      }
    }

    if (caseloop && items.length === 0 && !policyBlocked) {
      caseloop.report({
        query: request.query,
        query_hash: hash,
        trace_id: traceId,
        experiment_id: meta.experiment_id,
        variant_key: meta.variant_key,
        ruleset_version: meta.ruleset_version,
      });
    }

    return {
      total: items.length,
      took_ms: tookMs,
      items,
      meta,
    };
  }

  async function suggest(request: SuggestRequest): Promise<SuggestResponse> {
    const config = rulepilot ? await rulepilot.getActiveSuggestConfig() : null;
    const blocklist = rulepilot
      ? rulepilot.getCachedBlocklist() ?? (await rulepilot.getBlocklist())
      : null;
    return executeSuggest(config, request, blocklist, {
      ...(options.rulepilot?.fetch ? { fetch: options.rulepilot.fetch } : {}),
      ...(options.now ? { now: options.now } : {}),
    });
  }

  async function* streamAiAnswer(
    request: AiAnswerRequest,
  ): AsyncGenerator<AiAnswerStreamEvent, void, void> {
    const config =
      request.config_override ??
      options.aiAnswer ??
      (rulepilot ? await rulepilot.getActiveAiAnswerConfig() : null);
    yield* runStreamAiAnswer(config, {
      ...request,
      ...(options.rulepilot?.fetch && !request.fetchImpl
        ? { fetchImpl: options.rulepilot.fetch }
        : {}),
      ...(options.now && !request.now ? { now: options.now } : {}),
    });
  }

  async function generateAiAnswer(
    request: AiAnswerRequest,
  ): Promise<AiAnswerGenerateResult> {
    const config =
      request.config_override ??
      options.aiAnswer ??
      (rulepilot ? await rulepilot.getActiveAiAnswerConfig() : null);
    return runGenerateAiAnswer(config, {
      ...request,
      ...(options.rulepilot?.fetch && !request.fetchImpl
        ? { fetchImpl: options.rulepilot.fetch }
        : {}),
      ...(options.now && !request.now ? { now: options.now } : {}),
    });
  }

  function close(): void {
    trafficlab?.stop();
    rulepilot?.stop();
    caseloop?.stop();
  }

  return {
    search,
    suggest,
    streamAiAnswer,
    generateAiAnswer,
    close,
    trafficlab,
    rulepilot,
    caseloop,
  };
}

export type { UserContext };
// Keep default version exported for diagnostics/back-compat type surface checks.
export { DEFAULT_PIPELINE_VERSION };
