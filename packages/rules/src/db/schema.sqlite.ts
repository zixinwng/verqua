import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/* ------------------------------------------------------------------ */
/* rules module tables (`rule_*` namespace).                          */
/* ------------------------------------------------------------------ */

export const ruleSets = sqliteTable(
  "rule_sets",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("overlay"),
    lifecycleStatus: text("lifecycle_status").notNull().default("active"),
    baseMainVersion: text("base_main_version"),
    absorbedIntoVersion: text("absorbed_into_version"),
    absorbedBatchId: text("absorbed_batch_id"),
    absorbedAt: text("absorbed_at"),
    isEphemeral: integer("is_ephemeral", { mode: "boolean" }).notNull().default(false),
    expiresAt: text("expires_at"),
    activeRulesetVersion: text("active_ruleset_version"),
    nextSeq: integer("next_seq").notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("rule_sets_tenant_project_slug_unique").on(
      t.tenantId,
      t.projectId,
      t.slug,
    ),
  ],
);

export const ruleItems = sqliteTable(
  "rule_items",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    rulesetId: text("ruleset_id").notNull(),
    type: text("type").notNull(),
    matchMode: text("match_mode").notNull(),
    matchPattern: text("match_pattern").notNull().default(""),
    priority: integer("priority").notNull().default(0),
    payloadJson: text("payload_json").notNull().default("{}"),
    groupName: text("group_name"),
    conditionsJson: text("conditions_json").notNull().default("{}"),
    startsAt: text("starts_at"),
    expiresAt: text("expires_at"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    op: text("op").notNull().default("add"),
    targetMainRuleId: text("target_main_rule_id"),
    sourceBatchId: text("source_batch_id"),
    sourceOverlayRulesetId: text("source_overlay_ruleset_id"),
    sourceClusterId: text("source_cluster_id"),
    sourceCaseId: text("source_case_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("rule_items_tenant_ruleset_idx").on(t.tenantId, t.rulesetId),
  ],
);

export const ruleReleases = sqliteTable(
  "rule_releases",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    rulesetId: text("ruleset_id").notNull(),
    rulesetSlug: text("ruleset_slug").notNull(),
    rulesetVersion: text("ruleset_version").notNull(),
    seq: integer("seq").notNull(),
    target: text("target").notNull().default("trafficlab"),
    status: text("status").notNull(),
    compiledPayloadJson: text("compiled_payload_json").notNull(),
    conflictSummaryJson: text("conflict_summary_json").notNull().default("{}"),
    previewSnapshotJson: text("preview_snapshot_json"),
    gateRunId: text("gate_run_id"),
    gateMode: text("gate_mode"),
    gateVerdict: text("gate_verdict"),
    gateResultJson: text("gate_result_json"),
    linkedExperimentId: text("linked_experiment_id"),
    mergePlanJson: text("merge_plan_json"),
    mergeBatchId: text("merge_batch_id"),
    approvalRequestedBy: text("approval_requested_by"),
    approvedBy: text("approved_by"),
    publishedBy: text("published_by"),
    createdAt: text("created_at").notNull(),
    publishedAt: text("published_at"),
    rolledBackAt: text("rolled_back_at"),
  },
  (t) => [
    uniqueIndex("rule_releases_tenant_version_unique").on(
      t.tenantId,
      t.rulesetVersion,
    ),
    uniqueIndex("rule_releases_tenant_ruleset_seq_unique").on(
      t.tenantId,
      t.rulesetId,
      t.seq,
    ),
    index("rule_releases_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export const ruleBlocklistEntries = sqliteTable(
  "rule_blocklist_entries",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id"),
    blocklistVersion: text("blocklist_version").notNull(),
    seq: integer("seq").notNull(),
    dimension: text("dimension").notNull(),
    value: text("value").notNull(),
    matchMode: text("match_mode").notNull(),
    reason: text("reason").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("rule_blocklist_entries_tenant_version_idx").on(
      t.tenantId,
      t.blocklistVersion,
    ),
    index("rule_blocklist_entries_tenant_project_version_idx").on(
      t.tenantId,
      t.projectId,
      t.blocklistVersion,
    ),
  ],
);

export const ruleApprovals = sqliteTable(
  "rule_approvals",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    rulesetId: text("ruleset_id").notNull(),
    rulesetVersion: text("ruleset_version").notNull(),
    status: text("status").notNull().default("pending"),
    requestedBy: text("requested_by").notNull(),
    requestedAt: text("requested_at").notNull(),
    approverId: text("approver_id"),
    decidedAt: text("decided_at"),
    comment: text("comment"),
  },
  (t) => [
    uniqueIndex("rule_approvals_tenant_version_unique").on(
      t.tenantId,
      t.rulesetVersion,
    ),
  ],
);

