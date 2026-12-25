
export const RULESET_KINDS = ["main", "overlay"] as const;
export type RulesetKind = (typeof RULESET_KINDS)[number];

export const RULESET_LIFECYCLE_STATUSES = [
  "active",
  "absorbed",
  "archived",
] as const;
export type RulesetLifecycleStatus = (typeof RULESET_LIFECYCLE_STATUSES)[number];

export const RULE_PATCH_OPS = ["add", "override", "disable"] as const;
export type RulePatchOp = (typeof RULE_PATCH_OPS)[number];

export const MERGE_BATCH_ACTION_TYPES = [
  "absorb",
  "revert_batch",
  "split_edit",
] as const;
export type MergeBatchActionType = (typeof MERGE_BATCH_ACTION_TYPES)[number];

export const RELEASE_STATUSES = [
  "draft",
  "pending_gate",
  "pending_approval",
  "published_experiment",
  "active",
  "superseded",
  "rolled_back",
] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];

export const PIPELINE_VERSION_STATUSES = [
  "draft",
  "pending_approval",
  "published_experiment",
  "active",
  "superseded",
  "rolled_back",
] as const;
export type PipelineVersionStatus = (typeof PIPELINE_VERSION_STATUSES)[number];

export const ALLOWED_PIPELINE_VERSION_TRANSITIONS: Record<
  PipelineVersionStatus,
  PipelineVersionStatus[]
> = {
  draft: ["pending_approval"],
  pending_approval: ["draft", "published_experiment"],
  published_experiment: ["active", "rolled_back"],
  active: ["superseded", "rolled_back"],
  superseded: ["active"],
  rolled_back: [],
};

export const RELEASE_TARGETS = ["trafficlab", "production"] as const;
export type ReleaseTarget = (typeof RELEASE_TARGETS)[number];

export const ALLOWED_RELEASE_TRANSITIONS: Record<ReleaseStatus, ReleaseStatus[]> = {
  draft: ["pending_gate", "pending_approval", "published_experiment", "active"],
  pending_gate: ["draft", "pending_approval"],
  pending_approval: ["draft", "published_experiment"],
  published_experiment: ["active", "rolled_back"],
  active: ["rolled_back", "superseded"],
  superseded: ["active"],
  rolled_back: [],
};

export const BLOCKLIST_DIMENSIONS = [
  "blocked_query",
  "blocked_item",
  "blocked_shop",
  "blocked_category",
] as const;
export type BlocklistDimension = (typeof BLOCKLIST_DIMENSIONS)[number];

export const APPROVAL_STATUSES = ["pending", "approved", "rejected"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const AUTOPILOT_STATUSES = [
  "queued",
  "generating",
  "validating",
  "previewing",
  "awaiting_adoption",
  "version_created",
  "waiting_gate",
  "gate_passed",
  "model_track_recommended",
  "model_brief_created",
  "experiment_created",
  "dismissed",
  "completed",
  "generation_failed",
  "validation_failed",
  "preview_failed",
  "version_failed",
  "gate_failed",
  "cancelled",
] as const;

export const AUTOPILOT_MODES = ["suggest", "semi_auto", "guarded_auto"] as const;
export type AutopilotMode = (typeof AUTOPILOT_MODES)[number];
export type AutopilotStatus = (typeof AUTOPILOT_STATUSES)[number];

export const AUTOPILOT_STEPS = [
  "generating",
  "validating",
  "previewing",
  "adoption",
  "version",
  "gate",
] as const;
export type AutopilotStepName = (typeof AUTOPILOT_STEPS)[number];

export const SUGGESTION_STATUSES = [
  "draft",
  "ready",
  "accepted",
  "dismissed",
  "failed",
] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];
