<script setup lang="ts">
import { ElButton, ElDialog, ElInput, ElMessage, ElPagination, ElTabPane, ElTabs, ElTable, ElTableColumn, ElTooltip, ElSelect, ElOption } from "element-plus";;
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import {
  casesApi,
  type MergeSuggestionCard,
  type MergeSuggestionPage,
} from "../../api/client";
import { uxCasesApi, type UxCaseCluster, type UxClusterListPage } from "../../api/ux/cases";
import AiCapabilityNotice from "../../components/AiCapabilityNotice.vue";
import { useProjectStore } from "../../stores/project";
import { useAsyncData } from "../../composables/useAsyncData";
import { useTimeWindow } from "../../composables/useTimeWindow";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import TimeRangeFilter from "../../ui-kit/TimeRangeFilter.vue";
import type { StatusTone } from "../../ui-kit/types";
import {
  clusterStatusLabel,
  clusterStatusTone,
  formatPercent,
  formatPv,
  formatScore,
  linkKindLabel,
  pvSourceLabel,
  rootCauseLabel,
  severityLabel,
  severityTone,
  signalLabel,
  stageLabel,
  stageTone,
  trackLabel,
} from "../../utils/casesUx";
import { formatTime } from "../../utils/format";
import { normalizeTimeWindowDays } from "../../utils/timeWindow";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();
const diagnosisAiEnabled = computed(() => projectStore.isAiCapabilityEnabled("diagnosis"));
const masterAiDisabled = computed(() => !projectStore.activeProjectAiCapabilities.enabled);
const diagnosisDisabledTooltip = computed(() =>
  masterAiDisabled.value
    ? t("aiCapability.disabledMasterNotice")
    : t("aiCapability.disabledNotice", { capability: t("admin.projects.form.aiDiagnosis") }),
);

const QUEUES = [
  "all",
  "merge_suggestion",
  "pending_attribution",
  "handoff_sent",
  "to_verify",
] as const;
const STATUSES = ["open", "attributed", "fixing", "verified", "closed"] as const;
const SIGNALS = [
  "zero_result",
  "low_relevance",
  "low_ctr",
  "feedback",
  "mixed",
  "policy_risk",
] as const;
const ROOT_CAUSES = ["tokenization", "synonym", "recall", "ranking", "data", "frontend", "other"] as const;
const SORTS = ["affected_pv_desc", "updated_at_desc", "affected_pv_asc"] as const;
const SEVERITIES = ["low", "medium", "high", "critical"] as const;
const WINDOW_PRESETS = [7, 14, 30, 90] as const;

const {
  days,
  presets: windowPresets,
  setDays,
  presetLabel,
  windowLabel,
} = useTimeWindow({
  initial: normalizeTimeWindowDays(route.query.days, WINDOW_PRESETS),
  presets: WINDOW_PRESETS,
});

const pageSize = 10;
const filters = reactive({
  queue: typeof route.query.queue === "string" && route.query.queue ? route.query.queue : "all",
  status: typeof route.query.status === "string" ? route.query.status : "",
  signal: "",
  rootCause: "",
  severity: "",
  search: "",
  sort: "affected_pv_desc",
});
const page = ref(1);
const selectedRows = ref<UxCaseCluster[]>([]);
const merging = ref(false);
const mergeVisible = ref(false);
const mergeTargetId = ref("");
const organizing = ref(false);
const tableRef = ref<{ clearSelection: () => void } | null>(null);

const emptyPage: UxClusterListPage = {
  items: [],
  total: 0,
  limit: pageSize,
  offset: 0,
  queue_counts: {
    all: 0,
    pending_attribution: 0,
    merge_suggestion: 0,
    handoff_sent: 0,
    to_verify: 0,
  },
  pending_unclustered_badcases: 0,
};

