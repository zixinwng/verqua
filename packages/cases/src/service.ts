import { randomId } from "@verqua/platform";
import { ingestBadcases, importCases, type ImportResult } from "./ingest.js";
import { importCasesFromEval, type EvalImportResult } from "./import-eval.js";
import {
  getCasesOverview,
  type CasesOverviewOptions,
  type CasesOverviewResult,
} from "./overview.js";
import { organizeCases, type OrganizeClustersInput, type OrganizeClustersResult } from "./organize.js";
import {
  attributeCluster,
  handoffCluster,
  type ClusterAttributionResult,
  type ClusterHandoffPayload,
} from "./attribution.js";
import {
  getCluster,
  getClusterRow,
  listClusters,
  mergeClusters,
  reclusterCluster,
  splitCluster,
  type ClusterListFilters,
} from "./clustering.js";
import {
  handleAutopilotTriageBrief,
  handleEvalRoundCompleted,
  handleExperimentConcluded,
  handleRulesetEvent,
} from "./events.js";
import {
  getCasesLoopFunnel,
  type CasesLoopFunnel,
} from "./funnel.js";
import { AUTOPILOT_TRIAGE_BRIEF_EVENT } from "@verqua/shared";
import {
  inClause,
  runtimeNow,
  serializeCase,
  type CasesActor,
  type CasesRuntime,
  type CaseDto,
  type CaseHistoryEventRow,
  type CaseItemRow,
  type ClusterDto,
  type IngestBatchResult,
} from "./model.js";
import {
  autoDiagnoseBadcase,
  type AutoDiagnoseResult,
  type CaseAutoDiagnoser,
} from "./auto-diagnose.js";
import { CasesError } from "./errors.js";

export interface CasesRouteDeps extends CasesRuntime {
  sessionSecret: string;
  autoDiagnosis?: CaseAutoDiagnoser;
  metricsReader?: CasesOverviewOptions["metricsReader"];
}

export interface CasesServiceDeps extends CasesRuntime {}

export class CasesService {
  readonly runtime: CasesRuntime;
  private readonly unsubscribers: Array<() => void> = [];
  private started = false;

  constructor(deps: CasesServiceDeps) {
    this.runtime = deps;
    this.start();
  }

  start(): void {
    if (this.started || !this.runtime.eventBus) return;
    this.started = true;
    const bus = this.runtime.eventBus;
    this.unsubscribers.push(
      bus.on(
        "eval.round.completed",
        (event) => handleEvalRoundCompleted(this.runtime, event).catch(() => undefined),
        "cases",
      ),
      bus.on(
        "rules.ruleset.published",
        (event) => handleRulesetEvent(this.runtime, event).catch(() => undefined),
        "cases",
      ),
      bus.on(
        "rules.ruleset.rolled_back",
        (event) => handleRulesetEvent(this.runtime, event).catch(() => undefined),
        "cases",
      ),
      bus.on(
        "experiments.concluded",
        (event) => handleExperimentConcluded(this.runtime, event).catch(() => undefined),
        "cases",
      ),
      bus.on(
        AUTOPILOT_TRIAGE_BRIEF_EVENT,
        (event) => handleAutopilotTriageBrief(this.runtime, event).catch(() => undefined),
        "cases",
      ),
    );
  }

  stop(): void {
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    this.started = false;
  }

  ingestBadcases(
    tenantId: string,
    raw: unknown,
    actor: CasesActor = { type: "system", id: "ingest" },
  ): Promise<IngestBatchResult> {
    return ingestBadcases(this.runtime, tenantId, raw, actor);
  }

  importCases(
    tenantId: string,
    raw: unknown,
    actor: CasesActor = { type: "system", id: "import" },
  ): Promise<ImportResult> {
    return importCases(this.runtime, tenantId, raw, actor);
  }

  importFromEval(
    tenantId: string,
    raw: unknown,
    actor: CasesActor = { type: "system", id: "eval_import" },
  ): Promise<EvalImportResult> {
    return importCasesFromEval(this.runtime, tenantId, raw, actor);
  }

  organizeClusters(
    tenantId: string,
    input: OrganizeClustersInput = {},
  ): Promise<OrganizeClustersResult> {
    return organizeCases(this.runtime, tenantId, input);
  }

  autoDiagnoseBadcase(
    diagnoser: CaseAutoDiagnoser,
    input: {
      tenantId: string;
      projectKey?: string;
      query: string;
      env?: "primary" | "staging";
      actor?: CasesActor;
    },
  ): Promise<AutoDiagnoseResult> {
    return autoDiagnoseBadcase(this.runtime, diagnoser, input);
  }

  getOverview(
    tenantId: string,
    projectId: string,
    options: CasesOverviewOptions = {},
  ): Promise<CasesOverviewResult> {
    return getCasesOverview(this.runtime, tenantId, projectId, options);
  }

