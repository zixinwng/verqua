import {
  appendAudit,
  getProjectApprovalPolicy,
  randomId,
  type VerquaEventEnvelope,
} from "@verqua/platform";
import type {
  CompiledRulesetEnvelope,
  RuleType,
} from "@verqua/shared";
import { assertHumanApprovalActor, type ApprovalActorOptions } from "./approval.js";
import { RulesError } from "./errors.js";
import {
  isRecord,
  resolveRulesProject,
  rowToConflictRule,
  rowToRuleSource,
  rulesNow,
  rulesNowIso,
  safeJson,
  serializeRelease,
  type RuleApprovalRow,
  type RuleItemRow,
  type RuleReleaseRow,
  type RuleSetRow,
  type RulesRuntime,
} from "./model.js";
import {
  ALLOWED_RELEASE_TRANSITIONS,
  type ReleaseStatus,
} from "./db/schema.shared.js";
import { compileRuleset, type RuleSource } from "./rules/compiler.js";
import { detectConflicts, type ConflictSummary } from "./rules/conflicts.js";
import {
  assertRulesetWritable,
  getActiveBlocklistEnvelope,
  getRulesetRow,
  loadRulesetItemRows,
} from "./rulesets.js";
import {
  createAbsorbRelease,
  executeMergePlanInTx,
  type MergePlan,
} from "./merge.js";

export async function getReleaseRow(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
): Promise<RuleReleaseRow> {
  const row = await runtime.db.get<RuleReleaseRow>(
    "SELECT * FROM rule_releases WHERE tenant_id = ? AND ruleset_version = ?",
    [tenantId, version],
  );
  if (!row) throw new RulesError(404, "release_not_found", "Ruleset release not found");
  return row;
}

export async function listReleaseRows(
  runtime: RulesRuntime,
  tenantId: string,
  filters: { project_id?: string; ruleset_id?: string; statuses?: string[] } = {},
): Promise<RuleReleaseRow[]> {
  const clauses = ["tenant_id = ?"];
  const params: unknown[] = [tenantId];
  if (filters.project_id) {
    clauses.push("project_id = ?");
    params.push(filters.project_id);
  }
  if (filters.ruleset_id) {
    clauses.push("ruleset_id = ?");
    params.push(filters.ruleset_id);
  }
  if (filters.statuses && filters.statuses.length > 0) {
    clauses.push(`status IN (${filters.statuses.map(() => "?").join(", ")})`);
    params.push(...filters.statuses);
  }
  return runtime.db.all<RuleReleaseRow>(
    `SELECT * FROM rule_releases
     WHERE ${clauses.join(" AND ")}
     ORDER BY created_at DESC, seq DESC, id DESC`,
    params,
  );
}

export async function listReleases(
  runtime: RulesRuntime,
  tenantId: string,
  filters: { project_id?: string; ruleset_id?: string; statuses?: string[] } = {},
) {
  const rows = await listReleaseRows(runtime, tenantId, filters);
  const out = [];
  for (const row of rows) {
    const approval = await runtime.db.get<RuleApprovalRow>(
      "SELECT * FROM rule_approvals WHERE tenant_id = ? AND ruleset_version = ?",
      [tenantId, row.ruleset_version],
    );
    out.push(serializeRelease(row, { approval: approval ?? null }));
  }
  return out;
}

export async function getRelease(runtime: RulesRuntime, tenantId: string, version: string) {
  const row = await getReleaseRow(runtime, tenantId, version);
  const approval = await runtime.db.get<RuleApprovalRow>(
    "SELECT * FROM rule_approvals WHERE tenant_id = ? AND ruleset_version = ?",
    [tenantId, version],
  );
  return serializeRelease(row, { approval: approval ?? null });
}

export function assertReleaseTransition(from: string, to: ReleaseStatus): void {
  const allowed = ALLOWED_RELEASE_TRANSITIONS[from as ReleaseStatus] ?? [];
  if (!allowed.includes(to)) {
    throw new RulesError(
      409,
      "invalid_transition",
      `Release cannot transition from ${from} to ${to}`,
      { from, to },
    );
  }
}

async function updateReleaseFields(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  fields: Record<string, unknown>,
): Promise<RuleReleaseRow> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return getReleaseRow(runtime, tenantId, version);
  const assignments = keys.map((key) => `${key} = ?`).join(", ");
  const params = keys.map((key) => fields[key]);
  await runtime.db.run(
    `UPDATE rule_releases SET ${assignments} WHERE tenant_id = ? AND ruleset_version = ?`,
    [...params, tenantId, version],
  );
  return getReleaseRow(runtime, tenantId, version);
}

