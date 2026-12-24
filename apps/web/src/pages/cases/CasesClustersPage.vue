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
import { casesApi, type CaseCluster } from "../../api/client";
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
const SIGNALS = ["zero_result", "low_relevance", "low_ctr", "feedback", "mixed"] as const;
const ROOT_CAUSES = ["tokenization", "synonym", "recall", "ranking", "data", "frontend", "other"] as const;
const SORTS = ["affected_pv_desc", "updated_at_desc", "affected_pv_asc"] as const;

const pageSize = 10;
const filters = reactive({
  queue: typeof route.query.queue === "string" && route.query.queue ? route.query.queue : "all",
  status: typeof route.query.status === "string" ? route.query.status : "",
  signal: "",
  rootCause: "",
  search: "",
  sort: "affected_pv_desc",
});
const page = ref(1);
const selectedRows = ref<CaseCluster[]>([]);
const merging = ref(false);
const mergeVisible = ref(false);
const mergeTargetId = ref("");
const tableRef = ref<{ clearSelection: () => void } | null>(null);

const state = useAsyncData(
  () =>
    casesApi.listClusters({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      ...(filters.queue && filters.queue !== "all" ? { queue: filters.queue } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      sort: filters.sort,
      limit: pageSize,
      offset: (page.value - 1) * pageSize,
    }),
  [] as CaseCluster[],
);

watch(
  () => projectStore.activeProjectId,
  () => {
    page.value = 1;
    void state.run();
  },
);

const filteredRows = computed(() => {
  const kw = filters.search.trim().toLowerCase();
  return state.data.value.filter((row) => {
    if (filters.signal && row.signal_bucket !== filters.signal) return false;
    if (filters.rootCause && row.root_cause_category !== filters.rootCause) return false;
    if (kw) {
      const rep = (row.representative_queries ?? []).map((q) => q.query).join(" ");
      const text = `${row.title} ${row.cluster_id} ${rep}`.toLowerCase();
      if (!text.includes(kw)) return false;
    }
    return true;
  });
});

const selectedIds = computed(() => selectedRows.value.map((row) => row.cluster_id));

const total = computed(() => {
  const count = state.data.value.length;
  return (page.value - 1) * pageSize + count + (count === pageSize ? pageSize : 0);
});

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

function confidenceText(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${Math.round(value)}%`;
}

function onSelectionChange(rows: CaseCluster[]) {
  selectedRows.value = rows;
}

function onQueueChange() {
  page.value = 1;
  selectedRows.value = [];
  void state.run();
}

function onFilterChange() {
  page.value = 1;
  selectedRows.value = [];
  void state.run();
}

function onPageChange(next: number) {
  page.value = next;
  void state.run();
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

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="cases-clusters-page">
    <PageHeader
      :title="t('cases.clusters.title')"
      :subtitle="t('cases.clusters.subtitle')"
    >
      <template #actions>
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
        :label="t(`cases.clusters.queues.${queue}`)"
        :name="queue"
        :data-test="`cluster-queue-${queue}`"
      />
    </ElTabs>

    <section class="sl-card sl-inline sl-wrap-end">
      <label class="sl-field" style="min-width: 220px">
        <span class="sl-field__label">{{ t("cases.clusters.colTitle") }}</span>
        <ElInput
          v-model="filters.search"
          clearable
          :placeholder="t('cases.clusters.searchPlaceholder')"
          data-test="cluster-search"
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
        <select v-model="filters.signal" class="sl-select" data-test="cluster-signal-filter">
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
        >
          <option value="">{{ t("cases.clusters.allRootCauses") }}</option>
          <option v-for="rc in ROOT_CAUSES" :key="rc" :value="rc">
            {{ rootCauseLabel(rc) }}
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
      <ElTable
        ref="tableRef"
        :data="filteredRows"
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
        v-if="state.data.value.length > 0 || page > 1"
        :current-page="page"
        :page-size="pageSize"
        :total="total"
        layout="prev, pager, next"
        data-test="cluster-pagination"
        @current-change="onPageChange"
      />
    </template>

    <ElDialog
      v-model="mergeVisible"
      :title="t('cases.clusters.mergeDialogTitle')"
      width="520px"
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
  </div>
</template>

<style scoped>
.sl-wrap-end {
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
}
</style>
