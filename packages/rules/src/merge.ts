import { randomId } from "@verqua/platform";
import type { CompiledRulesetEnvelope, RulePatchOp } from "@verqua/shared";
import { RulesError } from "./errors.js";
import {
  isRecord,
  rulesNow,
  rulesNowIso,
  safeJson,
  serializeRelease,
  type RuleApprovalRow,
  type RuleItemRow,
  type RuleMergeBatchRow,
  type RuleReleaseRow,
  type RuleSetRow,
  type RulesRuntime,
} from "./model.js";
import { compileRuleset, type RuleSource } from "./rules/compiler.js";
import { detectConflicts, type ConflictRule, type ConflictSummary } from "./rules/conflicts.js";
import type { AuthoringPayload } from "./rules/schemas.js";
import {
  getActiveBlocklistEnvelope,
  getMainRulesetRow,
  getRulesetRow,
  loadRulesetItemRows,
} from "./rulesets.js";
import type { MergeBatchActionType } from "./db/schema.shared.js";

export interface MergeRuleSnapshot {
  rule_id: string;
  type: RuleItemRow["type"];
  match_mode: RuleItemRow["match_mode"];
  match_pattern: string;
  priority: number;
  payload: AuthoringPayload;
  group_name: string | null;
  conditions: Record<string, string[]>;
  starts_at: string | null;
  expires_at: string | null;
  enabled: boolean;
  source_cluster_id: string | null;
  source_case_id: string | null;
  source_batch_id: string | null;
  source_overlay_ruleset_id: string | null;
}

export interface MergeDiffEntry {
  rule_id: string;
  op: RulePatchOp;
  before: MergeRuleSnapshot | null;
  after: MergeRuleSnapshot | null;
}

export interface MergeDiffSummary {
  added: MergeDiffEntry[];
  overridden: MergeDiffEntry[];
  disabled: MergeDiffEntry[];
}

export interface MergePlan {
  action_type: MergeBatchActionType;
  main_ruleset_id: string;
  base_main_version: string | null;
  source_overlay_ruleset_id: string | null;
  source_overlay_version: string | null;
  source_batch_id?: string | null;
  linked_experiment_id: string | null;
  diff_summary: MergeDiffSummary;
  next_main_items: MergeRuleSnapshot[];
  merged_by: string;
}

export interface MergeBatchView {
  id: string;
  project_id: string;
  main_ruleset_id: string;
  target_main_version: string;
  base_main_version: string | null;
  source_overlay_ruleset_id: string | null;
  source_overlay_version: string | null;
  linked_experiment_id: string | null;
  action_type: MergeBatchActionType;
  diff_summary: MergeDiffSummary;
  merged_by: string;
  approved_by: string | null;
  created_at: string;
}

export interface SubsequentBatchConflict {
  rule_id: string;
  op: RulePatchOp;
  reason: "modified_by_later_batch" | "deleted_by_later_batch" | "diverged_from_batch";
  batch_after: MergeRuleSnapshot | null;
  current: MergeRuleSnapshot | null;
  restore_before: MergeRuleSnapshot | null;
}

export interface AbsorbPreviewResult {
  overlay_ruleset_id: string;
  overlay_slug: string;
  overlay_name: string;
  overlay_version: string | null;
  main_ruleset_id: string;
  main_slug: string;
  current_main_version: string | null;
  base_main_version: string | null;
  drifted: boolean;
  drift_warnings: string[];
  diff_summary: MergeDiffSummary;
  conflicts: ConflictSummary;
  next_main_count: number;
}

export interface RevertPreviewResult {
  batch: MergeBatchView;
  subsequent_conflicts: SubsequentBatchConflict[];
  diff_summary: MergeDiffSummary;
  conflicts: ConflictSummary;
}

export function itemRowToSnapshot(row: RuleItemRow): MergeRuleSnapshot {
  return {
    rule_id: row.id,
    type: row.type,
    match_mode: row.match_mode,
    match_pattern: row.match_pattern,
    priority: Number(row.priority ?? 0),
    payload: safeJson<AuthoringPayload>(row.payload_json, {} as AuthoringPayload),
    group_name: row.group_name ?? null,
    conditions: safeJson<Record<string, string[]>>(row.conditions_json, {}),
    starts_at: row.starts_at,
    expires_at: row.expires_at,
    enabled: Boolean(row.enabled),
    source_cluster_id: row.source_cluster_id,
    source_case_id: row.source_case_id,
    source_batch_id: row.source_batch_id ?? null,
    source_overlay_ruleset_id: row.source_overlay_ruleset_id ?? null,
  };
}

