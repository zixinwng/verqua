<script setup lang="ts">
import { ElAlert, ElButton, ElDialog, ElDropdownItem, ElInput, ElMessage, ElTabPane, ElTabs, ElTable, ElTableColumn, ElSelect, ElOption } from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { copyTextToClipboard } from "../../utils/clipboard";
import { RouterLink } from "vue-router";
import {
  telemetryApi,
  type ChangeRequest,
  type IngestKeyDto,
  type MetricGranularity,
  type QueryMetricsItem,
  type QueryMetricsResult,
  type TelemetrySourceDto,
  type TelemetrySyncRunDto,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import RowActionsMenu from "../../ui-kit/RowActionsMenu.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import FilterBar from "../../ui-kit/FilterBar.vue";
import { formatTime, prettyJson } from "../../utils/format";

const { t } = useI18n();
const projectStore = useProjectStore();

const activeTab = ref("keys");
const projectId = computed(() => projectStore.activeProjectId);

function projectQuery(): { project_id?: string } {
  return projectId.value ? { project_id: projectId.value } : {};
}

const keysState = useAsyncData(
  () => telemetryApi.listIngestKeys(projectQuery()),
  [] as IngestKeyDto[],
);
const sourcesState = useAsyncData(
  () => telemetryApi.listSources(projectQuery()),
  [] as TelemetrySourceDto[],
);

/* ------------------------------------------------------------------ */
/* Ingest keys                                                         */
/* ------------------------------------------------------------------ */

const keyDialogVisible = ref(false);
const keyName = ref("");
const keyError = ref("");
const keySaving = ref(false);
const oneTimeVisible = ref(false);
const oneTimeKey = ref("");
const revokeVisible = ref(false);
const revokeTarget = ref<IngestKeyDto | null>(null);
const revoking = ref(false);

const telemetryBaseUrl = computed(() =>
  typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8790",
);

const sdkSnippet = computed(
  () => `import { createTelemetryClient } from "@verqua/sdk";

const telemetry = createTelemetryClient({
  baseUrl: "${telemetryBaseUrl.value}",
  ingestKey: "${oneTimeKey.value}",
});

await telemetry.track({
  event_name: "search",
  unit_id: "user-123",
  query: "wireless earbuds",
  result_count: 10,
});`,
);

const guideIngestKey = computed(() => oneTimeKey.value || "vtk_your_ingest_key");

const guideBasicSnippet = computed(
  () => `import { createTelemetryClient } from "@verqua/sdk";

const telemetry = createTelemetryClient({
  baseUrl: "${telemetryBaseUrl.value}",
  ingestKey: "${guideIngestKey.value}",
});

await telemetry.track({
  event_name: "search",
  unit_id: "user-123",
  query: "wireless earbuds",
  result_count: 10,
});`,
);

const guideViewabilitySnippet = computed(
  () => `import {
  createTelemetryClient,
  createViewableImpressionTracker,
} from "@verqua/sdk";

const telemetry = createTelemetryClient({
  baseUrl: "${telemetryBaseUrl.value}",
  ingestKey: "${guideIngestKey.value}",
});

const tracker = createViewableImpressionTracker({
  telemetry,
  threshold: 0.5, // visible area >= 50%
  dwellMs: 300, // continuous visibility >= 300ms
  unitId: "user-123",
});

for (const [index, item] of serp.items.entries()) {
  tracker.observe({
    element: document.querySelector(\`[data-sku="\${item.item_id}"]\`)!,
    traceId: serp.trace_id,
    query: "wireless earbuds",
    itemId: item.item_id,
    rank: index + 1,
  });
}
// Deduped per (trace_id, item_id). On unmount/navigation:
// tracker.disconnect();
// telemetry.flushOnHide();`,
);

const guideMetricsSnippet = computed(
  () => `curl -s "${telemetryBaseUrl.value}/v1/telemetry/metrics/items?project_id=<your_project_id>&days=7" \\
  -H "authorization: Bearer <your_session_token>"`,
);

function copyGuideSnippet(kind: "basic" | "viewability" | "metrics") {
  const snippet =
    kind === "basic"
      ? guideBasicSnippet.value
      : kind === "viewability"
        ? guideViewabilitySnippet.value
        : guideMetricsSnippet.value;
  void copyTextToClipboard(snippet).then((ok) => {
    if (ok) ElMessage.success(t("common.copied"));
    else ElMessage.error(t("admin.telemetry.guide.copyFailed"));
  });
}

function openGuideFromOneTime() {
  oneTimeVisible.value = false;
  activeTab.value = "guide";
}

function openKeyCreate() {
  keyName.value = "";
  keyError.value = "";
  keyDialogVisible.value = true;
}

async function submitKey() {
  keyError.value = "";
  if (!projectId.value) {
    keyError.value = t("admin.telemetry.noProject");
    return;
  }
  const name = keyName.value.trim();
  if (!name) {
    keyError.value = t("admin.telemetry.keys.nameRequired");
    return;
  }
  keySaving.value = true;
  try {
    const created = await telemetryApi.createIngestKey({
      project_id: projectId.value,
      name,
    });
    keyDialogVisible.value = false;
    oneTimeKey.value = created.key;
    oneTimeVisible.value = true;
    ElMessage.success(t("admin.telemetry.keys.createSucceeded"));
    await keysState.run();
  } catch {
    keyError.value = t("admin.telemetry.keys.createFailed");
  } finally {
    keySaving.value = false;
  }
}

async function copyKey() {
  const ok = await copyTextToClipboard(oneTimeKey.value);
  if (ok) {
    ElMessage.success(t("common.copied"));
  } else {
    ElMessage.error(t("admin.telemetry.keys.oneTimeCopyFailed"));
  }
}

function openRevoke(item: IngestKeyDto) {
  revokeTarget.value = item;
  revokeVisible.value = true;
}

async function confirmRevoke() {
  const target = revokeTarget.value;
  if (!target) return;
  revoking.value = true;
  try {
    await telemetryApi.revokeIngestKey(target.id);
    ElMessage.success(t("admin.telemetry.keys.revokeSucceeded"));
    revokeVisible.value = false;
    revokeTarget.value = null;
    await keysState.run();
  } catch {
    ElMessage.error(t("admin.telemetry.keys.revokeFailed"));
  } finally {
    revoking.value = false;
  }
}

/* ------------------------------------------------------------------ */
/* HTTP Pull sources                                                   */
/* ------------------------------------------------------------------ */

const approvalNotice = ref<ChangeRequest | null>(null);

const sourceDialogVisible = ref(false);
const editingSource = ref<TelemetrySourceDto | null>(null);
const sourceSaving = ref(false);
const sourceError = ref("");
const sourceForm = reactive({
  name: "",
  url: "",
  method: "GET" as "GET" | "POST",
  queryText: "",
  headersText: "",
  responseText: "",
  timeoutMs: "10000",
  secretsText: "",
});

const sourceDialogTitle = computed(() => {
  if (!editingSource.value) return t("admin.telemetry.sources.createTitle");
  return editingSource.value.status === "active"
    ? t("admin.telemetry.sources.editActiveTitle")
    : t("admin.telemetry.sources.editTitle");
});

const deleteVisible = ref(false);
const deleteTarget = ref<TelemetrySourceDto | null>(null);
const deleting = ref(false);

const syncVisible = ref(false);
const syncTarget = ref<TelemetrySourceDto | null>(null);
const syncSaving = ref(false);
const syncError = ref("");
const syncForm = reactive({
  from: "",
  to: "",
  granularity: "day" as MetricGranularity,
});

const runsVisible = ref(false);
const runsTarget = ref<TelemetrySourceDto | null>(null);
const runsLoading = ref(false);
const runsError = ref("");
const runs = ref<TelemetrySyncRunDto[]>([]);

function sourceStatusLabel(status: string): string {
  if (status === "active") return t("admin.telemetry.sources.statusActive");
  if (status === "disabled") return t("admin.telemetry.sources.statusDisabled");
  return t("admin.telemetry.sources.statusDraft");
}

function sourceStatusTone(status: string): StatusTone {
  if (status === "active") return "success";
  if (status === "disabled") return "warning";
  return "neutral";
}

function runStatusLabel(status: string): string {
  if (status === "success") return t("admin.telemetry.sources.runStatusSuccess");
  if (status === "failed") return t("admin.telemetry.sources.runStatusFailed");
  if (status === "running") return t("admin.telemetry.sources.runStatusRunning");
  return status;
}

function runStatusTone(status: string): StatusTone {
  if (status === "success") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "info";
  return "neutral";
}

function endpointSummary(source: TelemetrySourceDto): string {
  const url = source.config?.url;
  return typeof url === "string" && url.trim() ? url : "—";
}

function showApprovalNotice(request: ChangeRequest) {
  approvalNotice.value = request;
  ElMessage.success(t("admin.telemetry.sources.activateSucceeded"));
}

function openSourceCreate() {
  editingSource.value = null;
  sourceForm.name = "";
  sourceForm.url = "";
  sourceForm.method = "GET";
  sourceForm.queryText = "";
  sourceForm.headersText = "";
  sourceForm.responseText = "";
  sourceForm.timeoutMs = "10000";
  sourceForm.secretsText = "";
  sourceError.value = "";
  sourceDialogVisible.value = true;
}

function openSourceEdit(source: TelemetrySourceDto) {
  editingSource.value = source;
  const config = source.config ?? {};
  sourceForm.name = source.name;
  sourceForm.url = typeof config.url === "string" ? config.url : "";
  sourceForm.method = config.method === "POST" ? "POST" : "GET";
  sourceForm.queryText =
    config.query && typeof config.query === "object" ? prettyJson(config.query) : "";
  sourceForm.headersText =
    config.headers && typeof config.headers === "object" ? prettyJson(config.headers) : "";
  sourceForm.responseText =
    config.response && typeof config.response === "object"
      ? prettyJson(config.response)
      : "";
  sourceForm.timeoutMs =
    typeof config.timeout_ms === "number" ? String(config.timeout_ms) : "10000";
  sourceForm.secretsText = "";
  sourceError.value = "";
  sourceDialogVisible.value = true;
}

function parseJsonObject(
  raw: string,
  fieldLabel: string,
): { ok: true; value?: Record<string, unknown> } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        message: t("admin.telemetry.sources.jsonInvalid", { field: fieldLabel }),
      };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      message: t("admin.telemetry.sources.jsonInvalid", { field: fieldLabel }),
    };
  }
}

