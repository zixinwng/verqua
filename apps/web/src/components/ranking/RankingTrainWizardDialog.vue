<script setup lang="ts">
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElSelect,
  ElStep,
  ElSteps,
  ElSwitch,
} from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { copyTextToClipboard } from "../../utils/clipboard";
import {
  rankingApi,
  type RankingDatasetStats,
  type RankingObjectivePreset,
  type RankingTrainingJob,
} from "../../api/ranking";
import FormSection from "../../ui-kit/FormSection.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";

const TRAINER_DOCKER_COMMAND = "docker run ghcr.io/verqua/verqua-trainer:latest";

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
  initialModelId?: string;
  initialModelName?: string;
  initialClusterId?: string;
  trainerConfigured?: boolean | null;
}>();

const emit = defineEmits<{
  (event: "update:modelValue", value: boolean): void;
  (event: "started", job: RankingTrainingJob): void;
}>();

const { t } = useI18n();

const step = ref(0);
const modelName = ref("");
const days = ref(30);
const framework = ref<"lightgbm" | "catboost" | "xgboost">("lightgbm");
const objectivePreset = ref<RankingObjectivePreset>("ctr");
const weightCtr = ref(0.3);
const weightCvr = ref(0.3);
const weightGmv = ref(0.25);
const weightAov = ref(0.15);
const minRelevanceGuardrail = ref(1);
const positionDebiasing = ref(true);
const includeGoldLabels = ref(true);
const clusterId = ref("");

const checking = ref(false);
const stats = ref<RankingDatasetStats | null>(null);
const submitting = ref(false);
const errorText = ref("");
const trainerStatus = ref<boolean | null>(null);

const trainerConfiguredEffective = computed<boolean | null>(() =>
  typeof props.trainerConfigured === "boolean"
    ? props.trainerConfigured
    : trainerStatus.value,
);

async function probeTrainerStatus() {
  if (!props.projectId || typeof props.trainerConfigured === "boolean") return;
  const status = await rankingApi.getTrainerStatus(props.projectId);
  if (typeof status === "boolean") trainerStatus.value = status;
}

watch(step, (next) => {
  if (next === 2 && trainerConfiguredEffective.value === null) {
    void probeTrainerStatus();
  }
});

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      step.value = 0;
      modelName.value = props.initialModelName ?? "";
      clusterId.value = props.initialClusterId ?? "";
      stats.value = null;
      errorText.value = "";
      trainerStatus.value = null;
      void probeTrainerStatus();
    }
  },
);

async function copyTrainerCommand() {
  const ok = await copyTextToClipboard(TRAINER_DOCKER_COMMAND);
  if (ok) {
    ElMessage.success(t("rankingModels.actions.copied"));
  } else {
    ElMessage.info(TRAINER_DOCKER_COMMAND);
  }
}

async function runHealthCheck() {
  if (!props.projectId) return;
  checking.value = true;
  errorText.value = "";
  try {
    const res = await rankingApi.checkDatasetHealth(props.projectId, {
      days: days.value,
      objective_preset: objectivePreset.value,
      ...(objectivePreset.value === "custom_multi_objective"
        ? {
            custom_weights: {
              ctr: weightCtr.value,
              cvr: weightCvr.value,
              gmv: weightGmv.value,
              aov: weightAov.value,
            },
          }
        : {}),
      min_relevance_guardrail: minRelevanceGuardrail.value,
      position_debiasing: positionDebiasing.value,
      include_gold_labels: includeGoldLabels.value,
      cluster_id: clusterId.value.trim() || null,
    });
    stats.value = res.stats;
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : t("rankingModels.trainWizard.submitFailed");
  } finally {
    checking.value = false;
  }
}

async function goNext() {
  if (step.value === 0) {
    step.value = 1;
    await runHealthCheck();
    return;
  }
  if (step.value === 1) {
    step.value = 2;
  }
}

