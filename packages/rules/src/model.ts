import {
  resolveTenantProject,
  type DomainEventBus,
  type LlmClient,
  type LlmClientResolver,
  type PlatformDatabase,
  type ProjectAdapterResolver,
  type ProjectRow,
} from "@verqua/platform";
import { RulesError } from "./errors.js";
import type {
  DeliveredQuConfig,
  MatchMode,
  RulePatchOp,
  RuleType,
  RulesetKind,
} from "@verqua/shared";
import type { MergeBatchActionType, RulesetLifecycleStatus } from "./db/schema.shared.js";
import type { SearchAdapter } from "@verqua/runtime";
import type { RuleSource } from "./rules/compiler.js";
import type { AuthoringPayload } from "./rules/schemas.js";
import type { RuleInput } from "./rules/schemas.js";
import type { ConflictSummary } from "./rules/conflicts.js";

export interface AutopilotClusterQuery {
  query: string;
  case_id?: string | null;
  query_hash?: string | null;
  affected_pv?: number | null;
}

export interface AutopilotClusterContext {
  cluster_id: string;
  title?: string;
  status?: string;
  signal_bucket?: string;
  root_cause_category?: string | null;
  root_cause_summary?: string | null;
  confidence?: number | null;
  recommendation?: string | null;
  affected_pv?: number;
  case_count?: number;
  representative_queries?: AutopilotClusterQuery[];
  query_set_id?: string | null;
  linked_ruleset_version?: string | null;
  linked_experiment_id?: string | null;
}

export interface AutopilotPorts {
  getCluster?: (
    tenantId: string,
    projectId: string,
    clusterId: string,
  ) => Promise<AutopilotClusterContext | null>;
  listActiveClusters?: (
    tenantId: string,
    projectId: string,
  ) => Promise<AutopilotClusterContext[]>;
  validateExperiment?: (
    tenantId: string,
    projectId: string,
    experimentId: string,
  ) => Promise<boolean>;
}

export interface RulesRuntime {
  db: PlatformDatabase;
  eventBus?: DomainEventBus;
  llmClient?: LlmClient | null;
  llmClientResolver?: LlmClientResolver;
  now?: () => Date;
  adapter?: SearchAdapter;
  adapterResolver?: ProjectAdapterResolver;
  autopilotPorts?: AutopilotPorts;
  /** Optional resolver returning active project QU config for sandbox parity. */
  quConfigResolver?: (tenantId: string, projectId: string) => Promise<DeliveredQuConfig | null>;
}

export interface RuleSetRow {
  id: string;
  tenant_id: string;
  project_id: string;
  slug: string;
  name: string;
  kind?: RulesetKind;
  lifecycle_status?: RulesetLifecycleStatus;
  base_main_version?: string | null;
  absorbed_into_version?: string | null;
  absorbed_batch_id?: string | null;
  absorbed_at?: string | null;
  is_ephemeral?: number | boolean;
  expires_at?: string | null;
  active_ruleset_version: string | null;
  next_seq: number;
  created_at: string;
  updated_at: string;
}

