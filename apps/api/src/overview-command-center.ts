import type { Context, Hono } from "hono";
import {
  requireAuth,
  resolveProjectRole,
  resolveRuntimeLlmClient,
  resolveTenantProject,
  type ChangeRequestService,
  type PlatformDatabase,
  type PlatformEnv,
} from "@verqua/platform";
import type { CasesService } from "@verqua/cases";
import { getEvalPendingCounts, listGateRuns } from "@verqua/eval";
import {
  computeExperimentReport,
  listExperiments,
  listProjectAlerts,
} from "@verqua/experiments";
import {
  getAutopilotInboxCounts,
  listPipelineReleases,
  type RulesService,
} from "@verqua/rules";
import type { TelemetryService } from "@verqua/telemetry";
import type {
  ProjectMetricsSummaryResult,
  ProjectMetricsSnapshot,
} from "@verqua/shared";
import { projectMetricsDayWindow } from "@verqua/telemetry";

export const OVERVIEW_REPORT_CACHE_TTL_MS = 30_000;

export type OverviewReportCacheEntry = {
  expiresAt: number;
  report: Awaited<ReturnType<typeof computeExperimentReport>>;
};

export interface OverviewRoutesDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  telemetryService: TelemetryService;
  casesService: CasesService;
  rulesService: RulesService;
  changeRequests: ChangeRequestService;
  now?: () => Date;
  /** Short-lived report cache so repeated overview loads do not rescan experiment events. */
  reportCache?: Map<string, OverviewReportCacheEntry>;
}

export interface OverviewHealthOfflineEval {
  enabled: boolean;
  known: boolean;
  latest_ndcg: number | null;
  baseline_ndcg: number | null;
  ndcg_delta: number | null;
  gate_run_id: string | null;
  gate_status: string | null;
  verdict: string | null;
  created_at: string | null;
  tone: "success" | "danger" | "warning" | "neutral";
}

export interface OverviewFunnelStage {
  key:
    | "pending_governance"
    | "attributed_pending"
    | "gate_or_approval"
    | "experiments_running"
    | "closed_recent";
  count: number;
  route: string;
  recovered_pv?: number;
  breakdown?: Record<string, number>;
}

export interface OverviewActiveExperiment {
  experiment_id: string;
  name: string;
  status: string;
  traffic_pct: number;
  range_start: number;
  range_end: number;
  core_lift: {
    metric: "ctr" | "cvr";
    relative_lift: number | null;
    significant: boolean;
    direction: string;
  } | null;
  guardrail_status: "ok" | "warning" | "critical";
  guardrail_open_alerts: number;
}

export type OverviewPriorityCode = "P0" | "P1" | "P2" | "P3";

export interface OverviewInboxItem {
  key:
    | "pending_approvals"
    | "autopilot"
    | "alerts"
    | "attributions"
    | "eval_arbitration"
    | "eval_manual_review";
  count: number;
  route: string;
  tone: "danger" | "warning" | "accent" | "neutral";
  priority_code: OverviewPriorityCode;
  priority_rank: number;
  breakdown?: Record<string, number>;
  links?: Array<{ key: string; to: string; count: number }>;
  context?: Record<string, unknown>;
}

export type OverviewGuardrailMetric = "ctr" | "zero_result_rate" | "p95_latency_ms";

export interface OverviewGuardrailAlert {
  alert_id: string;
  experiment_id: string;
  experiment_name: string;
  alert_type: string;
  metric: OverviewGuardrailMetric | null;
  severity: string;
  variant_key: string | null;
  status: string;
  message: string;
}

export interface OverviewCommandCenterResponse {
  project_id: string | null;
  scope: "project" | "all";
  generated_at: string;
  window: { from: string; to: string; days: number; granularity: "day" };
  modules: { eval: boolean; cases: boolean; rules: boolean; experiments: boolean };
  health: {
    telemetry: ProjectMetricsSummaryResult;
    offline_eval: OverviewHealthOfflineEval;
    guardrail_alerts: OverviewGuardrailAlert[];
  };
  funnel: { stages: OverviewFunnelStage[] };
  active_experiments: OverviewActiveExperiment[];
  inbox: { items: OverviewInboxItem[]; total: number };
  degraded_sections: string[];
  llm_available: boolean;
}

