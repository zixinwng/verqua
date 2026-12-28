<script setup lang="ts">
import { ElButton, ElDialog, ElMessage, ElTooltip, ElSelect, ElOption, ElInput } from "element-plus";;;;;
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
import AutopilotAutomationDialog from "../components/autopilot/AutopilotAutomationDialog.vue";
import AutopilotDecisionCard from "../components/autopilot/AutopilotDecisionCard.vue";
import AutopilotRuleTuneDialog, {
  type TuneRulePayload,
} from "../components/autopilot/AutopilotRuleTuneDialog.vue";
import AutopilotRunProgressCard from "../components/autopilot/AutopilotRunProgressCard.vue";
import AutopilotSuggestionCard from "../components/autopilot/AutopilotSuggestionCard.vue";
import AiCapabilityNotice from "../components/AiCapabilityNotice.vue";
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
import {
  autopilotCasesRoutingLink,
  autopilotRunClusterId,
  autopilotRunTitle,
  autopilotRunTrack,
  autopilotStatusLabel,
  autopilotStatusTone,
  autopilotStepNameLabel,
  autopilotStepStatusLabel,
  classifyAutopilotRun,
  classifySuggestionOrigin,
  isApprovalSubmitted,
  isGateOrApprovalProgress,
  type AutopilotCockpitTab,
} from "../utils/autopilot";
import { formatTime, prettyJson } from "../utils/format";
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
const autopilotAiEnabled = computed(() => projectStore.isAiCapabilityEnabled("autopilot"));
const masterAiDisabled = computed(() => !projectStore.activeProjectAiCapabilities.enabled);
const autopilotDisabledTooltip = computed(() =>
  masterAiDisabled.value
    ? t("aiCapability.disabledMasterNotice")
    : t("aiCapability.disabledNotice", { capability: t("admin.projects.form.aiAutopilot") }),
);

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

const clusterMap = computed<Record<string, CaseCluster>>(() => {
  const map: Record<string, CaseCluster> = {};
  for (const cluster of clustersState.data.value) {
    map[cluster.cluster_id] = cluster;
  }
  return map;
});

const ONBOARDING_STORAGE_KEY = "verqua.autopilot.onboardingDismissed";
const SERP_EXPANDED_STORAGE_KEY = "verqua.autopilot.serpPreviewExpanded";

function readStorageFlag(key: string): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeStorageFlag(key: string, value: boolean) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value ? "1" : "0");
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

const onboardingDismissed = ref(readStorageFlag(ONBOARDING_STORAGE_KEY));
const serpPreviewExpandedDefault = ref(readStorageFlag(SERP_EXPANDED_STORAGE_KEY));

function dismissOnboarding() {
  onboardingDismissed.value = true;
  writeStorageFlag(ONBOARDING_STORAGE_KEY, true);
}

function handleTogglePreview(expanded: boolean) {
  serpPreviewExpandedDefault.value = expanded;
  writeStorageFlag(SERP_EXPANDED_STORAGE_KEY, expanded);
}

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

const TERMINAL_SUGGESTION_STATUSES = new Set(["accepted", "dismissed", "failed"]);

function isPendingSuggestion(row: RuleSuggestion): boolean {
  return !TERMINAL_SUGGESTION_STATUSES.has(String(row.status));
}

const activeTab = ref<AutopilotCockpitTab>("pending");
const highlightRunId = ref("");
const settingsVisible = ref(false);
const approvalSubmittedIds = ref<Set<string>>(new Set());

interface FeedbackLink {
  label: string;
  to?: string;
  action?: () => void;
  testId: string;
}

interface FeedbackState {
  tone: "success" | "info" | "warning" | "danger";
  title: string;
  description: string;
  links: FeedbackLink[];
}

const feedback = ref<FeedbackState | null>(null);

function showFeedback(next: FeedbackState) {
  feedback.value = next;
}

function closeFeedback() {
  feedback.value = null;
}

function applyRunUpdate(updated: AutopilotRun | null | undefined) {
  if (!updated?.run_id) return;
  const list = runsState.data.value;
  const index = list.findIndex((run) => run.run_id === updated.run_id);
  if (index >= 0) {
    runsState.data.value = list.map((run, current) =>
      current === index ? { ...run, ...updated } : run,
    );
  } else {
    runsState.data.value = [updated, ...list];
  }
}

function runBucket(run: AutopilotRun): AutopilotCockpitTab {
  return classifyAutopilotRun(run, approvalSubmittedIds.value);
}

const pendingRuns = computed(() =>
  runsState.data.value.filter((run) => runBucket(run) === "pending"),
);
const progressRuns = computed(() =>
  runsState.data.value.filter((run) => runBucket(run) === "progress"),
);
const doneRuns = computed(() =>
  runsState.data.value.filter((run) => runBucket(run) === "done"),
);
const pendingRunSuggestionIds = computed(
  () =>
    new Set(
      pendingRuns.value
        .map((run) => run.suggestion_id)
        .filter((id): id is string => Boolean(id)),
    ),
);
const pendingSuggestions = computed(() =>
  suggestionsState.data.value.filter(
    (suggestion) =>
      isPendingSuggestion(suggestion) &&
      !pendingRunSuggestionIds.value.has(suggestion.suggestion_id) &&
      classifySuggestionOrigin(suggestion) === "autopilot",
  ),
);
const legacyPendingSuggestions = computed(() =>
  suggestionsState.data.value.filter(
    (suggestion) =>
      isPendingSuggestion(suggestion) &&
      !pendingRunSuggestionIds.value.has(suggestion.suggestion_id) &&
      classifySuggestionOrigin(suggestion) === "legacy",
  ),
);
const doneSuggestions = computed(() =>
  suggestionsState.data.value.filter(
    (suggestion) =>
      !isPendingSuggestion(suggestion) &&
      classifySuggestionOrigin(suggestion) !== "excluded",
  ),
);
const pendingCount = computed(
  () => pendingRuns.value.length + pendingSuggestions.value.length,
);
const progressCount = computed(() => progressRuns.value.length);
const doneCount = computed(() => doneRuns.value.length + doneSuggestions.value.length);
const gateOrApprovalRuns = computed(() =>
  progressRuns.value.filter((run) => isGateOrApprovalProgress(run)),
);

