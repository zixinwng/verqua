import type {
  CompiledGlobalBlocklistEnvelope,
  CompiledRulesetEnvelope,
  DeliveredQuConfig,
  ParsedQuery,
} from "@verqua/shared";
import { normalizeQuery, queryHash } from "@verqua/shared";
import type { QuProvider } from "./qu/external.js";
import { DEFAULT_PIPELINE, validatePipelineDefinition } from "./pipeline/definition.js";
import { executePipeline } from "./pipeline/engine.js";
import { isBlockedQuery } from "./pipeline/hooks.js";
import { createDefaultProviders, mergeProviderRegistries } from "./pipeline/providers.js";
import type {
  PipelineDefinition,
  ProviderRegistry,
  StageTrace,
} from "./pipeline/types.js";
import type {
  SandboxCompiledRule,
  SandboxCompiledRulesetEnvelope,
  SandboxSearchAdapter,
  SandboxSearchItem,
  SandboxSearchRequest,
} from "./sandbox-types.js";
import type { SearchAdapter, SearchAdapterItem, SearchItem, SearchWarning } from "./types.js";

export interface RuntimeWarning {
  code: string;
  rule_id?: string;
  item_id?: string;
  detail?: Record<string, unknown>;
}

export interface RuntimeResult {
  items: SandboxSearchItem[];
  total: number;
  policy_blocked: boolean;
  blocklist_version: string;
  ruleset_version: string;
  effective_query: string;
  expanded_queries: string[];
  applied_rule_ids: string[];
  warnings: RuntimeWarning[];
  simulated_mode: "connector_query" | "local_rerank";
  blocked_item_ids: string[];
  pipeline_id: string;
  pipeline_version: string;
  stage_traces: StageTrace[];
  parsed_query?: ParsedQuery | null;
  es_dsl_preview?: Record<string, unknown> | null;
  pushed_down_rule_ids?: string[];
}

export interface ExecuteRulesetInput {
  request: {
    query: string;
    top_k: number;
    offset?: number;
    cursor?: string;
    filters?: Record<string, string[]>;
    user_context?: Record<string, unknown>;
  };
  ruleset: SandboxCompiledRulesetEnvelope;
  blocklist: CompiledGlobalBlocklistEnvelope;
  adapter: SandboxSearchAdapter;
  now: Date;
  pipeline?: PipelineDefinition;
  providers?: ProviderRegistry;
  qu_config?: DeliveredQuConfig | null;
  qu_provider?: QuProvider | null;
  profile_resolver?: import("./personalization/profile-resolver.js").UserProfileResolver;
  profile_resolver_options?: import("./personalization/profile-resolver.js").ResolveUserContextOptions;
}

function mapSandboxWarningCode(code: string): string | null {
  switch (code) {
    case "GLOBAL_BLOCKLIST_OVERRIDES_PIN":
      return "pin_globally_blocked";
    case "PIN_ITEM_NOT_FOUND":
      return "pin_missing";
    case "PIN_POSITION_CLAMPED":
    case "FETCH_BY_IDS_UNSUPPORTED":
    case "FETCH_BY_IDS_FAILED":
      return null;
    default:
      return code;
  }
}

function toRuntimeWarning(warning: SearchWarning): RuntimeWarning | null {
  const code = mapSandboxWarningCode(warning.code);
  if (!code) return null;
  return {
    code,
    ...(warning.rule_id ? { rule_id: warning.rule_id } : {}),
    ...(warning.item_id ? { item_id: warning.item_id } : {}),
  };
}

function sandboxItemToAdapterItem(
  item: SandboxSearchItem,
): SearchAdapterItem {
  return {
    item_id: item.item_id,
    title: item.title,
    score: item.score,
    rank: item.rank,
    category: item.category,
    brand: item.brand,
    shop_id: item.shop_id,
    price: item.price,
    image_url: item.image_url,
    attributes: item.attributes ? { ...item.attributes } : {},
    raw: item.raw ? { ...item.raw } : {},
  };
}

function adapterItemToSandboxItem(
  item: SearchItem | SearchAdapterItem,
  index: number,
): SandboxSearchItem {
  const raw = item as Partial<SearchItem>;
  return {
    item_id: raw.item_id as string,
    title: raw.title ?? (raw.item_id as string),
    score: typeof raw.score === "number" ? raw.score : 0,
    rank: typeof raw.rank === "number" ? raw.rank : index + 1,
    category: raw.category ?? "",
    brand: raw.brand ?? "",
    shop_id: raw.shop_id ?? "",
    price: typeof raw.price === "number" ? raw.price : 0,
    image_url: raw.image_url ?? "",
    attributes: raw.attributes ? { ...raw.attributes } : {},
    raw: raw.raw ? { ...raw.raw } : {},
    ...(raw.source === "ad" ? { source: "ad" as const } : {}),
    ...(raw.sub_scores ? { sub_scores: { ...raw.sub_scores } } : {}),
  };
}