export function snapshotToRuleSource(snap: MergeRuleSnapshot): RuleSource {
  return {
    id: snap.rule_id,
    type: snap.type,
    match_mode: snap.match_mode,
    match_pattern: snap.match_pattern,
    priority: snap.priority,
    payload: snap.payload,
    starts_at: snap.starts_at,
    expires_at: snap.expires_at,
    enabled: snap.enabled,
    ...(snap.conditions && Object.keys(snap.conditions).length > 0
      ? { conditions: snap.conditions }
      : {}),
  };
}

export function snapshotToConflictRule(snap: MergeRuleSnapshot): ConflictRule {
  return {
    id: snap.rule_id,
    type: snap.type,
    match_mode: snap.match_mode,
    match_pattern: snap.match_pattern,
    priority: snap.priority,
    payload: snap.payload,
    starts_at: snap.starts_at,
    expires_at: snap.expires_at,
    enabled: snap.enabled,
  };
}

function stableRuleSignature(snap: MergeRuleSnapshot | null): string {
  if (!snap) return "null";
  return JSON.stringify({
    type: snap.type,
    match_mode: snap.match_mode,
    match_pattern: snap.match_pattern,
    priority: snap.priority,
    payload: snap.payload,
    group_name: snap.group_name,
    conditions: snap.conditions,
    starts_at: snap.starts_at,
    expires_at: snap.expires_at,
    enabled: snap.enabled,
  });
}

export function serializeMergeBatch(row: RuleMergeBatchRow): MergeBatchView {
  return {
    id: row.id,
    project_id: row.project_id,
    main_ruleset_id: row.main_ruleset_id,
    target_main_version: row.target_main_version,
    base_main_version: row.base_main_version ?? null,
    source_overlay_ruleset_id: row.source_overlay_ruleset_id ?? null,
    source_overlay_version: row.source_overlay_version ?? null,
    linked_experiment_id: row.linked_experiment_id ?? null,
    action_type: row.action_type as MergeBatchActionType,
    diff_summary: safeJson<MergeDiffSummary>(row.diff_summary_json, {
      added: [],
      overridden: [],
      disabled: [],
    }),
    merged_by: row.merged_by,
    approved_by: row.approved_by ?? null,
    created_at: row.created_at,
  };
}

/**
 * Pure deterministic patch engine: applies an overlay's `add`/`override`/`disable`
 * rows on top of Main item snapshots. Shared by absorb preview, conflict diagnostics,
 * sandbox composition, and workbench comparison.
 */
export function applyOverlayPatchToMainItems(
  mainRows: readonly RuleItemRow[],
  overlayRows: readonly RuleItemRow[],
  overlayMeta: { ruleset_id: string },
): {
  nextItems: MergeRuleSnapshot[];
  diffSummary: MergeDiffSummary;
  driftWarnings: string[];
} {
  const byId = new Map<string, MergeRuleSnapshot>();
  for (const row of mainRows) {
    byId.set(row.id, itemRowToSnapshot(row));
  }

  const added: MergeDiffEntry[] = [];
  const overridden: MergeDiffEntry[] = [];
  const disabled: MergeDiffEntry[] = [];
  const driftWarnings: string[] = [];

  for (const ovRow of overlayRows) {
    if (!Boolean(ovRow.enabled)) continue;
    const op = (ovRow.op ?? "add") as RulePatchOp;
    const targetId =
      typeof ovRow.target_main_rule_id === "string" && ovRow.target_main_rule_id.trim() !== ""
        ? ovRow.target_main_rule_id.trim()
        : null;

    if (op === "disable") {
      if (!targetId) continue;
      const before = byId.get(targetId) ?? null;
      if (!before) {
        driftWarnings.push(`Target main rule ${targetId} no longer exists for disable`);
        continue;
      }
      byId.delete(targetId);
      disabled.push({
        rule_id: targetId,
        op: "disable",
        before,
        after: null,
      });
      continue;
    }

    if (op === "override") {
      if (!targetId) continue;
      const before = byId.get(targetId) ?? null;
      if (!before) {
        driftWarnings.push(`Target main rule ${targetId} no longer exists for override`);
      }
      const after: MergeRuleSnapshot = {
        ...itemRowToSnapshot(ovRow),
        rule_id: targetId,
        source_overlay_ruleset_id: overlayMeta.ruleset_id,
      };
      byId.set(targetId, after);
      overridden.push({
        rule_id: targetId,
        op: "override",
        before,
        after,
      });
      continue;
    }

    // op === "add"
    // Always mint a fresh rule_id for absorbed overlay additions because
    // `rule_items.id` is a global primary key shared with the source overlay row.
    const ruleId = randomId("rul");
    const after: MergeRuleSnapshot = {
      ...itemRowToSnapshot(ovRow),
      rule_id: ruleId,
      source_overlay_ruleset_id: overlayMeta.ruleset_id,
    };
    byId.set(ruleId, after);
    added.push({
      rule_id: ruleId,
      op: "add",
      before: null,
      after,
    });
  }

  const nextItems = [...byId.values()].sort(
    (left, right) => right.priority - left.priority || left.rule_id.localeCompare(right.rule_id),
  );
  return {
    nextItems,
    diffSummary: { added, overridden, disabled },
    driftWarnings,
  };
}

