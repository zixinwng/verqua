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
  type EvalArbitrationCase,
  type EvalProject,
  type EvalRound,
} from "../../api/client";
import { aiAnswerApi, type AiAnswerArbitrationCaseDto } from "../../api/ai-answer";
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
const currentCase = ref<EvalArbitrationCase | null>(null);
const currentAiCase = ref<AiAnswerArbitrationCaseDto | null>(null);
const pendingCount = ref(0);
const sessionCount = ref(0);

const aiArbForm = reactive({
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

function seedAiForm(c: AiAnswerArbitrationCaseDto | null) {
  const b = c?.ballots[1] ?? c?.ballots[0];
  aiArbForm.faithfulness = b?.faithfulness ?? 1;
  aiArbForm.citation_accuracy = b?.citation_accuracy ?? 1;
  aiArbForm.relevance_completeness = b?.relevance_completeness ?? 1;
  aiArbForm.trigger_appropriateness = b?.trigger_appropriateness ?? 1;
  aiArbForm.safety_tone = b?.safety_tone ?? 1;
  aiArbForm.severe_hallucination = b?.severe_hallucination ?? false;
  aiArbForm.rationale = "";
}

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
    if (evalTarget.value === "ai_answer" && searchAiAnswerEnabled.value) {
      const res = await aiAnswerApi.getNextArbitrationCase(
        projectId.value,
        selectedRoundId.value || undefined,
      );
      currentAiCase.value = res.case;
      currentCase.value = null;
      pendingCount.value = res.pending_count;
      seedAiForm(res.case);
      return;
    }
    const res = await evalApi.getNextArbitrationCase(
      projectId.value,
      selectedRoundId.value || undefined,
    );
    currentCase.value = res.case;
    currentAiCase.value = null;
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

async function handleAiSubmit() {
  if (!projectId.value || !currentAiCase.value) return;
  if (!aiArbForm.rationale.trim()) {
    ElMessage.warning(t("aiAnswer.review.rationaleRequired"));
    return;
  }
  submitting.value = true;
  try {
    await aiAnswerApi.submitArbitrationScore(
      projectId.value,
      currentAiCase.value.round_id,
      currentAiCase.value.item_id,
      {
        faithfulness: aiArbForm.faithfulness,
        citation_accuracy: aiArbForm.citation_accuracy,
        relevance_completeness: aiArbForm.relevance_completeness,
        trigger_appropriateness: aiArbForm.trigger_appropriateness,
        safety_tone: aiArbForm.safety_tone,
        severe_hallucination: aiArbForm.severe_hallucination,
        rationale: aiArbForm.rationale.trim(),
      },
    );
    sessionCount.value += 1;
    ElMessage.success(t("eval.arbitration.submitted"));
    await fetchNext();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t("eval.arbitration.submitFailed"));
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
  <div class="sl-stack" data-test="eval-arbitration-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :title="t('eval.arbitration.title')"
      :subtitle="t('eval.arbitration.subtitle')"
    >
      <template #meta>
        <div class="sl-inline" style="flex-wrap: wrap">
          <ElTag type="warning">{{ t("eval.arbitration.pendingCount", { count: pendingCount }) }}</ElTag>
          <ElTag type="success">{{ t("eval.arbitration.sessionCount", { count: sessionCount }) }}</ElTag>
        </div>
      </template>
    </PageHeader>

    <FilterBar data-test="arb-filter-bar">
      <template v-if="searchAiAnswerEnabled" #primary>
        <ElRadioGroup
          v-model="evalTarget"
          size="small"
          data-test="arb-target-switch"
        >
          <ElRadioButton value="search">{{ t("aiAnswer.evalWizard.targetSearch") }}</ElRadioButton>
          <ElRadioButton value="ai_answer">{{ t("aiAnswer.evalWizard.targetAiAnswer") }}</ElRadioButton>
        </ElRadioGroup>
      </template>
      <span class="sl-field__label">{{ t("eval.arbitration.roundFilter") }}</span>
      <ElSelect
        v-model="selectedRoundId"
        size="small"
        clearable
        class="sl-w-md"
        :placeholder="t('eval.arbitration.allRounds')"
        data-test="arb-round-select"
      >
        <ElOption v-for="r in filteredRounds" :key="r.id" :label="r.name" :value="r.id" />
      </ElSelect>
      <template #actions>
        <div v-if="evalTarget === 'ai_answer' && currentAiCase" class="sl-inline" style="gap: 6px; flex-wrap: wrap">
          <ElTag size="small" type="info">{{ currentAiCase.round_name }}</ElTag>
          <ElTag size="small" type="warning">
            {{ t(`aiAnswer.review.disagreement.${currentAiCase.disagreement_type}`) }}
          </ElTag>
        </div>
        <div v-else-if="currentCase" class="sl-inline" style="gap: 6px; flex-wrap: wrap">
          <ElTag size="small" type="info">{{ currentCase.round_name }}</ElTag>
          <ElTag size="small" type="warning">
            {{ t(`eval.arbitration.disagreementTypes.${currentCase.disagreement_type}`) }}
          </ElTag>
        </div>
      </template>
    </FilterBar>

    <template v-if="evalTarget === 'ai_answer'">
      <section
        v-if="currentAiCase"
        v-loading="loading"
        class="sl-card sl-stack"
        data-test="ai-answer-arb-card"
      >
        <div class="sl-section-head">
          <div class="sl-stack" style="gap: 4px">
            <span class="sl-field__label">{{ t("aiAnswer.review.queryLabel") }}</span>
            <h2 class="sl-card__title" style="font-size: 18px">{{ currentAiCase.query }}</h2>
          </div>
          <ElTag v-if="currentAiCase.prompt_version" size="small" type="info">
            {{ currentAiCase.prompt_version }}
          </ElTag>
        </div>

        <div class="ai-arb-answer">
          <div class="sl-field__label">{{ t("aiAnswer.review.answerLabel") }}</div>
          <ElAlert
            v-if="currentAiCase.abstained"
            type="info"
            :title="t('aiAnswer.sandbox.abstained', { reason: 'abstained' })"
            :closable="false"
          />
          <p v-else class="ai-arb-answer__text">{{ currentAiCase.answer_text }}</p>
        </div>

        <div v-if="currentAiCase.citations.length > 0" class="sl-stack" style="gap: 6px">
          <span class="sl-field__label">{{ t("aiAnswer.sandbox.citations") }}</span>
          <div v-for="c in currentAiCase.citations" :key="c.index" class="ai-citation-card">
            <ElTag size="small" type="info">[{{ c.index }}] {{ c.source_type }}</ElTag>
            <span><strong>{{ c.title }}</strong> — {{ c.snippet }}</span>
          </div>
        </div>

        <div class="arb-ballots">
          <div
            v-for="b in currentAiCase.ballots"
            :key="b.label"
            class="arb-ballot-card"
            :data-test="`ai-arb-ballot-${b.label}`"
          >
            <div class="arb-ballot-head">
              <span class="arb-ballot-title">
                {{ b.label === "A" ? t("eval.arbitration.ballotA") : t("eval.arbitration.ballotB") }}
                ({{ b.source }})
              </span>
              <div class="sl-inline" style="gap: 4px">
                <ElTag v-if="b.severe_hallucination" size="small" type="danger">
                  {{ t("aiAnswer.eval.severeHallucinationFlag") }}
                </ElTag>
                <ElTag type="info" size="small">{{ (b.overall_score * 100).toFixed(0) }}%</ElTag>
              </div>
            </div>
            <div class="arb-ballot-scores">
              <span>{{ t("aiAnswer.eval.faithfulness") }}: {{ b.faithfulness }}</span>
              <span>{{ t("aiAnswer.eval.citation") }}: {{ b.citation_accuracy }}</span>
              <span>{{ t("aiAnswer.eval.relevance") }}: {{ b.relevance_completeness }}</span>
              <span>{{ t("aiAnswer.eval.trigger") }}: {{ b.trigger_appropriateness }}</span>
              <span>{{ t("aiAnswer.eval.safety") }}: {{ b.safety_tone }}</span>
            </div>
            <div class="arb-ballot-reason">{{ b.rationale || "—" }}</div>
          </div>
        </div>

        <ElForm label-position="top">
          <div class="sl-form-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
            <ElFormItem :label="t('aiAnswer.eval.faithfulness')">
              <ElInputNumber v-model="aiArbForm.faithfulness" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.citation')">
              <ElInputNumber v-model="aiArbForm.citation_accuracy" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.relevance')">
              <ElInputNumber v-model="aiArbForm.relevance_completeness" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.trigger')">
              <ElInputNumber v-model="aiArbForm.trigger_appropriateness" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.safety')">
              <ElInputNumber v-model="aiArbForm.safety_tone" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.hallucinations')">
              <ElCheckbox v-model="aiArbForm.severe_hallucination">
                {{ t("aiAnswer.eval.severeHallucinationFlag") }}
              </ElCheckbox>
            </ElFormItem>
          </div>
          <ElFormItem :label="t('aiAnswer.review.finalRationale')" required>
            <ElInput
              v-model="aiArbForm.rationale"
              type="textarea"
              :rows="2"
              data-test="ai-answer-arb-rationale"
            />
          </ElFormItem>
          <div class="sl-inline" style="justify-content: flex-end">
            <ElButton
              type="primary"
              :loading="submitting"
              data-test="ai-answer-arb-submit"
              @click="handleAiSubmit"
            >
              {{ t("aiAnswer.review.arbitrateAndNext") }}
            </ElButton>
          </div>
        </ElForm>
      </section>
      <div v-else-if="!loading" class="sl-card" data-test="ai-arbitration-empty">
        <EmptyState
          :title="t('aiAnswer.review.arbEmptyTitle')"
          :description="t('aiAnswer.review.arbEmptyDesc')"
        >
          <ElButton @click="router.push('/eval/rounds')">
            {{ t("eval.tasks.goRounds") }}
          </ElButton>
        </EmptyState>
      </div>
    </template>

    <template v-else>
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
    </template>
  </div>
</template>

<style scoped>
.ai-arb-answer {
  background: var(--surface-muted);
  border-radius: var(--radius-sm);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ai-arb-answer__text {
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
.arb-ballot-scores {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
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
