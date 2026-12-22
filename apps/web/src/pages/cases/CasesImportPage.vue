<script setup lang="ts">
import {
  ElButton,
  ElInput,
  ElMessage,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { casesApi, type CaseImportResult } from "../../api/client";
import { useProjectStore } from "../../stores/project";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";

const { t } = useI18n();
const projectStore = useProjectStore();

const format = ref<"csv" | "jsonl">("csv");
const content = ref("");
const skipInvalid = ref(false);
const fileName = ref("");
const dryRunLoading = ref(false);
const confirmLoading = ref(false);
const errorText = ref("");
const dryRunResult = ref<CaseImportResult | null>(null);
const importResult = ref<CaseImportResult | null>(null);

const previewRows = computed<Array<Record<string, unknown>>>(() => {
  const rows = dryRunResult.value?.preview;
  return Array.isArray(rows) ? rows : [];
});

function previewText(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (Array.isArray(value)) return value.join(", ");
  if (value === undefined || value === null || value === "") return "—";
  return String(value);
}

function readFile(file: File) {
  fileName.value = file.name;
  if (file.name.toLowerCase().endsWith(".jsonl")) format.value = "jsonl";
  else if (file.name.toLowerCase().endsWith(".csv")) format.value = "csv";
  const reader = new FileReader();
  reader.onload = () => {
    content.value = typeof reader.result === "string" ? reader.result : "";
    errorText.value = "";
  };
  reader.onerror = () => {
    errorText.value = t("cases.import.uploadFailed");
  };
  reader.readAsText(file);
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (file) readFile(file);
}

function buildBody(dryRun: boolean) {
  return {
    ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
    format: format.value,
    content: content.value,
    dry_run: dryRun,
    skip_invalid: skipInvalid.value,
  };
}

async function runDryRun() {
  errorText.value = "";
  if (!content.value.trim()) {
    errorText.value = t("cases.import.contentRequired");
    return;
  }
  dryRunLoading.value = true;
  try {
    const result = await casesApi.importCases(buildBody(true));
    dryRunResult.value = result;
    importResult.value = null;
    ElMessage.success(
      t("cases.import.dryRunSucceeded", {
        valid: result.valid ?? 0,
        invalid: result.invalid ?? 0,
      }),
    );
  } catch {
    errorText.value = t("cases.import.dryRunFailed");
  } finally {
    dryRunLoading.value = false;
  }
}

async function confirmImport() {
  errorText.value = "";
  if (!content.value.trim()) {
    errorText.value = t("cases.import.contentRequired");
    return;
  }
  confirmLoading.value = true;
  try {
    const result = await casesApi.importCases(buildBody(false));
    importResult.value = result;
    if (!dryRunResult.value) dryRunResult.value = result;
    ElMessage.success(
      t("cases.import.importSucceeded", {
        created: result.created ?? 0,
        deduplicated: result.deduplicated ?? 0,
      }),
    );
  } catch {
    errorText.value = t("cases.import.failed");
  } finally {
    confirmLoading.value = false;
  }
}
</script>

<template>
  <div class="sl-stack" data-test="cases-import-page">
    <PageHeader
      :eyebrow="t('cases.import.eyebrow')"
      :title="t('cases.import.title')"
      :subtitle="t('cases.import.subtitle')"
    />

    <section class="sl-card sl-stack">
      <p class="sl-card__description">{{ t("cases.import.hint") }}</p>
      <div class="sl-form-grid">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.import.formatLabel") }}</span>
          <select v-model="format" class="sl-select" data-test="import-format">
            <option value="csv">{{ t("cases.import.formatCsv") }}</option>
            <option value="jsonl">{{ t("cases.import.formatJsonl") }}</option>
          </select>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.import.fileLabel") }}</span>
          <input
            type="file"
            accept=".csv,.jsonl,text/csv,application/x-ndjson"
            data-test="import-file"
            @change="onFileChange"
          />
          <span class="sl-field__hint">{{ t("cases.import.fileHint") }}</span>
        </label>
      </div>
      <p v-if="fileName" class="sl-field__hint" data-test="import-file-name">
        {{ t("cases.import.fileLoaded", { name: fileName }) }}
      </p>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.import.contentLabel") }}</span>
        <ElInput
          v-model="content"
          type="textarea"
          :rows="8"
          :placeholder="t('cases.import.contentPlaceholder')"
          data-test="import-content"
        />
      </label>
      <label class="sl-inline" style="gap: 8px">
        <input v-model="skipInvalid" type="checkbox" data-test="import-skip-invalid" />
        <span>{{ t("cases.import.skipInvalid") }}</span>
      </label>
      <div class="sl-inline" style="flex-wrap: wrap">
        <ElButton
          :loading="dryRunLoading"
          data-test="import-dry-run"
          @click="runDryRun"
        >
          {{ dryRunLoading ? t("cases.import.dryRunRunning") : t("cases.import.dryRunAction") }}
        </ElButton>
        <ElButton
          type="primary"
          :loading="confirmLoading"
          data-test="import-confirm"
          @click="confirmImport"
        >
          {{ confirmLoading ? t("cases.import.confirming") : t("cases.import.importAction") }}
        </ElButton>
      </div>
      <p v-if="errorText" class="sl-form-error" role="alert" data-test="import-error">
        {{ errorText }}
      </p>
    </section>

    <section v-if="dryRunResult" class="sl-card sl-stack" data-test="import-dry-summary">
      <h2 class="sl-card__title">{{ t("cases.import.resultTitle") }}</h2>
      <div class="sl-grid" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
        <MetricTile
          :label="t('cases.import.resultTotal')"
          :value="dryRunResult.total ?? 0"
          tone="info"
        />
        <MetricTile
          :label="t('cases.import.resultValid')"
          :value="dryRunResult.valid ?? 0"
          tone="success"
        />
        <MetricTile
          :label="t('cases.import.resultInvalid')"
          :value="dryRunResult.invalid ?? 0"
          tone="warning"
        />
        <MetricTile
          :label="t('cases.import.resultSkipped')"
          :value="dryRunResult.deduplicated ?? 0"
          tone="neutral"
        />
      </div>
    </section>

    <section v-if="dryRunResult" class="sl-card sl-stack" data-test="import-preview">
      <div class="sl-inline" style="justify-content: space-between">
        <h2 class="sl-card__title">{{ t("cases.import.previewTitle") }}</h2>
        <span class="sl-field__hint">{{ t("cases.import.previewHint") }}</span>
      </div>
      <ElTable
        v-if="previewRows.length > 0"
        :data="previewRows"
        style="width: 100%"
        data-test="import-preview-table"
      >
        <ElTableColumn :label="t('cases.import.previewQuery')" min-width="160">
          <template #default="{ row }">{{ previewText(row, "query") }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.import.previewSignal')" width="120">
          <template #default="{ row }">{{ previewText(row, "signal_type") }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.import.previewSeverity')" width="110">
          <template #default="{ row }">{{ previewText(row, "severity") }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.import.previewPv')" width="100">
          <template #default="{ row }">{{ previewText(row, "affected_pv") }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.import.previewTags')" min-width="160">
          <template #default="{ row }">{{ previewText(row, "symptom_tags") }}</template>
        </ElTableColumn>
      </ElTable>
      <p v-else class="sl-card__description">{{ t("cases.import.previewEmpty") }}</p>
    </section>

    <section v-if="dryRunResult" class="sl-card sl-stack" data-test="import-issues">
      <h2 class="sl-card__title">{{ t("cases.import.issuesTitle") }}</h2>
      <ElTable
        v-if="dryRunResult.issues && dryRunResult.issues.length > 0"
        :data="dryRunResult.issues"
        style="width: 100%"
        data-test="import-issues-table"
      >
        <ElTableColumn :label="t('cases.import.colLine')" width="100">
          <template #default="{ row }">{{ row.line ?? row.row ?? "—" }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.import.colField')" width="160">
          <template #default="{ row }">{{ row.field ?? "—" }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.import.colMessage')" min-width="220">
          <template #default="{ row }">{{ row.message }}</template>
        </ElTableColumn>
      </ElTable>
      <p v-else class="sl-card__description">{{ t("cases.import.issuesEmpty") }}</p>
    </section>

    <section v-if="importResult" class="sl-card sl-stack" data-test="import-result">
      <h2 class="sl-card__title">{{ t("cases.import.resultTitle") }}</h2>
      <div class="sl-grid" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
        <MetricTile
          :label="t('cases.import.resultCreated')"
          :value="importResult.created ?? 0"
          tone="success"
        />
        <MetricTile
          :label="t('cases.import.resultDeduplicated')"
          :value="importResult.deduplicated ?? 0"
          tone="info"
        />
        <MetricTile
          :label="t('cases.import.resultReopened')"
          :value="importResult.reopened ?? 0"
          tone="warning"
        />
        <MetricTile
          :label="t('cases.import.resultInvalid')"
          :value="importResult.invalid ?? 0"
          tone="neutral"
        />
      </div>
      <div class="sl-inline" style="flex-wrap: wrap">
        <span class="sl-field__hint">
          {{ t("cases.import.resultTotal") }}: {{ importResult.total ?? 0 }}
        </span>
        <span class="sl-field__hint">batch: {{ importResult.batch_id }}</span>
      </div>
    </section>
  </div>
</template>