/**
 * Pure helper to compose Main + Overlay RuleSources with per-rule provenance
 * for runtime-equivalent Sandbox / Workbench / Eval previews.
 */
export function composeRuleSourcesWithOverlay(
  mainRules: readonly (RuleSource & { ruleset_id?: string; ruleset_slug?: string; ruleset_version?: string; group_name?: string | null })[],
  overlayRules: readonly (RuleSource & { ruleset_id?: string; ruleset_slug?: string; ruleset_version?: string; group_name?: string | null })[],
): Array<RuleSource & { ruleset_id?: string; ruleset_slug?: string; ruleset_version?: string; group_name?: string | null }> {
  const active = new Map<
    string,
    {
      rule: RuleSource & { ruleset_id?: string; ruleset_slug?: string; ruleset_version?: string; group_name?: string | null };
      order: number;
    }
  >();
  for (const rule of mainRules) {
    if (!rule.enabled) continue;
    active.set(rule.id, { rule, order: 0 });
  }
  for (const rule of overlayRules) {
    if (!rule.enabled) continue;
    const op = rule.op ?? "add";
    const targetId =
      typeof rule.target_main_rule_id === "string" && rule.target_main_rule_id.trim() !== ""
        ? rule.target_main_rule_id.trim()
        : null;
    if (op === "disable") {
      if (targetId) active.delete(targetId);
      continue;
    }
    if (op === "override" && targetId) {
      active.set(targetId, {
        rule: { ...rule, id: targetId },
        order: 1,
      });
      continue;
    }
    const key = `${rule.ruleset_version ?? "overlay"}\u0000${rule.id}`;
    active.set(key, { rule, order: 1 });
  }
  return [...active.values()]
    .sort(
      (left, right) =>
        right.rule.priority - left.rule.priority ||
        left.order - right.order ||
        left.rule.id.localeCompare(right.rule.id),
    )
    .map((entry) => entry.rule);
}

async function resolveLatestOverlayVersion(
  runtime: RulesRuntime,
  tenantId: string,
  overlay: RuleSetRow,
): Promise<string | null> {
  if (overlay.active_ruleset_version) return overlay.active_ruleset_version;
  const rel = await runtime.db.get<{ ruleset_version: string }>(
    `SELECT ruleset_version FROM rule_releases
     WHERE tenant_id = ? AND ruleset_id = ? AND status IN ('published_experiment', 'active')
     ORDER BY seq DESC LIMIT 1`,
    [tenantId, overlay.id],
  );
  return rel?.ruleset_version ?? null;
}

async function ensureProjectMainRuleset(
  runtime: RulesRuntime,
  tenantId: string,
  projectId: string,
): Promise<RuleSetRow> {
  const main = await getMainRulesetRow(runtime, tenantId, projectId);
  if (!main) {
    throw new RulesError(404, "main_ruleset_not_found", "Project has no main ruleset");
  }
  return main;
}

