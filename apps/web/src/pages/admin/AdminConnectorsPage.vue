<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { platformApi, type Connector } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import AppButton from "../../ui-kit/AppButton.vue";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";

const { t } = useI18n();
const testingId = ref("");
const notice = ref("");
const noticeTone = ref<"success" | "warning">("success");

const state = useAsyncData(() => platformApi.listConnectors(), [] as Connector[]);

const columns: DataTableColumn[] = [
  { key: "name", label: t("admin.connectors.colName") },
  { key: "type", label: t("admin.connectors.colType"), mono: true },
  { key: "is_default", label: t("admin.connectors.colDefault") },
  { key: "actions", label: t("admin.connectors.colActions") },
];

function toRows(items: Connector[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    type: item.type,
    is_default: item.is_default ? t("common.yes") : t("common.no"),
  }));
}

async function testConnector(id: string) {
  testingId.value = id;
  notice.value = "";
  try {
    const result = await platformApi.testConnector(id);
    noticeTone.value = result.ok ? "success" : "warning";
    notice.value = result.ok ? t("admin.connectors.testOk") : t("admin.connectors.testFailed");
  } catch {
    noticeTone.value = "warning";
    notice.value = t("admin.connectors.testFailed");
  } finally {
    testingId.value = "";
  }
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="admin-connectors-page">
    <PageHeader
      :eyebrow="t('admin.connectors.eyebrow')"
      :title="t('admin.connectors.title')"
      :subtitle="t('admin.connectors.subtitle')"
    />
    <p v-if="notice" class="sl-banner" :class="`sl-banner--${noticeTone}`" role="status">
      {{ notice }}
    </p>
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('admin.connectors.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('admin.connectors.empty')"
      :empty-description="t('admin.connectors.emptyHint')"
      test-id="admin-connectors-table"
    >
      <template #cell-actions="{ row }">
        <AppButton
          size="sm"
          :loading="testingId === row.id"
          :test-id="`connector-test-${row.id}`"
          @click="testConnector(String(row.id))"
        >
          {{ testingId === row.id ? t("common.testing") : t("admin.connectors.testAction") }}
        </AppButton>
      </template>
    </DataTable>
  </div>
</template>
