<script setup lang="ts">
import { ArrowRight } from "@element-plus/icons-vue";
import { ElIcon } from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  uxOverviewApi,
  type OverviewFunnelStage,
  type OverviewGuardrailAlert,
  type OverviewGuardrailMetric,
  type OverviewInboxItem,
  type OverviewInboxItemWithPriority,
  type OverviewResponseWithCorrelation as OverviewResponse,
} from "../api/ux/overview";
import { canAccessAdmin } from "../navigation";
import { useAuthStore } from "../stores/auth";
import { useProjectStore } from "../stores/project";
import LlmFallbackBanner from "../components/LlmFallbackBanner.vue";
import AppSkeleton from "../ui-kit/AppSkeleton.vue";
import ErrorState from "../ui-kit/ErrorState.vue";
import MetricTile from "../ui-kit/MetricTile.vue";
import PageHeader from "../ui-kit/PageHeader.vue";
import StatusBadge from "../ui-kit/StatusBadge.vue";
import TimeRangeFilter from "../ui-kit/TimeRangeFilter.vue";
import type { StatusTone } from "../ui-kit/types";
import { useAsyncData } from "../composables/useAsyncData";
import { useTimeWindow } from "../composables/useTimeWindow";
import { formatTime } from "../utils/format";
import { inclusiveUtcWindowDates } from "../utils/timeWindow";
import {
  actionPriorityMeta,
  inboxKeyForActionKind,
  recommendNextAction,
} from "../utils/nextAction";

const EMPTY_OVERVIEW: OverviewResponse = {
  project_id: null,
  scope: "project",
  generated_at: "",
  window: { from: "", to: "", days: 7, granularity: "day" },
  modules: { eval: false, cases: false, rules: false, experiments: false },
  health: {
    telemetry: {
      window: { from: "", to: "", days: 7, granularity: "day" },
      previous_window: { from: "", to: "", days: 7, granularity: "day" },
      known: false,
      metrics_known: false,
      latency_known: false,
      current: {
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
      },
      previous: null,
      deltas: {
        pv: { absolute: null, percent: null },
        ctr: { absolute: null, percent: null },
        cvr: { absolute: null, percent: null },
        zero_result_rate: { absolute: null, percent: null },
        p95_latency_ms: { absolute: null, percent: null },
      },
      sources: [],
      updated_at: null,
    },
    offline_eval: {
      enabled: false,
      known: false,
      latest_ndcg: null,
      baseline_ndcg: null,
      ndcg_delta: null,
      gate_run_id: null,
      gate_status: null,
      verdict: null,
      created_at: null,
      tone: "neutral",
    },
    guardrail_alerts: [],
  },
  funnel: { stages: [] },
  active_experiments: [],
  inbox: { items: [], total: 0 },
  degraded_sections: [],
  llm_available: false,
};

const { t } = useI18n();
const projectStore = useProjectStore();
const auth = useAuthStore();
const OVERVIEW_WINDOW_PRESETS = [7, 14, 30, 90] as const;
const {
  days: overviewDays,
  presets: overviewWindowPresets,
  setDays: setOverviewDays,
  presetLabel: overviewPresetLabel,
  windowLabel: overviewWindowLabel,
  snapshotLabel,
} = useTimeWindow({
  initial: 7,
  presets: OVERVIEW_WINDOW_PRESETS,
});

const isAdmin = computed(() => canAccessAdmin(auth.role));

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeOverview(raw: unknown): OverviewResponse {
  if (!isRecord(raw) || typeof raw.health !== "object" || raw.health === null) {
    return EMPTY_OVERVIEW;
  }
  const record = raw as Partial<OverviewResponse>;
  const rawHealth = isRecord(raw.health) ? raw.health : {};
  const rawTelemetry = isRecord(record.health?.telemetry)
    ? record.health!.telemetry
    : null;
  const rawOffline = isRecord(record.health?.offline_eval)
    ? record.health!.offline_eval
    : null;
  const rawGuardrailAlerts = Array.isArray(rawHealth.guardrail_alerts)
    ? (rawHealth.guardrail_alerts.filter(isRecord) as unknown as OverviewGuardrailAlert[])
    : [];
  return {
    project_id: record.project_id ?? null,
    scope: record.scope === "all" ? "all" : "project",
    generated_at: record.generated_at ?? "",
    window: record.window ?? EMPTY_OVERVIEW.window,
    modules: {
      eval: Boolean(record.modules?.eval),
      cases: Boolean(record.modules?.cases),
      rules: Boolean(record.modules?.rules),
      experiments: Boolean(record.modules?.experiments),
    },
    health: {
      telemetry: rawTelemetry
        ? { ...EMPTY_OVERVIEW.health.telemetry, ...rawTelemetry, current: { ...EMPTY_OVERVIEW.health.telemetry.current, ...(rawTelemetry.current ?? {}) }, deltas: { ...EMPTY_OVERVIEW.health.telemetry.deltas, ...(rawTelemetry.deltas ?? {}) } }
        : EMPTY_OVERVIEW.health.telemetry,
      offline_eval: rawOffline
        ? { ...EMPTY_OVERVIEW.health.offline_eval, ...rawOffline }
        : EMPTY_OVERVIEW.health.offline_eval,
      guardrail_alerts: rawGuardrailAlerts,
    },
    funnel: {
      stages: Array.isArray(record.funnel?.stages) ? record.funnel.stages : [],
    },
    active_experiments: Array.isArray(record.active_experiments)
      ? record.active_experiments
      : [],
    inbox: {
      items: Array.isArray(record.inbox?.items)
        ? (record.inbox.items as OverviewResponse["inbox"]["items"])
        : [],
      total: typeof record.inbox?.total === "number" ? record.inbox.total : 0,
    },
    degraded_sections: Array.isArray(record.degraded_sections)
      ? record.degraded_sections
      : [],
    llm_available: Boolean(record.llm_available),
  };
}

