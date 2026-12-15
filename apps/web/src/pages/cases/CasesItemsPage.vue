<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { casesApi, type CaseItem } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const state = useAsyncData(() => casesApi.listCases({ limit: 100 }), [] as CaseItem[]);

const columns: DataTableColumn[] = [
  { key: "id", label: t("cases.items.colId"), mono: true },
  { key: "query", label: t("cases.items.colQuery") },
  { key: "status", label: t("cases.items.colStatus") },
  { key: "cluster_id", label: t("cases.items.colCluster"), mono: true },
  { key: "created_at", label: t("cases.items.colCreatedAt") },
];

function toRows(items: CaseItem[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    query: item.query ?? item.query_text ?? "—",
    status: item.status ?? "—",
    cluster_id: item.cluster_id ?? "—",
    created_at: item.created_at,
  }));
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="cases-items-page">
    <PageHeader
      :eyebrow="t('cases.items.eyebrow')"
      :title="t('cases.items.title')"
      :subtitle="t('cases.items.subtitle')"
    />
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('cases.items.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('cases.items.empty')"
      :empty-description="t('cases.items.emptyHint')"
      test-id="cases-items-table"
    >
      <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
    </DataTable>
  </div>
</template>