async function collectSourceRefs(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
): Promise<{ cluster_ids: string[]; case_ids: string[] }> {
  const rows = await runtime.db.all<{ source_cluster_id: string | null; source_case_id: string | null }>(
    "SELECT source_cluster_id, source_case_id FROM rule_items WHERE tenant_id = ? AND ruleset_id = ?",
    [tenantId, rulesetId],
  );
  return {
    cluster_ids: [
      ...new Set(rows.map((row) => row.source_cluster_id).filter((value): value is string => Boolean(value))),
    ],
    case_ids: [
      ...new Set(rows.map((row) => row.source_case_id).filter((value): value is string => Boolean(value))),
    ],
  };
}

export async function createReleaseDraft(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
  options: {
    target?: string;
    status?: ReleaseStatus;
    previewSnapshot?: unknown;
  } = {},
) {
  const ruleset = await getRulesetRow(runtime, tenantId, rulesetId);
  assertRulesetWritable(ruleset);
  const project = await resolveRulesProject(runtime.db, tenantId, ruleset.project_id);
  const itemRows = await loadRulesetItemRows(runtime, tenantId, rulesetId);
  const sources: RuleSource[] = itemRows.map(rowToRuleSource);
  const seq = Number(ruleset.next_seq ?? 1);
  const version = `rp-${project.slug}-${ruleset.slug}-v${seq}`;
  const target = options.target === "production" ? "production" : "trafficlab";
  const status = options.status ?? "draft";
  const now = rulesNow(runtime);
  const nowIso = now.toISOString();
  const compiled: CompiledRulesetEnvelope = compileRuleset({
    ruleset_id: ruleset.id,
    ruleset_slug: ruleset.slug,
    ruleset_version: version,
    status,
    compiled_at: nowIso,
    rules: sources,
    ruleset_kind: ruleset.kind ?? "overlay",
    base_main_version: ruleset.base_main_version ?? null,
  });
  const blocklist = await getActiveBlocklistEnvelope(runtime, tenantId, ruleset.project_id);
  const conflicts = detectConflicts(
    itemRows.map(rowToConflictRule),
    { now, blocklist },
  );

  await runtime.db.transaction(async (tx) => {
    await tx.run(
      "UPDATE rule_sets SET next_seq = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [seq + 1, nowIso, ruleset.id, tenantId],
    );
    await tx.run(
      `INSERT INTO rule_releases (
         id, tenant_id, project_id, ruleset_id, ruleset_slug, ruleset_version, seq, target, status,
         compiled_payload_json, conflict_summary_json, preview_snapshot_json,
         gate_run_id, gate_mode, gate_verdict, gate_result_json, linked_experiment_id,
         approval_requested_by, approved_by, published_by, created_at, published_at, rolled_back_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, NULL, NULL)`,
      [
        randomId("rel"),
        tenantId,
        ruleset.project_id,
        ruleset.id,
        ruleset.slug,
        version,
        seq,
        target,
        status,
        JSON.stringify(compiled),
        JSON.stringify(conflicts),
        options.previewSnapshot === undefined ? null : JSON.stringify(options.previewSnapshot),
        nowIso,
      ],
    );
  });
  return getRelease(runtime, tenantId, version);
}

export interface RequestGateOptions {
  /** Optional eval project context forwarded to the `rules.gate.requested` consumer. */
  projectId?: string;
  /** Optional structured gate request consumed by `@verqua/eval`. */
  gateRequest?: Record<string, unknown>;
}

