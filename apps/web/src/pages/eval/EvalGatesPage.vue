<script setup lang="ts">
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElDrawer,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElSelect,
  ElTable,
  ElTableColumn,
  ElTag,
} from "element-plus";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRouter } from "vue-router";
import {
  evalApi,
  platformApi,
  rulesApi,
  type EvalGateRegressedQuery,
  type EvalGateRun,
  type EvalRound,
  type EvalRoundDetail,
  type QuerySet,
  type RuleRelease,
  type RuleSet,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();

const gatesState = useAsyncData(
  () =>
    evalApi.listGates(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as EvalGateRun[],
);

const explainerOpen = ref(false);
const rawJsonOpen = ref(false);
const dialogVisible = ref(false);
const saving = ref(false);
const formError = ref("");
const baselineRounds = ref<EvalRound[]>([]);
const rulesets = ref<RuleSet[]>([]);
const releases = ref<RuleRelease[]>([]);
const querySets = ref<QuerySet[]>([]);
const hasPassedCalibration = ref<boolean | null>(null);

const form = reactive({
  mode: "fast_llm" as "fast_llm" | "hybrid_async",
  baselineRoundId: "",
  rulesetId: "",
  rulesetVersion: "",
  querySetId: "",
  env: "primary" as "primary" | "staging",
  topK: 10,
  maxNdcgDrop: 0.02,
  maxSingleQueryDrop: 0.1,
  maxZeroResultIncrease: 0.05,
  minImprovedRatio: 0.6,
});

const drawerVisible = ref(false);
const activeGate = ref<EvalGateRun | null>(null);
const detailError = ref("");
const serpDiffVisible = ref(false);
const serpDiffQuery = ref<EvalGateRegressedQuery | null>(null);
const serpDiffLoading = ref(false);
const serpDiffError = ref("");
const serpBaselineDetail = ref<EvalRoundDetail | null>(null);
const serpCandidateDetail = ref<EvalRoundDetail | null>(null);
const gatePushing = ref(false);
const gatePushResult = ref<{ pushed: number; cluster_ids: string[] } | null>(null);
const gatePushError = ref("");
let pollTimer: ReturnType<typeof setInterval> | null = null;

const activeGateId = computed(() => activeGate.value?.gate_run_id ?? activeGate.value?.id ?? "");
const activeGatePolling = computed(() => {
  const status = activeGate.value?.status ?? "";
  return ["rating", "pending", "queued", "running"].includes(status);
});

const filteredReleases = computed(() => {
  if (!form.rulesetId) return releases.value;
  return releases.value.filter((rel) => rel.ruleset_id === form.rulesetId);
});

const thresholdCheckRows = computed(() => {
  const g = activeGate.value;
  if (!g) return [];
  const m = g.metrics;
  const th = (g.thresholds ?? {}) as Record<string, number>;
  const failed = new Set((g.failed_checks ?? []).map((x) => String(x)));
  return [
    {
      name: t("eval.gates.checkNames.ndcg_drop"),
      actual: typeof m?.ndcg_delta === "number" ? m.ndcg_delta.toFixed(3) : "—",
      threshold: `>= -${(th.max_ndcg_drop ?? 0.02).toFixed(2)}`,
      passed: !failed.has("ndcg_drop") && !failed.has("max_ndcg_drop"),
    },
    {
      name: t("eval.gates.checkNames.single_query_drop"),
      actual: String(m?.regressed_query_count ?? 0),
      threshold: `<= ${(th.max_single_query_drop ?? 0.1).toFixed(2)}`,
      passed: !failed.has("single_query_drop") && !failed.has("max_single_query_drop"),
    },
    {
      name: t("eval.gates.checkNames.zero_result_rate"),
      actual: typeof m?.zero_result_rate_delta === "number" ? m.zero_result_rate_delta.toFixed(3) : "—",
      threshold: `<= ${(th.max_zero_result_rate_increase ?? 0.05).toFixed(2)}`,
      passed: !failed.has("zero_result_rate_increase") && !failed.has("max_zero_result_rate_increase"),
    },
    {
      name: t("eval.gates.checkNames.target_improved_ratio"),
      actual: typeof m?.target_improved_ratio === "number" ? `${(m.target_improved_ratio * 100).toFixed(1)}%` : "—",
      threshold: `>= ${((th.min_improved_target_queries_ratio ?? 0.6) * 100).toFixed(0)}%`,
      passed: !failed.has("min_improved_target_queries_ratio") && !failed.has("target_improved_ratio"),
    },
  ];
});

const sourceRulesetVersion = computed(() =>
  typeof activeGate.value?.source_ref?.ruleset_version === "string"
    ? activeGate.value.source_ref.ruleset_version
    : "",
);

const sourceRulesetId = computed(() =>
  typeof activeGate.value?.source_ref?.ruleset_id === "string"
    ? activeGate.value.source_ref.ruleset_id
    : "",
);

const sourceQuerySetId = computed(() =>
  typeof activeGate.value?.source_ref?.query_set_id === "string"
    ? activeGate.value.source_ref.query_set_id
    : "",
);

const sourceClusterId = computed(() => {
  const clusters = activeGate.value?.source_ref?.cluster_ids;
  return Array.isArray(clusters) && typeof clusters[0] === "string" ? clusters[0] : "";
});

const passExperimentRoute = computed(() => ({
  path: "/experiments/new",
  query: {
    ...(sourceRulesetVersion.value
      ? { ruleset_version: sourceRulesetVersion.value }
      : {}),
    ...(sourceQuerySetId.value ? { query_set_id: sourceQuerySetId.value } : {}),
    ...(sourceClusterId.value ? { cluster_id: sourceClusterId.value } : {}),
  },
}));

function sandboxLink(query: string): { path: string; query: Record<string, string> } {
  return {
    path: "/rules/sandbox",
    query: {
      ...(sourceRulesetId.value ? { ruleset_id: sourceRulesetId.value } : {}),
      query,
    },
  };
}

function resolveItemGrade(
  itemRowId: string,
  judgments: Array<{ item_row_id: string; source: string; grade: number; created_at: string }>,
): number | null {
  const priority: Record<string, number> = {
    arbitration: 4,
    human: 3,
    reused: 2,
    llm: 1,
  };
  const votes = judgments
    .filter((j) => j.item_row_id === itemRowId && j.source !== "resample")
    .slice()
    .sort(
      (a, b) =>
        (priority[b.source] ?? 0) - (priority[a.source] ?? 0) ||
        (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0),
    );
  return votes[0]?.grade ?? null;
}

function diffItems(detail: EvalRoundDetail | null, query: EvalGateRegressedQuery | null) {
  if (!detail || !query) return [];
  const match =
    detail.queries.find((q) => q.id === query.query_id) ??
    detail.queries.find((q) => q.text === query.query);
  if (!match) return [];
  const judgments = detail.judgments ?? [];
  return match.items
    .slice()
    .sort((a, b) => a.rank - b.rank)
    .map((item) => ({
      id: item.id,
      rank: item.rank,
      title: item.title,
      item_id: item.item_id,
      grade: resolveItemGrade(item.id, judgments),
    }));
}

const baselineDiffItems = computed(() =>
  diffItems(serpBaselineDetail.value, serpDiffQuery.value),
);
const candidateDiffItems = computed(() =>
  diffItems(serpCandidateDetail.value, serpDiffQuery.value),
);

async function openRegressedDiff(row: unknown) {
  const query = row as EvalGateRegressedQuery;
  serpDiffQuery.value = query;
  serpDiffVisible.value = true;
  serpDiffError.value = "";
  serpBaselineDetail.value = null;
  serpCandidateDetail.value = null;
  const gate = activeGate.value;
  if (!gate) return;
  serpDiffLoading.value = true;
  try {
    const [baseline, candidate] = await Promise.all([
      gate.baseline_round_id
        ? evalApi.getRound(gate.baseline_round_id).catch(() => null)
        : Promise.resolve(null),
      gate.candidate_round_id
        ? evalApi.getRound(gate.candidate_round_id).catch(() => null)
        : Promise.resolve(null),
    ]);
    serpBaselineDetail.value = baseline;
    serpCandidateDetail.value = candidate;
  } catch {
    serpDiffError.value = t("eval.gates.serpDiffLoadFailed");
  } finally {
    serpDiffLoading.value = false;
  }
}

async function pushRegressedToCases(queries?: string[]) {
  const gate = activeGate.value;
  if (!gate) return;
  gatePushing.value = true;
  gatePushError.value = "";
  try {
    const result = await evalApi.pushGateRegressedToCases(
      gate.gate_run_id ?? gate.id,
      queries ? { queries } : {},
    );
    gatePushResult.value = result;
    ElMessage.success(t("eval.gates.pushRegressedDone", { count: result.pushed }));
  } catch {
    gatePushError.value = t("eval.gates.pushRegressedFailed");
    ElMessage.error(gatePushError.value);
  } finally {
    gatePushing.value = false;
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void gatesState.run();
  },
);

watch(
  () => form.rulesetId,
  (nextRulesetId) => {
    const firstRel = releases.value.find((rel) => rel.ruleset_id === nextRulesetId);
    form.rulesetVersion = firstRel ? firstRel.ruleset_version : "";
  },
);

watch(drawerVisible, (open) => {
  if (!open) stopPolling();
});

function verdictLabel(verdict: string | null | undefined): string {
  if (verdict === "pass") return t("eval.gates.verdictPass");
  if (verdict === "fail") return t("eval.gates.verdictFail");
  if (verdict === "inconclusive") return t("eval.gates.verdictInconclusive");
  return t("eval.gates.verdictPending");
}

function verdictTone(verdict: string | null | undefined): StatusTone {
  if (verdict === "pass") return "success";
  if (verdict === "fail") return "danger";
  if (verdict === "inconclusive") return "warning";
  return "neutral";
}

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `eval.gates.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "completed") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "accent";
  if (status === "queued") return "info";
  if (status === "rating" || status === "pending") return "warning";
  return "neutral";
}

function modeLabel(mode: unknown): string {
  if (typeof mode !== "string" || !mode) return "—";
  const key = `eval.gates.mode.${mode}`;
  const translated = t(key);
  return translated === key ? mode : translated;
}

function sourceSummary(sourceRef: Record<string, unknown> | null | undefined): string {
  if (!sourceRef || Object.keys(sourceRef).length === 0) return "—";
  const parts: string[] = [];
  if (typeof sourceRef.system === "string") parts.push(sourceRef.system);
  if (typeof sourceRef.ruleset_id === "string") parts.push(sourceRef.ruleset_id);
  if (typeof sourceRef.ruleset_version === "string") parts.push(`@${sourceRef.ruleset_version}`);
  return parts.length > 0 ? parts.join(" · ") : prettyJson(sourceRef);
}

function metricsSummary(metrics: EvalGateRun["metrics"]): string {
  if (!metrics) return "—";
  const parts: string[] = [];
  if (typeof metrics.candidate_ndcg === "number") parts.push(`NDCG ${metrics.candidate_ndcg.toFixed(3)}`);
  if (typeof metrics.baseline_ndcg === "number") parts.push(`vs ${metrics.baseline_ndcg.toFixed(3)}`);
  if (typeof metrics.ndcg_delta === "number") parts.push(`Δ ${metrics.ndcg_delta.toFixed(3)}`);
  if (typeof metrics.regressed_query_count === "number") parts.push(`regressed=${metrics.regressed_query_count}`);
  return parts.length > 0 ? parts.join(" ") : "—";
}

async function loadAll() {
  if (!projectStore.loaded) await projectStore.load();
  await gatesState.run();
}

async function openCreate() {
  form.mode = "fast_llm";
  form.baselineRoundId = "";
  form.rulesetId = "";
  form.rulesetVersion = "";
  form.querySetId = "";
  form.env = "primary";
  form.topK = 10;
  formError.value = "";
  dialogVisible.value = true;
  const pid = projectStore.activeProjectId;
  if (!pid) return;
  try {
    const [rList, rsList, relList, qsList, calList] = await Promise.all([
      evalApi.listProjectRounds(pid).catch(() => [] as EvalRound[]),
      rulesApi.listRulesets({ project_id: pid }).catch(() => [] as RuleSet[]),
      rulesApi.listReleases({ project_id: pid }).catch(() => [] as RuleRelease[]),
      platformApi.listQuerySets({ project_id: pid }).catch(() => [] as QuerySet[]),
      evalApi.listCalibrations(pid).catch(() => []),
    ]);
    baselineRounds.value = rList;
    rulesets.value = rsList;
    releases.value = relList;
    querySets.value = qsList;
    hasPassedCalibration.value = calList.some((c) => c.passed);
    if (rsList[0]) form.rulesetId = rsList[0].id;
    const firstRel = relList.find((r) => r.ruleset_id === form.rulesetId) ?? relList[0];
    if (firstRel) form.rulesetVersion = firstRel.ruleset_version;
    if (qsList[0]) form.querySetId = qsList[0].id;
  } catch {
    // Keep dialog usable
  }
}

async function submitGate() {
  formError.value = "";
  const activeProjectId = projectStore.activeProjectId;
  if (!activeProjectId) {
    formError.value = t("eval.gates.projectRequired");
    return;
  }
  if (!form.rulesetId.trim()) {
    formError.value = t("eval.gates.rulesetRequired");
    return;
  }
  if (!form.rulesetVersion.trim()) {
    formError.value = t("eval.gates.versionRequired");
    return;
  }
  if (!form.querySetId) {
    formError.value = t("eval.gates.queriesRequired");
    return;
  }
  saving.value = true;
  try {
    const body: Record<string, unknown> = {
      project_id: activeProjectId,
      idempotency_key: `web-gate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      mode: form.mode,
      query_set_id: form.querySetId,
      env: form.env,
      top_k: form.topK,
      thresholds: {
        max_ndcg_drop: form.maxNdcgDrop,
        max_single_query_drop: form.maxSingleQueryDrop,
        max_zero_result_rate_increase: form.maxZeroResultIncrease,
        min_improved_target_queries_ratio: form.minImprovedRatio,
      },
      source_ref: {
        system: "rulepilot",
        ruleset_id: form.rulesetId.trim(),
        ruleset_version: form.rulesetVersion.trim(),
        query_set_id: form.querySetId,
      },
    };
    if (form.baselineRoundId) body.baseline_round_id = form.baselineRoundId;
    await evalApi.createGate(activeProjectId, body);
    dialogVisible.value = false;
    ElMessage.success(t("eval.gates.createSucceeded"));
    await gatesState.run();
  } catch (err) {
    formError.value = err instanceof Error ? err.message : t("eval.gates.createFailed");
  } finally {
    saving.value = false;
  }
}