const tabs = computed<Array<{ key: AutopilotCockpitTab; label: string; count: number }>>(() => [
  { key: "pending", label: t("ux.autopilot.tabs.pendingLabel"), count: pendingCount.value },
  { key: "progress", label: t("ux.autopilot.tabs.progressLabel"), count: progressCount.value },
  { key: "done", label: t("ux.autopilot.tabs.doneLabel"), count: doneCount.value },
]);

function decisionRunTitle(run: AutopilotRun): string {
  const clusterId = autopilotRunClusterId(run);
  const clusterTitle = clusterId ? clusterTitleMap.value[clusterId] : undefined;
  return autopilotRunTitle(run, clusterTitle);
}

function selectTab(tab: AutopilotCockpitTab) {
  activeTab.value = tab;
}

function focusProgressRun(run: AutopilotRun) {
  activeTab.value = "progress";
  highlightRunId.value = run.run_id;
}

function isRunApprovalSubmitted(run: AutopilotRun): boolean {
  return isApprovalSubmitted(run, approvalSubmittedIds.value);
}

const defaultClusterId =
  typeof route.query.cluster_id === "string" ? route.query.cluster_id : "";
const defaultQuery =
  typeof route.query.query === "string" ? route.query.query : "";
const defaultRulesetId =
  typeof route.query.ruleset_id === "string" ? route.query.ruleset_id : "";
const autoOpenStart = route.query.action === "start";
const didAutoOpenStart = ref(false);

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
let pollTicks = 0;
const MAX_POLL_TICKS = 200;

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
  const previousStatuses = new Map(
    runsState.data.value.map((run) => [run.run_id, String(run.status)]),
  );
  await runsState.run();
  for (const run of runsState.data.value) {
    const previous = previousStatuses.get(run.run_id);
    if (previous !== "waiting_gate") continue;
    if (run.status === "gate_passed") {
      activeTab.value = "pending";
      highlightRunId.value = run.run_id;
      const links: FeedbackLink[] = [];
      const releaseLink = run.decision_context?.links.releases;
      if (typeof releaseLink === "string" && releaseLink) {
        links.push({
          label: t("ux.autopilot.feedback.openReleases"),
          to: releaseLink,
          testId: "autopilot-feedback-releases-link",
        });
      }
      const experimentLink = run.decision_context?.experiment?.link;
      if (run.decision_context?.experiment?.eligible === true && experimentLink) {
        links.push({
          label: t("ux.autopilot.decision.createExperiment"),
          to: experimentLink,
          testId: "autopilot-feedback-experiment-link",
        });
      }
      showFeedback({
        tone: "success",
        title: t("ux.autopilot.feedback.gatePassedTitle"),
        description: t("ux.autopilot.feedback.gatePassedDescription", {
          title: decisionRunTitle(run),
        }),
        links,
      });
    } else if (run.status === "gate_failed") {
      activeTab.value = "done";
      highlightRunId.value = run.run_id;
      showFeedback({
        tone: "danger",
        title: t("ux.autopilot.feedback.gateFailedTitle"),
        description: t("ux.autopilot.feedback.gateFailedDescription", {
          title: decisionRunTitle(run),
        }),
        links: [
          {
            label: t("ux.autopilot.feedback.openDone"),
            action: () => {
              activeTab.value = "done";
              highlightRunId.value = run.run_id;
            },
            testId: "autopilot-feedback-open-done",
          },
        ],
      });
    }
  }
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
  pollTicks = 0;
  if (!hasActiveRuns.value) return;
  pollTimer = setInterval(() => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    pollTicks += 1;
    if (pollTicks > MAX_POLL_TICKS) {
      stopPolling();
      return;
    }
    void refreshActive();
  }, 3000);
}

watch(hasActiveRuns, syncPolling);

function statusLabel(status: unknown): string {
  return autopilotStatusLabel(status, t);
}

function statusTone(status: unknown): StatusTone {
  return autopilotStatusTone(status);
}

function stepStatusLabel(status: unknown): string {
  return autopilotStepStatusLabel(status, t);
}

function stepNameLabel(name: unknown): string {
  return autopilotStepNameLabel(name, t);
}

function stepStatusTone(status: unknown): StatusTone {
  if (status === "succeeded") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "accent";
  if (status === "skipped") return "neutral";
  return "info";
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
    ElMessage.success(t("ux.autopilot.settings.updated"));
  } catch {
    ElMessage.error(t("ux.autopilot.settings.updateFailed"));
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
    if (summary.created > 0) {
      activeTab.value = "pending";
      closeFeedback();
    }
    await Promise.all([runsState.run(), loadSettings()]);
  } catch {
    ElMessage.error(t("overview.autopilot.patrol.failed"));
  } finally {
    patrolling.value = false;
  }
}