export function overviewAlertMetric(alertType: string): OverviewGuardrailMetric | null {
  switch (alertType) {
    case "zero_result_guardrail":
      return "zero_result_rate";
    case "p95_latency_guardrail":
      return "p95_latency_ms";
    case "ctr_drop_guardrail":
      return "ctr";
    default:
      return null;
  }
}

function inboxPriority(
  key: OverviewInboxItem["key"],
): { priority_code: OverviewPriorityCode; priority_rank: number } {
  switch (key) {
    case "alerts":
      return { priority_code: "P0", priority_rank: 0 };
    case "pending_approvals":
      return { priority_code: "P1", priority_rank: 1 };
    case "autopilot":
      return { priority_code: "P2", priority_rank: 2 };
    case "attributions":
      return { priority_code: "P3", priority_rank: 3 };
    case "eval_arbitration":
      return { priority_code: "P3", priority_rank: 4 };
    case "eval_manual_review":
      return { priority_code: "P3", priority_rank: 5 };
  }
}

function emptyTelemetrySummary(days: number, now: Date): ProjectMetricsSummaryResult {
  const window = projectMetricsDayWindow(days, now, 0);
  const previousWindow = projectMetricsDayWindow(days, now, 1);
  const empty: ProjectMetricsSnapshot = {
    known: false,
    pv: null,
    clicks: null,
    conversions: null,
    zero_results: null,
    ctr: null,
    cvr: null,
    zero_result_rate: null,
    p95_latency_ms: null,
    latency_known: false,
    latency_samples: 0,
    sources: [],
    updated_at: null,
  };
  return {
    window,
    previous_window: previousWindow,
    known: false,
    metrics_known: false,
    latency_known: false,
    current: empty,
    previous: empty,
    deltas: {
      pv: { absolute: null, percent: null },
      ctr: { absolute: null, percent: null },
      cvr: { absolute: null, percent: null },
      zero_result_rate: { absolute: null, percent: null },
      p95_latency_ms: { absolute: null, percent: null },
    },
    sources: [],
    updated_at: null,
    reason: "metrics_unavailable",
  };
}

function emptyOfflineEval(enabled: boolean): OverviewHealthOfflineEval {
  return {
    enabled,
    known: false,
    latest_ndcg: null,
    baseline_ndcg: null,
    ndcg_delta: null,
    gate_run_id: null,
    gate_status: null,
    verdict: null,
    created_at: null,
    tone: "neutral",
  };
}

