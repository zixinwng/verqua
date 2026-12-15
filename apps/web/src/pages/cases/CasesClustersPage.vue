<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { casesApi, type CaseCluster } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const state = useAsyncData(() => casesApi.listClusters(), [] as CaseCluster[]);

const columns: DataTableColumn[] = [
  { key: "id", label: t("cases.clusters.colId"), mono: true },
  { key: "title", label: t("cases.clusters.colTitle") },
  { key: "size", label: t("cases.clusters.colSize") },
  { key: "status", label: t("cases.clusters.colStatus") },
  { key: "updated_at", label: t("cases.clusters.colUpdatedAt") },
];

function toRows(items: CaseCluster[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    title: item.title ?? item.name ?? "—",
    size: item.case_count ?? item.size ?? "—",
    status: item.status ?? "—",
    updated_at: item.updated_at,
  }));
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="cases-clusters-page">
    <PageHeader
      :eyebrow="t('cases.clusters.eyebrow')"
      :title="t('cases.clusters.title')"
      :subtitle="t('cases.clusters.subtitle')"
    />
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('cases.clusters.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('cases.clusters.empty')"
      :empty-description="t('cases.clusters.emptyHint')"
      test-id="cases-clusters-table"
    >
      <template #cell-updated_at="{ value }">{{ formatTime(value) }}</template>
    </DataTable>
  </div>
</template>
