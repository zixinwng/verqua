<script setup lang="ts">
import { ElButton, ElDialog, ElInput, ElMessage, ElTable, ElTableColumn, ElSelect, ElOption } from "element-plus";;
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import {
  casesApi,
  evalApi,
  type CaseEvalImportResult,
  type CaseImportResult,
  type EvalLowScoreQuery,
  type EvalRound,
} from "../../api/client";
import { useTenantStore } from "../../stores/tenant";
import MetricTile from "../../ui-kit/MetricTile.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";

const props = defineProps<{ modelValue: boolean; projectId?: string }>();
const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "imported", payload: { source: "eval" | "file" }): void;
}>();
const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

const { t } = useI18n();
const tenantStore = useTenantStore();

const evalEnabled = computed(() => tenantStore.isModuleEnabled("eval"));
const activeImportSource = ref<"eval" | "file">("file");
const evalRounds = ref<EvalRound[]>([]);
const evalRoundsLoading = ref(false);
const selectedEvalRoundId = ref("");
const evalMaxScore = ref("1.5");
const evalSymptomTag = ref("");
const evalCandidates = ref<EvalLowScoreQuery[]>([]);
const evalCandidatesLoaded = ref(false);
const evalCandidatesLoading = ref(false);
const selectedEvalQueryHashes = ref<string[]>([]);
const evalImportLoading = ref(false);
const evalError = ref("");
const evalImportResult = ref<CaseEvalImportResult | null>(null);

const allEvalSelected = computed(
  () =>
    evalCandidates.value.length > 0 &&
    selectedEvalQueryHashes.value.length === evalCandidates.value.length,
);

function toggleAllEvalCandidates(event: Event) {
  const checked = Boolean((event.target as HTMLInputElement | null)?.checked);
  selectedEvalQueryHashes.value = checked
    ? evalCandidates.value.map((item) => item.query_hash)
    : [];
}

async function loadEvalRounds() {
  if (!evalEnabled.value) return;
  evalRoundsLoading.value = true;
  try {
    evalRounds.value = await evalApi.listRounds({
      ...(props.projectId ? { project_id: props.projectId } : {}),
    });
  } catch {
    evalError.value = t("cases.import.evalRoundsLoadFailed");
  } finally {
    evalRoundsLoading.value = false;
  }
}

function toggleEvalCandidate(hash: string, checked: boolean) {
  if (checked) {
    if (!selectedEvalQueryHashes.value.includes(hash)) {
      selectedEvalQueryHashes.value = [...selectedEvalQueryHashes.value, hash];
    }
  } else {
    selectedEvalQueryHashes.value = selectedEvalQueryHashes.value.filter((item) => item !== hash);
  }
}

function onEvalCandidateToggle(hash: string, event: Event) {
  const target = event.target as HTMLInputElement | null;
  toggleEvalCandidate(hash, Boolean(target?.checked));
}

async function loadEvalCandidates() {
  evalError.value = "";
  evalImportResult.value = null;
  if (!selectedEvalRoundId.value) {
    evalError.value = t("cases.import.evalRoundRequired");
    return;
  }
  const maxScore = Number(evalMaxScore.value);
  if (!Number.isFinite(maxScore) || maxScore <= 0) {
    evalError.value = t("cases.import.evalMaxScoreInvalid");
    return;
  }
  evalCandidatesLoading.value = true;
  try {
    const result = await evalApi.getLowScoreQueries(selectedEvalRoundId.value, {
      max_score: maxScore,
      limit: 200,
      ...(evalSymptomTag.value.trim() ? { symptom_tag: evalSymptomTag.value.trim() } : {}),
    });
    evalCandidates.value = result.queries ?? [];
    selectedEvalQueryHashes.value = evalCandidates.value.map((item) => item.query_hash);
    evalCandidatesLoaded.value = true;
  } catch {
    evalCandidates.value = [];
    evalCandidatesLoaded.value = true;
    evalError.value = t("cases.import.evalCandidatesLoadFailed");
  } finally {
    evalCandidatesLoading.value = false;
  }
}

const selectedEvalQueries = computed(() =>
  evalCandidates.value.filter((item) =>
    selectedEvalQueryHashes.value.includes(item.query_hash),
  ),
);

