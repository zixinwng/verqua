<script setup lang="ts">
import { ElButton, ElDialog, ElMessage, ElOption, ElSelect, ElTabPane, ElTable, ElTableColumn, ElTabs, ElTooltip, ElInput } from "element-plus";;;;
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import {
  ApiError,
  casesApi,
  experimentsApi,
  rulesApi,
  type CaseCluster,
  type Experiment,
  type ExperimentAlert,
  type ExperimentConclusion,
  type ExperimentConclusionClosure,
  type ExperimentConclusionDecision,
  type ExperimentGuardrailResult,
  type ExperimentInterpretation,
  type ExperimentLayer,
  type ExperimentLifecycleEvent,
  type ExperimentMetricResult,
  type ExperimentMetricVariantStat,
  type ExperimentMetricVariantResult,
  type ExperimentReport,
  type ExperimentSignificance,
  type PipelineProfile,
} from "../../api/client";
import AiCapabilityNotice from "../../components/AiCapabilityNotice.vue";
import {
  useExperimentDetailCacheStore,
  type ExperimentDetailSnapshot,
} from "../../stores/experimentDetail";
import { useProjectStore } from "../../stores/project";
import { useTenantStore } from "../../stores/tenant";
import AdvancedJsonDisclosure from "../../ui-kit/AdvancedJsonDisclosure.vue";
import AiInsightCard from "../../ui-kit/AiInsightCard.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { BreadcrumbItem, StatusTone } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";
import { joinWithSeparator } from "../../utils/separator";
import {
  formatAlertTypeLabel,
  formatDecisionLabel,
  formatSeverityLabel,
} from "../../utils/labels";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();
const tenantStore = useTenantStore();
const experimentDetailCache = useExperimentDetailCacheStore();
const experimentAssistEnabled = computed(() =>
  projectStore.isAiCapabilityEnabled("experiment_assist"),
);
const masterAiDisabled = computed(() => !projectStore.activeProjectAiCapabilities.enabled);
const experimentAssistDisabledTip = computed(() =>
  masterAiDisabled.value
    ? t("aiCapability.disabledMasterNotice")
    : t("aiCapability.disabledNotice", {
        capability: t("admin.projects.form.aiExperimentAssist"),
      }),
);

const experimentId = computed(() => String(route.params.id ?? ""));
const breadcrumbs = computed<BreadcrumbItem[]>(() => [
  { label: t("experiments.list.title"), to: "/experiments/list" },
  { label: experiment.value?.name ?? t("experiments.detail.titleFallback") },
]);
const DECISIONS: readonly ExperimentConclusionDecision[] = [
  "rollout",
  "rollback",
  "extend",
  "investigate",
  "investigate_relevance",
];
const SIGNIFICANCES: readonly ExperimentSignificance[] = [
  "control",
  "significant_positive",
  "significant_negative",
  "not_significant",
  "insufficient_sample",
];
const MIN_SAMPLE_PER_ARM = 20;
const TREND_METRICS: ReadonlyArray<{ key: TrendMetric; labelKey: string }> = [
  { key: "ctr", labelKey: "experiments.detail.trendMetricCtr" },
  { key: "cvr", labelKey: "experiments.detail.trendMetricCvr" },
  { key: "zero_result_rate", labelKey: "experiments.detail.trendMetricZero" },
];
const RAMP_PRESETS = ["5", "20", "50"] as const;
type TrendMetric = "ctr" | "cvr" | "zero_result_rate";

const experiment = ref<Experiment | null>(null);
const report = ref<ExperimentReport | null>(null);
const alerts = ref<ExperimentAlert[]>([]);
const lifecycleEvents = ref<ExperimentLifecycleEvent[]>([]);
const layers = ref<ExperimentLayer[]>([]);
const pipelineProfiles = ref<PipelineProfile[]>([]);
const loading = ref(false);
const loadError = ref("");
const reportError = ref("");
const alertsError = ref("");

const starting = ref(false);
const pausing = ref(false);
const resuming = ref(false);
const rampSubmitting = ref(false);
const interpreting = ref(false);
const interpretError = ref("");
const interpretation = ref<ExperimentInterpretation | null>(null);
const trendMetric = ref<TrendMetric>("ctr");
const trendGranularity = ref<"day" | "hour">("day");
const trendLoading = ref(false);
const sliceDimension = ref<"query_bucket" | "ai_answer_state" | "qu_state">("query_bucket");
const persSliceDimension = ref<"user_maturity" | "profile_coverage" | "query_intent">("user_maturity");
const persSliceRows = computed(() => {
  const slices = report.value?.personalization_slices;
  if (!slices) return [];
  return slices[persSliceDimension.value] ?? [];
});
function persSegmentLabel(segment: string): string {
  const map: Record<string, string> = {
    cold_start: "segColdStart",
    warm: "segWarm",
    active: "segActive",
    profile_hit: "segProfileHit",
    profile_miss: "segProfileMiss",
    profile_fallback: "segProfileFallback",
    broad: "segBroad",
    specific: "segSpecific",
  };
  const key = map[segment];
  return key ? t(`personalization.eval.${key}`) : segment;
}
function fmtSlicePct(value: number | null): string {
  return value === null || value === undefined ? "—" : `${(value * 100).toFixed(2)}%`;
}

const pauseDialogVisible = ref(false);
const pauseReason = ref("");
const pauseError = ref("");
const resumeDialogVisible = ref(false);
const resumeReason = ref("");
const resumeError = ref("");
const rampDialogVisible = ref(false);
const rampPreset = ref<"5" | "20" | "50" | "custom">("20");
const rampCustomPct = ref("");
const rampReason = ref("");
const rampError = ref("");

const conclusionVisible = ref(false);
const conclusionDecision = ref<ExperimentConclusionDecision>("rollout");
const conclusionVariant = ref("");
const conclusionReason = ref("");
const conclusionEvidence = ref("");
const conclusionKeyMetrics = ref("");
const conclusionNote = ref("");
const conclusionClusterIds = ref<string[]>([]);
const conclusionActivateWinner = ref(true);
const clusterOptions = ref<CaseCluster[]>([]);
const clusterOptionsLoading = ref(false);
const clusterOptionsError = ref("");
const conclusionError = ref("");
const concluding = ref(false);
const lastConclusion = ref<ExperimentConclusion | null>(null);
const lastEventPublished = ref(false);
const lastClosure = ref<ExperimentConclusionClosure | null>(null);
const closureRulesetStatus = ref<string | null>(null);
const closurePipelineStatus = ref<string | null>(null);
const closureClusters = ref<CaseCluster[]>([]);
const closureBusy = ref(false);
const closureMessage = ref("");
const EXPERIMENT_TABS = ["report", "config", "alerts", "interpret"] as const;
type ExperimentDetailTab = (typeof EXPERIMENT_TABS)[number];

function parseExperimentTab(value: unknown): ExperimentDetailTab {
  const raw = Array.isArray(value) ? value[0] : value;
  return EXPERIMENT_TABS.includes(raw as ExperimentDetailTab)
    ? (raw as ExperimentDetailTab)
    : "report";
}

const activeTab = ref<ExperimentDetailTab>(parseExperimentTab(route.query.tab));

watch(
  () => route.query.tab,
  (next) => {
    const parsed = parseExperimentTab(next);
    if (activeTab.value !== parsed) activeTab.value = parsed;
  },
);

watch(activeTab, (next) => {
  const current = Array.isArray(route.query.tab) ? route.query.tab[0] : route.query.tab;
  if (current === next || (next === "report" && !current)) return;
  void router.replace({
    query: { ...route.query, tab: next },
  });
});

interface VariantComparisonRow {
  variant_key: string;
  is_control: boolean;
  ruleset_version: string | null;
  pipeline_label: string;
  exposures: number;
  clicks: number;
  ctr_rate: number;
  ctr_relative_lift: number | null;
  ctr_relative_ci_low: number | null;
  ctr_relative_ci_high: number | null;
  ctr_p_value: number | null;
  ctr_significance: ExperimentSignificance;
  conversions: number;
  conversion_rate: number;
  cvr_relative_lift: number | null;
  cvr_relative_ci_low: number | null;
  cvr_relative_ci_high: number | null;
  cvr_p_value: number | null;
  cvr_significance: ExperimentSignificance;
  zero_result_rate: number | null;
  zero_breached: boolean;
  first_click_mrr: number;
  rewrite_rate: number;
  p95_latency_ms: number | null;
}

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `experiments.list.statuses.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "running") return "success";
  if (status === "draft") return "warning";
  if (status === "paused") return "info";
  if (status === "concluded") return "accent";
  return "neutral";
}

function decisionLabel(decision: unknown): string {
  if (typeof decision !== "string" || !decision) return "—";
  const key = `experiments.list.decisions.${decision}`;
  const translated = t(key);
  return translated === key ? decision : translated;
}

function decisionTone(decision: unknown): StatusTone {
  if (decision === "rollout") return "success";
  if (decision === "rollback") return "danger";
  if (decision === "extend") return "warning";
  if (decision === "investigate" || decision === "investigate_relevance") return "info";
  return "neutral";
}

function severityTone(severity: unknown): StatusTone {
  if (severity === "critical" || severity === "high") return "danger";
  if (severity === "warning" || severity === "medium") return "warning";
  if (severity === "info" || severity === "low") return "info";
  return "neutral";
}

function unitLabel(unit: unknown): string {
  if (typeof unit !== "string" || !unit) return "—";
  const key = `experiments.new.units.${unit}`;
  const translated = t(key);
  return translated === key ? unit : translated;
}

function confidenceLabel(confidence: unknown): string {
  if (confidence === "high") return t("experiments.detail.aiConfidenceHigh");
  if (confidence === "medium") return t("experiments.detail.aiConfidenceMedium");
  if (confidence === "low") return t("experiments.detail.aiConfidenceLow");
  return "—";
}

function formatPercent(value: unknown): string {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return "—";
  return `${(number * 100).toFixed(2)}%`;
}

function formatCount(value: unknown): string {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return "0";
  return String(number);
}

function resolveSignificance(
  stat: ExperimentMetricVariantStat | undefined,
  isControl: boolean,
): ExperimentSignificance {
  if (isControl) return "control";
  if (stat?.significance && SIGNIFICANCES.includes(stat.significance)) {
    return stat.significance;
  }
  if (
    !stat ||
    stat.exposures < MIN_SAMPLE_PER_ARM ||
    stat.p_value === null ||
    stat.p_value === undefined
  ) {
    return "insufficient_sample";
  }
  const significant = stat.significant || stat.p_value < 0.05;
  if (significant && stat.direction === "up") return "significant_positive";
  if (significant && stat.direction === "down") return "significant_negative";
  return "not_significant";
}

function metricRelativeLift(
  stat: ExperimentMetricVariantStat | undefined,
  isControl: boolean,
): number | null {
  if (!stat) return null;
  if (isControl) return 0;
  if (typeof stat.relative_lift === "number" && Number.isFinite(stat.relative_lift)) {
    return stat.relative_lift;
  }
  if (typeof stat.control_rate === "number" && stat.control_rate > 0) {
    return (stat.rate - stat.control_rate) / stat.control_rate;
  }
  return null;
}

function formatLift(value: number | null, isControl: boolean): string {
  if (isControl) return t("experiments.detail.liftBaseline");
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const pct = value * 100;
  const rounded = Math.abs(pct) < 0.005 ? 0 : pct;
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(2)}%`;
}

function liftClass(value: number | null): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) {
    return "";
  }
  return value > 0
    ? "experiment-lift-cell__value--up"
    : "experiment-lift-cell__value--down";
}

function formatPValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value < 0.0001) return "< 0.0001";
  return value.toFixed(4);
}

function significanceLabel(value: ExperimentSignificance | undefined): string {
  if (!value || !SIGNIFICANCES.includes(value)) return "—";
  return t(`experiments.detail.significance.${value}`);
}

