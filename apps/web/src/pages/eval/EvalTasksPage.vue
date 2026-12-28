<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  ElAlert,
  ElButton,
  ElCheckbox,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  ElTag,
} from "element-plus";
import {
  evalApi,
  type EvalProject,
  type EvalRatingTask,
  type EvalRound,
} from "../../api/client";
import { aiAnswerApi, type AiAnswerRatingTaskDto } from "../../api/ai-answer";
import GradingWorkbenchCard from "../../components/eval/GradingWorkbenchCard.vue";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import FilterBar from "../../ui-kit/FilterBar.vue";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();

const searchAiAnswerEnabled = computed(() => projectStore.isSearchAiAnswerEnabled);
const evalTarget = ref<"search" | "ai_answer">(
  route.query.target === "ai_answer" ? "ai_answer" : "search",
);

const loading = ref(false);
const submitting = ref(false);
const projectConfig = ref<EvalProject | null>(null);
const rounds = ref<EvalRound[]>([]);
const selectedRoundId = ref<string>(
  typeof route.query.round_id === "string" ? route.query.round_id : "",
);
const currentTask = ref<EvalRatingTask | null>(null);
const currentAiTask = ref<AiAnswerRatingTaskDto | null>(null);
const qualification = ref<"qualified" | "required" | "suspended" | "exempt">("exempt");
const suspendReason = ref<string | null>(null);
const pendingCount = ref(0);
const sessionCount = ref(0);

const aiScoreForm = reactive({
  faithfulness: 1,
  citation_accuracy: 1,
  relevance_completeness: 1,
  trigger_appropriateness: 1,
  safety_tone: 1,
  severe_hallucination: false,
  rationale: "",
});

const projectId = computed(() => projectStore.activeProjectId);

const filteredRounds = computed(() =>
  rounds.value.filter((r) => {
    const target = r.eval_target ?? "search";
    return evalTarget.value === "ai_answer" ? target === "ai_answer" : target !== "ai_answer";
  }),
);

const qualTagType = computed(() => {
  if (qualification.value === "qualified") return "success";
  if (qualification.value === "suspended") return "danger";
  if (qualification.value === "required") return "warning";
  return "info";
});

function resetAiForm() {
  aiScoreForm.faithfulness = 1;
  aiScoreForm.citation_accuracy = 1;
  aiScoreForm.relevance_completeness = 1;
  aiScoreForm.trigger_appropriateness = 1;
  aiScoreForm.safety_tone = 1;
  aiScoreForm.severe_hallucination = false;
  aiScoreForm.rationale = "";
}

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
    if (evalTarget.value === "ai_answer" && searchAiAnswerEnabled.value) {
      const res = await aiAnswerApi.getNextRatingTask(
        projectId.value,
        selectedRoundId.value || undefined,
      );
      currentAiTask.value = res.task;
      currentTask.value = null;
      pendingCount.value = res.pending_count;
      resetAiForm();
      return;
    }
    const res = await evalApi.getNextRatingTask(
      projectId.value,
      selectedRoundId.value || undefined,
    );
    currentTask.value = res.task;
    currentAiTask.value = null;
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
  personalization_fit?: number;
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

async function handleAiSubmit() {
  if (!projectId.value || !currentAiTask.value) return;
  submitting.value = true;
  try {
    await aiAnswerApi.submitEvalScore(
      projectId.value,
      currentAiTask.value.round_id,
      currentAiTask.value.item_id,
      {
        faithfulness: aiScoreForm.faithfulness,
        citation_accuracy: aiScoreForm.citation_accuracy,
        relevance_completeness: aiScoreForm.relevance_completeness,
        trigger_appropriateness: aiScoreForm.trigger_appropriateness,
        safety_tone: aiScoreForm.safety_tone,
        severe_hallucination: aiScoreForm.severe_hallucination,
        rationale: aiScoreForm.rationale.trim() || null,
      },
    );
    sessionCount.value += 1;
    ElMessage.success(t("eval.tasks.submitted"));
    await fetchNext();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("eval.tasks.submitFailed"));
  } finally {
    submitting.value = false;
  }
}

watch(searchAiAnswerEnabled, (enabled) => {
  if (!enabled && evalTarget.value === "ai_answer") {
    evalTarget.value = "search";
  }
});

watch(evalTarget, () => {
  selectedRoundId.value = "";
  void fetchNext();
});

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
  if (!searchAiAnswerEnabled.value && evalTarget.value === "ai_answer") {
    evalTarget.value = "search";
  }
  await loadMeta();
  await fetchNext();
});
</script>

