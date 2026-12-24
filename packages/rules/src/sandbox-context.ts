import {
  DEFAULT_PIPELINE,
  validatePipelineDefinition,
  type PipelineDefinition,
} from "@verqua/runtime";
import { RulesError } from "./errors.js";
import { getPipelineProfile, getPipelineVersionByVersion, resolvePipelineProfileByIdOrSlug } from "./pipelines.js";
import { isRecord, rowToRuleSource, type RuleItemRow } from "./model.js";
import { loadRulesetItemRows } from "./rulesets.js";
import { parseRuleInput } from "./rules/schemas.js";
import type { RuleSource } from "./rules/compiler.js";
import type { RulesService } from "./service.js";
import type {
  AppliedRulesetInfo,
  RuleProvenance,
  SandboxPreviewInput,
} from "./sandbox.js";

export interface SandboxPreviewContext {
  rules: RuleSource[];
  projectId?: string;
  env?: "primary" | "staging";
  connectorId?: string;
  topK?: number;
  pipeline?: PipelineDefinition;
  appliedRulesets: AppliedRulesetInfo[];
  ruleProvenance: Record<string, RuleProvenance>;
  rulesetMeta: {
    ruleset_id?: string;
    ruleset_slug?: string;
    ruleset_version?: string;
  };
}

/**
 * Resolves pipeline, ruleset and rule selection exactly like `POST /sandbox/preview`.
 * Shared by single-query preview and batch preview so both execute the same rules.
 */
