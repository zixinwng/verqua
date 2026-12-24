<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElDrawer,
  ElInput,
  ElMessage,
  ElPagination,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import {
  casesApi,
  type CaseAutoDiagnoseResult,
  type CaseCluster,
  type CaseItem,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";
import CasesStageNav from "./CasesStageNav.vue";
import CasesImportDialog from "./CasesImportDialog.vue";

const { t } = useI18n();
const route = useRoute();
const projectStore = useProjectStore();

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

const pageSize = 10;
const filters = reactive({
  status: typeof route.query.status === "string" ? route.query.status : "",
  cluster_id: typeof route.query.cluster_id === "string" ? route.query.cluster_id : "",
});
const page = ref(1);

const state = useAsyncData(
  () =>
    casesApi.listCases({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.cluster_id.trim() ? { cluster_id: filters.cluster_id.trim() } : {}),
      limit: pageSize,
      offset: (page.value - 1) * pageSize,
    }),
  [] as CaseItem[],
);

const clustersState = useAsyncData(
  () =>
    casesApi.listClusters({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      limit: 100,
    }),
  [] as CaseCluster[],
);

const total = computed(() => {
  const count = state.data.value.length;
  return (page.value - 1) * pageSize + count + (count === pageSize ? pageSize : 0);
});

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

const drawerVisible = ref(false);
const detailLoading = ref(false);
const detailError = ref("");
const selectedCase = ref<CaseItem | null>(null);
const casesImportVisible = ref(route.query.import === "1");
watch(
  () => route.query.import,
  (value) => {
    if (value === "1") casesImportVisible.value = true;
  },
);

function openImportDialog() {
  casesImportVisible.value = true;
}

