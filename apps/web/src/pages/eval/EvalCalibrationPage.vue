<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElMessage,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  evalApi,
  type EvalCalibrationRun,
  type EvalGoldLabel,
  type EvalProject,
} from "../../api/client";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();

const projects = ref<EvalProject[]>([]);
const projectId = ref("");
const labels = ref<EvalGoldLabel[]>([]);
const calibrations = ref<EvalCalibrationRun[]>([]);
const loading = ref(false);
const loadError = ref("");

const dialogVisible = ref(false);
const labelInput = ref("");
const savingLabels = ref(false);
const dialogError = ref("");
const calibrating = ref(false);

const latestRun = computed(() => calibrations.value[0] ?? null);
const gradeRange = computed(() => {
  const run = latestRun.value;
  const levels =
    typeof run?.metadata?.levels === "number"
      ? (run.metadata.levels as number)
      : projects.value.find((project) => project.id === projectId.value)?.grading_levels ?? 4;
  return Array.from({ length: levels }, (_, index) => index);
});

async function loadProjects() {
  try {
    projects.value = await evalApi.listProjects();
    if (!projectId.value && projects.value.length > 0) {
      projectId.value = projects.value[0]!.id;
    }
  } catch {
    loadError.value = t("calibrationPage.loadFailed");
  }
}

async function loadProjectData() {
  if (!projectId.value) {
    labels.value = [];
    calibrations.value = [];
    return;
  }
  loading.value = true;
  loadError.value = "";
  try {
    const [labelList, runList] = await Promise.all([
      evalApi.listGoldLabels(projectId.value),
      evalApi.listCalibrations(projectId.value),
    ]);
    labels.value = labelList;
    calibrations.value = runList;
  } catch {
    loadError.value = t("calibrationPage.loadFailed");
  } finally {
    loading.value = false;
  }
}

function openAddLabels() {
  labelInput.value = "";
  dialogError.value = "";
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
      const [query, itemId, gradeRaw] = line.split(",").map((part) => part.trim());
      return {
        query,
        item_id: itemId,
        grade: Number(gradeRaw),
      };
    })
    .filter((entry) => Boolean(entry.query) && Boolean(entry.item_id) && Number.isInteger(entry.grade));
}

async function submitLabels() {
  dialogError.value = "";
  if (!projectId.value) return;
  let items: Array<Record<string, unknown>>;
  try {
    items = parseGoldLabelInput(labelInput.value);
  } catch {
    dialogError.value = t("calibrationPage.importInvalid");
    return;
  }
  if (items.length === 0) {
    dialogError.value = t("calibrationPage.importInvalid");
    return;
  }
  savingLabels.value = true;
  try {
    const result = await evalApi.upsertGoldLabels(projectId.value, { items });
    ElMessage.success(
      t("calibrationPage.importSucceeded", { count: result.upserted }),
    );
    dialogVisible.value = false;
    await loadProjectData();
  } catch {
    dialogError.value = t("calibrationPage.importFailed");
  } finally {
    savingLabels.value = false;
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
    const run = await evalApi.runCalibration(projectId.value, {});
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

onMounted(async () => {
  await loadProjects();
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
      :title="t('calibrationPage.title')"
      :subtitle="t('calibrationPage.subtitle')"
    />

    <section class="sl-card sl-stack">
      <label class="sl-field">
        <span class="sl-field__label">{{ t("calibrationPage.projectLabel") }}</span>
        <select v-model="projectId" class="sl-select" data-test="calibration-project">
          <option value="">{{ t("calibrationPage.projectPlaceholder") }}</option>
          <option v-for="project in projects" :key="project.id" :value="project.id">
            {{ project.name }}
          </option>
        </select>
      </label>
      <p v-if="loadError" class="sl-form-error" role="alert">{{ loadError }}</p>
    </section>

    <section class="sl-card sl-stack">
      <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
        <h2 class="sl-card__title">{{ t("calibrationPage.goldTitle") }}</h2>
        <div class="sl-inline">
          <ElButton data-test="gold-label-create" @click="openAddLabels">
            {{ t("calibrationPage.addLabelAction") }}
          </ElButton>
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
                : t("calibrationPage.calibrateAction")
            }}
          </ElButton>
        </div>
      </div>

      <ElTable v-loading="loading" :data="labels" data-test="gold-labels-table">
        <ElTableColumn :label="t('calibrationPage.colQuery')" min-width="160">
          <template #default="{ row }">{{ row.query ?? "—" }}</template>
        </ElTableColumn>
        <ElTableColumn prop="item_id" :label="t('calibrationPage.colItem')" min-width="130" />
        <ElTableColumn prop="grade" :label="t('calibrationPage.colGrade')" width="100" />
        <ElTableColumn prop="source" :label="t('calibrationPage.colSource')" width="110" />
        <ElTableColumn :label="t('calibrationPage.colVersion')" width="90">
          <template #default="{ row }">v{{ row.version }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('calibrationPage.colActions')" width="110">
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
          <span>{{ t("calibrationPage.emptyLabels") }}</span>
        </template>
      </ElTable>

      <div v-if="latestRun" class="sl-stack" data-test="calibration-result">
        <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
          <h3 class="sl-card__title">{{ t("calibrationPage.latestTitle") }}</h3>
          <div class="sl-inline">
            <StatusBadge
              :label="latestRun.passed ? t('calibrationPage.passed') : t('calibrationPage.failed')"
              :tone="latestRun.passed ? 'success' : 'danger'"
            />
            <span class="sl-field__hint">{{ latestRun.model }} · {{ formatTime(latestRun.created_at) }}</span>
          </div>
        </div>
        <div class="sl-grid" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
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
      </div>

      <div class="sl-stack" data-test="calibration-history">
        <h3 class="sl-card__title">{{ t("calibrationPage.historyTitle") }}</h3>
        <span v-if="calibrations.length === 0" class="sl-field__hint">
          {{ t("calibrationPage.emptyCalibrations") }}
        </span>
        <ElTable v-else :data="calibrations" size="small">
          <ElTableColumn prop="model" label="Model" min-width="140" />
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
          <ElTableColumn :label="t('calibrationPage.colActions')" width="130">
            <template #default="{ row }">
              <StatusBadge
                :label="row.passed ? t('calibrationPage.passed') : t('calibrationPage.failed')"
                :tone="row.passed ? 'success' : 'danger'"
              />
            </template>
          </ElTableColumn>
        </ElTable>
      </div>
    </section>

    <ElDialog v-model="dialogVisible" :title="t('calibrationPage.dialogTitle')" width="640px">
      <div class="sl-stack" data-test="gold-label-dialog">
        <p class="sl-card__description">{{ t("calibrationPage.dialogHint") }}</p>
        <textarea
          v-model="labelInput"
          class="sl-textarea"
          rows="8"
          :placeholder="t('calibrationPage.dialogPlaceholder')"
          data-test="gold-label-input"
        />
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
  </div>
</template>
