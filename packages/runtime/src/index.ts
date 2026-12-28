export * from "./types.js";
export { hexToBytes, sha256Hex, normalizeQuery, queryHash } from "@verqua/shared";
export { bucketFor, resolveUnitId, type UnitResolutionInput } from "./bucketing.js";
export { SearchError } from "./errors.js";
export {
  BLOCKLIST_VERSION_PATTERN,
  RULESET_VERSION_PATTERN,
  composeMainWithOverlays,
  isValidBlocklistVersion,
  isValidRulesetVersion,
  itemMatchesFields,
  matchQuery,
  mergeCompiledRulesets,
  ruleMatchesQuery,
  validateBlocklist,
  validateRuleset,
  type BoundRulesetEntry,
} from "./rules.js";
export {
  createSearchLabRuntime,
  generateTraceId,
  type RuntimeOptions,
  type SearchLabRuntime,
} from "./runtime.js";
export {
  createTrafficLabClient,
  type AssignInput,
  type TrafficLabClient,
  type TrafficLabClientOptions,
} from "./clients/trafficlab.js";
export {
  createRulePilotClient,
  type GetRulesetOptions,
  type RulePilotClient,
  type RulePilotClientOptions,
} from "./clients/rulepilot.js";
export {
  createCaseLoopClient,
  type CaseLoopClient,
  type CaseLoopClientOptions,
} from "./clients/caseloop.js";
export {
  executeRuleset,
  sandboxAdapterToSearchAdapter,
  type ExecuteRulesetInput,
  type RuntimeResult,
  type RuntimeWarning,
} from "./sandbox-engine.js";
export {
  DEFAULT_PIPELINE,
  DEFAULT_PIPELINE_ID,
  DEFAULT_PIPELINE_VERSION,
  FUSION_STRATEGIES,
  PARALLEL_GROUP_PATTERN,
  PIPELINE_ID_PATTERN,
  PIPELINE_VERSION_PATTERN,
  PipelineDefinitionError,
  RULE_HOOK_NAMES,
  STAGE_KINDS,
  clonePipelineDefinition,
  normalizePipelineDefinition,
  resolvePipelineForAssignment,
  stageParams,
  validatePipelineDefinition,
  type PipelineResolution,
  type PipelineResolutionWarning,
} from "./pipeline/definition.js";
export {
  RULE_HOOK_FOR_TYPE,
  isBlockedQuery,
  isGloballyBlocked,
  type HookState,
} from "./pipeline/hooks.js";
export { executePipeline } from "./pipeline/engine.js";
export {
  BASELINE_RANK_PROVIDER,
  DEFAULT_BROAD_SCORE_SCALE,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  createAdapterRecallProvider,
  createBroadAdapterRecallProvider,
  createDefaultProviders,
  deriveBroadSubQueries,
  mergeProviderRegistries,
} from "./pipeline/providers.js";
export {
  candidateFromItem,
  candidatesFromAdapterItems,
  cloneSearchItem,
  finalizeCandidates,
  mergeCandidateBatch,
  normalizeAdapterItem,
  round6,
  toCandidateView,
} from "./pipeline/candidate.js";
export type {
  AdMixProvider,
  AdMixProviderInput,
  Candidate,
  CandidateView,
  DeliveredRankingEndpoint,
  FailurePolicy,
  FusionStrategy,
  PipelineBudget,
  PipelineDefinition,
  PipelineRunInput,
  PipelineRunResult,
  PipelineStageDefinition,
  PipelineStageKind,
  PipelineTunableSpec,
  ProviderRegistry,
  RankOrderEntry,
  RankOutput,
  RankProvider,
  RankProviderInput,
  RankingProviderMode,
  RecallProvider,
  RecallProviderInput,
  RecallProviderResult,
  RerankProvider,
  RuleHookName,
  RuntimePipelineConfig,
  StageTrace,
} from "./pipeline/types.js";
export {
  DEFAULT_SUGGEST_LIMIT,
  DEFAULT_SUGGEST_WEIGHTS,
  MAX_SUGGEST_LIMIT,
  buildPinyinKeys,
  callExternalSuggest,
  executeSuggest,
  isAsciiPinyinPrefix,
  isSuggestTermBlocked,
  matchBuiltinSuggest,
  roundSuggestScore,
  type DeliveredSuggestConfig,
  type ExecuteSuggestOptions,
  type ExternalSuggestCallInput,
  type ExternalSuggestCallResult,
  type SuggestItem,
  type SuggestMeta,
  type SuggestPreset,
  type SuggestProviderMode,
  type SuggestRequest,
  type SuggestResponse,
  type SuggestSnapshotEntry,
  type SuggestTransformConfig,
  type SuggestWeights,
} from "./suggest/index.js";
export * from "./ai-answer/index.js";
export type {
  SandboxCompiledRule,
  SandboxCompiledRulesetEnvelope,
  SandboxSearchAdapter,
  SandboxSearchItem,
  SandboxSearchRequest,
  SandboxSearchResponse,
} from "./sandbox-types.js";
export { assertRegexSafe, inspectRegex, type RegexInspection } from "./regex-safety.js";
export {
  decodeCursor,
  encodeCursor,
  type CacheCursorPayload,
  type CursorPayload,
  type SearchAfterCursorPayload,
} from "./pagination/cursor.js";
export {
  DEFAULT_MAX_DEEP_PAGE_OFFSET,
  DEFAULT_SESSION_CACHE_TTL_SEC,
  createInMemorySessionCache,
  type InMemorySessionCacheOptions,
  type SessionCache,
  type SessionCacheEntry,
} from "./pagination/session-cache.js";
export {
  DEFAULT_QU_ENTITY_SETTINGS,
  DEFAULT_QU_TIMEOUT_MS,
  createHttpQuProvider,
  runBuiltinQu,
  type HttpQuProviderConfig,
  type QuProvider,
  type QuProviderInput,
} from "./qu/index.js";
export {
  BLOCKLIST_PUSHDOWN_RULE_ID,
  compilePushdownInstructions,
  hasExternalRankStage,
  type CompiledPushdown,
} from "./pipeline/pushdown.js";

export {
  BUILTIN_LIGHTWEIGHT_PROVIDER_NAME,
  BUILTIN_LIGHTWEIGHT_RERANK_PROVIDER,
  createBuiltinLightweightRerankProvider,
} from "./personalization/rerank.js";
export { resolvePersonalizationConfig } from "./personalization/config.js";
export {
  applyPersonalizationGuard,
  isExactIntentQuery,
  type PersonalizationGuardResult,
} from "./personalization/guard.js";
export {
  createUserProfileResolver,
  type BuiltinProfileData,
  type ResolveUserContextOptions,
  type ResolvedProfileOutcome,
  type UserProfileResolver,
  type UserProfileResolverDeps,
} from "./personalization/profile-resolver.js";
export { filterUserContextForRankingEndpoint } from "./personalization/context-filter.js";