function openStart() {
  startForm.rulesetId = defaultRulesetId;
  startForm.clusterId = defaultClusterId;
  startForm.query = defaultQuery;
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
    const created = await rulesApi.startAutopilotRun({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      ...(startForm.rulesetId.trim() ? { ruleset_id: startForm.rulesetId.trim() } : {}),
      ...(clusterId ? { source_cluster_id: clusterId } : {}),
      ...(query ? { query } : {}),
      request_gate: startForm.requestGate,
      mode: "suggest",
    });
    startVisible.value = false;
    ElMessage.success(t("overview.autopilot.startSucceeded"));
    if (created?.run_id) {
      applyRunUpdate(created);
      activeTab.value = classifyAutopilotRun(created, approvalSubmittedIds.value);
      highlightRunId.value = created.run_id;
    }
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
    applyRunUpdate(updated);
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
    applyRunUpdate(updated);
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

/* ------------------------- Manual complete brief ------------------------- */

const completeVisible = ref(false);
const completeTarget = ref<AutopilotRun | null>(null);
const completeNote = ref("");
const completeExternalRef = ref("");
const completeSaving = ref(false);
const completeError = ref("");

function openComplete(run: AutopilotRun) {
  completeTarget.value = run;
  completeNote.value = "";
  completeExternalRef.value = "";
  completeError.value = "";
  completeVisible.value = true;
}

async function confirmComplete() {
  const target = completeTarget.value;
  if (!target) return;
  completeSaving.value = true;
  completeError.value = "";
  try {
    const note = completeNote.value.trim();
    const externalRef = completeExternalRef.value.trim();
    const updated = await rulesApi.completeAutopilotRun(target.run_id, {
      ...(note ? { note } : {}),
      ...(externalRef ? { external_ref: externalRef } : {}),
    });
    ElMessage.success(t("ux.autopilot.progress.completeSucceeded"));
    completeVisible.value = false;
    if (updated?.run_id) applyRunUpdate(updated);
    await runsState.run();
    activeTab.value = "done";
    highlightRunId.value = target.run_id;
    showFeedback({
      tone: "success",
      title: t("ux.autopilot.feedback.briefCompletedTitle"),
      description: t("ux.autopilot.feedback.briefCompletedDescription"),
      links: [
        {
          label: t("ux.autopilot.feedback.openDone"),
          action: () => {
            activeTab.value = "done";
            highlightRunId.value = target.run_id;
          },
          testId: "autopilot-feedback-open-done",
        },
      ],
    });
  } catch {
    completeError.value = t("ux.autopilot.progress.completeFailed");
  } finally {
    completeSaving.value = false;
  }
}

function handleCompleteKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    void confirmComplete();
  }
}

/* ----------------------- Suggestion tech detail dialog ---------------------- */

const suggestionDetailVisible = ref(false);
const activeSuggestion = ref<RuleSuggestion | null>(null);

