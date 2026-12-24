<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { ElButton, ElMessage, ElOption, ElSelect, ElTag } from "element-plus";
import {
  evalApi,
  type EvalArbitrationCase,
  type EvalProject,
  type EvalRound,
} from "../../api/client";
import GradingWorkbenchCard from "../../components/eval/GradingWorkbenchCard.vue";
import EvalWorkbenchTabs from "../../components/eval/EvalWorkbenchTabs.vue";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();

const loading = ref(false);
const submitting = ref(false);
const projectConfig = ref<EvalProject | null>(null);
const rounds = ref<EvalRound[]>([]);
const selectedRoundId = ref<string>(
  typeof route.query.round_id === "string" ? route.query.round_id : "",
);
const currentCase = ref<EvalArbitrationCase | null>(null);
const pendingCount = ref(0);
const sessionCount = ref(0);

const projectId = computed(() => projectStore.activeProjectId);

async function loadMeta() {
  if (!projectId.value) return;
  try {
    const [cfg, roundList] = await Promise.all([
      evalApi.getProjectConfig(projectId.value),
      evalApi.listProjectRounds(projectId.value),
    ]);
    projectConfig.value = cfg;
    rounds.value = roundList;
  } catch {
    // Non-blocking
  }
}

async function fetchNext() {
  if (!projectId.value) return;
  loading.value = true;
  try {
    const res = await evalApi.getNextArbitrationCase(
      projectId.value,
      selectedRoundId.value || undefined,
    );
    currentCase.value = res.case;
    pendingCount.value = res.pending_count;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("eval.arbitration.loadFailed"));
  } finally {
    loading.value = false;
  }
}

async function handleSubmit(payload: {
  grade: number;
  reason: string;
  symptom_tags: string[];
}) {
  if (!currentCase.value) return;
  submitting.value = true;
  try {
    await evalApi.arbitrate(currentCase.value.round_id, {
      item_row_id: currentCase.value.item_row_id,
      grade: payload.grade,
      reason: payload.reason,
      symptom_tags: payload.symptom_tags,
    });
    sessionCount.value += 1;
    ElMessage.success(t("eval.arbitration.submitted"));
    await fetchNext();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("eval.arbitration.submitFailed"));
  } finally {
    submitting.value = false;
  }
}

watch(projectId, async () => {
  selectedRoundId.value = "";
  await loadMeta();
  await fetchNext();
});

watch(selectedRoundId, () => {
  void fetchNext();
});

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await loadMeta();
  await fetchNext();
});
</script>

<template>
  <div class="sl-stack" data-test="eval-arbitration-page">
    <EvalWorkbenchTabs active="arbitration" />

    <PageHeader :title="t('eval.arbitration.title')" :subtitle="t('eval.arbitration.subtitle')">
      <template #meta>
        <div class="sl-inline" style="flex-wrap: wrap">
          <ElTag type="warning">{{ t("eval.arbitration.pendingCount", { count: pendingCount }) }}</ElTag>
          <ElTag type="success">{{ t("eval.arbitration.sessionCount", { count: sessionCount }) }}</ElTag>
        </div>
      </template>
    </PageHeader>

    <div class="arb-toolbar">
      <div class="sl-inline" style="gap: 8px; flex-wrap: wrap">
        <span class="sl-field__label">{{ t("eval.arbitration.roundFilter") }}</span>
        <ElSelect
          v-model="selectedRoundId"
          clearable
          :placeholder="t('eval.arbitration.allRounds')"
          style="width: 240px"
        >
          <ElOption v-for="r in rounds" :key="r.id" :label="r.name" :value="r.id" />
        </ElSelect>
      </div>
      <div v-if="currentCase" class="sl-inline" style="gap: 6px; flex-wrap: wrap">
        <ElTag size="small" type="info">{{ currentCase.round_name }}</ElTag>
        <ElTag size="small" type="warning">
          {{ t(`eval.arbitration.disagreementTypes.${currentCase.disagreement_type}`) }}
        </ElTag>
      </div>
    </div>

    <div v-if="currentCase" v-loading="loading">
      <GradingWorkbenchCard
        :query-text="currentCase.query.text"
        :product="currentCase.product"
        :grading-levels="currentCase.grading.levels"
        :symptom-tags-config="projectConfig?.symptom_tags_config ?? null"
        :require-reason="true"
        :submitting="submitting"
        @submit="handleSubmit"
      >
        <template #context-extra>
          <div class="arb-ballots">
            <div
              v-for="b in currentCase.judgments"
              :key="b.label"
              class="arb-ballot-card"
              :data-test="`arb-ballot-${b.label}`"
            >
              <div class="arb-ballot-head">
                <span class="arb-ballot-title">
                  {{ b.label === "A" ? t("eval.arbitration.ballotA") : t("eval.arbitration.ballotB") }}
                </span>
                <ElTag type="info" size="small">{{ b.grade }}</ElTag>
              </div>
              <div class="arb-ballot-reason">{{ b.reason || "—" }}</div>
              <div v-if="b.symptom_tags.length > 0" class="arb-ballot-tags">
                <ElTag v-for="st in b.symptom_tags" :key="st" size="small" type="danger">
                  {{ st }}
                </ElTag>
              </div>
            </div>
          </div>
        </template>
      </GradingWorkbenchCard>
    </div>

    <div v-else-if="!loading" class="sl-card" data-test="arbitration-empty">
      <EmptyState
        :title="t('eval.arbitration.emptyTitle')"
        :description="t('eval.arbitration.emptyDesc')"
      >
        <ElButton @click="router.push('/eval/rounds')">
          {{ t("eval.tasks.goRounds") }}
        </ElButton>
      </EmptyState>
    </div>
  </div>
</template>

<style scoped>
.arb-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.arb-ballots {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-top: 8px;
}
.arb-ballot-card {
  border: 1px solid var(--line);
  background: var(--surface-raised);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.arb-ballot-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.arb-ballot-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
}
.arb-ballot-reason {
  font-size: 12px;
  color: var(--text);
  line-height: 1.45;
}
.arb-ballot-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
@media (max-width: 720px) {
  .arb-ballots {
    grid-template-columns: 1fr;
  }
}
</style>