function significanceTone(value: ExperimentSignificance): StatusTone {
  if (value === "significant_positive") return "success";
  if (value === "significant_negative") return "danger";
  if (value === "insufficient_sample") return "warning";
  if (value === "control") return "info";
  return "neutral";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

interface PipelineConfigView {
  configured: boolean;
  profile: string;
  version: string;
  label: string;
  profile_id: string | null;
  profile_name: string;
  tunables: string[];
}

function pipelineConfigFromParams(paramsValue: unknown): PipelineConfigView {
  const params = asRecord(paramsValue) ?? {};
  const pipeline = asRecord(params.pipeline);
  const profile = typeof pipeline?.profile === "string" ? pipeline.profile.trim() : "";
  const version = typeof pipeline?.version === "string" ? pipeline.version.trim() : "";
  const configured = Boolean(profile || version);
  const tunables: string[] = [];
  const tunablesRaw = asRecord(pipeline?.tunables);
  if (tunablesRaw) {
    for (const [stageId, stageValue] of Object.entries(tunablesRaw)) {
      const stageRecord = asRecord(stageValue);
      if (!stageRecord) continue;
      for (const [key, value] of Object.entries(stageRecord)) {
        tunables.push(`${stageId}.${key}=${typeof value === "string" ? value : JSON.stringify(value)}`);
      }
    }
  }
  const profileInfo = pipelineProfiles.value.find(
    (entry) =>
      (profile !== "" && entry.slug === profile) ||
      (profile === "" && version !== "" && entry.active_version === version),
  );
  let label = "";
  if (!configured) {
    label = t("experiments.detail.configPipelineReuseLive");
  } else if (profile === "default" && !version) {
    label = t("experiments.detail.configPipelineDefault");
  } else if (profile && version) {
    label = `${profile}::${version}`;
  } else {
    label = profile || version;
  }
  return {
    configured,
    profile,
    version,
    label,
    profile_id: profileInfo?.id ?? null,
    profile_name: profileInfo?.name ?? "",
    tunables,
  };
}

function overlayVersionFromParams(paramsValue: unknown): string {
  const params = asRecord(paramsValue);
  const overlay = params?.overlay_ruleset_version;
  return typeof overlay === "string" ? overlay.trim() : "";
}

function bucketSharePct(start: number, end: number): string {
  const pct = Math.max(0, (Number(end) - Number(start)) / 100);
  return `${Number(pct.toFixed(2))}%`;
}

const trafficRangeLabel = computed(() => {
  const item = experiment.value;
  if (!item) return "—";
  return `${item.range_start}-${item.range_end} · ${bucketSharePct(item.range_start, item.range_end)}`;
});

const layerLabel = computed(() => {
  const item = experiment.value;
  if (!item) return "—";
  const layer = layers.value.find((entry) => entry.id === item.layer_id);
  return layer ? `${layer.name} (${item.layer_id})` : item.layer_id;
});

const unallocatedLabel = computed(() => {
  const value = experiment.value?.unallocated;
  return value === "control"
    ? t("experiments.detail.configUnallocatedControl")
    : t("experiments.detail.configUnallocatedNone");
});

function formatOptionalRate(value: unknown): string {
  if (value === null || value === undefined) {
    return t("experiments.detail.configNotSet");
  }
  return formatPercent(value);
}

const guardrailConfigItems = computed(() => {
  const item = experiment.value;
  if (!item) return [];
  return [
    {
      key: "zero_result",
      label: t("experiments.detail.configGuardrailZero"),
      value: formatOptionalRate(item.guardrail_zero_result_max),
    },
    {
      key: "p95_latency",
      label: t("experiments.detail.configGuardrailP95"),
      value:
        item.guardrail_p95_latency_max_ms === null ||
        item.guardrail_p95_latency_max_ms === undefined
          ? t("experiments.detail.configNotSet")
          : t("experiments.detail.configGuardrailP95Value", {
              ms: item.guardrail_p95_latency_max_ms,
            }),
    },
    {
      key: "ctr_drop",
      label: t("experiments.detail.configGuardrailCtrDrop"),
      value: formatOptionalRate(item.guardrail_ctr_drop_max_rel),
    },
    {
      key: "error_rate",
      label: t("experiments.detail.configGuardrailError"),
      value: formatOptionalRate(item.guardrail_error_rate_max),
    },
    {
      key: "auto_pause",
      label: t("experiments.detail.configGuardrailAutoPause"),
      value: item.guardrail_auto_pause
        ? t("experiments.detail.configAutoPauseOn")
        : t("experiments.detail.configAutoPauseOff"),
    },
  ];
});

const analysisConfigRows = computed(() => {
  const params = experiment.value?.analysis_params;
  if (!params) return [];
  const rows: Array<{ key: string; label: string; value: string }> = [];
  if (params.primary_metric_id !== undefined && params.primary_metric_id !== null) {
    rows.push({
      key: "primary_metric",
      label: t("experiments.detail.configAnalysisPrimaryMetric"),
      value: String(params.primary_metric_id),
    });
  }
  if (params.alpha !== undefined) {
    rows.push({
      key: "alpha",
      label: t("experiments.detail.configAnalysisAlpha"),
      value: String(params.alpha),
    });
  }
  if (params.power !== undefined) {
    rows.push({
      key: "power",
      label: t("experiments.detail.configAnalysisPower"),
      value: String(params.power),
    });
  }
  if (params.mde_rel !== undefined) {
    rows.push({
      key: "mde",
      label: t("experiments.detail.configAnalysisMde"),
      value: formatPercent(params.mde_rel),
    });
  }
  if (params.multiple_testing !== undefined) {
    rows.push({
      key: "multiple_testing",
      label: t("experiments.detail.configAnalysisTesting"),
      value: String(params.multiple_testing),
    });
  }
  if (params.variance_reduction !== undefined) {
    rows.push({
      key: "variance_reduction",
      label: t("experiments.detail.configAnalysisVariance"),
      value: String(params.variance_reduction),
    });
  }
  return rows;
});

interface VariantConfigRow {
  variant_key: string;
  name: string;
  is_control: boolean;
  traffic_label: string;
  ruleset_version: string | null;
  overlay_version: string;
  ai_answer_version: string;
  pipeline: PipelineConfigView;
  payload_label: string;
}

function aiAnswerVersionFromParams(params: unknown): string {
  if (!params || typeof params !== "object" || Array.isArray(params)) return "";
  const v = (params as Record<string, unknown>).ai_answer_version;
  return typeof v === "string" ? v.trim() : "";
}

const boundAiAnswerVersions = computed(() =>
  Array.from(
    new Set(
      (experiment.value?.variants ?? [])
        .map((v) => aiAnswerVersionFromParams(v.algorithm_params))
        .filter(Boolean),
    ),
  ),
);

const variantConfigRows = computed<VariantConfigRow[]>(() =>
  (experiment.value?.variants ?? []).map((variant) => {
    const payload = asRecord(variant.payload);
    return {
      variant_key: variant.variant_key,
      name: variant.name,
      is_control: variant.is_control,
      traffic_label: `${variant.sub_start}-${variant.sub_end} · ${bucketSharePct(variant.sub_start, variant.sub_end)}`,
      ruleset_version: variant.ruleset_version,
      overlay_version: overlayVersionFromParams(variant.algorithm_params),
      ai_answer_version: aiAnswerVersionFromParams(variant.algorithm_params),
      pipeline: pipelineConfigFromParams(variant.algorithm_params),
      payload_label:
        payload && Object.keys(payload).length > 0 ? JSON.stringify(payload) : "—",
    };
  }),
);

const configJson = computed(() => (experiment.value ? prettyJson(experiment.value) : ""));

const variantRows = computed<VariantComparisonRow[]>(() => {
  const current = report.value;
  if (!current) return [];
  const ctrVariants = current.ctr?.variants ?? [];
  const cvrVariants = current.conversion_rate?.variants ?? [];
  const zeroVariants = current.guardrail_zero_result?.variants ?? [];
  return (current.variants ?? []).map((variant) => {
    const ctr = ctrVariants.find((entry) => entry.variant_key === variant.variant_key);
    const cvr = cvrVariants.find((entry) => entry.variant_key === variant.variant_key);
    const zero = zeroVariants.find((entry) => entry.variant_key === variant.variant_key);
    const experimentVariant = (experiment.value?.variants ?? []).find(
      (entry) => entry.variant_key === variant.variant_key,
    );
    return {
      variant_key: variant.variant_key,
      is_control: variant.is_control,
      ruleset_version: variant.ruleset_version,
      pipeline_label: pipelineConfigFromParams(
        variant.algorithm_params ?? experimentVariant?.algorithm_params,
      ).label,
      exposures: ctr?.exposures ?? cvr?.exposures ?? zero?.exposures ?? 0,
      clicks: ctr?.clicks ?? ctr?.count ?? 0,
      ctr_rate: ctr?.rate ?? 0,
      ctr_relative_lift: metricRelativeLift(ctr, variant.is_control),
      ctr_relative_ci_low: ctr?.relative_lift_ci_low ?? null,
      ctr_relative_ci_high: ctr?.relative_lift_ci_high ?? null,
      ctr_p_value: ctr?.p_value ?? null,
      ctr_significance: resolveSignificance(ctr, variant.is_control),
      conversions: cvr?.conversions ?? cvr?.count ?? 0,
      conversion_rate: cvr?.rate ?? 0,
      cvr_relative_lift: metricRelativeLift(cvr, variant.is_control),
      cvr_relative_ci_low: cvr?.relative_lift_ci_low ?? null,
      cvr_relative_ci_high: cvr?.relative_lift_ci_high ?? null,
      cvr_p_value: cvr?.p_value ?? null,
      cvr_significance: resolveSignificance(cvr, variant.is_control),
      zero_result_rate: zero?.rate ?? null,
      zero_breached: Boolean(zero?.breached),
      first_click_mrr: variant.first_click_mrr ?? 0,
      rewrite_rate: variant.rewrite_rate ?? 0,
      p95_latency_ms: variant.p95_latency_ms ?? null,
    };
  });
});

const dailySeries = computed(() => {
  const current = report.value;
  if (!current) return [];
  const trend = current.trend_series;
  if (
    trend &&
    trend.granularity === trendGranularity.value &&
    Array.isArray(trend.points)
  ) {
    const buckets = new Map<
      string,
      Array<{
        variant_key: string;
        is_control: boolean;
        exposures: number;
        clicks: number;
        conversions: number;
        zero_results: number;
        ctr: number;
        cvr: number;
        zero_result_rate: number;
      }>
    >();
    for (const point of trend.points) {
      const list = buckets.get(point.bucket_start) ?? [];
      list.push({
        variant_key: point.variant_key,
        is_control: point.is_control,
        exposures: point.exposures,
        clicks: point.clicks,
        conversions: point.conversions,
        zero_results: point.zero_results,
        ctr: point.ctr,
        cvr: point.cvr,
        zero_result_rate: point.zero_result_rate,
      });
      buckets.set(point.bucket_start, list);
    }
    return Array.from(buckets.keys())
      .sort()
      .map((bucket) => ({ date: bucket, variants: buckets.get(bucket) ?? [] }));
  }
  if (trendGranularity.value === "hour") return [];
  return current.daily_series ?? [];
});
const TREND_WIDTH = 640;
const TREND_HEIGHT = 220;
const TREND_PADDING = { left: 48, right: 16, top: 16, bottom: 32 };

interface TrendLinePoint {
  x: number;
  y: number;
  value: number;
  date: string;
}

interface TrendLine {
  key: string;
  isControl: boolean;
  points: TrendLinePoint[];
}

function bucketLabel(value: string): string {
  if (trendGranularity.value === "hour" && value.length >= 16) {
    return value.slice(5, 16).replace("T", " ");
  }
  return value.slice(5, 10);
}

const trendChart = computed(() => {
  const series = dailySeries.value;
  const dates = series.map((point) => point.date);
  const firstVariants = series[0]?.variants ?? [];
  const variantMeta =
    firstVariants.length > 0
      ? firstVariants.map((entry) => ({
          key: entry.variant_key,
          isControl: entry.is_control,
        }))
      : (report.value?.variants ?? []).map((entry) => ({
          key: entry.variant_key,
          isControl: entry.is_control,
        }));
  const values = series.flatMap((point) =>
    point.variants.map((entry) => Number(entry[trendMetric.value]) || 0),
  );
  const rawMax = Math.max(0, ...values);
  const max = rawMax > 0 ? rawMax * 1.1 : 1;
  const plotWidth = TREND_WIDTH - TREND_PADDING.left - TREND_PADDING.right;
  const plotHeight = TREND_HEIGHT - TREND_PADDING.top - TREND_PADDING.bottom;
  const xFor = (index: number) =>
    dates.length <= 1
      ? TREND_PADDING.left + plotWidth / 2
      : TREND_PADDING.left + (plotWidth * index) / (dates.length - 1);
  const yFor = (value: number) =>
    TREND_PADDING.top +
    plotHeight -
    plotHeight * Math.max(0, Math.min(1, value / max));
  const lines: TrendLine[] = variantMeta.map((meta) => ({
    ...meta,
    points: series.map((point, index) => {
      const entry = point.variants.find((item) => item.variant_key === meta.key);
      const value = Number(entry?.[trendMetric.value] ?? 0) || 0;
      return { x: xFor(index), y: yFor(value), value, date: point.date };
    }),
  }));
  const xLabels = dates.map((date, index) => ({ date, x: xFor(index) }));
  return {
    dates,
    lines,
    xLabels,
    max,
    width: TREND_WIDTH,
    height: TREND_HEIGHT,
    pad: TREND_PADDING,
  };
});

function formatCi(low: number | null | undefined, high: number | null | undefined): string {
  if (
    typeof low !== "number" ||
    typeof high !== "number" ||
    !Number.isFinite(low) ||
    !Number.isFinite(high)
  ) {
    return "—";
  }
  const format = (value: number) => `${value > 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
  return `[${format(low)}, ${format(high)}]`;
}

const overallMrr = computed(() => {
  const summary = report.value?.summary;
  if (summary) return summary.first_click_mrr;
  const rows = variantRows.value;
  const exposures = rows.reduce((sum, row) => sum + row.exposures, 0);
  if (exposures === 0) return 0;
  return rows.reduce((sum, row) => sum + row.first_click_mrr * row.exposures, 0) / exposures;
});
const overallRewriteRate = computed(() => {
  const summary = report.value?.summary;
  if (summary) return summary.rewrite_rate;
  const rows = variantRows.value;
  const exposures = rows.reduce((sum, row) => sum + row.exposures, 0);
  if (exposures === 0) return 0;
  return rows.reduce((sum, row) => sum + row.rewrite_rate * row.exposures, 0) / exposures;
});
const overallP95Latency = computed<number | null>(() => {
  const summary = report.value?.summary;
  if (summary) return summary.p95_latency_ms;
  const values = variantRows.value
    .map((row) => row.p95_latency_ms)
    .filter((value): value is number => typeof value === "number");
  return values.length > 0 ? Math.max(...values) : null;
});
const segmentRows = computed(() => report.value?.segment_breakdown ?? report.value?.segments ?? []);
const srmBreached = computed(() => Boolean(report.value?.srm?.breached));

function metricStatTypeLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `ux.experiments.metrics.statTypes.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function metricDirectionLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `ux.experiments.metrics.directions.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function metricRoleLabel(role: string): string {
  if (role === "primary") return t("experiments.detail.metricRolePrimary");
  if (role === "secondary") return t("experiments.detail.metricRoleSecondary");
  return t("experiments.detail.metricRoleGuardrail");
}

function formatMetricValue(
  metric: { stat_type?: string; value_format?: string },
  value: number | null | undefined,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  switch (metric.value_format) {
    case "percent":
      return formatPercent(value);
    case "currency_usd":
      return `$${value.toFixed(Math.abs(value) < 1 ? 4 : 2)}`;
    case "currency_cny":
      return `¥${value.toFixed(Math.abs(value) < 1 ? 4 : 2)}`;
    case "ms":
      return `${Number(value.toFixed(1))} ms`;
    case "score":
      return value.toFixed(3);
    default:
      return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }
}

function formatMetricCi(variant: ExperimentMetricVariantResult): string {
  if (variant.ci_low === null || variant.ci_low === undefined || variant.ci_high === null || variant.ci_high === undefined) return "—";
  return `[${variant.ci_low.toFixed(4)}, ${variant.ci_high.toFixed(4)}]`;
}

const primaryMetricResult = computed<ExperimentMetricResult | null>(() => {
  const metrics = report.value?.metrics ?? [];
  const primaryKey =
    report.value?.primary_metric_id ?? report.value?.sample_size?.primary_metric ?? null;
  return (
    metrics.find((metric) => metric.role === "primary") ??
    (primaryKey ? metrics.find((metric) => metric.metric_key === primaryKey) : undefined) ??
    null
  );
});

interface PrimaryMetricCard {
  metric: ExperimentMetricResult;
  control: ExperimentMetricVariantResult | null;
  treatment: ExperimentMetricVariantResult | null;
}

const primaryMetricCard = computed<PrimaryMetricCard | null>(() => {
  const metric = primaryMetricResult.value;
  if (!metric) return null;
  const control = metric.variants.find((entry) => entry.is_control) ?? null;
  const treatments = metric.variants.filter(
    (entry) => !entry.is_control && entry.variant_key !== control?.variant_key,
  );
  const treatment = treatments.find((entry) => entry.value !== null) ?? treatments[0] ?? null;
  return { metric, control, treatment };
});

interface MetricComparisonRow {
  key: string;
  role: string;
  metric: ExperimentMetricResult;
  variant: ExperimentMetricVariantResult;
  control: ExperimentMetricVariantResult | null;
}

const metricComparisonRows = computed<MetricComparisonRow[]>(() => {
  const items = report.value?.metrics ?? [];
  const order: Record<string, number> = { primary: 0, secondary: 1, guardrail: 2 };
  const sorted = items.toSorted(
    (left, right) => (order[left.role] ?? 9) - (order[right.role] ?? 9),
  );
  return sorted.flatMap((metric) => {
    const control = metric.variants.find((entry) => entry.is_control) ?? null;
    const treatments = metric.variants.filter((entry) => !entry.is_control);
    const targets = treatments.length > 0 ? treatments : control ? [control] : [];
    return targets.map((variant) => ({
      key: `${metric.metric_key}-${variant.variant_key}`,
      role: metric.role,
      metric,
      variant,
      control,
    }));
  });
});

const guardrailResultsList = computed(() => report.value?.guardrail_results ?? []);

function formatGuardrailThreshold(rule: ExperimentGuardrailResult): string {
  if (rule.threshold === null) return "—";
  if (rule.operator === "relative_drop_max" || rule.operator === "relative_rise_max") {
    return `${Number((rule.threshold * 100).toFixed(2))}%`;
  }
  return String(rule.threshold);
}

function guardrailOperatorLabel(operator: unknown): string {
  if (typeof operator !== "string" || !operator) return "—";
  const key = `ux.experiments.metrics.operators.${operator}`;
  const translated = t(key);
  return translated === key ? operator : translated;
}

function guardrailSeverityLabel(severity: string): string {
  return severity === "critical"
    ? t("experiments.detail.guardrailSeverityCritical")
    : t("experiments.detail.guardrailSeverityWarning");
}

function guardrailStatusLabel(variant: {
  breached: boolean;
  insufficient_sample: boolean;
}): string {
  if (variant.insufficient_sample) return t("experiments.detail.guardrailStatusInsufficient");
  if (variant.breached) return t("experiments.detail.guardrailStatusBreached");
  return t("experiments.detail.guardrailStatusHealthy");
}

function guardrailStatusTone(variant: {
  breached: boolean;
  insufficient_sample: boolean;
}): "danger" | "warning" | "success" {
  if (variant.breached) return "danger";
  if (variant.insufficient_sample) return "warning";
  return "success";
}

function formatGuardrailValue(metricKey: string, value: number | null): string {
  const metric = report.value?.metrics?.find((entry) => entry.metric_key === metricKey);
  return metric ? formatMetricValue(metric, value) : value === null ? "—" : String(value);
}

function sliceLabel(dimension: string, slice: string): string {
  if (dimension === "query_bucket") return segmentLabel(slice);
  const key = `experiments.detail.sliceLabel.${dimension}.${slice}`;
  const translated = t(key);
  return translated === key ? slice : translated;
}

const sliceDimensionOptions = computed(() => {
  const slices = report.value?.diagnostic_slices;
  if (!slices) return [] as Array<{ key: "query_bucket" | "ai_answer_state" | "qu_state"; labelKey: string }>;
  const options: Array<{ key: "query_bucket" | "ai_answer_state" | "qu_state"; labelKey: string }> = [
    { key: "query_bucket", labelKey: "experiments.detail.sliceDimQueryBucket" },
  ];
  if (slices.qu_state) {
    options.push({ key: "qu_state", labelKey: "experiments.detail.sliceDimQuState" });
  }
  if (projectStore.isSearchAiAnswerEnabled && slices.ai_answer_state) {
    options.push({
      key: "ai_answer_state",
      labelKey: "experiments.detail.sliceDimAiAnswerState",
    });
  }
  return options;
});

watch(sliceDimensionOptions, (options) => {
  if (options.length === 0) {
    sliceDimension.value = "query_bucket";
  } else if (!options.some((option) => option.key === sliceDimension.value)) {
    sliceDimension.value = options[0]!.key;
  }
});

interface SliceDisplayRow {
  key: string;
  variant_key: string;
  is_control: boolean;
  slice_label: string;
  exposures: number;
  clicks: number;
  ctr: number;
  ctr_lift: string;
  first_click_mrr: number;
  rewrite_rate: number;
  p95_latency_ms: number | null;
  core_metric_value: string;
}

const displaySliceRows = computed<SliceDisplayRow[]>(() => {
  const slices = report.value?.diagnostic_slices;
  if (slices) {
    const rows = slices[sliceDimension.value] ?? [];
    if (rows.length > 0) {
      const primary = primaryMetricResult.value;
      return rows.map((row) => {
        const base = rows.find(
          (candidate) => candidate.slice === row.slice && candidate.is_control,
        );
        const lift =
          !row.is_control && base && base.ctr > 0
            ? `${row.ctr - base.ctr >= 0 ? "+" : ""}${(((row.ctr - base.ctr) / base.ctr) * 100).toFixed(2)}%`
            : "—";
        return {
          key: `${row.dimension}-${row.slice}-${row.variant_key}`,
          variant_key: row.variant_key,
          is_control: row.is_control,
          slice_label: sliceLabel(row.dimension, row.slice),
          exposures: row.exposures,
          clicks: row.clicks,
          ctr: row.ctr,
          ctr_lift: lift,
          first_click_mrr: row.first_click_mrr,
          rewrite_rate: row.rewrite_rate,
          p95_latency_ms: row.p95_latency_ms,
          core_metric_value: primary
            ? formatMetricValue(primary, row.core_metric_value)
            : "—",
        };
      });
    }
  }
  return segmentRows.value.map((row) => ({
    key: `${row.query_bucket}-${row.variant_key}`,
    variant_key: row.variant_key,
    is_control: Boolean(
      report.value?.variants.find((entry) => entry.variant_key === row.variant_key)?.is_control,
    ),
    slice_label: segmentLabel(row.query_bucket),
    exposures: row.exposures,
    clicks: row.clicks,
    ctr: row.ctr,
    ctr_lift: segmentCtrLift(row as unknown as Record<string, unknown>),
    first_click_mrr: row.first_click_mrr,
    rewrite_rate: row.rewrite_rate,
    p95_latency_ms: row.p95_latency_ms,
    core_metric_value: "—",
  }));
});

function segmentCtrLift(row: Record<string, unknown>): string {
  const bucket = row.query_bucket;
  const variantKey = row.variant_key;
  const rows = segmentRows.value;
  const control = rows.find(
    (entry) =>
      entry.query_bucket === bucket &&
      entry.variant_key !== variantKey &&
      report.value?.variants.find((v) => v.variant_key === entry.variant_key)?.is_control,
  );
  if (!control || control.variant_key === variantKey) return "—";
  if (!(control.ctr > 0)) return "—";
  const lift = (Number(row.ctr ?? 0) - control.ctr) / control.ctr;
  return `${lift > 0 ? "+" : ""}${(lift * 100).toFixed(2)}%`;
}

const sampleSize = computed(() => report.value?.sample_size ?? null);
const sampleProgressPercent = computed(() => {
  const current = sampleSize.value;
  if (!current || current.progress === null || current.progress === undefined) return 0;
  return Math.round(Math.max(0, Math.min(1, current.progress)) * 100);
});
const sampleSizeUnavailable = computed(
  () =>
    !sampleSize.value ||
    sampleSize.value.required_total === null ||
    sampleSize.value.progress === null,
);

function segmentLabel(bucket: unknown): string {
  if (typeof bucket !== "string" || !bucket) return "—";
  const key = `p2.experimentDetail.segments.${bucket}`;
  const translated = t(key);
  return translated === key ? bucket : translated;
}

const totalImpressions = computed(() =>
  report.value?.summary?.exposures ??
  variantRows.value.reduce((sum, row) => sum + row.exposures, 0),
);
const totalClicks = computed(() =>
  report.value?.summary?.clicks ??
  variantRows.value.reduce((sum, row) => sum + row.clicks, 0),
);
const totalConversions = computed(() =>
  report.value?.summary?.conversions ??
  variantRows.value.reduce((sum, row) => sum + row.conversions, 0),
);
const overallCtr = computed(() =>
  report.value?.summary?.ctr ??
  (totalImpressions.value > 0 ? totalClicks.value / totalImpressions.value : 0),
);
const overallCvr = computed(() =>
  report.value?.summary?.conversion_rate ??
  (totalImpressions.value > 0 ? totalConversions.value / totalImpressions.value : 0),
);

const guardrailStateLabel = computed(() => {
  const breached =
    report.value?.guardrails?.breached ??
    report.value?.guardrail_zero_result?.breached;
  if (breached === undefined || breached === null) {
    return t("experiments.detail.guardrailNotConfigured");
  }
  return breached
    ? t("experiments.detail.guardrailBreached")
    : t("experiments.detail.guardrailHealthy");
});

const guardrailStateTone = computed<StatusTone>(() => {
  const breached =
    report.value?.guardrails?.breached ??
    report.value?.guardrail_zero_result?.breached;
  if (breached === undefined || breached === null) return "info";
  return breached ? "danger" : "success";
});

const guardrailStateHint = computed(() => {
  const guardrail = report.value?.guardrail_zero_result;
  if (guardrail) return `${formatPercent(guardrail.threshold)}`;
  return "";
});

function zeroResultCell(value: unknown): string {
  const row = value as VariantComparisonRow;
  if (!report.value?.guardrail_zero_result) {
    return t("experiments.detail.zeroResultNoConfig");
  }
  const rate = t("experiments.detail.zeroResultRate", {
    rate: formatPercent(row.zero_result_rate ?? 0),
  });
  return row.zero_breached
    ? `${t("experiments.detail.zeroResultBreached")} · ${rate}`
    : `${t("experiments.detail.zeroResultOk")} · ${rate}`;
}

function zeroResultTone(value: unknown): StatusTone {
  const row = value as VariantComparisonRow;
  if (!report.value?.guardrail_zero_result) return "neutral";
  return row.zero_breached ? "danger" : "success";
}

const aiSummary = computed(() => {
  if (interpretation.value) {
    const firstReason = interpretation.value.reasons[0];
    if (firstReason) return firstReason;
  }
  return t("experiments.detail.aiSummary");
});

function parsedQuerySetQueryList(value: unknown): string[] {
  if (!value) return [];
  const queries = Array.isArray(value)
    ? value
    : value && typeof value === "object" && "queries" in value
      ? (value as { queries?: unknown }).queries
      : [];
  if (!Array.isArray(queries)) return [];
  return queries
    .map((entry) => {
      if (typeof entry === "string") return entry.trim();
      if (entry && typeof entry === "object" && "query" in entry) {
        return String((entry as { query?: unknown }).query ?? "").trim();
      }
      return "";
    })
    .filter(Boolean);
}

function buildInterpretBody(current: ExperimentReport) {
  const suggested = current.suggested_conclusion;
  const totalExposures = (current.ctr?.variants ?? []).reduce(
    (sum, entry) => sum + (entry.exposures ?? 0),
    0,
  );
  const guardrailBreached =
    Boolean(current.guardrails?.breached) ||
    Boolean(current.guardrail_zero_result?.breached) ||
    alerts.value.some((alert) =>
      alert.alert_type.includes("guardrail") || alert.alert_type === "guardrail_breached",
    );
  const srmBreached = alerts.value.some((alert) =>
    alert.alert_type.toLowerCase().includes("srm"),
  );
  const underpowered = totalExposures < 30;
  return {
    project_id: projectStore.activeProjectId || undefined,
    experiment_id: experimentId.value,
    deterministic: {
      type: suggested.type,
      ...(suggested.variant_key ? { variant_key: suggested.variant_key } : {}),
      ...(suggested.reason ? { reason: suggested.reason } : {}),
    },
    guardrail_breached: guardrailBreached,
    srm_breached: srmBreached,
    underpowered,
  };
}

async function runInterpret() {
  if (!experimentAssistEnabled.value) return;
  const current = report.value;
  if (!current) return;
  interpreting.value = true;
  interpretError.value = "";
  try {
    interpretation.value = await experimentsApi.interpretConclusion(
      buildInterpretBody(current),
    );
  } catch {
    interpretError.value = t("experiments.detail.aiFailed");
    interpretation.value = null;
  } finally {
    interpreting.value = false;
  }
}

function reportQuery(granularity: "day" | "hour" = trendGranularity.value) {
  return granularity === "hour" ? { granularity: "hour" as const } : {};
}

function applyDetailSnapshot(snapshot: ExperimentDetailSnapshot) {
  experiment.value = snapshot.experiment;
  report.value = snapshot.report;
  interpretation.value = snapshot.interpretation;
  alerts.value = snapshot.alerts;
  lifecycleEvents.value = snapshot.lifecycleEvents;
  layers.value = snapshot.layers;
  pipelineProfiles.value = snapshot.pipelineProfiles;
  loadError.value = "";
  reportError.value = "";
  alertsError.value = "";
}

function cacheCurrentDetail(experimentIdValue: string, granularity: "day" | "hour") {
  if (!experiment.value) return;
  experimentDetailCache.set(experimentIdValue, granularity, {
    experiment: experiment.value,
    report: report.value,
    interpretation: interpretation.value,
    alerts: alerts.value,
    lifecycleEvents: lifecycleEvents.value,
    layers: layers.value,
    pipelineProfiles: pipelineProfiles.value,
  });
}

function resetDetailState() {
  experiment.value = null;
  report.value = null;
  interpretation.value = null;
  alerts.value = [];
  lifecycleEvents.value = [];
  layers.value = [];
  pipelineProfiles.value = [];
  lastConclusion.value = null;
  lastEventPublished.value = false;
  lastClosure.value = null;
  closureMessage.value = "";
  loadError.value = "";
  reportError.value = "";
  alertsError.value = "";
  interpretError.value = "";
}

async function loadReport() {
  const targetId = experimentId.value;
  const granularity = trendGranularity.value;
  if (!targetId) return;
  const cached = experimentDetailCache.get(targetId, granularity);
  if (cached) {
    report.value = cached.report;
    interpretation.value = cached.interpretation;
    reportError.value = "";
    return;
  }
  trendLoading.value = true;
  try {
    const nextReport = await experimentsApi.getReport(
      targetId,
      reportQuery(granularity),
    );
    if (targetId !== experimentId.value || granularity !== trendGranularity.value) return;
    report.value = nextReport;
    reportError.value = "";
    interpretation.value = null;
    await runInterpret();
    if (targetId !== experimentId.value || granularity !== trendGranularity.value) return;
    cacheCurrentDetail(targetId, granularity);
  } catch {
    if (targetId !== experimentId.value) return;
    report.value = null;
    reportError.value = t("experiments.detail.reportLoadFailed");
  } finally {
    if (targetId === experimentId.value) trendLoading.value = false;
  }
}

async function loadAll(options: { force?: boolean } = {}) {
  const targetId = experimentId.value;
  const granularity = trendGranularity.value;
  if (!targetId) return;
  loading.value = true;
  loadError.value = "";
  reportError.value = "";
  alertsError.value = "";
  if (options.force) {
    experimentDetailCache.invalidate(targetId);
  } else {
    const cached = experimentDetailCache.get(targetId, granularity);
    if (cached) {
      applyDetailSnapshot(cached);
      loading.value = false;
      return;
    }
  }
  let detail: Experiment;
  try {
    detail = await experimentsApi.getExperiment(targetId);
  } catch {
    if (targetId !== experimentId.value) return;
    loadError.value = t("experiments.detail.loadFailed");
    loading.value = false;
    return;
  }
  if (targetId !== experimentId.value) return;
  experiment.value = detail;
  const projectId = detail.project_id ?? projectStore.activeProjectId ?? undefined;
  const projectQuery = projectId ? { project_id: projectId } : {};
  const [reportResult, alertsResult, lifecycleResult, layersResult, profilesResult] =
    await Promise.allSettled([
      experimentsApi.getReport(targetId, reportQuery(granularity)),
      experimentsApi.listExperimentAlerts(targetId),
      experimentsApi.getLifecycleEvents(targetId),
      experimentsApi.listLayers(projectQuery),
      rulesApi.listPipelineProfiles(projectQuery),
    ]);
  if (targetId !== experimentId.value) return;
  if (reportResult.status === "fulfilled") {
    report.value = reportResult.value;
    interpretation.value = null;
    await runInterpret();
  } else {
    report.value = null;
    reportError.value = t("experiments.detail.reportLoadFailed");
  }
  if (targetId !== experimentId.value) return;
  if (alertsResult.status === "fulfilled") {
    alerts.value = alertsResult.value;
  } else {
    alerts.value = [];
    alertsError.value = t("experiments.detail.alertsLoadFailed");
  }
  lifecycleEvents.value =
    lifecycleResult.status === "fulfilled" ? lifecycleResult.value : [];
  layers.value = layersResult.status === "fulfilled" ? layersResult.value : [];
  pipelineProfiles.value =
    profilesResult.status === "fulfilled" ? profilesResult.value : [];
  if (lastConclusion.value) {
    await loadClosureStatus();
  }
  loading.value = false;
  const cacheable =
    reportResult.status === "fulfilled" &&
    alertsResult.status === "fulfilled" &&
    lifecycleResult.status === "fulfilled" &&
    layersResult.status === "fulfilled" &&
    profilesResult.status === "fulfilled";
  if (
    cacheable &&
    targetId === experimentId.value &&
    granularity === trendGranularity.value
  ) {
    cacheCurrentDetail(targetId, granularity);
  }
}

watch(trendGranularity, () => {
  if (!loadError.value && experiment.value) void loadReport();
});

watch(experimentId, (nextId, prevId) => {
  if (!nextId || nextId === prevId) return;
  resetDetailState();
  void loadAll();
});

async function startExperiment() {
  starting.value = true;
  try {
    experiment.value = await experimentsApi.startExperiment(experimentId.value);
    ElMessage.success(t("experiments.detail.startDone"));
    await loadAll({ force: true });
  } catch {
    ElMessage.error(t("experiments.detail.startFailed"));
  } finally {
    starting.value = false;
  }
}

function openPauseDialog() {
  pauseReason.value = "";
  pauseError.value = "";
  pauseDialogVisible.value = true;
}

async function submitPause() {
  const reason = pauseReason.value.trim();
  if (!reason) {
    pauseError.value = t("experiments.detail.reasonRequired");
    return;
  }
  pausing.value = true;
  pauseError.value = "";
  try {
    experiment.value = await experimentsApi.pauseExperiment(experimentId.value, { reason });
    pauseDialogVisible.value = false;
    ElMessage.success(t("experiments.detail.pauseDone"));
    await loadAll({ force: true });
  } catch (error) {
    pauseError.value =
      error instanceof ApiError && error.code === "invalid_state_transition"
        ? t("experiments.detail.invalidStateTransition")
        : t("experiments.detail.pauseFailed");
  } finally {
    pausing.value = false;
  }
}

function openResumeDialog() {
  resumeReason.value = "";
  resumeError.value = "";
  resumeDialogVisible.value = true;
}

async function submitResume() {
  const reason = resumeReason.value.trim();
  if (!reason) {
    resumeError.value = t("experiments.detail.reasonRequired");
    return;
  }
  resuming.value = true;
  resumeError.value = "";
  try {
    experiment.value = await experimentsApi.resumeExperiment(experimentId.value, { reason });
    resumeDialogVisible.value = false;
    ElMessage.success(t("experiments.detail.resumeDone"));
    await loadAll({ force: true });
  } catch (error) {
    resumeError.value =
      error instanceof ApiError && error.code === "bucket_conflict"
        ? t("experiments.detail.bucketConflict")
        : error instanceof ApiError && error.code === "invalid_state_transition"
          ? t("experiments.detail.invalidStateTransition")
          : t("experiments.detail.resumeFailed");
  } finally {
    resuming.value = false;
  }
}

function openRampDialog() {
  rampPreset.value = "20";
  rampCustomPct.value = "";
  rampReason.value = "";
  rampError.value = "";
  rampDialogVisible.value = true;
}

const rampTargetPct = computed(() => {
  if (rampPreset.value === "custom") return Number(rampCustomPct.value);
  return Number(rampPreset.value);
});

async function submitRamp() {
  const reason = rampReason.value.trim();
  if (!reason) {
    rampError.value = t("experiments.detail.reasonRequired");
    return;
  }
  const pct = rampTargetPct.value;
  if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
    rampError.value = t("experiments.detail.rampPercentInvalid");
    return;
  }
  rampSubmitting.value = true;
  rampError.value = "";
  try {
    const result = await experimentsApi.rampExperiment(experimentId.value, {
      traffic_pct: pct,
      reason,
    });
    experiment.value = result.experiment;
    rampDialogVisible.value = false;
    ElMessage.success(t("experiments.detail.rampDone"));
    await loadAll({ force: true });
  } catch (error) {
    rampError.value =
      error instanceof ApiError && error.code === "bucket_conflict"
        ? t("experiments.detail.bucketConflict")
        : error instanceof ApiError && error.code === "invalid_range"
          ? t("experiments.detail.rampRangeInvalid")
          : t("experiments.detail.rampFailed");
  } finally {
    rampSubmitting.value = false;
  }
}

function fallbackCluster(id: string): CaseCluster {
  return {
    cluster_id: id,
    project_id: projectStore.activeProjectId ?? "",
    title: id,
    status: "open",
    signal_bucket: "zero_result",
    severity: "medium",
    root_cause_category: null,
    root_cause_summary: null,
    confidence: null,
    recommendation: null,
    affected_pv: 0,
    case_count: 0,
    representative_queries: [],
    linked_ruleset_version: null,
    linked_experiment_id: null,
    assignee_id: null,
    created_at: "",
    updated_at: "",
  } as CaseCluster;
}

function ensureLinkedClusterOptions(ids: string[]) {
  for (const id of ids) {
    if (!clusterOptions.value.some((cluster) => cluster.cluster_id === id)) {
      clusterOptions.value = [...clusterOptions.value, fallbackCluster(id)];
    }
  }
}

async function loadProjectClusters() {
  clusterOptionsError.value = "";
  const linkedIds = [...(experiment.value?.linked_cluster_ids ?? [])];
  if (!tenantStore.isModuleEnabled("cases")) {
    clusterOptions.value = linkedIds.map(fallbackCluster);
    clusterOptionsError.value = t("experiments.detail.clusterLoadFailed");
    return;
  }
  clusterOptionsLoading.value = true;
  try {
    const projectId = projectStore.activeProjectId || undefined;
    clusterOptions.value = await casesApi.listClusters({
      ...(projectId ? { project_id: projectId } : {}),
      limit: 100,
    });
    ensureLinkedClusterOptions(linkedIds);
  } catch {
    clusterOptions.value = linkedIds.map(fallbackCluster);
    clusterOptionsError.value = t("experiments.detail.clusterLoadFailed");
  } finally {
    clusterOptionsLoading.value = false;
  }
}

function pipelineVersionOf(variant: Experiment["variants"][number]): string | null {
  const params = variant.algorithm_params;
  if (!params || typeof params !== "object" || Array.isArray(params)) return null;
  const pipeline = (params as Record<string, unknown>).pipeline;
  if (!pipeline || typeof pipeline !== "object" || Array.isArray(pipeline)) return null;
  const version = (pipeline as Record<string, unknown>).version;
  return typeof version === "string" && version.trim() !== "" ? version.trim() : null;
}

const variantPolicySummaries = computed(() =>
  (experiment.value?.variants ?? []).map((variant) => ({
    variant_key: variant.variant_key,
    is_control: variant.is_control,
    ruleset_version: variant.ruleset_version,
    pipeline_version: pipelineVersionOf(variant),
  })),
);

const closureInfo = computed<ExperimentConclusionClosure | null>(() => {
  const conclusion = lastConclusion.value;
  if (!conclusion) return null;
  if (lastClosure.value) return lastClosure.value;
  const evidence = conclusion.evidence;
  let evidenceClusterIds: string[] = [];
  if (evidence && typeof evidence === "object" && !Array.isArray(evidence)) {
    const ids = (evidence as { cluster_ids?: unknown }).cluster_ids;
    if (Array.isArray(ids)) {
      evidenceClusterIds = ids.filter((id): id is string => typeof id === "string");
    }
  }
  const variantKey = conclusion.variant_key;
  const variant = (experiment.value?.variants ?? []).find(
    (entry) => entry.variant_key === variantKey,
  );
  const linkedIds =
    evidenceClusterIds.length > 0
      ? evidenceClusterIds
      : (experiment.value?.linked_cluster_ids ?? []);
  return {
    variant_key: variantKey,
    ruleset_version: conclusion.ruleset_version ?? variant?.ruleset_version ?? null,
    overlay_ruleset_version:
      (evidence && typeof evidence === "object" && !Array.isArray(evidence)
        ? typeof (evidence as { overlay_ruleset_version?: unknown }).overlay_ruleset_version === "string"
          ? ((evidence as { overlay_ruleset_version: string }).overlay_ruleset_version)
          : null
        : null) ??
      (variant?.algorithm_params && typeof variant.algorithm_params === "object" && !Array.isArray(variant.algorithm_params)
        ? typeof (variant.algorithm_params as { overlay_ruleset_version?: unknown }).overlay_ruleset_version === "string"
          ? ((variant.algorithm_params as { overlay_ruleset_version: string }).overlay_ruleset_version)
          : null
        : null),
    pipeline_version: variant ? pipelineVersionOf(variant) : null,
    cluster_ids: linkedIds,
    activate_winner: true,
  };
});

const closureOverlayVersion = computed(() => {
  const fromClosure = closureInfo.value?.overlay_ruleset_version;
  if (typeof fromClosure === "string" && fromClosure.trim()) return fromClosure.trim();
  const variant = (experiment.value?.variants ?? []).find(
    (entry) => entry.variant_key === lastConclusion.value?.variant_key,
  );
  const params = variant?.algorithm_params;
  if (params && typeof params === "object" && !Array.isArray(params)) {
    const raw = (params as { overlay_ruleset_version?: unknown }).overlay_ruleset_version;
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  return null;
});

async function loadClosureStatus() {
  const closure = closureInfo.value;
  if (!closure) return;
  const projectId = projectStore.activeProjectId || undefined;
  const [rulesetResult, pipelineResult] = await Promise.allSettled([
    closure.ruleset_version
      ? rulesApi.getRelease(closure.ruleset_version)
      : Promise.resolve(null),
    closure.pipeline_version
      ? rulesApi.listPipelineReleases({
          ...(projectId ? { project_id: projectId } : {}),
        })
      : Promise.resolve([]),
  ]);
  if (rulesetResult.status === "fulfilled" && rulesetResult.value) {
    closureRulesetStatus.value = rulesetResult.value.status ?? null;
  } else {
    closureRulesetStatus.value = null;
  }
  if (pipelineResult.status === "fulfilled" && closure.pipeline_version) {
    const match = pipelineResult.value.find(
      (version) => version.pipeline_version === closure.pipeline_version,
    );
    closurePipelineStatus.value = match?.status ?? null;
  } else {
    closurePipelineStatus.value = null;
  }
  if (tenantStore.isModuleEnabled("cases") && closure.cluster_ids.length > 0) {
    const entries = await Promise.allSettled(
      closure.cluster_ids.map((id) => casesApi.getCluster(id)),
    );
    closureClusters.value = entries
      .filter(
        (entry): entry is PromiseFulfilledResult<CaseCluster> =>
          entry.status === "fulfilled" &&
          Boolean(entry.value) &&
          typeof entry.value.cluster_id === "string",
      )
      .map((entry) => entry.value);
  } else {
    closureClusters.value = [];
  }
}

async function activateRuleset() {
  const version = closureInfo.value?.ruleset_version;
  if (!version) return;
  closureBusy.value = true;
  closureMessage.value = "";
  try {
    const result = await rulesApi.activateRelease(version);
    closureRulesetStatus.value = result.release.status;
    closureMessage.value = t("experiments.detail.closureActivateDone", { version });
  } catch {
    closureMessage.value = t("experiments.detail.closureActivateFailed");
  } finally {
    closureBusy.value = false;
  }
}

async function activatePipeline() {
  const version = closureInfo.value?.pipeline_version;
  if (!version) return;
  closureBusy.value = true;
  closureMessage.value = "";
  try {
    const result = await rulesApi.activatePipelineVersionByVersion(version);
    closurePipelineStatus.value = result.version.status;
    closureMessage.value = t("experiments.detail.closureActivateDone", { version });
  } catch {
    closureMessage.value = t("experiments.detail.closureActivateFailed");
  } finally {
    closureBusy.value = false;
  }
}

async function advanceClusters() {
  const ids = closureInfo.value?.cluster_ids ?? [];
  if (ids.length === 0) return;
  closureBusy.value = true;
  closureMessage.value = "";
  try {
    const updated: CaseCluster[] = [];
    for (const id of ids) {
      updated.push(await casesApi.updateClusterStatus(id, "verified"));
    }
    closureClusters.value = updated;
    closureMessage.value = t("experiments.detail.closureClustersUpdated");
  } catch {
    closureMessage.value = t("experiments.detail.closureClustersFailed");
  } finally {
    closureBusy.value = false;
  }
}

function openConclusionDialog(prefill?: {
  decision?: ExperimentConclusionDecision;
  variantKey?: string;
  reason?: string;
}) {
  conclusionDecision.value =
    prefill?.decision ?? report.value?.suggested_conclusion.type ?? "rollout";
  conclusionVariant.value =
    prefill?.variantKey ?? report.value?.suggested_conclusion.variant_key ?? "";
  conclusionReason.value = prefill?.reason ?? "";
  conclusionEvidence.value = "";
  conclusionKeyMetrics.value = "";
  conclusionNote.value = "";
  conclusionClusterIds.value = [...(experiment.value?.linked_cluster_ids ?? [])];
  conclusionActivateWinner.value = true;
  clusterOptions.value = [];
  conclusionError.value = "";
  conclusionVisible.value = true;
  void loadProjectClusters();
}

function adoptRecommendation() {
  const result = interpretation.value;
  if (!result) return;
  const availableKeys = new Set(
    (experiment.value?.variants ?? []).map((variant) => variant.variant_key),
  );
  const suggestedVariant =
    result.variant_key && availableKeys.has(result.variant_key)
      ? result.variant_key
      : report.value?.suggested_conclusion.variant_key &&
          availableKeys.has(report.value.suggested_conclusion.variant_key)
        ? report.value.suggested_conclusion.variant_key
        : "";
  openConclusionDialog({
    decision: result.recommendation,
    variantKey: suggestedVariant,
    reason: result.reasons.join("; "),
  });
  ElMessage.success(t("experiments.detail.aiAdopted"));
}

async function submitConclusion() {
  conclusionError.value = "";
  const reason = conclusionReason.value.trim();
  if (!reason) {
    conclusionError.value = t("experiments.detail.reasonRequired");
    return;
  }
  const evidence: Record<string, unknown> = {};
  const evidenceText = conclusionEvidence.value.trim();
  if (evidenceText) {
    try {
      const parsed = JSON.parse(evidenceText) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("invalid");
      }
      Object.assign(evidence, parsed as Record<string, unknown>);
    } catch {
      conclusionError.value = t("experiments.detail.evidenceInvalid");
      return;
    }
  }
  const keyMetrics = conclusionKeyMetrics.value.trim();
  if (keyMetrics) evidence.key_metrics = keyMetrics;
  const note = conclusionNote.value.trim();
  if (note) evidence.note = note;
  const clusterIds = Array.from(
    new Set(
      conclusionClusterIds.value
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  );
  if (clusterIds.length > 0) evidence.cluster_ids = clusterIds;
  const body: Record<string, unknown> = {
    decision: conclusionDecision.value,
    variant_key: conclusionVariant.value || null,
    reason,
    human_confirmed: true,
    activate_winner: conclusionActivateWinner.value,
  };
  if (Object.keys(evidence).length > 0) body.evidence = evidence;
  if (clusterIds.length > 0) body.cluster_ids = clusterIds;
  concluding.value = true;
  try {
    const result = await experimentsApi.confirmConclusion(experimentId.value, body);
    lastConclusion.value = result.conclusion;
    lastEventPublished.value = result.event_published;
    lastClosure.value =
      result.closure ?? {
        variant_key: result.conclusion.variant_key,
        ruleset_version: result.conclusion.ruleset_version ?? null,
        pipeline_version: null,
        cluster_ids: clusterIds,
        activate_winner: conclusionActivateWinner.value,
      };
    closureMessage.value = "";
    conclusionVisible.value = false;
    ElMessage.success(t("experiments.detail.conclusionSubmitted"));
    await loadAll({ force: true });
  } catch {
    conclusionError.value = t("experiments.detail.conclusionFailed");
  } finally {
    concluding.value = false;
  }
}

function sendToEval() {
  const activeAlert = alerts.value[0];
  const variantKey =
    activeAlert?.variant_key ?? report.value?.suggested_conclusion.variant_key ?? "";
  const query: Record<string, string> = {
    experiment_id: experimentId.value,
    create: "1",
  };
  if (experiment.value?.name) query.experiment_name = experiment.value.name;
  if (activeAlert?.alert_type) query.alert_type = activeAlert.alert_type;
  if (variantKey) query.variant_key = variantKey;
  const clusterIds =
    closureInfo.value?.cluster_ids.length
      ? closureInfo.value.cluster_ids
      : experiment.value?.linked_cluster_ids ?? [];
  if (clusterIds.length > 0) query.cluster_id = clusterIds[0]!;
  const querySetId =
    experiment.value?.query_set_id ?? report.value?.query_set_id ?? "";
  if (querySetId) query.query_set_id = querySetId;
  void router.push({ path: "/eval/rounds", query });
}

function lifecycleEventLabel(event: ExperimentLifecycleEvent): string {
  const key = `experiments.detail.lifecycleEvents.${event.event_type}`;
  const translated = t(key);
  return translated === key ? event.event_type : translated;
}

function guardrailHealthLabel(status: string | null | undefined): string {
  if (!status) return "—";
  const key = `experiments.detail.closurePolicyStatus.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function clusterStatusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `experiments.detail.closureClusterStatus.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

const reportPeriodLabel = computed(() => {
  const startedAt = experiment.value?.started_at;
  if (!startedAt) return t("ux.experiments.detail.periodNotStarted");
  const start = formatTime(startedAt);
  const concludedAt = experiment.value?.concluded_at;
  const end = concludedAt ? formatTime(concludedAt) : t("ux.experiments.detail.periodNow");
  return t("ux.experiments.detail.periodRange", { start, end });
});

onMounted(() => {
  void loadAll();
});
</script>

<template>
  <div class="sl-stack" data-test="experiment-detail-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :breadcrumbs="breadcrumbs"
      :title="experiment?.name ?? t('experiments.detail.titleFallback')"
      :subtitle="t('experiments.detail.subtitle')"
      @navigate="router.push"
    >
      <template #meta>
        <div v-if="experiment" class="sl-inline st-1">
          <span class="sl-field__hint">
            {{ t("experiments.detail.rangeLabel") }}: {{ trafficRangeLabel }}
          </span>
          <span class="sl-field__hint">
            {{ t("experiments.detail.assignmentUnitLabel") }}: {{ unitLabel(experiment.assignment_unit) }}
          </span>
          <span class="sl-field__hint">
            {{ t("experiments.detail.configLayer") }}: {{ layerLabel }}
          </span>
        </div>
      </template>
      <template #actions>
        <span data-test="experiment-status">
          <StatusBadge
            :label="statusLabel(experiment?.status)"
            :tone="statusTone(experiment?.status)"
          />
        </span>
        <ElButton
          v-if="experiment?.status === 'draft'"
          type="primary"
          size="small"
          :loading="starting"
          data-test="experiment-start"
          @click="startExperiment"
        >
          {{ starting ? t("experiments.detail.starting") : t("experiments.detail.startAction") }}
        </ElButton>
        <ElButton
          v-if="experiment?.status === 'running'"
          size="small"
          :loading="pausing"
          data-test="experiment-pause"
          @click="openPauseDialog"
        >
          {{ pausing ? t("experiments.detail.pausing") : t("experiments.detail.pauseAction") }}
        </ElButton>
        <ElButton
          v-if="experiment?.status === 'paused'"
          type="primary"
          size="small"
          :loading="resuming"
          data-test="experiment-resume"
          @click="openResumeDialog"
        >
          {{ resuming ? t("experiments.detail.resuming") : t("experiments.detail.resumeAction") }}
        </ElButton>
        <ElButton
          v-if="experiment?.status === 'running' || experiment?.status === 'paused'"
          size="small"
          data-test="experiment-ramp"
          @click="openRampDialog"
        >
          {{ t("experiments.detail.rampAction") }}
        </ElButton>
        <ElButton
          size="small"
          :loading="loading"
          data-test="experiment-refresh"
          @click="loadAll({ force: true })"
        >
          {{ t("experiments.detail.refreshAction") }}
        </ElButton>
        <ElButton size="small" data-test="experiment-conclusion-open" @click="openConclusionDialog()">
          {{ t("experiments.detail.conclusionOpenAction") }}
        </ElButton>
        <ElButton size="small" data-test="experiment-send-eval" @click="sendToEval">
          {{ t("experiments.detail.sendEvalAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <ErrorState
      v-if="loadError"
      :title="t('common.loadingFailed')"
      :description="loadError"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />

    <template v-else>
      <div
        v-if="report && srmBreached"
        class="sl-banner sl-banner--danger"
        role="alert"
        data-test="experiment-srm-banner"
      >
        {{ t("p2.experimentDetail.srmBreached") }}
        <span v-if="report.srm">
          (χ² = {{ report.srm.chi2.toFixed(3) }}, p = {{ report.srm.p_value.toExponential(3) }})
        </span>
      </div>

      <section
        v-if="lastConclusion"
        class="sl-card experiment-compact-banner sl-stack"
        data-test="experiment-conclusion-result"
      >
        <div class="sl-inline sl-wrap st-2">
          <div class="sl-inline sl-wrap st-3">
            <strong class="experiment-compact-banner__title">{{ t("experiments.detail.currentConclusionTitle") }}</strong>
            <StatusBadge
              :label="decisionLabel(lastConclusion.decision)"
              :tone="decisionTone(lastConclusion.decision)"
            />
            <span v-if="lastConclusion.variant_key" class="mono-text">{{ lastConclusion.variant_key }}</span>
            <span>{{ lastConclusion.reason }}</span>
          </div>
          <span class="sl-field__hint">
            {{
              lastEventPublished
                ? t("experiments.detail.eventsPublished")
                : t("experiments.detail.eventsNotPublished")
            }}
          </span>
        </div>

        <div
          v-if="closureInfo && (lastConclusion.decision === 'rollout' || lastConclusion.decision === 'rollback')"
          class="sl-stack experiment-closure-inline"
          data-test="experiment-closure-panel"
        >
          <div
            v-if="lastConclusion.decision === 'rollout' && closureOverlayVersion"
            class="sl-surface-muted sl-inline st-4"
            data-test="closure-overlay-rollout-banner"
          >
            <span>{{ t("ux.rules.experiments.overlayRolloutBanner", { version: closureOverlayVersion }) }}</span>
            <ElButton tag="router-link" size="small" to="/rules/releases">
              {{ t("ux.rules.experiments.overlayRolloutLink") }}
            </ElButton>
          </div>
          <div class="sl-inline sl-wrap st-5">
            <div v-if="closureInfo.ruleset_version" class="sl-inline sl-wrap st-6">
              <span class="sl-field__hint">{{ t("experiments.detail.closureRuleset") }}:</span>
              <span class="mono-text">{{ closureInfo.ruleset_version }}</span>
              <StatusBadge
                :label="guardrailHealthLabel(closureRulesetStatus)"
                :tone="closureRulesetStatus === 'active' ? 'success' : closureRulesetStatus === 'published_experiment' ? 'warning' : 'info'"
              />
              <ElButton
                v-if="closureRulesetStatus === 'published_experiment'"
                type="primary"
                size="small"
                :loading="closureBusy"
                data-test="closure-activate-ruleset"
                @click="activateRuleset"
              >
                {{ t("experiments.detail.closureActivateAction") }}
              </ElButton>
              <ElButton
                tag="router-link"
                size="small"
                to="/rules/releases"
                data-test="closure-ruleset-link"
              >
                {{ t("experiments.detail.closureGoReleases") }}
              </ElButton>
            </div>
            <div v-if="closureInfo.pipeline_version" class="sl-inline sl-wrap st-6">
              <span class="sl-field__hint">{{ t("experiments.detail.closurePipeline") }}:</span>
              <span class="mono-text">{{ closureInfo.pipeline_version }}</span>
              <StatusBadge
                :label="guardrailHealthLabel(closurePipelineStatus)"
                :tone="closurePipelineStatus === 'active' ? 'success' : closurePipelineStatus === 'published_experiment' ? 'warning' : 'info'"
              />
              <ElButton
                v-if="closurePipelineStatus === 'published_experiment'"
                type="primary"
                size="small"
                :loading="closureBusy"
                data-test="closure-activate-pipeline"
                @click="activatePipeline"
              >
                {{ t("experiments.detail.closureActivateAction") }}
              </ElButton>
              <ElButton
                tag="router-link"
                size="small"
                to="/rules/releases"
                data-test="closure-pipeline-link"
              >
                {{ t("experiments.detail.closureGoReleases") }}
              </ElButton>
            </div>
            <div v-if="closureInfo.cluster_ids.length > 0" class="sl-inline sl-wrap st-6">
              <span class="sl-field__hint">{{ t("experiments.detail.closureClusters") }}:</span>
              <template v-if="closureClusters.length > 0">
                <StatusBadge
                  v-for="cluster in closureClusters"
                  :key="cluster.cluster_id"
                  :label="
                    joinWithSeparator([
                      `${cluster.title} (${cluster.cluster_id})`,
                      clusterStatusLabel(cluster.status),
                    ])
                  "
                  :tone="cluster.status === 'verified' || cluster.status === 'closed' ? 'success' : 'warning'"
                />
              </template>
              <StatusBadge
                v-for="id in closureClusters.length > 0 ? [] : closureInfo.cluster_ids"
                :key="id"
                :label="id"
                tone="info"
              />
              <ElButton
                size="small"
                :loading="closureBusy"
                data-test="closure-advance-clusters"
                @click="advanceClusters"
              >
                {{ t("experiments.detail.closureAdvanceClustersAction") }}
              </ElButton>
            </div>
          </div>
          <p v-if="closureMessage" class="sl-field__hint" data-test="closure-message">
            {{ closureMessage }}
          </p>
        </div>
      </section>

      <ElTabs v-model="activeTab" data-test="experiment-detail-tabs">
        <ElTabPane name="report">
          <template #label>
            <span data-test="experiment-tab-report">{{ t("loop.experimentTabs.report") }}</span>
          </template>
          <section class="sl-stack" data-test="experiment-report">
            <div class="sl-section-head">
              <div class="sl-stack st-7">
                <h2 class="sl-card__title">{{ t("experiments.detail.reportTitle") }}</h2>
                <span
                  v-if="experiment"
                  class="sl-field__hint"
                  data-test="experiment-report-period"
                >
                  {{ reportPeriodLabel }}
                </span>
              </div>
              <span v-if="report" class="sl-field__hint">
                {{ t("experiments.detail.reportComputedAt", { time: formatTime(report.computed_at) }) }}
              </span>
            </div>

            <ErrorState
              v-if="reportError"
              :title="t('common.loadingFailed')"
              :description="reportError"
              :retry-label="t('common.retry')"
              @retry="loadAll({ force: true })"
            />
            <template v-else-if="report">
              <section
                v-if="primaryMetricCard"
                class="sl-card sl-stack"
                data-test="experiment-primary-metric-card"
              >
                <div class="sl-section-head">
                  <div class="sl-stack st-7">
                    <h3 class="sl-card__title">
                      {{ t("experiments.detail.primaryMetricCardTitle") }}
                    </h3>
                    <div class="sl-inline st-8">
                      <strong>{{ primaryMetricCard.metric.name }}</strong>
                      <span class="mono-text sl-field__hint">
                        {{ primaryMetricCard.metric.metric_key }}
                      </span>
                      <StatusBadge
                        :label="metricStatTypeLabel(primaryMetricCard.metric.stat_type)"
                        tone="info"
                      />
                      <StatusBadge
                        :label="metricDirectionLabel(primaryMetricCard.metric.direction)"
                        tone="neutral"
                      />
                    </div>
                  </div>
                  <div class="sl-inline st-9">
                    <StatusBadge
                      :label="decisionLabel(report.suggested_conclusion.type)"
                      :tone="decisionTone(report.suggested_conclusion.type)"
                    />
                    <span class="sl-field__hint">{{ report.suggested_conclusion.reason }}</span>
                  </div>
                </div>
                <div class="sl-form-grid st-10">
                  <div class="sl-field" data-test="experiment-primary-metric-control">
                    <span class="sl-field__label">
                      {{ t("experiments.detail.primaryMetricControlLabel") }}
                    </span>
                    <strong>
                      {{
                        formatMetricValue(
                          primaryMetricCard.metric,
                          primaryMetricCard.control?.value,
                        )
                      }}
                    </strong>
                  </div>
                  <div class="sl-field" data-test="experiment-primary-metric-treatment">
                    <span class="sl-field__label">
                      {{ t("experiments.detail.primaryMetricTreatmentLabel") }}
                    </span>
                    <strong v-if="primaryMetricCard.treatment">
                      {{
                        formatMetricValue(
                          primaryMetricCard.metric,
                          primaryMetricCard.treatment.value,
                        )
                      }}
                    </strong>
                    <span v-else class="sl-field__hint">
                      {{ t("experiments.detail.primaryMetricNoData") }}
                    </span>
                  </div>
                  <div class="sl-field" data-test="experiment-primary-metric-lift">
                    <span class="sl-field__label">
                      {{ t("experiments.detail.primaryMetricLiftLabel") }}
                    </span>
                    <div class="sl-inline st-11">
                      <strong v-if="primaryMetricCard.treatment">
                        {{
                          formatLift(
                            primaryMetricCard.treatment.relative_lift,
                            primaryMetricCard.treatment.is_control,
                          )
                        }}
                      </strong>
                      <span v-else>—</span>
                      <StatusBadge
                        v-if="primaryMetricCard.treatment"
                        :label="significanceLabel(primaryMetricCard.treatment.significance)"
                        :tone="significanceTone(primaryMetricCard.treatment.significance)"
                      />
                    </div>
                  </div>
                  <div class="sl-field" data-test="experiment-primary-metric-pvalue">
                    <span class="sl-field__label">
                      {{ t("experiments.detail.primaryMetricPValueLabel") }}
                    </span>
                    <strong>
                      {{ formatPValue(primaryMetricCard.treatment?.p_value) }}
                    </strong>
                  </div>
                  <div class="sl-field" data-test="experiment-primary-metric-ci">
                    <span class="sl-field__label">
                      {{ t("experiments.detail.primaryMetricCiLabel") }}
                    </span>
                    <strong>
                      {{
                        primaryMetricCard.treatment
                          ? formatMetricCi(primaryMetricCard.treatment)
                          : "—"
                      }}
                    </strong>
                  </div>
                </div>
                <span class="sl-field__hint" data-test="experiment-primary-metric-sample">
                  {{
                    t("experiments.detail.primaryMetricSample", {
                      metric: primaryMetricCard.metric.name,
                      current: sampleSize?.current_total ?? "—",
                      required: sampleSize?.required_total ?? "—",
                    })
                  }}
                </span>
              </section>

              <section
                v-if="metricComparisonRows.length > 0"
                class="sl-card sl-stack"
                data-test="experiment-metrics-table-section"
              >
                <h3 class="sl-card__title">{{ t("experiments.detail.metricsTableTitle") }}</h3>
                <ElTable class="sl-w-full"
                  :data="metricComparisonRows"
                  :empty-text="t('common.empty')"
                  data-test="experiment-metrics-table"
                >
                  <ElTableColumn :label="t('experiments.detail.metricColRole')" width="110">
                    <template #default="{ row }">
                      <StatusBadge
                        :label="metricRoleLabel(row.role)"
                        :tone="
                          row.role === 'primary'
                            ? 'accent'
                            : row.role === 'guardrail'
                              ? 'warning'
                              : 'info'
                        "
                      />
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.metricColMetric')" min-width="180">
                    <template #default="{ row }">
                      <div class="sl-stack st-7">
                        <strong>{{ row.metric.name }}</strong>
                        <span class="mono-text sl-field__hint">{{ row.metric.metric_key }}</span>
                      </div>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.metricColStat')" min-width="160">
                    <template #default="{ row }">
                      <span>
                        {{ metricStatTypeLabel(row.metric.stat_type) }} ·
                        {{ metricDirectionLabel(row.metric.direction) }}
                      </span>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.metricColControl')" width="110">
                    <template #default="{ row }">
                      {{ formatMetricValue(row.metric, row.control?.value) }}
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.metricColTreatment')" min-width="160">
                    <template #default="{ row }">
                      <div class="sl-stack st-7">
                        <span class="sl-field__hint">{{ row.variant.variant_key }}</span>
                        <strong>{{ formatMetricValue(row.metric, row.variant.value) }}</strong>
                      </div>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.metricColLift')" min-width="190">
                    <template #default="{ row }">
                      <div class="experiment-lift-cell">
                        <span class="experiment-lift-cell__value" :class="liftClass(row.variant.relative_lift)">
                          {{ formatLift(row.variant.relative_lift, row.variant.is_control) }}
                        </span>
                        <StatusBadge
                          :label="significanceLabel(row.variant.significance)"
                          :tone="significanceTone(row.variant.significance)"
                        />
                        <span class="sl-field__hint">
                          {{ t("experiments.detail.pValueLabel", { value: formatPValue(row.variant.p_value) }) }}
                        </span>
                      </div>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.metricColCi')" width="130">
                    <template #default="{ row }">{{ formatMetricCi(row.variant) }}</template>
                  </ElTableColumn>
                </ElTable>
              </section>

              <section
                v-if="guardrailResultsList.length > 0"
                class="sl-card sl-stack"
                data-test="experiment-guardrail-results-section"
              >
                <h3 class="sl-card__title">
                  {{ t("experiments.detail.guardrailResultsTitle") }}
                </h3>
                <ElTable class="sl-w-full"
                  :data="guardrailResultsList"
                  data-test="experiment-guardrail-results-table"
                >
                  <ElTableColumn :label="t('experiments.detail.guardrailColMetric')" min-width="180">
                    <template #default="{ row }">
                      <div class="sl-stack st-7">
                        <strong>{{ row.name }}</strong>
                        <span class="mono-text sl-field__hint">{{ row.metric_key }}</span>
                      </div>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.guardrailColRule')" min-width="170">
                    <template #default="{ row }">
                      <span>
                        {{ guardrailOperatorLabel((row as ExperimentGuardrailResult).operator) }}
                        {{ formatGuardrailThreshold(row as ExperimentGuardrailResult) }} ·
                        {{ t("experiments.detail.guardrailMinSample", { count: (row as ExperimentGuardrailResult).min_sample_per_arm }) }}
                      </span>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.guardrailColSeverity')" width="120">
                    <template #default="{ row }">
                      <StatusBadge
                        :label="guardrailSeverityLabel((row as ExperimentGuardrailResult).severity)"
                        :tone="(row as ExperimentGuardrailResult).severity === 'critical' ? 'danger' : 'warning'"
                      />
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.guardrailColVariant')" min-width="260">
                    <template #default="{ row }">
                      <div class="sl-inline st-11">
                        <StatusBadge
                          v-for="variant in row.variants"
                          :key="variant.variant_key"
                          :label="
                            joinWithSeparator([
                              variant.variant_key,
                              formatGuardrailValue(row.metric_key, variant.value),
                              guardrailStatusLabel(variant),
                            ])
                          "
                          :tone="guardrailStatusTone(variant)"
                        />
                      </div>
                    </template>
                  </ElTableColumn>
                </ElTable>
              </section>

              <section
                v-if="projectStore.isSearchAiAnswerEnabled && ((report as any).ai_answer_report || boundAiAnswerVersions.length > 0)"
                class="sl-card sl-stack"
                data-test="experiment-ai-answer-report"
              >
                <div class="sl-section-head">
                  <h3 class="sl-card__title">{{ t("aiAnswer.expPanel.title") }}</h3>
                  <ElTag
                    v-if="(report as any).ai_answer_report"
                    :type="(report as any).ai_answer_report.anti_siphoning.verdict === 'net_positive_zero_click' ? 'success' : (report as any).ai_answer_report.anti_siphoning.verdict === 'siphoning_warning' ? 'danger' : 'info'"
                    size="small"
                  >
                    {{ t(`aiAnswer.expPanel.verdict.${(report as any).ai_answer_report.anti_siphoning.verdict}`) }}
                  </ElTag>
                  <ElTag v-else size="small" type="info">
                    {{ t("aiAnswer.expPanel.awaitingData") }}
                  </ElTag>
                </div>
                <div v-if="boundAiAnswerVersions.length > 0" class="sl-inline sl-wrap st-12">
                  <span class="sl-field__hint">{{ t("aiAnswer.expPanel.boundVersions") }}:</span>
                  <ElTag v-for="ver in boundAiAnswerVersions" :key="ver" size="small" type="success">{{ ver }}</ElTag>
                </div>
                <template v-if="(report as any).ai_answer_report">
                <div class="sl-inline sl-wrap st-13">
                  <span>{{ t("aiAnswer.expPanel.serpCtrDelta") }}: <strong>{{ (report as any).ai_answer_report.anti_siphoning.serp_ctr_delta ?? '—' }}</strong></span>
                  <span>{{ t("aiAnswer.expPanel.cvrDelta") }}: <strong>{{ (report as any).ai_answer_report.anti_siphoning.overall_cvr_delta ?? '—' }}</strong></span>
                  <span>{{ t("aiAnswer.expPanel.gmvDelta") }}: <strong>{{ (report as any).ai_answer_report.anti_siphoning.gmv_delta ?? '—' }}</strong></span>
                  <span>{{ t("aiAnswer.expPanel.resolutionDelta") }}: <strong>{{ (report as any).ai_answer_report.anti_siphoning.session_resolution_delta ?? '—' }}</strong></span>
                </div>
                <ElTable
                  v-if="Array.isArray((report as any).ai_answer_report.variants) && (report as any).ai_answer_report.variants.length > 0"
                  :data="(report as any).ai_answer_report.variants"
                  size="small"
                  data-test="experiment-ai-answer-variant-table"
                >
                  <ElTableColumn prop="variant_key" :label="t('aiAnswer.expPanel.colVariant')" min-width="110" />
                  <ElTableColumn :label="t('aiAnswer.kpi.triggerRate')" width="100">
                    <template #default="{ row }">{{ row.trigger_rate == null ? '—' : `${(row.trigger_rate * 100).toFixed(1)}%` }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('aiAnswer.kpi.positiveRate')" width="110">
                    <template #default="{ row }">{{ row.explicit_positive_rate == null ? '—' : `${(row.explicit_positive_rate * 100).toFixed(1)}%` }}</template>
                  </ElTableColumn>
                  <ElTableColumn prop="citation_clicks" :label="t('aiAnswer.expPanel.colCitationClicks')" width="96" />
                  <ElTableColumn :label="t('aiAnswer.kpi.resolutionRate')" width="110">
                    <template #default="{ row }">{{ row.session_resolution_rate == null ? '—' : `${(row.session_resolution_rate * 100).toFixed(1)}%` }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('aiAnswer.kpi.reformulationRate')" width="105">
                    <template #default="{ row }">{{ row.query_reformulation_rate == null ? '—' : `${(row.query_reformulation_rate * 100).toFixed(1)}%` }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('aiAnswer.expPanel.colAvgTtft')" width="96">
                    <template #default="{ row }">{{ row.avg_ttft_ms == null ? '—' : `${row.avg_ttft_ms}ms` }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('aiAnswer.kpi.avgCost')" width="100">
                    <template #default="{ row }">{{ row.avg_cost_usd == null ? '—' : `$${Number(row.avg_cost_usd).toFixed(4)}` }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('aiAnswer.expPanel.colSerpCtr')" width="96">
                    <template #default="{ row }">{{ row.serp_ctr == null ? '—' : `${(row.serp_ctr * 100).toFixed(2)}%` }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('aiAnswer.expPanel.colOverallCvr')" width="96">
                    <template #default="{ row }">{{ row.overall_cvr == null ? '—' : `${(row.overall_cvr * 100).toFixed(2)}%` }}</template>
                  </ElTableColumn>
                  <ElTableColumn prop="gmv" label="GMV" width="90" />
                </ElTable>
                </template>
                <p v-else class="sl-field__hint" data-test="experiment-ai-answer-empty">
                  {{ t("aiAnswer.expPanel.awaitingDataHint") }}
                </p>
              </section>
          <div class="sl-grid experiment-kpi-grid" data-test="experiment-kpi-grid">
            <MetricTile
              data-test="experiment-kpi-impressions"
              :label="t('experiments.detail.kpiImpressions')"
              :value="formatCount(totalImpressions)"
            />
            <MetricTile
              data-test="experiment-kpi-ctr"
              :label="t('experiments.detail.kpiCtr')"
              :value="formatPercent(overallCtr)"
              tone="info"
            />
            <MetricTile
              data-test="experiment-kpi-cvr"
              :label="t('experiments.detail.kpiConversionRate')"
              :value="formatPercent(overallCvr)"
              tone="accent"
            />
            <MetricTile
              data-test="experiment-kpi-guardrail"
              :label="t('experiments.detail.kpiGuardrail')"
              :value="guardrailStateLabel"
              :hint="guardrailStateHint"
              :tone="guardrailStateTone"
            />
            <MetricTile
              data-test="experiment-kpi-mrr"
              :label="t('p2.experimentDetail.kpiMrr')"
              :value="overallMrr.toFixed(3)"
              tone="success"
            />
            <MetricTile
              data-test="experiment-kpi-rewrite-rate"
              :label="t('p2.experimentDetail.kpiRewriteRate')"
              :value="formatPercent(overallRewriteRate)"
              tone="info"
            />
            <MetricTile
              data-test="experiment-kpi-p95-latency"
              :label="t('p2.experimentDetail.kpiP95Latency')"
              :value="overallP95Latency === null ? '—' : overallP95Latency.toFixed(1)"
              tone="warning"
            />
          </div>

          <section class="sl-card sl-stack" data-test="experiment-sample-progress">
            <h3 class="sl-card__title">{{ t("experiments.detail.sampleSizeTitle") }}</h3>
            <template v-if="sampleSize">
              <div class="sl-inline st-1">
                <span class="sl-field__hint">
                  {{
                    t("experiments.detail.sampleSizeCurrent", {
                      current: sampleSize.current_total,
                      required: sampleSize.required_total ?? "—",
                    })
                  }}
                </span>
                <span class="sl-field__hint">
                  {{ t("experiments.detail.sampleSizeParams", {
                    alpha: sampleSize.alpha,
                    power: sampleSize.power,
                    mde: sampleSize.mde_rel,
                  }) }}
                </span>
                <StatusBadge
                  :label="
                    sampleSize.source === 'planner'
                      ? t('experiments.detail.sampleSizeSourcePlanner')
                      : t('experiments.detail.sampleSizeSourceDefault')
                  "
                  tone="info"
                />
              </div>
              <template v-if="!sampleSizeUnavailable">
                <div class="experiment-sample-progress__track">
                  <div
                    class="experiment-sample-progress__fill"
                    :style="{ width: `${sampleProgressPercent}%` }"
                  />
                </div>
                <span class="sl-field__hint" data-test="experiment-sample-progress-value">
                  {{ sampleProgressPercent }}% ·
                  {{
                    t("experiments.detail.sampleSizeRemaining", {
                      remaining: sampleSize.remaining_total ?? 0,
                    })
                  }}
                </span>
              </template>
              <span
                v-else
                class="sl-field__hint"
                data-test="experiment-sample-progress-unavailable"
              >
                {{ t("experiments.detail.sampleSizeUnavailable") }}
              </span>
            </template>
            <span v-else class="sl-field__hint">
              {{ t("experiments.detail.sampleSizeUnavailable") }}
            </span>
          </section>

          <section class="sl-card sl-stack">
            <h3 class="sl-card__title">{{ t("experiments.detail.variantTableTitle") }}</h3>
            <ElTable class="sl-w-full"
              :data="variantRows"
              :empty-text="t('common.empty')"
              data-test="experiment-variant-table"
            >
              <ElTableColumn :label="t('experiments.detail.colVariant')" min-width="130">
                <template #default="{ row }">
                  <strong>{{ row.variant_key }}</strong>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colRole')" width="110">
                <template #default="{ row }">
                  <StatusBadge
                    :label="
                      row.is_control
                        ? t('experiments.detail.controlRole')
                        : t('experiments.detail.treatmentRole')
                    "
                    :tone="row.is_control ? 'info' : 'accent'"
                  />
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colRuleset')" min-width="130">
                <template #default="{ row }">{{ row.ruleset_version ?? "—" }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colPipeline')" min-width="190">
                <template #default="{ row }">
                  <span class="mono-text" :data-test="`experiment-variant-pipeline-${row.variant_key}`">
                    {{ row.pipeline_label }}
                  </span>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colImpressions')" width="110">
                <template #default="{ row }">{{ formatCount(row.exposures) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colClicks')" width="100">
                <template #default="{ row }">{{ formatCount(row.clicks) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colCtr')" width="110">
                <template #default="{ row }">{{ formatPercent(row.ctr_rate) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colCtrLift')" min-width="190">
                <template #default="{ row }">
                  <div
                    class="experiment-lift-cell"
                    :data-test="`experiment-ctr-lift-${row.variant_key}`"
                  >
                    <template v-if="row.is_control">
                      <span class="sl-field__hint">{{ t("experiments.detail.liftBaseline") }}</span>
                    </template>
                    <template v-else>
                      <span
                        class="experiment-lift-cell__value"
                        :class="liftClass(row.ctr_relative_lift)"
                      >
                        {{ formatLift(row.ctr_relative_lift, row.is_control) }}
                      </span>
                      <StatusBadge
                        :label="significanceLabel(row.ctr_significance)"
                        :tone="significanceTone(row.ctr_significance)"
                      />
                      <span class="sl-field__hint">
                        {{ t("experiments.detail.pValueLabel", { value: formatPValue(row.ctr_p_value) }) }}
                      </span>
                      <span
                        class="sl-field__hint"
                        :data-test="`experiment-ctr-ci-${row.variant_key}`"
                      >
                        {{
                          t("experiments.detail.ciLabel", {
                            value: formatCi(row.ctr_relative_ci_low, row.ctr_relative_ci_high),
                          })
                        }}
                      </span>
                    </template>
                  </div>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colConversions')" width="100">
                <template #default="{ row }">{{ formatCount(row.conversions) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colCvr')" width="110">
                <template #default="{ row }">{{ formatPercent(row.conversion_rate) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colCvrLift')" min-width="190">
                <template #default="{ row }">
                  <div
                    class="experiment-lift-cell"
                    :data-test="`experiment-cvr-lift-${row.variant_key}`"
                  >
                    <template v-if="row.is_control">
                      <span class="sl-field__hint">{{ t("experiments.detail.liftBaseline") }}</span>
                    </template>
                    <template v-else>
                      <span
                        class="experiment-lift-cell__value"
                        :class="liftClass(row.cvr_relative_lift)"
                      >
                        {{ formatLift(row.cvr_relative_lift, row.is_control) }}
                      </span>
                      <StatusBadge
                        :label="significanceLabel(row.cvr_significance)"
                        :tone="significanceTone(row.cvr_significance)"
                      />
                      <span class="sl-field__hint">
                        {{ t("experiments.detail.pValueLabel", { value: formatPValue(row.cvr_p_value) }) }}
                      </span>
                      <span
                        class="sl-field__hint"
                        :data-test="`experiment-cvr-ci-${row.variant_key}`"
                      >
                        {{
                          t("experiments.detail.ciLabel", {
                            value: formatCi(row.cvr_relative_ci_low, row.cvr_relative_ci_high),
                          })
                        }}
                      </span>
                    </template>
                  </div>
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('p2.experimentDetail.colMrr')" width="110">
                <template #default="{ row }">{{ Number(row.first_click_mrr).toFixed(3) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('p2.experimentDetail.colRewrite')" width="110">
                <template #default="{ row }">{{ formatPercent(row.rewrite_rate) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('p2.experimentDetail.colP95')" width="110">
                <template #default="{ row }">
                  {{ row.p95_latency_ms === null ? "—" : `${row.p95_latency_ms} ms` }}
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colZeroResult')" min-width="180">
                <template #default="{ row }">
                  <StatusBadge :label="zeroResultCell(row)" :tone="zeroResultTone(row)" />
                </template>
              </ElTableColumn>
            </ElTable>
          </section>

          <section class="sl-card sl-stack" data-test="experiment-daily-trend">
            <div class="experiment-trend__head">
              <h3 class="sl-card__title">{{ t("experiments.detail.trendTitle") }}</h3>
              <div class="sl-toolbar">
                <ElButton
                  v-for="metric in TREND_METRICS"
                  :key="metric.key"
                  :type="trendMetric === metric.key ? 'primary' : ''"
                  size="small"
                  :data-test="`experiment-trend-metric-${metric.key}`"
                  @click="trendMetric = metric.key"
                >
                  {{ t(metric.labelKey) }}
                </ElButton>
                <ElButton
                  :type="trendGranularity === 'day' ? 'primary' : ''"
                  size="small"
                  data-test="experiment-trend-granularity-day"
                  @click="trendGranularity = 'day'"
                >
                  {{ t("experiments.detail.trendGranularityDay") }}
                </ElButton>
                <ElButton
                  :type="trendGranularity === 'hour' ? 'primary' : ''"
                  size="small"
                  data-test="experiment-trend-granularity-hour"
                  @click="trendGranularity = 'hour'"
                >
                  {{ t("experiments.detail.trendGranularityHour") }}
                </ElButton>
              </div>
            </div>
            <p v-if="dailySeries.length === 0" class="sl-field__hint" data-test="experiment-trend-empty">
              {{ t("experiments.detail.trendEmpty") }}
            </p>
            <template v-else>
              <div class="experiment-trend__legend" data-test="experiment-trend-legend">
                <span
                  v-for="line in trendChart.lines"
                  :key="line.key"
                  class="experiment-trend__legend-item"
                >
                  <span
                    class="experiment-trend__swatch"
                    :class="
                      line.isControl
                        ? 'experiment-trend__swatch--control'
                        : 'experiment-trend__swatch--treatment'
                    "
                  />
                  <span>
                    {{ line.key }} ·
                    {{
                      line.isControl
                        ? t("experiments.detail.trendLegendControl")
                        : t("experiments.detail.trendLegendTreatment")
                    }}
                  </span>
                </span>
              </div>
              <svg
                class="experiment-trend__svg"
                :viewBox="`0 0 ${trendChart.width} ${trendChart.height}`"
                role="img"
                :aria-label="t('experiments.detail.trendAriaLabel')"
                data-test="experiment-trend-svg"
              >
                <line
                  class="experiment-trend__axis"
                  :x1="trendChart.pad.left"
                  :y1="trendChart.pad.top"
                  :x2="trendChart.pad.left"
                  :y2="trendChart.height - trendChart.pad.bottom"
                />
                <line
                  class="experiment-trend__axis"
                  :x1="trendChart.pad.left"
                  :y1="trendChart.height - trendChart.pad.bottom"
                  :x2="trendChart.width - trendChart.pad.right"
                  :y2="trendChart.height - trendChart.pad.bottom"
                />
                <text
                  class="experiment-trend__axis-label"
                  :x="trendChart.pad.left - 8"
                  :y="trendChart.pad.top + 4"
                  text-anchor="end"
                >
                  {{ formatPercent(trendChart.max) }}
                </text>
                <text
                  class="experiment-trend__axis-label"
                  :x="trendChart.pad.left - 8"
                  :y="trendChart.height - trendChart.pad.bottom + 4"
                  text-anchor="end"
                >
                  0%
                </text>
                <g
                  v-for="line in trendChart.lines"
                  :key="line.key"
                  :data-test="`experiment-trend-line-${line.key}`"
                >
                  <polyline
                    fill="none"
                    stroke-width="2"
                    :class="
                      line.isControl
                        ? 'experiment-trend__stroke--control'
                        : 'experiment-trend__stroke--treatment'
                    "
                    :points="line.points.map((point) => `${point.x},${point.y}`).join(' ')"
                  />
                  <circle
                    v-for="point in line.points"
                    :key="`${line.key}-${point.date}`"
                    r="3"
                    :cx="point.x"
                    :cy="point.y"
                    :class="
                      line.isControl
                        ? 'experiment-trend__dot--control'
                        : 'experiment-trend__dot--treatment'
                    "
                  />
                </g>
                <text
                  v-for="label in trendChart.xLabels"
                  :key="label.date"
                  class="experiment-trend__axis-label"
                  :x="label.x"
                  :y="trendChart.height - 10"
                  text-anchor="middle"
                >
                  {{ bucketLabel(label.date) }}
                </text>
              </svg>
            </template>
          </section>

          <section class="sl-card sl-stack" data-test="personalization-slices-panel">
            <div class="sl-section-head">
              <h3 class="sl-card__title">{{ t("personalization.eval.sliceSectionTitle") }}</h3>
              <ElSelect
                v-model="persSliceDimension"
                :placeholder="t('personalization.eval.sliceSectionTitle')"
                style="width: 220px"
                data-test="pers-slice-dim-select"
              >
                <ElOption :label="t('personalization.eval.sliceDimUserMaturity')" value="user_maturity" />
                <ElOption :label="t('personalization.eval.sliceDimProfileCoverage')" value="profile_coverage" />
                <ElOption :label="t('personalization.eval.sliceDimQueryIntent')" value="query_intent" />
              </ElSelect>
            </div>
            <ElTable
              v-if="persSliceRows.length > 0"
              :data="persSliceRows"
              data-test="pers-slice-table"
            >
              <ElTableColumn :label="t('personalization.eval.colSegment')" min-width="130">
                <template #default="{ row }">{{ persSegmentLabel(row.segment) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('personalization.eval.colVariant')" prop="variant_key" min-width="110" />
              <ElTableColumn :label="t('personalization.eval.colCtr')" min-width="100">
                <template #default="{ row }">{{ fmtSlicePct(row.ctr) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('personalization.eval.colCvr')" min-width="100">
                <template #default="{ row }">{{ fmtSlicePct(row.cvr) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('personalization.eval.colGmv')" min-width="100">
                <template #default="{ row }">{{ row.gmv_per_exposure === null ? "—" : Number(row.gmv_per_exposure).toFixed(2) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('personalization.eval.colZeroRate')" min-width="100">
                <template #default="{ row }">{{ fmtSlicePct(row.zero_result_rate) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('personalization.eval.colWelchP')" min-width="120">
                <template #default="{ row }">
                  {{ row.vs_control?.ctr?.p_value !== null && row.vs_control?.ctr?.p_value !== undefined ? row.vs_control.ctr.p_value.toFixed(4) : "—" }}
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('personalization.eval.colCi95')" min-width="160">
                <template #default="{ row }">
                  <span v-if="row.vs_control?.ctr?.ci95_low !== null && row.vs_control?.ctr?.ci95_low !== undefined && row.vs_control?.ctr?.ci95_high !== null && row.vs_control?.ctr?.ci95_high !== undefined">
                    [{{ row.vs_control.ctr.ci95_low.toFixed(4) }}, {{ row.vs_control.ctr.ci95_high.toFixed(4) }}]
                  </span>
                  <span v-else>—</span>
                </template>
              </ElTableColumn>
            </ElTable>
            <p v-else class="sl-field__hint">{{ t("personalization.eval.sliceEmptyHint") }}</p>
          </section>

          <section class="sl-card sl-stack" data-test="experiment-segment-section">
            <div class="sl-section-head">
              <h3 class="sl-card__title">{{ t("p2.experimentDetail.segmentTitle") }}</h3>
              <div
                v-if="sliceDimensionOptions.length > 0"
                class="sl-inline sl-toolbar"
                data-test="experiment-slice-dimensions"
              >
                <span class="sl-field__hint">{{ t("experiments.detail.sliceDimLabel") }}</span>
                <ElButton
                  v-for="option in sliceDimensionOptions"
                  :key="option.key"
                  :type="sliceDimension === option.key ? 'primary' : ''"
                  size="small"
                  :data-test="`experiment-slice-dim-${option.key}`"
                  @click="sliceDimension = option.key"
                >
                  {{ t(option.labelKey) }}
                </ElButton>
              </div>
            </div>
            <ElTable class="sl-w-full"
              :data="displaySliceRows"
              :empty-text="t('common.empty')"
              data-test="experiment-segment-table"
            >
              <ElTableColumn :label="t('experiments.detail.colVariant')" min-width="120">
                <template #default="{ row }">{{ row.variant_key }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('p2.experimentDetail.colSegment')" width="170">
                <template #default="{ row }">{{ row.slice_label }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('p2.experimentDetail.colExposures')" width="90">
                <template #default="{ row }">{{ formatCount(row.exposures) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('p2.experimentDetail.colClicks')" width="90">
                <template #default="{ row }">{{ formatCount(row.clicks) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('p2.experimentDetail.colCtr')" width="100">
                <template #default="{ row }">{{ formatPercent(row.ctr) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colSegmentCtrLift')" width="130">
                <template #default="{ row }">{{ row.ctr_lift }}</template>
              </ElTableColumn>
              <ElTableColumn
                v-if="primaryMetricResult"
                :label="primaryMetricResult.name"
                width="130"
              >
                <template #default="{ row }">{{ row.core_metric_value }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('p2.experimentDetail.colMrr')" width="100">
                <template #default="{ row }">{{ Number(row.first_click_mrr).toFixed(3) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('p2.experimentDetail.colRewrite')" width="100">
                <template #default="{ row }">{{ formatPercent(row.rewrite_rate) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('p2.experimentDetail.colP95')" width="110">
                <template #default="{ row }">
                  {{ row.p95_latency_ms === null ? "—" : `${row.p95_latency_ms} ms` }}
                </template>
              </ElTableColumn>
            </ElTable>
          </section>

          <section class="sl-card sl-stack" data-test="experiment-suggested-conclusion">
            <h3 class="sl-card__title">{{ t("experiments.detail.suggestedTitle") }}</h3>
            <div class="sl-inline st-14">
              <StatusBadge
                :label="decisionLabel(report.suggested_conclusion.type)"
                :tone="decisionTone(report.suggested_conclusion.type)"
              />
              <span v-if="report.suggested_conclusion.variant_key" class="sl-field__hint">
                {{ t("experiments.detail.suggestedVariant") }}:
                {{ report.suggested_conclusion.variant_key }}
              </span>
            </div>
            <p class="sl-card__description">{{ report.suggested_conclusion.reason }}</p>
          </section>
        </template>
          </section>
        </ElTabPane>

        <ElTabPane name="config">
          <template #label>
            <span data-test="experiment-tab-config">{{ t("loop.experimentTabs.config") }}</span>
          </template>
          <div class="sl-stack">
            <section
              v-if="experiment"
              class="sl-card sl-stack"
              data-test="experiment-config-panel"
            >
              <div class="sl-section-head">
                <div class="sl-stack st-7">
                  <h2 class="sl-card__title">{{ t("experiments.detail.configTitle") }}</h2>
                  <p class="sl-card__description">{{ t("experiments.detail.configDescription") }}</p>
                </div>
                <StatusBadge
                  :label="
                    t('experiments.detail.configConfigVersion', {
                      version: experiment.config_version,
                    })
                  "
                  tone="neutral"
                />
              </div>
              <p class="sl-field__hint" data-test="experiment-config-description">
                {{ experiment.description || t("experiments.detail.configNoDescription") }}
              </p>
              <div class="sl-form-grid" data-test="experiment-config-overview">
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.detail.configLayer") }}</span>
                  <span data-test="experiment-config-layer">{{ layerLabel }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.detail.rangeLabel") }}</span>
                  <span data-test="experiment-config-traffic">{{ trafficRangeLabel }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.detail.assignmentUnitLabel") }}</span>
                  <span>{{ unitLabel(experiment.assignment_unit) }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.detail.configUnallocated") }}</span>
                  <span>{{ unallocatedLabel }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.detail.configQuerySet") }}</span>
                  <span class="mono-text">{{ experiment.query_set_id || "—" }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.detail.configLinkedClusters") }}</span>
                  <div
                    v-if="(experiment.linked_cluster_ids ?? []).length > 0"
                    class="sl-inline sl-wrap"
                  >
                    <RouterLink
                      v-for="clusterId in experiment.linked_cluster_ids ?? []"
                      :key="clusterId"
                      :to="`/cases/clusters/${clusterId}`"
                      class="mono-text"
                    >
                      {{ clusterId }}
                    </RouterLink>
                  </div>
                  <span v-else>—</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.detail.configCreatedAt") }}</span>
                  <span>{{ formatTime(experiment.created_at) }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.detail.configStartedAt") }}</span>
                  <span>{{ experiment.started_at ? formatTime(experiment.started_at) : "—" }}</span>
                </div>
              </div>

              <div class="sl-stack" data-test="experiment-config-guardrails">
                <span class="sl-field__label">{{ t("experiments.detail.configGuardrailTitle") }}</span>
                <div class="sl-inline sl-wrap">
                  <StatusBadge
                    v-for="entry in guardrailConfigItems"
                    :key="entry.key"
                    :label="`${entry.label}: ${entry.value}`"
                    tone="info"
                    :data-test="`experiment-config-guardrail-${entry.key}`"
                  />
                </div>
              </div>

              <div
                v-if="analysisConfigRows.length > 0"
                class="sl-stack"
                data-test="experiment-config-analysis"
              >
                <span class="sl-field__label">{{ t("experiments.detail.configAnalysisTitle") }}</span>
                <div class="sl-inline sl-wrap">
                  <StatusBadge
                    v-for="entry in analysisConfigRows"
                    :key="entry.key"
                    :label="`${entry.label}: ${entry.value}`"
                    tone="neutral"
                  />
                </div>
              </div>

              <div class="sl-stack" data-test="experiment-config-variants">
                <span class="sl-field__label">{{ t("experiments.detail.configVariantsTitle") }}</span>
                <p
                  v-if="variantConfigRows.length === 0"
                  class="sl-card__description"
                >
                  {{ t("experiments.detail.configVariantsEmpty") }}
                </p>
                <ElTable class="sl-w-full"
                  v-else
                  :data="variantConfigRows"
                  data-test="experiment-config-variants-table"
                >
                  <ElTableColumn :label="t('experiments.detail.colVariant')" min-width="150">
                    <template #default="{ row }">
                      <strong>{{ row.variant_key }}</strong>
                      <div class="sl-field__hint">{{ row.name }}</div>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.colRole')" width="100">
                    <template #default="{ row }">
                      <StatusBadge
                        :label="
                          row.is_control
                            ? t('experiments.detail.controlRole')
                            : t('experiments.detail.treatmentRole')
                        "
                        :tone="row.is_control ? 'info' : 'accent'"
                      />
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.configColTraffic')" width="150">
                    <template #default="{ row }">
                      <span class="mono-text">{{ row.traffic_label }}</span>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.colRuleset')" min-width="140">
                    <template #default="{ row }">
                      <span class="mono-text">{{ row.ruleset_version || "—" }}</span>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.configColOverlay')" min-width="140">
                    <template #default="{ row }">
                      <span class="mono-text">{{ row.overlay_version || "—" }}</span>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn
                    v-if="projectStore.isSearchAiAnswerEnabled && boundAiAnswerVersions.length > 0"
                    :label="t('aiAnswer.expPanel.boundVersions')"
                    min-width="160"
                  >
                    <template #default="{ row }">
                      <span class="mono-text">{{ row.ai_answer_version || "—" }}</span>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.configColPipeline')" min-width="230">
                    <template #default="{ row }">
                      <div
                        class="sl-stack st-7"
                        :data-test="`experiment-config-variant-pipeline-${row.variant_key}`"
                      >
                        <StatusBadge
                          :label="row.pipeline.label"
                          :tone="row.pipeline.configured ? 'accent' : 'neutral'"
                        />
                        <span v-if="row.pipeline.profile_name" class="sl-field__hint">
                          {{ row.pipeline.profile_name }}
                        </span>
                        <RouterLink
                          v-if="row.pipeline.profile_id"
                          class="sl-field__hint"
                          :to="`/rules/pipelines/${row.pipeline.profile_id}`"
                        >
                          {{ t("experiments.detail.configViewPipeline") }}
                        </RouterLink>
                      </div>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.configColTunables')" min-width="180">
                    <template #default="{ row }">
                      <div
                        v-if="row.pipeline.tunables.length > 0"
                        class="sl-inline sl-wrap"
                      >
                        <StatusBadge
                          v-for="tunable in row.pipeline.tunables"
                          :key="tunable"
                          :label="tunable"
                          tone="info"
                        />
                      </div>
                      <span v-else>—</span>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('experiments.detail.configColPayload')" min-width="180">
                    <template #default="{ row }">
                      <span
                        v-if="row.payload_label !== '—'"
                        class="mono-text"
                        :data-test="`experiment-config-variant-payload-${row.variant_key}`"
                      >
                        {{ row.payload_label }}
                      </span>
                      <span v-else>—</span>
                    </template>
                  </ElTableColumn>
                </ElTable>
              </div>

              <AdvancedJsonDisclosure
                test-id="experiment-config-raw"
                :title="t('experiments.detail.configRawTitle')"
              >
                <pre class="sl-textarea">{{ configJson }}</pre>
              </AdvancedJsonDisclosure>
            </section>

            <section class="sl-card sl-stack" data-test="experiment-lifecycle-events">
              <h2 class="sl-card__title">{{ t("experiments.detail.lifecycleTitle") }}</h2>
              <p v-if="lifecycleEvents.length === 0" class="sl-card__description">
                {{ t("experiments.detail.lifecycleEmpty") }}
              </p>
              <div v-else class="sl-stack">
                <div
                  v-for="event in lifecycleEvents"
                  :key="event.id"
                  class="sl-inline st-15"
                  :data-test="`experiment-lifecycle-event-${event.event_type}`"
                >
                  <StatusBadge :label="lifecycleEventLabel(event)" tone="info" />
                  <span>{{ formatTime(event.created_at) }}</span>
                  <span v-if="event.range_start !== null && event.range_end !== null" class="sl-field__hint">
                    {{ event.range_start }}-{{ event.range_end }}
                  </span>
                  <span v-if="event.reason" class="sl-field__hint">{{ event.reason }}</span>
                  <span v-if="event.actor_id" class="sl-field__hint">{{ event.actor_id }}</span>
                </div>
              </div>
            </section>
          </div>
        </ElTabPane>

        <ElTabPane name="alerts">
          <template #label>
            <span data-test="experiment-tab-alerts">{{ t("loop.experimentTabs.alerts", { count: alerts.length }) }}</span>
          </template>
          <section class="sl-card sl-stack" data-test="experiment-alerts">
        <h2 class="sl-card__title">{{ t("experiments.detail.alertsTitle") }}</h2>
        <span v-if="alertsError" class="sl-form-error">{{ alertsError }}</span>
        <ElTable class="sl-w-full"
          v-if="alerts.length > 0"
          :data="alerts"
          row-key="id"
          data-test="experiment-alerts-table"
        >
          <ElTableColumn :label="t('experiments.detail.alertType')" min-width="160">
            <template #default="{ row }">
              <span :title="row.alert_type">{{ formatAlertTypeLabel(row.alert_type) }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('experiments.detail.alertSeverity')" width="120">
            <template #default="{ row }">
              <StatusBadge
                :label="formatSeverityLabel(row.severity)"
                :title="row.severity"
                :tone="severityTone(row.severity)"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('experiments.detail.alertVariant')" width="120">
            <template #default="{ row }">{{ row.variant_key ?? "—" }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('experiments.detail.alertMessage')" min-width="220">
            <template #default="{ row }">{{ row.message }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('experiments.detail.alertSuggested')" width="140">
            <template #default="{ row }">{{ formatDecisionLabel(row.suggested_conclusion) }}</template>
          </ElTableColumn>
        </ElTable>
        <p v-else class="sl-card__description">{{ t("experiments.detail.alertsEmpty") }}</p>
      </section>
        </ElTabPane>

        <ElTabPane name="interpret">
          <template #label>
            <span data-test="experiment-tab-interpret">{{ t("loop.experimentTabs.interpret") }}</span>
          </template>
          <section class="sl-card sl-stack" data-test="experiment-ai-interpret">
        <AiCapabilityNotice
          v-if="!experimentAssistEnabled"
          capability="experiment_assist"
          :master-disabled="masterAiDisabled"
          compact
        />
        <AiInsightCard
          :title="t('experiments.detail.aiTitle')"
          :summary="aiSummary"
          :loading="interpreting || (loading && !interpretation)"
          :source="interpretation?.source ?? 'deterministic'"
        >
          <p v-if="interpretError" class="sl-form-error" role="alert">{{ interpretError }}</p>
          <template v-if="interpretation">
            <div class="sl-inline st-14">
              <StatusBadge
                :label="`${interpretation.recommendation} · ${decisionLabel(interpretation.recommendation)}`"
                :tone="decisionTone(interpretation.recommendation)"
              />
              <StatusBadge
                :label="`${t('experiments.detail.aiConfidence')}: ${confidenceLabel(interpretation.confidence)}`"
                tone="info"
              />
              <StatusBadge
                v-if="interpretation.variant_key"
                :label="`${t('experiments.detail.aiVariant')}: ${interpretation.variant_key}`"
                tone="neutral"
              />
              <StatusBadge
                :label="`${t('experiments.detail.aiSource')}: ${interpretation.source}`"
                tone="info"
              />
            </div>
            <div class="sl-field">
              <span class="sl-field__label">{{ t("experiments.detail.aiRecommendation") }}</span>
              <span>{{ interpretation.recommendation }} · {{ decisionLabel(interpretation.recommendation) }}</span>
            </div>
            <div class="sl-field">
              <span class="sl-field__label">{{ t("experiments.detail.aiReasons") }}</span>
              <ul class="sl-stack st-16">
                <li v-for="(reason, index) in interpretation.reasons" :key="index">
                  {{ reason }}
                </li>
              </ul>
            </div>
            <div class="sl-inline">
              <ElButton
                type="primary"
                size="small"
                data-test="experiment-adopt-recommendation"
                @click="adoptRecommendation"
              >
                {{ t("experiments.detail.aiAdoptAction") }}
              </ElButton>
            </div>
          </template>
        </AiInsightCard>
        <div class="sl-inline">
          <ElTooltip
            :content="experimentAssistDisabledTip"
            :disabled="experimentAssistEnabled"
            placement="top"
          >
            <span class="experiment-tooltip-trigger">
              <ElButton
                size="small"
                :loading="interpreting"
                :disabled="!experimentAssistEnabled"
                data-test="experiment-ai-interpret-run"
                @click="runInterpret"
              >
                {{
                  interpreting
                    ? t("experiments.detail.aiInterpreting")
                    : t("experiments.detail.aiInterpretAction")
                }}
              </ElButton>
            </span>
          </ElTooltip>
          <span class="sl-field__hint">{{ t("experiments.detail.sendEvalHint") }}</span>
        </div>
      </section>
        </ElTabPane>
      </ElTabs>
    </template>

    <ElDialog
      v-model="conclusionVisible"
      :title="t('experiments.detail.conclusionTitle')"
      width="640px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="experiment-conclusion-dialog">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.decisionLabel") }}</span>
          <ElSelect
            v-model="conclusionDecision"
            data-test="conclusion-decision"
            :placeholder="t('experiments.detail.decisionLabel')"
          >
            <ElOption v-for="decision in DECISIONS" :key="decision" :value="decision" :label="decisionLabel(decision) + ' (' + decision + ')'" />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.variantLabel") }}</span>
          <ElSelect
            v-model="conclusionVariant"
            data-test="conclusion-variant"
            :empty-values="[undefined, null]"
            :placeholder="t('experiments.detail.variantNone')"
          >
            <ElOption value="" :label="t('experiments.detail.variantNone')" />
            <ElOption v-for="variant in experiment?.variants ?? []" :key="variant.variant_key" :value="variant.variant_key" :label="variant.variant_key + ' · ' + variant.name" />
          </ElSelect>
        </label>
        <div class="sl-field" data-test="conclusion-variant-versions">
          <span class="sl-field__label">{{ t("experiments.detail.conclusionVariantVersions") }}</span>
          <div class="sl-inline st-14">
            <StatusBadge
              v-for="entry in variantPolicySummaries"
              :key="entry.variant_key"
              :label="
                joinWithSeparator([
                  entry.variant_key,
                  entry.ruleset_version,
                  entry.pipeline_version,
                ])
              "
              :tone="entry.is_control ? 'info' : 'accent'"
            />
          </div>
        </div>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.reasonLabel") }}</span>
          <textarea
            v-model="conclusionReason"
            class="sl-textarea"
            :placeholder="t('experiments.detail.reasonPlaceholder')"
            data-test="conclusion-reason"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.clusterIdsLabel") }}</span>
          <ElSelect
            v-model="conclusionClusterIds"
            multiple
            filterable
            clearable
            :loading="clusterOptionsLoading"
            :placeholder="t('experiments.detail.clusterIdsPlaceholder')"
            class="experiment-cluster-select"
            data-test="conclusion-cluster-ids"
          >
            <ElOption
              v-for="cluster in clusterOptions"
              :key="cluster.cluster_id"
              :label="`${cluster.title} (${cluster.cluster_id})`"
              :value="cluster.cluster_id"
            />
          </ElSelect>
          <span v-if="clusterOptionsLoading" class="sl-field__hint">
            {{ t("experiments.detail.clusterLoading") }}
          </span>
          <span
            v-else-if="clusterOptionsError"
            class="sl-field__hint"
            data-test="conclusion-cluster-error"
          >
            {{ clusterOptionsError }}
          </span>
          <span v-else-if="clusterOptions.length === 0" class="sl-field__hint">
            {{ t("experiments.detail.clusterEmpty") }}
          </span>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.keyMetricsLabel") }}</span>
          <ElInput v-model="conclusionKeyMetrics" :placeholder="t('experiments.detail.keyMetricsPlaceholder')" data-test="conclusion-key-metrics" />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.conclusionNoteLabel") }}</span>
          <textarea
            v-model="conclusionNote"
            class="sl-textarea"
            :placeholder="t('experiments.detail.conclusionNotePlaceholder')"
            data-test="conclusion-note"
          />
        </label>
        <details class="experiment-conclusion-advanced" data-test="conclusion-advanced">
          <summary>{{ t("experiments.detail.advancedEvidenceSummary") }}</summary>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("experiments.detail.evidenceLabel") }}</span>
            <textarea
              v-model="conclusionEvidence"
              class="sl-textarea"
              :placeholder="t('experiments.detail.evidencePlaceholder')"
              data-test="conclusion-evidence"
            />
          </label>
        </details>
        <label v-if="conclusionDecision === 'rollout'" class="sl-inline">
          <input
            v-model="conclusionActivateWinner"
            type="checkbox"
            data-test="conclusion-activate-winner"
          />
          <span>{{ t("experiments.detail.conclusionActivateWinnerLabel") }}</span>
        </label>
        <p class="sl-field__hint">{{ t("experiments.detail.humanConfirmHint") }}</p>
        <p v-if="conclusionError" class="sl-form-error" role="alert" data-test="conclusion-error">
          {{ conclusionError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="conclusionVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="concluding"
          data-test="conclusion-submit"
          @click="submitConclusion"
        >
          {{
            concluding
              ? t("experiments.detail.conclusionSubmitting")
              : t("experiments.detail.conclusionSubmit")
          }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="pauseDialogVisible"
      :title="t('experiments.detail.pauseConfirmTitle')"
      width="480px"
      align-center
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="experiment-pause-dialog">
        <p class="sl-card__description">
          {{ t("experiments.detail.pauseConfirmMessage", { name: experiment?.name ?? "" }) }}
        </p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.reasonLabel") }}</span>
          <textarea
            v-model="pauseReason"
            class="sl-textarea"
            :placeholder="t('experiments.detail.pauseReasonPlaceholder')"
            data-test="pause-reason"
          />
        </label>
        <p v-if="pauseError" class="sl-form-error" role="alert" data-test="pause-error">
          {{ pauseError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="pauseDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="pausing"
          data-test="pause-confirm"
          @click="submitPause"
        >
          {{ t("common.confirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="resumeDialogVisible"
      :title="t('experiments.detail.resumeConfirmTitle')"
      width="480px"
      align-center
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="experiment-resume-dialog">
        <p class="sl-card__description">
          {{ t("experiments.detail.resumeConfirmMessage", { name: experiment?.name ?? "" }) }}
        </p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.reasonLabel") }}</span>
          <textarea
            v-model="resumeReason"
            class="sl-textarea"
            :placeholder="t('experiments.detail.resumeReasonPlaceholder')"
            data-test="resume-reason"
          />
        </label>
        <p v-if="resumeError" class="sl-form-error" role="alert" data-test="resume-error">
          {{ resumeError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="resumeDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="resuming"
          data-test="resume-confirm"
          @click="submitResume"
        >
          {{ t("common.confirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="rampDialogVisible"
      :title="t('experiments.detail.rampTitle')"
      width="520px"
      align-center
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="experiment-ramp-dialog">
        <p class="sl-card__description">
          {{ t("experiments.detail.rampHint", { start: experiment?.range_start ?? 0 }) }}
        </p>
        <div class="sl-inline st-14">
          <ElButton
            v-for="preset in RAMP_PRESETS"
            :key="preset"
            :type="rampPreset === preset ? 'primary' : ''"
            size="small"
            :data-test="`ramp-preset-${preset}`"
            @click="rampPreset = preset"
          >
            {{ preset }}%
          </ElButton>
          <ElButton
            :type="rampPreset === 'custom' ? 'primary' : ''"
            size="small"
            data-test="ramp-preset-custom"
            @click="rampPreset = 'custom'"
          >
            {{ t("experiments.detail.rampCustom") }}
          </ElButton>
        </div>
        <label v-if="rampPreset === 'custom'" class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.rampCustomLabel") }}</span>
          <ElInput v-model="rampCustomPct" type="number" min="1" max="100" data-test="ramp-custom-pct" />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.reasonLabel") }}</span>
          <textarea
            v-model="rampReason"
            class="sl-textarea"
            :placeholder="t('experiments.detail.rampReasonPlaceholder')"
            data-test="ramp-reason"
          />
        </label>
        <p v-if="rampError" class="sl-form-error" role="alert" data-test="ramp-error">
          {{ rampError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="rampDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="rampSubmitting"
          data-test="ramp-confirm"
          @click="submitRamp"
        >
          {{ t("common.confirm") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.st-1 {
  flex-wrap: wrap;
  gap: 12px;
}

.st-2 {
  justify-content: space-between;
  gap: 8px;
}

.st-3 {
  gap: 8px;
}

.st-4 {
  justify-content: space-between;
  flex-wrap: wrap;
}

.st-5 {
  gap: 12px;
}

.st-6 {
  gap: 6px;
}

.st-7 {
  gap: 2px;
}

.st-8 {
  gap: 8px;
  flex-wrap: wrap;
}

.st-9 {
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}

.st-10 {
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
}

.st-11 {
  gap: 6px;
  flex-wrap: wrap;
}

.st-12 {
  gap: 8px;
  font-size: 12px;
}

.st-13 {
  gap: 20px;
  font-size: 13px;
}

.st-14 {
  flex-wrap: wrap;
}

.st-15 {
  flex-wrap: wrap;
  gap: 8px;
}

.st-16 {
  margin: 0;
  padding-left: 18px;
}

.st-17 {
  justify-content: flex-end;
}
.experiment-kpi-grid {
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--space-3);
  align-items: stretch;
}
.experiment-lift-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.experiment-tooltip-trigger {
  display: inline-flex;
}

.experiment-lift-cell__value {
  font-family: var(--font-mono);
  font-weight: 600;
}

.experiment-lift-cell__value--up {
  color: var(--success-on-tint);
}

.experiment-lift-cell__value--down {
  color: var(--danger-on-tint);
}

.experiment-trend__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.experiment-trend__legend {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}

.experiment-trend__legend-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-secondary);
}

.experiment-trend__swatch {
  display: inline-block;
  width: 24px;
  border-top: 2px solid var(--viz-blue);
}

.experiment-trend__swatch--control {
  border-top-style: dashed;
  border-top-color: var(--text-muted);
}

.experiment-trend__swatch--treatment {
  border-top-color: var(--viz-blue);
}

.experiment-trend__svg {
  display: block;
  width: 100%;
  height: auto;
}

.experiment-trend__axis {
  stroke: var(--line-strong);
  stroke-width: 1;
}

.experiment-trend__axis-label {
  fill: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.experiment-trend__stroke--control {
  stroke: var(--text-muted);
  stroke-dasharray: 6 4;
}

.experiment-trend__stroke--treatment {
  stroke: var(--viz-blue);
}

.experiment-trend__dot--control {
  fill: var(--text-muted);
}

.experiment-trend__dot--treatment {
  fill: var(--viz-blue);
}

.experiment-cluster-select {
  width: 100%;
}

.experiment-conclusion-advanced {
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
}

.experiment-conclusion-advanced summary {
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
}

.experiment-conclusion-advanced .sl-field {
  margin-top: 12px;
}

.experiment-sample-progress__track {
  width: 100%;
  height: 10px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--surface-muted);
  border: 1px solid var(--line);
}

.experiment-sample-progress__fill {
  height: 100%;
  background: var(--accent);
}

.mono-text {
  font-family: var(--font-mono);
  font-size: 12px;
}

.experiment-compact-banner {
  padding: 12px 16px;
}

.experiment-compact-banner__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.experiment-closure-inline {
  border-top: 1px solid var(--line);
  padding-top: 10px;
}
</style>