async function submitTraining() {
  if (!props.projectId) return;
  submitting.value = true;
  errorText.value = "";
  try {
    const job = await rankingApi.startTrainingJob(props.projectId, {
      ...(props.initialModelId ? { model_id: props.initialModelId } : {}),
      ...(modelName.value.trim() ? { model_name: modelName.value.trim() } : {}),
      framework: framework.value,
      days: days.value,
      objective_preset: objectivePreset.value,
      ...(objectivePreset.value === "custom_multi_objective"
        ? {
            custom_weights: {
              ctr: weightCtr.value,
              cvr: weightCvr.value,
              gmv: weightGmv.value,
              aov: weightAov.value,
            },
          }
        : {}),
      min_relevance_guardrail: minRelevanceGuardrail.value,
      position_debiasing: positionDebiasing.value,
      include_gold_labels: includeGoldLabels.value,
      cluster_id: clusterId.value.trim() || null,
    });
    ElMessage.success(t("rankingModels.trainWizard.startedSuccess"));
    emit("started", job);
    emit("update:modelValue", false);
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : t("rankingModels.trainWizard.submitFailed");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    :title="t('rankingModels.trainWizard.title')"
    width="680px"
    align-center
    destroy-on-close
    data-test="ranking-train-wizard-dialog"
    @update:model-value="(val) => emit('update:modelValue', Boolean(val))"
  >
    <div class="sl-stack">
      <ElSteps :active="step" finish-status="success" simple>
        <ElStep :title="t('rankingModels.trainWizard.step1')" />
        <ElStep :title="t('rankingModels.trainWizard.step2')" />
        <ElStep :title="t('rankingModels.trainWizard.step3')" />
      </ElSteps>

      <ElAlert v-if="errorText" type="error" :title="errorText" show-icon :closable="false" />

      <div v-if="step === 0" class="sl-stack">
        <FormSection :title="t('rankingModels.trainWizard.step1')">
          <div class="wizard-grid">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rankingModels.trainWizard.modelName") }}</span>
              <ElInput
                v-model="modelName"
                :placeholder="t('rankingModels.trainWizard.modelNamePlaceholder')"
                data-test="train-model-name"
              />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rankingModels.trainWizard.days") }}</span>
              <ElSelect :placeholder="t('common.ph.days')" v-model="days" data-test="train-days">
                <ElOption
                  v-for="d in [7, 14, 30, 90]"
                  :key="d"
                  :value="d"
                  :label="t('rankingModels.trainWizard.daysOption', { days: d })"
                />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rankingModels.trainWizard.framework") }}</span>
              <ElSelect :placeholder="t('common.ph.framework')" v-model="framework" data-test="train-framework">
                <ElOption value="lightgbm" label="LightGBM (LambdaMART)" />
                <ElOption value="catboost" label="CatBoost (YetiRank)" />
                <ElOption value="xgboost" label="XGBoost (rank:ndcg)" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rankingModels.trainWizard.objective") }}</span>
              <ElSelect :placeholder="t('common.ph.objective')" v-model="objectivePreset" data-test="train-objective">
                <ElOption value="ctr" :label="t('rankingModels.objectives.ctr')" />
                <ElOption value="cvr" :label="t('rankingModels.objectives.cvr')" />
                <ElOption value="gmv" :label="t('rankingModels.objectives.gmv')" />
                <ElOption value="aov" :label="t('rankingModels.objectives.aov')" />
                <ElOption
                  value="custom_multi_objective"
                  :label="t('rankingModels.objectives.custom_multi_objective')"
                />
              </ElSelect>
            </label>
          </div>

          <div v-if="objectivePreset === 'custom_multi_objective'" class="wizard-weights">
            <span class="sl-field__label">{{ t("rankingModels.trainWizard.weightsTitle") }}</span>
            <div class="wizard-grid">
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rankingModels.trainWizard.weightCtr") }}</span>
                <ElInputNumber v-model="weightCtr" :min="0" :max="1" :step="0.05" />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rankingModels.trainWizard.weightCvr") }}</span>
                <ElInputNumber v-model="weightCvr" :min="0" :max="1" :step="0.05" />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rankingModels.trainWizard.weightGmv") }}</span>
                <ElInputNumber v-model="weightGmv" :min="0" :max="1" :step="0.05" />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rankingModels.trainWizard.weightAov") }}</span>
                <ElInputNumber v-model="weightAov" :min="0" :max="1" :step="0.05" />
              </label>
            </div>
          </div>

          <div class="wizard-grid">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rankingModels.trainWizard.guardrail") }}</span>
              <ElInputNumber v-model="minRelevanceGuardrail" :min="0" :max="3" :step="0.5" />
              <span class="sl-muted wizard-hint">{{ t("rankingModels.trainWizard.guardrailHint") }}</span>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rankingModels.trainWizard.clusterFilter") }}</span>
              <ElInput v-model="clusterId" data-test="train-cluster-id" />
            </label>
          </div>

          <div class="sl-inline sl-wrap wizard-switches">
            <label class="sl-inline">
              <ElSwitch v-model="positionDebiasing" />
              <span>{{ t("rankingModels.trainWizard.positionDebiasing") }}</span>
            </label>
            <label class="sl-inline">
              <ElSwitch v-model="includeGoldLabels" />
              <span>{{ t("rankingModels.trainWizard.includeGoldLabels") }}</span>
            </label>
          </div>
        </FormSection>
      </div>

      <div v-else-if="step === 1" class="sl-stack">
        <div v-if="checking" class="sl-muted">{{ t("common.loading") }}</div>
        <template v-else-if="stats">
          <div class="wizard-metrics">
            <MetricTile :label="t('rankingModels.trainWizard.statsRows')" :value="String(stats.total_rows)" />
            <MetricTile :label="t('rankingModels.trainWizard.statsQueries')" :value="String(stats.valid_queries)" />
            <MetricTile :label="t('rankingModels.trainWizard.statsClicks')" :value="String(stats.click_count)" />
            <MetricTile
              :label="t('rankingModels.trainWizard.statsRank')"
              :value="`${Math.round(stats.rank_completeness * 100)}%`"
            />
          </div>
          <div class="wizard-metrics">
            <MetricTile :label="t('rankingModels.trainWizard.statsConversions')" :value="String(stats.conversion_count)" />
            <MetricTile :label="t('rankingModels.trainWizard.statsGold')" :value="String(stats.gold_label_count)" />
            <MetricTile
              :label="t('rankingModels.trainWizard.statsMissing')"
              :value="`${Math.round(stats.feature_missing_rate * 100)}%`"
            />
          </div>
          <ElAlert
            v-for="warn in stats.warnings"
            :key="warn.code"
            type="warning"
            :title="warn.message"
            show-icon
            :closable="false"
            data-test="train-health-warning"
          />
          <FormSection :title="t('rankingModels.trainWizard.featurePreview')">
            <div class="sl-inline sl-wrap">
              <span v-for="feat in stats.feature_preview" :key="feat" class="feature-chip">
                {{ feat }}
              </span>
            </div>
          </FormSection>
        </template>
      </div>

      <div v-else class="sl-stack">
        <ElAlert
          v-if="trainerConfiguredEffective === false"
          type="info"
          :title="t('rankingModels.trainer.notConfiguredTitle')"
          show-icon
          :closable="false"
          data-test="train-wizard-trainer-alert"
        >
          <p class="trainer-alert__text">{{ t("rankingModels.trainer.notConfiguredDescription") }}</p>
          <div class="sl-inline sl-wrap trainer-alert__command">
            <span>{{ t("rankingModels.trainer.dockerCommandLabel") }}</span>
            <code class="command-code">{{ TRAINER_DOCKER_COMMAND }}</code>
            <ElButton
              size="small"
              data-test="train-wizard-copy-command"
              @click="copyTrainerCommand"
            >
              {{ t("rankingModels.trainer.copyCommand") }}
            </ElButton>
          </div>
        </ElAlert>
        <FormSection :title="t('rankingModels.trainWizard.step3')">
          <div class="summary-rows">
            <div><strong>{{ t("rankingModels.trainWizard.modelName") }}:</strong> {{ modelName || `Auto-LTR (${framework})` }}</div>
            <div><strong>{{ t("rankingModels.trainWizard.framework") }}:</strong> {{ framework }}</div>
            <div><strong>{{ t("rankingModels.trainWizard.objective") }}:</strong> {{ t(`rankingModels.objectives.${objectivePreset}`) }}</div>
            <div><strong>{{ t("rankingModels.trainWizard.days") }}:</strong> {{ t("rankingModels.trainWizard.daysOption", { days }) }}</div>
            <div><strong>{{ t("rankingModels.trainWizard.positionDebiasing") }}:</strong> {{ positionDebiasing ? "ON" : "OFF" }}</div>
            <div><strong>{{ t("rankingModels.trainWizard.includeGoldLabels") }}:</strong> {{ includeGoldLabels ? "ON" : "OFF" }}</div>
          </div>
        </FormSection>
      </div>
    </div>

    <template #footer>
      <div class="sl-inline">
        <ElButton @click="emit('update:modelValue', false)">
          {{ t("rankingModels.actions.close") }}
        </ElButton>
        <ElButton v-if="step > 0" @click="step -= 1">
          {{ t("rankingModels.actions.prev") }}
        </ElButton>
        <ElButton v-if="step === 1" :loading="checking" @click="runHealthCheck">
          {{ t("rankingModels.actions.runHealthCheck") }}
        </ElButton>
        <ElButton v-if="step < 2" type="primary" data-test="train-wizard-next" @click="goNext">
          {{ t("rankingModels.actions.next") }}
        </ElButton>
        <ElButton
          v-else
          type="primary"
          :loading="submitting"
          data-test="train-wizard-submit"
          @click="submitTraining"
        >
          {{ t("rankingModels.actions.submitTrain") }}
        </ElButton>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.wizard-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.wizard-weights {
  margin-top: 12px;
}
.wizard-switches {
  margin-top: 12px;
  gap: 20px;
}
.wizard-hint {
  font-size: 12px;
}
.wizard-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 10px;
}
.feature-chip {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface-muted);
  font-family: var(--font-mono);
  font-size: 12px;
}
.summary-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
}
.trainer-alert__text {
  margin: 0 0 8px;
}
.trainer-alert__command {
  gap: 8px;
}
.command-code {
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface-muted);
  font-family: var(--font-mono);
  font-size: 12px;
}
</style>
