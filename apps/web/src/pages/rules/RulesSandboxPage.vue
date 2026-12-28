<script setup lang="ts">
import { ElAlert, ElButton, ElMessage, ElOption, ElSelect, ElTabPane, ElTabs, ElInput } from "element-plus";;;;
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute } from "vue-router";
import {
  casesApi,
  platformApi,
  rulesApi,
  type AppliedRuleInfo,
  type CaseCluster,
  type PipelineProfile,
  type QuerySet,
  type RuleSet,
  type RuleSuggestion,
  type SandboxBatchPreviewResult,
  type SandboxBatchQueryDiff,
  type SandboxPreviewResult,
  type SandboxReleaseBody,
  type SandboxReleaseResult,
} from "../../api/client";
import { rankingApi, type RankingEndpoint } from "../../api/ranking";
import { useProjectStore } from "../../stores/project";
import { useAsyncData } from "../../composables/useAsyncData";
import AiInsightCard from "../../ui-kit/AiInsightCard.vue";
import type {
  PipelineStageDefinition,
  PipelineStageKind,
  SandboxStageTrace,
} from "../../api/types";
import PipelineSwimlane, { type HookRuleCountSummary } from "../../components/rules/PipelineSwimlane.vue";
import SerpQueriesDiffPanel from "../../components/rules/SerpDiffPanel.vue";
import QueryUnderstandingTraceBar from "../../components/rules/QueryUnderstandingTraceBar.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import SerpDiffPanel from "../../ui-kit/SerpDiffPanel.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { prettyJson } from "../../utils/format";
import { formatRulePayload } from "../../utils/ruleFormat";
import { serpQueriesFromSandboxPreview } from "../../utils/serpDiff";

const { t, te } = useI18n();
const route = useRoute();
const projectStore = useProjectStore();

const routeClusterId = typeof route.query.cluster_id === "string" ? route.query.cluster_id : "";
const routeQuerySetId =
  typeof route.query.query_set_id === "string" ? route.query.query_set_id : "";
const routePipelineProfileId =
  typeof route.query.pipeline_profile_id === "string" ? route.query.pipeline_profile_id : "";
const routePipelineMode =
  route.query.pipeline_mode === "active" ? "active" : "draft";
const routePipelineVersion =
  typeof route.query.pipeline_version === "string" ? route.query.pipeline_version : "";
const routeRulesetId = typeof route.query.ruleset_id === "string" ? route.query.ruleset_id : "";
const routeOverlayRulesetId =
  typeof route.query.overlay_ruleset_id === "string" ? route.query.overlay_ruleset_id : "";
const routeMainRulesetVersion =
  typeof route.query.main_ruleset_version === "string" ? route.query.main_ruleset_version : "";
const routeTab =
  route.query.tab === "replay" || route.query.tab === "ai" ? route.query.tab : null;
const routeSuggestionId =
  typeof route.query.suggestion_id === "string" ? route.query.suggestion_id : "";
const routeQuery = typeof route.query.query === "string" ? route.query.query : "";

const activeTab = ref<"replay" | "ai">(routeTab ?? (routeClusterId ? "ai" : "replay"));
watch(
  () => route.query.tab,
  (next) => {
    if (next === "replay" || next === "ai") activeTab.value = next;
  },
);
const sandboxEnv = ref<"primary" | "staging">("primary");
const replayMode = ref<"single" | "cluster" | "query_set">(
  routeClusterId ? "cluster" : routeQuerySetId ? "query_set" : "single",
);