async function runEvalImport() {
  evalError.value = "";
  if (!selectedEvalRoundId.value) {
    evalError.value = t("cases.import.evalRoundRequired");
    return;
  }
  if (selectedEvalQueries.value.length === 0) {
    evalError.value = t("cases.import.evalSelectRequired");
    return;
  }
  evalImportLoading.value = true;
  try {
    const result = await casesApi.importCasesFromEval({
      ...(props.projectId ? { project_id: props.projectId } : {}),
      round_id: selectedEvalRoundId.value,
      queries: selectedEvalQueries.value.map((item) => ({
        query: item.query,
        query_hash: item.query_hash,
        avg_score: item.avg_score,
        zero_result: item.zero_result,
        symptom_tags: item.symptom_tags,
        reasons: item.reasons,
        daily_pv: item.daily_pv,
        top_k_items: (item.top_k_items ?? []).map((entry) => ({ ...entry })),
      })),
      organize: true,
    });
    evalImportResult.value = result;
    emit("imported", { source: "eval" });
    ElMessage.success(
      t("cases.import.evalImportSucceeded", {
        created: result.ingest.ingested ?? 0,
        deduplicated: result.ingest.deduplicated ?? 0,
        clusters: result.organization.clusters.length,
      }),
    );
  } catch {
    evalError.value = t("cases.import.evalImportFailed");
  } finally {
    evalImportLoading.value = false;
  }
}

function organizationSourceLabel(source: string, fallback: boolean): string {
  if (source === "ai") return t("cases.import.evalOrganizeAi");
  if (source === "deterministic") {
    return fallback
      ? t("cases.import.evalOrganizeFallback")
      : t("cases.import.evalOrganizeDeterministic");
  }
  return source;
}

watch(
  () => props.projectId,
  () => {
    selectedEvalRoundId.value = "";
    evalCandidates.value = [];
    evalCandidatesLoaded.value = false;
    selectedEvalQueryHashes.value = [];
    evalImportResult.value = null;
    evalError.value = "";
    if (visible.value && evalEnabled.value) void loadEvalRounds();
  },
);

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return;
    if (evalEnabled.value) {
      activeImportSource.value = "eval";
      void loadEvalRounds();
    }
  },
  { immediate: true },
);

