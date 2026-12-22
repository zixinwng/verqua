<script setup lang="ts">
import { ElTable, ElTableColumn } from "element-plus";
import { computed, onMounted, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import {
  experimentsApi,
  type Experiment,
  type ExperimentAlert,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const projectStore = useProjectStore();

interface GuardrailData {
  experiments: Experiment[];
  alerts: ExperimentAlert[];
}

async function loadGuardrails(): Promise<GuardrailData> {
  const scopeQuery = projectStore.activeProjectId
    ? { project_id: projectStore.activeProjectId }
    : {};
  const [experiments, alerts] = await Promise.all([
    experimentsApi.listExperiments(scopeQuery),
    experimentsApi.listAlerts(scopeQuery),
  ]);
  return { experiments, alerts };
}

const state = useAsyncData(loadGuardrails, {
  experiments: [] as Experiment[],
  alerts: [] as ExperimentAlert[],
} satisfies GuardrailData);

const experimentNames = computed(() => {
  const map = new Map<string, string>();
  for (const experiment of state.data.value.experiments) {
    map.set(experiment.id, experiment.name);
  }
  return map;
});

function experimentName(id: unknown): string {
  if (typeof id !== "string" || !id) return "—";
  return experimentNames.value.get(id) ?? id;
}

function severityTone(severity: unknown): StatusTone {
  if (severity === "critical" || severity === "high") return "danger";
  if (severity === "warning" || severity === "medium") return "warning";
  if (severity === "info" || severity === "low") return "info";
  return "neutral";
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void state.run();
  },
);

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await state.run();
});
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
    <ElTable
      v-else
      :data="state.data.value.alerts"
      v-loading="state.loading.value"
      row-key="id"
      :empty-text="t('experiments.guardrails.empty')"
      data-test="experiments-guardrails-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('experiments.guardrails.colExperiment')" min-width="180">
        <template #default="{ row }">
          <RouterLink
            :to="`/experiments/${row.experiment_id}`"
            :data-test="`guardrail-detail-link-${row.id}`"
          >
            {{ experimentName(row.experiment_id) }}
          </RouterLink>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colAlert')" min-width="160">
        <template #default="{ row }">
          <code>{{ row.alert_type }}</code>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colSeverity')" width="120">
        <template #default="{ row }">
          <StatusBadge :label="row.severity" :tone="severityTone(row.severity)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colVariant')" width="120">
        <template #default="{ row }">{{ row.variant_key ?? "—" }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colMessage')" min-width="240">
        <template #default="{ row }">{{ row.message }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colSuggested')" width="140">
        <template #default="{ row }">{{ row.suggested_conclusion ?? "—" }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colStatus')" width="110">
        <template #default="{ row }">{{ row.status }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colCreatedAt')" width="180">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('experiments.guardrails.colActions')" width="130">
        <template #default="{ row }">
          <RouterLink
            class="sl-button sl-button--secondary sl-button--sm"
            :to="`/experiments/${row.experiment_id}`"
            :data-test="`guardrail-view-${row.id}`"
          >
            {{ t("experiments.guardrails.viewDetail") }}
          </RouterLink>
        </template>
      </ElTableColumn>
    </ElTable>
  </div>
</template>
