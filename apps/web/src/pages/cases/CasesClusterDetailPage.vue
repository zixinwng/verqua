<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElTable,
  ElTableColumn,
  ElTimeline,
  ElTimelineItem,
} from "element-plus";
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import {
  casesApi,
  type CaseCluster,
  type CaseHistoryEvent,
  type CaseItem,
} from "../../api/client";
import AiInsightCard from "../../ui-kit/AiInsightCard.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { BreadcrumbItem, StatusTone } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";
import CaseDetailDialog from "./CaseDetailDialog.vue";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();

const clusterId = computed(() => String(route.params.id ?? ""));

const cluster = ref<CaseCluster | null>(null);
const members = ref<CaseItem[]>([]);
const events = ref<CaseHistoryEvent[]>([]);
const loading = ref(false);
const loadError = ref("");
const actionError = ref("");

const attributing = ref(false);
const handoffLoading = ref(false);
const handoffResult = ref<{ published: boolean; event_id?: string } | null>(null);
const selectedCaseIds = ref<string[]>([]);
const memberTableRef = ref<{ clearSelection: () => void } | null>(null);

const statusDialogVisible = ref(false);
const nextStatus = ref("open");
const statusBusy = ref(false);

const splitDialogVisible = ref(false);
const splitTitle = ref("");
const splitting = ref(false);

const reclusterDialogVisible = ref(false);
const reclustering = ref(false);

const memberDetailVisible = ref(false);
const activeMember = ref<CaseItem | null>(null);
const activeMemberLoading = ref(false);
const activeMemberError = ref("");

const STATUS_TRANSITIONS = ["open", "attributed", "fixing", "verified", "closed"] as const;

const breadcrumbs = computed<BreadcrumbItem[]>(() => [
  { label: t("cases.clusters.title"), to: "/cases/clusters" },
  { label: cluster.value?.title ?? t("cases.clusterDetail.title") },
]);

const clusterTitleMap = computed<Record<string, string>>(() =>
  cluster.value ? { [cluster.value.cluster_id]: cluster.value.title } : {},
);

const headerSubtitle = computed(() => {
  if (!cluster.value) return "";
  return [
    signalLabel(cluster.value.signal_bucket),
    cluster.value.root_cause_category
      ? rootCauseLabel(cluster.value.root_cause_category)
      : t("cases.clusterDetail.noRootCause"),
  ].join(" · ");
});

const attributionSource = computed(() =>
  cluster.value?.root_cause_category && cluster.value?.confidence !== null
    ? "llm"
    : "heuristic",
);

const attributionSummary = computed(() => {
  if (!cluster.value) return "";
  if (cluster.value.root_cause_summary) return cluster.value.root_cause_summary;
  return t("cases.clusterDetail.attributionNotReady");
});

const attributionActions = computed(() => {
  const recommendation = cluster.value?.recommendation;
  return recommendation ? [recommendation] : [];
});

const activeMemberIndex = computed(() => {
  if (!activeMember.value) return -1;
  return members.value.findIndex((m) => m.id === activeMember.value?.id);
});