export function sandboxAdapterToSearchAdapter(adapter: SandboxSearchAdapter): SearchAdapter {
  return {
    capabilities: adapter.capabilities,
    async search(request) {
      const response = await adapter.search({
        query: request.query,
        top_k: request.top_k ?? 10,
        offset: request.offset ?? 0,
        filters: (request.filters ?? {}) as Record<string, string[]>,
        boost_clauses: request.boost_clauses ?? [],
        exclude_item_ids: request.exclude_item_ids ?? [],
        ...(request.exclude_filters ? { exclude_filters: request.exclude_filters } : {}),
        ...(request.score_boosts ? { score_boosts: request.score_boosts } : {}),
        ...(request.parsed_query ? { parsed_query: request.parsed_query } : {}),
        user_context: (request.user_context ?? {}) as Record<string, unknown>,
        extra: request.extra ?? {},
      });
      return {
        total: response.total,
        took_ms: response.took_ms,
        items: response.items.map((item) => sandboxItemToAdapterItem(item)),
        ...(response.pushed_down_rule_ids
          ? { pushed_down_rule_ids: response.pushed_down_rule_ids }
          : {}),
        ...(response.dsl_preview ? { dsl_preview: response.dsl_preview } : {}),
        ...(response.warnings ? { warnings: response.warnings } : {}),
      };
    },
    async fetchByIds(ids) {
      if (!adapter.resolveItemIds) return [];
      const resolved = await adapter.resolveItemIds(ids);
      return resolved.map((item) => sandboxItemToAdapterItem(item));
    },
  };
}

export async function executeRuleset(input: ExecuteRulesetInput): Promise<RuntimeResult> {
  const { request, ruleset, blocklist, adapter, now } = input;
  const topK = Math.max(1, Math.trunc(request.top_k));
  const normalized = normalizeQuery(request.query);
  const warnings: SearchWarning[] = [];
  const definition = input.pipeline
    ? validatePipelineDefinition(input.pipeline)
    : DEFAULT_PIPELINE;

  if (isBlockedQuery(blocklist, normalized)) {
    return {
      items: [],
      total: 0,
      policy_blocked: true,
      blocklist_version: blocklist.blocklist_version,
      ruleset_version: ruleset.ruleset_version,
      effective_query: request.query,
      expanded_queries: [],
      applied_rule_ids: [],
      warnings: [],
      simulated_mode: "local_rerank",
      blocked_item_ids: [],
      pipeline_id: definition.pipeline_id,
      pipeline_version: definition.pipeline_version,
      stage_traces: [],
    };
  }

  let effectiveUserContext = request.user_context as import("@verqua/shared").UserContext | undefined;
  let profileStatus: import("@verqua/shared").ProfileResolutionStatus | undefined = effectiveUserContext?.profile ? "hit" : undefined;
  if (input.profile_resolver) {
    try {
      const outcome = await input.profile_resolver.resolve(effectiveUserContext, input.profile_resolver_options);
      if (outcome.user_context) effectiveUserContext = outcome.user_context;
      profileStatus = outcome.profile_status;
    } catch {
      // fail open to caller-supplied user context
    }
  }

  const searchAdapter = sandboxAdapterToSearchAdapter(adapter);
  const providers = mergeProviderRegistries(
    createDefaultProviders(searchAdapter),
    input.providers,
  );
  const applied = new Set<string>();
  const result = await executePipeline({
    definition,
    request: {
      query: request.query,
      ...(request.offset !== undefined ? { offset: request.offset } : {}),
      ...(request.cursor !== undefined ? { cursor: request.cursor } : {}),
      ...(request.filters ? { filters: request.filters } : {}),
      ...(effectiveUserContext ? { user_context: effectiveUserContext } : {}),
    },
    ...(profileStatus ? { profileStatus } : {}),
    providers,
    adapter: searchAdapter,
    top_k: topK,
    normalized_query: normalized,
    trace_id: "sandbox",
    query_hash: queryHash(request.query),
    assignment: null,
    ruleset: ruleset as unknown as CompiledRulesetEnvelope,
    blocklist,
    warnings,
    applied,
    candidate_multiplier: 2,
    candidate_cap: 100,
    upstream_timeout_ms: 800,
    ...(input.qu_config !== undefined ? { qu_config: input.qu_config } : {}),
    ...(input.qu_provider !== undefined ? { qu_provider: input.qu_provider } : {}),
    now: () => now.getTime(),
  });

  const runtimeWarnings = warnings
    .map(toRuntimeWarning)
    .filter((warning): warning is RuntimeWarning => warning !== null);
  for (const rule of ruleset.rules) {
    if (
      rule.type === "fallback" &&
      (rule.payload as { strategy?: unknown }).strategy === "fallback_query" &&
      applied.has(rule.rule_id)
    ) {
      runtimeWarnings.push({ code: "fallback_secondary_recall", rule_id: rule.rule_id });
    }
  }
  const items = result.items.map((item, index) => adapterItemToSandboxItem(item, index));
  const changedQuery = result.effective_query !== request.query;
  return {
    items,
    total: result.total_candidates,
    policy_blocked: false,
    blocklist_version: blocklist.blocklist_version,
    ruleset_version: ruleset.ruleset_version,
    effective_query: result.effective_query,
    expanded_queries: result.expanded_queries,
    applied_rule_ids: [...applied].sort(),
    warnings: runtimeWarnings,
    simulated_mode:
      changedQuery || result.expanded_queries.length > 0
        ? "connector_query"
        : "local_rerank",
    blocked_item_ids: result.blocked_item_ids,
    pipeline_id: result.pipeline_id,
    pipeline_version: result.pipeline_version,
    stage_traces: result.stage_traces,
    ...(result.parsed_query ? { parsed_query: result.parsed_query } : {}),
    ...(result.es_dsl_preview ? { es_dsl_preview: result.es_dsl_preview } : {}),
    pushed_down_rule_ids: result.pushed_down_rule_ids,
  };
}

export type { SandboxCompiledRule };
