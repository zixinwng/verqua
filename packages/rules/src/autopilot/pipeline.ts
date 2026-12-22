import { RulesError } from "../errors.js";
import {
  resolveRulesProject,
  rulesNow,
  rulesNowIso,
  serializeSuggestion,
  toRuleInputFromStored,
  type RuleAutopilotRunRow,
  type RulesRuntime,
} from "../model.js";
import { acceptSuggestion, generateSuggestion } from "../ai/suggest.js";
import { createReleaseDraft, requestGate } from "../releases.js";
import { getActiveBlocklistEnvelope, getRulesetRow } from "../rulesets.js";
import { previewRuleset } from "../sandbox.js";
import { parseRuleInput } from "../rules/schemas.js";
import { detectConflicts } from "../rules/conflicts.js";
import type { RuleSource } from "../rules/compiler.js";
import { compileRuleset } from "../rules/compiler.js";
import {
  createRunRow,
  finishStep,
  getRunRow,
  isTerminalRunStatus,
  listRunRows,
  serializeRun,
  startStep,
  updateRunRow,
  type AutopilotRunRecord,
  type AutopilotStep,
} from "./store.js";

export interface StartAutopilotInput {
  project_id?: string;
  ruleset_id?: string;
  suggestion_id?: string;
  source_cluster_id?: string;
  source_case_id?: string;
  query?: string;
  cluster_context?: Record<string, unknown>;
  anomalies?: string[];
  idempotency_key?: string;
  actor_id?: string;
  request_gate?: boolean;
}

function safeParseSteps(raw: string): AutopilotStep[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? (value as AutopilotStep[]) : [];
  } catch {
    return [];
  }
}

function failureStatusFor(step: string): string {
  switch (step) {
    case "generating":
      return "generation_failed";
    case "validating":
      return "validation_failed";
    case "previewing":
      return "preview_failed";
    case "gate":
      return "gate_failed";
    default:
      return "version_failed";
  }
}

async function resolveRulesetId(
  runtime: RulesRuntime,
  tenantId: string,
  projectId: string,
  rulesetId: string | undefined,
): Promise<string> {
  if (rulesetId) {
    const row = await getRulesetRow(runtime, tenantId, rulesetId);
    if (row.project_id !== projectId) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "Ruleset belongs to another project",
      );
    }
    return rulesetId;
  }
  const main = await runtime.db.get<{ id: string }>(
    "SELECT id FROM rule_sets WHERE tenant_id = ? AND project_id = ? AND slug = 'main'",
    [tenantId, projectId],
  );
  if (main) return main.id;
  const { createRuleset } = await import("../rulesets.js");
  const created = await createRuleset(runtime, tenantId, {
    project_id: projectId,
    slug: "main",
    name: "Main Ruleset",
  });
  return created.id;
}

async function buildSourcesFromSuggestion(
  runtime: RulesRuntime,
  tenantId: string,
  suggestionId: string | null,
  sourceClusterId: string | null,
): Promise<RuleSource[]> {
  if (!suggestionId) return [];
  const row = await runtime.db.get<RuleAutopilotRunRow>(
    "SELECT * FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'",
    [suggestionId, tenantId],
  );
  if (!row) return [];
  const suggestion = serializeSuggestion(row);
  return suggestion.rules.map((rule) => {
    const parsed = parseRuleInput(toRuleInputFromStored(rule, sourceClusterId));
    return {
      id: `rul_${rule.index}_${rule.type}`,
      type: parsed.type,
      match_mode: parsed.match.mode,
      match_pattern: parsed.match.pattern,
      priority: parsed.priority,
      payload: parsed.payload,
      starts_at: parsed.starts_at,
      expires_at: parsed.expires_at,
      enabled: parsed.enabled,
    };
  });
}

