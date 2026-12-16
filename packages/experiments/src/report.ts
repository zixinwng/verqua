import type { PlatformDatabase } from "@verqua/platform";
import { zTestTwoProps } from "./stats.js";
import { serializeAlert, type ExperimentAlert } from "./telemetry.js";

export type ConclusionDecision =
  | "rollout"
  | "rollback"
  | "extend"
  | "investigate"
  | "investigate_relevance";

export interface SuggestedConclusion {
  type: ConclusionDecision;
  variant_key?: string;
  reason: string;
}

export interface MetricVariantStat {
  variant_key: string;
  is_control: boolean;
  exposures: number;
  count: number;
  clicks?: number;
  conversions?: number;
  rate: number;
  control_rate: number | null;
  absolute_lift: number | null;
  relative_lift: number | null;
  z: number | null;
  p_value: number | null;
  significant: boolean;
  direction: "up" | "down" | "flat" | "control";
}

export interface MetricReport {
  metric: "ctr" | "conversion_rate";
  control_variant_key: string | null;
  variants: MetricVariantStat[];
}

export interface ZeroResultGuardrailReport {
  threshold: number;
  variants: Array<{
    variant_key: string;
    is_control: boolean;
    exposures: number;
    zero_results: number;
    rate: number;
    breached: boolean;
  }>;
  breaching_variants: string[];
  breached: boolean;
}

export interface ExperimentReport {
  experiment_id: string;
  name: string;
  status: string;
  config_version: number;
  variants: Array<{ variant_key: string; is_control: boolean; ruleset_version: string | null }>;
  ctr: MetricReport;
  conversion_rate: MetricReport;
  guardrail_zero_result: ZeroResultGuardrailReport | null;
  alerts: ExperimentAlert[];
  suggested_conclusion: SuggestedConclusion;
  computed_at: string;
}

function buildMetricReport(
  metric: "ctr" | "conversion_rate",
  variants: Array<{ variant_key: string; is_control: boolean }>,
  exposureCounts: Map<string, number>,
  eventCounts: Map<string, number>,
): MetricReport {
  const control = variants.find((variant) => variant.is_control) ?? variants[0] ?? null;
  const controlExposures = control ? (exposureCounts.get(control.variant_key) ?? 0) : 0;
  const controlCount = control ? (eventCounts.get(control.variant_key) ?? 0) : 0;
  const controlRate = controlExposures > 0 ? controlCount / controlExposures : 0;
  const stats: MetricVariantStat[] = variants.map((variant) => {
    const exposures = exposureCounts.get(variant.variant_key) ?? 0;
    const count = eventCounts.get(variant.variant_key) ?? 0;
    const rate = exposures > 0 ? count / exposures : 0;
    const isControl = Boolean(variant.is_control) || variant.variant_key === control?.variant_key;
    if (isControl) {
      return {
        variant_key: variant.variant_key,
        is_control: true,
        exposures,
        count,
        ...(metric === "ctr" ? { clicks: count } : { conversions: count }),
        rate,
        control_rate: controlRate,
        absolute_lift: 0,
        relative_lift: 0,
        z: null,
        p_value: null,
        significant: false,
        direction: "control",
      };
    }
    if (controlExposures <= 0 || exposures <= 0) {
      return {
        variant_key: variant.variant_key,
        is_control: false,
        exposures,
        count,
        ...(metric === "ctr" ? { clicks: count } : { conversions: count }),
        rate,
        control_rate: controlRate,
        absolute_lift: rate - controlRate,
        relative_lift: controlRate > 0 ? (rate - controlRate) / controlRate : null,
        z: null,
        p_value: null,
        significant: false,
        direction: rate > controlRate ? "up" : rate < controlRate ? "down" : "flat",
      };
    }
    const test = zTestTwoProps(controlRate, controlExposures, rate, exposures);
    const significant = Number.isFinite(test.p) && test.p < 0.05;
    return {
      variant_key: variant.variant_key,
      is_control: false,
      exposures,
      count,
      ...(metric === "ctr" ? { clicks: count } : { conversions: count }),
      rate,
      control_rate: controlRate,
      absolute_lift: rate - controlRate,
      relative_lift: controlRate > 0 ? (rate - controlRate) / controlRate : null,
      z: test.z,
      p_value: test.p,
      significant,
      direction: rate > controlRate ? "up" : rate < controlRate ? "down" : "flat",
    };
  });
  return {
    metric,
    control_variant_key: control?.variant_key ?? null,
    variants: stats,
  };
}

