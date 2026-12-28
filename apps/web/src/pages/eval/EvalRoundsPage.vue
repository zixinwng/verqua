<script setup lang="ts">
import {
  ElButton,
  ElDropdownItem,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  ElTable,
  ElTableColumn,
  ElTag,
} from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { evalApi, type EvalRound } from "../../api/client";
import AiCapabilityNotice from "../../components/AiCapabilityNotice.vue";
import RoundCreateWizard from "../../components/eval/RoundCreateWizard.vue";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import RowActionsMenu from "../../ui-kit/RowActionsMenu.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import FilterBar from "../../ui-kit/FilterBar.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();
const evalAssistEnabled = computed(() => projectStore.isAiCapabilityEnabled("eval_assist"));
const masterAiDisabled = computed(() => !projectStore.activeProjectAiCapabilities.enabled);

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
const wizardDefaultQuerySetId = ref(
  typeof route.query.query_set_id === "string" ? route.query.query_set_id : "",
);

const statusFilter = ref("");
const typeFilter = ref<"all" | "regular" | "gate">("all");
const targetFilter = ref<"all" | "search" | "ai_answer">("all");
const showAiAnswerFilter = computed(() => projectStore.isSearchAiAnswerEnabled);

const filteredRounds = computed(() =>
  roundsState.data.value.filter((round) => {
    if (statusFilter.value && round.status !== statusFilter.value) return false;
    if (typeFilter.value === "gate" && !round.is_gate_round) return false;
    if (typeFilter.value === "regular" && round.is_gate_round) return false;
    if (showAiAnswerFilter.value && targetFilter.value !== "all") {
      const target = (round as EvalRound & { eval_target?: string }).eval_target ?? "search";
      if (target !== targetFilter.value) return false;
    }
    return true;
  }),
);

watch(
  () => projectStore.activeProjectId,
  () => {
    void roundsState.run();
  },
);

