import { randomId } from "@verqua/platform";
import {
  AUTOPILOT_BRIEF_COMPLETED_EVENT,
  type AutopilotBriefCompletedEventPayload,
  type AutopilotCompletionSource,
  type AutopilotTriageTrack,
} from "@verqua/shared";
import { RulesError } from "../errors.js";
import {
  resolveRulesProject,
  rulesNow,
  rulesNowIso,
  safeJson,
  serializeSuggestion,
  toRuleInputFromStored,
  type AutopilotClusterContext,
  type RuleApprovalRow,
  type RuleAutopilotRunRow,
  type RuleReleaseRow,
  type RulesRuntime,
  type StoredRule,
} from "../model.js";
import { acceptSuggestion, generateSuggestion } from "../ai/suggest.js";
import { createReleaseDraft, requestGate } from "../releases.js";
import { getActiveBlocklistEnvelope, getRulesetRow } from "../rulesets.js";
import { parseRuleInput } from "../rules/schemas.js";
import { detectConflicts } from "../rules/conflicts.js";
import type { RuleSource } from "../rules/compiler.js";
import { compileRuleset } from "../rules/compiler.js";
import { normalizePreviewQueries, previewAutopilotRules } from "./preview.js";
import {
  getAutopilotSettingsRaw,
  isAutopilotMode,
} from "./settings.js";
import {
  createRunRow,
  finishStep,
  getRunRow,
  initialSteps,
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
  mode?: string;
  auto_adopt?: boolean;
  force_rule?: boolean;
  force_fallback?: boolean;
  query_set_id?: string;
}

export interface AdvanceAutopilotOptions {
  forceGate?: boolean;
  resetFailed?: boolean;
  stopAtAdoption?: boolean;
  autoAdopt?: boolean;
}

export interface AutopilotDecisionContext {
  release_status: string | null;
  gate_verdict: string | null;
  gate_run_id: string | null;
  approval: {
    status: string | null;
    requested_at: string | null;
    decided_at: string | null;
    approver_id: string | null;
    link: string;
  } | null;
  experiment: {
    eligible: boolean;
    blocked_reason: "approval_required" | "ruleset_missing" | null;
    ruleset_version: string | null;
    cluster_id: string | null;
    query_set_id: string | null;
    pipeline: { profile: string; version: string };
    link: string | null;
  };
  links: {
    releases: string;
    clusters: string | null;
    experiment: string | null;
  };
}