async function submitSource() {
  sourceError.value = "";
  if (!editingSource.value && !projectId.value) {
    sourceError.value = t("admin.telemetry.noProject");
    return;
  }
  const name = sourceForm.name.trim();
  if (!name) {
    sourceError.value = t("admin.telemetry.sources.nameRequired");
    return;
  }
  const url = sourceForm.url.trim();
  if (!url) {
    sourceError.value = t("admin.telemetry.sources.urlRequired");
    return;
  }
  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      sourceError.value = t("admin.telemetry.sources.urlRequired");
      return;
    }
  } catch {
    sourceError.value = t("admin.telemetry.sources.urlRequired");
    return;
  }
  const query = parseJsonObject(sourceForm.queryText, t("admin.telemetry.sources.formQuery"));
  if (!query.ok) {
    sourceError.value = query.message;
    return;
  }
  const headers = parseJsonObject(
    sourceForm.headersText,
    t("admin.telemetry.sources.formHeaders"),
  );
  if (!headers.ok) {
    sourceError.value = headers.message;
    return;
  }
  const response = parseJsonObject(
    sourceForm.responseText,
    t("admin.telemetry.sources.formResponse"),
  );
  if (!response.ok) {
    sourceError.value = response.message;
    return;
  }
  const secrets = parseJsonObject(
    sourceForm.secretsText,
    t("admin.telemetry.sources.formSecrets"),
  );
  if (!secrets.ok) {
    sourceError.value = secrets.message;
    return;
  }
  const config: Record<string, unknown> = {
    url,
    method: sourceForm.method,
  };
  if (query.value) config.query = query.value;
  if (headers.value) config.headers = headers.value;
  if (response.value) config.response = response.value;
  const timeoutText = sourceForm.timeoutMs.trim();
  if (timeoutText !== "") {
    const timeout = Number(timeoutText);
    if (!Number.isInteger(timeout) || timeout < 100 || timeout > 60000) {
      sourceError.value = t("admin.telemetry.sources.timeoutInvalid");
      return;
    }
    config.timeout_ms = timeout;
  }

  sourceSaving.value = true;
  try {
    const current = editingSource.value;
    if (current) {
      const body: {
        name: string;
        config: Record<string, unknown>;
        secrets?: Record<string, unknown>;
      } = { name, config };
      if (secrets.value) body.secrets = secrets.value;
      if (current.status === "active") {
        const result = await telemetryApi.proposeSourceUpdate(current.id, body);
        showApprovalNotice(result.change_request);
      } else {
        await telemetryApi.updateSource(current.id, body);
        ElMessage.success(t("admin.telemetry.sources.updateSucceeded"));
        await sourcesState.run();
      }
    } else {
      await telemetryApi.createSource({
        project_id: projectId.value,
        name,
        kind: "http_pull",
        config,
        ...(secrets.value ? { secrets: secrets.value } : {}),
      });
      ElMessage.success(t("admin.telemetry.sources.createSucceeded"));
      await sourcesState.run();
    }
    sourceDialogVisible.value = false;
  } catch {
    sourceError.value = t("admin.telemetry.sources.saveFailed");
  } finally {
    sourceSaving.value = false;
  }
}