export async function buildOverviewCommandCenter(
  deps: OverviewRoutesDeps,
  input: {
    tenantId: string;
    enabledModulesRaw?: string | null;
    projectId?: string | null;
    scope: "project" | "all";
    days: number;
    actorUserId?: string | null;
    isAdmin: boolean;
  },
): Promise<OverviewCommandCenterResponse> {
  const now = deps.now ? deps.now() : new Date();
  const project = input.scope === "all"
    ? null
    : await resolveTenantProject(deps.db, input.tenantId, input.projectId ?? undefined);
  const projectId = project?.id ?? null;
  const targetProjectIds =
    projectId !== null
      ? [projectId]
      : (
          await deps.db.all<{ id: string }>(
            "SELECT id FROM projects WHERE tenant_id = ? ORDER BY is_default DESC, created_at ASC",
            [input.tenantId],
          )
        ).map((row) => row.id);
  const modules = {
    eval: true,
    cases: true,
    rules: true,
    experiments: true,
  };
  const degraded: string[] = [];
  const window = projectMetricsDayWindow(input.days, now, 0);

  // Health: telemetry
  let telemetry: ProjectMetricsSummaryResult;
  try {
    telemetry = await deps.telemetryService.getProjectMetricsSummary({
      tenantId: input.tenantId,
      ...(projectId ? { projectId } : {}),
      days: input.days,
      now,
    });
  } catch {
    degraded.push("health.telemetry");
    telemetry = emptyTelemetrySummary(input.days, now);
  }

  // Health: offline eval
  let offlineEval = emptyOfflineEval(modules.eval);
  if (modules.eval) {
    try {
      const gates = await listGateRuns(deps.db, input.tenantId, projectId ?? undefined);
      const gate = gates.find((g) => String(g.mode) !== "ai_answer_5dim") ?? null;
      if (gate) {
        const metrics = gate.metrics as {
          candidate_ndcg?: number | null;
          baseline_ndcg?: number | null;
        } | null;
        const candidate =
          typeof metrics?.candidate_ndcg === "number" ? metrics.candidate_ndcg : null;
        const baseline =
          typeof metrics?.baseline_ndcg === "number" ? metrics.baseline_ndcg : null;
        const latest = candidate ?? baseline;
        const verdict = gate.verdict ?? null;
        offlineEval = {
          enabled: true,
          known: latest !== null,
          latest_ndcg: latest,
          baseline_ndcg: baseline,
          ndcg_delta:
            candidate !== null && baseline !== null ? candidate - baseline : null,
          gate_run_id: gate.gate_run_id,
          gate_status: gate.status,
          verdict,
          created_at: gate.created_at,
          tone:
            verdict === "pass"
              ? "success"
              : verdict === "fail"
                ? "danger"
                : verdict === "inconclusive"
                  ? "warning"
                  : "neutral",
        };
      }
    } catch {
      degraded.push("health.offline_eval");
    }
  }

  // Funnel + cases aggregations
  let pendingGovernance = 0;
  let attributedPending = 0;
  let attributedRule = 0;
  let attributedModel = 0;
  let closedRecent = 0;
  let recoveredPv = 0;
  let firstPendingClusterId: string | null = null;
  if (modules.cases) {
    try {
      for (const id of targetProjectIds) {
        const funnel = await deps.casesService.getLoopFunnel(input.tenantId, id, {
          days: input.days,
          now,
        });
        pendingGovernance += funnel.pending_governance;
        attributedPending += funnel.attributed_pending;
        attributedRule += funnel.attributed_rule_track;
        attributedModel += funnel.attributed_model_track;
        closedRecent += funnel.closed_recent;
        recoveredPv += funnel.recovered_pv;
      }
      if (!firstPendingClusterId && pendingGovernance > 0) {
        const candidates = await deps.casesService.listClusters(input.tenantId, {
          ...(projectId ? { project_id: projectId } : {}),
          queue: "pending_attribution",
          sort: "affected_pv_desc",
          limit: 1,
        });
        firstPendingClusterId = candidates[0]?.cluster_id ?? null;
      }
    } catch {
      degraded.push("funnel.cases");
    }
  }

  // Rules approvals + autopilot counts
  let pendingRulesetReleases = 0;
  let pendingPipelineReleases = 0;
  let pendingGateCount = 0;
  let autopilotCounts = {
    decision_runs: 0,
    awaiting_adoption: 0,
    gate_passed: 0,
    model_track_recommended: 0,
    pending_suggestions: 0,
  };
  if (modules.rules) {
    try {
      const releases = await deps.rulesService.listReleases(input.tenantId, {
        ...(projectId ? { project_id: projectId } : {}),
      });
      pendingRulesetReleases = releases.filter(
        (row) => row.status === "pending_approval",
      ).length;
      pendingGateCount = releases.filter((row) => row.status === "pending_gate").length;
      const pipelineReleases = await listPipelineReleases(
        deps.rulesService.runtime,
        input.tenantId,
        { ...(projectId ? { project_id: projectId } : {}) },
      );
      pendingPipelineReleases = pipelineReleases.filter(
        (row) => row.status === "pending_approval",
      ).length;
      autopilotCounts = await getAutopilotInboxCounts(
        deps.rulesService.runtime,
        input.tenantId,
        projectId ?? undefined,
      );
    } catch {
      degraded.push("inbox.rules");
    }
  }

  // Change requests (admin only, never queried for other roles)
  let pendingChangeRequests = 0;
  if (input.isAdmin) {
    try {
      const list = await deps.changeRequests.list(input.tenantId, {
        ...(projectId ? { projectId } : {}),
        status: "pending",
        limit: 100,
      });
      pendingChangeRequests = list.filter((row) => row.status === "pending").length;
    } catch {
      degraded.push("inbox.change_requests");
    }
  }

  // Experiments: active strip + alerts
  let activeExperiments: OverviewActiveExperiment[] = [];
  let alerts: Awaited<ReturnType<typeof listProjectAlerts>> = [];
  let guardrailAlerts: OverviewGuardrailAlert[] = [];
  let openAlerts = 0;
  let criticalAlerts = 0;
  let firstAlertId: string | null = null;
  let firstAlertExperimentId: string | null = null;
  if (modules.experiments) {
    try {
      alerts = await listProjectAlerts(deps.db, input.tenantId, projectId ?? undefined);
      const open = alerts.filter((alert) => alert.status === "open");
      openAlerts = open.length;
      const critical = open.filter(
        (alert) => alert.severity === "critical" || alert.severity === "high",
      );
      criticalAlerts = critical.length;
      firstAlertId = critical[0]?.id ?? null;
      firstAlertExperimentId = critical[0]?.experiment_id ?? null;
    } catch {
      degraded.push("inbox.alerts");
    }
    try {
      const experiments = await listExperiments(
        deps.db,
        input.tenantId,
        undefined,
        projectId ?? undefined,
      );
      const experimentNames = new Map(
        experiments.map((experiment) => [experiment.id, experiment.name]),
      );
      const projCapsRows = await deps.db.all<{
        id: string;
        ai_capabilities_json: string | null;
      }>(
        "SELECT id, ai_capabilities_json FROM projects WHERE tenant_id = ?",
        [input.tenantId],
      );
      const aiAnswerEnabledByProject = new Map<string, boolean>();
      for (const row of projCapsRows) {
        let enabled = false;
        if (row.ai_capabilities_json) {
          try {
            const caps = JSON.parse(row.ai_capabilities_json) as Record<string, unknown>;
            enabled = caps.enabled !== false && caps.search_ai_answer === true;
          } catch {
            enabled = false;
          }
        }
        aiAnswerEnabledByProject.set(row.id, enabled);
      }
      const isPureAiAnswerExperiment = (exp: (typeof experiments)[number]): boolean => {
        const vars = exp.variants ?? [];
        if (vars.length === 0) return false;
        const hasAi = vars.some((v) => {
          const ap = v.algorithm_params as Record<string, unknown> | null | undefined;
          return Boolean(ap && typeof ap.ai_answer_version === "string" && ap.ai_answer_version.trim());
        });
        if (!hasAi) return false;
        return vars.every((v) => {
          const ap = v.algorithm_params as Record<string, unknown> | null | undefined;
          return !v.ruleset_version && !(ap && ap.pipeline);
        });
      };
      const running = experiments.filter(
        (experiment) =>
          experiment.status === "running" &&
          (aiAnswerEnabledByProject.get(experiment.project_id) === true ||
            !isPureAiAnswerExperiment(experiment)),
      );
      const cards: OverviewActiveExperiment[] = [];
      const seenGuardrailAlerts = new Set<string>();
      const collectedGuardrailAlerts: OverviewGuardrailAlert[] = [];
      const cacheNowMs = now.getTime();
      for (const experiment of running) {
        const cacheKey = `${input.tenantId}:${experiment.id}`;
        const cached = deps.reportCache?.get(cacheKey);
        let report: OverviewReportCacheEntry["report"] = null;
        if (cached && cached.expiresAt > cacheNowMs) {
          report = cached.report;
        } else {
          try {
            report = await computeExperimentReport(
              deps.db,
              input.tenantId,
              experiment.id,
              now,
            );
            if (deps.reportCache) {
              if (deps.reportCache.size >= 256) {
                const oldestKey = deps.reportCache.keys().next().value;
                if (oldestKey !== undefined) deps.reportCache.delete(oldestKey);
              }
              deps.reportCache.set(cacheKey, {
                expiresAt: cacheNowMs + OVERVIEW_REPORT_CACHE_TTL_MS,
                report,
              });
            }
          } catch {
            report = null;
          }
        }
        const reportAlerts = (report?.alerts ?? []).filter(
          (alert) => alert.status === "open",
        );
        const projectOpenForExp = alerts.filter(
          (alert) =>
            alert.experiment_id === experiment.id && alert.status === "open",
        );
        const mergedOpen = reportAlerts.length > 0 ? reportAlerts : projectOpenForExp;
        for (const alert of mergedOpen) {
          if (seenGuardrailAlerts.has(alert.id)) continue;
          seenGuardrailAlerts.add(alert.id);
          collectedGuardrailAlerts.push({
            alert_id: alert.id,
            experiment_id: experiment.id,
            experiment_name: experiment.name,
            alert_type: alert.alert_type,
            metric: overviewAlertMetric(alert.alert_type),
            severity: alert.severity,
            variant_key: alert.variant_key,
            status: alert.status,
            message: alert.message,
          });
        }
        const breached = Boolean(report?.guardrail_zero_result?.breached);
        const hasCritical = mergedOpen.some(
          (alert) => alert.severity === "critical" || alert.severity === "high",
        );
        const guardrailStatus: "ok" | "warning" | "critical" =
          breached || hasCritical ? "critical" : mergedOpen.length > 0 ? "warning" : "ok";
        let coreLift: OverviewActiveExperiment["core_lift"] = null;
        if (report) {
          const treatment =
            report.ctr.variants.find((variant) => !variant.is_control) ?? null;
          if (treatment) {
            coreLift = {
              metric: "ctr",
              relative_lift: treatment.relative_lift,
              significant: Boolean(treatment.significant),
              direction: treatment.direction,
            };
          } else {
            const cvrTreatment =
              report.conversion_rate.variants.find((variant) => !variant.is_control) ?? null;
            if (cvrTreatment) {
              coreLift = {
                metric: "cvr",
                relative_lift: cvrTreatment.relative_lift,
                significant: Boolean(cvrTreatment.significant),
                direction: cvrTreatment.direction,
              };
            }
          }
        }
        cards.push({
          experiment_id: experiment.id,
          name: experiment.name,
          status: experiment.status,
          traffic_pct: Math.min(
            100,
            Math.max(0, (experiment.range_end - experiment.range_start) / 100),
          ),
          range_start: experiment.range_start,
          range_end: experiment.range_end,
          core_lift: coreLift,
          guardrail_status: guardrailStatus,
          guardrail_open_alerts: mergedOpen.length,
        });
      }
      for (const alert of alerts) {
        if (alert.status !== "open" || seenGuardrailAlerts.has(alert.id)) continue;
        const experimentName = experimentNames.get(alert.experiment_id);
        if (!experimentName) continue;
        seenGuardrailAlerts.add(alert.id);
        collectedGuardrailAlerts.push({
          alert_id: alert.id,
          experiment_id: alert.experiment_id,
          experiment_name: experimentName,
          alert_type: alert.alert_type,
          metric: overviewAlertMetric(alert.alert_type),
          severity: alert.severity,
          variant_key: alert.variant_key,
          status: alert.status,
          message: alert.message,
        });
      }
      activeExperiments = cards;
      guardrailAlerts = collectedGuardrailAlerts;
    } catch {
      degraded.push("active_experiments");
    }
  }

  // Eval inbox counts
  let arbitrationPending = 0;
  let manualReviewPending = 0;
  if (modules.eval) {
    try {
      for (const id of targetProjectIds) {
        const counts = await getEvalPendingCounts(
          deps.db,
          input.tenantId,
          id,
          input.actorUserId ?? null,
        );
        arbitrationPending += counts.arbitration_pending;
        manualReviewPending += counts.manual_review_pending;
      }
    } catch {
      degraded.push("inbox.eval");
    }
  }

  const inboxItems: OverviewInboxItem[] = [];
  if (modules.rules || (input.isAdmin && modules.experiments)) {
    const totalApprovals =
      pendingRulesetReleases + pendingPipelineReleases + pendingChangeRequests;
    const links: Array<{ key: string; to: string; count: number }> = [];
    if (modules.rules) {
      links.push({
        key: "releases",
        to: "/inbox?category=release",
        count: pendingRulesetReleases + pendingPipelineReleases,
      });
    }
    if (input.isAdmin) {
      links.push({
        key: "change_requests",
        to: "/inbox?category=change_request",
        count: pendingChangeRequests,
      });
    }
    inboxItems.push({
      key: "pending_approvals",
      count: totalApprovals,
      route:
        modules.rules && pendingRulesetReleases + pendingPipelineReleases > 0
          ? "/inbox?category=release"
          : "/inbox?category=change_request",
      tone: "warning",
      ...inboxPriority("pending_approvals"),
      breakdown: {
        ruleset_releases: pendingRulesetReleases,
        pipeline_releases: pendingPipelineReleases,
        change_requests: pendingChangeRequests,
      },
      links,
    });
  }
  if (modules.experiments) {
    inboxItems.push({
      key: "alerts",
      count: criticalAlerts,
      route: firstAlertId
        ? `/inbox?category=guardrail&item_id=${encodeURIComponent(`guardrail:${firstAlertId}`)}`
        : "/inbox?category=guardrail",
      tone: criticalAlerts > 0 ? "danger" : "neutral",
      ...inboxPriority("alerts"),
      breakdown: { open_alerts: openAlerts, critical_alerts: criticalAlerts },
      context: {
        first_experiment_id: firstAlertExperimentId,
        first_alert_id: firstAlertId,
        open_alerts: openAlerts,
      },
    });
  }
  if (modules.rules) {
    const autopilotTotal =
      autopilotCounts.decision_runs + autopilotCounts.pending_suggestions;
    inboxItems.push({
      key: "autopilot",
      count: autopilotTotal,
      route: "/inbox?category=autopilot",
      tone: autopilotTotal > 0 ? "accent" : "neutral",
      ...inboxPriority("autopilot"),
      breakdown: {
        decision_runs: autopilotCounts.decision_runs,
        awaiting_adoption: autopilotCounts.awaiting_adoption,
        gate_passed: autopilotCounts.gate_passed,
        model_track_recommended: autopilotCounts.model_track_recommended,
        pending_suggestions: autopilotCounts.pending_suggestions,
      },
    });
  }
  if (modules.cases) {
    inboxItems.push({
      key: "attributions",
      count: pendingGovernance,
      route: firstPendingClusterId
        ? `/cases/clusters/${firstPendingClusterId}`
        : "/cases/clusters?queue=pending_attribution",
      tone: pendingGovernance > 0 ? "accent" : "neutral",
      ...inboxPriority("attributions"),
      context: { first_cluster_id: firstPendingClusterId },
    });
  }
  if (modules.eval) {
    inboxItems.push({
      key: "eval_arbitration",
      count: arbitrationPending,
      route: "/eval/arbitration",
      tone: arbitrationPending > 0 ? "accent" : "neutral",
      ...inboxPriority("eval_arbitration"),
    });
    inboxItems.push({
      key: "eval_manual_review",
      count: manualReviewPending,
      route: "/eval/tasks",
      tone: manualReviewPending > 0 ? "accent" : "neutral",
      ...inboxPriority("eval_manual_review"),
    });
  }
  const inboxTotal = inboxItems.reduce((sum, item) => sum + item.count, 0);

  const funnelStages: OverviewFunnelStage[] = [];
  if (modules.cases) {
    funnelStages.push(
      {
        key: "pending_governance",
        count: pendingGovernance,
        route: "/cases/clusters?queue=pending_attribution",
      },
      {
        key: "attributed_pending",
        count: attributedPending,
        route: "/cases/clusters?status=attributed",
        breakdown: { rule_track: attributedRule, model_track: attributedModel },
      },
    );
  }
  if (modules.rules) {
    funnelStages.push({
      key: "gate_or_approval",
      count:
        pendingGateCount +
        pendingRulesetReleases +
        pendingPipelineReleases,
      route:
        pendingRulesetReleases + pendingPipelineReleases > 0
          ? "/rules/releases?status=pending_approval"
          : "/rules/releases",
      breakdown: {
        pending_gate: pendingGateCount,
        pending_approval: pendingRulesetReleases + pendingPipelineReleases,
      },
    });
  }
  if (modules.experiments) {
    funnelStages.push({
      key: "experiments_running",
      count: activeExperiments.length,
      route: "/experiments/list",
    });
  }
  if (modules.cases) {
    funnelStages.push({
      key: "closed_recent",
      count: closedRecent,
      route: "/cases/clusters?status=verified",
      recovered_pv: recoveredPv,
    });
  }

  return {
    project_id: projectId,
    scope: input.scope,
    generated_at: now.toISOString(),
    window,
    modules,
    health: {
      telemetry,
      offline_eval: offlineEval,
      guardrail_alerts: guardrailAlerts,
    },
    funnel: { stages: funnelStages },
    active_experiments: activeExperiments,
    inbox: { items: inboxItems, total: inboxTotal },
    degraded_sections: degraded,
    llm_available: Boolean(
      await resolveRuntimeLlmClient(deps.rulesService.runtime, input.tenantId),
    ),
  };
}