watch(evalEnabled, (enabled) => {
  if (enabled && activeImportSource.value === "file" && !evalCandidatesLoaded.value) {
    if (!content.value.trim()) activeImportSource.value = "eval";
  }
});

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
    ...(props.projectId ? { project_id: props.projectId } : {}),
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
    emit("imported", { source: "file" });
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
  <ElDialog
    v-model="visible"
    :title="t('cases.import.dialogTitle')"
    width="860px"
    :close-on-click-modal="false"
    data-test="cases-import-dialog"
  >
    <div class="sl-stack import-dialog__body" data-test="cases-import-dialog-body">
      <section class="import-section" data-test="import-source-tabs">
        <div
          class="sl-inline"
          role="tablist"
          :aria-label="t('cases.import.sourceLabel')"
          style="flex-wrap: wrap"
        >
          <button
            v-if="evalEnabled"
            type="button"
            role="tab"
            class="sl-button"
            :class="
              activeImportSource === 'eval' ? 'sl-button--primary' : 'sl-button--secondary'
            "
            :aria-selected="activeImportSource === 'eval'"
            data-test="import-source-eval"
            @click="activeImportSource = 'eval'"
          >
            {{ t("cases.import.sourceEval") }}
          </button>
          <button
            type="button"
            role="tab"
            class="sl-button"
            :class="
              activeImportSource === 'file' ? 'sl-button--primary' : 'sl-button--secondary'
            "
            :aria-selected="activeImportSource === 'file'"
            data-test="import-source-file"
            @click="activeImportSource = 'file'"
          >
            {{ t("cases.import.sourceFile") }}
          </button>
        </div>
        <p class="sl-card__description">
          {{
            activeImportSource === "eval" && evalEnabled
              ? t("cases.import.evalHint")
              : t("cases.import.hint")
          }}
        </p>
      </section>

      <section
        v-show="evalEnabled && activeImportSource === 'eval'"
        class="sl-stack import-section"
        data-test="import-eval-panel"
      >
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("cases.import.evalRound") }}</span>
            <ElSelect
              v-model="selectedEvalRoundId"
              data-test="import-eval-round"
              :disabled="evalRoundsLoading"
              @change="loadEvalCandidates"
              :empty-values="[undefined, null]"
              :placeholder="t('cases.import.evalRoundPlaceholder')"
            >
              <ElOption value="" :label="t('cases.import.evalRoundPlaceholder')" />
              <ElOption v-for="round in evalRounds" :key="round.id" :value="round.id" :label="round.name" />
            </ElSelect>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("cases.import.evalMaxScore") }}</span>
            <input
              v-model="evalMaxScore"
              class="sl-input"
              data-test="import-eval-max-score"
            />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("cases.import.evalSymptomTag") }}</span>
            <input
              v-model="evalSymptomTag"
              class="sl-input"
              :placeholder="t('cases.import.evalSymptomTagPlaceholder')"
              data-test="import-eval-symptom-tag"
            />
          </label>
        </div>
        <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
          <ElButton
            :loading="evalCandidatesLoading"
            data-test="import-eval-load"
            @click="loadEvalCandidates"
          >
            {{
              evalCandidatesLoading
                ? t("cases.import.evalCandidatesLoading")
                : t("cases.import.evalCandidatesAction")
            }}
          </ElButton>
          <span v-if="evalCandidates.length > 0" class="sl-field__hint">
            {{ selectedEvalQueryHashes.length }} / {{ evalCandidates.length }}
          </span>
        </div>
        <p v-if="evalError" class="sl-form-error" role="alert" data-test="import-eval-error">
          {{ evalError }}
        </p>
        <ElTable
          v-if="evalCandidates.length > 0"
          :data="evalCandidates"
          row-key="query_hash"
          style="width: 100%"
          data-test="import-eval-candidates"
        >
          <ElTableColumn width="64">
            <template #header>
              <input
                type="checkbox"
                :checked="allEvalSelected"
                data-test="import-eval-select-all"
                @change="toggleAllEvalCandidates"
              />
            </template>
            <template #default="{ row }">
              <input
                type="checkbox"
                :data-test="`import-eval-select-${row.query_hash}`"
                :checked="selectedEvalQueryHashes.includes(row.query_hash)"
                @change="onEvalCandidateToggle(row.query_hash, $event)"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.import.previewQuery')" prop="query" min-width="160" />
          <ElTableColumn :label="t('cases.import.evalColScore')" width="100">
            <template #default="{ row }">{{ Number(row.avg_score).toFixed(2) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.import.evalColZero')" width="96">
            <template #default="{ row }">
              {{ row.zero_result ? t("common.yes") : t("common.no") }}
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.import.previewPv')" width="100">
            <template #default="{ row }">{{ row.daily_pv ?? "—" }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.import.previewTags')" min-width="150">
            <template #default="{ row }">{{ (row.symptom_tags ?? []).join(", ") || "—" }}</template>
          </ElTableColumn>
        </ElTable>
        <p
          v-else-if="evalCandidatesLoaded"
          class="sl-card__description"
          data-test="import-eval-empty"
        >
          {{ t("cases.import.evalCandidatesEmpty") }}
        </p>
        <div
          v-if="evalImportResult"
          class="sl-stack import-result-block"
          data-test="import-eval-result"
        >
          <div class="sl-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
            <MetricTile
              :label="t('cases.import.resultCreated')"
              :value="evalImportResult.ingest.ingested ?? 0"
              tone="success"
            />
            <MetricTile
              :label="t('cases.import.resultDeduplicated')"
              :value="evalImportResult.ingest.deduplicated ?? 0"
              tone="info"
            />
            <MetricTile
              :label="t('cases.import.evalResultClusters')"
              :value="evalImportResult.organization.clusters.length"
              tone="accent"
            />
          </div>
          <span class="sl-field__hint">
            {{ t("cases.import.evalOrganizeSource") }}:
            {{ organizationSourceLabel(evalImportResult.organization.source, evalImportResult.organization.fallback) }}
          </span>
          <div
            v-for="cluster in evalImportResult.organization.clusters"
            :key="cluster.cluster_id"
            class="sl-inline"
            style="flex-wrap: wrap"
            data-test="import-eval-cluster"
          >
            <StatusBadge
              :label="cluster.created ? t('cases.import.evalClusterCreated') : t('cases.import.evalClusterReused')"
              :tone="cluster.created ? 'accent' : 'info'"
            />
            <RouterLink
              class="sl-link"
              :to="`/cases/clusters/${cluster.cluster_id}`"
              @click="visible = false"
            >
              <strong>{{ cluster.title }}</strong>
            </RouterLink>
            <span class="sl-field__hint">({{ cluster.case_ids.length }})</span>
          </div>
        </div>
      </section>

      <div v-show="activeImportSource === 'file'" class="sl-stack" data-test="import-file-panel">
        <section class="sl-stack import-section">
          <div class="sl-form-grid">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("cases.import.formatLabel") }}</span>
              <ElSelect
                v-model="format"
                data-test="import-format"
                :placeholder="t('cases.import.formatLabel')"
              >
                <ElOption value="csv" :label="t('cases.import.formatCsv')" />
                <ElOption value="jsonl" :label="t('cases.import.formatJsonl')" />
              </ElSelect>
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
          <p v-if="errorText" class="sl-form-error" role="alert" data-test="import-error">
            {{ errorText }}
          </p>
        </section>

        <section
          v-if="dryRunResult && !importResult"
          class="sl-stack import-section"
          data-test="import-dry-summary"
        >
          <h3 class="sl-card__title">{{ t("cases.import.dryRunTitle") }}</h3>
          <div class="sl-grid" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
            <MetricTile :label="t('cases.import.resultTotal')" :value="dryRunResult.total ?? 0" tone="info" />
            <MetricTile :label="t('cases.import.resultValid')" :value="dryRunResult.valid ?? 0" tone="success" />
            <MetricTile :label="t('cases.import.resultInvalid')" :value="dryRunResult.invalid ?? 0" tone="warning" />
            <MetricTile :label="t('cases.import.resultDeduplicated')" :value="dryRunResult.deduplicated ?? 0" tone="neutral" />
          </div>
        </section>

        <section v-if="dryRunResult" class="sl-stack import-section" data-test="import-preview">
          <div class="sl-inline" style="justify-content: space-between">
            <h3 class="sl-card__title">{{ t("cases.import.previewTitle") }}</h3>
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

        <section v-if="dryRunResult" class="sl-stack import-section" data-test="import-issues">
          <h3 class="sl-card__title">{{ t("cases.import.issuesTitle") }}</h3>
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

        <section v-if="importResult" class="sl-stack import-section" data-test="import-result">
          <h3 class="sl-card__title">{{ t("cases.import.resultTitle") }}</h3>
          <div class="sl-grid" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
            <MetricTile :label="t('cases.import.resultCreated')" :value="importResult.created ?? 0" tone="success" />
            <MetricTile :label="t('cases.import.resultDeduplicated')" :value="importResult.deduplicated ?? 0" tone="info" />
            <MetricTile :label="t('cases.import.resultReopened')" :value="importResult.reopened ?? 0" tone="warning" />
            <MetricTile :label="t('cases.import.resultInvalid')" :value="importResult.invalid ?? 0" tone="neutral" />
          </div>
          <span class="sl-field__hint">
            {{ t("cases.import.resultTotal") }}: {{ importResult.total ?? 0 }}
          </span>
        </section>
      </div>
    </div>

    <template #footer>
      <div class="sl-inline" style="justify-content: flex-end; gap: 8px; flex-wrap: wrap">
        <ElButton data-test="import-dialog-close" @click="visible = false">
          {{ t("common.close") }}
        </ElButton>
        <ElButton
          v-if="evalEnabled && activeImportSource === 'eval'"
          type="primary"
          :loading="evalImportLoading"
          data-test="import-eval-submit"
          @click="runEvalImport"
        >
          {{
            evalImportLoading
              ? t("cases.import.evalImporting")
              : t("cases.import.evalImportAction")
          }}
        </ElButton>
        <template v-else>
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
        </template>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.import-dialog__body {
  max-height: 66vh;
  overflow: auto;
  padding-right: 4px;
}

.import-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--line);
}

.import-section:last-child {
  border-bottom: none;
  padding-bottom: 0;
}

.import-result-block {
  padding-top: 8px;
}
</style>