const state = useAsyncData(
  () =>
    uxCasesApi.listClusters({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      ...(filters.queue && filters.queue !== "all" ? { queue: filters.queue } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.signal ? { signal: filters.signal } : {}),
      ...(filters.rootCause ? { root_cause: filters.rootCause } : {}),
      ...(filters.severity ? { severity: filters.severity } : {}),
      ...(filters.search.trim() ? { search: filters.search.trim() } : {}),
      sort: filters.sort,
      days: days.value,
      limit: pageSize,
      offset: (page.value - 1) * pageSize,
    }),
  emptyPage,
);

const emptySuggestions: MergeSuggestionPage = { items: [], total: 0 };
const suggestionsState = useAsyncData(
  () =>
    casesApi.listMergeSuggestions({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      limit: 50,
    }),
  emptySuggestions,
);
const refreshingSuggestions = ref(false);

const rows = computed<UxCaseCluster[]>(() => state.data.value.items ?? []);
const total = computed(() => state.data.value.total ?? 0);
const queueCounts = computed(() => state.data.value.queue_counts ?? emptyPage.queue_counts);
const suggestions = computed(() => suggestionsState.data.value.items ?? []);
const pendingUnclustered = computed(() => state.data.value.pending_unclustered_badcases ?? 0);

let searchTimer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => filters.search,
  () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = null;
      page.value = 1;
      selectedRows.value = [];
      void state.run();
    }, 250);
  },
);

watch(
  () => filters.queue,
  (queue) => {
    if (queue === "merge_suggestion") void suggestionsState.run();
  },
);

watch(
  () => projectStore.activeProjectId,
  () => {
    page.value = 1;
    selectedRows.value = [];
    tableRef.value?.clearSelection();
    void state.run();
    if (filters.queue === "merge_suggestion") void suggestionsState.run();
  },
);

watch(days, () => {
  page.value = 1;
  selectedRows.value = [];
  tableRef.value?.clearSelection();
  void state.run();
});

const selectedIds = computed(() => selectedRows.value.map((row) => row.cluster_id));

function pvSource(row: UxCaseCluster): "live" | "stored" {
  return row.pv_source === "live" ? "live" : "stored";
}

function displayPv(row: UxCaseCluster): number {
  return typeof row.pv === "number" && Number.isFinite(row.pv)
    ? row.pv
    : Number(row.affected_pv ?? 0);
}

function repQueriesSummary(row: UxCaseCluster): string {
  const queries = (row.representative_queries ?? [])
    .map((item) => item.query)
    .slice(0, 3)
    .join(" · ");
  return queries;
}

function statusLabel(status: unknown): string {
  return clusterStatusLabel(t, status);
}

function statusTone(status: unknown): StatusTone {
  return clusterStatusTone(status);
}

function rootCause(category: unknown): string {
  return rootCauseLabel(t, category);
}

function signal(bucket: unknown): string {
  return signalLabel(t, bucket);
}

function severity(value: unknown): string {
  return severityLabel(t, value);
}

function stageText(row: UxCaseCluster): string {
  if (row.stage?.key) return stageLabel(t, row.stage);
  return clusterStatusLabel(t, row.status);
}

function stageLinks(row: UxCaseCluster) {
  return row.stage?.links ?? [];
}