export async function requestGate(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  actorId: string,
  options: RequestGateOptions = {},
): Promise<{
  release: ReturnType<typeof serializeRelease>;
  event_id?: string;
}> {
  let row = await getReleaseRow(runtime, tenantId, version);
  if (row.status === "draft") {
    assertReleaseTransition(row.status, "pending_gate");
    const conflicts = safeJson<ConflictSummary>(row.conflict_summary_json, {
      blocking: [],
      warnings: [],
      conflicts: [],
    });
    if (conflicts.blocking.length > 0) {
      throw new RulesError(409, "blocking_conflicts", "Release has blocking conflicts", conflicts);
    }
    row = await updateReleaseFields(runtime, tenantId, version, {
      status: "pending_gate",
      approval_requested_by: row.approval_requested_by ?? actorId,
    });
  } else if (row.status !== "pending_gate") {
    throw new RulesError(
      409,
      "invalid_transition",
      `Cannot request gate from status ${row.status}`,
    );
  } else if (!row.approval_requested_by) {
    row = await updateReleaseFields(runtime, tenantId, version, {
      approval_requested_by: actorId,
    });
  }

  if (options.projectId) {
    const resolved = await resolveRulesProject(runtime.db, tenantId, options.projectId);
    if (resolved.id !== row.project_id) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "Gate project must match release project",
      );
    }
  }

  const compiled = safeJson<CompiledRulesetEnvelope | null>(row.compiled_payload_json, null);
  let eventId: string | undefined;
  if (runtime.eventBus) {
    const gateProjectId = row.project_id;
    const defaultQueries = [
      ...new Set(
        (compiled?.rules ?? [])
          .map((rule) => (typeof rule.match?.pattern === "string" ? rule.match.pattern.trim() : ""))
          .filter((pattern) => pattern !== "" && pattern !== "*"),
      ),
    ];
    const fallbackGateRequest: Record<string, unknown> | undefined =
      options.gateRequest ??
      (defaultQueries.length > 0
        ? {
            idempotency_key: `release-gate-${row.ruleset_version}`,
            mode: "fast_llm",
            env: "primary",
            top_k: 10,
            source_ref: {
              system: "rulepilot",
              ruleset_id: row.ruleset_id,
              ruleset_version: row.ruleset_version,
            },
            queries: defaultQueries.map((query) => ({
              query,
              role: "target",
              baseline_items: [],
              candidate_items: [],
            })),
          }
        : undefined);
    const result = await runtime.eventBus.publish({
      type: "rules.gate.requested",
      tenantId,
      projectId: gateProjectId,
      source: "rules",
      payload: {
        ruleset_id: row.ruleset_id,
        ruleset_slug: row.ruleset_slug,
        ruleset_version: row.ruleset_version,
        target: row.target,
        mode: "fast_llm",
        source_ref: {
          system: "rulepilot",
          ruleset_id: row.ruleset_id,
          ruleset_version: row.ruleset_version,
        },
        rules: compiled?.rules?.map((rule) => ({
          query: rule.match.pattern,
          role: "target",
        })) ?? [],
        requested_by: actorId,
        project_id: gateProjectId,
        ...(fallbackGateRequest ? { request: fallbackGateRequest } : {}),
      },
    });
    eventId = result.event.id;
  }
  return {
    release: await getRelease(runtime, tenantId, version),
    ...(eventId ? { event_id: eventId } : {}),
  };
}

async function ensureApprovalRequest(
  runtime: RulesRuntime,
  tenantId: string,
  release: RuleReleaseRow,
  requestedBy: string,
  gateRunId: string,
  gateMode: string,
  gateVerdict: string,
  gateResult: unknown,
) {
  const now = rulesNowIso(runtime);
  const updated = await updateReleaseFields(runtime, tenantId, release.ruleset_version, {
    status: "pending_approval",
    gate_run_id: gateRunId,
    gate_mode: gateMode,
    gate_verdict: gateVerdict,
    gate_result_json: gateResult === undefined ? null : JSON.stringify(gateResult),
    approval_requested_by: release.approval_requested_by ?? requestedBy,
  });
  const existing = await runtime.db.get<RuleApprovalRow>(
    "SELECT * FROM rule_approvals WHERE tenant_id = ? AND ruleset_version = ?",
    [tenantId, release.ruleset_version],
  );
  if (!existing) {
    await runtime.db.run(
      `INSERT INTO rule_approvals (
         id, tenant_id, project_id, ruleset_id, ruleset_version, status, requested_by, requested_at,
         approver_id, decided_at, comment
       ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL, NULL)`,
      [
        randomId("apr"),
        tenantId,
        release.project_id,
        release.ruleset_id,
        release.ruleset_version,
        updated.approval_requested_by ?? requestedBy,
        now,
      ],
    );
  }
  return updated;
}

