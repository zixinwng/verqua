<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElDrawer,
  ElMessage,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import {
  casesApi,
  rulesApi,
  type AutopilotRun,
  type CaseCluster,
  type RuleSet,
  type RuleSuggestion,
} from "../api/client";
import LlmFallbackBanner from "../components/LlmFallbackBanner.vue";
import { useAsyncData } from "../composables/useAsyncData";
import { useProjectStore } from "../stores/project";
import EmptyState from "../ui-kit/EmptyState.vue";
import ErrorState from "../ui-kit/ErrorState.vue";
import PageHeader from "../ui-kit/PageHeader.vue";
import StatusBadge from "../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../ui-kit/types";
import { formatTime, prettyJson } from "../utils/format";
import { formatStatusLabel } from "../utils/labels";
import { formatRulePayload } from "../utils/ruleFormat";

const { t } = useI18n();
const route = useRoute();
const projectStore = useProjectStore();

const projectQuery = () =>
  projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {};

const rulesetsState = useAsyncData(
  () => rulesApi.listRulesets(projectQuery()),
  [] as RuleSet[],
);
const clustersState = useAsyncData(
  () => casesApi.listClusters({ limit: 100, ...projectQuery() }),
  [] as CaseCluster[],
);
const runsState = useAsyncData(
  () => rulesApi.listAutopilotRuns(projectQuery()),
  [] as AutopilotRun[],
);
const suggestionsState = useAsyncData(
  () => rulesApi.listAiSuggestions(projectQuery()),
  [] as RuleSuggestion[],
);

const clusterTitleMap = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const cluster of clustersState.data.value) {
    map[cluster.cluster_id] = cluster.title;
  }
  return map;
});

const rulesetNameMap = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const ruleset of rulesetsState.data.value) {
    map[ruleset.id] = ruleset.name;
  }
  return map;
});

function clusterLabel(clusterId: string | null | undefined): string {
  if (!clusterId) return "—";
  return clusterTitleMap.value[clusterId] ?? clusterId;
}

function rulesetName(rulesetId: string | null | undefined): string {
  if (!rulesetId) return t("overview.autopilot.defaultRuleset");
  return rulesetNameMap.value[rulesetId] ?? rulesetId;
}

function suggestionTargetTitle(row: RuleSuggestion): string {
  if (row.source_cluster_id) {
    return clusterTitleMap.value[row.source_cluster_id] ?? row.source_cluster_id;
  }
  return row.source_query ?? row.source_case_id ?? "—";
}

function suggestionQueryHint(row: RuleSuggestion): string {
  if (!row.source_cluster_id || !row.source_query) return "";
  return row.source_query === suggestionTargetTitle(row) ? "" : row.source_query;
}

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}

interface SuggestionRuleSummary {
  index: number;
  label: string;
  summary: string;
  pattern: string;
}

function suggestionRuleSummaries(row: RuleSuggestion): SuggestionRuleSummary[] {
  return (row.rules ?? []).map((rule) => ({
    index: rule.index,
    label: ruleTypeLabel(rule.type),
    summary: formatRulePayload(rule, t),
    pattern: `${rule.match?.mode ?? ""}:${rule.match?.pattern ?? ""}`,
  }));
}

const TERMINAL_SUGGESTION_STATUSES = new Set(["accepted", "dismissed", "failed"]);

function isPendingSuggestion(row: RuleSuggestion): boolean {
  return !TERMINAL_SUGGESTION_STATUSES.has(String(row.status));
}

const defaultClusterId =
  typeof route.query.cluster_id === "string" ? route.query.cluster_id : "";

const startVisible = ref(false);
const starting = ref(false);
const startError = ref("");
const startForm = reactive({
  rulesetId: "",
  clusterId: "",
  query: "",
  requestGate: true,
});

const detailVisible = ref(false);
const activeRun = ref<AutopilotRun | null>(null);
const detailError = ref("");
const busyRunId = ref("");

const POLLABLE_STATUSES = new Set([
  "queued",
  "generating",
  "validating",
  "previewing",
  "awaiting_adoption",
  "version_created",
  "waiting_gate",
]);

let pollTimer: ReturnType<typeof setInterval> | null = null;