function stopPolling() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPollingIfNeeded() {
  stopPolling();
  if (!drawerVisible.value || !activeGatePolling.value) return;
  pollTimer = setInterval(() => {
    if (activeGateId.value) void loadGateDetail(activeGateId.value);
  }, 3000);
}

async function loadGateDetail(gateRunId: string) {
  try {
    const gate = await evalApi.getGate(gateRunId);
    activeGate.value = gate;
    detailError.value = "";
    startPollingIfNeeded();
  } catch {
    detailError.value = t("eval.gates.detailLoadFailed");
  }
}

async function openGateDetail(row: unknown) {
  const gate = row as EvalGateRun;
  drawerVisible.value = true;
  rawJsonOpen.value = false;
  activeGate.value = gate;
  detailError.value = "";
  serpDiffVisible.value = false;
  gatePushResult.value = null;
  gatePushError.value = "";
  await loadGateDetail(gate.gate_run_id ?? gate.id);
}

onMounted(loadAll);
onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="sl-stack" data-test="eval-gates-page">
    <PageHeader
      :eyebrow="t('eval.gates.eyebrow')"
      :title="t('eval.gates.title')"
      :subtitle="t('eval.gates.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="gate-create" @click="openCreate">
          {{ t("eval.gates.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <div class="gates-explainer" data-test="gates-explainer-banner">
      <div class="gates-explainer-head">
        <div class="gates-explainer-title-wrap">
          <strong>{{ t("eval.gates.explainerTitle") }}</strong>
          <span v-if="!explainerOpen" class="gates-explainer-summary">
            {{ t("eval.gates.explainerSummary") }}
          </span>
        </div>
        <ElButton link type="primary" @click="explainerOpen = !explainerOpen">
          {{ explainerOpen ? t("eval.gates.explainerCollapse") : t("eval.gates.explainerExpand") }}
        </ElButton>
      </div>
      <div v-if="explainerOpen" class="gates-explainer-body">
        <p>{{ t("eval.gates.explainerBody") }}</p>
        <p class="sl-field__hint">{{ t("eval.gates.explainerTrigger") }}</p>
      </div>
    </div>

    <ErrorState
      v-if="gatesState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('eval.gates.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <ElTable
      v-else
      :data="gatesState.data.value"
      v-loading="gatesState.loading.value"
      :empty-text="t('common.empty')"
      data-test="eval-gates-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('eval.gates.colId')" min-width="150">
        <template #default="{ row }">
          <span style="font-family: var(--font-mono)">{{ row.gate_run_id ?? row.id }}</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colMode')" width="130">
        <template #default="{ row }">{{ row.mode ? modeLabel(row.mode) : "—" }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colVerdict')" width="110">
        <template #default="{ row }">
          <StatusBadge :label="verdictLabel(row.verdict)" :tone="verdictTone(row.verdict)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colStatus')" width="110">
        <template #default="{ row }">
          <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colSource')" min-width="190">
        <template #default="{ row }">{{ sourceSummary(row.source_ref) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colMetrics')" min-width="190">
        <template #default="{ row }">{{ metricsSummary(row.metrics) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colCreatedAt')" width="160">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colActions')" width="110">
        <template #default="{ row }">
          <ElButton
            size="small"
            :data-test="`gate-detail-${row.gate_run_id ?? row.id}`"
            @click="openGateDetail(row)"
          >
            {{ t("eval.gates.viewDetail") }}
          </ElButton>
        </template>
      </ElTableColumn>
      <template #empty>
        <EmptyState :title="t('eval.gates.empty')" :description="t('eval.gates.emptyHint')" />
      </template>
    </ElTable>

    <ElDialog
      v-model="dialogVisible"
      :title="t('eval.gates.form.title')"
      width="680px"
      :close-on-click-modal="false"
      data-test="gate-create-dialog"
    >
      <div class="sl-stack">
        <ElAlert
          v-if="form.mode === 'fast_llm' && hasPassedCalibration === false"
          type="warning"
          :title="t('eval.gates.calibrationWarning')"
          show-icon
          :closable="false"
        >
          <RouterLink to="/eval/calibration">{{ t("eval.gates.goCalibrate") }}</RouterLink>
        </ElAlert>
        <ElTag v-else-if="form.mode === 'fast_llm' && hasPassedCalibration === true" type="success" style="align-self: flex-start">
          {{ t("eval.gates.calibratedReady") }}
        </ElTag>

        <div class="sl-form-grid">
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.form.mode") }}</span>
            <ElSelect v-model="form.mode" style="width: 100%" data-test="gate-form-mode">
              <ElOption value="fast_llm" :label="modeLabel('fast_llm')" />
              <ElOption value="hybrid_async" :label="modeLabel('hybrid_async')" />
            </ElSelect>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.querySetLabel") }}</span>
            <ElSelect
              v-model="form.querySetId"
              filterable
              :placeholder="t('eval.gates.querySetPlaceholder')"
              style="width: 100%"
              data-test="gate-form-query-set"
            >
              <ElOption
                v-for="qs in querySets"
                :key="qs.id"
                :value="qs.id"
                :label="`${qs.name} (${qs.item_count ?? 0})`"
              />
            </ElSelect>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.rulesetLabel") }}</span>
            <ElSelect
              v-model="form.rulesetId"
              filterable
              :placeholder="t('eval.gates.rulesetPlaceholder')"
              style="width: 100%"
              data-test="gate-form-ruleset-id"
            >
              <ElOption
                v-for="rs in rulesets"
                :key="rs.id"
                :value="rs.id"
                :label="`${rs.name} (${rs.slug})`"
              />
            </ElSelect>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.releaseLabel") }}</span>
            <ElSelect
              v-model="form.rulesetVersion"
              filterable
              allow-create
              :placeholder="t('eval.gates.releasePlaceholder')"
              style="width: 100%"
              data-test="gate-form-ruleset-version"
            >
              <ElOption
                v-for="rel in filteredReleases"
                :key="rel.ruleset_version"
                :value="rel.ruleset_version"
                :label="`${rel.ruleset_version} (${rel.status})`"
              />
            </ElSelect>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.envLabel") }}</span>
            <ElSelect v-model="form.env" style="width: 100%">
              <ElOption value="primary" :label="t('eval.gates.envPrimary')" />
              <ElOption value="staging" :label="t('eval.gates.envStaging')" />
            </ElSelect>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.topKLabel") }}</span>
            <ElInputNumber v-model="form.topK" :min="1" :max="50" style="width: 100%" />
          </div>
          <div class="sl-field" style="grid-column: span 2">
            <span class="sl-field__label">{{ t("eval.gates.form.baseline") }}</span>
            <ElSelect
              v-model="form.baselineRoundId"
              clearable
              filterable
              :placeholder="t('eval.gates.form.baselineNone')"
              style="width: 100%"
              data-test="gate-form-baseline"
            >
              <ElOption v-for="round in baselineRounds" :key="round.id" :value="round.id" :label="round.name" />
            </ElSelect>
          </div>
        </div>

        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.gates.thresholdsTitle") }}</span>
          <div class="sl-form-grid">
            <div class="sl-field">
              <span class="sl-field__hint">{{ t("eval.gates.thresholdMaxNdcgDrop") }}</span>
              <ElInputNumber v-model="form.maxNdcgDrop" :min="0" :max="1" :step="0.01" style="width: 100%" />
            </div>
            <div class="sl-field">
              <span class="sl-field__hint">{{ t("eval.gates.thresholdMaxSingleDrop") }}</span>
              <ElInputNumber v-model="form.maxSingleQueryDrop" :min="0" :max="1" :step="0.05" style="width: 100%" />
            </div>
            <div class="sl-field">
              <span class="sl-field__hint">{{ t("eval.gates.thresholdMaxZeroRate") }}</span>
              <ElInputNumber v-model="form.maxZeroResultIncrease" :min="0" :max="1" :step="0.01" style="width: 100%" />
            </div>
            <div class="sl-field">
              <span class="sl-field__hint">{{ t("eval.gates.thresholdMinImproved") }}</span>
              <ElInputNumber v-model="form.minImprovedRatio" :min="0" :max="1" :step="0.05" style="width: 100%" />
            </div>
          </div>
        </div>

        <p v-if="formError" class="sl-form-error" role="alert" data-test="gate-form-error">
          {{ formError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="dialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="saving"
          data-test="gate-form-submit"
          @click="submitGate"
        >
          {{ saving ? t("common.saving") : t("common.submit") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="serpDiffVisible"
      :title="t('eval.gates.serpDiffTitle')"
      width="820px"
      data-test="gate-serp-diff-dialog"
    >
      <div class="sl-stack">
        <div v-if="serpDiffQuery" class="sl-inline" style="flex-wrap: wrap">
          <strong>{{ serpDiffQuery.query }}</strong>
          <ElTag size="small" type="info">{{ serpDiffQuery.role }}</ElTag>
          <ElTag size="small" type="warning">
            {{ t("eval.gates.regressedDelta", { delta: serpDiffQuery.delta.toFixed(3) }) }}
          </ElTag>
        </div>
        <p v-if="serpDiffError" class="sl-form-error" role="alert">{{ serpDiffError }}</p>
        <p v-if="serpDiffLoading" class="sl-field__hint">{{ t("common.loading") }}</p>
        <template v-else-if="serpDiffQuery">
          <div
            v-if="baselineDiffItems.length === 0 && candidateDiffItems.length === 0"
            class="sl-banner sl-banner--info"
            data-test="gate-serp-diff-unavailable"
          >
            {{ t("eval.gates.serpDiffUnavailable") }}
          </div>
          <div v-else class="gate-diff-grid">
            <section class="sl-card sl-stack" data-test="gate-serp-baseline">
              <h3 class="sl-card__title">{{ t("eval.gates.serpBaselineTitle") }}</h3>
              <div
                v-for="item in baselineDiffItems"
                :key="`b-${item.id}`"
                class="gate-diff-row"
              >
                <span class="gate-diff-rank">#{{ item.rank }}</span>
                <span class="gate-diff-title">{{ item.title }}</span>
                <ElTag size="small" type="info">
                  {{ item.grade === null ? t("eval.gates.unratedLabel") : item.grade }}
                </ElTag>
              </div>
              <span v-if="baselineDiffItems.length === 0" class="sl-field__hint">
                {{ t("eval.gates.serpDiffSideUnavailable") }}
              </span>
            </section>
            <section class="sl-card sl-stack" data-test="gate-serp-candidate">
              <h3 class="sl-card__title">{{ t("eval.gates.serpCandidateTitle") }}</h3>
              <div
                v-for="item in candidateDiffItems"
                :key="`c-${item.id}`"
                class="gate-diff-row"
              >
                <span class="gate-diff-rank">#{{ item.rank }}</span>
                <span class="gate-diff-title">{{ item.title }}</span>
                <ElTag size="small" type="info">
                  {{ item.grade === null ? t("eval.gates.unratedLabel") : item.grade }}
                </ElTag>
              </div>
              <span v-if="candidateDiffItems.length === 0" class="sl-field__hint">
                {{ t("eval.gates.serpDiffSideUnavailable") }}
              </span>
            </section>
          </div>
          <div class="sl-inline" style="flex-wrap: wrap">
            <ElButton
              size="small"
              :loading="gatePushing"
              data-test="gate-serp-push-cases"
              @click="pushRegressedToCases([serpDiffQuery.query])"
            >
              {{ t("eval.gates.pushRegressedAction") }}
            </ElButton>
            <RouterLink
              class="sl-button sl-button--secondary sl-button--sm"
              :to="sandboxLink(serpDiffQuery.query)"
              data-test="gate-serp-sandbox-link"
            >
              {{ t("eval.gates.openSandboxAction") }}
            </RouterLink>
          </div>
        </template>
      </div>
      <template #footer>
        <ElButton @click="serpDiffVisible = false">{{ t("common.close") }}</ElButton>
      </template>
    </ElDialog>

    <ElDrawer
      v-model="drawerVisible"
      :title="t('eval.gates.detailTitle')"
      size="660px"
    >
      <div v-if="detailError" class="sl-form-error" role="alert">{{ detailError }}</div>
      <div v-if="activeGate" class="sl-stack" data-test="gate-detail-drawer">
        <header class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
          <strong style="font-family: var(--font-mono)">{{ activeGate.gate_run_id }}</strong>
          <div class="sl-inline">
            <StatusBadge :label="verdictLabel(activeGate.verdict)" :tone="verdictTone(activeGate.verdict)" />
            <StatusBadge :label="statusLabel(activeGate.status)" :tone="statusTone(activeGate.status)" />
          </div>
        </header>

        <div class="sl-inline" style="gap: 8px; flex-wrap: wrap">
          <ElButton
            v-if="activeGate.baseline_round_id"
            size="small"
            @click="router.push(`/eval/rounds/${activeGate.baseline_round_id}`)"
          >
            {{ t("eval.gates.viewBaselineRound") }}
          </ElButton>
          <ElButton
            v-if="activeGate.candidate_round_id"
            size="small"
            @click="router.push(`/eval/rounds/${activeGate.candidate_round_id}`)"
          >
            {{ t("eval.gates.viewCandidateRound") }}
          </ElButton>
          <ElButton
            v-if="activeGate.candidate_round_id && activeGate.status !== 'completed'"
            size="small"
            type="primary"
            @click="router.push(`/eval/tasks?round_id=${activeGate.candidate_round_id}`)"
          >
            {{ t("eval.gates.goToTasks") }}
          </ElButton>
        </div>

        <section
          v-if="activeGate.verdict === 'pass' && sourceRulesetVersion"
          class="sl-card sl-stack"
          data-test="gate-pass-actions"
        >
          <h3 class="sl-card__title">{{ t("eval.gates.passActionsTitle") }}</h3>
          <p class="sl-card__description">{{ t("eval.gates.passActionsHint") }}</p>
          <div class="sl-inline" style="flex-wrap: wrap">
            <RouterLink
              class="sl-button sl-button--secondary sl-button--sm"
              :to="{
                path: '/rules/releases',
                query: { tab: 'rulesets', version: sourceRulesetVersion },
              }"
              data-test="gate-to-approval-link"
            >
              {{ t("eval.gates.goApprovalAction") }}
            </RouterLink>
            <RouterLink
              class="sl-button sl-button--primary sl-button--sm"
              :to="passExperimentRoute"
              data-test="gate-create-experiment-link"
            >
              {{ t("eval.gates.createExperimentAction") }}
            </RouterLink>
          </div>
        </section>

        <ElAlert
          v-if="activeGate.failed_checks.includes('insufficient_data')"
          type="warning"
          :title="t('eval.gates.insufficientDataHint')"
          show-icon
          :closable="false"
        />

        <div v-if="activeGatePolling" class="sl-banner sl-banner--info">
          {{ t("eval.gates.pollingHint") }}
        </div>

        <div class="sl-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
          <MetricTile
            :label="t('eval.gates.kpis.baselineNdcg')"
            :value="typeof activeGate.metrics?.baseline_ndcg === 'number' ? activeGate.metrics.baseline_ndcg.toFixed(3) : '—'"
            tone="info"
            data-test="gate-metric-baseline"
          />
          <MetricTile
            :label="t('eval.gates.kpis.candidateNdcg')"
            :value="typeof activeGate.metrics?.candidate_ndcg === 'number' ? activeGate.metrics.candidate_ndcg.toFixed(3) : '—'"
            tone="accent"
            data-test="gate-metric-candidate"
          />
          <MetricTile
            :label="t('eval.gates.kpis.ndcgDelta')"
            :value="typeof activeGate.metrics?.ndcg_delta === 'number' ? activeGate.metrics.ndcg_delta.toFixed(3) : '—'"
            tone="success"
            data-test="gate-metric-delta"
          />
          <MetricTile
            :label="t('eval.gates.kpis.zeroRateDelta')"
            :value="typeof activeGate.metrics?.zero_result_rate_delta === 'number' ? activeGate.metrics.zero_result_rate_delta.toFixed(3) : '—'"
            tone="neutral"
          />
          <MetricTile
            :label="t('eval.gates.kpis.improvedRatio')"
            :value="typeof activeGate.metrics?.target_improved_ratio === 'number' ? `${(activeGate.metrics.target_improved_ratio * 100).toFixed(1)}%` : '—'"
            tone="accent"
          />
          <MetricTile
            :label="t('eval.gates.kpis.regressedCount')"
            :value="activeGate.metrics?.regressed_query_count ?? 0"
            tone="warning"
          />
        </div>

        <section class="sl-card sl-stack">
          <h3 class="sl-card__title">{{ t("eval.gates.checkTableTitle") }}</h3>
          <ElTable :data="thresholdCheckRows" size="small">
            <ElTableColumn prop="name" :label="t('eval.gates.checkColName')" min-width="150" />
            <ElTableColumn prop="actual" :label="t('eval.gates.checkColActual')" width="100" />
            <ElTableColumn prop="threshold" :label="t('eval.gates.checkColThreshold')" width="110" />
            <ElTableColumn :label="t('eval.gates.checkColStatus')" width="90">
              <template #default="{ row }">
                <ElTag size="small" :type="row.passed ? 'success' : 'danger'">
                  {{ row.passed ? t("eval.gates.checkPass") : t("eval.gates.checkFail") }}
                </ElTag>
              </template>
            </ElTableColumn>
          </ElTable>
        </section>

        <section class="sl-card sl-stack">
          <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
            <h3 class="sl-card__title">{{ t("eval.gates.regressedQueriesTitle") }}</h3>
            <ElButton
              v-if="activeGate.regressed_queries.length > 0"
              size="small"
              :loading="gatePushing"
              data-test="gate-push-all-cases"
              @click="pushRegressedToCases()"
            >
              {{ t("eval.gates.pushAllRegressedAction") }}
            </ElButton>
          </div>
          <ElTable
            :data="activeGate.regressed_queries"
            :empty-text="t('eval.gates.noRegressedQueries')"
            size="small"
            style="width: 100%"
            data-test="gate-regressed-table"
            @row-click="openRegressedDiff"
          >
            <ElTableColumn :label="t('eval.gates.regressedColQuery')" prop="query" min-width="130" />
            <ElTableColumn :label="t('eval.gates.regressedColRole')" prop="role" width="90" />
            <ElTableColumn :label="t('eval.gates.regressedColBase')" prop="base_score" width="90" />
            <ElTableColumn :label="t('eval.gates.regressedColTarget')" prop="target_score" width="90" />
            <ElTableColumn :label="t('eval.gates.regressedColDelta')" prop="delta" width="90" />
            <ElTableColumn :label="t('eval.gates.colActions')" min-width="260">
              <template #default="{ row }">
                <div class="sl-inline" style="flex-wrap: wrap">
                  <ElButton
                    size="small"
                    link
                    type="primary"
                    :data-test="`gate-regressed-query-${row.query_id}`"
                    @click.stop="openRegressedDiff(row)"
                  >
                    {{ t("eval.gates.serpDiffAction") }}
                  </ElButton>
                  <ElButton
                    size="small"
                    link
                    :loading="gatePushing"
                    :data-test="`gate-push-regressed-${row.query_id}`"
                    @click.stop="pushRegressedToCases([row.query])"
                  >
                    {{ t("eval.gates.pushRegressedAction") }}
                  </ElButton>
                  <RouterLink
                    :to="sandboxLink(row.query)"
                    :data-test="`gate-sandbox-link-${row.query_id}`"
                  >
                    {{ t("eval.gates.openSandboxAction") }}
                  </RouterLink>
                </div>
              </template>
            </ElTableColumn>
          </ElTable>
          <p v-if="gatePushError" class="sl-form-error" role="alert">{{ gatePushError }}</p>
          <div
            v-if="gatePushResult"
            class="sl-banner sl-banner--success sl-stack"
            data-test="gate-push-result"
          >
            <span>{{ t("eval.gates.pushRegressedDone", { count: gatePushResult.pushed }) }}</span>
            <div v-if="gatePushResult.cluster_ids.length > 0" class="sl-inline" style="flex-wrap: wrap">
              <span>{{ t("eval.gates.pushClustersLabel") }}</span>
              <RouterLink
                v-for="cluster in gatePushResult.cluster_ids"
                :key="cluster"
                :to="`/cases/clusters/${cluster}`"
                :data-test="`gate-push-cluster-${cluster}`"
              >
                {{ cluster }}
              </RouterLink>
            </div>
            <RouterLink to="/cases/clusters">{{ t("eval.roundDetail.lowScore.viewClusters") }}</RouterLink>
          </div>
        </section>

        <section class="sl-card sl-stack">
          <div class="sl-inline" style="justify-content: space-between">
            <h3 class="sl-card__title">{{ t("eval.gates.sourceRefTitle") }}</h3>
            <ElButton link type="primary" @click="rawJsonOpen = !rawJsonOpen">
              {{ t("eval.gates.rawJsonToggle") }}
            </ElButton>
          </div>
          <pre v-if="rawJsonOpen" class="sl-textarea" style="overflow: auto">{{ prettyJson({ source_ref: activeGate.source_ref, metrics: activeGate.metrics }) }}</pre>
        </section>
      </div>
      <template #footer>
        <ElButton @click="drawerVisible = false">{{ t("common.close") }}</ElButton>
      </template>
    </ElDrawer>
  </div>
</template>

<style scoped>
.gates-explainer {
  border: 1px solid var(--line);
  background: var(--surface-raised);
  border-radius: var(--radius-md);
  padding: 10px 16px;
}
.gates-explainer-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.gates-explainer-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.gates-explainer-summary {
  font-size: 12.5px;
  color: var(--text-muted);
}
.gates-explainer-body {
  margin-top: 8px;
  font-size: 13px;
  color: var(--text-muted);
  line-height: 1.55;
}
.gates-explainer-body p {
  margin: 0 0 4px;
}

.gate-diff-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.gate-diff-row {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
  font-size: 13px;
}
.gate-diff-rank {
  font-family: var(--font-mono);
  color: var(--text-muted);
}
.gate-diff-title {
  overflow-wrap: anywhere;
}
@media (max-width: 760px) {
  .gate-diff-grid {
    grid-template-columns: 1fr;
  }
}
</style>