async function createMergeCandidateRelease(
  runtime: RulesRuntime,
  tenantId: string,
  main: RuleSetRow,
  plan: MergePlan,
  conflicts: ConflictSummary,
  options: { target?: string; submit_approval?: boolean; actorId: string },
) {
  const project = await runtime.db.get<{ slug: string }>(
    "SELECT slug FROM projects WHERE id = ? AND tenant_id = ?",
    [main.project_id, tenantId],
  );
  const projectSlug = project?.slug ?? "default";
  const seq = Number(main.next_seq ?? 1);
  const version = `rp-${projectSlug}-${main.slug}-v${seq}`;
  const target = options.target === "production" ? "production" : "trafficlab";
  const status = options.submit_approval ? "pending_approval" : "draft";
  const nowIso = rulesNowIso(runtime);
  const compiled: CompiledRulesetEnvelope = compileRuleset({
    ruleset_id: main.id,
    ruleset_slug: main.slug,
    ruleset_version: version,
    status,
    compiled_at: nowIso,
    rules: plan.next_main_items.map(snapshotToRuleSource),
    ruleset_kind: "main",
  });

  await runtime.db.transaction(async (tx) => {
    await tx.run(
      "UPDATE rule_sets SET next_seq = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [seq + 1, nowIso, main.id, tenantId],
    );
    await tx.run(
      `INSERT INTO rule_releases (
         id, tenant_id, project_id, ruleset_id, ruleset_slug, ruleset_version, seq, target, status,
         compiled_payload_json, conflict_summary_json, preview_snapshot_json,
         gate_run_id, gate_mode, gate_verdict, gate_result_json, linked_experiment_id,
         merge_plan_json, merge_batch_id,
         approval_requested_by, approved_by, published_by, created_at, published_at, rolled_back_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, NULL, ?, NULL, NULL, ?, NULL, NULL)`,
      [
        randomId("rel"),
        tenantId,
        main.project_id,
        main.id,
        main.slug,
        version,
        seq,
        target,
        status,
        JSON.stringify(compiled),
        JSON.stringify(conflicts),
        plan.linked_experiment_id,
        JSON.stringify(plan),
        options.submit_approval ? options.actorId : null,
        nowIso,
      ],
    );
    if (options.submit_approval) {
      await tx.run(
        `INSERT INTO rule_approvals (
           id, tenant_id, project_id, ruleset_id, ruleset_version, status, requested_by, requested_at,
           approver_id, decided_at, comment
         ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL, NULL)`,
        [randomId("apr"), tenantId, main.project_id, main.id, version, options.actorId, nowIso],
      );
    }
  });

  const releaseRow = await runtime.db.get<RuleReleaseRow>(
    "SELECT * FROM rule_releases WHERE tenant_id = ? AND ruleset_version = ?",
    [tenantId, version],
  );
  const approval = await runtime.db.get<RuleApprovalRow>(
    "SELECT * FROM rule_approvals WHERE tenant_id = ? AND ruleset_version = ?",
    [tenantId, version],
  );
  return serializeRelease(releaseRow!, { approval: approval ?? null });
}

export async function previewAbsorbOverlay(
  runtime: RulesRuntime,
  tenantId: string,
  overlayRulesetId: string,
): Promise<AbsorbPreviewResult> {
  const overlay = await getRulesetRow(runtime, tenantId, overlayRulesetId);
  if ((overlay.kind ?? "overlay") !== "overlay") {
    throw new RulesError(422, "not_an_overlay", "Only overlay rulesets can be absorbed into main");
  }
  if ((overlay.lifecycle_status ?? "active") !== "active") {
    throw new RulesError(
      409,
      "ruleset_readonly",
      `Overlay is ${overlay.lifecycle_status} and cannot be absorbed`,
    );
  }
  const main = await ensureProjectMainRuleset(runtime, tenantId, overlay.project_id);
  const mainItems = await loadRulesetItemRows(runtime, tenantId, main.id);
  const overlayItems = await loadRulesetItemRows(runtime, tenantId, overlay.id);
  const overlayVersion = await resolveLatestOverlayVersion(runtime, tenantId, overlay);
  const { nextItems, diffSummary, driftWarnings } = applyOverlayPatchToMainItems(
    mainItems,
    overlayItems,
    { ruleset_id: overlay.id },
  );
  const blocklist = await getActiveBlocklistEnvelope(runtime, tenantId, overlay.project_id);
  const conflicts = detectConflicts(nextItems.map(snapshotToConflictRule), {
    now: rulesNow(runtime),
    blocklist,
  });
  const drifted = Boolean(
    overlay.base_main_version &&
      main.active_ruleset_version &&
      overlay.base_main_version !== main.active_ruleset_version,
  );
  return {
    overlay_ruleset_id: overlay.id,
    overlay_slug: overlay.slug,
    overlay_name: overlay.name,
    overlay_version: overlayVersion,
    main_ruleset_id: main.id,
    main_slug: main.slug,
    current_main_version: main.active_ruleset_version,
    base_main_version: overlay.base_main_version ?? null,
    drifted,
    drift_warnings: driftWarnings,
    diff_summary: diffSummary,
    conflicts,
    next_main_count: nextItems.length,
  };
}