export async function resolveSandboxPreviewContext(
  service: RulesService,
  tenantId: string,
  body: Record<string, unknown>,
): Promise<SandboxPreviewContext> {
  let selectedPipeline: PipelineDefinition | undefined;
  let pipelineProjectId: string | undefined;
  let pipelineBoundRulesetIds: string[] = [];
  const explicitProjectId =
    typeof body.project_id === "string" && body.project_id.trim() !== ""
      ? body.project_id.trim()
      : undefined;

  const pipelineVersionParam =
    typeof body.pipeline_version === "string" && body.pipeline_version.trim() !== ""
      ? body.pipeline_version.trim()
      : undefined;
  const explicitProfileIdParam =
    typeof body.pipeline_profile_id === "string" && body.pipeline_profile_id.trim() !== ""
      ? body.pipeline_profile_id.trim()
      : undefined;
  const pipelineAliasIdParam =
    typeof body.pipeline_id === "string" && body.pipeline_id.trim() !== ""
      ? body.pipeline_id.trim()
      : undefined;
  const pipelineProfileIdParam = explicitProfileIdParam ?? pipelineAliasIdParam;
  const pipelineMode = body.pipeline_mode === "active" ? "active" : "draft";

  if (pipelineVersionParam) {
    if (pipelineVersionParam === DEFAULT_PIPELINE.pipeline_version && !pipelineProfileIdParam) {
      selectedPipeline = DEFAULT_PIPELINE;
    } else {
      const versionRow = await getPipelineVersionByVersion(
        service.runtime,
        tenantId,
        pipelineVersionParam,
      );
      pipelineProjectId = versionRow.project_id;
      selectedPipeline = validatePipelineDefinition(JSON.parse(versionRow.definition_json));
      pipelineBoundRulesetIds = selectedPipeline.ruleset_bindings
        ? [...selectedPipeline.ruleset_bindings]
        : [];
    }
  } else if (pipelineProfileIdParam) {
    const profile = explicitProfileIdParam
      ? await getPipelineProfile(service.runtime, tenantId, explicitProfileIdParam)
      : await resolvePipelineProfileByIdOrSlug(
          service.runtime,
          tenantId,
          pipelineProfileIdParam,
          explicitProjectId,
        );
    pipelineProjectId = profile.project_id;
    if (pipelineMode === "active" && profile.active_version) {
      const versionRow = await getPipelineVersionByVersion(
        service.runtime,
        tenantId,
        profile.active_version,
      );
      selectedPipeline = validatePipelineDefinition(JSON.parse(versionRow.definition_json));
      pipelineBoundRulesetIds = selectedPipeline.ruleset_bindings
        ? [...selectedPipeline.ruleset_bindings]
        : [];
    } else {
      selectedPipeline = profile.draft;
      pipelineBoundRulesetIds = profile.ruleset_bindings.map((b) => b.ruleset_id);
    }
  }

  let rules: RuleSource[] | undefined;
  let rulesetProjectId: string | undefined;
  const appliedRulesets: AppliedRulesetInfo[] = [];
  const ruleProvenance: Record<string, RuleProvenance> = {};

  const explicitRulesetIds = Array.isArray(body.ruleset_ids)
    ? body.ruleset_ids.filter((id): id is string => typeof id === "string" && id.trim() !== "")
    : undefined;

  if (Array.isArray(body.rules)) {
    rules = body.rules.map((entry, index) => {
      if (!isRecord(entry)) throw new RulesError(422, "invalid_params", "rule must be an object");
      if ("match" in entry || !("match_mode" in entry)) {
        const parsed = parseRuleInput(entry);
        const id = typeof entry.id === "string" ? entry.id : `rul_preview_${index + 1}`;
        ruleProvenance[id] = { group_name: parsed.group_name };
        return {
          id,
          type: parsed.type,
          match_mode: parsed.match.mode,
          match_pattern: parsed.match.pattern,
          priority: parsed.priority,
          payload: parsed.payload,
          starts_at: parsed.starts_at,
          expires_at: parsed.expires_at,
          enabled: parsed.enabled,
          ...(Object.keys(parsed.conditions ?? {}).length > 0
            ? { conditions: parsed.conditions }
            : {}),
        } satisfies RuleSource;
      }
      if (typeof entry.id === "string") {
        ruleProvenance[entry.id] = {
          group_name: typeof entry.group_name === "string" ? entry.group_name : null,
        };
      }
      return entry as unknown as RuleSource;
    });
  } else if (typeof body.ruleset_id === "string" && body.ruleset_id.trim() !== "") {
    const rulesetRow = await service.getRuleset(tenantId, body.ruleset_id);
    rulesetProjectId = rulesetRow.project_id;
    const rows = await loadRulesetItemRows({ db: service.runtime.db }, tenantId, body.ruleset_id);
    const version = rulesetRow.active_ruleset_version ?? `draft:${rulesetRow.slug}`;
    rules = rows
      .filter((row: RuleItemRow) => Boolean(row.enabled))
      .map((row: RuleItemRow) => {
        ruleProvenance[row.id] = {
          ruleset_id: rulesetRow.id,
          ruleset_slug: rulesetRow.slug,
          ruleset_version: version,
          group_name: row.group_name ?? null,
        };
        return rowToRuleSource(row);
      });
    appliedRulesets.push({
      ruleset_id: rulesetRow.id,
      ruleset_slug: rulesetRow.slug,
      ruleset_version: version,
      binding_order: 0,
    });
  } else if (
    (explicitRulesetIds && explicitRulesetIds.length > 0) ||
    pipelineProfileIdParam ||
    pipelineVersionParam
  ) {
    const idsToLoad =
      explicitRulesetIds && explicitRulesetIds.length > 0
        ? explicitRulesetIds
        : pipelineBoundRulesetIds;
    const merged: RuleSource[] = [];
    for (let bindingOrder = 0; bindingOrder < idsToLoad.length; bindingOrder += 1) {
      const rsId = idsToLoad[bindingOrder]!;
      const rsRow = await service.getRuleset(tenantId, rsId);
      if (!rulesetProjectId) rulesetProjectId = rsRow.project_id;
      else if (rulesetProjectId !== rsRow.project_id) {
        throw new RulesError(
          400,
          "cross_project_operation_forbidden",
          "All preview rulesets must belong to the same project",
        );
      }
      if (rsRow.active_ruleset_version) {
        const release = await service.getRelease(tenantId, rsRow.active_ruleset_version);
        const payload = release.compiled_payload as { rules?: Array<Record<string, unknown>> } | null;
        if (payload && Array.isArray(payload.rules)) {
          for (const rawRule of payload.rules) {
            const match = isRecord(rawRule.match) ? rawRule.match : {};
            const ruleId = String(rawRule.rule_id ?? rawRule.id ?? "");
            ruleProvenance[ruleId] = {
              ruleset_id: rsRow.id,
              ruleset_slug: rsRow.slug,
              ruleset_version: rsRow.active_ruleset_version,
              group_name:
                typeof rawRule.group_name === "string" ? rawRule.group_name : null,
            };
            merged.push({
              id: ruleId,
              type: rawRule.type as RuleSource["type"],
              match_mode: String(match.mode ?? "any") as RuleSource["match_mode"],
              match_pattern: String(match.pattern ?? ""),
              priority: Number(rawRule.priority ?? 0),
              payload: (rawRule.payload ?? {}) as RuleSource["payload"],
              starts_at: typeof rawRule.starts_at === "string" ? rawRule.starts_at : null,
              expires_at: typeof rawRule.expires_at === "string" ? rawRule.expires_at : null,
              enabled: true,
              ...(isRecord(rawRule.conditions)
                ? { conditions: rawRule.conditions as Record<string, string[]> }
                : {}),
            });
          }
        }
        appliedRulesets.push({
          ruleset_id: rsRow.id,
          ruleset_slug: rsRow.slug,
          ruleset_version: rsRow.active_ruleset_version,
          binding_order: bindingOrder,
        });
      } else {
        const rows = await loadRulesetItemRows({ db: service.runtime.db }, tenantId, rsId);
        for (const row of rows.filter((entry: RuleItemRow) => Boolean(entry.enabled))) {
          ruleProvenance[row.id] = {
            ruleset_id: rsRow.id,
            ruleset_slug: rsRow.slug,
            ruleset_version: `draft:${rsRow.slug}`,
            group_name: row.group_name ?? null,
          };
          merged.push(rowToRuleSource(row));
        }
        appliedRulesets.push({
          ruleset_id: rsRow.id,
          ruleset_slug: rsRow.slug,
          ruleset_version: `draft:${rsRow.slug}`,
          binding_order: bindingOrder,
        });
      }
    }
    merged.sort(
      (left, right) => right.priority - left.priority || left.id.localeCompare(right.id),
    );
    rules = merged;
  }

  if (!rules) {
    throw new RulesError(422, "invalid_params", "rules or ruleset_id is required");
  }
  if (explicitProjectId && rulesetProjectId && explicitProjectId !== rulesetProjectId) {
    throw new RulesError(
      400,
      "cross_project_operation_forbidden",
      "ruleset belongs to a different project",
    );
  }
  if (explicitProjectId && pipelineProjectId && explicitProjectId !== pipelineProjectId) {
    throw new RulesError(
      400,
      "cross_project_operation_forbidden",
      "pipeline belongs to a different project",
    );
  }
  const env = body.env === "primary" || body.env === "staging" ? body.env : undefined;
  const projectId = explicitProjectId ?? rulesetProjectId ?? pipelineProjectId;
  return {
    rules,
    ...(projectId ? { projectId } : {}),
    ...(env ? { env } : {}),
    ...(typeof body.connector_id === "string" && body.connector_id.trim() !== ""
      ? { connectorId: body.connector_id.trim() }
      : {}),
    ...(typeof body.top_k === "number" ? { topK: body.top_k } : {}),
    ...(selectedPipeline ? { pipeline: selectedPipeline } : {}),
    appliedRulesets,
    ruleProvenance,
    rulesetMeta: {
      ...(typeof body.ruleset_id === "string" ? { ruleset_id: body.ruleset_id } : {}),
      ...(typeof body.ruleset_slug === "string" ? { ruleset_slug: body.ruleset_slug } : {}),
      ...(typeof body.ruleset_version === "string"
        ? { ruleset_version: body.ruleset_version }
        : {}),
    },
  };
}

export function buildSandboxPreviewInput(
  context: SandboxPreviewContext,
  tenantId: string,
  query: string,
): SandboxPreviewInput {
  return {
    rules: context.rules,
    query,
    tenant_id: tenantId,
    ...(context.projectId ? { project_id: context.projectId } : {}),
    ...(context.env ? { env: context.env } : {}),
    ...(context.pipeline ? { pipeline: context.pipeline } : {}),
    applied_rulesets: context.appliedRulesets,
    rule_provenance: context.ruleProvenance,
    ...(context.connectorId ? { connector_id: context.connectorId } : {}),
    ...(context.topK !== undefined ? { top_k: context.topK } : {}),
    ...context.rulesetMeta,
  };
}
