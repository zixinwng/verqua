<script setup lang="ts">
import { ElAlert, ElButton, ElDialog, ElDropdownItem, ElMessage, ElTable, ElTableColumn, ElTag } from "element-plus";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import {
  ApiError,
  evalApi,
  type EvalGateRegressedQuery,
  type EvalGateRun,
  type EvalRoundDetail,
} from "../../api/client";
import { aiAnswerApi } from "../../api/ai-answer";
import AdvancedJsonDisclosure from "../../ui-kit/AdvancedJsonDisclosure.vue";
import AppSkeleton from "../../ui-kit/AppSkeleton.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import RowActionsMenu from "../../ui-kit/RowActionsMenu.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { BreadcrumbItem, StatusTone } from "../../ui-kit/types";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();

const gateId = computed(() => String(route.params.id ?? ""));
const breadcrumbs = computed<BreadcrumbItem[]>(() => [
  { label: t("eval.gates.title"), to: "/eval/gates" },
  { label: t("uxStandards.eval.gateDetailTitle") },
]);
const activeGate = ref<EvalGateRun | null>(null);
const loading = ref(true);
const detailError = ref("");
const notFound = ref(false);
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
let pollTicks = 0;
const MAX_POLL_TICKS = 200;

const activeGatePolling = computed(() => {
  const status = activeGate.value?.status ?? "";
  return ["rating", "pending", "queued", "running"].includes(status);
});

const isAiAnswerGate = computed(() => activeGate.value?.mode === "ai_answer_5dim");
const sourceAiAnswerVersion = computed(() =>
  typeof activeGate.value?.source_ref?.prompt_version === "string"
    ? activeGate.value.source_ref.prompt_version
    : "",
);