function formatPv(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US").format(Math.round(value));
}

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `cases.clusters.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "open") return "warning";
  if (status === "attributed") return "accent";
  if (status === "fixing") return "info";
  if (status === "verified") return "success";
  return "neutral";
}

function rootCauseLabel(category: unknown): string {
  if (typeof category !== "string" || !category) return "—";
  const key = `cases.clusters.rootCause.${category}`;
  const translated = t(key);
  return translated === key ? category : translated;
}

function signalLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `cases.clusterDetail.signals.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function severityLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `cases.clusterDetail.severities.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function eventKindLabel(kind: unknown): string {
  if (typeof kind !== "string" || !kind) return "—";
  const key = `cases.clusterDetail.eventKinds.${kind}`;
  const translated = t(key);
  return translated === key ? kind : translated;
}

function formatEventSummary(event: CaseHistoryEvent): string {
  const payload =
    event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
      ? (event.payload as Record<string, unknown>)
      : {};
  if (event.kind === "transition" && event.to_status) {
    return t("cases.clusterDetail.eventSummaryTransition", { to: statusLabel(event.to_status) });
  }
  if (event.kind === "attribution") {
    const category = typeof payload.category === "string" ? rootCauseLabel(payload.category) : "—";
    return t("cases.clusterDetail.eventSummaryAttribution", { category });
  }
  if (event.kind === "handoff") {
    return t("cases.clusterDetail.eventSummaryHandoff");
  }
  if (event.kind === "merge") {
    const count = Array.isArray(payload.source_cluster_ids)
      ? payload.source_cluster_ids.length
      : Number(payload.merged_count ?? 2);
    return t("cases.clusterDetail.eventSummaryMerge", { count });
  }
  if (event.kind === "split") {
    const count = Number(payload.moved_cases ?? payload.count ?? 0);
    return t("cases.clusterDetail.eventSummarySplit", { count });
  }
  if (event.kind === "recluster") {
    return t("cases.clusterDetail.eventSummaryRecluster");
  }
  if (event.kind === "brief") {
    const track = typeof payload.track === "string" ? payload.track : "rules";
    const category =
      typeof payload.root_cause_category === "string"
        ? rootCauseLabel(payload.root_cause_category)
        : "—";
    return t("cases.clusterDetail.eventSummaryBrief", {
      track: t(`cases.clusterDetail.briefTracks.${track}`),
      category,
    });
  }
  if (typeof payload.type === "string" && payload.type) {
    return t("cases.clusterDetail.eventSummaryNote", { type: payload.type });
  }
  return eventKindLabel(event.kind);
}

async function loadEvents() {
  try {
    events.value = await casesApi.listClusterEvents(clusterId.value);
  } catch {
    events.value = [];
  }
}

async function loadRelation() {
  try {
    members.value = await casesApi.listCases({
      cluster_id: clusterId.value,
      limit: 200,
    });
  } catch {
    members.value = [];
  }
}

async function loadAll() {
  loading.value = true;
  loadError.value = "";
  actionError.value = "";
  try {
    cluster.value = await casesApi.getCluster(clusterId.value);
    await Promise.all([loadRelation(), loadEvents()]);
  } catch {
    loadError.value = t("cases.clusterDetail.loadFailed");
  } finally {
    loading.value = false;
  }
}

async function runAttribution() {
  attributing.value = true;
  actionError.value = "";
  try {
    const response = await casesApi.attributeCluster(clusterId.value);
    let updated =
      response && typeof response === "object" && "cluster_id" in response
        ? (response as CaseCluster)
        : await casesApi.getCluster(clusterId.value);
    try {
      const fetched = await casesApi.getCluster(clusterId.value);
      if (fetched.root_cause_category || !updated.root_cause_category) updated = fetched;
    } catch {
      // Keep the attribution mutation response when refresh fails.
    }
    for (let attempt = 0; attempt < 3 && !updated.root_cause_category; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      const fetched = await casesApi.getCluster(clusterId.value);
      if (fetched.root_cause_category) {
        updated = fetched;
        break;
      }
    }
    cluster.value = updated;
    await loadEvents();
    ElMessage.success(t("cases.clusterDetail.attributionDone"));
  } catch {
    actionError.value = t("cases.clusterDetail.attributionFailed");
  } finally {
    attributing.value = false;
  }
}

function openStatusDialog() {
  nextStatus.value = cluster.value?.status ?? "open";
  statusDialogVisible.value = true;
}

async function confirmStatusChange() {
  statusBusy.value = true;
  actionError.value = "";
  try {
    const updated = await casesApi.updateClusterStatus(clusterId.value, nextStatus.value);
    if (updated && typeof updated === "object" && "cluster_id" in updated) {
      cluster.value = updated;
    } else {
      cluster.value = await casesApi.getCluster(clusterId.value);
    }
    statusDialogVisible.value = false;
    await loadEvents();
    ElMessage.success(t("cases.clusterDetail.statusDone"));
  } catch {
    actionError.value = t("cases.clusterDetail.statusFailed");
  } finally {
    statusBusy.value = false;
  }
}

async function handoff() {
  handoffLoading.value = true;
  actionError.value = "";
  try {
    const result = await casesApi.handoffCluster(clusterId.value);
    handoffResult.value = result;
    await loadEvents();
    ElMessage.success(t("cases.clusterDetail.handoffDone"));
  } catch {
    actionError.value = t("cases.clusterDetail.handoffFailed");
  } finally {
    handoffLoading.value = false;
  }
}

function createEvalRound() {
  void router.push({
    path: "/eval/rounds",
    query: { cluster_id: clusterId.value },
  });
}

function onMemberSelection(rows: CaseItem[]) {
  selectedCaseIds.value = rows.map((row) => row.id);
}

function openSplitDialog() {
  if (selectedCaseIds.value.length === 0) {
    ElMessage.warning(t("cases.clusterDetail.splitRequiresSelection"));
    return;
  }
  splitTitle.value = "";
  splitDialogVisible.value = true;
}

async function confirmSplit() {
  if (selectedCaseIds.value.length === 0) return;
  splitting.value = true;
  actionError.value = "";
  try {
    await casesApi.splitCluster(clusterId.value, {
      case_ids: [...selectedCaseIds.value],
      ...(splitTitle.value.trim() ? { title: splitTitle.value.trim() } : {}),
    });
    splitDialogVisible.value = false;
    selectedCaseIds.value = [];
    memberTableRef.value?.clearSelection();
    ElMessage.success(t("cases.clusterDetail.splitDone"));
    await loadAll();
  } catch {
    actionError.value = t("cases.clusterDetail.splitFailed");
  } finally {
    splitting.value = false;
  }
}

async function confirmRecluster() {
  reclustering.value = true;
  actionError.value = "";
  try {
    await casesApi.reclusterCluster(clusterId.value);
    reclusterDialogVisible.value = false;
    ElMessage.success(t("cases.clusterDetail.reclusterDone"));
    await loadAll();
  } catch {
    actionError.value = t("cases.clusterDetail.reclusterFailed");
  } finally {
    reclustering.value = false;
  }
}

async function openMemberDetail(row: CaseItem, _column?: unknown, event?: MouseEvent) {
  const target = event?.target as HTMLElement | null;
  if (target?.closest("input,button,a,.el-checkbox")) return;
  if (!row?.id) return;
  activeMember.value = row;
  activeMemberError.value = "";
  memberDetailVisible.value = true;
  activeMemberLoading.value = true;
  try {
    activeMember.value = await casesApi.getCase(row.id);
  } catch {
    activeMemberError.value = t("cases.items.detailLoadFailed");
  } finally {
    activeMemberLoading.value = false;
  }
}

function goPrevMember() {
  if (activeMemberIndex.value > 0) {
    void openMemberDetail(members.value[activeMemberIndex.value - 1]!);
  }
}

function goNextMember() {
  if (activeMemberIndex.value >= 0 && activeMemberIndex.value < members.value.length - 1) {
    void openMemberDetail(members.value[activeMemberIndex.value + 1]!);
  }
}

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="cases-cluster-detail-page">
    <PageHeader
      :breadcrumbs="breadcrumbs"
      :title="cluster?.title ?? t('cases.clusterDetail.title')"
      :subtitle="headerSubtitle"
      @navigate="router.push"
    >
      <template v-if="cluster" #meta>
        <div class="sl-inline sl-wrap">
          <StatusBadge :label="statusLabel(cluster.status)" :tone="statusTone(cluster.status)" />
          <code class="cluster-id-chip">{{ clusterId }}</code>
        </div>
      </template>
      <template #actions>
        <div class="sl-toolbar">
          <ElButton data-test="cluster-change-status" @click="openStatusDialog">
            {{ t("cases.clusterDetail.changeStatusAction") }}
          </ElButton>
          <ElButton
            :loading="attributing"
            data-test="cluster-run-attribution"
            @click="runAttribution"
          >
            {{
              attributing
                ? t("cases.clusterDetail.attributionRunning")
                : cluster?.root_cause_category
                  ? t("cases.clusterDetail.attributionRerun")
                  : t("cases.clusterDetail.attributionRun")
            }}
          </ElButton>
          <ElButton
            :title="t('cases.clusterDetail.evalHint')"
            data-test="cluster-create-eval"
            @click="createEvalRound"
          >
            {{ t("cases.clusterDetail.evalAction") }}
          </ElButton>
          <ElButton
            type="primary"
            :loading="handoffLoading"
            data-test="cluster-handoff"
            @click="handoff"
          >
            {{
              handoffLoading
                ? t("cases.clusterDetail.handoffRunning")
                : t("cases.clusterDetail.handoffAction")
            }}
          </ElButton>
        </div>
      </template>
    </PageHeader>

    <ErrorState
      v-if="loadError"
      :title="t('common.loadingFailed')"
      :description="loadError"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />

    <template v-else-if="cluster">
      <p v-if="actionError" class="sl-form-error" role="alert" data-test="cluster-action-error">
        {{ actionError }}
      </p>

      <div class="sl-grid cluster-kpis">
        <MetricTile
          :label="t('cases.clusterDetail.kpiCases')"
          :value="cluster.case_count ?? 0"
          tone="accent"
          data-test="cluster-kpi-cases"
        />
        <MetricTile
          :label="t('cases.clusterDetail.kpiAffectedPv')"
          :value="formatPv(cluster.affected_pv ?? 0)"
          tone="warning"
          data-test="cluster-kpi-pv"
        />
        <MetricTile
          :label="t('cases.clusterDetail.kpiConfidence')"
          :value="typeof cluster.confidence === 'number' ? `${Math.round(cluster.confidence)}%` : '—'"
          tone="success"
          data-test="cluster-kpi-confidence"
        />
        <MetricTile
          :label="t('cases.clusterDetail.kpiLinkedVersion')"
          :value="cluster.linked_ruleset_version ?? t('cases.clusterDetail.notLinked')"
          tone="info"
          data-test="cluster-kpi-version"
        />
      </div>

      <AiInsightCard
        :title="t('cases.clusterDetail.attributionTitle')"
        :summary="attributionSummary"
        :recommended-actions="attributionActions"
        :source="attributionSource"
        :loading="attributing"
        data-test="cluster-attribution-card"
      >
        <div
          v-if="cluster.root_cause_category || cluster.linked_experiment_id || handoffResult"
          class="sl-stack"
          data-test="cluster-attribution-detail"
        >
          <div class="sl-inline sl-wrap">
            <StatusBadge
              v-if="cluster.root_cause_category"
              :label="`${t('cases.clusterDetail.attributionCategory')}: ${rootCauseLabel(cluster.root_cause_category)}`"
              tone="accent"
            />
            <span v-if="cluster.linked_experiment_id" class="sl-field__hint">
              {{ t("cases.clusterDetail.linkedExperiment") }}: {{ cluster.linked_experiment_id }}
            </span>
          </div>
          <div
            v-if="handoffResult"
            class="sl-banner"
            :class="handoffResult.published ? 'sl-banner--success' : 'sl-banner--warning'"
            data-test="cluster-handoff-result"
          >
            {{
              handoffResult.published
                ? t("cases.clusterDetail.handoffPublished")
                : t("cases.clusterDetail.handoffNotPublished")
            }}
          </div>
          <div class="sl-inline sl-wrap">
            <RouterLink
              class="sl-button sl-button--secondary sl-button--sm"
              :to="{ path: '/rules/sandbox', query: { cluster_id: clusterId } }"
              data-test="cluster-handoff-sandbox-link"
            >
              {{ t("cases.clusterDetail.handoffSandboxLink") }}
            </RouterLink>
            <RouterLink
              class="sl-button sl-button--secondary sl-button--sm"
              :to="{ path: '/overview/autopilot', query: { cluster_id: clusterId } }"
              data-test="cluster-handoff-autopilot-link"
            >
              {{ t("cases.clusterDetail.handoffAutopilotLink") }}
            </RouterLink>
          </div>
        </div>
      </AiInsightCard>

      <section class="sl-card sl-stack">
        <div class="sl-inline cluster-section-head">
          <h2 class="sl-card__title">{{ t("cases.clusterDetail.membersTitle") }}</h2>
          <div class="sl-inline">
            <ElButton
              :loading="splitting"
              :disabled="selectedCaseIds.length === 0"
              data-test="cluster-split"
              @click="openSplitDialog"
            >
              {{
                splitting
                  ? t("cases.clusterDetail.splitting")
                  : t("cases.clusterDetail.splitAction")
              }}
            </ElButton>
            <ElButton
              :loading="reclustering"
              data-test="cluster-recluster"
              @click="reclusterDialogVisible = true"
            >
              {{
                reclustering
                  ? t("cases.clusterDetail.reclustering")
                  : t("cases.clusterDetail.reclusterAction")
              }}
            </ElButton>
          </div>
        </div>
        <ElTable
          ref="memberTableRef"
          :data="members"
          row-key="id"
          :empty-text="t('cases.clusterDetail.membersEmpty')"
          data-test="cluster-members-table"
          style="width: 100%"
          @selection-change="onMemberSelection"
          @row-click="openMemberDetail"
        >
          <ElTableColumn type="selection" width="48" />
          <ElTableColumn :label="t('cases.clusterDetail.colQuery')" prop="query" min-width="200" />
          <ElTableColumn :label="t('cases.clusterDetail.colStatus')" width="110">
            <template #default="{ row }">
              <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.clusterDetail.colSeverity')" width="100">
            <template #default="{ row }">{{ severityLabel(row.severity) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.clusterDetail.colSignal')" width="110">
            <template #default="{ row }">{{ signalLabel(row.signal_type) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.clusterDetail.colPv')" width="110">
            <template #default="{ row }">{{ formatPv(row.affected_pv) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('cases.clusterDetail.colUpdatedAt')" width="170">
            <template #default="{ row }">{{ formatTime(row.updated_at) }}</template>
          </ElTableColumn>
        </ElTable>
      </section>

      <section class="sl-card sl-stack" data-test="cluster-events">
        <h2 class="sl-card__title">{{ t("cases.clusterDetail.eventsTitle") }}</h2>
        <ElTimeline v-if="events.length > 0">
          <ElTimelineItem
            v-for="event in events"
            :key="event.id"
            :timestamp="formatTime(event.created_at)"
            placement="top"
          >
            <div class="sl-stack" style="gap: 4px" :data-test="`cluster-event-${event.id}`">
              <div class="sl-inline sl-wrap">
                <StatusBadge :label="eventKindLabel(event.kind)" tone="info" />
                <span>{{ formatEventSummary(event) }}</span>
              </div>
              <details v-if="event.payload" class="cluster-event-raw">
                <summary class="sl-field__hint">{{ t("cases.clusterDetail.eventRawJson") }}</summary>
                <pre class="sl-textarea" style="overflow: auto; margin: 6px 0 0; font-size: 12px">{{ prettyJson(event.payload) }}</pre>
              </details>
            </div>
          </ElTimelineItem>
        </ElTimeline>
        <p v-else class="sl-card__description">{{ t("cases.clusterDetail.eventsEmpty") }}</p>
      </section>
    </template>

    <!-- Status Change Dialog -->
    <ElDialog
      v-model="statusDialogVisible"
      :title="t('cases.clusterDetail.statusDialogTitle')"
      width="440px"
      :close-on-click-modal="false"
      data-test="cluster-status-dialog"
    >
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.clusterDetail.statusSelectLabel") }}</span>
        <select v-model="nextStatus" class="sl-select" data-test="cluster-status-select">
          <option v-for="status in STATUS_TRANSITIONS" :key="status" :value="status">
            {{ statusLabel(status) }}
          </option>
        </select>
      </label>
      <template #footer>
        <ElButton @click="statusDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="statusBusy"
          data-test="cluster-status-confirm"
          @click="confirmStatusChange"
        >
          {{ t("cases.clusterDetail.statusConfirmAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Split Cluster Dialog -->
    <ElDialog
      v-model="splitDialogVisible"
      :title="t('cases.clusterDetail.splitDialogTitle')"
      width="460px"
      :close-on-click-modal="false"
      data-test="cluster-split-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">
          {{ t("cases.clusterDetail.splitDialogHint", { count: selectedCaseIds.length }) }}
        </p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.clusterDetail.splitTitleLabel") }}</span>
          <ElInput
            v-model="splitTitle"
            :placeholder="t('cases.clusterDetail.splitTitlePlaceholder')"
            data-test="cluster-split-title"
          />
        </label>
      </div>
      <template #footer>
        <ElButton @click="splitDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="splitting"
          data-test="cluster-split-confirm"
          @click="confirmSplit"
        >
          {{ t("cases.clusterDetail.splitConfirmAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Recluster Confirmation Dialog -->
    <ElDialog
      v-model="reclusterDialogVisible"
      :title="t('cases.clusterDetail.reclusterDialogTitle')"
      width="440px"
      :close-on-click-modal="false"
      data-test="cluster-recluster-dialog"
    >
      <p class="sl-card__description">{{ t("cases.clusterDetail.reclusterDialogHint") }}</p>
      <template #footer>
        <ElButton @click="reclusterDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="reclustering"
          data-test="cluster-recluster-confirm"
          @click="confirmRecluster"
        >
          {{ t("cases.clusterDetail.reclusterConfirmAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Member Badcase Detail Dialog -->
    <CaseDetailDialog
      v-model="memberDetailVisible"
      :item="activeMember"
      :loading="activeMemberLoading"
      :error="activeMemberError"
      :cluster-title-map="clusterTitleMap"
      :has-prev="activeMemberIndex > 0"
      :has-next="activeMemberIndex >= 0 && activeMemberIndex < members.length - 1"
      @prev="goPrevMember"
      @next="goNextMember"
    />
  </div>
</template>

<style scoped>
.cluster-kpis {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.cluster-id-chip {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}
.cluster-section-head {
  justify-content: space-between;
  flex-wrap: wrap;
}
.cluster-event-raw {
  cursor: pointer;
}
.sl-wrap {
  flex-wrap: wrap;
  gap: 8px;
}
@media (max-width: 960px) {
  .cluster-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