async function activateSource(source: TelemetrySourceDto) {
  try {
    const result = await telemetryApi.activateSource(source.id);
    showApprovalNotice(result.change_request);
  } catch {
    ElMessage.error(t("common.operationFailed"));
  }
}

async function disableSource(source: TelemetrySourceDto) {
  try {
    const result = await telemetryApi.disableSource(source.id);
    showApprovalNotice(result.change_request);
  } catch {
    ElMessage.error(t("common.operationFailed"));
  }
}

function openDelete(source: TelemetrySourceDto) {
  deleteTarget.value = source;
  deleteVisible.value = true;
}

async function confirmDelete() {
  const target = deleteTarget.value;
  if (!target) return;
  deleting.value = true;
  try {
    await telemetryApi.deleteSource(target.id);
    ElMessage.success(t("admin.telemetry.sources.deleted"));
    deleteVisible.value = false;
    deleteTarget.value = null;
    await sourcesState.run();
  } catch {
    ElMessage.error(t("admin.telemetry.sources.deleteFailed"));
  } finally {
    deleting.value = false;
  }
}

function openSync(source: TelemetrySourceDto) {
  syncTarget.value = source;
  const now = Date.now();
  syncForm.from = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  syncForm.to = new Date(now).toISOString();
  syncForm.granularity = "day";
  syncError.value = "";
  syncVisible.value = true;
}

async function submitSync() {
  const target = syncTarget.value;
  if (!target) return;
  syncError.value = "";
  const from = syncForm.from.trim();
  const to = syncForm.to.trim();
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (!from || !to || !Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
    syncError.value = t("admin.telemetry.sources.syncWindowInvalid");
    return;
  }
  syncSaving.value = true;
  try {
    const result = await telemetryApi.syncSource(target.id, {
      from,
      to,
      granularity: syncForm.granularity,
    });
    showApprovalNotice(result.change_request);
    syncVisible.value = false;
  } catch {
    syncError.value = t("admin.telemetry.sources.saveFailed");
  } finally {
    syncSaving.value = false;
  }
}

async function openRuns(source: TelemetrySourceDto) {
  runsTarget.value = source;
  runsVisible.value = true;
  runsError.value = "";
  runs.value = [];
  runsLoading.value = true;
  try {
    runs.value = await telemetryApi.listSyncRuns(source.id);
  } catch {
    runsError.value = t("admin.telemetry.sources.runsLoadFailed");
  } finally {
    runsLoading.value = false;
  }
}

/* ------------------------------------------------------------------ */
/* Query metrics explorer                                              */
/* ------------------------------------------------------------------ */

function defaultFromIso(): string {
  return new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
}

function defaultToIso(): string {
  return new Date().toISOString();
}

const metricsQuery = ref("");
const metricsQueryHash = ref("");
const metricsFrom = ref(defaultFromIso());
const metricsTo = ref(defaultToIso());
const metricsGranularity = ref<MetricGranularity>("day");
const metricsLoading = ref(false);
const metricsError = ref("");
const metricsResult = ref<QueryMetricsResult | null>(null);
const metricsQueried = ref(false);

