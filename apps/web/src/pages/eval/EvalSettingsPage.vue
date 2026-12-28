<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  ElSlider,
  ElSwitch,
  ElTabPane,
  ElTabs,
  ElTag,
} from "element-plus";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute } from "vue-router";
import {
  evalApi,
  type EvalLockedPrompt,
  type EvalQcConfig,
  type SymptomTagDefinition,
} from "../../api/client";
import { useProjectStore } from "../../stores/project";
import AppSkeleton from "../../ui-kit/AppSkeleton.vue";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import FilterBar from "../../ui-kit/FilterBar.vue";

const { t } = useI18n();
const route = useRoute();
const projectStore = useProjectStore();

const PRESET_FINGERPRINT_FIELDS = ["title", "category", "image_url", "price", "attrs", "item_id"];
const SETTINGS_TABS = ["scoring", "prompt", "quality", "reuse"] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number];
type QcPresetKey = "light" | "standard" | "strict";

const QC_PRESETS: Record<QcPresetKey, Partial<EvalQcConfig>> = {
  light: {
    kappa_threshold: 0.5,
    require_exam: false,
    exam_size: 5,
    exam_pass_score: 0.6,
    golden_mix_ratio: 0.05,
    breaker_consecutive_wrong: 4,
    breaker_window_size: 30,
    breaker_min_accuracy: 0.6,
    breaker_action: "alert",
  },
  standard: {
    kappa_threshold: 0.6,
    require_exam: true,
    exam_size: 10,
    exam_pass_score: 0.8,
    golden_mix_ratio: 0.05,
    breaker_consecutive_wrong: 2,
    breaker_window_size: 20,
    breaker_min_accuracy: 0.7,
    breaker_action: "suspend",
  },
  strict: {
    kappa_threshold: 0.75,
    require_exam: true,
    exam_size: 20,
    exam_pass_score: 0.85,
    golden_mix_ratio: 0.1,
    breaker_consecutive_wrong: 1,
    breaker_window_size: 10,
    breaker_min_accuracy: 0.8,
    breaker_action: "suspend",
  },
};

function resolveInitialTab(): SettingsTab {
  const tab = typeof route.query.tab === "string" ? route.query.tab : "";
  if ((SETTINGS_TABS as readonly string[]).includes(tab)) return tab as SettingsTab;
  if (route.query.focus === "prompt") return "prompt";
  return "scoring";
}

const activeTab = ref<SettingsTab>(resolveInitialTab());
const savedSnapshot = ref("");
const loading = ref(false);
const loadError = ref("");
const saving = ref(false);
const formError = ref("");
const customFieldInput = ref("");
const promptSectionRef = ref<HTMLElement | null>(null);
const promptHighlight = ref(false);
const promptVersion = ref("");
const lockedPrompt = ref<EvalLockedPrompt | null>(null);
const unlockDialogVisible = ref(false);
const unlocking = ref(false);
const unlockError = ref("");
const fromCalibration = computed(() => route.query.from === "calibration");
const calibrationRunId = computed(() =>
  typeof route.query.calibration_run_id === "string"
    ? route.query.calibration_run_id
    : "",
);

const form = reactive({
  scoringGuidelines: "",
  llmPrompt: "",
  gradingLevels: 4,
  qcRatio: 0.2,
  fingerprintFields: ["title", "category", "price"] as string[],
  symptomEnabled: true,
  requireBelowGrade: 2,
  symptomTags: [] as SymptomTagDefinition[],
  qcConfig: {
    kappa_threshold: 0.6,
    require_exam: true,
    exam_size: 10,
    exam_pass_score: 0.8,
    golden_mix_ratio: 0.05,
    breaker_consecutive_wrong: 2,
    breaker_window_size: 20,
    breaker_min_accuracy: 0.7,
    breaker_action: "suspend",
  } as EvalQcConfig,
});

const allFingerprintOptions = computed(() => [
  ...new Set([...PRESET_FINGERPRINT_FIELDS, ...form.fingerprintFields]),
]);

const scalePreview = computed(() =>
  Array.from({ length: form.gradingLevels }, (_, idx) => ({
    value: idx,
    label: t(`eval.workbench.gradeLabels.g${idx}`),
  })),
);