async function autoAdmitRelease(
  runtime: RulesRuntime,
  tenantId: string,
  row: RuleReleaseRow,
  gateRunId: string,
  gateMode: string,
  gateVerdict: string,
  gateResult: unknown,
  nowIso: string,
): Promise<{ eventId?: string }> {
  const version = row.ruleset_version;
  const effectiveGateRunId = gateRunId || row.gate_run_id || "";
  const requestedBy = row.approval_requested_by ?? "system";
  const mergePlan = row.merge_plan_json ? safeJson<MergePlan | null>(row.merge_plan_json, null) : null;
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      `UPDATE rule_releases SET
         status = 'published_experiment', gate_run_id = ?, gate_mode = ?, gate_verdict = ?,
         gate_result_json = ?, approved_by = NULL, published_by = NULL, published_at = ?,
         approval_requested_by = COALESCE(approval_requested_by, ?)
       WHERE tenant_id = ? AND ruleset_version = ?`,
      [
        gateRunId || row.gate_run_id,
        gateMode,
        gateVerdict,
        JSON.stringify(gateResult),
        nowIso,
        requestedBy,
        tenantId,
        version,
      ],
    );
    if (mergePlan && !row.merge_batch_id) {
      await executeMergePlanInTx(tx, {
        tenantId,
        releaseRow: row,
        plan: mergePlan,
        approvedBy: null,
        nowIso,
      });
    }
    const existing = await tx.get<RuleApprovalRow>(
      "SELECT * FROM rule_approvals WHERE tenant_id = ? AND ruleset_version = ?",
      [tenantId, version],
    );
    if (existing) {
      await tx.run(
        `UPDATE rule_approvals
         SET status = 'auto_admitted', approver_id = NULL, decided_at = ?, comment = 'gate_auto_admit'
         WHERE tenant_id = ? AND ruleset_version = ?`,
        [nowIso, tenantId, version],
      );
    } else {
      await tx.run(
        `INSERT INTO rule_approvals (
           id, tenant_id, project_id, ruleset_id, ruleset_version, status, requested_by, requested_at,
           approver_id, decided_at, comment
         ) VALUES (?, ?, ?, ?, ?, 'auto_admitted', ?, ?, NULL, ?, 'gate_auto_admit')`,
        [
          randomId("apr"),
          tenantId,
          row.project_id,
          row.ruleset_id,
          version,
          requestedBy,
          nowIso,
          nowIso,
        ],
      );
    }
  });
  const refs = await collectSourceRefs(runtime, tenantId, row.ruleset_id);
  let eventId: string | undefined;
  if (runtime.eventBus) {
    const result = await runtime.eventBus.publish({
      type: "rules.ruleset.published",
      tenantId,
      projectId: row.project_id,
      source: "rules",
      payload: {
        event: "ruleset.published",
        project_id: row.project_id,
        ruleset_id: row.ruleset_id,
        ruleset_slug: row.ruleset_slug,
        ruleset_version: version,
        target: row.target,
        cluster_ids: refs.cluster_ids,
        source_cluster_id: refs.cluster_ids[0] ?? null,
        case_ids: refs.case_ids,
        published_at: nowIso,
        auto_admitted: true,
        policy_mode: "gate_auto_admit",
        gate_run_id: effectiveGateRunId,
        gate_mode: gateMode,
        gate_verdict: gateVerdict,
      },
    });
    eventId = result.event.id;
  }
  await appendAudit(runtime.db, {
    tenantId,
    actorId: "system",
    actorType: "system",
    action: "rules.release.auto_admitted",
    resourceType: "rule_release",
    resourceId: version,
    detail: {
      project_id: row.project_id,
      ruleset_id: row.ruleset_id,
      ruleset_version: version,
      policy_mode: "gate_auto_admit",
      gate_run_id: effectiveGateRunId,
      gate_mode: gateMode,
      gate_verdict: gateVerdict,
    },
    now: rulesNow(runtime),
  });
  return { ...(eventId ? { eventId } : {}) };
}

