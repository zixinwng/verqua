<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElMessage,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import {
  casesApi,
  rulesApi,
  type AutopilotRun,
  type AutopilotSettingsDto,
  type CaseCluster,
  type RuleSet,
  type RuleSuggestion,
} from "../api/client";
import AutopilotDecisionCard from "../components/autopilot/AutopilotDecisionCard.vue";
import AutopilotRuleTuneDialog, {
  type TuneRulePayload,
} from "../components/autopilot/AutopilotRuleTuneDialog.vue";
import LlmFallbackBanner from "../components/LlmFallbackBanner.vue";
import SerpDiffPanel from "../components/rules/SerpDiffPanel.vue";
import { useAsyncData } from "../composables/useAsyncData";
import { useProjectStore } from "../stores/project";
import AdvancedJsonDisclosure from "../ui-kit/AdvancedJsonDisclosure.vue";
import EmptyState from "../ui-kit/EmptyState.vue";
import ErrorState from "../ui-kit/ErrorState.vue";
import PageHeader from "../ui-kit/PageHeader.vue";
import StatusBadge from "../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../ui-kit/types";
import { formatTime, prettyJson } from "../utils/format";
import { formatStatusLabel } from "../utils/labels";
import { formatRulePayload } from "../utils/ruleFormat";
import { serpQueriesFromSnapshot } from "../utils/serpDiff";

const DEFAULT_SETTINGS: AutopilotSettingsDto = {
  project_id: "",
  mode: "suggest",
  last_patrol_at: null,
  last_patrol_summary: null,
  llm_available: true,
  updated_at: null,
};

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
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

const settings = ref<AutopilotSettingsDto>({ ...DEFAULT_SETTINGS });
const modeChanging = ref(false);
const patrolling = ref(false);

async function loadSettings() {
  try {
    const result = await rulesApi.getAutopilotSettings(projectQuery());
    if (result && typeof result.mode === "string") {
      settings.value = { ...DEFAULT_SETTINGS, ...result };
    }
  } catch {
    // Keep defaults when settings cannot be loaded; banner still reflects LLM state.
  }
}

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