export interface RuleItemRow {
  id: string;
  tenant_id: string;
  ruleset_id: string;
  type: RuleType;
  match_mode: MatchMode;
  match_pattern: string;
  priority: number;
  payload_json: string;
  group_name?: string | null;
  conditions_json?: string;
  starts_at: string | null;
  expires_at: string | null;
  enabled: number | boolean;
  op?: RulePatchOp;
  target_main_rule_id?: string | null;
  source_batch_id?: string | null;
  source_overlay_ruleset_id?: string | null;
  source_cluster_id: string | null;
  source_case_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface RuleReleaseRow {
  id: string;
  tenant_id: string;
  project_id: string;
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_version: string;
  seq: number;
  target: string;
  status: string;
  compiled_payload_json: string;
  conflict_summary_json: string;
  preview_snapshot_json: string | null;
  gate_run_id: string | null;
  gate_mode: string | null;
  gate_verdict: string | null;
  gate_result_json: string | null;
  linked_experiment_id: string | null;
  merge_plan_json?: string | null;
  merge_batch_id?: string | null;
  approval_requested_by: string | null;
  approved_by: string | null;
  published_by: string | null;
  created_at: string;
  published_at: string | null;
  rolled_back_at: string | null;
}

export interface RuleMergeBatchRow {
  id: string;
  tenant_id: string;
  project_id: string;
  main_ruleset_id: string;
  target_main_version: string;
  base_main_version: string | null;
  source_overlay_ruleset_id: string | null;
  source_overlay_version: string | null;
  linked_experiment_id: string | null;
  action_type: MergeBatchActionType | string;
  diff_summary_json: string;
  merged_by: string;
  approved_by: string | null;
  created_at: string;
}

export interface RuleBlocklistEntryRow {
  id: string;
  tenant_id: string;
  project_id: string | null;
  blocklist_version: string;
  seq: number;
  dimension: string;
  value: string;
  match_mode: string;
  reason: string;
  created_by: string;
  created_at: string;
}

export interface RuleApprovalRow {
  id: string;
  tenant_id: string;
  project_id: string;
  ruleset_id: string;
  ruleset_version: string;
  status: string;
  requested_by: string;
  requested_at: string;
  approver_id: string | null;
  decided_at: string | null;
  comment: string | null;
}

export interface RuleAutopilotRunRow {
  id: string;
  tenant_id: string;
  project_id: string;
  kind: string;
  ruleset_id: string | null;
  suggestion_id: string | null;
  source_cluster_id: string | null;
  source_case_id: string | null;
  source_query: string | null;
  provider: string;
  model: string;
  confidence_max: number;
  status: string;
  rules_json: string;
  warnings_json: string;
  accepted_rules_json: string | null;
  accepted_at: string | null;
  current_step: string;
  steps_json: string;
  source_ref_json: string;
  preview_snapshot_json: string | null;
  ruleset_version: string | null;
  gate_run_id: string | null;
  experiment_id: string | null;
  error_json: string | null;
  triage_json: string | null;
  idempotency_key: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface RuleAutopilotSettingsRow {
  id: string;
  tenant_id: string;
  project_id: string;
  mode: string;
  last_patrol_at: string | null;
  last_patrol_summary_json: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export function rulesNow(runtime: RulesRuntime): Date {
  return runtime.now ? runtime.now() : new Date();
}

export function rulesNowIso(runtime: RulesRuntime): string {
  return rulesNow(runtime).toISOString();
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function rowToRuleSource(row: RuleItemRow): RuleSource {
  const payload = safeJson<AuthoringPayload>(row.payload_json, {} as AuthoringPayload);
  const conditions = safeJson<Record<string, string[]>>(row.conditions_json, {});
  return {
    id: row.id,
    type: row.type,
    match_mode: row.match_mode,
    match_pattern: row.match_pattern,
    priority: Number(row.priority ?? 0),
    payload,
    starts_at: row.starts_at,
    expires_at: row.expires_at,
    enabled: Boolean(row.enabled),
    ...(conditions && Object.keys(conditions).length > 0 ? { conditions } : {}),
    ...(row.op && row.op !== "add" ? { op: row.op } : {}),
    ...(row.target_main_rule_id ? { target_main_rule_id: row.target_main_rule_id } : {}),
  };
}

export function rowToConflictRule(row: RuleItemRow) {
  return {
    id: row.id,
    type: row.type,
    match_mode: row.match_mode,
    match_pattern: row.match_pattern,
    priority: Number(row.priority ?? 0),
    payload: safeJson<AuthoringPayload>(row.payload_json, {} as AuthoringPayload),
    starts_at: row.starts_at,
    expires_at: row.expires_at,
    enabled: Boolean(row.enabled),
  };
}

export function serializeRuleItem(row: RuleItemRow) {
  const conditions = safeJson<Record<string, string[]>>(row.conditions_json, {});
  return {
    id: row.id,
    ruleset_id: row.ruleset_id,
    type: row.type,
    match: { mode: row.match_mode, pattern: row.match_pattern },
    priority: Number(row.priority ?? 0),
    payload: safeJson<AuthoringPayload>(row.payload_json, {} as AuthoringPayload),
    group_name: row.group_name ?? null,
    conditions: conditions && typeof conditions === "object" ? conditions : {},
    starts_at: row.starts_at,
    expires_at: row.expires_at,
    enabled: Boolean(row.enabled),
    op: (row.op ?? "add") as RulePatchOp,
    target_main_rule_id: row.target_main_rule_id ?? null,
    source_batch_id: row.source_batch_id ?? null,
    source_overlay_ruleset_id: row.source_overlay_ruleset_id ?? null,
    source_cluster_id: row.source_cluster_id,
    source_case_id: row.source_case_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function resolveRulesProject(
  db: PlatformDatabase,
  tenantId: string,
  projectIdOrSlug?: string | null,
): Promise<ProjectRow> {
  const project = await resolveTenantProject(db, tenantId, projectIdOrSlug);
  if (!project) {
    throw new RulesError(404, "project_not_found", "Project not found");
  }
  return project;
}

export function serializeRuleSet(
  row: RuleSetRow,
  extra: { rule_count?: number } = {},
) {
  return {
    id: row.id,
    project_id: row.project_id,
    slug: row.slug,
    name: row.name,
    kind: (row.kind ?? "overlay") as RulesetKind,
    lifecycle_status: (row.lifecycle_status ?? "active") as RulesetLifecycleStatus,
    base_main_version: row.base_main_version ?? null,
    absorbed_into_version: row.absorbed_into_version ?? null,
    absorbed_batch_id: row.absorbed_batch_id ?? null,
    absorbed_at: row.absorbed_at ?? null,
    is_ephemeral: Boolean(row.is_ephemeral),
    expires_at: row.expires_at ?? null,
    active_ruleset_version: row.active_ruleset_version,
    next_seq: Number(row.next_seq ?? 1),
    ...(extra.rule_count === undefined ? {} : { rule_count: extra.rule_count }),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function serializeRelease(
  row: RuleReleaseRow,
  extra: { approval?: RuleApprovalRow | null } = {},
) {
  return {
    id: row.id,
    project_id: row.project_id,
    ruleset_id: row.ruleset_id,
    ruleset_slug: row.ruleset_slug,
    ruleset_version: row.ruleset_version,
    seq: Number(row.seq),
    target: row.target,
    status: row.status,
    compiled_payload: safeJson<unknown>(row.compiled_payload_json, null),
    conflict_summary: safeJson<ConflictSummary>(row.conflict_summary_json, {
      blocking: [],
      warnings: [],
      conflicts: [],
    }),
    preview_snapshot: row.preview_snapshot_json
      ? safeJson<unknown>(row.preview_snapshot_json, null)
      : null,
    gate_run_id: row.gate_run_id,
    gate_mode: row.gate_mode,
    gate_verdict: row.gate_verdict,
    gate_result: row.gate_result_json
      ? safeJson<unknown>(row.gate_result_json, null)
      : null,
    linked_experiment_id: row.linked_experiment_id,
    merge_plan: row.merge_plan_json ? safeJson<unknown>(row.merge_plan_json, null) : null,
    merge_batch_id: row.merge_batch_id ?? null,
    approval_requested_by: row.approval_requested_by,
    approved_by: row.approved_by,
    published_by: row.published_by,
    ...(extra.approval === undefined
      ? {}
      : {
          approval_status: extra.approval?.status ?? null,
          auto_admitted: extra.approval?.status === "auto_admitted",
          approval: extra.approval
            ? {
                id: extra.approval.id,
                status: extra.approval.status,
                requested_by: extra.approval.requested_by,
                requested_at: extra.approval.requested_at,
                approver_id: extra.approval.approver_id,
                decided_at: extra.approval.decided_at,
                comment: extra.approval.comment,
              }
            : null,
        }),
    created_at: row.created_at,
    published_at: row.published_at,
    rolled_back_at: row.rolled_back_at,
  };
}

export type StoredRule = {
  index: number;
  type: RuleType;
  match: { mode: MatchMode; pattern: string };
  priority: number;
  payload: AuthoringPayload;
  confidence: number;
  needs_review: boolean;
  reason: string;
  source_case_id: string | null;
};

export type SuggestionClusterContext = {
  cluster_id: string;
  title?: string;
  root_cause_category?: string | null;
  root_cause_summary?: string | null;
  affected_pv?: number;
  case_count?: number;
};

export type SuggestionOrigin = "autopilot" | "sandbox_manual" | "legacy_suggestion";

export type SuggestionRecord = {
  suggestion_id: string;
  source_cluster_id: string | null;
  source_case_id: string | null;
  source_query: string | null;
  ruleset_id: string | null;
  provider: string;
  model: string;
  rules: StoredRule[];
  warnings: string[];
  confidence_max: number;
  status: string;
  origin: SuggestionOrigin;
  enqueue_autopilot: boolean;
  created_by: string;
  created_at: string;
  cluster_context?: SuggestionClusterContext | null;
};

export function extractSuggestionOriginMeta(row: RuleAutopilotRunRow): {
  origin: SuggestionOrigin;
  enqueue_autopilot: boolean;
} {
  const raw = safeJson<Record<string, unknown>>(row.source_ref_json, {});
  const origin: SuggestionOrigin =
    raw.origin === "autopilot"
      ? "autopilot"
      : raw.origin === "sandbox_manual"
        ? "sandbox_manual"
        : "legacy_suggestion";
  const enqueue_autopilot =
    typeof raw.enqueue_autopilot === "boolean"
      ? raw.enqueue_autopilot
      : origin === "autopilot";
  return { origin, enqueue_autopilot };
}

export function serializeSuggestion(row: RuleAutopilotRunRow): SuggestionRecord {
  const { origin, enqueue_autopilot } = extractSuggestionOriginMeta(row);
  return {
    suggestion_id: row.id,
    source_cluster_id: row.source_cluster_id,
    source_case_id: row.source_case_id,
    source_query: row.source_query,
    ruleset_id: row.ruleset_id,
    provider: row.provider,
    model: row.model,
    rules: safeJson<StoredRule[]>(row.rules_json, []),
    warnings: safeJson<string[]>(row.warnings_json, []),
    confidence_max: Number(row.confidence_max ?? 0),
    status: row.status,
    origin,
    enqueue_autopilot,
    created_by: row.created_by,
    created_at: row.created_at,
  };
}

export function toRuleInputFromStored(
  rule: StoredRule,
  sourceClusterId?: string | null,
): RuleInput {
  return {
    type: rule.type,
    match: rule.match,
    priority: rule.priority,
    payload: rule.payload,
    starts_at: null,
    expires_at: null,
    enabled: true,
    source_cluster_id: sourceClusterId ?? null,
    source_case_id: rule.source_case_id,
    group_name: null,
    conditions: {},
    op: "add",
    target_main_rule_id: null,
  };
}