export async function advanceAutopilotRun(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
  actorId: string,
  options: { forceGate?: boolean; resetFailed?: boolean } = {},
): Promise<AutopilotRunRecord> {
  let row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  if (row.status === "completed" || row.status === "cancelled") return serializeRun(row);
  if (row.status === "waiting_gate" && !options.resetFailed) return serializeRun(row);

  let steps = safeParseSteps(row.steps_json);
  if (options.resetFailed) {
    steps = steps.map((step) =>
      step.status === "failed"
        ? {
            ...step,
            status: "pending" as const,
            started_at: null,
            finished_at: null,
            error_code: null,
            error_message: null,
          }
        : step,
    );
  }

  for (;;) {
    const step = steps.find(
      (entry) => entry.status !== "succeeded" && entry.status !== "skipped",
    );
    if (!step) {
      row = await updateRunRow(runtime, tenantId, runId, {
        status: "completed",
        current_step: "completed",
        steps_json: JSON.stringify(steps),
        error_json: null,
      });
      return serializeRun(row);
    }
    const nowIso = rulesNowIso(runtime);
    steps = startStep(steps, step.name, nowIso);
    row = await updateRunRow(runtime, tenantId, runId, {
      status: step.name === "gate" ? "waiting_gate" : step.name,
      current_step: step.name,
      steps_json: JSON.stringify(steps),
      error_json: null,
    });
    try {
      if (step.name === "generating") {
        if (!row.suggestion_id) throw new Error("suggestion is missing");
        const suggestionRow = await runtime.db.get<RuleAutopilotRunRow>(
          "SELECT * FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ?",
          [row.suggestion_id, tenantId],
        );
        if (!suggestionRow) throw new Error("suggestion not found");
        steps = finishStep(steps, "generating", "succeeded", rulesNowIso(runtime), {
          outputRef: row.suggestion_id,
        });
      } else if (step.name === "validating") {
        const sourceRef = JSON.parse(row.source_ref_json) as Record<string, unknown>;
        const clusterId =
          typeof sourceRef.cluster_id === "string" ? sourceRef.cluster_id : row.source_cluster_id;
        const sources = await buildSourcesFromSuggestion(
          runtime,
          tenantId,
          row.suggestion_id,
          clusterId,
        );
        if (sources.length === 0) throw new Error("no rules to validate");
        const blocklist = await getActiveBlocklistEnvelope(runtime, tenantId);
        const conflicts = detectConflicts(
          sources.map((source) => ({
            id: source.id,
            type: source.type,
            match_mode: source.match_mode,
            match_pattern: source.match_pattern,
            priority: source.priority,
            payload: source.payload,
            starts_at: source.starts_at,
            expires_at: source.expires_at,
            enabled: source.enabled,
          })),
          { now: rulesNow(runtime), blocklist },
        );
        if (conflicts.blocking.length > 0) {
          const error = new Error("blocking_conflicts");
          (error as Error & { details?: unknown }).details = conflicts;
          throw error;
        }
        steps = finishStep(steps, "validating", "succeeded", rulesNowIso(runtime), {
          outputRef: `${sources.length}_rules`,
        });
      } else if (step.name === "previewing") {
        const sourceRef = JSON.parse(row.source_ref_json) as Record<string, unknown>;
        const clusterId =
          typeof sourceRef.cluster_id === "string" ? sourceRef.cluster_id : row.source_cluster_id;
        const sources = await buildSourcesFromSuggestion(
          runtime,
          tenantId,
          row.suggestion_id,
          clusterId,
        );
        if (sources.length === 0) throw new Error("no rules to preview");
        const query =
          row.source_query ??
          (typeof sourceRef.query === "string" ? sourceRef.query : undefined) ??
          sources[0]?.match_pattern ??
          "";
        const preview = await previewRuleset(runtime, {
          rules: sources,
          query,
          top_k: 10,
          ...(runtime.adapter ? { adapter: runtime.adapter } : {}),
        });
        const snapshot = {
          query,
          top_k: 10,
          ruleset: preview.ruleset,
          conflicts: preview.conflicts,
          result: preview.result,
        };
        await updateRunRow(runtime, tenantId, runId, {
          preview_snapshot_json: JSON.stringify(snapshot),
        });
        steps = finishStep(steps, "previewing", "succeeded", rulesNowIso(runtime), {
          outputRef: "preview_snapshot",
        });
      } else if (step.name === "adoption") {
        if (!row.suggestion_id) throw new Error("suggestion is missing");
        const suggestionRow = await runtime.db.get<RuleAutopilotRunRow>(
          "SELECT * FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'",
          [row.suggestion_id, tenantId],
        );
        if (!suggestionRow) throw new Error("suggestion not found");
        if (!suggestionRow.source_cluster_id && row.source_cluster_id) {
          await runtime.db.run(
            `UPDATE rule_autopilot_runs SET source_cluster_id = ?, updated_at = ?
             WHERE id = ? AND tenant_id = ?`,
            [row.source_cluster_id, rulesNowIso(runtime), row.suggestion_id, tenantId],
          );
        }
        if (suggestionRow.status !== "accepted") {
          await acceptSuggestion(runtime, tenantId, row.suggestion_id, {
            ...(row.ruleset_id ? { ruleset_id: row.ruleset_id } : {}),
            actor_id: actorId,
          });
        }
        steps = finishStep(steps, "adoption", "succeeded", rulesNowIso(runtime), {
          ...(row.ruleset_id ? { outputRef: row.ruleset_id } : {}),
        });
      } else if (step.name === "version") {
        if (!row.ruleset_id) throw new Error("ruleset_id is missing");
        const release = await createReleaseDraft(runtime, tenantId, row.ruleset_id, {
          target: "trafficlab",
        });
        if (row.preview_snapshot_json) {
          await runtime.db.run(
            `UPDATE rule_releases SET preview_snapshot_json = ?
             WHERE tenant_id = ? AND ruleset_version = ?`,
            [row.preview_snapshot_json, tenantId, release.ruleset_version],
          );
        }
        row = await updateRunRow(runtime, tenantId, runId, {
          ruleset_version: release.ruleset_version,
          status: "version_created",
        });
        steps = finishStep(steps, "version", "succeeded", rulesNowIso(runtime), {
          outputRef: release.ruleset_version,
        });
      } else if (step.name === "gate") {
        const sourceRef = JSON.parse(row.source_ref_json) as Record<string, unknown>;
        const requestGateEnabled =
          options.forceGate === true ||
          (sourceRef.request_gate !== false && row.status !== "version_created");
        if (!requestGateEnabled) {
          row = await updateRunRow(runtime, tenantId, runId, {
            status: "version_created",
            current_step: "gate",
            steps_json: JSON.stringify(
              steps.map((entry) =>
                entry.name === "gate"
                  ? { ...entry, status: "pending" as const, started_at: null, finished_at: null }
                  : entry,
              ),
            ),
          });
          return serializeRun(row);
        }
        if (!row.ruleset_version) throw new Error("ruleset_version is missing");
        await requestGate(runtime, tenantId, row.ruleset_version, actorId);
        const waiting = await updateRunRow(runtime, tenantId, runId, {
          status: "waiting_gate",
          current_step: "gate",
          steps_json: JSON.stringify(
            steps.map((entry) =>
              entry.name === "gate" ? { ...entry, status: "running" as const } : entry,
            ),
          ),
        });
        return serializeRun(waiting);
      }
      row = await updateRunRow(runtime, tenantId, runId, {
        steps_json: JSON.stringify(steps),
      });
    } catch (error) {
      const code =
        error instanceof RulesError
          ? error.code
          : error instanceof Error
            ? error.message
            : "autopilot_error";
      const nowFailure = rulesNowIso(runtime);
      steps = finishStep(steps, step.name, "failed", nowFailure, {
        errorCode: code,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      const failedDetails =
        error && typeof error === "object" && "details" in error
          ? (error as { details?: unknown }).details
          : undefined;
      row = await updateRunRow(runtime, tenantId, runId, {
        status: failureStatusFor(step.name),
        current_step: step.name,
        steps_json: JSON.stringify(steps),
        error_json: JSON.stringify({
          code,
          message: error instanceof Error ? error.message : String(error),
          step: step.name,
          ...(failedDetails === undefined ? {} : { details: failedDetails }),
        }),
      });
      return serializeRun(row);
    }
  }
}

export async function startAutopilot(
  runtime: RulesRuntime,
  tenantId: string,
  input: StartAutopilotInput,
): Promise<AutopilotRunRecord> {
  const idempotencyKey = input.idempotency_key?.trim() || `run_${crypto.randomUUID()}`;
  const existing = await runtime.db.get<RuleAutopilotRunRow>(
    `SELECT * FROM rule_autopilot_runs
     WHERE tenant_id = ? AND kind = 'run' AND idempotency_key = ?`,
    [tenantId, idempotencyKey],
  );
  if (existing) return serializeRun(existing);

  let projectKey = input.project_id;
  if (!projectKey && input.ruleset_id) {
    const rs = await getRulesetRow(runtime, tenantId, input.ruleset_id);
    projectKey = rs.project_id;
  }
  const project = await resolveRulesProject(runtime.db, tenantId, projectKey);
  const rulesetId = await resolveRulesetId(runtime, tenantId, project.id, input.ruleset_id);
  const actorId = input.actor_id ?? "system";
  let suggestionId = input.suggestion_id ?? null;
  if (!suggestionId) {
    const suggestion = await generateSuggestion(runtime, tenantId, {
      project_id: project.id,
      ...(input.source_cluster_id ? { source_cluster_id: input.source_cluster_id } : {}),
      ...(input.source_case_id ? { source_case_id: input.source_case_id } : {}),
      ...(input.query ? { query: input.query } : {}),
      ...(input.cluster_context ? { cluster_context: input.cluster_context } : {}),
      ...(input.anomalies ? { anomalies: input.anomalies } : {}),
      ruleset_id: rulesetId,
      idempotency_key: `run-suggestion:${idempotencyKey}`,
      actor_id: actorId,
    });
    suggestionId = suggestion.suggestion_id;
  } else {
    const suggestionRow = await runtime.db.get<RuleAutopilotRunRow>(
      "SELECT * FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'",
      [suggestionId, tenantId],
    );
    if (!suggestionRow) {
      throw new RulesError(404, "suggestion_not_found", "Suggestion not found");
    }
    if (suggestionRow.project_id !== project.id) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "Suggestion belongs to another project",
      );
    }
  }
  const sourceRef: Record<string, unknown> = {
    request_gate: input.request_gate !== false,
    ...(input.source_cluster_id ? { cluster_id: input.source_cluster_id } : {}),
    ...(input.source_case_id ? { case_id: input.source_case_id } : {}),
    ...(input.query ? { query: input.query } : {}),
  };
  await createRunRow(runtime, {
    tenantId,
    projectId: project.id,
    rulesetId,
    suggestionId,
    sourceRef,
    idempotencyKey,
    createdBy: actorId,
  });
  const created = await runtime.db.get<RuleAutopilotRunRow>(
    `SELECT * FROM rule_autopilot_runs
     WHERE tenant_id = ? AND kind = 'run' AND idempotency_key = ?`,
    [tenantId, idempotencyKey],
  );
  return advanceAutopilotRun(runtime, tenantId, created!.id, actorId, {
    forceGate: input.request_gate !== false,
  });
}

