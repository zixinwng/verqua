<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { platformApi, type ApiToken } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const state = useAsyncData(() => platformApi.listApiTokens(), [] as ApiToken[]);

const columns: DataTableColumn[] = [
  { key: "name", label: t("admin.tokens.colName") },
  { key: "token_prefix", label: t("admin.tokens.colPrefix"), mono: true },
  { key: "scopes", label: t("admin.tokens.colScopes") },
  { key: "created_at", label: t("admin.tokens.colCreatedAt") },
  { key: "status", label: t("admin.tokens.colStatus") },
];

function toRows(items: ApiToken[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    token_prefix: item.token_prefix,
    scopes: item.scopes.length > 0 ? item.scopes.join(", ") : "—",
    created_at: item.created_at,
    status: item.revoked_at ? t("admin.tokens.statusRevoked") : t("admin.tokens.statusActive"),
  }));
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="admin-tokens-page">
    <PageHeader
      :eyebrow="t('admin.tokens.eyebrow')"
      :title="t('admin.tokens.title')"
      :subtitle="t('admin.tokens.subtitle')"
    />
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('admin.tokens.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('admin.tokens.empty')"
      :empty-description="t('admin.tokens.emptyHint')"
      test-id="admin-tokens-table"
    >
      <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
    </DataTable>
  </div>
</template>
