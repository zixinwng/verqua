import { randomId } from "@verqua/platform";
import {
  AUTOPILOT_STEPS,
  type AutopilotStatus,
  type AutopilotStepName,
} from "../db/schema.shared.js";
import {
  rulesNowIso,
  safeJson,
  type RuleAutopilotRunRow,
  type RulesRuntime,
} from "../model.js";

export type StepStatus = "pending" | "running" | "succeeded" | "failed" | "skipped";

export interface AutopilotStep {
  name: AutopilotStepName;
  status: StepStatus;
  started_at: string | null;
  finished_at: string | null;
  attempts: number;
  error_code?: string | null;
  error_message?: string | null;
  output_ref?: string | null;
}

export interface AutopilotRunRecord {
  run_id: string;
  ruleset_id: string | null;
  suggestion_id: string | null;
  status: AutopilotStatus;
  current_step: string;
  steps: AutopilotStep[];
  source: Record<string, unknown>;
  preview_snapshot: Record<string, unknown> | null;
  ruleset_version: string | null;
  gate_run_id: string | null;
  experiment_id: string | null;
  error: Record<string, unknown> | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export const TERMINAL_RUN_STATUSES: readonly AutopilotStatus[] = [
  "completed",
  "generation_failed",
  "validation_failed",
  "preview_failed",
  "version_failed",
  "gate_failed",
  "cancelled",
];

export function isTerminalRunStatus(status: string): boolean {
  return TERMINAL_RUN_STATUSES.includes(status as AutopilotStatus);
}

export function initialSteps(): AutopilotStep[] {
  return AUTOPILOT_STEPS.map((name) => ({
    name,
    status: "pending" as const,
    started_at: null,
    finished_at: null,
    attempts: 0,
    error_code: null,
    error_message: null,
    output_ref: null,
  }));
}

export function serializeRun(row: RuleAutopilotRunRow): AutopilotRunRecord {
  return {
    run_id: row.id,
    ruleset_id: row.ruleset_id,
    suggestion_id: row.suggestion_id,
    status: row.status as AutopilotStatus,
    current_step: row.current_step,
    steps: safeJson<AutopilotStep[]>(row.steps_json, []),
    source: safeJson<Record<string, unknown>>(row.source_ref_json, {}),
    preview_snapshot: row.preview_snapshot_json
      ? safeJson<Record<string, unknown>>(row.preview_snapshot_json, {})
      : null,
    ruleset_version: row.ruleset_version,
    gate_run_id: row.gate_run_id,
    experiment_id: row.experiment_id,
    error: row.error_json
      ? safeJson<Record<string, unknown>>(row.error_json, {})
      : null,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function updateSteps(
  steps: AutopilotStep[],
  name: AutopilotStepName,
  patch: Partial<AutopilotStep>,
): AutopilotStep[] {
  return steps.map((step) => (step.name === name ? { ...step, ...patch } : step));
}

export function startStep(steps: AutopilotStep[], name: AutopilotStepName, now: string): AutopilotStep[] {
  return steps.map((step) =>
    step.name === name
      ? {
          ...step,
          status: "running",
          started_at: now,
          finished_at: null,
          attempts: step.attempts + 1,
          error_code: null,
          error_message: null,
        }
      : step,
  );
}

export function finishStep(
  steps: AutopilotStep[],
  name: AutopilotStepName,
  status: "succeeded" | "failed" | "skipped",
  now: string,
  extra: { errorCode?: string; errorMessage?: string; outputRef?: string } = {},
): AutopilotStep[] {
  return updateSteps(steps, name, {
    status,
    finished_at: now,
    error_code: extra.errorCode ?? null,
    error_message: extra.errorMessage ?? null,
    ...(extra.outputRef === undefined ? {} : { output_ref: extra.outputRef }),
  });
}

export function nextPendingStep(steps: AutopilotStep[]): AutopilotStep | undefined {
  return steps.find(
    (step) => step.status !== "succeeded" && step.status !== "skipped",
  );
}

export async function createRunRow(
  runtime: RulesRuntime,
  input: {
    tenantId: string;
    projectId: string;
    rulesetId: string;
    suggestionId: string | null;
    sourceRef: Record<string, unknown>;
    idempotencyKey: string;
    createdBy: string;
  },
): Promise<RuleAutopilotRunRow> {
  const now = rulesNowIso(runtime);
  const id = randomId("run");
  await runtime.db.run(
    `INSERT INTO rule_autopilot_runs (
       id, tenant_id, project_id, kind, ruleset_id, suggestion_id, source_cluster_id, source_case_id,
       source_query, provider, model, confidence_max, status, rules_json, warnings_json,
       accepted_rules_json, accepted_at, current_step, steps_json, source_ref_json,
       preview_snapshot_json, ruleset_version, gate_run_id, experiment_id, error_json,
       idempotency_key, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, 'run', ?, ?, ?, ?, ?, 'none', 'none', 0, 'queued', '[]', '[]',
       NULL, NULL, 'queued', ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
    [
      id,
      input.tenantId,
      input.projectId,
      input.rulesetId,
      input.suggestionId,
      typeof input.sourceRef.cluster_id === "string" ? input.sourceRef.cluster_id : null,
      typeof input.sourceRef.case_id === "string" ? input.sourceRef.case_id : null,
      typeof input.sourceRef.query === "string" ? input.sourceRef.query : null,
      JSON.stringify(initialSteps()),
      JSON.stringify(input.sourceRef),
      input.idempotencyKey,
      input.createdBy,
      now,
      now,
    ],
  );
  return (await getRunRow(runtime, input.tenantId, id))!;
}

export async function getRunRow(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
): Promise<RuleAutopilotRunRow | undefined> {
  return runtime.db.get<RuleAutopilotRunRow>(
    "SELECT * FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'run'",
    [runId, tenantId],
  );
}

export async function updateRunRow(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
  fields: Record<string, unknown>,
): Promise<RuleAutopilotRunRow> {
  const keys = Object.keys(fields);
  if (keys.length > 0) {
    const assignments = keys.map((key) => `${key} = ?`).join(", ");
    await runtime.db.run(
      `UPDATE rule_autopilot_runs SET ${assignments}, updated_at = ?
       WHERE id = ? AND tenant_id = ? AND kind = 'run'`,
      [...keys.map((key) => fields[key]), rulesNowIso(runtime), runId, tenantId],
    );
  }
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new Error("autopilot run not found");
  return row;
}

export async function listRunRows(
  runtime: RulesRuntime,
  tenantId: string,
  filters: { project_id?: string; ruleset_id?: string; status?: string; limit?: number } = {},
): Promise<RuleAutopilotRunRow[]> {
  const clauses = ["tenant_id = ?", "kind = 'run'"];
  const params: unknown[] = [tenantId];
  if (filters.project_id) {
    clauses.push("project_id = ?");
    params.push(filters.project_id);
  }
  if (filters.ruleset_id) {
    clauses.push("ruleset_id = ?");
    params.push(filters.ruleset_id);
  }
  if (filters.status) {
    clauses.push("status = ?");
    params.push(filters.status);
  }
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  params.push(limit);
  return runtime.db.all<RuleAutopilotRunRow>(
    `SELECT * FROM rule_autopilot_runs
     WHERE ${clauses.join(" AND ")}
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    params,
  );
}