export async function resumeAutopilot(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
  actorId: string,
  options: { forceGate?: boolean } = {},
): Promise<AutopilotRunRecord> {
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  if (row.status === "waiting_gate") return serializeRun(row);
  if (row.status === "completed") return serializeRun(row);
  if (row.status === "cancelled") {
    throw new RulesError(409, "run_cancelled", "Cannot resume a cancelled run");
  }
  const source = JSON.parse(row.source_ref_json) as Record<string, unknown>;
  const updatedSource = { ...source, request_gate: options.forceGate === false ? false : true };
  await updateRunRow(runtime, tenantId, runId, {
    source_ref_json: JSON.stringify(updatedSource),
    status: "queued",
    error_json: null,
  });
  return advanceAutopilotRun(runtime, tenantId, runId, actorId, {
    resetFailed: true,
    forceGate: options.forceGate === true || updatedSource.request_gate === true,
  });
}

export async function getAutopilotRun(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
): Promise<AutopilotRunRecord> {
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  return serializeRun(row);
}

export async function listAutopilotRuns(
  runtime: RulesRuntime,
  tenantId: string,
  filters: { project_id?: string; ruleset_id?: string; status?: string; limit?: number } = {},
): Promise<AutopilotRunRecord[]> {
  const rows = await listRunRows(runtime, tenantId, filters);
  return rows.map(serializeRun);
}