async function onCasesImported() {
  await Promise.all([state.run(), clustersState.run()]);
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
      ...(projectStore.activeProjectId
        ? { project_id: projectStore.activeProjectId }
        : {}),
      query,
    });
    selectedCase.value = result.case;
    detailError.value = "";
    drawerVisible.value = true;
    smartAddVisible.value = false;
    ElMessage.success(t("cases.items.smartAddSucceeded"));
    await Promise.all([state.run(), clustersState.run()]);
  } catch {
    smartAddError.value = t("cases.items.smartAddFailed");
  } finally {
    smartAddSubmitting.value = false;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

interface SnapshotDisplayRow {
  rank: string;
  title: string;
  itemId: string;
  score: string;
  category: string;
  price: string;
  tags: string;
}

const snapshotRows = computed<SnapshotDisplayRow[]>(() => {
  const items = selectedCase.value?.snapshot_items ?? [];
  return items.map((entry, index) => {
    const record = asRecord(entry);
    const rank =
      typeof record.rank === "number" || typeof record.rank === "string"
        ? String(record.rank)
        : String(index + 1);
    const itemId =
      typeof record.item_id === "string"
        ? record.item_id
        : typeof record.product_id === "string"
          ? record.product_id
          : "—";
    const title =
      typeof record.title === "string" && record.title.trim()
        ? record.title
        : itemId;
    const grade =
      typeof record.grade === "number" ? String(record.grade) : "";
    const score =
      typeof record.score === "number" ? record.score.toFixed(2) : "";
    return {
      rank,
      title,
      itemId,
      score: grade || score || "—",
      category: typeof record.category === "string" ? record.category || "—" : "—",
      price: typeof record.price === "number" ? String(record.price) : "—",
      tags: asStringArray(record.symptom_tags).join(", ") || "—",
    };
  });
});

const diagnosisMetrics = computed<{
  known: boolean;
  pv: string;
  clicks: string;
  conversions: string;
  ctr: string;
  cvr: string;
  zeroResultRate: string;
  sources: string;
  updatedAt: string;
  window: string;
  reason: string;
} | null>(() => {
  const metadata = asRecord(selectedCase.value?.metadata);
  const metrics = metadata.metrics;
  if (!metrics || typeof metrics !== "object" || Array.isArray(metrics)) return null;
  const record = asRecord(metrics);
  const known = record.known === true;
  const percent = (value: unknown): string =>
    typeof value === "number" && Number.isFinite(value)
      ? `${(value * 100).toFixed(2)}%`
      : "—";
  const numberValue = (value: unknown): string =>
    typeof value === "number" && Number.isFinite(value) ? String(value) : "—";
  const windowRecord = asRecord(record.window);
  return {
    known,
    pv: numberValue(record.pv),
    clicks: numberValue(record.clicks),
    conversions: numberValue(record.conversions),
    ctr: percent(record.ctr),
    cvr: percent(record.cvr),
    zeroResultRate: percent(record.zero_result_rate),
    sources: asStringArray(record.sources).join(", ") || "—",
    updatedAt:
      typeof record.updated_at === "string" && record.updated_at
        ? formatTime(record.updated_at)
        : "—",
    window:
      typeof windowRecord.from === "string" && typeof windowRecord.to === "string"
        ? `${formatTime(windowRecord.from)} ~ ${formatTime(windowRecord.to)}`
        : "—",
    reason: typeof record.reason === "string" ? record.reason : "",
  };
});

const diagnosisContext = computed<Array<{ labelKey: string; value: string }>>(() => {
  const metadata = asRecord(selectedCase.value?.metadata);
  const context = asRecord(metadata.diagnosis_context);
  if (Object.keys(context).length === 0) return [];
  const rows: Array<{ labelKey: string; value: string }> = [];
  if (typeof context.effective_query === "string" && context.effective_query) {
    rows.push({
      labelKey: "cases.items.contextEffectiveQuery",
      value: context.effective_query,
    });
  }
  if (Array.isArray(context.expanded_queries) && context.expanded_queries.length > 0) {
    rows.push({
      labelKey: "cases.items.contextExpandedQueries",
      value: context.expanded_queries.filter((v): v is string => typeof v === "string").join(", "),
    });
  }
  const connector = asRecord(context.connector);
  if (typeof connector.name === "string" || typeof connector.type === "string") {
    rows.push({
      labelKey: "cases.items.contextConnector",
      value: [connector.name, connector.type]
        .filter((v): v is string => typeof v === "string" && v.length > 0)
        .join(" · ") || "—",
    });
  }
  if (typeof context.ruleset_version === "string" && context.ruleset_version) {
    rows.push({
      labelKey: "cases.items.contextRuleset",
      value: context.ruleset_version,
    });
  }
  if (Array.isArray(context.matched_rules) && context.matched_rules.length > 0) {
    rows.push({
      labelKey: "cases.items.contextMatchedRules",
      value: String(context.matched_rules.length),
    });
  }
  if (typeof context.result_count === "number") {
    rows.push({
      labelKey: "cases.items.contextResultCount",
      value: String(context.result_count),
    });
  }
  if (typeof metadata.analysis_source === "string") {
    rows.push({
      labelKey: "cases.items.contextAnalysisSource",
      value: metadata.analysis_source,
    });
  }
  return rows;
});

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
  if (status === "closed") return "neutral";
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

function applyFilters() {
  page.value = 1;
  void state.run();
}

function onPageChange(next: number) {
  page.value = next;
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

async function openDetail(row: unknown) {
  const item = row as CaseItem;
  if (!item || !item.id) return;
  selectedCase.value = item;
  drawerVisible.value = true;
  detailError.value = "";
  detailLoading.value = true;
  try {
    selectedCase.value = await casesApi.getCase(item.id);
  } catch {
    detailError.value = t("cases.items.detailLoadFailed");
  } finally {
    detailLoading.value = false;
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    page.value = 1;
    filters.cluster_id = "";
    void Promise.all([state.run(), clustersState.run()]);
  },
);

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  void state.run();
  void clustersState.run();
});
</script>