function confidenceText(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${Math.round(value)}%`;
}

function onSelectionChange(rowsSelected: UxCaseCluster[]) {
  selectedRows.value = rowsSelected;
}

function onQueueChange() {
  page.value = 1;
  selectedRows.value = [];
  tableRef.value?.clearSelection();
  void state.run();
  if (filters.queue === "merge_suggestion") void suggestionsState.run();
}

function onFilterChange() {
  page.value = 1;
  selectedRows.value = [];
  void state.run();
}

function applySearch() {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  page.value = 1;
  void state.run();
}

function onPageChange(next: number) {
  page.value = next;
  void state.run();
}

async function organizePending() {
  organizing.value = true;
  try {
    const result = await casesApi.organizeClusters({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      use_ai: true,
    });
    ElMessage.success(
      t("ux.cases.clusters.pendingOrganizeDone", { clusters: result.clusters?.length ?? 0 }),
    );
    await Promise.all([state.run(), suggestionsState.run()]);
  } catch {
    ElMessage.error(t("ux.cases.clusters.pendingOrganizeFailed"));
  } finally {
    organizing.value = false;
  }
}

function mergeSuggestionQueries(card: MergeSuggestionCard, side: "a" | "b"): string {
  const cluster = card[side];
  return (cluster.representative_queries ?? [])
    .map((item) => item.query)
    .slice(0, 3)
    .join(" · ");
}

function mergeSuggestionReason(card: MergeSuggestionCard): string {
  if (card.reason_code) {
    const key = `cases.governance.merge.reasonCode.${card.reason_code}`;
    const translated = t(key);
    if (translated !== key) return translated;
  }
  return card.reason ?? "";
}

const activeSuggestion = ref<MergeSuggestionCard | null>(null);
const suggestionDialogMode = ref<"confirm" | "ignore">("confirm");
const suggestionDialogVisible = ref(false);
const suggestionSubmitting = ref(false);
const suggestionError = ref("");

function openSuggestionDialog(card: MergeSuggestionCard, mode: "confirm" | "ignore") {
  activeSuggestion.value = card;
  suggestionDialogMode.value = mode;
  suggestionError.value = "";
  suggestionDialogVisible.value = true;
}

async function submitSuggestionDecision() {
  const card = activeSuggestion.value;
  if (!card) return;
  suggestionSubmitting.value = true;
  suggestionError.value = "";
  try {
    if (suggestionDialogMode.value === "confirm") {
      await casesApi.confirmMergeSuggestion(card.suggestion_id, {
        ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      });
      ElMessage.success(
        t("cases.governance.merge.mergeDone", {
          target:
            card.a.affected_pv >= card.b.affected_pv ? card.a.title : card.b.title,
        }),
      );
    } else {
      await casesApi.ignoreMergeSuggestion(card.suggestion_id, {
        ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      });
      ElMessage.success(t("cases.governance.merge.ignoreDone"));
    }
    suggestionDialogVisible.value = false;
    await Promise.all([state.run(), suggestionsState.run()]);
  } catch {
    suggestionError.value =
      suggestionDialogMode.value === "confirm"
        ? t("cases.governance.merge.mergeFailed")
        : t("cases.governance.merge.ignoreFailed");
  } finally {
    suggestionSubmitting.value = false;
  }
}

async function refreshSuggestions() {
  refreshingSuggestions.value = true;
  try {
    await casesApi.refreshMergeSuggestions({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
    });
    ElMessage.success(t("cases.governance.merge.refreshDone"));
    await Promise.all([state.run(), suggestionsState.run()]);
  } catch {
    ElMessage.error(t("cases.governance.merge.refreshFailed"));
  } finally {
    refreshingSuggestions.value = false;
  }
}

function openMergeDialog() {
  if (selectedRows.value.length < 2) {
    ElMessage.warning(t("cases.clusters.selectAtLeastTwo"));
    return;
  }
  const sorted = [...selectedRows.value].sort((a, b) => displayPv(b) - displayPv(a));
  mergeTargetId.value = sorted[0]?.cluster_id ?? selectedRows.value[0]!.cluster_id;
  mergeVisible.value = true;
}

async function confirmMerge() {
  if (selectedIds.value.length < 2) return;
  merging.value = true;
  try {
    const result = await casesApi.mergeClusters({
      cluster_ids: [...selectedIds.value],
      ...(mergeTargetId.value ? { target_cluster_id: mergeTargetId.value } : {}),
    });
    const target =
      result?.cluster_id ?? result?.target?.cluster_id ?? mergeTargetId.value ?? selectedIds.value[0] ?? "";
    ElMessage.success(t("cases.clusters.mergeDone", { target }));
    mergeVisible.value = false;
    selectedRows.value = [];
    tableRef.value?.clearSelection();
    await state.run();
  } catch {
    ElMessage.error(t("cases.clusters.mergeFailed"));
  } finally {
    merging.value = false;
  }
}

function openDetail(row: UxCaseCluster, _column?: unknown, event?: MouseEvent) {
  const target = event?.target as HTMLElement | null;
  if (target?.closest("input,button,a,.el-checkbox")) return;
  if (row?.cluster_id) void router.push(`/cases/clusters/${row.cluster_id}`);
}

onMounted(() => {
  void state.run();
  if (filters.queue === "merge_suggestion") void suggestionsState.run();
});
</script>

<template>
  <div class="sl-stack" data-test="cases-clusters-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('cases.clusters.title')"
      :subtitle="t('cases.clusters.subtitle')"
    >
      <template #actions>
        <ElTooltip :disabled="diagnosisAiEnabled" :content="diagnosisDisabledTooltip">
          <span>
            <ElButton
              type="primary"
              :loading="organizing"
              :disabled="!diagnosisAiEnabled"
              data-test="clusters-organize-pending"
              @click="organizePending"
            >
              {{
                organizing
                  ? t("ux.cases.clusters.pendingOrganizing")
                  : t("ux.cases.clusters.pendingOrganize", { count: pendingUnclustered })
              }}
            </ElButton>
          </span>
        </ElTooltip>
        <ElButton
          v-if="filters.queue === 'merge_suggestion'"
          :loading="refreshingSuggestions"
          data-test="merge-suggestions-refresh"
          @click="refreshSuggestions"
        >
          {{
            refreshingSuggestions
              ? t("cases.governance.merge.refreshing")
              : t("cases.governance.merge.refresh")
          }}
        </ElButton>
        <ElButton
          :loading="merging"
          :disabled="selectedIds.length < 2"
          data-test="cluster-merge-selected"
          @click="openMergeDialog"
        >
          {{ merging ? t("cases.clusters.merging") : t("cases.clusters.mergeSelected") }}
        </ElButton>
      </template>
    </PageHeader>
    <AiCapabilityNotice
      v-if="!diagnosisAiEnabled"
      capability="diagnosis"
      :master-disabled="masterAiDisabled"
    />

    <div class="sl-inline sl-wrap clusters-meta" data-test="clusters-window-meta">
      <TimeRangeFilter
        :model-value="days"
        :presets="windowPresets"
        :format-preset="presetLabel"
        :format-window="windowLabel"
        :aria-label="t('ux.cases.clusters.windowAria')"
        size="sm"
        test-id="cases-clusters-window"
        @update:model-value="setDays"
      />
      <RouterLink
        class="sl-link"
        to="/cases/items"
        data-test="clusters-pending-items-link"
      >
        {{ t("ux.cases.clusters.pendingViewItems") }}
      </RouterLink>
    </div>

    <ElTabs v-model="filters.queue" data-test="cluster-queue-tabs" @tab-change="onQueueChange">
      <ElTabPane
        v-for="queue in QUEUES"
        :key="queue"
        :name="queue"
        :data-test="`cluster-queue-${queue}`"
      >
        <template #label>
          <span>
            {{ t(`cases.clusters.queues.${queue}`) }}
            <span
              class="sl-field__hint"
              :data-test="`cluster-queue-count-${queue}`"
              style="margin-left: 4px"
            >
              {{ queueCounts[queue] }}
            </span>
          </span>
        </template>
      </ElTabPane>
    </ElTabs>

    <section class="sl-card sl-inline sl-wrap-end">
      <label class="sl-field" style="min-width: 220px">
        <span class="sl-field__label">{{ t("cases.clusters.colTitle") }}</span>
        <ElInput
          v-model="filters.search"
          clearable
          :placeholder="t('cases.clusters.searchPlaceholder')"
          data-test="cluster-search"
          @keyup.enter="applySearch"
          @clear="applySearch"
        />
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.clusters.statusFilter") }}</span>
        <ElSelect
          v-model="filters.status"
          data-test="cluster-status-filter"
          @change="onFilterChange"
          size="small"
          :empty-values="[undefined, null]"
          :placeholder="t('cases.clusters.allStatuses')"
        >
          <ElOption value="" :label="t('cases.clusters.allStatuses')" />
          <ElOption v-for="status in STATUSES" :key="status" :value="status" :label="statusLabel(status)" />
        </ElSelect>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.clusters.signalFilter") }}</span>
        <ElSelect
          v-model="filters.signal"
          data-test="cluster-signal-filter"
          @change="onFilterChange"
          size="small"
          :empty-values="[undefined, null]"
          :placeholder="t('cases.clusters.allSignals')"
        >
          <ElOption value="" :label="t('cases.clusters.allSignals')" />
          <ElOption v-for="sig in SIGNALS" :key="sig" :value="sig" :label="signal(sig)" />
        </ElSelect>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.clusters.rootCauseFilter") }}</span>
        <ElSelect
          v-model="filters.rootCause"
          data-test="cluster-root-cause-filter"
          @change="onFilterChange"
          size="small"
          :empty-values="[undefined, null]"
          :placeholder="t('cases.clusters.allRootCauses')"
        >
          <ElOption value="" :label="t('cases.clusters.allRootCauses')" />
          <ElOption v-for="rc in ROOT_CAUSES" :key="rc" :value="rc" :label="rootCause(rc)" />
        </ElSelect>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.governance.filterSeverity") }}</span>
        <ElSelect
          v-model="filters.severity"
          data-test="cluster-severity-filter"
          @change="onFilterChange"
          size="small"
          :empty-values="[undefined, null]"
          :placeholder="t('cases.governance.allSeverities')"
        >
          <ElOption value="" :label="t('cases.governance.allSeverities')" />
          <ElOption v-for="sev in SEVERITIES" :key="sev" :value="sev" :label="severity(sev)" />
        </ElSelect>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.clusters.sortLabel") }}</span>
        <ElSelect
          v-model="filters.sort"
          data-test="cluster-sort"
          @change="onFilterChange"
          size="small"
          :placeholder="t('cases.clusters.sortLabel')"
        >
          <ElOption v-for="sort in SORTS" :key="sort" :value="sort" :label="t(`cases.clusters.sorts.${sort}`)" />
        </ElSelect>
      </label>
    </section>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('cases.clusters.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <template v-else>
      <section
        v-if="filters.queue === 'merge_suggestion'"
        class="sl-stack"
        data-test="merge-suggestions-list"
      >
        <ErrorState
          v-if="suggestionsState.error.value"
          :title="t('common.loadingFailed')"
          :description="t('cases.governance.merge.refreshFailed')"
          :retry-label="t('common.retry')"
          @retry="suggestionsState.run"
        />
        <template v-else>
          <EmptyState
            v-if="suggestions.length === 0"
            :title="t('cases.governance.merge.empty')"
            :description="t('cases.governance.merge.emptyHint')"
          />
          <article
            v-for="card in suggestions"
            :key="card.suggestion_id"
            class="sl-card sl-stack"
            :data-test="`merge-suggestion-card-${card.suggestion_id}`"
          >
            <div class="sl-inline sl-wrap" style="justify-content: space-between">
              <strong>
                {{ t("cases.governance.merge.similarity", { value: Math.round((card.similarity ?? 0) * 100) }) }}
              </strong>
              <span class="sl-field__hint">
                {{ t("cases.governance.merge.created") }}: {{ formatTime(card.created_at) }}
              </span>
            </div>
            <p class="sl-card__description">{{ mergeSuggestionReason(card) }}</p>
            <div class="sl-grid" style="grid-template-columns: repeat(2, minmax(0, 1fr))">
              <div class="sl-stack" :data-test="`merge-suggestion-a-${card.suggestion_id}`">
                <span class="sl-field__label">{{ t("cases.governance.merge.colA") }}</span>
                <RouterLink class="sl-link" :to="`/cases/clusters/${card.a.cluster_id}`">
                  <strong>{{ card.a.title }}</strong>
                </RouterLink>
                <span class="sl-field__hint">
                  {{
                    t("cases.governance.merge.colPv", { pv: formatPv(card.a.affected_pv) })
                  }}
                  · {{ t("cases.governance.merge.colCases", { count: card.a.case_count }) }}
                </span>
                <span class="sl-field__hint">{{ mergeSuggestionQueries(card, "a") }}</span>
              </div>
              <div class="sl-stack" :data-test="`merge-suggestion-b-${card.suggestion_id}`">
                <span class="sl-field__label">{{ t("cases.governance.merge.colB") }}</span>
                <RouterLink class="sl-link" :to="`/cases/clusters/${card.b.cluster_id}`">
                  <strong>{{ card.b.title }}</strong>
                </RouterLink>
                <span class="sl-field__hint">
                  {{
                    t("cases.governance.merge.colPv", { pv: formatPv(card.b.affected_pv) })
                  }}
                  · {{ t("cases.governance.merge.colCases", { count: card.b.case_count }) }}
                </span>
                <span class="sl-field__hint">{{ mergeSuggestionQueries(card, "b") }}</span>
              </div>
            </div>
            <div class="sl-inline sl-wrap">
              <ElButton
                type="primary"
                size="small"
                :data-test="`merge-suggestion-confirm-${card.suggestion_id}`"
                @click="openSuggestionDialog(card, 'confirm')"
              >
                {{ t("cases.governance.merge.confirmAction") }}
              </ElButton>
              <ElButton
                size="small"
                :data-test="`merge-suggestion-ignore-${card.suggestion_id}`"
                @click="openSuggestionDialog(card, 'ignore')"
              >
                {{ t("cases.governance.merge.ignoreAction") }}
              </ElButton>
            </div>
          </article>
        </template>
      </section>

      <template v-else>
        <div class="cases-table-scroll">
          <ElTable
            ref="tableRef"
            :data="rows"
            v-loading="state.loading.value"
            row-key="cluster_id"
            :empty-text="t('common.empty')"
            data-test="cases-clusters-table"
            style="width: 100%"
            @selection-change="onSelectionChange"
            @row-click="openDetail"
          >
            <ElTableColumn type="selection" width="48" fixed="left" />
            <ElTableColumn :label="t('ux.cases.clusters.colId')" min-width="230" fixed="left">
              <template #default="{ row }">
                <div class="sl-stack" style="gap: 3px">
                  <RouterLink
                    class="sl-link"
                    :to="`/cases/clusters/${row.cluster_id}`"
                    :data-test="`cluster-detail-link-${row.cluster_id}`"
                    @click.stop
                  >
                    <strong>{{ row.title }}</strong>
                  </RouterLink>
                  <span v-if="repQueriesSummary(row as UxCaseCluster)" class="sl-field__hint">
                    {{ repQueriesSummary(row as UxCaseCluster) }}
                  </span>
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.clusters.colSignal')" width="104">
              <template #default="{ row }">{{ signal(row.signal_bucket) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.clusters.colRootCause')" width="104">
              <template #default="{ row }">{{ rootCause(row.root_cause_category) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.clusters.colSeverity')" width="96">
              <template #default="{ row }">
                <StatusBadge :label="severity(row.severity)" :tone="severityTone(row.severity)" />
              </template>
            </ElTableColumn>
            <ElTableColumn
              :label="t('ux.cases.clusters.colPv')"
              min-width="140"
            >
              <template #default="{ row }">
                <div class="sl-inline" style="gap: 6px; align-items: center">
                  <strong>{{ formatPv(displayPv(row as UxCaseCluster)) }}</strong>
                  <span
                    v-if="pvSource(row as UxCaseCluster) === 'stored'"
                    class="sl-window-badge sl-window-badge--snapshot"
                    :title="t('ux.cases.clusters.pvFallbackHint')"
                    :data-test="`cluster-pv-source-${row.cluster_id}`"
                  >
                    {{ pvSourceLabel(t, pvSource(row as UxCaseCluster)) }}
                  </span>
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.clusters.colOnline')" min-width="150">
              <template #default="{ row }">
                <div
                  v-if="row.metrics?.known"
                  class="sl-stack"
                  style="gap: 2px"
                  :data-test="`cluster-online-metrics-${row.cluster_id}`"
                >
                  <span class="sl-field__hint">
                    {{ t("ux.cases.clusters.onlineCtr", { value: formatPercent(row.metrics.ctr) }) }}
                    · {{ t("ux.cases.clusters.onlineCvr", { value: formatPercent(row.metrics.cvr) }) }}
                  </span>
                  <span class="sl-field__hint">
                    {{ t("ux.cases.clusters.onlineZero", { value: formatPercent(row.metrics.zero_result_rate) }) }}
                  </span>
                </div>
                <span
                  v-else
                  class="sl-field__hint"
                  :data-test="`cluster-online-metrics-${row.cluster_id}`"
                >
                  {{ t("ux.cases.clusters.onlineUnknown") }}
                </span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.clusters.colOffline')" min-width="140">
              <template #default="{ row }">
                <div
                  v-if="row.offline_metrics?.known"
                  class="sl-stack"
                  style="gap: 2px"
                  :data-test="`cluster-offline-metrics-${row.cluster_id}`"
                >
                  <span class="sl-field__hint">
                    {{ t("ux.cases.clusters.offlineNdcg", { value: formatScore(row.offline_metrics.avg_ndcg) }) }}
                  </span>
                  <span class="sl-field__hint">
                    {{ t("ux.cases.clusters.offlineLow", { value: formatPercent(row.offline_metrics.low_score_rate) }) }}
                  </span>
                </div>
                <span
                  v-else
                  class="sl-field__hint"
                  :data-test="`cluster-offline-metrics-${row.cluster_id}`"
                >
                  {{ t("ux.cases.clusters.offlineUnknown") }}
                </span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.clusters.colCases')" width="96">
              <template #default="{ row }">{{ row.case_count }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.clusters.colConfidence')" width="92">
              <template #default="{ row }">{{ confidenceText(row.confidence) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.clusters.colStatus')" width="100">
              <template #default="{ row }">
                <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.clusters.colStage')" min-width="230">
              <template #default="{ row }">
                <div class="sl-stack cluster-stage-cell" :data-test="`cluster-stage-${row.cluster_id}`">
                  <div class="sl-inline sl-wrap" style="gap: 4px; align-items: center">
                    <StatusBadge
                      :label="stageText(row as UxCaseCluster)"
                      :tone="row.stage?.key ? stageTone(row.stage) : 'neutral'"
                    />
                    <span v-if="row.stage?.track" class="sl-field__hint">
                      {{ trackLabel(t, row.stage.track) }}
                    </span>
                  </div>
                  <div v-if="stageLinks(row as UxCaseCluster).length > 0" class="sl-inline sl-wrap" style="gap: 4px">
                    <RouterLink
                      v-for="(link, index) in stageLinks(row as UxCaseCluster)"
                      :key="`${link.kind}-${link.target_id}-${index}`"
                      class="sl-link cluster-stage-link"
                      :to="link.to"
                      :data-test="`cluster-stage-link-${row.cluster_id}-${link.kind}`"
                      :title="link.label ?? link.target_id"
                      @click.stop
                    >
                      {{ linkKindLabel(t, link.kind) }}
                    </RouterLink>
                  </div>
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.clusters.colUpdatedAt')" width="166">
              <template #default="{ row }">{{ formatTime(row.updated_at) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.clusters.colActions')" width="104" fixed="right">
              <template #default="{ row }">
                <RouterLink
                  class="sl-button sl-button--secondary sl-button--sm"
                  :to="`/cases/clusters/${row.cluster_id}`"
                  :data-test="`cluster-view-${row.cluster_id}`"
                  @click.stop
                >
                  {{ t("ux.cases.clusters.viewDetail") }}
                </RouterLink>
              </template>
            </ElTableColumn>
            <template #empty>
              <EmptyState
                :title="t('cases.clusters.empty')"
                :description="t('cases.clusters.emptyHint')"
              />
            </template>
          </ElTable>
        </div>

        <ElPagination
          v-if="rows.length > 0 || page > 1"
          :current-page="page"
          :page-size="pageSize"
          :total="total"
          layout="prev, pager, next"
          data-test="cluster-pagination"
          @current-change="onPageChange"
        />
      </template>
    </template>

    <ElDialog
      v-model="mergeVisible"
      :title="t('cases.clusters.mergeDialogTitle')"
      width="520px"
      align-center
      :close-on-click-modal="false"
      data-test="cluster-merge-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">{{ t("cases.clusters.mergeDialogHint") }}</p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.clusters.mergeTargetLabel") }}</span>
          <ElSelect
            v-model="mergeTargetId"
            data-test="cluster-merge-target"
            :placeholder="t('cases.clusters.mergeTargetLabel')"
          >
            <ElOption v-for="row in selectedRows" :key="row.cluster_id" :value="row.cluster_id" :label="row.title + ' (PV ' + formatPv(displayPv(row)) + ')'" />
          </ElSelect>
        </label>
      </div>
      <template #footer>
        <ElButton @click="mergeVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="merging"
          data-test="cluster-merge-confirm"
          @click="confirmMerge"
        >
          {{ t("cases.clusters.mergeConfirmAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="suggestionDialogVisible"
      :title="
        suggestionDialogMode === 'confirm'
          ? t('cases.governance.merge.confirmDialogTitle')
          : t('cases.governance.merge.ignoreDialogTitle')
      "
      width="520px"
      align-center
      :close-on-click-modal="false"
      data-test="merge-suggestion-dialog"
    >
      <div v-if="activeSuggestion" class="sl-stack">
        <p class="sl-card__description">
          {{
            suggestionDialogMode === "confirm"
              ? t("cases.governance.merge.confirmDialogHint", {
                  a: activeSuggestion.a.title,
                  b: activeSuggestion.b.title,
                  target:
                    activeSuggestion.a.affected_pv >= activeSuggestion.b.affected_pv
                      ? activeSuggestion.a.title
                      : activeSuggestion.b.title,
                })
              : t("cases.governance.merge.ignoreDialogHint", {
                  a: activeSuggestion.a.title,
                  b: activeSuggestion.b.title,
                })
          }}
        </p>
        <p v-if="suggestionError" class="sl-form-error" role="alert">
          {{ suggestionError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="suggestionDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="suggestionSubmitting"
          data-test="merge-suggestion-dialog-confirm"
          @click="submitSuggestionDecision"
        >
          {{
            suggestionDialogMode === "confirm"
              ? t("cases.governance.merge.confirmConfirm")
              : t("cases.governance.merge.ignoreConfirm")
          }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.sl-wrap-end {
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
}
.clusters-meta {
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cases-table-scroll {
  width: 100%;
}
.cluster-stage-cell {
  gap: 3px;
}
.cluster-stage-link {
  font-size: 12px;
}
.sl-wrap {
  flex-wrap: wrap;
  gap: 8px;
}
</style>
