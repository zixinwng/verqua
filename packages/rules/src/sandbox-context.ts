import {
  DEFAULT_PIPELINE,
  validatePipelineDefinition,
  type PipelineDefinition,
} from "@verqua/runtime";
import { RulesError } from "./errors.js";
import {
  getPipelineProfile,
  getPipelineVersionByVersion,
  resolvePipelineProfileByIdOrSlug,
} from "./pipelines.js";
import { isRecord, rowToRuleSource, type RuleItemRow } from "./model.js";
import { getMainRulesetRow, loadRulesetItemRows } from "./rulesets.js";
import { composeRuleSourcesWithOverlay } from "./merge.js";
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
  userContext?: Record<string, unknown>;
  personalization?: Record<string, unknown>;
  pipeline?: PipelineDefinition;
  appliedRulesets: AppliedRulesetInfo[];
  ruleProvenance: Record<string, RuleProvenance>;
  rulesetMeta: {
    ruleset_id?: string;
    ruleset_slug?: string;
    ruleset_version?: string;
  };
}

type SourcedRule = RuleSource & {
  ruleset_id?: string;
  ruleset_slug?: string;
  ruleset_version?: string;
  group_name?: string | null;
};

async function loadReleaseSourcedRules(
  service: RulesService,
  tenantId: string,
  version: string,
): Promise<{
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_version: string;
  project_id: string;
  rules: SourcedRule[];
}> {
  const release = await service.getRelease(tenantId, version);
  const payload = release.compiled_payload as { rules?: Array<Record<string, unknown>> } | null;
  const rules: SourcedRule[] = [];
  if (payload && Array.isArray(payload.rules)) {
    for (const rawRule of payload.rules) {
      const match = isRecord(rawRule.match) ? rawRule.match : {};
      const ruleId = String(rawRule.rule_id ?? rawRule.id ?? "");
      if (!ruleId) continue;
      rules.push({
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
        ...(rawRule.op === "add" || rawRule.op === "override" || rawRule.op === "disable"
          ? { op: rawRule.op }
          : {}),
        ...(typeof rawRule.target_main_rule_id === "string"
          ? { target_main_rule_id: rawRule.target_main_rule_id }
          : {}),
        ruleset_id: release.ruleset_id,
        ruleset_slug: release.ruleset_slug,
        ruleset_version: release.ruleset_version,
        group_name: typeof rawRule.group_name === "string" ? rawRule.group_name : null,
      });
    }
  }
  return {
    ruleset_id: release.ruleset_id,
    ruleset_slug: release.ruleset_slug,
    ruleset_version: release.ruleset_version,
    project_id: release.project_id,
    rules,
  };
}

async function loadRulesetDraftSourcedRules(
  service: RulesService,
  tenantId: string,
  rulesetId: string,
  mode: "draft" | "active" = "draft",
): Promise<{
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_version: string;
  project_id: string;
  kind: "main" | "overlay";
  rules: SourcedRule[];
}> {
  const rs = await service.getRuleset(tenantId, rulesetId);
  if (mode === "active" && rs.active_ruleset_version) {
    try {
      const loaded = await loadReleaseSourcedRules(service, tenantId, rs.active_ruleset_version);
      return { ...loaded, kind: rs.kind ?? "overlay" };
    } catch (err) {
      if (!(err instanceof RulesError && err.status === 404)) {
        throw err;
      }
    }
  }
  const rows = await loadRulesetItemRows({ db: service.runtime.db }, tenantId, rs.id);
  const version = rs.active_ruleset_version ?? `draft:${rs.slug}`;
  return {
    ruleset_id: rs.id,
    ruleset_slug: rs.slug,
    ruleset_version: mode === "draft" ? `draft:${rs.slug}` : version,
    project_id: rs.project_id,
    kind: rs.kind ?? "overlay",
    rules: rows
      .filter((row: RuleItemRow) => Boolean(row.enabled))
      .map((row: RuleItemRow) => ({
        ...rowToRuleSource(row),
        ruleset_id: rs.id,
        ruleset_slug: rs.slug,
        ruleset_version: mode === "draft" ? `draft:${rs.slug}` : version,
        group_name: row.group_name ?? null,
      })),
  };
}

/**
 * Resolves pipeline and rule strategy independently. Pipelines no longer carry
 * implicit ruleset bindings; Main + Overlay composition is always explicit.
 */