const activeQcPreset = computed<QcPresetKey | "custom">(() => {
  for (const key of ["light", "standard", "strict"] as const) {
    const preset = QC_PRESETS[key];
    const matches = (Object.keys(preset) as Array<keyof EvalQcConfig>).every(
      (field) => form.qcConfig[field] === preset[field],
    );
    if (matches) return key;
  }
  return "custom";
});

function applyQcPreset(key: QcPresetKey) {
  form.qcConfig = { ...form.qcConfig, ...QC_PRESETS[key] };
  ElMessage.success(
    t("ux.eval.settings.qcPresetApplied", {
      preset: t(`ux.eval.settings.qcPresets.${key}`),
    }),
  );
}

function serializeForm(): string {
  return JSON.stringify({
    scoringGuidelines: form.scoringGuidelines,
    llmPrompt: form.llmPrompt,
    gradingLevels: form.gradingLevels,
    qcRatio: form.qcRatio,
    fingerprintFields: [...form.fingerprintFields],
    symptomEnabled: form.symptomEnabled,
    requireBelowGrade: form.requireBelowGrade,
    symptomTags: form.symptomTags.map((tag) => ({ key: tag.key, label: tag.label })),
    qcConfig: { ...form.qcConfig },
  });
}

const isDirty = computed(
  () => savedSnapshot.value !== "" && serializeForm() !== savedSnapshot.value,
);

function toggleFingerprintField(field: string) {
  if (form.fingerprintFields.includes(field)) {
    form.fingerprintFields = form.fingerprintFields.filter((f) => f !== field);
  } else {
    form.fingerprintFields = [...form.fingerprintFields, field];
  }
}

function addCustomFingerprintField() {
  const key = customFieldInput.value.trim();
  if (!key) return;
  if (!form.fingerprintFields.includes(key)) {
    form.fingerprintFields = [...form.fingerprintFields, key];
  }
  customFieldInput.value = "";
}

function applyEcommercePreset() {
  form.symptomTags = [
    { key: "intent_mismatch", label: t("eval.settingsExt.presetTags.intent_mismatch") },
    { key: "category_mismatch", label: t("eval.settingsExt.presetTags.category_mismatch") },
    { key: "attribute_mismatch", label: t("eval.settingsExt.presetTags.attribute_mismatch") },
    { key: "brand_model_mismatch", label: t("eval.settingsExt.presetTags.brand_model_mismatch") },
  ];
}

function applyContentPreset() {
  form.symptomTags = [
    { key: "off_topic", label: t("eval.settingsExt.presetTags.off_topic") },
    { key: "low_quality", label: t("eval.settingsExt.presetTags.low_quality") },
    { key: "outdated", label: t("eval.settingsExt.presetTags.outdated") },
  ];
}

function addSymptomRow() {
  form.symptomTags = [...form.symptomTags, { key: "", label: "" }];
}

function removeSymptomRow(index: number) {
  form.symptomTags = form.symptomTags.filter((_, idx) => idx !== index);
}