<template>
  <div class="sl-stack" data-test="eval-tasks-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :title="t('eval.tasks.title')"
      :subtitle="t('eval.tasks.subtitle')"
    >
      <template #meta>
        <div class="sl-inline" style="flex-wrap: wrap">
          <ElTag v-if="evalTarget === 'search'" :type="qualTagType" data-test="tasks-qual-badge">
            {{ t(`eval.tasks.qualStatus.${qualification}`) }}
          </ElTag>
          <ElTag type="info">{{ t("eval.tasks.pendingCount", { count: pendingCount }) }}</ElTag>
          <ElTag type="success">{{ t("eval.tasks.sessionCount", { count: sessionCount }) }}</ElTag>
        </div>
      </template>
      <template #actions>
        <ElButton
          v-if="evalTarget === 'search'"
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

    <FilterBar data-test="tasks-filter-bar">
      <template v-if="searchAiAnswerEnabled" #primary>
        <ElRadioGroup
          v-model="evalTarget"
          size="small"
          data-test="tasks-target-switch"
        >
          <ElRadioButton value="search">{{ t("aiAnswer.evalWizard.targetSearch") }}</ElRadioButton>
          <ElRadioButton value="ai_answer">{{ t("aiAnswer.evalWizard.targetAiAnswer") }}</ElRadioButton>
        </ElRadioGroup>
      </template>
      <span class="sl-field__label">{{ t("eval.tasks.roundFilter") }}</span>
      <ElSelect
        v-model="selectedRoundId"
        size="small"
        clearable
        class="sl-w-md"
        :placeholder="t('eval.tasks.allRounds')"
        data-test="tasks-round-select"
      >
        <ElOption v-for="r in filteredRounds" :key="r.id" :label="r.name" :value="r.id" />
      </ElSelect>
      <template #actions>
        <ElTag v-if="evalTarget === 'ai_answer' && currentAiTask?.round_name" size="small" type="info">
          {{ currentAiTask.round_name }}
        </ElTag>
        <ElTag v-else-if="currentTask?.round_name" size="small" type="info">
          {{ currentTask.round_name }}
        </ElTag>
      </template>
    </FilterBar>

    <template v-if="evalTarget === 'ai_answer'">
      <section
        v-if="currentAiTask"
        v-loading="loading"
        class="sl-card sl-stack"
        data-test="ai-answer-task-card"
      >
        <div class="sl-section-head">
          <div class="sl-stack" style="gap: 4px">
            <span class="sl-field__label">{{ t("aiAnswer.review.queryLabel") }}</span>
            <h2 class="sl-card__title" style="font-size: 18px">{{ currentAiTask.query }}</h2>
          </div>
          <div class="sl-inline" style="gap: 6px; flex-wrap: wrap">
            <ElTag v-if="currentAiTask.prompt_version" size="small" type="info">
              {{ currentAiTask.prompt_version }}
            </ElTag>
            <ElTag size="small">{{ t("aiAnswer.review.blindBadge") }}</ElTag>
            <span class="sl-field__hint">TTFT {{ currentAiTask.ttft_ms }}ms</span>
            <span class="sl-field__hint">${{ currentAiTask.estimated_cost_usd.toFixed(4) }}</span>
          </div>
        </div>

        <div class="ai-task-answer">
          <div class="sl-field__label">{{ t("aiAnswer.review.answerLabel") }}</div>
          <ElAlert
            v-if="currentAiTask.abstained"
            type="info"
            :title="t('aiAnswer.sandbox.abstained', { reason: currentAiTask.trigger_reason || 'abstained' })"
            :closable="false"
          />
          <p v-else class="ai-task-answer__text">{{ currentAiTask.answer_text }}</p>
        </div>

        <div v-if="currentAiTask.citations.length > 0" class="sl-stack" style="gap: 6px">
          <span class="sl-field__label">{{ t("aiAnswer.sandbox.citations") }}</span>
          <div v-for="c in currentAiTask.citations" :key="c.index" class="ai-citation-card">
            <ElTag size="small" type="info">[{{ c.index }}] {{ c.source_type }}</ElTag>
            <div>
              <strong>{{ c.title }}</strong>
              <span class="sl-field__hint"> — {{ c.snippet }}</span>
            </div>
          </div>
        </div>

        <ElForm label-position="top">
          <div class="sl-form-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
            <ElFormItem :label="t('aiAnswer.eval.faithfulness')">
              <ElInputNumber v-model="aiScoreForm.faithfulness" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.citation')">
              <ElInputNumber v-model="aiScoreForm.citation_accuracy" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.relevance')">
              <ElInputNumber v-model="aiScoreForm.relevance_completeness" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.trigger')">
              <ElInputNumber v-model="aiScoreForm.trigger_appropriateness" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.safety')">
              <ElInputNumber v-model="aiScoreForm.safety_tone" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.hallucinations')">
              <ElCheckbox v-model="aiScoreForm.severe_hallucination">
                {{ t("aiAnswer.eval.severeHallucinationFlag") }}
              </ElCheckbox>
            </ElFormItem>
          </div>
          <ElFormItem :label="t('aiAnswer.eval.rationaleCol')">
            <ElInput v-model="aiScoreForm.rationale" type="textarea" :rows="2" />
          </ElFormItem>
          <div class="sl-inline" style="justify-content: flex-end">
            <ElButton
              type="primary"
              :loading="submitting"
              data-test="ai-answer-task-submit"
              @click="handleAiSubmit"
            >
              {{ t("aiAnswer.review.submitAndNext") }}
            </ElButton>
          </div>
        </ElForm>
      </section>
      <div v-else-if="!loading" class="sl-card" data-test="ai-tasks-empty">
        <EmptyState :title="t('aiAnswer.review.tasksEmptyTitle')" :description="t('aiAnswer.review.tasksEmptyDesc')">
          <ElButton @click="router.push('/eval/rounds')">
            {{ t("eval.tasks.goRounds") }}
          </ElButton>
        </EmptyState>
      </div>
    </template>

    <template v-else>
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
          :persona="currentTask.persona ?? null"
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
    </template>
  </div>
</template>

<style scoped>
.ai-task-answer {
  background: var(--surface-muted);
  border-radius: var(--radius-sm);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ai-task-answer__text {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
  white-space: pre-wrap;
}
.ai-citation-card {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  font-size: 13px;
}
</style>
