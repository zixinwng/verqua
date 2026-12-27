import { RulesError } from "../errors.js";
import {
  resolveRulesProject,
  type AutopilotClusterContext,
  type RulesRuntime,
} from "../model.js";
import { startAutopilot } from "./pipeline.js";
import type { AutopilotRunRecord } from "./store.js";
import {
  getAutopilotSettingsRaw,
  recordAutopilotPatrol,
} from "./settings.js";

const IN_FLIGHT_STATUSES = [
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
] as const;

const ACTIVE_CLUSTER_STATUSES = new Set(["open", "attributed", "fixing"]);

export interface PatrolSummary {
  scanned: number;
  created: number;
  skipped_existing: number;
  skipped_needs_attribution: number;
  by_track: { rules: number; model: number; engineering: number };
  run_ids: string[];
}

export interface PatrolResult {
  project_id: string;
  mode: string;
  last_patrol_at: string;
  summary: PatrolSummary;
  runs: AutopilotRunRecord[];
}

export async function patrolAutopilot(
  runtime: RulesRuntime,
  tenantId: string,
  input: { project_id?: string; cluster_ids?: string[]; actor_id?: string },
): Promise<PatrolResult> {
  const project = await resolveRulesProject(runtime.db, tenantId, input.project_id);
  const settings = await getAutopilotSettingsRaw(runtime, tenantId, project.id);
  let clusters: AutopilotClusterContext[] = [];
  if (input.cluster_ids && input.cluster_ids.length > 0) {
    if (!runtime.autopilotPorts?.getCluster) {
      throw new RulesError(
        503,
        "autopilot_ports_unavailable",
        "Autopilot cluster context provider is not configured",
      );
    }
    const uniqueIds = [...new Set(input.cluster_ids.filter((id) => typeof id === "string" && id.trim()))];
    for (const clusterId of uniqueIds) {
      const cluster = await runtime.autopilotPorts.getCluster(tenantId, project.id, clusterId);
      if (!cluster) {
        throw new RulesError(
          400,
          "cross_project_operation_forbidden",
          `Cluster ${clusterId} does not belong to this project`,
        );
      }
      clusters.push(cluster);
    }
  } else {
    if (!runtime.autopilotPorts?.listActiveClusters) {
      throw new RulesError(
        503,
        "autopilot_ports_unavailable",
        "Autopilot cluster context provider is not configured",
      );
    }
    clusters = await runtime.autopilotPorts.listActiveClusters(tenantId, project.id);
  }
  clusters = clusters.filter(
    (cluster) => !cluster.status || ACTIVE_CLUSTER_STATUSES.has(cluster.status),
  );

  const existingRows = await runtime.db.all<{ source_cluster_id: string | null }>(
    `SELECT source_cluster_id FROM rule_autopilot_runs
     WHERE tenant_id = ? AND project_id = ? AND kind = 'run'
       AND source_cluster_id IS NOT NULL
       AND status IN (${IN_FLIGHT_STATUSES.map(() => "?").join(", ")})`,
    [tenantId, project.id, ...IN_FLIGHT_STATUSES],
  );
  const existingClusters = new Set(
    existingRows
      .map((row) => row.source_cluster_id)
      .filter((value): value is string => typeof value === "string" && value.length > 0),
  );

  const summary: PatrolSummary = {
    scanned: clusters.length,
    created: 0,
    skipped_existing: 0,
    skipped_needs_attribution: 0,
    by_track: { rules: 0, model: 0, engineering: 0 },
    run_ids: [],
  };
  const runs: AutopilotRunRecord[] = [];
  const actorId = input.actor_id ?? "system";
  for (const cluster of clusters) {
    if (existingClusters.has(cluster.cluster_id)) {
      summary.skipped_existing += 1;
      continue;
    }
    const category =
      typeof cluster.root_cause_category === "string" && cluster.root_cause_category.trim()
        ? cluster.root_cause_category.trim()
        : null;
    if (!category) {
      summary.skipped_needs_attribution += 1;
      continue;
    }
    const track =
      category === "ranking" || category === "recall"
        ? "model"
        : category === "data" || category === "frontend"
          ? "engineering"
          : "rules";
    const run = await startAutopilot(runtime, tenantId, {
      project_id: project.id,
      source_cluster_id: cluster.cluster_id,
      cluster_context: cluster as unknown as Record<string, unknown>,
      ...(cluster.query_set_id ? { query_set_id: cluster.query_set_id } : {}),
      source_case_id:
        cluster.representative_queries?.find((entry) => typeof entry.case_id === "string")
          ?.case_id ?? undefined,
      query:
        cluster.representative_queries?.find((entry) => typeof entry.query === "string")
          ?.query ?? undefined,
      mode: settings.mode,
      actor_id: actorId,
    });
    summary.created += 1;
    summary.by_track[track] += 1;
    summary.run_ids.push(run.run_id);
    runs.push(run);
    existingClusters.add(cluster.cluster_id);
  }
  const updatedSettings = await recordAutopilotPatrol(
    runtime,
    tenantId,
    project.id,
    summary as unknown as Record<string, unknown>,
    actorId,
  );
  return {
    project_id: project.id,
    mode: updatedSettings.mode,
    last_patrol_at: updatedSettings.last_patrol_at ?? new Date().toISOString(),
    summary,
    runs,
  };
}

export async function getAutopilotInboxCounts(
  runtime: RulesRuntime,
  tenantId: string,
  projectId?: string,
): Promise<{
  decision_runs: number;
  awaiting_adoption: number;
  gate_passed: number;
  model_track_recommended: number;
  pending_suggestions: number;
}> {
  const clauses = ["tenant_id = ?", "kind = 'run'", "status IN ('awaiting_adoption','gate_passed','model_track_recommended')"];
  const params: unknown[] = [tenantId];
  if (projectId) {
    clauses.push("project_id = ?");
    params.push(projectId);
  }
  const runRows = await runtime.db.all<{ status: string }>(
    `SELECT status FROM rule_autopilot_runs WHERE ${clauses.join(" AND ")}`,
    params,
  );
  const suggestionClauses = [
    "tenant_id = ?",
    "kind = 'suggestion'",
    "status NOT IN ('accepted','dismissed','failed')",
  ];
  const suggestionParams: unknown[] = [tenantId];
  if (projectId) {
    suggestionClauses.push("project_id = ?");
    suggestionParams.push(projectId);
  }
  const suggestionRow = await runtime.db.get<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM rule_autopilot_runs WHERE ${suggestionClauses.join(" AND ")}`,
    suggestionParams,
  );
  return {
    decision_runs: runRows.length,
    awaiting_adoption: runRows.filter((row) => row.status === "awaiting_adoption").length,
    gate_passed: runRows.filter((row) => row.status === "gate_passed").length,
    model_track_recommended: runRows.filter((row) => row.status === "model_track_recommended").length,
    pending_suggestions: Number(suggestionRow?.total ?? 0),
  };
}