export async function createAbsorbRelease(
  runtime: RulesRuntime,
  tenantId: string,
  overlayRulesetId: string,
  actorId: string,
  options: { linked_experiment_id?: string | null; submit_approval?: boolean; target?: string } = {},
) {
  const preview = await previewAbsorbOverlay(runtime, tenantId, overlayRulesetId);
  if (preview.conflicts.blocking.length > 0) {
    throw new RulesError(
      409,
      "blocking_conflicts",
      "Absorb candidate has blocking conflicts with Main",
      preview.conflicts,
    );
  }
  const main = await getRulesetRow(runtime, tenantId, preview.main_ruleset_id);
  const overlay = await getRulesetRow(runtime, tenantId, overlayRulesetId);
  const mainItems = await loadRulesetItemRows(runtime, tenantId, main.id);
  const overlayItems = await loadRulesetItemRows(runtime, tenantId, overlay.id);
  const { nextItems, diffSummary } = applyOverlayPatchToMainItems(mainItems, overlayItems, {
    ruleset_id: overlay.id,
  });

  const plan: MergePlan = {
    action_type: "absorb",
    main_ruleset_id: main.id,
    base_main_version: main.active_ruleset_version,
    source_overlay_ruleset_id: overlay.id,
    source_overlay_version: preview.overlay_version,
    linked_experiment_id: options.linked_experiment_id ?? null,
    diff_summary: diffSummary,
    next_main_items: nextItems,
    merged_by: actorId,
  };
  const release = await createMergeCandidateRelease(
    runtime,
    tenantId,
    main,
    plan,
    preview.conflicts,
    {
      ...(options.target ? { target: options.target } : {}),
      ...(options.submit_approval !== undefined ? { submit_approval: options.submit_approval } : {}),
      actorId,
    },
  );
  return { release, preview };
}

export async function listMergeBatches(
  runtime: RulesRuntime,
  tenantId: string,
  mainRulesetId: string,
): Promise<MergeBatchView[]> {
  await getRulesetRow(runtime, tenantId, mainRulesetId);
  const rows = await runtime.db.all<RuleMergeBatchRow>(
    `SELECT * FROM rule_merge_batches
     WHERE tenant_id = ? AND main_ruleset_id = ?
     ORDER BY created_at DESC, id DESC`,
    [tenantId, mainRulesetId],
  );
  return rows.map(serializeMergeBatch);
}

export async function getMergeBatchRow(
  runtime: RulesRuntime,
  tenantId: string,
  mainRulesetId: string,
  batchId: string,
): Promise<RuleMergeBatchRow> {
  const row = await runtime.db.get<RuleMergeBatchRow>(
    "SELECT * FROM rule_merge_batches WHERE tenant_id = ? AND main_ruleset_id = ? AND id = ?",
    [tenantId, mainRulesetId, batchId],
  );
  if (!row) {
    throw new RulesError(404, "merge_batch_not_found", "Merge batch not found");
  }
  return row;
}

function detectSubsequentConflicts(
  batch: MergeBatchView,
  currentById: Map<string, MergeRuleSnapshot>,
): SubsequentBatchConflict[] {
  const conflicts: SubsequentBatchConflict[] = [];
  for (const entry of batch.diff_summary.added) {
    const current = currentById.get(entry.rule_id) ?? null;
    if (!current) {
      conflicts.push({
        rule_id: entry.rule_id,
        op: "add",
        reason: "deleted_by_later_batch",
        batch_after: entry.after,
        current: null,
        restore_before: null,
      });
    } else if (
      (current.source_batch_id && current.source_batch_id !== batch.id) ||
      stableRuleSignature(current) !== stableRuleSignature(entry.after)
    ) {
      conflicts.push({
        rule_id: entry.rule_id,
        op: "add",
        reason:
          current.source_batch_id && current.source_batch_id !== batch.id
            ? "modified_by_later_batch"
            : "diverged_from_batch",
        batch_after: entry.after,
        current,
        restore_before: null,
      });
    }
  }
  for (const entry of batch.diff_summary.overridden) {
    const current = currentById.get(entry.rule_id) ?? null;
    if (!current) {
      conflicts.push({
        rule_id: entry.rule_id,
        op: "override",
        reason: "deleted_by_later_batch",
        batch_after: entry.after,
        current: null,
        restore_before: entry.before,
      });
    } else if (
      (current.source_batch_id && current.source_batch_id !== batch.id) ||
      stableRuleSignature(current) !== stableRuleSignature(entry.after)
    ) {
      conflicts.push({
        rule_id: entry.rule_id,
        op: "override",
        reason:
          current.source_batch_id && current.source_batch_id !== batch.id
            ? "modified_by_later_batch"
            : "diverged_from_batch",
        batch_after: entry.after,
        current,
        restore_before: entry.before,
      });
    }
  }
  for (const entry of batch.diff_summary.disabled) {
    const current = currentById.get(entry.rule_id) ?? null;
    if (current) {
      conflicts.push({
        rule_id: entry.rule_id,
        op: "disable",
        reason: "modified_by_later_batch",
        batch_after: null,
        current,
        restore_before: entry.before,
      });
    }
  }
  return conflicts;
}

