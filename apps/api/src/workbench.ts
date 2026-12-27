import type { Context, Hono } from "hono";
import {
  checkProjectAiCapability,
  DEFAULT_LLM_MAX_TOKENS,
  ProjectAdapterError,
  requireAuth,
  resolveRuntimeLlmClient,
  resolveTenantProject,
  tryGenerateStructured,
  type LlmClient,
  type LlmClientResolver,
  type PlatformDatabase,
  type PlatformEnv,
  type ProjectAdapterResolver,
} from "@verqua/platform";
import {
  buildSandboxPreviewInput,
  composeRuleSourcesWithOverlay,
  getPipelineProfile,
  getPipelineVersionByVersion,
  listPipelineProfiles,
  listPipelineVersions,
  parseRuleInput,
  resolveSandboxPreviewContext,
  RulesError,
  type AppliedRuleInfo,
  type AppliedRulesetInfo,
  type ConflictSummary,
  type RuleProvenance,
  type RuleSource,
  type RulesService,
  type SandboxPreviewContext,
  type SandboxPreviewResult,
  type SerpQueryDiff,
} from "@verqua/rules";
import { DEFAULT_PIPELINE_VERSION, type PipelineDefinition } from "@verqua/runtime";
import { normalizeQuery, queryHash, type ParsedQuery } from "@verqua/shared";

