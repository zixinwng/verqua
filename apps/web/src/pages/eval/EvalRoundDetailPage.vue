<script setup lang="ts">
import { ElButton, ElCheckbox, ElDialog, ElForm, ElFormItem, ElInput, ElInputNumber, ElMessage, ElOption, ElSelect, ElTable, ElTableColumn, ElTabPane, ElTabs, ElTag, ElTooltip } from "element-plus";;;;
import { aiAnswerApi } from "../../api/ai-answer";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import {
  evalApi,
  type EvalAiInsights,
  type EvalItem,
  type EvalJudgment,
  type EvalLowScoreResult,
  type EvalMatchedRuleSummary,
  type EvalProject,
  type EvalPushToCasesResult,
  type EvalQuery,
  type EvalQueryTrace,
  type EvalRound,
  type EvalRoundComparison,
  type EvalRoundDetail,
  type EvalRuleHit,
  type BlindPairsResponse,
  type QcSummary,
} from "../../api/client";
import { formatRulePayload } from "../../utils/ruleFormat";
import AiCapabilityNotice from "../../components/AiCapabilityNotice.vue";
import { useProjectStore } from "../../stores/project";
import AiInsightCard from "../../ui-kit/AiInsightCard.vue";
import CascadeFunnel from "../../ui-kit/CascadeFunnel.vue";
import CoverageBar from "../../ui-kit/CoverageBar.vue";
import DiffPanel from "../../ui-kit/DiffPanel.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import EmptyState from "../../ui-kit/EmptyState.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import WorkflowGuide from "../../ui-kit/WorkflowGuide.vue";
import type {
  BreadcrumbItem,
  CascadeStage,
  StatusTone,
  WorkflowStageItem,
} from "../../ui-kit/types";
import {
  JUDGMENT_SOURCES,
  computeRoundMetrics,
  computeRoundSummary,
  downloadTextFile,
  formatMetric,
  formatSigned,
  ndcgAtK,
  resolveItemJudgment,
} from "../../utils/evalMetrics";

type QueryWithItems = EvalQuery & { items: EvalItem[] };

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();
const roundId = computed(() => String(route.params.id ?? ""));
const evalAssistEnabled = computed(() => projectStore.isAiCapabilityEnabled("eval_assist"));
const masterAiDisabled = computed(() => !projectStore.activeProjectAiCapabilities.enabled);
const evalAssistDisabledTip = computed(() =>
  masterAiDisabled.value
    ? t("aiCapability.disabledMasterNotice")
    : t("aiCapability.disabledNotice", {
        capability: t("admin.projects.form.aiEvalAssist"),
      }),
);

function fmtPersMetric(value: number | null | undefined, percent = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return percent ? `${(value * 100).toFixed(1)}%` : value.toFixed(4);
}

const detail = ref<EvalRoundDetail | null>(null);
const breadcrumbs = computed<BreadcrumbItem[]>(() => [
  { label: t("eval.rounds.title"), to: "/eval/rounds" },
  { label: detail.value?.round?.name ?? t("eval.roundDetail.title") },
]);
const judgments = ref<EvalJudgment[]>([]);
const loadError = ref("");
const aiAnswerSummary = computed(() => detail.value?.ai_answer_summary ?? null);
const isAiAnswerRound = computed(
  () =>
    (detail.value?.round as { eval_target?: string } | undefined)?.eval_target === "ai_answer" ||
    Boolean(aiAnswerSummary.value),
);
const aiScoreDialogOpen = ref(false);
const aiScoreSubmitting = ref(false);
const aiScoreTarget = ref<NonNullable<typeof aiAnswerSummary.value>["items"][number] | null>(null);
const aiScoreForm = reactive({
  faithfulness: 1,
  citation_accuracy: 1,
  relevance_completeness: 1,
  trigger_appropriateness: 1,
  safety_tone: 1,
  severe_hallucination: false,
  rationale: "",
});

function openAiScoreDialog(item: NonNullable<typeof aiAnswerSummary.value>["items"][number]) {
  aiScoreTarget.value = item;
  aiScoreForm.faithfulness = item.score?.faithfulness ?? 1;
  aiScoreForm.citation_accuracy = item.score?.citation_accuracy ?? 1;
  aiScoreForm.relevance_completeness = item.score?.relevance_completeness ?? 1;
  aiScoreForm.trigger_appropriateness = item.score?.trigger_appropriateness ?? 1;
  aiScoreForm.safety_tone = item.score?.safety_tone ?? 1;
  aiScoreForm.severe_hallucination = item.score?.severe_hallucination ?? false;
  aiScoreForm.rationale = item.score?.rationale ?? "";
  aiScoreDialogOpen.value = true;
}

async function submitAiScore() {
  if (!aiScoreTarget.value || !detail.value) return;
  const pid = detail.value.round.project_id || projectStore.activeProjectId || "";
  if (!pid) return;
  aiScoreSubmitting.value = true;
  try {
    await aiAnswerApi.submitEvalScore(pid, roundId.value, aiScoreTarget.value.id, {
      faithfulness: aiScoreForm.faithfulness,
      citation_accuracy: aiScoreForm.citation_accuracy,
      relevance_completeness: aiScoreForm.relevance_completeness,
      trigger_appropriateness: aiScoreForm.trigger_appropriateness,
      safety_tone: aiScoreForm.safety_tone,
      severe_hallucination: aiScoreForm.severe_hallucination,
      rationale: aiScoreForm.rationale.trim() || null,
    });
    aiScoreDialogOpen.value = false;
    ElMessage.success(t("aiAnswer.eval.scoreSaved"));
    await loadDetail();
  } finally {
    aiScoreSubmitting.value = false;
  }
}
const project = ref<EvalProject | null>(null);
const projectRounds = ref<EvalRound[]>([]);
const ROUND_TABS = ["overview", "config", "insights", "compare", "blind", "qc"] as const;
type RoundDetailTab = (typeof ROUND_TABS)[number];

function parseRoundTab(value: unknown): RoundDetailTab {
  const raw = Array.isArray(value) ? value[0] : value;
  return ROUND_TABS.includes(raw as RoundDetailTab) ? (raw as RoundDetailTab) : "overview";
}

const activeTab = ref<RoundDetailTab>(parseRoundTab(route.query.tab));
const workflowGuideOpen = ref(false);
const selectedRuleFilterId = ref<string | null>(null);

watch(
  () => route.query.tab,
  (next) => {
    const parsed = parseRoundTab(next);
    if (activeTab.value !== parsed) activeTab.value = parsed;
  },
);

watch(activeTab, (next) => {
  const current = Array.isArray(route.query.tab) ? route.query.tab[0] : route.query.tab;
  if (current === next || (next === "overview" && !current)) return;
  void router.replace({
    query: { ...route.query, tab: next },
  });
});
const preannotating = ref(false);
const completing = ref(false);

const insights = ref<EvalAiInsights | null>(null);
const insightsLoading = ref(false);
const insightsError = ref("");

const lowScore = ref<EvalLowScoreResult>({ total: 0, queries: [], next_cursor: null });
const lowScoreLoading = ref(false);
const maxScoreInput = ref("1.5");
const symptomTagInput = ref("");
const selectedQueryIds = ref<string[]>([]);
const pushing = ref(false);
const pushResult = ref<EvalPushToCasesResult | null>(null);
const pushError = ref("");
const moreActionsOpen = ref(false);
const savingQuerySet = ref(false);
const savedQuerySet = ref<{
  id: string;
  name: string;
  version: number;
  count: number;
} | null>(null);

const baselineRoundId = ref("");
const baselineDetail = ref<EvalRoundDetail | null>(null);
const baselineJudgments = ref<EvalJudgment[]>([]);

const blindBaselineRoundId = ref("");
const blindPairs = ref<BlindPairsResponse | null>(null);
const blindLoading = ref(false);
const blindError = ref("");
const blindVoting = ref<string | null>(null);

const qcSummary = ref<QcSummary | null>(null);
const qcLoading = ref(false);
const qcError = ref("");
const qcGrades = reactive<Record<string, string>>({});
const qcReasons = reactive<Record<string, string>>({});
const qcSymptomTags = reactive<Record<string, string[]>>({});
const qcSubmitting = ref<string | null>(null);
const startingRound = ref(false);
const resampling = ref(false);
const unsuspendingUser = ref<string | null>(null);
const promotingItem = ref<string | null>(null);

const serpModalVisible = ref(false);
const serpQuery = ref<QueryWithItems | null>(null);

const drawerVisible = ref(false);
const drilldownQueryId = ref<string | null>(null);
const manualGrades = reactive<Record<string, string>>({});
const manualReasons = reactive<Record<string, string>>({});
const manualSymptomTags = reactive<Record<string, string[]>>({});
const manualSubmitting = ref<string | null>(null);

let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollTicks = 0;
const MAX_POLL_TICKS = 200;

const detailWithJudgments = computed<EvalRoundDetail | null>(() =>
  detail.value ? { ...detail.value, judgments: judgments.value } : null,
);
const baselineWithJudgments = computed<EvalRoundDetail | null>(() =>
  baselineDetail.value
    ? { ...baselineDetail.value, judgments: baselineJudgments.value }
    : null,
);

const summary = computed(() => computeRoundSummary(detailWithJudgments.value));
const currentMetrics = computed(() => computeRoundMetrics(detailWithJudgments.value, 10));
const baselineMetrics = computed(() => computeRoundMetrics(baselineWithJudgments.value, 10));

const insightSource = computed(() => insights.value?.source ?? "heuristic");
const lowScoreCount = computed(() => lowScore.value.total);
const activeStatus = computed(() => {
  const status = detail.value?.round.status ?? "";
  return ["draft", "rating", "arbitrating", "collecting"].includes(status);
});

const cascadeStages = computed<CascadeStage[]>(() => {
  const counts = summary.value.sourceCounts;
  return [
    {
      key: "total",
      label: t("eval.roundDetail.cascade.total"),
      count: summary.value.totalItems,
      tone: "accent",
    },
    {
      key: "judged",
      label: t("eval.roundDetail.cascade.judged"),
      count: summary.value.judgedItems,
      tone: "info",
    },
    {
      key: "llm",
      label: t("eval.roundDetail.cascade.llm"),
      count: counts.llm ?? 0,
      tone: "warning",
    },
    {
      key: "human",
      label: t("eval.roundDetail.cascade.human"),
      count: (counts.human ?? 0) + (counts.arbitration ?? 0),
      tone: "success",
    },
  ];
});

const selectedLowScoreRows = computed(() =>
  (lowScore.value.queries ?? []).filter((row) =>
    selectedQueryIds.value.includes(row.query_id),
  ),
);

const comparisonInfo = computed<EvalRoundComparison | null>(() => {
  if (detail.value?.comparison) return detail.value.comparison;
  try {
    const parsed = JSON.parse(detail.value?.round.config ?? "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const comparison = (parsed as Record<string, unknown>).comparison;
      if (
        comparison &&
        typeof comparison === "object" &&
        !Array.isArray(comparison) &&
        "target" in comparison
      ) {
        return comparison as EvalRoundComparison;
      }
    }
  } catch {
    // ignore malformed legacy config
  }
  return null;
});

const comparisonTargetLabel = computed(() => {
  const target = comparisonInfo.value?.target;
  if (!target) return "";
  if (target.type === "ruleset") {
    return t("eval.roundDetail.comparisonRuleset", {
      version: target.ruleset_version,
    });
  }
  if (target.type === "combined") {
    return t("ux.eval.comparison.summaryCombined", {
      rulesetVersion: target.ruleset_version,
      profile: target.pipeline.profile,
      pipelineVersion: target.pipeline.version,
    });
  }
  return t("eval.roundDetail.comparisonPipeline", {
    profile: target.profile,
    version: target.version,
  });
});

const parsedRoundConfig = computed<Record<string, unknown>>(() => {
  try {
    const raw = JSON.parse(detail.value?.round.config ?? "{}") as unknown;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      return raw as Record<string, unknown>;
    }
  } catch {
    // ignore malformed legacy config
  }
  return {};
});

const executionSnapshot = computed(() => detail.value?.execution_snapshot ?? null);

const queryTracesMap = computed<Record<string, EvalQueryTrace>>(
  () => detail.value?.query_traces ?? {},
);

const matchedRulesSummary = computed<EvalMatchedRuleSummary[]>(
  () => detail.value?.matched_rules_summary ?? [],
);

const hasRecordedTrace = computed(
  () =>
    Object.keys(queryTracesMap.value).length > 0 ||
    matchedRulesSummary.value.length > 0 ||
    (detail.value?.queries ?? []).some((q) =>
      q.items.some((item) => parseItemTrace(item).matched_rules.length > 0),
    ),
);

