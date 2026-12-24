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
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import {
  evalApi,
  platformApi,
  type EvalCalibrationRun,
  type EvalProject,
  type EvalGoldLabel,
  type EvalGoldLabelScope,
  type EvalRound,
  type LlmProvider,
  type SymptomTagDefinition,
} from "../../api/client";
import { useProjectStore } from "../../stores/project";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const projectStore = useProjectStore();

const projectId = computed(() => projectStore.activeProjectId);
const gradingLevels = ref(4);
const activeScope = ref<EvalGoldLabelScope>("standard");
const labels = ref<EvalGoldLabel[]>([]);
const calibrations = ref<EvalCalibrationRun[]>([]);
const providers = ref<LlmProvider[]>([]);
const projectRounds = ref<EvalRound[]>([]);
const roundItemOptions = ref<Array<{ id: string; label: string }>>([]);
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
const addTab = ref<"form" | "round" | "upload">("form");
const labelInput = ref("");
const savingLabels = ref(false);
const dialogError = ref("");
const calibrating = ref(false);
const uploadFileInput = ref<HTMLInputElement | null>(null);

const structuredForm = reactive({
  query: "",
  item_id: "",
  title: "",
  category: "",
  price: "",
  grade: 3,
  rationale: "",
  symptom_tags: [] as string[],
  from_item_row_id: "",
});

const latestRun = computed(() => calibrations.value[0] ?? null);
const lockedPrompt = computed(() => projectConfig.value?.locked_prompt ?? null);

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
    labels.value = [];
    return;
  }
  labels.value = await evalApi.listGoldLabels(projectId.value, { scope: activeScope.value });
}