interface WorkbenchDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  now?: () => Date;
  adapterResolver: ProjectAdapterResolver;
  rulesService: RulesService;
  llmClient?: LlmClient | null;
  llmClientResolver?: LlmClientResolver;
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function trimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function ruleMatchesQuery(rule: RuleSource, normalizedQuery: string): boolean {
  const pattern = normalizeQuery(rule.match_pattern ?? "");
  switch (rule.match_mode) {
    case "any":
      return true;
    case "exact":
      return pattern === normalizedQuery;
    case "contains":
      return normalizedQuery.includes(pattern);
    case "regex":
      try {
        return new RegExp(pattern, "iu").test(normalizedQuery);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

/* ------------------------------------------------------------------ */
/* Selection types & parsing                                           */
/* ------------------------------------------------------------------ */

export interface WorkbenchSelectionInput {
  bare?: boolean;
  pipeline_profile_id?: string;
  pipeline_version?: string;
  pipeline_mode?: "draft" | "active";
  ruleset_id?: string;
  ruleset_version?: string;
  ruleset_mode?: "draft" | "active";
  overlay_ruleset_id?: string;
  overlay_ruleset_version?: string;
  overlay_ruleset_mode?: "draft" | "active";
}

export interface WorkbenchPipelineSelection {
  profile_id: string | null;
  profile_slug: string;
  profile_name: string | null;
  version: string;
  status: string | null;
  source: "online" | "draft" | "version" | "profile_active" | "default";
}

export interface WorkbenchRulesetSelection {
  ruleset_id: string | null;
  ruleset_slug: string | null;
  ruleset_name: string | null;
  version: string | null;
  status: string | null;
  source: "online" | "draft" | "version" | "active" | "none";
}

export interface WorkbenchSelectionInfo {
  mode: "online" | "custom";
  pipeline: WorkbenchPipelineSelection;
  ruleset: WorkbenchRulesetSelection | null;
  overlay_ruleset?: WorkbenchRulesetSelection | null;
  applied_rulesets: AppliedRulesetInfo[];
}

export interface WorkbenchRuleDetail {
  rule_id: string;
  type: string;
  match_mode: string;
  match_pattern: string;
  priority: number;
  payload: Record<string, unknown>;
  group_name: string | null;
  ruleset_id: string | null;
  ruleset_slug: string | null;
  ruleset_version: string | null;
}

export interface WorkbenchMatchedRule extends Omit<WorkbenchRuleDetail, "rule_id"> {
  id: string;
}

export interface WorkbenchEngineItem {
  item_id: string;
  title: string;
  score: number;
  rank: number;
  category?: string;
  price?: number | null;
  brand?: string;
  shop_id?: string;
}

export interface WorkbenchEnginePayload {
  error?: string;
  message?: string;
  connector: { id: string; name: string; type: string } | null;
  ruleset_version: string | null;
  blocklist_version: string | null;
  matched_rules: WorkbenchMatchedRule[];
  rule_details: WorkbenchRuleDetail[];
  applied_rules: AppliedRuleInfo[];
  applied_rulesets: AppliedRulesetInfo[];
  selection: WorkbenchSelectionInfo;
  baseline_selection?: WorkbenchSelectionInfo;
  candidate_selection?: WorkbenchSelectionInfo;
  blocklist_blocked: boolean;
  blocked_item_ids: string[];
  before_items: WorkbenchEngineItem[];
  after_items: WorkbenchEngineItem[];
  effective_query: string;
  expanded_queries: string[];
  parsed_query?: ParsedQuery | null;
  es_dsl_preview?: Record<string, unknown> | null;
  warnings: unknown[];
  serp_diff: SerpQueryDiff | null;
  conflicts?: ConflictSummary;
}

function defaultPipelineSelection(): WorkbenchPipelineSelection {
  return {
    profile_id: null,
    profile_slug: "default",
    profile_name: null,
    version: DEFAULT_PIPELINE_VERSION,
    status: "system_preset",
    source: "default",
  };
}

export function parseWorkbenchSelectionInput(
  raw: Record<string, unknown>,
): WorkbenchSelectionInput {
  const out: WorkbenchSelectionInput = {};
  if (raw.bare === true || raw.bare === "true" || raw.bare === "1") {
    out.bare = true;
  }
  const pipelineProfileId =
    trimmed(raw.pipeline_profile_id) ?? trimmed(raw.pipeline_id) ?? trimmed(raw.pipeline_profile);
  if (pipelineProfileId) out.pipeline_profile_id = pipelineProfileId;
  const pipelineVersion = trimmed(raw.pipeline_version);
  if (pipelineVersion) out.pipeline_version = pipelineVersion;
  if (raw.pipeline_mode !== undefined && raw.pipeline_mode !== "") {
    if (raw.pipeline_mode !== "draft" && raw.pipeline_mode !== "active") {
      throw new RulesError(400, "invalid_request", "pipeline_mode must be draft or active");
    }
    out.pipeline_mode = raw.pipeline_mode;
  }
  const rulesetId = trimmed(raw.ruleset_id);
  if (rulesetId) out.ruleset_id = rulesetId;
  const rulesetVersion = trimmed(raw.ruleset_version);
  if (rulesetVersion) out.ruleset_version = rulesetVersion;
  if (raw.ruleset_mode !== undefined && raw.ruleset_mode !== "") {
    if (raw.ruleset_mode !== "draft" && raw.ruleset_mode !== "active") {
      throw new RulesError(400, "invalid_request", "ruleset_mode must be draft or active");
    }
    out.ruleset_mode = raw.ruleset_mode;
  }
  const overlayRulesetId = trimmed(raw.overlay_ruleset_id);
  if (overlayRulesetId) out.overlay_ruleset_id = overlayRulesetId;
  const overlayRulesetVersion = trimmed(raw.overlay_ruleset_version);
  if (overlayRulesetVersion) out.overlay_ruleset_version = overlayRulesetVersion;
  if (raw.overlay_ruleset_mode !== undefined && raw.overlay_ruleset_mode !== "") {
    if (raw.overlay_ruleset_mode !== "draft" && raw.overlay_ruleset_mode !== "active") {
      throw new RulesError(400, "invalid_request", "overlay_ruleset_mode must be draft or active");
    }
    out.overlay_ruleset_mode = raw.overlay_ruleset_mode;
  }
  return out;
}

const SIDE_KEYS = [
  "bare",
  "pipeline_profile_id",
  "pipeline_id",
  "pipeline_profile",
  "pipeline_version",
  "pipeline_mode",
  "ruleset_id",
  "ruleset_version",
  "ruleset_mode",
  "overlay_ruleset_id",
  "overlay_ruleset_version",
  "overlay_ruleset_mode",
] as const;

function parseSideSelection(
  raw: Record<string, unknown>,
  side: "baseline" | "candidate",
): { present: boolean; input: WorkbenchSelectionInput } {
  const nested = raw[side];
  if (isRecord(nested)) {
    return { present: true, input: parseWorkbenchSelectionInput(nested) };
  }
  const prefixed: Record<string, unknown> = {};
  let present = false;
  for (const key of SIDE_KEYS) {
    const value = raw[`${side}_${key}`];
    if (value !== undefined && value !== "") {
      prefixed[key] = value;
      present = true;
    }
  }
  if (!present) return { present: false, input: {} };
  return { present: true, input: parseWorkbenchSelectionInput(prefixed) };
}

export function hasCustomSelection(input: WorkbenchSelectionInput): boolean {
  return Boolean(
    input.bare ||
      input.pipeline_profile_id ||
      input.pipeline_version ||
      input.ruleset_id ||
      input.ruleset_version ||
      input.overlay_ruleset_id ||
      input.overlay_ruleset_version,
  );
}

/* ------------------------------------------------------------------ */
/* Rule / release mapping helpers                                      */
/* ------------------------------------------------------------------ */

interface ResolvedRules {
  rules: RuleSource[];
  provenance: Record<string, RuleProvenance>;
}

function rulesFromRelease(release: {
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_version: string;
  compiled_payload: unknown;
}): ResolvedRules {
  const payload = isRecord(release.compiled_payload) ? release.compiled_payload : {};
  const rawRules = Array.isArray(payload.rules) ? payload.rules.filter(isRecord) : [];
  const rules: RuleSource[] = [];
  const provenance: Record<string, RuleProvenance> = {};
  for (const raw of rawRules) {
    const match = isRecord(raw.match) ? raw.match : {};
    const ruleId = String(raw.rule_id ?? raw.id ?? "");
    if (!ruleId) continue;
    rules.push({
      id: ruleId,
      type: raw.type as RuleSource["type"],
      match_mode: String(match.mode ?? "any") as RuleSource["match_mode"],
      match_pattern: String(match.pattern ?? ""),
      priority: Number(raw.priority ?? 0),
      payload: (isRecord(raw.payload) ? raw.payload : {}) as RuleSource["payload"],
      starts_at: typeof raw.starts_at === "string" ? raw.starts_at : null,
      expires_at: typeof raw.expires_at === "string" ? raw.expires_at : null,
      enabled: true,
      ...(isRecord(raw.conditions)
        ? { conditions: raw.conditions as Record<string, string[]> }
        : {}),
      ...(raw.op === "add" || raw.op === "override" || raw.op === "disable"
        ? { op: raw.op }
        : {}),
      ...(typeof raw.target_main_rule_id === "string"
        ? { target_main_rule_id: raw.target_main_rule_id }
        : {}),
    });
    provenance[ruleId] = {
      ruleset_id: release.ruleset_id,
      ruleset_slug: release.ruleset_slug,
      ruleset_version: release.ruleset_version,
      group_name: typeof raw.group_name === "string" ? raw.group_name : null,
    };
  }
  return { rules, provenance };
}

async function rulesFromRulesetItems(
  service: RulesService,
  tenantId: string,
  ruleset: { id: string; slug: string; active_ruleset_version?: string | null },
  versionLabel: string,
): Promise<ResolvedRules> {
  const items = await service.listRules(tenantId, ruleset.id);
  const rules: RuleSource[] = [];
  const provenance: Record<string, RuleProvenance> = {};
  for (const item of items) {
    if (!item.enabled) continue;
    rules.push({
      id: item.id,
      type: item.type as RuleSource["type"],
      match_mode: item.match.mode as RuleSource["match_mode"],
      match_pattern: item.match.pattern,
      priority: item.priority,
      payload: item.payload as RuleSource["payload"],
      starts_at: item.starts_at,
      expires_at: item.expires_at,
      enabled: item.enabled,
      ...(item.conditions && Object.keys(item.conditions).length > 0
        ? { conditions: item.conditions }
        : {}),
      ...(item.op && item.op !== "add" ? { op: item.op } : {}),
      ...(item.target_main_rule_id ? { target_main_rule_id: item.target_main_rule_id } : {}),
    });
    provenance[item.id] = {
      ruleset_id: ruleset.id,
      ruleset_slug: ruleset.slug,
      ruleset_version: versionLabel,
      group_name: item.group_name ?? null,
    };
  }
  return { rules, provenance };
}

/* ------------------------------------------------------------------ */
/* Online + explicit selection resolution                              */
/* ------------------------------------------------------------------ */

interface OnlinePipelineInfo {
  profile_id: string;
  profile_slug: string;
  profile_name: string;
  version: string;
  status: string;
}

async function resolveOnlinePipeline(
  deps: WorkbenchDeps,
  tenantId: string,
  project: { id: string; slug: string },
): Promise<OnlinePipelineInfo | null> {
  const runtime = deps.rulesService.runtime;
  const profiles = await listPipelineProfiles(runtime, tenantId, {
    project_id: project.id,
  });
  if (profiles.length === 0) return null;

  let gatewayPipelineVersion: string | null = null;
  try {
    const nodes = await deps.db.all<{
      project_slugs_json: string | null;
      active_versions_json: string | null;
    }>(
      `SELECT project_slugs_json, active_versions_json
       FROM gateway_nodes WHERE tenant_id = ?
       ORDER BY last_heartbeat_at DESC, id ASC`,
      [tenantId],
    );
    for (const node of nodes) {
      const slugs = safeJson<unknown>(node.project_slugs_json, []);
      if (!Array.isArray(slugs) || !slugs.includes(project.slug)) continue;
      const active = safeJson<Record<string, unknown>>(node.active_versions_json, {});
      const pipeline = typeof active.pipeline === "string" ? active.pipeline.trim() : "";
      if (pipeline) {
        gatewayPipelineVersion = pipeline;
        break;
      }
    }
  } catch {
    gatewayPipelineVersion = null;
  }

  let chosen: (typeof profiles)[number] | null = null;
  let chosenVersion: string | null = null;
  if (gatewayPipelineVersion) {
    for (const profile of profiles) {
      if (profile.active_version === gatewayPipelineVersion) {
        chosen = profile;
        chosenVersion = profile.active_version;
        break;
      }
      const versions = await listPipelineVersions(runtime, tenantId, profile.id).catch(
        () => [],
      );
      const match = versions.find(
        (version) =>
          version.pipeline_version === gatewayPipelineVersion && version.status === "active",
      );
      if (match) {
        chosen = profile;
        chosenVersion = match.pipeline_version;
        break;
      }
    }
  }
  if (!chosen) {
    const activeProfiles = profiles.filter((profile) => Boolean(profile.active_version));
    if (activeProfiles.length > 0) {
      const preferred =
        activeProfiles.find((profile) => profile.is_default) ??
        activeProfiles.find((profile) => profile.slug === "default") ??
        activeProfiles[0]!;
      chosen = preferred;
      chosenVersion = preferred.active_version;
    }
  }
  if (!chosen || !chosenVersion) return null;
  try {
    const versionRow = await getPipelineVersionByVersion(runtime, tenantId, chosenVersion);
    if (versionRow.project_id !== project.id) return null;
    return {
      profile_id: chosen.id,
      profile_slug: chosen.slug,
      profile_name: chosen.name,
      version: versionRow.pipeline_version,
      status: versionRow.status,
    };
  } catch {
    return null;
  }
}

interface ResolvedPipelineOverride {
  body: Record<string, unknown>;
  info: WorkbenchPipelineSelection;
}

async function resolvePipelineOverride(
  service: RulesService,
  tenantId: string,
  project: { id: string },
  input: WorkbenchSelectionInput,
): Promise<ResolvedPipelineOverride | null> {
  if (!input.pipeline_version && !input.pipeline_profile_id) return null;
  if (input.pipeline_version) {
    const row = await getPipelineVersionByVersion(
      service.runtime,
      tenantId,
      input.pipeline_version,
    );
    if (row.project_id !== project.id) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "Pipeline version belongs to a different project",
      );
    }
    let profile = null;
    if (input.pipeline_profile_id) {
      profile = await getPipelineProfile(service.runtime, tenantId, input.pipeline_profile_id);
      if (profile.project_id !== project.id) {
        throw new RulesError(
          400,
          "cross_project_operation_forbidden",
          "Pipeline profile belongs to a different project",
        );
      }
      if (row.profile_id !== profile.id) {
        throw new RulesError(
          400,
          "invalid_request",
          "pipeline_version does not belong to pipeline_profile_id",
        );
      }
    } else {
      profile = await getPipelineProfile(service.runtime, tenantId, row.profile_id);
    }
    return {
      body: { pipeline_version: row.pipeline_version },
      info: {
        profile_id: profile.id,
        profile_slug: profile.slug,
        profile_name: profile.name,
        version: row.pipeline_version,
        status: row.status,
        source: "version",
      },
    };
  }
  const profile = await getPipelineProfile(
    service.runtime,
    tenantId,
    input.pipeline_profile_id!,
  );
  if (profile.project_id !== project.id) {
    throw new RulesError(
      400,
      "cross_project_operation_forbidden",
      "Pipeline profile belongs to a different project",
    );
  }
  const mode = input.pipeline_mode === "active" ? "active" : "draft";
  if (mode === "active") {
    if (!profile.active_version) {
      throw new RulesError(
        404,
        "active_pipeline_not_found",
        "Pipeline profile has no active version",
      );
    }
    const versions = await listPipelineVersions(service.runtime, tenantId, profile.id);
    const versionRow = versions.find(
      (version) => version.pipeline_version === profile.active_version,
    );
    return {
      body: { pipeline_profile_id: profile.id, pipeline_mode: "active" },
      info: {
        profile_id: profile.id,
        profile_slug: profile.slug,
        profile_name: profile.name,
        version: profile.active_version,
        status: versionRow?.status ?? "active",
        source: "profile_active",
      },
    };
  }
  return {
    body: { pipeline_profile_id: profile.id, pipeline_mode: "draft" },
    info: {
      profile_id: profile.id,
      profile_slug: profile.slug,
      profile_name: profile.name,
      version: profile.draft_version,
      status: "draft",
      source: "draft",
    },
  };
}

interface ResolvedRulesetOverride {
  rules: RuleSource[];
  provenance: Record<string, RuleProvenance>;
  applied: AppliedRulesetInfo;
  info: WorkbenchRulesetSelection;
}

async function resolveRulesetOverride(
  service: RulesService,
  tenantId: string,
  project: { id: string },
  rulesets: Array<{
    id: string;
    project_id: string;
    slug: string;
    name: string;
    active_ruleset_version: string | null;
  }>,
  input: WorkbenchSelectionInput,
): Promise<ResolvedRulesetOverride | null> {
  if (!input.ruleset_id && !input.ruleset_version) return null;
  let ruleset = input.ruleset_id
    ? rulesets.find((entry) => entry.id === input.ruleset_id)
    : undefined;
  if (input.ruleset_id && !ruleset) {
    const row = await service.getRuleset(tenantId, input.ruleset_id).catch(() => null);
    if (row && row.project_id !== project.id) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "Ruleset belongs to a different project",
      );
    }
    throw new RulesError(404, "ruleset_not_found", "Ruleset not found");
  }

  if (input.ruleset_version) {
    const release = await service.getRelease(tenantId, input.ruleset_version);
    if (release.project_id !== project.id) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "Ruleset release belongs to a different project",
      );
    }
    if (ruleset && release.ruleset_id !== ruleset.id) {
      throw new RulesError(
        400,
        "invalid_request",
        "ruleset_version does not belong to ruleset_id",
      );
    }
    const resolved = rulesFromRelease(release);
    const rs =
      rulesets.find((entry) => entry.id === release.ruleset_id) ??
      (await service.getRuleset(tenantId, release.ruleset_id).catch(() => null));
    return {
      ...resolved,
      applied: {
        ruleset_id: release.ruleset_id,
        ruleset_slug: release.ruleset_slug,
        ruleset_version: release.ruleset_version,
        binding_order: 0,
      },
      info: {
        ruleset_id: release.ruleset_id,
        ruleset_slug: release.ruleset_slug,
        ruleset_name: rs?.name ?? release.ruleset_slug,
        version: release.ruleset_version,
        status: release.status,
        source: "version",
      },
    };
  }

  const rs = ruleset!;
  const mode = input.ruleset_mode === "active" ? "active" : "draft";
  if (mode === "active") {
    if (!rs.active_ruleset_version) {
      throw new RulesError(
        404,
        "active_ruleset_not_found",
        "Ruleset has no active version",
      );
    }
    const release = await service
      .getRelease(tenantId, rs.active_ruleset_version)
      .catch(() => null);
    if (release && release.project_id === project.id) {
      const resolved = rulesFromRelease(release);
      return {
        ...resolved,
        applied: {
          ruleset_id: release.ruleset_id,
          ruleset_slug: release.ruleset_slug,
          ruleset_version: release.ruleset_version,
          binding_order: 0,
        },
        info: {
          ruleset_id: rs.id,
          ruleset_slug: rs.slug,
          ruleset_name: rs.name,
          version: release.ruleset_version,
          status: release.status,
          source: "active",
        },
      };
    }
    // Active version exists but no compiled release yet: fall back to current rule items.
    const versionLabel = rs.active_ruleset_version;
    const resolved = await rulesFromRulesetItems(service, tenantId, rs, versionLabel);
    return {
      ...resolved,
      applied: {
        ruleset_id: rs.id,
        ruleset_slug: rs.slug,
        ruleset_version: versionLabel,
        binding_order: 0,
      },
      info: {
        ruleset_id: rs.id,
        ruleset_slug: rs.slug,
        ruleset_name: rs.name,
        version: versionLabel,
        status: "active",
        source: "active",
      },
    };
  }

  const versionLabel = `draft:${rs.slug}`;
  const resolved = await rulesFromRulesetItems(service, tenantId, rs, versionLabel);
  return {
    ...resolved,
    applied: {
      ruleset_id: rs.id,
      ruleset_slug: rs.slug,
      ruleset_version: versionLabel,
      binding_order: 0,
    },
    info: {
      ruleset_id: rs.id,
      ruleset_slug: rs.slug,
      ruleset_name: rs.name,
      version: versionLabel,
      status: "draft",
      source: "draft",
    },
  };
}