function formatPercent(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${(value * 100).toFixed(2)}%`
    : "—";
}

function formatMetricValue(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "—";
}

function metricQueryLabel(item: QueryMetricsItem): string {
  return item.query?.trim() ? item.query : t("admin.telemetry.metrics.queryUnknown");
}

async function submitMetrics() {
  metricsError.value = "";
  if (!projectId.value) {
    metricsError.value = t("admin.telemetry.metrics.projectRequired");
    return;
  }
  const from = metricsFrom.value.trim();
  const to = metricsTo.value.trim();
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (!from || !to || !Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
    metricsError.value = t("admin.telemetry.metrics.windowInvalid");
    return;
  }
  const hash = metricsQueryHash.value.trim();
  if (hash && !/^[a-f0-9]{64}$/u.test(hash)) {
    metricsError.value = t("admin.telemetry.metrics.queryHashInvalid");
    return;
  }
  const query = metricsQuery.value.trim();
  metricsLoading.value = true;
  try {
    metricsResult.value = await telemetryApi.getQueryMetrics({
      project_id: projectId.value,
      ...(query ? { query } : {}),
      ...(hash ? { query_hash: hash } : {}),
      from,
      to,
      granularity: metricsGranularity.value,
    });
    metricsQueried.value = true;
  } catch {
    metricsError.value = t("admin.telemetry.metrics.loadFailed");
  } finally {
    metricsLoading.value = false;
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    approvalNotice.value = null;
    void keysState.run();
    void sourcesState.run();
    metricsResult.value = null;
    metricsQueried.value = false;
    metricsError.value = "";
  },
);

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await Promise.all([keysState.run(), sourcesState.run()]);
});
</script>

<template>
  <div class="sl-stack" data-test="admin-telemetry-page">
    <PageHeader
      :eyebrow="t('nav.top.admin')"
      :title="t('admin.telemetry.title')"
      :subtitle="t('admin.telemetry.subtitle')"
    />

    <section
      v-if="approvalNotice"
      class="sl-card sl-inline st-1"
      data-test="telemetry-approval-notice"
    >
      <div class="sl-stack st-2">
        <strong>{{ t("admin.telemetry.sources.approvalNotice") }}</strong>
        <span class="sl-field__hint">
          {{
            t("admin.telemetry.sources.approvalNoticeDetail", {
              title: approvalNotice.title,
            })
          }}
        </span>
      </div>
      <ElButton
        tag="router-link"
        size="small"
        to="/inbox?category=change_request"
        data-test="telemetry-approval-link"
      >
        {{ t("admin.telemetry.sources.approvalLink") }}
      </ElButton>
    </section>

    <ElTabs v-model="activeTab" data-test="telemetry-tabs">
      <ElTabPane :label="t('admin.telemetry.tabs.keys')" name="keys">
        <div class="sl-stack" data-test="telemetry-keys-tab">
          <div class="sl-inline st-3">
            <p class="sl-card__description">{{ t("admin.telemetry.keys.emptyHint") }}</p>
            <ElButton type="primary" data-test="telemetry-key-create" @click="openKeyCreate">
              {{ t("admin.telemetry.keys.createAction") }}
            </ElButton>
          </div>
          <ErrorState
            v-if="keysState.error.value"
            :title="t('common.loadingFailed')"
            :description="t('admin.telemetry.keys.loadFailed')"
            :retry-label="t('common.retry')"
            @retry="keysState.run"
          />
          <ElTable class="sl-w-full"
            v-else
            :data="keysState.data.value"
            v-loading="keysState.loading.value"
            row-key="id"
            :empty-text="t('admin.telemetry.keys.empty')"
            data-test="telemetry-keys-table"
          >
            <ElTableColumn :label="t('admin.telemetry.keys.colName')" prop="name" min-width="160" />
            <ElTableColumn :label="t('admin.telemetry.keys.colPrefix')" min-width="150">
              <template #default="{ row }">
                <span class="st-4">
                  {{ row.key_prefix }}
                </span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('admin.telemetry.keys.colCreatedAt')" width="180">
              <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('admin.telemetry.keys.colStatus')" width="110">
              <template #default="{ row }">
                <StatusBadge
                  :label="
                    row.revoked_at
                      ? t('admin.telemetry.keys.statusRevoked')
                      : t('admin.telemetry.keys.statusActive')
                  "
                  :tone="row.revoked_at ? 'danger' : 'success'"
                />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('admin.telemetry.keys.colActions')" width="140">
              <template #default="{ row }">
                <ElButton
                  size="small"
                  type="danger"
                  plain
                  :disabled="Boolean(row.revoked_at)"
                  :data-test="`telemetry-key-revoke-${row.id}`"
                  @click="openRevoke(row as IngestKeyDto)"
                >
                  {{ t("admin.telemetry.keys.revokeAction") }}
                </ElButton>
              </template>
            </ElTableColumn>
            <template #empty>
              <EmptyState
                :title="t('admin.telemetry.keys.empty')"
                :description="t('admin.telemetry.keys.emptyHint')"
              />
            </template>
          </ElTable>
        </div>
      </ElTabPane>

      <ElTabPane :label="t('admin.telemetry.tabs.sources')" name="sources">
        <div class="sl-stack" data-test="telemetry-sources-tab">
          <div class="sl-inline st-3">
            <p class="sl-card__description">{{ t("admin.telemetry.sources.editActiveTitle") }}</p>
            <ElButton type="primary" data-test="telemetry-source-create" @click="openSourceCreate">
              {{ t("admin.telemetry.sources.createAction") }}
            </ElButton>
          </div>
          <ErrorState
            v-if="sourcesState.error.value"
            :title="t('common.loadingFailed')"
            :description="t('admin.telemetry.sources.loadFailed')"
            :retry-label="t('common.retry')"
            @retry="sourcesState.run"
          />
          <ElTable class="sl-w-full"
            v-else
            :data="sourcesState.data.value"
            v-loading="sourcesState.loading.value"
            row-key="id"
            :empty-text="t('admin.telemetry.sources.statusDraft')"
            data-test="telemetry-sources-table"
          >
            <ElTableColumn :label="t('admin.telemetry.sources.colName')" min-width="170">
              <template #default="{ row }">
                <div class="sl-stack st-5">
                  <strong>{{ row.name }}</strong>
                  <span class="sl-field__hint">{{ row.kind }}</span>
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('admin.telemetry.sources.colEndpoint')" min-width="220">
              <template #default="{ row }">
                <span class="st-4">
                  {{ endpointSummary(row as TelemetrySourceDto) }}
                </span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('admin.telemetry.sources.colStatus')" width="110">
              <template #default="{ row }">
                <StatusBadge
                  :label="sourceStatusLabel(String(row.status))"
                  :tone="sourceStatusTone(String(row.status))"
                />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('admin.telemetry.sources.colWatermark')" min-width="180">
              <template #default="{ row }">
                <code class="st-6">{{ row.watermark ?? "—" }}</code>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('admin.telemetry.sources.colLastSync')" width="180">
              <template #default="{ row }">{{ formatTime(row.last_sync_at) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('admin.telemetry.sources.colActions')" min-width="320">
              <template #default="{ row }">
                <div class="sl-table-actions">
                  <ElButton
                    size="small"
                    :data-test="`telemetry-source-edit-${row.id}`"
                    @click="openSourceEdit(row as TelemetrySourceDto)"
                  >
                    {{
                      row.status === "active"
                        ? t("admin.telemetry.sources.updateAction")
                        : t("common.edit")
                    }}
                  </ElButton>
                  <ElButton
                    v-if="row.status !== 'active'"
                    size="small"
                    :data-test="`telemetry-source-activate-${row.id}`"
                    @click="activateSource(row as TelemetrySourceDto)"
                  >
                    {{ t("admin.telemetry.sources.activateAction") }}
                  </ElButton>
                  <ElButton
                    v-if="row.status === 'active'"
                    size="small"
                    :data-test="`telemetry-source-disable-${row.id}`"
                    @click="disableSource(row as TelemetrySourceDto)"
                  >
                    {{ t("admin.telemetry.sources.disableAction") }}
                  </ElButton>
                  <RowActionsMenu :test-id="`telemetry-source-more-${row.id}`">
                    <ElDropdownItem
                      v-if="row.status === 'active'"
                      :data-test="`telemetry-source-sync-${row.id}`"
                      @click="openSync(row as TelemetrySourceDto)"
                    >
                      {{ t("admin.telemetry.sources.syncAction") }}
                    </ElDropdownItem>
                    <ElDropdownItem
                      :data-test="`telemetry-source-runs-${row.id}`"
                      @click="openRuns(row as TelemetrySourceDto)"
                    >
                      {{ t("admin.telemetry.sources.runsAction") }}
                    </ElDropdownItem>
                    <ElDropdownItem
                      v-if="row.status !== 'active'"
                      :divided="row.status !== 'draft'"
                      class="is-danger"
                      :data-test="`telemetry-source-delete-${row.id}`"
                      @click="openDelete(row as TelemetrySourceDto)"
                    >
                      {{ t("admin.telemetry.sources.deleteAction") }}
                    </ElDropdownItem>
                  </RowActionsMenu>
                </div>
              </template>
            </ElTableColumn>
            <template #empty>
              <EmptyState :title="t('admin.telemetry.sources.createAction')" />
            </template>
          </ElTable>
        </div>
      </ElTabPane>

      <ElTabPane :label="t('admin.telemetry.tabs.metrics')" name="metrics">
        <div class="sl-stack" data-test="telemetry-metrics-tab">
          <section class="sl-card sl-stack">
            <h2 class="sl-card__title">{{ t("admin.telemetry.tabs.metrics") }}</h2>
            <p class="sl-card__description">{{ t("admin.telemetry.metrics.emptyHint") }}</p>
            <FilterBar data-test="telemetry-metrics-filter-bar">
              <ElInput
                v-model="metricsQuery"
                size="small"
                class="sl-w-md"
                :placeholder="t('admin.telemetry.metrics.queryPlaceholder')"
                data-test="telemetry-metrics-query"
              />
              <ElInput
                v-model="metricsQueryHash"
                size="small"
                class="sl-w-lg"
                :placeholder="t('admin.telemetry.metrics.queryHashPlaceholder')"
                data-test="telemetry-metrics-query-hash"
              />
              <ElInput
                v-model="metricsFrom"
                size="small"
                class="sl-w-lg"
                data-test="telemetry-metrics-from"
              />
              <ElInput
                v-model="metricsTo"
                size="small"
                class="sl-w-lg"
                data-test="telemetry-metrics-to"
              />
              <ElSelect
                v-model="metricsGranularity"
                size="small"
                class="sl-w-xs"
                data-test="telemetry-metrics-granularity"
                :placeholder="t('admin.telemetry.metrics.granularityLabel')"
              >
                <ElOption value="day" :label="t('admin.telemetry.metrics.granularityDay')" />
                <ElOption value="hour" :label="t('admin.telemetry.metrics.granularityHour')" />
              </ElSelect>
              <template #actions>
                <ElButton
                  type="primary"
                  size="small"
                  :loading="metricsLoading"
                  data-test="telemetry-metrics-submit"
                  @click="submitMetrics"
                >
                  {{
                    metricsLoading
                      ? t("admin.telemetry.metrics.querying")
                      : t("admin.telemetry.metrics.submitAction")
                  }}
                </ElButton>
              </template>
            </FilterBar>

            <p v-if="metricsError" class="sl-form-error" role="alert" data-test="telemetry-metrics-error">
              {{ metricsError }}
            </p>
          </section>

          <section
            v-if="metricsQueried && metricsResult"
            class="sl-stack"
            data-test="telemetry-metrics-results"
          >
            <p v-if="metricsResult.items.length === 0" class="sl-card__description">
              {{ t("admin.telemetry.metrics.empty") }}
            </p>
            <article
              v-for="item in metricsResult.items"
              :key="item.query_hash"
              class="sl-card sl-stack"
              data-test="telemetry-metric-item"
            >
              <div class="sl-inline st-8">
                <div class="sl-stack st-5">
                  <strong>{{ metricQueryLabel(item) }}</strong>
                  <code class="st-6">{{ item.query_hash }}</code>
                </div>
                <StatusBadge
                  :label="
                    item.known
                      ? t('admin.telemetry.metrics.knownBadge')
                      : t('admin.telemetry.metrics.unknownBadge')
                  "
                  :tone="item.known ? 'success' : 'warning'"
                />
              </div>
              <div class="sl-inline st-9">
                <code>known: {{ item.known }}</code>
                <code>
                  source: {{ item.provenance.sources.length > 0 ? item.provenance.sources.join(", ") : "—" }}
                </code>
                <span>
                  updated_at:
                  {{ item.provenance.updated_at ? formatTime(item.provenance.updated_at) : "—" }}
                </span>
              </div>
              <template v-if="item.known">
                <ElTable class="sl-w-full"
                  :data="item.buckets"
                  size="small"
                  data-test="telemetry-metrics-table"
                >
                  <ElTableColumn :label="t('admin.telemetry.metrics.colBucket')" min-width="170">
                    <template #default="{ row }">{{ formatTime(row.bucket_start) }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('admin.telemetry.metrics.colPv')" width="90">
                    <template #default="{ row }">{{ formatMetricValue(row.pv) }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('admin.telemetry.metrics.colCtr')" width="90">
                    <template #default="{ row }">{{ formatPercent(row.ctr) }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('admin.telemetry.metrics.colCvr')" width="90">
                    <template #default="{ row }">{{ formatPercent(row.cvr) }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('admin.telemetry.metrics.colZeroRate')" width="100">
                    <template #default="{ row }">
                      {{ formatPercent(row.zero_result_rate) }}
                    </template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('admin.telemetry.metrics.colClicks')" width="84">
                    <template #default="{ row }">{{ formatMetricValue(row.clicks) }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('admin.telemetry.metrics.colConversions')" width="84">
                    <template #default="{ row }">{{ formatMetricValue(row.conversions) }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('admin.telemetry.metrics.colSource')" min-width="120">
                    <template #default="{ row }">{{ row.source }}</template>
                  </ElTableColumn>
                  <ElTableColumn :label="t('admin.telemetry.metrics.colUpdatedAt')" min-width="170">
                    <template #default="{ row }">{{ formatTime(row.updated_at) }}</template>
                  </ElTableColumn>
                </ElTable>
              </template>
              <p
                v-else
                class="sl-card__description"
                data-test="telemetry-metrics-unknown"
              >
                {{ t("admin.telemetry.metrics.unknownText") }}
              </p>
            </article>
          </section>
        </div>
      </ElTabPane>

      <ElTabPane :label="t('admin.telemetry.tabs.guide')" name="guide">
        <div class="sl-stack" data-test="telemetry-guide-tab">
          <section class="sl-card sl-stack">
            <h2 class="sl-card__title">{{ t("admin.telemetry.guide.title") }}</h2>
            <p class="sl-card__description">{{ t("admin.telemetry.guide.description") }}</p>
            <span class="sl-field__hint">{{ t("admin.telemetry.guide.docHint") }}</span>
          </section>
          <section class="sl-card sl-stack" data-test="telemetry-guide-basic">
            <div class="sl-inline st-3">
              <h3 class="sl-card__title">{{ t("admin.telemetry.guide.basicTitle") }}</h3>
              <ElButton
                size="small"
                data-test="telemetry-guide-copy-basic"
                @click="copyGuideSnippet('basic')"
              >
                {{ t("admin.telemetry.guide.copyAction") }}
              </ElButton>
            </div>
            <p class="sl-field__hint">{{ t("admin.telemetry.guide.basicHint") }}</p>
            <pre class="sl-textarea st-12" data-test="telemetry-guide-basic-snippet">{{
              guideBasicSnippet
            }}</pre>
          </section>
          <section class="sl-card sl-stack" data-test="telemetry-guide-viewability">
            <div class="sl-inline st-3">
              <h3 class="sl-card__title">{{ t("admin.telemetry.guide.viewabilityTitle") }}</h3>
              <ElButton
                size="small"
                data-test="telemetry-guide-copy-viewability"
                @click="copyGuideSnippet('viewability')"
              >
                {{ t("admin.telemetry.guide.copyAction") }}
              </ElButton>
            </div>
            <p class="sl-field__hint">{{ t("admin.telemetry.guide.viewabilityHint") }}</p>
            <pre
              class="sl-textarea st-12"
              data-test="telemetry-guide-viewability-snippet"
            >{{ guideViewabilitySnippet }}</pre>
          </section>
          <section class="sl-card sl-stack" data-test="telemetry-guide-metrics">
            <div class="sl-inline st-3">
              <h3 class="sl-card__title">{{ t("admin.telemetry.guide.metricsTitle") }}</h3>
              <ElButton
                size="small"
                data-test="telemetry-guide-copy-metrics"
                @click="copyGuideSnippet('metrics')"
              >
                {{ t("admin.telemetry.guide.copyAction") }}
              </ElButton>
            </div>
            <p class="sl-field__hint">{{ t("admin.telemetry.guide.metricsHint") }}</p>
            <pre class="sl-textarea st-12" data-test="telemetry-guide-metrics-snippet">{{
              guideMetricsSnippet
            }}</pre>
          </section>
        </div>
      </ElTabPane>
    </ElTabs>

    <ElDialog
      v-model="keyDialogVisible"
      :title="t('admin.telemetry.keys.createTitle')"
      width="520px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="telemetry-key-dialog">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.telemetry.keys.formName") }}</span>
          <ElInput
            v-model="keyName"
            :placeholder="t('admin.telemetry.keys.formNamePlaceholder')"
            data-test="telemetry-key-name"
          />
        </label>
        <p v-if="keyError" class="sl-form-error" role="alert" data-test="telemetry-key-error">
          {{ keyError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="keyDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="keySaving"
          data-test="telemetry-key-submit"
          @click="submitKey"
        >
          {{ keySaving ? t("common.creating") : t("common.create") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="oneTimeVisible"
      :title="t('admin.telemetry.keys.oneTimeTitle')"
      width="680px"
      :close-on-click-modal="false"
      @closed="oneTimeKey = ''"
    >
      <div class="sl-stack" data-test="telemetry-key-one-time-dialog">
        <ElAlert
          type="warning"
          :closable="false"
          show-icon
          :title="t('admin.telemetry.keys.oneTimeAlertTitle')"
          :description="t('admin.telemetry.keys.oneTimeDescription')"
        />
        <div
          class="sl-inline st-10"
        >
          <code class="st-11"
            data-test="telemetry-key-plaintext"
          >{{ oneTimeKey }}</code>
          <ElButton type="primary" data-test="telemetry-key-copy" @click="copyKey">
            {{ t("admin.telemetry.keys.oneTimeCopyAction") }}
          </ElButton>
        </div>
        <div class="sl-stack">
          <span class="sl-field__label">{{ t("admin.telemetry.keys.sdkSnippetTitle") }}</span>
          <span class="sl-field__hint">{{ t("admin.telemetry.keys.sdkSnippetHint") }}</span>
          <pre
            class="sl-textarea st-12"
            data-test="telemetry-key-snippet"
          >{{ sdkSnippet }}</pre>
        </div>
      </div>
      <template #footer>
        <ElButton data-test="telemetry-key-open-guide" @click="openGuideFromOneTime">
          {{ t("admin.telemetry.guide.openGuideAction") }}
        </ElButton>
        <ElButton data-test="telemetry-key-one-time-close" @click="oneTimeVisible = false">
          {{ t("admin.telemetry.keys.oneTimeCloseAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="revokeVisible"
      :title="t('admin.telemetry.keys.revokeConfirmTitle')"
      width="480px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="telemetry-key-revoke-dialog">
        <p class="sl-card__description">
          {{
            t("admin.telemetry.keys.revokeConfirmMessage", {
              name: revokeTarget?.name ?? "",
            })
          }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="revokeVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="danger"
          :loading="revoking"
          data-test="telemetry-key-revoke-confirm"
          @click="confirmRevoke"
        >
          {{ t("common.confirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="sourceDialogVisible"
      :title="sourceDialogTitle"
      width="680px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="telemetry-source-dialog">
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("admin.telemetry.sources.formName") }}</span>
            <ElInput v-model="sourceForm.name" :placeholder="t('admin.telemetry.sources.formNamePlaceholder')" data-test="telemetry-source-name" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("admin.telemetry.sources.formUrl") }}</span>
            <ElInput v-model="sourceForm.url" :placeholder="t('admin.telemetry.sources.formUrlPlaceholder')" data-test="telemetry-source-url" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("admin.telemetry.sources.formMethod") }}</span>
            <ElSelect
              v-model="sourceForm.method"
              data-test="telemetry-source-method"
              :placeholder="t('admin.telemetry.sources.formMethod')"
            >
              <ElOption value="GET" label="GET" />
              <ElOption value="POST" label="POST" />
            </ElSelect>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("admin.telemetry.sources.formTimeout") }}</span>
            <ElInput v-model="sourceForm.timeoutMs" type="number" data-test="telemetry-source-timeout" />
          </label>
        </div>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.telemetry.sources.formQuery") }}</span>
          <textarea
            v-model="sourceForm.queryText"
            class="sl-textarea"
            rows="2"
            :placeholder="t('admin.telemetry.sources.formQueryPlaceholder')"
            data-test="telemetry-source-query"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.telemetry.sources.formHeaders") }}</span>
          <textarea
            v-model="sourceForm.headersText"
            class="sl-textarea"
            rows="2"
            :placeholder="t('admin.telemetry.sources.formHeadersPlaceholder')"
            data-test="telemetry-source-headers"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.telemetry.sources.formResponse") }}</span>
          <textarea
            v-model="sourceForm.responseText"
            class="sl-textarea"
            rows="2"
            :placeholder="t('admin.telemetry.sources.formResponsePlaceholder')"
            data-test="telemetry-source-response"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.telemetry.sources.formSecrets") }}</span>
          <textarea
            v-model="sourceForm.secretsText"
            class="sl-textarea"
            rows="2"
            :placeholder="
              editingSource
                ? t('admin.telemetry.sources.formSecretsEditPlaceholder')
                : t('admin.telemetry.sources.formSecretsPlaceholder')
            "
            data-test="telemetry-source-secrets"
          />
        </label>
        <p v-if="sourceError" class="sl-form-error" role="alert" data-test="telemetry-source-error">
          {{ sourceError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="sourceDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="sourceSaving"
          data-test="telemetry-source-submit"
          @click="submitSource"
        >
          {{ sourceSaving ? t("common.saving") : t("common.save") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="deleteVisible"
      :title="t('admin.telemetry.sources.deleteConfirmTitle')"
      width="480px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="telemetry-source-delete-dialog">
        <p class="sl-card__description">
          {{
            t("admin.telemetry.sources.deleteConfirmMessage", {
              name: deleteTarget?.name ?? "",
            })
          }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="deleteVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="danger"
          :loading="deleting"
          data-test="telemetry-source-delete-confirm"
          @click="confirmDelete"
        >
          {{ t("common.confirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="syncVisible"
      :title="t('admin.telemetry.sources.syncTitle')"
      width="520px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="telemetry-sync-dialog">
        <p class="sl-card__description">{{ t("admin.telemetry.sources.syncHint") }}</p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.telemetry.sources.syncFrom") }}</span>
          <ElInput v-model="syncForm.from" data-test="telemetry-sync-from" />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.telemetry.sources.syncTo") }}</span>
          <ElInput v-model="syncForm.to" data-test="telemetry-sync-to" />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.telemetry.sources.syncGranularity") }}</span>
          <ElSelect
            v-model="syncForm.granularity"
            data-test="telemetry-sync-granularity"
            :placeholder="t('admin.telemetry.sources.syncGranularity')"
          >
            <ElOption value="day" :label="t('admin.telemetry.metrics.granularityDay')" />
            <ElOption value="hour" :label="t('admin.telemetry.metrics.granularityHour')" />
          </ElSelect>
        </label>
        <p v-if="syncError" class="sl-form-error" role="alert" data-test="telemetry-sync-error">
          {{ syncError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="syncVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="syncSaving"
          data-test="telemetry-sync-submit"
          @click="submitSync"
        >
          {{ t("admin.telemetry.sources.syncSubmit") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="runsVisible"
      :title="
        t('admin.telemetry.sources.runsTitle', {
          name: runsTarget?.name ?? '',
        })
      "
      width="860px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="telemetry-source-runs-dialog">
        <p v-if="runsError" class="sl-form-error" role="alert">{{ runsError }}</p>
        <p v-else-if="!runsLoading && runs.length === 0" class="sl-card__description">
          {{ t("admin.telemetry.sources.runsEmpty") }}
        </p>
        <ElTable class="sl-w-full"
          v-else
          :data="runs"
          v-loading="runsLoading"
          row-key="id"
          size="small"
          data-test="telemetry-sync-runs-table"
        >
          <ElTableColumn :label="t('admin.telemetry.sources.colRunStatus')" width="100">
            <template #default="{ row }">
              <StatusBadge
                :label="runStatusLabel(String(row.status))"
                :tone="runStatusTone(String(row.status))"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('admin.telemetry.sources.colRunWindow')" min-width="230">
            <template #default="{ row }">
              <span class="st-6">
                {{ row.window_from }} ~ {{ row.window_to }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('admin.telemetry.sources.colRunGranularity')" width="90">
            <template #default="{ row }">{{ row.granularity }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('admin.telemetry.sources.colRunRows')" width="90">
            <template #default="{ row }">{{ row.rows_upserted }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('admin.telemetry.sources.colRunWatermark')" min-width="190">
            <template #default="{ row }">
              <code class="st-6">{{ row.watermark ?? "—" }}</code>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('admin.telemetry.sources.colRunError')" min-width="160">
            <template #default="{ row }">
              <span v-if="row.error" class="sl-form-error">{{ row.error }}</span>
              <span v-else>—</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('admin.telemetry.sources.colRunStartedAt')" width="170">
            <template #default="{ row }">{{ formatTime(row.started_at) }}</template>
          </ElTableColumn>
        </ElTable>
      </div>
      <template #footer>
        <ElButton data-test="telemetry-source-runs-close" @click="runsVisible = false">
          {{ t("common.close") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.st-1 {
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
}

.st-2 {
  gap: 4px;
}

.st-3 {
  justify-content: space-between;
  align-items: center;
}

.st-4 {
  font-family: var(--font-mono);
  font-size: 12px;
}

.st-5 {
  gap: 2px;
}

.st-6 {
  font-size: 12px;
}

.st-7 {
  flex-wrap: wrap;
}

.st-8 {
  justify-content: space-between;
  flex-wrap: wrap;
}

.st-9 {
  flex-wrap: wrap;
  gap: 12px;
}

.st-10 {
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.st-11 {
  flex: 1;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  font-family: var(--font-mono);
  font-size: 12.5px;
  word-break: break-all;
  user-select: all;
}

.st-12 {
  overflow: auto;
}
</style>