export function registerOverviewRoutes(
  app: Hono<PlatformEnv>,
  deps: OverviewRoutesDeps,
): void {
  const cachedDeps: OverviewRoutesDeps = {
    ...deps,
    reportCache: deps.reportCache ?? new Map<string, OverviewReportCacheEntry>(),
  };
  const auth = requireAuth({
    db: cachedDeps.db,
    sessionSecret: cachedDeps.sessionSecret,
    ...(cachedDeps.now ? { now: cachedDeps.now } : {}),
  });

  const handler = async (c: Context<PlatformEnv>) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const scopeParam = c.req.query("scope");
    const scope: "project" | "all" = scopeParam === "all" ? "all" : "project";
    const daysRaw = c.req.query("days");
    let days = 7;
    if (daysRaw !== undefined) {
      const parsed = Number(daysRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 90) {
        return c.json({ error: "invalid_request", field: "days" }, 400);
      }
      days = parsed;
    }
    const projectKey = c.req.query("project_id");
    let projectId: string | null = null;
    if (scope !== "all") {
      const project = await resolveTenantProject(
        deps.db,
        tenant.id,
        projectKey && projectKey.trim() !== "" ? projectKey : undefined,
      );
      if (!project) {
        if (projectKey && projectKey.trim() !== "") {
          return c.json({ error: "project_not_found" }, 404);
        }
      } else {
        projectId = project.id;
        if (actor.type === "user") {
          const userId = actor.userId ?? actor.id;
          const role = await resolveProjectRole(
            deps.db,
            tenant.id,
            project.id,
            userId,
            actor.role ?? null,
          );
          if (!role) {
            return c.json({ error: "forbidden", reason: "insufficient_project_role" }, 403);
          }
        }
      }
    }
    const actorUserId =
      actor.type === "user" ? actor.userId ?? actor.id : null;
    const isAdmin =
      actor.type === "user" && (actor.role === "owner" || actor.role === "admin");
    const payload = await buildOverviewCommandCenter(cachedDeps, {
      tenantId: tenant.id,
      enabledModulesRaw: tenant.enabled_modules,
      projectId,
      scope,
      days,
      actorUserId,
      isAdmin,
    });
    return c.json(payload);
  };

  app.get("/v1/overview", auth, handler);
  app.get("/api/overview", auth, handler);
}