const loader = async (): Promise<OverviewResponse> => {
  const allProjects = projectStore.isAllProjects;
  const scope: "project" | "all" = allProjects ? "all" : "project";
  const scopedProjectId =
    !allProjects && projectStore.activeProjectId
      ? projectStore.activeProjectId
      : undefined;
  const raw = await uxOverviewApi.getOverview({
    ...(scopedProjectId ? { project_id: scopedProjectId } : {}),
    scope,
    days: overviewDays.value,
  });
  return normalizeOverview(raw);
};

const { data, loading, error, run } = useAsyncData(loader, EMPTY_OVERVIEW);

const telemetry = computed(() => data.value.health.telemetry);
const currentSnapshot = computed(() => telemetry.value.current);
const offlineEval = computed(() => data.value.health.offline_eval);
const guardrailAlerts = computed<OverviewGuardrailAlert[]>(
  () => data.value.health.guardrail_alerts ?? [],
);

const healthWindowDates = computed(() => inclusiveUtcWindowDates(data.value.window));
const comparisonDays = computed(() => overviewDays.value);
const previousWindowDates = computed(() =>
  inclusiveUtcWindowDates(telemetry.value.previous_window),
);
const previousWindowRange = computed(() => {
  const dates = previousWindowDates.value;
  return dates ? `${dates.from} ~ ${dates.to}` : "—";
});
const comparisonLabel = computed(() =>
  t("ux.overview.health.comparisonWindow", { days: comparisonDays.value }),
);

const healthWindowLabel = computed(() => {
  const window = data.value.window;
  const dates = healthWindowDates.value;
  if (window && window.days === overviewDays.value && dates) {
    return overviewWindowLabel(dates.from, dates.to, window.days);
  }
  return overviewWindowLabel();
});

const evalSnapshotLabel = computed(() => {
  const createdAt = offlineEval.value.created_at;
  return snapshotLabel(createdAt ? createdAt.slice(0, 10) : undefined);
});

const inboxByKey = computed<Record<string, OverviewInboxItem>>(() => {
  const map: Record<string, OverviewInboxItem> = {};
  for (const item of data.value.inbox.items) map[item.key] = item;
  return map;
});

const pendingApprovalsItem = computed(() => inboxByKey.value.pending_approvals);
const pendingRuleReleases = computed(
  () =>
    (pendingApprovalsItem.value?.breakdown?.ruleset_releases ?? 0) +
    (pendingApprovalsItem.value?.breakdown?.pipeline_releases ?? 0),
);
const pendingChangeRequests = computed(
  () => pendingApprovalsItem.value?.breakdown?.change_requests ?? 0,
);

const nextAction = computed(() => {
  const alerts = inboxByKey.value.alerts;
  const approvals = pendingApprovalsItem.value;
  const autopilot = inboxByKey.value.autopilot;
  const attributions = inboxByKey.value.attributions;
  const arbitration = inboxByKey.value.eval_arbitration;
  const firstAlertExperimentId =
    typeof alerts?.context?.first_experiment_id === "string"
      ? alerts.context.first_experiment_id
      : undefined;
  const firstClusterId =
    typeof attributions?.context?.first_cluster_id === "string"
      ? attributions.context.first_cluster_id
      : undefined;
  return recommendNextAction({
    alertsCount: alerts?.count ?? 0,
    pendingApprovalsCount: approvals?.count,
    pendingRuleReleases: pendingRuleReleases.value,
    pendingChangeRequests: pendingChangeRequests.value,
    autopilotPendingCount: autopilot?.count ?? 0,
    attributionsCount: attributions?.count ?? 0,
    evalArbitrationCount: arbitration?.count ?? 0,
    firstAlertExperimentId,
    firstClusterId,
  });
});

interface PriorityInboxItem extends OverviewInboxItemWithPriority {
  priority_rank: number;
  priority_label_key: string;
  original_index: number;
}

const positiveInboxItems = computed<PriorityInboxItem[]>(() => {
  const items = data.value.inbox.items
    .map((item, index): PriorityInboxItem => {
      const meta = actionPriorityMeta(item.key);
      return {
        ...item,
        priority_code: item.priority_code ?? meta?.code ?? "P3",
        priority_rank: item.priority_rank ?? meta?.rank ?? 99,
        priority_label_key: meta?.labelKey ?? "ux.overview.priority.p3",
        original_index: index,
      };
    })
    .filter((item) => item.count > 0);
  return items.sort(
    (left, right) =>
      left.priority_rank - right.priority_rank || left.original_index - right.original_index,
  );
});

const topInboxItem = computed<PriorityInboxItem | null>(() => {
  const key = inboxKeyForActionKind(nextAction.value.kind);
  if (!key) return null;
  return positiveInboxItems.value.find((item) => item.key === key) ?? null;
});

