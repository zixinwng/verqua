<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { platformApi, type AuditLog } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime, prettyJson } from "../../utils/format";

const { t } = useI18n();
const state = useAsyncData(() => platformApi.listAuditLogs({ limit: 100 }), [] as AuditLog[]);

const columns: DataTableColumn[] = [
  { key: "created_at", label: t("admin.audit.colTime") },
  { key: "actor_id", label: t("admin.audit.colActor"), mono: true },
  { key: "action", label: t("admin.audit.colAction") },
  { key: "resource_type", label: t("admin.audit.colResource") },
  { key: "detail", label: t("admin.audit.colDetail") },
];

function toRows(items: AuditLog[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    created_at: item.created_at,
    actor_id: item.actor_id ?? "—",
    action: item.action,
    resource_type: item.resource_type
      ? `${item.resource_type}${item.resource_id ? `:${item.resource_id}` : ""}`
      : "—",
    detail: item.detail ? prettyJson(item.detail) : "—",
  }));
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="admin-audit-page">
    <PageHeader
      :eyebrow="t('admin.audit.eyebrow')"
      :title="t('admin.audit.title')"
      :subtitle="t('admin.audit.subtitle')"
    />
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('admin.audit.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('admin.audit.empty')"
      :empty-description="t('admin.audit.emptyHint')"
      test-id="admin-audit-table"
    >
      <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
    </DataTable>
  </div>
</template>
