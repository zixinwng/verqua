<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { ElAlert, ElButton, ElMessage, ElProgress, ElTag } from "element-plus";
import {
  evalApi,
  type EvalExamBatchResult,
  type EvalExamQuestion,
  type EvalExamStatus,
} from "../../api/client";
import GradingWorkbenchCard from "../../components/eval/GradingWorkbenchCard.vue";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import type { BreadcrumbItem } from "../../ui-kit/types";

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();

const loading = ref(false);
const submitting = ref(false);
const status = ref<EvalExamStatus | null>(null);
const question = ref<EvalExamQuestion | null>(null);
const progress = ref<{ total: number; answered: number } | null>(null);
const result = ref<EvalExamBatchResult | null>(null);

const projectId = computed(() => projectStore.activeProjectId);
const breadcrumbs = computed<BreadcrumbItem[]>(() => [
  { label: t("eval.tasks.title"), to: "/eval/tasks" },
  { label: t("eval.exam.title") },
]);

const progressPct = computed(() => {
  if (!progress.value || progress.value.total === 0) return 0;
  return Math.round((progress.value.answered / progress.value.total) * 100);
});

async function loadStatus() {
  if (!projectId.value) return;
  loading.value = true;
  try {
    status.value = await evalApi.getExamStatus(projectId.value);
    const next = await evalApi.getNextExamQuestion(projectId.value);
    question.value = next.question;
    progress.value = next.progress;
    result.value = next.question ? null : next.result;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("eval.exam.loadFailed"));
  } finally {
    loading.value = false;
  }
}

async function startExam() {
  if (!projectId.value) return;
  loading.value = true;
  try {
    await evalApi.startExam(projectId.value);
    result.value = null;
    const next = await evalApi.getNextExamQuestion(projectId.value);
    question.value = next.question;
    progress.value = next.progress;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("eval.exam.loadFailed"));
  } finally {
    loading.value = false;
  }
}

async function handleSubmit(payload: { grade: number; reason: string }) {
  if (!question.value || !projectId.value) return;
  submitting.value = true;
  try {
    const res = await evalApi.submitExamAnswer(question.value.assignment_id, {
      grade: payload.grade,
      reason: payload.reason || null,
    });
    if (res.is_correct) {
      ElMessage.success(t("eval.exam.answerCorrect"));
    } else {
      ElMessage.warning(t("eval.exam.answerWrong", { expected: res.expected_grade }));
    }
    const next = await evalApi.getNextExamQuestion(projectId.value);
    question.value = next.question;
    progress.value = next.progress;
    result.value = res.completed ? res.result : next.result;
    if (res.completed) {
      status.value = await evalApi.getExamStatus(projectId.value);
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("eval.exam.submitFailed"));
  } finally {
    submitting.value = false;
  }
}

watch(projectId, () => {
  void loadStatus();
});

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await loadStatus();
});
</script>

<template>
  <div class="sl-stack" data-test="eval-exam-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :breadcrumbs="breadcrumbs"
      :title="t('eval.exam.title')"
      :subtitle="t('eval.exam.subtitle')"
      @navigate="router.push"
    >
      <template #actions>
        <ElButton data-test="exam-back-tasks" @click="router.push('/eval/tasks')">
          {{ t("eval.exam.backToTasks") }}
        </ElButton>
      </template>
    </PageHeader>

    <div v-loading="loading">
      <div v-if="status && status.standard_pool_size === 0" class="sl-card" data-test="exam-empty-pool">
        <EmptyState
          :title="t('eval.exam.emptyPoolTitle')"
          :description="t('eval.exam.emptyPoolDesc')"
        >
          <ElButton type="primary" @click="router.push('/eval/calibration')">
            {{ t("eval.exam.goBank") }}
          </ElButton>
        </EmptyState>
      </div>

      <div v-else-if="question" data-test="exam-active-phase">
        <div class="exam-progress-bar">
          <span class="exam-progress-label">
            {{ t("eval.exam.progressLabel", { answered: progress?.answered ?? 0, total: progress?.total ?? 0 }) }}
          </span>
          <ElProgress :percentage="progressPct" :show-text="false" style="flex: 1" />
        </div>
        <GradingWorkbenchCard
          :query-text="question.query.text"
          :product="question.product"
          :grading-levels="question.grading.levels"
          :submitting="submitting"
          @submit="handleSubmit"
        />
      </div>

      <div v-else-if="result" class="sl-card" data-test="exam-result-phase">
        <div class="exam-result-head">
          <ElTag :type="result.passed ? 'success' : 'danger'" size="large">
            {{ result.passed ? t("eval.exam.passedTitle") : t("eval.exam.failedTitle") }}
          </ElTag>
          <div class="exam-result-score">
            {{
              t("eval.exam.resultScore", {
                correct: result.correct,
                total: result.total,
                pct: Math.round(result.score * 100),
                threshold: Math.round(result.pass_threshold * 100),
              })
            }}
          </div>
          <div class="exam-result-actions">
            <ElButton v-if="result.passed" type="primary" @click="router.push('/eval/tasks')">
              {{ t("eval.exam.goTasks") }}
            </ElButton>
            <ElButton v-else type="primary" @click="startExam">
              {{ t("eval.exam.retryBtn") }}
            </ElButton>
          </div>
        </div>
      </div>

      <div v-else-if="status" class="sl-card sl-stack" data-test="exam-intro-phase">
        <ElAlert
          v-if="status.qualification?.status === 'qualified'"
          type="success"
          :title="t('eval.exam.qualifiedNotice')"
          show-icon
          :closable="false"
        />
        <div class="exam-stats">
          <MetricTile :label="t('eval.exam.poolSize')" :value="status.standard_pool_size" tone="info" />
          <MetricTile :label="t('eval.exam.examSize')" :value="status.exam_size" tone="accent" />
          <MetricTile
            :label="t('eval.exam.passScore')"
            :value="`${Math.round(status.exam_pass_score * 100)}%`"
            tone="success"
          />
        </div>
        <div>
          <ElButton type="primary" size="large" data-test="exam-start-btn" @click="startExam">
            {{ t("eval.exam.startBtn") }}
          </ElButton>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.exam-progress-bar {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 14px;
}
.exam-progress-label {
  font-size: 13px;
  color: var(--text-muted);
  white-space: nowrap;
}
.exam-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.exam-result-head {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 14px;
}
.exam-result-score {
  font-size: 16px;
  color: var(--text);
}
.exam-result-actions {
  display: flex;
  gap: 10px;
}
@media (max-width: 720px) {
  .exam-stats {
    grid-template-columns: 1fr;
  }
}
</style>
