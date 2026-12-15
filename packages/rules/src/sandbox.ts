import { createDemoAdapter } from "@verqua/adapters";
import {
  executeRuleset,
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
} from "@verqua/shared";
import { rulesNow, type RulesRuntime } from "./model.js";
import type { RuleSource } from "./rules/compiler.js";
import { compileRuleset } from "./rules/compiler.js";
import { detectConflicts, type ConflictSummary } from "./rules/conflicts.js";
import { emptyBlocklistEnvelope } from "./rules/blocklist.js";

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
    async search(request) {
      const response = await adapter.search({
        query: request.query,
        top_k: request.top_k,
        offset: request.offset,
        filters: request.filters,
        boost_clauses: request.boost_clauses,
        exclude_item_ids: request.exclude_item_ids,
        user_context: request.user_context,
        extra: request.extra,
      });
      return {
        total: response.total,
        took_ms: response.took_ms,
        items: response.items.map((item, index) => toSandboxItem(item, index)),
      };
    },
    async resolveItemIds(ids) {
      if (!adapter.fetchByIds) return [];
      const items = await adapter.fetchByIds(ids);
      return items.map((item, index) => toSandboxItem(item, index));
    },
  };
}

export interface SandboxPreviewInput {
  rules: RuleSource[];
  query: string;
  top_k?: number;
  ruleset_id?: string;
  ruleset_slug?: string;
  ruleset_version?: string;
  status?: string;
  adapter?: SearchAdapter;
  blocklist?: CompiledGlobalBlocklistEnvelope;
  now?: Date;
}

export interface SandboxPreviewResult {
  ruleset: CompiledRulesetEnvelope;
  blocklist: CompiledGlobalBlocklistEnvelope;
  conflicts: ConflictSummary;
  result: RuntimeResult;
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
  const blocklist =
    input.blocklist ??
    (runtime as { blocklistEnvelope?: CompiledGlobalBlocklistEnvelope }).blocklistEnvelope ??
    emptyBlocklistEnvelope(compiledAt);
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
  const adapter = input.adapter ?? runtime.adapter ?? createDemoAdapter({ mode: "in-process" });
  const result = await executeRuleset({
    request: {
      query: input.query,
      top_k: Math.min(Math.max(input.top_k ?? 10, 1), 100),
    },
    ruleset: ruleset as SandboxCompiledRulesetEnvelope,
    blocklist,
    adapter: toSandboxAdapter(adapter),
    now,
  });
  return { ruleset, blocklist, conflicts, result };
}