function openSuggestionDetail(suggestion: RuleSuggestion) {
  activeSuggestion.value = suggestion;
  suggestionDetailVisible.value = true;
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
    const updated = await rulesApi.adoptAutopilotRun(target.run_id, {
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
    if (updated?.run_id) applyRunUpdate(updated);
    await Promise.all([runsState.run(), suggestionsState.run()]);
    const hasGate = adoptRequestGate.value;
    activeTab.value = "progress";
    highlightRunId.value = target.run_id;
    showFeedback({
      tone: "success",
      title: t(hasGate ? "ux.autopilot.feedback.adoptTitle" : "ux.autopilot.feedback.adoptTitleNoGate"),
      description: t(
        hasGate
          ? "ux.autopilot.feedback.adoptDescription"
          : "ux.autopilot.feedback.adoptDescriptionNoGate",
      ),
      links: [
        {
          label: t("ux.autopilot.feedback.openProgress"),
          action: () => {
            activeTab.value = "progress";
            highlightRunId.value = target.run_id;
          },
          testId: "autopilot-feedback-open-progress",
        },
      ],
    });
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
    const updated = await rulesApi.tuneAutopilotRun(target.run_id, { rules });
    ElMessage.success(t("overview.autopilot.tune.succeeded"));
    tuneVisible.value = false;
    if (updated?.run_id) applyRunUpdate(updated);
    await runsState.run();
    activeTab.value = "pending";
    highlightRunId.value = target.run_id;
    showFeedback({
      tone: "success",
      title: t("ux.autopilot.feedback.tuneTitle"),
      description: t("ux.autopilot.feedback.tuneDescription"),
      links: [],
    });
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
    const updated = await rulesApi.dismissAutopilotRun(target.run_id, { reason });
    ElMessage.success(t("overview.autopilot.decision.dismissSucceeded"));
    dismissRunVisible.value = false;
    if (updated?.run_id) applyRunUpdate(updated);
    await runsState.run();
    activeTab.value = "done";
    highlightRunId.value = target.run_id;
    showFeedback({
      tone: "info",
      title: t("ux.autopilot.feedback.dismissTitle"),
      description: t("ux.autopilot.feedback.dismissDescription"),
      links: [],
    });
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
    const result = await rulesApi.submitAutopilotApproval(target.run_id);
    const nextSubmitted = new Set(approvalSubmittedIds.value);
    nextSubmitted.add(target.run_id);
    approvalSubmittedIds.value = nextSubmitted;
    const updatedRun =
      result?.run ??
      ({
        ...target,
        triage: {
          ...(target.triage ?? {}),
          approval_submitted_at: new Date().toISOString(),
        },
      } as AutopilotRun);
    applyRunUpdate(updatedRun);
    ElMessage.success(t("overview.autopilot.decision.submitApprovalSucceeded"));
    submitApprovalVisible.value = false;
    await runsState.run();
    activeTab.value = "progress";
    highlightRunId.value = target.run_id;
    const releaseLink =
      (typeof result?.links?.releases === "string" && result.links.releases) ||
      target.decision_context?.links.releases ||
      "/rules/releases";
    showFeedback({
      tone: "success",
      title: t("ux.autopilot.feedback.submitApprovalTitle"),
      description: t("ux.autopilot.feedback.submitApprovalDescription"),
      links: [
        {
          label: t("ux.autopilot.feedback.openReleases"),
          to: releaseLink,
          testId: "autopilot-feedback-releases-link",
        },
      ],
    });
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
    const updated = await rulesApi.triageAutopilotRun(target.run_id, { action: triageAction.value });
    ElMessage.success(
      triageAction.value === "generate_brief"
        ? t("overview.autopilot.triage.briefSucceeded")
        : t("overview.autopilot.triage.temporarySucceeded"),
    );
    triageVisible.value = false;
    if (updated?.run_id) applyRunUpdate(updated);
    await runsState.run();
    if (triageAction.value === "generate_brief") {
      const targetRun = updated ?? target;
      const track = autopilotRunTrack(targetRun);
      const casesLink = autopilotCasesRoutingLink(targetRun);
      activeTab.value = "progress";
      highlightRunId.value = target.run_id;
      showFeedback({
        tone: "success",
        title: t(
          track === "engineering"
            ? "ux.autopilot.feedback.engineeringBriefTitle"
            : "ux.autopilot.feedback.modelBriefTitle",
        ),
        description: t(
          track === "engineering"
            ? "ux.autopilot.feedback.engineeringBriefDescription"
            : "ux.autopilot.feedback.modelBriefDescription",
        ),
        links: [
          {
            label: t(
              track === "engineering"
                ? "ux.autopilot.feedback.openCasesEngineering"
                : "ux.autopilot.feedback.openCasesModel",
            ),
            to: casesLink,
            testId: "autopilot-feedback-cases-link",
          },
        ],
      });
    } else {
      activeTab.value = "pending";
      highlightRunId.value = target.run_id;
      showFeedback({
        tone: "success",
        title: t("ux.autopilot.feedback.temporaryRuleTitle"),
        description: t("ux.autopilot.feedback.temporaryRuleDescription"),
        links: [
          {
            label: t("ux.autopilot.feedback.openPending"),
            action: () => {
              activeTab.value = "pending";
              highlightRunId.value = target.run_id;
            },
            testId: "autopilot-feedback-open-pending",
          },
        ],
      });
    }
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
    activeTab.value = "done";
    showFeedback({
      tone: "success",
      title: t(
        result.duplicate
          ? "ux.autopilot.feedback.suggestionDuplicateTitle"
          : "ux.autopilot.feedback.suggestionAcceptedTitle",
      ),
      description: t(
        result.duplicate
          ? "ux.autopilot.feedback.suggestionDuplicateDescription"
          : "ux.autopilot.feedback.suggestionAcceptedDescription",
      ),
      links: [],
    });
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
    activeTab.value = "done";
    showFeedback({
      tone: "info",
      title: t("ux.autopilot.feedback.suggestionDismissedTitle"),
      description: t("ux.autopilot.feedback.suggestionDismissedDescription"),
      links: [],
    });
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
const activeCasesRoutingLink = computed(() =>
  activeRun.value ? autopilotCasesRoutingLink(activeRun.value) : "/cases/clusters",
);
const triageTargetIsEngineering = computed(
  () => Boolean(triageTarget.value && autopilotRunTrack(triageTarget.value) === "engineering"),
);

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
  if (
    !didAutoOpenStart.value &&
    autoOpenStart &&
    (defaultClusterId || defaultQuery) &&
    autopilotAiEnabled.value
  ) {
    didAutoOpenStart.value = true;
    openStart();
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    activeTab.value = "pending";
    highlightRunId.value = "";
    approvalSubmittedIds.value = new Set();
    closeFeedback();
    void loadAll();
  },
);

onMounted(loadAll);
onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="sl-stack" data-test="autopilot-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('overview.autopilot.title')"
      :subtitle="t('overview.autopilot.subtitle')"
    >
      <template #actions>
        <ElButton data-test="autopilot-settings-open" @click="settingsVisible = true">
          {{ t("ux.autopilot.header.settings") }}
        </ElButton>
        <ElTooltip :disabled="autopilotAiEnabled" :content="autopilotDisabledTooltip">
          <span>
            <ElButton
              :disabled="!autopilotAiEnabled"
              data-test="autopilot-start"
              @click="openStart"
            >
              {{ t("ux.autopilot.header.manualRun") }}
            </ElButton>
          </span>
        </ElTooltip>
        <ElTooltip :disabled="autopilotAiEnabled" :content="autopilotDisabledTooltip">
          <span>
            <ElButton
              type="primary"
              :loading="patrolling"
              :disabled="!autopilotAiEnabled"
              data-test="autopilot-scan-all"
              @click="scanAll"
            >
              {{ patrolling ? t("ux.autopilot.header.scanning") : t("ux.autopilot.header.scanAll") }}
            </ElButton>
          </span>
        </ElTooltip>
      </template>
    </PageHeader>
    <AiCapabilityNotice
      v-if="!autopilotAiEnabled"
      capability="autopilot"
      :master-disabled="masterAiDisabled"
    />
    <LlmFallbackBanner />

    <section class="sl-card autopilot-patrol-bar" data-test="autopilot-patrol-bar">
      <div class="autopilot-patrol-bar__summary">
        <StatusBadge :label="t(`ux.autopilot.settings.modes.${settings.mode}.label`)" tone="info" />
        <span class="sl-field__hint" data-test="autopilot-last-patrol">
          {{
            t("ux.autopilot.patrolBar.lastPatrol", {
              time: settings.last_patrol_at
                ? formatTime(settings.last_patrol_at)
                : t("ux.autopilot.patrolBar.never"),
            })
          }}
        </span>
      </div>
      <p class="sl-field__hint autopilot-patrol-bar__hint">
        {{ t(`ux.autopilot.settings.modes.${settings.mode}.hint`) }}
      </p>
    </section>

    <p v-if="hasActiveRuns" class="sl-field__hint" data-test="autopilot-poll-hint">
      {{ t("overview.autopilot.pollHint") }}
    </p>

    <div
      v-if="feedback"
      class="sl-banner autopilot-feedback"
      :class="`sl-banner--${feedback.tone}`"
      role="status"
      data-test="autopilot-feedback-banner"
    >
      <div class="autopilot-feedback__body">
        <strong>{{ feedback.title }}</strong>
        <p>{{ feedback.description }}</p>
        <div v-if="feedback.links.length > 0" class="sl-inline sl-wrap">
          <template v-for="link in feedback.links" :key="link.testId">
            <ElButton
              tag="router-link"
              size="small"
              v-if="link.to"
              :to="link.to"
              :data-test="link.testId"
              @click="closeFeedback"
            >
              {{ link.label }}
            </ElButton>
            <ElButton
              v-else
              size="small"
              :data-test="link.testId"
              @click="link.action?.()"
            >
              {{ link.label }}
            </ElButton>
          </template>
        </div>
      </div>
      <ElButton text size="small" data-test="autopilot-feedback-close" @click="closeFeedback">
        {{ t("ux.autopilot.feedback.dismissBanner") }}
      </ElButton>
    </div>

    <ErrorState
      v-if="runsState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('overview.autopilot.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <template v-else>
      <div class="autopilot-tabs" role="tablist" :aria-label="t('ux.autopilot.tabs.ariaLabel')">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          type="button"
          class="autopilot-tab"
          :class="{ 'is-active': activeTab === tab.key }"
          role="tab"
          :aria-selected="activeTab === tab.key"
          :data-test="`autopilot-tab-${tab.key}`"
          @click="selectTab(tab.key)"
        >
          <span>{{ tab.label }}</span> <span class="autopilot-tab__count" :data-test="`autopilot-tab-count-${tab.key}`">({{ tab.count }})</span>
        </button>
      </div>

      <div class="autopilot-panels" data-test="autopilot-runs-table">
        <section
          v-show="activeTab === 'pending'"
          class="sl-stack autopilot-panel"
          role="tabpanel"
          data-test="autopilot-panel-pending"
        >
          <div>
            <h2 class="sl-card__title">{{ t("ux.autopilot.pending.title") }}</h2>
            <p class="sl-card__description">{{ t("ux.autopilot.pending.subtitle") }}</p>
          </div>
          <div
            v-if="!onboardingDismissed"
            class="autopilot-onboarding"
            data-test="autopilot-onboarding-bar"
          >
            <div class="autopilot-onboarding__steps">
              <span>{{ t("ux.autopilot.onboarding.step1") }}</span>
              <span class="autopilot-onboarding__arrow" aria-hidden="true">→</span>
              <span>{{ t("ux.autopilot.onboarding.step2") }}</span>
              <span class="autopilot-onboarding__arrow" aria-hidden="true">→</span>
              <span>{{ t("ux.autopilot.onboarding.step3") }}</span>
            </div>
            <ElButton
              text
              size="small"
              data-test="autopilot-onboarding-dismiss"
              @click="dismissOnboarding"
            >
              {{ t("ux.autopilot.onboarding.dismiss") }}
            </ElButton>
          </div>
          <div
            v-if="pendingRuns.length > 0 || pendingSuggestions.length > 0"
            class="autopilot-decision-list"
            data-test="autopilot-decision-stream"
          >
            <AutopilotDecisionCard
              v-for="run in pendingRuns"
              :key="run.run_id"
              :run="run"
              :cluster-title="decisionClusterTitle(run)"
              :ruleset-name="run.ruleset_id ? rulesetName(run.ruleset_id) : undefined"
              :highlighted="highlightRunId === run.run_id"
              :preview-expanded-default="serpPreviewExpandedDefault"
              @adopt="handleDecisionAction('adopt', $event)"
              @tune="handleDecisionAction('tune', $event)"
              @dismiss="handleDecisionAction('dismiss', $event)"
              @submit-approval="handleDecisionAction('submit-approval', $event)"
              @experiment="handleDecisionAction('experiment', $event)"
              @triage-brief="handleDecisionAction('triage-brief', $event)"
              @triage-temporary="handleDecisionAction('triage-temporary', $event)"
              @detail="handleDecisionAction('detail', $event)"
              @toggle-preview="handleTogglePreview"
            />
            <AutopilotSuggestionCard
              v-for="suggestion in pendingSuggestions"
              :key="suggestion.suggestion_id"
              :suggestion="suggestion"
              :cluster="
                suggestion.source_cluster_id
                  ? (clusterMap[suggestion.source_cluster_id] ?? null)
                  : null
              "
              :cluster-title="
                suggestion.source_cluster_id
                  ? clusterTitleMap[suggestion.source_cluster_id]
                  : undefined
              "
              :ruleset-name="rulesetName(suggestion.ruleset_id)"
              @accept="openAccept"
              @dismiss="openDismiss"
              @detail="openSuggestionDetail"
            />
          </div>
          <div
            v-else
            class="sl-card autopilot-decision-empty"
            data-test="autopilot-decision-empty"
          >
            <div class="autopilot-guide">
              <div>
                <h3 class="autopilot-guide__title">{{ t("ux.autopilot.pending.emptyTitle") }}</h3>
                <p class="sl-card__description">{{ t("ux.autopilot.pending.emptyDescription") }}</p>
              </div>
              <section class="autopilot-guide__section" data-test="autopilot-next-steps">
                <span class="sl-field__label">{{ t("ux.autopilot.pending.guideTitle") }}</span>
                <div class="autopilot-guide__actions">
                  <div
                    v-if="gateOrApprovalRuns.length > 0"
                    class="sl-surface-muted autopilot-guide__progress"
                    data-test="autopilot-guide-progress"
                  >
                    <button
                      type="button"
                      class="autopilot-guide__progress-head"
                      data-test="autopilot-guide-progress-open"
                      @click="selectTab('progress')"
                    >
                      <strong>
                        {{
                          t("ux.autopilot.pending.guideProgress", {
                            count: gateOrApprovalRuns.length,
                          })
                        }}
                      </strong>
                      <span>{{ t("ux.autopilot.pending.guideProgressAction") }} →</span>
                    </button>
                    <div class="sl-inline sl-wrap">
                      <ElButton
                        size="small"
                        text
                        v-for="run in gateOrApprovalRuns"
                        :key="run.run_id"
                        :data-test="`autopilot-guide-progress-item-${run.run_id}`"
                        @click="focusProgressRun(run)"
                      >
                        {{ decisionRunTitle(run) }}
                      </ElButton>
                    </div>
                  </div>
                  <p v-else class="sl-field__hint" data-test="autopilot-guide-progress-empty">
                    {{ t("ux.autopilot.pending.guideProgressEmpty") }}
                  </p>
                  <div class="sl-inline sl-wrap">
                    <ElButton
                      tag="router-link"
                      size="small"
                      to="/experiments/list"
                      data-test="autopilot-guide-experiments"
                    >
                      {{ t("ux.autopilot.pending.guideExperiments") }}
                    </ElButton>
                    <ElButton
                      tag="router-link"
                      size="small"
                      to="/cases/items"
                      data-test="autopilot-guide-cases"
                    >
                      {{ t("ux.autopilot.pending.guideCases") }}
                    </ElButton>
                    <ElTooltip :disabled="autopilotAiEnabled" :content="autopilotDisabledTooltip">
                      <span>
                        <ElButton
                          size="small"
                          :loading="patrolling"
                          :disabled="!autopilotAiEnabled"
                          data-test="autopilot-guide-repatrol"
                          @click="scanAll"
                        >
                          {{ t("ux.autopilot.pending.guideRepatrol") }}
                        </ElButton>
                      </span>
                    </ElTooltip>
                  </div>
                  <span class="sl-field__hint">{{ t("ux.autopilot.pending.guideRepatrolHint") }}</span>
                </div>
              </section>
            </div>
          </div>

          <details
            v-if="legacyPendingSuggestions.length > 0"
            class="sl-card autopilot-legacy-details"
            data-test="autopilot-legacy-suggestions"
          >
            <summary
              class="autopilot-legacy-details__summary"
              data-test="autopilot-legacy-suggestions-toggle"
            >
              <span>
                {{
                  t("ux.autopilot.pending.legacyDraftsSummary", {
                    count: legacyPendingSuggestions.length,
                  })
                }}
              </span>
              <span class="sl-field__hint">
                {{ t("ux.autopilot.pending.legacyDraftsHint") }}
              </span>
            </summary>
            <div class="autopilot-decision-list autopilot-legacy-details__list">
              <AutopilotSuggestionCard
                v-for="suggestion in legacyPendingSuggestions"
                :key="suggestion.suggestion_id"
                :suggestion="suggestion"
                :cluster="
                  suggestion.source_cluster_id
                    ? (clusterMap[suggestion.source_cluster_id] ?? null)
                    : null
                "
                :cluster-title="
                  suggestion.source_cluster_id
                    ? clusterTitleMap[suggestion.source_cluster_id]
                    : undefined
                "
                :ruleset-name="rulesetName(suggestion.ruleset_id)"
                legacy
                @accept="openAccept"
                @dismiss="openDismiss"
                @detail="openSuggestionDetail"
              />
            </div>
          </details>
        </section>

        <section
          v-show="activeTab === 'progress'"
          class="sl-stack autopilot-panel"
          role="tabpanel"
          data-test="autopilot-panel-progress"
        >
          <div>
            <h2 class="sl-card__title">{{ t("ux.autopilot.progress.title") }}</h2>
            <p class="sl-card__description">{{ t("ux.autopilot.progress.subtitle") }}</p>
          </div>
          <div
            v-if="progressRuns.length > 0"
            class="autopilot-decision-list"
            data-test="autopilot-progress-list"
          >
            <AutopilotRunProgressCard
              v-for="run in progressRuns"
              :key="run.run_id"
              :run="run"
              :cluster-title="decisionClusterTitle(run)"
              :ruleset-name="run.ruleset_id ? rulesetName(run.ruleset_id) : undefined"
              :busy="busyRunId === run.run_id"
              :highlighted="highlightRunId === run.run_id"
              :approval-submitted="isRunApprovalSubmitted(run)"
              @detail="openDetail"
              @resume="resumeRun"
              @complete="openComplete"
              @cancel="cancelRun"
            />
          </div>
          <EmptyState v-else :title="t('ux.autopilot.progress.empty')" />
        </section>

        <section
          v-show="activeTab === 'done'"
          class="sl-stack autopilot-panel"
          role="tabpanel"
          data-test="autopilot-panel-done"
        >
          <div>
            <h2 class="sl-card__title">{{ t("ux.autopilot.done.title") }}</h2>
            <p class="sl-card__description">{{ t("ux.autopilot.done.subtitle") }}</p>
          </div>
          <div v-if="doneRuns.length > 0 || doneSuggestions.length > 0" class="sl-stack">
            <div v-if="doneRuns.length > 0" class="sl-stack" data-test="autopilot-done-runs">
              <h3 class="autopilot-subsection-title">{{ t("ux.autopilot.done.runsTitle") }}</h3>
              <AutopilotRunProgressCard
                v-for="run in doneRuns"
                :key="run.run_id"
                :run="run"
                :cluster-title="decisionClusterTitle(run)"
                :ruleset-name="run.ruleset_id ? rulesetName(run.ruleset_id) : undefined"
                :busy="busyRunId === run.run_id"
                :highlighted="highlightRunId === run.run_id"
                @detail="openDetail"
                @resume="resumeRun"
                @cancel="cancelRun"
              />
            </div>
            <div
              v-if="doneSuggestions.length > 0"
              class="sl-stack"
              data-test="autopilot-done-suggestions"
            >
              <h3 class="autopilot-subsection-title">
                {{ t("ux.autopilot.done.suggestionsTitle") }}
              </h3>
              <AutopilotSuggestionCard
                v-for="suggestion in doneSuggestions"
                :key="suggestion.suggestion_id"
                :suggestion="suggestion"
                :cluster="
                  suggestion.source_cluster_id
                    ? (clusterMap[suggestion.source_cluster_id] ?? null)
                    : null
                "
                :cluster-title="
                  suggestion.source_cluster_id
                    ? clusterTitleMap[suggestion.source_cluster_id]
                    : undefined
                "
                :ruleset-name="rulesetName(suggestion.ruleset_id)"
                :legacy="classifySuggestionOrigin(suggestion) === 'legacy'"
                readonly
                @detail="openSuggestionDetail"
              />
            </div>
          </div>
          <EmptyState v-else :title="t('ux.autopilot.done.empty')" />
        </section>
      </div>
    </template>

    <AutopilotAutomationDialog
      v-model:visible="settingsVisible"
      :settings="settings"
      :saving="modeChanging"
      @change-mode="changeMode"
    />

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
          <ElSelect
            v-model="startForm.rulesetId"
            data-test="autopilot-form-ruleset"
            :empty-values="[undefined, null]"
            :placeholder="t('overview.autopilot.defaultRuleset')"
          >
            <ElOption value="" :label="t('overview.autopilot.defaultRuleset')" />
            <ElOption v-for="ruleset in rulesetsState.data.value" :key="ruleset.id" :value="ruleset.id" :label="ruleset.name + ' (' + ruleset.slug + ')'" />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("overview.autopilot.formCluster") }}</span>
          <ElSelect
            v-model="startForm.clusterId"
            data-test="autopilot-form-cluster"
            :empty-values="[undefined, null]"
            :placeholder="t('overview.autopilot.formClusterPlaceholder')"
          >
            <ElOption value="" :label="t('overview.autopilot.formClusterPlaceholder')" />
            <ElOption
              v-if="
                startForm.clusterId &&
                !clustersState.data.value.some((cluster) => cluster.cluster_id === startForm.clusterId)
              "
              :value="startForm.clusterId"
              :label="startForm.clusterId"
            />
            <ElOption v-for="cluster in clustersState.data.value" :key="cluster.cluster_id" :value="cluster.cluster_id" :label="cluster.title + ' (' + cluster.cluster_id + ')'" />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("overview.autopilot.formQuery") }}</span>
          <ElInput v-model="startForm.query" :placeholder="t('overview.autopilot.formQueryPlaceholder')" data-test="autopilot-form-query" />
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
        <ElTooltip :disabled="autopilotAiEnabled" :content="autopilotDisabledTooltip">
          <span style="display: inline-flex; margin-left: 12px">
            <ElButton
              type="primary"
              :loading="starting"
              :disabled="!autopilotAiEnabled"
              data-test="autopilot-form-submit"
              @click="submitStart"
            >
              {{ starting ? t("overview.autopilot.starting") : t("overview.autopilot.startSubmit") }}
            </ElButton>
          </span>
        </ElTooltip>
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
          <ElSelect
            v-model="adoptRulesetId"
            data-test="autopilot-adopt-ruleset"
            :empty-values="[undefined, null]"
            :placeholder="t('overview.autopilot.defaultRuleset')"
          >
            <ElOption value="" :label="t('overview.autopilot.defaultRuleset')" />
            <ElOption v-for="ruleset in rulesetsState.data.value" :key="ruleset.id" :value="ruleset.id" :label="ruleset.name + ' (' + ruleset.slug + ')'" />
          </ElSelect>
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
          ? triageTargetIsEngineering
            ? t('ux.autopilot.decision.primaryGenerateEngineeringBrief')
            : t('overview.autopilot.triage.briefDialogTitle')
          : t('overview.autopilot.triage.temporaryDialogTitle')
      "
      width="500px"
      align-center
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="autopilot-triage-dialog">
        <p class="sl-card__description">
          {{
            triageAction === "generate_brief"
              ? triageTargetIsEngineering
                ? t("ux.autopilot.decision.safetyHint.engineeringBrief")
                : t("overview.autopilot.triage.briefDialogHint")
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
      v-model="completeVisible"
      :title="t('ux.autopilot.progress.completeDialogTitle')"
      width="500px"
      align-center
      :close-on-click-modal="false"
    >
      <div
        class="sl-stack"
        data-test="autopilot-complete-dialog"
        @keydown="handleCompleteKeydown"
      >
        <p class="sl-card__description">{{ t("ux.autopilot.progress.completeDialogHint") }}</p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("ux.autopilot.progress.completeNoteLabel") }}</span>
          <ElInput
            v-model="completeNote"
            type="textarea"
            :rows="3"
            :placeholder="t('ux.autopilot.progress.completeNotePlaceholder')"
            data-test="autopilot-complete-note"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("ux.autopilot.progress.completeExternalRefLabel") }}</span>
          <ElInput
            v-model="completeExternalRef"
            :placeholder="t('ux.autopilot.progress.completeExternalRefPlaceholder')"
            data-test="autopilot-complete-external-ref"
          />
        </label>
        <span class="sl-field__hint">{{ t("ux.autopilot.progress.completeShortcutHint") }}</span>
        <p v-if="completeError" class="sl-form-error" role="alert" data-test="autopilot-complete-error">
          {{ completeError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="completeVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="completeSaving"
          data-test="autopilot-complete-confirm"
          @click="confirmComplete"
        >
          {{ t("ux.autopilot.progress.completeConfirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="suggestionDetailVisible"
      :title="t('ux.autopilot.suggestion.techDialogTitle')"
      width="620px"
      align-center
      data-test="autopilot-suggestion-detail-dialog"
    >
      <div v-if="activeSuggestion" class="sl-stack" data-test="autopilot-suggestion-detail-body">
        <div class="autopilot-detail__grid">
          <div class="autopilot-detail__field">
            <span class="sl-field__label">{{ t("ux.autopilot.suggestion.idLabel") }}</span>
            <code>{{ activeSuggestion.suggestion_id }}</code>
          </div>
          <div class="autopilot-detail__field">
            <span class="sl-field__label">{{ t("ux.autopilot.suggestion.provider") }}</span>
            <span>{{ activeSuggestion.provider ?? "—" }}</span>
          </div>
          <div class="autopilot-detail__field">
            <span class="sl-field__label">{{ t("ux.autopilot.suggestion.model") }}</span>
            <span>{{ activeSuggestion.model ?? "—" }}</span>
          </div>
          <div class="autopilot-detail__field">
            <span class="sl-field__label">{{ t("ux.autopilot.suggestion.confidence") }}</span>
            <span>{{ Math.round((activeSuggestion.confidence_max ?? 0) * 100) }}%</span>
          </div>
          <div class="autopilot-detail__field">
            <span class="sl-field__label">{{ t("ux.autopilot.suggestion.created") }}</span>
            <span>{{ formatTime(activeSuggestion.created_at) }}</span>
          </div>
        </div>
        <AdvancedJsonDisclosure
          :title="t('ux.autopilot.suggestion.rawJson')"
          test-id="autopilot-suggestion-raw-json"
        >
          <pre class="sl-advanced-json__pre">{{ prettyJson(activeSuggestion) }}</pre>
        </AdvancedJsonDisclosure>
      </div>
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
          <ElSelect
            v-model="acceptRulesetId"
            data-test="autopilot-accept-ruleset"
            :empty-values="[undefined, null]"
            :placeholder="t('overview.autopilot.formRulesetPlaceholder')"
          >
            <ElOption value="" :label="t('overview.autopilot.formRulesetPlaceholder')" />
            <ElOption v-for="ruleset in rulesetsState.data.value" :key="ruleset.id" :value="ruleset.id" :label="ruleset.name + ' (' + ruleset.slug + ')'" />
          </ElSelect>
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
            <ElButton
              v-if="activeClusterId"
              tag="router-link"
              size="small"
              :to="activeCasesRoutingLink"
              :data-test="`autopilot-detail-brief-cluster-link-${activeRun.run_id}`"
            >
              {{ t("overview.autopilot.triage.openCluster") }}
            </ElButton>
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
  gap: 10px 14px;
  flex-wrap: wrap;
  padding: 10px 14px;
}

.autopilot-onboarding {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-md);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  font-size: 12.5px;
}

.autopilot-onboarding__steps {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-weight: 500;
}

.autopilot-onboarding__arrow {
  opacity: 0.6;
}

.autopilot-patrol-bar__summary {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.autopilot-patrol-bar__hint {
  margin: 0;
  flex: 1 1 280px;
}

.autopilot-feedback {
  align-items: flex-start;
}

.autopilot-feedback__body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.autopilot-feedback__body p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
}

.autopilot-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.autopilot-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 14px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-muted);
  font-family: var(--font-display);
  font-size: 13.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--motion), border-color var(--motion), color var(--motion),
    box-shadow var(--motion);
}

