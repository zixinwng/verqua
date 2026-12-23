<script setup lang="ts">
import {
  ElButton,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  ElSlider,
  ElSwitch,
  ElTag,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { evalApi, type EvalQcConfig, type SymptomTagDefinition } from "../../api/client";
import { useProjectStore } from "../../stores/project";
import AppSkeleton from "../../ui-kit/AppSkeleton.vue";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";

const { t } = useI18n();
const projectStore = useProjectStore();

const PRESET_FINGERPRINT_FIELDS = ["title", "category", "image_url", "price", "attrs", "item_id"];

const loading = ref(false);
const loadError = ref("");
const saving = ref(false);
const formError = ref("");
const customFieldInput = ref("");

const form = reactive({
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
  } catch {
    loadError.value = t("eval.settings.loadFailed");
  } finally {
    loading.value = false;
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
    await evalApi.updateProjectConfig(projectId, {
      grading_levels: form.gradingLevels,
      qc_ratio: form.qcRatio,
      fingerprint_fields: form.fingerprintFields,
      symptom_tags_config: {
        enabled: form.symptomEnabled,
        require_below_grade: form.requireBelowGrade,
        tags,
      },
      qc_config: { ...form.qcConfig },
    });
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
</script>

<template>
  <div class="sl-stack" data-test="eval-settings-page">
    <PageHeader
      :eyebrow="t('eval.settings.eyebrow')"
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
      <section class="sl-card sl-stack">
        <div class="settings-two-col">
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

          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.settings.formQcRatio") }} ({{ form.qcRatio }})</span>
            <ElSlider
              v-model="form.qcRatio"
              :min="0"
              :max="1"
              :step="0.05"
              show-input
              data-test="eval-settings-qc"
            />
          </div>
        </div>

        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.settings.formFingerprint") }}</span>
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
          <ElSelect v-model="form.requireBelowGrade" style="width: 100%">
            <ElOption v-for="item in scalePreview" :key="item.value" :value="item.value" :label="`${item.value} · ${item.label}`" />
          </ElSelect>
        </div>

        <div class="settings-tag-rows">
          <div v-for="(tag, idx) in form.symptomTags" :key="idx" class="settings-tag-row">
            <ElInput v-model="tag.key" :placeholder="t('eval.settingsExt.symptomKeyPlaceholder')" />
            <ElInput v-model="tag.label" :placeholder="t('eval.settingsExt.symptomLabelPlaceholder')" />
            <ElButton type="danger" plain size="small" @click="removeSymptomRow(idx)">
              {{ t("common.delete") }}
            </ElButton>
          </div>
          <div>
            <ElButton size="small" data-test="add-symptom-tag-row" @click="addSymptomRow">
              {{ t("eval.settingsExt.symptomAddRow") }}
            </ElButton>
          </div>
        </div>
      </section>

      <section class="sl-card sl-stack" data-test="eval-settings-qc-section">
        <div class="settings-card-head">
          <span class="sl-card__title">{{ t("eval.settingsExt.qcTitle") }}</span>
          <div class="sl-inline" style="gap: 8px">
            <span>{{ t("eval.settingsExt.qcRequireExam") }}</span>
            <ElSwitch v-model="form.qcConfig.require_exam" data-test="qc-require-exam" />
          </div>
        </div>

        <div class="settings-three-col">
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.settingsExt.qcExamSize") }}</span>
            <ElInputNumber v-model="form.qcConfig.exam_size" :min="1" :max="100" style="width: 100%" />
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.settingsExt.qcExamPassScore") }}</span>
            <ElInputNumber v-model="form.qcConfig.exam_pass_score" :min="0" :max="1" :step="0.05" style="width: 100%" />
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.settingsExt.qcGoldenMixRatio") }}</span>
            <ElInputNumber v-model="form.qcConfig.golden_mix_ratio" :min="0" :max="1" :step="0.05" style="width: 100%" />
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.settingsExt.qcKappaThreshold") }}</span>
            <ElInputNumber v-model="form.qcConfig.kappa_threshold" :min="0" :max="1" :step="0.05" style="width: 100%" />
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.settingsExt.qcBreakerConsecutive") }}</span>
            <ElInputNumber v-model="form.qcConfig.breaker_consecutive_wrong" :min="1" :max="50" style="width: 100%" />
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.settingsExt.qcBreakerWindow") }}</span>
            <ElInputNumber v-model="form.qcConfig.breaker_window_size" :min="1" :max="500" style="width: 100%" />
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.settingsExt.qcBreakerMinAcc") }}</span>
            <ElInputNumber v-model="form.qcConfig.breaker_min_accuracy" :min="0" :max="1" :step="0.05" style="width: 100%" />
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.settingsExt.qcBreakerAction") }}</span>
            <ElSelect v-model="form.qcConfig.breaker_action" style="width: 100%">
              <ElOption value="suspend" :label="t('eval.settingsExt.qcBreakerSuspend')" />
              <ElOption value="alert" :label="t('eval.settingsExt.qcBreakerAlert')" />
            </ElSelect>
          </div>
        </div>
      </section>

      <p v-if="formError" class="sl-form-error" role="alert" data-test="eval-settings-error">
        {{ formError }}
      </p>
      <div class="sl-inline">
        <ElButton
          type="primary"
          :loading="saving"
          data-test="eval-settings-submit"
          @click="save"
        >
          {{ saving ? t("common.saving") : t("eval.settings.saveAction") }}
        </ElButton>
      </div>
    </div>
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
</style>
