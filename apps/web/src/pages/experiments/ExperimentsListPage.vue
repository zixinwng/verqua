<script setup lang="ts">
import { ElMessage, ElSelect, ElOption } from "element-plus";;
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import {
  experimentsApi,
  type Experiment,
  type ExperimentAlert,
  type ExperimentLayer,
  type ExperimentLiftPreview,
  type ExperimentSummary,
} from "../../api/client";
import ExperimentCreateDialog, {
  type ExperimentCreateContext,
} from "../../components/experiments/ExperimentCreateDialog.vue";
import ExperimentsCenterTabs from "../../components/experiments/ExperimentsCenterTabs.vue";
import { useProjectStore } from "../../stores/project";
import { useAsyncData } from "../../composables/useAsyncData";
import AppButton from "../../ui-kit/AppButton.vue";
import DataTable from "../../ui-kit/DataTable.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { DataTableColumn, DataTableRow, StatusTone } from "../../ui-kit/types";
import { joinWithSeparator } from "../../utils/separator";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();

const selectedLayer = ref("");
const onlyGuardrailAlerts = ref(false);
const onlyAiAnswer = ref(false);
const searchAiAnswerEnabled = computed(() => projectStore.isSearchAiAnswerEnabled);
const createDialogVisible = ref(false);
const createDialogContext = ref<ExperimentCreateContext | null>(null);
const tabsRefreshKey = ref(0);
const openAlertsState = useAsyncData(
  async () => {
    try {
      return await experimentsApi.listAlerts({
        ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
        status: "open",
      });
    } catch {
      return [] as ExperimentAlert[];
    }
  },
  [] as ExperimentAlert[],
);
const openAlertExperimentIds = computed(
  () => new Set(openAlertsState.data.value.map((alert) => alert.experiment_id)),
);

function extractQueryContext(): ExperimentCreateContext {
  const str = (key: string) => (typeof route.query[key] === "string" ? route.query[key] as string : undefined);
  return {
    projectId: str("project_id"),
    rulesetVersion: str("ruleset_version"),
    mainRulesetVersion: str("main_ruleset_version"),
    overlayRulesetVersion: str("overlay_ruleset_version"),
    clusterId: str("cluster_id"),
    querySetId: str("query_set_id"),
    autopilotRunId: str("autopilot_run_id"),
    pipelineProfile: str("pipeline_profile"),
    pipelineVersion: str("pipeline_version"),
    modelId: str("model_id"),
    modelName: str("model_name"),
    modelSlug: str("model_slug"),
    endpointSlug: str("endpoint_slug"),
    aiAnswerVersion: str("ai_answer_version"),
  };
}

function openCreateDialog(context: ExperimentCreateContext | null = null) {
  createDialogContext.value = context;
  createDialogVisible.value = true;
}

watch(
  () => route.query.create,
  (flag) => {
    if (flag === "1") {
      openCreateDialog(extractQueryContext());
    }
  },
  { immediate: true },
);

watch(createDialogVisible, (visible) => {
  if (!visible && route.query.create !== undefined) {
    void router.replace({ path: "/experiments/list", query: {} });
  }
});

