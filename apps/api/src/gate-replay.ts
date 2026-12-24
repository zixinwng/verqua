import type { GateItem, GateReplayResolver } from "@verqua/eval";
import type { ProjectAdapterResolver } from "@verqua/platform";
import type { RulesService, RuleSource } from "@verqua/rules";

function mapItemToGateItem(
  item: {
    item_id: string;
    title?: string | null;
    category?: string | null;
    image_url?: string | null;
    price?: number | string | null;
    attributes?: Record<string, unknown> | null;
    rank?: number | null;
  },
  index: number,
): GateItem {
  return {
    rank: typeof item.rank === "number" && Number.isInteger(item.rank) && item.rank >= 1 ? item.rank : index + 1,
    product_id: item.item_id,
    title: item.title && item.title.trim() !== "" ? item.title : item.item_id,
    category: item.category ?? null,
    image_url: item.image_url ?? null,
    price: item.price !== undefined && item.price !== null ? String(item.price) : null,
    attrs: item.attributes ? JSON.stringify(item.attributes) : null,
  };
}

export function compiledPayloadToRuleSources(payload: unknown): RuleSource[] {
  if (!payload || typeof payload !== "object") return [];
  const rules = (payload as { rules?: unknown }).rules;
  if (!Array.isArray(rules)) return [];
  const out: RuleSource[] = [];
  for (const raw of rules) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const match = (r.match && typeof r.match === "object" ? r.match : {}) as Record<string, unknown>;
    out.push({
      id: typeof r.id === "string" ? r.id : `rule_${out.length + 1}`,
      type: (typeof r.type === "string" ? r.type : "synonym") as RuleSource["type"],
      match_mode: (typeof match.mode === "string" ? match.mode : "exact") as RuleSource["match_mode"],
      match_pattern: typeof match.pattern === "string" ? match.pattern : "",
      priority: typeof r.priority === "number" ? r.priority : 100,
      payload: (r.payload && typeof r.payload === "object" ? r.payload : {}) as Record<string, unknown>,
      starts_at: typeof r.starts_at === "string" ? r.starts_at : null,
      expires_at: typeof r.expires_at === "string" ? r.expires_at : null,
      enabled: r.enabled !== false,
    });
  }
  return out;
}

export function createGateReplayResolver(deps: {
  adapterResolver: ProjectAdapterResolver;
  rulesService: RulesService;
}): GateReplayResolver {
  return async (input) => {
    const env = input.env ?? "primary";
    const topK = input.topK ?? 10;
    const resolved = await deps.adapterResolver.resolve({
      tenantId: input.tenantId,
      projectId: input.projectId,
      env,
    });

    // Load candidate rules from the requested release version (or ruleset draft rules).
    let candidateRules: RuleSource[] = [];
    let rulesetSlug = "candidate";
    let candidateStatus = "draft";
    try {
      const release = await deps.rulesService.getRelease(input.tenantId, input.rulesetVersion);
      candidateRules = compiledPayloadToRuleSources(release.compiled_payload);
      candidateStatus = release.status;
      if (release.ruleset_slug) rulesetSlug = release.ruleset_slug;
    } catch {
      try {
        const items = await deps.rulesService.listRules(input.tenantId, input.rulesetId);
        candidateRules = items
          .filter((item) => item.enabled)
          .map((item) => ({
            id: item.id,
            type: item.type,
            match_mode: item.match.mode as RuleSource["match_mode"],
            match_pattern: item.match.pattern,
            priority: item.priority,
            payload: item.payload,
            starts_at: item.starts_at,
            expires_at: item.expires_at,
            enabled: item.enabled,
          }));
      } catch {
        candidateRules = [];
      }
    }

    const out = [];
    for (const q of input.queries) {
      const baseRes = await resolved.adapter.search({ query: q.query, top_k: topK });
      const baseline_items = (baseRes.items ?? []).map((item, idx) => mapItemToGateItem(item, idx));
      let candidate_items = baseline_items;
      try {
        const preview = await deps.rulesService.preview({
          rules: candidateRules,
          query: q.query,
          top_k: topK,
          tenant_id: input.tenantId,
          project_id: input.projectId,
          env,
          adapter: resolved.adapter,
          ruleset_id: input.rulesetId,
          ruleset_slug: rulesetSlug,
          ruleset_version: input.rulesetVersion,
          status: candidateStatus,
        });
        candidate_items = (preview.result.items ?? []).map((item, idx) =>
          mapItemToGateItem(
            {
              item_id: item.item_id,
              title: item.title,
              category: item.category,
              image_url: item.image_url,
              price: item.price,
              attributes: item.attributes,
              rank: item.rank,
            },
            idx,
          ),
        );
      } catch {
        candidate_items = baseline_items;
      }
      out.push({ query: q.query, baseline_items, candidate_items });
    }
    return out;
  };
}
