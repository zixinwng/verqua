<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { ElAlert, ElButton, ElMessage, ElOption, ElSelect, ElTag } from "element-plus";
import {
  evalApi,
  type EvalProject,
  type EvalRatingTask,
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
const currentTask = ref<EvalRatingTask | null>(null);
const qualification = ref<"qualified" | "required" | "suspended" | "exempt">("exempt");
const suspendReason = ref<string | null>(null);
const pendingCount = ref(0);
const sessionCount = ref(0);

const projectId = computed(() => projectStore.activeProjectId);

const qualTagType = computed(() => {
  if (qualification.value === "qualified") return "success";
  if (qualification.value === "suspended") return "danger";
  if (qualification.value === "required") return "warning";
  return "info";
});

async function loadMeta() {
  if (!projectId.value) return;
  try {
    const [cfg, roundList] = await Promise.all([
      evalApi.getProjectConfig(projectId.value),
      evalApi.listProjectRounds(projectId.value),
    ]);
    projectConfig.value = cfg;
    rounds.value = roundList.filter((r) => r.status !== "done");
  } catch {
    // Non-blocking
  }
}

async function fetchNext() {
  if (!projectId.value) return;
  loading.value = true;
  try {
    const res = await evalApi.getNextRatingTask(
      projectId.value,
      selectedRoundId.value || undefined,
    );
    currentTask.value = res.task;
    qualification.value = res.qualification;
    suspendReason.value = res.suspend_reason ?? null;
    pendingCount.value = res.pending_count;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("eval.tasks.loadFailed"));
  } finally {
    loading.value = false;
  }
}

async function handleSubmit(payload: {
  grade: number;
  reason: string;
  symptom_tags: string[];
}) {
  if (!currentTask.value) return;
  submitting.value = true;
  try {
    await evalApi.submitRatingTask(currentTask.value.assignment_id, payload);
    sessionCount.value += 1;
    ElMessage.success(t("eval.tasks.submitted"));
    await fetchNext();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("eval.tasks.submitFailed"));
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
  <div class="sl-stack" data-test="eval-tasks-page">
    <EvalWorkbenchTabs active="tasks" />

    <PageHeader :title="t('eval.tasks.title')" :subtitle="t('eval.tasks.subtitle')">
      <template #meta>
        <div class="sl-inline" style="flex-wrap: wrap">
          <ElTag :type="qualTagType" data-test="tasks-qual-badge">
            {{ t(`eval.tasks.qualStatus.${qualification}`) }}
          </ElTag>
          <ElTag type="info">{{ t("eval.tasks.pendingCount", { count: pendingCount }) }}</ElTag>
          <ElTag type="success">{{ t("eval.tasks.sessionCount", { count: sessionCount }) }}</ElTag>
        </div>
      </template>
      <template #actions>
        <ElButton
          :type="qualification === 'required' || qualification === 'suspended' ? 'primary' : 'default'"
          data-test="tasks-exam-entry"
          @click="router.push('/eval/exam')"
        >
          {{
            qualification === "required" || qualification === "suspended"
              ? t("eval.tasks.goExam")
              : t("eval.tasks.examEntry")
          }}
        </ElButton>
      </template>
    </PageHeader>

    <div class="tasks-toolbar">
      <div class="sl-inline" style="gap: 8px; flex-wrap: wrap">
        <span class="sl-field__label">{{ t("eval.tasks.roundFilter") }}</span>
        <ElSelect
          v-model="selectedRoundId"
          clearable
          :placeholder="t('eval.tasks.allRounds')"
          style="width: 240px"
        >
          <ElOption v-for="r in rounds" :key="r.id" :label="r.name" :value="r.id" />
        </ElSelect>
      </div>
      <ElTag v-if="currentTask?.round_name" size="small" type="info">
        {{ currentTask.round_name }}
      </ElTag>
    </div>

    <div v-if="qualification === 'required'" class="sl-card" data-test="tasks-exam-required">
      <EmptyState
        :title="t('eval.tasks.examRequiredTitle')"
        :description="t('eval.tasks.examRequiredDesc')"
      >
        <ElButton type="primary" @click="router.push('/eval/exam')">
          {{ t("eval.tasks.goExam") }}
        </ElButton>
      </EmptyState>
    </div>

    <div v-else-if="qualification === 'suspended'" class="sl-card sl-stack" data-test="tasks-suspended">
      <ElAlert
        type="error"
        :title="t('eval.tasks.suspendedTitle')"
        :description="suspendReason || t('eval.tasks.suspendedDesc')"
        show-icon
        :closable="false"
      />
      <div>
        <ElButton type="primary" @click="router.push('/eval/exam')">
          {{ t("eval.tasks.retakeExam") }}
        </ElButton>
      </div>
    </div>

    <div v-else-if="currentTask" v-loading="loading">
      <GradingWorkbenchCard
        :query-text="currentTask.query.text"
        :product="currentTask.product"
        :grading-levels="currentTask.grading.levels"
        :symptom-tags-config="projectConfig?.symptom_tags_config ?? null"
        :submitting="submitting"
        @submit="handleSubmit"
      />
    </div>

    <div v-else-if="!loading" class="sl-card" data-test="tasks-empty">
      <EmptyState :title="t('eval.tasks.emptyTitle')" :description="t('eval.tasks.emptyDesc')">
        <ElButton @click="router.push('/eval/rounds')">
          {{ t("eval.tasks.goRounds") }}
        </ElButton>
      </EmptyState>
    </div>
  </div>
</template>

<style scoped>
.tasks-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
</style>
