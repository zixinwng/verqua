<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { evalApi, type EvalProject } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import AppButton from "../../ui-kit/AppButton.vue";
import AppInput from "../../ui-kit/AppInput.vue";
import DataTable from "../../ui-kit/DataTable.vue";
import type { DataTableColumn, DataTableRow } from "../../ui-kit/types";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const newName = ref("");
const creating = ref(false);
const createError = ref("");

const state = useAsyncData(() => evalApi.listProjects(), [] as EvalProject[]);

const columns: DataTableColumn[] = [
  { key: "name", label: t("eval.projects.colName") },
  { key: "grading_levels", label: t("eval.projects.colLevels") },
  { key: "qc_ratio", label: t("eval.projects.colQcRatio") },
  { key: "created_at", label: t("eval.projects.colCreatedAt") },
];

function toRows(items: EvalProject[]): DataTableRow[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    grading_levels: item.grading_levels ?? item.gradingLevels ?? "—",
    qc_ratio: item.qc_ratio ?? item.qcRatio ?? "—",
    created_at: item.created_at,
  }));
}

async function createProject() {
  if (!newName.value.trim()) return;
  creating.value = true;
  createError.value = "";
  try {
    await evalApi.createProject({ name: newName.value.trim() });
    newName.value = "";
    await state.run();
  } catch {
    createError.value = t("eval.projects.createFailed");
  } finally {
    creating.value = false;
  }
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="eval-projects-page">
    <PageHeader
      :eyebrow="t('eval.projects.eyebrow')"
      :title="t('eval.projects.title')"
      :subtitle="t('eval.projects.subtitle')"
    />
    <section class="sl-card sl-stack">
      <h2 class="sl-card__title">{{ t("eval.projects.createTitle") }}</h2>
      <div class="sl-form-grid">
        <AppInput
          v-model="newName"
          :placeholder="t('eval.projects.createPlaceholder')"
          test-id="project-name-input"
        />
        <AppButton variant="primary" :loading="creating" test-id="project-create-button" @click="createProject">
          {{ creating ? t("common.creating") : t("eval.projects.createAction") }}
        </AppButton>
      </div>
      <p v-if="createError" class="sl-form-error" role="alert">{{ createError }}</p>
    </section>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('eval.projects.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <DataTable
      v-else
      :columns="columns"
      :rows="toRows(state.data.value)"
      :loading="state.loading.value"
      :loading-label="t('common.loading')"
      :empty-title="t('eval.projects.empty')"
      :empty-description="t('eval.projects.emptyHint')"
      test-id="eval-projects-table"
    >
      <template #cell-created_at="{ value }">{{ formatTime(value) }}</template>
    </DataTable>
  </div>
</template>
