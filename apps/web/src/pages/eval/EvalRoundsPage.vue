<script setup lang="ts">
import { ElButton, ElTable, ElTableColumn } from "element-plus";
import { onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute } from "vue-router";
import { evalApi, type EvalRound } from "../../api/client";
import RoundCreateWizard from "../../components/eval/RoundCreateWizard.vue";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const route = useRoute();
const projectStore = useProjectStore();

const roundsState = useAsyncData(
  () =>
    evalApi.listRounds(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as EvalRound[],
);
const wizardVisible = ref(false);
const wizardClusterId = ref(
  typeof route.query.cluster_id === "string" ? route.query.cluster_id : "",
);
const wizardPrefillQueries = ref<string[]>([]);
const wizardDefaultName = ref("");

watch(
  () => projectStore.activeProjectId,
  () => {
    void roundsState.run();
  },
);

watch(
  [() => route.query.cluster_id, () => route.query.experiment_id],
  ([clusterValue, experimentValue]) => {
    if (typeof clusterValue === "string" && clusterValue) {
      wizardClusterId.value = clusterValue;
      wizardVisible.value = true;
    }
    if (typeof experimentValue === "string" && experimentValue) {
      const rawQueries = typeof route.query.queries === "string" ? route.query.queries : "";
      wizardPrefillQueries.value = rawQueries
        .split("\n")
        .map((entry) => entry.trim())
        .filter(Boolean);
      const experimentName =
        typeof route.query.experiment_name === "string" && route.query.experiment_name
          ? route.query.experiment_name
          : experimentValue;
      wizardDefaultName.value = t("eval.roundWizard.experimentRoundName", {
        name: experimentName,
      });
      wizardVisible.value = true;
    }
  },
  { immediate: true },
);

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `eval.rounds.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "done") return "success";
  if (status === "rating") return "accent";
  if (status === "arbitrating") return "warning";
  if (status === "collecting") return "info";
  return "neutral";
}

function modeLabel(mode: unknown): string {
  if (typeof mode !== "string" || !mode) return "—";
  const key = `eval.rounds.mode.${mode}`;
  const translated = t(key);
  return translated === key ? mode : translated;
}

function modeTone(mode: unknown): StatusTone {
  const value = typeof mode === "string" ? mode : "";
  if (value.includes("cascade")) return "accent";
  if (value.includes("panel")) return "info";
  if (value.includes("human")) return "warning";
  return "neutral";
}

async function loadAll() {
  if (!projectStore.loaded) await projectStore.load();
  await roundsState.run();
}

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="eval-rounds-page">
    <PageHeader
      :eyebrow="t('eval.rounds.eyebrow')"
      :title="t('eval.rounds.title')"
      :subtitle="t('eval.rounds.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="round-create" @click="wizardVisible = true">
          {{ t("eval.rounds.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <ErrorState
      v-if="roundsState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('eval.rounds.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <ElTable
      v-else
      :data="roundsState.data.value"
      v-loading="roundsState.loading.value"
      :empty-text="t('common.empty')"
      data-test="eval-rounds-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('eval.rounds.colName')" prop="name" min-width="180" />
      <ElTableColumn :label="t('eval.rounds.colStatus')" width="120">
        <template #default="{ row }">
          <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.rounds.colMode')" width="150">
        <template #default="{ row }">
          <StatusBadge :label="modeLabel(row.mode)" :tone="modeTone(row.mode)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.rounds.colCreatedAt')" width="180">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.rounds.colActions')" width="140">
        <template #default="{ row }">
          <RouterLink
            class="sl-button sl-button--secondary sl-button--sm"
            :to="`/eval/rounds/${row.id}`"
            :data-test="`round-detail-${row.id}`"
          >
            {{ t("eval.rounds.viewDetail") }}
          </RouterLink>
        </template>
      </ElTableColumn>
      <template #empty>
        <EmptyState :title="t('eval.rounds.empty')" :description="t('eval.rounds.emptyHint')" />
      </template>
    </ElTable>

    <RoundCreateWizard
      v-model="wizardVisible"
      :cluster-id="wizardClusterId"
      :prefill-queries="wizardPrefillQueries"
      :default-name="wizardDefaultName"
    />
  </div>
</template>
