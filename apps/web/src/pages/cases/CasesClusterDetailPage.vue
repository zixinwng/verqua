<script setup lang="ts">
import {
  ElButton,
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
import WorkflowGuide from "../../ui-kit/WorkflowGuide.vue";
import type { StatusTone, WorkflowStageItem } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";
import CasesStageNav from "./CasesStageNav.vue";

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
const statusBusy = ref("");
const selectedCaseIds = ref<string[]>([]);
const splitting = ref(false);
const reclustering = ref(false);
const memberTableRef = ref<{ clearSelection: () => void } | null>(null);

const STATUS_TRANSITIONS = ["open", "attributed", "fixing", "verified", "closed"] as const;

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

const attributionPatterns = computed(() => {
  const current = cluster.value;
  if (!current || !current.root_cause_category) return [];
  const patterns: string[] = [];
  patterns.push(
    `${t("cases.clusterDetail.attributionCategory")}: ${rootCauseLabel(current.root_cause_category)}`,
  );
  if (typeof current.confidence === "number") {
    patterns.push(
      `${t("cases.clusterDetail.attributionConfidence")}: ${Math.round(current.confidence)}%`,
    );
  }
  return patterns;
});

const attributionActions = computed(() => {
  const recommendation = cluster.value?.recommendation;
  return recommendation ? [recommendation] : [];
});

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
  if (status === "closed") return "neutral";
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
    // Poll for the attribution result to materialize on the cluster read model.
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

async function changeStatus(status: string) {
  statusBusy.value = status;
  actionError.value = "";
  try {
    const updated = await casesApi.updateClusterStatus(clusterId.value, status);
    if (updated && typeof updated === "object" && "cluster_id" in updated) {
      cluster.value = updated;
    } else {
      cluster.value = await casesApi.getCluster(clusterId.value);
    }
    await loadEvents();
    ElMessage.success(t("cases.clusterDetail.statusDone"));
  } catch {
    actionError.value = t("cases.clusterDetail.statusFailed");
  } finally {
    statusBusy.value = "";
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

async function splitSelected() {
  if (selectedCaseIds.value.length === 0) {
    ElMessage.warning(t("cases.clusterDetail.splitRequiresSelection"));
    return;
  }
  splitting.value = true;
  actionError.value = "";
  try {
    await casesApi.splitCluster(clusterId.value, {
      case_ids: [...selectedCaseIds.value],
    });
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

async function recluster() {
  reclustering.value = true;
  actionError.value = "";
  try {
    await casesApi.reclusterCluster(clusterId.value);
    ElMessage.success(t("cases.clusterDetail.reclusterDone"));
    await loadAll();
  } catch {
    actionError.value = t("cases.clusterDetail.reclusterFailed");
  } finally {
    reclustering.value = false;
  }
}

const clusterStages = computed<WorkflowStageItem[]>(() => {
  const status = cluster.value?.status ?? "open";
  const handedOff = status === "fixing" || status === "verified" || status === "closed";
  return [
    { key: "eval", label: t("loop.stages.eval"), status: "done" },
    { key: "cases", label: t("loop.stages.caseAttribution"), status: handedOff ? "done" : "current" },
    { key: "rules", label: t("loop.stages.rules"), status: handedOff ? "current" : "upcoming" },
    { key: "experiments", label: t("loop.stages.experiments"), status: status === "verified" || status === "closed" ? "done" : "upcoming" },
  ];
});

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="cases-cluster-detail-page">
    <PageHeader
      :eyebrow="t('cases.clusterDetail.eyebrow')"
      :title="cluster?.title ?? t('cases.clusterDetail.title')"
      :subtitle="clusterId"
    >
      <template v-if="cluster" #meta>
        <div class="sl-inline">
          <StatusBadge :label="statusLabel(cluster.status)" :tone="statusTone(cluster.status)" />
          <StatusBadge
            :label="signalLabel(cluster.signal_bucket)"
            tone="info"
          />
        </div>
      </template>
      <template #actions>
        <div class="sl-toolbar">
          <RouterLink
            class="sl-button sl-button--ghost sl-button--sm"
            to="/cases/clusters"
            data-test="cluster-detail-back"
          >
            {{ t("cases.clusterDetail.back") }}
          </RouterLink>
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
          <ElButton data-test="cluster-create-eval" @click="createEvalRound">
            {{ t("cases.clusterDetail.evalAction") }}
          </ElButton>
        </div>
      </template>
    </PageHeader>

    <CasesStageNav stage="clusters" />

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

      <WorkflowGuide
        :stages="clusterStages"
        :hint="t('loop.clusterGuideHint')"
      />

      <div class="sl-grid" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
        <MetricTile
          :label="t('cases.clusterDetail.kpiCases')"
          :value="cluster.case_count ?? 0"
          tone="accent"
          data-test="cluster-kpi-cases"
        />
        <MetricTile
          :label="t('cases.clusterDetail.kpiAffectedPv')"
          :value="cluster.affected_pv ?? 0"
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
        :degradation-patterns="attributionPatterns"
        :recommended-actions="attributionActions"
        :source="attributionSource"
        :loading="attributing"
        data-test="cluster-attribution-card"
      >
        <div class="sl-stack" data-test="cluster-attribution-detail">
          <span>
            {{ t("cases.clusterDetail.attributionCategory") }}:
            <strong>{{ rootCauseLabel(cluster.root_cause_category) }}</strong>
          </span>
          <span v-if="cluster.recommendation">
            {{ t("cases.clusterDetail.attributionRecommendation") }}:
            {{ cluster.recommendation }}
          </span>
        </div>
      </AiInsightCard>

      <section class="sl-card sl-stack" data-test="cluster-status-actions">
        <h2 class="sl-card__title">{{ t("cases.clusterDetail.statusTitle") }}</h2>
        <div class="sl-inline" style="flex-wrap: wrap">
          <ElButton
            v-for="status in STATUS_TRANSITIONS"
            :key="status"
            size="small"
            :type="cluster.status === status ? 'primary' : undefined"
            :disabled="cluster.status === status || statusBusy !== ''"
            :loading="statusBusy === status"
            :data-test="`cluster-status-${status}`"
            @click="changeStatus(status)"
          >
            {{ statusLabel(status) }}
          </ElButton>
        </div>
        <div class="sl-inline" style="flex-wrap: wrap">
          <span class="sl-field__hint">
            {{ t("cases.clusterDetail.linkedVersion") }}:
            {{ cluster.linked_ruleset_version ?? t("cases.clusterDetail.notLinked") }}
          </span>
          <span class="sl-field__hint">
            {{ t("cases.clusterDetail.linkedExperiment") }}:
            {{ cluster.linked_experiment_id ?? t("cases.clusterDetail.notLinked") }}
          </span>
        </div>
        <div v-if="handoffResult" class="sl-banner" :class="handoffResult.published ? 'sl-banner--success' : 'sl-banner--warning'" data-test="cluster-handoff-result">
          {{
            handoffResult.published
              ? t("cases.clusterDetail.handoffPublished")
              : t("cases.clusterDetail.handoffNotPublished")
          }}
        </div>
        <div class="sl-inline" style="flex-wrap: wrap">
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
        <p class="sl-card__description">{{ t("cases.clusterDetail.evalHint") }}</p>
      </section>

      <section class="sl-card sl-stack">
        <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
          <h2 class="sl-card__title">{{ t("cases.clusterDetail.membersTitle") }}</h2>
          <div class="sl-inline">
            <ElButton
              :loading="splitting"
              :disabled="selectedCaseIds.length === 0"
              data-test="cluster-split"
              @click="splitSelected"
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
              @click="recluster"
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
        >
          <ElTableColumn type="selection" width="48" />
          <ElTableColumn :label="t('cases.clusterDetail.colQuery')" prop="query" min-width="180" />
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
          <ElTableColumn :label="t('cases.clusterDetail.colPv')" prop="affected_pv" width="100" />
          <ElTableColumn :label="t('cases.clusterDetail.colUpdatedAt')" width="180">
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
              <div class="sl-inline" style="flex-wrap: wrap">
                <StatusBadge :label="eventKindLabel(event.kind)" tone="info" />
                <span v-if="event.from_status || event.to_status" class="sl-field__hint">
                  {{
                    t("cases.clusterDetail.eventFromTo", {
                      from: event.from_status ?? "—",
                      to: event.to_status ?? "—",
                    })
                  }}
                </span>
              </div>
              <pre
                v-if="event.payload"
                class="sl-textarea"
                style="overflow: auto; margin: 0; font-size: 12px"
              >{{ prettyJson(event.payload) }}</pre>
            </div>
          </ElTimelineItem>
        </ElTimeline>
        <p v-else class="sl-card__description">{{ t("cases.clusterDetail.eventsEmpty") }}</p>
      </section>
    </template>
  </div>
</template>