const hasActiveRuns = computed(() => {
  if (runsState.data.value.some((run) => POLLABLE_STATUSES.has(String(run.status)))) {
    return true;
  }
  return Boolean(
    detailVisible.value &&
      activeRun.value &&
      POLLABLE_STATUSES.has(String(activeRun.value.status)),
  );
});

function stopPolling() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function refreshActive() {
  await runsState.run();
  if (detailVisible.value && activeRun.value?.run_id) {
    try {
      activeRun.value = await rulesApi.getAutopilotRun(activeRun.value.run_id);
    } catch {
      // Keep last detail snapshot when polling fails transiently.
    }
  }
}

function syncPolling() {
  stopPolling();
  if (!hasActiveRuns.value) return;
  pollTimer = setInterval(() => {
    void refreshActive();
  }, 3000);
}

watch(hasActiveRuns, syncPolling);

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `overview.autopilot.status.${status}`;
  const translated = t(key);
  return translated === key ? formatStatusLabel(status) : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "completed") return "success";
  if (status === "cancelled") return "neutral";
  if (
    status === "generation_failed" ||
    status === "validation_failed" ||
    status === "preview_failed" ||
    status === "version_failed" ||
    status === "gate_failed"
  ) {
    return "danger";
  }
  if (status === "waiting_gate" || status === "awaiting_adoption") return "warning";
  if (status === "version_created") return "accent";
  return "info";
}

function stepStatusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `overview.autopilot.stepStatuses.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function stepNameLabel(name: unknown): string {
  if (typeof name !== "string" || !name) return "—";
  const key = `overview.autopilot.steps.${name}`;
  const translated = t(key);
  return translated === key ? name : translated;
}

function stepStatusTone(status: unknown): StatusTone {
  if (status === "succeeded") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "accent";
  if (status === "skipped") return "neutral";
  return "info";
}

function suggestionStatusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `overview.autopilot.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function openStart() {
  startForm.rulesetId = rulesetsState.data.value[0]?.id ?? "";
  startForm.clusterId = defaultClusterId;
  startForm.query = "";
  startForm.requestGate = true;
  startError.value = "";
  startVisible.value = true;
}

async function submitStart() {
  startError.value = "";
  if (!startForm.rulesetId.trim()) {
    startError.value = t("overview.autopilot.rulesetRequired");
    return;
  }
  const clusterId = startForm.clusterId.trim();
  const query = startForm.query.trim();
  if (!clusterId && !query) {
    startError.value = t("overview.autopilot.contextRequired");
    return;
  }
  starting.value = true;
  try {
    await rulesApi.startAutopilotRun({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      ruleset_id: startForm.rulesetId.trim(),
      ...(clusterId ? { source_cluster_id: clusterId } : {}),
      ...(query ? { query } : {}),
      request_gate: startForm.requestGate,
    });
    startVisible.value = false;
    ElMessage.success(t("overview.autopilot.startSucceeded"));
    await runsState.run();
  } catch {
    startError.value = t("overview.autopilot.startFailed");
  } finally {
    starting.value = false;
  }
}

async function loadRunDetail(runId: string) {
  try {
    activeRun.value = await rulesApi.getAutopilotRun(runId);
    detailError.value = "";
  } catch {
    detailError.value = t("overview.autopilot.detailLoadFailed");
  }
}

async function openDetail(row: unknown) {
  const run = row as AutopilotRun;
  activeRun.value = run;
  detailVisible.value = true;
  detailError.value = "";
  if (run.run_id) await loadRunDetail(run.run_id);
}

async function resumeRun(row: unknown) {
  const run = row as AutopilotRun;
  if (!run.run_id) return;
  busyRunId.value = run.run_id;
  try {
    const updated = await rulesApi.resumeAutopilotRun(run.run_id, {});
    ElMessage.success(t("overview.autopilot.resumeDone"));
    if (detailVisible.value && activeRun.value?.run_id === run.run_id && updated) {
      activeRun.value = updated;
    }
    await runsState.run();
  } catch {
    ElMessage.error(t("overview.autopilot.resumeFailed"));
  } finally {
    busyRunId.value = "";
  }
}