function parseItemTrace(item: EvalItem): {
  score: number | null;
  matched_rules: EvalRuleHit[];
} {
  if (!item.attrs) return { score: null, matched_rules: [] };
  try {
    const parsed = JSON.parse(item.attrs) as {
      _eval_trace?: { score?: unknown; matched_rules?: unknown };
    };
    const trace = parsed?._eval_trace;
    if (!trace || typeof trace !== "object") return { score: null, matched_rules: [] };
    const score = typeof trace.score === "number" && Number.isFinite(trace.score)
      ? trace.score
      : null;
    const matched_rules = Array.isArray(trace.matched_rules)
      ? (trace.matched_rules as EvalRuleHit[])
      : [];
    return { score, matched_rules };
  } catch {
    return { score: null, matched_rules: [] };
  }
}

function ruleHitTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  return te(key) ? t(key) : type;
}

function formatRuleHitLabel(hit: {
  rule_id: string;
  type: string;
  match_pattern?: string;
  payload?: Record<string, unknown> | null;
}): string {
  if (hit.payload && typeof hit.payload === "object") {
    const summary = formatRulePayload(
      { type: hit.type, payload: hit.payload },
      (key, params) => t(key, params ?? {}),
    );
    if (summary && summary !== "—") return summary;
  }
  const typeLabel = ruleHitTypeLabel(hit.type);
  return hit.match_pattern ? `${typeLabel} · ${hit.match_pattern}` : typeLabel;
}

function sourceBadgeLabel(source?: string | null): string {
  if (!source) return "";
  const key = `ux.eval.roundDetail.sourceBadges.${source}`;
  return te(key) ? t(key) : source;
}

const configReuseSummary = computed<{ reused: number; fresh: number } | null>(() => {
  const raw = parsedRoundConfig.value.reuse_summary;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const record = raw as { reused?: unknown; fresh?: unknown };
    if (typeof record.reused === "number" && typeof record.fresh === "number") {
      return { reused: record.reused, fresh: record.fresh };
    }
  }
  return null;
});

const selectedRuleFilter = computed(() =>
  selectedRuleFilterId.value
    ? matchedRulesSummary.value.find((r) => r.rule_id === selectedRuleFilterId.value) ?? null
    : null,
);

function toggleRuleFilter(row: unknown) {
  const ruleId = (row as { rule_id?: string }).rule_id;
  if (!ruleId) return;
  selectedRuleFilterId.value = selectedRuleFilterId.value === ruleId ? null : ruleId;
}

const filteredQueryHitRows = computed(() => {
  const list = detail.value?.queries ?? [];
  const filterRuleId = selectedRuleFilterId.value;
  return list
    .map((query) => {
      const trace = queryTracesMap.value[query.id] ?? null;
      const items = query.items
        .toSorted((a, b) => a.rank - b.rank)
        .map((item) => {
          const itemTrace = parseItemTrace(item);
          return {
            item,
            score: itemTrace.score,
            matched_rules: itemTrace.matched_rules,
            grade: itemResolved(item).grade,
          };
        });
      const matchesFilter =
        !filterRuleId ||
        Boolean(trace?.matched_rules.some((hit) => hit.rule_id === filterRuleId)) ||
        items.some((entry) =>
          entry.matched_rules.some((hit) => hit.rule_id === filterRuleId),
        );
      return {
        query,
        trace,
        items,
        matchesFilter,
      };
    })
    .filter((entry) => entry.matchesFilter);
});

const drilldownQueryTrace = computed<EvalQueryTrace | null>(() =>
  drilldownQueryId.value ? (queryTracesMap.value[drilldownQueryId.value] ?? null) : null,
);

const availableBaselines = computed(() => {
  const list = projectRounds.value.filter((round) => round.id !== roundId.value);
  const linkedId = comparisonInfo.value?.baseline_round_id;
  if (
    linkedId &&
    baselineDetail.value &&
    !list.some((round) => round.id === linkedId)
  ) {
    list.unshift(baselineDetail.value.round);
  }
  return list;
});

const experimentQuerySetRoute = computed(() =>
  savedQuerySet.value
    ? { path: "/experiments/new", query: { query_set_id: savedQuerySet.value.id } }
    : null,
);

const humanCoveredItems = computed(() => {
  if (!detail.value) return 0;
  const covered = new Set(
    judgments.value
      .filter((j) => ["human", "arbitration", "reused"].includes(j.source))
      .map((j) => j.item_row_id),
  );
  return detail.value.queries
    .flatMap((query) => query.items ?? [])
    .filter((item) => covered.has(item.id)).length;
});

type RoundStage = "draft" | "llm_preannotating" | "human_review" | "completed";

const roundStage = computed<RoundStage>(() => {
  if (!detail.value) return "draft";
  const status = detail.value.round.status;
  if (status === "done") return "completed";
  const mode = detail.value.round.mode ?? "human";
  const counts = summary.value.sourceCounts;
  const llmCount = counts.llm ?? 0;
  const humanCount = (counts.human ?? 0) + (counts.arbitration ?? 0);
  if (status === "arbitrating" || humanCount > 0) return "human_review";
  if (mode === "human") return status === "draft" ? "draft" : "human_review";
  if (preannotating.value || llmCount > 0 || status === "rating" || status === "collecting") {
    return "llm_preannotating";
  }
  return "draft";
});

const STAGE_KEYS = ["draft", "llm", "human", "completed"] as const;
const stageIndex = computed(() => {
  if (roundStage.value === "draft") return 0;
  if (roundStage.value === "llm_preannotating") return 1;
  if (roundStage.value === "human_review") return 2;
  return 3;
});

function stageState(key: (typeof STAGE_KEYS)[number]): "done" | "current" | "upcoming" | "skipped" {
  const index = STAGE_KEYS.indexOf(key);
  const current = stageIndex.value;
  if (key === "llm" && detail.value?.round.mode === "human" && current !== 1) {
    return index < current ? "skipped" : "upcoming";
  }
  if (index < current) return "done";
  if (index === current) return "current";
  return "upcoming";
}

const primaryActionKey = computed<
  "preannotate" | "start_rating" | "go_tasks" | "go_arbitration" | "complete" | "view_insights"
>(() => {
  if (!detail.value) return "preannotate";
  const status = detail.value.round.status;
  if (status === "done") return "view_insights";
  const mode = detail.value.round.mode ?? "human";
  const counts = summary.value.sourceCounts;
  const llmCount = counts.llm ?? 0;
  if (status === "arbitrating") return "go_arbitration";
  if (roundStage.value === "draft") {
    return mode === "human" ? "start_rating" : "preannotate";
  }
  if (roundStage.value === "llm_preannotating") {
    if (preannotating.value || llmCount === 0) return "preannotate";
    return "go_tasks";
  }
  if (roundStage.value === "human_review") {
    const needsHuman =
      (mode === "human" || mode === "llm_human") &&
      humanCoveredItems.value < summary.value.totalItems;
    return needsHuman ? "go_tasks" : "complete";
  }
  return "view_insights";
});

const primaryActionLabel = computed(() => {
  if (primaryActionKey.value === "preannotate" && preannotating.value) {
    return t("eval.roundDetail.primary.preannotating");
  }
  if (primaryActionKey.value === "complete" && completing.value) {
    return t("eval.roundDetail.primary.completing");
  }
  if (primaryActionKey.value === "start_rating" && startingRound.value) {
    return t("eval.roundDetail.primary.starting");
  }
  return t(`eval.roundDetail.primary.${primaryActionKey.value}`);
});

const primaryActionLoading = computed(() => {
  if (primaryActionKey.value === "preannotate") return preannotating.value;
  if (primaryActionKey.value === "complete") return completing.value;
  if (primaryActionKey.value === "start_rating") return startingRound.value;
  return false;
});

const roundStateHint = computed(() => {
  if (roundStage.value === "completed") return t("eval.roundDetail.stateHint.completed");
  if (roundStage.value === "human_review") {
    if (detail.value?.round.status === "arbitrating") {
      return t("eval.roundDetail.stateHint.arbitrating");
    }
    return primaryActionKey.value === "complete"
      ? t("eval.roundDetail.stateHint.readyToComplete")
      : t("eval.roundDetail.stateHint.humanReview");
  }
  if (roundStage.value === "llm_preannotating") {
    return t("eval.roundDetail.stateHint.llmPreannotating");
  }
  return t(
    detail.value?.round.mode === "human"
      ? "eval.roundDetail.stateHint.humanDraft"
      : "eval.roundDetail.stateHint.draft",
  );
});

async function runPrimaryAction() {
  const action = primaryActionKey.value;
  if (action === "view_insights") {
    activeTab.value = "insights";
    return;
  }
  if (action === "preannotate") {
    if (!evalAssistEnabled.value) return;
    await runPreannotate();
    return;
  }
  if (action === "start_rating") {
    const started = await startRatingRound();
    if (started) void router.push(`/eval/tasks?round_id=${roundId.value}`);
    return;
  }
  if (action === "go_tasks") {
    void router.push(`/eval/tasks?round_id=${roundId.value}`);
    return;
  }
  if (action === "go_arbitration") {
    void router.push(`/eval/arbitration?round_id=${roundId.value}`);
    return;
  }
  if (action === "complete") {
    await completeRound();
  }
}

const gradeLevels = computed(() => {
  const levels = project.value?.grading_levels;
  return typeof levels === "number" && levels >= 2 ? levels : 4;
});
const gradeOptions = computed(() =>
  Array.from({ length: gradeLevels.value }, (_, index) => index),
);

const comparisonRows = computed(() => {
  if (!detail.value) return [];
  return detail.value.queries.map((query) => {
    const currentGrades = query.items
      .toSorted((left, right) => left.rank - right.rank)
      .map((item) => resolveItemJudgment(item.id, judgments.value).grade ?? 0);
    const baselineQuery =
      baselineDetail.value?.queries.find(
        (candidate) => candidate.id === query.id || candidate.text === query.text,
      ) ?? null;
    const baselineGrades = baselineQuery
      ? baselineQuery.items
          .toSorted((left, right) => left.rank - right.rank)
          .map((item) => resolveItemJudgment(item.id, baselineJudgments.value).grade ?? 0)
      : [];
    const average = (grades: number[]): number | null =>
      grades.length === 0
        ? null
        : grades.reduce((sum, grade) => sum + grade, 0) / grades.length;
    const currentAvg = average(currentGrades);
    const baselineAvg = average(baselineGrades);
    return {
      query_id: query.id,
      query: query.text,
      currentAvg,
      baselineAvg,
      delta:
        currentAvg !== null && baselineAvg !== null ? currentAvg - baselineAvg : null,
      currentNdcg: ndcgAtK(currentGrades, 10),
    };
  });
});

const drilldownItems = computed(() => {
  if (!drilldownQueryId.value || !detail.value) return [];
  return (
    detail.value.queries.find((query) => query.id === drilldownQueryId.value)?.items ?? []
  );
});

