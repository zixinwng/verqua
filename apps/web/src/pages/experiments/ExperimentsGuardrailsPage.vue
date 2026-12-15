<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { experimentsApi, type ExperimentAlert } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";

const { t } = useI18n();
const state = useAsyncData(() => experimentsApi.listAlerts(), [] as ExperimentAlert[]);

const columns: DataTableColumn[] = [
  { key: "experiment_id", label: t("experiments.guardrails.colId"), mono: true },
  { key: "kind", label: t("experiments.guardrails.colAlert") },
  { key: "severity", label: t("experiments.guardrails.colSeverity") },
  { key: "status", label: t("experiments.guardrails.colStatus") },
];

function toRows(items: ExperimentAlert[]): DataTableRow[] {
  return items.map((item, index) => ({
    id: item.id ?? `${item.experiment_id ?? "alert"}-${index}`,
    experiment_id: item.experiment_id ?? "—",
    kind: item.kind ?? item.type ?? "—",
    severity: item.severity ?? "—",
    status: item.status ?? "—",
  }));
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="experiments-guardrails-page">
    <PageHeader
      :eyebrow="t('experiments.guardrails.eyebrow')"
      :title="t('experiments.guardrails.title')"
      :subtitle="t('experiments.guardrails.subtitle')"
    />
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('experiments.guardrails.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('experiments.guardrails.empty')"
      :empty-description="t('experiments.guardrails.emptyHint')"
      test-id="experiments-guardrails-table"
    />
  </div>
</template>
