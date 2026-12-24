<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElPagination,
  ElTabPane,
  ElTabs,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import {
  casesApi,
  type CaseCluster,
  type ClusterListPage,
  type MergeSuggestionCard,
  type MergeSuggestionPage,
} from "../../api/client";
import { useProjectStore } from "../../stores/project";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();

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
const selectedRows = ref<CaseCluster[]>([]);
const merging = ref(false);
const mergeVisible = ref(false);
const mergeTargetId = ref("");
const tableRef = ref<{ clearSelection: () => void } | null>(null);

const emptyPage: ClusterListPage = {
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
};

const state = useAsyncData(
  () =>
    casesApi.listClustersPage({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      ...(filters.queue && filters.queue !== "all" ? { queue: filters.queue } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.signal ? { signal: filters.signal } : {}),
      ...(filters.rootCause ? { root_cause: filters.rootCause } : {}),
      ...(filters.severity ? { severity: filters.severity } : {}),
      ...(filters.search.trim() ? { search: filters.search.trim() } : {}),
      sort: filters.sort,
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

const rows = computed<CaseCluster[]>(() => state.data.value.items ?? []);
const total = computed(() => state.data.value.total ?? 0);
const queueCounts = computed(() => state.data.value.queue_counts ?? emptyPage.queue_counts);
const suggestions = computed(() => suggestionsState.data.value.items ?? []);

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

const selectedIds = computed(() => selectedRows.value.map((row) => row.cluster_id));

function formatPv(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US").format(Math.round(value));
}

function repQueriesSummary(row: CaseCluster): string {
  const queries = (row.representative_queries ?? [])
    .map((item) => item.query)
    .slice(0, 3)
    .join(" · ");
  return queries;
}

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `cases.clusters.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "open") return "warning";
  if (status === "attributed") return "accent";
  if (status === "fixing") return "info";
  if (status === "verified") return "success";
  return "neutral";
}

function rootCauseLabel(category: unknown): string {
  if (typeof category !== "string" || !category) return "—";
  const key = `cases.clusters.rootCause.${category}`;
  const translated = t(key);
  return translated === key ? category : translated;
}

function signalLabel(bucket: unknown): string {
  if (typeof bucket !== "string" || !bucket) return "—";
  const key = `cases.clusters.signalBuckets.${bucket}`;
  const translated = t(key);
  return translated === key ? bucket : translated;
}

function severityLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `cases.governance.severity.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function confidenceText(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${Math.round(value)}%`;
}

function onSelectionChange(rowsSelected: CaseCluster[]) {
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
  const sorted = [...selectedRows.value].sort(
    (a, b) => Number(b.affected_pv ?? 0) - Number(a.affected_pv ?? 0),
  );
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

function openDetail(row: CaseCluster, _column?: unknown, event?: MouseEvent) {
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
      :title="t('cases.clusters.title')"
      :subtitle="t('cases.clusters.subtitle')"
    >
      <template #actions>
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
          type="primary"
          :loading="merging"
          :disabled="selectedIds.length < 2"
          data-test="cluster-merge-selected"
          @click="openMergeDialog"
        >
          {{ merging ? t("cases.clusters.merging") : t("cases.clusters.mergeSelected") }}
        </ElButton>
      </template>
    </PageHeader>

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
        <select
          v-model="filters.status"
          class="sl-select"
          data-test="cluster-status-filter"
          @change="onFilterChange"
        >
          <option value="">{{ t("cases.clusters.allStatuses") }}</option>
          <option v-for="status in STATUSES" :key="status" :value="status">
            {{ statusLabel(status) }}
          </option>
        </select>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.clusters.signalFilter") }}</span>
        <select
          v-model="filters.signal"
          class="sl-select"
          data-test="cluster-signal-filter"
          @change="onFilterChange"
        >
          <option value="">{{ t("cases.clusters.allSignals") }}</option>
          <option v-for="signal in SIGNALS" :key="signal" :value="signal">
            {{ signalLabel(signal) }}
          </option>
        </select>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.clusters.rootCauseFilter") }}</span>
        <select
          v-model="filters.rootCause"
          class="sl-select"
          data-test="cluster-root-cause-filter"
          @change="onFilterChange"
        >
          <option value="">{{ t("cases.clusters.allRootCauses") }}</option>
          <option v-for="rc in ROOT_CAUSES" :key="rc" :value="rc">
            {{ rootCauseLabel(rc) }}
          </option>
        </select>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.governance.filterSeverity") }}</span>
        <select
          v-model="filters.severity"
          class="sl-select"
          data-test="cluster-severity-filter"
          @change="onFilterChange"
        >
          <option value="">{{ t("cases.governance.allSeverities") }}</option>
          <option v-for="severity in SEVERITIES" :key="severity" :value="severity">
            {{ severityLabel(severity) }}
          </option>
        </select>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.clusters.sortLabel") }}</span>
        <select
          v-model="filters.sort"
          class="sl-select"
          data-test="cluster-sort"
          @change="onFilterChange"
        >
          <option v-for="sort in SORTS" :key="sort" :value="sort">
            {{ t(`cases.clusters.sorts.${sort}`) }}
          </option>
        </select>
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
          <ElTableColumn type="selection" width="48" />
          <ElTableColumn :label="t('cases.clusters.colId')" min-width="240">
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
                <span v-if="repQueriesSummary(row as CaseCluster)" class="sl-field__hint">
                  {{ repQueriesSummary(row as CaseCluster) }}
                </span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.clusters.colSignal')" width="110">
            <template #default="{ row }">{{ signalLabel(row.signal_bucket) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.clusters.colRootCause')" width="110">
            <template #default="{ row }">{{ rootCauseLabel(row.root_cause_category) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.clusters.colConfidence')" width="96">
            <template #default="{ row }">{{ confidenceText(row.confidence) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.clusters.colSize')" prop="case_count" width="96" />
          <ElTableColumn :label="t('cases.clusters.colAffectedPv')" width="110">
            <template #default="{ row }">{{ formatPv(row.affected_pv) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.clusters.colStatus')" width="110">
            <template #default="{ row }">
              <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.clusters.colUpdatedAt')" width="170">
            <template #default="{ row }">{{ formatTime(row.updated_at) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.clusters.colActions')" width="120">
            <template #default="{ row }">
              <RouterLink
                class="sl-button sl-button--secondary sl-button--sm"
                :to="`/cases/clusters/${row.cluster_id}`"
                :data-test="`cluster-view-${row.cluster_id}`"
                @click.stop
              >
                {{ t("cases.clusters.viewDetail") }}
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
          <select
            v-model="mergeTargetId"
            class="sl-select"
            data-test="cluster-merge-target"
          >
            <option
              v-for="row in selectedRows"
              :key="row.cluster_id"
              :value="row.cluster_id"
            >
              {{ row.title }} (PV {{ formatPv(row.affected_pv) }})
            </option>
          </select>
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
</style>