/* ------------------------------------------------------------------ */
/* Engine diagnosis execution                                          */
/* ------------------------------------------------------------------ */

export interface WorkbenchEngineExecution {
  engine: WorkbenchEnginePayload;
  selection: WorkbenchSelectionInfo;
  ruleDetails: WorkbenchRuleDetail[];
  matchedRules: WorkbenchMatchedRule[];
  preview: SandboxPreviewResult | null;
}

export async function executeWorkbenchEngine(
  deps: WorkbenchDeps,
  input: {
    tenantId: string;
    project: { id: string; slug: string };
    query: string;
    env: "primary" | "staging";
    selection: WorkbenchSelectionInput;
    now: Date;
  },
): Promise<WorkbenchEngineExecution> {
  const { tenantId, project, query, env, selection: selectionInput, now } = input;
  const rulesets = await deps.rulesService.listRulesets(tenantId, {
    project_id: project.id,
  });
  const custom = hasCustomSelection(selectionInput);

  let context: SandboxPreviewContext;
  let selectionInfo: WorkbenchSelectionInfo;

  if (!custom) {
    const online = await resolveOnlinePipeline(deps, tenantId, project);
    let onlineContext: SandboxPreviewContext | null = null;
    let onlinePipeline: WorkbenchPipelineSelection | null = null;
    if (online) {
      try {
        onlineContext = await resolveSandboxPreviewContext(deps.rulesService, tenantId, {
          project_id: project.id,
          env,
          pipeline_version: online.version,
        });
        onlinePipeline = {
          profile_id: online.profile_id,
          profile_slug: online.profile_slug,
          profile_name: online.profile_name,
          version: online.version,
          status: online.status,
          source: "online",
        };
      } catch {
        onlineContext = null;
        onlinePipeline = null;
      }
    }
    const activeMain =
      rulesets.find((entry) => entry.kind === "main" && Boolean(entry.active_ruleset_version)) ??
      rulesets.find((entry) => Boolean(entry.active_ruleset_version)) ??
      null;
    if (online && onlineContext && onlinePipeline) {
      if (onlineContext.rules.length === 0 && activeMain?.active_ruleset_version) {
        const mainCtx = await resolveSandboxPreviewContext(deps.rulesService, tenantId, {
          project_id: project.id,
          env,
          pipeline_version: online.version,
          ruleset_version: activeMain.active_ruleset_version,
        });
        onlineContext = mainCtx;
      }
      context = onlineContext;
      const applied = context.appliedRulesets ?? [];
      const primary = applied[0];
      const activeRuleset = primary
        ? rulesets.find((entry) => entry.id === primary.ruleset_id) ?? null
        : null;
      const primaryIsActive =
        Boolean(primary) &&
        activeRuleset?.active_ruleset_version === primary?.ruleset_version;
      selectionInfo = {
        mode: "online",
        pipeline: onlinePipeline,
        ruleset: primary
          ? {
              ruleset_id: primary.ruleset_id,
              ruleset_slug: primary.ruleset_slug,
              ruleset_name: activeRuleset?.name ?? primary.ruleset_slug,
              version: primary.ruleset_version,
              status: primaryIsActive ? "active" : null,
              source: primaryIsActive ? "online" : "draft",
            }
          : null,
        overlay_ruleset: null,
        applied_rulesets: applied,
      };
    } else {
      const activeRuleset = activeMain;
      const body: Record<string, unknown> = activeRuleset
        ? { project_id: project.id, env, ruleset_id: activeRuleset.id, ruleset_mode: "active" }
        : { project_id: project.id, env, rules: [] };
      context = await resolveSandboxPreviewContext(deps.rulesService, tenantId, body);
      selectionInfo = {
        mode: "online",
        pipeline: defaultPipelineSelection(),
        ruleset: activeRuleset
          ? {
              ruleset_id: activeRuleset.id,
              ruleset_slug: activeRuleset.slug,
              ruleset_name: activeRuleset.name,
              version: activeRuleset.active_ruleset_version,
              status: "active",
              source: "online",
            }
          : null,
        overlay_ruleset: null,
        applied_rulesets: context.appliedRulesets ?? [],
      };
    }
  } else {
    const activeMain =
      rulesets.find((entry) => entry.kind === "main" && Boolean(entry.active_ruleset_version)) ??
      rulesets.find((entry) => Boolean(entry.active_ruleset_version)) ??
      null;
    const hasOverlayInput = Boolean(
      selectionInput.overlay_ruleset_id || selectionInput.overlay_ruleset_version,
    );
    const rulesetOverride = selectionInput.bare
      ? null
      : selectionInput.ruleset_id || selectionInput.ruleset_version
        ? await resolveRulesetOverride(
            deps.rulesService,
            tenantId,
            project,
            rulesets,
            selectionInput,
          )
        : hasOverlayInput && activeMain?.active_ruleset_version
          ? await resolveRulesetOverride(deps.rulesService, tenantId, project, rulesets, {
              ruleset_version: activeMain.active_ruleset_version,
            })
          : null;
    const overlayOverride =
      !selectionInput.bare && hasOverlayInput
        ? await resolveRulesetOverride(deps.rulesService, tenantId, project, rulesets, {
            ...(selectionInput.overlay_ruleset_id
              ? { ruleset_id: selectionInput.overlay_ruleset_id }
              : {}),
            ...(selectionInput.overlay_ruleset_version
              ? { ruleset_version: selectionInput.overlay_ruleset_version }
              : {}),
            ...(selectionInput.overlay_ruleset_mode
              ? { ruleset_mode: selectionInput.overlay_ruleset_mode }
              : {}),
          })
        : null;
    const pipelineOverride = await resolvePipelineOverride(
      deps.rulesService,
      tenantId,
      project,
      selectionInput,
    );
    const pipelineInfo = pipelineOverride?.info ?? defaultPipelineSelection();
    let resolvedContext: SandboxPreviewContext;
    if (selectionInput.bare) {
      resolvedContext = await resolveSandboxPreviewContext(deps.rulesService, tenantId, {
        project_id: project.id,
        env,
        rules: [],
        ...(pipelineOverride?.body ?? {}),
      });
      resolvedContext.appliedRulesets = [];
      resolvedContext.ruleProvenance = {};
      resolvedContext.rulesetMeta = {};
    } else if (rulesetOverride || overlayOverride) {
      const mainSourced = rulesetOverride
        ? rulesetOverride.rules.map((rule) => ({
            ...rule,
            ruleset_id: rulesetOverride.applied.ruleset_id,
            ruleset_slug: rulesetOverride.applied.ruleset_slug,
            ruleset_version: rulesetOverride.applied.ruleset_version,
            group_name: rulesetOverride.provenance[rule.id]?.group_name ?? null,
          }))
        : [];
      const ovSourced = overlayOverride
        ? overlayOverride.rules.map((rule) => ({
            ...rule,
            ruleset_id: overlayOverride.applied.ruleset_id,
            ruleset_slug: overlayOverride.applied.ruleset_slug,
            ruleset_version: overlayOverride.applied.ruleset_version,
            group_name: overlayOverride.provenance[rule.id]?.group_name ?? null,
          }))
        : [];
      const composedSourced = overlayOverride
        ? composeRuleSourcesWithOverlay(mainSourced, ovSourced)
        : mainSourced;
      const composedProvenance: Record<string, RuleProvenance> = {};
      for (const rule of composedSourced) {
        composedProvenance[rule.id] = {
          ...(rule.ruleset_id ? { ruleset_id: rule.ruleset_id } : {}),
          ...(rule.ruleset_slug ? { ruleset_slug: rule.ruleset_slug } : {}),
          ...(rule.ruleset_version ? { ruleset_version: rule.ruleset_version } : {}),
          group_name: rule.group_name ?? null,
        };
      }
      const appliedList: AppliedRulesetInfo[] = [];
      if (rulesetOverride) appliedList.push({ ...rulesetOverride.applied, binding_order: 0 });
      if (overlayOverride) {
        appliedList.push({
          ...overlayOverride.applied,
          binding_order: appliedList.length,
        });
      }
      const primaryMeta = overlayOverride?.applied ?? rulesetOverride!.applied;
      resolvedContext = await resolveSandboxPreviewContext(deps.rulesService, tenantId, {
        project_id: project.id,
        env,
        rules: composedSourced.map(({ ruleset_id: _rid, ruleset_slug: _rslug, ruleset_version: _rver, group_name: _gn, ...rest }) => rest),
        ...(pipelineOverride?.body ?? {}),
      });
      resolvedContext.appliedRulesets = appliedList;
      resolvedContext.ruleProvenance = composedProvenance;
      resolvedContext.rulesetMeta = {
        ruleset_id: primaryMeta.ruleset_id,
        ruleset_slug: primaryMeta.ruleset_slug,
        ruleset_version: primaryMeta.ruleset_version,
      };
    } else {
      const body: Record<string, unknown> = {
        project_id: project.id,
        env,
        ...(pipelineOverride?.body ?? {}),
      };
      if (!pipelineOverride) body.rules = [];
      resolvedContext = await resolveSandboxPreviewContext(deps.rulesService, tenantId, body);
    }
    context = resolvedContext;
    let rulesetInfo: WorkbenchRulesetSelection | null = selectionInput.bare
      ? {
          ruleset_id: null,
          ruleset_slug: null,
          ruleset_name: null,
          version: null,
          status: "bare",
          source: "none",
        }
      : (rulesetOverride?.info ?? null);
    if (
      !selectionInput.bare &&
      !rulesetInfo &&
      (context.appliedRulesets?.length ?? 0) > 0
    ) {
      const primary = context.appliedRulesets[0]!;
      const rs = rulesets.find((entry) => entry.id === primary.ruleset_id);
      const isActive = rs?.active_ruleset_version === primary.ruleset_version;
      rulesetInfo = {
        ruleset_id: primary.ruleset_id,
        ruleset_slug: primary.ruleset_slug,
        ruleset_name: rs?.name ?? primary.ruleset_slug,
        version: primary.ruleset_version,
        status: isActive ? "active" : null,
        source: isActive ? "online" : "draft",
      };
    }
    selectionInfo = {
      mode: "custom",
      pipeline: pipelineInfo,
      ruleset: rulesetInfo,
      overlay_ruleset: overlayOverride?.info ?? null,
      applied_rulesets: selectionInput.bare ? [] : (context.appliedRulesets ?? []),
    };
  }

  const rules = context.rules;
  const provenance = context.ruleProvenance ?? {};
  const ruleDetails: WorkbenchRuleDetail[] = rules.map((rule) => ({
    rule_id: rule.id,
    type: rule.type,
    match_mode: rule.match_mode,
    match_pattern: rule.match_pattern,
    priority: rule.priority,
    payload: (isRecord(rule.payload) ? rule.payload : {}) as Record<string, unknown>,
    group_name: provenance[rule.id]?.group_name ?? null,
    ruleset_id: provenance[rule.id]?.ruleset_id ?? null,
    ruleset_slug: provenance[rule.id]?.ruleset_slug ?? null,
    ruleset_version: provenance[rule.id]?.ruleset_version ?? null,
  }));
  const normalizedQuery = normalizeQuery(query);
  const nowMs = now.getTime();
  const matchedRules: WorkbenchMatchedRule[] = rules
    .filter((rule) => {
      if (rule.enabled === false) return false;
      if (rule.starts_at && Date.parse(rule.starts_at) > nowMs) return false;
      if (rule.expires_at && Date.parse(rule.expires_at) <= nowMs) return false;
      return ruleMatchesQuery(rule, normalizedQuery);
    })
    .map((rule) => {
      const detail = ruleDetails.find((entry) => entry.rule_id === rule.id);
      return {
        id: rule.id,
        type: rule.type,
        match_mode: rule.match_mode,
        match_pattern: rule.match_pattern,
        priority: rule.priority,
        payload: detail?.payload ?? {},
        group_name: detail?.group_name ?? null,
        ruleset_id: detail?.ruleset_id ?? null,
        ruleset_slug: detail?.ruleset_slug ?? null,
        ruleset_version: detail?.ruleset_version ?? null,
      };
    });

  let engine: WorkbenchEnginePayload;
  let preview: SandboxPreviewResult | null = null;
  try {
    const resolved = await deps.adapterResolver.resolve({
      tenantId,
      projectId: project.id,
      env,
    });
    const previewInput = buildSandboxPreviewInput(context, tenantId, query);
    preview = await deps.rulesService.preview({
      ...previewInput,
      adapter: resolved.adapter,
      now,
    });
    const result = preview.result;
    engine = {
      connector: resolved.connector,
      ruleset_version: selectionInfo.ruleset?.version ?? null,
      blocklist_version: result.blocklist_version,
      matched_rules: matchedRules,
      rule_details: ruleDetails,
      applied_rules: preview.applied_rules,
      applied_rulesets: preview.applied_rulesets,
      selection: selectionInfo,
      blocklist_blocked:
        Boolean(result.policy_blocked) || (result.blocked_item_ids?.length ?? 0) > 0,
      blocked_item_ids: result.blocked_item_ids ?? [],
      before_items: preview.before_items.map((item) => ({
        item_id: item.item_id,
        title: item.title,
        score: item.score,
        rank: item.rank,
        category: item.category ?? "",
        price: item.price ?? null,
        brand: item.brand ?? "",
        shop_id: item.shop_id ?? "",
      })),
      after_items: result.items.map((item) => ({
        item_id: item.item_id,
        title: item.title,
        score: item.score,
        rank: item.rank,
        category: item.category,
        price: item.price,
        brand: item.brand ?? "",
        shop_id: item.shop_id ?? "",
      })),
      effective_query: result.effective_query,
      expanded_queries: result.expanded_queries,
      ...(preview.parsed_query ? { parsed_query: preview.parsed_query } : {}),
      ...(preview.es_dsl_preview ? { es_dsl_preview: preview.es_dsl_preview } : {}),
      warnings: result.warnings,
      serp_diff: preview.serp_diff,
      conflicts: preview.conflicts,
    };
  } catch (error) {
    const code =
      error instanceof ProjectAdapterError
        ? error.code
        : error instanceof RulesError
          ? error.code
          : typeof (error as { code?: unknown })?.code === "string"
            ? String((error as { code: string }).code)
            : "engine_error";
    const message = error instanceof Error ? error.message : undefined;
    engine = {
      error: code,
      ...(message ? { message } : {}),
      connector: null,
      ruleset_version: selectionInfo.ruleset?.version ?? null,
      blocklist_version: null,
      matched_rules: matchedRules,
      rule_details: ruleDetails,
      applied_rules: [],
      applied_rulesets: selectionInfo.applied_rulesets,
      selection: selectionInfo,
      blocklist_blocked: false,
      blocked_item_ids: [],
      before_items: [],
      after_items: [],
      effective_query: query,
      expanded_queries: [],
      warnings: [],
      serp_diff: null,
    };
  }

  return { engine, selection: selectionInfo, ruleDetails, matchedRules, preview };
}