function buildRevertedMainItems(
  batch: MergeBatchView,
  currentItems: readonly RuleItemRow[],
  resolutions: Record<string, "keep_current" | "restore_before"> = {},
  onlyRuleIds?: Set<string>,
): { nextItems: MergeRuleSnapshot[]; diffSummary: MergeDiffSummary } {
  const byId = new Map<string, MergeRuleSnapshot>();
  for (const row of currentItems) {
    byId.set(row.id, itemRowToSnapshot(row));
  }
  const shouldProcess = (ruleId: string) => !onlyRuleIds || onlyRuleIds.has(ruleId);
  const diffSummary: MergeDiffSummary = { added: [], overridden: [], disabled: [] };

  for (const entry of batch.diff_summary.added) {
    if (!shouldProcess(entry.rule_id)) continue;
    if (resolutions[entry.rule_id] === "keep_current") continue;
    const before = byId.get(entry.rule_id) ?? null;
    if (before) {
      byId.delete(entry.rule_id);
      diffSummary.disabled.push({
        rule_id: entry.rule_id,
        op: "disable",
        before,
        after: null,
      });
    }
  }
  for (const entry of batch.diff_summary.overridden) {
    if (!shouldProcess(entry.rule_id)) continue;
    if (resolutions[entry.rule_id] === "keep_current") continue;
    const current = byId.get(entry.rule_id) ?? null;
    if (entry.before) {
      const restored: MergeRuleSnapshot = { ...entry.before };
      byId.set(entry.rule_id, restored);
      diffSummary.overridden.push({
        rule_id: entry.rule_id,
        op: "override",
        before: current,
        after: restored,
      });
    }
  }
  for (const entry of batch.diff_summary.disabled) {
    if (!shouldProcess(entry.rule_id)) continue;
    if (resolutions[entry.rule_id] === "keep_current") continue;
    if (entry.before) {
      const restored: MergeRuleSnapshot = { ...entry.before };
      byId.set(entry.rule_id, restored);
      diffSummary.added.push({
        rule_id: entry.rule_id,
        op: "add",
        before: null,
        after: restored,
      });
    }
  }

  const nextItems = [...byId.values()].sort(
    (left, right) => right.priority - left.priority || left.rule_id.localeCompare(right.rule_id),
  );
  return { nextItems, diffSummary };
}

export async function previewRevertMergeBatch(
  runtime: RulesRuntime,
  tenantId: string,
  mainRulesetId: string,
  batchId: string,
): Promise<RevertPreviewResult> {
  const main = await getRulesetRow(runtime, tenantId, mainRulesetId);
  const batchRow = await getMergeBatchRow(runtime, tenantId, mainRulesetId, batchId);
  const batch = serializeMergeBatch(batchRow);
  const currentItems = await loadRulesetItemRows(runtime, tenantId, main.id);
  const currentById = new Map(currentItems.map((row) => [row.id, itemRowToSnapshot(row)]));
  const subsequentConflicts = detectSubsequentConflicts(batch, currentById);
  const { nextItems, diffSummary } = buildRevertedMainItems(batch, currentItems);
  const blocklist = await getActiveBlocklistEnvelope(runtime, tenantId, main.project_id);
  const conflicts = detectConflicts(nextItems.map(snapshotToConflictRule), {
    now: rulesNow(runtime),
    blocklist,
  });
  return {
    batch,
    subsequent_conflicts: subsequentConflicts,
    diff_summary: diffSummary,
    conflicts,
  };
}

export async function createRevertBatchRelease(
  runtime: RulesRuntime,
  tenantId: string,
  mainRulesetId: string,
  batchId: string,
  actorId: string,
  options: {
    conflict_resolutions?: Record<string, "keep_current" | "restore_before">;
    submit_approval?: boolean;
    target?: string;
  } = {},
) {
  const main = await getRulesetRow(runtime, tenantId, mainRulesetId);
  const batchRow = await getMergeBatchRow(runtime, tenantId, mainRulesetId, batchId);
  const batch = serializeMergeBatch(batchRow);
  const currentItems = await loadRulesetItemRows(runtime, tenantId, main.id);
  const currentById = new Map(currentItems.map((row) => [row.id, itemRowToSnapshot(row)]));
  const subsequentConflicts = detectSubsequentConflicts(batch, currentById);
  const resolutions = options.conflict_resolutions ?? {};
  const unresolved = subsequentConflicts.filter(
    (conflict) =>
      resolutions[conflict.rule_id] !== "keep_current" &&
      resolutions[conflict.rule_id] !== "restore_before",
  );
  if (unresolved.length > 0) {
    throw new RulesError(
      409,
      "merge_conflict",
      "Subsequent batches modified rules in this batch; explicit conflict_resolutions are required",
      { conflicts: unresolved },
    );
  }
  const { nextItems, diffSummary } = buildRevertedMainItems(batch, currentItems, resolutions);
  const blocklist = await getActiveBlocklistEnvelope(runtime, tenantId, main.project_id);
  const conflicts = detectConflicts(nextItems.map(snapshotToConflictRule), {
    now: rulesNow(runtime),
    blocklist,
  });
  if (conflicts.blocking.length > 0) {
    throw new RulesError(
      409,
      "blocking_conflicts",
      "Revert candidate has blocking conflicts",
      conflicts,
    );
  }
  const plan: MergePlan = {
    action_type: "revert_batch",
    main_ruleset_id: main.id,
    base_main_version: main.active_ruleset_version,
    source_overlay_ruleset_id: batch.source_overlay_ruleset_id,
    source_overlay_version: batch.source_overlay_version,
    source_batch_id: batch.id,
    linked_experiment_id: batch.linked_experiment_id,
    diff_summary: diffSummary,
    next_main_items: nextItems,
    merged_by: actorId,
  };
  const release = await createMergeCandidateRelease(runtime, tenantId, main, plan, conflicts, {
    ...(options.target ? { target: options.target } : {}),
    ...(options.submit_approval !== undefined ? { submit_approval: options.submit_approval } : {}),
    actorId,
  });
  return { release, diff_summary: diffSummary, conflicts };
}

