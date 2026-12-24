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

async function loadPipelineRules(
  rulesService: RulesService,
  tenantId: string,
  definition: PipelineDefinition,
): Promise<RuleSource[]> {
  const merged: RuleSource[] = [];
  const bindings = Array.isArray(definition.ruleset_bindings)
    ? definition.ruleset_bindings
    : [];
  for (const rulesetId of bindings) {
    try {
      const detail = await rulesService.getRuleset(tenantId, rulesetId);
      const activeVersion = detail.active_ruleset_version;
      if (activeVersion) {
        const release = await rulesService.getRelease(tenantId, activeVersion);
        merged.push(...compiledPayloadToRuleSources(release.compiled_payload));
      } else {
        const items = await rulesService.listRules(tenantId, rulesetId);
        for (const item of items) {
          if (!item.enabled) continue;
          merged.push({
            id: item.id,
            type: item.type,
            match_mode: item.match.mode as RuleSource["match_mode"],
            match_pattern: item.match.pattern,
            priority: item.priority,
            payload: item.payload,
            starts_at: item.starts_at,
            expires_at: item.expires_at,
            enabled: item.enabled,
          });
        }
      }
    } catch {
      // Skip unavailable bound rulesets; pipeline validation handles target status.
    }
  }
  merged.sort((left, right) => right.priority - left.priority || left.id.localeCompare(right.id));
  return merged;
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
    let rules: RuleSource[] = [];
    let pipeline: PipelineDefinition | undefined;
    let rulesetMeta: {
      ruleset_id: string;
      ruleset_slug: string;
      ruleset_version: string;
      status: string;
    } | null = null;

    if (target.type === "ruleset") {
      let release;
      try {
        release = await deps.rulesService.getRelease(input.tenantId, target.ruleset_version);
      } catch {
        throw new EvalError(
          422,
          "ruleset_not_published",
          `ruleset version ${target.ruleset_version} is not published`,
        );
      }
      if (release.project_id !== input.projectId) {
        throw new EvalError(
          400,
          "cross_project_operation_forbidden",
          "ruleset version belongs to a different project",
        );
      }
      if (
        target.ruleset_id &&
        release.ruleset_id &&
        target.ruleset_id !== release.ruleset_id
      ) {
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
          `ruleset version ${target.ruleset_version} must be published_experiment or active (current: ${release.status})`,
        );
      }
      rules = compiledPayloadToRuleSources(release.compiled_payload);
      rulesetMeta = {
        ruleset_id: release.ruleset_id,
        ruleset_slug: release.ruleset_slug,
        ruleset_version: release.ruleset_version,
        status: release.status ?? "draft",
      };
    } else {
      const isDefaultPreset =
        target.version === DEFAULT_PIPELINE_VERSION &&
        (target.profile === DEFAULT_PIPELINE_ID || target.profile === "default");
      if (isDefaultPreset) {
        pipeline = DEFAULT_PIPELINE;
        rules = await loadPipelineRules(deps.rulesService, input.tenantId, pipeline);
      } else {
        let row;
        try {
          row = await getPipelineVersionByVersion(
            deps.rulesService.runtime,
            input.tenantId,
            target.version,
          );
        } catch {
          throw new EvalError(
            422,
            "pipeline_not_published",
            `pipeline version ${target.version} is not published`,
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
            `pipeline version ${target.version} must be published_experiment or active (current: ${row.status})`,
          );
        }
        if (target.profile && row.slug !== target.profile) {
          throw new EvalError(
            422,
            "pipeline_not_published",
            `pipeline version ${target.version} does not match profile ${target.profile}`,
          );
        }
        try {
          pipeline = JSON.parse(row.definition_json) as PipelineDefinition;
        } catch {
          throw new EvalError(422, "pipeline_not_published", "corrupt pipeline definition");
        }
        rules = await loadPipelineRules(deps.rulesService, input.tenantId, pipeline);
      }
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