<template>
  <div class="sl-stack" data-test="cases-items-page">
    <PageHeader
      :eyebrow="t('cases.items.eyebrow')"
      :title="t('cases.items.title')"
      :subtitle="t('cases.items.subtitle')"
    >
      <template #actions>
        <ElButton
          type="primary"
          data-test="badcase-smart-add-button"
          @click="openSmartAddDialog"
        >
          {{ t("cases.items.smartAddAction") }}
        </ElButton>
        <ElButton data-test="badcase-add-button" @click="openAddDialog">
          {{ t("cases.items.addAction") }}
        </ElButton>
        <ElButton data-test="badcase-import-button" @click="openImportDialog">
          {{ t("cases.items.importAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <CasesStageNav stage="discover" />

    <section class="sl-card sl-inline" style="flex-wrap: wrap; align-items: flex-end">
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.items.filterStatus") }}</span>
        <select
          v-model="filters.status"
          class="sl-select"
          data-test="cases-item-status-filter"
          @change="applyFilters"
        >
          <option value="">{{ t("cases.items.allStatuses") }}</option>
          <option v-for="status in STATUSES" :key="status" :value="status">
            {{ statusLabel(status) }}
          </option>
        </select>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.items.filterCluster") }}</span>
        <select
          v-model="filters.cluster_id"
          class="sl-select"
          data-test="cases-item-cluster-filter"
          @change="applyFilters"
        >
          <option value="">{{ t("cases.items.allClusters") }}</option>
          <option
            v-for="cluster in clustersState.data.value"
            :key="cluster.cluster_id"
            :value="cluster.cluster_id"
          >
            {{ cluster.title }} ({{ cluster.cluster_id }})
          </option>
        </select>
      </label>
      <span class="sl-field__hint" data-test="cases-item-page-info">
        {{ t("cases.items.pageInfo", { page }) }}
      </span>
    </section>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('cases.items.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <template v-else>
      <ElTable
        :data="state.data.value"
        v-loading="state.loading.value"
        row-key="id"
        :empty-text="t('common.empty')"
        data-test="cases-items-table"
        style="width: 100%"
        @row-click="openDetail"
      >
        <ElTableColumn :label="t('cases.items.colId')" prop="id" width="170">
          <template #default="{ row }">
            <span style="font-family: var(--font-mono); font-size: 12px">{{ row.id }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.items.colQuery')" prop="query" min-width="160" />
        <ElTableColumn :label="t('cases.items.colStatus')" width="110">
          <template #default="{ row }">
            <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.items.colSignal')" width="110">
          <template #default="{ row }">{{ signalLabel(row.signal_type) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.items.colSeverity')" width="100">
          <template #default="{ row }">{{ severityLabel(row.severity) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.items.colPv')" prop="affected_pv" width="100" />
        <ElTableColumn :label="t('cases.items.colCluster')" width="170">
          <template #default="{ row }">
            <span style="font-family: var(--font-mono); font-size: 12px">
              {{ row.cluster_id ?? "—" }}
            </span>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.items.colCreatedAt')" width="180">
          <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.items.colActions')" width="110">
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

      <ElPagination
        v-if="state.data.value.length > 0 || page > 1"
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
            <select v-model="addForm.signal_type" class="sl-select" data-test="badcase-form-signal">
              <option v-for="signal in SIGNAL_TYPES" :key="signal" :value="signal">
                {{ signalLabel(signal) }}
              </option>
            </select>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("cases.items.formSeverity") }}</span>
            <select
              v-model="addForm.severity"
              class="sl-select"
              data-test="badcase-form-severity"
            >
              <option v-for="severity in SEVERITIES" :key="severity" :value="severity">
                {{ severityLabel(severity) }}
              </option>
            </select>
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
      :close-on-click-modal="false"
      data-test="smart-add-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">{{ t("cases.items.smartAddHint") }}</p>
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
        <ElButton
          type="primary"
          :loading="smartAddSubmitting"
          data-test="smart-add-submit"
          @click="submitSmartAdd"
        >
          {{
            smartAddSubmitting
              ? t("cases.items.smartAddSubmitting")
              : t("cases.items.smartAddSubmit")
          }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDrawer
      v-model="drawerVisible"
      :title="t('cases.items.detailTitle')"
      size="480px"
      data-test="case-detail-drawer"
    >
      <div class="sl-stack" data-test="case-detail-content">
        <p v-if="detailError" class="sl-form-error" role="alert">{{ detailError }}</p>
        <template v-if="selectedCase">
          <section class="sl-card sl-stack">
            <h3 class="sl-card__title">{{ t("cases.items.detailBase") }}</h3>
            <span><strong>{{ t("cases.items.colId") }}:</strong> {{ selectedCase.id }}</span>
            <span><strong>{{ t("cases.items.colQuery") }}:</strong> {{ selectedCase.query }}</span>
            <span><strong>{{ t("cases.items.formSignal") }}:</strong> {{ signalLabel(selectedCase.signal_type) }}</span>
            <span><strong>{{ t("cases.items.formSeverity") }}:</strong> {{ severityLabel(selectedCase.severity) }}</span>
            <span><strong>{{ t("cases.items.formPv") }}:</strong> {{ selectedCase.affected_pv }}</span>
            <span><strong>{{ t("cases.items.colStatus") }}:</strong> {{ statusLabel(selectedCase.status) }}</span>
            <span><strong>{{ t("cases.items.colCluster") }}:</strong> {{ selectedCase.cluster_id ?? "—" }}</span>
          </section>
          <section class="sl-card sl-stack">
            <h3 class="sl-card__title">{{ t("cases.items.detailTags") }}</h3>
            <span>{{ (selectedCase.symptom_tags ?? []).join(", ") || "—" }}</span>
          </section>
          <section class="sl-card sl-stack">
            <h3 class="sl-card__title">{{ t("cases.items.detailReasons") }}</h3>
            <span>{{ (selectedCase.reasons ?? []).join("; ") || "—" }}</span>
          </section>
          <section class="sl-card sl-stack" data-test="case-detail-evidence">
            <h3 class="sl-card__title">{{ t("cases.items.detailSnapshots") }}</h3>
            <p
              v-if="snapshotRows.length === 0"
              class="sl-card__description"
              data-test="case-snapshot-empty"
            >
              {{ t("cases.items.snapshotEmpty") }}
            </p>
            <ElTable
              v-else
              :data="snapshotRows"
              size="small"
              style="width: 100%"
              data-test="case-snapshot-table"
            >
              <ElTableColumn :label="t('cases.items.snapshotColRank')" prop="rank" width="64" />
              <ElTableColumn :label="t('cases.items.snapshotColTitle')" prop="title" min-width="140" />
              <ElTableColumn :label="t('cases.items.snapshotColItemId')" prop="itemId" min-width="110" />
              <ElTableColumn :label="t('cases.items.snapshotColScore')" prop="score" width="84" />
              <ElTableColumn :label="t('cases.items.snapshotColTags')" prop="tags" min-width="110" />
            </ElTable>
          </section>

          <section
            v-if="diagnosisMetrics"
            class="sl-card sl-stack"
            data-test="case-detail-metrics"
          >
            <h3 class="sl-card__title">{{ t("cases.items.detailMetrics") }}</h3>
            <template v-if="!diagnosisMetrics.known">
              <p class="sl-card__description" data-test="case-metrics-unknown">
                {{ t("cases.items.metricsUnknown") }}
              </p>
              <span v-if="diagnosisMetrics.reason" class="sl-field__hint">
                {{ diagnosisMetrics.reason }}
              </span>
            </template>
            <template v-else>
              <div class="sl-form-grid">
                <span>
                  <strong>{{ t("cases.items.metricPv") }}:</strong>
                  {{ diagnosisMetrics.pv }}
                </span>
                <span>
                  <strong>{{ t("cases.items.metricCtr") }}:</strong>
                  {{ diagnosisMetrics.ctr }}
                </span>
                <span>
                  <strong>{{ t("cases.items.metricCvr") }}:</strong>
                  {{ diagnosisMetrics.cvr }}
                </span>
                <span>
                  <strong>{{ t("cases.items.metricZeroRate") }}:</strong>
                  {{ diagnosisMetrics.zeroResultRate }}
                </span>
                <span>
                  <strong>{{ t("cases.items.metricClicks") }}:</strong>
                  {{ diagnosisMetrics.clicks }}
                </span>
                <span>
                  <strong>{{ t("cases.items.metricConversions") }}:</strong>
                  {{ diagnosisMetrics.conversions }}
                </span>
              </div>
              <span class="sl-field__hint">
                {{ t("cases.items.metricProvenance", {
                  sources: diagnosisMetrics.sources,
                  updatedAt: diagnosisMetrics.updatedAt,
                  window: diagnosisMetrics.window,
                }) }}
              </span>
            </template>
          </section>

          <section
            v-if="diagnosisContext.length > 0"
            class="sl-card sl-stack"
            data-test="case-detail-context"
          >
            <h3 class="sl-card__title">{{ t("cases.items.detailContext") }}</h3>
            <span v-for="row in diagnosisContext" :key="row.labelKey">
              <strong>{{ t(row.labelKey) }}:</strong> {{ row.value }}
            </span>
          </section>

          <details class="sl-card sl-stack" data-test="case-detail-debug">
            <summary class="sl-card__title">{{ t("cases.items.detailDebug") }}</summary>
            <span class="sl-field__label">{{ t("cases.items.detailSnapshots") }}</span>
            <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(selectedCase.snapshot_items ?? []) }}</pre>
            <span class="sl-field__label">{{ t("cases.items.detailMetadata") }}</span>
            <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(selectedCase.metadata ?? {}) }}</pre>
          </details>
        </template>
        <p v-else-if="detailLoading" class="sl-card__description">{{ t("common.loading") }}</p>
      </div>
    </ElDrawer>

    <CasesImportDialog
      v-model="casesImportVisible"
      :project-id="projectStore.activeProjectId || undefined"
      @imported="onCasesImported"
    />
  </div>
</template>
