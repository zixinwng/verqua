<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTabPane,
  ElTable,
  ElTableColumn,
  ElTabs,
  ElTag,
  ElTooltip,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import {
  evalApi,
  platformApi,
  type EvalCalibrationRun,
  type EvalGoldLabel,
  type EvalProject,
  type EvalRound,
  type LlmProvider,
  type SymptomTagDefinition,
} from "../../api/client";
import {
  evalUxApi,
  type StandardBankCandidate,
  type StandardCandidateSource,
} from "../../api/ux/eval";
import AiCapabilityNotice from "../../components/AiCapabilityNotice.vue";
import { useProjectStore } from "../../stores/project";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const projectStore = useProjectStore();

const projectId = computed(() => projectStore.activeProjectId);
const evalAssistEnabled = computed(() => projectStore.isAiCapabilityEnabled("eval_assist"));
const masterAiDisabled = computed(() => !projectStore.activeProjectAiCapabilities.enabled);
const evalAssistDisabledTip = computed(() =>
  masterAiDisabled.value
    ? t("aiCapability.disabledMasterNotice")
    : t("aiCapability.disabledNotice", {
        capability: t("admin.projects.form.aiEvalAssist"),
      }),
);
const gradingLevels = ref(4);
const activeTopTab = ref<"bank" | "calibration">("bank");
const activeScope = ref<"standard" | "reuse">("standard");
const standardLabels = ref<EvalGoldLabel[]>([]);
const reuseLabels = ref<EvalGoldLabel[]>([]);
const calibrations = ref<EvalCalibrationRun[]>([]);
const providers = ref<LlmProvider[]>([]);
const projectRounds = ref<EvalRound[]>([]);
const selectedPromoteRoundId = ref("");
const symptomTagOptions = ref<SymptomTagDefinition[]>([]);
const selectedLlmConfigId = ref("");
const kappaThreshold = ref(0.6);
const onlyMismatch = ref(false);
const loading = ref(false);
const loadError = ref("");
const projectConfig = ref<EvalProject | null>(null);
const lockDialogVisible = ref(false);
const lockTarget = ref<EvalCalibrationRun | null>(null);
const locking = ref(false);
const lockError = ref("");

const dialogVisible = ref(false);
const addTab = ref<"round" | "upload" | "form">("round");
const labelInput = ref("");
const savingLabels = ref(false);
const dialogError = ref("");
const calibrating = ref(false);
const uploadFileInput = ref<HTMLInputElement | null>(null);

const reuseSearch = ref("");
const reuseGradeFilter = ref("all");
const reuseTagsFilter = ref<"all" | "with" | "without">("all");
const selectedReuseIds = ref<string[]>([]);

const candidates = ref<StandardBankCandidate[]>([]);
const candidateCounts = ref<{ total: number; with_symptom_tags: number } | null>(null);
const candidateLoading = ref(false);
const candidateError = ref("");
const candidateFilters = reactive({
  source: "all",
  grade: "all",
  hasSymptomTags: "all",
});
const candidateEdits = reactive<Record<string, { grade: number; rationale: string }>>({});
const selectedCandidateIds = ref<string[]>([]);

const lookupLoading = ref(false);
const lookupMessage = ref("");

const structuredForm = reactive({
  query: "",
  item_id: "",
  title: "",
  category: "",
  price: "",
  grade: 3,
  rationale: "",
  symptom_tags: [] as string[],
});

const latestRun = computed(() => calibrations.value[0] ?? null);
const lockedPrompt = computed(() => projectConfig.value?.locked_prompt ?? null);

const gradeOptions = computed(() =>
  Array.from({ length: gradingLevels.value }, (_, index) => index),
);

