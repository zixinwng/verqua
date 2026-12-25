import {
  EvalError,
  type EvalComparisonReplay,
  type EvalComparisonReplayItem,
  type EvalExecutionSnapshot,
  type EvalRuleHit,
  type RoundInputItem,
} from "@verqua/eval";
import {
  ProjectAdapterError,
  type ProjectAdapterResolver,
} from "@verqua/platform";
import {
  DEFAULT_PIPELINE,
  DEFAULT_PIPELINE_ID,
  DEFAULT_PIPELINE_VERSION,
  type PipelineDefinition,
} from "@verqua/runtime";
import {
  compiledPayloadToRuleSources,
} from "./gate-replay.js";
import {
  composeRuleSourcesWithOverlay,
  getEligibleOptions,
  getMainRulesetRow,
  getPipelineVersionByVersion,
  type RuleSource,
  type RulesService,
} from "@verqua/rules";

function enrichRuleHit(
  hit: Record<string, unknown>,
  rulesetMeta: {
    ruleset_id?: string | null;
    ruleset_version?: string | null;
    ruleset_name?: string | null;
  } | null,
): EvalRuleHit | null {
  const ruleId = typeof hit.rule_id === "string" ? hit.rule_id : "";
  if (!ruleId) return null;
  return {
    rule_id: ruleId,
    type: typeof hit.type === "string" ? hit.type : "rule",
    ...(typeof hit.match_mode === "string" ? { match_mode: hit.match_mode } : {}),
    ...(typeof hit.match_pattern === "string" ? { match_pattern: hit.match_pattern } : {}),
    ...(typeof hit.priority === "number" ? { priority: hit.priority } : {}),
    ...(hit.scope === "query" || hit.scope === "item" ? { scope: hit.scope } : {}),
    ...(hit.payload && typeof hit.payload === "object" && !Array.isArray(hit.payload)
      ? { payload: hit.payload as Record<string, unknown> }
      : {}),
    ...(rulesetMeta?.ruleset_id ? { ruleset_id: rulesetMeta.ruleset_id } : {}),
    ...(rulesetMeta?.ruleset_version ? { ruleset_version: rulesetMeta.ruleset_version } : {}),
    ...(rulesetMeta?.ruleset_name ? { ruleset_name: rulesetMeta.ruleset_name } : {}),
  };
}

function mapPreviewItems(
  items: Array<Record<string, unknown>>,
  serpDiffItems: Array<{
    item_id: string;
    after_score?: number | null;
    matched_rules?: Array<Record<string, unknown>>;
  }>,
  rulesetMeta: {
    ruleset_id?: string | null;
    ruleset_version?: string | null;
    ruleset_name?: string | null;
  } | null,
): RoundInputItem[] {
  const diffById = new Map(serpDiffItems.map((entry) => [entry.item_id, entry]));
  return items.map((item, idx) => {
    const itemId = typeof item.item_id === "string" ? item.item_id : String(item.item_id ?? "");
    const title =
      typeof item.title === "string" && item.title.trim() !== "" ? item.title : itemId;
    const rank =
      typeof item.rank === "number" && Number.isInteger(item.rank) && item.rank >= 1
        ? item.rank
        : idx + 1;
    const diffEntry = diffById.get(itemId);
    const rawScore =
      typeof diffEntry?.after_score === "number"
        ? diffEntry.after_score
        : typeof item.score === "number"
          ? item.score
          : null;
    const matchedRules = Array.isArray(diffEntry?.matched_rules)
      ? diffEntry!.matched_rules
          .map((hit) => enrichRuleHit(hit, rulesetMeta))
          .filter((hit): hit is EvalRuleHit => hit !== null)
      : [];
    return {
      item_id: itemId,
      title,
      category: typeof item.category === "string" ? item.category : null,
      image_url: typeof item.image_url === "string" ? item.image_url : null,
      price:
        typeof item.price === "string" || typeof item.price === "number"
          ? item.price
          : null,
      attrs: item.attributes ?? item.attrs ?? null,
      rank,
      ...(rawScore !== null && Number.isFinite(rawScore) ? { score: rawScore } : {}),
      ...(matchedRules.length > 0 ? { matched_rules: matchedRules } : {}),
    };
  });
}

