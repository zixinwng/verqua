import { EvalError, type EvalComparisonReplay, type RoundInputItem } from "@verqua/eval";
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
  getMainRulesetRow,
  getPipelineVersionByVersion,
  type RuleSource,
  type RulesService,
} from "@verqua/rules";

function mapPreviewItems(items: Array<Record<string, unknown>>): RoundInputItem[] {
  return items.map((item, idx) => {
    const itemId = typeof item.item_id === "string" ? item.item_id : String(item.item_id ?? "");
    const title =
      typeof item.title === "string" && item.title.trim() !== "" ? item.title : itemId;
    const rank =
      typeof item.rank === "number" && Number.isInteger(item.rank) && item.rank >= 1
        ? item.rank
        : idx + 1;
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
    };
  });
}

async function loadActiveMainRules(
  rulesService: RulesService,
  tenantId: string,
  projectId: string,
): Promise<RuleSource[]> {
  try {
    const main = await getMainRulesetRow(rulesService.runtime, tenantId, projectId);
    if (!main) return [];
    if (main.active_ruleset_version) {
      const release = await rulesService.getRelease(tenantId, main.active_ruleset_version);
      return compiledPayloadToRuleSources(release.compiled_payload);
    }
    const items = await rulesService.listRules(tenantId, main.id);
    return items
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
    return [];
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
      try {
        const rs = await deps.rulesService.getRuleset(input.tenantId, release.ruleset_id);
        if ((rs.kind ?? "overlay") === "overlay") {
          const mainRules = await loadActiveMainRules(
            deps.rulesService,
            input.tenantId,
            input.projectId,
          );
          if (mainRules.length > 0) {
            compiledRules = composeRuleSourcesWithOverlay(mainRules, compiledRules);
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
          ruleset_version: release.ruleset_version,
          status: release.status ?? "draft",
        },
      };
    };
    const resolvePipeline = async (
      profile: string,
      version: string,
    ): Promise<PipelineDefinition> => {
      const isDefaultPreset =
        version === DEFAULT_PIPELINE_VERSION &&
        (profile === DEFAULT_PIPELINE_ID || profile === "default");
      if (isDefaultPreset) return DEFAULT_PIPELINE;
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
        return JSON.parse(row.definition_json) as PipelineDefinition;
      } catch {
        throw new EvalError(422, "pipeline_not_published", "corrupt pipeline definition");
      }
    };

    let rules: RuleSource[] = [];
    let pipeline: PipelineDefinition | undefined;
    let rulesetMeta: {
      ruleset_id: string;
      ruleset_slug: string;
      ruleset_version: string;
      status: string;
    } | null = null;

    if (target.type === "ruleset") {
      const resolved = await resolveRuleset(target.ruleset_version, target.ruleset_id);
      rules = resolved.rules;
      rulesetMeta = resolved.meta;
    } else if (target.type === "pipeline") {
      pipeline = await resolvePipeline(target.profile, target.version);
      rules = await loadActiveMainRules(deps.rulesService, input.tenantId, input.projectId);
    } else {
      // Joint override: candidate pipeline structure + candidate ruleset payload.
      // The ruleset's compiled rules take precedence over the pipeline's own bindings.
      pipeline = await resolvePipeline(target.pipeline.profile, target.pipeline.version);
      const resolved = await resolveRuleset(target.ruleset_version, target.ruleset_id);
      rules = resolved.rules;
      rulesetMeta = resolved.meta;
    }

    const out: Array<{ query: string; items: RoundInputItem[]; error?: string }> = [];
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
        out.push({ query: query.query, items: mapPreviewItems(rawItems) });
      } catch (error) {
        out.push({
          query: query.query,
          items: [],
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return out;
  };
}
