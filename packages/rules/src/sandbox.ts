import { ProjectAdapterError } from "@verqua/platform";
import { createDemoAdapter } from "@verqua/adapters";
import { applyPersonalizationToPipeline } from "./sandbox-personalization.js";
import {
  executeRuleset,
  type PipelineDefinition,
  type ProviderRegistry,
  type RuntimeResult,
  type SandboxCompiledRulesetEnvelope,
  type SandboxSearchAdapter,
  type SandboxSearchItem,
  type SearchAdapter,
  type SearchAdapterItem,
} from "@verqua/runtime";
import type {
  CompiledGlobalBlocklistEnvelope,
  CompiledRulesetEnvelope,
  DeliveredQuConfig,
} from "@verqua/shared";
import { RulesError } from "./errors.js";
import { resolveRulesProject, rulesNow, type RulesRuntime } from "./model.js";
import type { RuleSource } from "./rules/compiler.js";
import { compileRuleset } from "./rules/compiler.js";
import { detectConflicts, type ConflictSummary } from "./rules/conflicts.js";
import { emptyBlocklistEnvelope } from "./rules/blocklist.js";
import { getActiveBlocklistEnvelope } from "./rulesets.js";
import { buildSerpDiff, type SerpQueryDiff } from "./serp-diff.js";

function toSandboxItem(item: SearchAdapterItem, index: number): SandboxSearchItem {
  return {
    item_id: item.item_id,
    title: item.title ?? "",
    score: typeof item.score === "number" ? item.score : 0,
    rank: typeof item.rank === "number" ? item.rank : index + 1,
    category: item.category ?? "",
    brand: item.brand ?? "",
    shop_id: item.shop_id ?? "",
    price: typeof item.price === "number" ? item.price : 0,
    image_url: item.image_url ?? "",
    attributes: item.attributes ? { ...item.attributes } : {},
    raw: item.raw ? { ...item.raw } : {},
  };
}

export function toSandboxAdapter(adapter: SearchAdapter): SandboxSearchAdapter {
  return {
    ...(adapter.capabilities ? { capabilities: adapter.capabilities } : {}),
    async search(request) {
      const response = await adapter.search({
        query: request.query,
        top_k: request.top_k,
        offset: request.offset,
        filters: request.filters,
        boost_clauses: request.boost_clauses,
        exclude_item_ids: request.exclude_item_ids,
        ...(request.exclude_filters ? { exclude_filters: request.exclude_filters } : {}),
        ...(request.score_boosts ? { score_boosts: request.score_boosts } : {}),
        ...(request.parsed_query ? { parsed_query: request.parsed_query } : {}),
        user_context: request.user_context,
        extra: request.extra,
      });
      return {
        total: response.total,
        took_ms: response.took_ms,
        items: response.items.map((item, index) => toSandboxItem(item, index)),
        ...(response.pushed_down_rule_ids
          ? { pushed_down_rule_ids: response.pushed_down_rule_ids }
          : {}),
        ...(response.dsl_preview ? { dsl_preview: response.dsl_preview } : {}),
        ...(response.warnings ? { warnings: response.warnings } : {}),
      };
    },
    async resolveItemIds(ids) {
      if (!adapter.fetchByIds) return [];
      const items = await adapter.fetchByIds(ids);
      return items.map((item, index) => toSandboxItem(item, index));
    },
  };
}

export interface AppliedRulesetInfo {
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_version: string;
  binding_order: number;
}

export interface RuleProvenance {
  ruleset_id?: string;
  ruleset_slug?: string;
  ruleset_version?: string;
  group_name?: string | null;
}

export interface AppliedRuleInfo {
  rule_id: string;
  type: string;
  match: { mode: string; pattern: string };
  priority: number;
  group_name: string | null;
  ruleset_id?: string;
  ruleset_slug?: string;
  ruleset_version?: string;
  payload?: Record<string, unknown>;
}

