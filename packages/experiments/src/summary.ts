import type { PlatformDatabase } from "@verqua/platform";
import { listExperiments, type ExperimentDetail } from "./assignment.js";
import {
  computeExperimentReport,
  type MetricSignificance,
  type MetricVariantStat,
} from "./report.js";

export type GuardrailHealth = "not_configured" | "healthy" | "warning" | "critical";

export interface ExperimentLiftPreview {
  metric: string;
  variant_key: string;
  control_variant_key: string;
  relative_lift: number | null;
  absolute_lift: number | null;
  absolute_lift_ci_low: number | null;
  absolute_lift_ci_high: number | null;
  relative_lift_ci_low: number | null;
  relative_lift_ci_high: number | null;
  p_value: number | null;
  significance: MetricSignificance;
  direction: MetricVariantStat["direction"];
  exposures: number;
}

export interface ExperimentSummary {
  experiment_id: string;
  project_id: string;
  layer_id: string;
  status: string;
  started_at: string | null;
  concluded_at: string | null;
  running_days: number | null;
  bound_policy_versions: {
    ruleset_versions: string[];
    pipeline_versions: string[];
  };
  primary_metric: string;
  lift_preview: ExperimentLiftPreview | null;
  guardrail_health: GuardrailHealth;
  guardrail_breaches: string[];
  open_alert_count: number;
  highest_open_alert_severity: string | null;
  thresholds: {
    zero_result_max: number | null;
    p95_latency_max_ms: number | null;
    ctr_drop_max_rel: number | null;
    error_rate_max: number | null;
    auto_pause: boolean;
  };
}

const SEVERITY_RANK: Record<string, number> = {
  critical: 5,
  high: 4,
  warning: 3,
  medium: 3,
  low: 2,
  info: 1,
};

function pipelineVersionOf(experiment: ExperimentDetail): string | null {
  for (const variant of experiment.variants) {
    const params = variant.algorithm_params;
    if (!params || typeof params !== "object" || Array.isArray(params)) continue;
    const pipeline = (params as Record<string, unknown>).pipeline;
    if (!pipeline || typeof pipeline !== "object" || Array.isArray(pipeline)) continue;
    const version = (pipeline as Record<string, unknown>).version;
    if (typeof version === "string" && version.trim() !== "") return version.trim();
  }
  return null;
}