export async function applyGateCompleted(
  runtime: RulesRuntime,
  event: VerquaEventEnvelope<unknown>,
): Promise<{
  release: ReturnType<typeof serializeRelease> | null;
  verdict: string | null;
  auto_admitted?: boolean;
  event_id?: string;
}> {
  if (!isRecord(event.payload)) return { release: null, verdict: null };
  const payload = event.payload;
  const gateRunId =
    typeof payload.gate_run_id === "string" ? payload.gate_run_id : "";
  let version =
    typeof payload.ruleset_version === "string" ? payload.ruleset_version : "";
  if (!version && isRecord(payload.source_ref) && typeof payload.source_ref.ruleset_version === "string") {
    version = payload.source_ref.ruleset_version;
  }
  const verdictRaw = payload.verdict;
  const verdict =
    verdictRaw === "pass" || verdictRaw === "fail" || verdictRaw === "inconclusive"
      ? verdictRaw
      : null;
  if (!verdict) return { release: null, verdict: null };

  let row: RuleReleaseRow | undefined;
  if (version) {
    row = await runtime.db.get<RuleReleaseRow>(
      "SELECT * FROM rule_releases WHERE tenant_id = ? AND ruleset_version = ?",
      [event.tenantId, version],
    );
  }
  if (!row && gateRunId) {
    row = await runtime.db.get<RuleReleaseRow>(
      "SELECT * FROM rule_releases WHERE tenant_id = ? AND gate_run_id = ?",
      [event.tenantId, gateRunId],
    );
  }
  if (!row) return { release: null, verdict };

  const gateMode =
    typeof payload.mode === "string" ? payload.mode : row.gate_mode ?? "fast_llm";
  const gateResult = isRecord(payload.metrics) || Array.isArray(payload.failed_checks)
    ? payload
    : payload.result ?? { verdict };
  if (verdict === "pass") {
    if (row.status === "pending_gate" || row.status === "draft") {
      const policy = await getProjectApprovalPolicy(runtime.db, event.tenantId, row.project_id);
      const conflicts = safeJson<ConflictSummary>(row.conflict_summary_json, {
        blocking: [],
        warnings: [],
        conflicts: [],
      });
      const zeroConflicts =
        (conflicts.blocking?.length ?? 0) === 0 && (conflicts.warnings?.length ?? 0) === 0;
      if (policy.mode === "gate_auto_admit" && zeroConflicts) {
        const admitted = await autoAdmitRelease(
          runtime,
          event.tenantId,
          row,
          gateRunId || row.gate_run_id || "",
          gateMode,
          verdict,
          gateResult,
          rulesNowIso(runtime),
        );
        return {
          release: await getRelease(runtime, event.tenantId, row.ruleset_version),
          verdict,
          auto_admitted: true,
          ...(admitted.eventId ? { event_id: admitted.eventId } : {}),
        };
      }
      const updated = await ensureApprovalRequest(
        runtime,
        event.tenantId,
        row,
        row.approval_requested_by ?? "system",
        gateRunId || row.gate_run_id || "",
        gateMode,
        verdict,
        gateResult,
      );
      return { release: await getRelease(runtime, event.tenantId, updated.ruleset_version), verdict };
    }
    const updated = await updateReleaseFields(runtime, event.tenantId, row.ruleset_version, {
      gate_run_id: gateRunId || row.gate_run_id,
      gate_verdict: verdict,
      gate_result_json: JSON.stringify(gateResult),
    });
    return { release: await getRelease(runtime, event.tenantId, updated.ruleset_version), verdict };
  }
  if (verdict === "fail") {
    const updated = await updateReleaseFields(runtime, event.tenantId, row.ruleset_version, {
      status: row.status === "pending_gate" ? "draft" : row.status,
      gate_run_id: gateRunId || row.gate_run_id,
      gate_mode: gateMode,
      gate_verdict: verdict,
      gate_result_json: JSON.stringify(gateResult),
    });
    return { release: await getRelease(runtime, event.tenantId, updated.ruleset_version), verdict };
  }
  const updated = await updateReleaseFields(runtime, event.tenantId, row.ruleset_version, {
    gate_run_id: gateRunId || row.gate_run_id,
    gate_mode: gateMode,
    gate_verdict: verdict,
    gate_result_json: JSON.stringify(gateResult),
  });
  return { release: await getRelease(runtime, event.tenantId, updated.ruleset_version), verdict };
}

export async function submitReleaseForApproval(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  actorId: string,
) {
  const row = await getReleaseRow(runtime, tenantId, version);
  if (row.status === "pending_approval") {
    return getRelease(runtime, tenantId, version);
  }
  assertReleaseTransition(row.status, "pending_approval");
  const conflicts = safeJson<ConflictSummary>(row.conflict_summary_json, {
    blocking: [],
    warnings: [],
    conflicts: [],
  });
  if ((conflicts.blocking?.length ?? 0) > 0) {
    throw new RulesError(409, "blocking_conflicts", "Release has blocking conflicts", conflicts);
  }
  const now = rulesNowIso(runtime);
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      `UPDATE rule_releases
       SET status = 'pending_approval', approval_requested_by = COALESCE(approval_requested_by, ?)
       WHERE tenant_id = ? AND ruleset_version = ?`,
      [actorId, tenantId, version],
    );
    const existing = await tx.get<RuleApprovalRow>(
      "SELECT * FROM rule_approvals WHERE tenant_id = ? AND ruleset_version = ?",
      [tenantId, version],
    );
    if (!existing) {
      await tx.run(
        `INSERT INTO rule_approvals (
           id, tenant_id, project_id, ruleset_id, ruleset_version, status, requested_by, requested_at,
           approver_id, decided_at, comment
         ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL, NULL)`,
        [randomId("apr"), tenantId, row.project_id, row.ruleset_id, version, actorId, now],
      );
    } else if (existing.status !== "pending") {
      await tx.run(
        `UPDATE rule_approvals
         SET status = 'pending', requested_by = ?, requested_at = ?, approver_id = NULL, decided_at = NULL, comment = NULL
         WHERE tenant_id = ? AND ruleset_version = ?`,
        [actorId, now, tenantId, version],
      );
    }
  });
  return getRelease(runtime, tenantId, version);
}