watch(
  [() => route.query.cluster_id, () => route.query.experiment_id, () => route.query.create, () => route.query.query_set_id],
  ([clusterValue, experimentValue, createValue, qsValue]) => {
    if (typeof clusterValue === "string" && clusterValue) {
      wizardClusterId.value = clusterValue;
      wizardVisible.value = true;
    }
    if (typeof qsValue === "string" && qsValue) {
      wizardDefaultQuerySetId.value = qsValue;
    }
    if (createValue === "1") {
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

function isConnectorRound(round: EvalRound): boolean {
  try {
    const parsed = JSON.parse(round.config || "{}") as { source_mode?: string };
    return parsed.source_mode === "connector";
  } catch {
    return false;
  }
}

async function loadAll() {
  if (!projectStore.loaded) await projectStore.load();
  await roundsState.run();
}

onMounted(loadAll);

const roundsAppliedCount = computed(
  () =>
    (statusFilter.value ? 1 : 0) +
    (typeFilter.value !== "all" ? 1 : 0) +
    (targetFilter.value !== "all" ? 1 : 0),
);
function resetRoundFilters() {
  statusFilter.value = "";
  typeFilter.value = "all";
  targetFilter.value = "all";
}
</script>

<template>
  <div class="sl-stack" data-test="eval-rounds-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :title="t('eval.rounds.title')"
      :subtitle="t('eval.rounds.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="round-create" @click="wizardVisible = true">
          {{ t("eval.rounds.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <AiCapabilityNotice
      v-if="!evalAssistEnabled"
      capability="eval_assist"
      :master-disabled="masterAiDisabled"
      compact
    />

    <FilterBar
      :applied-count="roundsAppliedCount"
      data-test="rounds-filter-bar"
      @reset="resetRoundFilters"
    >
      <template #primary>
        <ElRadioGroup v-model="typeFilter" size="small" data-test="rounds-type-filter">
          <ElRadioButton value="all">{{ t("eval.roundsExt.typeAll") }}</ElRadioButton>
          <ElRadioButton value="regular">{{ t("eval.roundsExt.typeRegular") }}</ElRadioButton>
          <ElRadioButton value="gate">{{ t("eval.roundsExt.typeGate") }}</ElRadioButton>
        </ElRadioGroup>
      </template>
      <ElSelect
        v-if="showAiAnswerFilter"
        v-model="targetFilter"
        size="small"
        class="sl-w-md"
        :placeholder="t('eval.roundsExt.targetAll')"
        data-test="rounds-target-filter"
      >
        <ElOption value="all" :label="t('eval.roundsExt.targetAll')" />
        <ElOption value="search" :label="t('aiAnswer.evalWizard.targetSearch')" />
        <ElOption value="ai_answer" :label="t('nav.sidebar.rules.aiAnswers')" />
      </ElSelect>
      <ElSelect
        v-model="statusFilter"
        clearable
        size="small"
        class="sl-w-sm"
        :placeholder="t('eval.rounds.colStatus')"
        data-test="rounds-status-filter"
      >
        <ElOption value="draft" :label="statusLabel('draft')" />
        <ElOption value="rating" :label="statusLabel('rating')" />
        <ElOption value="arbitrating" :label="statusLabel('arbitrating')" />
        <ElOption value="done" :label="statusLabel('done')" />
      </ElSelect>
    </FilterBar>

    <ErrorState
      v-if="roundsState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('eval.rounds.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <ElTable
      v-else
      :data="filteredRounds"
      v-loading="roundsState.loading.value"
      :empty-text="t('common.empty')"
      data-test="eval-rounds-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('eval.rounds.colName')" min-width="220">
        <template #default="{ row }">
          <div class="rounds-name-cell">
            <span class="rounds-name">{{ row.name }}</span>
            <ElTag v-if="row.is_gate_round" size="small" type="warning">
              {{ t("eval.roundsExt.gateBadge") }}
            </ElTag>
            <ElTag
              v-if="(row as EvalRound).eval_target === 'ai_answer'"
              size="small"
              type="success"
              data-test="round-target-ai-answer"
            >
              {{ t("nav.sidebar.rules.aiAnswers") }}
            </ElTag>
            <ElTag v-else size="small" type="info">
              {{ isConnectorRound(row as EvalRound) ? t("eval.roundsExt.sourceConnector") : t("eval.roundsExt.sourceManual") }}
            </ElTag>
          </div>
          <div v-if="row.query_set_name" class="rounds-sub">{{ row.query_set_name }}</div>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.rounds.colStatus')" width="110">
        <template #default="{ row }">
          <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.rounds.colMode')" width="140">
        <template #default="{ row }">
          <StatusBadge :label="modeLabel(row.mode)" :tone="modeTone(row.mode)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.roundsExt.colProgress')" width="130">
        <template #default="{ row }">
          <span v-if="row.item_count !== undefined" class="rounds-progress">
            {{ row.judged_count ?? 0 }} / {{ row.item_count }}
          </span>
          <span v-else>—</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.rounds.colCreatedAt')" width="160">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.rounds.colActions')" min-width="260">
        <template #default="{ row }">
          <div class="sl-table-actions">
            <ElButton
              size="small"
              :data-test="`round-detail-${row.id}`"
              @click="router.push(`/eval/rounds/${row.id}`)"
            >
              {{ t("eval.rounds.viewDetail") }}
            </ElButton>
            <ElButton
              v-if="row.status !== 'done'"
              size="small"
              type="primary"
              plain
              @click="
                router.push(
                  (row as EvalRound).eval_target === 'ai_answer'
                    ? `/eval/tasks?target=ai_answer&round_id=${row.id}`
                    : `/eval/tasks?round_id=${row.id}`,
                )
              "
            >
              {{ t("eval.roundsExt.goTasks") }}
            </ElButton>
            <RowActionsMenu :test-id="`round-more-${row.id}`">
              <ElDropdownItem
                @click="
                  router.push(
                    (row as EvalRound).eval_target === 'ai_answer'
                      ? `/eval/arbitration?target=ai_answer&round_id=${row.id}`
                      : `/eval/arbitration?round_id=${row.id}`,
                  )
                "
              >
                {{ t("eval.roundsExt.goArbitration") }}
              </ElDropdownItem>
            </RowActionsMenu>
          </div>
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
      :default-query-set-id="wizardDefaultQuerySetId"
      @created="loadAll"
    />
  </div>
</template>

<style scoped>
.rounds-name-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.rounds-name {
  font-weight: 600;
  color: var(--text);
}
.rounds-sub {
  font-size: 12px;
  color: var(--text-faint);
  margin-top: 2px;
}
.rounds-progress {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}
</style>
