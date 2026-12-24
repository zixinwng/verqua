<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElPagination,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute } from "vue-router";
import {
  casesApi,
  type CaseAutoDiagnoseResult,
  type CaseCluster,
  type CaseItem,
} from "../../api/client";
import LlmFallbackBanner from "../../components/LlmFallbackBanner.vue";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime } from "../../utils/format";
import CaseDetailDialog from "./CaseDetailDialog.vue";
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
  search: "",
  signal_type: "",
  severity: "",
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

const clusterTitleMap = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const c of clustersState.data.value) {
    map[c.cluster_id] = c.title;
  }
  return map;
});

const filteredRows = computed(() => {
  const kw = filters.search.trim().toLowerCase();
  return state.data.value.filter((row) => {
    if (filters.signal_type && row.signal_type !== filters.signal_type) return false;
    if (filters.severity && row.severity !== filters.severity) return false;
    if (kw) {
      const text = `${row.query} ${row.title ?? ""} ${row.id}`.toLowerCase();
      if (!text.includes(kw)) return false;
    }
    return true;
  });
});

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

const detailVisible = ref(false);
const detailLoading = ref(false);
const detailError = ref("");
const selectedCase = ref<CaseItem | null>(null);
const organizing = ref(false);
const casesImportVisible = ref(route.query.import === "1");
watch(
  () => route.query.import,
  (value) => {
    if (value === "1") casesImportVisible.value = true;
  },
);

const selectedIndex = computed(() => {
  if (!selectedCase.value) return -1;
  return filteredRows.value.findIndex((row) => row.id === selectedCase.value?.id);
});

function openImportDialog() {
  casesImportVisible.value = true;
}

async function onCasesImported() {
  await Promise.all([state.run(), clustersState.run()]);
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
    await Promise.all([state.run(), clustersState.run()]);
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
    await Promise.all([state.run(), clustersState.run()]);
  } catch {
    smartAddError.value = t("cases.items.smartAddFailed");
  } finally {
    smartAddSubmitting.value = false;
  }
}

function formatPv(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US").format(Math.round(value));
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
  detailVisible.value = true;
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

function goPrevCase() {
  if (selectedIndex.value > 0) {
    void openDetail(filteredRows.value[selectedIndex.value - 1]);
  }
}

function goNextCase() {
  if (selectedIndex.value >= 0 && selectedIndex.value < filteredRows.value.length - 1) {
    void openDetail(filteredRows.value[selectedIndex.value + 1]);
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
      :title="t('cases.items.title')"
      :subtitle="t('cases.items.subtitle')"
    >
      <template #actions>
        <ElButton
          :loading="organizing"
          data-test="cases-organize-button"
          @click="runOrganize"
        >
          {{ organizing ? t("cases.items.organizing") : t("cases.items.organizeAction") }}
        </ElButton>
        <ElButton data-test="badcase-import-button" @click="openImportDialog">
          {{ t("cases.items.importAction") }}
        </ElButton>
        <ElButton data-test="badcase-add-button" @click="openAddDialog">
          {{ t("cases.items.addAction") }}
        </ElButton>
        <ElButton
          type="primary"
          data-test="badcase-smart-add-button"
          @click="openSmartAddDialog"
        >
          {{ t("cases.items.smartAddAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <section class="sl-card sl-inline sl-wrap-end">
      <label class="sl-field" style="min-width: 210px">
        <span class="sl-field__label">{{ t("cases.items.colQuery") }}</span>
        <ElInput
          v-model="filters.search"
          clearable
          :placeholder="t('cases.items.searchPlaceholder')"
          data-test="cases-item-search"
        />
      </label>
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
        <span class="sl-field__label">{{ t("cases.items.filterSignal") }}</span>
        <select
          v-model="filters.signal_type"
          class="sl-select"
          data-test="cases-item-signal-filter"
        >
          <option value="">{{ t("cases.items.allSignals") }}</option>
          <option v-for="signal in SIGNAL_TYPES" :key="signal" :value="signal">
            {{ signalLabel(signal) }}
          </option>
        </select>
      </label>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.items.filterSeverity") }}</span>
        <select
          v-model="filters.severity"
          class="sl-select"
          data-test="cases-item-severity-filter"
        >
          <option value="">{{ t("cases.items.allSeverities") }}</option>
          <option v-for="severity in SEVERITIES" :key="severity" :value="severity">
            {{ severityLabel(severity) }}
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
            {{ cluster.title }}
          </option>
        </select>
      </label>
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
        :data="filteredRows"
        v-loading="state.loading.value"
        row-key="id"
        :empty-text="t('common.empty')"
        data-test="cases-items-table"
        style="width: 100%"
        @row-click="openDetail"
      >
        <ElTableColumn :label="t('cases.items.colQuery')" min-width="200">
          <template #default="{ row }">
            <div class="sl-stack" style="gap: 2px">
              <strong>{{ row.query }}</strong>
              <span v-if="row.title && row.title !== row.query" class="sl-field__hint">
                {{ row.title }}
              </span>
            </div>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.items.colSignal')" width="110">
          <template #default="{ row }">{{ signalLabel(row.signal_type) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.items.colSeverity')" width="100">
          <template #default="{ row }">
            <StatusBadge
              :label="severityLabel(row.severity)"
              :tone="severityTone(row.severity)"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.items.colPv')" width="110">
          <template #default="{ row }">{{ formatPv(row.affected_pv) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.items.colCluster')" min-width="180">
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
        <ElTableColumn :label="t('cases.items.colStatus')" width="110">
          <template #default="{ row }">
            <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('cases.items.colCreatedAt')" width="170">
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

    <CaseDetailDialog
      v-model="detailVisible"
      :item="selectedCase"
      :loading="detailLoading"
      :error="detailError"
      :cluster-title-map="clusterTitleMap"
      :has-prev="selectedIndex > 0"
      :has-next="selectedIndex >= 0 && selectedIndex < filteredRows.length - 1"
      @prev="goPrevCase"
      @next="goNextCase"
    />

    <CasesImportDialog
      v-model="casesImportVisible"
      :project-id="projectStore.activeProjectId || undefined"
      @imported="onCasesImported"
    />
  </div>
</template>

<style scoped>
.sl-wrap-end {
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
}
</style>