export async function createSplitBatchRelease(
  runtime: RulesRuntime,
  tenantId: string,
  mainRulesetId: string,
  batchId: string,
  actorId: string,
  options: {
    drop_rule_ids?: string[];
    edit_rules?: Array<{ rule_id: string; patch: Record<string, unknown> }>;
    submit_approval?: boolean;
    target?: string;
  } = {},
) {
  const main = await getRulesetRow(runtime, tenantId, mainRulesetId);
  const batchRow = await getMergeBatchRow(runtime, tenantId, mainRulesetId, batchId);
  const batch = serializeMergeBatch(batchRow);
  const currentItems = await loadRulesetItemRows(runtime, tenantId, main.id);
  const dropSet = new Set(
    (options.drop_rule_ids ?? []).filter((id) => typeof id === "string" && id.trim() !== ""),
  );
  const editRules = options.edit_rules ?? [];
  if (dropSet.size === 0 && editRules.length === 0) {
    throw new RulesError(
      422,
      "invalid_params",
      "Provide drop_rule_ids or edit_rules for split edit",
    );
  }
  const { nextItems, diffSummary } = buildRevertedMainItems(
    batch,
    currentItems,
    {},
    dropSet,
  );
  const nextById = new Map(nextItems.map((item) => [item.rule_id, item]));
  for (const edit of editRules) {
    const existing = nextById.get(edit.rule_id);
    if (!existing) {
      throw new RulesError(404, "rule_not_found", `Rule ${edit.rule_id} not found in Main`);
    }
    const patch = isRecord(edit.patch) ? edit.patch : {};
    const updated: MergeRuleSnapshot = {
      ...existing,
      ...(typeof patch.priority === "number" ? { priority: patch.priority } : {}),
      ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
      ...(isRecord(patch.payload) ? { payload: patch.payload as unknown as AuthoringPayload } : {}),
      ...(typeof patch.group_name === "string" || patch.group_name === null
        ? { group_name: patch.group_name }
        : {}),
      ...(isRecord(patch.conditions)
        ? { conditions: patch.conditions as Record<string, string[]> }
        : {}),
      ...(typeof patch.starts_at === "string" || patch.starts_at === null
        ? { starts_at: patch.starts_at }
        : {}),
      ...(typeof patch.expires_at === "string" || patch.expires_at === null
        ? { expires_at: patch.expires_at }
        : {}),
    };
    nextById.set(edit.rule_id, updated);
    diffSummary.overridden.push({
      rule_id: edit.rule_id,
      op: "override",
      before: existing,
      after: updated,
    });
  }
  const finalItems = [...nextById.values()].sort(
    (left, right) => right.priority - left.priority || left.rule_id.localeCompare(right.rule_id),
  );
  const blocklist = await getActiveBlocklistEnvelope(runtime, tenantId, main.project_id);
  const conflicts = detectConflicts(finalItems.map(snapshotToConflictRule), {
    now: rulesNow(runtime),
    blocklist,
  });
  if (conflicts.blocking.length > 0) {
    throw new RulesError(
      409,
      "blocking_conflicts",
      "Split candidate has blocking conflicts",
      conflicts,
    );
  }
  const plan: MergePlan = {
    action_type: "split_edit",
    main_ruleset_id: main.id,
    base_main_version: main.active_ruleset_version,
    source_overlay_ruleset_id: batch.source_overlay_ruleset_id,
    source_overlay_version: batch.source_overlay_version,
    source_batch_id: batch.id,
    linked_experiment_id: batch.linked_experiment_id,
    diff_summary: diffSummary,
    next_main_items: finalItems,
    merged_by: actorId,
  };
  const release = await createMergeCandidateRelease(runtime, tenantId, main, plan, conflicts, {
    ...(options.target ? { target: options.target } : {}),
    ...(options.submit_approval !== undefined ? { submit_approval: options.submit_approval } : {}),
    actorId,
  });
  return { release, diff_summary: diffSummary, conflicts };
}

