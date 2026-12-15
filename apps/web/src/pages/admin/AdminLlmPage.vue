<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { platformApi, type LlmProvider } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";

const { t } = useI18n();
const state = useAsyncData(() => platformApi.listLlmProviders(), [] as LlmProvider[]);

const columns: DataTableColumn[] = [
  { key: "name", label: t("admin.llm.colName") },
  { key: "kind", label: t("admin.llm.colKind"), mono: true },
  { key: "model", label: t("admin.llm.colModel"), mono: true },
  { key: "is_default", label: t("admin.llm.colDefault") },
];

function toRows(items: LlmProvider[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    kind: item.kind,
    model: item.model,
    is_default: item.is_default ? t("common.yes") : t("common.no"),
  }));
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="admin-llm-page">
    <PageHeader
      :eyebrow="t('admin.llm.eyebrow')"
      :title="t('admin.llm.title')"
      :subtitle="t('admin.llm.subtitle')"
    />
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('admin.llm.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('admin.llm.empty')"
      :empty-description="t('admin.llm.emptyHint')"
      test-id="admin-llm-table"
    />
  </div>
</template>