const filteredReuseLabels = computed(() => {
  const search = reuseSearch.value.trim().toLowerCase();
  return reuseLabels.value.filter((label) => {
    if (search) {
      const haystack = `${label.query ?? ""} ${label.title ?? ""} ${label.item_id}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    if (reuseGradeFilter.value !== "all" && String(label.grade) !== reuseGradeFilter.value) {
      return false;
    }
    const hasTags = (label.symptom_tags ?? []).length > 0;
    if (reuseTagsFilter.value === "with" && !hasTags) return false;
    if (reuseTagsFilter.value === "without" && hasTags) return false;
    return true;
  });
});

const allVisibleReuseSelected = computed(
  () =>
    filteredReuseLabels.value.length > 0 &&
    filteredReuseLabels.value.every((label) => selectedReuseIds.value.includes(label.id)),
);

const statusStripText = computed(() => {
  const count = standardLabels.value.length;
  const run = latestRun.value;
  if (!run) {
    return t("ux.eval.standardBank.statusStripNoCalibration", { count });
  }
  const verdict = run.passed
    ? t("ux.eval.standardBank.statusVerdictPassed")
    : t("ux.eval.standardBank.statusVerdictFailed");
  return t("ux.eval.standardBank.statusStrip", {
    count,
    kappa: formatMetric(run.kappa),
    verdict,
  });
});

function isLockedRun(run: EvalCalibrationRun | null): boolean {
  return Boolean(run && lockedPrompt.value?.calibration_run_id === run.id);
}

function canLockRun(run: EvalCalibrationRun | null): boolean {
  return Boolean(
    run &&
      run.passed &&
      run.prompt_version &&
      run.prompt_matches_current !== false &&
      !isLockedRun(run),
  );
}

function openLockDialog(run: EvalCalibrationRun) {
  lockTarget.value = run;
  lockError.value = "";
  lockDialogVisible.value = true;
}

async function confirmLockPrompt() {
  const run = lockTarget.value;
  if (!run || !projectId.value) return;
  locking.value = true;
  lockError.value = "";
  try {
    projectConfig.value = await evalApi.lockCalibrationPrompt(projectId.value, run.id);
    lockDialogVisible.value = false;
    ElMessage.success(t("calibrationPage.lockSucceeded"));
  } catch {
    lockError.value = t("calibrationPage.lockFailed");
  } finally {
    locking.value = false;
  }
}

const gradeRange = computed(() => {
  const run = latestRun.value;
  const levels =
    typeof run?.metadata?.levels === "number"
      ? (run.metadata.levels as number)
      : gradingLevels.value;
  return Array.from({ length: levels }, (_, index) => index);
});

const calibrationItems = computed(() => {
  const list = latestRun.value?.items ?? [];
  return onlyMismatch.value ? list.filter((item) => !item.correct) : list;
});

async function loadLabels() {
  if (!projectId.value) {
    standardLabels.value = [];
    reuseLabels.value = [];
    return;
  }
  const [standard, reuse] = await Promise.all([
    evalApi.listGoldLabels(projectId.value, { scope: "standard" }),
    evalApi.listGoldLabels(projectId.value, { scope: "reuse" }),
  ]);
  standardLabels.value = standard;
  reuseLabels.value = reuse;
  const reuseIds = new Set(reuse.map((label) => label.id));
  selectedReuseIds.value = selectedReuseIds.value.filter((id) => reuseIds.has(id));
}

async function loadProjectData() {
  if (!projectId.value) {
    standardLabels.value = [];
    reuseLabels.value = [];
    calibrations.value = [];
    gradingLevels.value = 4;
    return;
  }
  loading.value = true;
  loadError.value = "";
  try {
    const [labelList, reuseList, runList, config, providerList, roundList] = await Promise.all([
      evalApi.listGoldLabels(projectId.value, { scope: "standard" }),
      evalApi.listGoldLabels(projectId.value, { scope: "reuse" }),
      evalApi.listCalibrations(projectId.value),
      evalApi.getProjectConfig(projectId.value).catch(() => null),
      platformApi.listLlmProviders().catch(() => [] as LlmProvider[]),
      evalApi.listProjectRounds(projectId.value).catch(() => [] as EvalRound[]),
    ]);
    standardLabels.value = labelList;
    reuseLabels.value = reuseList;
    calibrations.value = runList;
    projectConfig.value = config;
    gradingLevels.value = config?.grading_levels ?? 4;
    if (config?.qc_config?.kappa_threshold !== undefined) {
      kappaThreshold.value = config.qc_config.kappa_threshold;
    }
    symptomTagOptions.value = config?.symptom_tags_config?.tags ?? [];
    providers.value = providerList;
    projectRounds.value = roundList;
  } catch {
    loadError.value = t("calibrationPage.loadFailed");
  } finally {
    loading.value = false;
  }
}

function resetCandidateState() {
  candidates.value = [];
  candidateCounts.value = null;
  candidateError.value = "";
  selectedCandidateIds.value = [];
  candidateFilters.source = "all";
  candidateFilters.grade = "all";
  candidateFilters.hasSymptomTags = "all";
  for (const key of Object.keys(candidateEdits)) delete candidateEdits[key];
}

function applyCandidateResult(items: StandardBankCandidate[], total?: number, withTags?: number) {
  candidates.value = items;
  candidateCounts.value = {
    total: total ?? items.length,
    with_symptom_tags: withTags ?? items.filter((item) => item.symptom_tags.length > 0).length,
  };
  for (const key of Object.keys(candidateEdits)) delete candidateEdits[key];
  for (const item of items) {
    candidateEdits[item.item_row_id] = {
      grade: item.grade,
      rationale: item.reason ?? "",
    };
  }
  const visibleIds = new Set(items.map((item) => item.item_row_id));
  selectedCandidateIds.value = selectedCandidateIds.value.filter((id) => visibleIds.has(id));
}

async function loadCandidates() {
  if (!projectId.value || !selectedPromoteRoundId.value) {
    candidates.value = [];
    candidateCounts.value = null;
    selectedCandidateIds.value = [];
    return;
  }
  candidateLoading.value = true;
  candidateError.value = "";
  try {
    const res = await evalUxApi.listStandardBankCandidates(projectId.value, {
      round_id: selectedPromoteRoundId.value,
      ...(candidateFilters.source !== "all" ? { source: candidateFilters.source } : {}),
      ...(candidateFilters.grade !== "all"
        ? { grade: Number(candidateFilters.grade) }
        : {}),
      ...(candidateFilters.hasSymptomTags === "with"
        ? { has_symptom_tags: true }
        : candidateFilters.hasSymptomTags === "without"
          ? { has_symptom_tags: false }
          : {}),
    });
    const items = Array.isArray(res.items) ? res.items : [];
    applyCandidateResult(items, res.counts?.total ?? res.total, res.counts?.with_symptom_tags);
  } catch {
    candidates.value = [];
    candidateCounts.value = null;
    candidateError.value = t("ux.eval.standardBank.candidateLoadFailed");
  } finally {
    candidateLoading.value = false;
  }
}

function onPromoteRoundChange(roundId: string) {
  selectedPromoteRoundId.value = roundId;
  selectedCandidateIds.value = [];
  if (!roundId) {
    candidates.value = [];
    candidateCounts.value = null;
    return;
  }
  void loadCandidates();
}

function onCandidateFilterChange() {
  if (!selectedPromoteRoundId.value) return;
  void loadCandidates();
}

function toggleCandidate(itemRowId: string, checked: unknown) {
  if (checked) {
    if (!selectedCandidateIds.value.includes(itemRowId)) {
      selectedCandidateIds.value = [...selectedCandidateIds.value, itemRowId];
    }
  } else {
    selectedCandidateIds.value = selectedCandidateIds.value.filter((id) => id !== itemRowId);
  }
}

function toggleReuseSelection(labelId: string, checked: unknown) {
  if (checked) {
    if (!selectedReuseIds.value.includes(labelId)) {
      selectedReuseIds.value = [...selectedReuseIds.value, labelId];
    }
  } else {
    selectedReuseIds.value = selectedReuseIds.value.filter((id) => id !== labelId);
  }
}

function toggleSelectAllReuse() {
  if (allVisibleReuseSelected.value) {
    selectedReuseIds.value = [];
    return;
  }
  selectedReuseIds.value = filteredReuseLabels.value.map((label) => label.id);
}

function clearReuseSelection() {
  selectedReuseIds.value = [];
}

async function promoteReuseSelected() {
  if (!projectId.value || selectedReuseIds.value.length === 0) return;
  try {
    const res = await evalUxApi.bulkPromoteGoldLabels(projectId.value, selectedReuseIds.value);
    ElMessage.success(t("ux.eval.standardBank.bulkPromoted", { count: res.promoted }));
    selectedReuseIds.value = [];
    await loadProjectData();
  } catch {
    ElMessage.error(t("ux.eval.standardBank.bulkPromoteFailed"));
  }
}

function openAddLabels() {
  labelInput.value = "";
  dialogError.value = "";
  structuredForm.query = "";
  structuredForm.item_id = "";
  structuredForm.title = "";
  structuredForm.category = "";
  structuredForm.price = "";
  structuredForm.grade = 3;
  structuredForm.rationale = "";
  structuredForm.symptom_tags = [];
  lookupMessage.value = "";
  selectedPromoteRoundId.value = "";
  resetCandidateState();
  addTab.value = "round";
  dialogVisible.value = true;
}

function parseGoldLabelInput(raw: string): Array<Record<string, unknown>> {
  const text = raw.trim();
  if (!text) return [];
  if (text.startsWith("[") || text.startsWith("{")) {
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (entry): entry is Record<string, unknown> =>
          Boolean(entry) && typeof entry === "object",
      );
    }
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      if (Array.isArray(record.items)) return record.items as Array<Record<string, unknown>>;
      return [record];
    }
    return [];
  }
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [query, itemId, gradeRaw, title, rationale] = line.split(",").map((part) => part.trim());
      return {
        query,
        item_id: itemId,
        grade: Number(gradeRaw),
        ...(title ? { title } : {}),
        ...(rationale ? { rationale } : {}),
        is_standard: true,
        source: "standard_bank",
      };
    })
    .filter((entry) => Boolean(entry.query) && Boolean(entry.item_id) && Number.isInteger(entry.grade));
}

function triggerUploadFile() {
  uploadFileInput.value?.click();
}

function onUploadFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    labelInput.value = String(reader.result ?? "");
  };
  reader.readAsText(file);
  input.value = "";
}

async function lookupProduct() {
  if (!projectId.value) return;
  const itemId = structuredForm.item_id.trim();
  if (!itemId) return;
  lookupLoading.value = true;
  lookupMessage.value = "";
  try {
    const res = await evalUxApi.lookupProductMetadata(projectId.value, {
      item_id: itemId,
      ...(structuredForm.query.trim() ? { query: structuredForm.query.trim() } : {}),
    });
    if (res.found) {
      if (res.title) structuredForm.title = res.title;
      if (res.category) structuredForm.category = res.category;
      if (res.price !== null && res.price !== undefined) structuredForm.price = res.price;
      lookupMessage.value = t("ux.eval.standardBank.lookupFound");
    } else {
      lookupMessage.value = t("ux.eval.standardBank.lookupNotFound");
    }
  } catch {
    lookupMessage.value = t("ux.eval.standardBank.lookupFailed");
  } finally {
    lookupLoading.value = false;
  }
}

async function submitLabels() {
  dialogError.value = "";
  if (!projectId.value) return;
  let items: Array<Record<string, unknown>> = [];
  if (addTab.value === "round") {
    if (!selectedPromoteRoundId.value) {
      dialogError.value = t("ux.eval.standardBank.roundSelectPlaceholder");
      return;
    }
    if (selectedCandidateIds.value.length === 0) {
      dialogError.value = t("ux.eval.standardBank.candidateSelectRequired");
      return;
    }
    const promoteItems = selectedCandidateIds.value
      .map((id) => candidates.value.find((candidate) => candidate.item_row_id === id))
      .filter((candidate): candidate is StandardBankCandidate => Boolean(candidate))
      .map((candidate) => {
        const edit = candidateEdits[candidate.item_row_id] ?? {
          grade: candidate.grade,
          rationale: candidate.reason ?? "",
        };
        return {
          item_row_id: candidate.item_row_id,
          grade: Number.isInteger(edit.grade) ? edit.grade : candidate.grade,
          rationale: edit.rationale.trim() || null,
          symptom_tags: candidate.symptom_tags,
        };
      });
    savingLabels.value = true;
    try {
      const res = await evalUxApi.promoteStandardBankCandidates(projectId.value, {
        items: promoteItems,
      });
      ElMessage.success(
        t("ux.eval.standardBank.candidatePromoted", { count: res.upserted }),
      );
      dialogVisible.value = false;
      await loadProjectData();
    } catch {
      dialogError.value = t("ux.eval.standardBank.importFailed");
    } finally {
      savingLabels.value = false;
    }
    return;
  }
  if (addTab.value === "form") {
    if (!structuredForm.query.trim() || !structuredForm.item_id.trim()) {
      dialogError.value = t("calibrationPage.importInvalid");
      return;
    }
    items = [
      {
        query: structuredForm.query.trim(),
        item_id: structuredForm.item_id.trim(),
        title: structuredForm.title.trim() || structuredForm.item_id.trim(),
        category: structuredForm.category.trim() || null,
        price: structuredForm.price.trim() || null,
        grade: structuredForm.grade,
        rationale: structuredForm.rationale.trim() || null,
        symptom_tags: structuredForm.symptom_tags,
        is_standard: true,
        source: "standard_bank",
      },
    ];
  } else {
    try {
      items = parseGoldLabelInput(labelInput.value);
    } catch {
      dialogError.value = t("calibrationPage.importInvalid");
      return;
    }
  }
  if (items.length === 0) {
    dialogError.value = t("calibrationPage.importInvalid");
    return;
  }
  savingLabels.value = true;
  try {
    const result = await evalApi.upsertGoldLabels(projectId.value, { items });
    ElMessage.success(t("ux.eval.standardBank.importSucceeded", { count: result.upserted }));
    dialogVisible.value = false;
    await loadProjectData();
  } catch {
    dialogError.value = t("ux.eval.standardBank.importFailed");
  } finally {
    savingLabels.value = false;
  }
}

async function promoteToStandard(label: EvalGoldLabel) {
  if (!projectId.value) return;
  try {
    await evalApi.updateGoldLabel(projectId.value, label.id, { is_standard: true });
    ElMessage.success(t("eval.standardBank.promoted"));
    await loadLabels();
  } catch {
    ElMessage.error(t("calibrationPage.importFailed"));
  }
}

async function deleteLabel(label: EvalGoldLabel) {
  if (!projectId.value) return;
  try {
    await evalApi.deleteGoldLabel(projectId.value, label.id);
    ElMessage.success(t("calibrationPage.deleteSucceeded"));
    await loadProjectData();
  } catch {
    ElMessage.error(t("calibrationPage.deleteFailed"));
  }
}

async function runCalibration() {
  if (!projectId.value || !evalAssistEnabled.value) return;
  calibrating.value = true;
  try {
    const payload: Record<string, unknown> = {
      scope: "standard",
      kappa_threshold: kappaThreshold.value,
    };
    if (selectedLlmConfigId.value) payload.llm_config_id = selectedLlmConfigId.value;
    const run = await evalApi.runCalibration(projectId.value, payload);
    calibrations.value = [run, ...calibrations.value];
    ElMessage.success(t("calibrationPage.calibrateSucceeded"));
  } catch {
    ElMessage.error(t("calibrationPage.calibrateFailed"));
  } finally {
    calibrating.value = false;
  }
}

function formatMetric(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toFixed(3);
}

function candidateSourceKey(source: StandardCandidateSource): string {
  return `ux.eval.standardBank.candidateSources.${source}`;
}

watch(activeScope, () => {
  selectedReuseIds.value = [];
});

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await loadProjectData();
});

watch(projectId, () => {
  void loadProjectData();
});
</script>

<template>
  <div class="sl-stack" data-test="calibration-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :title="t('eval.standardBank.title')"
      :subtitle="t('calibrationPage.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="gold-label-create" @click="openAddLabels">
          {{ t("calibrationPage.addLabelAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <p v-if="loadError" class="sl-form-error" role="alert">{{ loadError }}</p>

    <ElTabs v-model="activeTopTab" data-test="calibration-top-tabs">
      <ElTabPane :label="t('ux.eval.standardBank.topTabBank')" name="bank">
        <div class="sl-stack" v-loading="loading">
          <div class="sl-banner sl-banner--info cal-status-strip" data-test="standard-bank-status-strip">
            <span>{{ statusStripText }}</span>
            <ElButton
              size="small"
              link
              type="primary"
              data-test="go-calibration-tab"
              @click="activeTopTab = 'calibration'"
            >
              {{ t("ux.eval.standardBank.goCalibrationTab") }}
            </ElButton>
          </div>

          <ElTabs v-model="activeScope" data-test="standard-bank-tabs">
            <ElTabPane :label="t('ux.eval.standardBank.bankSubTabStandard')" name="standard">
              <section class="sl-card sl-stack">
                <ElTable :data="standardLabels" data-test="gold-labels-table">
                  <ElTableColumn :label="t('ux.eval.standardBank.colQuery')" min-width="140">
                    <template #default="{ row }">{{ row.query ?? "—" }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('ux.eval.standardBank.colTitle')" min-width="180">
                    <template #default="{ row }">{{ row.title || row.item_id }}</template>
                  </ElTableColumn>
                  <ElTableColumn prop="grade" :label="t('ux.eval.standardBank.colGrade')" width="80" />
                  <ElTableColumn prop="source" :label="t('ux.eval.standardBank.colSource')" width="110" />
                  <ElTableColumn :label="t('calibrationPage.colVersion')" width="80">
                    <template #default="{ row }">v{{ row.version }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('ux.eval.standardBank.colActions')" width="120">
                    <template #default="{ row }">
                      <ElButton
                        size="small"
                        type="danger"
                        plain
                        :data-test="`gold-label-delete-${row.id}`"
                        @click="deleteLabel(row as EvalGoldLabel)"
                      >
                        {{ t("calibrationPage.deleteLabelAction") }}
                      </ElButton>
                    </template>
                  </ElTableColumn>
                  <template #empty>
                    <span>{{ t("ux.eval.standardBank.standardEmpty") }}</span>
                  </template>
                </ElTable>
              </section>
            </ElTabPane>

            <ElTabPane :label="t('ux.eval.standardBank.bankSubTabReuse')" name="reuse">
              <section class="sl-card sl-stack" data-test="reuse-pool-section">
                <p class="sl-field__hint">{{ t("ux.eval.standardBank.reusePoolDesc") }}</p>
                <div class="cal-filter-row">
                  <ElInput
                    v-model="reuseSearch"
                    clearable
                    :placeholder="t('ux.eval.standardBank.filterSearchPlaceholder')"
                    style="width: 220px"
                    data-test="reuse-filter-search"
                  />
                  <ElSelect
                    :placeholder="t('ux.eval.standardBank.filterAllGrades')"
                    v-model="reuseGradeFilter"
                    style="width: 120px"
                    data-test="reuse-filter-grade"
                  >
                    <ElOption :value="'all'" :label="t('ux.eval.standardBank.filterAllGrades')" />
                    <ElOption
                      v-for="grade in gradeOptions"
                      :key="grade"
                      :value="String(grade)"
                      :label="String(grade)"
                    />
                  </ElSelect>
                  <ElSelect
                    :placeholder="t('ux.eval.standardBank.filterTagsAll')"
                    v-model="reuseTagsFilter"
                    style="width: 170px"
                    data-test="reuse-filter-tags"
                  >
                    <ElOption value="all" :label="t('ux.eval.standardBank.filterTagsAll')" />
                    <ElOption value="with" :label="t('ux.eval.standardBank.filterTagsWith')" />
                    <ElOption value="without" :label="t('ux.eval.standardBank.filterTagsWithout')" />
                  </ElSelect>
                  <ElButton size="small" data-test="reuse-select-all" @click="toggleSelectAllReuse">
                    {{
                      allVisibleReuseSelected
                        ? t("ux.eval.standardBank.clearSelection")
                        : t("ux.eval.standardBank.selectAllFiltered")
                    }}
                  </ElButton>
                  <ElButton
                    size="small"
                    type="primary"
                    :disabled="selectedReuseIds.length === 0"
                    data-test="reuse-bulk-promote"
                    @click="promoteReuseSelected"
                  >
                    {{
                      t("ux.eval.standardBank.batchPromoteSelected", {
                        count: selectedReuseIds.length,
                      })
                    }}
                  </ElButton>
                </div>

                <ElTable :data="filteredReuseLabels" data-test="reuse-labels-table">
                  <ElTableColumn width="48">
                    <template #default="{ row }">
                      <input
                        type="checkbox"
                        class="cal-checkbox"
                        :checked="selectedReuseIds.includes(row.id)"
                        :data-test="`reuse-select-${row.id}`"
                        @change="toggleReuseSelection(row.id, ($event.target as HTMLInputElement).checked)"
                      />
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('ux.eval.standardBank.colQuery')" min-width="140">
                    <template #default="{ row }">{{ row.query ?? "—" }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('ux.eval.standardBank.colTitle')" min-width="160">
                    <template #default="{ row }">{{ row.title || row.item_id }}</template>
                  </ElTableColumn>
                  <ElTableColumn prop="grade" :label="t('ux.eval.standardBank.colGrade')" width="70" />
                  <ElTableColumn :label="t('ux.eval.standardBank.colSymptomTags')" min-width="130">
                    <template #default="{ row }">
                      <div class="cal-tag-list">
                        <ElTag
                          v-for="tag in row.symptom_tags ?? []"
                          :key="tag"
                          size="small"
                          type="danger"
                        >
                          {{ tag }}
                        </ElTag>
                      </div>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('ux.eval.standardBank.colUseCount')" width="90">
                    <template #default="{ row }">{{ row.use_count ?? 0 }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('ux.eval.standardBank.colActions')" width="140">
                    <template #default="{ row }">
                      <ElButton
                        size="small"
                        type="primary"
                        plain
                        :data-test="`promote-standard-${row.id}`"
                        @click="promoteToStandard(row as EvalGoldLabel)"
                      >
                        {{ t("eval.standardBank.promoteBtn") }}
                      </ElButton>
                    </template>
                  </ElTableColumn>
                  <template #empty>
                    <span>{{ t("ux.eval.standardBank.reuseEmpty") }}</span>
                  </template>
                </ElTable>
              </section>
            </ElTabPane>
          </ElTabs>
        </div>
      </ElTabPane>

      <ElTabPane :label="t('ux.eval.standardBank.topTabCalibration')" name="calibration">
        <div class="sl-stack">
          <AiCapabilityNotice
            v-if="!evalAssistEnabled"
            capability="eval_assist"
            :master-disabled="masterAiDisabled"
          />
          <p class="sl-field__hint">{{ t("ux.eval.calibration.latestHint") }}</p>
          <section class="sl-card sl-stack">
            <div class="cal-toolbar">
              <div class="cal-controls">
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("eval.standardBank.providerLabel") }}</span>
                  <ElSelect
                    v-model="selectedLlmConfigId"
                    clearable
                    :placeholder="t('eval.standardBank.providerDefault')"
                    style="width: 240px"
                    data-test="calibration-provider-select"
                  >
                    <ElOption
                      v-for="p in providers"
                      :key="p.id"
                      :value="p.id"
                      :label="`${p.name} · ${p.model}`"
                    />
                  </ElSelect>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.calibration.thresholdLabel") }}</span>
                  <ElInputNumber
                    v-model="kappaThreshold"
                    :min="0"
                    :max="1"
                    :step="0.05"
                    style="width: 150px"
                    data-test="calibration-kappa-threshold"
                  />
                </div>
              </div>
              <ElTooltip
                :content="evalAssistDisabledTip"
                :disabled="evalAssistEnabled"
                placement="top"
              >
                <span class="cal-tooltip-trigger">
                  <ElButton
                    type="primary"
                    :loading="calibrating"
                    :disabled="!projectId || !evalAssistEnabled"
                    data-test="run-calibration"
                    @click="runCalibration"
                  >
                    {{
                      calibrating
                        ? t("ux.eval.calibration.running")
                        : t("ux.eval.calibration.runAction")
                    }}
                  </ElButton>
                </span>
              </ElTooltip>
            </div>

            <div v-if="latestRun" class="sl-stack" data-test="calibration-result">
              <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
                <h3 class="sl-card__title">{{ t("ux.eval.calibration.latestTitle") }}</h3>
                <div class="sl-inline" style="flex-wrap: wrap">
                  <StatusBadge
                    :label="latestRun.passed ? t('calibrationPage.passed') : t('calibrationPage.failed')"
                    :tone="latestRun.passed ? 'success' : 'danger'"
                  />
                  <span class="sl-field__hint">{{ latestRun.model }} · {{ formatTime(latestRun.created_at) }}</span>
                  <ElTag size="small" type="info" data-test="calibration-prompt-version">
                    {{ t("calibrationPage.promptVersionLabel") }}: {{ latestRun.prompt_version ?? "—" }}
                  </ElTag>
                </div>
              </div>

              <div
                v-if="latestRun && !latestRun.passed"
                class="sl-banner sl-banner--warning sl-inline"
                style="flex-wrap: wrap"
                data-test="calibration-failed-actions"
              >
                <span>{{ t("calibrationPage.failedPromptHint") }}</span>
                <RouterLink
                  class="sl-button sl-button--secondary sl-button--sm"
                  data-test="calibration-adjust-prompt"
                  :to="{
                    path: '/eval/settings',
                    query: {
                      from: 'calibration',
                      calibration_run_id: latestRun.id,
                      focus: 'prompt',
                    },
                  }"
                >
                  {{ t("calibrationPage.adjustPromptAction") }}
                </RouterLink>
              </div>

              <div
                v-if="latestRun?.passed"
                class="sl-inline"
                style="flex-wrap: wrap"
                data-test="calibration-pass-actions"
              >
                <ElTag v-if="isLockedRun(latestRun)" size="small" type="success" data-test="calibration-locked-tag">
                  {{ t("calibrationPage.lockedTag", { version: latestRun.prompt_version ?? "—" }) }}
                </ElTag>
                <ElButton
                  v-else
                  size="small"
                  type="primary"
                  plain
                  :disabled="!canLockRun(latestRun)"
                  data-test="calibration-lock-prompt"
                  @click="openLockDialog(latestRun)"
                >
                  {{ t("calibrationPage.lockPromptAction") }}
                </ElButton>
                <span
                  v-if="!latestRun.prompt_version || latestRun.prompt_matches_current === false"
                  class="sl-field__hint"
                  data-test="calibration-lock-stale-hint"
                >
                  {{ t("calibrationPage.lockStaleHint") }}
                </span>
              </div>
              <div class="sl-grid cal-kpi-grid">
                <MetricTile
                  :label="t('calibrationPage.kpiKappa')"
                  :value="formatMetric(latestRun.kappa)"
                  tone="accent"
                  data-test="calibration-kappa"
                />
                <MetricTile
                  :label="t('calibrationPage.kpiEce')"
                  :value="formatMetric(latestRun.ece)"
                  tone="info"
                  data-test="calibration-ece"
                />
                <MetricTile
                  :label="t('calibrationPage.kpiAccuracy')"
                  :value="formatMetric(latestRun.accuracy)"
                  tone="success"
                  data-test="calibration-accuracy"
                />
                <MetricTile
                  :label="t('calibrationPage.kpiSamples')"
                  :value="latestRun.sample_count"
                  tone="neutral"
                  data-test="calibration-samples"
                />
              </div>

              <div class="sl-stack" data-test="confusion-matrix">
                <h3 class="sl-card__title">{{ t("calibrationPage.confusionTitle") }}</h3>
                <table class="sl-table">
                  <thead>
                    <tr>
                      <th>{{ t("calibrationPage.confusionExpected") }}</th>
                      <th v-for="grade in gradeRange" :key="grade">{{ grade }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="expected in gradeRange" :key="expected">
                      <th>{{ expected }}</th>
                      <td
                        v-for="predicted in gradeRange"
                        :key="predicted"
                        :data-test="`confusion-cell-${expected}-${predicted}`"
                      >
                        {{ latestRun.confusion_matrix?.[expected]?.[predicted] ?? 0 }}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div v-if="latestRun.items && latestRun.items.length > 0" class="sl-stack" data-test="calibration-items-table">
                <div class="sl-inline" style="justify-content: space-between">
                  <h3 class="sl-card__title">{{ t("eval.standardBank.itemsDetailTitle") }}</h3>
                  <ElSwitch v-model="onlyMismatch" :active-text="t('eval.standardBank.onlyMismatch')" data-test="only-mismatch-switch" />
                </div>
                <ElTable :data="calibrationItems" size="small">
                  <ElTableColumn prop="query" :label="t('eval.standardBank.colQuery')" min-width="130" />
                  <ElTableColumn prop="title" :label="t('eval.standardBank.colTitle')" min-width="160" />
                  <ElTableColumn prop="expected" :label="t('eval.standardBank.colExpected')" width="80" />
                  <ElTableColumn prop="actual" :label="t('eval.standardBank.colActual')" width="80" />
                  <ElTableColumn :label="t('eval.standardBank.colStatus')" width="90">
                    <template #default="{ row }">
                      <ElTag size="small" :type="row.correct ? 'success' : 'danger'">
                        {{ row.correct ? t("eval.standardBank.match") : t("eval.standardBank.mismatch") }}
                      </ElTag>
                    </template>
                  </ElTableColumn>
                  <ElTableColumn prop="reason" :label="t('eval.standardBank.colReason')" min-width="180" />
                </ElTable>
              </div>
            </div>
          </section>

          <div
            v-if="lockedPrompt"
            class="sl-banner sl-banner--success sl-inline"
            style="flex-wrap: wrap"
            data-test="calibration-lock-status"
          >
            <span>
              {{
                t("calibrationPage.lockStatusText", {
                  version: lockedPrompt.prompt_version,
                  model: lockedPrompt.model,
                  kappa: formatMetric(lockedPrompt.kappa),
                })
              }}
            </span>
            <RouterLink to="/eval/settings?focus=prompt">
              {{ t("calibrationPage.managePromptLink") }}
            </RouterLink>
          </div>

          <section class="sl-card sl-stack" data-test="calibration-history">
            <h3 class="sl-card__title">{{ t("ux.eval.calibration.historyTitle") }}</h3>
            <span v-if="calibrations.length === 0" class="sl-field__hint">
              {{ t("ux.eval.calibration.empty") }}
            </span>
            <ElTable v-else :data="calibrations" size="small">
              <ElTableColumn prop="model" :label="t('eval.standardBank.colModel')" min-width="140" />
              <ElTableColumn :label="t('calibrationPage.kpiKappa')" width="120">
                <template #default="{ row }">{{ formatMetric(row.kappa) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('calibrationPage.kpiEce')" width="120">
                <template #default="{ row }">{{ formatMetric(row.ece) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('calibrationPage.kpiAccuracy')" width="120">
                <template #default="{ row }">{{ formatMetric(row.accuracy) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('calibrationPage.kpiSamples')" width="100">
                <template #default="{ row }">{{ row.sample_count }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('eval.standardBank.colVerdict')" width="130">
                <template #default="{ row }">
                  <StatusBadge
                    :label="row.passed ? t('calibrationPage.passed') : t('calibrationPage.failed')"
                    :tone="row.passed ? 'success' : 'danger'"
                  />
                </template>
              </ElTableColumn>
            </ElTable>
          </section>
        </div>
      </ElTabPane>
    </ElTabs>

    <ElDialog v-model="dialogVisible" :title="t('ux.eval.standardBank.dialogTitle')" width="860px">
      <div class="sl-stack" data-test="gold-label-dialog">
        <ElTabs v-model="addTab" data-test="gold-label-add-tabs">
          <ElTabPane :label="t('ux.eval.standardBank.addTabRound')" name="round">
            <div class="sl-stack">
              <div class="cal-two-col">
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.standardBank.roundSelectLabel") }}</span>
                  <ElSelect
                    v-model="selectedPromoteRoundId"
                    filterable
                    :placeholder="t('ux.eval.standardBank.roundSelectPlaceholder')"
                    style="width: 100%"
                    data-test="promote-round-select"
                    @change="onPromoteRoundChange"
                  >
                    <ElOption v-for="r in projectRounds" :key="r.id" :value="r.id" :label="r.name" />
                  </ElSelect>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.standardBank.candidateSourceLabel") }}</span>
                  <ElSelect
                    :placeholder="t('common.ph.candidateSource')"
                    v-model="candidateFilters.source"
                    style="width: 100%"
                    data-test="candidate-filter-source"
                    @change="onCandidateFilterChange"
                  >
                    <ElOption value="all" :label="t('ux.eval.standardBank.candidateSourceAll')" />
                    <ElOption value="arbitration" :label="t('ux.eval.standardBank.candidateSources.arbitration')" />
                    <ElOption value="human_consistent" :label="t('ux.eval.standardBank.candidateSources.human_consistent')" />
                    <ElOption value="llm_high" :label="t('ux.eval.standardBank.candidateSources.llm_high')" />
                    <ElOption value="llm_low" :label="t('ux.eval.standardBank.candidateSources.llm_low')" />
                  </ElSelect>
                </div>
              </div>
              <div class="cal-three-col">
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.standardBank.candidateGradeLabel") }}</span>
                  <ElSelect
                    :placeholder="t('common.ph.grade')"
                    v-model="candidateFilters.grade"
                    style="width: 100%"
                    data-test="candidate-filter-grade"
                    @change="onCandidateFilterChange"
                  >
                    <ElOption value="all" :label="t('ux.eval.standardBank.filterAllGrades')" />
                    <ElOption
                      v-for="grade in gradeOptions"
                      :key="grade"
                      :value="String(grade)"
                      :label="String(grade)"
                    />
                  </ElSelect>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.standardBank.candidateTagsLabel") }}</span>
                  <ElSelect
                    :placeholder="t('ux.eval.standardBank.candidateTagsAll')"
                    v-model="candidateFilters.hasSymptomTags"
                    style="width: 100%"
                    data-test="candidate-filter-tags"
                    @change="onCandidateFilterChange"
                  >
                    <ElOption value="all" :label="t('ux.eval.standardBank.candidateTagsAll')" />
                    <ElOption value="with" :label="t('ux.eval.standardBank.candidateTagsWith')" />
                    <ElOption value="without" :label="t('ux.eval.standardBank.candidateTagsWithout')" />
                  </ElSelect>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.standardBank.candidateSelect") }}</span>
                  <span class="sl-field__hint" data-test="candidate-count">
                    {{
                      candidateCounts
                        ? t("ux.eval.standardBank.candidateCount", {
                            total: candidateCounts.total,
                            count: candidates.length,
                          })
                        : "—"
                    }}
                  </span>
                </div>
              </div>

              <p v-if="candidateError" class="sl-form-error" role="alert">{{ candidateError }}</p>
              <ElTable
                v-loading="candidateLoading"
                :data="candidates"
                size="small"
                max-height="340"
                data-test="candidate-table"
              >
                <ElTableColumn width="48">
                  <template #default="{ row }">
                    <input
                      type="checkbox"
                      class="cal-checkbox"
                      :checked="selectedCandidateIds.includes(row.item_row_id)"
                      :data-test="`candidate-select-${row.item_row_id}`"
                      @change="toggleCandidate(row.item_row_id, ($event.target as HTMLInputElement).checked)"
                    />
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('ux.eval.standardBank.colQuery')" min-width="120">
                  <template #default="{ row }">{{ row.query }}</template>
                </ElTableColumn>
                <ElTableColumn :label="t('ux.eval.standardBank.colTitle')" min-width="140">
                  <template #default="{ row }">{{ row.title || row.item_id }}</template>
                </ElTableColumn>
                <ElTableColumn :label="t('ux.eval.standardBank.colGrade')" width="110">
                  <template #default="{ row }">
                    <ElInputNumber
                      v-model="candidateEdits[row.item_row_id].grade"
                      size="small"
                      :min="0"
                      :max="Math.max(1, gradingLevels - 1)"
                      :data-test="`candidate-grade-${row.item_row_id}`"
                    />
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('eval.standardBank.colReason')" min-width="180">
                  <template #default="{ row }">
                    <ElInput
                      v-model="candidateEdits[row.item_row_id].rationale"
                      size="small"
                      :placeholder="t('ux.eval.standardBank.candidateReasonPlaceholder')"
                      :data-test="`candidate-reason-${row.item_row_id}`"
                    />
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('ux.eval.standardBank.candidateConfidence')" width="90">
                  <template #default="{ row }">
                    {{ row.confidence === null || row.confidence === undefined ? "—" : Number(row.confidence).toFixed(2) }}
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('ux.eval.standardBank.candidateSourceLabel')" width="120">
                  <template #default="{ row }">
                    <ElTag size="small" :type="row.candidate_source === 'arbitration' ? 'success' : 'info'">
                      {{ t(candidateSourceKey(row.candidate_source)) }}
                    </ElTag>
                  </template>
                </ElTableColumn>
                <template #empty>
                  <span>{{ t("ux.eval.standardBank.candidateEmpty") }}</span>
                </template>
              </ElTable>
            </div>
          </ElTabPane>

          <ElTabPane :label="t('ux.eval.standardBank.addTabUpload')" name="upload">
            <div class="sl-stack">
              <p class="sl-card__description">{{ t("ux.eval.standardBank.uploadHint") }}</p>
              <div>
                <ElButton size="small" @click="triggerUploadFile">
                  {{ t("eval.standardBank.addTabUpload") }}
                </ElButton>
                <input
                  ref="uploadFileInput"
                  type="file"
                  accept=".csv,.jsonl,.json,.txt"
                  style="display: none"
                  @change="onUploadFile"
                />
              </div>
              <textarea
                v-model="labelInput"
                class="sl-textarea"
                rows="7"
                :placeholder="t('calibrationPage.dialogPlaceholder')"
                data-test="gold-label-input"
              />
            </div>
          </ElTabPane>

          <ElTabPane :label="t('ux.eval.standardBank.addTabForm')" name="form">
            <div class="sl-stack">
              <p class="sl-card__description">{{ t("ux.eval.standardBank.manualHint") }}</p>
              <ElForm label-position="top">
                <div class="cal-two-col">
                  <ElFormItem :label="t('ux.eval.standardBank.manualQueryLabel')" required>
                    <ElInput v-model="structuredForm.query" data-test="manual-query" />
                  </ElFormItem>
                  <ElFormItem :label="t('ux.eval.standardBank.manualItemIdLabel')" required>
                    <ElInput
                      v-model="structuredForm.item_id"
                      data-test="manual-item-id"
                      @blur="lookupProduct"
                    />
                  </ElFormItem>
                </div>
                <div class="sl-inline" style="margin-bottom: 12px">
                  <ElButton
                    size="small"
                    :loading="lookupLoading"
                    data-test="lookup-product-metadata"
                    @click="lookupProduct"
                  >
                    {{ t("ux.eval.standardBank.lookupAction") }}
                  </ElButton>
                  <span v-if="lookupMessage" class="sl-field__hint" data-test="lookup-product-result">
                    {{ lookupMessage }}
                  </span>
                </div>
                <ElFormItem :label="t('ux.eval.standardBank.manualTitleLabel')">
                  <ElInput v-model="structuredForm.title" data-test="manual-title" />
                </ElFormItem>
                <div class="cal-two-col">
                  <ElFormItem :label="t('ux.eval.standardBank.manualCategoryLabel')">
                    <ElInput v-model="structuredForm.category" data-test="manual-category" />
                  </ElFormItem>
                  <ElFormItem :label="t('ux.eval.standardBank.manualPriceLabel')">
                    <ElInput v-model="structuredForm.price" data-test="manual-price" />
                  </ElFormItem>
                </div>
                <ElFormItem :label="t('ux.eval.standardBank.manualGradeLabel')">
                  <ElInputNumber
                    v-model="structuredForm.grade"
                    :min="0"
                    :max="Math.max(1, gradingLevels - 1)"
                    data-test="manual-grade"
                  />
                </ElFormItem>
                <ElFormItem v-if="symptomTagOptions.length > 0" :label="t('ux.eval.standardBank.manualSymptomTags')">
                  <ElSelect
                    v-model="structuredForm.symptom_tags"
                    multiple
                    collapse-tags
                    :placeholder="t('ux.eval.standardBank.manualSymptomTags')"
                    style="width: 100%"
                    data-test="manual-symptom-tags"
                  >
                    <ElOption v-for="tag in symptomTagOptions" :key="tag.key" :value="tag.key" :label="tag.label" />
                  </ElSelect>
                </ElFormItem>
                <ElFormItem :label="t('ux.eval.standardBank.manualRationaleLabel')">
                  <ElInput v-model="structuredForm.rationale" type="textarea" :rows="2" data-test="manual-rationale" />
                </ElFormItem>
              </ElForm>
            </div>
          </ElTabPane>
        </ElTabs>

        <p v-if="dialogError" class="sl-form-error" role="alert" data-test="gold-label-dialog-error">
          {{ dialogError }}
        </p>
        <div class="sl-inline">
          <ElButton
            type="primary"
            :loading="savingLabels"
            data-test="gold-label-submit"
            @click="submitLabels"
          >
            {{
              savingLabels
                ? t("calibrationPage.dialogSaving")
                : addTab === "round"
                  ? t("ux.eval.standardBank.candidateSubmit", {
                      count: selectedCandidateIds.length,
                    })
                  : t("ux.eval.standardBank.saveAction")
            }}
          </ElButton>
          <ElButton @click="dialogVisible = false">{{ t("common.cancel") }}</ElButton>
        </div>
      </div>
    </ElDialog>

    <ElDialog
      v-model="lockDialogVisible"
      :title="t('calibrationPage.lockDialogTitle')"
      width="520px"
      :close-on-click-modal="false"
      data-test="calibration-lock-dialog"
    >
      <div v-if="lockTarget" class="sl-stack">
        <p class="sl-card__description">{{ t("calibrationPage.lockDialogDesc") }}</p>
        <div class="sl-stack">
          <span>{{ t("calibrationPage.promptVersionLabel") }}: {{ lockTarget.prompt_version ?? "—" }}</span>
          <span>{{ t("eval.standardBank.colModel") }}: {{ lockTarget.model }}</span>
          <span>{{ t("calibrationPage.kpiKappa") }}: {{ formatMetric(lockTarget.kappa) }}</span>
        </div>
        <p v-if="lockError" class="sl-form-error" role="alert">{{ lockError }}</p>
      </div>
      <template #footer>
        <ElButton @click="lockDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="locking"
          data-test="calibration-lock-confirm"
          @click="confirmLockPrompt"
        >
          {{ t("calibrationPage.lockConfirmAction") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.cal-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 12px;
  flex-wrap: wrap;
}
.cal-controls {
  display: flex;
  align-items: flex-end;
  gap: 12px;
  flex-wrap: wrap;
}
.cal-tooltip-trigger {
  display: inline-flex;
}
.cal-kpi-grid {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.cal-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.cal-three-col {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.cal-status-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.cal-filter-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.cal-tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.cal-checkbox {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  cursor: pointer;
}
@media (max-width: 900px) {
  .cal-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .cal-two-col,
  .cal-three-col {
    grid-template-columns: 1fr;
  }
}
</style>