async function loadConfig() {
  const projectId = projectStore.activeProjectId;
  if (!projectId) {
    loadError.value = "";
    return;
  }
  loading.value = true;
  loadError.value = "";
  formError.value = "";
  try {
    const config = await evalApi.getProjectConfig(projectId);
    form.gradingLevels = config.grading_levels ?? 4;
    form.qcRatio = config.qc_ratio ?? 0.1;
    form.scoringGuidelines = config.scoring_guidelines ?? "";
    form.llmPrompt = config.llm_prompt ?? "";
    promptVersion.value = config.prompt_version ?? "";
    lockedPrompt.value = config.locked_prompt ?? null;
    form.fingerprintFields = [...(config.fingerprint_fields ?? ["title", "category", "price"])];
    form.symptomEnabled = config.symptom_tags_config?.enabled ?? true;
    form.requireBelowGrade = config.symptom_tags_config?.require_below_grade ?? 2;
    form.symptomTags = (config.symptom_tags_config?.tags ?? []).map((tag) => ({
      key: tag.key,
      label: tag.label,
    }));
    if (config.qc_config) {
      form.qcConfig = { ...form.qcConfig, ...config.qc_config };
    }
    savedSnapshot.value = serializeForm();
    if (route.query.focus === "prompt") {
      activeTab.value = "prompt";
      promptHighlight.value = true;
      await nextTick();
      if (typeof promptSectionRef.value?.scrollIntoView === "function") {
        promptSectionRef.value.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  } catch {
    loadError.value = t("eval.settings.loadFailed");
  } finally {
    loading.value = false;
  }
}

function openUnlockDialog() {
  unlockError.value = "";
  unlockDialogVisible.value = true;
}

async function confirmUnlockPrompt() {
  const projectId = projectStore.activeProjectId;
  if (!projectId) return;
  unlocking.value = true;
  unlockError.value = "";
  try {
    const updated = await evalApi.unlockCalibrationPrompt(projectId);
    lockedPrompt.value = updated.locked_prompt ?? null;
    promptVersion.value = updated.prompt_version ?? promptVersion.value;
    unlockDialogVisible.value = false;
    ElMessage.success(t("eval.settingsExt.unlockSucceeded"));
  } catch {
    unlockError.value = t("eval.settingsExt.unlockFailed");
  } finally {
    unlocking.value = false;
  }
}

async function save() {
  const projectId = projectStore.activeProjectId;
  if (!projectId) return;
  formError.value = "";
  if (!Number.isInteger(form.gradingLevels) || form.gradingLevels < 2 || form.gradingLevels > 5) {
    formError.value = t("eval.settings.levelsInvalid");
    return;
  }
  if (!Number.isFinite(form.qcRatio) || form.qcRatio < 0 || form.qcRatio > 1) {
    formError.value = t("eval.settings.qcInvalid");
    return;
  }
  const tags = form.symptomTags
    .map((tag) => ({ key: tag.key.trim(), label: tag.label.trim() || tag.key.trim() }))
    .filter((tag) => tag.key);
  saving.value = true;
  try {
    const updated = await evalApi.updateProjectConfig(projectId, {
      grading_levels: form.gradingLevels,
      qc_ratio: form.qcRatio,
      fingerprint_fields: form.fingerprintFields,
      scoring_guidelines: form.scoringGuidelines,
      llm_prompt: form.llmPrompt,
      symptom_tags_config: {
        enabled: form.symptomEnabled,
        require_below_grade: form.requireBelowGrade,
        tags,
      },
      qc_config: { ...form.qcConfig },
    });
    promptVersion.value = updated.prompt_version ?? promptVersion.value;
    lockedPrompt.value = updated.locked_prompt ?? lockedPrompt.value;
    savedSnapshot.value = serializeForm();
    ElMessage.success(t("eval.settings.saveSucceeded"));
  } catch {
    formError.value = t("eval.settings.saveFailed");
  } finally {
    saving.value = false;
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void loadConfig();
  },
);

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await loadConfig();
});

const symptomKeyword = ref("");
const visibleSymptomRows = computed(() => {
  const kw = symptomKeyword.value.trim().toLowerCase();
  return form.symptomTags
    .map((tag, idx) => ({ tag, idx }))
    .filter(
      ({ tag }) =>
        !kw ||
        String(tag.key).toLowerCase().includes(kw) ||
        String(tag.label).toLowerCase().includes(kw),
    );
});
</script>

