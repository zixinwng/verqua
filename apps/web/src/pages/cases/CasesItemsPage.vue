<script setup lang="ts">
import { ElButton, ElDialog, ElInput, ElMessage, ElPagination, ElTable, ElTableColumn, ElTooltip, ElSelect, ElOption } from "element-plus";;
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute } from "vue-router";
import {
  casesApi,
  type CaseAutoDiagnoseResult,
  type CaseBatchEvalResult,
  type CaseCluster,
} from "../../api/client";
import {
  uxCasesApi,
  type UxCaseItem,
  type UxCaseListPage,
} from "../../api/ux/cases";
import AiCapabilityNotice from "../../components/AiCapabilityNotice.vue";
import LlmFallbackBanner from "../../components/LlmFallbackBanner.vue";
import { useAsyncData } from "../../composables/useAsyncData";
import { useTimeWindow } from "../../composables/useTimeWindow";
import { useProjectStore } from "../../stores/project";
import { useTenantStore } from "../../stores/tenant";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import TimeRangeFilter from "../../ui-kit/TimeRangeFilter.vue";
import type { StatusTone } from "../../ui-kit/types";
import {
  formatPercent,
  formatPv as formatPvValue,
  formatScore,
  pvSourceLabel,
} from "../../utils/casesUx";
import { formatTime } from "../../utils/format";
import { normalizeTimeWindowDays } from "../../utils/timeWindow";
import CaseDetailDialog from "./CaseDetailDialog.vue";
import CasesImportDialog from "./CasesImportDialog.vue";
import CasesTelemetryScanDialog from "./CasesTelemetryScanDialog.vue";

const { t } = useI18n();
const route = useRoute();
const projectStore = useProjectStore();
const tenantStore = useTenantStore();
const diagnosisAiEnabled = computed(() => projectStore.isAiCapabilityEnabled("diagnosis"));
const masterAiDisabled = computed(() => !projectStore.activeProjectAiCapabilities.enabled);
const diagnosisDisabledTooltip = computed(() =>
  masterAiDisabled.value
    ? t("aiCapability.disabledMasterNotice")
    : t("aiCapability.disabledNotice", { capability: t("admin.projects.form.aiDiagnosis") }),
);

const STATUSES = [
  "new",
  "triaged",
  "attributed",
  "fixing",
  "verified",
  "closed",
  "reopened",
] as const;
const SIGNAL_TYPES = ["zero_result", "low_relevance", "low_ctr", "feedback", "other"] as const;
const SEVERITIES = ["low", "medium", "high", "critical"] as const;

const WINDOW_PRESETS = [7, 14, 30, 90] as const;
const {
  days,
  presets: windowPresets,
  setDays,
  presetLabel,
  windowLabel,
} = useTimeWindow({
  initial: normalizeTimeWindowDays(route.query.days, WINDOW_PRESETS),
  presets: WINDOW_PRESETS,
});

const pageSize = 10;
const filters = reactive({
  status: typeof route.query.status === "string" ? route.query.status : "",
  cluster_id: typeof route.query.cluster_id === "string" ? route.query.cluster_id : "",
  search: "",
  signal_type: "",
  severity: "",
});
const page = ref(1);

const emptyPage: UxCaseListPage = { items: [], total: 0, limit: pageSize, offset: 0 };

const state = useAsyncData(
  () =>
    uxCasesApi.listCases({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.cluster_id.trim() ? { cluster_id: filters.cluster_id.trim() } : {}),
      ...(filters.search.trim() ? { search: filters.search.trim() } : {}),
      ...(filters.signal_type ? { signal_type: filters.signal_type } : {}),
      ...(filters.severity ? { severity: filters.severity } : {}),
      days: days.value,
      limit: pageSize,
      offset: (page.value - 1) * pageSize,
    }),
  emptyPage,
);

const rows = computed<UxCaseItem[]>(() => state.data.value.items ?? []);
const total = computed(() => state.data.value.total ?? 0);

const clustersState = useAsyncData(
  () =>
    casesApi.listClusters({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      limit: 100,
    }),
  [] as CaseCluster[],
);

const clusterTitleMap = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const c of clustersState.data.value) {
    map[c.cluster_id] = c.title;
  }
  return map;
});