const remainingInboxItems = computed<PriorityInboxItem[]>(() =>
  positiveInboxItems.value.filter(
    (item) => !topInboxItem.value || item.key !== topInboxItem.value.key,
  ),
);

const topPriorityMeta = computed(() => actionPriorityMeta(nextAction.value.kind));

const activeExperimentCount = computed(() => data.value.active_experiments.length);
const totalExperimentTraffic = computed(() => {
  const total = data.value.active_experiments.reduce(
    (sum, experiment) =>
      sum + (Number.isFinite(experiment.traffic_pct) ? experiment.traffic_pct : 0),
    0,
  );
  return Math.min(100, Math.round(total * 10) / 10);
});
const totalExperimentTrafficLabel = computed(() =>
  Number.isInteger(totalExperimentTraffic.value)
    ? String(totalExperimentTraffic.value)
    : totalExperimentTraffic.value.toFixed(1),
);
const experimentsSectionRef = ref<HTMLElement | null>(null);

function scrollToExperiments() {
  const section = experimentsSectionRef.value;
  if (!section) return;
  if (typeof section.scrollIntoView === "function") {
    section.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function alertsForMetric(metric: OverviewGuardrailMetric): OverviewGuardrailAlert[] {
  return guardrailAlerts.value.filter((alert) => alert.metric === metric);
}

function affectedExperimentCount(metric: OverviewGuardrailMetric): number {
  return new Set(alertsForMetric(metric).map((alert) => alert.experiment_id)).size;
}

function metricAlertTarget(metric: OverviewGuardrailMetric): string {
  const first = alertsForMetric(metric)[0];
  return first ? `/experiments/${first.experiment_id}` : "/experiments/guardrails";
}

function metricAlertTooltip(metric: OverviewGuardrailMetric): string {
  const names = [
    ...new Set(alertsForMetric(metric).map((alert) => alert.experiment_name)),
  ];
  return t("ux.overview.health.alertTooltip", { experiments: names.join(", ") });
}

function isTelemetryKnown(): boolean {
  return telemetry.value.known && currentSnapshot.value.pv !== null;
}

function formatNumber(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

function formatPv(value: number | null): string {
  return formatNumber(value);
}

function formatPercent(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

function formatDelta(delta: { absolute: number | null; percent: number | null } | undefined, asPercent = false): string {
  if (!delta || delta.absolute === null) return "—";
  const value = asPercent ? delta.absolute * 100 : delta.absolute;
  const digits = asPercent ? 2 : 0;
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}${asPercent ? "pp" : ""}`;
}

function deltaTone(
  delta: { absolute: number | null; percent: number | null } | undefined,
  lowerIsBetter = false,
): StatusTone {
  if (!delta || delta.absolute === null || delta.absolute === 0) return "neutral";
  const improved = lowerIsBetter ? delta.absolute < 0 : delta.absolute > 0;
  return improved ? "success" : "danger";
}

function deltaPercentText(delta: { absolute: number | null; percent: number | null } | undefined): string {
  if (!delta || delta.percent === null) return "";
  const pct = delta.percent * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

type HealthDeltaKey = "pv" | "ctr" | "cvr" | "zero_result_rate" | "p95_latency_ms";

function deltaHint(key: HealthDeltaKey): string {
  if (key === "p95_latency_ms" && !currentSnapshot.value.latency_known) {
    return t("overview.health.metrics.latencyUnavailable");
  }
  const delta = telemetry.value.deltas[key];
  const asPercent = key !== "pv" && key !== "p95_latency_ms";
  const base =
    key === "p95_latency_ms"
      ? `${formatDelta(delta)} ms`
      : formatDelta(delta, asPercent);
  return `${base} (${deltaPercentText(delta) || "—"}) · ${comparisonLabel.value}`;
}

function previousValueLabel(key: HealthDeltaKey): string {
  const previous = telemetry.value.previous;
  if (!previous || !previous.known) return "—";
  switch (key) {
    case "pv":
      return formatPv(previous.pv);
    case "ctr":
      return formatPercent(previous.ctr);
    case "cvr":
      return formatPercent(previous.cvr);
    case "zero_result_rate":
      return formatPercent(previous.zero_result_rate);
    case "p95_latency_ms":
      return previous.latency_known && previous.p95_latency_ms !== null
        ? `${Math.round(previous.p95_latency_ms)} ms`
        : "—";
  }
}

function deltaTooltip(key: HealthDeltaKey): string {
  return t("ux.overview.health.deltaTooltip", {
    range: previousWindowRange.value,
    value: previousValueLabel(key),
  });
}

const sourceText = computed(() => {
  const sources = telemetry.value.sources;
  return sources.length > 0 ? sources.join(", ") : "—";
});

const funnelStages = computed(() => data.value.funnel.stages);

function stageLabel(stage: OverviewFunnelStage): string {
  if (stage.key === "closed_recent") {
    return t("ux.overview.funnel.stages.closed_recent", { days: comparisonDays.value });
  }
  return t(`ux.overview.funnel.stages.${stage.key}`);
}

function stageDetail(stage: OverviewFunnelStage): string {
  if (stage.key === "closed_recent") {
    return t("ux.overview.funnel.recoveredPv", {
      pv: formatPv(stage.recovered_pv ?? 0),
    });
  }
  if (stage.key === "attributed_pending" && stage.breakdown) {
    return t("ux.overview.funnel.tracks", {
      rule: stage.breakdown.rule_track ?? 0,
      model: stage.breakdown.model_track ?? 0,
    });
  }
  if (stage.key === "gate_or_approval" && stage.breakdown) {
    return t("ux.overview.funnel.gateBreakdown", {
      gate: stage.breakdown.pending_gate ?? 0,
      approval: stage.breakdown.pending_approval ?? 0,
    });
  }
  return "";
}

function stageActionHint(stage: OverviewFunnelStage): string {
  return t(`ux.overview.funnel.actionHints.${stage.key}`);
}

function isBottleneckStage(stage: OverviewFunnelStage): boolean {
  return (
    stage.count > 0 &&
    (stage.key === "pending_governance" ||
      stage.key === "attributed_pending" ||
      stage.key === "gate_or_approval")
  );
}

function liftText(lift: {
  metric: "ctr" | "cvr";
  relative_lift: number | null;
  significant: boolean;
  direction: string;
}): string {
  if (lift.relative_lift === null) return "—";
  const pct = lift.relative_lift * 100;
  const sign = pct > 0 ? "+" : "";
  return `${lift.metric.toUpperCase()} ${sign}${pct.toFixed(1)}%${
    lift.significant ? ` · ${t("overview.experiments.significant")}` : ""
  }`;
}

function guardrailTone(status: string): StatusTone {
  if (status === "critical") return "danger";
  if (status === "warning") return "warning";
  return "success";
}

function guardrailLabel(status: string): string {
  return t(`overview.experiments.guardrail.${status}`);
}

function inboxLabel(item: OverviewInboxItem): string {
  return t(`overview.inbox.items.${item.key}.label`);
}

function inboxHint(item: OverviewInboxItem): string {
  return t(`overview.inbox.items.${item.key}.hint`);
}

function inboxTestId(item: OverviewInboxItem): string {
  switch (item.key) {
    case "pending_approvals":
      return "inbox-pending-approvals";
    case "autopilot":
      return "inbox-autopilot";
    case "alerts":
      return "inbox-alerts";
    case "attributions":
      return "inbox-attributions";
    case "eval_arbitration":
      return "inbox-eval-arbitration";
    case "eval_manual_review":
      return "inbox-eval-tasks";
    default:
      return `inbox-${item.key}`;
  }
}

function inboxToneClass(item: OverviewInboxItem): string {
  return `queue-row--${item.tone}`;
}

function approvalLinkTestId(key: string): string | undefined {
  if (key === "releases") return "inbox-approvals-releases-link";
  if (key === "change_requests") return "inbox-approvals-change-requests-link";
  return undefined;
}

function approvalLinkLabel(link: { key: string; count: number }): string {
  return link.key === "releases"
    ? t("overview.health.inboxPendingApprovalsReleases", { count: link.count })
    : t("overview.health.inboxPendingApprovalsChangeRequests", { count: link.count });
}

onMounted(run);
watch(
  [() => projectStore.activeProjectId, () => projectStore.isAllProjects, overviewDays],
  () => {
    void run();
  },
);
</script>

<template>
  <div class="overview" data-test="overview-page">
    <PageHeader
      :eyebrow="t('overview.health.eyebrow')"
      :title="t('overview.health.title')"
      :subtitle="t('overview.health.subtitle')"
    >
      <template #actions>
        <div class="sl-toolbar overview__toolbar">
          <router-link class="sl-button sl-button--secondary sl-button--md" to="/overview/autopilot">
            {{ t("nav.sidebar.overview.autopilot") }}
            <ElIcon :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
          </router-link>
        </div>
      </template>
    </PageHeader>

    <LlmFallbackBanner />

    <AppSkeleton v-if="loading" variant="card" :rows="4" />
    <ErrorState
      v-else-if="error"
      :title="t('common.loadingFailed')"
      :description="t('overview.health.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="run"
    />
    <template v-else>
      <div v-if="data.degraded_sections.length > 0" class="sl-banner sl-banner--warning" data-test="overview-degraded-banner">
        {{ t("overview.health.degradedNotice", { sections: data.degraded_sections.join(", ") }) }}
      </div>

      <section class="sl-card overview__health" data-test="overview-health-strip">
        <header class="overview__section-head">
          <div>
            <h2 class="sl-card__title">{{ t("ux.overview.health.healthTitle") }}</h2>
            <p class="sl-card__description">
              {{
                t("overview.health.healthWindow", {
                  days: overviewDays,
                  from: healthWindowDates?.from ?? data.window.from.slice(0, 10),
                  to: healthWindowDates?.to ?? data.window.to.slice(0, 10),
                })
              }}
              <span data-test="overview-health-comparison"> · {{ comparisonLabel }}</span>
            </p>
          </div>
          <div class="overview__health-tools">
            <span class="sl-field__hint" data-test="overview-health-provenance">
              {{ t("overview.health.provenance", { sources: sourceText, updated: telemetry.updated_at ? formatTime(telemetry.updated_at) : "—" }) }}
            </span>
            <TimeRangeFilter
              :model-value="overviewDays"
              :presets="overviewWindowPresets"
              :format-preset="overviewPresetLabel"
              :format-window="overviewWindowLabel"
              :aria-label="t('common.timeRange.ariaLabel')"
              test-id="overview-time-range"
              @update:model-value="setOverviewDays"
            />
          </div>
        </header>

        <template v-if="isTelemetryKnown()">
          <div class="overview__health-grid">
            <MetricTile
              :label="t('overview.health.metrics.pv')"
              :value="formatPv(currentSnapshot.pv)"
              :hint="deltaHint('pv')"
              :hint-title="deltaTooltip('pv')"
              :tone="deltaTone(telemetry.deltas.pv) === 'neutral' ? 'neutral' : deltaTone(telemetry.deltas.pv)"
              :window-label="healthWindowLabel"
              data-test="health-pv"
            />
            <MetricTile
              :label="t('overview.health.metrics.ctr')"
              :value="formatPercent(currentSnapshot.ctr)"
              :hint="deltaHint('ctr')"
              :hint-title="deltaTooltip('ctr')"
              :tone="deltaTone(telemetry.deltas.ctr) === 'neutral' ? 'neutral' : deltaTone(telemetry.deltas.ctr)"
              :window-label="healthWindowLabel"
              data-test="health-ctr"
            >
              <template v-if="alertsForMetric('ctr').length > 0" #footer>
                <router-link
                  class="metric-alert"
                  :to="metricAlertTarget('ctr')"
                  :title="metricAlertTooltip('ctr')"
                  data-test="health-alert-ctr"
                >
                  {{ t("ux.overview.health.affectedByAlerts", { count: affectedExperimentCount("ctr") }) }}
                </router-link>
              </template>
            </MetricTile>
            <MetricTile
              :label="t('overview.health.metrics.cvr')"
              :value="formatPercent(currentSnapshot.cvr)"
              :hint="deltaHint('cvr')"
              :hint-title="deltaTooltip('cvr')"
              :tone="deltaTone(telemetry.deltas.cvr) === 'neutral' ? 'neutral' : deltaTone(telemetry.deltas.cvr)"
              :window-label="healthWindowLabel"
              data-test="health-cvr"
            />
            <MetricTile
              :label="t('overview.health.metrics.zeroResult')"
              :value="formatPercent(currentSnapshot.zero_result_rate)"
              :hint="deltaHint('zero_result_rate')"
              :hint-title="deltaTooltip('zero_result_rate')"
              :tone="deltaTone(telemetry.deltas.zero_result_rate, true) === 'neutral' ? 'neutral' : deltaTone(telemetry.deltas.zero_result_rate, true)"
              :window-label="healthWindowLabel"
              data-test="health-zero-result"
            >
              <template v-if="alertsForMetric('zero_result_rate').length > 0" #footer>
                <router-link
                  class="metric-alert"
                  :to="metricAlertTarget('zero_result_rate')"
                  :title="metricAlertTooltip('zero_result_rate')"
                  data-test="health-alert-zero-result"
                >
                  {{ t("ux.overview.health.affectedByAlerts", { count: affectedExperimentCount("zero_result_rate") }) }}
                </router-link>
              </template>
            </MetricTile>
            <MetricTile
              :label="t('overview.health.metrics.p95Latency')"
              :value="currentSnapshot.latency_known && currentSnapshot.p95_latency_ms !== null ? `${Math.round(currentSnapshot.p95_latency_ms)} ms` : '—'"
              :hint="deltaHint('p95_latency_ms')"
              :hint-title="deltaTooltip('p95_latency_ms')"
              :tone="telemetry.deltas.p95_latency_ms.absolute === null ? 'neutral' : deltaTone(telemetry.deltas.p95_latency_ms, true)"
              :window-label="healthWindowLabel"
              data-test="health-p95-latency"
            >
              <template v-if="alertsForMetric('p95_latency_ms').length > 0" #footer>
                <router-link
                  class="metric-alert"
                  :to="metricAlertTarget('p95_latency_ms')"
                  :title="metricAlertTooltip('p95_latency_ms')"
                  data-test="health-alert-p95-latency"
                >
                  {{ t("ux.overview.health.affectedByAlerts", { count: affectedExperimentCount("p95_latency_ms") }) }}
                </router-link>
              </template>
            </MetricTile>
            <MetricTile
              :label="t('overview.health.kpiEvalNdcg')"
              :value="offlineEval.known && offlineEval.latest_ndcg !== null ? offlineEval.latest_ndcg.toFixed(3) : '—'"
              :hint="
                offlineEval.known && offlineEval.ndcg_delta !== null
                  ? `${offlineEval.verdict ?? ''} · ${t('ux.overview.health.evalBaselineDelta', { delta: `${offlineEval.ndcg_delta >= 0 ? '+' : ''}${offlineEval.ndcg_delta.toFixed(3)}` })}`
                  : offlineEval.verdict ?? t('overview.health.kpiNoGate')
              "
              :tone="offlineEval.tone"
              :window-label="evalSnapshotLabel"
              data-test="kpi-eval"
            />
          </div>
        </template>
        <template v-else>
          <div class="overview__onboarding" data-test="overview-telemetry-onboarding">
            <div>
              <h3 class="sl-card__title">{{ t("overview.health.onboarding.title") }}</h3>
              <p class="sl-card__description">{{ t("ux.overview.health.onboarding.description") }}</p>
              <ol class="overview__onboarding-steps">
                <li>{{ t("overview.health.onboarding.stepKey") }}</li>
                <li>{{ t("overview.health.onboarding.stepSdk") }}</li>
                <li>{{ t("overview.health.onboarding.stepPull") }}</li>
              </ol>
            </div>
            <div class="overview__onboarding-actions">
              <router-link
                v-if="isAdmin"
                class="sl-button sl-button--primary sl-button--md"
                to="/admin/telemetry"
                data-test="telemetry-onboarding-admin-link"
              >
                {{ t("overview.health.onboarding.openTelemetry") }}
              </router-link>
              <span v-else class="sl-field__hint">{{ t("overview.health.onboarding.contactAdmin") }}</span>
              <MetricTile
                :label="t('overview.health.kpiEvalNdcg')"
                :value="offlineEval.known && offlineEval.latest_ndcg !== null ? offlineEval.latest_ndcg.toFixed(3) : '—'"
                :hint="offlineEval.verdict ?? t('overview.health.kpiNoGate')"
                :tone="offlineEval.tone"
                :window-label="evalSnapshotLabel"
                data-test="kpi-eval"
              />
            </div>
          </div>
        </template>

        <a
          v-if="activeExperimentCount > 0"
          class="overview__experiment-summary"
          href="#overview-active-experiments"
          data-test="overview-experiment-summary"
          @click.prevent="scrollToExperiments"
        >
          <span>
            {{
              t("ux.overview.health.experimentSummary", {
                count: activeExperimentCount,
                pct: totalExperimentTrafficLabel,
              })
            }}
          </span>
          <ElIcon :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
        </a>
      </section>

      <section class="sl-card overview__action-center" data-test="ai-action-inbox">
        <header class="overview__section-head">
          <div>
            <p class="sl-section-head__sub">{{ t("ux.overview.actionCenter.eyebrow") }}</p>
            <h2 class="sl-card__title">{{ t("ux.overview.actionCenter.title") }}</h2>
            <p class="sl-card__description">{{ t("ux.overview.actionCenter.description") }}</p>
          </div>
          <div class="overview__action-total">
            <span class="sl-field__hint">{{ t("ux.overview.actionCenter.totalLabel") }}</span>
            <span class="overview__pending" :class="{ 'is-clear': data.inbox.total === 0 }">
              {{ data.inbox.total }}
            </span>
          </div>
        </header>

        <section
          class="action-hero overview__next-action"
          :class="`action-hero--${nextAction.tone}`"
          data-test="overview-next-action"
        >
          <div class="action-hero__meta">
            <span
              v-if="topPriorityMeta && nextAction.priorityCode"
              class="action-priority"
              :class="`action-priority--${nextAction.priorityCode.toLowerCase()}`"
              data-test="overview-next-action-priority"
            >
              {{ t(topPriorityMeta.labelKey) }}
            </span>
            <span v-if="nextAction.count > 0" class="action-hero__count">
              {{ nextAction.count }}
            </span>
          </div>
          <div
            class="action-hero__body"
            :class="topInboxItem ? inboxToneClass(topInboxItem) : undefined"
            :data-test="topInboxItem ? inboxTestId(topInboxItem) : undefined"
          >
            <div class="action-hero__copy">
              <p class="sl-section-head__sub">{{ t("loop.overviewNextActionLabel") }}</p>
              <h2 class="sl-section-head__title">{{ t(nextAction.titleKey, nextAction.params) }}</h2>
              <p class="sl-card__description">{{ t(nextAction.descriptionKey, nextAction.params) }}</p>
              <p v-if="topInboxItem" class="action-hero__item-label">
                {{ inboxLabel(topInboxItem) }} · {{ inboxHint(topInboxItem) }}
              </p>
              <div
                v-if="topInboxItem?.key === 'pending_approvals'"
                class="overview__approval-links"
              >
                <span class="sl-field__hint" data-test="inbox-approvals-total">
                  {{ t("overview.health.inboxPendingApprovalsTotal") }} {{ topInboxItem.count }}
                </span>
                <router-link
                  v-for="link in topInboxItem.links ?? []"
                  :key="link.key"
                  class="queue-row__sub-link"
                  :to="link.to"
                  :data-test="approvalLinkTestId(link.key)"
                >
                  {{ approvalLinkLabel(link) }}
                </router-link>
              </div>
            </div>
            <router-link
              class="sl-button sl-button--primary sl-button--md"
              :to="nextAction.to"
              :data-tones="nextAction.tone"
              data-test="overview-next-action-cta"
            >
              {{ t(nextAction.ctaKey, nextAction.params) }}
            </router-link>
          </div>
        </section>

        <div class="overview__queue" data-test="action-inbox-rest">
          <div
            v-for="item in remainingInboxItems"
            :key="item.key"
            class="queue-row"
            :class="inboxToneClass(item)"
            :data-test="inboxTestId(item)"
          >
            <router-link class="queue-row__link-main" :to="item.route">
              <span class="queue-row__main">
                <span class="queue-row__label">
                  {{ inboxLabel(item) }}
                  <span class="queue-row__priority" :title="t(item.priority_label_key)">
                    {{ item.priority_code }}
                  </span>
                </span>
                <span class="queue-row__hint">{{ inboxHint(item) }}</span>
              </span>
              <span
                class="queue-row__value"
                :data-test="item.key === 'pending_approvals' ? 'inbox-approvals-total' : undefined"
              >
                {{ item.count }}
              </span>
              <ElIcon class="queue-row__arrow" :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
            </router-link>
            <div
              v-if="item.key === 'pending_approvals' && item.links && item.links.length > 0"
              class="overview__approval-links"
            >
              <router-link
                v-for="link in item.links"
                :key="link.key"
                class="queue-row__sub-link"
                :to="link.to"
                :data-test="approvalLinkTestId(link.key)"
              >
                {{ approvalLinkLabel(link) }}
              </router-link>
            </div>
          </div>
          <p
            v-if="remainingInboxItems.length === 0"
            class="sl-card__description overview__rest-clear"
            data-test="action-rest-clear"
          >
            {{ t("ux.overview.actionCenter.restClear") }}
          </p>
        </div>
      </section>

      <section v-if="funnelStages.length > 0" class="sl-card overview__funnel" data-test="overview-loop-funnel">
        <header class="overview__section-head">
          <div>
            <h2 class="sl-card__title">{{ t("overview.funnel.title") }}</h2>
            <p class="sl-card__description">{{ t("overview.funnel.description") }}</p>
          </div>
        </header>
        <div class="overview__funnel-flow">
          <template v-for="(stage, index) in funnelStages" :key="stage.key">
            <router-link
              class="funnel-stage"
              :class="{ 'is-bottleneck': isBottleneckStage(stage) }"
              :to="stage.route"
              :data-test="`funnel-stage-${stage.key}`"
              :data-bottleneck="isBottleneckStage(stage) ? 'true' : undefined"
            >
              <span class="funnel-stage__top">
                <span class="funnel-stage__index">{{ String(index + 1).padStart(2, "0") }}</span>
                <span
                  v-if="isBottleneckStage(stage)"
                  class="funnel-stage__bottleneck"
                  data-test="funnel-bottleneck"
                >
                  {{ t("ux.overview.funnel.bottleneck") }}
                </span>
              </span>
              <span class="funnel-stage__copy">
                <strong>{{ stageLabel(stage) }}</strong>
                <span v-if="stageDetail(stage)" class="funnel-stage__detail">
                  {{ stageDetail(stage) }}
                </span>
                <span class="funnel-stage__action" data-test="funnel-action">
                  {{ stageActionHint(stage) }}
                </span>
              </span>
              <span class="funnel-stage__count">{{ stage.count }}</span>
            </router-link>
            <span
              v-if="index < funnelStages.length - 1"
              class="funnel-arrow"
              aria-hidden="true"
              data-test="funnel-arrow"
            >
              →
            </span>
          </template>
        </div>
      </section>

      <section
        id="overview-active-experiments"
        ref="experimentsSectionRef"
        class="sl-card overview__experiments"
        data-test="overview-active-experiments"
      >
        <header class="overview__section-head">
          <div>
            <h2 class="sl-card__title">{{ t("overview.experiments.title") }}</h2>
            <p class="sl-card__description">{{ t("overview.experiments.description") }}</p>
          </div>
        </header>
        <div v-if="data.active_experiments.length > 0" class="overview__experiment-strip">
          <router-link
            v-for="experiment in data.active_experiments"
            :key="experiment.experiment_id"
            class="experiment-card"
            :to="`/experiments/${experiment.experiment_id}`"
            :data-test="`active-experiment-${experiment.experiment_id}`"
          >
            <span class="experiment-card__head">
              <strong>{{ experiment.name }}</strong>
              <StatusBadge
                :label="guardrailLabel(experiment.guardrail_status)"
                :tone="guardrailTone(experiment.guardrail_status)"
              />
            </span>
            <span class="experiment-card__meta">
              <span data-test="experiment-coverage">
                {{ t("ux.overview.experiments.coverage", { pct: experiment.traffic_pct }) }}
              </span>
              <span data-test="experiment-lift">
                {{ experiment.core_lift ? liftText(experiment.core_lift) : t("overview.experiments.noLift") }}
              </span>
              <span v-if="experiment.guardrail_open_alerts > 0">
                {{ t("overview.experiments.alerts", { count: experiment.guardrail_open_alerts }) }}
              </span>
            </span>
          </router-link>
        </div>
        <div v-else class="overview__empty" data-test="overview-active-experiments-empty">
          <span class="sl-card__description">{{ t("overview.experiments.empty") }}</span>
          <router-link v-if="data.modules.experiments" class="sl-button sl-button--secondary sl-button--sm" to="/experiments/new">
            {{ t("overview.experiments.emptyAction") }}
          </router-link>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.overview {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.overview__toolbar {
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
}

.overview__section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.overview__health-tools {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}

.overview__health {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.overview__health-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 1px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--line);
  overflow: hidden;
}

.overview__health-grid :deep(.metric-tile) {
  border: none;
  border-radius: 0;
  box-shadow: none;
  background: var(--surface);
  padding: 16px 18px;
}

.metric-alert {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  border: 1px solid var(--danger-line, var(--line));
  background: var(--danger-soft, var(--surface-muted));
  color: var(--danger-on-tint, var(--danger));
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
  text-decoration: none;
}

.metric-alert:hover {
  text-decoration: underline;
}

.overview__experiment-summary {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-md);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
}

.overview__experiment-summary:hover {
  text-decoration: underline;
}

.overview__onboarding {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(220px, 1fr);
  gap: 20px;
  align-items: start;
  padding: 16px;
  border: 1px dashed var(--accent-line);
  border-radius: var(--radius-md);
  background: var(--accent-soft);
}

.overview__onboarding-steps {
  margin: 10px 0 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: var(--text-secondary);
}

.overview__onboarding-actions {
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: flex-start;
}

.overview__action-center,
.overview__funnel,
.overview__experiments {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.overview__action-total {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
}

.action-hero {
  --hero-edge: var(--accent);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  border: 1px solid var(--line);
  border-left: 3px solid var(--hero-edge);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
}

.action-hero--danger {
  --hero-edge: var(--danger);
}

.action-hero--warn {
  --hero-edge: var(--warning);
}

.action-hero--accent {
  --hero-edge: var(--accent);
}

.action-hero--neutral {
  --hero-edge: var(--text-faint);
}

.action-hero__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.action-priority {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 10px;
  border-radius: var(--radius-full);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.6;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
}

.action-priority--p0 {
  border-color: var(--danger-line, var(--line));
  background: var(--danger-soft, var(--surface-muted));
  color: var(--danger-on-tint, var(--danger));
}

.action-priority--p1 {
  border-color: var(--warning-line, var(--line));
  background: var(--warning-soft, var(--surface-muted));
  color: var(--warning-on-tint, var(--warning));
}

.action-hero__count {
  font-family: var(--font-display);
  font-size: 20px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--hero-edge);
}

.action-hero__body {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.action-hero__copy {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 280px;
}

.action-hero__item-label {
  margin: 0;
  font-size: 12px;
  color: var(--text-faint);
}

.overview__pending {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--radius-full);
  border: 1px solid var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  flex: 0 0 auto;
}

.overview__pending.is-clear {
  background: var(--success-soft);
  color: var(--success-on-tint);
}

.overview__queue {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--line);
}

.overview__rest-clear {
  padding: 12px 2px 2px;
  margin: 0;
}

.queue-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 2px;
  border-bottom: 1px solid var(--line);
}

.queue-row__link-main {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--text);
  text-decoration: none;
}

.queue-row__link-main:hover .queue-row__arrow,
.queue-row__link-main:hover .queue-row__label {
  color: var(--accent-on-tint);
}

.queue-row__link-main:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
  border-radius: var(--radius-xs);
}

.queue-row__main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.queue-row__label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
}

.queue-row__priority {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  border-radius: var(--radius-full);
  border: 1px solid var(--line);
  background: var(--surface);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  color: var(--text-muted);
}

.queue-row__hint {
  font-size: 12px;
  color: var(--text-faint);
}

.queue-row__value {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
  color: var(--accent-on-tint);
  min-width: 28px;
  text-align: right;
}

.queue-row--danger .queue-row__value {
  color: var(--danger-on-tint);
}

.queue-row__arrow {
  color: var(--text-faint);
  flex: 0 0 auto;
}

.overview__approval-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding-left: 2px;
}

.queue-row__sub-link {
  font-size: 12px;
  font-weight: 600;
  color: var(--accent-on-tint);
  text-decoration: none;
}

.queue-row__sub-link:hover {
  text-decoration: underline;
}

.overview__funnel-flow {
  display: flex;
  align-items: stretch;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 2px;
}

.funnel-stage {
  flex: 1 1 0;
  min-width: 156px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  color: var(--text);
  text-decoration: none;
  transition: border-color var(--motion), background var(--motion);
}

.funnel-stage:hover {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.funnel-stage:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.funnel-stage.is-bottleneck {
  border-color: var(--warning-line, var(--accent-line));
  background: var(--warning-soft, var(--accent-soft));
}

.funnel-stage__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.funnel-stage__index {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--accent-on-tint);
}

.funnel-stage__bottleneck {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--radius-full);
  background: var(--warning, var(--accent));
  color: #ffffff;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.5;
}

.funnel-stage__copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1 1 auto;
}

.funnel-stage__copy strong {
  font-size: 13px;
}

.funnel-stage__detail {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.4;
}

.funnel-stage__action {
  font-size: 11.5px;
  color: var(--text-faint);
  line-height: 1.4;
}

.funnel-stage__count {
  font-family: var(--font-display);
  font-size: 24px;
  font-weight: 600;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
}

.funnel-arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  color: var(--text-faint);
  font-size: 16px;
  font-weight: 600;
}

.overview__experiments {
  scroll-margin-top: 16px;
}

.overview__experiment-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}

.experiment-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  color: var(--text);
  text-decoration: none;
  transition: border-color var(--motion), background var(--motion);
}

.experiment-card:hover {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.experiment-card:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.experiment-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.experiment-card__head strong {
  font-size: 13.5px;
}

.experiment-card__meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 12px;
  color: var(--text-muted);
}

.overview__empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px;
  border: 1px dashed var(--line);
  border-radius: var(--radius-md);
}

@media (max-width: 1180px) {
  .overview__health-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 1020px) {
  .overview__onboarding {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .overview__health-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .overview__funnel-flow {
    flex-direction: column;
  }

  .funnel-arrow {
    transform: rotate(90deg);
  }
}
</style>