async function loadActiveMainRules(
  rulesService: RulesService,
  tenantId: string,
  projectId: string,
): Promise<{
  rules: RuleSource[];
  meta: {
    ruleset_id: string;
    ruleset_slug: string;
    ruleset_name: string;
    ruleset_version: string;
    status: string;
  } | null;
}> {
  try {
    const main = await getMainRulesetRow(rulesService.runtime, tenantId, projectId);
    if (!main) return { rules: [], meta: null };
    if (main.active_ruleset_version) {
      const release = await rulesService.getRelease(tenantId, main.active_ruleset_version);
      return {
        rules: compiledPayloadToRuleSources(release.compiled_payload),
        meta: {
          ruleset_id: main.id,
          ruleset_slug: main.slug,
          ruleset_name: main.name,
          ruleset_version: main.active_ruleset_version,
          status: release.status ?? "active",
        },
      };
    }
    const items = await rulesService.listRules(tenantId, main.id);
    return {
      rules: items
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
        })),
      meta: {
        ruleset_id: main.id,
        ruleset_slug: main.slug,
        ruleset_name: main.name,
        ruleset_version: "draft",
        status: "draft",
      },
    };
  } catch {
    return { rules: [], meta: null };
  }
}

export function createEvalComparisonReplay(deps: {
  adapterResolver: ProjectAdapterResolver;
  rulesService: RulesService;
}): EvalComparisonReplay {
  return async (input) => {
    let resolved;
    try {
      resolved = await deps.adapterResolver.resolve({
        tenantId: input.tenantId,
        projectId: input.projectId,
        env: input.env,
      });
    } catch (error) {
      if (error instanceof ProjectAdapterError) {
        throw new EvalError(error.status, error.code, error.message);
      }
      throw error;
    }

    const target = input.target;
    const resolveRuleset = async (
      rulesetVersion: string,
      rulesetId?: string,
    ): Promise<{
      rules: RuleSource[];
      meta: {
        ruleset_id: string;
        ruleset_slug: string;
        ruleset_name: string;
        ruleset_version: string;
        status: string;
      };
    }> => {
      let release;
      try {
        release = await deps.rulesService.getRelease(input.tenantId, rulesetVersion);
      } catch {
        throw new EvalError(
          422,
          "ruleset_not_published",
          `ruleset version ${rulesetVersion} is not published`,
        );
      }
      if (release.project_id !== input.projectId) {
        throw new EvalError(
          400,
          "cross_project_operation_forbidden",
          "ruleset version belongs to a different project",
        );
      }
      if (rulesetId && release.ruleset_id && rulesetId !== release.ruleset_id) {
        throw new EvalError(
          422,
          "ruleset_not_published",
          "ruleset version does not belong to the selected ruleset",
        );
      }
      if (release.status !== "published_experiment" && release.status !== "active") {
        throw new EvalError(
          422,
          "ruleset_not_published",
          `ruleset version ${rulesetVersion} must be published_experiment or active (current: ${release.status})`,
        );
      }
      let compiledRules = compiledPayloadToRuleSources(release.compiled_payload);
      let rulesetName = release.ruleset_slug;
      try {
        const rs = await deps.rulesService.getRuleset(input.tenantId, release.ruleset_id);
        if (rs.name) rulesetName = rs.name;
        if ((rs.kind ?? "overlay") === "overlay") {
          const main = await loadActiveMainRules(
            deps.rulesService,
            input.tenantId,
            input.projectId,
          );
          if (main.rules.length > 0) {
            compiledRules = composeRuleSourcesWithOverlay(main.rules, compiledRules);
          }
        }
      } catch {
        // Keep target release rules if ruleset metadata is unavailable.
      }
      return {
        rules: compiledRules,
        meta: {
          ruleset_id: release.ruleset_id,
          ruleset_slug: release.ruleset_slug,
          ruleset_name: rulesetName,
          ruleset_version: release.ruleset_version,
          status: release.status ?? "draft",
        },
      };
    };

    const resolvePipeline = async (
      profile: string,
      version: string,
    ): Promise<{
      definition: PipelineDefinition;
      meta: NonNullable<EvalExecutionSnapshot["pipeline"]>;
    }> => {
      const isDefaultPreset =
        version === DEFAULT_PIPELINE_VERSION &&
        (profile === DEFAULT_PIPELINE_ID || profile === "default");
      if (isDefaultPreset) {
        return {
          definition: DEFAULT_PIPELINE,
          meta: {
            profile_id: null,
            profile: DEFAULT_PIPELINE_ID,
            name: "系统默认管线",
            version: DEFAULT_PIPELINE_VERSION,
            source: "system_preset",
          },
        };
      }
      let row;
      try {
        row = await getPipelineVersionByVersion(
          deps.rulesService.runtime,
          input.tenantId,
          version,
        );
      } catch {
        throw new EvalError(
          422,
          "pipeline_not_published",
          `pipeline version ${version} is not published`,
        );
      }
      if (row.project_id !== input.projectId) {
        throw new EvalError(
          400,
          "cross_project_operation_forbidden",
          "pipeline version belongs to a different project",
        );
      }
      if (row.status !== "published_experiment" && row.status !== "active") {
        throw new EvalError(
          422,
          "pipeline_not_published",
          `pipeline version ${version} must be published_experiment or active (current: ${row.status})`,
        );
      }
      if (profile && row.slug !== profile) {
        throw new EvalError(
          422,
          "pipeline_not_published",
          `pipeline version ${version} does not match profile ${profile}`,
        );
      }
      try {
        const definition = JSON.parse(row.definition_json) as PipelineDefinition;
        const matchedPipe = eligiblePipelines.find(
          (entry) => entry.slug === row.slug && entry.version === row.pipeline_version,
        );
        return {
          definition,
          meta: {
            profile_id: row.profile_id ?? null,
            profile: row.slug,
            name: matchedPipe?.name || row.slug,
            version: row.pipeline_version,
            source: "override",
          },
        };
      } catch {
        throw new EvalError(422, "pipeline_not_published", "corrupt pipeline definition");
      }
    };

    let eligiblePipelines: Array<{ slug: string; version: string; name: string }> = [];
    let livePipelineMeta: EvalExecutionSnapshot["pipeline"] = null;
    try {
      const eligible = await getEligibleOptions(
        deps.rulesService.runtime,
        input.tenantId,
        input.projectId,
      );
      eligiblePipelines = eligible.pipelines.map((entry) => ({
        slug: entry.slug,
        version: entry.version,
        name: entry.name,
      }));
      if (eligible.default_pipeline) {
        livePipelineMeta = {
          profile_id: eligible.default_pipeline.profile_id,
          profile: eligible.default_pipeline.slug,
          name: eligible.default_pipeline.name,
          version: eligible.default_pipeline.version,
          source: eligible.default_pipeline.is_system_preset
            ? "system_preset"
            : "live_active",
        };
      }
    } catch {
      livePipelineMeta = null;
    }

    let rules: RuleSource[] = [];
    let pipeline: PipelineDefinition | undefined;
    let resolvedPipelineMeta: EvalExecutionSnapshot["pipeline"] = livePipelineMeta;
    let rulesetMeta: {
      ruleset_id: string;
      ruleset_slug: string;
      ruleset_name: string;
      ruleset_version: string;
      status: string;
    } | null = null;
    let resolvedRulesetMeta: EvalExecutionSnapshot["ruleset"] = null;

    if (target.type === "ruleset") {
      const resolvedRs = await resolveRuleset(target.ruleset_version, target.ruleset_id);
      rules = resolvedRs.rules;
      rulesetMeta = resolvedRs.meta;
      resolvedRulesetMeta = {
        ruleset_id: resolvedRs.meta.ruleset_id,
        name: resolvedRs.meta.ruleset_name,
        version: resolvedRs.meta.ruleset_version,
        source: "override",
      };
    } else if (target.type === "pipeline") {
      const resolvedPipe = await resolvePipeline(target.profile, target.version);
      pipeline = resolvedPipe.definition;
      resolvedPipelineMeta = resolvedPipe.meta;
      const main = await loadActiveMainRules(
        deps.rulesService,
        input.tenantId,
        input.projectId,
      );
      rules = main.rules;
      rulesetMeta = main.meta;
      if (main.meta) {
        resolvedRulesetMeta = {
          ruleset_id: main.meta.ruleset_id,
          name: main.meta.ruleset_name,
          version: main.meta.ruleset_version,
          source: "live_active",
        };
      }
    } else {
      // Joint override: candidate pipeline structure + candidate ruleset payload.
      const resolvedPipe = await resolvePipeline(
        target.pipeline.profile,
        target.pipeline.version,
      );
      pipeline = resolvedPipe.definition;
      resolvedPipelineMeta = resolvedPipe.meta;
      const resolvedRs = await resolveRuleset(target.ruleset_version, target.ruleset_id);
      rules = resolvedRs.rules;
      rulesetMeta = resolvedRs.meta;
      resolvedRulesetMeta = {
        ruleset_id: resolvedRs.meta.ruleset_id,
        name: resolvedRs.meta.ruleset_name,
        version: resolvedRs.meta.ruleset_version,
        source: "override",
      };
    }

    const out: EvalComparisonReplayItem[] = [];
    for (const query of input.queries) {
      try {
        const preview = await deps.rulesService.preview({
          rules,
          query: query.query,
          top_k: input.topK,
          tenant_id: input.tenantId,
          project_id: input.projectId,
          env: input.env,
          adapter: resolved.adapter,
          ...(pipeline ? { pipeline } : {}),
          ...(rulesetMeta
            ? {
                ruleset_id: rulesetMeta.ruleset_id,
                ruleset_slug: rulesetMeta.ruleset_slug,
                ruleset_version: rulesetMeta.ruleset_version,
                status: rulesetMeta.status,
              }
            : {}),
        });
        const rawItems = Array.isArray(preview.result.items)
          ? (preview.result.items as unknown as Array<Record<string, unknown>>)
          : [];
        const diffItems = Array.isArray(preview.serp_diff?.items)
          ? (preview.serp_diff.items as unknown as Array<{
              item_id: string;
              after_score?: number | null;
              matched_rules?: Array<Record<string, unknown>>;
            }>)
          : [];
        const queryMatchedRules = Array.isArray(preview.serp_diff?.matched_rules)
          ? (preview.serp_diff.matched_rules as unknown as Array<Record<string, unknown>>)
              .map((hit) => enrichRuleHit(hit, rulesetMeta))
              .filter((hit): hit is EvalRuleHit => hit !== null)
          : [];
        out.push({
          query: query.query,
          items: mapPreviewItems(rawItems, diffItems, rulesetMeta),
          effective_query: preview.result.effective_query ?? query.query,
          expanded_queries: Array.isArray(preview.result.expanded_queries)
            ? preview.result.expanded_queries
            : [],
          matched_rules: queryMatchedRules,
          resolved_pipeline: resolvedPipelineMeta,
          resolved_ruleset: resolvedRulesetMeta,
        });
      } catch (error) {
        out.push({
          query: query.query,
          items: [],
          resolved_pipeline: resolvedPipelineMeta,
          resolved_ruleset: resolvedRulesetMeta,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return out;
  };
}