export async function computeExperimentReport(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  now: Date = new Date(),
): Promise<ExperimentReport | null> {
  const experiment = await db.get<{
    id: string;
    name: string;
    status: string;
    config_version: number;
    guardrail_zero_result_max: number | null;
  }>(
    `SELECT id, name, status, config_version, guardrail_zero_result_max
     FROM exp_experiments WHERE id = ? AND tenant_id = ?`,
    [experimentId, tenantId],
  );
  if (!experiment) return null;
  const variantRows = await db.all<{
    variant_key: string;
    is_control: number | boolean;
    ruleset_version: string | null;
  }>(
    `SELECT variant_key, is_control, ruleset_version FROM exp_variants
     WHERE experiment_id = ? ORDER BY sub_start ASC, id ASC`,
    [experimentId],
  );
  const variants = variantRows.map((row) => ({
    variant_key: row.variant_key,
    is_control: Boolean(row.is_control),
    ruleset_version: row.ruleset_version,
  }));

  const grouped = await db.all<{
    variant_key: string | null;
    event_name: string;
    n: number;
  }>(
    `SELECT variant_key, event_name, COUNT(*) AS n FROM exp_events
     WHERE experiment_id = ? GROUP BY variant_key, event_name`,
    [experimentId],
  );
  const exposureCounts = new Map<string, number>();
  const clickCounts = new Map<string, number>();
  const conversionCounts = new Map<string, number>();
  for (const row of grouped) {
    if (row.variant_key === null) continue;
    const n = Number(row.n);
    if (row.event_name === "exposure") exposureCounts.set(row.variant_key, n);
    else if (row.event_name === "click") clickCounts.set(row.variant_key, n);
    else if (row.event_name === "conversion") conversionCounts.set(row.variant_key, n);
  }

  const zeroRows = await db.all<{ variant_key: string | null; props: string }>(
    `SELECT variant_key, props FROM exp_events WHERE experiment_id = ? AND event_name = ?`,
    [experimentId, "zero_result"],
  );
  const zeroCounts = new Map<string, number>();
  for (const row of zeroRows) {
    if (row.variant_key === null) continue;
    let policyBlocked = false;
    try {
      const parsed = JSON.parse(row.props) as { policy_blocked?: unknown };
      policyBlocked = parsed?.policy_blocked === true;
    } catch {
      policyBlocked = false;
    }
    if (policyBlocked) continue;
    zeroCounts.set(row.variant_key, (zeroCounts.get(row.variant_key) ?? 0) + 1);
  }

  const ctr = buildMetricReport("ctr", variants, exposureCounts, clickCounts);
  const conversionRate = buildMetricReport(
    "conversion_rate",
    variants,
    exposureCounts,
    conversionCounts,
  );

  let guardrail: ZeroResultGuardrailReport | null = null;
  if (experiment.guardrail_zero_result_max !== null) {
    const threshold = experiment.guardrail_zero_result_max;
    const stats = variants.map((variant) => {
      const exposures = exposureCounts.get(variant.variant_key) ?? 0;
      const zeroResults = zeroCounts.get(variant.variant_key) ?? 0;
      const rate =
        exposures > 0 ? zeroResults / exposures : zeroResults > 0 ? 1 : 0;
      return {
        variant_key: variant.variant_key,
        is_control: variant.is_control,
        exposures,
        zero_results: zeroResults,
        rate,
        breached: !variant.is_control && rate > threshold,
      };
    });
    const breaching = stats
      .filter((entry) => entry.breached)
      .map((entry) => entry.variant_key);
    guardrail = {
      threshold,
      variants: stats,
      breaching_variants: breaching,
      breached: breaching.length > 0,
    };
  }

  const alertRows = await db.all<{
    id: string;
    tenant_id: string;
    project_id: string;
    experiment_id: string;
    alert_type: string;
    severity: string;
    variant_key: string | null;
    message: string;
    details: string;
    suggested_conclusion: string | null;
    status: string;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at
     FROM exp_alerts WHERE experiment_id = ? ORDER BY created_at DESC, id DESC`,
    [experimentId],
  );
  const alerts = alertRows.map(serializeAlert);

  let suggested: SuggestedConclusion;
  if (guardrail?.breached) {
    const variant = guardrail.breaching_variants[0]!;
    const entry = guardrail.variants.find((item) => item.variant_key === variant);
    suggested = {
      type: "rollback",
      variant_key: variant,
      reason: `零结果护栏触发：${variant} 零结果率 ${((entry?.rate ?? 0) * 100).toFixed(2)}% 高于阈值 ${(guardrail.threshold * 100).toFixed(2)}%`,
    };
  } else {
    const metrics = [conversionRate, ctr];
    let primary: { metric: MetricReport; stat: MetricVariantStat } | null = null;
    for (const metric of metrics) {
      const significant = metric.variants
        .filter((stat) => !stat.is_control && stat.significant && stat.direction === "up")
        .sort((a, b) => b.rate - a.rate);
      if (significant.length > 0) {
        primary = { metric, stat: significant[0]! };
        break;
      }
    }
    if (primary) {
      suggested = {
        type: "rollout",
        variant_key: primary.stat.variant_key,
        reason: `${primary.metric.metric} 显著提升 (p=${primary.stat.p_value?.toFixed(4) ?? "n/a"})`,
      };
    } else {
      const degraded = metrics
        .flatMap((metric) =>
          metric.variants
            .filter((stat) => !stat.is_control && stat.significant && stat.direction === "down")
            .map((stat) => ({ metric, stat })),
        )
        .sort((a, b) => (a.stat.p_value ?? 1) - (b.stat.p_value ?? 1));
      if (degraded.length > 0) {
        const first = degraded[0]!;
        suggested = {
          type: "rollback",
          variant_key: first.stat.variant_key,
          reason: `${first.metric.metric} 显著下降 (p=${first.stat.p_value?.toFixed(4) ?? "n/a"})`,
        };
      } else {
        suggested = {
          type: "extend",
          reason: "暂未观察到显著提升，建议继续观察",
        };
      }
    }
  }

  return {
    experiment_id: experiment.id,
    name: experiment.name,
    status: experiment.status,
    config_version: experiment.config_version,
    variants,
    ctr,
    conversion_rate: conversionRate,
    guardrail_zero_result: guardrail,
    alerts,
    suggested_conclusion: suggested,
    computed_at: now.toISOString(),
  };
}