async function cancelRun(row: unknown) {
  const run = row as AutopilotRun;
  if (!run.run_id) return;
  busyRunId.value = run.run_id;
  try {
    const updated = await rulesApi.cancelAutopilotRun(run.run_id);
    ElMessage.success(t("overview.autopilot.cancelDone"));
    if (detailVisible.value && activeRun.value?.run_id === run.run_id && updated) {
      activeRun.value = updated;
    }
    await runsState.run();
  } catch {
    ElMessage.error(t("overview.autopilot.cancelFailed"));
  } finally {
    busyRunId.value = "";
  }
}

const acceptVisible = ref(false);
const acceptTarget = ref<RuleSuggestion | null>(null);
const acceptRulesetId = ref("");
const accepting = ref(false);
const acceptError = ref("");
const dismissVisible = ref(false);
const dismissTarget = ref<RuleSuggestion | null>(null);
const dismissing = ref(false);
const dismissError = ref("");

function openAccept(row: RuleSuggestion) {
  acceptTarget.value = row;
  const hasRowRuleset =
    Boolean(row.ruleset_id) &&
    rulesetsState.data.value.some((ruleset) => ruleset.id === row.ruleset_id);
  acceptRulesetId.value = hasRowRuleset
    ? (row.ruleset_id ?? "")
    : (rulesetsState.data.value[0]?.id ?? row.ruleset_id ?? "");
  acceptError.value = "";
  acceptVisible.value = true;
}

async function confirmAccept() {
  const target = acceptTarget.value;
  if (!target) return;
  acceptError.value = "";
  const rulesetId = acceptRulesetId.value.trim();
  if (!rulesetId) {
    acceptError.value = t("overview.autopilot.rulesetRequired");
    return;
  }
  accepting.value = true;
  try {
    const indexes = (target.rules ?? [])
      .map((rule) => rule.index)
      .sort((left, right) => left - right);
    const result = await rulesApi.acceptSuggestion(target.suggestion_id, {
      ruleset_id: rulesetId,
      ...(indexes.length > 0 ? { accepted_indexes: indexes } : {}),
    });
    ElMessage.success(
      result.duplicate
        ? t("overview.autopilot.acceptDuplicate")
        : t("overview.autopilot.acceptSucceeded"),
    );
    acceptVisible.value = false;
    acceptTarget.value = null;
    await Promise.all([suggestionsState.run(), runsState.run()]);
  } catch {
    acceptError.value = t("overview.autopilot.acceptFailed");
  } finally {
    accepting.value = false;
  }
}

function openDismiss(row: RuleSuggestion) {
  dismissTarget.value = row;
  dismissError.value = "";
  dismissVisible.value = true;
}

async function confirmDismiss() {
  const target = dismissTarget.value;
  if (!target) return;
  dismissError.value = "";
  dismissing.value = true;
  try {
    await rulesApi.dismissSuggestion(target.suggestion_id);
    ElMessage.success(t("overview.autopilot.dismissSucceeded"));
    dismissVisible.value = false;
    dismissTarget.value = null;
    await Promise.all([suggestionsState.run(), runsState.run()]);
  } catch {
    dismissError.value = t("overview.autopilot.dismissFailed");
  } finally {
    dismissing.value = false;
  }
}

const FIELD_LABEL_KEYS: Record<string, string> = {
  cluster_id: "overview.autopilot.fields.clusterId",
  case_id: "overview.autopilot.fields.caseId",
  query: "overview.autopilot.fields.query",
  request_gate: "overview.autopilot.fields.requestGate",
  source_query: "overview.autopilot.fields.sourceQuery",
  cluster_context: "overview.autopilot.fields.clusterContext",
  anomalies: "overview.autopilot.fields.anomalies",
  top_k: "overview.autopilot.fields.topK",
  ruleset: "overview.autopilot.fields.ruleset",
  conflicts: "overview.autopilot.fields.conflicts",
  result: "overview.autopilot.fields.result",
  blocking: "overview.autopilot.fields.blocking",
  warnings: "overview.autopilot.fields.warnings",
  rules: "overview.autopilot.fields.rules",
  blocklist_version: "overview.autopilot.fields.blocklistVersion",
  effective_query: "overview.autopilot.fields.effectiveQuery",
  expanded_queries: "overview.autopilot.fields.expandedQueries",
  items: "overview.autopilot.fields.items",
  total: "overview.autopilot.fields.total",
  before_items: "overview.autopilot.fields.beforeItems",
  after_items: "overview.autopilot.fields.afterItems",
  matched_rules: "overview.autopilot.fields.matchedRules",
  connector: "overview.autopilot.fields.connector",
  code: "overview.autopilot.fields.code",
  message: "overview.autopilot.fields.message",
  step: "overview.autopilot.fields.step",
  details: "overview.autopilot.fields.details",
  ruleset_id: "overview.autopilot.fields.rulesetId",
  ruleset_version: "overview.autopilot.fields.rulesetVersion",
  gate_run_id: "overview.autopilot.fields.gateRunId",
  experiment_id: "overview.autopilot.fields.experimentId",
};