export interface SandboxPreviewInput {
  rules: RuleSource[];
  query: string;
  top_k?: number;
  tenant_id?: string;
  project_id?: string;
  env?: "primary" | "staging";
  connector_id?: string;
  ruleset_id?: string;
  ruleset_slug?: string;
  ruleset_version?: string;
  status?: string;
  adapter?: SearchAdapter;
  blocklist?: CompiledGlobalBlocklistEnvelope;
  pipeline?: PipelineDefinition;
  providers?: ProviderRegistry;
  applied_rulesets?: AppliedRulesetInfo[];
  rule_provenance?: Record<string, RuleProvenance>;
  /** Optional device/category context for conditional rules; sandbox defaults to desktop. */
  user_context?: Record<string, unknown>;
  /** Inline personalization stage config override for sandbox preview. */
  personalization?: Record<string, unknown>;
  profile_resolver?: import("@verqua/runtime").UserProfileResolver;
  profile_resolver_options?: import("@verqua/runtime").ResolveUserContextOptions;
  qu_config?: DeliveredQuConfig | null;
  now?: Date;
}

export interface SandboxPreviewResult {
  ruleset: CompiledRulesetEnvelope;
  blocklist: CompiledGlobalBlocklistEnvelope;
  conflicts: ConflictSummary;
  result: RuntimeResult;
  before_items: SandboxSearchItem[];
  serp_diff: SerpQueryDiff;
  applied_rulesets: AppliedRulesetInfo[];
  applied_rule_ids: string[];
  applied_rules: AppliedRuleInfo[];
  parsed_query?: import("@verqua/shared").ParsedQuery | null;
  es_dsl_preview?: Record<string, unknown> | null;
  connector?: { id: string; name: string; type: string };
}

/**
 * Runs the exact same `executeRuleset` kernel used online by `@verqua/runtime`,
 * ensuring sandbox preview equals production execution.
 */