let searchTimer: ReturnType<typeof setTimeout> | null = null;

function applyFilters() {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  page.value = 1;
  void state.run();
}

watch(
  () => filters.search,
  () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = null;
      page.value = 1;
      void state.run();
    }, 250);
  },
);

const selectedRows = ref<UxCaseItem[]>([]);
const selectedIds = computed(() => selectedRows.value.map((row) => row.id));
const tableRef = ref<{ clearSelection: () => void } | null>(null);
const evalEnabled = computed(() => tenantStore.isModuleEnabled("eval"));

function onSelectionChange(selection: UxCaseItem[]) {
  selectedRows.value = selection;
}

function clearSelection() {
  selectedRows.value = [];
  tableRef.value?.clearSelection();
}

async function reloadAll() {
  await Promise.all([state.run(), clustersState.run()]);
}

const addVisible = ref(false);
const addSubmitting = ref(false);
const addError = ref("");
const addForm = reactive({
  query: "",
  signal_type: "low_relevance",
  severity: "medium",
  affected_pv: "0",
  title: "",
  symptom_tags: "",
  reasons: "",
});

const detailVisible = ref(false);
const detailLoading = ref(false);
const detailError = ref("");
const selectedCase = ref<UxCaseItem | null>(null);
const organizing = ref(false);
const casesImportVisible = ref(route.query.import === "1");
const scanVisible = ref(false);
watch(
  () => route.query.import,
  (value) => {
    if (value === "1") casesImportVisible.value = true;
  },
);

const selectedIndex = computed(() => {
  if (!selectedCase.value) return -1;
  return rows.value.findIndex((row) => row.id === selectedCase.value?.id);
});

function openImportDialog() {
  casesImportVisible.value = true;
}

function openScanDialog() {
  scanVisible.value = true;
}

async function onCasesImported() {
  await reloadAll();
}

async function onScanCompleted() {
  await reloadAll();
}

async function runOrganize() {
  organizing.value = true;
  try {
    const result = await casesApi.organizeClusters({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      use_ai: true,
    });
    ElMessage.success(
      t("cases.items.organizeDone", {
        clusters: result.clusters?.length ?? 0,
      }),
    );
    await reloadAll();
  } catch {
    ElMessage.error(t("cases.items.organizeFailed"));
  } finally {
    organizing.value = false;
  }
}

const smartAddVisible = ref(false);
const smartAddSubmitting = ref(false);
const smartAddError = ref("");
const smartAddQuery = ref("");

function openSmartAddDialog() {
  smartAddQuery.value = "";
  smartAddError.value = "";
  smartAddVisible.value = true;
}

async function submitSmartAdd() {
  smartAddError.value = "";
  const query = smartAddQuery.value.trim();
  if (!query) {
    smartAddError.value = t("cases.items.queryRequired");
    return;
  }
  smartAddSubmitting.value = true;
  try {
    const result: CaseAutoDiagnoseResult = await casesApi.autoDiagnoseBadcase({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      query,
    });
    selectedCase.value = result.case;
    detailError.value = "";
    detailVisible.value = true;
    smartAddVisible.value = false;
    ElMessage.success(t("cases.items.smartAddSucceeded"));
    await reloadAll();
  } catch {
    smartAddError.value = t("cases.items.smartAddFailed");
  } finally {
    smartAddSubmitting.value = false;
  }
}

const batchAssignVisible = ref(false);
const batchAssignSubmitting = ref(false);
const batchAssignError = ref("");
const batchAssignForm = reactive({ cluster_id: "" });

const batchCloseVisible = ref(false);
const batchCloseSubmitting = ref(false);
const batchCloseError = ref("");
const batchCloseForm = reactive({ mode: "close" as "close" | "ignore", reason: "" });

const batchEvalVisible = ref(false);
const batchEvalSubmitting = ref(false);
const batchEvalError = ref("");
const batchEvalForm = reactive({ name: "" });
const batchEvalResult = ref<CaseBatchEvalResult | null>(null);

function openBatchAssign() {
  if (selectedIds.value.length === 0) return;
  batchAssignError.value = "";
  batchAssignForm.cluster_id = "";
  batchAssignVisible.value = true;
}