.autopilot-tab:hover {
  color: var(--text);
  background: var(--surface-hover);
}

.autopilot-tab.is-active {
  background: var(--surface);
  border-color: var(--line);
  color: var(--text);
  font-weight: 600;
  box-shadow: var(--shadow-sm);
}

.autopilot-tab:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.autopilot-tab__count {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--radius-full);
  background: var(--surface-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.autopilot-tab.is-active .autopilot-tab__count {
  background: var(--accent-soft);
  color: var(--accent-on-tint);
}

.autopilot-panels {
  display: flex;
  flex-direction: column;
}

.autopilot-panel {
  gap: var(--space-4);
}

.autopilot-decision-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.autopilot-subsection-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 600;
  color: var(--text-muted);
}

.autopilot-decision-empty {
  padding: var(--space-4);
}

.autopilot-guide {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.autopilot-guide__title {
  margin: 0 0 6px;
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--text);
}

.autopilot-guide__section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.autopilot-guide__actions {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.autopilot-guide__progress {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.autopilot-guide__progress-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.autopilot-guide__progress-head span {
  color: var(--accent-on-tint);
  font-size: 12px;
  white-space: nowrap;
}

.autopilot-guide__progress-head:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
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

.autopilot-legacy-details {
  padding: 12px 16px;
}

.autopilot-legacy-details__summary {
  display: flex;
  flex-direction: column;
  gap: 4px;
  cursor: pointer;
  font-weight: 500;
  color: var(--text-secondary);
}

.autopilot-legacy-details__list {
  margin-top: 12px;
}

@media (max-width: 720px) {
  .autopilot-detail__grid {
    grid-template-columns: 1fr;
  }
}
</style>