interface StructuredEntry {
  key: string;
  label: string;
  value: string;
}

function fieldLabelSegment(segment: string): string {
  const key = FIELD_LABEL_KEYS[segment];
  if (!key) return segment;
  const translated = t(key);
  return translated === key ? segment : translated;
}

function displayFieldPath(path: string): string {
  return path.split(".").map(fieldLabelSegment).join(" · ");
}

function structuredScalar(key: string, value: unknown): string {
  if (typeof value === "boolean") return value ? t("common.yes") : t("common.no");
  if (typeof value === "string") {
    if (key === "cluster_id") return clusterLabel(value);
    if (key === "ruleset_id") return rulesetNameMap.value[value] ?? value;
    if (key === "step") return stepNameLabel(value);
    return value;
  }
  if (typeof value === "number") return String(value);
  return "—";
}

function structuredArray(entries: unknown[]): string {
  if (entries.every((entry) => ["string", "number", "boolean"].includes(typeof entry))) {
    return entries.length === 0
      ? t("overview.autopilot.itemCount", { count: 0 })
      : entries.map((entry) => String(entry)).join(", ");
  }
  return t("overview.autopilot.itemCount", { count: entries.length });
}

function flattenStructured(value: unknown, prefix = "", depth = 0): StructuredEntry[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const rows: StructuredEntry[] = [];
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const label = displayFieldPath(path);
    if (entry === null || entry === undefined) {
      rows.push({ key: path, label, value: "—" });
    } else if (Array.isArray(entry)) {
      rows.push({ key: path, label, value: structuredArray(entry) });
    } else if (typeof entry === "object") {
      if (depth >= 1) {
        const children = Object.keys(entry as Record<string, unknown>).map((child) =>
          displayFieldPath(`${path}.${child}`),
        );
        rows.push({
          key: path,
          label,
          value: children.length > 0 ? children.join("、") : "—",
        });
      } else {
        const nested = flattenStructured(entry, path, depth + 1);
        if (nested.length > 0) rows.push(...nested);
        else rows.push({ key: path, label, value: "—" });
      }
    } else {
      rows.push({ key: path, label, value: structuredScalar(key, entry) });
    }
  }
  return rows;
}

const sourceEntries = computed(() => flattenStructured(activeRun.value?.source ?? {}));
const previewEntries = computed(() =>
  flattenStructured(activeRun.value?.preview_snapshot ?? {}),
);
const errorEntries = computed(() => flattenStructured(activeRun.value?.error ?? {}));

async function loadAll() {
  if (!projectStore.loaded) await projectStore.load();
  await Promise.all([
    rulesetsState.run(),
    clustersState.run(),
    runsState.run(),
    suggestionsState.run(),
  ]);
  syncPolling();
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void loadAll();
  },
);

