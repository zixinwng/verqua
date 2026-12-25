import { apiRequest } from "../client";
import type {
  AppliedRuleInfo,
  AppliedRulesetInfo,
  CaseIngestResult,
  ParsedQuery,
  RuleSuggestion,
  SerpQueryDiff,
  WorkbenchDiagnosis as BaseWorkbenchDiagnosis,
  WorkbenchEngine as BaseWorkbenchEngine,
  WorkbenchEngineItem,
  WorkbenchMatchedRule as BaseWorkbenchMatchedRule,
} from "../types";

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

export interface WorkbenchMatchedRule
  extends Omit<WorkbenchRuleDetail, "rule_id"> {
  id: string;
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

export interface WorkbenchEngine
  extends Omit<BaseWorkbenchEngine, "matched_rules"> {
  matched_rules: WorkbenchMatchedRule[];
  rule_details?: WorkbenchRuleDetail[];
  applied_rules?: AppliedRuleInfo[];
  applied_rulesets?: AppliedRulesetInfo[];
  selection?: WorkbenchSelectionInfo;
  baseline_selection?: WorkbenchSelectionInfo;
  candidate_selection?: WorkbenchSelectionInfo;
  serp_diff?: SerpQueryDiff | null;
  parsed_query?: ParsedQuery | null;
  es_dsl_preview?: Record<string, unknown> | null;
  conflicts?: { blocking: unknown[]; warnings: unknown[]; conflicts: unknown[] };
}

export interface WorkbenchComparisonSideSummary {
  selection: WorkbenchSelectionInfo;
  effective_query: string;
  expanded_queries: string[];
  blocklist_version: string | null;
  blocklist_blocked: boolean;
  matched_rules: WorkbenchMatchedRule[];
  rule_details: WorkbenchRuleDetail[];
  applied_rulesets: AppliedRulesetInfo[];
  error?: string;
  message?: string;
}

export interface WorkbenchDiagnosis
  extends Omit<BaseWorkbenchDiagnosis, "engine"> {
  engine: WorkbenchEngine;
  selection?: WorkbenchSelectionInfo;
  comparison?: {
    baseline: WorkbenchComparisonSideSummary;
    candidate: WorkbenchComparisonSideSummary;
  };
}

export interface WorkbenchSideSelectionParams {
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

export interface WorkbenchDiagnosisParams {
  query: string;
  project_id?: string;
  env?: "primary" | "staging";
  pipeline_profile_id?: string;
  pipeline_version?: string;
  pipeline_mode?: "draft" | "active";
  ruleset_id?: string;
  ruleset_version?: string;
  ruleset_mode?: "draft" | "active";
  overlay_ruleset_id?: string;
  overlay_ruleset_version?: string;
  overlay_ruleset_mode?: "draft" | "active";
  baseline?: WorkbenchSideSelectionParams;
  candidate?: WorkbenchSideSelectionParams;
}

export interface WorkbenchOptionsPipelineVersion {
  version: string;
  status: string;
  created_at: string;
  activated_at?: string | null;
  published_at?: string | null;
  is_active: boolean;
}

export interface WorkbenchOptionsPipeline {
  profile_id: string;
  profile_slug: string;
  profile_name: string;
  description?: string | null;
  is_default?: boolean;
  active_version: string | null;
  draft_version: string;
  versions: WorkbenchOptionsPipelineVersion[];
}

export interface WorkbenchOptionsRulesetVersion {
  version: string;
  status: string;
  created_at: string;
  published_at?: string | null;
  is_active: boolean;
}

export interface WorkbenchOptionsRuleset {
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_name: string;
  kind?: "main" | "overlay";
  lifecycle_status?: "active" | "absorbed" | "archived";
  base_main_version?: string | null;
  is_ephemeral?: boolean;
  active_ruleset_version: string | null;
  versions: WorkbenchOptionsRulesetVersion[];
}

export interface WorkbenchOptions {
  project_id: string;
  online: {
    pipeline: {
      profile_id: string;
      profile_slug: string;
      profile_name: string;
      version: string;
      status: string;
    } | null;
    ruleset: {
      ruleset_id: string;
      ruleset_slug: string;
      ruleset_name: string;
      version: string | null;
      status: string;
    } | null;
  };
  pipelines: WorkbenchOptionsPipeline[];
  rulesets: WorkbenchOptionsRuleset[];
}

export interface WorkbenchSuggestedRule {
  type: string;
  match: { mode: string; pattern: string };
  priority: number;
  payload: Record<string, unknown>;
  reason: string;
}

export interface WorkbenchAiDiagnosis {
  summary: string;
  root_cause:
    | "zero_result"
    | "category_drift"
    | "relevance_drift"
    | "ranking_anomaly"
    | "rule_false_positive"
    | "healthy";
  root_cause_inclination:
    | "recall"
    | "ranking"
    | "rule"
    | "blocklist"
    | "data"
    | "none";
  issues: string[];
  evidence: string[];
  suggested_tags: string[];
  suggested_signal_type: string;
  suggested_severity: string;
  suggested_rule: WorkbenchSuggestedRule;
}

export interface WorkbenchAiDiagnosisResult {
  project_id: string;
  query: string;
  query_hash?: string;
  env: "primary" | "staging";
  selection?: WorkbenchSelectionInfo;
  engine: WorkbenchEngine;
  diagnosis: WorkbenchAiDiagnosis;
  source: "llm" | "heuristic";
  fallback: boolean;
  llm_available: boolean;
  llm_error?: string;
}

function appendSideQuery(
  target: Record<string, string | undefined>,
  side: "baseline" | "candidate",
  params: WorkbenchSideSelectionParams | undefined,
) {
  if (!params) return;
  if (params.bare) target[`${side}_bare`] = "true";
  if (params.pipeline_profile_id) target[`${side}_pipeline_profile_id`] = params.pipeline_profile_id;
  if (params.pipeline_version) target[`${side}_pipeline_version`] = params.pipeline_version;
  if (params.pipeline_mode) target[`${side}_pipeline_mode`] = params.pipeline_mode;
  if (params.ruleset_id) target[`${side}_ruleset_id`] = params.ruleset_id;
  if (params.ruleset_version) target[`${side}_ruleset_version`] = params.ruleset_version;
  if (params.ruleset_mode) target[`${side}_ruleset_mode`] = params.ruleset_mode;
  if (params.overlay_ruleset_id) target[`${side}_overlay_ruleset_id`] = params.overlay_ruleset_id;
  if (params.overlay_ruleset_version) target[`${side}_overlay_ruleset_version`] = params.overlay_ruleset_version;
  if (params.overlay_ruleset_mode) target[`${side}_overlay_ruleset_mode`] = params.overlay_ruleset_mode;
}

function toQuery(params: WorkbenchDiagnosisParams) {
  const query: Record<string, string | undefined> = {
    query: params.query,
    project_id: params.project_id,
    env: params.env,
    pipeline_profile_id: params.pipeline_profile_id,
    pipeline_version: params.pipeline_version,
    pipeline_mode: params.pipeline_mode,
    ruleset_id: params.ruleset_id,
    ruleset_version: params.ruleset_version,
    ruleset_mode: params.ruleset_mode,
    overlay_ruleset_id: params.overlay_ruleset_id,
    overlay_ruleset_version: params.overlay_ruleset_version,
    overlay_ruleset_mode: params.overlay_ruleset_mode,
  };
  appendSideQuery(query, "baseline", params.baseline);
  appendSideQuery(query, "candidate", params.candidate);
  return query;
}

function compactSide(params: WorkbenchSideSelectionParams | undefined) {
  if (!params) return undefined;
  const out: WorkbenchSideSelectionParams = {};
  if (params.bare) out.bare = true;
  if (params.pipeline_profile_id) out.pipeline_profile_id = params.pipeline_profile_id;
  if (params.pipeline_version) out.pipeline_version = params.pipeline_version;
  if (params.pipeline_mode) out.pipeline_mode = params.pipeline_mode;
  if (params.ruleset_id) out.ruleset_id = params.ruleset_id;
  if (params.ruleset_version) out.ruleset_version = params.ruleset_version;
  if (params.ruleset_mode) out.ruleset_mode = params.ruleset_mode;
  if (params.overlay_ruleset_id) out.overlay_ruleset_id = params.overlay_ruleset_id;
  if (params.overlay_ruleset_version) out.overlay_ruleset_version = params.overlay_ruleset_version;
  if (params.overlay_ruleset_mode) out.overlay_ruleset_mode = params.overlay_ruleset_mode;
  return out;
}

function toBody(params: WorkbenchDiagnosisParams) {
  const baseline = compactSide(params.baseline);
  const candidate = compactSide(params.candidate);
  return {
    query: params.query,
    ...(params.project_id ? { project_id: params.project_id } : {}),
    ...(params.env ? { env: params.env } : {}),
    ...(params.pipeline_profile_id
      ? { pipeline_profile_id: params.pipeline_profile_id }
      : {}),
    ...(params.pipeline_version ? { pipeline_version: params.pipeline_version } : {}),
    ...(params.pipeline_mode ? { pipeline_mode: params.pipeline_mode } : {}),
    ...(params.ruleset_id ? { ruleset_id: params.ruleset_id } : {}),
    ...(params.ruleset_version ? { ruleset_version: params.ruleset_version } : {}),
    ...(params.ruleset_mode ? { ruleset_mode: params.ruleset_mode } : {}),
    ...(params.overlay_ruleset_id ? { overlay_ruleset_id: params.overlay_ruleset_id } : {}),
    ...(params.overlay_ruleset_version
      ? { overlay_ruleset_version: params.overlay_ruleset_version }
      : {}),
    ...(params.overlay_ruleset_mode ? { overlay_ruleset_mode: params.overlay_ruleset_mode } : {}),
    ...(baseline ? { baseline } : {}),
    ...(candidate ? { candidate } : {}),
  };
}

export function fetchWorkbenchOptions(
  query: { project_id?: string } = {},
): Promise<WorkbenchOptions> {
  return apiRequest<WorkbenchOptions>("/api/platform/workbench/options", { query });
}

export function fetchWorkbenchDiagnosis(
  params: WorkbenchDiagnosisParams,
): Promise<WorkbenchDiagnosis> {
  return apiRequest<WorkbenchDiagnosis>("/api/platform/workbench/query", {
    query: toQuery(params),
  });
}

export function runWorkbenchAiDiagnosis(
  params: WorkbenchDiagnosisParams,
): Promise<WorkbenchAiDiagnosisResult> {
  return apiRequest<WorkbenchAiDiagnosisResult>("/api/platform/workbench/ai-diagnose", {
    method: "POST",
    body: toBody(params),
  });
}

export function archiveWorkbenchBadcase(
  body: Record<string, unknown>,
): Promise<CaseIngestResult> {
  return apiRequest<CaseIngestResult>("/api/cases/ingest/badcases", {
    method: "POST",
    body,
  });
}

export function generateWorkbenchRuleSuggestion(
  body: Record<string, unknown>,
): Promise<RuleSuggestion> {
  return apiRequest<RuleSuggestion>("/api/rules/ai/suggestions", {
    method: "POST",
    body,
  });
}

export function workbenchEngineItems(
  items: WorkbenchEngineItem[] | undefined,
): WorkbenchEngineItem[] {
  return Array.isArray(items) ? items : [];
}

export type { BaseWorkbenchMatchedRule };