async function onExperimentCreated() {
  tabsRefreshKey.value += 1;
  await Promise.all([
    layersState.run(),
    state.run(),
    summariesState.run(),
    openAlertsState.run(),
  ]);
}
const layersState = useAsyncData(
  () =>
    experimentsApi.listLayers(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as ExperimentLayer[],
);
const state = useAsyncData(
  () =>
    experimentsApi.listExperiments({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      ...(selectedLayer.value ? { layer_id: selectedLayer.value } : {}),
    }),
  [] as Experiment[],
);
const summariesState = useAsyncData(
  async () => {
    try {
      return await experimentsApi.getExperimentSummaries({
        ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
        ...(selectedLayer.value ? { layer_id: selectedLayer.value } : {}),
      });
    } catch {
      return [] as ExperimentSummary[];
    }
  },
  [] as ExperimentSummary[],
);

watch(
  () => projectStore.activeProjectId,
  () => {
    selectedLayer.value = "";
    tabsRefreshKey.value += 1;
    void Promise.all([
      layersState.run(),
      state.run(),
      summariesState.run(),
      openAlertsState.run(),
    ]);
  },
);

const startingId = ref("");

const layerNames = computed(() => {
  const map = new Map<string, string>();
  for (const layer of layersState.data.value) map.set(layer.id, layer.name);
  return map;
});

const columns = computed<DataTableColumn[]>(() => [
  { key: "name", label: t("experiments.list.colName"), semantic: "name", width: "260px" },
  {
    key: "status_guardrail",
    label: t("ux.experiments.list.colStatusGuardrail"),
    semantic: "status",
    width: "176px",
  },
  {
    key: "traffic_allocation",
    label: t("ux.experiments.list.colTrafficAllocation"),
    semantic: "tag",
    width: "230px",
    ellipsis: true,
  },
  {
    key: "policy_versions",
    label: t("experiments.list.colPolicyVersions"),
    semantic: "tag",
    width: "220px",
  },
  {
    key: "runtime",
    label: t("ux.experiments.list.colRuntime"),
    semantic: "time",
    width: "204px",
  },
  {
    key: "lift_preview",
    label: t("experiments.list.colLiftPreview"),
    semantic: "metric",
    width: "220px",
  },
  {
    key: "decision",
    label: t("experiments.list.colDecision"),
    semantic: "status",
    width: "120px",
  },
  {
    key: "actions",
    label: t("experiments.list.colActions"),
    semantic: "actions",
    width: "180px",
    align: "right",
  },
]);

function shortDate(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${month}-${day}`;
}

function formatTrafficRange(start: number, end: number): string {
  const pct = Number(((end - start) / 100).toFixed(2));
  return `${pct}% (${start}-${end})`;
}

function pipelineVersionOf(variant: Experiment["variants"][number]): string | null {
  const params = variant.algorithm_params;
  if (!params || typeof params !== "object" || Array.isArray(params)) return null;
  const pipeline = (params as Record<string, unknown>).pipeline;
  if (!pipeline || typeof pipeline !== "object" || Array.isArray(pipeline)) return null;
  const version = (pipeline as Record<string, unknown>).version;
  return typeof version === "string" && version.trim() !== "" ? version.trim() : null;
}

function aiAnswerVersionOf(variant: Experiment["variants"][number]): string | null {
  const params = variant.algorithm_params;
  if (!params || typeof params !== "object" || Array.isArray(params)) return null;
  const ver = (params as Record<string, unknown>).ai_answer_version;
  return typeof ver === "string" && ver.trim() !== "" ? ver.trim() : null;
}

function isAiAnswerExperiment(item: Experiment): boolean {
  return (item.variants ?? []).some((variant) => Boolean(aiAnswerVersionOf(variant)));
}

function isPureAiAnswerExperiment(item: Experiment): boolean {
  if (!isAiAnswerExperiment(item)) return false;
  return (item.variants ?? []).every(
    (variant) => !variant.ruleset_version && !pipelineVersionOf(variant),
  );
}

function fallbackPolicyVersions(item: Experiment): string[] {
  const versions: string[] = [];
  for (const variant of item.variants ?? []) {
    if (variant.ruleset_version && !versions.includes(variant.ruleset_version)) {
      versions.push(variant.ruleset_version);
    }
    const pipelineVersion = pipelineVersionOf(variant);
    if (pipelineVersion && !versions.includes(pipelineVersion)) {
      versions.push(pipelineVersion);
    }
    const aiVersion = aiAnswerVersionOf(variant);
    if (aiVersion && !versions.includes(aiVersion)) {
      versions.push(aiVersion);
    }
  }
  return versions;
}

function runtimeLabel(days: number | null | undefined, createdAt: unknown): string {
  const date = shortDate(createdAt);
  if (days === null || days === undefined) {
    return t("ux.experiments.list.runtimeNotStarted", { date });
  }
  return t("ux.experiments.list.runtime", { days, date });
}

function toRows(items: Experiment[]): DataTableRow[] {
  const summaryMap = new Map(
    summariesState.data.value.map((summary) => [summary.experiment_id, summary]),
  );
  const visibleItems = items.filter((item) => {
    if (!searchAiAnswerEnabled.value && isPureAiAnswerExperiment(item)) return false;
    if (searchAiAnswerEnabled.value && onlyAiAnswer.value && !isAiAnswerExperiment(item)) {
      return false;
    }
    return true;
  });
  const rows = visibleItems.map((item) => {
    const summary = summaryMap.get(item.id);
    const aiVersions = Array.from(
      new Set((item.variants ?? []).map(aiAnswerVersionOf).filter((v): v is string => Boolean(v))),
    );
    const baseVersions = summary
      ? [
          ...summary.bound_policy_versions.ruleset_versions,
          ...summary.bound_policy_versions.pipeline_versions,
        ]
      : fallbackPolicyVersions(item);
    const policyVersions = Array.from(new Set([...baseVersions, ...aiVersions]));
    const layerName = layerNames.value.get(item.layer_id) ?? item.layer_id ?? "—";
    const traffic = formatTrafficRange(item.range_start, item.range_end);
    return {
      id: item.id,
      name: item.name ?? "—",
      is_ai_answer: isAiAnswerExperiment(item),
      status: item.status ?? "draft",
      traffic_allocation: joinWithSeparator([layerName, traffic]),
      policy_versions: policyVersions,
      runtime: runtimeLabel(summary?.running_days, item.created_at),
      lift_preview: summary?.lift_preview ?? null,
      guardrail_health: summary?.guardrail_health ?? null,
      decision: item.decision ?? "",
    };
  });
  if (!onlyGuardrailAlerts.value) return rows;
  return rows.filter(
    (row) =>
      row.guardrail_health === "warning" ||
      row.guardrail_health === "critical" ||
      openAlertExperimentIds.value.has(String(row.id)),
  );
}

function liftMetricLabel(metric: string): string {
  return metric === "conversion_rate"
    ? t("experiments.detail.kpiConversionRate")
    : t("experiments.detail.kpiCtr");
}

function formatLiftPreviewValue(value: unknown): string {
  if (!value || typeof value !== "object") return "—";
  return formatLiftPreview(value as ExperimentLiftPreview);
}

function formatLiftPreview(preview: ExperimentLiftPreview | null): string {
  if (!preview) return "—";
  const lift = preview.relative_lift;
  const liftText =
    lift === null || lift === undefined || !Number.isFinite(lift)
      ? "—"
      : `${lift > 0 ? "+" : ""}${(lift * 100).toFixed(2)}%`;
  const significanceKey = `experiments.detail.significance.${preview.significance}`;
  const translated = t(significanceKey);
  const significance = translated === significanceKey ? preview.significance : translated;
  return joinWithSeparator([liftMetricLabel(preview.metric), liftText, significance]);
}

function guardrailHealthLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `experiments.list.guardrailHealth.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function guardrailHealthTone(status: unknown): StatusTone {
  if (status === "critical") return "danger";
  if (status === "warning") return "warning";
  if (status === "healthy") return "success";
  return "info";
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

async function reloadExperiments() {
  await Promise.all([state.run(), summariesState.run()]);
}

watch(selectedLayer, reloadExperiments);

async function startExperiment(id: string) {
  if (!id) return;
  startingId.value = id;
  try {
    const updated = await experimentsApi.startExperiment(id);
    state.data.value = state.data.value.map((item) => (item.id === id ? updated : item));
    ElMessage.success(t("experiments.list.startDone"));
  } catch {
    ElMessage.error(t("experiments.list.startFailed"));
  } finally {
    startingId.value = "";
  }
}

onMounted(async () => {
  await Promise.all([
    layersState.run(),
    state.run(),
    summariesState.run(),
    openAlertsState.run(),
  ]);
});
</script>

<template>
  <div class="sl-stack" data-test="experiments-list-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :title="t('experiments.list.title')"
      :subtitle="t('experiments.list.subtitle')"
    >
      <template #actions>
        <AppButton
          variant="primary"
          test-id="experiment-create-open"
          @click="openCreateDialog(null)"
        >
          {{ t("ux.experiments.list.createAction") }}
        </AppButton>
      </template>
    </PageHeader>

    <ExperimentsCenterTabs
      :refresh-key="tabsRefreshKey"
      :open-alert-count="openAlertsState.data.value.length"
    />

    <section class="sl-card sl-inline experiments-layer-filter">
      <label class="sl-field">
        <span class="sl-field__label">{{ t("experiments.list.layerFilterLabel") }}</span>
        <ElSelect
          v-model="selectedLayer"
          data-test="experiments-layer-filter"
          size="small"
          :empty-values="[undefined, null]"
          :placeholder="t('experiments.list.layerFilterAll')"
        >
          <ElOption value="" :label="t('experiments.list.layerFilterAll')" />
          <ElOption v-for="layer in layersState.data.value" :key="layer.id" :value="layer.id" :label="layer.name" />
        </ElSelect>
      </label>
      <label class="experiments-guardrail-toggle">
        <input
          v-model="onlyGuardrailAlerts"
          type="checkbox"
          data-test="experiments-guardrail-only"
        />
        <span>{{ t("ux.experiments.list.onlyGuardrailAlerts") }}</span>
      </label>
      <label v-if="searchAiAnswerEnabled" class="experiments-guardrail-toggle">
        <input
          v-model="onlyAiAnswer"
          type="checkbox"
          data-test="experiments-ai-answer-only"
        />
        <span>{{ t("aiAnswer.expList.onlyAiAnswer") }}</span>
      </label>
    </section>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('experiments.list.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('experiments.list.empty')"
      :empty-description="t('experiments.list.emptyHint')"
      test-id="experiments-list-table"
    >
      <template #cell-name="{ row }">
        <div class="sl-inline" style="gap: 6px; flex-wrap: wrap">
          <RouterLink
            :to="`/experiments/${row.id}`"
            :title="String(row.name)"
            :data-test="`experiment-detail-link-${row.id}`"
          >
            {{ row.name }}
          </RouterLink>
          <StatusBadge
            v-if="searchAiAnswerEnabled && row.is_ai_answer"
            :label="t('nav.sidebar.rules.aiAnswers')"
            tone="success"
            :data-test="`experiment-ai-badge-${row.id}`"
          />
        </div>
      </template>
      <template #cell-status_guardrail="{ row }">
        <div class="sl-inline experiments-status-badges">
          <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
          <StatusBadge
            v-if="row.guardrail_health"
            :label="guardrailHealthLabel(row.guardrail_health)"
            :tone="guardrailHealthTone(row.guardrail_health)"
          />
        </div>
      </template>
      <template #cell-policy_versions="{ value }">
        <div v-if="Array.isArray(value) && value.length > 0" class="sl-inline experiments-policy-badges">
          <StatusBadge
            v-for="version in value"
            :key="String(version)"
            :label="String(version)"
            tone="accent"
          />
        </div>
        <span v-else>—</span>
      </template>
      <template #cell-lift_preview="{ value, row }">
        <span :data-test="`experiment-lift-preview-${row.id}`">
          {{ formatLiftPreviewValue(value) }}
        </span>
      </template>
      <template #cell-decision="{ value }">
        <StatusBadge
          v-if="value"
          :label="decisionLabel(value)"
          :tone="decisionTone(value)"
        />
        <span v-else>—</span>
      </template>
      <template #cell-actions="{ row }">
        <div class="sl-inline experiments-actions">
          <AppButton
            v-if="row.status === 'draft'"
            variant="primary"
            size="sm"
            :loading="startingId === row.id"
            :test-id="`experiment-start-${row.id}`"
            @click="startExperiment(String(row.id ?? ''))"
          >
            {{
              startingId === row.id
                ? t("experiments.list.starting")
                : t("experiments.list.startAction")
            }}
          </AppButton>
          <RouterLink
            class="sl-button sl-button--secondary sl-button--sm"
            :to="`/experiments/${row.id}`"
            :data-test="`experiment-view-${row.id}`"
          >
            {{ t("experiments.list.viewDetail") }}
          </RouterLink>
        </div>
      </template>
    </DataTable>

    <ExperimentCreateDialog
      v-model="createDialogVisible"
      :initial-context="createDialogContext"
      @created="onExperimentCreated"
    />
  </div>
</template>

<style scoped>
.experiments-layer-filter {
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 16px;
}

.experiments-guardrail-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: var(--control-md);
  font-size: 13px;
  color: var(--text);
  cursor: pointer;
}

.experiments-policy-badges {
  flex-wrap: wrap;
}

.experiments-status-badges {
  flex-wrap: nowrap;
  gap: 6px;
  justify-content: flex-start;
}

.experiments-actions {
  justify-content: flex-end;
}
</style>