async function loadProjectData() {
  if (!projectId.value) {
    labels.value = [];
    calibrations.value = [];
    gradingLevels.value = 4;
    return;
  }
  loading.value = true;
  loadError.value = "";
  try {
    const [labelList, runList, config, providerList, roundList] = await Promise.all([
      evalApi.listGoldLabels(projectId.value, { scope: activeScope.value }),
      evalApi.listCalibrations(projectId.value),
      evalApi.getProjectConfig(projectId.value).catch(() => null),
      platformApi.listLlmProviders().catch(() => [] as LlmProvider[]),
      evalApi.listProjectRounds(projectId.value).catch(() => [] as EvalRound[]),
    ]);
    labels.value = labelList;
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

async function onPromoteRoundChange(roundId: string) {
  structuredForm.from_item_row_id = "";
  roundItemOptions.value = [];
  if (!roundId) return;
  try {
    const detail = await evalApi.getRound(roundId);
    const opts: Array<{ id: string; label: string }> = [];
    for (const q of detail.queries ?? []) {
      for (const item of q.items ?? []) {
        opts.push({ id: item.id, label: `${q.text} · #${item.rank} ${item.title}` });
      }
    }
    roundItemOptions.value = opts;
  } catch {
    roundItemOptions.value = [];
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
  structuredForm.from_item_row_id = "";
  selectedPromoteRoundId.value = "";
  roundItemOptions.value = [];
  addTab.value = "form";
  dialogVisible.value = true;
}

function parseGoldLabelInput(raw: string): Array<Record<string, unknown>> {
  const text = raw.trim();
  if (!text) return [];
  if (text.startsWith("[") || text.startsWith("{")) {
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object");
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

async function submitLabels() {
  dialogError.value = "";
  if (!projectId.value) return;
  let items: Array<Record<string, unknown>> = [];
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
  } else if (addTab.value === "round") {
    if (!structuredForm.from_item_row_id.trim()) {
      dialogError.value = t("calibrationPage.importInvalid");
      return;
    }
    items = [
      {
        from_item_row_id: structuredForm.from_item_row_id.trim(),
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
    ElMessage.success(t("calibrationPage.importSucceeded", { count: result.upserted }));
    dialogVisible.value = false;
    await loadProjectData();
  } catch {
    dialogError.value = t("calibrationPage.importFailed");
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
  if (!projectId.value) return;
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

watch(activeScope, () => {
  void loadLabels();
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
      :eyebrow="t('calibrationPage.eyebrow')"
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

    <section class="sl-card sl-stack">
      <ElTabs v-model="activeScope" data-test="standard-bank-tabs">
        <ElTabPane :label="t('eval.standardBank.tabStandard')" name="standard" />
        <ElTabPane :label="t('eval.standardBank.tabReuse')" name="reuse" />
      </ElTabs>

      <ElTable v-loading="loading" :data="labels" data-test="gold-labels-table">
        <ElTableColumn :label="t('calibrationPage.colQuery')" min-width="140">
          <template #default="{ row }">{{ row.query ?? "—" }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('eval.standardBank.titleLabel')" min-width="180">
          <template #default="{ row }">{{ row.title || row.item_id }}</template>
        </ElTableColumn>
        <ElTableColumn prop="grade" :label="t('calibrationPage.colGrade')" width="80" />
        <ElTableColumn prop="source" :label="t('calibrationPage.colSource')" width="110" />
        <ElTableColumn :label="t('calibrationPage.colVersion')" width="80">
          <template #default="{ row }">v{{ row.version }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('calibrationPage.colActions')" width="190">
          <template #default="{ row }">
            <div class="sl-inline" style="gap: 6px">
              <ElButton
                v-if="!row.is_standard"
                size="small"
                type="primary"
                plain
                :data-test="`promote-standard-${row.id}`"
                @click="promoteToStandard(row as EvalGoldLabel)"
              >
                {{ t("eval.standardBank.promoteBtn") }}
              </ElButton>
              <ElButton
                size="small"
                type="danger"
                plain
                :data-test="`gold-label-delete-${row.id}`"
                @click="deleteLabel(row as EvalGoldLabel)"
              >
                {{ t("calibrationPage.deleteLabelAction") }}
              </ElButton>
            </div>
          </template>
        </ElTableColumn>
        <template #empty>
          <span>{{ t("calibrationPage.emptyLabels") }}</span>
        </template>
      </ElTable>
    </section>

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
            <span class="sl-field__label">{{ t("eval.standardBank.thresholdLabel") }}</span>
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
        <ElButton
          type="primary"
          :loading="calibrating"
          :disabled="!projectId"
          data-test="run-calibration"
          @click="runCalibration"
        >
          {{
            calibrating
              ? t("calibrationPage.calibrating")
              : t("eval.standardBank.runBtn")
          }}
        </ElButton>
      </div>

      <div v-if="latestRun" class="sl-stack" data-test="calibration-result">
        <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
          <h3 class="sl-card__title">{{ t("calibrationPage.latestTitle") }}</h3>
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
      <h3 class="sl-card__title">{{ t("calibrationPage.historyTitle") }}</h3>
      <span v-if="calibrations.length === 0" class="sl-field__hint">
        {{ t("calibrationPage.emptyCalibrations") }}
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

    <ElDialog v-model="dialogVisible" :title="t('eval.standardBank.addTitle')" width="680px">
      <div class="sl-stack" data-test="gold-label-dialog">
        <ElTabs v-model="addTab">
          <ElTabPane :label="t('eval.standardBank.addTabForm')" name="form">
            <ElForm label-position="top">
              <div class="cal-two-col">
                <ElFormItem :label="t('calibrationPage.colQuery')" required>
                  <ElInput v-model="structuredForm.query" />
                </ElFormItem>
                <ElFormItem :label="t('calibrationPage.colItem')" required>
                  <ElInput v-model="structuredForm.item_id" />
                </ElFormItem>
              </div>
              <ElFormItem :label="t('eval.standardBank.titleLabel')">
                <ElInput v-model="structuredForm.title" />
              </ElFormItem>
              <div class="cal-two-col">
                <ElFormItem :label="t('eval.standardBank.categoryLabel')">
                  <ElInput v-model="structuredForm.category" />
                </ElFormItem>
                <ElFormItem :label="t('eval.standardBank.priceLabel')">
                  <ElInput v-model="structuredForm.price" />
                </ElFormItem>
              </div>
              <ElFormItem :label="t('calibrationPage.colGrade')">
                <ElInputNumber v-model="structuredForm.grade" :min="0" :max="Math.max(1, gradingLevels - 1)" />
              </ElFormItem>
              <ElFormItem v-if="symptomTagOptions.length > 0" :label="t('eval.standardBank.symptomTagsLabel')">
                <ElSelect
                  v-model="structuredForm.symptom_tags"
                  multiple
                  collapse-tags
                  :placeholder="t('eval.standardBank.symptomTagsLabel')"
                  style="width: 100%"
                >
                  <ElOption v-for="tag in symptomTagOptions" :key="tag.key" :value="tag.key" :label="tag.label" />
                </ElSelect>
              </ElFormItem>
              <ElFormItem :label="t('eval.standardBank.rationaleLabel')">
                <ElInput v-model="structuredForm.rationale" type="textarea" :rows="2" />
              </ElFormItem>
            </ElForm>
          </ElTabPane>

          <ElTabPane :label="t('eval.standardBank.addTabRound')" name="round">
            <ElForm label-position="top">
              <ElFormItem :label="t('eval.standardBank.selectRoundLabel')" required>
                <ElSelect
                  v-model="selectedPromoteRoundId"
                  filterable
                  :placeholder="t('eval.standardBank.selectRoundPlaceholder')"
                  style="width: 100%"
                  @change="onPromoteRoundChange"
                >
                  <ElOption v-for="r in projectRounds" :key="r.id" :value="r.id" :label="r.name" />
                </ElSelect>
              </ElFormItem>
              <ElFormItem :label="t('eval.standardBank.selectItemLabel')" required>
                <ElSelect
                  v-model="structuredForm.from_item_row_id"
                  filterable
                  :disabled="!selectedPromoteRoundId"
                  :placeholder="t('eval.standardBank.selectItemPlaceholder')"
                  style="width: 100%"
                >
                  <ElOption v-for="opt in roundItemOptions" :key="opt.id" :value="opt.id" :label="opt.label" />
                </ElSelect>
              </ElFormItem>
              <ElFormItem :label="t('calibrationPage.colGrade')">
                <ElInputNumber v-model="structuredForm.grade" :min="0" :max="Math.max(1, gradingLevels - 1)" />
              </ElFormItem>
              <ElFormItem :label="t('eval.standardBank.rationaleLabel')">
                <ElInput v-model="structuredForm.rationale" type="textarea" :rows="2" />
              </ElFormItem>
            </ElForm>
          </ElTabPane>

          <ElTabPane :label="t('eval.standardBank.addTabUpload')" name="upload">
            <div class="sl-stack">
              <p class="sl-card__description">{{ t("calibrationPage.dialogHint") }}</p>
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
        </ElTabs>

        <p v-if="dialogError" class="sl-form-error" role="alert">{{ dialogError }}</p>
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
                : t("calibrationPage.dialogSubmit")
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
.cal-kpi-grid {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.cal-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
@media (max-width: 900px) {
  .cal-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