export async function approveRelease(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  approverId: string,
  comment?: string,
  options: ApprovalActorOptions = {},
): Promise<{
  release: ReturnType<typeof serializeRelease>;
  event_id?: string;
}> {
  assertHumanApprovalActor(options);
  const row = await getReleaseRow(runtime, tenantId, version);
  if (row.status !== "pending_approval") {
    throw new RulesError(
      409,
      "invalid_transition",
      `Release must be pending_approval (current: ${row.status})`,
    );
  }
  if (!approverId || approverId.trim() === "") {
    throw new RulesError(422, "invalid_params", "approverId is required");
  }
  const approval = await runtime.db.get<RuleApprovalRow>(
    "SELECT * FROM rule_approvals WHERE tenant_id = ? AND ruleset_version = ?",
    [tenantId, version],
  );
  if (!approval) {
    throw new RulesError(409, "approval_not_requested", "Approval request is missing");
  }
  if (approval.status !== "pending") {
    throw new RulesError(409, "approval_already_decided", "Approval has already been decided");
  }
  const policy = await getProjectApprovalPolicy(runtime.db, tenantId, row.project_id);
  const selfRequested =
    approverId === approval.requested_by || approverId === row.approval_requested_by;
  if (selfRequested && policy.mode !== "self_review") {
    throw new RulesError(
      409,
      "dual_approval_required",
      "The approver must differ from the requester",
    );
  }
  const now = rulesNowIso(runtime);
  const mergePlan = row.merge_plan_json ? safeJson<MergePlan | null>(row.merge_plan_json, null) : null;
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      `UPDATE rule_approvals SET status = 'approved', approver_id = ?, decided_at = ?, comment = ?
       WHERE tenant_id = ? AND ruleset_version = ?`,
      [approverId, now, comment ?? null, tenantId, version],
    );
    await tx.run(
      `UPDATE rule_releases SET
         status = 'published_experiment', approved_by = ?, published_by = ?,
         published_at = ? WHERE tenant_id = ? AND ruleset_version = ?`,
      [approverId, approverId, now, tenantId, version],
    );
    if (mergePlan && !row.merge_batch_id) {
      await executeMergePlanInTx(tx, {
        tenantId,
        releaseRow: row,
        plan: mergePlan,
        approvedBy: approverId,
        nowIso: now,
      });
    }
  });
  const refs = await collectSourceRefs(runtime, tenantId, row.ruleset_id);
  let eventId: string | undefined;
  if (runtime.eventBus) {
    const result = await runtime.eventBus.publish({
      type: "rules.ruleset.published",
      tenantId,
      projectId: row.project_id,
      source: "rules",
      payload: {
        event: "ruleset.published",
        project_id: row.project_id,
        ruleset_id: row.ruleset_id,
        ruleset_slug: row.ruleset_slug,
        ruleset_version: version,
        target: row.target,
        cluster_ids: refs.cluster_ids,
        source_cluster_id: refs.cluster_ids[0] ?? null,
        case_ids: refs.case_ids,
        published_at: now,
      },
    });
    eventId = result.event.id;
  }
  await appendAudit(runtime.db, {
    tenantId,
    actorId: approverId,
    actorType: "user",
    action: selfRequested ? "rules.release.self_approved" : "rules.release.approved",
    resourceType: "rule_release",
    resourceId: version,
    detail: {
      project_id: row.project_id,
      ruleset_id: row.ruleset_id,
      ruleset_version: version,
      policy_mode: policy.mode,
      self_approved: selfRequested,
    },
    now: rulesNow(runtime),
  });
  return {
    release: await getRelease(runtime, tenantId, version),
    ...(eventId ? { event_id: eventId } : {}),
  };
}

export async function rejectRelease(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  approverId: string,
  comment?: string,
) {
  const row = await getReleaseRow(runtime, tenantId, version);
  if (row.status !== "pending_approval") {
    throw new RulesError(409, "invalid_transition", "Release must be pending_approval");
  }
  const approval = await runtime.db.get<RuleApprovalRow>(
    "SELECT * FROM rule_approvals WHERE tenant_id = ? AND ruleset_version = ?",
    [tenantId, version],
  );
  if (!approval || approval.status !== "pending") {
    throw new RulesError(409, "approval_not_requested", "No pending approval");
  }
  const now = rulesNowIso(runtime);
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      `UPDATE rule_approvals SET status = 'rejected', approver_id = ?, decided_at = ?, comment = ?
       WHERE tenant_id = ? AND ruleset_version = ?`,
      [approverId, now, comment ?? null, tenantId, version],
    );
    await tx.run(
      "UPDATE rule_releases SET status = 'draft' WHERE tenant_id = ? AND ruleset_version = ?",
      [tenantId, version],
    );
  });
  return getRelease(runtime, tenantId, version);
}