/**
 * Executes a release's `merge_plan_json` atomically inside an existing DB transaction:
 * updates Main `rule_items`, activates the new Main release, inserts `rule_merge_batches`,
 * and marks source Overlay `absorbed` for `absorb` plans.
 */
export async function executeMergePlanInTx(
  tx: RulesRuntime["db"],
  input: {
    tenantId: string;
    releaseRow: RuleReleaseRow;
    plan: MergePlan;
    approvedBy: string | null;
    nowIso: string;
  },
): Promise<string> {
  const { tenantId, releaseRow, plan, approvedBy, nowIso } = input;
  const batchId = randomId("mb");
  const touchedIds = new Set<string>([
    ...plan.diff_summary.added.map((e) => e.rule_id),
    ...plan.diff_summary.overridden.map((e) => e.rule_id),
  ]);

  await tx.run(
    "DELETE FROM rule_items WHERE tenant_id = ? AND ruleset_id = ?",
    [tenantId, plan.main_ruleset_id],
  );
  for (const item of plan.next_main_items) {
    const isTouched = touchedIds.has(item.rule_id);
    const sourceBatchId = isTouched ? batchId : item.source_batch_id;
    const sourceOverlayId = isTouched
      ? plan.source_overlay_ruleset_id ?? item.source_overlay_ruleset_id
      : item.source_overlay_ruleset_id;
    await tx.run(
      `INSERT INTO rule_items (
         id, tenant_id, ruleset_id, type, match_mode, match_pattern, priority,
         payload_json, group_name, conditions_json, starts_at, expires_at, enabled,
         op, target_main_rule_id, source_batch_id, source_overlay_ruleset_id,
         source_cluster_id, source_case_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'add', NULL, ?, ?, ?, ?, ?, ?)`,
      [
        item.rule_id,
        tenantId,
        plan.main_ruleset_id,
        item.type,
        item.match_mode,
        item.match_pattern,
        item.priority,
        JSON.stringify(item.payload),
        item.group_name,
        JSON.stringify(item.conditions ?? {}),
        item.starts_at,
        item.expires_at,
        item.enabled,
        sourceBatchId,
        sourceOverlayId,
        item.source_cluster_id,
        item.source_case_id,
        nowIso,
        nowIso,
      ],
    );
  }

  await tx.run(
    `UPDATE rule_releases SET status = 'superseded'
     WHERE tenant_id = ? AND ruleset_id = ? AND status = 'active' AND ruleset_version <> ?`,
    [tenantId, plan.main_ruleset_id, releaseRow.ruleset_version],
  );
  await tx.run(
    `UPDATE rule_releases
     SET status = 'active', merge_batch_id = ?, published_at = COALESCE(published_at, ?)
     WHERE tenant_id = ? AND ruleset_version = ?`,
    [batchId, nowIso, tenantId, releaseRow.ruleset_version],
  );
  await tx.run(
    "UPDATE rule_sets SET active_ruleset_version = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
    [releaseRow.ruleset_version, nowIso, plan.main_ruleset_id, tenantId],
  );
  await tx.run(
    `INSERT INTO rule_merge_batches (
       id, tenant_id, project_id, main_ruleset_id, target_main_version, base_main_version,
       source_overlay_ruleset_id, source_overlay_version, linked_experiment_id,
       action_type, diff_summary_json, merged_by, approved_by, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      batchId,
      tenantId,
      releaseRow.project_id,
      plan.main_ruleset_id,
      releaseRow.ruleset_version,
      plan.base_main_version,
      plan.source_overlay_ruleset_id,
      plan.source_overlay_version,
      plan.linked_experiment_id,
      plan.action_type,
      JSON.stringify(plan.diff_summary),
      plan.merged_by,
      approvedBy,
      nowIso,
    ],
  );

  if (plan.action_type === "absorb" && plan.source_overlay_ruleset_id) {
    await tx.run(
      `UPDATE rule_sets
       SET lifecycle_status = 'absorbed', absorbed_into_version = ?, absorbed_batch_id = ?,
           absorbed_at = ?, updated_at = ?
       WHERE tenant_id = ? AND id = ?`,
      [releaseRow.ruleset_version, batchId, nowIso, nowIso, tenantId, plan.source_overlay_ruleset_id],
    );
  }
  return batchId;
}