<template>
  <div class="sl-stack" data-test="eval-settings-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :title="t('eval.settings.title')"
      :subtitle="t('eval.settings.subtitle')"
    >
      <template v-if="projectStore.activeProject" #meta>
        <StatusBadge
          :label="`${t('eval.settings.currentProjectLabel')}: ${projectStore.activeProject.name} (${projectStore.activeProject.slug})`"
          tone="info"
          data-test="eval-settings-project-badge"
        />
      </template>
      <template #actions>
        <span
          v-if="isDirty"
          class="settings-unsaved"
          role="status"
          data-test="eval-settings-unsaved"
        >
          {{ t("ux.eval.settings.unsaved") }}
        </span>
        <ElButton
          type="primary"
          :loading="saving"
          :disabled="loading || !projectStore.activeProjectId"
          data-test="eval-settings-submit"
          @click="save"
        >
          {{ saving ? t("common.saving") : t("eval.settings.saveAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <EmptyState
      v-if="!projectStore.loading && !projectStore.activeProjectId"
      :title="t('eval.settings.noProject')"
      :description="t('eval.settings.noProjectHint')"
    />
    <AppSkeleton v-else-if="loading" variant="card" :rows="4" />
    <ErrorState
      v-else-if="loadError"
      :title="t('common.loadingFailed')"
      :description="loadError"
      :retry-label="t('common.retry')"
      @retry="loadConfig"
    />

    <div v-else class="sl-stack" data-test="eval-settings-form">
      <ElTabs v-model="activeTab" data-test="eval-settings-tabs">
        <ElTabPane :label="t('ux.eval.settings.tabs.scoring')" name="scoring">
          <div class="sl-stack">
            <p class="sl-field__hint">{{ t("ux.eval.settings.tabDesc.scoring") }}</p>
            <section class="sl-card sl-stack">
              <div class="sl-field">
                <span class="sl-field__label">{{ t("eval.settings.formLevels") }}</span>
                <ElRadioGroup v-model="form.gradingLevels" data-test="eval-settings-levels">
                  <ElRadioButton :value="2">2</ElRadioButton>
                  <ElRadioButton :value="3">3</ElRadioButton>
                  <ElRadioButton :value="4">4</ElRadioButton>
                  <ElRadioButton :value="5">5</ElRadioButton>
                </ElRadioGroup>
                <div class="settings-scale-preview">
                  <ElTag v-for="item in scalePreview" :key="item.value" size="small" type="info">
                    {{ item.value }} · {{ item.label }}
                  </ElTag>
                </div>
              </div>
            </section>

            <section class="sl-card sl-stack" data-test="eval-settings-symptom-section">
              <div class="settings-card-head">
                <span class="sl-card__title">{{ t("eval.settings.formSymptomTags") }}</span>
                <div class="sl-inline" style="gap: 8px; flex-wrap: wrap">
                  <ElButton size="small" @click="applyEcommercePreset">
                    {{ t("eval.settingsExt.symptomPresetEcommerce") }}
                  </ElButton>
                  <ElButton size="small" @click="applyContentPreset">
                    {{ t("eval.settingsExt.symptomPresetContent") }}
                  </ElButton>
                  <ElSwitch v-model="form.symptomEnabled" data-test="eval-settings-symptom-enabled" />
                </div>
              </div>

              <div class="sl-field" style="max-width: 240px">
                <span class="sl-field__label">{{ t("eval.settingsExt.requireBelowGrade") }}</span>
                <ElSelect :placeholder="t('common.ph.gradeThreshold')" v-model="form.requireBelowGrade" style="width: 100%">
                  <ElOption v-for="item in scalePreview" :key="item.value" :value="item.value" :label="`${item.value} · ${item.label}`" />
                </ElSelect>
              </div>

              <FilterBar
                :applied-count="symptomKeyword ? 1 : 0"
                @reset="symptomKeyword = ''"
              >
                <ElInput
                  v-model="symptomKeyword"
                  size="small"
                  clearable
                  class="sl-w-md"
                  :placeholder="t('eval.settingsExt.symptomKeyPlaceholder')"
                  data-test="symptom-tag-filter"
                />
                <template #actions>
                  <ElButton size="small" data-test="add-symptom-tag-row" @click="addSymptomRow">
                    {{ t("eval.settingsExt.symptomAddRow") }}
                  </ElButton>
                </template>
              </FilterBar>

              <div class="settings-tag-rows">
                <div v-for="({ tag, idx }) in visibleSymptomRows" :key="idx" class="settings-tag-row">
                  <ElInput v-model="tag.key" :placeholder="t('eval.settingsExt.symptomKeyPlaceholder')" />
                  <ElInput v-model="tag.label" :placeholder="t('eval.settingsExt.symptomLabelPlaceholder')" />
                  <ElButton type="danger" plain size="small" @click="removeSymptomRow(idx)">
                    {{ t("common.delete") }}
                  </ElButton>
                </div>
              </div>
            </section>
          </div>
        </ElTabPane>

        <ElTabPane :label="t('ux.eval.settings.tabs.prompt')" name="prompt">
          <div class="sl-stack">
            <p class="sl-field__hint">{{ t("ux.eval.settings.tabDesc.prompt") }}</p>
            <section
              id="eval-settings-prompt"
              ref="promptSectionRef"
              class="sl-card sl-stack"
              :class="{ 'is-highlight': promptHighlight }"
              data-test="eval-settings-prompt-section"
            >
              <div class="settings-card-head">
                <span class="sl-card__title">{{ t("eval.settingsExt.promptTitle") }}</span>
                <ElTag size="small" type="info" data-test="eval-settings-prompt-version">
                  {{ t("eval.settingsExt.promptVersionLabel") }}: {{ promptVersion || "—" }}
                </ElTag>
              </div>

              <div
                v-if="fromCalibration"
                class="sl-banner sl-banner--info sl-inline"
                style="flex-wrap: wrap"
                data-test="eval-settings-calibration-context"
              >
                <span>
                  {{
                    calibrationRunId
                      ? t("eval.settingsExt.calibrationContext", { id: calibrationRunId })
                      : t("eval.settingsExt.calibrationContextNoId")
                  }}
                </span>
                <RouterLink to="/eval/calibration" data-test="eval-settings-back-calibration">
                  {{ t("eval.settingsExt.backToCalibration") }}
                </RouterLink>
              </div>

              <div class="sl-field">
                <span class="sl-field__label">{{ t("eval.settingsExt.scoringGuidelinesLabel") }}</span>
                <ElInput
                  v-model="form.scoringGuidelines"
                  type="textarea"
                  :rows="3"
                  :placeholder="t('eval.settingsExt.scoringGuidelinesPlaceholder')"
                  data-test="eval-settings-guidelines"
                />
                <span class="sl-field__hint">{{ t("eval.settingsExt.scoringGuidelinesHint") }}</span>
              </div>

              <div class="sl-field">
                <span class="sl-field__label">{{ t("eval.settingsExt.llmPromptLabel") }}</span>
                <ElInput
                  v-model="form.llmPrompt"
                  type="textarea"
                  :rows="4"
                  :placeholder="t('eval.settingsExt.llmPromptPlaceholder')"
                  data-test="eval-settings-llm-prompt"
                />
                <span class="sl-field__hint">{{ t("eval.settingsExt.llmPromptHint") }}</span>
              </div>

              <div class="sl-surface-muted sl-stack" data-test="eval-settings-lock-status">
                <template v-if="lockedPrompt">
                  <strong>{{ t("eval.settingsExt.lockedTitle") }}</strong>
                  <span class="sl-field__hint">
                    {{
                      t("eval.settingsExt.lockedSummary", {
                        version: lockedPrompt.prompt_version,
                        model: lockedPrompt.model,
                        kappa: lockedPrompt.kappa.toFixed(3),
                      })
                    }}
                  </span>
                  <div class="sl-inline">
                    <ElButton
                      size="small"
                      type="danger"
                      plain
                      data-test="eval-settings-unlock-prompt"
                      @click="openUnlockDialog"
                    >
                      {{ t("eval.settingsExt.unlockAction") }}
                    </ElButton>
                  </div>
                </template>
                <template v-else>
                  <strong>{{ t("eval.settingsExt.unlockedTitle") }}</strong>
                  <span class="sl-field__hint">{{ t("eval.settingsExt.unlockedHint") }}</span>
                  <RouterLink to="/eval/calibration">{{ t("eval.settingsExt.goCalibration") }}</RouterLink>
                </template>
              </div>
            </section>
          </div>
        </ElTabPane>

        <ElTabPane :label="t('ux.eval.settings.tabs.quality')" name="quality">
          <div class="sl-stack">
            <p class="sl-field__hint">{{ t("ux.eval.settings.tabDesc.quality") }}</p>
            <section class="sl-card sl-stack" data-test="eval-settings-qc-section">
              <div class="settings-card-head">
                <span class="sl-card__title">{{ t("eval.settingsExt.qcTitle") }}</span>
                <div class="sl-inline" style="gap: 8px">
                  <span>{{ t("eval.settingsExt.qcRequireExam") }}</span>
                  <ElSwitch v-model="form.qcConfig.require_exam" data-test="qc-require-exam" />
                </div>
              </div>

              <div class="sl-field">
                <span class="sl-field__label">{{ t("ux.eval.settings.qcPresetLabel") }}</span>
                <div class="settings-preset-row" data-test="eval-settings-qc-presets">
                  <button
                    v-for="presetKey in (['light', 'standard', 'strict'] as const)"
                    :key="presetKey"
                    type="button"
                    class="settings-chip"
                    :class="{ 'is-selected': activeQcPreset === presetKey }"
                    :data-test="`eval-settings-qc-preset-${presetKey}`"
                    @click="applyQcPreset(presetKey)"
                  >
                    {{ t(`ux.eval.settings.qcPresets.${presetKey}`) }}
                  </button>
                </div>
                <span class="sl-field__hint">
                  {{
                    activeQcPreset === "custom"
                      ? t("ux.eval.settings.tabDesc.quality")
                      : t(`ux.eval.settings.qcPresetHints.${activeQcPreset}`)
                  }}
                </span>
              </div>

              <span class="sl-field__hint">{{ t("ux.eval.settings.qcFieldHints.requireExam") }}</span>

              <div class="settings-three-col">
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("eval.settingsExt.qcExamSize") }}</span>
                  <ElInputNumber v-model="form.qcConfig.exam_size" :min="1" :max="100" style="width: 100%" data-test="qc-exam-size" />
                  <span class="sl-field__hint">{{ t("ux.eval.settings.qcFieldHints.examSize") }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("eval.settingsExt.qcExamPassScore") }}</span>
                  <ElInputNumber v-model="form.qcConfig.exam_pass_score" :min="0" :max="1" :step="0.05" style="width: 100%" data-test="qc-exam-pass-score" />
                  <span class="sl-field__hint">{{ t("ux.eval.settings.qcFieldHints.examPassScore") }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("eval.settingsExt.qcGoldenMixRatio") }}</span>
                  <ElInputNumber v-model="form.qcConfig.golden_mix_ratio" :min="0" :max="1" :step="0.05" style="width: 100%" data-test="qc-golden-mix-ratio" />
                  <span class="sl-field__hint">{{ t("ux.eval.settings.qcFieldHints.goldenMixRatio") }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("eval.settingsExt.qcKappaThreshold") }}</span>
                  <ElInputNumber v-model="form.qcConfig.kappa_threshold" :min="0" :max="1" :step="0.05" style="width: 100%" data-test="qc-kappa-threshold" />
                  <span class="sl-field__hint">{{ t("ux.eval.settings.qcFieldHints.kappaThreshold") }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("eval.settingsExt.qcBreakerConsecutive") }}</span>
                  <ElInputNumber v-model="form.qcConfig.breaker_consecutive_wrong" :min="1" :max="50" style="width: 100%" data-test="qc-breaker-consecutive" />
                  <span class="sl-field__hint">{{ t("ux.eval.settings.qcFieldHints.breakerConsecutive") }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("eval.settingsExt.qcBreakerWindow") }}</span>
                  <ElInputNumber v-model="form.qcConfig.breaker_window_size" :min="1" :max="500" style="width: 100%" data-test="qc-breaker-window" />
                  <span class="sl-field__hint">{{ t("ux.eval.settings.qcFieldHints.breakerWindow") }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("eval.settingsExt.qcBreakerMinAcc") }}</span>
                  <ElInputNumber v-model="form.qcConfig.breaker_min_accuracy" :min="0" :max="1" :step="0.05" style="width: 100%" data-test="qc-breaker-min-accuracy" />
                  <span class="sl-field__hint">{{ t("ux.eval.settings.qcFieldHints.breakerMinAcc") }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("eval.settingsExt.qcBreakerAction") }}</span>
                  <ElSelect :placeholder="t('common.ph.breakerAction')" v-model="form.qcConfig.breaker_action" style="width: 100%" data-test="qc-breaker-action">
                    <ElOption value="suspend" :label="t('eval.settingsExt.qcBreakerSuspend')" />
                    <ElOption value="alert" :label="t('eval.settingsExt.qcBreakerAlert')" />
                  </ElSelect>
                  <span class="sl-field__hint">{{ t("ux.eval.settings.qcFieldHints.breakerAction") }}</span>
                </div>
              </div>
            </section>
          </div>
        </ElTabPane>

        <ElTabPane :label="t('ux.eval.settings.tabs.reuse')" name="reuse">
          <div class="sl-stack">
            <p class="sl-field__hint">{{ t("ux.eval.settings.tabDesc.reuse") }}</p>
            <section class="sl-card sl-stack" data-test="eval-settings-reuse-section">
              <div class="sl-field">
                <span class="sl-field__label">{{ t("eval.settings.formFingerprint") }}</span>
                <span class="sl-field__hint">{{ t("ux.eval.settings.reuseHints.fingerprint") }}</span>
                <div class="settings-chip-row" data-test="eval-settings-fingerprint">
                  <button
                    v-for="field in allFingerprintOptions"
                    :key="field"
                    type="button"
                    class="settings-chip"
                    :class="{ 'is-selected': form.fingerprintFields.includes(field) }"
                    :data-test="`fp-chip-${field}`"
                    @click="toggleFingerprintField(field)"
                  >
                    {{ field }}
                  </button>
                </div>
                <div class="settings-add-row">
                  <ElInput
                    v-model="customFieldInput"
                    :placeholder="t('eval.settingsExt.fingerprintPlaceholder')"
                    style="max-width: 240px"
                    @keyup.enter="addCustomFingerprintField"
                  />
                  <ElButton size="small" @click="addCustomFingerprintField">
                    {{ t("eval.settingsExt.addField") }}
                  </ElButton>
                </div>
                <span class="sl-field__hint" data-test="eval-settings-fingerprint-count">
                  {{ t("ux.eval.settings.fingerprintSelected", { count: form.fingerprintFields.length }) }}
                </span>
              </div>

              <div class="sl-field">
                <span class="sl-field__label">{{ t("eval.settings.formQcRatio") }} ({{ form.qcRatio }})</span>
                <span class="sl-field__hint">{{ t("ux.eval.settings.reuseHints.qcRatio") }}</span>
                <ElSlider
                  v-model="form.qcRatio"
                  :min="0"
                  :max="1"
                  :step="0.05"
                  show-input
                  data-test="eval-settings-qc"
                />
              </div>
            </section>
          </div>
        </ElTabPane>
      </ElTabs>

      <p v-if="formError" class="sl-form-error" role="alert" data-test="eval-settings-error">
        {{ formError }}
      </p>
    </div>

    <ElDialog
      v-model="unlockDialogVisible"
      :title="t('eval.settingsExt.unlockDialogTitle')"
      width="480px"
      :close-on-click-modal="false"
      data-test="eval-settings-unlock-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">{{ t("eval.settingsExt.unlockDialogDesc") }}</p>
        <p v-if="unlockError" class="sl-form-error" role="alert">{{ unlockError }}</p>
      </div>
      <template #footer>
        <ElButton @click="unlockDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="unlocking"
          data-test="eval-settings-unlock-confirm"
          @click="confirmUnlockPrompt"
        >
          {{ t("eval.settingsExt.unlockConfirmAction") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.settings-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
.settings-three-col {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.settings-scale-preview {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.settings-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.settings-chip {
  padding: 5px 12px;
  border-radius: var(--radius-full);
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text-muted);
  font-size: 12px;
  font-family: var(--font-mono);
  cursor: pointer;
  transition: border-color var(--motion), background-color var(--motion), color var(--motion),
    box-shadow var(--motion);
}
.settings-chip:hover {
  border-color: var(--accent);
  color: var(--text);
  background: var(--surface-raised);
}
.settings-chip:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}
.settings-chip.is-selected {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  box-shadow: inset 0 0 0 1px var(--accent-line);
  font-weight: 600;
}
.settings-add-row {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}
.settings-unsaved {
  font-size: 12px;
  color: var(--warning-on-tint);
  background: var(--warning-soft);
  border-radius: var(--radius-full);
  padding: 2px 10px;
}
.settings-preset-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.settings-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.settings-tag-rows {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.settings-tag-row {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: 8px;
  align-items: center;
}
@media (max-width: 900px) {
  .settings-two-col,
  .settings-three-col {
    grid-template-columns: 1fr;
  }
}
.is-highlight {
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent-line), 0 0 0 3px var(--accent-soft);
}
</style>