export async function activateRelease(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
) {
  let row = await getReleaseRow(runtime, tenantId, version);
  if (row.status === "active") {
    await runtime.db.run(
      "UPDATE rule_sets SET active_ruleset_version = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [version, rulesNowIso(runtime), row.ruleset_id, tenantId],
    );
    return getRelease(runtime, tenantId, version);
  }
  assertReleaseTransition(row.status, "active");
  const now = rulesNowIso(runtime);
  const mergePlan = row.merge_plan_json ? safeJson<MergePlan | null>(row.merge_plan_json, null) : null;
  await runtime.db.transaction(async (tx) => {
    if (mergePlan && !row.merge_batch_id) {
      await executeMergePlanInTx(tx, {
        tenantId,
        releaseRow: row,
        plan: mergePlan,
        approvedBy: row.approved_by,
        nowIso: now,
      });
      return;
    }
    await tx.run(
      `UPDATE rule_releases SET status = 'superseded'
       WHERE tenant_id = ? AND ruleset_id = ? AND status = 'active' AND ruleset_version <> ?`,
      [tenantId, row.ruleset_id, version],
    );
    await tx.run(
      "UPDATE rule_releases SET status = 'active' WHERE tenant_id = ? AND ruleset_version = ?",
      [tenantId, version],
    );
    await tx.run(
      "UPDATE rule_sets SET active_ruleset_version = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [version, now, row.ruleset_id, tenantId],
    );
  });
  return getRelease(runtime, tenantId, version);
}

export async function rollbackRelease(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  reason?: string,
): Promise<{
  release: ReturnType<typeof serializeRelease>;
  reverted_to: string | null;
  event_id?: string;
}> {
  let row = await getReleaseRow(runtime, tenantId, version);
  if (row.status === "rolled_back") {
    return { release: await getRelease(runtime, tenantId, version), reverted_to: null };
  }
  if (row.status !== "published_experiment" && row.status !== "active") {
    throw new RulesError(
      409,
      "invalid_transition",
      `Release cannot be rolled back from ${row.status}`,
    );
  }
  const now = rulesNowIso(runtime);
  let revertedTo: string | null = null;
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      `UPDATE rule_releases SET status = 'rolled_back', rolled_back_at = ?
       WHERE tenant_id = ? AND ruleset_version = ?`,
      [now, tenantId, version],
    );
    const ruleset = await tx.get<RuleSetRow>(
      "SELECT * FROM rule_sets WHERE id = ? AND tenant_id = ?",
      [row.ruleset_id, tenantId],
    );
    if (ruleset?.active_ruleset_version === version) {
      const previous = await tx.get<RuleReleaseRow>(
        `SELECT * FROM rule_releases
         WHERE tenant_id = ? AND ruleset_id = ? AND seq < ? AND status IN ('active', 'superseded')
         ORDER BY seq DESC LIMIT 1`,
        [tenantId, row.ruleset_id, row.seq],
      );
      if (previous) {
        revertedTo = previous.ruleset_version;
        await tx.run(
          "UPDATE rule_releases SET status = 'active' WHERE tenant_id = ? AND ruleset_version = ?",
          [tenantId, previous.ruleset_version],
        );
      }
      await tx.run(
        "UPDATE rule_sets SET active_ruleset_version = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
        [revertedTo, now, row.ruleset_id, tenantId],
      );
    }
  });
  row = await getReleaseRow(runtime, tenantId, version);
  const refs = await collectSourceRefs(runtime, tenantId, row.ruleset_id);
  let eventId: string | undefined;
  if (runtime.eventBus) {
    const result = await runtime.eventBus.publish({
      type: "rules.ruleset.rolled_back",
      tenantId,
      projectId: row.project_id,
      source: "rules",
      payload: {
        event: "ruleset.rolled_back",
        project_id: row.project_id,
        ruleset_id: row.ruleset_id,
        ruleset_slug: row.ruleset_slug,
        ruleset_version: version,
        target: row.target,
        cluster_ids: refs.cluster_ids,
        source_cluster_id: refs.cluster_ids[0] ?? null,
        case_ids: refs.case_ids,
        reason: reason ?? null,
        reverted_to: revertedTo,
        rolled_back_at: now,
      },
    });
    eventId = result.event.id;
  }
  return {
    release: await getRelease(runtime, tenantId, version),
    reverted_to: revertedTo,
    ...(eventId ? { event_id: eventId } : {}),
  };
}