export async function computeExperimentSummary(
  db: PlatformDatabase,
  tenantId: string,
  experiment: ExperimentDetail,
  now: Date = new Date(),
): Promise<ExperimentSummary> {
  const report = await computeExperimentReport(
    db,
    tenantId,
    experiment.id,
    now,
    { granularity: "day" },
  );
  const startedMs = experiment.started_at ? Date.parse(experiment.started_at) : Number.NaN;
  const endMs = experiment.concluded_at ? Date.parse(experiment.concluded_at) : now.getTime();
  const runningDays =
    Number.isFinite(startedMs) && Number.isFinite(endMs)
      ? Math.max(0, Math.floor((endMs - startedMs) / 86_400_000))
      : null;

  const rulesetVersions: string[] = [];
  const pipelineVersions: string[] = [];
  for (const variant of experiment.variants) {
    if (variant.ruleset_version && !rulesetVersions.includes(variant.ruleset_version)) {
      rulesetVersions.push(variant.ruleset_version);
    }
    const params = variant.algorithm_params;
    if (params && typeof params === "object" && !Array.isArray(params)) {
      const pipeline = (params as Record<string, unknown>).pipeline;
      if (pipeline && typeof pipeline === "object" && !Array.isArray(pipeline)) {
        const version = (pipeline as Record<string, unknown>).version;
        if (
          typeof version === "string" &&
          version.trim() !== "" &&
          !pipelineVersions.includes(version.trim())
        ) {
          pipelineVersions.push(version.trim());
        }
      }
    }
  }
  if (pipelineVersions.length === 0) {
    const fallback = pipelineVersionOf(experiment);
    if (fallback) pipelineVersions.push(fallback);
  }

  const primaryMetric =
    report?.primary_metric_id ?? report?.sample_size.primary_metric ?? "ctr";
  let liftPreview: ExperimentLiftPreview | null = null;
  if (report) {
    const metricResult = report.metrics?.find(
      (entry) => entry.metric_key === primaryMetric,
    );
    if (metricResult) {
      const control = metricResult.variants.find((entry) => entry.is_control);
      const treatments = metricResult.variants
        .filter((entry) => !entry.is_control && entry.exposures > 0)
        .sort((left, right) => {
          const lv = left.value ?? Number.NEGATIVE_INFINITY;
          const rv = right.value ?? Number.NEGATIVE_INFINITY;
          if (metricResult.direction === "lower_is_better") {
            if (lv !== rv) return lv - rv;
          } else if (lv !== rv) {
            return rv - lv;
          }
          return left.variant_key.localeCompare(right.variant_key);
        });
      const best = treatments[0];
      if (control && best) {
        liftPreview = {
          metric: primaryMetric,
          variant_key: best.variant_key,
          control_variant_key: control.variant_key,
          relative_lift: best.relative_lift,
          absolute_lift: best.lift,
          absolute_lift_ci_low: best.ci_low,
          absolute_lift_ci_high: best.ci_high,
          relative_lift_ci_low: best.relative_lift_ci_low,
          relative_lift_ci_high: best.relative_lift_ci_high,
          p_value: best.p_value,
          significance: best.significance as MetricSignificance,
          direction: best.direction,
          exposures: best.exposures,
        };
      }
    } else {
      const metricReport =
        primaryMetric === "conversion_rate" ? report.conversion_rate : report.ctr;
      const control = metricReport.variants.find((entry) => entry.is_control);
      const treatments = metricReport.variants
        .filter((entry) => !entry.is_control && entry.exposures > 0)
        .sort((left, right) => {
          if (right.rate !== left.rate) return right.rate - left.rate;
          return left.variant_key.localeCompare(right.variant_key);
        });
      const best = treatments[0];
      if (control && best) {
        liftPreview = {
          metric: primaryMetric,
          variant_key: best.variant_key,
          control_variant_key: control.variant_key,
          relative_lift: best.relative_lift,
          absolute_lift: best.absolute_lift,
          absolute_lift_ci_low: best.absolute_lift_ci_low,
          absolute_lift_ci_high: best.absolute_lift_ci_high,
          relative_lift_ci_low: best.relative_lift_ci_low,
          relative_lift_ci_high: best.relative_lift_ci_high,
          p_value: best.p_value,
          significance: best.significance,
          direction: best.direction,
          exposures: best.exposures,
        };
      }
    }
  }

  const openAlerts = (report?.alerts ?? []).filter((alert) => alert.status === "open");
  let highestSeverity: string | null = null;
  for (const alert of openAlerts) {
    if (
      highestSeverity === null ||
      (SEVERITY_RANK[alert.severity] ?? 0) > (SEVERITY_RANK[highestSeverity] ?? 0)
    ) {
      highestSeverity = alert.severity;
    }
  }
  const thresholdsConfigured =
    experiment.guardrail_configs.length > 0 ||
    experiment.guardrail_zero_result_max !== null ||
    experiment.guardrail_p95_latency_max_ms !== null ||
    experiment.guardrail_ctr_drop_max_rel !== null ||
    experiment.guardrail_error_rate_max !== null;
  const hasCriticalAlert = openAlerts.some(
    (alert) => alert.severity === "critical" || alert.severity === "high",
  );
  const guardrailResults = report?.guardrail_results ?? [];
  const hasCriticalStructured = guardrailResults.some(
    (result) => result.breached && result.severity === "critical",
  );
  const hasWarningStructured = guardrailResults.some(
    (result) => result.breached && result.severity === "warning",
  );
  let guardrailHealth: GuardrailHealth;
  if (
    (report?.guardrails.breached ?? false) ||
    hasCriticalAlert ||
    hasCriticalStructured
  ) {
    guardrailHealth = "critical";
  } else if (openAlerts.length > 0 || hasWarningStructured) {
    guardrailHealth = "warning";
  } else if (thresholdsConfigured) {
    guardrailHealth = "healthy";
  } else {
    guardrailHealth = "not_configured";
  }

  return {
    experiment_id: experiment.id,
    project_id: experiment.project_id,
    layer_id: experiment.layer_id,
    status: experiment.status,
    started_at: experiment.started_at,
    concluded_at: experiment.concluded_at,
    running_days: runningDays,
    bound_policy_versions: {
      ruleset_versions: rulesetVersions,
      pipeline_versions: pipelineVersions,
    },
    primary_metric: primaryMetric,
    lift_preview: liftPreview,
    guardrail_health: guardrailHealth,
    guardrail_breaches: Array.from(
      new Set([
        ...(report?.guardrails.breached_types ?? []),
        ...guardrailResults
          .filter((result) => result.breached && result.severity === "critical")
          .map((result) => result.metric_key),
      ]),
    ),
    open_alert_count: openAlerts.length,
    highest_open_alert_severity: highestSeverity,
    thresholds: {
      zero_result_max: experiment.guardrail_zero_result_max,
      p95_latency_max_ms: experiment.guardrail_p95_latency_max_ms,
      ctr_drop_max_rel: experiment.guardrail_ctr_drop_max_rel,
      error_rate_max: experiment.guardrail_error_rate_max,
      auto_pause: experiment.guardrail_auto_pause,
    },
  };
}

export async function listExperimentSummaries(
  db: PlatformDatabase,
  tenantId: string,
  options: { projectId?: string; layerId?: string; now?: Date } = {},
): Promise<ExperimentSummary[]> {
  const experiments = await listExperiments(
    db,
    tenantId,
    options.layerId,
    options.projectId,
  );
  const now = options.now ?? new Date();
  const items: ExperimentSummary[] = [];
  for (const experiment of experiments) {
    items.push(await computeExperimentSummary(db, tenantId, experiment, now));
  }
  return items;
}
