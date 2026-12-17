<script setup lang="ts">
import { ElButton, ElDialog, ElMessage, ElTable, ElTableColumn } from "element-plus";
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import {
  experimentsApi,
  type Experiment,
  type ExperimentAlert,
  type ExperimentConclusion,
  type ExperimentConclusionDecision,
  type ExperimentInterpretation,
  type ExperimentReport,
} from "../../api/client";
import AppButton from "../../ui-kit/AppButton.vue";
import AiInsightCard from "../../ui-kit/AiInsightCard.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";
import {
  formatAlertTypeLabel,
  formatDecisionLabel,
  formatSeverityLabel,
} from "../../utils/labels";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();

const experimentId = computed(() => String(route.params.id ?? ""));
const DECISIONS: readonly ExperimentConclusionDecision[] = [
  "rollout",
  "rollback",
  "extend",
  "investigate",
  "investigate_relevance",
];

const experiment = ref<Experiment | null>(null);
const report = ref<ExperimentReport | null>(null);
const alerts = ref<ExperimentAlert[]>([]);
const loading = ref(false);
const loadError = ref("");
const reportError = ref("");
const alertsError = ref("");

const starting = ref(false);
const interpreting = ref(false);
const interpretError = ref("");
const interpretation = ref<ExperimentInterpretation | null>(null);

const conclusionVisible = ref(false);
const conclusionDecision = ref<ExperimentConclusionDecision>("rollout");
const conclusionVariant = ref("");
const conclusionReason = ref("");
const conclusionEvidence = ref("");
const conclusionClusterIds = ref("");
const conclusionError = ref("");
const concluding = ref(false);
const lastConclusion = ref<ExperimentConclusion | null>(null);
const lastEventPublished = ref(false);
const activeTab = ref<"report" | "alerts" | "interpret">("report");

interface VariantComparisonRow {
  variant_key: string;
  is_control: boolean;
  ruleset_version: string | null;
  exposures: number;
  clicks: number;
  ctr_rate: number;
  conversions: number;
  conversion_rate: number;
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
    return {
      variant_key: variant.variant_key,
      is_control: variant.is_control,
      ruleset_version: variant.ruleset_version,
      exposures: ctr?.exposures ?? cvr?.exposures ?? zero?.exposures ?? 0,
      clicks: ctr?.clicks ?? ctr?.count ?? 0,
      ctr_rate: ctr?.rate ?? 0,
      conversions: cvr?.conversions ?? cvr?.count ?? 0,
      conversion_rate: cvr?.rate ?? 0,
      zero_result_rate: zero?.rate ?? null,
      zero_breached: Boolean(zero?.breached),
      first_click_mrr: variant.first_click_mrr ?? 0,
      rewrite_rate: variant.rewrite_rate ?? 0,
      p95_latency_ms: variant.p95_latency_ms ?? null,
    };
  });
});

const overallMrr = computed(() => {
  const variants = report.value?.variants ?? [];
  if (variants.length === 0) return 0;
  return (
    variants.reduce((sum, variant) => sum + (variant.first_click_mrr ?? 0), 0) /
    variants.length
  );
});
const overallRewriteRate = computed(() => {
  const rows = variantRows.value;
  const exposures = rows.reduce((sum, row) => sum + row.exposures, 0);
  if (exposures === 0) return 0;
  return rows.reduce((sum, row) => sum + row.rewrite_rate * row.exposures, 0) / exposures;
});
const overallP95Latency = computed<number | null>(() => {
  const values = variantRows.value
    .map((row) => row.p95_latency_ms)
    .filter((value): value is number => typeof value === "number");
  return values.length > 0 ? Math.max(...values) : null;
});
const segmentRows = computed(() => report.value?.segment_breakdown ?? report.value?.segments ?? []);
const srmBreached = computed(() => Boolean(report.value?.srm?.breached));

function segmentLabel(bucket: unknown): string {
  if (typeof bucket !== "string" || !bucket) return "—";
  const key = `p2.experimentDetail.segments.${bucket}`;
  const translated = t(key);
  return translated === key ? bucket : translated;
}

const totalImpressions = computed(() =>
  variantRows.value.reduce((sum, row) => sum + row.exposures, 0),
);
const totalClicks = computed(() =>
  variantRows.value.reduce((sum, row) => sum + row.clicks, 0),
);
const totalConversions = computed(() =>
  variantRows.value.reduce((sum, row) => sum + row.conversions, 0),
);
const overallCtr = computed(() =>
  totalImpressions.value > 0 ? totalClicks.value / totalImpressions.value : 0,
);
const overallCvr = computed(() =>
  totalImpressions.value > 0 ? totalConversions.value / totalImpressions.value : 0,
);

