<script setup lang="ts">
import {
  ElButton,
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
import CasesStageNav from "./CasesStageNav.vue";

const props = withDefaults(
  defineProps<{ mode?: "clusters" | "governance" }>(),
  { mode: "clusters" },
);
const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();

const INDUCTION_QUEUES = ["all", "merge_suggestion"] as const;
const GOVERNANCE_QUEUES = [
  "pending_attribution",
  "handoff_sent",
  "to_verify",
] as const;
const STATUSES = ["open", "attributed", "fixing", "verified", "closed"] as const;
const SORTS = ["affected_pv_desc", "updated_at_desc", "affected_pv_asc"] as const;

const isGovernance = computed(() => props.mode === "governance");
const queues = computed(() =>
  isGovernance.value ? GOVERNANCE_QUEUES : INDUCTION_QUEUES,
);
const pageSize = 10;
const initialQueue = (): string => {
  const fromRoute = typeof route.query.queue === "string" ? route.query.queue : "";
  if (fromRoute) return fromRoute;
  return props.mode === "governance" ? "pending_attribution" : "all";
};
const filters = reactive({
  queue: initialQueue(),
  status: typeof route.query.status === "string" ? route.query.status : "",
  sort: "affected_pv_desc",
});
const page = ref(1);
const selectedIds = ref<string[]>([]);
const merging = ref(false);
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

const total = computed(() => {
  const count = state.data.value.length;
  return (page.value - 1) * pageSize + count + (count === pageSize ? pageSize : 0);
});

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
  if (status === "closed") return "neutral";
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
  selectedIds.value = rows.map((row) => row.cluster_id);
}

function onQueueChange() {
  page.value = 1;
  selectedIds.value = [];
  void state.run();
}

function onFilterChange() {
  page.value = 1;
  selectedIds.value = [];
  void state.run();
}

function onPageChange(next: number) {
  page.value = next;
  void state.run();
}

async function mergeSelected() {
  if (selectedIds.value.length < 2) {
    ElMessage.warning(t("cases.clusters.selectAtLeastTwo"));
    return;
  }
  merging.value = true;
  try {
    const result = await casesApi.mergeClusters({ cluster_ids: [...selectedIds.value] });
    const target =
      result?.cluster_id ?? result?.target?.cluster_id ?? selectedIds.value[0] ?? "";
    ElMessage.success(t("cases.clusters.mergeDone", { target }));
    selectedIds.value = [];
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

const headerEyebrow = computed(() =>
  isGovernance.value
    ? t("cases.governance.eyebrow")
    : t("cases.clusters.eyebrow"),
);
const headerTitle = computed(() =>
  isGovernance.value ? t("cases.governance.title") : t("cases.clusters.title"),
);
const headerSubtitle = computed(() =>
  isGovernance.value
    ? t("cases.governance.subtitle")
    : t("cases.clusters.subtitle"),
);
const emptyTitle = computed(() =>
  isGovernance.value ? t("cases.governance.empty") : t("cases.clusters.empty"),
);
const emptyDescription = computed(() =>
  isGovernance.value
    ? t("cases.governance.emptyHint")
    : t("cases.clusters.emptyHint"),
);
const loadFailedText = computed(() =>
  isGovernance.value
    ? t("cases.governance.loadFailed")
    : t("cases.clusters.loadFailed"),
);
const viewDetailLabel = computed(() =>
  isGovernance.value ? t("cases.governance.viewDetail") : t("cases.clusters.viewDetail"),
);
</script>

<template>
  <div
    class="sl-stack"
    :data-test="isGovernance ? 'cases-governance-page' : 'cases-clusters-page'"
  >
    <PageHeader
      :eyebrow="headerEyebrow"
      :title="headerTitle"
      :subtitle="headerSubtitle"
    >
      <template v-if="!isGovernance" #actions>
        <ElButton
          type="primary"
          :loading="merging"
          :disabled="selectedIds.length < 2"
          data-test="cluster-merge-selected"
          @click="mergeSelected"
        >
          {{ merging ? t("cases.clusters.merging") : t("cases.clusters.mergeSelected") }}
        </ElButton>
      </template>
    </PageHeader>

    <CasesStageNav :stage="isGovernance ? 'govern' : 'induct'" />

    <ElTabs v-model="filters.queue" data-test="cluster-queue-tabs" @tab-change="onQueueChange">
      <ElTabPane
        v-for="queue in queues"
        :key="queue"
        :label="t(`cases.clusters.queues.${queue}`)"
        :name="queue"
        :data-test="`cluster-queue-${queue}`"
      />
    </ElTabs>

    <section class="sl-card sl-inline" style="flex-wrap: wrap; align-items: flex-end">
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
      <span class="sl-field__hint" data-test="cluster-page-info">
        {{ t("cases.clusters.pageInfo", { page }) }}
      </span>
    </section>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="loadFailedText"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <template v-else>
      <ElTable
        ref="tableRef"
        :data="state.data.value"
        v-loading="state.loading.value"
        row-key="cluster_id"
        :empty-text="t('common.empty')"
        data-test="cases-clusters-table"
        style="width: 100%"
        @selection-change="onSelectionChange"
        @row-click="openDetail"
      >
        <ElTableColumn v-if="!isGovernance" type="selection" width="48" />
        <ElTableColumn :label="t('cases.clusters.colId')" width="190">
          <template #default="{ row }">
            <RouterLink
              class="sl-link"
              :to="`/cases/clusters/${row.cluster_id}`"
              :data-test="`cluster-detail-link-${row.cluster_id}`"
              style="font-family: var(--font-mono); font-size: 12px"
              @click.stop
            >
              {{ row.cluster_id }}
            </RouterLink>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.clusters.colTitle')" prop="title" min-width="180" />
        <ElTableColumn :label="t('cases.clusters.colSignal')" width="110">
          <template #default="{ row }">{{ signalLabel(row.signal_bucket) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.clusters.colRootCause')" width="110">
          <template #default="{ row }">{{ rootCauseLabel(row.root_cause_category) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.clusters.colConfidence')" width="100">
          <template #default="{ row }">{{ confidenceText(row.confidence) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.clusters.colSize')" prop="case_count" width="100" />
        <ElTableColumn :label="t('cases.clusters.colAffectedPv')" prop="affected_pv" width="110" />
        <ElTableColumn :label="t('cases.clusters.colStatus')" width="110">
          <template #default="{ row }">
            <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.clusters.colUpdatedAt')" width="180">
          <template #default="{ row }">{{ formatTime(row.updated_at) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.clusters.colActions')" width="130">
          <template #default="{ row }">
            <RouterLink
              class="sl-button sl-button--secondary sl-button--sm"
              :to="`/cases/clusters/${row.cluster_id}`"
              :data-test="`cluster-view-${row.cluster_id}`"
              @click.stop
            >
              {{ viewDetailLabel }}
            </RouterLink>
          </template>
        </ElTableColumn>
        <template #empty>
          <EmptyState
            :title="emptyTitle"
            :description="emptyDescription"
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
  </div>
</template>
