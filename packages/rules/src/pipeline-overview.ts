export interface PipelineOverviewRuleSummary {
  rule_id: string;
  type: string;
  match_mode: string;
  match_pattern: string;
  priority: number;
  group_name: string | null;
}

export interface PipelineOverviewStageRules {
  ruleset_id?: string | null;
  ruleset_name?: string | null;
  ruleset_version: string;
  rules: PipelineOverviewRuleSummary[];
}

export interface PipelineOverviewBoundRuleset {
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_name: string;
  active_ruleset_version: string | null;
  priority_order: number;
}

export interface PipelineOverviewStage {
  stage_id: string;
  kind: string;
  provider?: string;
  hook?: string;
  failure_policy?: string;
  timeout_ms?: number;
  max_candidates?: number;
  tunables?: Record<string, unknown>;
  rules: PipelineOverviewStageRules[];
}

export interface PipelineOverviewSkippedHook {
  hook: string;
  ruleset_version: string;
  rules: PipelineOverviewRuleSummary[];
}

export interface PipelineOverviewPipeline {
  profile_id?: string | null;
  slug: string;
  name: string;
  origin: "system_preset" | "control_plane" | "draft_only";
  is_system_preset: boolean;
  overrides_system_default: boolean;
  pipeline_version: string;
  active_version: string | null;
  draft_version: string | null;
  bound_rulesets?: PipelineOverviewBoundRuleset[];
  pending_versions_count?: number;
  stages: PipelineOverviewStage[];
  skipped_hooks: PipelineOverviewSkippedHook[];
  referenced_branches: number;
  referenced_share_pct: number;
}

export interface PipelineOverviewBranch {
  branch_id: string;
  layer_id: string;
  layer_name: string;
  source: "experiment" | "default";
  experiment_id: string | null;
  experiment_name: string | null;
  experiment_status: string | null;
  variant_key: string | null;
  variant_name: string | null;
  is_control: boolean | null;
  share_pct: number;
  requested_profile: string | null;
  pipeline_profile_id?: string | null;
  pipeline_profile: string;
  pipeline_version: string;
  pipeline_name: string;
  pipeline_origin: "system_preset" | "control_plane";
  fallback_reason: string | null;
  ruleset_id?: string | null;
  ruleset_version: string | null;
  ruleset_versions?: string[];
  ruleset_source: "variant" | "active_ruleset" | "bound_rulesets" | "none";
  ruleset_rule_count: number;
}

export interface PipelineOverviewLayer {
  layer_id: string;
  layer_name: string;
  branches: PipelineOverviewBranch[];
}

export interface PipelineOverviewResponse {
  project_id: string;
  generated_at: string;
  active_ruleset_version: string | null;
  layers: PipelineOverviewLayer[];
  branches: PipelineOverviewBranch[];
  pipelines: PipelineOverviewPipeline[];
}