const guardrailStateLabel = computed(() => {
  const guardrail = report.value?.guardrail_zero_result;
  if (guardrail === undefined || guardrail === null) {
    return t("experiments.detail.guardrailNotConfigured");
  }
  return guardrail.breached
    ? t("experiments.detail.guardrailBreached")
    : t("experiments.detail.guardrailHealthy");
});

const guardrailStateTone = computed<StatusTone>(() => {
  const guardrail = report.value?.guardrail_zero_result;
  if (guardrail === undefined || guardrail === null) return "info";
  return guardrail.breached ? "danger" : "success";
});

const guardrailStateHint = computed(() => {
  const guardrail = report.value?.guardrail_zero_result;
  if (!guardrail) return "";
  return `${formatPercent(guardrail.threshold)}`;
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
    Boolean(current.guardrail_zero_result?.breached) ||
    alerts.value.some((alert) => alert.alert_type === "zero_result_guardrail");
  const srmBreached = alerts.value.some((alert) =>
    alert.alert_type.toLowerCase().includes("srm"),
  );
  const underpowered = totalExposures < 30;
  return {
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

async function loadAll() {
  loading.value = true;
  loadError.value = "";
  reportError.value = "";
  alertsError.value = "";
  try {
    experiment.value = await experimentsApi.getExperiment(experimentId.value);
  } catch {
    loadError.value = t("experiments.detail.loadFailed");
    loading.value = false;
    return;
  }
  const [reportResult, alertsResult] = await Promise.allSettled([
    experimentsApi.getReport(experimentId.value),
    experimentsApi.listExperimentAlerts(experimentId.value),
  ]);
  if (reportResult.status === "fulfilled") {
    report.value = reportResult.value;
    await runInterpret();
  } else {
    report.value = null;
    reportError.value = t("experiments.detail.reportLoadFailed");
  }
  if (alertsResult.status === "fulfilled") {
    alerts.value = alertsResult.value;
  } else {
    alerts.value = [];
    alertsError.value = t("experiments.detail.alertsLoadFailed");
  }
  loading.value = false;
}

async function startExperiment() {
  starting.value = true;
  try {
    experiment.value = await experimentsApi.startExperiment(experimentId.value);
    ElMessage.success(t("experiments.detail.startDone"));
  } catch {
    ElMessage.error(t("experiments.detail.startFailed"));
  } finally {
    starting.value = false;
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
  conclusionClusterIds.value = "";
  conclusionError.value = "";
  conclusionVisible.value = true;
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
  let evidence: Record<string, unknown> = {};
  const evidenceText = conclusionEvidence.value.trim();
  if (evidenceText) {
    try {
      const parsed = JSON.parse(evidenceText) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("invalid");
      }
      evidence = { ...(parsed as Record<string, unknown>) };
    } catch {
      conclusionError.value = t("experiments.detail.evidenceInvalid");
      return;
    }
  }
  const clusterIds = Array.from(
    new Set(
      conclusionClusterIds.value
        .split(/[\s,]+/u)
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
  };
  if (Object.keys(evidence).length > 0) body.evidence = evidence;
  if (clusterIds.length > 0) body.cluster_ids = clusterIds;
  concluding.value = true;
  try {
    const result = await experimentsApi.confirmConclusion(experimentId.value, body);
    lastConclusion.value = result.conclusion;
    lastEventPublished.value = result.event_published;
    conclusionVisible.value = false;
    ElMessage.success(t("experiments.detail.conclusionSubmitted"));
    await loadAll();
  } catch {
    conclusionError.value = t("experiments.detail.conclusionFailed");
  } finally {
    concluding.value = false;
  }
}

function sendToEval() {
  const queries = parsedQuerySetQueryList(experiment.value?.query_set);
  const activeAlert = alerts.value[0];
  const variantKey =
    activeAlert?.variant_key ?? report.value?.suggested_conclusion.variant_key ?? "";
  const query: Record<string, string> = {
    experiment_id: experimentId.value,
  };
  if (experiment.value?.name) query.experiment_name = experiment.value.name;
  if (queries.length > 0) query.queries = queries.join("\n");
  if (activeAlert?.alert_type) query.alert_type = activeAlert.alert_type;
  if (variantKey) query.variant_key = variantKey;
  if (lastConclusion.value?.evidence && typeof lastConclusion.value.evidence === "object") {
    const ids = (lastConclusion.value.evidence as { cluster_ids?: unknown }).cluster_ids;
    if (Array.isArray(ids) && typeof ids[0] === "string") query.cluster_id = ids[0];
  }
  void router.push({ path: "/eval/rounds", query });
}

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="experiment-detail-page">
    <PageHeader
      :eyebrow="t('experiments.detail.eyebrow')"
      :title="experiment?.name ?? t('experiments.detail.titleFallback')"
      :subtitle="t('experiments.detail.subtitle')"
    >
      <template #meta>
        <div v-if="experiment" class="sl-inline" style="flex-wrap: wrap; gap: 12px">
          <span class="sl-field__hint">
            {{ t("experiments.detail.rangeLabel") }}: {{ experiment.range_start }}-{{ experiment.range_end }}
          </span>
          <span class="sl-field__hint">
            {{ t("experiments.detail.assignmentUnitLabel") }}: {{ unitLabel(experiment.assignment_unit) }}
          </span>
          <span class="sl-field__hint">
            {{ t("experiments.detail.guardrailLabel") }}:
            {{ experiment.guardrail_zero_result_max ?? "—" }}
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
        <AppButton
          v-if="experiment?.status === 'draft'"
          variant="primary"
          size="sm"
          :loading="starting"
          test-id="experiment-start"
          @click="startExperiment"
        >
          {{ starting ? t("experiments.detail.starting") : t("experiments.detail.startAction") }}
        </AppButton>
        <AppButton
          variant="secondary"
          size="sm"
          :loading="loading"
          test-id="experiment-refresh"
          @click="loadAll"
        >
          {{ t("experiments.detail.refreshAction") }}
        </AppButton>
        <AppButton
          variant="secondary"
          size="sm"
          test-id="experiment-conclusion-open"
          @click="openConclusionDialog()"
        >
          {{ t("experiments.detail.conclusionOpenAction") }}
        </AppButton>
        <AppButton
          variant="secondary"
          size="sm"
          test-id="experiment-send-eval"
          @click="sendToEval"
        >
          {{ t("experiments.detail.sendEvalAction") }}
        </AppButton>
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
      <section v-if="lastConclusion" class="sl-card sl-stack" data-test="experiment-conclusion-result">
        <h2 class="sl-card__title">{{ t("experiments.detail.currentConclusionTitle") }}</h2>
        <div class="sl-inline" style="flex-wrap: wrap">
          <StatusBadge
            :label="decisionLabel(lastConclusion.decision)"
            :tone="decisionTone(lastConclusion.decision)"
          />
          <span v-if="lastConclusion.variant_key">{{ lastConclusion.variant_key }}</span>
          <span>{{ lastConclusion.reason }}</span>
          <span class="sl-field__hint">
            {{
              lastEventPublished
                ? t("experiments.detail.eventsPublished")
                : t("experiments.detail.eventsNotPublished")
            }}
          </span>
        </div>
        <span class="sl-field__hint">{{ t("experiments.detail.conclusionSubmitted") }}</span>
      </section>

      <div class="sl-toolbar" data-test="experiment-detail-tabs">
        <AppButton
          :variant="activeTab === 'report' ? 'primary' : 'secondary'"
          size="sm"
          test-id="experiment-tab-report"
          @click="activeTab = 'report'"
        >
          {{ t("loop.experimentTabs.report") }}
        </AppButton>
        <AppButton
          :variant="activeTab === 'alerts' ? 'primary' : 'secondary'"
          size="sm"
          test-id="experiment-tab-alerts"
          @click="activeTab = 'alerts'"
        >
          {{ t("loop.experimentTabs.alerts", { count: alerts.length }) }}
        </AppButton>
        <AppButton
          :variant="activeTab === 'interpret' ? 'primary' : 'secondary'"
          size="sm"
          test-id="experiment-tab-interpret"
          @click="activeTab = 'interpret'"
        >
          {{ t("loop.experimentTabs.interpret") }}
        </AppButton>
      </div>

      <section v-show="activeTab === 'report'" class="sl-stack" data-test="experiment-report">
        <div class="sl-section-head">
          <h2 class="sl-card__title">{{ t("experiments.detail.reportTitle") }}</h2>
          <span v-if="report" class="sl-field__hint">
            {{ t("experiments.detail.reportComputedAt", { time: formatTime(report.computed_at) }) }}
          </span>
        </div>

        <ErrorState
          v-if="reportError"
          :title="t('common.loadingFailed')"
          :description="reportError"
          :retry-label="t('common.retry')"
          @retry="loadAll"
        />
        <template v-else-if="report">
          <div
            v-if="srmBreached"
            class="sl-banner sl-banner--danger"
            role="alert"
            data-test="experiment-srm-banner"
          >
            {{ t("p2.experimentDetail.srmBreached") }}
            <span v-if="report.srm">
              (χ² = {{ report.srm.chi2.toFixed(3) }}, p = {{ report.srm.p_value.toExponential(3) }})
            </span>
          </div>
          <div class="sl-form-grid">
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

          <section class="sl-card sl-stack">
            <h3 class="sl-card__title">{{ t("experiments.detail.variantTableTitle") }}</h3>
            <ElTable
              :data="variantRows"
              :empty-text="t('common.empty')"
              data-test="experiment-variant-table"
              style="width: 100%"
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
              <ElTableColumn :label="t('experiments.detail.colImpressions')" width="110">
                <template #default="{ row }">{{ formatCount(row.exposures) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colClicks')" width="100">
                <template #default="{ row }">{{ formatCount(row.clicks) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colCtr')" width="110">
                <template #default="{ row }">{{ formatPercent(row.ctr_rate) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colConversions')" width="100">
                <template #default="{ row }">{{ formatCount(row.conversions) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('experiments.detail.colCvr')" width="110">
                <template #default="{ row }">{{ formatPercent(row.conversion_rate) }}</template>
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

          <section class="sl-card sl-stack" data-test="experiment-segment-section">
            <h3 class="sl-card__title">{{ t("p2.experimentDetail.segmentTitle") }}</h3>
            <ElTable
              :data="segmentRows"
              :empty-text="t('common.empty')"
              data-test="experiment-segment-table"
              style="width: 100%"
            >
              <ElTableColumn :label="t('experiments.detail.colVariant')" min-width="120">
                <template #default="{ row }">{{ row.variant_key }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('p2.experimentDetail.colSegment')" width="140">
                <template #default="{ row }">{{ segmentLabel(row.query_bucket) }}</template>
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
            <div class="sl-inline" style="flex-wrap: wrap">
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

      <section v-show="activeTab === 'alerts'" class="sl-card sl-stack" data-test="experiment-alerts">
        <h2 class="sl-card__title">{{ t("experiments.detail.alertsTitle") }}</h2>
        <span v-if="alertsError" class="sl-form-error">{{ alertsError }}</span>
        <ElTable
          v-if="alerts.length > 0"
          :data="alerts"
          row-key="id"
          data-test="experiment-alerts-table"
          style="width: 100%"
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

      <section v-show="activeTab === 'interpret'" class="sl-card sl-stack" data-test="experiment-ai-interpret">
        <AiInsightCard
          :title="t('experiments.detail.aiTitle')"
          :summary="aiSummary"
          :loading="interpreting || (loading && !interpretation)"
          :source="interpretation?.source ?? 'deterministic'"
        >
          <p v-if="interpretError" class="sl-form-error" role="alert">{{ interpretError }}</p>
          <template v-if="interpretation">
            <div class="sl-inline" style="flex-wrap: wrap">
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
              <ul class="sl-stack" style="margin: 0; padding-left: 18px">
                <li v-for="(reason, index) in interpretation.reasons" :key="index">
                  {{ reason }}
                </li>
              </ul>
            </div>
            <div class="sl-inline">
              <AppButton
                variant="primary"
                size="sm"
                test-id="experiment-adopt-recommendation"
                @click="adoptRecommendation"
              >
                {{ t("experiments.detail.aiAdoptAction") }}
              </AppButton>
            </div>
          </template>
        </AiInsightCard>
        <div class="sl-inline">
          <AppButton
            variant="secondary"
            size="sm"
            :loading="interpreting"
            test-id="experiment-ai-interpret-run"
            @click="runInterpret"
          >
            {{
              interpreting
                ? t("experiments.detail.aiInterpreting")
                : t("experiments.detail.aiInterpretAction")
            }}
          </AppButton>
          <span class="sl-field__hint">{{ t("experiments.detail.sendEvalHint") }}</span>
        </div>
      </section>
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
          <select v-model="conclusionDecision" class="sl-select" data-test="conclusion-decision">
            <option v-for="decision in DECISIONS" :key="decision" :value="decision">
              {{ decisionLabel(decision) }} ({{ decision }})
            </option>
          </select>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.variantLabel") }}</span>
          <select v-model="conclusionVariant" class="sl-select" data-test="conclusion-variant">
            <option value="">{{ t("experiments.detail.variantNone") }}</option>
            <option
              v-for="variant in experiment?.variants ?? []"
              :key="variant.variant_key"
              :value="variant.variant_key"
            >
              {{ variant.variant_key }} · {{ variant.name }}
            </option>
          </select>
        </label>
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
          <span class="sl-field__label">{{ t("experiments.detail.evidenceLabel") }}</span>
          <textarea
            v-model="conclusionEvidence"
            class="sl-textarea"
            :placeholder="t('experiments.detail.evidencePlaceholder')"
            data-test="conclusion-evidence"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("experiments.detail.clusterIdsLabel") }}</span>
          <input
            v-model="conclusionClusterIds"
            class="sl-input"
            :placeholder="t('experiments.detail.clusterIdsPlaceholder')"
            data-test="conclusion-cluster-ids"
          />
        </label>
        <p class="sl-field__hint">{{ t("experiments.detail.humanConfirmHint") }}</p>
        <p v-if="conclusionError" class="sl-form-error" role="alert" data-test="conclusion-error">
          {{ conclusionError }}
        </p>
        <div class="sl-inline" style="justify-content: flex-end">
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
        </div>
      </div>
    </ElDialog>
  </div>
</template>