const serpBaselineText = computed(() =>
  serpQuery.value ? formatSerpSide(findBaselineQuery(serpQuery.value), baselineJudgments.value) : "—",
);
const serpCurrentText = computed(() =>
  serpQuery.value
    ? formatSerpSide(
        detail.value?.queries.find(
          (query) => query.id === serpQuery.value?.id || query.text === serpQuery.value?.text,
        ) ?? serpQuery.value,
        judgments.value,
      )
    : "—",
);

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `eval.rounds.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "done") return "success";
  if (status === "rating") return "accent";
  if (status === "arbitrating") return "warning";
  if (status === "collecting") return "info";
  return "neutral";
}

function modeLabel(mode: unknown): string {
  if (typeof mode !== "string" || !mode) return "—";
  const key = `eval.rounds.mode.${mode}`;
  const translated = t(key);
  return translated === key ? mode : translated;
}

function formatAverage(value: number | null): string {
  return value === null ? "—" : value.toFixed(2);
}

function coverageTone(index: number): StatusTone {
  return (["accent", "success", "warning", "info", "neutral"] as const)[index] ?? "neutral";
}

function findBaselineQuery(query: QueryWithItems): QueryWithItems | null {
  if (!baselineDetail.value) return null;
  return (
    baselineDetail.value.queries.find(
      (candidate) => candidate.id === query.id || candidate.text === query.text,
    ) ?? null
  );
}

function formatSerpSide(query: QueryWithItems | null, itemJudgments: EvalJudgment[]): string {
  if (!query || query.items.length === 0) return "—";
  return query.items
    .toSorted((left, right) => left.rank - right.rank)
    .map((item) => {
      const resolved = resolveItemJudgment(item.id, itemJudgments);
      return `${item.rank}. ${item.title} [${t("eval.roundDetail.drilldown.grade")}: ${
        resolved.grade ?? "—"
      }]`;
    })
    .join("\n");
}

function stopPolling() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPollingIfNeeded() {
  stopPolling();
  if (!activeStatus.value) return;
  pollTicks = 0;
  pollTimer = setInterval(() => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    pollTicks += 1;
    if (pollTicks > MAX_POLL_TICKS) {
      stopPolling();
      return;
    }
    void loadDetail();
  }, 5000);
}

async function loadDetail() {
  try {
    const response = await evalApi.getRound(roundId.value);
    detail.value = response;
    if (Array.isArray(response.judgments)) {
      judgments.value = response.judgments;
    } else {
      try {
        judgments.value = await evalApi.getRoundJudgments(roundId.value);
      } catch {
        judgments.value = [];
      }
    }
    loadError.value = "";
    startPollingIfNeeded();
  } catch {
    loadError.value = t("eval.roundDetail.loadFailed");
  }
}

async function loadRelated() {
  const projectId = detail.value?.round.project_id;
  if (!projectId) return;
  try {
    projectRounds.value = await evalApi.listProjectRounds(projectId);
  } catch {
    projectRounds.value = [];
  }
  try {
    project.value = await evalApi.getProjectConfig(projectId);
  } catch {
    project.value = null;
  }
  const linkedBaselineId = comparisonInfo.value?.baseline_round_id;
  if (linkedBaselineId && !baselineRoundId.value) {
    baselineRoundId.value = linkedBaselineId;
    void onBaselineChange();
  }
}

async function refreshLowScore() {
  lowScoreLoading.value = true;
  const query: {
    max_score?: number;
    symptom_tag?: string;
    limit?: number;
    top_k?: number;
  } = { limit: 50, top_k: 5 };
  const maxScore = Number(maxScoreInput.value);
  if (Number.isFinite(maxScore)) query.max_score = maxScore;
  const symptomTag = symptomTagInput.value.trim();
  if (symptomTag) query.symptom_tag = symptomTag;
  try {
    lowScore.value = await evalApi.getLowScoreQueries(roundId.value, query);
    selectedQueryIds.value = selectedQueryIds.value.filter((id) =>
      lowScore.value.queries.some((row) => row.query_id === id),
    );
  } catch {
    lowScore.value = { total: 0, queries: [], next_cursor: null };
  } finally {
    lowScoreLoading.value = false;
  }
}

async function refreshInsights() {
  if (!evalAssistEnabled.value) return;
  insightsLoading.value = true;
  insightsError.value = "";
  try {
    insights.value = await evalApi.aiInsights(roundId.value);
  } catch {
    insightsError.value = t("eval.roundDetail.insights.failed");
  } finally {
    insightsLoading.value = false;
  }
}

async function runPreannotate() {
  if (!evalAssistEnabled.value) return;
  preannotating.value = true;
  try {
    const result = await evalApi.preannotateRound(roundId.value);
    ElMessage.success(t("eval.roundDetail.preannotateDone", { count: result.annotated }));
    await Promise.all([loadDetail(), refreshLowScore()]);
    if (!insights.value) void refreshInsights();
  } catch {
    ElMessage.error(t("eval.roundDetail.preannotateFailed"));
  } finally {
    preannotating.value = false;
  }
}

async function startRatingRound(): Promise<boolean> {
  startingRound.value = true;
  try {
    await evalApi.startRound(roundId.value);
    ElMessage.success(t("eval.roundsExt.startRatingDone"));
    await loadDetail();
    return true;
  } catch {
    ElMessage.error(t("eval.roundsExt.startRatingFailed"));
    return false;
  } finally {
    startingRound.value = false;
  }
}

async function triggerResample() {
  resampling.value = true;
  try {
    const res = await evalApi.resampleRound(roundId.value);
    ElMessage.success(t("eval.roundsExt.resampleDone", { count: res.created }));
    await loadQcSummary();
  } catch {
    ElMessage.error(t("eval.roundsExt.resampleFailed"));
  } finally {
    resampling.value = false;
  }
}

async function unsuspend(userId: string) {
  const projectId = detail.value?.round.project_id;
  if (!projectId) return;
  unsuspendingUser.value = userId;
  try {
    await evalApi.unsuspendRater(projectId, userId);
    ElMessage.success(t("eval.roundsExt.unsuspended"));
    await loadQcSummary();
  } catch {
    ElMessage.error(t("eval.roundsExt.unsuspendFailed"));
  } finally {
    unsuspendingUser.value = null;
  }
}

async function promoteItemToStandard(item: EvalItem) {
  const projectId = detail.value?.round.project_id;
  if (!projectId) return;
  const resolved = itemResolved(item);
  const grade = Number(manualGrades[item.id] ?? resolved.grade ?? 3);
  promotingItem.value = item.id;
  try {
    await evalApi.addStandardFromRoundItem(projectId, {
      from_item_row_id: item.id,
      grade,
      rationale: (manualReasons[item.id] ?? resolved.reason ?? "").trim() || null,
      symptom_tags: manualSymptomTags[item.id] ?? resolved.symptomTags ?? [],
    });
    ElMessage.success(t("eval.standardBank.promoted"));
  } catch {
    ElMessage.error(t("eval.roundDetail.drilldown.manualFailed"));
  } finally {
    promotingItem.value = null;
  }
}

const availableSymptomTags = computed(() => project.value?.symptom_tags_config?.tags ?? []);

async function completeRound() {
  completing.value = true;
  try {
    const result = await evalApi.completeRound(roundId.value);
    if (detail.value) detail.value = { ...detail.value, round: result.round };
    ElMessage.success(t("eval.roundDetail.completeDone"));
    await loadDetail();
  } catch {
    ElMessage.error(t("eval.roundDetail.completeFailed"));
  } finally {
    completing.value = false;
  }
}

function onLowScoreSelect(queryId: string, event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  if (checked) {
    if (!selectedQueryIds.value.includes(queryId)) {
      selectedQueryIds.value = [...selectedQueryIds.value, queryId];
    }
  } else {
    selectedQueryIds.value = selectedQueryIds.value.filter((id) => id !== queryId);
  }
}

async function pushSelectedToCases() {
  const rows = selectedLowScoreRows.value;
  if (rows.length === 0) return;
  pushing.value = true;
  pushError.value = "";
  const body: {
    queries: string[];
    query_ids: string[];
    max_score?: number;
    symptom_tag?: string;
  } = {
    queries: rows.map((row) => row.query),
    query_ids: rows.map((row) => row.query_id),
  };
  const maxScore = Number(maxScoreInput.value);
  if (Number.isFinite(maxScore)) body.max_score = maxScore;
  const symptomTag = symptomTagInput.value.trim();
  if (symptomTag) body.symptom_tag = symptomTag;
  try {
    const result = await evalApi.pushToCases(roundId.value, body);
    pushResult.value = result;
    const clusterText = result.cluster_ids.join(", ");
    const message = t("eval.roundDetail.lowScore.pushDone", { count: result.pushed });
    ElMessage.success(clusterText ? `${message} (${clusterText})` : message);
  } catch {
    pushError.value = t("eval.roundDetail.lowScore.pushFailed");
    ElMessage.error(pushError.value);
  } finally {
    pushing.value = false;
  }
}

async function saveQuerySet() {
  const rows =
    selectedLowScoreRows.value.length > 0
      ? selectedLowScoreRows.value
      : lowScore.value.queries ?? [];
  if (rows.length === 0 || savingQuerySet.value) return;
  savingQuerySet.value = true;
  try {
    const maxScore = Number(maxScoreInput.value);
    const result = await evalApi.saveRoundQuerySet(roundId.value, {
      name: `${detail.value?.round.name ?? roundId.value} · ${t("eval.roundDetail.lowScore.querySetSuffix")}`,
      kind: "regression",
      query_ids: rows.map((row) => row.query_id),
      queries: rows.map((row) => row.query),
      ...(Number.isFinite(maxScore) ? { max_score: maxScore } : {}),
      ...(symptomTagInput.value.trim()
        ? { symptom_tag: symptomTagInput.value.trim() }
        : {}),
    });
    savedQuerySet.value = {
      id: result.item.id,
      name: result.item.name,
      version: result.item.version,
      count: result.items.length,
    };
    ElMessage.success(
      t("eval.roundDetail.lowScore.exportDone", { count: result.items.length }),
    );
  } catch {
    ElMessage.error(t("eval.roundDetail.lowScore.exportFailed"));
  } finally {
    savingQuerySet.value = false;
  }
}

async function loadBlindPairs() {
  blindError.value = "";
  if (!blindBaselineRoundId.value) {
    blindPairs.value = null;
    return;
  }
  blindLoading.value = true;
  try {
    blindPairs.value = await evalApi.getBlindPairs(
      roundId.value,
      blindBaselineRoundId.value,
    );
  } catch {
    blindError.value = t("eval.roundDetail.blind.loadFailed");
  } finally {
    blindLoading.value = false;
  }
}

async function submitBlindVote(pairId: string, queryId: string, vote: "A" | "B" | "tie") {
  blindVoting.value = `${pairId}:${vote}`;
  try {
    await evalApi.submitBlindVote(roundId.value, {
      pair_id: pairId,
      query_id: queryId,
      vote,
    });
    if (blindPairs.value) {
      blindPairs.value = {
        ...blindPairs.value,
        votes: [
          ...blindPairs.value.votes,
          {
            id: `local-${Date.now()}`,
            pair_id: pairId,
            query_id: queryId,
            vote,
            created_at: new Date().toISOString(),
          },
        ],
      };
    }
    ElMessage.success(t("eval.roundDetail.blind.voteSucceeded"));
  } catch {
    ElMessage.error(t("eval.roundDetail.blind.voteFailed"));
  } finally {
    blindVoting.value = null;
  }
}

function latestVoteFor(queryId: string): string | null {
  const votes = (blindPairs.value?.votes ?? []).filter((vote) => vote.query_id === queryId);
  return votes.length > 0 ? votes[votes.length - 1]!.vote : null;
}

async function loadQcSummary() {
  qcLoading.value = true;
  qcError.value = "";
  try {
    const summary = await evalApi.getQcSummary(roundId.value);
    qcSummary.value = summary;
    for (const item of summary.disagreements ?? []) {
      if (qcGrades[item.item_row_id] === undefined) {
        qcGrades[item.item_row_id] = String(item.human_grade);
      }
      if (qcReasons[item.item_row_id] === undefined) {
        qcReasons[item.item_row_id] = "";
      }
    }
  } catch {
    qcError.value = t("eval.roundDetail.qc.loadFailed");
  } finally {
    qcLoading.value = false;
  }
}

async function submitArbitration(itemRowId: string) {
  const grade = Number(qcGrades[itemRowId]);
  if (!Number.isInteger(grade)) return;
  qcSubmitting.value = itemRowId;
  try {
    await evalApi.arbitrate(roundId.value, {
      item_row_id: itemRowId,
      grade,
      reason: (qcReasons[itemRowId] ?? "").trim() || null,
      symptom_tags: qcSymptomTags[itemRowId] ?? [],
    });
    ElMessage.success(t("eval.roundDetail.qc.arbitrateSucceeded"));
    await Promise.all([loadDetail(), loadQcSummary()]);
  } catch {
    ElMessage.error(t("eval.roundDetail.qc.arbitrateFailed"));
  } finally {
    qcSubmitting.value = null;
  }
}

watch(activeTab, (tab) => {
  if (tab === "blind") void loadBlindPairs();
  if (tab === "qc") void loadQcSummary();
});

async function onBaselineChange() {
  const id = baselineRoundId.value;
  if (!id) {
    baselineDetail.value = null;
    baselineJudgments.value = [];
    return;
  }
  try {
    const response = await evalApi.getRound(id);
    baselineDetail.value = response;
    baselineJudgments.value = response.judgments ?? [];
  } catch {
    baselineDetail.value = null;
    baselineJudgments.value = [];
  }
}

function exportMetricsJson() {
  downloadTextFile(
    `round-${roundId.value}-metrics.json`,
    JSON.stringify(
      {
        round_id: roundId.value,
        baseline_round_id: baselineRoundId.value || null,
        k: currentMetrics.value.k,
        current: currentMetrics.value,
        baseline: baselineRoundId.value ? baselineMetrics.value : null,
        generated_at: new Date().toISOString(),
      },
      null,
      2,
    ),
    "application/json",
  );
}

function exportMetricsCsv() {
  const lines = [
    "metric,current,baseline,delta",
    [
      "ndcg@10",
      currentMetrics.value.ndcg.toFixed(4),
      baselineRoundId.value ? baselineMetrics.value.ndcg.toFixed(4) : "",
      baselineRoundId.value
        ? (currentMetrics.value.ndcg - baselineMetrics.value.ndcg).toFixed(4)
        : "",
    ].join(","),
    [
      "precision@10",
      currentMetrics.value.precision.toFixed(4),
      baselineRoundId.value ? baselineMetrics.value.precision.toFixed(4) : "",
      baselineRoundId.value
        ? (currentMetrics.value.precision - baselineMetrics.value.precision).toFixed(4)
        : "",
    ].join(","),
    [
      "mrr@10",
      currentMetrics.value.mrr.toFixed(4),
      baselineRoundId.value ? baselineMetrics.value.mrr.toFixed(4) : "",
      baselineRoundId.value
        ? (currentMetrics.value.mrr - baselineMetrics.value.mrr).toFixed(4)
        : "",
    ].join(","),
  ];
  downloadTextFile(`round-${roundId.value}-metrics.csv`, lines.join("\n"), "text/csv");
}

function openSerpCompare(row: unknown) {
  const queryId = (row as { query_id?: string }).query_id;
  serpQuery.value =
    detail.value?.queries.find((query) => query.id === queryId) ?? null;
  serpModalVisible.value = true;
}

function openDrilldown(row: unknown) {
  const queryId = (row as { query_id?: string }).query_id;
  const query = detail.value?.queries.find((entry) => entry.id === queryId) ?? null;
  drilldownQueryId.value = query?.id ?? null;
  if (query) {
    for (const item of query.items) {
      const resolved = resolveItemJudgment(item.id, judgments.value);
      manualGrades[item.id] = String(resolved.grade ?? 1);
      manualReasons[item.id] = resolved.reason ?? "";
      manualSymptomTags[item.id] = [...(resolved.symptomTags ?? [])];
    }
  }
  drawerVisible.value = true;
}

function itemResolved(item: EvalItem) {
  return resolveItemJudgment(item.id, judgments.value);
}

function llmJudgmentFor(itemId: string): EvalJudgment | null {
  const matches = judgments.value.filter(
    (judgment) => judgment.item_row_id === itemId && judgment.source === "llm",
  );
  return matches[matches.length - 1] ?? null;
}

async function submitManualJudgment(item: EvalItem) {
  const grade = Number(manualGrades[item.id]);
  if (!Number.isInteger(grade)) return;
  const reason = (manualReasons[item.id] ?? "").trim();
  manualSubmitting.value = item.id;
  try {
    await evalApi.submitJudgment({
      round_id: roundId.value,
      item_row_id: item.id,
      grade,
      reason: reason || null,
      symptom_tags: manualSymptomTags[item.id] ?? [],
      source: "human",
    });
    ElMessage.success(t("eval.roundDetail.drilldown.manualDone"));
    await loadDetail();
  } catch {
    ElMessage.error(t("eval.roundDetail.drilldown.manualFailed"));
  } finally {
    manualSubmitting.value = null;
  }
}

const evalStages = computed<WorkflowStageItem[]>(() => {
  const done = detail.value?.round.status === "done";
  return [
    { key: "eval", label: t("loop.stages.eval"), status: done ? "done" : "current" },
    { key: "cases", label: t("loop.stages.cases"), status: done ? "current" : "upcoming" },
    { key: "rules", label: t("loop.stages.rules"), status: "upcoming" },
    { key: "experiments", label: t("loop.stages.experiments"), status: "upcoming" },
  ];
});

const evalStageHint = computed(() => {
  const status = detail.value?.round.status;
  if (status === "done") return t("loop.evalGuideHintDone");
  if (status === "rating" || status === "arbitrating") return t("loop.evalGuideHintRating");
  return t("loop.evalGuideHintDraft");
});

onMounted(async () => {
  await loadDetail();
  if (!loadError.value) {
    void loadRelated();
    void refreshLowScore();
    void refreshInsights();
  }
});

onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="sl-stack" data-test="eval-round-detail-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :breadcrumbs="breadcrumbs"
      :title="detail?.round?.name ?? t('eval.roundDetail.title')"
      :subtitle="detail?.round ? `${detail.round.id} · ${modeLabel(detail.round.mode)}` : ''"
      @navigate="router.push"
    >
      <template v-if="detail?.round" #meta>
        <div class="sl-inline">
          <StatusBadge :label="statusLabel(detail.round.status)" :tone="statusTone(detail.round.status)" />
          <StatusBadge :label="modeLabel(detail.round.mode)" tone="accent" />
        </div>
      </template>
      <template #actions>
        <div class="sl-inline rd-header-actions">
          <ElButton size="small" text @click="router.push('/eval/rounds')">
            {{ t("eval.roundDetail.backList") }}
          </ElButton>
          <ElTooltip
            :content="evalAssistDisabledTip"
            :disabled="evalAssistEnabled || primaryActionKey !== 'preannotate'"
            placement="top"
          >
            <span class="rd-tooltip-trigger">
              <ElButton
                type="primary"
                :loading="primaryActionLoading"
                :disabled="!evalAssistEnabled && primaryActionKey === 'preannotate'"
                data-test="round-primary-action"
                @click="runPrimaryAction"
              >
                {{ primaryActionLabel }}
              </ElButton>
            </span>
          </ElTooltip>
          <div class="rd-more">
            <ElButton
              size="small"
              data-test="round-more-actions"
              aria-haspopup="menu"
              :aria-expanded="moreActionsOpen"
              @click="moreActionsOpen = !moreActionsOpen"
            >
              {{ t("eval.roundDetail.moreActions") }}
            </ElButton>
            <div
              v-show="moreActionsOpen"
              class="rd-more__menu"
              role="menu"
              data-test="round-more-actions-menu"
            >
              <ElButton
                v-if="detail?.round.status === 'draft'"
                size="small"
                text
                :loading="startingRound"
                data-test="round-start-rating"
                @click="moreActionsOpen = false; startRatingRound()"
              >
                {{ t("eval.roundsExt.startRating") }}
              </ElButton>
              <ElButton
                v-if="detail && detail.round.status !== 'done'"
                size="small"
                text
                data-test="round-go-tasks"
                @click="moreActionsOpen = false; router.push(`/eval/tasks?round_id=${roundId}`)"
              >
                {{ t("eval.roundsExt.goTasks") }}
              </ElButton>
              <ElButton
                v-if="detail"
                size="small"
                text
                data-test="round-go-arbitration"
                @click="moreActionsOpen = false; router.push(`/eval/arbitration?round_id=${roundId}`)"
              >
                {{ t("eval.roundsExt.goArbitration") }}
              </ElButton>
              <ElButton
                v-if="detail"
                size="small"
                text
                :loading="resampling"
                data-test="round-resample"
                @click="moreActionsOpen = false; triggerResample()"
              >
                {{ t("eval.roundsExt.resampleBtn") }}
              </ElButton>
              <ElTooltip
                :content="evalAssistDisabledTip"
                :disabled="evalAssistEnabled"
                placement="left"
              >
                <span class="rd-more__tooltip-wrap">
                  <ElButton
                    size="small"
                    text
                    :loading="preannotating"
                    :disabled="!evalAssistEnabled"
                    data-test="round-preannotate"
                    @click="moreActionsOpen = false; runPreannotate()"
                  >
                    {{ preannotating ? t("eval.roundDetail.preannotating") : t("eval.roundDetail.preannotate") }}
                  </ElButton>
                </span>
              </ElTooltip>
              <ElButton
                size="small"
                text
                :loading="completing"
                data-test="round-complete"
                @click="moreActionsOpen = false; completeRound()"
              >
                {{ completing ? t("eval.roundDetail.completing") : t("eval.roundDetail.complete") }}
              </ElButton>
            </div>
          </div>
        </div>
      </template>
    </PageHeader>
    <section v-if="detail?.personalization_metrics" class="sl-card" data-test="personalization-metrics-panel">
      <h3 class="sl-card__title">{{ t("personalization.eval.metricsTitle") }}</h3>
      <EmptyState
        v-if="!detail.personalization_metrics.known"
        :title="t('personalization.eval.metricsKnownFalse')"
        test-id="personalization-metrics-empty"
      />
      <div v-else class="pers-metrics-row">
        <div class="pers-metric-cell">
          <span class="sl-field__hint">{{ t("personalization.eval.metricNdcg") }}</span>
          <strong data-test="metric-ndcg-pers">{{ fmtPersMetric(detail.personalization_metrics.ndcg_personalized_at_10) }}</strong>
        </div>
        <div class="pers-metric-cell">
          <span class="sl-field__hint">{{ t("personalization.eval.metricFloor") }}</span>
          <strong data-test="metric-floor-rate">{{ fmtPersMetric(detail.personalization_metrics.relevance_floor_violation_rate, true) }}</strong>
        </div>
        <div class="pers-metric-cell">
          <span class="sl-field__hint">{{ t("personalization.eval.metricDiversity") }}</span>
          <strong data-test="metric-diversity">{{ fmtPersMetric(detail.personalization_metrics.inter_persona_diversity) }}</strong>
        </div>
        <div class="pers-metric-cell">
          <span class="sl-field__hint">{{ t("personalization.eval.metricColdParity") }}</span>
          <strong data-test="metric-cold-parity">{{ fmtPersMetric(detail.personalization_metrics.cold_start_parity) }}</strong>
        </div>
      </div>
    </section>

    <ErrorState
      v-if="loadError"
      :title="t('common.loadingFailed')"
      :description="loadError"
      :retry-label="t('common.retry')"
      @retry="loadDetail"
    />

    <template v-else-if="detail">
      <section
        class="sl-card rd-summary-bar"
        data-test="round-execution-summary"
      >
        <div class="sl-inline sl-wrap st-1">
          <template v-if="executionSnapshot">
            <StatusBadge
              :label="t(`ux.eval.roundDetail.summaryEvalMode.${executionSnapshot.eval_mode}`)"
              :tone="executionSnapshot.eval_mode === 'compare_baseline' ? 'accent' : 'info'"
            />
            <span class="sl-field__hint" data-test="round-summary-source">
              <template v-if="executionSnapshot.source_mode === 'connector'">
                {{ t("ux.eval.roundDetail.summarySourceConnector") }}:
                {{ executionSnapshot.connector_name || executionSnapshot.connector_id || "—" }}
                · {{ executionSnapshot.env || "primary" }}
                · {{ t("ux.eval.roundDetail.summaryTopK", { k: executionSnapshot.top_k ?? 10 }) }}
              </template>
              <template v-else>
                {{ t("ux.eval.roundDetail.summarySourceManual") }}
              </template>
            </span>
            <span
              v-if="executionSnapshot.pipeline"
              class="rd-summary-chip"
              data-test="round-summary-pipeline"
            >
              <span class="sl-field__hint">{{ t("ux.eval.roundDetail.summaryPipeline") }}:</span>
              <RouterLink
                v-if="executionSnapshot.pipeline.profile_id"
                :to="`/rules/pipelines/${executionSnapshot.pipeline.profile_id}`"
                class="mono-text"
              >
                {{ executionSnapshot.pipeline.name || executionSnapshot.pipeline.profile }} @ {{ executionSnapshot.pipeline.version }}
              </RouterLink>
              <span v-else class="mono-text">
                {{ executionSnapshot.pipeline.name || executionSnapshot.pipeline.profile }} @ {{ executionSnapshot.pipeline.version }}
              </span>
            </span>
            <span
              v-if="executionSnapshot.ruleset"
              class="rd-summary-chip"
              data-test="round-summary-ruleset"
            >
              <span class="sl-field__hint">{{ t("ux.eval.roundDetail.summaryRuleset") }}:</span>
              <RouterLink
                v-if="executionSnapshot.ruleset.ruleset_id"
                :to="`/rules/rulesets/${executionSnapshot.ruleset.ruleset_id}`"
                class="mono-text"
              >
                {{ executionSnapshot.ruleset.name || executionSnapshot.ruleset.version }} @ {{ executionSnapshot.ruleset.version }}
              </RouterLink>
              <span v-else class="mono-text">
                {{ executionSnapshot.ruleset.name || executionSnapshot.ruleset.version }} @ {{ executionSnapshot.ruleset.version }}
              </span>
            </span>
          </template>
          <span v-else class="sl-field__hint" data-test="round-summary-legacy">
            {{ t("ux.eval.roundDetail.configLegacyNotice") }}
          </span>
        </div>
        <div class="sl-inline sl-wrap st-1">
          <div
            v-if="comparisonTargetLabel"
            class="sl-inline sl-wrap st-2"
            data-test="round-comparison-target"
          >
            <span class="sl-field__hint">{{ t("eval.roundDetail.comparisonCard", { target: comparisonTargetLabel }) }}</span>
            <RouterLink
              v-if="comparisonInfo?.baseline_round_id"
              :to="`/eval/rounds/${comparisonInfo.baseline_round_id}`"
              data-test="round-comparison-baseline-link"
            >
              {{ t("eval.roundDetail.openBaselineRound") }}
            </RouterLink>
          </div>
          <ElButton
            size="small"
            text
            data-test="round-workflow-guide-toggle"
            :aria-expanded="workflowGuideOpen"
            @click="workflowGuideOpen = !workflowGuideOpen"
          >
            {{ t("ux.eval.roundDetail.workflowGuideToggle") }} {{ workflowGuideOpen ? "▾" : "▸" }}
          </ElButton>
        </div>
      </section>

      <WorkflowGuide v-if="workflowGuideOpen" :stages="evalStages" :hint="evalStageHint" />

      <section class="sl-card sl-stack rd-state rd-state--compact" data-test="round-state-stepper">
        <ol class="rd-stages">
          <li
            v-for="(key, idx) in STAGE_KEYS"
            :key="key"
            class="rd-stage"
            :class="`is-${stageState(key)}`"
            :data-test="`round-stage-${key}`"
            :aria-current="stageState(key) === 'current' ? 'step' : undefined"
          >
            <span class="rd-stage__index">{{ idx + 1 }}</span>
            <span>{{ t(`eval.roundDetail.stages.${key}`) }}</span>
          </li>
        </ol>
        <p class="sl-field__hint" data-test="round-next-hint">{{ roundStateHint }}</p>
        <AiCapabilityNotice
          v-if="!evalAssistEnabled && primaryActionKey === 'preannotate'"
          capability="eval_assist"
          :master-disabled="masterAiDisabled"
          compact
        />
      </section>

      <div v-if="activeStatus" class="sl-banner sl-banner--info" data-test="round-active-hint">
        {{ t("eval.roundDetail.activeHint") }}
      </div>

      <section
        v-if="isAiAnswerRound && aiAnswerSummary"
        class="sl-stack"
        data-test="ai-answer-round-detail"
      >
        <div class="sl-grid st-3">
          <MetricTile
            :label="t('aiAnswer.eval.faithfulness')"
            :value="`${(aiAnswerSummary.summary.avg_faithfulness * 100).toFixed(1)}%`"
            tone="accent"
          />
          <MetricTile
            :label="t('aiAnswer.eval.citation')"
            :value="`${(aiAnswerSummary.summary.avg_citation_accuracy * 100).toFixed(1)}%`"
            tone="info"
          />
          <MetricTile
            :label="t('aiAnswer.eval.relevance')"
            :value="`${(aiAnswerSummary.summary.avg_relevance_completeness * 100).toFixed(1)}%`"
            tone="success"
          />
          <MetricTile
            :label="t('aiAnswer.eval.hallucinations')"
            :value="aiAnswerSummary.summary.severe_hallucination_count"
            :tone="aiAnswerSummary.summary.severe_hallucination_count > 0 ? 'danger' : 'success'"
          />
        </div>
        <div class="sl-grid st-3">
          <MetricTile
            :label="t('aiAnswer.eval.trigger')"
            :value="`${(aiAnswerSummary.summary.avg_trigger_appropriateness * 100).toFixed(1)}%`"
            tone="info"
          />
          <MetricTile
            :label="t('aiAnswer.eval.safety')"
            :value="`${(aiAnswerSummary.summary.avg_safety_tone * 100).toFixed(1)}%`"
            tone="success"
          />
          <MetricTile
            :label="t('aiAnswer.kpi.p95Ttft')"
            :value="`${aiAnswerSummary.summary.p95_ttft_ms}ms`"
          />
          <MetricTile
            :label="t('aiAnswer.kpi.avgCost')"
            :value="`$${aiAnswerSummary.summary.avg_cost_usd.toFixed(4)}`"
          />
        </div>
        <section class="sl-card sl-stack">
          <h2 class="sl-card__title">{{ t("aiAnswer.eval.itemsTitle") }}</h2>
          <ElTable
            :data="aiAnswerSummary.items"
            size="small"
            data-test="ai-answer-eval-items-table"
          >
            <ElTableColumn prop="query" label="Query" min-width="150" />
            <ElTableColumn :label="t('aiAnswer.eval.answerCol')" min-width="240">
              <template #default="{ row }">
                <div>{{ (row as any).abstained ? t("aiAnswer.sandbox.abstained", { reason: (row as any).trigger_reason || "abstained" }) : (row as any).answer_text.slice(0, 160) }}</div>
                <div class="sl-inline sl-wrap st-4">
                  <ElTag
                    v-for="c in (row as any).citations"
                    :key="c.index"
                    size="small"
                    type="info"
                  >
                    [{{ c.index }}] {{ c.source_type }}
                  </ElTag>
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('aiAnswer.eval.faithfulness')" width="90">
              <template #default="{ row }">{{ (row as any).score ? `${((row as any).score.faithfulness * 100).toFixed(0)}%` : "—" }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('aiAnswer.eval.citation')" width="90">
              <template #default="{ row }">{{ (row as any).score ? `${((row as any).score.citation_accuracy * 100).toFixed(0)}%` : "—" }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('aiAnswer.eval.relevance')" width="90">
              <template #default="{ row }">{{ (row as any).score ? `${((row as any).score.relevance_completeness * 100).toFixed(0)}%` : "—" }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('aiAnswer.eval.scoreSourceCol')" width="90">
              <template #default="{ row }">
                <ElTag v-if="(row as any).score" size="small" :type="(row as any).score.source === 'human' ? 'success' : 'info'">
                  {{ (row as any).score.source }}
                </ElTag>
                <span v-else>—</span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('aiAnswer.eval.rationaleCol')" min-width="160">
              <template #default="{ row }">{{ (row as any).score?.rationale || "—" }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('aiAnswer.versions.actions')" width="120" fixed="right">
              <template #default="{ row }">
                <ElButton
                  size="small"
                  :data-test="`ai-answer-score-btn-${(row as any).id}`"
                  @click="openAiScoreDialog(row as any)"
                >
                  {{ t("aiAnswer.eval.scoreAction") }}
                </ElButton>
              </template>
            </ElTableColumn>
          </ElTable>
        </section>
      </section>

      <ElTabs v-else v-model="activeTab" data-test="round-detail-tabs">
        <ElTabPane :label="t('eval.roundDetail.tabs.overview')" name="overview">
          <div class="sl-stack">
            <div class="sl-grid st-3">
              <MetricTile
                :label="t('eval.roundDetail.kpi.totalQueries')"
                :value="summary.totalQueries"
                tone="accent"
                data-test="kpi-total-queries"
              />
              <MetricTile
                :label="t('eval.roundDetail.kpi.judged')"
                :value="summary.judgedItems"
                tone="info"
                data-test="kpi-judged"
              />
              <MetricTile
                :label="t('eval.roundDetail.kpi.avgGrade')"
                :value="formatAverage(summary.averageGrade)"
                tone="success"
                data-test="kpi-avg-grade"
              />
              <MetricTile
                :label="t('eval.roundDetail.kpi.lowScore')"
                :value="lowScoreCount"
                tone="warning"
                data-test="kpi-low-score"
              />
            </div>

            <div class="sl-grid st-5">
              <MetricTile
                label="NDCG@10"
                :value="formatMetric(currentMetrics.ndcg)"
                tone="accent"
              />
              <MetricTile
                label="Precision@10"
                :value="formatMetric(currentMetrics.precision)"
                tone="info"
              />
              <MetricTile
                label="MRR@10"
                :value="formatMetric(currentMetrics.mrr)"
                tone="success"
              />
            </div>

            <section class="sl-card sl-stack">
              <h2 class="sl-card__title">{{ t("eval.roundDetail.coverageTitle") }}</h2>
              <CoverageBar
                v-for="(source, index) in JUDGMENT_SOURCES"
                :key="source"
                :label="`${t(`eval.roundDetail.coverage.${source}`)} (${summary.sourceCounts[source] ?? 0})`"
                :value="summary.sourceCounts[source] ?? 0"
                :max="summary.totalJudgments || 1"
                :tone="coverageTone(index)"
                :data-test="`coverage-${source}`"
              />
            </section>

            <section
              v-if="detail.round.mode.includes('cascade')"
              class="sl-card sl-stack"
              data-test="round-cascade-funnel"
            >
              <CascadeFunnel
                :title="t('eval.roundDetail.cascadeTitle')"
                :stages="cascadeStages"
              />
            </section>
          </div>
        </ElTabPane>

        <ElTabPane :label="t('ux.eval.roundDetail.tabConfig')" name="config">
          <div class="sl-stack" data-test="round-config-panel">
            <section class="sl-card sl-stack">
              <h2 class="sl-card__title">{{ t("ux.eval.roundDetail.configTitle") }}</h2>
              <div
                v-if="!executionSnapshot"
                class="sl-banner sl-banner--info"
                data-test="round-legacy-trace-hint"
              >
                {{ t("ux.eval.roundDetail.configLegacyNotice") }}
              </div>
              <div v-else class="sl-form-grid">
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.roundDetail.configEvalMode") }}</span>
                  <StatusBadge
                    :label="t(`ux.eval.roundDetail.summaryEvalMode.${executionSnapshot.eval_mode}`)"
                    :tone="executionSnapshot.eval_mode === 'compare_baseline' ? 'accent' : 'info'"
                  />
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.roundDetail.configConnector") }}</span>
                  <span>
                    {{
                      executionSnapshot.source_mode === "connector"
                        ? executionSnapshot.connector_name || executionSnapshot.connector_id || "—"
                        : t("ux.eval.roundDetail.summarySourceManual")
                    }}
                  </span>
                </div>
                <div v-if="executionSnapshot.source_mode === 'connector'" class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.roundDetail.configEnv") }}</span>
                  <span>{{ executionSnapshot.env || "primary" }}</span>
                </div>
                <div v-if="executionSnapshot.source_mode === 'connector'" class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.roundDetail.configTopK") }}</span>
                  <span>{{ executionSnapshot.top_k ?? 10 }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.roundDetail.configMode") }}</span>
                  <span>{{ modeLabel(detail.round.mode) }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.roundDetail.configQuerySet") }}</span>
                  <span>{{ executionSnapshot.query_set_name || executionSnapshot.query_set_id || "—" }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.roundDetail.configPipeline") }}</span>
                  <div v-if="executionSnapshot.pipeline" class="sl-inline sl-wrap st-2">
                    <RouterLink
                      v-if="executionSnapshot.pipeline.profile_id"
                      :to="`/rules/pipelines/${executionSnapshot.pipeline.profile_id}`"
                      class="mono-text"
                    >
                      {{ executionSnapshot.pipeline.name || executionSnapshot.pipeline.profile }} @ {{ executionSnapshot.pipeline.version }}
                    </RouterLink>
                    <span v-else class="mono-text">
                      {{ executionSnapshot.pipeline.name || executionSnapshot.pipeline.profile }} @ {{ executionSnapshot.pipeline.version }}
                    </span>
                    <StatusBadge
                      :label="sourceBadgeLabel(executionSnapshot.pipeline.source)"
                      :tone="executionSnapshot.pipeline.source === 'override' ? 'accent' : 'neutral'"
                    />
                  </div>
                  <span v-else>—</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.roundDetail.configRuleset") }}</span>
                  <div v-if="executionSnapshot.ruleset" class="sl-inline sl-wrap st-2">
                    <RouterLink
                      v-if="executionSnapshot.ruleset.ruleset_id"
                      :to="`/rules/rulesets/${executionSnapshot.ruleset.ruleset_id}`"
                      class="mono-text"
                    >
                      {{ executionSnapshot.ruleset.name || executionSnapshot.ruleset.version }} @ {{ executionSnapshot.ruleset.version }}
                    </RouterLink>
                    <span v-else class="mono-text">
                      {{ executionSnapshot.ruleset.name || executionSnapshot.ruleset.version }} @ {{ executionSnapshot.ruleset.version }}
                    </span>
                    <StatusBadge
                      :label="sourceBadgeLabel(executionSnapshot.ruleset.source)"
                      :tone="executionSnapshot.ruleset.source === 'override' ? 'accent' : 'neutral'"
                    />
                  </div>
                  <span v-else>—</span>
                </div>
                <div v-if="configReuseSummary" class="sl-field">
                  <span class="sl-field__label">{{ t("ux.eval.roundDetail.configReuse") }}</span>
                  <span>
                    {{
                      t("ux.eval.roundDetail.configReuseValue", {
                        reused: configReuseSummary.reused,
                        fresh: configReuseSummary.fresh,
                      })
                    }}
                  </span>
                </div>
              </div>
            </section>

            <section class="sl-card sl-stack">
              <div class="sl-inline sl-wrap st-6">
                <div>
                  <h2 class="sl-card__title">{{ t("ux.eval.roundDetail.hitsSummaryTitle") }}</h2>
                  <p class="sl-card__description">{{ t("ux.eval.roundDetail.hitsSummaryHint") }}</p>
                </div>
                <ElButton
                  v-if="selectedRuleFilter"
                  size="small"
                  data-test="round-rule-filter-clear"
                  @click="selectedRuleFilterId = null"
                >
                  {{
                    t("ux.eval.roundDetail.hitsClearFilter", {
                      rule: formatRuleHitLabel(selectedRuleFilter),
                    })
                  }}
                </ElButton>
              </div>
              <div
                v-if="!hasRecordedTrace"
                class="sl-field__hint"
                data-test="round-matched-rules-empty"
              >
                {{ t("ux.eval.roundDetail.hitsEmpty") }}
              </div>
              <ElTable class="sl-w-full"
                v-else
                :data="matchedRulesSummary"
                row-key="rule_id"
                data-test="round-matched-rules-table"
                @row-click="toggleRuleFilter"
              >
                <ElTableColumn :label="t('ux.eval.roundDetail.hitsColRule')" min-width="220">
                  <template #default="{ row }">
                    <div class="sl-stack st-7">
                      <strong>{{ formatRuleHitLabel(row as EvalMatchedRuleSummary) }}</strong>
                      <span class="sl-field__hint mono-text">{{ row.rule_id }}</span>
                    </div>
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('ux.eval.roundDetail.hitsColType')" width="120">
                  <template #default="{ row }">
                    <StatusBadge :label="ruleHitTypeLabel(row.type)" tone="info" />
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('ux.eval.roundDetail.hitsColRuleset')" min-width="180">
                  <template #default="{ row }">
                    <span class="mono-text">
                      {{ [row.ruleset_name, row.ruleset_version].filter(Boolean).join(" · ") || "—" }}
                    </span>
                  </template>
                </ElTableColumn>
                <ElTableColumn
                  :label="t('ux.eval.roundDetail.hitsColQueries')"
                  prop="query_count"
                  width="120"
                />
                <ElTableColumn
                  :label="t('ux.eval.roundDetail.hitsColItems')"
                  prop="item_count"
                  width="120"
                />
              </ElTable>
            </section>

            <section v-if="hasRecordedTrace" class="sl-card sl-stack" data-test="round-query-hits-list">
              <h2 class="sl-card__title">{{ t("ux.eval.roundDetail.queryHitsTitle") }}</h2>
              <p v-if="filteredQueryHitRows.length === 0" class="sl-field__hint">
                {{ t("ux.eval.roundDetail.queryHitsEmpty") }}
              </p>
              <div
                v-for="entry in filteredQueryHitRows"
                :key="entry.query.id"
                class="sl-surface-muted sl-stack"
                :data-test="`round-query-hit-${entry.query.id}`"
              >
                <div class="sl-inline sl-wrap st-6">
                  <div class="sl-inline sl-wrap st-1">
                    <strong>{{ entry.query.text }}</strong>
                    <span
                      v-if="entry.trace && entry.trace.effective_query !== entry.query.text"
                      class="sl-field__hint"
                    >
                      {{ t("ux.eval.roundDetail.queryHitsEffective", { query: entry.trace.effective_query }) }}
                    </span>
                    <span
                      v-if="entry.trace && entry.trace.expanded_queries.length > 0"
                      class="sl-field__hint"
                    >
                      {{ t("ux.eval.roundDetail.queryHitsExpanded", { queries: entry.trace.expanded_queries.join(", ") }) }}
                    </span>
                  </div>
                  <div class="sl-inline sl-wrap st-8">
                    <StatusBadge
                      v-for="hit in (entry.trace?.matched_rules ?? []).slice(0, 6)"
                      :key="`${entry.query.id}-${hit.rule_id}`"
                      :label="formatRuleHitLabel(hit)"
                      :title="hit.rule_id"
                      tone="info"
                    />
                    <span
                      v-if="!entry.trace || entry.trace.matched_rules.length === 0"
                      class="sl-field__hint"
                    >
                      {{ t("ux.eval.roundDetail.queryHitsNoRules") }}
                    </span>
                  </div>
                </div>
                <div v-if="entry.items.length > 0" class="rd-hit-items">
                  <div
                    v-for="itemEntry in entry.items"
                    :key="itemEntry.item.id"
                    class="rd-hit-item"
                  >
                    <span class="mono-text rd-hit-item__rank">
                      {{ t("ux.eval.roundDetail.queryHitsRank", { rank: itemEntry.item.rank }) }}
                    </span>
                    <span class="rd-hit-item__title">{{ itemEntry.item.title }}</span>
                    <span v-if="itemEntry.score !== null" class="sl-field__hint mono-text">
                      {{ t("ux.eval.roundDetail.queryHitsScore", { score: itemEntry.score.toFixed(3) }) }}
                    </span>
                    <StatusBadge
                      v-if="itemEntry.grade !== null"
                      :label="t('ux.eval.roundDetail.queryHitsGrade', { grade: itemEntry.grade })"
                      :tone="itemEntry.grade >= 2 ? 'success' : 'warning'"
                    />
                    <div v-if="itemEntry.matched_rules.length > 0" class="sl-inline sl-wrap st-8">
                      <StatusBadge
                        v-for="hit in itemEntry.matched_rules.slice(0, 4)"
                        :key="`${itemEntry.item.id}-${hit.rule_id}`"
                        :label="formatRuleHitLabel(hit)"
                        :title="hit.rule_id"
                        tone="accent"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </ElTabPane>

        <ElTabPane :label="t('eval.roundDetail.tabs.insights')" name="insights">
          <div class="sl-stack">
            <section class="sl-card sl-stack">
              <div class="sl-inline st-9">
                <h2 class="sl-card__title">{{ t("eval.roundDetail.insights.title") }}</h2>
                <ElTooltip
                  :content="evalAssistDisabledTip"
                  :disabled="evalAssistEnabled"
                  placement="top"
                >
                  <span class="rd-tooltip-trigger">
                    <ElButton
                      size="small"
                      :loading="insightsLoading"
                      :disabled="!evalAssistEnabled"
                      data-test="ai-insights-regenerate"
                      @click="refreshInsights"
                    >
                      {{
                        insightsLoading
                          ? t("eval.roundDetail.insights.regenerating")
                          : t("eval.roundDetail.insights.regenerate")
                      }}
                    </ElButton>
                  </span>
                </ElTooltip>
              </div>
              <AiCapabilityNotice
                v-if="!evalAssistEnabled"
                capability="eval_assist"
                :master-disabled="masterAiDisabled"
                compact
              />
              <p v-if="insightsError" class="sl-form-error" role="alert">{{ insightsError }}</p>
              <AiInsightCard
                v-if="insights"
                :title="t('eval.roundDetail.insights.title')"
                :summary="insights.summary"
                :degradation-patterns="insights.degradation_patterns"
                :recommended-actions="insights.recommended_actions"
                :source="insightSource"
                :loading="insightsLoading"
                data-test="ai-insight-card"
              />
              <p v-else-if="!insightsLoading" class="sl-card__description">
                {{ t("eval.roundDetail.insights.empty") }}
              </p>
            </section>

            <section class="sl-card sl-stack">
              <h2 class="sl-card__title">{{ t("eval.roundDetail.lowScore.title") }}</h2>
              <div class="sl-inline st-10">
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("eval.roundDetail.lowScore.maxScore") }}</span>
                  <ElInput v-model="maxScoreInput" type="number" step="0.1" data-test="low-score-max-score" />
                </label>
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("eval.roundDetail.lowScore.symptomTag") }}</span>
                  <ElSelect class="st-11"
                    v-if="availableSymptomTags.length > 0"
                    v-model="symptomTagInput"
                    clearable
                    filterable
                    allow-create
                    :placeholder="t('eval.roundDetail.lowScore.symptomTagPlaceholder')"
                    data-test="low-score-symptom-tag"
                  >
                    <ElOption
                      v-for="tag in availableSymptomTags"
                      :key="tag.key"
                      :value="tag.key"
                      :label="tag.label"
                    />
                  </ElSelect>
                  <ElInput v-else v-model="symptomTagInput" :placeholder="t('eval.roundDetail.lowScore.symptomTagPlaceholder')" data-test="low-score-symptom-tag" />
                </label>
                <ElButton data-test="low-score-apply" @click="refreshLowScore">
                  {{ t("eval.roundDetail.lowScore.apply") }}
                </ElButton>
              </div>

              <ElTable class="sl-w-full"
                :data="lowScore.queries ?? []"
                v-loading="lowScoreLoading"
                :empty-text="t('common.empty')"
                row-key="query_id"
                data-test="low-score-table"
              >
                <ElTableColumn :label="t('eval.roundDetail.lowScore.colSelect')" width="70">
                  <template #default="{ row }">
                    <input
                      type="checkbox"
                      :checked="selectedQueryIds.includes(row.query_id)"
                      :data-test="`low-score-select-${row.query_id}`"
                      @change="onLowScoreSelect(row.query_id, $event)"
                    />
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('eval.roundDetail.lowScore.colQuery')" prop="query" min-width="150" />
                <ElTableColumn :label="t('eval.roundDetail.lowScore.colAvgScore')" width="110">
                  <template #default="{ row }">{{ Number(row.avg_score).toFixed(2) }}</template>
                </ElTableColumn>
                <ElTableColumn :label="t('eval.roundDetail.lowScore.colSymptomTags')" min-width="170">
                  <template #default="{ row }">
                    {{ (row.symptom_tags ?? []).join(", ") || "—" }}
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('eval.roundDetail.lowScore.colZero')" width="100">
                  <template #default="{ row }">
                    {{ row.zero_result ? t("common.yes") : t("common.no") }}
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('eval.roundDetail.lowScore.colReasons')" min-width="180">
                  <template #default="{ row }">
                    {{ (row.reasons ?? []).join("; ") || "—" }}
                  </template>
                </ElTableColumn>
                <template #empty>
                  <span>{{ t("eval.roundDetail.lowScore.empty") }}</span>
                </template>
              </ElTable>

              <div class="sl-inline st-12">
                <ElButton
                  type="primary"
                  :loading="pushing"
                  :disabled="selectedLowScoreRows.length === 0"
                  data-test="push-selected-cases"
                  @click="pushSelectedToCases"
                >
                  {{
                    pushing
                      ? t("eval.roundDetail.lowScore.pushing")
                      : t("eval.roundDetail.lowScore.pushSelected")
                  }}
                </ElButton>
                <ElButton
                  :loading="savingQuerySet"
                  data-test="export-query-set"
                  @click="saveQuerySet"
                >
                  {{ t("eval.roundDetail.lowScore.saveQuerySet") }}
                </ElButton>
                <ElButton
                  tag="router-link"
                  size="small"
                  v-if="experimentQuerySetRoute"
                  :to="experimentQuerySetRoute"
                  data-test="experiment-query-set-link"
                >
                  {{ t("eval.roundDetail.lowScore.openExperiment") }}
                </ElButton>
              </div>

              <p v-if="pushError" class="sl-form-error" role="alert">{{ pushError }}</p>
              <div
                v-if="pushResult"
                class="sl-banner sl-banner--success sl-stack"
                data-test="push-result"
              >
                <span>{{ t("eval.roundDetail.lowScore.pushDone", { count: pushResult.pushed }) }}</span>
                <div v-if="pushResult.cluster_ids.length > 0" class="sl-inline st-12">
                  <span>{{ t("eval.roundDetail.lowScore.pushClustersLabel") }}</span>
                  <RouterLink
                    v-for="cluster in pushResult.cluster_ids"
                    :key="cluster"
                    :to="`/cases/clusters/${cluster}`"
                    :data-test="`push-cluster-link-${cluster}`"
                  >
                    {{ cluster }}
                  </RouterLink>
                </div>
                <RouterLink to="/cases/clusters" data-test="push-cases-link">
                  {{ t("eval.roundDetail.lowScore.viewClusters") }}
                </RouterLink>
              </div>
              <p v-if="savedQuerySet" class="sl-field__hint" data-test="query-set-ready">
                {{
                  t("eval.roundDetail.lowScore.querySetSaved", {
                    name: savedQuerySet.name,
                    version: savedQuerySet.version,
                    count: savedQuerySet.count,
                  })
                }}
              </p>
            </section>
          </div>
        </ElTabPane>

        <ElTabPane :label="t('eval.roundDetail.tabs.compare')" name="compare">
          <div class="sl-stack">
            <section class="sl-card sl-stack">
              <div class="sl-inline st-10">
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("eval.roundDetail.compare.baseline") }}</span>
                  <ElSelect
                    v-model="baselineRoundId"
                    data-test="baseline-round-select"
                    @change="onBaselineChange"
                    :empty-values="[undefined, null]"
                    :placeholder="t('eval.roundDetail.compare.noBaseline')"
                  >
                    <ElOption value="" :label="t('eval.roundDetail.compare.noBaseline')" />
                    <ElOption v-for="round in availableBaselines" :key="round.id" :value="round.id" :label="round.name" />
                  </ElSelect>
                </label>
                <div class="sl-inline">
                  <ElButton data-test="export-metrics-json" @click="exportMetricsJson">
                    {{ t("eval.roundDetail.compare.exportJson") }}
                  </ElButton>
                  <ElButton data-test="export-metrics-csv" @click="exportMetricsCsv">
                    {{ t("eval.roundDetail.compare.exportCsv") }}
                  </ElButton>
                </div>
              </div>

              <div class="sl-grid st-5">
                <MetricTile
                  :label="t('eval.roundDetail.compare.metricNdcg')"
                  :value="formatMetric(currentMetrics.ndcg)"
                  :hint="
                    baselineRoundId
                      ? t('eval.roundDetail.compare.delta', {
                          delta: formatSigned(currentMetrics.ndcg - baselineMetrics.ndcg),
                        })
                      : t('eval.roundDetail.compare.deltaNone')
                  "
                  :tone="
                    baselineRoundId && currentMetrics.ndcg < baselineMetrics.ndcg
                      ? 'danger'
                      : 'success'
                  "
                  data-test="metric-ndcg"
                />
                <MetricTile
                  :label="t('eval.roundDetail.compare.metricPrecision')"
                  :value="formatMetric(currentMetrics.precision)"
                  :hint="
                    baselineRoundId
                      ? t('eval.roundDetail.compare.delta', {
                          delta: formatSigned(currentMetrics.precision - baselineMetrics.precision),
                        })
                      : t('eval.roundDetail.compare.deltaNone')
                  "
                  tone="info"
                  data-test="metric-precision"
                />
                <MetricTile
                  :label="t('eval.roundDetail.compare.metricMrr')"
                  :value="formatMetric(currentMetrics.mrr)"
                  :hint="
                    baselineRoundId
                      ? t('eval.roundDetail.compare.delta', {
                          delta: formatSigned(currentMetrics.mrr - baselineMetrics.mrr),
                        })
                      : t('eval.roundDetail.compare.deltaNone')
                  "
                  tone="accent"
                  data-test="metric-mrr"
                />
              </div>
              <span class="sl-field__hint">
                {{ t("eval.roundDetail.compare.kHint", { k: currentMetrics.k }) }}
              </span>
              <div
                v-if="comparisonTargetLabel && baselineRoundId"
                class="sl-inline"
                data-test="round-compare-comparison-note"
              >
                <span class="sl-field__hint">{{ comparisonTargetLabel }}</span>
                <RouterLink :to="`/eval/rounds/${baselineRoundId}`">
                  {{ t("eval.roundDetail.openBaselineRound") }}
                </RouterLink>
              </div>
            </section>

            <ElTable class="sl-w-full"
              :data="comparisonRows"
              :empty-text="t('eval.roundDetail.compare.empty')"
              data-test="compare-table"
            >
              <ElTableColumn :label="t('eval.roundDetail.compare.colQuery')" prop="query" min-width="160" />
              <ElTableColumn :label="t('eval.roundDetail.compare.colCurrent')" width="120">
                <template #default="{ row }">{{ formatAverage(row.currentAvg) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('eval.roundDetail.compare.colBaseline')" width="120">
                <template #default="{ row }">{{ formatAverage(row.baselineAvg) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('eval.roundDetail.compare.colDelta')" width="100">
                <template #default="{ row }">{{ formatSigned(row.delta, 2) }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('eval.roundDetail.compare.colActions')" width="230">
                <template #default="{ row }">
                  <div class="sl-table-actions">
                    <ElButton
                      size="small"
                      :data-test="`serp-compare-${row.query_id}`"
                      @click="openSerpCompare(row)"
                    >
                      {{ t("eval.roundDetail.compare.serpCompare") }}
                    </ElButton>
                    <ElButton
                      size="small"
                      :data-test="`judgment-drilldown-${row.query_id}`"
                      @click="openDrilldown(row)"
                    >
                      {{ t("eval.roundDetail.compare.drilldown") }}
                    </ElButton>
                  </div>
                </template>
              </ElTableColumn>
            </ElTable>
          </div>
        </ElTabPane>

        <ElTabPane :label="t('eval.roundDetail.tabs.blind')" name="blind">
          <div class="sl-stack" data-test="blind-review-panel">
            <section class="sl-card sl-stack">
              <h2 class="sl-card__title">{{ t("eval.roundDetail.blind.title") }}</h2>
              <p class="sl-card__description">{{ t("eval.roundDetail.blind.hint") }}</p>
              <div class="sl-inline st-10">
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("eval.roundDetail.blind.baseline") }}</span>
                  <ElSelect
                    v-model="blindBaselineRoundId"
                    data-test="blind-baseline-select"
                    :empty-values="[undefined, null]"
                    :placeholder="t('eval.roundDetail.blind.noBaseline')"
                  >
                    <ElOption value="" :label="t('eval.roundDetail.blind.noBaseline')" />
                    <ElOption v-for="round in availableBaselines" :key="round.id" :value="round.id" :label="round.name" />
                  </ElSelect>
                </label>
                <ElButton
                  :loading="blindLoading"
                  data-test="blind-load"
                  @click="loadBlindPairs"
                >
                  {{
                    blindLoading
                      ? t("eval.roundDetail.blind.loading")
                      : t("eval.roundDetail.blind.loadAction")
                  }}
                </ElButton>
              </div>
              <p v-if="blindError" class="sl-form-error" role="alert">{{ blindError }}</p>
            </section>

            <p v-if="blindPairs && blindPairs.pairs.length === 0" class="sl-field__hint">
              {{ t("eval.roundDetail.blind.empty") }}
            </p>
            <section
              v-for="pair in blindPairs?.pairs ?? []"
              :key="pair.pair_id"
              class="sl-card sl-stack"
              :data-test="`blind-pair-${pair.query_id}`"
            >
              <div class="sl-inline st-13">
                <strong>{{ pair.query }}</strong>
                <span v-if="latestVoteFor(pair.query_id)" class="sl-field__hint">
                  {{ t("eval.roundDetail.blind.voted", { vote: latestVoteFor(pair.query_id) }) }}
                </span>
              </div>
              <div class="sl-grid st-14">
                <div class="sl-stack">
                  <span class="sl-field__label">{{ t("eval.roundDetail.blind.sideA") }}</span>
                  <ol class="sl-stack st-15">
                    <li v-for="entry in pair.side_a.items" :key="entry.item_id">
                      {{ entry.title }} <span class="sl-field__hint">({{ entry.item_id }})</span>
                    </li>
                  </ol>
                </div>
                <div class="sl-stack">
                  <span class="sl-field__label">{{ t("eval.roundDetail.blind.sideB") }}</span>
                  <ol class="sl-stack st-15">
                    <li v-for="entry in pair.side_b.items" :key="entry.item_id">
                      {{ entry.title }} <span class="sl-field__hint">({{ entry.item_id }})</span>
                    </li>
                  </ol>
                </div>
              </div>
              <div class="sl-inline">
                <ElButton
                  :loading="blindVoting === `${pair.pair_id}:A`"
                  :data-test="`blind-vote-A-${pair.query_id}`"
                  @click="submitBlindVote(pair.pair_id, pair.query_id, 'A')"
                >
                  {{ t("eval.roundDetail.blind.voteA") }}
                </ElButton>
                <ElButton
                  :loading="blindVoting === `${pair.pair_id}:B`"
                  :data-test="`blind-vote-B-${pair.query_id}`"
                  @click="submitBlindVote(pair.pair_id, pair.query_id, 'B')"
                >
                  {{ t("eval.roundDetail.blind.voteB") }}
                </ElButton>
                <ElButton
                  :loading="blindVoting === `${pair.pair_id}:tie`"
                  :data-test="`blind-vote-tie-${pair.query_id}`"
                  @click="submitBlindVote(pair.pair_id, pair.query_id, 'tie')"
                >
                  {{ t("eval.roundDetail.blind.voteTie") }}
                </ElButton>
              </div>
            </section>
          </div>
        </ElTabPane>

        <ElTabPane :label="t('eval.roundDetail.tabs.qc')" name="qc">
          <div class="sl-stack" data-test="qc-arbitration-panel">
            <section class="sl-card sl-stack">
              <div class="sl-inline st-9">
                <h2 class="sl-card__title">{{ t("eval.roundDetail.qc.title") }}</h2>
                <ElButton
                  size="small"
                  :loading="qcLoading"
                  data-test="qc-refresh"
                  @click="loadQcSummary"
                >
                  {{ t("eval.roundDetail.qc.refreshAction") }}
                </ElButton>
              </div>
              <p v-if="qcError" class="sl-form-error" role="alert">{{ qcError }}</p>
              <div v-if="qcSummary" class="sl-grid st-5">
                <MetricTile
                  :label="t('eval.roundDetail.qc.totalQcItems')"
                  :value="qcSummary.total_qc_items"
                  tone="info"
                  data-test="qc-total-items"
                />
                <MetricTile
                  :label="t('eval.roundDetail.qc.agreedCount')"
                  :value="qcSummary.agreed_count"
                  tone="success"
                  data-test="qc-agreed-count"
                />
                <MetricTile
                  :label="t('eval.roundDetail.qc.agreementRate')"
                  :value="`${(qcSummary.agreement_rate * 100).toFixed(1)}%`"
                  tone="accent"
                  data-test="qc-agreement-rate"
                />
              </div>
            </section>

            <section v-if="qcSummary?.golden_stats" class="sl-card sl-stack" data-test="qc-golden-panel">
              <div class="sl-inline st-13">
                <h3 class="sl-card__title">{{ t("eval.roundsExt.goldenAccuracy") }}</h3>
                <ElTag :type="(qcSummary.golden_stats.accuracy ?? 1) >= 0.7 ? 'success' : 'danger'">
                  {{
                    qcSummary.golden_stats.accuracy !== null
                      ? `${(qcSummary.golden_stats.accuracy * 100).toFixed(1)}% (${qcSummary.golden_stats.correct}/${qcSummary.golden_stats.total})`
                      : "—"
                  }}
                </ElTag>
              </div>
              <div v-if="qcSummary.suspended_raters && qcSummary.suspended_raters.length > 0" class="sl-stack">
                <span class="sl-field__label">{{ t("eval.roundsExt.suspendedRatersTitle") }}</span>
                <div
                  v-for="rater in qcSummary.suspended_raters"
                  :key="rater.user_id"
                  class="sl-inline st-9"
                >
                  <span>{{ rater.user_id }} · {{ rater.suspend_reason || "—" }}</span>
                  <ElButton
                    size="small"
                    type="primary"
                    :loading="unsuspendingUser === rater.user_id"
                    :data-test="`unsuspend-rater-${rater.user_id}`"
                    @click="unsuspend(rater.user_id)"
                  >
                    {{ t("eval.roundsExt.unsuspendBtn") }}
                  </ElButton>
                </div>
              </div>
            </section>

            <section class="sl-card sl-stack" data-test="qc-disagreements">
              <h3 class="sl-card__title">{{ t("eval.roundDetail.qc.disagreementsTitle") }}</h3>
              <span
                v-if="qcSummary && qcSummary.disagreements.length === 0"
                class="sl-field__hint"
              >
                {{ t("eval.roundDetail.qc.noDisagreements") }}
              </span>
              <ElTable class="sl-w-full"
                v-if="qcSummary && qcSummary.disagreements.length > 0"
                :data="qcSummary.disagreements"
              >
                <ElTableColumn :label="t('eval.roundDetail.qc.colItem')" min-width="180">
                  <template #default="{ row }">
                    <div>{{ row.query_text || row.query_id }}</div>
                    <div class="sl-field__hint">{{ row.item_title || row.item_row_id }}</div>
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('eval.roundDetail.qc.colHuman')" prop="human_grade" width="80" />
                <ElTableColumn :label="t('eval.roundDetail.qc.colQc')" prop="qc_grade" width="80" />
                <ElTableColumn :label="t('eval.roundDetail.qc.colReasons')" min-width="180">
                  <template #default="{ row }">
                    {{ row.human_reason ?? "—" }} / {{ row.qc_reason ?? "—" }}
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('eval.roundDetail.qc.colArbitration')" min-width="320">
                  <template #default="{ row }">
                    <div class="sl-stack st-2">
                      <div class="sl-inline st-16">
                        <ElSelect
                          v-model="qcGrades[row.item_row_id]"
                                                    :data-test="`qc-arbitrate-grade-${row.item_row_id}`"
                          size="small"
                          class="qc-grade-select"
                          :placeholder="t('common.ph.generic')"
                        >
                          <ElOption v-for="grade in gradeOptions" :key="grade" :value="String(grade)" :label="grade" />
                        </ElSelect>
                        <ElSelect class="st-17"
                          v-if="availableSymptomTags.length > 0"
                          v-model="qcSymptomTags[row.item_row_id]"
                          multiple
                          collapse-tags
                          size="small"
                          :placeholder="t('eval.workbench.symptomTitle')"
                        >
                          <ElOption
                            v-for="tag in availableSymptomTags"
                            :key="tag.key"
                            :value="tag.key"
                            :label="tag.label"
                          />
                        </ElSelect>
                      </div>
                      <div class="sl-inline st-16">
                        <ElInput
                          v-model="qcReasons[row.item_row_id]"
                          class="qc-reason-input"
                          :placeholder="t('eval.roundDetail.qc.arbitrateReasonPlaceholder')"
                          :data-test="`qc-arbitrate-reason-${row.item_row_id}`"
                          size="small"
                        />
                        <ElButton
                          type="primary"
                          size="small"
                          :loading="qcSubmitting === row.item_row_id"
                          :data-test="`qc-arbitrate-submit-${row.item_row_id}`"
                          @click="submitArbitration(row.item_row_id)"
                        >
                          {{
                            qcSubmitting === row.item_row_id
                              ? t("eval.roundDetail.qc.arbitrating")
                              : t("eval.roundDetail.qc.arbitrateSubmit")
                          }}
                        </ElButton>
                      </div>
                    </div>
                  </template>
                </ElTableColumn>
              </ElTable>
            </section>
          </div>
        </ElTabPane>
      </ElTabs>
    </template>

    <ElDialog
      v-model="serpModalVisible"
      :title="t('eval.roundDetail.serp.title')"
      width="860px"
      :close-on-click-modal="false"
    >
      <div data-test="serp-diff-modal" class="sl-stack">
        <DiffPanel
          :title="serpQuery?.text ?? ''"
          :before-label="t('eval.roundDetail.serp.beforeLabel')"
          :after-label="t('eval.roundDetail.serp.afterLabel')"
          :before="serpBaselineText"
          :after="serpCurrentText"
        />
      </div>
      <template #footer>
        <ElButton data-test="serp-diff-close" @click="serpModalVisible = false">
          {{ t("eval.roundDetail.serp.close") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="drawerVisible"
      :title="t('eval.roundDetail.drilldown.title')"
      width="820px"
      :close-on-click-modal="false"
      data-test="judgment-dialog"
    >
      <div class="sl-stack judgment-dialog__body" data-test="judgment-drawer">
        <div
          v-if="drilldownQueryTrace && (drilldownQueryTrace.effective_query !== drilldownQueryTrace.query || drilldownQueryTrace.expanded_queries.length > 0)"
          class="sl-surface-muted sl-inline sl-wrap st-1"
        >
          <span
            v-if="drilldownQueryTrace.effective_query !== drilldownQueryTrace.query"
            class="sl-field__hint"
          >
            {{ t("ux.eval.roundDetail.queryHitsEffective", { query: drilldownQueryTrace.effective_query }) }}
          </span>
          <span
            v-if="drilldownQueryTrace.expanded_queries.length > 0"
            class="sl-field__hint"
          >
            {{ t("ux.eval.roundDetail.queryHitsExpanded", { queries: drilldownQueryTrace.expanded_queries.join(", ") }) }}
          </span>
        </div>
        <p v-if="drilldownItems.length === 0" class="sl-field__hint">
          {{ t("eval.roundDetail.drilldown.empty") }}
        </p>
        <section
          v-for="item in drilldownItems"
          :key="item.id"
          class="sl-surface-muted sl-stack"
          :data-test="`drilldown-item-${item.id}`"
        >
          <header class="sl-inline st-9">
            <strong>{{ item.rank }}. {{ item.title }}</strong>
            <StatusBadge
              :label="`${t('eval.roundDetail.drilldown.grade')}: ${itemResolved(item).grade ?? '—'}`"
              :tone="(itemResolved(item).grade ?? 0) >= 2 ? 'success' : 'warning'"
            />
          </header>
          <div
            v-if="parseItemTrace(item).matched_rules.length > 0"
            class="sl-inline sl-wrap st-8"
            :data-test="`drilldown-item-rules-${item.id}`"
          >
            <span class="sl-field__hint">{{ t("ux.eval.roundDetail.drilldownRulesLabel") }}:</span>
            <StatusBadge
              v-for="hit in parseItemTrace(item).matched_rules"
              :key="`${item.id}-hit-${hit.rule_id}`"
              :label="formatRuleHitLabel(hit)"
              :title="hit.rule_id"
              tone="accent"
            />
          </div>
          <div class="sl-stack st-8">
            <span>
              {{ t("eval.roundDetail.drilldown.rank") }}: {{ item.rank }}
            </span>
            <span>
              {{ t("eval.roundDetail.drilldown.titleCol") }}: {{ item.title }}
            </span>
            <span v-if="itemResolved(item).source">
              {{ t("eval.roundDetail.drilldown.source") }}: {{ itemResolved(item).source }}
            </span>
            <span>
              {{ t("eval.roundDetail.drilldown.judgeReason") }}:
              {{ llmJudgmentFor(item.id)?.reason ?? t("eval.roundDetail.drilldown.none") }}
            </span>
            <span>
              {{ t("eval.roundDetail.drilldown.confidence") }}:
              {{
                llmJudgmentFor(item.id)?.confidence !== null &&
                llmJudgmentFor(item.id)?.confidence !== undefined
                  ? llmJudgmentFor(item.id)?.confidence
                  : t("eval.roundDetail.drilldown.none")
              }}
            </span>
            <span>
              {{ t("eval.roundDetail.drilldown.symptomTags") }}:
              {{
                (itemResolved(item).symptomTags ?? []).join(", ") ||
                t("eval.roundDetail.drilldown.none")
              }}
            </span>
          </div>

          <div class="drilldown-manual sl-stack">
            <h4 class="sl-section-head__title">{{ t("eval.roundDetail.drilldown.manualTitle") }}</h4>
            <div class="sl-form-grid">
              <label class="sl-field">
                <span class="sl-field__label">{{ t("eval.roundDetail.drilldown.manualGrade") }}</span>
                <ElSelect
                  v-model="manualGrades[item.id]"
                  :data-test="`manual-grade-${item.id}`"
                  :placeholder="t('eval.roundDetail.drilldown.manualGrade')"
                >
                  <ElOption v-for="grade in gradeOptions" :key="grade" :value="String(grade)" :label="grade" />
                </ElSelect>
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("eval.roundDetail.drilldown.manualReason") }}</span>
                <ElInput v-model="manualReasons[item.id]" :placeholder="t('eval.roundDetail.drilldown.manualReasonPlaceholder')" :data-test="`manual-reason-${item.id}`" />
              </label>
            </div>
            <div v-if="availableSymptomTags.length > 0" class="sl-field">
              <span class="sl-field__label">{{ t("eval.workbench.symptomTitle") }}</span>
              <ElSelect class="sl-w-full"
                v-model="manualSymptomTags[item.id]"
                multiple
                collapse-tags
                :placeholder="t('eval.workbench.symptomTitle')"
              >
                <ElOption
                  v-for="tag in availableSymptomTags"
                  :key="tag.key"
                  :value="tag.key"
                  :label="tag.label"
                />
              </ElSelect>
            </div>
            <div class="sl-inline st-18">
              <ElButton
                size="small"
                type="primary"
                :loading="manualSubmitting === item.id"
                :data-test="`manual-submit-${item.id}`"
                @click="submitManualJudgment(item)"
              >
                {{
                  manualSubmitting === item.id
                    ? t("eval.roundDetail.drilldown.submitting")
                    : t("eval.roundDetail.drilldown.manualSubmit")
                }}
              </ElButton>
              <ElButton
                size="small"
                :loading="promotingItem === item.id"
                :data-test="`promote-item-standard-${item.id}`"
                @click="promoteItemToStandard(item)"
              >
                {{ t("eval.roundsExt.promoteStandard") }}
              </ElButton>
            </div>
          </div>
        </section>
      </div>
      <template #footer>
        <ElButton data-test="judgment-dialog-close" @click="drawerVisible = false">
          {{ t("eval.roundDetail.drilldown.close") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="aiScoreDialogOpen"
      :title="t('aiAnswer.eval.scoreDialogTitle')"
      width="560px"
      align-center
      data-test="ai-answer-score-dialog"
    >
      <div v-if="aiScoreTarget" class="sl-stack">
        <div class="sl-field__hint">
          <strong>{{ aiScoreTarget.query }}</strong>
        </div>
        <ElForm label-position="top">
          <div class="sl-form-grid">
            <ElFormItem :label="t('aiAnswer.eval.faithfulness')">
              <ElInputNumber v-model="aiScoreForm.faithfulness" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.citation')">
              <ElInputNumber v-model="aiScoreForm.citation_accuracy" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.relevance')">
              <ElInputNumber v-model="aiScoreForm.relevance_completeness" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.trigger')">
              <ElInputNumber v-model="aiScoreForm.trigger_appropriateness" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.safety')">
              <ElInputNumber v-model="aiScoreForm.safety_tone" :min="0" :max="1" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.eval.hallucinations')">
              <ElCheckbox v-model="aiScoreForm.severe_hallucination">
                {{ t("aiAnswer.eval.severeHallucinationFlag") }}
              </ElCheckbox>
            </ElFormItem>
          </div>
          <ElFormItem :label="t('aiAnswer.eval.rationaleCol')">
            <ElInput v-model="aiScoreForm.rationale" type="textarea" :rows="3" />
          </ElFormItem>
        </ElForm>
      </div>
      <template #footer>
        <ElButton @click="aiScoreDialogOpen = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" :loading="aiScoreSubmitting" @click="submitAiScore">
          {{ t("common.save") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.st-1 {
  gap: 8px;
}

.st-2 {
  gap: 6px;
}

.st-3 {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.st-4 {
  gap: 4px;
  margin-top: 4px;
}

.st-5 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.st-6 {
  justify-content: space-between;
  gap: 8px;
}

.st-7 {
  gap: 2px;
}

.st-8 {
  gap: 4px;
}

.st-9 {
  justify-content: space-between;
}

.st-10 {
  flex-wrap: wrap;
  align-items: flex-end;
}

.st-11 {
  width: 200px;
}

.st-12 {
  flex-wrap: wrap;
}

.st-13 {
  justify-content: space-between;
  flex-wrap: wrap;
}

.st-14 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.st-15 {
  margin: 0;
  padding-left: 18px;
}

.st-16 {
  gap: 6px;
  flex-wrap: nowrap;
}

.st-17 {
  flex: 1 1 auto;
  min-width: 140px;
}

.st-18 {
  gap: 8px;
  flex-wrap: wrap;
}
.rd-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 10px 14px;
}
.rd-summary-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.rd-state--compact {
  padding: 10px 14px;
  gap: 8px;
}
.rd-hit-items {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rd-hit-item {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12.5px;
}
.rd-hit-item__rank {
  min-width: 28px;
  color: var(--text-muted);
}
.rd-hit-item__title {
  font-weight: 500;
}
.mono-text {
  font-family: var(--font-mono);
  font-size: 12px;
}
.rd-header-actions {
  gap: 8px;
  flex-wrap: wrap;
  align-items: flex-start;
}
.rd-more {
  position: relative;
}
.rd-tooltip-trigger {
  display: inline-flex;
}
.rd-more__tooltip-wrap {
  display: flex;
  flex-direction: column;
  align-items: stretch;
}
.rd-more__menu {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 30;
  min-width: 170px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
}
.rd-stages {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  list-style: none;
  padding: 0;
  margin: 0;
}
.rd-stage {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-muted);
  font-size: 13px;
}
.rd-stage__index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  border: 1px solid var(--line-strong);
  font-size: 11px;
}
.rd-stage.is-current {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  font-weight: 600;
}
.rd-stage.is-done {
  color: var(--text);
  border-color: var(--accent-line);
}
.rd-stage.is-skipped {
  opacity: 0.55;
}
.judgment-dialog__body {
  max-height: 68vh;
  overflow-y: auto;
  padding-right: 4px;
}
.drilldown-manual {
  border-top: 1px solid var(--line);
  padding-top: 12px;
}
@media (max-width: 900px) {
  .rd-stages {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.qc-grade-select {
  width: 72px;
  flex: 0 0 auto;
}

.qc-reason-input {
  flex: 1 1 auto;
  min-width: 140px;
}
</style>

<style scoped>
.pers-metrics-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 12px;
  margin-top: 10px;
}
.pers-metric-cell {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
</style>
