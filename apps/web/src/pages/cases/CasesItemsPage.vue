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
import { casesApi, type CaseCluster, type CaseItem } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";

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
        <ElButton type="primary" data-test="badcase-add-button" @click="openAddDialog">
          {{ t("cases.items.addAction") }}
        </ElButton>
      </template>
    </PageHeader>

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
          <section class="sl-card sl-stack">
            <h3 class="sl-card__title">{{ t("cases.items.detailSnapshots") }}</h3>
            <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(selectedCase.snapshot_items ?? []) }}</pre>
          </section>
          <section class="sl-card sl-stack">
            <h3 class="sl-card__title">{{ t("cases.items.detailMetadata") }}</h3>
            <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(selectedCase.metadata ?? {}) }}</pre>
          </section>
        </template>
        <p v-else-if="detailLoading" class="sl-card__description">{{ t("common.loading") }}</p>
      </div>
    </ElDrawer>
  </div>
</template>
