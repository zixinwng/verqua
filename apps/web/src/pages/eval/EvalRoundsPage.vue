<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { evalApi, type EvalRound } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const state = useAsyncData(() => evalApi.listRounds(), [] as EvalRound[]);

const columns: DataTableColumn[] = [
  { key: "id", label: t("eval.rounds.colId"), mono: true },
  { key: "project_id", label: t("eval.rounds.colProject"), mono: true },
  { key: "status", label: t("eval.rounds.colStatus") },
  { key: "created_at", label: t("eval.rounds.colCreatedAt") },
];

function toRows(items: EvalRound[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    project_id: item.project_id ?? item.projectId ?? "—",
    status: item.status ?? "—",
    created_at: item.created_at,
  }));
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="eval-rounds-page">
    <PageHeader
      :eyebrow="t('eval.rounds.eyebrow')"
      :title="t('eval.rounds.title')"
      :subtitle="t('eval.rounds.subtitle')"
    />
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('eval.rounds.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('eval.rounds.empty')"
      :empty-description="t('eval.rounds.emptyHint')"
      test-id="eval-rounds-table"
    >
      <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
    </DataTable>
  </div>
</template>