const thresholdCheckRows = computed(() => {
  const g = activeGate.value;
  if (!g) return [];
  const m = (g.metrics ?? {}) as Record<string, unknown>;
  const th = (g.thresholds ?? {}) as Record<string, number>;
  const failed = new Set(
    (g.failed_checks ?? []).map((x) =>
      x && typeof x === "object" && "check" in x
        ? String((x as { check: unknown }).check)
        : String(x),
    ),
  );
  if (g.mode === "ai_answer_5dim") {
    return [
      {
        name: t("aiAnswer.gates.minFaithfulness"),
        actual: typeof m.avg_faithfulness === "number" ? `${(m.avg_faithfulness * 100).toFixed(1)}%` : "—",
        threshold: `>= ${((th.min_faithfulness ?? 0.95) * 100).toFixed(0)}%`,
        passed: !failed.has("min_faithfulness"),
      },
      {
        name: t("aiAnswer.gates.maxHallucinations"),
        actual: String(m.severe_hallucination_count ?? 0),
        threshold: `<= ${th.max_severe_hallucinations ?? 0}`,
        passed: !failed.has("max_severe_hallucinations"),
      },
      {
        name: t("aiAnswer.gates.minRelevance"),
        actual: typeof m.avg_relevance_completeness === "number" ? `${(m.avg_relevance_completeness * 100).toFixed(1)}%` : "—",
        threshold: `>= ${((th.min_relevance ?? 0.7) * 100).toFixed(0)}%`,
        passed: !failed.has("min_relevance"),
      },
      {
        name: t("aiAnswer.gates.maxTtftMs"),
        actual: typeof m.p95_ttft_ms === "number" ? `${m.p95_ttft_ms}ms` : "—",
        threshold: `<= ${th.max_ttft_ms ?? 3500}ms`,
        passed: !failed.has("max_ttft_ms"),
      },
      {
        name: t("aiAnswer.gates.maxCostUsd"),
        actual: typeof m.avg_cost_usd === "number" ? `$${m.avg_cost_usd.toFixed(4)}` : "—",
        threshold: `<= $${(th.max_cost_per_query_usd ?? 0.05).toFixed(4)}`,
        passed: !failed.has("max_cost_per_query_usd"),
      },
    ];
  }
  return [
    {
      name: t("eval.gates.checkNames.ndcg_drop"),
      actual: typeof m.ndcg_delta === "number" ? m.ndcg_delta.toFixed(3) : "—",
      threshold: `>= -${(th.max_ndcg_drop ?? 0.02).toFixed(2)}`,
      passed: !failed.has("ndcg_drop") && !failed.has("max_ndcg_drop"),
    },
    {
      name: t("eval.gates.checkNames.single_query_drop"),
      actual: String(m.regressed_query_count ?? 0),
      threshold: `<= ${(th.max_single_query_drop ?? 0.1).toFixed(2)}`,
      passed: !failed.has("single_query_drop") && !failed.has("max_single_query_drop"),
    },
    {
      name: t("eval.gates.checkNames.zero_result_rate"),
      actual: typeof m.zero_result_rate_delta === "number" ? m.zero_result_rate_delta.toFixed(3) : "—",
      threshold: `<= ${(th.max_zero_result_rate_increase ?? 0.05).toFixed(2)}`,
      passed: !failed.has("zero_result_rate_increase") && !failed.has("max_zero_result_rate_increase"),
    },
    {
      name: t("eval.gates.checkNames.target_improved_ratio"),
      actual: typeof m.target_improved_ratio === "number" ? `${(m.target_improved_ratio * 100).toFixed(1)}%` : "—",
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

const thresholdTierLabel = computed(() => {
  const th = (activeGate.value?.thresholds ?? {}) as Record<string, number>;
  const ndcg = th.max_ndcg_drop;
  const single = th.max_single_query_drop;
  const zero = th.max_zero_result_rate_increase;
  const improved = th.min_improved_target_queries_ratio;
  if (ndcg === 0.05 && single === 0.2 && zero === 0.1 && improved === 0.4) {
    return t("ux.eval.gates.presets.loose");
  }
  if (ndcg === 0.01 && single === 0.05 && zero === 0.02 && improved === 0.8) {
    return t("ux.eval.gates.presets.strict");
  }
  if (
    (ndcg === undefined || ndcg === 0.02) &&
    (single === undefined || single === 0.1) &&
    (zero === undefined || zero === 0.05) &&
    (improved === undefined || improved === 0.6)
  ) {
    return t("ux.eval.gates.presets.standard");
  }
  return t("ux.eval.gates.presets.custom");
});

const sourceEnv = computed(() =>
  typeof activeGate.value?.source_ref?.env === "string"
    ? activeGate.value.source_ref.env
    : "",
);

const sourceQuerySetLabel = computed(() => {
  const ref = activeGate.value?.source_ref;
  if (!ref) return "";
  if (typeof ref.query_set_name === "string" && ref.query_set_name) return ref.query_set_name;
  if (typeof ref.query_set_id === "string" && ref.query_set_id) return ref.query_set_id;
  return "";
});

const sourcePipelineVersion = computed(() =>
  typeof activeGate.value?.source_ref?.pipeline_version === "string"
    ? activeGate.value.source_ref.pipeline_version
    : "",
);

const gateModeLabel = computed(() => {
  const mode = activeGate.value?.mode;
  if (mode === "fast_llm") return t("ux.eval.gateDetail.modeLabels.fast_llm");
  if (mode === "hybrid_async") return t("ux.eval.gateDetail.modeLabels.hybrid_async");
  return mode || "—";
});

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
    if (gate.mode === "ai_answer_5dim") {
      const res = await aiAnswerApi.pushGateToCases(gate.project_id, gate.gate_run_id ?? gate.id);
      gatePushResult.value = { pushed: res.pushed, cluster_ids: [] };
      ElMessage.success(t("eval.gates.pushRegressedDone", { count: res.pushed }));
      return;
    }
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

function verdictLabel(verdict: string | null | undefined): string {
  if (verdict === "pass" || verdict === "passed") return t("eval.gates.verdictPass");
  if (verdict === "fail" || verdict === "failed") return t("eval.gates.verdictFail");
  if (verdict === "inconclusive") return t("eval.gates.verdictInconclusive");
  return t("eval.gates.verdictPending");
}

function verdictTone(verdict: string | null | undefined): StatusTone {
  if (verdict === "pass" || verdict === "passed") return "success";
  if (verdict === "fail" || verdict === "failed") return "danger";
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

function sourceSummary(sourceRef: Record<string, unknown> | null | undefined): string {
  if (!sourceRef || Object.keys(sourceRef).length === 0) return "—";
  const parts: string[] = [];
  if (typeof sourceRef.system === "string") parts.push(sourceRef.system);
  if (typeof sourceRef.ruleset_id === "string") parts.push(sourceRef.ruleset_id);
  if (typeof sourceRef.ruleset_version === "string") parts.push(`@${sourceRef.ruleset_version}`);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

function stopPolling() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPollingIfNeeded() {
  stopPolling();
  if (!activeGatePolling.value) return;
  pollTicks = 0;
  pollTimer = setInterval(() => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    pollTicks += 1;
    if (pollTicks > MAX_POLL_TICKS) {
      stopPolling();
      return;
    }
    if (gateId.value) void loadGateDetail(gateId.value, true);
  }, 3000);
}

async function loadGateDetail(gateRunId: string, silent = false) {
  if (!gateRunId) {
    loading.value = false;
    notFound.value = true;
    return;
  }
  if (!silent) loading.value = true;
  try {
    const gate = await evalApi.getGate(gateRunId);
    if (gateRunId !== gateId.value) return;
    activeGate.value = gate;
    detailError.value = "";
    notFound.value = false;
    startPollingIfNeeded();
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      stopPolling();
      activeGate.value = null;
      notFound.value = true;
      detailError.value = "";
    } else {
      detailError.value = t("uxStandards.eval.gateDetailLoadFailed");
      if (!activeGate.value) stopPolling();
    }
  } finally {
    if (!silent) loading.value = false;
  }
}

function refresh() {
  void loadGateDetail(gateId.value);
}

watch(gateId, (nextId, prevId) => {
  if (!nextId || nextId === prevId) return;
  stopPolling();
  activeGate.value = null;
  detailError.value = "";
  notFound.value = false;
  serpDiffVisible.value = false;
  serpDiffQuery.value = null;
  gatePushResult.value = null;
  gatePushError.value = "";
  void loadGateDetail(nextId);
});

onMounted(() => {
  void loadGateDetail(gateId.value);
});

onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="sl-stack" data-test="gate-detail-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :breadcrumbs="breadcrumbs"
      :title="t('uxStandards.eval.gateDetailTitle')"
      :subtitle="activeGate?.gate_run_id ?? undefined"
      @navigate="router.push"
    >
      <template v-if="activeGate" #meta>
        <div class="sl-inline">
          <StatusBadge
            :label="verdictLabel(activeGate.verdict)"
            :tone="verdictTone(activeGate.verdict)"
          />
          <StatusBadge
            :label="statusLabel(activeGate.status)"
            :tone="statusTone(activeGate.status)"
          />
        </div>
      </template>
      <template #actions>
        <div class="sl-inline">
          <ElButton
            tag="router-link"
            size="small"
            to="/eval/gates"
            data-test="gate-detail-back"
          >
            {{ t("uxStandards.eval.gateDetailBack") }}
          </ElButton>
          <ElButton
            size="small"
            :loading="loading"
            data-test="gate-detail-refresh"
            @click="refresh"
          >
            {{ t("uxStandards.eval.gateDetailRefresh") }}
          </ElButton>
        </div>
      </template>
    </PageHeader>

    <AppSkeleton v-if="loading && !activeGate" variant="card" :rows="4" />
    <ErrorState
      v-else-if="notFound"
      :title="t('uxStandards.eval.gateDetailNotFound')"
      :show-retry="false"
      test-id="gate-detail-not-found"
    />
    <ErrorState
      v-else-if="detailError && !activeGate"
      :title="t('common.loadingFailed')"
      :description="detailError"
      :retry-label="t('common.retry')"
      test-id="gate-detail-error"
      retry-test-id="gate-detail-retry"
      @retry="refresh"
    />

    <div v-else-if="activeGate" class="sl-stack" data-test="gate-detail-content">
      <p
        v-if="detailError"
        class="sl-form-error"
        role="alert"
        data-test="gate-detail-refresh-error"
      >
        {{ detailError }}
      </p>

      <section class="sl-card sl-stack gate-config-card" data-test="gate-run-config">
        <h2 class="sl-section-head__title">{{ t("ux.eval.gateDetail.configTitle") }}</h2>
        <div class="gate-config-grid">
          <div class="sl-field">
            <span class="sl-field__label">{{ t("ux.eval.gateDetail.configSource") }}</span>
            <RouterLink
              v-if="sourceRulesetVersion"
              :to="{ path: '/rules/releases', query: { tab: 'rulesets', version: sourceRulesetVersion } }"
              class="mono-text sl-link"
              data-test="gate-config-source-link"
            >
              {{ sourceRulesetVersion }}
            </RouterLink>
            <RouterLink
              v-else-if="sourcePipelineVersion"
              :to="{ path: '/rules/releases', query: { tab: 'pipelines' } }"
              class="mono-text sl-link"
              data-test="gate-config-source-link"
            >
              {{ sourcePipelineVersion }}
            </RouterLink>
            <span v-else class="sl-field__hint">{{ sourceSummary(activeGate.source_ref) }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("ux.eval.gateDetail.configBaseline") }}</span>
            <RouterLink
              v-if="activeGate.baseline_round_id"
              :to="`/eval/rounds/${activeGate.baseline_round_id}`"
              class="mono-text sl-link"
            >
              {{ activeGate.baseline_round_id }}
            </RouterLink>
            <span v-else class="sl-field__hint">{{ t("ux.eval.gateDetail.configNotRecorded") }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("ux.eval.gateDetail.configCandidate") }}</span>
            <RouterLink
              v-if="activeGate.candidate_round_id"
              :to="`/eval/rounds/${activeGate.candidate_round_id}`"
              class="mono-text sl-link"
            >
              {{ activeGate.candidate_round_id }}
            </RouterLink>
            <span v-else class="sl-field__hint">{{ t("ux.eval.gateDetail.configNotRecorded") }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("ux.eval.gateDetail.configQuerySet") }}</span>
            <span>{{ sourceQuerySetLabel || t("ux.eval.gateDetail.configNotRecorded") }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("ux.eval.gateDetail.configEnv") }}</span>
            <span class="mono-text">{{ sourceEnv || "primary" }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("ux.eval.gateDetail.configMode") }}</span>
            <span>{{ gateModeLabel }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("ux.eval.gateDetail.configPreset") }}</span>
            <StatusBadge :label="thresholdTierLabel" tone="info" />
          </div>
        </div>
      </section>

      <div class="sl-inline" style="gap: 8px; flex-wrap: wrap">
        <ElButton
          v-if="activeGate.baseline_round_id"
          size="small"
          data-test="gate-view-baseline-round"
          @click="router.push(`/eval/rounds/${activeGate.baseline_round_id}`)"
        >
          {{ t("eval.gates.viewBaselineRound") }}
        </ElButton>
        <ElButton
          v-if="activeGate.candidate_round_id"
          size="small"
          data-test="gate-view-candidate-round"
          @click="router.push(`/eval/rounds/${activeGate.candidate_round_id}`)"
        >
          {{ t("eval.gates.viewCandidateRound") }}
        </ElButton>
        <ElButton
          v-if="activeGate.candidate_round_id && activeGate.status !== 'completed'"
          size="small"
          type="primary"
          data-test="gate-go-tasks"
          @click="router.push(`/eval/tasks?round_id=${activeGate.candidate_round_id}`)"
        >
          {{ t("eval.gates.goToTasks") }}
        </ElButton>
      </div>

      <section
        v-if="(activeGate.verdict === 'pass' || activeGate.verdict === 'passed') && (sourceRulesetVersion || isAiAnswerGate)"
        class="sl-surface-muted sl-stack"
        data-test="gate-pass-actions"
      >
        <h2 class="sl-section-head__title">{{ t("eval.gates.passActionsTitle") }}</h2>
        <p class="sl-field__hint">{{ t("eval.gates.passActionsHint") }}</p>
        <div class="sl-inline" style="flex-wrap: wrap">
          <template v-if="isAiAnswerGate">
            <ElButton
              tag="router-link"
              size="small"
              to="/rules/ai-answers?tab=versions"
              data-test="gate-to-ai-versions-link"
            >
              {{ t("eval.gates.goApprovalAction") }}
            </ElButton>
            <ElButton
              tag="router-link"
              type="primary"
              size="small"
              :to="{
                path: '/experiments/list',
                query: {
                  create: '1',
                  ...(sourceAiAnswerVersion ? { ai_answer_version: sourceAiAnswerVersion } : {}),
                },
              }"
              data-test="gate-create-ai-experiment-link"
            >
              {{ t("eval.gates.createExperimentAction") }}
            </ElButton>
          </template>
          <template v-else>
            <ElButton
              tag="router-link"
              size="small"
              :to="{
                path: '/rules/releases',
                query: { tab: 'rulesets', version: sourceRulesetVersion },
              }"
              data-test="gate-to-approval-link"
            >
              {{ t("eval.gates.goApprovalAction") }}
            </ElButton>
            <ElButton
              tag="router-link"
              type="primary"
              size="small"
              :to="passExperimentRoute"
              data-test="gate-create-experiment-link"
            >
              {{ t("eval.gates.createExperimentAction") }}
            </ElButton>
          </template>
        </div>
      </section>

      <ElAlert
        v-if="activeGate.failed_checks.includes('insufficient_data')"
        type="warning"
        :title="t('eval.gates.insufficientDataHint')"
        show-icon
        :closable="false"
      />

      <div v-if="activeGatePolling" class="sl-banner sl-banner--info" data-test="gate-polling-hint">
        {{ t("eval.gates.pollingHint") }}
      </div>

      <div
        v-if="isAiAnswerGate"
        class="sl-grid"
        style="grid-template-columns: repeat(4, minmax(0, 1fr))"
        data-test="gate-ai-answer-kpis"
      >
        <MetricTile
          :label="t('aiAnswer.eval.faithfulness')"
          :value="typeof (activeGate.metrics as any)?.avg_faithfulness === 'number' ? `${((activeGate.metrics as any).avg_faithfulness * 100).toFixed(1)}%` : '—'"
          tone="accent"
        />
        <MetricTile
          :label="t('aiAnswer.eval.hallucinations')"
          :value="(activeGate.metrics as any)?.severe_hallucination_count ?? 0"
          :tone="Number((activeGate.metrics as any)?.severe_hallucination_count ?? 0) > 0 ? 'danger' : 'success'"
        />
        <MetricTile
          :label="t('aiAnswer.eval.relevance')"
          :value="typeof (activeGate.metrics as any)?.avg_relevance_completeness === 'number' ? `${((activeGate.metrics as any).avg_relevance_completeness * 100).toFixed(1)}%` : '—'"
          tone="info"
        />
        <MetricTile
          :label="t('aiAnswer.kpi.p95Ttft')"
          :value="typeof (activeGate.metrics as any)?.p95_ttft_ms === 'number' ? `${(activeGate.metrics as any).p95_ttft_ms}ms` : '—'"
          tone="neutral"
        />
      </div>
      <div v-else class="sl-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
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
          data-test="gate-metric-zero-delta"
        />
        <MetricTile
          :label="t('eval.gates.kpis.improvedRatio')"
          :value="typeof activeGate.metrics?.target_improved_ratio === 'number' ? `${(activeGate.metrics.target_improved_ratio * 100).toFixed(1)}%` : '—'"
          tone="accent"
          data-test="gate-metric-improved"
        />
        <MetricTile
          :label="t('eval.gates.kpis.regressedCount')"
          :value="activeGate.metrics?.regressed_query_count ?? 0"
          tone="warning"
          data-test="gate-metric-regressed"
        />
      </div>

      <section class="sl-stack" data-test="gate-threshold-checks">
        <h2 class="sl-section-head__title">{{ t("eval.gates.checkTableTitle") }}</h2>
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

      <section class="sl-stack" data-test="gate-regressed-section">
        <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
          <h2 class="sl-section-head__title">{{ t("eval.gates.regressedQueriesTitle") }}</h2>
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
          v-if="isAiAnswerGate"
          :data="activeGate.regressed_queries"
          :empty-text="t('eval.gates.noRegressedQueries')"
          size="small"
          style="width: 100%"
          data-test="gate-ai-regressed-table"
        >
          <ElTableColumn :label="t('eval.gates.regressedColQuery')" prop="query" min-width="150" />
          <ElTableColumn :label="t('aiAnswer.eval.faithfulness')" width="100">
            <template #default="{ row }">{{ typeof (row as any).faithfulness === 'number' ? `${((row as any).faithfulness * 100).toFixed(0)}%` : '—' }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('aiAnswer.eval.hallucinations')" width="100">
            <template #default="{ row }">
              <ElTag v-if="(row as any).severe_hallucination" size="small" type="danger">{{ t("aiAnswer.eval.severeHallucinationFlag") }}</ElTag>
              <span v-else>—</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('aiAnswer.eval.answerCol')" min-width="220">
            <template #default="{ row }">{{ String((row as any).answer_text ?? '').slice(0, 140) || '—' }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('eval.gates.colActions')" width="140">
            <template #default>
              <RouterLink to="/rules/ai-answers?tab=sandbox">
                {{ t("eval.gates.openSandboxAction") }}
              </RouterLink>
            </template>
          </ElTableColumn>
        </ElTable>
        <ElTable
          v-else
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
              <div class="sl-table-actions">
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
                <RowActionsMenu :test-id="`gate-regressed-more-${row.query_id}`">
                  <ElDropdownItem divided>
                    <RouterLink
                      :to="sandboxLink(row.query)"
                      :data-test="`gate-sandbox-link-${row.query_id}`"
                    >
                      {{ t("eval.gates.openSandboxAction") }}
                    </RouterLink>
                  </ElDropdownItem>
                </RowActionsMenu>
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

      <section class="sl-surface-muted sl-stack" data-test="gate-source-ref">
        <h2 class="sl-section-head__title">{{ t("eval.gates.sourceRefTitle") }}</h2>
        <span class="sl-field__hint">{{ sourceSummary(activeGate.source_ref) }}</span>
        <AdvancedJsonDisclosure
          :title="t('uxStandards.common.advancedJsonTitle')"
          :value="{ source_ref: activeGate.source_ref, metrics: activeGate.metrics }"
          test-id="gate-raw-json"
        />
      </section>
    </div>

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
            <section class="sl-surface-muted sl-stack" data-test="gate-serp-baseline">
              <h3 class="sl-section-head__title">{{ t("eval.gates.serpBaselineTitle") }}</h3>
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
            <section class="sl-surface-muted sl-stack" data-test="gate-serp-candidate">
              <h3 class="sl-section-head__title">{{ t("eval.gates.serpCandidateTitle") }}</h3>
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
            <ElButton
              tag="router-link"
              size="small"
              :to="sandboxLink(serpDiffQuery.query)"
              data-test="gate-serp-sandbox-link"
            >
              {{ t("eval.gates.openSandboxAction") }}
            </ElButton>
          </div>
        </template>
      </div>
      <template #footer>
        <ElButton @click="serpDiffVisible = false">{{ t("common.close") }}</ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.gate-config-card {
  padding: 12px 16px;
  gap: 8px;
}
.gate-config-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 10px 16px;
}
.mono-text {
  font-family: var(--font-mono);
  font-size: 12px;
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