function decisionClusterTitle(run: AutopilotRun): string | undefined {
  const clusterId =
    run.cluster_context?.cluster_id ??
    (typeof run.source.cluster_id === "string" ? run.source.cluster_id : undefined);
  if (!clusterId) return undefined;
  return clusterTitleMap.value[clusterId] ?? run.cluster_context?.title ?? clusterId;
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

const DECISION_STATUSES = new Set([
  "awaiting_adoption",
  "gate_passed",
  "model_track_recommended",
]);

const decisionRuns = computed(() =>
  runsState.data.value.filter((run) => DECISION_STATUSES.has(String(run.status))),
);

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
  if (status === "completed" || status === "gate_passed" || status === "model_brief_created" || status === "experiment_created") {
    return status === "completed" || status === "model_brief_created" || status === "experiment_created"
      ? "success"
      : "warning";
  }
  if (status === "cancelled" || status === "dismissed") return "neutral";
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
  if (status === "model_track_recommended") return "accent";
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

interface PipelineStage {
  key: string;
  labelKey: string;
  status: string;
}

function normalizeStageStatus(status: string | undefined): string {
  if (
    status === "succeeded" ||
    status === "running" ||
    status === "failed" ||
    status === "skipped"
  ) {
    return status;
  }
  return "pending";
}

function historyStages(run: AutopilotRun): PipelineStage[] {
  const stepStatus = (name: string) =>
    normalizeStageStatus(run.steps?.find((step) => step.name === name)?.status);
  const modelTrack = run.status === "model_track_recommended";
  const terminalSuccess =
    run.status === "experiment_created" ||
    run.status === "completed" ||
    Boolean(run.experiment_id);
  let diagnose = "succeeded";
  if (run.status === "queued") diagnose = "pending";
  if (run.status === "model_track_recommended") diagnose = "succeeded";
  let generate = modelTrack ? "skipped" : stepStatus("generating");
  if (!modelTrack && run.steps?.every((step) => step.status === "pending") && run.status === "awaiting_adoption") {
    generate = "succeeded";
  }
  let sandbox = modelTrack ? "skipped" : stepStatus("previewing");
  if (!modelTrack && !run.steps?.some((step) => step.name === "previewing") && generate === "succeeded") {
    sandbox = "succeeded";
  }
  const gate = stepStatus("gate");
  let approval = "pending";
  if (run.triage?.approval_submitted_at || run.status === "gate_passed") approval = "running";
  if (terminalSuccess) approval = "succeeded";
  if (run.status === "dismissed" || run.status === "cancelled") approval = "skipped";
  const experiment = terminalSuccess ? "succeeded" : "pending";
  return [
    { key: "diagnose", labelKey: "overview.autopilot.steps.diagnose", status: diagnose },
    { key: "generate", labelKey: "overview.autopilot.steps.generate", status: generate },
    { key: "sandbox", labelKey: "overview.autopilot.steps.sandbox", status: sandbox },
    { key: "gate", labelKey: "overview.autopilot.steps.gate", status: gate },
    { key: "approval", labelKey: "overview.autopilot.steps.approval", status: approval },
    { key: "experiment", labelKey: "overview.autopilot.steps.onlineExperiment", status: experiment },
  ];
}

function suggestionStatusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `overview.autopilot.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

async function changeMode(mode: AutopilotSettingsDto["mode"]) {
  if (settings.value.mode === mode) return;
  modeChanging.value = true;
  try {
    const updated = await rulesApi.updateAutopilotSettings({
      ...projectQuery(),
      mode,
    });
    if (updated && typeof updated.mode === "string") settings.value = { ...settings.value, ...updated };
    ElMessage.success(t("overview.autopilot.modes.updated"));
  } catch {
    ElMessage.error(t("overview.autopilot.modes.updateFailed"));
  } finally {
    modeChanging.value = false;
  }
}

async function scanAll() {
  patrolling.value = true;
  try {
    const result = await rulesApi.patrolAutopilot(projectQuery());
    const summary = result.summary;
    ElMessage.success(
      t("overview.autopilot.patrol.summary", {
        created: summary.created,
        skipped: summary.skipped_existing,
        needs: summary.skipped_needs_attribution,
      }),
    );
    await Promise.all([runsState.run(), loadSettings()]);
  } catch {
    ElMessage.error(t("overview.autopilot.patrol.failed"));
  } finally {
    patrolling.value = false;
  }
}

function openStart() {
  startForm.rulesetId = "";
  startForm.clusterId = defaultClusterId;
  startForm.query = "";
  startForm.requestGate = true;
  startError.value = "";
  startVisible.value = true;
}

async function submitStart() {
  startError.value = "";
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
      ...(startForm.rulesetId.trim() ? { ruleset_id: startForm.rulesetId.trim() } : {}),
      ...(clusterId ? { source_cluster_id: clusterId } : {}),
      ...(query ? { query } : {}),
      request_gate: startForm.requestGate,
      mode: "suggest",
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

/* ---------------------------- Decision actions ---------------------------- */

const adoptVisible = ref(false);
const adoptTarget = ref<AutopilotRun | null>(null);
const adoptRulesetId = ref("");
const adoptRequestGate = ref(true);
const adoptError = ref("");
const adopting = ref(false);

function openAdopt(run: AutopilotRun) {
  adoptTarget.value = run;
  const candidate =
    run.ruleset_id ??
    run.suggestion?.ruleset_id ??
    rulesetsState.data.value[0]?.id ??
    "";
  adoptRulesetId.value = candidate;
  adoptRequestGate.value = true;
  adoptError.value = "";
  adoptVisible.value = true;
}

async function confirmAdopt() {
  const target = adoptTarget.value;
  if (!target) return;
  adopting.value = true;
  adoptError.value = "";
  try {
    await rulesApi.adoptAutopilotRun(target.run_id, {
      ...(adoptRulesetId.value.trim() ? { ruleset_id: adoptRulesetId.value.trim() } : {}),
      ...(target.suggestion
        ? {
            accepted_indexes: target.suggestion.rules
              .map((rule) => rule.index)
              .sort((a, b) => a - b),
          }
        : {}),
      request_gate: adoptRequestGate.value,
    });
    ElMessage.success(t("overview.autopilot.decision.adoptSucceeded"));
    adoptVisible.value = false;
    await Promise.all([runsState.run(), suggestionsState.run()]);
  } catch {
    adoptError.value = t("overview.autopilot.decision.actionFailed");
  } finally {
    adopting.value = false;
  }
}

const tuneVisible = ref(false);
const tuneTarget = ref<AutopilotRun | null>(null);
const tuneSaving = ref(false);
const tuneError = ref("");

function openTune(run: AutopilotRun) {
  tuneTarget.value = run;
  tuneError.value = "";
  tuneVisible.value = true;
}

async function saveTune(rules: TuneRulePayload[]) {
  const target = tuneTarget.value;
  if (!target) return;
  tuneSaving.value = true;
  tuneError.value = "";
  try {
    await rulesApi.tuneAutopilotRun(target.run_id, { rules });
    ElMessage.success(t("overview.autopilot.tune.succeeded"));
    tuneVisible.value = false;
    await runsState.run();
  } catch {
    tuneError.value = t("overview.autopilot.tune.failed");
  } finally {
    tuneSaving.value = false;
  }
}

const dismissRunVisible = ref(false);
const dismissRunTarget = ref<AutopilotRun | null>(null);
const dismissRunReason = ref("");
const dismissRunError = ref("");
const dismissRunSaving = ref(false);

function openDismissRun(run: AutopilotRun) {
  dismissRunTarget.value = run;
  dismissRunReason.value = "";
  dismissRunError.value = "";
  dismissRunVisible.value = true;
}

async function confirmDismissRun() {
  const target = dismissRunTarget.value;
  if (!target) return;
  const reason = dismissRunReason.value.trim();
  if (!reason) {
    dismissRunError.value = t("overview.autopilot.decision.dismissReasonRequired");
    return;
  }
  dismissRunSaving.value = true;
  dismissRunError.value = "";
  try {
    await rulesApi.dismissAutopilotRun(target.run_id, { reason });
    ElMessage.success(t("overview.autopilot.decision.dismissSucceeded"));
    dismissRunVisible.value = false;
    await runsState.run();
  } catch {
    dismissRunError.value = t("overview.autopilot.decision.actionFailed");
  } finally {
    dismissRunSaving.value = false;
  }
}

const submitApprovalVisible = ref(false);
const submitApprovalTarget = ref<AutopilotRun | null>(null);
const submitApprovalSaving = ref(false);
const submitApprovalError = ref("");

function openSubmitApproval(run: AutopilotRun) {
  submitApprovalTarget.value = run;
  submitApprovalError.value = "";
  submitApprovalVisible.value = true;
}

async function confirmSubmitApproval() {
  const target = submitApprovalTarget.value;
  if (!target) return;
  submitApprovalSaving.value = true;
  submitApprovalError.value = "";
  try {
    await rulesApi.submitAutopilotApproval(target.run_id);
    ElMessage.success(t("overview.autopilot.decision.submitApprovalSucceeded"));
    submitApprovalVisible.value = false;
    await runsState.run();
  } catch {
    submitApprovalError.value = t("overview.autopilot.decision.actionFailed");
  } finally {
    submitApprovalSaving.value = false;
  }
}

function startExperiment(run: AutopilotRun) {
  const link = run.decision_context?.experiment.link;
  if (link) {
    void router.push(link);
  }
}

const triageVisible = ref(false);
const triageTarget = ref<AutopilotRun | null>(null);
const triageAction = ref<"generate_brief" | "temporary_rule">("generate_brief");
const triageSaving = ref(false);
const triageError = ref("");

function openTriage(run: AutopilotRun, action: "generate_brief" | "temporary_rule") {
  triageTarget.value = run;
  triageAction.value = action;
  triageError.value = "";
  triageVisible.value = true;
}

async function confirmTriage() {
  const target = triageTarget.value;
  if (!target) return;
  triageSaving.value = true;
  triageError.value = "";
  try {
    await rulesApi.triageAutopilotRun(target.run_id, { action: triageAction.value });
    ElMessage.success(
      triageAction.value === "generate_brief"
        ? t("overview.autopilot.triage.briefSucceeded")
        : t("overview.autopilot.triage.temporarySucceeded"),
    );
    triageVisible.value = false;
    await runsState.run();
  } catch {
    triageError.value = t("overview.autopilot.triage.failed");
  } finally {
    triageSaving.value = false;
  }
}

function handleDecisionAction(action: string, run: AutopilotRun) {
  switch (action) {
    case "adopt":
      openAdopt(run);
      break;
    case "tune":
      openTune(run);
      break;
    case "dismiss":
      openDismissRun(run);
      break;
    case "submit-approval":
      openSubmitApproval(run);
      break;
    case "experiment":
      startExperiment(run);
      break;
    case "triage-brief":
      openTriage(run, "generate_brief");
      break;
    case "triage-temporary":
      openTriage(run, "temporary_rule");
      break;
    case "detail":
      void openDetail(run);
      break;
  }
}

/* --------------------------- Suggestion review ---------------------------- */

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

/* ------------------------------- Run detail ------------------------------- */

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
    if (key === "queries" && Array.isArray(entry)) continue;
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
const detailSerpQueries = computed(() =>
  serpQueriesFromSnapshot(
    activeRun.value?.preview_snapshot,
    activeRun.value?.suggestion?.source_query ?? "",
  ),
);
const activeClusterId = computed(() => {
  const contextId = activeRun.value?.cluster_context?.cluster_id;
  if (typeof contextId === "string" && contextId) return contextId;
  const sourceId = activeRun.value?.source.cluster_id;
  return typeof sourceId === "string" && sourceId ? sourceId : null;
});

async function loadAll() {
  if (!projectStore.loaded) await projectStore.load();
  await Promise.all([
    rulesetsState.run(),
    clustersState.run(),
    runsState.run(),
    suggestionsState.run(),
    loadSettings(),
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

    <section class="sl-card autopilot-patrol-bar" data-test="autopilot-patrol-bar">
      <div class="autopilot-patrol-bar__modes" role="group" :aria-label="t('overview.autopilot.modes.label')">
        <button
          v-for="mode in (['suggest', 'semi_auto', 'guarded_auto'] as const)"
          :key="mode"
          type="button"
          class="mode-option"
          :class="{ 'is-active': settings.mode === mode }"
          :disabled="modeChanging"
          :data-test="`autopilot-mode-${mode}`"
          :aria-pressed="settings.mode === mode"
          @click="changeMode(mode)"
        >
          <strong>{{ t(`overview.autopilot.modes.${mode}.label`) }}</strong>
          <span>{{ t(`overview.autopilot.modes.${mode}.hint`) }}</span>
        </button>
      </div>
      <div class="autopilot-patrol-bar__actions">
        <span class="sl-field__hint" data-test="autopilot-last-patrol">
          {{ t("overview.autopilot.patrol.lastPatrol", { time: settings.last_patrol_at ? formatTime(settings.last_patrol_at) : t("overview.autopilot.patrol.never") }) }}
        </span>
        <ElButton
          type="primary"
          :loading="patrolling"
          data-test="autopilot-scan-all"
          @click="scanAll"
        >
          {{ patrolling ? t("overview.autopilot.patrol.scanning") : t("overview.autopilot.patrol.scanAll") }}
        </ElButton>
      </div>
    </section>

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
      <section class="sl-stack" data-test="autopilot-decision-stream">
        <div>
          <h2 class="sl-card__title">{{ t("overview.autopilot.decision.title") }}</h2>
          <p class="sl-card__description">{{ t("overview.autopilot.decision.subtitle") }}</p>
        </div>
        <div v-if="decisionRuns.length > 0" class="autopilot-decision-list">
          <AutopilotDecisionCard
            v-for="run in decisionRuns"
            :key="run.run_id"
            :run="run"
            :cluster-title="decisionClusterTitle(run)"
            :ruleset-name="run.ruleset_id ? rulesetName(run.ruleset_id) : undefined"
            @adopt="handleDecisionAction('adopt', $event)"
            @tune="handleDecisionAction('tune', $event)"
            @dismiss="handleDecisionAction('dismiss', $event)"
            @submit-approval="handleDecisionAction('submit-approval', $event)"
            @experiment="handleDecisionAction('experiment', $event)"
            @triage-brief="handleDecisionAction('triage-brief', $event)"
            @triage-temporary="handleDecisionAction('triage-temporary', $event)"
            @detail="handleDecisionAction('detail', $event)"
          />
        </div>
        <div v-else class="sl-card autopilot-decision-empty" data-test="autopilot-decision-empty">
          <EmptyState :title="t('overview.autopilot.decision.empty')" />
        </div>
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

      <details class="sl-card autopilot-history" data-test="autopilot-history">
        <summary class="autopilot-history__summary">
          <strong>{{ t("overview.autopilot.history.title") }}</strong>
          <span class="sl-field__hint">{{ t("overview.autopilot.history.count", { count: runsState.data.value.length }) }}</span>
        </summary>
        <div class="sl-stack" data-test="autopilot-runs-table">
          <p v-if="runsState.data.value.length === 0" class="sl-card__description">
            {{ t("overview.autopilot.emptyRuns") }}
          </p>
          <article
            v-for="run in runsState.data.value"
            :key="run.run_id"
            class="sl-card autopilot-history__run"
            :data-test="`autopilot-run-${run.run_id}`"
          >
            <div class="autopilot-history__run-head">
              <div class="sl-stack" style="gap: 4px">
                <strong>
                  {{ decisionClusterTitle(run) ?? run.suggestion?.source_query ?? run.run_id }}
                </strong>
                <span class="sl-field__hint" style="font-family: var(--font-mono)">
                  {{ run.run_id }} · {{ t("overview.autopilot.colSuggestion") }} {{ run.suggestion_id ?? "—" }}
                </span>
              </div>
              <div class="sl-inline sl-wrap">
                <StatusBadge :label="statusLabel(run.status)" :tone="statusTone(run.status)" />
                <StatusBadge :label="stepNameLabel(run.current_step)" tone="info" />
                <span class="sl-field__hint">{{ rulesetName(run.ruleset_id) }}</span>
              </div>
            </div>
            <ol class="autopilot-stepper">
              <li
                v-for="stage in historyStages(run)"
                :key="stage.key"
                class="autopilot-stepper__step"
                :class="`is-${stage.status}`"
                :data-test="`autopilot-stage-${stage.key}`"
              >
                <span class="autopilot-stepper__dot" aria-hidden="true" />
                <span class="autopilot-stepper__name">{{ t(stage.labelKey) }}</span>
                <span class="autopilot-stepper__status">{{ stepStatusLabel(stage.status) }}</span>
              </li>
            </ol>
            <div class="sl-inline sl-wrap">
              <ElButton
                size="small"
                :data-test="`autopilot-detail-${run.run_id}`"
                @click="openDetail(run)"
              >
                {{ t("overview.autopilot.viewDetail") }}
              </ElButton>
              <ElButton
                size="small"
                :loading="busyRunId === run.run_id"
                :disabled="run.status === 'completed' || run.status === 'cancelled'"
                :data-test="`autopilot-resume-${run.run_id}`"
                @click="resumeRun(run)"
              >
                {{
                  busyRunId === run.run_id
                    ? t("overview.autopilot.resuming")
                    : t("overview.autopilot.resumeAction")
                }}
              </ElButton>
              <ElButton
                size="small"
                type="danger"
                :loading="busyRunId === run.run_id"
                :disabled="run.status === 'completed' || run.status === 'cancelled'"
                :data-test="`autopilot-cancel-${run.run_id}`"
                @click="cancelRun(run)"
              >
                {{
                  busyRunId === run.run_id
                    ? t("overview.autopilot.cancelling")
                    : t("overview.autopilot.cancelAction")
                }}
              </ElButton>
            </div>
          </article>
        </div>
      </details>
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
            <option value="">{{ t("overview.autopilot.defaultRuleset") }}</option>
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
      v-model="adoptVisible"
      :title="t('overview.autopilot.decision.adoptDialogTitle')"
      width="520px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="autopilot-adopt-dialog">
        <p class="sl-card__description">{{ t("overview.autopilot.decision.adoptDialogHint") }}</p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("overview.autopilot.acceptTargetRuleset") }}</span>
          <select v-model="adoptRulesetId" class="sl-select" data-test="autopilot-adopt-ruleset">
            <option value="">{{ t("overview.autopilot.defaultRuleset") }}</option>
            <option v-for="ruleset in rulesetsState.data.value" :key="ruleset.id" :value="ruleset.id">
              {{ ruleset.name }} ({{ ruleset.slug }})
            </option>
          </select>
        </label>
        <label class="sl-inline" style="gap: 8px">
          <input
            v-model="adoptRequestGate"
            type="checkbox"
            data-test="autopilot-adopt-request-gate"
          />
          <span>{{ t("overview.autopilot.decision.adoptAutoGate") }}</span>
        </label>
        <p v-if="adoptError" class="sl-form-error" role="alert">{{ adoptError }}</p>
      </div>
      <template #footer>
        <ElButton @click="adoptVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" :loading="adopting" data-test="autopilot-adopt-confirm" @click="confirmAdopt">
          {{ t("overview.autopilot.decision.adoptAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <AutopilotRuleTuneDialog
      v-model:visible="tuneVisible"
      :rules="tuneTarget?.suggestion?.rules ?? []"
      :saving="tuneSaving"
      :error="tuneError"
      @save="saveTune"
    />

    <ElDialog
      v-model="dismissRunVisible"
      :title="t('overview.autopilot.decision.dismissDialogTitle')"
      width="480px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="autopilot-dismiss-run-dialog">
        <p class="sl-card__description">{{ t("overview.autopilot.decision.dismissDialogHint") }}</p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("overview.autopilot.decision.dismissReason") }}</span>
          <textarea
            v-model="dismissRunReason"
            class="sl-textarea"
            rows="3"
            data-test="autopilot-dismiss-reason"
          />
        </label>
        <p v-if="dismissRunError" class="sl-form-error" role="alert" data-test="autopilot-dismiss-run-error">
          {{ dismissRunError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="dismissRunVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="danger" :loading="dismissRunSaving" data-test="autopilot-dismiss-run-confirm" @click="confirmDismissRun">
          {{ t("overview.autopilot.decision.dismissAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="submitApprovalVisible"
      :title="t('overview.autopilot.decision.submitApprovalTitle')"
      width="480px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="autopilot-submit-approval-dialog">
        <p class="sl-card__description">{{ t("overview.autopilot.decision.submitApprovalHint") }}</p>
        <p v-if="submitApprovalError" class="sl-form-error" role="alert">{{ submitApprovalError }}</p>
      </div>
      <template #footer>
        <ElButton @click="submitApprovalVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="submitApprovalSaving"
          data-test="autopilot-submit-approval-confirm"
          @click="confirmSubmitApproval"
        >
          {{ t("overview.autopilot.decision.submitApprovalAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="triageVisible"
      :title="
        triageAction === 'generate_brief'
          ? t('overview.autopilot.triage.briefDialogTitle')
          : t('overview.autopilot.triage.temporaryDialogTitle')
      "
      width="500px"
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="autopilot-triage-dialog">
        <p class="sl-card__description">
          {{
            triageAction === "generate_brief"
              ? t("overview.autopilot.triage.briefDialogHint")
              : t("overview.autopilot.triage.temporaryDialogHint")
          }}
        </p>
        <p v-if="triageError" class="sl-form-error" role="alert">{{ triageError }}</p>
      </div>
      <template #footer>
        <ElButton @click="triageVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" :loading="triageSaving" data-test="autopilot-triage-confirm" @click="confirmTriage">
          {{ t("common.confirm") }}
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

    <ElDialog
      v-model="detailVisible"
      :title="t('overview.autopilot.detailTitle')"
      width="960px"
      top="5vh"
      class="autopilot-detail-dialog"
      data-test="autopilot-detail-dialog"
    >
      <div
        v-if="activeRun"
        class="sl-stack autopilot-detail"
        data-test="autopilot-detail-body"
      >
        <p v-if="detailError" class="sl-form-error" role="alert">{{ detailError }}</p>
        <div class="sl-inline" style="flex-wrap: wrap">
          <StatusBadge :label="statusLabel(activeRun.status)" :tone="statusTone(activeRun.status)" />
          <span class="sl-field__hint">{{ activeRun.run_id }}</span>
        </div>

        <section
          v-if="activeRun.triage"
          class="sl-stack autopilot-detail__section"
          style="gap: 8px"
          data-test="autopilot-detail-triage"
        >
          <h3 class="autopilot-detail__title">{{ t("overview.autopilot.triage.detailTitle") }}</h3>
          <div class="sl-inline sl-wrap">
            <StatusBadge
              :label="t(`overview.autopilot.triage.trackBadge.${activeRun.triage.track ?? 'rules'}`)"
              :tone="activeRun.triage.track === 'rules' ? 'accent' : 'warning'"
            />
            <StatusBadge
              v-if="activeRun.triage.decision"
              :label="t(`overview.autopilot.triage.decisions.${activeRun.triage.decision}`)"
              tone="info"
            />
            <StatusBadge
              v-if="activeRun.triage.temporary"
              :label="t('overview.autopilot.triage.temporaryBadge')"
              tone="warning"
            />
          </div>
          <span v-if="activeRun.triage.decision_note" class="sl-field__hint">
            {{ t("overview.autopilot.decision.dismissReason") }}: {{ activeRun.triage.decision_note }}
          </span>
          <div
            v-if="activeRun.triage.brief"
            class="sl-stack"
            style="gap: 6px"
            data-test="autopilot-detail-brief"
          >
            <strong>{{ activeRun.triage.brief.title }}</strong>
            <p class="autopilot-detail__description">{{ activeRun.triage.brief.summary }}</p>
            <div class="sl-inline sl-wrap">
              <StatusBadge
                v-if="activeRun.triage.brief_sync"
                :label="t(`overview.autopilot.triage.sync.${activeRun.triage.brief_sync.status}`)"
                :tone="activeRun.triage.brief_sync.status === 'synced' ? 'success' : 'neutral'"
              />
              <StatusBadge
                :label="t(`overview.autopilot.triage.source.${activeRun.triage.brief.source}`)"
                tone="info"
              />
            </div>
            <ul
              v-if="activeRun.triage.brief.recommended_actions.length > 0"
              class="autopilot-detail__brief-actions"
            >
              <li
                v-for="(action, index) in activeRun.triage.brief.recommended_actions"
                :key="index"
              >
                {{ action }}
              </li>
            </ul>
            <router-link
              v-if="activeClusterId"
              class="sl-button sl-button--secondary sl-button--sm"
              :to="`/cases/clusters/${activeClusterId}`"
              :data-test="`autopilot-detail-brief-cluster-link-${activeRun.run_id}`"
            >
              {{ t("overview.autopilot.triage.openCluster") }}
            </router-link>
          </div>
        </section>

        <section
          class="sl-stack autopilot-detail__section"
          style="gap: 8px"
          data-test="autopilot-detail-info"
        >
          <h3 class="autopilot-detail__title">{{ t("overview.autopilot.runInfoTitle") }}</h3>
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
          class="sl-stack autopilot-detail__section"
          style="gap: 8px"
          data-test="autopilot-detail-source"
        >
          <h3 class="autopilot-detail__title">{{ t("overview.autopilot.sourceInfo") }}</h3>
          <p v-if="sourceEntries.length === 0" class="autopilot-detail__description">—</p>
          <div v-else class="autopilot-detail__grid">
            <div v-for="entry in sourceEntries" :key="entry.key" class="autopilot-detail__field">
              <span class="sl-field__label">{{ entry.label }}</span>
              <span>{{ entry.value }}</span>
            </div>
          </div>
        </section>

        <section
          v-if="activeRun.error"
          class="sl-stack autopilot-detail__section"
          style="gap: 8px"
          data-test="autopilot-error-card"
        >
          <h3 class="autopilot-detail__title">{{ t("overview.autopilot.errorInfo") }}</h3>
          <div class="autopilot-detail__grid">
            <div v-for="entry in errorEntries" :key="entry.key" class="autopilot-detail__field">
              <span class="sl-field__label">{{ entry.label }}</span>
              <span class="sl-form-error">{{ entry.value }}</span>
            </div>
          </div>
        </section>

        <section class="sl-stack autopilot-detail__section" style="gap: 8px" data-test="autopilot-steps">
          <h3 class="autopilot-detail__title">{{ t("overview.autopilot.stepsTitle") }}</h3>
          <p v-if="!activeRun.steps || activeRun.steps.length === 0" class="autopilot-detail__description">
            {{ t("overview.autopilot.noSteps") }}
          </p>
          <div v-else class="sl-stack">
            <div
              v-for="step in activeRun.steps"
              :key="step.name"
              class="sl-surface-muted sl-stack autopilot-detail__step"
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
          class="sl-stack autopilot-detail__section autopilot-detail__section--serp"
          style="gap: 10px"
          data-test="autopilot-preview"
        >
          <h3 class="autopilot-detail__title">{{ t("overview.autopilot.previewSnapshotTitle") }}</h3>
          <SerpDiffPanel
            v-if="detailSerpQueries.length > 0"
            class="autopilot-detail__serp"
            :queries="detailSerpQueries"
          />
          <p v-if="previewEntries.length === 0" class="autopilot-detail__description">—</p>
          <div v-else class="autopilot-detail__grid">
            <div v-for="entry in previewEntries" :key="entry.key" class="autopilot-detail__field">
              <span class="sl-field__label">{{ entry.label }}</span>
              <span>{{ entry.value }}</span>
            </div>
          </div>
        </section>

        <AdvancedJsonDisclosure
          :title="t('overview.autopilot.rawDebug')"
          test-id="autopilot-detail-raw-debug"
        >
          <div class="sl-stack autopilot-detail__debug-body">
            <span class="sl-field__label">{{ t("overview.autopilot.sourceInfo") }}</span>
            <pre class="sl-advanced-json__pre">{{ prettyJson(activeRun.source ?? {}) }}</pre>
            <span class="sl-field__label">{{ t("overview.autopilot.previewSnapshotTitle") }}</span>
            <pre class="sl-advanced-json__pre">{{ prettyJson(activeRun.preview_snapshot ?? {}) }}</pre>
            <span class="sl-field__label">{{ t("overview.autopilot.errorInfo") }}</span>
            <pre class="sl-advanced-json__pre">{{ prettyJson(activeRun.error ?? {}) }}</pre>
          </div>
        </AdvancedJsonDisclosure>
      </div>
    </ElDialog>
  </div>
</template>

<style scoped>
.autopilot-patrol-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.autopilot-patrol-bar__modes {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  flex: 1 1 420px;
}

.mode-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 10px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  text-align: left;
  flex: 1 1 160px;
  transition: border-color var(--motion), background var(--motion);
}

.mode-option strong {
  font-size: 13px;
}

.mode-option span {
  font-size: 11.5px;
  color: var(--text-faint);
  line-height: 1.4;
}

.mode-option.is-active {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.mode-option.is-active strong {
  color: var(--accent-on-tint);
}

.mode-option:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.autopilot-patrol-bar__actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.autopilot-decision-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.autopilot-decision-empty {
  padding: var(--space-4);
}

.autopilot-history__summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
}

.autopilot-history__run {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.autopilot-history__run-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.autopilot-stepper {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.autopilot-stepper__step {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  font-size: 11.5px;
  color: var(--text-faint);
}

.autopilot-stepper__step:not(:last-child)::after {
  content: "→";
  color: var(--text-faint);
  font-size: 11px;
}

.autopilot-stepper__step.is-pending::after {
  opacity: 0.6;
}

.autopilot-stepper__status {
  font-family: var(--font-mono);
  font-size: 10.5px;
}

.autopilot-stepper__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--line-strong);
}

.autopilot-stepper__step.is-succeeded {
  border-color: var(--success-soft);
  color: var(--success-on-tint);
}

.autopilot-stepper__step.is-succeeded .autopilot-stepper__dot {
  background: var(--success);
}

.autopilot-stepper__step.is-running {
  border-color: var(--accent-line);
  color: var(--accent-on-tint);
}

.autopilot-stepper__step.is-failed {
  border-color: var(--danger-soft);
  color: var(--danger-on-tint);
}

.autopilot-stepper__step.is-failed .autopilot-stepper__dot {
  background: var(--danger);
}

.autopilot-detail {
  max-height: 78vh;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 4px;
}

.autopilot-detail__section {
  padding-bottom: 14px;
  border-bottom: 1px solid var(--line);
}

.autopilot-detail__title {
  margin: 0 0 4px;
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.025em;
  color: var(--text);
}

.autopilot-detail__description {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-muted);
}

.autopilot-detail__step {
  padding: 10px 12px;
}

.autopilot-detail__section--serp {
  gap: 10px;
}

.autopilot-detail__serp {
  width: 100%;
  min-width: 0;
  border: 0;
  border-radius: var(--radius-md);
  background: var(--surface-muted);
  box-shadow: none;
  padding: 12px 14px;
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

.autopilot-detail__brief-actions {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.autopilot-detail__debug-body {
  gap: 8px;
}

@media (max-width: 720px) {
  .autopilot-detail__grid {
    grid-template-columns: 1fr;
  }
}
</style>
