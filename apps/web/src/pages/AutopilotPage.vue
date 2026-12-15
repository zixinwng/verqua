<script setup lang="ts">
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { rulesApi } from "../api/client";
import { useAsyncData } from "../composables/useAsyncData";
import DataTable from "../ui-kit/DataTable.vue";
import type { DataTableColumn } from "../ui-kit/types";
import ErrorState from "../ui-kit/ErrorState.vue";
import PageHeader from "../ui-kit/PageHeader.vue";
import { formatTime } from "../utils/format";

const { t } = useI18n();

const state = useAsyncData(async () => {
  const [runs, suggestions] = await Promise.all([
    rulesApi.listAutopilotRuns(),
    rulesApi.listAiSuggestions(),
  ]);
  return { runs, suggestions };
}, { runs: [] as Record<string, unknown>[], suggestions: [] as Record<string, unknown>[] });

const runColumns: DataTableColumn[] = [
  { key: "id", label: t("overview.autopilot.colId"), mono: true },
  { key: "status", label: t("overview.autopilot.colStatus") },
  { key: "created_at", label: t("overview.autopilot.colStart") },
];

const suggestionColumns: DataTableColumn[] = [
  { key: "id", label: t("common.id"), mono: true },
  { key: "ruleset_id", label: t("overview.autopilot.colRuleset"), mono: true },
  { key: "status", label: t("overview.autopilot.colStatus") },
  { key: "created_at", label: t("overview.autopilot.colCreated") },
];

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="autopilot-page">
    <PageHeader
      :eyebrow="t('overview.autopilot.eyebrow')"
      :title="t('overview.autopilot.title')"
      :subtitle="t('overview.autopilot.subtitle')"
    />
    <p class="sl-card__description">{{ t("overview.autopilot.runHint") }}</p>
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('overview.autopilot.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <template v-else>
      <section class="sl-stack">
        <h2 class="sl-card__title">{{ t("overview.autopilot.runsTitle") }}</h2>
        <DataTable
          :columns="runColumns"
          :rows="state.data.value.runs"
          :loading="state.loading.value"
          :loading-label="t('common.loading')"
          :empty-title="t('overview.autopilot.emptyRuns')"
          test-id="autopilot-runs-table"
        >
          <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
        </DataTable>
      </section>
      <section class="sl-stack">
        <h2 class="sl-card__title">{{ t("overview.autopilot.suggestionsTitle") }}</h2>
        <DataTable
          :columns="suggestionColumns"
          :rows="state.data.value.suggestions"
          :loading="state.loading.value"
          :loading-label="t('common.loading')"
          :empty-title="t('overview.autopilot.emptySuggestions')"
          test-id="autopilot-suggestions-table"
        >
          <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
        </DataTable>
      </section>
    </template>
  </div>
</template>