export function classifyTriageTrack(category: unknown): AutopilotTriageTrack {
  if (category === "ranking" || category === "recall" || category === "cold_start_degradation") return "model";
  if (category === "personalization_overfit") return "rules";
  if (category === "data" || category === "frontend") return "engineering";
  return "rules";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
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

export async function resolveRulesetId(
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

function previewQueriesForRun(
  sourceRef: Record<string, unknown>,
  row: RuleAutopilotRunRow,
  fallback: string,
): string[] {
  const clusterContext = isRecord(sourceRef.cluster_context)
    ? sourceRef.cluster_context
    : null;
  const reps = Array.isArray(clusterContext?.representative_queries)
    ? clusterContext.representative_queries
    : [];
  const candidates: unknown[] = [
    ...reps,
    sourceRef.query,
    row.source_query,
    fallback,
  ];
  return normalizePreviewQueries(candidates, fallback || "search query", 5);
}

async function buildSnapshotForRun(
  runtime: RulesRuntime,
  tenantId: string,
  row: RuleAutopilotRunRow,
  sourceRef: Record<string, unknown>,
  sources: RuleSource[],
  fallbackQuery: string,
) {
  const clusterContext = isRecord(sourceRef.cluster_context) ? sourceRef.cluster_context : null;
  const clusterId =
    typeof sourceRef.cluster_id === "string" ? sourceRef.cluster_id : row.source_cluster_id;
  void clusterContext;
  void clusterId;
  const queries = previewQueriesForRun(sourceRef, row, fallbackQuery);
  const env =
    sourceRef.env === "primary" || sourceRef.env === "staging"
      ? (sourceRef.env as "primary" | "staging")
      : undefined;
  const preview = await previewAutopilotRules(runtime, {
    rules: sources,
    queries,
    top_k: 10,
    tenant_id: tenantId,
    project_id: row.project_id,
    ...(env ? { env } : {}),
    now: rulesNow(runtime),
  });
  return {
    schema_version: 2,
    query: queries[0] ?? fallbackQuery,
    top_k: 10,
    ruleset: preview.ruleset,
    conflicts: preview.conflicts,
    result: preview.result,
    before_items: preview.before_items,
    queries: preview.queries,
    representative_query_count: preview.queries.length,
  };
}

function mergeTriage(
  row: RuleAutopilotRunRow,
  patch: Record<string, unknown>,
): string {
  const existing = row.triage_json ? safeJson<Record<string, unknown>>(row.triage_json, {}) : {};
  return JSON.stringify({ ...existing, ...patch });
}

export async function enrichRun(
  runtime: RulesRuntime,
  tenantId: string,
  row: RuleAutopilotRunRow,
): Promise<AutopilotRunRecord> {
  const record = serializeRun(row);
  if (row.suggestion_id) {
    const suggestionRow = await runtime.db.get<RuleAutopilotRunRow>(
      "SELECT * FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'",
      [row.suggestion_id, tenantId],
    );
    record.suggestion = suggestionRow
      ? (serializeSuggestion(suggestionRow) as unknown as Record<string, unknown>)
      : null;
  }
  const source = record.source;
  const clusterContext = record.cluster_context ?? {};
  const clusterId =
    typeof source.cluster_id === "string"
      ? source.cluster_id
      : typeof clusterContext.cluster_id === "string"
        ? clusterContext.cluster_id
        : null;
  const querySetId =
    typeof source.query_set_id === "string"
      ? source.query_set_id
      : typeof clusterContext.query_set_id === "string"
        ? clusterContext.query_set_id
        : null;

  let release: RuleReleaseRow | undefined;
  if (row.ruleset_version) {
    release = await runtime.db.get<RuleReleaseRow>(
      "SELECT * FROM rule_releases WHERE tenant_id = ? AND ruleset_version = ?",
      [tenantId, row.ruleset_version],
    );
  }
  let approval: RuleApprovalRow | null = null;
  if (row.ruleset_version) {
    approval =
      (await runtime.db.get<RuleApprovalRow>(
        "SELECT * FROM rule_approvals WHERE tenant_id = ? AND ruleset_version = ?",
        [tenantId, row.ruleset_version],
      )) ?? null;
  }
  let pipeline = { profile: "default", version: "pl-default-v1" };
  try {
    const { resolveProjectDefaultPipeline } = await import("../pipelines.js");
    const resolvedDefault = await resolveProjectDefaultPipeline(
      runtime,
      tenantId,
      row.project_id,
    );
    pipeline = { profile: resolvedDefault.slug, version: resolvedDefault.version };
  } catch {
    // fallback to system preset default
  }
  const releaseStatus = release?.status ?? null;
  const eligible = releaseStatus === "published_experiment" || releaseStatus === "active";
  const blockedReason: "approval_required" | "ruleset_missing" | null = eligible
    ? null
    : row.ruleset_version
      ? "approval_required"
      : "ruleset_missing";
  let experimentLink: string | null = null;
  if (eligible && row.ruleset_version) {
    const params = new URLSearchParams();
    params.set("ruleset_version", row.ruleset_version);
    params.set("pipeline_profile", pipeline.profile);
    params.set("pipeline_version", pipeline.version);
    if (clusterId) params.set("cluster_id", clusterId);
    if (querySetId) params.set("query_set_id", querySetId);
    params.set("autopilot_run_id", row.id);
    experimentLink = `/experiments/new?${params.toString()}`;
  }
  const decisionContext: AutopilotDecisionContext = {
    release_status: releaseStatus,
    gate_verdict: release?.gate_verdict ?? null,
    gate_run_id: row.gate_run_id ?? release?.gate_run_id ?? null,
    approval: approval
      ? {
          status: approval.status,
          requested_at: approval.requested_at,
          decided_at: approval.decided_at,
          approver_id: approval.approver_id,
          link: "/rules/releases",
        }
      : release
        ? {
            status: "not_requested",
            requested_at: null,
            decided_at: null,
            approver_id: null,
            link: "/rules/releases",
          }
        : null,
    experiment: {
      eligible,
      blocked_reason: blockedReason,
      ruleset_version: row.ruleset_version,
      cluster_id: clusterId,
      query_set_id: querySetId,
      pipeline,
      link: experimentLink,
    },
    links: {
      releases: "/rules/releases",
      clusters: clusterId ? `/cases/clusters/${clusterId}` : null,
      experiment: experimentLink,
    },
  };
  record.decision_context = decisionContext as unknown as Record<string, unknown>;
  return record;
}

export async function advanceAutopilotRun(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
  actorId: string,
  options: AdvanceAutopilotOptions = {},
): Promise<AutopilotRunRecord> {
  let row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  if (
    row.status === "completed" ||
    row.status === "cancelled" ||
    row.status === "dismissed" ||
    row.status === "model_brief_created" ||
    row.status === "experiment_created"
  ) {
    return serializeRun(row);
  }
  if (row.status === "waiting_gate" && !options.resetFailed) return serializeRun(row);
  if (row.status === "gate_passed" && !options.resetFailed) return serializeRun(row);
  if (row.status === "model_track_recommended" && !options.resetFailed) {
    return serializeRun(row);
  }
  if (row.status === "awaiting_adoption" && !options.resetFailed && !options.autoAdopt) {
    return serializeRun(row);
  }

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
    if (step.name === "adoption" && options.stopAtAdoption && !options.autoAdopt) {
      row = await updateRunRow(runtime, tenantId, runId, {
        status: "awaiting_adoption",
        current_step: "adoption",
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
        const sourceRef = safeJson<Record<string, unknown>>(row.source_ref_json, {});
        const clusterId =
          typeof sourceRef.cluster_id === "string" ? sourceRef.cluster_id : row.source_cluster_id;
        const sources = await buildSourcesFromSuggestion(
          runtime,
          tenantId,
          row.suggestion_id,
          clusterId,
        );
        if (sources.length === 0) throw new Error("no rules to validate");
        const blocklist = await getActiveBlocklistEnvelope(runtime, tenantId, row.project_id);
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
        const sourceRef = safeJson<Record<string, unknown>>(row.source_ref_json, {});
        const clusterId =
          typeof sourceRef.cluster_id === "string" ? sourceRef.cluster_id : row.source_cluster_id;
        const sources = await buildSourcesFromSuggestion(
          runtime,
          tenantId,
          row.suggestion_id,
          clusterId,
        );
        if (sources.length === 0) throw new Error("no rules to preview");
        const fallbackQuery =
          row.source_query ??
          (typeof sourceRef.query === "string" ? sourceRef.query : undefined) ??
          sources[0]?.match_pattern ??
          "";
        const snapshot = await buildSnapshotForRun(
          runtime,
          tenantId,
          row,
          sourceRef,
          sources,
          fallbackQuery,
        );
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
        const sourceRef = safeJson<Record<string, unknown>>(row.source_ref_json, {});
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
        const clusterId =
          typeof sourceRef.cluster_id === "string" ? sourceRef.cluster_id : row.source_cluster_id;
        const querySetId =
          typeof sourceRef.query_set_id === "string" && sourceRef.query_set_id.trim() !== ""
            ? sourceRef.query_set_id.trim()
            : isRecord(sourceRef.cluster_context) &&
                typeof sourceRef.cluster_context.query_set_id === "string" &&
                sourceRef.cluster_context.query_set_id.trim() !== ""
              ? sourceRef.cluster_context.query_set_id.trim()
              : undefined;
        const gateEnv = sourceRef.env === "staging" ? "staging" : "primary";
        const fallbackQuery =
          row.source_query ??
          (typeof sourceRef.query === "string" ? sourceRef.query : undefined) ??
          "";
        const gateQueries = previewQueriesForRun(sourceRef, row, fallbackQuery);
        const gateRequest: Record<string, unknown> = {
          idempotency_key: `autopilot-gate-${row.id}-${row.ruleset_version}`,
          mode: "fast_llm",
          env: gateEnv,
          top_k: 10,
          source_ref: {
            system: "rulepilot",
            ruleset_id: row.ruleset_id ?? "",
            ruleset_version: row.ruleset_version,
            ...(clusterId ? { cluster_ids: [clusterId] } : {}),
            ...(querySetId ? { query_set_id: querySetId } : {}),
          },
          ...(querySetId
            ? { query_set_id: querySetId }
            : {
                queries: gateQueries.map((query) => ({
                  query,
                  role: "target",
                  baseline_items: [],
                  candidate_items: [],
                })),
              }),
        };
        await requestGate(runtime, tenantId, row.ruleset_version, actorId, {
          projectId: row.project_id,
          gateRequest,
        });
        const afterGate = await getRunRow(runtime, tenantId, runId);
        if (afterGate && afterGate.status !== "waiting_gate") {
          return serializeRun(afterGate);
        }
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

async function resolveClusterContext(
  runtime: RulesRuntime,
  tenantId: string,
  projectId: string,
  input: StartAutopilotInput,
): Promise<Record<string, unknown> | null> {
  let providerContext: AutopilotClusterContext | null = null;
  const clusterId =
    input.source_cluster_id ??
    (isRecord(input.cluster_context) && typeof input.cluster_context.cluster_id === "string"
      ? input.cluster_context.cluster_id
      : undefined);
  if (clusterId && runtime.autopilotPorts?.getCluster) {
    providerContext = await runtime.autopilotPorts.getCluster(tenantId, projectId, clusterId);
  }
  const provided = isRecord(input.cluster_context) ? input.cluster_context : {};
  const merged: Record<string, unknown> = {
    ...(providerContext ? (providerContext as unknown as Record<string, unknown>) : {}),
    ...provided,
  };
  if (clusterId) merged.cluster_id = clusterId;
  if (input.query_set_id) merged.query_set_id = input.query_set_id;
  return Object.keys(merged).length > 0 ? merged : null;
}

function isLowRiskGuardedRun(row: RuleAutopilotRunRow): boolean {
  if (row.confidence_max < 0.7) return false;
  const warnings = safeJson<string[]>(row.warnings_json, []);
  return warnings.length === 0;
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
  if (existing) return enrichRun(runtime, tenantId, existing);

  let projectKey = input.project_id;
  if (!projectKey && input.ruleset_id) {
    const rs = await getRulesetRow(runtime, tenantId, input.ruleset_id);
    projectKey = rs.project_id;
  }
  const project = await resolveRulesProject(runtime.db, tenantId, projectKey);
  const actorId = input.actor_id ?? "system";
  const clusterContext = await resolveClusterContext(runtime, tenantId, project.id, input);
  const rootCauseCategory =
    clusterContext && typeof clusterContext.root_cause_category === "string"
      ? clusterContext.root_cause_category
      : null;
  const originalTrack = classifyTriageTrack(rootCauseCategory);
  const temporary =
    input.force_rule === true && originalTrack !== "rules";
  const effectiveTrack: AutopilotTriageTrack = temporary ? "rules" : originalTrack;
  const querySetId =
    input.query_set_id ??
    (clusterContext && typeof clusterContext.query_set_id === "string"
      ? clusterContext.query_set_id
      : undefined);
  let mode = input.mode;
  if (mode === undefined) {
    if (input.auto_adopt) {
      mode = (await getAutopilotSettingsRaw(runtime, tenantId, project.id)).mode;
    } else {
      mode = "suggest";
    }
  }
  if (!isAutopilotMode(mode)) {
    throw new RulesError(
      422,
      "invalid_params",
      "mode must be one of suggest, semi_auto, guarded_auto",
    );
  }
  const requestGate = input.request_gate !== false;
  const baseSource: Record<string, unknown> = {
    request_gate: requestGate,
    ...(clusterContext && typeof clusterContext.cluster_id === "string"
      ? { cluster_id: clusterContext.cluster_id }
      : input.source_cluster_id
        ? { cluster_id: input.source_cluster_id }
        : {}),
    ...(input.source_case_id ? { case_id: input.source_case_id } : {}),
    ...(input.query ? { query: input.query } : {}),
    ...(clusterContext ? { cluster_context: clusterContext } : {}),
    ...(querySetId ? { query_set_id: querySetId } : {}),
    mode,
    temporary,
    force_rule: input.force_rule === true,
    original_track: originalTrack,
  };

  const triageBase = {
    track: effectiveTrack,
    original_track: originalTrack,
    root_cause_category: rootCauseCategory,
    temporary,
    decision: "pending",
    reason:
      effectiveTrack === "model"
        ? "model_track_recommended"
        : effectiveTrack === "engineering"
          ? "engineering_track_recommended"
          : temporary
            ? "temporary_mitigation"
            : "rule_track",
  };

  if (effectiveTrack !== "rules") {
    const created = await createRunRow(runtime, {
      tenantId,
      projectId: project.id,
      rulesetId: input.ruleset_id ?? null,
      suggestionId: null,
      sourceRef: baseSource,
      idempotencyKey,
      createdBy: actorId,
      status: "model_track_recommended",
      currentStep: "triage",
      steps: initialSteps(),
      triageJson: JSON.stringify(triageBase),
    });
    return enrichRun(runtime, tenantId, created);
  }

  const rulesetId = await resolveRulesetId(runtime, tenantId, project.id, input.ruleset_id);
  let suggestionId = input.suggestion_id ?? null;
  let suggestionRecord: ReturnType<typeof serializeSuggestion> | null = null;
  if (!suggestionId) {
    suggestionRecord = await generateSuggestion(runtime, tenantId, {
      project_id: project.id,
      ...(clusterContext && typeof clusterContext.cluster_id === "string"
        ? { source_cluster_id: clusterContext.cluster_id }
        : input.source_cluster_id
          ? { source_cluster_id: input.source_cluster_id }
          : {}),
      ...(input.source_case_id ? { source_case_id: input.source_case_id } : {}),
      ...(input.query ? { query: input.query } : {}),
      ...(clusterContext ? { cluster_context: clusterContext } : {}),
      ...(input.anomalies ? { anomalies: input.anomalies } : {}),
      ruleset_id: rulesetId,
      idempotency_key: `run-suggestion:${idempotencyKey}`,
      actor_id: actorId,
      force_fallback: input.force_fallback === true || temporary,
      temporary,
      origin: "autopilot",
      enqueue_autopilot: true,
    });
    suggestionId = suggestionRecord.suggestion_id;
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
    suggestionRecord = serializeSuggestion(suggestionRow);
  }
  const sourceRef: Record<string, unknown> = {
    ...baseSource,
    ruleset_id: rulesetId,
    suggestion_id: suggestionId,
  };
  const created = await createRunRow(runtime, {
    tenantId,
    projectId: project.id,
    rulesetId,
    suggestionId,
    sourceRef,
    idempotencyKey,
    createdBy: actorId,
    status: "queued",
    currentStep: "queued",
    steps: initialSteps(),
    triageJson: JSON.stringify(triageBase),
    provider: suggestionRecord?.provider ?? "none",
    model: suggestionRecord?.model ?? "none",
    confidenceMax: suggestionRecord?.confidence_max ?? 0,
  });
  await advanceAutopilotRun(runtime, tenantId, created.id, actorId, {
    stopAtAdoption: mode === "suggest",
    autoAdopt: mode !== "suggest",
    forceGate: mode !== "suggest" && requestGate,
  });
  const latest = await getRunRow(runtime, tenantId, created.id);
  return enrichRun(runtime, tenantId, latest!);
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
  if (row.status === "waiting_gate") return enrichRun(runtime, tenantId, row);
  if (row.status === "completed") return enrichRun(runtime, tenantId, row);
  if (row.status === "cancelled") {
    throw new RulesError(409, "run_cancelled", "Cannot resume a cancelled run");
  }
  if (
    row.status === "awaiting_adoption" ||
    row.status === "gate_passed" ||
    row.status === "model_track_recommended" ||
    row.status === "model_brief_created"
  ) {
    return enrichRun(runtime, tenantId, row);
  }
  const source = safeJson<Record<string, unknown>>(row.source_ref_json, {});
  const updatedSource = { ...source, request_gate: options.forceGate === false ? false : true };
  await updateRunRow(runtime, tenantId, runId, {
    source_ref_json: JSON.stringify(updatedSource),
    status: "queued",
    error_json: null,
  });
  await advanceAutopilotRun(runtime, tenantId, runId, actorId, {
    resetFailed: true,
    stopAtAdoption: false,
    autoAdopt: true,
    forceGate: options.forceGate === true || updatedSource.request_gate === true,
  });
  const latest = await getRunRow(runtime, tenantId, runId);
  return enrichRun(runtime, tenantId, latest!);
}

export async function getAutopilotRun(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
): Promise<AutopilotRunRecord> {
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  return enrichRun(runtime, tenantId, row);
}

export async function listAutopilotRuns(
  runtime: RulesRuntime,
  tenantId: string,
  filters: { project_id?: string; ruleset_id?: string; status?: string; limit?: number } = {},
): Promise<AutopilotRunRecord[]> {
  const rows = await listRunRows(runtime, tenantId, filters);
  return Promise.all(rows.map((row) => enrichRun(runtime, tenantId, row)));
}

export async function cancelAutopilotRun(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
): Promise<AutopilotRunRecord> {
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  if (isTerminalRunStatus(row.status)) return enrichRun(runtime, tenantId, row);
  const updated = await updateRunRow(runtime, tenantId, runId, {
    status: "cancelled",
    current_step: "cancelled",
  });
  return enrichRun(runtime, tenantId, updated);
}

export interface CompleteAutopilotInput {
  note?: string;
  external_ref?: string;
  actor_id?: string;
}

export async function completeAutopilotRun(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
  input: CompleteAutopilotInput = {},
): Promise<AutopilotRunRecord> {
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  if (row.status === "completed") return enrichRun(runtime, tenantId, row);
  if (row.status !== "model_brief_created") {
    throw new RulesError(
      409,
      "invalid_transition",
      `Run must be model_brief_created to mark completed (current: ${row.status})`,
    );
  }
  let note: string | null = null;
  if (input.note !== undefined && input.note !== null) {
    if (typeof input.note !== "string") {
      throw new RulesError(422, "invalid_params", "note must be a string");
    }
    const trimmed = input.note.trim();
    if (trimmed.length > 1000) {
      throw new RulesError(422, "invalid_params", "note exceeds 1000 characters");
    }
    note = trimmed || null;
  }
  let externalRef: string | null = null;
  if (input.external_ref !== undefined && input.external_ref !== null) {
    if (typeof input.external_ref !== "string") {
      throw new RulesError(422, "invalid_params", "external_ref must be a string");
    }
    const trimmed = input.external_ref.trim();
    if (trimmed.length > 200) {
      throw new RulesError(422, "invalid_params", "external_ref exceeds 200 characters");
    }
    externalRef = trimmed || null;
  }
  const now = rulesNowIso(runtime);
  const actorId = input.actor_id ?? "system";
  const existingTriage = row.triage_json
    ? safeJson<Record<string, unknown>>(row.triage_json, {})
    : {};
  const source = safeJson<Record<string, unknown>>(row.source_ref_json, {});
  const clusterContext = isRecord(source.cluster_context) ? source.cluster_context : {};
  const clusterId =
    row.source_cluster_id ??
    (typeof source.cluster_id === "string"
      ? source.cluster_id
      : typeof clusterContext.cluster_id === "string"
        ? clusterContext.cluster_id
        : null);
  const track: AutopilotTriageTrack =
    existingTriage.track === "model" || existingTriage.track === "engineering"
      ? existingTriage.track
      : classifyTriageTrack(clusterContext.root_cause_category);
  const updated = await updateRunRow(runtime, tenantId, runId, {
    status: "completed",
    current_step: "completed",
    triage_json: JSON.stringify({
      ...existingTriage,
      decision: "completed",
      completion_source: "manual",
      completion_ref: externalRef,
      completion_note: note,
      completed_by: actorId,
      completed_at: now,
    }),
  });
  if (runtime.eventBus && clusterId) {
    const payload: AutopilotBriefCompletedEventPayload = {
      run_id: row.id,
      cluster_id: clusterId,
      track,
      completion_source: "manual",
      completed_by: actorId,
      completed_at: now,
      note,
      external_ref: externalRef,
    };
    await runtime.eventBus
      .publish({
        type: AUTOPILOT_BRIEF_COMPLETED_EVENT,
        tenantId,
        projectId: row.project_id,
        source: "rules",
        payload,
      })
      .catch(() => undefined);
  }
  return enrichRun(runtime, tenantId, updated);
}

export async function autoCompleteBriefRunsForClusters(
  runtime: RulesRuntime,
  tenantId: string,
  projectId: string | undefined,
  clusterIds: readonly string[],
  input: {
    completion_source: Exclude<AutopilotCompletionSource, "manual">;
    completion_ref?: string | null;
    completion_note?: string | null;
    completed_by?: string | null;
  },
): Promise<number> {
  const uniqueIds = [...new Set(clusterIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) return 0;
  const placeholders = uniqueIds.map(() => "?").join(", ");
  const params: unknown[] = [tenantId, ...uniqueIds];
  let projectClause = "";
  if (projectId) {
    projectClause = " AND project_id = ?";
    params.push(projectId);
  }
  const rows = await runtime.db.all<RuleAutopilotRunRow>(
    `SELECT * FROM rule_autopilot_runs
     WHERE tenant_id = ? AND kind = 'run' AND status = 'model_brief_created'
       AND source_cluster_id IN (${placeholders})${projectClause}`,
    params,
  );
  if (rows.length === 0) return 0;
  const now = rulesNowIso(runtime);
  for (const row of rows) {
    const existingTriage = row.triage_json
      ? safeJson<Record<string, unknown>>(row.triage_json, {})
      : {};
    await updateRunRow(runtime, tenantId, row.id, {
      status: "completed",
      current_step: "completed",
      triage_json: JSON.stringify({
        ...existingTriage,
        decision: "completed",
        completion_source: input.completion_source,
        completion_ref: input.completion_ref ?? null,
        completion_note: input.completion_note ?? null,
        completed_by: input.completed_by ?? "system",
        completed_at: now,
      }),
    });
  }
  return rows.length;
}

export interface AdoptAutopilotInput {
  ruleset_id?: string;
  accepted_indexes?: number[];
  request_gate?: boolean;
  actor_id?: string;
}

export async function adoptAutopilotRun(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
  input: AdoptAutopilotInput = {},
): Promise<AutopilotRunRecord> {
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  if (
    row.status === "waiting_gate" ||
    row.status === "version_created" ||
    row.status === "gate_passed" ||
    row.status === "experiment_created" ||
    row.status === "completed"
  ) {
    return enrichRun(runtime, tenantId, row);
  }
  if (row.status !== "awaiting_adoption") {
    throw new RulesError(
      409,
      "invalid_transition",
      `Run must be awaiting_adoption (current: ${row.status})`,
    );
  }
  if (!row.suggestion_id) {
    throw new RulesError(409, "suggestion_missing", "Run has no linked suggestion");
  }
  const suggestionRow = await runtime.db.get<RuleAutopilotRunRow>(
    "SELECT * FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'",
    [row.suggestion_id, tenantId],
  );
  if (!suggestionRow) throw new RulesError(404, "suggestion_not_found", "Suggestion not found");
  const suggestion = serializeSuggestion(suggestionRow);
  const rulesetId = input.ruleset_id ?? row.ruleset_id ?? suggestion.ruleset_id ?? undefined;
  const resolvedRulesetId = await resolveRulesetId(
    runtime,
    tenantId,
    row.project_id,
    rulesetId,
  );
  const actorId = input.actor_id ?? "system";
  await acceptSuggestion(runtime, tenantId, row.suggestion_id, {
    ruleset_id: resolvedRulesetId,
    ...(input.accepted_indexes && input.accepted_indexes.length > 0
      ? { accepted_indexes: input.accepted_indexes }
      : {}),
    actor_id: actorId,
  });
  const source = safeJson<Record<string, unknown>>(row.source_ref_json, {});
  const requestGate = input.request_gate !== false;
  const now = rulesNowIso(runtime);
  await updateRunRow(runtime, tenantId, runId, {
    ruleset_id: resolvedRulesetId,
    source_ref_json: JSON.stringify({
      ...source,
      ruleset_id: resolvedRulesetId,
      request_gate: requestGate,
    }),
    status: "queued",
    error_json: null,
    triage_json: mergeTriage(row, {
      decision: requestGate ? "adopt_auto_gate" : "adopt",
      decided_by: actorId,
      decided_at: now,
    }),
  });
  await advanceAutopilotRun(runtime, tenantId, runId, actorId, {
    resetFailed: true,
    stopAtAdoption: false,
    autoAdopt: true,
    forceGate: requestGate,
  });
  const latest = await getRunRow(runtime, tenantId, runId);
  return enrichRun(runtime, tenantId, latest!);
}

export interface TuneRulePatch {
  index: number;
  enabled?: boolean;
  priority?: number;
  match?: { mode?: string; pattern?: string };
  payload?: Record<string, unknown>;
}

export async function tuneAutopilotRun(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
  input: { rules: TuneRulePatch[]; actor_id?: string },
): Promise<AutopilotRunRecord> {
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  if (row.status !== "awaiting_adoption") {
    throw new RulesError(
      409,
      "invalid_transition",
      `Run must be awaiting_adoption (current: ${row.status})`,
    );
  }
  if (!row.suggestion_id) {
    throw new RulesError(409, "suggestion_missing", "Run has no linked suggestion");
  }
  if (!Array.isArray(input.rules)) {
    throw new RulesError(422, "invalid_params", "rules must be an array");
  }
  const suggestionRow = await runtime.db.get<RuleAutopilotRunRow>(
    "SELECT * FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'",
    [row.suggestion_id, tenantId],
  );
  if (!suggestionRow) throw new RulesError(404, "suggestion_not_found", "Suggestion not found");
  const suggestion = serializeSuggestion(suggestionRow);
  const byIndex = new Map(suggestion.rules.map((rule) => [rule.index, rule]));
  const patchByIndex = new Map<number, TuneRulePatch>();
  for (const patch of input.rules) {
    if (!isRecord(patch) || typeof patch.index !== "number" || !byIndex.has(patch.index)) {
      throw new RulesError(422, "invalid_params", "tune references an unknown rule index");
    }
    patchByIndex.set(patch.index, patch);
  }
  const tuned: StoredRule[] = [];
  for (const existing of suggestion.rules) {
    const patch = patchByIndex.get(existing.index);
    if (patch?.enabled === false) continue;
    const mergedStored: StoredRule = patch
      ? {
          ...existing,
          priority:
            typeof patch.priority === "number" && Number.isFinite(patch.priority)
              ? patch.priority
              : existing.priority,
          match: {
            mode:
              patch.match && typeof patch.match.mode === "string"
                ? (patch.match.mode as StoredRule["match"]["mode"])
                : existing.match.mode,
            pattern:
              patch.match && typeof patch.match.pattern === "string"
                ? patch.match.pattern
                : existing.match.pattern,
          },
          payload: patch.payload ? patch.payload : existing.payload,
        }
      : existing;
    let parsed;
    try {
      parsed = parseRuleInput(
        toRuleInputFromStored(mergedStored, suggestion.source_cluster_id),
      );
    } catch (error) {
      throw new RulesError(
        422,
        "invalid_params",
        error instanceof Error ? error.message : "invalid rule",
      );
    }
    tuned.push({
      ...mergedStored,
      index: tuned.length,
      type: parsed.type,
      match: parsed.match,
      priority: parsed.priority,
      payload: parsed.payload as StoredRule["payload"],
    });
  }
  if (tuned.length === 0) {
    throw new RulesError(422, "invalid_params", "At least one enabled rule is required");
  }
  const sourceRef = safeJson<Record<string, unknown>>(row.source_ref_json, {});
  const clusterId =
    typeof sourceRef.cluster_id === "string" ? sourceRef.cluster_id : row.source_cluster_id;
  const sources: RuleSource[] = tuned.map((rule) => {
    const parsed = parseRuleInput(toRuleInputFromStored(rule, clusterId));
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
  const blocklist = await getActiveBlocklistEnvelope(runtime, tenantId, row.project_id);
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
    throw new RulesError(
      409,
      "blocking_conflicts",
      "Tuned rules introduce blocking conflicts",
      conflicts,
    );
  }
  const now = rulesNowIso(runtime);
  await runtime.db.run(
    `UPDATE rule_autopilot_runs SET rules_json = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'`,
    [JSON.stringify(tuned), now, row.suggestion_id, tenantId],
  );
  const fallbackQuery =
    row.source_query ??
    (typeof sourceRef.query === "string" ? sourceRef.query : undefined) ??
    sources[0]?.match_pattern ??
    "";
  const snapshot = await buildSnapshotForRun(
    runtime,
    tenantId,
    row,
    sourceRef,
    sources,
    fallbackQuery,
  );
  const updated = await updateRunRow(runtime, tenantId, runId, {
    preview_snapshot_json: JSON.stringify(snapshot),
    triage_json: mergeTriage(row, {
      decision: "tune",
      decided_by: input.actor_id ?? "system",
      decided_at: now,
    }),
  });
  return enrichRun(runtime, tenantId, updated);
}

export async function dismissAutopilotRun(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
  input: { reason?: string; actor_id?: string },
): Promise<AutopilotRunRecord> {
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) {
    throw new RulesError(422, "invalid_params", "A dismissal reason is required");
  }
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  if (row.status === "dismissed") return enrichRun(runtime, tenantId, row);
  if (
    ![
      "awaiting_adoption",
      "gate_passed",
      "model_track_recommended",
    ].includes(row.status)
  ) {
    throw new RulesError(
      409,
      "invalid_transition",
      `Run cannot be dismissed from ${row.status}`,
    );
  }
  const now = rulesNowIso(runtime);
  const updated = await updateRunRow(runtime, tenantId, runId, {
    status: "dismissed",
    current_step: "dismissed",
    triage_json: mergeTriage(row, {
      decision: "dismissed",
      decision_note: reason,
      decided_by: input.actor_id ?? "system",
      decided_at: now,
    }),
  });
  if (row.suggestion_id) {
    await runtime.db.run(
      `UPDATE rule_autopilot_runs SET status = 'dismissed', updated_at = ?
       WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'
         AND status NOT IN ('accepted', 'dismissed', 'failed')`,
      [now, row.suggestion_id, tenantId],
    );
  }
  return enrichRun(runtime, tenantId, updated);
}

interface ReleaseRowLike extends RuleReleaseRow {}

async function ensureReleaseApproval(
  runtime: RulesRuntime,
  tenantId: string,
  release: ReleaseRowLike,
  actorId: string,
): Promise<RuleApprovalRow> {
  const now = rulesNowIso(runtime);
  if (release.status === "draft" || release.status === "pending_gate") {
    await runtime.db.run(
      `UPDATE rule_releases
       SET status = 'pending_approval',
           approval_requested_by = COALESCE(approval_requested_by, ?)
       WHERE tenant_id = ? AND ruleset_version = ?`,
      [actorId, tenantId, release.ruleset_version],
    );
  }
  let approval = await runtime.db.get<RuleApprovalRow>(
    "SELECT * FROM rule_approvals WHERE tenant_id = ? AND ruleset_version = ?",
    [tenantId, release.ruleset_version],
  );
  if (!approval) {
    const id = randomId("apr");
    await runtime.db.run(
      `INSERT INTO rule_approvals (
         id, tenant_id, project_id, ruleset_id, ruleset_version, status, requested_by,
         requested_at, approver_id, decided_at, comment
       ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL, NULL)`,
      [
        id,
        tenantId,
        release.project_id,
        release.ruleset_id,
        release.ruleset_version,
        release.approval_requested_by ?? actorId,
        now,
      ],
    );
    approval = await runtime.db.get<RuleApprovalRow>(
      "SELECT * FROM rule_approvals WHERE id = ?",
      [id],
    );
  }
  return approval!;
}

export async function submitAutopilotApproval(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
  input: { actor_id?: string } = {},
): Promise<{
  run: AutopilotRunRecord;
  release: {
    ruleset_version: string;
    status: string;
    gate_verdict: string | null;
    gate_run_id: string | null;
  } | null;
  approval: RuleApprovalRow | null;
  links: { releases: string };
}> {
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  if (row.status !== "gate_passed") {
    throw new RulesError(
      409,
      "invalid_transition",
      `Run must be gate_passed (current: ${row.status})`,
    );
  }
  if (!row.ruleset_version) {
    throw new RulesError(409, "version_missing", "Run has no ruleset version");
  }
  const release = await runtime.db.get<ReleaseRowLike>(
    "SELECT * FROM rule_releases WHERE tenant_id = ? AND ruleset_version = ?",
    [tenantId, row.ruleset_version],
  );
  if (!release) throw new RulesError(404, "release_not_found", "Release not found");
  const actorId = input.actor_id ?? "system";
  const approval = await ensureReleaseApproval(runtime, tenantId, release, actorId);
  const now = rulesNowIso(runtime);
  const existingTriage = row.triage_json
    ? safeJson<Record<string, unknown>>(row.triage_json, {})
    : {};
  const updatedRow = await updateRunRow(runtime, tenantId, runId, {
    triage_json: JSON.stringify({
      ...existingTriage,
      decision: "submit_approval",
      approval_submitted_at:
        existingTriage.approval_submitted_at ?? now,
      approval_submitted_by:
        existingTriage.approval_submitted_by ?? actorId,
    }),
  });
  const latestRelease = await runtime.db.get<ReleaseRowLike>(
    "SELECT * FROM rule_releases WHERE tenant_id = ? AND ruleset_version = ?",
    [tenantId, row.ruleset_version],
  );
  return {
    run: await enrichRun(runtime, tenantId, updatedRow),
    release: latestRelease
      ? {
          ruleset_version: latestRelease.ruleset_version,
          status: latestRelease.status,
          gate_verdict: latestRelease.gate_verdict,
          gate_run_id: latestRelease.gate_run_id,
        }
      : null,
    approval,
    links: { releases: "/rules/releases" },
  };
}

export async function linkAutopilotExperiment(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
  input: { experiment_id?: string; project_id?: string; actor_id?: string },
): Promise<AutopilotRunRecord> {
  const experimentId =
    typeof input.experiment_id === "string" ? input.experiment_id.trim() : "";
  if (!experimentId) {
    throw new RulesError(422, "invalid_params", "experiment_id is required");
  }
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  if (input.project_id && input.project_id !== row.project_id) {
    throw new RulesError(
      400,
      "cross_project_operation_forbidden",
      "Experiment project must match run project",
    );
  }
  if (row.experiment_id === experimentId && row.status === "experiment_created") {
    return enrichRun(runtime, tenantId, row);
  }
  if (runtime.autopilotPorts?.validateExperiment) {
    const valid = await runtime.autopilotPorts.validateExperiment(
      tenantId,
      row.project_id,
      experimentId,
    );
    if (!valid) {
      throw new RulesError(404, "experiment_not_found", "Experiment not found");
    }
  }
  const now = rulesNowIso(runtime);
  const updated = await updateRunRow(runtime, tenantId, runId, {
    experiment_id: experimentId,
    status: "experiment_created",
    current_step: "experiment",
    triage_json: mergeTriage(row, {
      decision: "experiment_created",
      experiment_linked_at: now,
      decided_by: input.actor_id ?? "system",
      decided_at: now,
    }),
  });
  return enrichRun(runtime, tenantId, updated);
}

export async function applyGateToAutopilotRuns(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  verdict: string,
  gateRunId: string,
  errorInfo?: { code?: string; message?: string },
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
      const source = safeJson<Record<string, unknown>>(row.source_ref_json, {});
      const guardedAuto = source.mode === "guarded_auto";
      const triagePatch =
        guardedAuto && isLowRiskGuardedRun(row)
          ? {
              decision: "submit_approval",
              approval_submitted_at: now,
              approval_submitted_by: "autopilot",
              approval_mode: "guarded_auto_low_risk",
            }
          : {};
      await updateRunRow(runtime, tenantId, row.id, {
        status: "gate_passed",
        current_step: "gate",
        steps_json: JSON.stringify(steps),
        gate_run_id: gateRunId,
        error_json: null,
        ...(Object.keys(triagePatch).length > 0
          ? { triage_json: mergeTriage(row, triagePatch) }
          : {}),
      });
    } else if (verdict === "fail" || verdict === "inconclusive") {
      const code =
        errorInfo?.code ||
        (verdict === "inconclusive" ? "gate_inconclusive" : "gate_failed");
      const message =
        errorInfo?.message ||
        (verdict === "inconclusive"
          ? "Offline gate could not reach a verdict"
          : "Offline gate failed");
      steps = finishStep(steps, "gate", "failed", now, {
        errorCode: code,
        errorMessage: message,
      });
      await updateRunRow(runtime, tenantId, row.id, {
        status: "gate_failed",
        current_step: "gate",
        steps_json: JSON.stringify(steps),
        gate_run_id: gateRunId || row.gate_run_id,
        error_json: JSON.stringify({ code, message }),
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
