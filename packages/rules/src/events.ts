import type { VerquaEventEnvelope } from "@verqua/platform";
import { generateSuggestion } from "./ai/suggest.js";
import {
  applyExperimentConcluded,
  applyGateCompleted,
} from "./releases.js";
import { applyExperimentConcludedToPipeline } from "./pipelines.js";
import { applyGateToAutopilotRuns, startAutopilot } from "./autopilot/pipeline.js";
import { isRecord, type RulesRuntime } from "./model.js";

function firstRepresentativeCaseId(payload: Record<string, unknown>): string | undefined {
  const reps = payload.representative_queries;
  if (Array.isArray(reps)) {
    for (const entry of reps) {
      if (isRecord(entry) && typeof entry.case_id === "string" && entry.case_id.trim()) {
        return entry.case_id.trim();
      }
    }
  }
  if (Array.isArray(payload.case_ids)) {
    for (const entry of payload.case_ids) {
      if (typeof entry === "string" && entry.trim()) return entry.trim();
    }
  }
  if (typeof payload.case_id === "string" && payload.case_id.trim()) {
    return payload.case_id.trim();
  }
  return undefined;
}

function firstRepresentativeQuery(payload: Record<string, unknown>): string | undefined {
  const reps = payload.representative_queries;
  if (Array.isArray(reps)) {
    for (const entry of reps) {
      if (isRecord(entry) && typeof entry.query === "string" && entry.query.trim()) {
        return entry.query.trim();
      }
    }
  }
  if (typeof payload.query === "string" && payload.query.trim()) {
    return payload.query.trim();
  }
  return undefined;
}

export async function handleClusterHandoff(
  runtime: RulesRuntime,
  event: VerquaEventEnvelope<unknown>,
): Promise<void> {
  if (!isRecord(event.payload)) return;
  const payload = event.payload;
  const clusterId =
    typeof payload.cluster_id === "string" ? payload.cluster_id : undefined;
  if (!clusterId) return;
  const query = firstRepresentativeQuery(payload);
  const caseId = firstRepresentativeCaseId(payload);
  const anomalies = [
    ...(typeof payload.title === "string" ? [payload.title] : []),
    ...(typeof payload.recommendation === "string" ? [payload.recommendation] : []),
    ...(typeof payload.root_cause_summary === "string" ? [payload.root_cause_summary] : []),
  ];
  const suggestion = await generateSuggestion(runtime, event.tenantId, {
    ...(event.projectId ? { project_id: event.projectId } : {}),
    source_cluster_id: clusterId,
    ...(caseId ? { source_case_id: caseId } : {}),
    ...(query ? { query } : {}),
    cluster_context: payload,
    anomalies,
    idempotency_key: `handoff:${clusterId}:${event.id}`,
    actor_id: typeof payload.triggered_by === "string" ? payload.triggered_by : "system",
  });
  try {
    await startAutopilot(runtime, event.tenantId, {
      ...(event.projectId ? { project_id: event.projectId } : {}),
      suggestion_id: suggestion.suggestion_id,
      source_cluster_id: clusterId,
      ...(caseId ? { source_case_id: caseId } : {}),
      ...(query ? { query } : {}),
      cluster_context: payload,
      mode: "suggest",
      idempotency_key: `handoff-run:${clusterId}:${event.id}`,
      actor_id: typeof payload.triggered_by === "string" ? payload.triggered_by : "system",
    });
  } catch {
    // Handoff still leaves the suggestion reviewable if run creation fails.
  }
}

export async function handleEvalGateCompleted(
  runtime: RulesRuntime,
  event: VerquaEventEnvelope<unknown>,
): Promise<{
  release: ReturnType<typeof applyGateCompleted> extends Promise<infer T>
    ? T extends { release: infer R }
      ? R
      : never
    : never;
  verdict: string | null;
  auto_admitted?: boolean;
  event_id?: string;
}> {
  if (!isRecord(event.payload)) return { release: null, verdict: null };
  const result = await applyGateCompleted(runtime, event);
  const version =
    result.release?.ruleset_version ??
    (typeof event.payload.ruleset_version === "string"
      ? event.payload.ruleset_version
      : isRecord(event.payload.source_ref) &&
          typeof event.payload.source_ref.ruleset_version === "string"
        ? event.payload.source_ref.ruleset_version
        : undefined);
  if (version && result.verdict) {
    const gateRunId =
      typeof event.payload.gate_run_id === "string" ? event.payload.gate_run_id : "";
    await applyGateToAutopilotRuns(
      runtime,
      event.tenantId,
      version,
      result.verdict,
      gateRunId,
    );
  }
  return result;
}

export async function handleExperimentConcludedEvent(
  runtime: RulesRuntime,
  event: VerquaEventEnvelope<unknown>,
): Promise<void> {
  await applyExperimentConcluded(runtime, event);
  await applyExperimentConcludedToPipeline(runtime, event);
}
