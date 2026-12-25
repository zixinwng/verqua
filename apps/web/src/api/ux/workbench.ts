import { apiRequest } from "../client";
import type {
  AppliedRuleInfo,
  AppliedRulesetInfo,
  CaseIngestResult,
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
  applied_rulesets: AppliedRulesetInfo[];
}

export interface WorkbenchEngine
  extends Omit<BaseWorkbenchEngine, "matched_rules"> {
  matched_rules: WorkbenchMatchedRule[];
  rule_details?: WorkbenchRuleDetail[];
  applied_rules?: AppliedRuleInfo[];
  applied_rulesets?: AppliedRulesetInfo[];
  selection?: WorkbenchSelectionInfo;
  serp_diff?: SerpQueryDiff | null;
  conflicts?: { blocking: unknown[]; warnings: unknown[]; conflicts: unknown[] };
}

export interface WorkbenchDiagnosis
  extends Omit<BaseWorkbenchDiagnosis, "engine"> {
  engine: WorkbenchEngine;
  selection?: WorkbenchSelectionInfo;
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

function toQuery(params: WorkbenchDiagnosisParams) {
  return {
    query: params.query,
    project_id: params.project_id,
    env: params.env,
    pipeline_profile_id: params.pipeline_profile_id,
    pipeline_version: params.pipeline_version,
    pipeline_mode: params.pipeline_mode,
    ruleset_id: params.ruleset_id,
    ruleset_version: params.ruleset_version,
    ruleset_mode: params.ruleset_mode,
  };
}

function toBody(params: WorkbenchDiagnosisParams) {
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
