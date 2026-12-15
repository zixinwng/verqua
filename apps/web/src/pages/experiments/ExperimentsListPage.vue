<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { experimentsApi, type Experiment } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const state = useAsyncData(() => experimentsApi.listExperiments(), [] as Experiment[]);

const columns: DataTableColumn[] = [
  { key: "name", label: t("experiments.list.colName") },
  { key: "status", label: t("experiments.list.colStatus") },
  { key: "layer_id", label: t("experiments.list.colLayer"), mono: true },
  { key: "created_at", label: t("experiments.list.colCreatedAt") },
];

function toRows(items: Experiment[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name ?? "—",
    status: item.status ?? "—",
    layer_id: item.layer_id ?? item.layerId ?? "—",
    created_at: item.created_at,
  }));
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="experiments-list-page">
    <PageHeader
      :eyebrow="t('experiments.list.eyebrow')"
      :title="t('experiments.list.title')"
      :subtitle="t('experiments.list.subtitle')"
    >
      <template #actions>
        <router-link class="sl-button sl-button--primary sl-button--sm" to="/experiments/new">
          {{ t("nav.sidebar.experiments.new") }}
        </router-link>
      </template>
    </PageHeader>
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
      <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
    </DataTable>
  </div>
</template>
