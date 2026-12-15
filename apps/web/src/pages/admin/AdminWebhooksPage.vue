<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { platformApi, type OutboundWebhook } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";

const { t } = useI18n();
const state = useAsyncData(() => platformApi.listOutboundWebhooks(), [] as OutboundWebhook[]);

const columns: DataTableColumn[] = [
  { key: "name", label: t("admin.webhooks.colName") },
  { key: "url", label: t("admin.webhooks.colUrl"), mono: true },
  { key: "events", label: t("admin.webhooks.colEvents") },
  { key: "enabled", label: t("admin.webhooks.colEnabled") },
];

function toRows(items: OutboundWebhook[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    url: item.url,
    events: item.events.length > 0 ? item.events.join(", ") : "—",
    enabled: item.enabled ? t("common.enabled") : t("common.disabled"),
  }));
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="admin-webhooks-page">
    <PageHeader
      :eyebrow="t('admin.webhooks.eyebrow')"
      :title="t('admin.webhooks.title')"
      :subtitle="t('admin.webhooks.subtitle')"
    />
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('admin.webhooks.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('admin.webhooks.empty')"
      :empty-description="t('admin.webhooks.emptyHint')"
      test-id="admin-webhooks-table"
    />
  </div>
</template>