  listCases(
    tenantId: string,
    filters: {
      project_id?: string;
      status?: string;
      cluster_id?: string;
      query_hash?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<CaseDto[]> {
    const clauses = ["tenant_id = ?"];
    const params: unknown[] = [tenantId];
    if (filters.project_id) {
      clauses.push("project_id = ?");
      params.push(filters.project_id);
    }
    if (filters.status) {
      const statuses = filters.status.split(",").map((value) => value.trim()).filter(Boolean);
      if (statuses.length > 0) {
        clauses.push(`status IN (${inClause(statuses.length)})`);
        params.push(...statuses);
      }
    }
    if (filters.cluster_id) {
      clauses.push("cluster_id = ?");
      params.push(filters.cluster_id);
    }
    if (filters.query_hash) {
      clauses.push("query_hash = ?");
      params.push(filters.query_hash);
    }
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    const offset = Math.max(filters.offset ?? 0, 0);
    params.push(limit, offset);
    return this.runtime.db
      .all<CaseItemRow>(
        `SELECT * FROM case_items
         WHERE ${clauses.join(" AND ")}
         ORDER BY affected_pv DESC, created_at DESC, id ASC
         LIMIT ? OFFSET ?`,
        params,
      )
      .then((rows) => rows.map(serializeCase));
  }

  async getCase(tenantId: string, caseId: string): Promise<CaseDto> {
    const row = await this.runtime.db.get<CaseItemRow>(
      "SELECT * FROM case_items WHERE id = ? AND tenant_id = ?",
      [caseId, tenantId],
    );
    if (!row) throw new CasesError(404, "not_found", "Case not found");
    return serializeCase(row);
  }

  async listClusterEvents(
    tenantId: string,
    clusterId: string,
  ): Promise<
    Array<{
      id: string;
      actor_type: string;
      actor_id: string | null;
      kind: string;
      from_status: string | null;
      to_status: string | null;
      payload: unknown;
      created_at: string;
    }>
  > {
    await getClusterRow(this.runtime, tenantId, clusterId);
    const rows = await this.runtime.db.all<CaseHistoryEventRow>(
      `SELECT * FROM case_history_events
       WHERE tenant_id = ? AND cluster_id = ?
       ORDER BY created_at DESC, id DESC LIMIT 100`,
      [tenantId, clusterId],
    );
    return rows.map((row) => ({
      id: row.id,
      actor_type: row.actor_type,
      actor_id: row.actor_id,
      kind: row.kind,
      from_status: row.from_status,
      to_status: row.to_status,
      payload: row.payload_json ? JSON.parse(row.payload_json) : null,
      created_at: row.created_at,
    }));
  }

  listClusters(tenantId: string, filters: ClusterListFilters = {}): Promise<ClusterDto[]> {
    return listClusters(this.runtime, tenantId, filters);
  }

  getLoopFunnel(
    tenantId: string,
    projectId: string,
    options: { days?: number; now?: Date } = {},
  ): Promise<CasesLoopFunnel> {
    return getCasesLoopFunnel(this.runtime, tenantId, projectId, options);
  }

  getCluster(tenantId: string, clusterId: string): Promise<ClusterDto> {
    return getCluster(this.runtime, tenantId, clusterId);
  }

  mergeClusters(
    tenantId: string,
    input: { cluster_ids: string[]; target_cluster_id?: string },
  ) {
    return mergeClusters(this.runtime, tenantId, input);
  }

  splitCluster(
    tenantId: string,
    input: { cluster_id: string; case_ids: string[]; target_cluster_id?: string; title?: string },
  ) {
    return splitCluster(this.runtime, tenantId, input);
  }

  reclusterCluster(tenantId: string, clusterId: string) {
    return reclusterCluster(this.runtime, tenantId, clusterId);
  }

  attributeCluster(
    tenantId: string,
    clusterId: string,
    options: { forceRule?: boolean } = {},
  ): Promise<ClusterAttributionResult> {
    return attributeCluster(this.runtime, tenantId, clusterId, options);
  }

  handoffCluster(
    tenantId: string,
    clusterId: string,
    actor: CasesActor = { type: "system", id: "cases" },
  ): Promise<{
    cluster_id: string;
    payload: ClusterHandoffPayload;
    published: boolean;
    event_id?: string;
  }> {
    return handoffCluster(this.runtime, tenantId, clusterId, actor);
  }

  async updateClusterStatus(
    tenantId: string,
    clusterId: string,
    status: string,
  ): Promise<ClusterDto> {
    const row = await getClusterRow(this.runtime, tenantId, clusterId);
    if (row.status === status) return getCluster(this.runtime, tenantId, clusterId);
    const now = runtimeNow(this.runtime);
    await this.runtime.db.run(
      "UPDATE case_clusters SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [status, now, clusterId, tenantId],
    );
    await this.runtime.db.run(
      `INSERT INTO case_history_events
        (id, tenant_id, project_id, case_id, cluster_id, actor_type, actor_id, kind, from_status, to_status, payload_json, created_at)
       VALUES (?, ?, ?, NULL, ?, 'system', NULL, 'transition', ?, ?, ?, ?)`,
      [
        randomId("cev"),
        tenantId,
        row.project_id,
        clusterId,
        row.status,
        status,
        JSON.stringify({ type: "cluster.status_updated" }),
        now,
      ],
    );
    return getCluster(this.runtime, tenantId, clusterId);
  }

  handleEvalRoundCompleted(event: Parameters<typeof handleEvalRoundCompleted>[1]) {
    return handleEvalRoundCompleted(this.runtime, event);
  }

  handleRulesetEvent(event: Parameters<typeof handleRulesetEvent>[1]) {
    return handleRulesetEvent(this.runtime, event);
  }

  handleExperimentConcluded(event: Parameters<typeof handleExperimentConcluded>[1]) {
    return handleExperimentConcluded(this.runtime, event);
  }
}

export function createCasesService(deps: CasesServiceDeps): CasesService {
  return new CasesService(deps);
}