const rulesetsState = useAsyncData(
  () =>
    rulesApi.listRulesets(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as RuleSet[],
);
const profilesState = useAsyncData(
  () =>
    rulesApi.listPipelineProfiles(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as PipelineProfile[],
);
const clustersState = useAsyncData(
  () =>
    casesApi.listClusters({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      limit: 100,
    }),
  [] as CaseCluster[],
);
const querySetsState = useAsyncData(
  () =>
    platformApi.listQuerySets({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
    }),
  [] as QuerySet[],
);
const rankingEndpointsState = useAsyncData(
  () =>
    projectStore.activeProjectId
      ? rankingApi.listEndpoints(projectStore.activeProjectId).catch(() => [])
      : Promise.resolve([] as RankingEndpoint[]),
  [] as RankingEndpoint[],
);
const selectedRankingEndpointSlug = ref("");
const previewedEndpointSlug = ref("");
const activeRankingEndpoints = computed(() =>
  rankingEndpointsState.data.value.filter((endpoint) => endpoint.status === "active"),
);

// Pipeline & ruleset replay config
const selectedPipelineKey = ref(
  routePipelineVersion
    ? `version:${routePipelineVersion}`
    : routePipelineProfileId
      ? `profile:${routePipelineProfileId}:${routePipelineMode}`
      : "builtin:default",
);
const rulesetMode = ref<"main" | "main_overlay" | "json">(
  routeOverlayRulesetId ? "main_overlay" : "main",
);
const selectedOverlayRulesetId = ref(routeOverlayRulesetId);
const rulesJsonText = ref("");
const liveQuery = ref(routeQuery);
const topK = ref("10");
const previewing = ref(false);
const previewError = ref("");
const previewResult = ref<SandboxPreviewResult | null>(null);
const previewedQuery = ref("");
const userSelectedRulesetMode = ref(
  Boolean(routeRulesetId || routeOverlayRulesetId || routePipelineProfileId || routePipelineVersion),
);

// Batch replay state
const batchClusterId = ref(routeClusterId);
const batchQuerySetId = ref(routeQuerySetId);
const batchLimit = ref("10");
const batchLoading = ref(false);
const batchError = ref("");
const batchResult = ref<SandboxBatchPreviewResult | null>(null);
const batchFilter = ref<"all" | "improved" | "unchanged" | "regressed" | "conflict">("all");
const expandedBatchIndexes = ref<number[]>([]);

// Release handoff state
const handoffLoading = ref(false);
const handoffError = ref("");
const handoffResult = ref<SandboxReleaseResult | null>(null);

// AI rule suggestion state (secondary tab)
const aiClusterId = ref(routeClusterId);
const aiQuery = ref("");
const aiDescription = ref("");
const aiRulesetId = ref("");
const generating = ref(false);
const aiError = ref("");
const suggestion = ref<RuleSuggestion | null>(null);
const selectedIndexes = ref<number[]>([]);
const lowConfidenceConfirm = ref(false);
const accepting = ref(false);
const dismissing = ref(false);
const acceptedRulesetId = ref("");

interface PreviewItem {
  item_id?: unknown;
  title?: unknown;
  rank?: unknown;
  previous_rank?: unknown;
  score?: unknown;
  category?: unknown;
  brand?: unknown;
  price?: unknown;
  [key: string]: unknown;
}

interface ConflictView {
  severity: "blocking" | "warning";
  code: string;
  ruleIds: string[];
  mode: string;
  pattern: string;
  explanation: string;
}

interface SerpItemView {
  item_id: string;
  title: string;
  before_title?: string;
  after_title?: string;
  category?: string;
  brand?: string;
  price?: number;
  before_rank: number | null;
  after_rank: number | null;
  rank_delta: number | null;
  before_score: number | null;
  after_score: number | null;
  score_delta: number | null;
  movement: "up" | "down" | "new" | "blocked" | "dropped" | "same";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function roundScore(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

const pipelineOptions = computed(() => {
  const options: Array<{ key: string; label: string }> = [
    { key: "builtin:default", label: t("rules.ia.systemDefaultFullOption") },
  ];
  for (const profile of profilesState.data.value) {
    options.push({
      key: `profile:${profile.id}:draft`,
      label: t("rules.ia.sandboxPipelineDraftOption", { name: profile.name, slug: profile.slug }),
    });
    if (profile.active_version) {
      options.push({
        key: `profile:${profile.id}:active`,
        label: t("rules.ia.sandboxPipelineActiveOption", {
          name: profile.name,
          slug: profile.slug,
          version: profile.active_version,
        }),
      });
    }
  }
  if (routePipelineVersion && !options.some((o) => o.key === `version:${routePipelineVersion}`)) {
    options.push({
      key: `version:${routePipelineVersion}`,
      label: t("rules.ia.sandboxPipelineVersionOption", { version: routePipelineVersion }),
    });
  }
  return options;
});

const selectedProfile = computed(() => {
  if (!selectedPipelineKey.value.startsWith("profile:")) return null;
  const parts = selectedPipelineKey.value.split(":");
  const profileId = parts[1];
  return profilesState.data.value.find((p) => p.id === profileId) ?? null;
});

const clusterOptions = computed(() => {
  const options = clustersState.data.value.map((cluster) => ({
    value: cluster.cluster_id,
    label: `${cluster.title} (${cluster.cluster_id})`,
  }));
  if (batchClusterId.value && !options.some((option) => option.value === batchClusterId.value)) {
    options.push({ value: batchClusterId.value, label: batchClusterId.value });
  }
  return options;
});

const querySetOptions = computed(() => {
  const options = querySetsState.data.value.map((querySet) => ({
    value: querySet.id,
    label: `${querySet.name} (${querySet.id})`,
  }));
  if (batchQuerySetId.value && !options.some((option) => option.value === batchQuerySetId.value)) {
    options.push({ value: batchQuerySetId.value, label: batchQuerySetId.value });
  }
  return options;
});

const selectedBatchCluster = computed(() =>
  clustersState.data.value.find((cluster) => cluster.cluster_id === batchClusterId.value) ?? null,
);

const batchAutoLoadedCount = computed(() => {
  if (replayMode.value !== "cluster") return 0;
  const cluster = selectedBatchCluster.value;
  const representatives = cluster?.representative_queries;
  return Array.isArray(representatives) ? Math.min(representatives.length, 10) : 0;
});

const mainRuleset = computed(
  () => rulesetsState.data.value.find((rs) => rs.kind === "main") ?? null,
);
const overlayRulesets = computed(() =>
  rulesetsState.data.value.filter(
    (rs) => rs.kind === "overlay" && (rs.lifecycle_status ?? "active") === "active",
  ),
);

async function loadBase() {
  await Promise.all([
    rulesetsState.run(),
    profilesState.run(),
    clustersState.run(),
    querySetsState.run(),
    rankingEndpointsState.run(),
  ]);
  if (
    selectedRankingEndpointSlug.value &&
    !activeRankingEndpoints.value.some((endpoint) => endpoint.slug === selectedRankingEndpointSlug.value)
  ) {
    selectedRankingEndpointSlug.value = "";
  }
  const first = rulesetsState.data.value[0]?.id ?? "";
  if (!aiRulesetId.value && first) aiRulesetId.value = first;
  if (!userSelectedRulesetMode.value && routeRulesetId) {
    const matched = rulesetsState.data.value.find((rs) => rs.id === routeRulesetId);
    if (matched?.kind === "overlay") {
      rulesetMode.value = "main_overlay";
      selectedOverlayRulesetId.value = matched.id;
    }
  } else if (routeRulesetId && !selectedOverlayRulesetId.value) {
    const matched = rulesetsState.data.value.find((rs) => rs.id === routeRulesetId);
    if (matched?.kind === "overlay") {
      rulesetMode.value = "main_overlay";
      selectedOverlayRulesetId.value = matched.id;
    }
  }
}

function parseRulesJson(): { rules?: Record<string, unknown>[]; error?: string } {
  const raw = rulesJsonText.value.trim();
  if (!raw) return { error: t("rules.sandbox.rulesJsonInvalid") };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { error: t("rules.sandbox.rulesJsonInvalid") };
    return { rules: parsed.filter(isRecord) };
  } catch {
    return { error: t("rules.sandbox.rulesJsonInvalid") };
  }
}

function appendPipelineSelection(body: Record<string, unknown>) {
  if (selectedPipelineKey.value.startsWith("profile:")) {
    const [, profileId, mode] = selectedPipelineKey.value.split(":");
    body.pipeline_profile_id = profileId;
    body.pipeline_mode = mode === "active" ? "active" : "draft";
  } else if (selectedPipelineKey.value.startsWith("version:")) {
    body.pipeline_version = selectedPipelineKey.value.slice("version:".length);
  } else {
    body.pipeline_version = "pl-default-v1";
  }
}

function appendRulesetSelection(body: Record<string, unknown>): string | null {
  if (rulesetMode.value === "json") {
    const parsed = parseRulesJson();
    if (parsed.error || !parsed.rules) return parsed.error ?? t("rules.sandbox.rulesJsonInvalid");
    body.rules = parsed.rules as never;
  } else if (rulesetMode.value === "main_overlay") {
    if (!selectedOverlayRulesetId.value) return t("rules.sandbox.rulesetRequired");
    if (routeMainRulesetVersion) body.main_ruleset_version = routeMainRulesetVersion;
    body.overlay_ruleset_id = selectedOverlayRulesetId.value;
    body.compose_with_main = true;
  } else {
    if (routeMainRulesetVersion) {
      body.main_ruleset_version = routeMainRulesetVersion;
    } else if (mainRuleset.value) {
      body.ruleset_id = mainRuleset.value.id;
    }
  }
  return null;
}

function effectiveTopK(): number {
  const topKValue = Number(topK.value);
  return Number.isInteger(topKValue) && topKValue > 0 && topKValue <= 100 ? topKValue : 10;
}

async function runPreview() {
  previewError.value = "";
  if (!liveQuery.value.trim()) {
    previewError.value = t("rules.sandbox.queryRequired");
    return;
  }
  const body: Parameters<typeof rulesApi.previewSandbox>[0] = {
    ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
    env: sandboxEnv.value,
    query: liveQuery.value.trim(),
    top_k: effectiveTopK(),
    ...(selectedRankingEndpointSlug.value
      ? {
          ranking_endpoint_slug: selectedRankingEndpointSlug.value,
          ranking_stage_kind: rankingEndpointsState.data.value.find(
            (ep) => ep.slug === selectedRankingEndpointSlug.value,
          )?.stage_kind,
        }
      : {}),
  };
  appendPipelineSelection(body as unknown as Record<string, unknown>);
  const selectionError = appendRulesetSelection(body as unknown as Record<string, unknown>);
  if (selectionError) {
    previewError.value = selectionError;
    return;
  }
  previewing.value = true;
  try {
    const requestedEndpointSlug = selectedRankingEndpointSlug.value;
    previewResult.value = await rulesApi.previewSandbox(body);
    previewedQuery.value = liveQuery.value.trim();
    previewedEndpointSlug.value = requestedEndpointSlug;
  } catch {
    previewError.value = t("rules.sandbox.failed");
  } finally {
    previewing.value = false;
  }
}

const modelFailOpen = computed(
  () =>
    Boolean(previewedEndpointSlug.value) &&
    Boolean(previewView.value?.stageTraces.some((trace) => trace.status === "failed_open")),
);

async function runBatchPreview() {
  batchError.value = "";
  if (replayMode.value === "cluster" && !batchClusterId.value) {
    batchError.value = t("rules.sandbox.batchSourceRequired");
    return;
  }
  if (replayMode.value === "query_set" && !batchQuerySetId.value) {
    batchError.value = t("rules.sandbox.batchSourceRequired");
    return;
  }
  const limitValue = Number(batchLimit.value);
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 25) {
    batchError.value = t("rules.sandbox.batchFailed");
    return;
  }
  const body: Parameters<typeof rulesApi.batchPreviewSandbox>[0] = {
    ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
    env: sandboxEnv.value,
    top_k: effectiveTopK(),
    limit: limitValue,
  };
  appendPipelineSelection(body as unknown as Record<string, unknown>);
  const selectionError = appendRulesetSelection(body as unknown as Record<string, unknown>);
  if (selectionError) {
    batchError.value = selectionError;
    return;
  }
  if (replayMode.value === "cluster") body.cluster_id = batchClusterId.value;
  else body.query_set_id = batchQuerySetId.value;
  batchLoading.value = true;
  try {
    batchResult.value = await rulesApi.batchPreviewSandbox(body);
    batchFilter.value = "all";
    expandedBatchIndexes.value = [];
  } catch {
    batchError.value = t("rules.sandbox.batchFailed");
  } finally {
    batchLoading.value = false;
  }
}

const previewView = computed(() => {
  const root = isRecord(previewResult.value) ? (previewResult.value as unknown as Record<string, unknown>) : null;
  if (!root) return null;
  const result = isRecord(root.result) ? root.result : null;
  if (!result) return null;

  const items = Array.isArray(result.items) ? (result.items.filter(isRecord) as PreviewItem[]) : [];
  const rawBeforeItems = Array.isArray(root.before_items)
    ? (root.before_items.filter(isRecord) as PreviewItem[])
    : [];
  const blockedIds = Array.isArray(result.blocked_item_ids)
    ? result.blocked_item_ids.filter((v): v is string => typeof v === "string")
    : [];
  const effectiveQuery = asString(result.effective_query) || previewedQuery.value;
  const expandedQueries = Array.isArray(result.expanded_queries)
    ? result.expanded_queries.filter((v): v is string => typeof v === "string")
    : [];
  const rewritten = effectiveQuery !== previewedQuery.value || expandedQueries.length > 0;
  const upItems: PreviewItem[] = [];
  const downItems: PreviewItem[] = [];
  const newItems: PreviewItem[] = [];
  for (const item of items) {
    const rank = asNumber(item.rank);
    const previous = asNumber(item.previous_rank);
    if (rank !== null && previous !== null) {
      if (rank < previous) upItems.push(item);
      else if (rank > previous) downItems.push(item);
    } else if (rewritten || item.is_new === true) {
      newItems.push(item);
    }
  }

  const beforeLines = [`${t("rules.sandbox.beforeQueryLabel")}: ${previewedQuery.value}`];
  const beforeSource =
    rawBeforeItems.length > 0
      ? rawBeforeItems
      : [...items]
          .filter((item) => asNumber(item.previous_rank) !== null)
          .sort((a, b) => (asNumber(a.previous_rank) ?? 0) - (asNumber(b.previous_rank) ?? 0));
  for (const item of beforeSource) {
    const rank = rawBeforeItems.length > 0 ? asNumber(item.rank) : asNumber(item.previous_rank);
    const title = asString(item.title) || asString(item.item_id) || "—";
    beforeLines.push(`${rank !== null ? `#${rank} ` : ""}${title}`);
  }

  const afterLines = [`${t("rules.sandbox.effectiveQuery")}: ${effectiveQuery}`];
  if (expandedQueries.length > 0) {
    afterLines.push(`${t("rules.sandbox.afterQueryLabel")}: ${expandedQueries.join(", ")}`);
  }
  for (const item of items) {
    const rank = asNumber(item.rank);
    const title = asString(item.title) || asString(item.item_id) || "—";
    afterLines.push(`${rank !== null ? `#${rank} ` : ""}${title}`);
  }

  const conflicts: ConflictView[] = [];
  const seenConflicts = new Set<string>();
  const rawConflicts = isRecord(root.conflicts) ? root.conflicts : {};
  for (const group of [rawConflicts.blocking, rawConflicts.warnings, rawConflicts.conflicts]) {
    if (!Array.isArray(group)) continue;
    for (const raw of group) {
      if (!isRecord(raw)) continue;
      const code = asString(raw.code);
      const match = isRecord(raw.match) ? raw.match : {};
      const severity: "blocking" | "warning" = raw.severity === "blocking" ? "blocking" : "warning";
      const dedupKey = `${severity}:${code}:${asString(match.mode)}:${asString(match.pattern)}`;
      if (seenConflicts.has(dedupKey)) continue;
      seenConflicts.add(dedupKey);
      conflicts.push({
        severity,
        code,
        ruleIds: Array.isArray(raw.rule_ids) ? raw.rule_ids.filter((v): v is string => typeof v === "string") : [],
        mode: asString(match.mode),
        pattern: asString(match.pattern),
        explanation: conflictLabel(code),
      });
    }
  }
  const stageTraces = Array.isArray(result.stage_traces)
    ? result.stage_traces.filter(isRecord).map((entry, index) => ({
        key: `${asString(entry.stage_id)}-${index}`,
        stageId: asString(entry.stage_id) || "—",
        kind: asString(entry.kind) || "—",
        status: asString(entry.status) || "ok",
        durationMs: asNumber(entry.duration_ms) ?? 0,
        inputCount: asNumber(entry.input_count) ?? 0,
        outputCount: asNumber(entry.output_count) ?? 0,
        parallelGroup: asString(entry.parallel_group) || undefined,
        warningCode: asString(entry.warning_code),
      }))
    : [];
  const warnings = Array.isArray(result.warnings)
    ? result.warnings.filter(isRecord).map((warning) => asString(warning.code)).filter(Boolean)
    : [];
  const appliedRulesets = Array.isArray(previewResult.value?.applied_rulesets)
    ? previewResult.value!.applied_rulesets!
    : [];

  return {
    beforeText: beforeLines.join("\n"),
    afterText: afterLines.join("\n"),
    items,
    rawBeforeItems,
    newItems,
    upItems,
    downItems,
    blockedIds,
    conflicts,
    pipelineId: asString(result.pipeline_id),
    pipelineVersion: asString(result.pipeline_version),
    stageTraces,
    appliedRulesets,
    effectiveQuery,
    expandedQueries,
    warnings,
  };
});

const DEFAULT_STAGE_META: Record<string, { provider?: string; hook?: string }> = {
  query_rules: { hook: "pre_recall" },
  primary_recall: { provider: "adapter" },
  broad_recall: { provider: "adapter_broad" },
  recall_fusion: { provider: "rrf" },
  recall_rules: { hook: "post_recall" },
  score_rules: { hook: "score_adjust" },
  baseline_rank: { provider: "baseline" },
  finalize_rules: { hook: "finalize" },
};

const RULE_TYPE_TO_HOOK: Record<string, string> = {
  rewrite: "pre_recall",
  synonym: "pre_recall",
  block: "post_recall",
  fallback: "post_recall",
  filter: "post_recall",
  boost: "score_adjust",
  bury: "score_adjust",
  pin: "finalize",
};

const traceSwimlaneStages = computed<PipelineStageDefinition[]>(() => {
  const view = previewView.value;
  if (!view) return [];
  const profileStages = selectedProfile.value?.draft?.stages ?? [];
  const byId = new Map(profileStages.map((s) => [s.stage_id, s]));
  return view.stageTraces.map((trace) => {
    const def = byId.get(trace.stageId);
    const fallback = DEFAULT_STAGE_META[trace.stageId];
    const provider = def?.provider ?? fallback?.provider;
    const hook = def?.hook ?? fallback?.hook;
    return {
      stage_id: trace.stageId,
      kind: trace.kind as PipelineStageKind,
      ...(provider ? { provider } : {}),
      ...(hook ? { hook } : {}),
      ...(trace.parallelGroup ? { parallel_group: trace.parallelGroup } : {}),
    };
  });
});

const traceHookRuleCounts = computed<Record<string, HookRuleCountSummary>>(() => {
  const rules = Array.isArray(previewResult.value?.applied_rules)
    ? previewResult.value!.applied_rules!
    : [];
  const out: Record<string, HookRuleCountSummary> = {};
  for (const rule of rules) {
    const hook = RULE_TYPE_TO_HOOK[String(rule.type)] ?? "";
    if (!hook) continue;
    const current = out[hook] ?? { main: 0, overlay: 0, total: 0 };
    current.main += 1;
    current.total += 1;
    out[hook] = current;
  }
  return out;
});

const traceSwimlaneTraces = computed<SandboxStageTrace[]>(() => {
  const view = previewView.value;
  if (!view) return [];
  return view.stageTraces.map((trace) => ({
    stage_id: trace.stageId,
    kind: trace.kind,
    status: trace.status,
    duration_ms: trace.durationMs,
    input_count: trace.inputCount,
    output_count: trace.outputCount,
    ...(trace.parallelGroup ? { parallel_group: trace.parallelGroup } : {}),
    ...(trace.warningCode ? { warning_code: trace.warningCode } : {}),
  }));
});

const singleSerpItems = computed<SerpItemView[]>(() => {
  const view = previewView.value;
  if (!view) return [];
  const beforeMap = new Map<string, PreviewItem>();
  if (view.rawBeforeItems.length > 0) {
    view.rawBeforeItems.forEach((entry, index) => {
      const id = asString(entry.item_id);
      if (!id) return;
      beforeMap.set(id, {
        ...entry,
        rank: asNumber(entry.rank) ?? index + 1,
      });
    });
  } else {
    for (const entry of view.items) {
      const id = asString(entry.item_id);
      const previous = asNumber(entry.previous_rank);
      if (!id || previous === null) continue;
      beforeMap.set(id, { ...entry, rank: previous });
    }
  }
  const afterMap = new Map<string, PreviewItem>();
  for (const entry of view.items) {
    const id = asString(entry.item_id);
    if (!id || afterMap.has(id)) continue;
    afterMap.set(id, entry);
  }
  const blocked = new Set(view.blockedIds);
  const hasBeforeInfo = beforeMap.size > 0;
  const rewritten = view.effectiveQuery !== previewedQuery.value || view.expandedQueries.length > 0;
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const entry of view.items) {
    const id = asString(entry.item_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ordered.push(id);
  }
  const beforeOnly = [...beforeMap.entries()]
    .filter(([id]) => !seen.has(id))
    .sort((a, b) => (asNumber(a[1].rank) ?? 0) - (asNumber(b[1].rank) ?? 0));
  for (const [id] of beforeOnly) ordered.push(id);

  return ordered.map((id) => {
    const before = beforeMap.get(id);
    const after = afterMap.get(id);
    let beforeRank = asNumber(before?.rank);
    const afterRank = asNumber(after?.rank);
    const isBlocked = blocked.has(id);
    let movement: SerpItemView["movement"];
    if (isBlocked) {
      movement = "blocked";
    } else if (!hasBeforeInfo && !rewritten && beforeRank === null) {
      beforeRank = afterRank;
      movement = "same";
    } else if (beforeRank === null) {
      movement = "new";
    } else if (afterRank === null) {
      movement = "dropped";
    } else if (afterRank < beforeRank) {
      movement = "up";
    } else if (afterRank > beforeRank) {
      movement = "down";
    } else {
      movement = "same";
    }
    const beforeScore = asNumber(before?.score);
    const afterScore = asNumber(after?.score);
    const source = after ?? before;
    return {
      item_id: id,
      title: asString(source?.title) || id,
      ...(before ? { before_title: asString(before.title) || id } : {}),
      ...(after ? { after_title: asString(after.title) || id } : {}),
      category: asString(source?.category),
      brand: asString(source?.brand),
      price: asNumber(source?.price) ?? 0,
      before_rank: beforeRank,
      after_rank: afterRank,
      rank_delta: beforeRank !== null && afterRank !== null ? beforeRank - afterRank : null,
      before_score: beforeScore,
      after_score: afterScore,
      score_delta:
        beforeScore !== null && afterScore !== null ? roundScore(afterScore - beforeScore) : null,
      movement,
    };
  });
});

function mapAppliedRules(rules: AppliedRuleInfo[] | undefined) {
  return (rules ?? []).map((rule) => {
    const matchSummary = `${matchModeLabel(rule.match?.mode ?? "")} ${rule.match?.pattern || "*"}`;
    const payloadSummary =
      rule.payload && typeof rule.payload === "object"
        ? formatRulePayload(
            { type: rule.type, payload: rule.payload },
            (key, params) => t(key, params ?? {}),
          )
        : "";
    const summaryParts = [matchSummary, rule.group_name ?? "", payloadSummary].filter(
      (part) => Boolean(part) && part !== "—",
    );
    return {
      rule_id: rule.rule_id,
      type_label: ruleTypeLabel(rule.type),
      summary: summaryParts.join(" · "),
      ruleset_label:
        rule.ruleset_slug && rule.ruleset_version
          ? `${rule.ruleset_slug} · ${rule.ruleset_version}`
          : undefined,
    };
  });
}

const singleSerpRules = computed(() => mapAppliedRules(previewResult.value?.applied_rules));

const singleSerpWarnings = computed(() =>
  (previewView.value?.warnings ?? []).map((code) => ({
    code,
    label: warningCodeLabel(code),
  })),
);

const serpLabels = computed(() => ({
  changed: t("rules.sandbox.serp.changed"),
  unchanged: t("rules.sandbox.serp.unchanged"),
  before: t("rules.sandbox.serp.before"),
  after: t("rules.sandbox.serp.after"),
  effectiveQuery: t("rules.sandbox.serp.effectiveQuery"),
  expandedQueries: t("rules.sandbox.serp.expandedQueries"),
  matchedRules: t("rules.sandbox.serp.matchedRules"),
  warnings: t("rules.sandbox.serp.warnings"),
  blockedItems: t("rules.sandbox.serp.blockedItems"),
  score: t("rules.sandbox.serp.score"),
  rank: t("rules.sandbox.serp.rank"),
  empty: t("rules.sandbox.serp.empty"),
  movements: {
    up: t("rules.sandbox.serp.movements.up"),
    down: t("rules.sandbox.serp.movements.down"),
    new: t("rules.sandbox.serp.movements.new"),
    blocked: t("rules.sandbox.serp.movements.blocked"),
    dropped: t("rules.sandbox.serp.movements.dropped"),
    same: t("rules.sandbox.serp.movements.same"),
  },
}));

const filteredBatchQueries = computed<SandboxBatchQueryDiff[]>(() => {
  const queries = batchResult.value?.queries ?? [];
  if (batchFilter.value === "all") return queries;
  if (batchFilter.value === "conflict") return queries.filter((entry) => entry.has_conflict);
  return queries.filter((entry) => entry.outcome === batchFilter.value);
});

function toggleBatchQuery(index: number) {
  expandedBatchIndexes.value = expandedBatchIndexes.value.includes(index)
    ? expandedBatchIndexes.value.filter((entry) => entry !== index)
    : [...expandedBatchIndexes.value, index];
}

function outcomeLabel(outcome: string): string {
  const key = `rules.sandbox.outcomeLabels.${outcome}`;
  const translated = t(key);
  return translated === key ? outcome : translated;
}

function outcomeTone(outcome: string): StatusTone {
  if (outcome === "improved") return "success";
  if (outcome === "regressed") return "danger";
  return "neutral";
}

function batchQueryCountsText(diff: SandboxBatchQueryDiff): string {
  return t("rules.sandbox.batchQueryCounts", {
    up: diff.counts.up,
    down: diff.counts.down,
    new: diff.counts.new,
    dropped: diff.counts.dropped,
    blocked: diff.counts.blocked,
  });
}

function batchWarnings(diff: SandboxBatchQueryDiff) {
  const warnings = diff.warnings.map((warning) => ({
    code: warning.code,
    label: warningCodeLabel(warning.code),
  }));
  for (const code of diff.conflict_codes) {
    if (!warnings.some((warning) => warning.code === code)) {
      warnings.push({ code, label: conflictLabel(code) });
    }
  }
  return warnings;
}

const replayCompleted = computed(() => Boolean(previewResult.value || batchResult.value));
const activeConflicts = computed(() => {
  if (replayMode.value === "single") return previewResult.value?.conflicts;
  return batchResult.value?.conflicts;
});
const blockingConflict = computed(
  () => (activeConflicts.value?.blocking?.length ?? 0) > 0,
);
const canSubmitHandoff = computed(
  () =>
    Boolean(acceptedRulesetId.value) &&
    replayCompleted.value &&
    !blockingConflict.value &&
    !handoffLoading.value,
);
const handoffBlockedMessage = computed(() => {
  if (!acceptedRulesetId.value) return t("rules.sandbox.handoff.needsAdopt");
  if (!replayCompleted.value) return t("rules.sandbox.handoff.noReplay");
  if (blockingConflict.value) return t("rules.sandbox.handoff.blockingConflict");
  return "";
});

function releaseStatusLabel(status: string): string {
  const key = `rules.releases.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

const handoffSuccessText = computed(() => {
  const result = handoffResult.value;
  if (!result) return "";
  if (result.gate_already_requested) {
    return t("rules.sandbox.handoff.alreadyRequested", {
      version: result.release.ruleset_version,
    });
  }
  if (result.reused_release) {
    return t("rules.sandbox.handoff.reused", { version: result.release.ruleset_version });
  }
  return t("rules.sandbox.handoff.success", {
    version: result.release.ruleset_version,
    status: releaseStatusLabel(result.release.status),
  });
});

async function submitHandoff() {
  handoffError.value = "";
  const rulesetId = acceptedRulesetId.value;
  if (!rulesetId) {
    handoffError.value = t("rules.sandbox.handoff.needsAdopt");
    return;
  }
  if (!replayCompleted.value) {
    handoffError.value = t("rules.sandbox.handoff.noReplay");
    return;
  }
  if (blockingConflict.value) {
    handoffError.value = t("rules.sandbox.handoff.blockingConflict");
    return;
  }
  const body: SandboxReleaseBody = {
    ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
    ruleset_id: rulesetId,
    env: sandboxEnv.value,
    top_k: effectiveTopK(),
  };
  if (selectedPipelineKey.value.startsWith("profile:")) {
    const [, profileId, mode] = selectedPipelineKey.value.split(":");
    body.pipeline_profile_id = profileId;
    body.pipeline_mode = mode === "active" ? "active" : "draft";
  } else if (selectedPipelineKey.value.startsWith("version:")) {
    body.pipeline_version = selectedPipelineKey.value.slice("version:".length);
  } else {
    body.pipeline_version = "pl-default-v1";
  }
  if (replayMode.value === "cluster") {
    if (batchClusterId.value) body.cluster_id = batchClusterId.value;
  } else if (replayMode.value === "query_set") {
    if (batchQuerySetId.value) body.query_set_id = batchQuerySetId.value;
  } else if (aiClusterId.value || routeClusterId) {
    body.cluster_id = aiClusterId.value || routeClusterId;
  } else if (routeQuerySetId) {
    body.query_set_id = routeQuerySetId;
  } else if (previewedQuery.value) {
    body.queries = [previewedQuery.value];
  }
  handoffLoading.value = true;
  try {
    handoffResult.value = await rulesApi.sandboxRelease(body);
    const result = handoffResult.value;
    ElMessage.success(
      result.gate_already_requested
        ? t("rules.sandbox.handoff.alreadyRequested", { version: result.release.ruleset_version })
        : result.reused_release
          ? t("rules.sandbox.handoff.reused", { version: result.release.ruleset_version })
          : t("rules.sandbox.handoff.success", {
              version: result.release.ruleset_version,
              status: releaseStatusLabel(result.release.status),
            }),
    );
  } catch {
    handoffError.value = t("rules.sandbox.handoff.failed");
  } finally {
    handoffLoading.value = false;
  }
}

const useSerpQueryPanel = computed(() =>
  Boolean(previewResult.value?.serp_diff) || !(previewResult.value?.applied_rules?.length),
);

const serpQueries = computed(() =>
  serpQueriesFromSandboxPreview(previewResult.value, previewedQuery.value),
);
function stageKindLabel(kind: string): string {
  const key = `rules.pipeline.kinds.${kind}`;
  return te(key) ? t(key) : kind;
}

function warningCodeLabel(code: string): string {
  const key = `rules.sandbox.warningCodes.${code}`;
  return te(key) ? t(key) : code;
}

function stageStatusLabel(status: string): string {
  const key = `rules.sandbox.stageStatuses.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function conflictLabel(code: string): string {
  if (!code) return t("rules.sandbox.conflictUnknown");
  const key = `rules.sandbox.conflictLabels.${code}`;
  const translated = t(key);
  return translated === key ? code : translated;
}

function conflictSeverityLabel(severity: string): string {
  return severity === "blocking"
    ? t("rules.sandbox.conflictBlocking")
    : t("rules.sandbox.conflictWarning");
}

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}

function matchModeLabel(mode: string): string {
  const key = `rules.matchModes.${mode}`;
  return te(key) ? t(key) : mode;
}

function itemDisplay(item: PreviewItem): string {
  const title = asString(item.title);
  const id = asString(item.item_id);
  return title && id ? `${title} (${id})` : title || id || "—";
}

function stageStatusTone(status: string): StatusTone {
  if (status === "failed_open") return "danger";
  if (status === "skipped") return "warning";
  return "success";
}

// AI Rule Suggestion handlers
function isLowConfidence(confidence: number, needsReview: boolean): boolean {
  return needsReview || confidence < 0.7;
}

const hasLowConfidenceSuggestion = computed(() => {
  const current = suggestion.value;
  if (!current) return false;
  if (current.confidence_max < 0.7) return true;
  return current.rules.some((rule) => isLowConfidence(rule.confidence, rule.needs_review));
});

async function generateSuggestion() {
  aiError.value = "";
  acceptedRulesetId.value = "";
  if (!aiClusterId.value && !aiQuery.value.trim() && !aiDescription.value.trim()) {
    aiError.value = t("rules.sandbox.contextRequired");
    return;
  }
  generating.value = true;
  try {
    const body: Record<string, unknown> = {
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
    };
    if (aiClusterId.value) body.source_cluster_id = aiClusterId.value;
    if (aiQuery.value.trim()) body.query = aiQuery.value.trim();
    else if (aiDescription.value.trim()) body.query = aiDescription.value.trim();
    if (aiDescription.value.trim()) body.anomalies = [aiDescription.value.trim()];
    if (aiRulesetId.value) body.ruleset_id = aiRulesetId.value;
    const result = await rulesApi.generateSuggestion(body);
    suggestion.value = result;
    selectedIndexes.value = result.rules.map((rule) => rule.index);
    lowConfidenceConfirm.value = false;
    ElMessage.success(t("rules.sandbox.generationDone"));
  } catch {
    aiError.value = t("rules.sandbox.generationFailed");
  } finally {
    generating.value = false;
  }
}

function toggleRule(index: number, checked?: boolean) {
  const next = checked ?? !selectedIndexes.value.includes(index);
  if (next) {
    if (!selectedIndexes.value.includes(index)) selectedIndexes.value = [...selectedIndexes.value, index];
  } else {
    selectedIndexes.value = selectedIndexes.value.filter((entry) => entry !== index);
  }
}

async function acceptSelected() {
  aiError.value = "";
  const current = suggestion.value;
  if (!current) return;
  if (selectedIndexes.value.length === 0) {
    aiError.value = t("rules.sandbox.noRulesSelected");
    return;
  }
  if (hasLowConfidenceSuggestion.value && !lowConfidenceConfirm.value) {
    aiError.value = t("rules.sandbox.lowConfidenceRequired");
    return;
  }
  accepting.value = true;
  try {
    const targetRulesetId = aiRulesetId.value || current.ruleset_id || undefined;
    const result = await rulesApi.acceptAiSuggestion(current.suggestion_id, {
      ...(targetRulesetId ? { ruleset_id: targetRulesetId } : {}),
      accepted_indexes: [...selectedIndexes.value].sort((a, b) => a - b),
    });
    acceptedRulesetId.value = result.ruleset_id || targetRulesetId || "";
    replayMode.value = "single";
    ElMessage.success(
      result.duplicate
        ? t("rules.sandbox.acceptDuplicate")
        : t("rules.sandbox.acceptDone", {
            count: result.accepted_rule_ids.length || selectedIndexes.value.length,
          }),
    );
  } catch {
    aiError.value = t("rules.sandbox.acceptFailed");
  } finally {
    accepting.value = false;
  }
}

function jumpToReplayWithAccepted() {
  if (acceptedRulesetId.value) {
    const matched = rulesetsState.data.value.find((rs) => rs.id === acceptedRulesetId.value);
    if (matched?.kind === "overlay") {
      rulesetMode.value = "main_overlay";
      selectedOverlayRulesetId.value = matched.id;
    } else {
      rulesetMode.value = "main";
    }
    userSelectedRulesetMode.value = true;
  }
  if (suggestion.value?.source_query) {
    liveQuery.value = suggestion.value.source_query;
  }
  replayMode.value = "single";
  activeTab.value = "replay";
}

async function dismissSelected() {
  aiError.value = "";
  const current = suggestion.value;
  if (!current) return;
  dismissing.value = true;
  try {
    const updated = await rulesApi.dismissAiSuggestion(current.suggestion_id);
    suggestion.value = { ...current, ...updated, status: updated?.status ?? "dismissed" };
    ElMessage.success(t("rules.sandbox.dismissed"));
  } catch {
    aiError.value = t("rules.sandbox.dismissFailed");
  } finally {
    dismissing.value = false;
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    selectedRankingEndpointSlug.value = "";
    previewedEndpointSlug.value = "";
    void loadBase();
  },
);

async function preloadSuggestionForReplay() {
  if (!routeSuggestionId || activeTab.value !== "replay") return;
  try {
    const sug = await rulesApi.getAiSuggestion(routeSuggestionId);
    if (!sug?.rules?.length) return;
    const candidateRules = sug.rules.map((rule) => ({
      type: rule.type,
      match: rule.match,
      priority: rule.priority,
      payload: rule.payload,
      enabled: true,
    }));
    rulesJsonText.value = JSON.stringify(candidateRules, null, 2);
    rulesetMode.value = "json";
    userSelectedRulesetMode.value = true;
    if (!liveQuery.value && sug.source_query) {
      liveQuery.value = sug.source_query;
    }
    if (replayMode.value === "cluster" && batchClusterId.value) {
      await runBatchPreview();
    } else if (liveQuery.value.trim()) {
      replayMode.value = "single";
      await runPreview();
    }
  } catch {
    // Degrade gracefully when suggestion cannot be loaded.
  }
}

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await loadBase();
  await preloadSuggestionForReplay();
});
</script>

<template>
  <div class="sl-stack" data-test="rules-sandbox-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('rules.ia.sandboxTitle')"
      :subtitle="t('rules.ia.sandboxSubtitle')"
    />

    <ElTabs v-model="activeTab" data-test="sandbox-tabs">
      <!-- Primary Tab: Pipeline Replay Workbench -->
      <ElTabPane :label="t('rules.ia.sandboxTabReplay')" name="replay">
        <div class="sl-workspace sl-workspace--split" data-test="sandbox-workspace">
          <section class="sl-card sl-stack" data-test="sandbox-live-section">
            <div class="sl-section-head">
              <div>
                <h2 class="sl-card__title">{{ t("rules.ia.sandboxConfigTitle") }}</h2>
                <p class="sl-card__description">{{ t("rules.ia.sandboxConfigDesc") }}</p>
              </div>
              <div class="sl-toolbar">
                <ElSelect
                  class="sl-w-sm"
                  v-model="sandboxEnv"
                  data-test="sandbox-env-select"
                  size="small"
                  :placeholder="t('common.ph.env')"
                >
                  <ElOption value="primary" :label="t('projectScope.envPrimary')" />
                  <ElOption value="staging" :label="t('projectScope.envStaging')" />
                </ElSelect>
                <StatusBadge
                  v-if="(replayMode === 'single' ? previewResult?.connector?.name : batchResult?.connector?.name)"
                  :label="(replayMode === 'single' ? previewResult?.connector?.name : batchResult?.connector?.name) ?? ''"
                  tone="info"
                  data-test="sandbox-connector-badge"
                />
              </div>
            </div>

            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.replayModeLabel") }}</span>
              <ElSelect
                v-model="replayMode"
                data-test="sandbox-replay-mode"
                :placeholder="t('rules.sandbox.replayModeLabel')"
              >
                <ElOption value="single" :label="t('rules.sandbox.modeSingle')" />
                <ElOption value="cluster" :label="t('rules.sandbox.modeCluster')" />
                <ElOption value="query_set" :label="t('rules.sandbox.modeQuerySet')" />
              </ElSelect>
            </label>

            <label class="sl-field">
              <span class="sl-field__label">{{ t("ux.rules.sandbox.pipelineLabel") }}</span>
              <ElSelect
                :placeholder="t('common.ph.pipeline')"
                v-model="selectedPipelineKey"
                style="width: 100%"
                data-test="sandbox-pipeline-select"
              >
                <ElOption
                  v-for="opt in pipelineOptions"
                  :key="opt.key"
                  :label="opt.label"
                  :value="opt.key"
                />
              </ElSelect>
              <span class="sl-field__hint">{{ t("ux.rules.sandbox.decoupledHint") }}</span>
            </label>

            <label
              v-if="activeRankingEndpoints.length > 0"
              class="sl-field"
              data-test="sandbox-ranking-model-field"
            >
              <span class="sl-field__label">{{ t("rankingModels.sandbox.modelCompareLabel") }}</span>
              <ElSelect
                :placeholder="t('rankingModels.sandbox.modelCompareNone')"
                v-model="selectedRankingEndpointSlug"
                clearable
                style="width: 100%"
                data-test="sandbox-ranking-endpoint-select"
              >
                <ElOption
                  value=""
                  :label="t('rankingModels.sandbox.modelCompareNone')"
                />
                <ElOption
                  v-for="ep in activeRankingEndpoints"
                  :key="ep.id"
                  :label="`${ep.name} (${ep.stage_kind} · ${ep.slug})`"
                  :value="ep.slug"
                />
              </ElSelect>
              <span class="sl-field__hint">{{ t("rankingModels.sandbox.modelCompareHint") }}</span>
            </label>
            <div
              v-else
              class="sl-inline sl-wrap sandbox-no-endpoints"
              data-test="sandbox-ranking-endpoints-empty"
            >
              <span class="sl-field__hint">{{ t("rankingModels.sandbox.noEndpointsHint") }}</span>
              <RouterLink
                class="sl-link"
                to="/rules/models?tab=endpoints"
                data-test="sandbox-configure-models-link"
              >
                {{ t("rankingModels.sandbox.configureModelsLink") }}
              </RouterLink>
            </div>

            <label class="sl-field">
              <span class="sl-field__label">{{ t("ux.rules.sandbox.strategyLabel") }}</span>
              <ElSelect
                v-model="rulesetMode"
                data-test="sandbox-ruleset-mode"
                @change="userSelectedRulesetMode = true"
                :placeholder="t('ux.rules.sandbox.strategyLabel')"
              >
                <ElOption value="main" :label="t('ux.rules.sandbox.strategyMainOnly')" />
                <ElOption value="main_overlay" :label="t('ux.rules.sandbox.strategyMainPlusOverlay')" />
                <ElOption value="json" :label="t('rules.ia.sandboxSourceJson')" />
              </ElSelect>
            </label>

            <label v-if="rulesetMode === 'main_overlay'" class="sl-field">
              <span class="sl-field__label">{{ t("ux.rules.sandbox.overlayLabel") }}</span>
              <ElSelect
                v-model="selectedOverlayRulesetId"
                filterable
                style="width: 100%"
                :placeholder="t('ux.rules.sandbox.overlayPlaceholder')"
                data-test="sandbox-overlay-select"
              >
                <ElOption
                  v-for="rs in overlayRulesets"
                  :key="rs.id"
                  :label="`${rs.name} (${rs.slug})`"
                  :value="rs.id"
                />
              </ElSelect>
            </label>

            <label v-if="rulesetMode === 'json'" class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.rulesJsonLabel") }}</span>
              <textarea
                v-model="rulesJsonText"
                class="sl-textarea"
                rows="5"
                :placeholder="t('rules.sandbox.rulesJsonPlaceholder')"
                data-test="sandbox-rules-json"
              />
            </label>

            <template v-if="replayMode === 'single'">
              <div class="sl-form-grid">
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("rules.sandbox.queryLabel") }}</span>
                  <ElInput v-model="liveQuery" :placeholder="t('rules.sandbox.queryPlaceholder')" data-test="sandbox-query" @keyup.enter="runPreview" />
                </label>
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("rules.sandbox.topKLabel") }}</span>
                  <ElInput v-model="topK" type="number" min="1" max="100" data-test="sandbox-top-k" />
                </label>
              </div>
              <div class="sl-inline">
                <ElButton
                  type="primary"
                  :loading="previewing"
                  data-test="sandbox-run"
                  @click="runPreview"
                >
                  {{ previewing ? t("rules.sandbox.previewing") : t("rules.sandbox.previewAction") }}
                </ElButton>
              </div>
            </template>

            <template v-else>
              <label v-if="replayMode === 'cluster'" class="sl-field">
                <span class="sl-field__label">{{ t("rules.sandbox.batchClusterLabel") }}</span>
                <ElSelect
                  v-model="batchClusterId"
                  filterable
                  style="width: 100%"
                  :placeholder="t('rules.sandbox.batchClusterPlaceholder')"
                  data-test="sandbox-batch-cluster"
                >
                  <ElOption
                    v-for="opt in clusterOptions"
                    :key="opt.value"
                    :label="opt.label"
                    :value="opt.value"
                  />
                </ElSelect>
                <span v-if="batchAutoLoadedCount > 0" class="sl-field__hint" data-test="sandbox-batch-auto-hint">
                  {{ t("rules.sandbox.batchAutoLoadedHint", { count: batchAutoLoadedCount }) }}
                </span>
              </label>
              <label v-else class="sl-field">
                <span class="sl-field__label">{{ t("rules.sandbox.batchQuerySetLabel") }}</span>
                <ElSelect
                  v-model="batchQuerySetId"
                  filterable
                  style="width: 100%"
                  :placeholder="t('rules.sandbox.batchQuerySetPlaceholder')"
                  data-test="sandbox-batch-query-set"
                >
                  <ElOption
                    v-for="opt in querySetOptions"
                    :key="opt.value"
                    :label="opt.label"
                    :value="opt.value"
                  />
                </ElSelect>
                <span
                  v-if="querySetOptions.length === 0"
                  class="sl-field__hint"
                >
                  {{ t("rules.sandbox.batchQuerySetEmpty") }}
                </span>
              </label>
              <div class="sl-form-grid">
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("rules.sandbox.batchLimitLabel") }}</span>
                  <ElInput v-model="batchLimit" type="number" min="1" max="25" data-test="sandbox-batch-limit" />
                </label>
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("rules.sandbox.topKLabel") }}</span>
                  <ElInput v-model="topK" type="number" min="1" max="100" data-test="sandbox-top-k" />
                </label>
              </div>
              <div class="sl-inline">
                <ElButton
                  type="primary"
                  :loading="batchLoading"
                  data-test="sandbox-batch-run"
                  @click="runBatchPreview"
                >
                  {{ batchLoading ? t("rules.sandbox.batchRunning") : t("rules.sandbox.batchRunAction") }}
                </ElButton>
              </div>
              <p v-if="batchError" class="sl-form-error" role="alert" data-test="sandbox-batch-error">
                {{ batchError }}
              </p>
            </template>

            <p v-if="previewError" class="sl-form-error" role="alert" data-test="sandbox-error">
              {{ previewError }}
            </p>
          </section>

          <section class="sl-card sl-stack" data-test="sandbox-result">
            <h2 class="sl-card__title">{{ t("rules.sandbox.resultTitle") }}</h2>
            <template v-if="replayMode === 'single' && previewView">
              <ElAlert
                v-if="modelFailOpen"
                type="warning"
                :title="
                  t('rankingModels.sandbox.failOpenWarning', {
                    endpoint: previewedEndpointSlug || '—',
                  })
                "
                show-icon
                :closable="false"
                data-test="sandbox-model-fail-open-alert"
              />
              <div
                v-if="previewView.appliedRulesets.length > 0"
                class="sl-inline sl-wrap"
                data-test="sandbox-applied-rulesets"
              >
                <StatusBadge
                  v-for="rs in previewView.appliedRulesets"
                  :key="rs.ruleset_id"
                  :label="`${rs.ruleset_slug} (${rs.ruleset_version})`"
                  tone="info"
                />
              </div>

              <QueryUnderstandingTraceBar
                v-if="previewResult?.parsed_query || previewResult?.es_dsl_preview"
                :raw-query="liveQuery"
                :effective-query="previewView.effectiveQuery"
                :parsed-query="previewResult?.parsed_query"
                :es-dsl-preview="previewResult?.es_dsl_preview"
              />

              <SerpQueriesDiffPanel
                v-if="useSerpQueryPanel"
                :queries="serpQueries"
                :title="t('rules.sandbox.diffTitle')"
              />
              <SerpDiffPanel
                v-else
                :title="t('rules.sandbox.diffTitle')"
                :before-label="t('rules.sandbox.beforeLabel')"
                :after-label="t('rules.sandbox.afterLabel')"
                :effective-query="previewView.effectiveQuery"
                :expanded-queries="previewView.expandedQueries"
                :items="singleSerpItems"
                :rules="singleSerpRules"
                :warnings="singleSerpWarnings"
                :blocked-item-ids="previewView.blockedIds"
                :labels="serpLabels"
              />

              <div
                v-if="previewView.newItems.length > 0 || previewView.upItems.length > 0 || previewView.downItems.length > 0"
                class="sl-stack"
              >
                <div v-if="previewView.newItems.length > 0" class="sl-inline sl-wrap">
                  <span class="sl-field__label">{{ t("rules.sandbox.newItems") }}</span>
                  <StatusBadge v-for="item in previewView.newItems" :key="`new-${asString(item.item_id)}`" :label="itemDisplay(item)" tone="info" />
                </div>
                <div v-if="previewView.upItems.length > 0" class="sl-inline sl-wrap">
                  <span class="sl-field__label">{{ t("rules.sandbox.upItems") }}</span>
                  <StatusBadge v-for="item in previewView.upItems" :key="`up-${asString(item.item_id)}`" :label="itemDisplay(item)" tone="success" />
                </div>
                <div v-if="previewView.downItems.length > 0" class="sl-inline sl-wrap">
                  <span class="sl-field__label">{{ t("rules.sandbox.downItems") }}</span>
                  <StatusBadge v-for="item in previewView.downItems" :key="`down-${asString(item.item_id)}`" :label="itemDisplay(item)" tone="warning" />
                </div>
              </div>

              <div class="sl-stack" data-test="sandbox-pipeline-trace">
                <div class="sl-inline sl-wrap">
                  <h3 class="sl-card__title">{{ t("rules.sandbox.pipelineTraceTitle") }}</h3>
                  <StatusBadge
                    :label="`${previewView.pipelineId || 'default'} · ${previewView.pipelineVersion || 'pl-default-v1'}`"
                    tone="accent"
                  />
                </div>
                <PipelineSwimlane
                  :stages="traceSwimlaneStages"
                  :traces="traceSwimlaneTraces"
                  :hook-rule-counts="traceHookRuleCounts"
                  mode="trace"
                />
              </div>

              <div v-if="previewView.conflicts.length > 0" class="sl-stack" data-test="sandbox-conflicts">
                <h3 class="sl-card__title">{{ t("rules.sandbox.conflictsTitle") }}</h3>
                <div v-for="(c, idx) in previewView.conflicts" :key="idx" class="sl-inline sl-wrap" :title="c.code">
                  <StatusBadge
                    :label="conflictSeverityLabel(c.severity)"
                    :tone="c.severity === 'blocking' ? 'danger' : 'warning'"
                  />
                  <span>{{ c.explanation }}</span>
                  <span class="sl-field__hint">{{ matchModeLabel(c.mode) }} {{ c.pattern }}</span>
                </div>
              </div>

              <div v-if="previewView.blockedIds.length > 0" class="sl-inline sl-wrap">
                <span class="sl-field__label">{{ t("rules.sandbox.blockedItems") }}</span>
                <StatusBadge
                  v-for="id in previewView.blockedIds"
                  :key="id"
                  :label="id"
                  tone="danger"
                />
              </div>
            </template>

            <template v-else-if="replayMode === 'single' && previewResult">
              <pre class="sl-textarea">{{ prettyJson(previewResult) }}</pre>
            </template>

            <template v-else-if="replayMode !== 'single' && batchResult">
              <div class="sl-stack" data-test="sandbox-batch-summary">
                <div class="sl-inline sl-wrap">
                  <h3 class="sl-card__title">{{ t("rules.sandbox.batchSummaryTitle") }}</h3>
                  <StatusBadge :label="t('rules.sandbox.batchImproved', { count: batchResult.summary.improved })" tone="success" />
                  <StatusBadge :label="t('rules.sandbox.batchUnchanged', { count: batchResult.summary.unchanged })" tone="neutral" />
                  <StatusBadge :label="t('rules.sandbox.batchRegressed', { count: batchResult.summary.regressed })" tone="danger" />
                  <StatusBadge :label="t('rules.sandbox.batchConflict', { count: batchResult.summary.conflict_queries })" tone="warning" />
                </div>
                <span class="sl-field__hint" data-test="sandbox-batch-coverage">
                  {{
                    t("rules.sandbox.batchCoverage", {
                      matched: batchResult.summary.coverage.matched_queries,
                      total: batchResult.summary.total,
                      rewritten: batchResult.summary.coverage.rewritten_queries,
                      changed: batchResult.summary.coverage.changed_queries,
                    })
                  }}
                </span>
                <div
                  v-if="batchResult.applied_rulesets.length > 0"
                  class="sl-inline sl-wrap"
                  data-test="sandbox-applied-rulesets"
                >
                  <StatusBadge
                    v-for="rs in batchResult.applied_rulesets"
                    :key="rs.ruleset_id"
                    :label="`${rs.ruleset_slug} (${rs.ruleset_version})`"
                    tone="info"
                  />
                </div>
              </div>

              <div class="sl-inline sl-wrap">
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("rules.sandbox.batchFilterLabel") }}</span>
                  <ElSelect
                    class="sl-w-sm"
                    v-model="batchFilter"
                    data-test="sandbox-batch-filter"
                    size="small"
                    :placeholder="t('rules.sandbox.batchFilterLabel')"
                  >
                    <ElOption value="all" :label="t('rules.sandbox.batchFilterAll')" />
                    <ElOption value="improved" :label="t('rules.sandbox.batchFilterImproved')" />
                    <ElOption value="unchanged" :label="t('rules.sandbox.batchFilterUnchanged')" />
                    <ElOption value="regressed" :label="t('rules.sandbox.batchFilterRegressed')" />
                    <ElOption value="conflict" :label="t('rules.sandbox.batchFilterConflict')" />
                  </ElSelect>
                </label>
                <span class="sl-field__label">{{ t("rules.sandbox.batchQueriesTitle") }}</span>
              </div>

              <p
                v-if="filteredBatchQueries.length === 0"
                class="sl-card__description"
                data-test="sandbox-batch-empty"
              >
                {{ t("rules.sandbox.batchEmptyFiltered") }}
              </p>

              <div
                v-for="diff in filteredBatchQueries"
                :key="diff.index"
                class="sl-card sl-stack"
                :data-test="`sandbox-batch-query-${diff.index}`"
              >
                <div class="sl-inline sl-between">
                  <div class="sl-inline sl-wrap">
                    <strong>{{ diff.query }}</strong>
                    <StatusBadge
                      :label="outcomeLabel(diff.outcome)"
                      :tone="outcomeTone(diff.outcome)"
                      :data-test="`sandbox-batch-outcome-${diff.index}`"
                    />
                    <StatusBadge
                      v-if="diff.has_conflict"
                      :label="conflictSeverityLabel('warning')"
                      tone="warning"
                      :data-test="`sandbox-batch-conflict-${diff.index}`"
                    />
                    <span class="sl-field__hint">{{ batchQueryCountsText(diff) }}</span>
                  </div>
                  <ElButton
                    size="small"
                    :data-test="`sandbox-batch-query-toggle-${diff.index}`"
                    @click="toggleBatchQuery(diff.index)"
                  >
                    {{
                      expandedBatchIndexes.includes(diff.index)
                        ? t("rules.sandbox.batchCollapse")
                        : t("rules.sandbox.batchExpand")
                    }}
                  </ElButton>
                </div>
                <span v-if="diff.effective_query !== diff.query" class="sl-field__hint">
                  {{ t("rules.sandbox.batchEffectiveQuery") }}: {{ diff.effective_query }}
                </span>
                <SerpDiffPanel
                  v-if="expandedBatchIndexes.includes(diff.index)"
                  :title="t('rules.sandbox.serp.title')"
                  :before-label="t('rules.sandbox.beforeLabel')"
                  :after-label="t('rules.sandbox.afterLabel')"
                  :effective-query="diff.effective_query"
                  :expanded-queries="diff.expanded_queries"
                  :items="diff.items"
                  :rules="mapAppliedRules(diff.applied_rules)"
                  :warnings="batchWarnings(diff)"
                  :blocked-item-ids="diff.blocked_item_ids"
                  :labels="serpLabels"
                />
              </div>
            </template>

            <p v-else class="sl-card__description">
              {{ t("rules.ia.sandboxEmptyHint") }}
            </p>

            <div
              v-if="acceptedRulesetId"
              class="sl-card sl-stack"
              data-test="sandbox-handoff-section"
            >
              <div>
                <h3 class="sl-card__title">{{ t("rules.sandbox.handoff.action") }}</h3>
                <p class="sl-card__description">{{ t("rules.sandbox.handoff.hint") }}</p>
              </div>
              <div class="sl-inline sl-wrap">
                <ElButton
                  type="primary"
                  :loading="handoffLoading"
                  :disabled="!canSubmitHandoff"
                  data-test="sandbox-release-handoff"
                  @click="submitHandoff"
                >
                  {{ handoffLoading ? t("rules.sandbox.handoff.running") : t("rules.sandbox.handoff.action") }}
                </ElButton>
                <span v-if="handoffBlockedMessage" class="sl-field__hint" data-test="sandbox-release-blocked-hint">
                  {{ handoffBlockedMessage }}
                </span>
              </div>
              <p v-if="handoffError" class="sl-form-error" role="alert" data-test="sandbox-release-error">
                {{ handoffError }}
              </p>
              <div
                v-if="handoffResult"
                class="sl-banner sl-banner--success sl-inline sl-between"
                data-test="sandbox-release-result"
              >
                <span>{{ handoffSuccessText }}</span>
                <ElButton
                  tag="router-link"
                  size="small"
                  :to="{
                    path: '/rules/releases',
                    query: { ruleset_version: handoffResult.release.ruleset_version },
                  }"
                  data-test="sandbox-release-link"
                >
                  {{ t("rules.sandbox.handoff.viewReleases") }}
                </ElButton>
              </div>
            </div>
          </section>
        </div>
      </ElTabPane>

      <!-- Secondary Tab: AI Rule Suggestion -->
      <ElTabPane :label="t('rules.ia.sandboxTabAi')" name="ai">
        <section class="sl-card sl-stack" data-test="sandbox-ai-section">
          <div>
            <h2 class="sl-card__title">{{ t("rules.sandbox.aiTitle") }}</h2>
            <p class="sl-card__description">{{ t("rules.sandbox.aiSubtitle") }}</p>
          </div>
          <div class="sl-form-grid">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.clusterLabel") }}</span>
              <ElSelect
                v-model="aiClusterId"
                data-test="sandbox-ai-cluster"
                :empty-values="[undefined, null]"
                :placeholder="t('rules.sandbox.clusterPlaceholder')"
              >
                <ElOption value="" :label="t('rules.sandbox.clusterPlaceholder')" />
                <ElOption v-if="
                    routeClusterId &&
                    !clustersState.data.value.some((cluster) => cluster.cluster_id === routeClusterId)
                  " :value="routeClusterId" :label="routeClusterId" />
                <ElOption v-for="cluster in clustersState.data.value" :key="cluster.cluster_id" :value="cluster.cluster_id" :label="cluster.title + ' (' + cluster.cluster_id + ')'" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.rulesetTargetLabel") }}</span>
              <ElSelect
                v-model="aiRulesetId"
                data-test="sandbox-ai-ruleset"
                :empty-values="[undefined, null]"
                :placeholder="t('rules.sandbox.rulesetTargetPlaceholder')"
              >
                <ElOption value="" :label="t('rules.sandbox.rulesetTargetPlaceholder')" />
                <ElOption v-for="ruleset in rulesetsState.data.value" :key="ruleset.id" :value="ruleset.id" :label="ruleset.name + ' (' + ruleset.slug + ')'" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.queryLabel") }}</span>
              <ElInput v-model="aiQuery" data-test="sandbox-ai-query" />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.descriptionLabel") }}</span>
              <ElInput v-model="aiDescription" data-test="sandbox-ai-description" />
            </label>
          </div>
          <div class="sl-inline">
            <ElButton
              type="primary"
              :loading="generating"
              data-test="sandbox-ai-generate"
              @click="generateSuggestion"
            >
              {{ generating ? t("rules.sandbox.generating") : t("rules.sandbox.generateAction") }}
            </ElButton>
          </div>
          <p v-if="aiError" class="sl-form-error" role="alert" data-test="sandbox-ai-error">
            {{ aiError }}
          </p>

          <div v-if="suggestion" data-test="sandbox-suggestion-card">
            <AiInsightCard
              :title="t('rules.sandbox.suggestionsTitle')"
              :summary="
                t('rules.sandbox.suggestionSummary', {
                  query: suggestion.source_query || t('rules.sandbox.suggestionSourceQueryEmpty'),
                  count: suggestion.rules.length,
                })
              "
              :degradation-patterns="suggestion.warnings"
              :source="suggestion.provider === 'rule-fallback' ? 'heuristic' : suggestion.provider"
            >
              <div class="sl-stack">
                <div
                  v-for="rule in suggestion.rules"
                  :key="rule.index"
                  class="sl-card sl-stack"
                  :data-test="`sandbox-suggestion-rule-${rule.index}`"
                >
                  <div class="sl-inline sl-wrap">
                    <label class="sl-inline">
                      <input
                        type="checkbox"
                        :checked="selectedIndexes.includes(rule.index)"
                        :data-test="`sandbox-suggestion-rule-check-${rule.index}`"
                        @change="toggleRule(rule.index, ($event.target as HTMLInputElement).checked)"
                      />
                      <span>{{ t("rules.sandbox.ruleSelectLabel") }}</span>
                    </label>
                    <strong>{{ ruleTypeLabel(rule.type) }}</strong>
                    <StatusBadge
                      :label="`${Math.round(rule.confidence * 100)}%${isLowConfidence(rule.confidence, rule.needs_review) ? ` · ${t('rules.sandbox.lowConfidence')}` : ''}`"
                      :tone="isLowConfidence(rule.confidence, rule.needs_review) ? 'warning' : 'success'"
                    />
                  </div>
                  <div class="sl-field__hint">
                    {{ t("rules.ia.sandboxRuleMatchLabel") }}{{ matchModeLabel(rule.match.mode) }} · {{ rule.match.pattern || "*" }}
                  </div>
                  <div>{{ formatRulePayload(rule, (key, params) => t(key, params ?? {})) }}</div>
                  <div v-if="rule.reason" class="sl-field__hint">
                    {{ t("rules.ia.sandboxRuleReasonLabel") }}{{ rule.reason }}
                  </div>
                </div>
                <label v-if="hasLowConfidenceSuggestion" class="sl-inline">
                  <input
                    v-model="lowConfidenceConfirm"
                    type="checkbox"
                    data-test="sandbox-low-confidence-confirm"
                  />
                  <span>{{ t("rules.sandbox.lowConfidenceConfirm") }}</span>
                </label>
                <div class="sl-inline sl-wrap">
                  <ElButton
                    type="primary"
                    :loading="accepting"
                    data-test="sandbox-accept"
                    @click="acceptSelected"
                  >
                    {{ t("rules.sandbox.acceptSelected") }}
                  </ElButton>
                  <ElButton
                    v-if="acceptedRulesetId"
                    data-test="sandbox-go-replay"
                    @click="jumpToReplayWithAccepted"
                  >
                    {{ t("rules.ia.sandboxGoReplay") }}
                  </ElButton>
                  <ElButton
                    :loading="dismissing"
                    data-test="sandbox-dismiss"
                    @click="dismissSelected"
                  >
                    {{ t("rules.sandbox.dismiss") }}
                  </ElButton>
                </div>
              </div>
            </AiInsightCard>
          </div>
        </section>
      </ElTabPane>
    </ElTabs>
  </div>
</template>

<style scoped>
.sl-wrap {
  flex-wrap: wrap;
  gap: 8px;
}
</style>
