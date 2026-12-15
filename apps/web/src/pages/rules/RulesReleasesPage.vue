<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { rulesApi, type RuleRelease } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import AppButton from "../../ui-kit/AppButton.vue";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const actionError = ref("");
const busyVersion = ref("");

const state = useAsyncData(() => rulesApi.listReleases(), [] as RuleRelease[]);

const columns: DataTableColumn[] = [
  { key: "version", label: t("rules.releases.colVersion"), mono: true },
  { key: "ruleset_id", label: t("rules.releases.colRuleset"), mono: true },
  { key: "status", label: t("rules.releases.colStatus") },
  { key: "created_at", label: t("rules.releases.colCreatedAt") },
  { key: "actions", label: t("common.actions") },
];

function toRows(items: RuleRelease[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.version ?? item.id ?? "",
    version: item.version ?? item.id ?? "—",
    ruleset_id: item.ruleset_id ?? "—",
    status: item.status ?? "—",
    created_at: item.created_at,
  }));
}

async function act(version: string, action: "approve" | "activate" | "rollback") {
  actionError.value = "";
  busyVersion.value = version;
  try {
    if (action === "approve") await rulesApi.approveRelease(version);
    else if (action === "activate") await rulesApi.activateRelease(version);
    else await rulesApi.rollbackRelease(version);
    await state.run();
  } catch {
    actionError.value = t("rules.releases.actionFailed");
  } finally {
    busyVersion.value = "";
  }
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="rules-releases-page">
    <PageHeader
      :eyebrow="t('rules.releases.eyebrow')"
      :title="t('rules.releases.title')"
      :subtitle="t('rules.releases.subtitle')"
    />
    <p v-if="actionError" class="sl-form-error" role="alert">{{ actionError }}</p>
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('rules.releases.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('rules.releases.empty')"
      :empty-description="t('rules.releases.emptyHint')"
      test-id="rules-releases-table"
    >
      <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
      <template #cell-actions="{ row }">
        <div class="sl-inline">
          <AppButton
            size="sm"
            :disabled="busyVersion === row.version"
            :test-id="`release-approve-${row.version}`"
            @click="act(String(row.version), 'approve')"
          >
            {{ t("rules.releases.actionApprove") }}
          </AppButton>
          <AppButton
            size="sm"
            :disabled="busyVersion === row.version"
            :test-id="`release-activate-${row.version}`"
            @click="act(String(row.version), 'activate')"
          >
            {{ t("rules.releases.actionActivate") }}
          </AppButton>
          <AppButton
            size="sm"
            variant="ghost"
            :disabled="busyVersion === row.version"
            :test-id="`release-rollback-${row.version}`"
            @click="act(String(row.version), 'rollback')"
          >
            {{ t("rules.releases.actionRollback") }}
          </AppButton>
        </div>
      </template>
    </DataTable>
  </div>
</template>
