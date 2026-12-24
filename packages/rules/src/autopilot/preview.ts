import type { RulesRuntime } from "../model.js";
import { previewRuleset, type SandboxPreviewResult } from "../sandbox.js";
import type { RuleSource } from "../rules/compiler.js";
import { buildSerpDiff, type SerpQueryDiff } from "../serp-diff.js";

export interface PreviewAutopilotRulesInput {
  rules: RuleSource[];
  queries: string[];
  top_k?: number;
  tenant_id?: string;
  project_id?: string;
  env?: "primary" | "staging";
  now?: Date;
  max_queries?: number;
}

export interface PreviewAutopilotRulesResult {
  ruleset: SandboxPreviewResult["ruleset"];
  conflicts: SandboxPreviewResult["conflicts"];
  serp_diff: SerpQueryDiff;
  before_items: SandboxPreviewResult["before_items"];
  result: SandboxPreviewResult["result"];
  queries: SerpQueryDiff[];
  previews: SandboxPreviewResult[];
}

export function normalizePreviewQueries(
  queries: readonly unknown[],
  fallback: string,
  maxQueries = 5,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of queries) {
    const value =
      typeof raw === "string"
        ? raw.trim()
        : raw && typeof raw === "object" && typeof (raw as { query?: unknown }).query === "string"
          ? String((raw as { query: string }).query).trim()
          : "";
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= maxQueries) break;
  }
  if (out.length === 0 && fallback.trim()) out.push(fallback.trim().slice(0, 500));
  return out;
}

export async function previewAutopilotRules(
  runtime: RulesRuntime,
  input: PreviewAutopilotRulesInput,
): Promise<PreviewAutopilotRulesResult> {
  const queries = normalizePreviewQueries(input.queries, "", input.max_queries ?? 5);
  if (queries.length === 0) {
    throw new Error("no queries to preview");
  }
  const topK = Math.min(Math.max(input.top_k ?? 10, 1), 100);
  const previews: SandboxPreviewResult[] = [];
  for (const query of queries) {
    const preview = await previewRuleset(runtime, {
      rules: input.rules,
      query,
      top_k: topK,
      ...(input.tenant_id ? { tenant_id: input.tenant_id } : {}),
      ...(input.project_id ? { project_id: input.project_id } : {}),
      ...(input.env ? { env: input.env } : {}),
      ...(runtime.adapter ? { adapter: runtime.adapter } : {}),
      ...(input.now ? { now: input.now } : {}),
    });
    previews.push(preview);
  }
  const diffs = previews.map((preview, index) =>
    buildSerpDiff({
      query: queries[index]!,
      before_items: preview.before_items,
      result: preview.result,
      ruleset: preview.ruleset,
      conflicts: preview.conflicts,
      now: input.now ?? new Date(),
    }),
  );
  const first = previews[0]!;
  return {
    ruleset: first.ruleset,
    conflicts: first.conflicts,
    serp_diff: diffs[0]!,
    before_items: first.before_items,
    result: first.result,
    queries: diffs,
    previews,
  };
}