export const ruleAutopilotRuns = sqliteTable(
  "rule_autopilot_runs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    kind: text("kind").notNull().default("run"),
    rulesetId: text("ruleset_id"),
    suggestionId: text("suggestion_id"),
    sourceClusterId: text("source_cluster_id"),
    sourceCaseId: text("source_case_id"),
    sourceQuery: text("source_query"),
    provider: text("provider").notNull().default("none"),
    model: text("model").notNull().default("none"),
    confidenceMax: real("confidence_max").notNull().default(0),
    status: text("status").notNull(),
    rulesJson: text("rules_json").notNull().default("[]"),
    warningsJson: text("warnings_json").notNull().default("[]"),
    acceptedRulesJson: text("accepted_rules_json"),
    acceptedAt: text("accepted_at"),
    currentStep: text("current_step").notNull().default("queued"),
    stepsJson: text("steps_json").notNull().default("[]"),
    sourceRefJson: text("source_ref_json").notNull().default("{}"),
    previewSnapshotJson: text("preview_snapshot_json"),
    rulesetVersion: text("ruleset_version"),
    gateRunId: text("gate_run_id"),
    experimentId: text("experiment_id"),
    errorJson: text("error_json"),
    triageJson: text("triage_json"),
    idempotencyKey: text("idempotency_key"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("rule_autopilot_runs_tenant_idempotency_unique").on(
      t.tenantId,
      t.idempotencyKey,
    ),
    index("rule_autopilot_runs_tenant_kind_idx").on(t.tenantId, t.kind),
    index("rule_autopilot_runs_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export const ruleAutopilotSettings = sqliteTable(
  "rule_autopilot_settings",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    mode: text("mode").notNull().default("suggest"),
    lastPatrolAt: text("last_patrol_at"),
    lastPatrolSummaryJson: text("last_patrol_summary_json"),
    updatedBy: text("updated_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("rule_autopilot_settings_tenant_project_unique").on(
      t.tenantId,
      t.projectId,
    ),
    index("rule_autopilot_settings_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export const rulePipelineProfiles = sqliteTable(
  "rule_pipeline_profiles",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    draftDefinitionJson: text("draft_definition_json").notNull(),
    activeVersion: text("active_version"),
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    nextSeq: integer("next_seq").notNull().default(1),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("rule_pipeline_profiles_tenant_project_slug_unique").on(
      t.tenantId,
      t.projectId,
      t.slug,
    ),
  ],
);

export const rulePipelineVersions = sqliteTable(
  "rule_pipeline_versions",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    profileId: text("profile_id").notNull(),
    slug: text("slug").notNull(),
    pipelineVersion: text("pipeline_version").notNull(),
    seq: integer("seq").notNull(),
    definitionJson: text("definition_json").notNull(),
    status: text("status").notNull(),
    approvalRequestedBy: text("approval_requested_by"),
    approvedBy: text("approved_by"),
    approvalComment: text("approval_comment"),
    requestedAt: text("requested_at"),
    decidedAt: text("decided_at"),
    publishedAt: text("published_at"),
    rolledBackAt: text("rolled_back_at"),
    linkedExperimentId: text("linked_experiment_id"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    activatedAt: text("activated_at"),
  },
  (t) => [
    uniqueIndex("rule_pipeline_versions_tenant_version_unique").on(
      t.tenantId,
      t.pipelineVersion,
    ),
    uniqueIndex("rule_pipeline_versions_tenant_profile_seq_unique").on(
      t.tenantId,
      t.profileId,
      t.seq,
    ),
    index("rule_pipeline_versions_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export const ruleMergeBatches = sqliteTable(
  "rule_merge_batches",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    mainRulesetId: text("main_ruleset_id").notNull(),
    targetMainVersion: text("target_main_version").notNull(),
    baseMainVersion: text("base_main_version"),
    sourceOverlayRulesetId: text("source_overlay_ruleset_id"),
    sourceOverlayVersion: text("source_overlay_version"),
    linkedExperimentId: text("linked_experiment_id"),
    actionType: text("action_type").notNull(),
    diffSummaryJson: text("diff_summary_json").notNull().default("{}"),
    mergedBy: text("merged_by").notNull(),
    approvedBy: text("approved_by"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("rule_merge_batches_tenant_project_idx").on(t.tenantId, t.projectId),
    index("rule_merge_batches_tenant_main_created_idx").on(
      t.tenantId,
      t.mainRulesetId,
      t.createdAt,
    ),
  ],
);

export type RuleSetRow = typeof ruleSets.$inferSelect;
export type RulePipelineProfileRow = typeof rulePipelineProfiles.$inferSelect;
export type RulePipelineVersionRow = typeof rulePipelineVersions.$inferSelect;
export type RuleMergeBatchRow = typeof ruleMergeBatches.$inferSelect;
export type RuleItemRow = typeof ruleItems.$inferSelect;
export type RuleReleaseRow = typeof ruleReleases.$inferSelect;
export type RuleBlocklistEntryRow = typeof ruleBlocklistEntries.$inferSelect;
export type RuleApprovalRow = typeof ruleApprovals.$inferSelect;
export type RuleAutopilotRunRow = typeof ruleAutopilotRuns.$inferSelect;