async function submitBatchAssign() {
  if (!batchAssignForm.cluster_id) {
    batchAssignError.value = t("cases.governance.batch.assignSelectPlaceholder");
    return;
  }
  batchAssignSubmitting.value = true;
  batchAssignError.value = "";
  try {
    const result = await casesApi.batchAssignCluster({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      case_ids: [...selectedIds.value],
      cluster_id: batchAssignForm.cluster_id,
    });
    ElMessage.success(t("cases.governance.batch.assignDone", { updated: result.updated }));
    batchAssignVisible.value = false;
    clearSelection();
    await reloadAll();
  } catch {
    batchAssignError.value = t("cases.governance.batch.assignFailed");
  } finally {
    batchAssignSubmitting.value = false;
  }
}

function openBatchClose() {
  if (selectedIds.value.length === 0) return;
  batchCloseError.value = "";
  batchCloseForm.mode = "close";
  batchCloseForm.reason = "";
  batchCloseVisible.value = true;
}

async function submitBatchClose() {
  batchCloseSubmitting.value = true;
  batchCloseError.value = "";
  try {
    const result = await casesApi.batchCloseCases({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      case_ids: [...selectedIds.value],
      mode: batchCloseForm.mode,
      ...(batchCloseForm.reason.trim() ? { reason: batchCloseForm.reason.trim() } : {}),
    });
    ElMessage.success(t("cases.governance.batch.closeDone", { updated: result.updated }));
    batchCloseVisible.value = false;
    clearSelection();
    await reloadAll();
  } catch {
    batchCloseError.value = t("cases.governance.batch.closeFailed");
  } finally {
    batchCloseSubmitting.value = false;
  }
}

function openBatchEval() {
  if (selectedIds.value.length === 0) return;
  batchEvalError.value = "";
  batchEvalResult.value = null;
  batchEvalForm.name = t("cases.governance.batch.evalDialogTitle");
  batchEvalVisible.value = true;
}

async function submitBatchEval() {
  if (!evalEnabled.value) {
    batchEvalError.value = t("cases.governance.batch.evalDisabled");
    return;
  }
  batchEvalSubmitting.value = true;
  batchEvalError.value = "";
  try {
    const result = await casesApi.batchCreateEval({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      case_ids: [...selectedIds.value],
      ...(batchEvalForm.name.trim() ? { name: batchEvalForm.name.trim() } : {}),
    });
    batchEvalResult.value = result;
    ElMessage.success(t("cases.governance.batch.evalDone", { count: result.query_count }));
    clearSelection();
    await reloadAll();
  } catch {
    batchEvalError.value = t("cases.governance.batch.evalFailed");
  } finally {
    batchEvalSubmitting.value = false;
  }
}

function formatPv(value: unknown): string {
  return formatPvValue(value);
}

function displayPv(row: UxCaseItem): number {
  if (typeof row.pv === "number" && Number.isFinite(row.pv)) return row.pv;
  return Number(row.affected_pv ?? 0);
}

function rowPvSource(row: UxCaseItem): "live" | "stored" {
  return row.pv_source === "live" ? "live" : "stored";
}

function onlineMetrics(row: UxCaseItem) {
  if (row.metrics) return row.metrics;
  const metadata = row.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const raw = (metadata as Record<string, unknown>).metrics;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      return raw as {
        known: boolean;
        ctr: number | null;
        cvr: number | null;
        zero_result_rate: number | null;
        sources: string[];
      };
    }
  }
  return null;
}

