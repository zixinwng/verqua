<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { evalApi, type EvalGateRun } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const state = useAsyncData(() => evalApi.listGates(), [] as EvalGateRun[]);

const columns: DataTableColumn[] = [
  { key: "id", label: t("eval.gates.colId"), mono: true },
  { key: "project_id", label: t("eval.gates.colProject"), mono: true },
  { key: "status", label: t("eval.gates.colStatus") },
  { key: "passed", label: t("eval.gates.colPassed") },
  { key: "created_at", label: t("eval.gates.colCreatedAt") },
];

function toRows(items: EvalGateRun[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.gate_run_id ?? item.id,
    project_id: item.project_id ?? "—",
    status: item.status ?? "—",
    passed: item.verdict
      ? item.verdict === "pass"
        ? t("common.yes")
        : t("common.no")
      : "—",
    created_at: item.created_at,
  }));
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="eval-gates-page">
    <PageHeader
      :eyebrow="t('eval.gates.eyebrow')"
      :title="t('eval.gates.title')"
      :subtitle="t('eval.gates.subtitle')"
    />
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('eval.gates.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('eval.gates.empty')"
      :empty-description="t('eval.gates.emptyHint')"
      test-id="eval-gates-table"
    >
      <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
    </DataTable>
  </div>
</template>
