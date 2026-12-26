export interface PipelineOverviewRuleSummary {
  rule_id: string;
  type: string;
  match_mode: string;
  match_pattern: string;
  priority: number;
  group_name: string | null;
  source?: "main" | "overlay";
  source_ruleset_version?: string | null;
}

export interface PipelineOverviewStageRules {
  ruleset_id?: string | null;
  ruleset_name?: string | null;
  ruleset_version: string;
  source?: "main" | "overlay";
  rules: PipelineOverviewRuleSummary[];
}

export interface PipelineOverviewStage {
  stage_id: string;
  kind: string;
  provider?: string;
  hook?: string;
  parallel_group?: string;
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

export interface PipelineOverviewHookBreakdown {
  hook: string;
  main_count: number;
  overlay_count: number;
  total_count: number;
}

export interface PipelineOverviewDefaultPipeline {
  profile_id: string | null;
  slug: string;
  name: string;
  version: string;
  origin: "system_preset" | "control_plane";
  is_system_preset: boolean;
  stages: PipelineOverviewStage[];
  skipped_hooks: PipelineOverviewSkippedHook[];
}

export interface PipelineOverviewMainRuleset {
  ruleset_id: string | null;
  slug: string | null;
  name: string | null;
  active_version: string | null;
  rule_count: number;
}

export interface PipelineOverviewBlocklistSummary {
  total_entries: number;
  org_entries: number;
  project_entries: number;
  updated_at: string | null;
}

export interface PipelineOverviewPipeline {
  profile_id?: string | null;
  slug: string;
  name: string;
  origin: "system_preset" | "control_plane" | "draft_only";
  is_system_preset: boolean;
  is_default?: boolean;
  overrides_system_default: boolean;
  pipeline_version: string;
  active_version: string | null;
  draft_version: string | null;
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
  reuses_default_pipeline: boolean;
  fallback_reason: string | null;
  ruleset_id?: string | null;
  ruleset_version: string | null;
  main_ruleset_version: string | null;
  overlay_ruleset_version: string | null;
  overlay_ruleset_name: string | null;
  ruleset_versions?: string[];
  ruleset_source: "variant" | "active_ruleset" | "none";
  ruleset_rule_count: number;
  stage_rule_counts?: PipelineOverviewHookBreakdown[];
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
  default_pipeline: PipelineOverviewDefaultPipeline;
  main_ruleset: PipelineOverviewMainRuleset;
  blocklist_summary: PipelineOverviewBlocklistSummary;
  layers: PipelineOverviewLayer[];
  branches: PipelineOverviewBranch[];
  pipelines: PipelineOverviewPipeline[];
}