function offlineMetrics(row: UxCaseItem) {
  return row.offline_metrics ?? null;
}

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `cases.items.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "new" || status === "reopened") return "warning";
  if (status === "triaged") return "info";
  if (status === "attributed" || status === "fixing") return "accent";
  if (status === "verified") return "success";
  return "neutral";
}

function signalLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `cases.items.signals.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function severityLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `cases.items.severities.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function severityTone(value: unknown): StatusTone {
  if (value === "critical" || value === "high") return "danger";
  if (value === "medium") return "warning";
  return "info";
}

function onPageChange(next: number) {
  page.value = next;
  clearSelection();
  void state.run();
}

function openAddDialog() {
  addForm.query = "";
  addForm.signal_type = "low_relevance";
  addForm.severity = "medium";
  addForm.affected_pv = "0";
  addForm.title = "";
  addForm.symptom_tags = "";
  addForm.reasons = "";
  addError.value = "";
  addVisible.value = true;
}

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

async function submitAdd() {
  addError.value = "";
  if (!addForm.query.trim()) {
    addError.value = t("cases.items.queryRequired");
    return;
  }
  const pv = Number(addForm.affected_pv);
  const tags = splitCsv(addForm.symptom_tags);
  const reasons = splitCsv(addForm.reasons);
  const item: Record<string, unknown> = {
    query: addForm.query.trim(),
    signal_type: addForm.signal_type,
    severity: addForm.severity,
    ...(Number.isFinite(pv) && pv >= 0 ? { affected_pv: Math.floor(pv) } : {}),
    ...(addForm.title.trim() ? { title: addForm.title.trim() } : {}),
    ...(tags.length > 0 ? { symptom_tags: tags } : {}),
    ...(reasons.length > 0 ? { reasons } : {}),
  };
  addSubmitting.value = true;
  try {
    await casesApi.ingestBadcases({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      source: "manual",
      items: [item],
    });
    ElMessage.success(t("cases.items.addSucceeded"));
    addVisible.value = false;
    await state.run();
  } catch {
    addError.value = t("cases.items.addFailed");
  } finally {
    addSubmitting.value = false;
  }
}

async function loadDetail(caseId: string) {
  detailError.value = "";
  detailLoading.value = true;
  try {
    selectedCase.value = await uxCasesApi.getCase(
      caseId,
      days.value !== 7 ? { days: days.value } : {},
    );
  } catch {
    detailError.value = t("cases.items.detailLoadFailed");
  } finally {
    detailLoading.value = false;
  }
}

async function openDetail(row: unknown, _column?: unknown, event?: MouseEvent) {
  const target = event?.target as HTMLElement | null;
  if (target?.closest("input,button,a,.el-checkbox")) return;
  const item = row as UxCaseItem;
  if (!item || !item.id) return;
  selectedCase.value = item;
  detailVisible.value = true;
  await loadDetail(item.id);
}

async function onCaseDiscoveryCreated() {
  await reloadAll();
  if (detailVisible.value && selectedCase.value?.id) {
    await loadDetail(selectedCase.value.id);
  }
}

function goPrevCase() {
  if (selectedIndex.value > 0) {
    void openDetail(rows.value[selectedIndex.value - 1]);
  }
}

function goNextCase() {
  if (selectedIndex.value >= 0 && selectedIndex.value < rows.value.length - 1) {
    void openDetail(rows.value[selectedIndex.value + 1]);
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    page.value = 1;
    filters.cluster_id = "";
    clearSelection();
    void reloadAll();
  },
);

watch(days, () => {
  page.value = 1;
  clearSelection();
  void state.run();
  if (detailVisible.value && selectedCase.value?.id) {
    void loadDetail(selectedCase.value.id);
  }
});

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  if (!tenantStore.loaded) await tenantStore.load();
  void state.run();
  void clustersState.run();
});
</script>

<template>
  <div class="sl-stack" data-test="cases-items-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('cases.items.title')"
      :subtitle="t('cases.items.subtitle')"
    >
      <template #actions>
        <ElButton data-test="cases-scan-open" @click="openScanDialog">
          {{ t("cases.governance.scan.action") }}
        </ElButton>
        <ElTooltip :disabled="diagnosisAiEnabled" :content="diagnosisDisabledTooltip">
          <span>
            <ElButton
              :loading="organizing"
              :disabled="!diagnosisAiEnabled"
              data-test="cases-organize-button"
              @click="runOrganize"
            >
              {{ organizing ? t("cases.items.organizing") : t("cases.items.organizeAction") }}
            </ElButton>
          </span>
        </ElTooltip>
        <ElButton data-test="badcase-import-button" @click="openImportDialog">
          {{ t("cases.items.importAction") }}
        </ElButton>
        <ElButton data-test="badcase-add-button" @click="openAddDialog">
          {{ t("cases.items.addAction") }}
        </ElButton>
        <ElTooltip :disabled="diagnosisAiEnabled" :content="diagnosisDisabledTooltip">
          <span>
            <ElButton
              type="primary"
              :disabled="!diagnosisAiEnabled"
              data-test="badcase-smart-add-button"
              @click="openSmartAddDialog"
            >
              {{ t("cases.items.smartAddAction") }}
            </ElButton>
          </span>
        </ElTooltip>
      </template>
    </PageHeader>
    <AiCapabilityNotice
      v-if="!diagnosisAiEnabled"
      capability="diagnosis"
      :master-disabled="masterAiDisabled"
    />

    <section class="sl-card sl-inline sl-wrap-end">
      <label class="sl-field" style="min-width: 210px">
        <span class="sl-field__label">{{ t("cases.items.colQuery") }}</span>
        <ElInput
          v-model="filters.search"
          clearable
          :placeholder="t('cases.items.searchPlaceholder')"
          data-test="cases-item-search"
          @keyup.enter="applyFilters"
          @clear="applyFilters"
        />
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.items.filterStatus") }}</span>
        <ElSelect
          v-model="filters.status"
          data-test="cases-item-status-filter"
          @change="applyFilters"
          size="small"
          :empty-values="[undefined, null]"
          :placeholder="t('cases.items.allStatuses')"
        >
          <ElOption value="" :label="t('cases.items.allStatuses')" />
          <ElOption v-for="status in STATUSES" :key="status" :value="status" :label="statusLabel(status)" />
        </ElSelect>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.items.filterSignal") }}</span>
        <ElSelect
          v-model="filters.signal_type"
          data-test="cases-item-signal-filter"
          @change="applyFilters"
          size="small"
          :empty-values="[undefined, null]"
          :placeholder="t('cases.items.allSignals')"
        >
          <ElOption value="" :label="t('cases.items.allSignals')" />
          <ElOption v-for="signal in SIGNAL_TYPES" :key="signal" :value="signal" :label="signalLabel(signal)" />
        </ElSelect>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.items.filterSeverity") }}</span>
        <ElSelect
          v-model="filters.severity"
          data-test="cases-item-severity-filter"
          @change="applyFilters"
          size="small"
          :empty-values="[undefined, null]"
          :placeholder="t('cases.items.allSeverities')"
        >
          <ElOption value="" :label="t('cases.items.allSeverities')" />
          <ElOption v-for="severity in SEVERITIES" :key="severity" :value="severity" :label="severityLabel(severity)" />
        </ElSelect>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.items.filterCluster") }}</span>
        <ElSelect
          v-model="filters.cluster_id"
          data-test="cases-item-cluster-filter"
          @change="applyFilters"
          size="small"
          :empty-values="[undefined, null]"
          :placeholder="t('cases.items.allClusters')"
        >
          <ElOption value="" :label="t('cases.items.allClusters')" />
          <ElOption v-for="cluster in clustersState.data.value" :key="cluster.cluster_id" :value="cluster.cluster_id" :label="cluster.title" />
        </ElSelect>
      </label>
      <div class="sl-inline sl-wrap items-window-meta" data-test="cases-items-window-meta">
        <TimeRangeFilter
          :model-value="days"
          :presets="windowPresets"
          :format-preset="presetLabel"
          :format-window="windowLabel"
          :aria-label="t('ux.cases.items.windowAria')"
          size="sm"
          test-id="cases-items-window"
          @update:model-value="setDays"
        />
      </div>
    </section>

    <section
      v-if="selectedIds.length > 0"
      class="sl-card sl-inline sl-wrap"
      data-test="cases-batch-toolbar"
      style="align-items: center; justify-content: space-between"
    >
      <span class="sl-field__label">
        {{ t("cases.governance.batch.selected", { count: selectedIds.length }) }}
      </span>
      <div class="sl-inline sl-wrap">
        <ElButton size="small" data-test="cases-batch-assign" @click="openBatchAssign">
          {{ t("cases.governance.batch.assign") }}
        </ElButton>
        <ElButton size="small" data-test="cases-batch-close" @click="openBatchClose">
          {{ t("cases.governance.batch.close") }}
        </ElButton>
        <ElButton
          size="small"
          data-test="cases-batch-eval"
          :disabled="!evalEnabled"
          :title="!evalEnabled ? t('cases.governance.batch.evalDisabled') : undefined"
          @click="openBatchEval"
        >
          {{ t("cases.governance.batch.eval") }}
        </ElButton>
      </div>
    </section>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('cases.items.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <template v-else>
      <div class="cases-table-scroll">
        <ElTable
          ref="tableRef"
          :data="rows"
          v-loading="state.loading.value"
          row-key="id"
          :empty-text="t('common.empty')"
          data-test="cases-items-table"
          style="width: 100%"
          @selection-change="onSelectionChange"
          @row-click="openDetail"
        >
          <ElTableColumn type="selection" width="48" fixed="left" />
          <ElTableColumn :label="t('cases.items.colQuery')" min-width="200" fixed="left">
            <template #default="{ row }">
              <div class="sl-stack" style="gap: 2px">
                <strong>{{ row.query }}</strong>
                <span v-if="row.title && row.title !== row.query" class="sl-field__hint">
                  {{ row.title }}
                </span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.items.colSignal')" width="104">
            <template #default="{ row }">{{ signalLabel(row.signal_type) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.items.colSeverity')" width="96">
            <template #default="{ row }">
              <StatusBadge
                :label="severityLabel(row.severity)"
                :tone="severityTone(row.severity)"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn
            :label="t('ux.cases.items.colPv')"
            min-width="132"
          >
            <template #default="{ row }">
              <div class="sl-inline" style="gap: 6px; align-items: center">
                <strong>{{ formatPv(displayPv(row as UxCaseItem)) }}</strong>
                <span
                  v-if="rowPvSource(row as UxCaseItem) === 'stored'"
                  class="sl-window-badge sl-window-badge--snapshot"
                  :data-test="`case-pv-source-${row.id}`"
                >
                  {{ pvSourceLabel(t, rowPvSource(row as UxCaseItem)) }}
                </span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.cases.items.colCtr')" width="96">
            <template #default="{ row }">
              <span :data-test="`case-ctr-${row.id}`">
                {{ onlineMetrics(row as UxCaseItem)?.known ? formatPercent(onlineMetrics(row as UxCaseItem)?.ctr) : "—" }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.cases.items.colCvr')" width="96">
            <template #default="{ row }">
              <span :data-test="`case-cvr-${row.id}`">
                {{ onlineMetrics(row as UxCaseItem)?.known ? formatPercent(onlineMetrics(row as UxCaseItem)?.cvr) : "—" }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.cases.items.colZeroRate')" width="112">
            <template #default="{ row }">
              <span :data-test="`case-zero-rate-${row.id}`">
                {{ onlineMetrics(row as UxCaseItem)?.known ? formatPercent(onlineMetrics(row as UxCaseItem)?.zero_result_rate) : "—" }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.cases.items.colNdcg')" width="104">
            <template #default="{ row }">
              <span :data-test="`case-ndcg-${row.id}`">
                {{ offlineMetrics(row as UxCaseItem)?.known ? formatScore(offlineMetrics(row as UxCaseItem)?.ndcg) : "—" }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.cases.items.colTopk')" width="110">
            <template #default="{ row }">
              <span :data-test="`case-topk-${row.id}`">
                {{ offlineMetrics(row as UxCaseItem)?.known ? formatScore(offlineMetrics(row as UxCaseItem)?.topk_avg_score) : "—" }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.cases.items.colLowScore')" width="104">
            <template #default="{ row }">
              <span :data-test="`case-low-score-${row.id}`">
                {{ offlineMetrics(row as UxCaseItem)?.known && offlineMetrics(row as UxCaseItem)?.low_score_count !== null ? offlineMetrics(row as UxCaseItem)?.low_score_count : "—" }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.items.colCluster')" min-width="170">
            <template #default="{ row }">
              <RouterLink
                v-if="row.cluster_id"
                class="sl-link"
                :to="`/cases/clusters/${row.cluster_id}`"
                @click.stop
              >
                {{ clusterTitleMap[row.cluster_id] ?? row.cluster_id }}
              </RouterLink>
              <span v-else class="sl-field__hint">—</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.items.colStatus')" width="104">
            <template #default="{ row }">
              <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.items.colCreatedAt')" width="166">
            <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.items.colActions')" width="104" fixed="right">
            <template #default="{ row }">
              <ElButton
                size="small"
                :data-test="`case-detail-${row.id}`"
                @click.stop="openDetail(row)"
              >
                {{ t("cases.items.viewDetail") }}
              </ElButton>
            </template>
          </ElTableColumn>
        </ElTable>
      </div>

      <ElPagination
        v-if="rows.length > 0 || page > 1"
        :current-page="page"
        :page-size="pageSize"
        :total="total"
        layout="prev, pager, next"
        data-test="cases-item-pagination"
        @current-change="onPageChange"
      />
    </template>

    <ElDialog
      v-model="addVisible"
      :title="t('cases.items.addTitle')"
      width="560px"
      align-center
      :close-on-click-modal="false"
      data-test="badcase-add-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.items.formQuery") }}</span>
          <ElInput
            v-model="addForm.query"
            :placeholder="t('cases.items.formQueryPlaceholder')"
            data-test="badcase-form-query"
          />
        </label>
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("cases.items.formSignal") }}</span>
            <ElSelect
              v-model="addForm.signal_type"
              data-test="badcase-form-signal"
              :placeholder="t('cases.items.formSignal')"
            >
              <ElOption v-for="signal in SIGNAL_TYPES" :key="signal" :value="signal" :label="signalLabel(signal)" />
            </ElSelect>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("cases.items.formSeverity") }}</span>
            <ElSelect
              v-model="addForm.severity"
              data-test="badcase-form-severity"
              :placeholder="t('cases.items.formSeverity')"
            >
              <ElOption v-for="severity in SEVERITIES" :key="severity" :value="severity" :label="severityLabel(severity)" />
            </ElSelect>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("cases.items.formPv") }}</span>
            <ElInput v-model="addForm.affected_pv" type="number" data-test="badcase-form-pv" />
          </label>
        </div>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.items.formTitle") }}</span>
          <ElInput
            v-model="addForm.title"
            :placeholder="t('cases.items.formTitlePlaceholder')"
            data-test="badcase-form-title"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.items.formSymptomTags") }}</span>
          <ElInput
            v-model="addForm.symptom_tags"
            :placeholder="t('cases.items.formSymptomTagsPlaceholder')"
            data-test="badcase-form-tags"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.items.formReasons") }}</span>
          <ElInput
            v-model="addForm.reasons"
            :placeholder="t('cases.items.formReasonsPlaceholder')"
            data-test="badcase-form-reasons"
          />
        </label>
        <p v-if="addError" class="sl-form-error" role="alert" data-test="badcase-form-error">
          {{ addError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="addVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="addSubmitting"
          data-test="badcase-form-submit"
          @click="submitAdd"
        >
          {{ addSubmitting ? t("cases.items.submitting") : t("common.submit") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="smartAddVisible"
      :title="t('cases.items.smartAddTitle')"
      width="520px"
      align-center
      :close-on-click-modal="false"
      data-test="smart-add-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">{{ t("cases.items.smartAddHint") }}</p>
        <LlmFallbackBanner />
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.items.formQuery") }}</span>
          <ElInput
            v-model="smartAddQuery"
            :placeholder="t('cases.items.formQueryPlaceholder')"
            data-test="smart-add-query"
            @keyup.enter="submitSmartAdd"
          />
        </label>
        <p v-if="smartAddError" class="sl-form-error" role="alert" data-test="smart-add-error">
          {{ smartAddError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="smartAddVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElTooltip :disabled="diagnosisAiEnabled" :content="diagnosisDisabledTooltip">
          <span style="display: inline-flex; margin-left: 12px">
            <ElButton
              type="primary"
              :loading="smartAddSubmitting"
              :disabled="!diagnosisAiEnabled"
              data-test="smart-add-submit"
              @click="submitSmartAdd"
            >
              {{
                smartAddSubmitting
                  ? t("cases.items.smartAddSubmitting")
                  : t("cases.items.smartAddSubmit")
              }}
            </ElButton>
          </span>
        </ElTooltip>
      </template>
    </ElDialog>

    <ElDialog
      v-model="batchAssignVisible"
      :title="t('cases.governance.batch.assignDialogTitle')"
      width="500px"
      align-center
      :close-on-click-modal="false"
      data-test="cases-batch-assign-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.batch.assignClusterLabel") }}</span>
          <ElSelect
            v-model="batchAssignForm.cluster_id"
            data-test="cases-batch-assign-cluster"
            :empty-values="[undefined, null]"
            :placeholder="t('cases.governance.batch.assignSelectPlaceholder')"
          >
            <ElOption value="" :label="t('cases.governance.batch.assignSelectPlaceholder')" />
            <ElOption v-for="cluster in clustersState.data.value.filter((item) => item.status !== 'closed')" :key="cluster.cluster_id" :value="cluster.cluster_id" :label="cluster.title" />
          </ElSelect>
        </label>
        <p v-if="batchAssignError" class="sl-form-error" role="alert">
          {{ batchAssignError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="batchAssignVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="batchAssignSubmitting"
          data-test="cases-batch-assign-confirm"
          @click="submitBatchAssign"
        >
          {{ t("cases.governance.batch.assignConfirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="batchCloseVisible"
      :title="t('cases.governance.batch.closeDialogTitle')"
      width="500px"
      align-center
      :close-on-click-modal="false"
      data-test="cases-batch-close-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.batch.closeModeLabel") }}</span>
          <ElSelect
            v-model="batchCloseForm.mode"
            data-test="cases-batch-close-mode"
            :placeholder="t('cases.governance.batch.closeModeLabel')"
          >
            <ElOption value="close" :label="t('cases.governance.batch.closeModeClose')" />
            <ElOption value="ignore" :label="t('cases.governance.batch.closeModeIgnore')" />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.batch.closeReasonLabel") }}</span>
          <ElInput
            v-model="batchCloseForm.reason"
            :placeholder="t('cases.governance.batch.closeReasonPlaceholder')"
            data-test="cases-batch-close-reason"
          />
        </label>
        <p v-if="batchCloseError" class="sl-form-error" role="alert">
          {{ batchCloseError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="batchCloseVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="batchCloseSubmitting"
          data-test="cases-batch-close-confirm"
          @click="submitBatchClose"
        >
          {{ t("cases.governance.batch.closeConfirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="batchEvalVisible"
      :title="t('cases.governance.batch.evalDialogTitle')"
      width="500px"
      align-center
      :close-on-click-modal="false"
      data-test="cases-batch-eval-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.batch.evalNameLabel") }}</span>
          <ElInput
            v-model="batchEvalForm.name"
            :placeholder="t('cases.governance.batch.evalNamePlaceholder')"
            data-test="cases-batch-eval-name"
          />
        </label>
        <p v-if="batchEvalError" class="sl-form-error" role="alert">
          {{ batchEvalError }}
        </p>
        <div v-if="batchEvalResult" class="sl-banner sl-banner--success" data-test="cases-batch-eval-result">
          {{ t("cases.governance.batch.evalDone", { count: batchEvalResult.query_count }) }}
          <RouterLink
            v-if="evalEnabled"
            class="sl-link"
            :to="`/eval/rounds/${batchEvalResult.round_id}`"
          >
            {{ t("cases.governance.batch.evalResultLink") }}
          </RouterLink>
        </div>
      </div>
      <template #footer>
        <ElButton @click="batchEvalVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="batchEvalSubmitting"
          :disabled="!evalEnabled"
          data-test="cases-batch-eval-confirm"
          @click="submitBatchEval"
        >
          {{ t("cases.governance.batch.evalConfirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <CaseDetailDialog
      v-model="detailVisible"
      :item="selectedCase"
      :loading="detailLoading"
      :error="detailError"
      :cluster-title-map="clusterTitleMap"
      :days="days"
      :project-id="projectStore.activeProjectId || undefined"
      :has-prev="selectedIndex > 0"
      :has-next="selectedIndex >= 0 && selectedIndex < rows.length - 1"
      @update:days="setDays"
      @created="onCaseDiscoveryCreated"
      @prev="goPrevCase"
      @next="goNextCase"
    />

    <CasesImportDialog
      v-model="casesImportVisible"
      :project-id="projectStore.activeProjectId || undefined"
      @imported="onCasesImported"
    />

    <CasesTelemetryScanDialog
      v-model="scanVisible"
      :project-id="projectStore.activeProjectId || undefined"
      @completed="onScanCompleted"
    />
  </div>
</template>

<style scoped>
.sl-wrap-end {
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
}
.cases-table-scroll {
  width: 100%;
}
.items-window-meta {
  align-items: center;
  gap: 8px;
}
.sl-wrap {
  flex-wrap: wrap;
  gap: 8px;
}
</style>
