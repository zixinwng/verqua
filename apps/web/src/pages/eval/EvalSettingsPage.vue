<script setup lang="ts">
import { ElButton, ElInput, ElMessage } from "element-plus";
import { onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { evalApi, type SymptomTagDefinition } from "../../api/client";
import { useProjectStore } from "../../stores/project";
import AppSkeleton from "../../ui-kit/AppSkeleton.vue";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";

const { t } = useI18n();
const projectStore = useProjectStore();

const loading = ref(false);
const loadError = ref("");
const saving = ref(false);
const formError = ref("");

const form = reactive({
  gradingLevels: "4",
  qcRatio: "0.2",
  fingerprintFields: "title,category,price",
  symptomTags: "",
});

function formatSymptomTags(tags: SymptomTagDefinition[] | undefined): string {
  if (!Array.isArray(tags)) return "";
  return tags
    .map((tag) => (tag.label && tag.label !== tag.key ? `${tag.key}:${tag.label}` : tag.key))
    .join(",");
}

function parseSymptomTags(raw: string): SymptomTagDefinition[] {
  const result: SymptomTagDefinition[] = [];
  for (const token of raw.split(",")) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf(":");
    if (separator >= 0) {
      const key = trimmed.slice(0, separator).trim();
      const label = trimmed.slice(separator + 1).trim() || key;
      if (key) result.push({ key, label });
    } else {
      result.push({ key: trimmed, label: trimmed });
    }
  }
  return result;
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
    form.gradingLevels = String(config.grading_levels ?? 4);
    form.qcRatio = String(config.qc_ratio ?? 0.1);
    form.fingerprintFields = (config.fingerprint_fields ?? []).join(",");
    form.symptomTags = formatSymptomTags(config.symptom_tags_config?.tags);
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
  const levels = Number(form.gradingLevels);
  if (!Number.isInteger(levels) || levels < 2 || levels > 5) {
    formError.value = t("eval.settings.levelsInvalid");
    return;
  }
  const qcRatio = Number(form.qcRatio);
  if (!Number.isFinite(qcRatio) || qcRatio < 0 || qcRatio > 1) {
    formError.value = t("eval.settings.qcInvalid");
    return;
  }
  const fingerprintFields = form.fingerprintFields
    .split(",")
    .map((field) => field.trim())
    .filter(Boolean);
  const tags = parseSymptomTags(form.symptomTags);
  saving.value = true;
  try {
    await evalApi.updateProjectConfig(projectId, {
      grading_levels: levels,
      qc_ratio: qcRatio,
      fingerprint_fields: fingerprintFields,
      symptom_tags_config: {
        enabled: true,
        require_below_grade: 2,
        tags,
      },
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
    <section v-else class="sl-card sl-stack" data-test="eval-settings-form">
      <div class="sl-form-grid">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("eval.settings.formLevels") }}</span>
          <ElInput v-model="form.gradingLevels" type="number" data-test="eval-settings-levels" />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("eval.settings.formQcRatio") }}</span>
          <ElInput v-model="form.qcRatio" type="number" data-test="eval-settings-qc" />
        </label>
      </div>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("eval.settings.formFingerprint") }}</span>
        <ElInput
          v-model="form.fingerprintFields"
          :placeholder="t('eval.settings.formFingerprintPlaceholder')"
          data-test="eval-settings-fingerprint"
        />
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("eval.settings.formSymptomTags") }}</span>
        <ElInput
          v-model="form.symptomTags"
          type="textarea"
          :rows="3"
          :placeholder="t('eval.settings.formSymptomTagsPlaceholder')"
          data-test="eval-settings-symptom-tags"
        />
      </label>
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
    </section>
  </div>
</template>