onMounted(loadAll);
onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="sl-stack" data-test="autopilot-page">
    <PageHeader
      :eyebrow="t('overview.autopilot.eyebrow')"
      :title="t('overview.autopilot.title')"
      :subtitle="t('overview.autopilot.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="autopilot-start" @click="openStart">
          {{ t("overview.autopilot.startAction") }}
        </ElButton>
      </template>
    </PageHeader>
    <LlmFallbackBanner />
    <p class="sl-card__description">{{ t("overview.autopilot.runHint") }}</p>
    <p v-if="hasActiveRuns" class="sl-field__hint" data-test="autopilot-poll-hint">
      {{ t("overview.autopilot.pollHint") }}
    </p>

    <ErrorState
      v-if="runsState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('overview.autopilot.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <template v-else>
      <section class="sl-stack">
        <h2 class="sl-card__title">{{ t("overview.autopilot.runsTitle") }}</h2>
        <ElTable
          :data="runsState.data.value"
          v-loading="runsState.loading.value"
          row-key="run_id"
          :empty-text="t('overview.autopilot.emptyRuns')"
          style="width: 100%"
          data-test="autopilot-runs-table"
        >
          <ElTableColumn :label="t('overview.autopilot.colId')" width="150">
            <template #default="{ row }">
              <span style="font-family: var(--font-mono); font-size: 12px">
                {{ row.run_id }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colSuggestion')" width="150">
            <template #default="{ row }">
              <span style="font-family: var(--font-mono); font-size: 12px">
                {{ row.suggestion_id ?? "—" }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colRuleset')" width="160">
            <template #default="{ row }">
              {{ rulesetName(row.ruleset_id) }}
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colStatus')" width="130">
            <template #default="{ row }">
              <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colCurrentStep')" width="130">
            <template #default="{ row }">{{ stepNameLabel(row.current_step) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colVersion')" width="150">
            <template #default="{ row }">
              <span style="font-family: var(--font-mono); font-size: 12px">
                {{ row.ruleset_version ?? "—" }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colStart')" width="180">
            <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colActions')" min-width="280">
            <template #default="{ row }">
              <div class="sl-inline" style="flex-wrap: wrap">
                <ElButton
                  size="small"
                  :data-test="`autopilot-detail-${row.run_id}`"
                  @click="openDetail(row)"
                >
                  {{ t("overview.autopilot.viewDetail") }}
                </ElButton>
                <ElButton
                  size="small"
                  :loading="busyRunId === row.run_id"
                  :disabled="row.status === 'completed' || row.status === 'cancelled'"
                  :data-test="`autopilot-resume-${row.run_id}`"
                  @click="resumeRun(row)"
                >
                  {{
                    busyRunId === row.run_id
                      ? t("overview.autopilot.resuming")
                      : t("overview.autopilot.resumeAction")
                  }}
                </ElButton>
                <ElButton
                  size="small"
                  type="danger"
                  :loading="busyRunId === row.run_id"
                  :disabled="row.status === 'completed' || row.status === 'cancelled'"
                  :data-test="`autopilot-cancel-${row.run_id}`"
                  @click="cancelRun(row)"
                >
                  {{
                    busyRunId === row.run_id
                      ? t("overview.autopilot.cancelling")
                      : t("overview.autopilot.cancelAction")
                  }}
                </ElButton>
              </div>
            </template>
          </ElTableColumn>
          <template #empty>
            <EmptyState :title="t('overview.autopilot.emptyRuns')" />
          </template>
        </ElTable>
      </section>

      <section class="sl-stack">
        <h2 class="sl-card__title">{{ t("overview.autopilot.suggestionsTitle") }}</h2>
        <ElTable
          :data="suggestionsState.data.value"
          v-loading="suggestionsState.loading.value"
          row-key="suggestion_id"
          :empty-text="t('overview.autopilot.emptySuggestions')"
          style="width: 100%"
          data-test="autopilot-suggestions-table"
        >
          <ElTableColumn :label="t('common.id')" width="150">
            <template #default="{ row }">
              <span style="font-family: var(--font-mono); font-size: 12px">
                {{ row.suggestion_id }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colTarget')" min-width="190">
            <template #default="{ row }">
              <div class="sl-stack" style="gap: 2px">
                <strong>{{ suggestionTargetTitle(row as RuleSuggestion) }}</strong>
                <span
                  v-if="suggestionQueryHint(row as RuleSuggestion)"
                  class="sl-field__hint"
                >
                  {{ suggestionQueryHint(row as RuleSuggestion) }}
                </span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colRuleset')" min-width="150">
            <template #default="{ row }">
              {{ rulesetName(row.ruleset_id) }}
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colRules')" min-width="280">
            <template #default="{ row }">
              <div
                v-if="suggestionRuleSummaries(row as RuleSuggestion).length > 0"
                class="sl-stack"
                style="gap: 6px"
              >
                <div
                  v-for="rule in suggestionRuleSummaries(row as RuleSuggestion)"
                  :key="rule.index"
                  class="sl-inline"
                  style="flex-wrap: wrap; gap: 6px"
                >
                  <StatusBadge :label="rule.label" tone="info" />
                  <span>{{ rule.summary }}</span>
                  <span class="sl-field__hint">{{ rule.pattern }}</span>
                </div>
              </div>
              <span v-else>—</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.suggestionsProvider')" width="130">
            <template #default="{ row }">{{ row.provider ?? "—" }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colStatus')" width="120">
            <template #default="{ row }">
              <StatusBadge
                :label="suggestionStatusLabel(row.status)"
                :tone="row.status === 'accepted' ? 'success' : row.status === 'dismissed' ? 'neutral' : 'warning'"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colCreated')" width="170">
            <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('overview.autopilot.colActions')" width="170">
            <template #default="{ row }">
              <div v-if="isPendingSuggestion(row as RuleSuggestion)" class="sl-inline">
                <ElButton
                  size="small"
                  type="primary"
                  :data-test="`autopilot-suggestion-accept-${row.suggestion_id}`"
                  @click="openAccept(row as RuleSuggestion)"
                >
                  {{ t("overview.autopilot.acceptAction") }}
                </ElButton>
                <ElButton
                  size="small"
                  :data-test="`autopilot-suggestion-dismiss-${row.suggestion_id}`"
                  @click="openDismiss(row as RuleSuggestion)"
                >
                  {{ t("overview.autopilot.dismissAction") }}
                </ElButton>
              </div>
              <span v-else>—</span>
            </template>
          </ElTableColumn>
          <template #empty>
            <EmptyState :title="t('overview.autopilot.emptySuggestions')" />
          </template>
        </ElTable>
      </section>
    </template>

    <ElDialog
      v-model="startVisible"
      :title="t('overview.autopilot.startTitle')"
      width="560px"
      :close-on-click-modal="false"
      data-test="autopilot-start-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">{{ t("overview.autopilot.startDialogHint") }}</p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("overview.autopilot.formRuleset") }}</span>
          <select
            v-model="startForm.rulesetId"
            class="sl-select"
            data-test="autopilot-form-ruleset"
          >
            <option value="">{{ t("overview.autopilot.formRulesetPlaceholder") }}</option>
            <option v-for="ruleset in rulesetsState.data.value" :key="ruleset.id" :value="ruleset.id">
              {{ ruleset.name }} ({{ ruleset.slug }})
            </option>
          </select>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("overview.autopilot.formCluster") }}</span>
          <select
            v-model="startForm.clusterId"
            class="sl-select"
            data-test="autopilot-form-cluster"
          >
            <option value="">{{ t("overview.autopilot.formClusterPlaceholder") }}</option>
            <option
              v-for="cluster in clustersState.data.value"
              :key="cluster.cluster_id"
              :value="cluster.cluster_id"
            >
              {{ cluster.title }} ({{ cluster.cluster_id }})
            </option>
          </select>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("overview.autopilot.formQuery") }}</span>
          <input
            v-model="startForm.query"
            class="sl-input"
            :placeholder="t('overview.autopilot.formQueryPlaceholder')"
            data-test="autopilot-form-query"
          />
        </label>
        <label class="sl-inline" style="gap: 8px">
          <input
            v-model="startForm.requestGate"
            type="checkbox"
            data-test="autopilot-form-request-gate"
          />
          <span>{{ t("overview.autopilot.requestGate") }}</span>
        </label>
        <p v-if="startError" class="sl-form-error" role="alert" data-test="autopilot-form-error">
          {{ startError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="startVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="starting"
          data-test="autopilot-form-submit"
          @click="submitStart"
        >
          {{ starting ? t("overview.autopilot.starting") : t("overview.autopilot.startSubmit") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="acceptVisible"
      :title="t('overview.autopilot.acceptDialogTitle')"
      width="560px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="autopilot-accept-dialog">
        <p class="sl-card__description">{{ t("overview.autopilot.acceptDialogHint") }}</p>
        <span v-if="acceptTarget" class="sl-field__hint">
          {{ suggestionTargetTitle(acceptTarget) }} · {{ rulesetName(acceptTarget.ruleset_id) }}
        </span>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("overview.autopilot.acceptTargetRuleset") }}</span>
          <select
            v-model="acceptRulesetId"
            class="sl-select"
            data-test="autopilot-accept-ruleset"
          >
            <option value="">{{ t("overview.autopilot.formRulesetPlaceholder") }}</option>
            <option
              v-for="ruleset in rulesetsState.data.value"
              :key="ruleset.id"
              :value="ruleset.id"
            >
              {{ ruleset.name }} ({{ ruleset.slug }})
            </option>
          </select>
        </label>
        <p v-if="acceptError" class="sl-form-error" role="alert" data-test="autopilot-accept-error">
          {{ acceptError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="acceptVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="accepting"
          data-test="autopilot-accept-confirm"
          @click="confirmAccept"
        >
          {{
            accepting
              ? t("overview.autopilot.accepting")
              : t("overview.autopilot.acceptConfirm")
          }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="dismissVisible"
      :title="t('overview.autopilot.dismissDialogTitle')"
      width="480px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="autopilot-dismiss-dialog">
        <p class="sl-card__description">{{ t("overview.autopilot.dismissDialogHint") }}</p>
        <span v-if="dismissTarget" class="sl-field__hint">
          {{ suggestionTargetTitle(dismissTarget) }}
        </span>
        <p v-if="dismissError" class="sl-form-error" role="alert" data-test="autopilot-dismiss-error">
          {{ dismissError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="dismissVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="danger"
          :loading="dismissing"
          data-test="autopilot-dismiss-confirm"
          @click="confirmDismiss"
        >
          {{
            dismissing
              ? t("overview.autopilot.dismissing")
              : t("overview.autopilot.dismissConfirm")
          }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDrawer
      v-model="detailVisible"
      :title="t('overview.autopilot.detailTitle')"
      size="680px"
      data-test="autopilot-detail-drawer"
    >
      <div v-if="activeRun" class="sl-stack autopilot-detail">
        <p v-if="detailError" class="sl-form-error" role="alert">{{ detailError }}</p>
        <div class="sl-inline" style="flex-wrap: wrap">
          <StatusBadge :label="statusLabel(activeRun.status)" :tone="statusTone(activeRun.status)" />
          <span class="sl-field__hint">{{ activeRun.run_id }}</span>
        </div>

        <section
          class="sl-card sl-stack autopilot-detail__section"
          style="gap: 8px"
          data-test="autopilot-detail-info"
        >
          <h3 class="sl-card__title">{{ t("overview.autopilot.runInfoTitle") }}</h3>
          <div class="autopilot-detail__grid">
            <div class="autopilot-detail__field">
              <span class="sl-field__label">{{ t("overview.autopilot.suggestionId") }}</span>
              <code data-test="autopilot-detail-suggestion">{{ activeRun.suggestion_id ?? "—" }}</code>
            </div>
            <div class="autopilot-detail__field">
              <span class="sl-field__label">{{ t("overview.autopilot.colRuleset") }}</span>
              <span>{{ rulesetName(activeRun.ruleset_id) }}</span>
            </div>
            <div class="autopilot-detail__field">
              <span class="sl-field__label">{{ t("overview.autopilot.rulesetVersion") }}</span>
              <code>{{ activeRun.ruleset_version ?? "—" }}</code>
            </div>
            <div class="autopilot-detail__field">
              <span class="sl-field__label">{{ t("overview.autopilot.gateRunId") }}</span>
              <code>{{ activeRun.gate_run_id ?? "—" }}</code>
            </div>
            <div class="autopilot-detail__field">
              <span class="sl-field__label">{{ t("overview.autopilot.createdBy") }}</span>
              <span>{{ activeRun.created_by ?? "—" }}</span>
            </div>
            <div class="autopilot-detail__field">
              <span class="sl-field__label">{{ t("common.createdAt") }}</span>
              <span>{{ formatTime(activeRun.created_at) }}</span>
            </div>
          </div>
        </section>

        <section
          class="sl-card sl-stack autopilot-detail__section"
          style="gap: 8px"
          data-test="autopilot-detail-source"
        >
          <h3 class="sl-card__title">{{ t("overview.autopilot.sourceInfo") }}</h3>
          <p v-if="sourceEntries.length === 0" class="sl-card__description">—</p>
          <div v-else class="autopilot-detail__grid">
            <div v-for="entry in sourceEntries" :key="entry.key" class="autopilot-detail__field">
              <span class="sl-field__label">{{ entry.label }}</span>
              <span>{{ entry.value }}</span>
            </div>
          </div>
        </section>

        <section
          v-if="activeRun.error"
          class="sl-card sl-stack autopilot-detail__section"
          style="gap: 8px"
          data-test="autopilot-error-card"
        >
          <h3 class="sl-card__title">{{ t("overview.autopilot.errorInfo") }}</h3>
          <div class="autopilot-detail__grid">
            <div v-for="entry in errorEntries" :key="entry.key" class="autopilot-detail__field">
              <span class="sl-field__label">{{ entry.label }}</span>
              <span class="sl-form-error">{{ entry.value }}</span>
            </div>
          </div>
        </section>

        <section class="sl-card sl-stack autopilot-detail__section" style="gap: 8px" data-test="autopilot-steps">
          <h3 class="sl-card__title">{{ t("overview.autopilot.stepsTitle") }}</h3>
          <p v-if="!activeRun.steps || activeRun.steps.length === 0" class="sl-card__description">
            {{ t("overview.autopilot.noSteps") }}
          </p>
          <div v-else class="sl-stack">
            <div
              v-for="step in activeRun.steps"
              :key="step.name"
              class="sl-card sl-stack"
              style="gap: 6px"
              :data-test="`autopilot-step-${step.name}`"
            >
              <div class="sl-inline" style="flex-wrap: wrap">
                <strong>{{ stepNameLabel(step.name) }}</strong>
                <StatusBadge :label="stepStatusLabel(step.status)" :tone="stepStatusTone(step.status)" />
                <span class="sl-field__hint">
                  {{ t("overview.autopilot.stepAttempts") }}: {{ step.attempts }}
                </span>
              </div>
              <span class="sl-field__hint">
                {{ t("overview.autopilot.stepStartedAt") }}: {{ formatTime(step.started_at) }} ·
                {{ t("overview.autopilot.stepFinishedAt") }}: {{ formatTime(step.finished_at) }}
              </span>
              <span v-if="step.output_ref" class="sl-field__hint">
                {{ t("overview.autopilot.outputRef") }}: {{ step.output_ref }}
              </span>
              <span v-if="step.error_code || step.error_message" class="sl-form-error">
                {{ t("overview.autopilot.stepError") }}: {{ step.error_code }} {{ step.error_message }}
              </span>
            </div>
          </div>
        </section>

        <section
          v-if="activeRun.preview_snapshot"
          class="sl-card sl-stack autopilot-detail__section"
          style="gap: 8px"
          data-test="autopilot-preview"
        >
          <h3 class="sl-card__title">{{ t("overview.autopilot.previewSnapshotTitle") }}</h3>
          <p v-if="previewEntries.length === 0" class="sl-card__description">—</p>
          <div v-else class="autopilot-detail__grid">
            <div v-for="entry in previewEntries" :key="entry.key" class="autopilot-detail__field">
              <span class="sl-field__label">{{ entry.label }}</span>
              <span>{{ entry.value }}</span>
            </div>
          </div>
        </section>

        <details class="autopilot-detail__debug" data-test="autopilot-detail-raw-debug">
          <summary class="sl-field__label">{{ t("overview.autopilot.rawDebug") }}</summary>
          <div class="sl-stack" style="margin-top: 8px">
            <span class="sl-field__label">{{ t("overview.autopilot.sourceInfo") }}</span>
            <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(activeRun.source ?? {}) }}</pre>
            <span class="sl-field__label">{{ t("overview.autopilot.previewSnapshotTitle") }}</span>
            <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(activeRun.preview_snapshot ?? {}) }}</pre>
            <span class="sl-field__label">{{ t("overview.autopilot.errorInfo") }}</span>
            <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(activeRun.error ?? {}) }}</pre>
          </div>
        </details>
      </div>
    </ElDrawer>
  </div>
</template>

<style scoped>
.autopilot-detail__section {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
}

.autopilot-detail__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 16px;
  font-size: 13px;
}

.autopilot-detail__field {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  word-break: break-word;
}

.autopilot-detail__debug {
  padding-top: 4px;
  cursor: pointer;
}

@media (max-width: 720px) {
  .autopilot-detail__grid {
    grid-template-columns: 1fr;
  }
}
</style>