export async function previewRuleset(
  runtime: RulesRuntime,
  input: SandboxPreviewInput,
): Promise<SandboxPreviewResult> {
  const now = input.now ?? rulesNow(runtime);
  const compiledAt = now.toISOString();
  const ruleset = compileRuleset({
    ruleset_id: input.ruleset_id ?? "rs_preview",
    ruleset_slug: input.ruleset_slug ?? "preview",
    ruleset_version: input.ruleset_version ?? "rp-preview-v1",
    status: input.status ?? "draft",
    compiled_at: compiledAt,
    rules: input.rules,
  });

  const project =
    input.tenant_id && (input.project_id || runtime.adapterResolver)
      ? await resolveRulesProject(runtime.db, input.tenant_id, input.project_id)
      : null;

  let blocklist =
    input.blocklist ??
    (runtime as { blocklistEnvelope?: CompiledGlobalBlocklistEnvelope }).blocklistEnvelope;
  if (!blocklist && input.tenant_id && project) {
    blocklist = await getActiveBlocklistEnvelope(runtime, input.tenant_id, project.id);
  }
  if (!blocklist) {
    blocklist = emptyBlocklistEnvelope(compiledAt);
  }

  const conflicts = detectConflicts(
    input.rules.map((rule) => ({
      id: rule.id,
      type: rule.type,
      match_mode: rule.match_mode,
      match_pattern: rule.match_pattern,
      priority: rule.priority,
      payload: rule.payload,
      starts_at: rule.starts_at,
      expires_at: rule.expires_at,
      enabled: rule.enabled,
    })),
    { now, blocklist },
  );

  let adapter = input.adapter ?? runtime.adapter;
  let connector: { id: string; name: string; type: string } | undefined;
  if (!adapter && runtime.adapterResolver && input.tenant_id) {
    const resolvedProjectId = project?.id ?? input.project_id ?? "";
    try {
      const resolved = await runtime.adapterResolver.resolve({
        tenantId: input.tenant_id,
        projectId: resolvedProjectId,
        ...(input.env ? { env: input.env } : {}),
        ...(input.connector_id ? { connectorId: input.connector_id } : {}),
      });
      adapter = resolved.adapter;
      connector = resolved.connector;
    } catch (error) {
      if (error instanceof ProjectAdapterError) {
        throw new RulesError(error.status, error.code, error.message);
      }
      throw error;
    }
  }
  if (!adapter) {
    adapter = createDemoAdapter({ mode: "in-process" });
  }

  const topK = Math.min(Math.max(input.top_k ?? 10, 1), 100);
  const sandboxAdapter = toSandboxAdapter(adapter);
  let beforeItems: SandboxSearchItem[] = [];
  try {
    const baseline = await sandboxAdapter.search({
      query: input.query,
      top_k: topK,
      offset: 0,
      filters: {},
      boost_clauses: [],
      exclude_item_ids: [],
      user_context: input.user_context ?? {},
      extra: {},
    });
    beforeItems = baseline.items.map((item, index) => ({
      ...item,
      rank: typeof item.rank === "number" ? item.rank : index + 1,
    }));
  } catch {
    beforeItems = [];
  }

  const resolvedQuConfig =
    input.qu_config !== undefined
      ? input.qu_config
      : input.tenant_id && project && runtime.quConfigResolver
        ? await runtime.quConfigResolver(input.tenant_id, project.id).catch(() => null)
        : null;

  const runPipeline = input.personalization
    ? applyPersonalizationToPipeline(input.pipeline, input.personalization)
    : input.pipeline;

  const result = await executeRuleset({
    request: {
      query: input.query,
      top_k: topK,
      user_context: input.user_context ?? { device: "desktop" },
    },
    ruleset: ruleset as SandboxCompiledRulesetEnvelope,
    blocklist,
    adapter: sandboxAdapter,
    now,
    ...(runPipeline ? { pipeline: runPipeline } : {}),
    ...(input.providers ? { providers: input.providers } : {}),
    ...(input.profile_resolver ? { profile_resolver: input.profile_resolver } : {}),
    ...(input.profile_resolver_options ? { profile_resolver_options: input.profile_resolver_options } : {}),
    ...(resolvedQuConfig ? { qu_config: resolvedQuConfig } : {}),
  });
  const appliedRuleIds = [...(result.applied_rule_ids ?? [])].sort();
  const compiledById = new Map(ruleset.rules.map((rule) => [rule.rule_id, rule]));
  const appliedRules: AppliedRuleInfo[] = appliedRuleIds.map((ruleId) => {
    const rule = compiledById.get(ruleId);
    const provenance = input.rule_provenance?.[ruleId];
    return {
      rule_id: ruleId,
      type: rule?.type ?? "unknown",
      match: rule?.match
        ? { mode: String(rule.match.mode), pattern: rule.match.pattern ?? "" }
        : { mode: "any", pattern: "" },
      priority: typeof rule?.priority === "number" ? rule.priority : 0,
      group_name: provenance?.group_name ?? null,
      ...(provenance?.ruleset_id ? { ruleset_id: provenance.ruleset_id } : {}),
      ...(provenance?.ruleset_slug ? { ruleset_slug: provenance.ruleset_slug } : {}),
      ...(provenance?.ruleset_version
        ? { ruleset_version: provenance.ruleset_version }
        : {}),
      ...(rule?.payload && typeof rule.payload === "object"
        ? { payload: rule.payload as Record<string, unknown> }
        : {}),
    };
  });
  const serpDiff = buildSerpDiff({
    query: input.query,
    before_items: beforeItems,
    result,
    ruleset,
    conflicts,
    now,
  });
  return {
    ruleset,
    blocklist,
    conflicts,
    result,
    before_items: beforeItems,
    serp_diff: serpDiff,
    applied_rulesets: input.applied_rulesets ?? [],
    applied_rule_ids: appliedRuleIds,
    applied_rules: appliedRules,
    ...(result.parsed_query ? { parsed_query: result.parsed_query } : {}),
    ...(result.es_dsl_preview ? { es_dsl_preview: result.es_dsl_preview } : {}),
    ...(connector ? { connector } : {}),
  };
}
