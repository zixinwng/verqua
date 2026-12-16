<script setup lang="ts">
import { ElButton, ElDialog, ElInput, ElMessage, ElTable, ElTableColumn } from "element-plus";
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { evalApi, type EvalProject, type SymptomTagDefinition } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const router = useRouter();

const state = useAsyncData(() => evalApi.listProjects(), [] as EvalProject[]);
const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);
const formError = ref("");

const form = reactive({
  name: "",
  gradingLevels: "4",
  qcRatio: "0.2",
  fingerprintFields: "title,category,price",
  symptomTags: "",
});

const dialogTitle = computed(() =>
  editingId.value ? t("eval.projects.editTitle") : t("eval.projects.createTitle"),
);

function tagCount(project: unknown): number {
  const config = (project as EvalProject | null)?.symptom_tags_config;
  if (!config || !Array.isArray(config.tags)) return 0;
  return config.tags.length;
}

function fingerprintCount(project: unknown): number {
  const fields = (project as EvalProject | null)?.fingerprint_fields;
  return Array.isArray(fields) ? fields.length : 0;
}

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

function openCreate() {
  editingId.value = null;
  form.name = "";
  form.gradingLevels = "4";
  form.qcRatio = "0.2";
  form.fingerprintFields = "title,category,price";
  form.symptomTags = "";
  formError.value = "";
  dialogVisible.value = true;
}

function openEdit(row: unknown) {
  const project = row as EvalProject;
  editingId.value = project.id;
  form.name = project.name;
  form.gradingLevels = String(project.grading_levels ?? 4);
  form.qcRatio = String(project.qc_ratio ?? 0.2);
  form.fingerprintFields = (project.fingerprint_fields ?? []).join(",");
  form.symptomTags = formatSymptomTags(project.symptom_tags_config?.tags);
  formError.value = "";
  dialogVisible.value = true;
}

async function save() {
  formError.value = "";
  if (!form.name.trim()) {
    formError.value = t("eval.projects.nameRequired");
    return;
  }
  const levels = Number(form.gradingLevels);
  if (!Number.isInteger(levels) || levels < 2 || levels > 5) {
    formError.value = t("eval.projects.levelsInvalid");
    return;
  }
  const qcRatio = Number(form.qcRatio);
  if (!Number.isFinite(qcRatio) || qcRatio < 0 || qcRatio > 1) {
    formError.value = t("eval.projects.qcInvalid");
    return;
  }
  const fingerprintFields = form.fingerprintFields
    .split(",")
    .map((field) => field.trim())
    .filter(Boolean);
  const tags = parseSymptomTags(form.symptomTags);
  const body = {
    name: form.name.trim(),
    grading_levels: levels,
    qc_ratio: qcRatio,
    fingerprint_fields: fingerprintFields,
    symptom_tags_config: {
      enabled: true,
      require_below_grade: 2,
      tags,
    },
  };
  saving.value = true;
  try {
    if (editingId.value) {
      await evalApi.updateProject(editingId.value, body);
      ElMessage.success(t("eval.projects.updateSucceeded"));
    } else {
      await evalApi.createProject(body);
      ElMessage.success(t("eval.projects.createSucceeded"));
    }
    dialogVisible.value = false;
    await state.run();
  } catch {
    formError.value = t("eval.projects.createFailed");
  } finally {
    saving.value = false;
  }
}

function viewRounds(row: unknown) {
  const project = row as EvalProject;
  void router.push({ path: "/eval/rounds", query: { project_id: project.id } });
}

function viewGates(row: unknown) {
  const project = row as EvalProject;
  void router.push({ path: "/eval/gates", query: { project_id: project.id } });
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="eval-projects-page">
    <PageHeader
      :eyebrow="t('eval.projects.eyebrow')"
      :title="t('eval.projects.title')"
      :subtitle="t('eval.projects.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="eval-project-create" @click="openCreate">
          {{ t("eval.projects.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('eval.projects.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <ElTable
      v-else
      :data="state.data.value"
      v-loading="state.loading.value"
      :empty-text="t('common.empty')"
      data-test="eval-projects-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('eval.projects.colName')" prop="name" min-width="180" />
      <ElTableColumn :label="t('eval.projects.colLevels')" prop="grading_levels" width="110" />
      <ElTableColumn :label="t('eval.projects.colQcRatio')" prop="qc_ratio" width="110" />
      <ElTableColumn :label="t('eval.projects.colFingerprint')" min-width="140">
        <template #default="{ row }">
          {{ t("eval.projects.fingerprintCount", { count: fingerprintCount(row) }) }}
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.projects.colSymptomTags')" min-width="140">
        <template #default="{ row }">
          {{ t("eval.projects.symptomTagCount", { count: tagCount(row) }) }}
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.projects.colCreatedAt')" width="180">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.projects.colActions')" width="290">
        <template #default="{ row }">
          <div class="sl-inline">
            <ElButton
              size="small"
              :data-test="`project-edit-${row.id}`"
              @click="openEdit(row)"
            >
              {{ t("eval.projects.editAction") }}
            </ElButton>
            <ElButton
              size="small"
              :data-test="`project-rounds-${row.id}`"
              @click="viewRounds(row)"
            >
              {{ t("eval.projects.viewRounds") }}
            </ElButton>
            <ElButton
              size="small"
              :data-test="`project-gates-${row.id}`"
              @click="viewGates(row)"
            >
              {{ t("eval.projects.viewGates") }}
            </ElButton>
          </div>
        </template>
      </ElTableColumn>
      <template #empty>
        <EmptyState :title="t('eval.projects.empty')" :description="t('eval.projects.emptyHint')" />
      </template>
    </ElTable>

    <ElDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="600px"
      :close-on-click-modal="false"
      data-test="project-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("eval.projects.formName") }}</span>
          <ElInput
            v-model="form.name"
            :placeholder="t('eval.projects.formNamePlaceholder')"
            data-test="project-form-name"
          />
        </label>
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("eval.projects.formLevels") }}</span>
            <ElInput v-model="form.gradingLevels" type="number" data-test="project-form-levels" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("eval.projects.formQcRatio") }}</span>
            <ElInput v-model="form.qcRatio" type="number" data-test="project-form-qc" />
          </label>
        </div>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("eval.projects.formFingerprint") }}</span>
          <ElInput
            v-model="form.fingerprintFields"
            :placeholder="t('eval.projects.formFingerprintPlaceholder')"
            data-test="project-form-fingerprint"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("eval.projects.formSymptomTags") }}</span>
          <ElInput
            v-model="form.symptomTags"
            type="textarea"
            :rows="3"
            :placeholder="t('eval.projects.formSymptomTagsPlaceholder')"
            data-test="project-form-symptom-tags"
          />
        </label>
        <p v-if="formError" class="sl-form-error" role="alert" data-test="project-form-error">
          {{ formError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="dialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="saving"
          data-test="project-form-submit"
          @click="save"
        >
          {{ saving ? t("common.saving") : t("common.save") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>