export async function resolveSandboxPreviewContext(
  service: RulesService,
  tenantId: string,
  body: Record<string, unknown>,
): Promise<SandboxPreviewContext> {
  let selectedPipeline: PipelineDefinition | undefined;
  let pipelineProjectId: string | undefined;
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
    }
  } else if (pipelineProfileIdParam) {
    if (pipelineProfileIdParam === DEFAULT_PIPELINE.pipeline_id && !explicitProfileIdParam) {
      try {
        const profile = await resolvePipelineProfileByIdOrSlug(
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
        } else {
          selectedPipeline = profile.draft;
        }
      } catch {
        selectedPipeline = DEFAULT_PIPELINE;
      }
    } else {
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
      } else {
        selectedPipeline = profile.draft;
      }
    }
  }

  let rules: RuleSource[] | undefined;
  let rulesetProjectId: string | undefined;
  const appliedRulesets: AppliedRulesetInfo[] = [];
  const ruleProvenance: Record<string, RuleProvenance> = {};

  const recordComposedRules = (composed: SourcedRule[]) => {
    for (const rule of composed) {
      ruleProvenance[rule.id] = {
        ...(rule.ruleset_id ? { ruleset_id: rule.ruleset_id } : {}),
        ...(rule.ruleset_slug ? { ruleset_slug: rule.ruleset_slug } : {}),
        ...(rule.ruleset_version ? { ruleset_version: rule.ruleset_version } : {}),
        group_name: rule.group_name ?? null,
      };
    }
    return composed.map((rule) => ({
      id: rule.id,
      type: rule.type,
      match_mode: rule.match_mode,
      match_pattern: rule.match_pattern,
      priority: rule.priority,
      payload: rule.payload,
      starts_at: rule.starts_at,
      expires_at: rule.expires_at,
      enabled: rule.enabled,
      ...(rule.conditions ? { conditions: rule.conditions } : {}),
    }));
  };

  const mainRulesetVersion =
    typeof body.main_ruleset_version === "string" && body.main_ruleset_version.trim() !== ""
      ? body.main_ruleset_version.trim()
      : undefined;
  const overlayRulesetVersion =
    typeof body.overlay_ruleset_version === "string" && body.overlay_ruleset_version.trim() !== ""
      ? body.overlay_ruleset_version.trim()
      : undefined;
  const overlayRulesetId =
    typeof body.overlay_ruleset_id === "string" && body.overlay_ruleset_id.trim() !== ""
      ? body.overlay_ruleset_id.trim()
      : undefined;
  const rulesetMode = body.ruleset_mode === "active" ? "active" : "draft";
  const composeWithMain = body.compose_with_main !== false;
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
  } else if (mainRulesetVersion || overlayRulesetVersion || overlayRulesetId) {
    let mainRules: SourcedRule[] = [];
    if (mainRulesetVersion) {
      const mainLoaded = await loadReleaseSourcedRules(service, tenantId, mainRulesetVersion);
      rulesetProjectId = mainLoaded.project_id;
      mainRules = mainLoaded.rules;
      appliedRulesets.push({
        ruleset_id: mainLoaded.ruleset_id,
        ruleset_slug: mainLoaded.ruleset_slug,
        ruleset_version: mainLoaded.ruleset_version,
        binding_order: 0,
      });
    } else if (explicitProjectId ?? pipelineProjectId) {
      const projectMain = await getMainRulesetRow(
        service.runtime,
        tenantId,
        (explicitProjectId ?? pipelineProjectId)!,
      );
      if (projectMain?.active_ruleset_version) {
        const mainLoaded = await loadReleaseSourcedRules(
          service,
          tenantId,
          projectMain.active_ruleset_version,
        );
        rulesetProjectId = mainLoaded.project_id;
        mainRules = mainLoaded.rules;
        appliedRulesets.push({
          ruleset_id: mainLoaded.ruleset_id,
          ruleset_slug: mainLoaded.ruleset_slug,
          ruleset_version: mainLoaded.ruleset_version,
          binding_order: 0,
        });
      }
    }
    let overlayRules: SourcedRule[] = [];
    if (overlayRulesetVersion) {
      const ovLoaded = await loadReleaseSourcedRules(service, tenantId, overlayRulesetVersion);
      if (!rulesetProjectId) rulesetProjectId = ovLoaded.project_id;
      else if (rulesetProjectId !== ovLoaded.project_id) {
        throw new RulesError(
          400,
          "cross_project_operation_forbidden",
          "overlay ruleset belongs to a different project",
        );
      }
      overlayRules = ovLoaded.rules;
      appliedRulesets.push({
        ruleset_id: ovLoaded.ruleset_id,
        ruleset_slug: ovLoaded.ruleset_slug,
        ruleset_version: ovLoaded.ruleset_version,
        binding_order: appliedRulesets.length,
      });
    } else if (overlayRulesetId) {
      const ovLoaded = await loadRulesetDraftSourcedRules(
        service,
        tenantId,
        overlayRulesetId,
        rulesetMode,
      );
      if (!rulesetProjectId) rulesetProjectId = ovLoaded.project_id;
      else if (rulesetProjectId !== ovLoaded.project_id) {
        throw new RulesError(
          400,
          "cross_project_operation_forbidden",
          "overlay ruleset belongs to a different project",
        );
      }
      overlayRules = ovLoaded.rules;
      appliedRulesets.push({
        ruleset_id: ovLoaded.ruleset_id,
        ruleset_slug: ovLoaded.ruleset_slug,
        ruleset_version: ovLoaded.ruleset_version,
        binding_order: appliedRulesets.length,
      });
    }
    rules = recordComposedRules(composeRuleSourcesWithOverlay(mainRules, overlayRules));
  } else if (typeof body.ruleset_id === "string" && body.ruleset_id.trim() !== "") {
    const loaded = await loadRulesetDraftSourcedRules(
      service,
      tenantId,
      body.ruleset_id.trim(),
      rulesetMode,
    );
    rulesetProjectId = loaded.project_id;
    if (loaded.kind === "overlay" && composeWithMain) {
      const mainRow = await getMainRulesetRow(service.runtime, tenantId, loaded.project_id);
      if (mainRow && mainRow.id !== loaded.ruleset_id && mainRow.active_ruleset_version) {
        const mainLoaded = await loadReleaseSourcedRules(
          service,
          tenantId,
          mainRow.active_ruleset_version,
        );
        appliedRulesets.push({
          ruleset_id: mainLoaded.ruleset_id,
          ruleset_slug: mainLoaded.ruleset_slug,
          ruleset_version: mainLoaded.ruleset_version,
          binding_order: 0,
        });
        appliedRulesets.push({
          ruleset_id: loaded.ruleset_id,
          ruleset_slug: loaded.ruleset_slug,
          ruleset_version: loaded.ruleset_version,
          binding_order: 1,
        });
        rules = recordComposedRules(composeRuleSourcesWithOverlay(mainLoaded.rules, loaded.rules));
      }
    }
    if (!rules) {
      appliedRulesets.push({
        ruleset_id: loaded.ruleset_id,
        ruleset_slug: loaded.ruleset_slug,
        ruleset_version: loaded.ruleset_version,
        binding_order: 0,
      });
      rules = recordComposedRules(loaded.rules);
    }
  } else if (typeof body.ruleset_version === "string" && body.ruleset_version.trim() !== "") {
    const loaded = await loadReleaseSourcedRules(service, tenantId, body.ruleset_version.trim());
    rulesetProjectId = loaded.project_id;
    const rs = await service.getRuleset(tenantId, loaded.ruleset_id);
    if ((rs.kind ?? "overlay") === "overlay" && composeWithMain) {
      const mainRow = await getMainRulesetRow(service.runtime, tenantId, loaded.project_id);
      if (mainRow && mainRow.id !== loaded.ruleset_id && mainRow.active_ruleset_version) {
        const mainLoaded = await loadReleaseSourcedRules(
          service,
          tenantId,
          mainRow.active_ruleset_version,
        );
        appliedRulesets.push({
          ruleset_id: mainLoaded.ruleset_id,
          ruleset_slug: mainLoaded.ruleset_slug,
          ruleset_version: mainLoaded.ruleset_version,
          binding_order: 0,
        });
        appliedRulesets.push({
          ruleset_id: loaded.ruleset_id,
          ruleset_slug: loaded.ruleset_slug,
          ruleset_version: loaded.ruleset_version,
          binding_order: 1,
        });
        rules = recordComposedRules(composeRuleSourcesWithOverlay(mainLoaded.rules, loaded.rules));
      }
    }
    if (!rules) {
      appliedRulesets.push({
        ruleset_id: loaded.ruleset_id,
        ruleset_slug: loaded.ruleset_slug,
        ruleset_version: loaded.ruleset_version,
        binding_order: 0,
      });
      rules = recordComposedRules(loaded.rules);
    }
  } else if (explicitRulesetIds && explicitRulesetIds.length > 0) {
    const merged: SourcedRule[] = [];
    for (let bindingOrder = 0; bindingOrder < explicitRulesetIds.length; bindingOrder += 1) {
      const rsId = explicitRulesetIds[bindingOrder]!;
      const loaded = await loadRulesetDraftSourcedRules(service, tenantId, rsId, "active");
      if (!rulesetProjectId) rulesetProjectId = loaded.project_id;
      else if (rulesetProjectId !== loaded.project_id) {
        throw new RulesError(
          400,
          "cross_project_operation_forbidden",
          "All preview rulesets must belong to the same project",
        );
      }
      appliedRulesets.push({
        ruleset_id: loaded.ruleset_id,
        ruleset_slug: loaded.ruleset_slug,
        ruleset_version: loaded.ruleset_version,
        binding_order: bindingOrder,
      });
      merged.push(...loaded.rules);
    }
    merged.sort(
      (left, right) => right.priority - left.priority || left.id.localeCompare(right.id),
    );
    rules = recordComposedRules(merged);
  } else if (
    pipelineProfileIdParam ||
    pipelineVersionParam ||
    body.personalization !== undefined ||
    body.user_context !== undefined ||
    (typeof body.ranking_endpoint_slug === "string" && body.ranking_endpoint_slug.trim() !== "")
  ) {
    // Pipeline-only or ranking-model-only preview runs with zero rules (never pulls implicit pipeline bindings).
    rules = [];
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
    ...(isRecord(body.user_context) ? { userContext: body.user_context } : {}),
    ...(isRecord(body.personalization) ? { personalization: body.personalization } : {}),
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
    ...(context.userContext ? { user_context: context.userContext } : {}),
    ...(context.personalization ? { personalization: context.personalization } : {}),
    ...context.rulesetMeta,
  };
}