type DiffItem = SerpQueryDiff["items"][number];
type DiffRuleHit = SerpQueryDiff["matched_rules"][number];

function dedupeRuleHits(hits: DiffRuleHit[]): DiffRuleHit[] {
  const seen = new Set<string>();
  const out: DiffRuleHit[] = [];
  for (const hit of hits) {
    const key = `${hit.rule_id}:${hit.scope}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
  }
  return out;
}

function buildComparisonSerpDiff(
  query: string,
  baselineEngine: WorkbenchEnginePayload,
  candidateEngine: WorkbenchEnginePayload,
): SerpQueryDiff {
  const baseById = new Map(baselineEngine.after_items.map((item) => [item.item_id, item]));
  const candById = new Map(candidateEngine.after_items.map((item) => [item.item_id, item]));
  const blockedIds = new Set(candidateEngine.blocked_item_ids ?? []);

  const hitMap = new Map<string, DiffRuleHit[]>();
  const collectHits = (diff: SerpQueryDiff | null) => {
    if (!diff) return;
    for (const item of [...diff.items, ...diff.blocked_items]) {
      if (!item.item_id) continue;
      const existing = hitMap.get(item.item_id) ?? [];
      hitMap.set(item.item_id, dedupeRuleHits([...existing, ...(item.matched_rules ?? [])]));
    }
  };
  collectHits(baselineEngine.serp_diff);
  collectHits(candidateEngine.serp_diff);

  const items: DiffItem[] = [];
  const blockedItems: DiffItem[] = [];
  const seen = new Set<string>();

  const toDiffItem = (
    item: WorkbenchEngineItem,
    beforeItem: WorkbenchEngineItem | undefined,
    afterItem: WorkbenchEngineItem | undefined,
    movement: DiffItem["movement"],
  ): DiffItem => {
    const beforeRank = beforeItem ? beforeItem.rank : null;
    const afterRank = afterItem ? afterItem.rank : null;
    const beforeScore = beforeItem ? beforeItem.score : null;
    const afterScore = afterItem ? afterItem.score : null;
    return {
      item_id: item.item_id,
      title: item.title || item.item_id,
      category: item.category ?? "",
      brand: item.brand ?? "",
      shop_id: item.shop_id ?? "",
      price: item.price ?? 0,
      image_url: "",
      before_rank: beforeRank,
      after_rank: afterRank,
      movement,
      rank_delta:
        beforeRank !== null && afterRank !== null ? beforeRank - afterRank : null,
      before_score: beforeScore,
      after_score: afterScore,
      score_delta:
        beforeScore !== null && afterScore !== null
          ? Math.round((afterScore - beforeScore) * 1_000_000) / 1_000_000
          : null,
      matched_rules: hitMap.get(item.item_id) ?? [],
    };
  };

  for (const cand of candidateEngine.after_items) {
    if (seen.has(cand.item_id)) continue;
    seen.add(cand.item_id);
    const base = baseById.get(cand.item_id);
    const movement: DiffItem["movement"] = !base
      ? "new"
      : cand.rank < base.rank
        ? "up"
        : cand.rank > base.rank
          ? "down"
          : "same";
    items.push(toDiffItem(cand, base, cand, movement));
  }

  for (const base of baselineEngine.after_items) {
    if (seen.has(base.item_id) || candById.has(base.item_id)) continue;
    seen.add(base.item_id);
    if (blockedIds.has(base.item_id)) {
      blockedItems.push(toDiffItem(base, base, undefined, "blocked"));
    } else {
      items.push(toDiffItem(base, base, undefined, "blocked"));
    }
  }

  const matchedRules = dedupeRuleHits([
    ...(candidateEngine.serp_diff?.matched_rules ?? []),
    ...(baselineEngine.serp_diff?.matched_rules ?? []),
  ]);

  return {
    query,
    effective_query: candidateEngine.effective_query,
    expanded_queries: candidateEngine.expanded_queries,
    items,
    blocked_items: blockedItems,
    matched_rules: matchedRules,
    conflicts: candidateEngine.serp_diff?.conflicts ?? {
      blocking: [],
      warnings: [],
      conflicts: [],
    },
    warnings: candidateEngine.serp_diff?.warnings ?? [],
    policy_blocked: candidateEngine.blocklist_blocked,
  };
}

function summarizeSide(execution: WorkbenchEngineExecution) {
  const { engine, selection, ruleDetails, matchedRules } = execution;
  return {
    selection,
    effective_query: engine.effective_query,
    expanded_queries: engine.expanded_queries,
    blocklist_version: engine.blocklist_version,
    blocklist_blocked: engine.blocklist_blocked,
    matched_rules: matchedRules,
    rule_details: ruleDetails,
    applied_rulesets: engine.applied_rulesets,
    ...(engine.error ? { error: engine.error, message: engine.message } : {}),
  };
}

function mergeRuleDetails(
  baseDetails: WorkbenchRuleDetail[],
  candDetails: WorkbenchRuleDetail[],
): WorkbenchRuleDetail[] {
  const seen = new Set<string>();
  const out: WorkbenchRuleDetail[] = [];
  for (const detail of [...candDetails, ...baseDetails]) {
    if (seen.has(detail.rule_id)) continue;
    seen.add(detail.rule_id);
    out.push(detail);
  }
  return out;
}

function mergeMatchedRules(
  baseRules: WorkbenchMatchedRule[],
  candRules: WorkbenchMatchedRule[],
): WorkbenchMatchedRule[] {
  const seen = new Set<string>();
  const out: WorkbenchMatchedRule[] = [];
  for (const rule of [...candRules, ...baseRules]) {
    if (seen.has(rule.id)) continue;
    seen.add(rule.id);
    out.push(rule);
  }
  return out;
}

function buildDualComparisonEngine(
  query: string,
  baseline: WorkbenchEngineExecution,
  candidate: WorkbenchEngineExecution,
): WorkbenchEnginePayload {
  const serpDiff = buildComparisonSerpDiff(query, baseline.engine, candidate.engine);
  const error = candidate.engine.error ?? baseline.engine.error;
  const message = candidate.engine.error ? candidate.engine.message : baseline.engine.message;
  return {
    ...(error ? { error } : {}),
    ...(message ? { message } : {}),
    connector: candidate.engine.connector ?? baseline.engine.connector,
    ruleset_version: candidate.selection.ruleset?.version ?? null,
    blocklist_version: candidate.engine.blocklist_version ?? baseline.engine.blocklist_version,
    matched_rules: mergeMatchedRules(baseline.matchedRules, candidate.matchedRules),
    rule_details: mergeRuleDetails(baseline.ruleDetails, candidate.ruleDetails),
    applied_rules: candidate.engine.applied_rules,
    applied_rulesets: candidate.engine.applied_rulesets,
    selection: candidate.selection,
    baseline_selection: baseline.selection,
    candidate_selection: candidate.selection,
    blocklist_blocked: candidate.engine.blocklist_blocked,
    blocked_item_ids: candidate.engine.blocked_item_ids,
    before_items: baseline.engine.after_items,
    after_items: candidate.engine.after_items,
    effective_query: candidate.engine.effective_query,
    expanded_queries: candidate.engine.expanded_queries,
    ...(candidate.engine.parsed_query ? { parsed_query: candidate.engine.parsed_query } : {}),
    ...(candidate.engine.es_dsl_preview ? { es_dsl_preview: candidate.engine.es_dsl_preview } : {}),
    warnings: candidate.engine.warnings,
    serp_diff: serpDiff,
    conflicts: candidate.engine.conflicts,
  };
}

/* ------------------------------------------------------------------ */
/* Options endpoint (project-scoped selectable versions)               */
/* ------------------------------------------------------------------ */

async function buildWorkbenchOptions(
  deps: WorkbenchDeps,
  tenantId: string,
  project: { id: string; slug: string; name: string },
) {
  const runtime = deps.rulesService.runtime;
  const [profiles, rulesets] = await Promise.all([
    listPipelineProfiles(runtime, tenantId, { project_id: project.id }),
    deps.rulesService.listRulesets(tenantId, { project_id: project.id }),
  ]);

  const pipelines = [];
  for (const profile of profiles) {
    const versions = await listPipelineVersions(runtime, tenantId, profile.id).catch(() => []);
    pipelines.push({
      profile_id: profile.id,
      profile_slug: profile.slug,
      profile_name: profile.name,
      description: profile.description,
      is_default: Boolean(profile.is_default),
      active_version: profile.active_version,
      draft_version: profile.draft_version,
      versions: versions.map((version) => ({
        version: version.pipeline_version,
        status: version.status,
        created_at: version.created_at,
        activated_at: version.activated_at,
        published_at: version.published_at,
        is_active: version.pipeline_version === profile.active_version,
      })),
    });
  }

  const rulesetsOut = [];
  for (const ruleset of rulesets) {
    const releases = await deps.rulesService
      .listReleases(tenantId, { project_id: project.id, ruleset_id: ruleset.id })
      .catch(() => []);
    rulesetsOut.push({
      ruleset_id: ruleset.id,
      ruleset_slug: ruleset.slug,
      ruleset_name: ruleset.name,
      kind: ruleset.kind ?? "overlay",
      lifecycle_status: ruleset.lifecycle_status ?? "active",
      base_main_version: ruleset.base_main_version ?? null,
      is_ephemeral: Boolean(ruleset.is_ephemeral),
      active_ruleset_version: ruleset.active_ruleset_version,
      versions: releases.map((release) => ({
        version: release.ruleset_version,
        status: release.status,
        created_at: release.created_at,
        published_at: release.published_at,
        is_active: release.ruleset_version === ruleset.active_ruleset_version,
      })),
    });
  }

  const online = await resolveOnlinePipeline(deps, tenantId, project);
  const activeRuleset =
    rulesets.find((entry) => entry.kind === "main" && Boolean(entry.active_ruleset_version)) ??
    rulesets.find((entry) => Boolean(entry.active_ruleset_version)) ??
    null;
  return {
    project_id: project.id,
    online: {
      pipeline: online
        ? {
            profile_id: online.profile_id,
            profile_slug: online.profile_slug,
            profile_name: online.profile_name,
            version: online.version,
            status: online.status,
          }
        : null,
      ruleset: activeRuleset
        ? {
            ruleset_id: activeRuleset.id,
            ruleset_slug: activeRuleset.slug,
            ruleset_name: activeRuleset.name,
            version: activeRuleset.active_ruleset_version,
            status: "active",
          }
        : null,
    },
    pipelines,
    rulesets: rulesetsOut,
  };
}

/* ------------------------------------------------------------------ */
/* AI diagnosis (LLM + deterministic heuristic fallback)               */
/* ------------------------------------------------------------------ */

export const WORKBENCH_AI_ISSUES = [
  "zero_result",
  "category_drift",
  "relevance_drift",
  "ranking_anomaly",
  "rule_false_positive",
] as const;
export type WorkbenchAiIssue = (typeof WORKBENCH_AI_ISSUES)[number];

export const WORKBENCH_AI_ROOT_CAUSES = [
  "zero_result",
  "category_drift",
  "relevance_drift",
  "ranking_anomaly",
  "rule_false_positive",
  "healthy",
] as const;
export type WorkbenchAiRootCause = (typeof WORKBENCH_AI_ROOT_CAUSES)[number];

export const WORKBENCH_AI_INCLINATIONS = [
  "recall",
  "ranking",
  "rule",
  "blocklist",
  "data",
  "none",
] as const;
export type WorkbenchAiInclination = (typeof WORKBENCH_AI_INCLINATIONS)[number];

const SIGNAL_TYPES = ["zero_result", "low_relevance", "low_ctr", "feedback", "other"] as const;
type SignalType = (typeof SIGNAL_TYPES)[number];
const SEVERITIES = ["low", "medium", "high", "critical"] as const;
type Severity = (typeof SEVERITIES)[number];

export interface WorkbenchSuggestedRule {
  type: string;
  match: { mode: string; pattern: string };
  priority: number;
  payload: Record<string, unknown>;
  reason: string;
}

export interface WorkbenchAiDiagnosis {
  summary: string;
  root_cause: WorkbenchAiRootCause;
  root_cause_inclination: WorkbenchAiInclination;
  issues: WorkbenchAiIssue[];
  evidence: string[];
  suggested_tags: string[];
  suggested_signal_type: SignalType;
  suggested_severity: Severity;
  suggested_rule: WorkbenchSuggestedRule;
}

function categoryOf(item: WorkbenchEngineItem): string {
  return typeof item.category === "string" ? item.category.trim() : "";
}

function topCategoryOf(items: WorkbenchEngineItem[]): { category: string; share: number } | null {
  const counts = new Map<string, number>();
  for (const item of items) {
    const category = categoryOf(item);
    if (!category) continue;
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  let best: { category: string; share: number } | null = null;
  const total = items.filter((item) => categoryOf(item)).length;
  if (total === 0) return null;
  for (const [category, count] of counts) {
    if (!best || count > best.share * total || (count === best.share * total && category < best.category)) {
      best = { category, share: count / total };
    }
  }
  return best;
}

function queryTokens(query: string): string[] {
  const normalized = query.toLowerCase().trim();
  if (!normalized) return [];
  const tokens = new Set<string>();
  for (const word of normalized.split(/\s+/u).filter(Boolean)) {
    tokens.add(word);
    const chars = Array.from(word);
    if (chars.length >= 3 && !/[a-z0-9]/iu.test(word)) {
      for (let index = 0; index < chars.length - 1; index += 1) {
        tokens.add(`${chars[index]}${chars[index + 1]}`);
      }
    }
  }
  return [...tokens];
}

function relevanceScore(item: WorkbenchEngineItem, tokens: string[]): number {
  if (tokens.length === 0) return 0;
  const haystack = `${item.title ?? ""} ${categoryOf(item)}`.toLowerCase();
  const hits = tokens.filter((token) => haystack.includes(token)).length;
  return hits / tokens.length;
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function uniqueStrings(values: string[], max = 8): string[] {
  const out: string[] = [];
  for (const value of values) {
    const trimmedValue = value.trim();
    if (!trimmedValue || out.includes(trimmedValue)) continue;
    out.push(trimmedValue.slice(0, 160));
    if (out.length >= max) break;
  }
  return out;
}

function cleanStringList(value: unknown, max = 8): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const trimmedEntry = entry.trim();
    if (!trimmedEntry) continue;
    if (!out.includes(trimmedEntry)) out.push(trimmedEntry.slice(0, 200));
    if (out.length >= max) break;
  }
  return out;
}

function safeSuggestedRule(
  candidate: WorkbenchSuggestedRule,
  fallbackQuery: string,
): WorkbenchSuggestedRule {
  try {
    const parsed = parseRuleInput({
      type: candidate.type,
      match: candidate.match,
      priority: candidate.priority,
      payload: candidate.payload,
    });
    return {
      type: parsed.type,
      match: { mode: parsed.match.mode, pattern: parsed.match.pattern },
      priority: parsed.priority,
      payload: parsed.payload as Record<string, unknown>,
      reason: candidate.reason,
    };
  } catch {
    const pattern = fallbackQuery.slice(0, 200);
    return {
      type: "rewrite",
      match: { mode: "contains", pattern },
      priority: 100,
      payload: { target_query: pattern },
      reason: "无法解析候选规则，已回退为查询改写建议",
    };
  }
}

export interface WorkbenchHeuristicInput {
  query: string;
  effective_query?: string;
  expanded_queries?: string[];
  before_items: WorkbenchEngineItem[];
  after_items: WorkbenchEngineItem[];
  blocked_item_ids?: string[];
  policy_blocked?: boolean;
  matched_rules?: WorkbenchMatchedRule[];
  rule_details?: WorkbenchRuleDetail[];
  applied_rules?: AppliedRuleInfo[];
  serp_diff?: SerpQueryDiff | null;
  ruleset_version?: string | null;
  pipeline_version?: string | null;
}

export function buildHeuristicWorkbenchDiagnosis(
  input: WorkbenchHeuristicInput,
): WorkbenchAiDiagnosis {
  const query = input.query;
  const beforeItems = input.before_items ?? [];
  const afterItems = input.after_items ?? [];
  const serpDiff = input.serp_diff ?? null;
  const matchedRules = input.matched_rules ?? [];
  const ruleDetails = input.rule_details ?? [];
  const appliedRules = input.applied_rules ?? [];
  const blockedIds = new Set<string>([
    ...(input.blocked_item_ids ?? []),
    ...((serpDiff?.blocked_items ?? []).map((item) => item.item_id)),
  ]);
  const policyBlocked = Boolean(input.policy_blocked || serpDiff?.policy_blocked);
  const effectiveQuery = input.effective_query || query;
  const expandedQueries = input.expanded_queries ?? serpDiff?.expanded_queries ?? [];

  const zeroResult = afterItems.length === 0;
  const beforeTop3 = beforeItems
    .filter((item) => item.rank <= 3)
    .map((item) => item.item_id);
  const blockedTopItem = beforeTop3.some((id) => blockedIds.has(id));

  let ruleFalsePositive = policyBlocked || (blockedIds.size > 0 && (zeroResult || blockedTopItem));
  const diffItems = serpDiff?.items ?? [];
  for (const item of diffItems) {
    if (
      item.movement === "down" &&
      item.rank_delta !== null &&
      item.rank_delta <= -3 &&
      item.matched_rules.some(
        (hit) => hit.type === "bury" || hit.type === "block",
      )
    ) {
      ruleFalsePositive = true;
    }
  }
  const hasBlockRuleApplied = ruleDetails.some(
    (rule) => rule.type === "block",
  );
  if (hasBlockRuleApplied && blockedIds.size > 0 && (zeroResult || blockedTopItem)) {
    ruleFalsePositive = true;
  }

  const tokens = queryTokens(query);
  const beforeRelevance = average(
    beforeItems.slice(0, 5).map((item) => relevanceScore(item, tokens)),
  );
  const afterRelevance = average(
    afterItems.slice(0, 5).map((item) => relevanceScore(item, tokens)),
  );
  const queryChanged =
    Boolean(expandedQueries.length > 0) ||
    normalizeQuery(effectiveQuery) !== normalizeQuery(query);
  const queryRuleHit =
    matchedRules.some((rule) => ["synonym", "rewrite", "fallback"].includes(rule.type)) ||
    appliedRules.some((rule) => ["synonym", "rewrite", "fallback"].includes(rule.type));
  const relevanceDrift =
    beforeItems.length > 0 &&
    afterItems.length > 0 &&
    beforeRelevance >= 0.3 &&
    afterRelevance <= beforeRelevance - 0.25 &&
    (queryChanged || queryRuleHit || afterRelevance < 0.1);

  const beforeTop = topCategoryOf(beforeItems);
  const afterTop = topCategoryOf(afterItems);
  const beforeTopCategory = beforeTop?.category ?? null;
  const afterTopCategory = afterTop?.category ?? null;
  let categoryDrift = false;
  if (
    beforeItems.length >= 2 &&
    afterItems.length >= 2 &&
    beforeTopCategory &&
    afterTopCategory &&
    beforeTopCategory !== afterTopCategory
  ) {
    const beforeTopCount = beforeItems.filter((item) => categoryOf(item) === beforeTopCategory).length;
    const afterBeforeTopCount = afterItems.filter(
      (item) => categoryOf(item) === beforeTopCategory,
    ).length;
    categoryDrift =
      beforeTopCount / beforeItems.length >= 0.5 || afterBeforeTopCount === 0;
  }

  let maxRankMove = 0;
  let newTopItem = false;
  for (const item of diffItems) {
    if (
      item.rank_delta !== null &&
      ((item.before_rank !== null && item.before_rank <= 5) ||
        (item.after_rank !== null && item.after_rank <= 5))
    ) {
      maxRankMove = Math.max(maxRankMove, Math.abs(item.rank_delta));
    }
    if (item.movement === "new" && item.after_rank !== null && item.after_rank <= 3) {
      newTopItem = true;
    }
  }
  const hasPinApplied =
    appliedRules.some((rule) => rule.type === "pin") ||
    ruleDetails.some((rule) => rule.type === "pin");
  const rankingAnomaly = maxRankMove >= 3 || newTopItem || (hasPinApplied && maxRankMove >= 1);

  const issues: WorkbenchAiIssue[] = [];
  if (zeroResult) issues.push("zero_result");
  if (ruleFalsePositive) issues.push("rule_false_positive");
  if (relevanceDrift) issues.push("relevance_drift");
  if (categoryDrift) issues.push("category_drift");
  if (rankingAnomaly) issues.push("ranking_anomaly");

  let rootCause: WorkbenchAiRootCause = "healthy";
  if (zeroResult) rootCause = "zero_result";
  else if (ruleFalsePositive) rootCause = "rule_false_positive";
  else if (relevanceDrift) rootCause = "relevance_drift";
  else if (categoryDrift) rootCause = "category_drift";
  else if (rankingAnomaly) rootCause = "ranking_anomaly";

  let inclination: WorkbenchAiInclination = "none";
  if (rootCause === "zero_result") {
    inclination = policyBlocked || blockedIds.size > 0 ? "blocklist" : "recall";
  } else if (rootCause === "rule_false_positive") {
    inclination = policyBlocked ? "blocklist" : "rule";
  } else if (rootCause === "ranking_anomaly") {
    inclination = "ranking";
  } else if (rootCause === "category_drift") {
    inclination = matchedRules.length > 0 || appliedRules.length > 0 ? "rule" : "data";
  } else if (rootCause === "relevance_drift") {
    inclination = matchedRules.length > 0 || appliedRules.length > 0 ? "rule" : "recall";
  }

  let summary: string;
  if (rootCause === "zero_result") {
    if (policyBlocked) {
      summary = `查询「${query}」被全局黑名单整体拦截，干预后无结果，根因倾向黑名单误拦。`;
    } else if (blockedIds.size > 0) {
      summary = `查询「${query}」干预后结果为空（${blockedIds.size} 条商品被拦截），根因倾向规则或黑名单误伤。`;
    } else {
      summary = `查询「${query}」干预后零结果，根因倾向召回不足。`;
    }
  } else if (rootCause === "rule_false_positive") {
    summary = `查询「${query}」干预后有 ${blockedIds.size || "多"} 条结果被规则拦截或大幅降权，根因倾向规则误伤。`;
  } else if (rootCause === "relevance_drift") {
    summary =
      inclination === "rule"
        ? `查询「${query}」干预后头部结果与查询相关性下降，根因倾向改写或同义词规则导致相关性漂移。`
        : `查询「${query}」干预后头部结果与查询相关性下降，根因倾向召回相关性不足。`;
  } else if (rootCause === "category_drift") {
    summary = `查询「${query}」干预后头部类目由「${beforeTopCategory}」漂移至「${afterTopCategory}」，根因倾向${
      inclination === "rule" ? "规则干预" : "类目数据偏差"
    }。`;
  } else if (rootCause === "ranking_anomaly") {
    summary = `查询「${query}」干预后排名出现异常波动（最大位移 ${maxRankMove} 位${
      newTopItem ? "，且存在新结果进入前三" : ""
    }），根因倾向排序权重异常。`;
  } else {
    summary = `查询「${query}」干预前后结果整体稳定，未发现明显相关性漂移、零结果或规则误伤。`;
  }

  const evidence: string[] = [];
  evidence.push(`干预前 ${beforeItems.length} 条结果，干预后 ${afterItems.length} 条结果`);
  evidence.push(
    matchedRules.length > 0
      ? `查询命中 ${matchedRules.length} 条规则：${matchedRules
          .slice(0, 3)
          .map((rule) => `${rule.type}(${rule.match_pattern || rule.match_mode})`)
          .join("、")}`
      : "查询未命中直接规则",
  );
  if (policyBlocked) evidence.push("查询命中全局黑名单，整体结果被拦截");
  else if (blockedIds.size > 0) {
    evidence.push(`拦截商品：${[...blockedIds].slice(0, 5).join(", ")}`);
  }
  if (input.ruleset_version) evidence.push(`生效规则版本：${input.ruleset_version}`);
  if (input.pipeline_version) evidence.push(`生效管线版本：${input.pipeline_version}`);
  if (beforeTopCategory || afterTopCategory) {
    evidence.push(
      `头部类目：${beforeTopCategory ?? "—"} → ${afterTopCategory ?? "—"}`,
    );
  }
  if (beforeItems.length > 0 && afterItems.length > 0) {
    evidence.push(
      `头部相关性评分：${beforeRelevance.toFixed(2)} → ${afterRelevance.toFixed(2)}`,
    );
  }
  if (maxRankMove > 0) evidence.push(`最大排名位移：${maxRankMove} 位`);

  const signalType: SignalType = zeroResult
    ? "zero_result"
    : rootCause === "healthy"
      ? "other"
      : "low_relevance";
  const severity: Severity =
    rootCause === "zero_result" ||
    rootCause === "rule_false_positive" ||
    rootCause === "ranking_anomaly"
      ? "high"
      : rootCause === "category_drift" || rootCause === "relevance_drift"
        ? "medium"
        : "low";

  const suggestedTags = uniqueStrings(
    ["ai_diagnosed", rootCause, ...issues.filter((issue) => issue !== rootCause)],
    8,
  );

  const pattern = query.slice(0, 200);
  let ruleCandidate: WorkbenchSuggestedRule;
  if (rootCause === "zero_result" || rootCause === "rule_false_positive") {
    const lostItemId = blockedIds.values().next().value as string | undefined;
    if (rootCause === "rule_false_positive" && !policyBlocked && lostItemId) {
      ruleCandidate = {
        type: "boost",
        match: { mode: "contains", pattern },
        priority: 100,
        payload: { scope: "items", values: [lostItemId], mode: "multiply", weight: 1.5 },
        reason: "被拦截或降权的头部商品建议通过加权恢复展示",
      };
    } else {
      ruleCandidate = {
        type: "fallback",
        match: { mode: "contains", pattern },
        priority: 100,
        payload: {
          min_results: 3,
          strategy: "fallback_query",
          fallback_query: `${pattern} 推荐`,
        },
        reason: "干预后零结果或无可用结果，建议增加保底召回",
      };
    }
  } else if (rootCause === "relevance_drift") {
    ruleCandidate = {
      type: "rewrite",
      match: { mode: "contains", pattern },
      priority: 100,
      payload: { target_query: normalizeQuery(effectiveQuery) || pattern },
      reason: "结果相关性漂移，建议规范查询改写目标",
    };
  } else if (rootCause === "category_drift") {
    if (beforeTopCategory) {
      ruleCandidate = {
        type: "boost",
        match: { mode: "contains", pattern },
        priority: 100,
        payload: {
          scope: "categories",
          values: [beforeTopCategory],
          mode: "multiply",
          weight: 1.2,
        },
        reason: `头部类目由「${beforeTopCategory}」漂移，建议扶持原头部类目`,
      };
    } else {
      ruleCandidate = {
        type: "rewrite",
        match: { mode: "contains", pattern },
        priority: 100,
        payload: { target_query: pattern },
        reason: "类目漂移且缺少明确目标类目，建议规范化查询改写",
      };
    }
  } else if (rootCause === "ranking_anomaly") {
    const topBeforeId = beforeItems[0]?.item_id;
    if (topBeforeId) {
      ruleCandidate = {
        type: "boost",
        match: { mode: "contains", pattern },
        priority: 100,
        payload: { scope: "items", values: [topBeforeId], mode: "multiply", weight: 1.3 },
        reason: "排名异常波动，建议提升原头部结果权重以稳定排序",
      };
    } else {
      ruleCandidate = {
        type: "rewrite",
        match: { mode: "contains", pattern },
        priority: 100,
        payload: { target_query: pattern },
        reason: "排名异常且缺少基线头部结果，建议规范化查询改写",
      };
    }
  } else {
    ruleCandidate = {
      type: "rewrite",
      match: { mode: "contains", pattern },
      priority: 100,
      payload: {
        target_query:
          normalizeQuery(effectiveQuery) !== normalizeQuery(query)
            ? normalizeQuery(effectiveQuery)
            : pattern,
      },
      reason: "结果整体稳定，保留规范化的查询改写建议",
    };
  }

  return {
    summary,
    root_cause: rootCause,
    root_cause_inclination: inclination,
    issues,
    evidence: uniqueStrings(evidence, 8),
    suggested_tags: suggestedTags,
    suggested_signal_type: signalType,
    suggested_severity: severity,
    suggested_rule: safeSuggestedRule(ruleCandidate, query),
  };
}

function isAiIssue(value: unknown): value is WorkbenchAiIssue {
  return typeof value === "string" && (WORKBENCH_AI_ISSUES as readonly string[]).includes(value);
}

function isRootCause(value: unknown): value is WorkbenchAiRootCause {
  return (
    typeof value === "string" && (WORKBENCH_AI_ROOT_CAUSES as readonly string[]).includes(value)
  );
}

function isInclination(value: unknown): value is WorkbenchAiInclination {
  return (
    typeof value === "string" &&
    (WORKBENCH_AI_INCLINATIONS as readonly string[]).includes(value)
  );
}

function parseLlmDiagnosis(
  raw: unknown,
  heuristic: WorkbenchAiDiagnosis,
  query: string,
): WorkbenchAiDiagnosis {
  if (!isRecord(raw)) throw new Error("diagnosis must be an object");
  const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
  if (!summary) throw new Error("summary is required");
  if (!isRootCause(raw.root_cause)) throw new Error("invalid root_cause");
  const rootCause = raw.root_cause;
  const inclination = isInclination(raw.root_cause_inclination)
    ? raw.root_cause_inclination
    : heuristic.root_cause_inclination;
  const issues = Array.isArray(raw.issues)
    ? raw.issues.filter(isAiIssue)
    : [];
  const dedupedIssues = [...new Set(issues)];
  if (rootCause !== "healthy" && isAiIssue(rootCause) && !dedupedIssues.includes(rootCause)) {
    dedupedIssues.unshift(rootCause);
  }
  const evidence = cleanStringList(raw.evidence, 8);
  const suggestedTags = cleanStringList(raw.suggested_tags, 8);
  const tags = uniqueStrings(
    ["ai_diagnosed", rootCause, ...suggestedTags, ...dedupedIssues],
    8,
  );
  const signalType =
    typeof raw.suggested_signal_type === "string" &&
    (SIGNAL_TYPES as readonly string[]).includes(raw.suggested_signal_type)
      ? (raw.suggested_signal_type as SignalType)
      : heuristic.suggested_signal_type;
  const severity =
    typeof raw.suggested_severity === "string" &&
    (SEVERITIES as readonly string[]).includes(raw.suggested_severity)
      ? (raw.suggested_severity as Severity)
      : heuristic.suggested_severity;
  let suggestedRule = heuristic.suggested_rule;
  if (isRecord(raw.suggested_rule) && isRecord(raw.suggested_rule.match)) {
    const candidate: WorkbenchSuggestedRule = {
      type: typeof raw.suggested_rule.type === "string" ? raw.suggested_rule.type : "rewrite",
      match: {
        mode:
          typeof raw.suggested_rule.match.mode === "string"
            ? raw.suggested_rule.match.mode
            : "contains",
        pattern:
          typeof raw.suggested_rule.match.pattern === "string"
            ? raw.suggested_rule.match.pattern
            : query,
      },
      priority:
        typeof raw.suggested_rule.priority === "number"
          ? raw.suggested_rule.priority
          : 100,
      payload: isRecord(raw.suggested_rule.payload) ? raw.suggested_rule.payload : {},
      reason:
        typeof raw.suggested_rule.reason === "string"
          ? raw.suggested_rule.reason
          : heuristic.suggested_rule.reason,
    };
    suggestedRule = safeSuggestedRule(candidate, query);
  }
  return {
    summary: summary.slice(0, 500),
    root_cause: rootCause,
    root_cause_inclination: inclination,
    issues: dedupedIssues,
    evidence: evidence.length > 0 ? evidence : heuristic.evidence,
    suggested_tags: tags.length > 0 ? tags : heuristic.suggested_tags,
    suggested_signal_type: signalType,
    suggested_severity: severity,
    suggested_rule: suggestedRule,
  };
}

const AI_SYSTEM_PROMPT = [
  "你是 Verqua 查询诊断工作台的搜索质量分析助手。",
  "根据 Query、生效版本、命中规则、干预前后 SERP（排名、类目、分数、规则命中）判断是否存在：zero_result（零结果）、category_drift（类目漂移）、relevance_drift（相关性偏差）、ranking_anomaly（排序异常）、rule_false_positive（规则误伤）。",
  '只输出 JSON：{"summary":"一句话中文诊断结论","root_cause":"zero_result|category_drift|relevance_drift|ranking_anomaly|rule_false_positive|healthy","root_cause_inclination":"recall|ranking|rule|blocklist|data|none","issues":["zero_result"],"evidence":["证据"],"suggested_tags":["ai_diagnosed"],"suggested_signal_type":"zero_result|low_relevance|low_ctr|feedback|other","suggested_severity":"low|medium|high|critical","suggested_rule":{"type":"rewrite|synonym|fallback|boost|bury|pin|block|filter","match":{"mode":"exact|contains|regex|any","pattern":"..."},"priority":100,"payload":{...},"reason":"..."}}。',
  "只依据给定证据，不要编造未出现的结果或规则。",
].join("\n");

async function analyzeWorkbenchWithLlm(
  client: LlmClient,
  input: {
    query: string;
    env: string;
    engine: WorkbenchEnginePayload;
    heuristic: WorkbenchAiDiagnosis;
  },
): Promise<WorkbenchAiDiagnosis> {
  const { query, env, engine, heuristic } = input;
  const attempt = await tryGenerateStructured<WorkbenchAiDiagnosis>(client, {
    system: AI_SYSTEM_PROMPT,
    user: JSON.stringify({
      query,
      env,
      effective_query: engine.effective_query,
      expanded_queries: engine.expanded_queries,
      selection: engine.selection,
      before_items: engine.before_items.slice(0, 10),
      after_items: engine.after_items.slice(0, 10),
      blocked_item_ids: engine.blocked_item_ids,
      blocklist_blocked: engine.blocklist_blocked,
      matched_rules: engine.matched_rules.slice(0, 20),
      rule_details: engine.rule_details.slice(0, 30),
      applied_rules: engine.applied_rules,
      serp_items: engine.serp_diff?.items.slice(0, 20) ?? [],
      heuristic,
    }),
    temperature: 0.1,
    maxTokens: DEFAULT_LLM_MAX_TOKENS,
    parse: (raw: unknown) => parseLlmDiagnosis(raw, heuristic, query),
  });
  if (!attempt.ok) throw new Error(attempt.error.code);
  return attempt.result.data;
}

/* ------------------------------------------------------------------ */
/* Route registration                                                  */
/* ------------------------------------------------------------------ */

function errorResponse(c: Context<PlatformEnv>, error: unknown) {
  if (error instanceof RulesError) {
    return c.json(
      { error: error.code, message: error.message },
      error.status as 400 | 401 | 403 | 404 | 409 | 422 | 500,
    );
  }
  if (error instanceof ProjectAdapterError) {
    return c.json(
      { error: error.code, message: error.message },
      error.status as 400 | 401 | 403 | 404 | 409 | 422 | 500,
    );
  }
  return c.json({ error: "internal_error" }, 500);
}

export function registerWorkbenchRoutes(
  app: Hono<PlatformEnv>,
  deps: WorkbenchDeps,
): void {
  const db = deps.db;
  const auth = requireAuth({
    db,
    sessionSecret: deps.sessionSecret,
    ...(deps.now ? { now: deps.now } : {}),
  });

  const optionsHandler = async (c: Context<PlatformEnv>) => {
    const tenant = c.get("tenant");
    const project = await resolveTenantProject(
      db,
      tenant.id,
      c.req.query("project_id"),
    );
    if (!project) return c.json({ error: "project_not_found" }, 404);
    try {
      const options = await buildWorkbenchOptions(deps, tenant.id, project);
      return c.json(options);
    } catch (error) {
      return errorResponse(c, error);
    }
  };

  const handler = async (c: Context<PlatformEnv>) => {
    const tenant = c.get("tenant");
    const query = (c.req.query("query") ?? "").trim();
    if (!query) return c.json({ error: "invalid_request", field: "query" }, 400);
    const envParam = c.req.query("env") ?? "primary";
    if (envParam !== "primary" && envParam !== "staging") {
      return c.json({ error: "invalid_request", field: "env" }, 400);
    }
    const rawQuery = c.req.query() as Record<string, unknown>;
    let selectionInput: WorkbenchSelectionInput;
    let baselineSide: { present: boolean; input: WorkbenchSelectionInput };
    let candidateSide: { present: boolean; input: WorkbenchSelectionInput };
    try {
      selectionInput = parseWorkbenchSelectionInput(rawQuery);
      baselineSide = parseSideSelection(rawQuery, "baseline");
      candidateSide = parseSideSelection(rawQuery, "candidate");
    } catch (error) {
      return errorResponse(c, error);
    }
    const isDualCompare = baselineSide.present || candidateSide.present;
    const project = await resolveTenantProject(
      db,
      tenant.id,
      c.req.query("project_id"),
    );
    if (!project) return c.json({ error: "project_not_found" }, 404);

    const enabled = new Set(["eval", "cases", "rules", "experiments"]);
    const hash = queryHash(query);
    const now = deps.now ? deps.now() : new Date();

    /* ---------------- Engine + rules + blocklist ---------------- */
    let engine: WorkbenchEnginePayload;
    let comparison:
      | {
          baseline: ReturnType<typeof summarizeSide>;
          candidate: ReturnType<typeof summarizeSide>;
        }
      | undefined;
    try {
      if (isDualCompare) {
        const [baselineExec, candidateExec] = await Promise.all([
          executeWorkbenchEngine(deps, {
            tenantId: tenant.id,
            project,
            query,
            env: envParam,
            selection: baselineSide.input,
            now,
          }),
          executeWorkbenchEngine(deps, {
            tenantId: tenant.id,
            project,
            query,
            env: envParam,
            selection: candidateSide.present ? candidateSide.input : selectionInput,
            now,
          }),
        ]);
        engine = buildDualComparisonEngine(query, baselineExec, candidateExec);
        comparison = {
          baseline: summarizeSide(baselineExec),
          candidate: summarizeSide(candidateExec),
        };
      } else {
        const execution = await executeWorkbenchEngine(deps, {
          tenantId: tenant.id,
          project,
          query,
          env: envParam,
          selection: selectionInput,
          now,
        });
        engine = execution.engine;
      }
    } catch (error) {
      return errorResponse(c, error);
    }

    /* ---------------- Cases ---------------- */
    let cases: Record<string, unknown> = {
      enabled: enabled.has("cases"),
      items: [],
      clusters: [],
    };
    if (enabled.has("cases")) {
      const caseRows = await db.all<Record<string, unknown>>(
        `SELECT * FROM case_items
         WHERE tenant_id = ? AND project_id = ? AND query_hash = ?
         ORDER BY created_at DESC, id ASC`,
        [tenant.id, project.id, hash],
      );
      const clusterIds = [
        ...new Set(
          caseRows
            .map((row) => row.cluster_id)
            .filter((id): id is string => typeof id === "string" && id.length > 0),
        ),
      ];
      let clusters: Array<Record<string, unknown>> = [];
      if (clusterIds.length > 0) {
        const placeholders = clusterIds.map(() => "?").join(", ");
        const clusterRows = await db.all<Record<string, unknown>>(
          `SELECT * FROM case_clusters
           WHERE tenant_id = ? AND project_id = ? AND id IN (${placeholders})
           ORDER BY affected_pv DESC, created_at DESC`,
          [tenant.id, project.id, ...clusterIds],
        );
        clusters = clusterRows.map((row) => ({
          id: row.id,
          project_id: row.project_id,
          title: row.title,
          status: row.status,
          signal_bucket: row.signal_bucket,
          root_cause_category: row.root_cause_category,
          root_cause_summary: row.root_cause_summary,
          recommendation: row.recommendation,
          affected_pv: Number(row.affected_pv ?? 0),
          case_count: Number(row.case_count ?? 0),
          created_at: row.created_at,
          updated_at: row.updated_at,
        }));
      }
      cases = {
        enabled: true,
        items: caseRows.map((row) => ({
          id: row.id,
          project_id: row.project_id,
          query: row.query,
          query_hash: row.query_hash,
          title: row.title,
          description: row.description,
          source: row.source,
          status: row.status,
          severity: row.severity,
          signal_type: row.signal_type,
          affected_pv: Number(row.affected_pv ?? 0),
          symptom_tags: safeJson<string[]>(String(row.symptom_tags_json ?? "[]"), []),
          reasons: safeJson<string[]>(String(row.reasons_json ?? "[]"), []),
          cluster_id: row.cluster_id,
          created_at: row.created_at,
          updated_at: row.updated_at,
        })),
        clusters,
      };
    }

    /* ---------------- Experiments ---------------- */
    let experiments: Record<string, unknown> = {
      enabled: enabled.has("experiments"),
      items: [],
    };
    if (enabled.has("experiments")) {
      const rows = await db.all<Record<string, unknown>>(
        `SELECT * FROM exp_experiments
         WHERE tenant_id = ? AND project_id = ? AND status = 'running'
         ORDER BY created_at ASC, id ASC`,
        [tenant.id, project.id],
      );
      const items = [];
      for (const row of rows) {
        const variantRows = await db.all<Record<string, unknown>>(
          `SELECT id, variant_key, name, sub_start, sub_end, is_control, ruleset_version, payload
           FROM exp_variants WHERE experiment_id = ? ORDER BY sub_start ASC, id ASC`,
          [row.id],
        );
        items.push({
          id: row.id,
          project_id: row.project_id,
          layer_id: row.layer_id,
          name: row.name,
          description: row.description,
          status: row.status,
          range_start: Number(row.range_start ?? 0),
          range_end: Number(row.range_end ?? 10000),
          assignment_unit: row.assignment_unit,
          targeting: safeJson(row.targeting as string | null, {}),
          trigger: safeJson(row.trigger as string | null, { type: "always" }),
          query_set: safeJson(row.query_set as string | null, null),
          config_version: Number(row.config_version ?? 1),
          variants: variantRows.map((variant) => ({
            id: variant.id,
            variant_key: variant.variant_key,
            name: variant.name,
            sub_start: Number(variant.sub_start ?? 0),
            sub_end: Number(variant.sub_end ?? 10000),
            is_control: Boolean(variant.is_control),
            ruleset_version: variant.ruleset_version,
            payload: safeJson(variant.payload as string | null, {}),
          })),
        });
      }
      experiments = { enabled: true, items };
    }

    /* ---------------- Eval ---------------- */
    let evalSection: Record<string, unknown> = {
      enabled: enabled.has("eval"),
      queries: [],
      judgments: [],
    };
    if (enabled.has("eval")) {
      const queryRows = await db.all<Record<string, unknown>>(
        `SELECT id, tenant_id, project_id, text, query_hash, category, daily_pv, created_at
         FROM eval_queries WHERE tenant_id = ? AND project_id = ? AND query_hash = ?
         ORDER BY created_at DESC, id ASC`,
        [tenant.id, project.id, hash],
      );
      const queryIds = queryRows.map((row) => String(row.id));
      let judgments: Array<Record<string, unknown>> = [];
      if (queryIds.length > 0) {
        const placeholders = queryIds.map(() => "?").join(", ");
        const rows = await db.all<Record<string, unknown>>(
          `SELECT j.*, q.text AS query_text, q.query_hash AS query_hash
           FROM eval_judgments j
           INNER JOIN eval_queries q ON q.id = j.query_id
           WHERE j.tenant_id = ? AND j.query_id IN (${placeholders})
           ORDER BY j.created_at DESC, j.id DESC LIMIT 50`,
          [tenant.id, ...queryIds],
        );
        judgments = rows.map((row) => ({
          id: row.id,
          round_id: row.round_id,
          query_id: row.query_id,
          query_text: row.query_text,
          query_hash: row.query_hash,
          item_row_id: row.item_row_id,
          source: row.source,
          grade: Number(row.grade ?? 0),
          reason: row.reason,
          confidence: row.confidence === null ? null : Number(row.confidence),
          symptom_tags: safeJson<string[]>(String(row.symptom_tags ?? "[]"), []),
          annotator_id: row.annotator_id,
          llm_config_id: row.llm_config_id,
          created_at: row.created_at,
        }));
      }
      evalSection = {
        enabled: true,
        queries: queryRows.map((row) => ({
          id: row.id,
          text: row.text,
          query_hash: row.query_hash,
          category: row.category,
          daily_pv: row.daily_pv === null ? null : Number(row.daily_pv),
          created_at: row.created_at,
        })),
        judgments,
      };
    }

    return c.json({
      project_id: project.id,
      query,
      query_hash: hash,
      env: envParam,
      engine,
      selection: engine.selection,
      ...(comparison ? { comparison } : {}),
      cases,
      experiments,
      eval: evalSection,
    });
  };

  const aiDiagnoseHandler = async (c: Context<PlatformEnv>) => {
    const tenant = c.get("tenant");
    let body: Record<string, unknown> = {};
    try {
      const raw: unknown = await c.req.json();
      if (isRecord(raw)) body = raw;
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const query = typeof body.query === "string" ? body.query.trim() : "";
    if (!query) return c.json({ error: "invalid_request", field: "query" }, 400);
    const envParam = body.env === undefined || body.env === "" ? "primary" : body.env;
    if (envParam !== "primary" && envParam !== "staging") {
      return c.json({ error: "invalid_request", field: "env" }, 400);
    }
    let selectionInput: WorkbenchSelectionInput;
    let baselineSide: { present: boolean; input: WorkbenchSelectionInput };
    let candidateSide: { present: boolean; input: WorkbenchSelectionInput };
    try {
      selectionInput = parseWorkbenchSelectionInput(body);
      baselineSide = parseSideSelection(body, "baseline");
      candidateSide = parseSideSelection(body, "candidate");
    } catch (error) {
      return errorResponse(c, error);
    }
    const isDualCompare = baselineSide.present || candidateSide.present;
    const project = await resolveTenantProject(
      db,
      tenant.id,
      typeof body.project_id === "string" ? body.project_id : undefined,
    );
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const aiCheck = await checkProjectAiCapability(db, tenant.id, project.id, "diagnosis");
    if (!aiCheck.allowed) {
      return c.json(
        {
          error: "ai_capability_disabled",
          project_id: project.id,
          capability: "diagnosis",
          master_disabled: aiCheck.master_disabled,
        },
        403,
      );
    }
    const now = deps.now ? deps.now() : new Date();

    let engine: WorkbenchEnginePayload;
    let selection: WorkbenchSelectionInfo;
    try {
      if (isDualCompare) {
        const [baselineExec, candidateExec] = await Promise.all([
          executeWorkbenchEngine(deps, {
            tenantId: tenant.id,
            project,
            query,
            env: envParam,
            selection: baselineSide.input,
            now,
          }),
          executeWorkbenchEngine(deps, {
            tenantId: tenant.id,
            project,
            query,
            env: envParam,
            selection: candidateSide.present ? candidateSide.input : selectionInput,
            now,
          }),
        ]);
        engine = buildDualComparisonEngine(query, baselineExec, candidateExec);
        selection = candidateExec.selection;
      } else {
        const execution = await executeWorkbenchEngine(deps, {
          tenantId: tenant.id,
          project,
          query,
          env: envParam,
          selection: selectionInput,
          now,
        });
        engine = execution.engine;
        selection = execution.selection;
      }
    } catch (error) {
      return errorResponse(c, error);
    }
    if (engine.error) {
      return c.json(
        {
          error: "engine_error",
          engine_error: engine.error,
          message: engine.message ?? engine.error,
          engine,
        },
        502,
      );
    }

    const heuristic = buildHeuristicWorkbenchDiagnosis({
      query,
      effective_query: engine.effective_query,
      expanded_queries: engine.expanded_queries,
      before_items: engine.before_items,
      after_items: engine.after_items,
      blocked_item_ids: engine.blocked_item_ids,
      policy_blocked: Boolean(engine.serp_diff?.policy_blocked),
      matched_rules: engine.matched_rules,
      rule_details: engine.rule_details,
      applied_rules: engine.applied_rules,
      serp_diff: engine.serp_diff,
      ruleset_version: engine.selection.ruleset?.version ?? null,
      pipeline_version: engine.selection.pipeline.version,
    });

    let diagnosis = heuristic;
    let source: "llm" | "heuristic" = "heuristic";
    let fallback = true;
    let llmError: string | undefined;
    const client = await resolveRuntimeLlmClient(
      {
        ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
        ...(deps.llmClientResolver ? { llmClientResolver: deps.llmClientResolver } : {}),
      },
      tenant.id,
    );
    if (client) {
      try {
        diagnosis = await analyzeWorkbenchWithLlm(client, {
          query,
          env: envParam,
          engine,
          heuristic,
        });
        source = "llm";
        fallback = false;
      } catch (error) {
        llmError = error instanceof Error ? error.message : String(error);
        diagnosis = heuristic;
        source = "heuristic";
        fallback = true;
      }
    } else {
      llmError = "llm_not_configured";
    }

    return c.json({
      project_id: project.id,
      query,
      query_hash: queryHash(query),
      env: envParam,
      selection,
      engine,
      diagnosis,
      source,
      fallback,
      llm_available: Boolean(client),
      ...(llmError ? { llm_error: llmError } : {}),
    });
  };

  app.get("/v1/platform/workbench/query", auth, handler);
  app.get("/api/platform/workbench/query", auth, handler);
  app.get("/v1/platform/workbench/options", auth, optionsHandler);
  app.get("/api/platform/workbench/options", auth, optionsHandler);
  app.post("/v1/platform/workbench/ai-diagnose", auth, aiDiagnoseHandler);
  app.post("/api/platform/workbench/ai-diagnose", auth, aiDiagnoseHandler);
}