export async function applyExperimentConcluded(
  runtime: RulesRuntime,
  event: VerquaEventEnvelope<unknown>,
): Promise<void> {
  if (!isRecord(event.payload)) return;
  const payload = event.payload;
  const decision = payload.decision;
  if (decision !== "rollout" && decision !== "rollback") return;
  const experimentId =
    typeof payload.experiment_id === "string" ? payload.experiment_id : "";
  const overlayVersion =
    typeof payload.overlay_ruleset_version === "string" &&
    payload.overlay_ruleset_version.trim() !== ""
      ? payload.overlay_ruleset_version.trim()
      : "";
  const version =
    overlayVersion ||
    (typeof payload.ruleset_version === "string" ? payload.ruleset_version : "");
  let row: RuleReleaseRow | undefined;
  if (version) {
    row = await runtime.db.get<RuleReleaseRow>(
      "SELECT * FROM rule_releases WHERE tenant_id = ? AND ruleset_version = ?",
      [event.tenantId, version],
    );
  }
  if (!row && experimentId) {
    row = await runtime.db.get<RuleReleaseRow>(
      `SELECT * FROM rule_releases
       WHERE tenant_id = ? AND linked_experiment_id = ?
       ORDER BY seq DESC LIMIT 1`,
      [event.tenantId, experimentId],
    );
  }
  if (!row) return;
  const ruleset = await runtime.db.get<RuleSetRow>(
    "SELECT * FROM rule_sets WHERE tenant_id = ? AND id = ?",
    [event.tenantId, row.ruleset_id],
  );
  if (decision === "rollout") {
    await updateReleaseFields(runtime, event.tenantId, row.ruleset_version, {
      linked_experiment_id: experimentId || row.linked_experiment_id,
    });
    if (ruleset && (ruleset.kind ?? "overlay") === "overlay") {
      // Ephemeral campaign packs are archived instead of polluting Main.
      // Non-ephemeral active overlays generate an absorb candidate draft (never bypassing approval).
      if (!Boolean(ruleset.is_ephemeral) && (ruleset.lifecycle_status ?? "active") === "active") {
        await createAbsorbRelease(runtime, event.tenantId, ruleset.id, "system", {
          linked_experiment_id: experimentId || null,
          submit_approval: false,
        }).catch(() => undefined);
      }
      return;
    }
    if (payload.activate_winner !== false && row.status === "published_experiment") {
      await activateRelease(runtime, event.tenantId, row.ruleset_version);
    }
  } else if (row.status === "published_experiment" || row.status === "active") {
    await rollbackRelease(
      runtime,
      event.tenantId,
      row.ruleset_version,
      typeof payload.reason === "string" ? payload.reason : undefined,
    );
  }
}

export function parseCompiledEnvelope(row: RuleReleaseRow): CompiledRulesetEnvelope | null {
  return safeJson<CompiledRulesetEnvelope | null>(row.compiled_payload_json, null);
}

export async function findReleaseByLinkedExperiment(
  runtime: RulesRuntime,
  tenantId: string,
  experimentId: string,
): Promise<RuleReleaseRow | undefined> {
  return runtime.db.get<RuleReleaseRow>(
    `SELECT * FROM rule_releases
     WHERE tenant_id = ? AND linked_experiment_id = ?
     ORDER BY seq DESC LIMIT 1`,
    [tenantId, experimentId],
  );
}

export function rulesetVersionFor(slug: string, seq: number): string {
  return `rp-${slug}-v${seq}`;
}

export function isRuleType(value: string): value is RuleType {
  return ["rewrite", "synonym", "fallback", "boost", "bury", "pin", "block"].includes(value);
}

export async function getReleaseRowByGate(
  runtime: RulesRuntime,
  tenantId: string,
  gateRunId: string,
): Promise<RuleReleaseRow | undefined> {
  return runtime.db.get<RuleReleaseRow>(
    "SELECT * FROM rule_releases WHERE tenant_id = ? AND gate_run_id = ?",
    [tenantId, gateRunId],
  );
}

export async function getItemRowsForRelease(
  runtime: RulesRuntime,
  tenantId: string,
  row: RuleReleaseRow,
): Promise<RuleItemRow[]> {
  return loadRulesetItemRows(runtime, tenantId, row.ruleset_id);
}