export async function cancelAutopilotRun(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
): Promise<AutopilotRunRecord> {
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  if (isTerminalRunStatus(row.status)) return serializeRun(row);
  const updated = await updateRunRow(runtime, tenantId, runId, {
    status: "cancelled",
    current_step: "cancelled",
  });
  return serializeRun(updated);
}

export async function applyGateToAutopilotRuns(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  verdict: string,
  gateRunId: string,
): Promise<number> {
  const rows = await runtime.db.all<RuleAutopilotRunRow>(
    `SELECT * FROM rule_autopilot_runs
     WHERE tenant_id = ? AND kind = 'run' AND status = 'waiting_gate'
       AND ruleset_version = ?
     ORDER BY updated_at DESC`,
    [tenantId, version],
  );
  let updated = 0;
  for (const row of rows) {
    const now = rulesNowIso(runtime);
    let steps = safeParseSteps(row.steps_json);
    if (verdict === "pass") {
      steps = finishStep(steps, "gate", "succeeded", now, { outputRef: gateRunId });
      await updateRunRow(runtime, tenantId, row.id, {
        status: "completed",
        current_step: "completed",
        steps_json: JSON.stringify(steps),
        gate_run_id: gateRunId,
      });
    } else if (verdict === "fail") {
      steps = finishStep(steps, "gate", "failed", now, {
        errorCode: "gate_failed",
        errorMessage: "Offline gate failed",
      });
      await updateRunRow(runtime, tenantId, row.id, {
        status: "gate_failed",
        current_step: "gate",
        steps_json: JSON.stringify(steps),
        gate_run_id: gateRunId,
        error_json: JSON.stringify({ code: "gate_failed", message: "Offline gate failed" }),
      });
    } else {
      await updateRunRow(runtime, tenantId, row.id, { gate_run_id: gateRunId });
    }
    updated += 1;
  }
  return updated;
}

export function compilePreviewEnvelope(sources: RuleSource[]): string {
  return JSON.stringify(
    compileRuleset({
      ruleset_id: "rs_preview",
      ruleset_slug: "preview",
      ruleset_version: "rp-preview-v1",
      status: "draft",
      compiled_at: new Date().toISOString(),
      rules: sources,
    }),
  );
}
