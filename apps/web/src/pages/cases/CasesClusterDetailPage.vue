<script setup lang="ts">
import { ElButton, ElDialog, ElInput, ElMessage, ElTabPane, ElTable, ElTableColumn, ElTabs, ElTimeline, ElTimelineItem, ElTooltip, ElSelect, ElOption } from "element-plus";;;
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import {
  casesApi,
  platformApi,
  type ActionTicket,
  type CaseCluster,
  type CaseHistoryEvent,
  type ClusterRoutingResult,
  type ClusterSerpSample,
  type ClusterVerificationSummary,
  type DispositionTrack,
} from "../../api/client";
import {
  uxCasesApi,
  type UxCaseCluster,
  type UxCaseItem,
  type UxClusterProvenance,
  type UxExpandedBadcasesResult,
} from "../../api/ux/cases";
import AiCapabilityNotice from "../../components/AiCapabilityNotice.vue";
import SimilarBadcaseDiscovery from "../../components/cases/SimilarBadcaseDiscovery.vue";
import { useAuthStore } from "../../stores/auth";
import { useProjectStore } from "../../stores/project";
import AiInsightCard from "../../ui-kit/AiInsightCard.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import TimeRangeFilter from "../../ui-kit/TimeRangeFilter.vue";
import type { BreadcrumbItem, StatusTone } from "../../ui-kit/types";
import FilterBar from "../../ui-kit/FilterBar.vue";
import { useTimeWindow } from "../../composables/useTimeWindow";
import { downloadTextFile } from "../../utils/evalMetrics";
import { formatTime, prettyJson } from "../../utils/format";
import { normalizeTimeWindowDays } from "../../utils/timeWindow";
import {
  armLabel,
  attributionModelText,
  formatPercent as formatPercentValue,
  formatScore,
  pvSourceLabel,
  stageLabel,
  stageTone,
} from "../../utils/casesUx";
import CaseDetailDialog from "./CaseDetailDialog.vue";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const projectStore = useProjectStore();
const diagnosisAiEnabled = computed(() => projectStore.isAiCapabilityEnabled("diagnosis"));
const masterAiDisabled = computed(() => !projectStore.activeProjectAiCapabilities.enabled);
const diagnosisDisabledTooltip = computed(() =>
  masterAiDisabled.value
    ? t("aiCapability.disabledMasterNotice")
    : t("aiCapability.disabledNotice", { capability: t("admin.projects.form.aiDiagnosis") }),
);

const clusterId = computed(() => String(route.params.id ?? ""));

const CLUSTER_TABS = ["overview", "samples", "routing", "events"] as const;
type ClusterDetailTab = (typeof CLUSTER_TABS)[number];

function parseClusterTab(value: unknown): ClusterDetailTab {
  const raw = Array.isArray(value) ? value[0] : value;
  return CLUSTER_TABS.includes(raw as ClusterDetailTab)
    ? (raw as ClusterDetailTab)
    : "overview";
}

const activeTab = ref<ClusterDetailTab>(parseClusterTab(route.query.tab));

watch(
  () => route.query.tab,
  (next) => {
    const parsed = parseClusterTab(next);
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

const cluster = ref<UxCaseCluster | null>(null);
const members = ref<UxCaseItem[]>([]);
const events = ref<CaseHistoryEvent[]>([]);
const loading = ref(false);
const loadError = ref("");
const actionError = ref("");

const attributing = ref(false);
const handoffLoading = ref(false);
const handoffResult = ref<{ published: boolean; event_id?: string } | null>(null);
const selectedCaseIds = ref<string[]>([]);
const memberTableRef = ref<{ clearSelection: () => void } | null>(null);
const membersSectionRef = ref<HTMLElement | null>(null);
const membersHighlighted = ref(false);
let membersHighlightTimer: ReturnType<typeof setTimeout> | null = null;

const WINDOW_PRESETS = [7, 14, 30, 90] as const;
const {
  days,
  presets: windowPresets,
  setDays,
  presetLabel,
  windowLabel,
} = useTimeWindow({
  initial: normalizeTimeWindowDays(route.query.days, WINDOW_PRESETS),
  presets: WINDOW_PRESETS,
});

function detailQuery(): { days?: number } {
  return days.value !== 7 ? { days: days.value } : {};
}

async function fetchCluster(): Promise<UxCaseCluster> {
  const candidate = await uxCasesApi.getCluster(clusterId.value, detailQuery());
  if (
    candidate &&
    typeof candidate === "object" &&
    typeof (candidate as UxCaseCluster).cluster_id === "string"
  ) {
    return candidate as UxCaseCluster;
  }
  // Legacy endpoints / mocks may ignore the days query and return an empty page.
  return uxCasesApi.getCluster(clusterId.value);
}

async function scrollToMembers() {
  activeTab.value = "samples";
  await nextTick();
  const el = membersSectionRef.value;
  if (el && typeof el.scrollIntoView === "function") {
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  membersHighlighted.value = true;
  if (membersHighlightTimer) clearTimeout(membersHighlightTimer);
  membersHighlightTimer = setTimeout(() => {
    membersHighlighted.value = false;
    membersHighlightTimer = null;
  }, 1600);
}

const statusDialogVisible = ref(false);
const nextStatus = ref("open");
const statusBusy = ref(false);

const splitDialogVisible = ref(false);
const splitTitle = ref("");
const splitting = ref(false);

const reclusterDialogVisible = ref(false);
const reclustering = ref(false);

const memberDetailVisible = ref(false);
const activeMember = ref<UxCaseItem | null>(null);
const activeMemberLoading = ref(false);
const activeMemberError = ref("");

const statusTransitions = ["open", "attributed", "fixing", "verified", "closed"] as const;
const ROOT_CAUSES = [
  "tokenization",
  "synonym",
  "recall",
  "ranking",
  "data",
  "frontend",
  "other",
  "personalization_overfit",
  "cold_start_degradation",
] as const;
const SEVERITIES = ["low", "medium", "high", "critical"] as const;
const TICKET_STATUSES = ["open", "in_progress", "resolved", "closed"] as const;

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

const attributionSource = computed(() => {
  const meta = cluster.value?.attribution_meta;
  if (meta?.source === "llm") return "llm";
  if (meta?.source === "heuristic" || meta?.source === "human") return "heuristic";
  return cluster.value?.root_cause_category && cluster.value?.confidence !== null
    ? "llm"
    : "heuristic";
});

const attributionMetaInfo = computed(() => {
  const meta = cluster.value?.attribution_meta;
  if (meta && meta.source !== "none") return meta;
  const ai = aiAttribution.value;
  if (ai) {
    const evidence =
      ai.evidence && typeof ai.evidence === "object" && !Array.isArray(ai.evidence)
        ? (ai.evidence as Record<string, unknown>)
        : {};
    const source = ai.proposed_by === "rule" ? "heuristic" : "llm";
    return {
      source,
      model:
        typeof evidence.attribution_model === "string"
          ? evidence.attribution_model
          : source === "heuristic"
            ? "heuristic-rules"
            : null,
      provider:
        typeof evidence.attribution_provider === "string"
          ? evidence.attribution_provider
          : source === "heuristic"
            ? "heuristic"
            : "llm",
      attributed_at: ai.created_at ?? null,
      confidence: ai.confidence ?? cluster.value?.confidence ?? null,
    };
  }
  const human = humanAttribution.value;
  if (human) {
    return {
      source: "human",
      model: null,
      provider: null,
      attributed_at: human.created_at ?? null,
      confidence: human.confidence ?? cluster.value?.confidence ?? null,
    };
  }
  return null;
});

const attributionMetaLabel = computed(() =>
  attributionModelText(t, attributionMetaInfo.value, (value) =>
    value ? formatTime(value) : "—",
  ),
);

const confidenceModelHint = computed(() => {
  const meta = attributionMetaInfo.value;
  if (!meta) return undefined;
  const model =
    meta.model ?? (meta.source === "heuristic" ? "heuristic-rules" : meta.source === "human" ? "human" : "—");
  return t("ux.cases.detail.kpiConfidenceHint", {
    model,
    time: meta.attributed_at ? formatTime(meta.attributed_at) : "—",
  });
});

const stageInfo = computed(() => cluster.value?.stage ?? null);
const stageText = computed(() =>
  stageInfo.value?.key ? stageLabel(t, stageInfo.value) : "",
);

const displayPvValue = computed(() => {
  const current = cluster.value;
  if (!current) return 0;
  return typeof current.pv === "number" && Number.isFinite(current.pv)
    ? current.pv
    : Number(current.affected_pv ?? 0);
});

const displayPvSource = computed<"live" | "stored">(() =>
  cluster.value?.pv_source === "live" ? "live" : "stored",
);

const onlineAggregate = computed(() => cluster.value?.metrics ?? null);
const offlineAggregate = computed(() => cluster.value?.offline_metrics ?? null);
const occupyingItems = computed(() => cluster.value?.occupying_items ?? []);
const occupyingItemsKnown = computed(() => cluster.value?.occupying_items_known === true);
const occupyingThresholds = computed(
  () =>
    cluster.value?.occupying_item_thresholds ?? {
      min_viewable_impressions: 500,
      max_ctr: 0.01,
      max_avg_rank: 3,
    },
);
const occupyingHint = computed(() =>
  t("ux.cases.detail.occupyingHint", {
    maxRank: occupyingThresholds.value.max_avg_rank,
    minImpressions: formatPv(occupyingThresholds.value.min_viewable_impressions),
    maxCtr: formatPercent(occupyingThresholds.value.max_ctr),
  }),
);

function formatAvgRank(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toFixed(1);
}

interface ClusterProvenanceView {
  sourceType: string;
  experiment: {
    experiment_id: string;
    name: string | null;
    status: string | null;
    arm: string | null | undefined;
    href: string;
  } | null;
  round: { round_id: string; name: string | null; status: string | null; href: string } | null;
  pipeline: { name: string | null; slug: string | null; version: string | null; href: string } | null;
  ruleset: { version: string; name: string | null; href: string } | null;
  links: Array<{ kind: string; target_id: string; label: string | null; to: string }>;
}

const clusterProvenanceView = computed<ClusterProvenanceView | null>(() => {
  const current = cluster.value;
  if (!current) return null;
  const provenance: UxClusterProvenance | undefined = current.provenance;
  if (provenance) {
    return {
      sourceType: provenance.source_type ?? "cluster",
      experiment: provenance.experiment
        ? {
            experiment_id: provenance.experiment.experiment_id,
            name: provenance.experiment.name,
            status: provenance.experiment.status,
            arm: provenance.experiment.arm ?? "unknown",
            href: provenance.experiment.href,
          }
        : null,
      round: provenance.round ?? null,
      pipeline: provenance.pipeline ?? null,
      ruleset: provenance.ruleset
        ? {
            version: provenance.ruleset.version,
            name: provenance.ruleset.name,
            href: provenance.ruleset.href,
          }
        : null,
      links: Array.isArray(provenance.disposition_links)
        ? provenance.disposition_links
        : [],
    };
  }
  const experimentId = current.linked_experiment_id;
  const version = current.linked_ruleset_version;
  const links: ClusterProvenanceView["links"] = [];
  if (experimentId) {
    links.push({
      kind: "experiment",
      target_id: experimentId,
      label: experimentId,
      to: `/experiments/${encodeURIComponent(experimentId)}`,
    });
  }
  if (version) {
    links.push({
      kind: "ruleset",
      target_id: version,
      label: version,
      to: `/rules/releases?ruleset_version=${encodeURIComponent(version)}`,
    });
  }
  return {
    sourceType: experimentId ? "experiment" : "cluster",
    experiment: experimentId
      ? {
          experiment_id: experimentId,
          name: null,
          status: null,
          arm: "unknown",
          href: `/experiments/${encodeURIComponent(experimentId)}`,
        }
      : null,
    round: null,
    pipeline: null,
    ruleset: version
      ? {
          version,
          name: null,
          href: `/rules/releases?ruleset_version=${encodeURIComponent(version)}`,
        }
      : null,
    links,
  };
});

function onExpandedCreated(_result: UxExpandedBadcasesResult) {
  void loadAll();
}

function memberPv(row: UxCaseItem): number {
  if (typeof row.pv === "number" && Number.isFinite(row.pv)) return row.pv;
  return Number(row.affected_pv ?? 0);
}

function memberOfflineText(row: UxCaseItem): string {
  const offline = row.offline_metrics;
  if (!offline?.known) return t("ux.cases.detail.memberOfflineUnknown");
  return t("ux.cases.detail.memberOfflineValue", {
    ndcg: formatScore(offline.ndcg),
    low: offline.low_score_rate !== null ? formatPercentValue(offline.low_score_rate) : "—",
  });
}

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

const aiAttribution = computed(() => {
  const list = cluster.value?.attributions ?? [];
  return list.find((entry) => entry.proposed_by !== "human") ?? null;
});

const humanAttribution = computed(() => {
  const list = cluster.value?.attributions ?? [];
  return list.find((entry) => entry.proposed_by === "human") ?? null;
});

const humanAttributionType = computed(() => {
  const evidence = humanAttribution.value?.evidence;
  if (evidence && typeof evidence === "object" && !Array.isArray(evidence)) {
    const type = (evidence as Record<string, unknown>).type;
    if (type === "human_attribution_override") return "override";
    if (type === "human_attribution_confirmed") return "confirmed";
  }
  return humanAttribution.value ? "confirmed" : null;
});

function attributionFieldLabel(field: string): string {
  const key = `cases.governance.attribution.fields.${field}`;
  const translated = t(key);
  return translated === key ? field : translated;
}

const formattingNumber = new Intl.NumberFormat("en-US");
function formatPv(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return formattingNumber.format(Math.round(value));
}

function formatPercent(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(1)}%`;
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

function severityLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `cases.clusterDetail.severities.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function signalLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `cases.clusterDetail.signals.${value}`;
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
  const payloadType = typeof payload.type === "string" ? payload.type : "";
  if (payloadType === "human_attribution_confirmed") {
    return t("cases.governance.events.humanAttributionConfirmed", {
      category: rootCauseLabel(payload.category),
    });
  }
  if (payloadType === "human_attribution_override") {
    return t("cases.governance.events.humanAttributionOverride", {
      category: rootCauseLabel(payload.category),
    });
  }
  if (payloadType === "action_ticket_created") {
    return t("cases.governance.events.actionTicketCreated", {
      title: `${ticketKindLabel(payload.kind)} ${String(payload.ticket_id ?? "")}`.trim(),
    });
  }
  if (payloadType === "action_ticket_updated") {
    return t("cases.governance.events.actionTicketUpdated", {
      title: String(payload.ticket_id ?? ""),
    });
  }
  if (payloadType === "cluster_query_set_saved") {
    return t("cases.governance.events.querySetSaved", {
      name: String(payload.name ?? payload.query_set_id ?? ""),
    });
  }
  if (payloadType === "ai_merge_suggestion_decision") {
    return t("cases.governance.events.mergeSuggestionDecision", {
      status: String(payload.status ?? ""),
    });
  }
  if (payloadType === "verification_serp_sample") {
    return t("cases.governance.events.serpSample", {
      query: String(payload.query ?? ""),
    });
  }
  if (payloadType === "cluster.closure_confirmed") {
    return t("cases.governance.events.closureConfirmed");
  }
  if (payloadType === "autopilot.brief_completed") {
    const sourceKey =
      typeof payload.completion_source === "string" ? payload.completion_source : "manual";
    const sourcePath = `ux.autopilot.progress.completionSources.${sourceKey}`;
    const sourceLabel = t(sourcePath) === sourcePath ? sourceKey : t(sourcePath);
    return t("cases.governance.events.autopilotBriefCompleted", { source: sourceLabel });
  }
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
  if (payloadType) {
    return t("cases.clusterDetail.eventSummaryNote", { type: payloadType });
  }
  return eventKindLabel(event.kind);
}

interface ParsedBriefCard {
  brief_id: string | null;
  run_id: string | null;
  track: string;
  title: string;
  summary: string;
  affected_pv: number | null;
  source: string | null;
  problem_patterns: string[];
  recommended_actions: string[];
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
}

function parseBriefPayload(event: CaseHistoryEvent): ParsedBriefCard | null {
  if (event.kind !== "brief") return null;
  const payload =
    event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
      ? (event.payload as Record<string, unknown>)
      : {};
  const detail =
    payload.detail && typeof payload.detail === "object" && !Array.isArray(payload.detail)
      ? (payload.detail as Record<string, unknown>)
      : {};
  const trackRaw =
    typeof payload.track === "string"
      ? payload.track
      : typeof detail.track === "string"
        ? detail.track
        : "model";
  const track = trackRaw === "engineering" || trackRaw === "rules" ? trackRaw : "model";
  const title =
    typeof payload.title === "string"
      ? payload.title
      : typeof detail.title === "string"
        ? detail.title
        : cluster.value?.title ?? "";
  const summary =
    typeof payload.summary === "string"
      ? payload.summary
      : typeof detail.summary === "string"
        ? detail.summary
        : "";
  const affectedPv =
    typeof payload.affected_pv === "number"
      ? payload.affected_pv
      : typeof detail.affected_pv === "number"
        ? detail.affected_pv
        : null;
  const source =
    typeof payload.source === "string"
      ? payload.source
      : typeof detail.source === "string"
        ? detail.source
        : null;
  const problemPatterns = asStringList(
    Array.isArray(payload.problem_patterns) ? payload.problem_patterns : detail.problem_patterns,
  );
  const recommendedActions = asStringList(
    Array.isArray(payload.recommended_actions)
      ? payload.recommended_actions
      : detail.recommended_actions,
  );
  return {
    brief_id:
      typeof payload.brief_id === "string"
        ? payload.brief_id
        : typeof detail.brief_id === "string"
          ? detail.brief_id
          : null,
    run_id:
      typeof payload.run_id === "string"
        ? payload.run_id
        : typeof detail.run_id === "string"
          ? detail.run_id
          : null,
    track,
    title,
    summary,
    affected_pv: affectedPv,
    source,
    problem_patterns: problemPatterns,
    recommended_actions: recommendedActions,
  };
}

function briefTrackLabel(track: string): string {
  const key = `cases.clusterDetail.briefTracks.${track}`;
  const translated = t(key);
  return translated === key ? track : translated;
}

function briefSourceLabel(source: string | null): string {
  if (source === "llm") return t("cases.clusterDetail.briefCard.sourceLlm");
  return t("cases.clusterDetail.briefCard.sourceHeuristic");
}

const syncedAutopilotBrief = computed<ParsedBriefCard | null>(() => {
  const fromRouting = routing.value?.autopilot_brief;
  if (fromRouting && (fromRouting.title || fromRouting.summary || fromRouting.recommended_actions?.length)) {
    return {
      brief_id: fromRouting.brief_id ?? null,
      run_id: fromRouting.run_id ?? null,
      track:
        fromRouting.track === "engineering" || fromRouting.track === "rules"
          ? fromRouting.track
          : "model",
      title: fromRouting.title ?? cluster.value?.title ?? "",
      summary: fromRouting.summary ?? "",
      affected_pv: typeof fromRouting.affected_pv === "number" ? fromRouting.affected_pv : null,
      source: fromRouting.source ?? null,
      problem_patterns: asStringList(fromRouting.problem_patterns),
      recommended_actions: asStringList(fromRouting.recommended_actions),
    };
  }
  const latestBriefEvent = events.value.find((ev) => ev.kind === "brief");
  return latestBriefEvent ? parseBriefPayload(latestBriefEvent) : null;
});

/* Owner options */
const ownerOptions = ref<Array<{ id: string; label: string }>>([]);
const ownerLoadFailed = ref(false);

async function loadOwnerOptions() {
  if (!cluster.value?.project_id) return;
  ownerLoadFailed.value = false;
  const map = new Map<string, string>();
  const add = (id: string, label: string) => {
    if (!id) return;
    if (!map.has(id)) map.set(id, label || id);
  };
  let failed = false;
  try {
    const projectMembers = await platformApi.listProjectMembers(cluster.value.project_id);
    for (const member of projectMembers) {
      add(member.user_id, `${member.name || member.user_id} (${member.email})`);
    }
  } catch {
    failed = true;
  }
  if (auth.role === "owner" || auth.role === "admin") {
    try {
      const tenantMembers = await platformApi.listMembers();
      for (const member of tenantMembers) {
        add(member.user_id, `${member.name || member.user_id} (${member.email})`);
      }
    } catch {
      // Tenant member list requires admin; project members still remain available.
    }
  }
  ownerOptions.value = [...map.entries()].map(([id, label]) => ({ id, label }));
  ownerLoadFailed.value = failed;
}

function ownerLabel(id: unknown): string {
  if (typeof id !== "string" || !id) return t("cases.governance.attribution.ownerUnassigned");
  return ownerOptions.value.find((entry) => entry.id === id)?.label ?? id;
}

/* Attribution HITL */
const confirmAttributionVisible = ref(false);
const attributionEditVisible = ref(false);
const attributionSubmitting = ref(false);
const attributionError = ref("");
const attributionNote = ref("");
const attributionForm = reactive({
  root_cause_category: "",
  severity: "medium",
  root_cause_summary: "",
  recommendation: "",
  assignee_id: "",
  note: "",
});

function openConfirmAttribution() {
  if (!cluster.value?.root_cause_category) {
    ElMessage.warning(t("cases.governance.attribution.categoryRequired"));
    return;
  }
  attributionNote.value = "";
  attributionError.value = "";
  confirmAttributionVisible.value = true;
}

function openEditAttribution() {
  if (!cluster.value) return;
  attributionForm.root_cause_category = cluster.value.root_cause_category ?? "";
  attributionForm.severity = cluster.value.severity ?? "medium";
  attributionForm.root_cause_summary = cluster.value.root_cause_summary ?? "";
  attributionForm.recommendation = cluster.value.recommendation ?? "";
  attributionForm.assignee_id = cluster.value.assignee_id ?? "";
  attributionForm.note = "";
  attributionError.value = "";
  attributionEditVisible.value = true;
  void loadOwnerOptions();
}

async function submitConfirmAttribution() {
  if (!cluster.value) return;
  attributionSubmitting.value = true;
  attributionError.value = "";
  try {
    await casesApi.confirmClusterAttribution(clusterId.value, {
      ...(attributionNote.value.trim() ? { note: attributionNote.value.trim() } : {}),
    });
    confirmAttributionVisible.value = false;
    ElMessage.success(t("cases.governance.attribution.doneConfirm"));
    await loadAll();
  } catch {
    attributionError.value = t("cases.governance.attribution.failed");
  } finally {
    attributionSubmitting.value = false;
  }
}

async function submitOverrideAttribution() {
  if (!cluster.value) return;
  attributionError.value = "";
  if (!attributionForm.root_cause_category) {
    attributionError.value = t("cases.governance.attribution.categoryRequired");
    return;
  }
  if (!attributionForm.root_cause_summary.trim()) {
    attributionError.value = t("cases.governance.attribution.summaryRequired");
    return;
  }
  attributionSubmitting.value = true;
  try {
    await casesApi.confirmClusterAttribution(clusterId.value, {
      root_cause_category: attributionForm.root_cause_category as CaseCluster["root_cause_category"],
      severity: attributionForm.severity as CaseCluster["severity"],
      root_cause_summary: attributionForm.root_cause_summary.trim(),
      recommendation: attributionForm.recommendation.trim() || null,
      assignee_id: attributionForm.assignee_id || null,
      ...(attributionForm.note.trim() ? { note: attributionForm.note.trim() } : {}),
    });
    attributionEditVisible.value = false;
    ElMessage.success(t("cases.governance.attribution.doneOverride"));
    await loadAll();
  } catch {
    attributionError.value = t("cases.governance.attribution.failed");
  } finally {
    attributionSubmitting.value = false;
  }
}

/* Routing, tickets, exports */
const routing = ref<ClusterRoutingResult | null>(null);
const routingLoading = ref(false);
const ticketDialogVisible = ref(false);
const ticketSubmitting = ref(false);
const ticketError = ref("");
const ticketForm = reactive({
  title: "",
  assignee_id: "",
  note: "",
  persist_query_set: false,
  query_set_name: "",
});
const ticketEditVisible = ref(false);
const ticketEditSubmitting = ref(false);
const ticketEditError = ref("");
const activeTicket = ref<ActionTicket | null>(null);
const ticketEditForm = reactive({
  status: "open",
  assignee_id: "",
  external_ref: "",
});
const exportBusy = ref(false);

function localTrack(category: unknown): DispositionTrack {
  switch (category) {
    case "synonym":
    case "tokenization":
      return "rules";
    case "ranking":
    case "recall":
      return "model";
    case "data":
    case "frontend":
    case "other":
      return "data_engineering";
    default:
      return "pending";
  }
}

const effectiveTrack = computed<DispositionTrack>(() => {
  const remote = routing.value?.routing?.track;
  if (remote) return remote;
  return localTrack(cluster.value?.root_cause_category);
});

const tickets = computed<ActionTicket[]>(() => {
  const list = routing.value?.tickets;
  return Array.isArray(list) ? list : [];
});

const modelBrief = computed(() => routing.value?.model_brief ?? null);
const dataBrief = computed(() => routing.value?.data_brief ?? null);
const aiAnswerBrief = computed(
  () => (routing.value as (typeof routing.value & { ai_answer_brief?: { track: string; root_cause_category: string; evidence_queries: string[]; suggested_action: string; prompt_revision_diff?: { before: string; after: string } | null; sandbox_path: string } | null }) | null)?.ai_answer_brief ?? null,
);

async function loadRouting() {
  if (!cluster.value?.cluster_id) return;
  routingLoading.value = true;
  try {
    const result = await casesApi.getClusterRouting(clusterId.value);
    if (result && typeof result === "object" && result.routing && typeof result.routing.track === "string") {
      routing.value = result;
    }
  } catch {
    // Routing is best-effort; local root-cause mapping remains available.
  } finally {
    routingLoading.value = false;
  }
}

function trackLabel(track: DispositionTrack | string | null | undefined): string {
  const value = String(track ?? "pending");
  if (value === "convergence" || value === "verification") {
    return t(`ux.cases.tracks.${value}`);
  }
  return t(`cases.governance.routing.tracks.${value}`);
}

function ticketKindLabel(kind: unknown): string {
  if (kind === "model_optimization") return t("cases.governance.routing.ticketKindModel");
  if (kind === "data_engineering") return t("cases.governance.routing.ticketKindData");
  return String(kind ?? "—");
}

function ticketStatusLabel(status: unknown): string {
  if (typeof status !== "string") return "—";
  const key = `cases.governance.routing.ticketStatus.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function ticketStatusTone(status: unknown): StatusTone {
  if (status === "open") return "warning";
  if (status === "in_progress") return "info";
  if (status === "resolved" || status === "closed") return "success";
  return "neutral";
}

function openTicketDialog() {
  ticketError.value = "";
  ticketForm.title =
    effectiveTrack.value === "model"
      ? t("cases.governance.routing.createTicket")
      : t("cases.governance.routing.createDataTicket");
  ticketForm.assignee_id = cluster.value?.assignee_id ?? "";
  ticketForm.note = "";
  ticketForm.persist_query_set = effectiveTrack.value === "model";
  ticketForm.query_set_name = "";
  ticketDialogVisible.value = true;
  void loadOwnerOptions();
}

async function submitTicket() {
  if (!cluster.value) return;
  ticketSubmitting.value = true;
  ticketError.value = "";
  try {
    const result = await casesApi.createClusterTicket(clusterId.value, {
      project_id: cluster.value.project_id,
      kind: effectiveTrack.value === "model" ? "model_optimization" : "data_engineering",
      title: ticketForm.title.trim() || undefined,
      ...(ticketForm.assignee_id ? { assignee_id: ticketForm.assignee_id } : {}),
      ...(ticketForm.note.trim() ? { note: ticketForm.note.trim() } : {}),
      persist_query_set: ticketForm.persist_query_set,
      ...(ticketForm.query_set_name.trim() ? { query_set_name: ticketForm.query_set_name.trim() } : {}),
    });
    if (result?.routing) routing.value = result.routing;
    ticketDialogVisible.value = false;
    ElMessage.success(
      result.webhook?.scheduled
        ? t("cases.governance.routing.ticketDoneWebhook")
        : t("cases.governance.routing.ticketDone"),
    );
    await loadEvents();
    await loadRouting();
  } catch {
    ticketError.value = t("cases.governance.routing.ticketFailed");
  } finally {
    ticketSubmitting.value = false;
  }
}

function openTicketEdit(ticket: ActionTicket) {
  activeTicket.value = ticket;
  ticketEditForm.status = ticket.status;
  ticketEditForm.assignee_id = ticket.assignee_id ?? "";
  ticketEditForm.external_ref = ticket.external_ref ?? "";
  ticketEditError.value = "";
  ticketEditVisible.value = true;
  void loadOwnerOptions();
}

async function submitTicketEdit() {
  if (!activeTicket.value) return;
  ticketEditSubmitting.value = true;
  ticketEditError.value = "";
  try {
    await casesApi.updateActionTicket(activeTicket.value.id, {
      status: ticketEditForm.status as ActionTicket["status"],
      assignee_id: ticketEditForm.assignee_id || null,
      external_ref: ticketEditForm.external_ref.trim() || null,
    });
    ticketEditVisible.value = false;
    ElMessage.success(t("cases.governance.routing.ticketUpdated"));
    await loadEvents();
    await loadRouting();
  } catch {
    ticketEditError.value = t("cases.governance.routing.ticketUpdateFailed");
  } finally {
    ticketEditSubmitting.value = false;
  }
}

async function saveQuerySet() {
  if (!cluster.value) return;
  try {
    const result = await casesApi.createClusterQuerySet(clusterId.value, {
      project_id: cluster.value.project_id,
      name: `${cluster.value.title} · QuerySet`,
    });
    ElMessage.success(
      t("cases.governance.routing.querySetSaved", {
        name: result.name,
        count: result.item_count,
      }),
    );
    await loadEvents();
    await loadRouting();
  } catch {
    ElMessage.error(t("cases.governance.routing.querySetFailed"));
  }
}

async function exportSamples(format: "jsonl" | "csv") {
  if (!cluster.value) return;
  exportBusy.value = true;
  try {
    const result = await casesApi.exportClusterSamples(clusterId.value, {
      format,
      project_id: cluster.value.project_id,
    });
    downloadTextFile(
      result.filename,
      result.content,
      format === "csv" ? "text/csv;charset=utf-8" : "application/x-ndjson;charset=utf-8",
    );
    ElMessage.success(t("cases.governance.routing.exportDone", { filename: result.filename }));
  } catch {
    ElMessage.error(t("cases.governance.routing.exportFailed"));
  } finally {
    exportBusy.value = false;
  }
}

async function exportBriefMarkdown() {
  if (!cluster.value) return;
  exportBusy.value = true;
  try {
    const result = await casesApi.exportClusterBrief(clusterId.value, {
      format: "markdown",
      project_id: cluster.value.project_id,
    });
    downloadTextFile(result.filename, result.content, "text/markdown;charset=utf-8");
    ElMessage.success(t("cases.governance.routing.exportDone", { filename: result.filename }));
  } catch {
    ElMessage.error(t("cases.governance.routing.exportFailed"));
  } finally {
    exportBusy.value = false;
  }
}

/* Verification */
const verification = ref<ClusterVerificationSummary | null>(null);
const verificationLoading = ref(false);
const verificationError = ref("");
const serpSample = ref<ClusterSerpSample | null>(null);
const serpLoading = ref(false);
const serpError = ref("");
const closureDialogVisible = ref(false);
const closureNote = ref("");
const closureSubmitting = ref(false);
const closureError = ref("");
const showVerificationPanel = computed(() =>
  Boolean(cluster.value && ["fixing", "verified", "closed"].includes(cluster.value.status)),
);

function validVerification(value: unknown): value is ClusterVerificationSummary {
  return Boolean(
    value &&
      typeof value === "object" &&
      "metrics" in (value as Record<string, unknown>) &&
      Array.isArray((value as Record<string, unknown>).trend),
  );
}

function validSerpSample(value: unknown): value is ClusterSerpSample {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof (value as Record<string, unknown>).query === "string" &&
      Array.isArray((value as Record<string, unknown>).snapshot_items),
  );
}

async function loadVerification() {
  if (!cluster.value || !showVerificationPanel.value) {
    verification.value = null;
    return;
  }
  verificationLoading.value = true;
  verificationError.value = "";
  try {
    const result = await casesApi.getClusterVerification(clusterId.value, {
      days: days.value,
    });
    if (validVerification(result)) {
      verification.value = result;
      serpSample.value = result.latest_serp_sample ?? null;
    } else {
      verification.value = null;
    }
  } catch {
    verificationError.value = t("cases.clusterDetail.loadFailed");
    verification.value = null;
  } finally {
    verificationLoading.value = false;
  }
  if (
    showVerificationPanel.value &&
    cluster.value.status !== "closed" &&
    verification.value &&
    !verification.value.latest_serp_sample
  ) {
    void refreshSerp(true);
  }
}

watch(days, () => {
  if (!clusterId.value) return;
  void reloadForWindow();
});

async function reloadForWindow() {
  if (!clusterId.value) return;
  actionError.value = "";
  const verificationTask = showVerificationPanel.value
    ? loadVerification()
    : Promise.resolve();
  const relationTask = loadRelation();
  try {
    const fetched = await fetchCluster();
    if (
      fetched &&
      typeof fetched === "object" &&
      "cluster_id" in fetched &&
      typeof fetched.cluster_id === "string"
    ) {
      cluster.value = fetched;
    }
  } catch {
    // Keep the currently displayed cluster data if the window refresh fails.
  }
  await Promise.all([relationTask, verificationTask]);
}

async function refreshSerp(silent = false) {
  if (!cluster.value) return;
  serpLoading.value = true;
  serpError.value = "";
  try {
    const result = await casesApi.sampleClusterSerp(clusterId.value, {});
    if (validSerpSample(result)) {
      serpSample.value = result;
    }
    if (!silent && serpSample.value) void loadEvents();
  } catch (error) {
    if (silent) {
      serpError.value = t("cases.governance.verification.serpUnavailable");
    } else {
      const code =
        error && typeof error === "object" && "code" in error
          ? String((error as { code?: unknown }).code)
          : "";
      serpError.value =
        code === "auto_diagnosis_unavailable"
          ? t("cases.governance.verification.serpUnavailable")
          : t("cases.governance.verification.serpFailed");
    }
  } finally {
    serpLoading.value = false;
  }
}

function openClosureDialog() {
  closureNote.value = "";
  closureError.value = "";
  closureDialogVisible.value = true;
}

async function submitClosure() {
  if (!cluster.value) return;
  closureSubmitting.value = true;
  closureError.value = "";
  try {
    const result = await casesApi.confirmClusterClosure(clusterId.value, {
      ...(closureNote.value.trim() ? { note: closureNote.value.trim() } : {}),
    });
    if (result?.cluster) cluster.value = result.cluster;
    closureDialogVisible.value = false;
    ElMessage.success(t("cases.governance.verification.closureDone"));
    await loadAll();
  } catch {
    closureError.value = t("cases.governance.verification.closureFailed");
  } finally {
    closureSubmitting.value = false;
  }
}

function serpConnectorLabel(): string {
  const connector = serpSample.value?.connector;
  if (!connector) return "—";
  return [connector.name, connector.type].filter(Boolean).join(" · ") || "—";
}

function linkedRulesetStatus(): string {
  const status = verification.value?.linked?.links?.ruleset_status;
  return status ? t("cases.governance.verification.rulesetStatus", { status }) : "";
}

function linkedExperimentStatus(): string {
  const status = verification.value?.linked?.links?.experiment_status;
  return status ? t("cases.governance.verification.experimentStatus", { status }) : "";
}

/* Existing flows */
async function loadEvents() {
  try {
    events.value = await casesApi.listClusterEvents(clusterId.value);
  } catch {
    events.value = [];
  }
}

async function loadRelation() {
  try {
    const page = await uxCasesApi.listCases({
      cluster_id: clusterId.value,
      days: days.value,
      limit: 200,
    });
    members.value = page.items ?? [];
  } catch {
    members.value = [];
  }
}

async function loadAll() {
  loading.value = true;
  loadError.value = "";
  actionError.value = "";
  try {
    cluster.value = await fetchCluster();
    await Promise.all([loadRelation(), loadEvents()]);
  } catch {
    loadError.value = t("cases.clusterDetail.loadFailed");
  } finally {
    loading.value = false;
  }
  if (cluster.value) {
    void loadOwnerOptions();
    void loadRouting();
    void loadVerification();
  }
}

async function runAttribution() {
  attributing.value = true;
  actionError.value = "";
  try {
    const response = await casesApi.attributeCluster(clusterId.value);
    let updated =
      response && typeof response === "object" && "cluster_id" in response
        ? (response as UxCaseCluster)
        : await fetchCluster();
    try {
      const fetched = await fetchCluster();
      if (fetched.root_cause_category || !updated.root_cause_category) updated = fetched;
    } catch {
      // Keep the attribution mutation response when refresh fails.
    }
    for (let attempt = 0; attempt < 3 && !updated.root_cause_category; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      const fetched = await fetchCluster();
      if (fetched.root_cause_category) {
        updated = fetched;
        break;
      }
    }
    cluster.value = updated;
    await loadEvents();
    void loadRouting();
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
      cluster.value = updated as UxCaseCluster;
    } else {
      cluster.value = await fetchCluster();
    }
    statusDialogVisible.value = false;
    await loadEvents();
    void loadVerification();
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

function onMemberSelection(rows: UxCaseItem[]) {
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

async function openMemberDetail(row: UxCaseItem, _column?: unknown, event?: MouseEvent) {
  const target = event?.target as HTMLElement | null;
  if (target?.closest("input,button,a,.el-checkbox")) return;
  if (!row?.id) return;
  activeMember.value = row;
  activeMemberError.value = "";
  memberDetailVisible.value = true;
  activeMemberLoading.value = true;
  try {
    activeMember.value = await uxCasesApi.getCase(row.id, detailQuery());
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

function formatTicketQuerySet(ticket: ActionTicket): string {
  if (!ticket.query_set_id) return "";
  return t("cases.governance.routing.ticketQuerySetBadge", { name: ticket.query_set_id });
}

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="cases-cluster-detail-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :breadcrumbs="breadcrumbs"
      :title="cluster?.title ?? t('cases.clusterDetail.title')"
      :subtitle="headerSubtitle"
      @navigate="router.push"
    >
      <template v-if="cluster" #meta>
        <div class="sl-inline sl-wrap">
          <StatusBadge :label="statusLabel(cluster.status)" :tone="statusTone(cluster.status)" />
          <StatusBadge
            v-if="stageText"
            :label="stageText"
            :tone="stageTone(stageInfo)"
            data-test="cluster-stage-badge"
          />
          <StatusBadge
            :label="severityLabel(cluster.severity)"
            :tone="cluster.severity === 'critical' || cluster.severity === 'high' ? 'danger' : 'warning'"
          />
          <code class="cluster-id-chip">{{ clusterId }}</code>
        </div>
      </template>
      <template #actions>
        <div class="sl-toolbar">
          <ElButton data-test="cluster-change-status" @click="openStatusDialog">
            {{ t("cases.clusterDetail.changeStatusAction") }}
          </ElButton>
          <ElTooltip :disabled="diagnosisAiEnabled" :content="diagnosisDisabledTooltip">
            <span>
              <ElButton
                :loading="attributing"
                :disabled="!diagnosisAiEnabled"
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
            </span>
          </ElTooltip>
          <ElButton
            :title="t('cases.clusterDetail.evalHint')"
            data-test="cluster-create-eval"
            @click="createEvalRound"
          >
            {{ t("cases.clusterDetail.evalAction") }}
          </ElButton>
        </div>
      </template>
    </PageHeader>
    <AiCapabilityNotice
      v-if="!diagnosisAiEnabled"
      capability="diagnosis"
      :master-disabled="masterAiDisabled"
    />

    <FilterBar class="detail-window-bar" data-test="cluster-detail-window-bar">
      <span class="sl-field__label">{{ t("ux.cases.detail.windowLabel") }}</span>
      <TimeRangeFilter
        :model-value="days"
        :presets="windowPresets"
        :format-preset="presetLabel"
        :format-window="windowLabel"
        :aria-label="t('ux.cases.detail.windowAria')"
        size="sm"
        test-id="cluster-detail-window"
        @update:model-value="setDays"
      />
    </FilterBar>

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
        <div
          class="cluster-kpi-clickable"
          role="button"
          tabindex="0"
          data-test="cluster-kpi-cases"
          @click="scrollToMembers"
          @keyup.enter="scrollToMembers"
          @keydown.space.prevent
          @keyup.space="scrollToMembers"
        >
          <MetricTile
            class="cluster-kpi-clickable__tile"
            :label="t('ux.cases.detail.kpiCases')"
            :value="cluster.case_count ?? 0"
            :hint="t('ux.cases.detail.casesHint')"
            tone="accent"
          >
            <template #footer>
              <span
                class="cluster-kpi-clickable__cta"
                data-test="cluster-kpi-view-members"
              >
                {{ t("ux.cases.detail.viewMembers") }}
              </span>
            </template>
          </MetricTile>
        </div>
        <MetricTile
          :label="t('ux.cases.detail.kpiPv')"
          :value="formatPv(displayPvValue)"
          :window-label="
            displayPvSource === 'stored' ? t('uxStandards.cases.snapshotBadge') : undefined
          "
          :hint="
            displayPvSource === 'stored'
              ? t('ux.cases.clusters.pvFallbackHint')
              : undefined
          "
          tone="warning"
          data-test="cluster-kpi-pv"
        />
        <MetricTile
          :label="t('ux.cases.detail.kpiConfidence')"
          :value="typeof cluster.confidence === 'number' ? `${Math.round(cluster.confidence)}%` : '—'"
          :hint="confidenceModelHint"
          tone="success"
          data-test="cluster-kpi-confidence"
        />
        <MetricTile
          :label="t('ux.cases.detail.kpiLinkedVersion')"
          :value="cluster.linked_ruleset_version ?? t('ux.cases.detail.notLinked')"
          tone="info"
          data-test="cluster-kpi-version"
        />
      </div>

      <ElTabs v-model="activeTab" data-test="cluster-detail-tabs">
        <ElTabPane name="overview">
          <template #label>
            <span data-test="cluster-tab-overview">{{ t("ux.cases.detail.tabs.overview") }}</span>
          </template>
          <div class="sl-stack">
      <section class="cluster-aggregates sl-stack" data-test="cluster-aggregate-metrics">
        <div class="agg-panel sl-stack" data-test="cluster-online-aggregate">
          <div class="sl-inline sl-wrap st-1">
            <h2 class="agg-panel__title">{{ t("ux.cases.detail.aggregateOnlineTitle") }}</h2>
          </div>
          <div v-if="onlineAggregate?.known" class="agg-grid">
            <div class="agg-metric">
              <span class="sl-field__label">{{ t("ux.cases.detail.onlinePv") }}</span>
              <strong data-test="cluster-online-pv">{{ formatPv(onlineAggregate.pv) }}</strong>
            </div>
            <div class="agg-metric">
              <span class="sl-field__label">{{ t("ux.cases.detail.weightedCtr") }}</span>
              <strong data-test="cluster-online-ctr">{{ formatPercent(onlineAggregate.ctr) }}</strong>
            </div>
            <div class="agg-metric">
              <span class="sl-field__label">{{ t("ux.cases.detail.weightedCvr") }}</span>
              <strong data-test="cluster-online-cvr">{{ formatPercent(onlineAggregate.cvr) }}</strong>
            </div>
            <div class="agg-metric">
              <span class="sl-field__label">{{ t("ux.cases.detail.weightedZero") }}</span>
              <strong data-test="cluster-online-zero">{{ formatPercent(onlineAggregate.zero_result_rate) }}</strong>
            </div>
          </div>
          <p
            v-else
            class="sl-field__hint"
            data-test="cluster-online-aggregate-unknown"
          >
            {{ t("ux.cases.detail.aggregateUnknown") }}
          </p>
        </div>

        <div class="agg-panel sl-stack" data-test="cluster-offline-aggregate">
          <div class="sl-inline sl-wrap st-1">
            <h2 class="agg-panel__title">{{ t("ux.cases.detail.aggregateOfflineTitle") }}</h2>
            <StatusBadge
              :label="
                offlineAggregate?.known
                  ? t('ux.cases.common.known')
                  : t('ux.cases.common.unknown')
              "
              :tone="offlineAggregate?.known ? 'success' : 'neutral'"
            />
          </div>
          <div v-if="offlineAggregate?.known" class="agg-grid">
            <div class="agg-metric">
              <span class="sl-field__label">{{ t("ux.cases.detail.avgNdcg") }}</span>
              <strong data-test="cluster-offline-ndcg">{{ formatScore(offlineAggregate.avg_ndcg) }}</strong>
            </div>
            <div class="agg-metric">
              <span class="sl-field__label">{{ t("ux.cases.detail.avgRelevance") }}</span>
              <strong data-test="cluster-offline-relevance">{{ formatScore(offlineAggregate.avg_relevance_score) }}</strong>
            </div>
            <div class="agg-metric">
              <span class="sl-field__label">{{ t("ux.cases.detail.lowScoreRate") }}</span>
              <strong data-test="cluster-offline-low-rate">{{ formatPercent(offlineAggregate.low_score_rate) }}</strong>
            </div>
            <div class="agg-metric">
              <span class="sl-field__label">{{ t("ux.cases.detail.lowScoreCount") }}</span>
              <strong data-test="cluster-offline-low-count">{{ offlineAggregate.low_score_count }}</strong>
            </div>
          </div>
          <p
            v-else
            class="sl-field__hint"
            data-test="cluster-offline-aggregate-unknown"
          >
            {{ t("ux.cases.detail.aggregateUnknown") }}
          </p>
        </div>
      </section>

      <section class="sl-card sl-stack" data-test="cluster-occupying-items">
        <div class="sl-inline sl-wrap st-1">
          <h2 class="agg-panel__title">{{ t("ux.cases.detail.occupyingTitle") }}</h2>
          <span class="sl-field__hint" data-test="cluster-occupying-hint">{{ occupyingHint }}</span>
        </div>
        <ElTable
          v-if="occupyingItems.length > 0"
          :data="occupyingItems"
          size="small"
          data-test="cluster-occupying-table"
        >
          <ElTableColumn
            prop="item_id"
            :label="t('ux.cases.detail.occupyingColItem')"
            min-width="120"
          />
          <ElTableColumn
            prop="query"
            :label="t('ux.cases.detail.occupyingColQuery')"
            min-width="140"
          />
          <ElTableColumn :label="t('ux.cases.detail.occupyingColImpressions')" min-width="110">
            <template #default="{ row }">{{ formatPv(row.viewable_impressions) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.cases.detail.occupyingColClicks')" min-width="80">
            <template #default="{ row }">{{ formatPv(row.clicks) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.cases.detail.occupyingColCtr')" min-width="90">
            <template #default="{ row }">{{ formatPercent(row.ctr) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.cases.detail.occupyingColRank')" min-width="90">
            <template #default="{ row }">{{ formatAvgRank(row.avg_rank) }}</template>
          </ElTableColumn>
        </ElTable>
        <p v-else class="sl-field__hint" data-test="cluster-occupying-empty">
          {{
            occupyingItemsKnown
              ? t("ux.cases.detail.occupyingNone")
              : t("ux.cases.detail.occupyingUnknown")
          }}
        </p>
      </section>

      <AiInsightCard
        :title="t('cases.clusterDetail.attributionTitle')"
        :summary="attributionSummary"
        :recommended-actions="attributionActions"
        :source="attributionSource"
        :loading="attributing"
        data-test="cluster-attribution-card"
      >
        <div
          class="sl-inline sl-wrap st-2"
          data-test="cluster-attribution-meta"
        >
          <span class="sl-field__hint">{{ attributionMetaLabel }}</span>
          <span v-if="stageText" class="sl-field__hint">
            {{ trackLabel(stageInfo?.track) }} · {{ stageText }}
          </span>
        </div>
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
            <StatusBadge
              :label="`${t('cases.governance.attribution.severityLabel')}: ${severityLabel(cluster.severity)}`"
              tone="warning"
            />
            <StatusBadge
              v-if="humanAttributionType === 'override'"
              :label="t('cases.governance.attribution.overriddenBadge')"
              tone="success"
            />
            <StatusBadge
              v-else-if="humanAttributionType === 'confirmed'"
              :label="t('cases.governance.attribution.confirmedBadge')"
              tone="success"
            />
            <StatusBadge
              v-else
              :label="t('cases.governance.attribution.pendingBadge')"
              tone="info"
            />
            <span class="sl-field__hint">
              {{ t("cases.governance.attribution.ownerLabel") }}: {{ ownerLabel(cluster.assignee_id) }}
            </span>
            <span v-if="cluster.linked_experiment_id" class="sl-field__hint">
              {{ t("cases.clusterDetail.linkedExperiment") }}: {{ cluster.linked_experiment_id }}
            </span>
          </div>
          <div
            v-if="humanAttribution"
            class="sl-stack st-3"
            data-test="cluster-attribution-human"
          >
            <span class="sl-field__label">
              {{ t("cases.governance.attribution.humanRecord") }}
            </span>
            <span class="sl-field__hint">
              {{
                t("cases.governance.attribution.changedFields", {
                  fields:
                    humanAttribution.evidence &&
                    typeof humanAttribution.evidence === "object" &&
                    Array.isArray((humanAttribution.evidence as Record<string, unknown>).changed_fields)
                      ? ((humanAttribution.evidence as Record<string, unknown>).changed_fields as string[])
                          .map((field) => attributionFieldLabel(field))
                          .join(", ") || "—"
                      : "—",
                })
              }}
            </span>
          </div>
          <div class="sl-stack st-3" data-test="cluster-attribution-ai-original">
            <span class="sl-field__label">{{ t("cases.governance.attribution.aiOriginal") }}</span>
            <span v-if="aiAttribution" class="sl-field__hint">
              {{ rootCauseLabel(aiAttribution.category) }} · {{ aiAttribution.hypothesis }}
            </span>
            <span v-else class="sl-field__hint">
              {{ t("cases.governance.attribution.aiNone") }}
            </span>
          </div>
          <div class="sl-inline sl-wrap">
            <ElButton
              v-if="cluster.root_cause_category"
              size="small"
              data-test="cluster-confirm-attribution"
              @click="openConfirmAttribution"
            >
              {{ t("cases.governance.attribution.confirmAction") }}
            </ElButton>
            <ElButton
              size="small"
              data-test="cluster-edit-attribution"
              @click="openEditAttribution"
            >
              {{ t("cases.governance.attribution.editAction") }}
            </ElButton>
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
        </div>
      </AiInsightCard>
          </div>
        </ElTabPane>

        <ElTabPane name="samples">
          <template #label>
            <span data-test="cluster-tab-samples">{{ t("ux.cases.detail.tabs.samples") }}</span>
          </template>
          <div class="sl-stack">
      <SimilarBadcaseDiscovery
        :cluster-id="clusterId"
        :project-id="cluster.project_id"
        :days="days"
        test-id="cluster-discover-similar"
        @created="onExpandedCreated"
      />

      <section
        ref="membersSectionRef"
        class="sl-card sl-stack cluster-members-section"
        :class="{ 'cluster-members-section--highlight': membersHighlighted }"
        data-test="cluster-members-section"
      >
        <div class="sl-inline cluster-section-head">
          <div class="sl-stack st-4">
            <h2 class="sl-card__title">{{ t("ux.cases.detail.membersTitle") }}</h2>
          </div>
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
        <div class="cases-table-scroll">
          <ElTable class="sl-w-full"
            ref="memberTableRef"
            :data="members"
            row-key="id"
            :empty-text="t('cases.clusterDetail.membersEmpty')"
            data-test="cluster-members-table"
            @selection-change="onMemberSelection"
            @row-click="openMemberDetail"
          >
            <ElTableColumn type="selection" width="48" />
            <ElTableColumn :label="t('ux.cases.detail.colQuery')" prop="query" min-width="200" />
            <ElTableColumn :label="t('cases.clusterDetail.colStatus')" width="104">
              <template #default="{ row }">
                <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('cases.clusterDetail.colSeverity')" width="96">
              <template #default="{ row }">{{ severityLabel(row.severity) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('cases.clusterDetail.colSignal')" width="100">
              <template #default="{ row }">{{ signalLabel(row.signal_type) }}</template>
            </ElTableColumn>
            <ElTableColumn
              :label="t('ux.cases.detail.colPv')"
              width="132"
            >
              <template #default="{ row }">
                <div class="sl-inline st-5">
                  <strong>{{ formatPv(memberPv(row as UxCaseItem)) }}</strong>
                  <span
                    v-if="row.pv_source !== 'live'"
                    class="sl-window-badge sl-window-badge--snapshot"
                  >
                    {{ pvSourceLabel(t, row.pv_source) }}
                  </span>
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.cases.detail.colOffline')" width="190">
              <template #default="{ row }">
                <span class="sl-field__hint">{{ memberOfflineText(row as UxCaseItem) }}</span>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('cases.clusterDetail.colUpdatedAt')" width="166">
              <template #default="{ row }">{{ formatTime(row.updated_at) }}</template>
            </ElTableColumn>
          </ElTable>
        </div>
      </section>
          </div>
        </ElTabPane>

        <ElTabPane name="routing">
          <template #label>
            <span data-test="cluster-tab-routing">{{ t("ux.cases.detail.tabs.routing") }}</span>
          </template>
          <div class="sl-stack">
      <section
        v-if="clusterProvenanceView"
        class="sl-card sl-stack"
        data-test="cluster-provenance"
      >
        <h2 class="sl-card__title">{{ t("ux.cases.detail.provenanceTitle") }}</h2>
        <div class="cluster-provenance-grid">
          <div class="prov-block sl-stack" data-test="cluster-provenance-source">
            <span class="sl-field__label">{{ t("ux.cases.detail.provenanceSource") }}</span>
            <span class="sl-field__hint">
              {{ t("ux.cases.detail.sourceType", { type: clusterProvenanceView.sourceType }) }}
            </span>
            <RouterLink
              v-if="clusterProvenanceView.experiment"
              class="sl-link"
              :to="clusterProvenanceView.experiment.href"
              data-test="cluster-provenance-experiment"
            >
              {{
                t("ux.cases.detail.sourceExperiment", {
                  name:
                    clusterProvenanceView.experiment.name ??
                    clusterProvenanceView.experiment.experiment_id,
                  arm: armLabel(t, clusterProvenanceView.experiment.arm),
                })
              }}
            </RouterLink>
            <RouterLink
              v-else-if="clusterProvenanceView.round"
              class="sl-link"
              :to="clusterProvenanceView.round.href"
              data-test="cluster-provenance-round"
            >
              {{
                t("ux.cases.detail.sourceRound", {
                  name: clusterProvenanceView.round.name ?? clusterProvenanceView.round.round_id,
                })
              }}
            </RouterLink>
            <span v-else class="sl-field__hint">{{ t("ux.cases.detail.sourceCluster") }}</span>
          </div>
          <div class="prov-block sl-stack" data-test="cluster-provenance-pipeline">
            <span class="sl-field__label">{{ t("ux.cases.detail.provenancePipeline") }}</span>
            <RouterLink
              v-if="clusterProvenanceView.pipeline"
              class="sl-link"
              :to="clusterProvenanceView.pipeline.href"
            >
              {{
                t("ux.cases.detail.pipelineValue", {
                  name: clusterProvenanceView.pipeline.name ?? clusterProvenanceView.pipeline.slug ?? "default",
                  slug: clusterProvenanceView.pipeline.slug ?? "default",
                  version: clusterProvenanceView.pipeline.version ?? "—",
                })
              }}
            </RouterLink>
            <span v-else class="sl-field__hint">—</span>
          </div>
          <div class="prov-block sl-stack" data-test="cluster-provenance-ruleset">
            <span class="sl-field__label">{{ t("ux.cases.detail.provenanceRuleset") }}</span>
            <RouterLink
              v-if="clusterProvenanceView.ruleset"
              class="sl-link"
              :to="clusterProvenanceView.ruleset.href"
            >
              {{
                clusterProvenanceView.ruleset.name
                  ? t("ux.cases.detail.rulesetValue", {
                      name: clusterProvenanceView.ruleset.name,
                      version: clusterProvenanceView.ruleset.version,
                    })
                  : t("ux.cases.detail.rulesetFallback", {
                      version: clusterProvenanceView.ruleset.version,
                    })
              }}
            </RouterLink>
            <span v-else class="sl-field__hint">{{ t("ux.cases.detail.rulesetNone") }}</span>
          </div>
          <div class="prov-block sl-stack" data-test="cluster-provenance-disposition">
            <span class="sl-field__label">{{ t("ux.cases.detail.provenanceDisposition") }}</span>
            <div
              v-if="clusterProvenanceView.links.length > 0"
              class="sl-inline sl-wrap st-6"
            >
              <RouterLink
                v-for="(link, index) in clusterProvenanceView.links"
                :key="`${link.kind}-${link.target_id}-${index}`"
                class="sl-link"
                :to="link.to"
                :data-test="`cluster-provenance-link-${link.kind}`"
              >
                {{ link.label ?? link.target_id }}
              </RouterLink>
            </div>
            <span v-else class="sl-field__hint">{{ t("ux.cases.detail.noLinks") }}</span>
          </div>
        </div>
      </section>

      <section class="sl-card sl-stack" data-test="cluster-routing-panel">
        <div class="sl-inline sl-wrap st-1">
          <div class="sl-inline sl-wrap st-7">
            <h2 class="sl-card__title">{{ t("cases.governance.routing.title") }}</h2>
            <StatusBadge :label="trackLabel(effectiveTrack)" tone="accent" />
          </div>
          <span class="sl-field__hint">
            {{
              t(`cases.governance.routing.trackHints.${effectiveTrack}`)
            }}
          </span>
        </div>

        <div class="sl-inline sl-wrap">
          <ElButton
            type="primary"
            :loading="handoffLoading"
            data-test="cluster-handoff"
            @click="handoff"
          >
            {{
              handoffLoading
                ? t("cases.clusterDetail.handoffRunning")
                : effectiveTrack === "rules"
                  ? t("cases.clusterDetail.handoffAction")
                  : t("cases.governance.routing.handoffActionMitigation")
            }}
          </ElButton>
          <ElButton
            tag="router-link"
            size="small"
            :to="{ path: '/rules/sandbox', query: { cluster_id: clusterId } }"
            data-test="cluster-handoff-sandbox-link"
          >
            {{ t("cases.clusterDetail.handoffSandboxLink") }}
          </ElButton>
          <ElButton
            tag="router-link"
            size="small"
            :to="{ path: '/overview/autopilot', query: { cluster_id: clusterId } }"
            data-test="cluster-handoff-autopilot-link"
          >
            {{ t("cases.clusterDetail.handoffAutopilotLink") }}
          </ElButton>
        </div>

        <div
          v-if="syncedAutopilotBrief"
          class="brief-card brief-card--synced"
          data-test="cluster-routing-autopilot-brief"
        >
          <div class="brief-card__head">
            <div class="sl-inline sl-wrap">
              <strong>{{ t("cases.clusterDetail.briefCard.syncedFromAutopilot") }}</strong>
              <StatusBadge :label="briefTrackLabel(syncedAutopilotBrief.track)" tone="accent" />
              <StatusBadge
                v-if="syncedAutopilotBrief.source"
                :label="briefSourceLabel(syncedAutopilotBrief.source)"
                tone="info"
              />
            </div>
            <span v-if="syncedAutopilotBrief.affected_pv !== null" class="sl-field__hint">
              {{ t("cases.clusterDetail.briefCard.affectedPv", { pv: formatPv(syncedAutopilotBrief.affected_pv) }) }}
            </span>
          </div>
          <p v-if="syncedAutopilotBrief.title" class="brief-card__title">{{ syncedAutopilotBrief.title }}</p>
          <p v-if="syncedAutopilotBrief.summary" class="brief-card__summary">{{ syncedAutopilotBrief.summary }}</p>
          <div v-if="syncedAutopilotBrief.problem_patterns.length > 0" class="brief-card__section">
            <span class="sl-field__label">{{ t("cases.clusterDetail.briefCard.problemPatterns") }}</span>
            <ul class="brief-card__list">
              <li v-for="(item, idx) in syncedAutopilotBrief.problem_patterns" :key="idx">{{ item }}</li>
            </ul>
          </div>
          <div v-if="syncedAutopilotBrief.recommended_actions.length > 0" class="brief-card__section">
            <span class="sl-field__label">{{ t("cases.clusterDetail.briefCard.recommendedActions") }}</span>
            <ul class="brief-card__list">
              <li v-for="(item, idx) in syncedAutopilotBrief.recommended_actions" :key="idx">{{ item }}</li>
            </ul>
          </div>
        </div>

        <p
          v-if="effectiveTrack === 'pending'"
          class="sl-card__description"
          data-test="cluster-routing-pending"
        >
          {{ t("cases.governance.routing.pendingHint") }}
        </p>

        <template v-else-if="effectiveTrack === 'model'">
          <div class="sl-stack" data-test="cluster-model-brief">
            <div class="sl-inline sl-wrap">
              <strong>{{ t("cases.governance.routing.modelBriefTitle") }}</strong>
              <span v-if="modelBrief" class="sl-field__hint">
                {{ t("cases.governance.routing.expectedPv") }}: {{ formatPv(modelBrief.expected_pv) }}
              </span>
              <span v-if="modelBrief" class="sl-field__hint">
                {{ t("cases.governance.routing.sampleCount") }}: {{ modelBrief.sample_count }}
              </span>
            </div>
            <template v-if="modelBrief">
              <p class="sl-card__description">
                {{ t("cases.governance.routing.problemPattern") }}: {{ modelBrief.problem_pattern }}
              </p>
              <div class="sl-stack st-3">
                <span class="sl-field__label">{{ t("cases.governance.routing.representativeQueries") }}</span>
                <div class="sl-inline sl-wrap">
                  <span
                    v-for="rep in modelBrief.representative_queries"
                    :key="rep.case_id"
                    class="sl-field__hint"
                  >
                    {{ rep.query }} (PV {{ formatPv(rep.affected_pv) }})
                  </span>
                </div>
              </div>
              <div class="sl-stack st-3">
                <span class="sl-field__label">{{ t("cases.governance.routing.samplePairs") }}</span>
                <div
                  v-for="pair in modelBrief.sample_pairs"
                  :key="pair.case_id"
                  class="sl-stack st-4"
                >
                  <strong>{{ pair.query }}</strong>
                  <span class="sl-field__hint">
                    {{
                      pair.label_source === "grade"
                        ? t("cases.governance.routing.labelSourceGrade")
                        : t("cases.governance.routing.labelSourceHeuristic")
                    }}
                  </span>
                  <div class="sl-inline sl-wrap">
                    <span class="sl-field__hint">{{ t("cases.governance.routing.positiveSamples") }}:</span>
                    <span
                      v-for="item in pair.positive"
                      :key="`pos-${item.item_id}`"
                      class="sl-field__hint"
                    >
                      {{ item.title }} (#{{ item.rank ?? "—" }})
                    </span>
                  </div>
                  <div class="sl-inline sl-wrap">
                    <span class="sl-field__hint">{{ t("cases.governance.routing.negativeSamples") }}:</span>
                    <span
                      v-for="item in pair.negative"
                      :key="`neg-${item.item_id}`"
                      class="sl-field__hint"
                    >
                      {{ item.title }} (#{{ item.rank ?? "—" }})
                    </span>
                  </div>
                </div>
              </div>
              <div class="sl-stack st-3">
                <span class="sl-field__label">{{ t("cases.governance.routing.featureEvidence") }}</span>
                <div
                  v-for="evidence in modelBrief.feature_evidence.slice(0, 10)"
                  :key="`${evidence.case_id}-${evidence.item_id}`"
                  class="sl-field__hint"
                >
                  {{ evidence.query }} · {{ evidence.title }} [{{ evidence.sample_kind }}] · rank
                  {{ evidence.rank ?? "—" }} · score {{ evidence.score ?? "—" }} · {{ evidence.category ?? "—" }}
                </div>
              </div>
            </template>
            <p v-else class="sl-card__description">
              {{ t("cases.governance.routing.noBriefData") }}
            </p>
            <div class="sl-inline sl-wrap">
              <ElButton
                size="small"
                :loading="exportBusy"
                data-test="cluster-export-samples-jsonl"
                @click="exportSamples('jsonl')"
              >
                {{ t("cases.governance.routing.exportSamplesJsonl") }}
              </ElButton>
              <ElButton
                size="small"
                :loading="exportBusy"
                data-test="cluster-export-samples-csv"
                @click="exportSamples('csv')"
              >
                {{ t("cases.governance.routing.exportSamplesCsv") }}
              </ElButton>
              <ElButton size="small" data-test="cluster-save-queryset" @click="saveQuerySet">
                {{ t("cases.governance.routing.saveQuerySet") }}
              </ElButton>
              <ElButton
                size="small"
                type="primary"
                data-test="cluster-create-ticket"
                @click="openTicketDialog"
              >
                {{ t("cases.governance.routing.createTicket") }}
              </ElButton>
            </div>
          </div>
        </template>

        <template v-else-if="effectiveTrack === 'data_engineering'">
          <div class="sl-stack" data-test="cluster-data-brief">
            <div class="sl-inline sl-wrap">
              <strong>{{ t("cases.governance.routing.dataBriefTitle") }}</strong>
              <span v-if="dataBrief" class="sl-field__hint">
                {{ t("cases.governance.routing.expectedPv") }}: {{ formatPv(dataBrief.expected_pv) }}
              </span>
            </div>
            <template v-if="dataBrief">
              <p class="sl-card__description">
                {{ t("cases.governance.routing.problemPattern") }}: {{ dataBrief.problem_pattern }}
              </p>
              <div class="sl-stack st-3">
                <span class="sl-field__label">{{ t("cases.governance.routing.abnormalItems") }}</span>
                <div
                  v-for="item in dataBrief.abnormal_items.slice(0, 15)"
                  :key="`${item.case_id}-${item.item_id}`"
                  class="sl-field__hint"
                >
                  {{ item.item_id }} · {{ item.title }} · {{ item.query }} · rank
                  {{ item.rank ?? "—" }} · {{ item.category ?? "—" }}
                </div>
              </div>
              <div class="sl-stack st-3">
                <span class="sl-field__label">{{ t("cases.governance.routing.serpSnapshots") }}</span>
                <div
                  v-for="snapshot in dataBrief.serp_snapshots.slice(0, 10)"
                  :key="snapshot.case_id"
                  class="sl-field__hint"
                >
                  {{ snapshot.query }} · {{ snapshot.snapshot_items.length }} items · {{ formatTime(snapshot.captured_at) }}
                </div>
              </div>
              <div class="sl-stack st-3">
                <span class="sl-field__label">{{ t("cases.governance.routing.reproQueries") }}</span>
                <div class="sl-inline sl-wrap">
                  <span
                    v-for="rep in dataBrief.repro_queries"
                    :key="rep.case_id"
                    class="sl-field__hint"
                  >
                    {{ rep.query }} (PV {{ formatPv(rep.affected_pv) }})
                  </span>
                </div>
              </div>
            </template>
            <p v-else class="sl-card__description">
              {{ t("cases.governance.routing.noBriefData") }}
            </p>
            <div class="sl-inline sl-wrap">
              <ElButton
                size="small"
                type="primary"
                data-test="cluster-create-ticket"
                @click="openTicketDialog"
              >
                {{ t("cases.governance.routing.createDataTicket") }}
              </ElButton>
              <ElButton
                size="small"
                :loading="exportBusy"
                data-test="cluster-export-brief-markdown"
                @click="exportBriefMarkdown"
              >
                {{ t("cases.governance.routing.exportBriefMarkdown") }}
              </ElButton>
              <ElButton
                size="small"
                :loading="serpLoading"
                data-test="cluster-retest-serp"
                @click="refreshSerp(false)"
              >
                {{ t("cases.governance.routing.retestAction") }}
              </ElButton>
              <ElButton
                v-if="projectStore.isSearchAiAnswerEnabled && aiAnswerBrief"
                size="small"
                type="warning"
                data-test="cluster-ai-answer-sandbox"
                @click="router.push(aiAnswerBrief.sandbox_path)"
              >
                {{ t("aiAnswer.badcases.jumpSandbox") }}
              </ElButton>
            </div>
          </div>
        </template>

        <template
          v-else-if="
            aiAnswerBrief ||
            effectiveTrack === 'ai_answer_prompt' ||
            effectiveTrack === 'ai_answer_trigger' ||
            effectiveTrack === 'ai_answer_model'
          "
        >
          <div class="sl-stack" data-test="cluster-ai-answer-brief">
            <div class="sl-inline sl-wrap">
              <strong>{{ t(`aiAnswer.badcases.tracks.${aiAnswerBrief?.track || effectiveTrack}`) }}</strong>
              <ElTag v-if="aiAnswerBrief" size="small" type="warning">
                {{ aiAnswerBrief.root_cause_category }}
              </ElTag>
            </div>
            <p v-if="aiAnswerBrief" class="sl-card__description">
              {{ aiAnswerBrief.suggested_action }}
            </p>
            <div v-if="aiAnswerBrief?.prompt_revision_diff" class="sl-stack st-3" data-test="cluster-ai-answer-prompt-diff">
              <span class="sl-field__label">{{ t("aiAnswer.badcases.promptDiff") }}</span>
              <pre class="sl-mono st-8">- {{ aiAnswerBrief.prompt_revision_diff.before }}
+ {{ aiAnswerBrief.prompt_revision_diff.after }}</pre>
            </div>
            <div v-if="aiAnswerBrief?.evidence_queries?.length" class="sl-inline sl-wrap">
              <span
                v-for="eq in aiAnswerBrief.evidence_queries"
                :key="eq"
                class="sl-chip"
              >
                {{ eq }}
              </span>
            </div>
            <div v-if="aiAnswerBrief && projectStore.isSearchAiAnswerEnabled" class="sl-inline sl-wrap">
              <ElButton
                size="small"
                type="primary"
                data-test="cluster-ai-answer-sandbox"
                @click="router.push(aiAnswerBrief.sandbox_path)"
              >
                {{ t("aiAnswer.badcases.jumpSandbox") }}
              </ElButton>
            </div>
          </div>
        </template>

        <div class="sl-stack" data-test="cluster-tickets">
          <span class="sl-field__label">{{ t("cases.governance.routing.ticketListTitle") }}</span>
          <p v-if="tickets.length === 0" class="sl-field__hint">
            {{ t("cases.governance.routing.ticketEmpty") }}
          </p>
          <div
            v-for="ticket in tickets"
            :key="ticket.id"
            class="sl-inline sl-wrap st-7"
            :data-test="`cluster-ticket-${ticket.id}`"
          >
            <strong>{{ ticket.title }}</strong>
            <StatusBadge :label="ticketKindLabel(ticket.kind)" tone="info" />
            <StatusBadge :label="ticketStatusLabel(ticket.status)" :tone="ticketStatusTone(ticket.status)" />
            <span class="sl-field__hint">{{ ownerLabel(ticket.assignee_id) }}</span>
            <span v-if="ticket.external_ref" class="sl-field__hint">
              {{ t("cases.governance.routing.ticketExternalRefLabel") }}: {{ ticket.external_ref }}
            </span>
            <span v-if="ticket.query_set_id" class="sl-field__hint">
              {{ formatTicketQuerySet(ticket) }}
            </span>
            <span v-if="ticket.webhook_scheduled > 0" class="sl-field__hint">
              {{ t("cases.governance.routing.ticketDoneWebhook") }}
            </span>
            <ElButton
              size="small"
              :data-test="`ticket-edit-${ticket.id}`"
              @click="openTicketEdit(ticket)"
            >
              {{ t("cases.governance.routing.ticketEditAction") }}
            </ElButton>
          </div>
        </div>
      </section>

      <section
        v-if="showVerificationPanel"
        class="sl-card sl-stack"
        data-test="cluster-verification-panel"
      >
        <div class="sl-inline sl-wrap st-1">
          <div class="sl-stack st-4">
            <h2 class="sl-card__title">{{ t("cases.governance.verification.title") }}</h2>
            <span class="sl-field__hint">{{ t("cases.governance.verification.subtitle") }}</span>
          </div>
          <div class="sl-inline sl-wrap verification-window-tools st-9">
            <StatusBadge
              v-if="cluster.status === 'closed'"
              :label="t('cases.governance.verification.closedBadge')"
              tone="success"
            />
          </div>
        </div>
        <p v-if="cluster.status === 'closed'" class="sl-field__hint">
          {{ t("cases.governance.verification.closedHint") }}
        </p>
        <p v-if="verificationError" class="sl-form-error" role="alert">
          {{ verificationError }}
        </p>
        <template v-if="verification">
          <div class="sl-grid st-10">
            <div class="sl-stack" data-test="verification-linked">
              <span class="sl-field__label">{{ t("cases.governance.verification.linkedVersion") }}</span>
              <div class="sl-inline sl-wrap">
                <template v-if="verification.linked.ruleset_version">
                  <code>{{ verification.linked.ruleset_version }}</code>
                  <span v-if="verification.linked.links?.ruleset_name" class="sl-field__hint">
                    {{ verification.linked.links.ruleset_name }}
                  </span>
                  <span v-if="linkedRulesetStatus()" class="sl-field__hint">
                    {{ linkedRulesetStatus() }}
                  </span>
                  <RouterLink class="sl-link" to="/rules/releases">
                    {{ t("cases.governance.verification.linkView") }}
                  </RouterLink>
                </template>
                <span v-else class="sl-field__hint">
                  {{ t("cases.governance.verification.notLinked") }}
                </span>
              </div>
              <span class="sl-field__label">{{ t("cases.governance.verification.linkedExperiment") }}</span>
              <div class="sl-inline sl-wrap">
                <template v-if="verification.linked.experiment_id">
                  <RouterLink
                    class="sl-link"
                    :to="`/experiments/${verification.linked.experiment_id}`"
                    data-test="verification-experiment-link"
                  >
                    {{ verification.linked.experiment_id }}
                  </RouterLink>
                  <span v-if="verification.linked.links?.experiment_name" class="sl-field__hint">
                    {{ verification.linked.links.experiment_name }}
                  </span>
                  <span v-if="linkedExperimentStatus()" class="sl-field__hint">
                    {{ linkedExperimentStatus() }}
                  </span>
                </template>
                <span v-else class="sl-field__hint">
                  {{ t("cases.governance.verification.notLinked") }}
                </span>
              </div>
            </div>
            <div class="sl-stack">
              <div class="sl-inline sl-wrap">
                <StatusBadge
                  :label="
                    verification.metrics.known
                      ? t('cases.governance.verification.knownBadge')
                      : t('cases.governance.verification.unknownBadge')
                  "
                  :tone="verification.metrics.known ? 'success' : 'neutral'"
                />
                <span v-if="verification.metrics.sources.length > 0" class="sl-field__hint">
                  {{ t("cases.governance.verification.sources", { sources: verification.metrics.sources.join(", ") }) }}
                </span>
                <span v-if="verification.metrics.updated_at" class="sl-field__hint">
                  {{
                    t("cases.governance.verification.updatedAt", {
                      updatedAt: formatTime(verification.metrics.updated_at),
                    })
                  }}
                </span>
              </div>
              <div class="sl-grid st-10">
                <MetricTile
                  :label="t('cases.governance.verification.storedPv')"
                  :value="formatPv(verification.stored_affected_pv)"
                  :window-label="t('uxStandards.cases.snapshotBadge')"
                  tone="warning"
                  data-test="verification-stored-pv"
                />
                <MetricTile
                  :label="t('cases.governance.verification.livePv')"
                  :value="verification.metrics.known ? formatPv(verification.metrics.pv) : '—'"
                  tone="danger"
                  data-test="verification-live-pv"
                />
                <MetricTile
                  :label="t('cases.governance.verification.zeroResultRate')"
                  :value="
                    verification.metrics.known
                      ? formatPercent(verification.metrics.zero_result_rate)
                      : '—'
                  "
                  tone="info"
                  data-test="verification-zero-rate"
                />
                <MetricTile
                  :label="t('cases.governance.verification.ctr')"
                  :value="verification.metrics.known ? formatPercent(verification.metrics.ctr) : '—'"
                  tone="accent"
                  data-test="verification-ctr"
                />
              </div>
              <p
                v-if="!verification.metrics.known"
                class="sl-banner sl-banner--warning"
                data-test="verification-no-metrics"
              >
                {{ t("cases.governance.verification.noMetrics") }}
              </p>
            </div>
          </div>
          <div class="sl-stack" data-test="verification-trend">
            <span class="sl-field__label">{{ t("cases.governance.verification.trendTitle") }}</span>
            <div
              v-for="day in verification.trend"
              :key="day.date"
              class="sl-inline sl-wrap"
              :data-test="`verification-trend-day-${day.date}`"
            >
              <code>{{ day.date }}</code>
              <template v-if="day.known">
                <span class="sl-field__hint">
                  {{ t("cases.governance.verification.trendKnown") }} · PV {{ formatPv(day.pv) }} ·
                  {{ t("cases.governance.verification.zeroResultRate") }} {{ formatPercent(day.zero_result_rate) }} ·
                  {{ t("cases.governance.verification.ctr") }} {{ formatPercent(day.ctr) }}
                </span>
                <span v-if="day.sources.length > 0" class="sl-field__hint">
                  {{ t("cases.governance.verification.sources", { sources: day.sources.join(", ") }) }}
                </span>
              </template>
              <span v-else class="sl-field__hint">
                {{ t("cases.governance.verification.trendUnknown") }}
              </span>
            </div>
          </div>
        </template>

        <div class="sl-stack" data-test="verification-serp">
          <div class="sl-inline sl-wrap st-1">
            <span class="sl-field__label">{{ t("cases.governance.verification.serpTitle") }}</span>
            <ElButton
              size="small"
              :loading="serpLoading"
              data-test="cluster-serp-refresh"
              @click="refreshSerp(false)"
            >
              {{
                serpLoading
                  ? t("cases.governance.verification.serpRefreshing")
                  : t("cases.governance.verification.serpRefresh")
              }}
            </ElButton>
          </div>
          <p v-if="serpError" class="sl-field__hint" data-test="verification-serp-error">
            {{ serpError }}
          </p>
          <template v-if="serpSample">
            <div class="sl-inline sl-wrap">
              <span class="sl-field__hint">
                {{ t("cases.governance.verification.serpQuery") }}: {{ serpSample.query }}
              </span>
              <span class="sl-field__hint">
                {{ t("cases.governance.verification.serpSampledAt") }}:
                {{ formatTime(serpSample.sampled_at) }}
              </span>
              <span class="sl-field__hint">
                {{ t("cases.governance.verification.serpConnector") }}: {{ serpConnectorLabel() }}
              </span>
              <span class="sl-field__hint">
                {{ t("cases.governance.verification.serpResultCount") }}: {{ serpSample.result_count }}
              </span>
            </div>
            <ElTable class="sl-w-full"
              :data="serpSample.snapshot_items"
              data-test="cluster-serp-table"
            >
              <ElTableColumn :label="t('cases.governance.verification.serpColRank')" width="72">
                <template #default="{ row }">{{ row.rank ?? "—" }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('cases.governance.verification.serpColTitle')" min-width="180">
                <template #default="{ row }">{{ row.title ?? "—" }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('cases.governance.verification.serpColItem')" width="140">
                <template #default="{ row }">{{ row.item_id ?? row.product_id ?? "—" }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('cases.governance.verification.serpColScore')" width="90">
                <template #default="{ row }">{{ typeof row.score === "number" ? row.score.toFixed(2) : "—" }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('cases.governance.verification.serpColCategory')" width="110">
                <template #default="{ row }">{{ row.category ?? "—" }}</template>
              </ElTableColumn>
              <ElTableColumn :label="t('cases.governance.verification.serpColPrice')" width="90">
                <template #default="{ row }">{{ row.price ?? "—" }}</template>
              </ElTableColumn>
            </ElTable>
          </template>
          <p v-else-if="!serpError" class="sl-field__hint" data-test="verification-serp-empty">
            {{ t("cases.governance.verification.serpEmpty") }}
          </p>
        </div>

        <div v-if="cluster.status !== 'closed'" class="sl-inline sl-wrap">
          <ElButton
            type="primary"
            data-test="cluster-confirm-closure"
            @click="openClosureDialog"
          >
            {{ t("cases.governance.verification.confirmClosure") }}
          </ElButton>
        </div>
      </section>
          </div>
        </ElTabPane>

        <ElTabPane name="events">
          <template #label>
            <span data-test="cluster-tab-events">{{ t("ux.cases.detail.tabs.events") }}</span>
          </template>
      <section class="sl-card sl-stack" data-test="cluster-events">
        <h2 class="sl-card__title">{{ t("cases.clusterDetail.eventsTitle") }}</h2>
        <ElTimeline v-if="events.length > 0">
          <ElTimelineItem
            v-for="event in events"
            :key="event.id"
            :timestamp="formatTime(event.created_at)"
            placement="top"
          >
            <div class="sl-stack st-3" :data-test="`cluster-event-${event.id}`">
              <div class="sl-inline sl-wrap">
                <StatusBadge :label="eventKindLabel(event.kind)" tone="info" />
                <span>{{ formatEventSummary(event) }}</span>
              </div>
              <div
                v-if="event.kind === 'brief' && parseBriefPayload(event)"
                class="brief-card"
                :data-test="`cluster-event-brief-card-${event.id}`"
              >
                <div class="brief-card__head">
                  <div class="sl-inline sl-wrap">
                    <strong v-if="parseBriefPayload(event)?.title">{{ parseBriefPayload(event)?.title }}</strong>
                    <StatusBadge
                      :label="briefTrackLabel(parseBriefPayload(event)!.track)"
                      tone="accent"
                    />
                    <StatusBadge
                      v-if="parseBriefPayload(event)?.source"
                      :label="briefSourceLabel(parseBriefPayload(event)!.source)"
                      tone="info"
                    />
                  </div>
                  <span
                    v-if="parseBriefPayload(event)?.affected_pv !== null"
                    class="sl-field__hint"
                  >
                    {{ t("cases.clusterDetail.briefCard.affectedPv", { pv: formatPv(parseBriefPayload(event)!.affected_pv) }) }}
                  </span>
                </div>
                <p v-if="parseBriefPayload(event)?.summary" class="brief-card__summary">
                  {{ parseBriefPayload(event)?.summary }}
                </p>
                <div
                  v-if="parseBriefPayload(event)!.problem_patterns.length > 0"
                  class="brief-card__section"
                >
                  <span class="sl-field__label">{{ t("cases.clusterDetail.briefCard.problemPatterns") }}</span>
                  <ul class="brief-card__list">
                    <li
                      v-for="(item, idx) in parseBriefPayload(event)!.problem_patterns"
                      :key="idx"
                    >
                      {{ item }}
                    </li>
                  </ul>
                </div>
                <div
                  v-if="parseBriefPayload(event)!.recommended_actions.length > 0"
                  class="brief-card__section"
                >
                  <span class="sl-field__label">{{ t("cases.clusterDetail.briefCard.recommendedActions") }}</span>
                  <ul class="brief-card__list">
                    <li
                      v-for="(item, idx) in parseBriefPayload(event)!.recommended_actions"
                      :key="idx"
                    >
                      {{ item }}
                    </li>
                  </ul>
                </div>
              </div>
              <details v-if="event.payload" class="cluster-event-raw">
                <summary class="sl-field__hint">{{ t("cases.clusterDetail.eventRawJson") }}</summary>
                <pre class="sl-textarea st-11">{{ prettyJson(event.payload) }}</pre>
              </details>
            </div>
          </ElTimelineItem>
        </ElTimeline>
        <p v-else class="sl-card__description">{{ t("cases.clusterDetail.eventsEmpty") }}</p>
      </section>
        </ElTabPane>
      </ElTabs>
    </template>

    <!-- Status Change Dialog -->
    <ElDialog
      v-model="statusDialogVisible"
      :title="t('cases.clusterDetail.statusDialogTitle')"
      width="440px"
      align-center
      :close-on-click-modal="false"
      data-test="cluster-status-dialog"
    >
      <label class="sl-field">
        <span class="sl-field__label">{{ t("cases.clusterDetail.statusSelectLabel") }}</span>
        <ElSelect
          v-model="nextStatus"
          data-test="cluster-status-select"
          :placeholder="t('cases.clusterDetail.statusSelectLabel')"
        >
          <ElOption v-for="status in statusTransitions" :key="status" :value="status" :label="statusLabel(status)" />
        </ElSelect>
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
      align-center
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
      align-center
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

    <!-- Confirm Attribution Dialog -->
    <ElDialog
      v-model="confirmAttributionVisible"
      :title="t('cases.governance.attribution.confirmDialogTitle')"
      width="520px"
      align-center
      :close-on-click-modal="false"
      data-test="cluster-confirm-attribution-dialog"
    >
      <div v-if="cluster" class="sl-stack">
        <p class="sl-card__description">
          {{ t("cases.governance.attribution.confirmDialogHint") }}
        </p>
        <div class="sl-stack st-3">
          <span class="sl-field__hint">
            {{ t("cases.governance.attribution.categoryLabel") }}: {{ rootCauseLabel(cluster.root_cause_category) }}
          </span>
          <span class="sl-field__hint">
            {{ t("cases.governance.attribution.severityLabel") }}: {{ severityLabel(cluster.severity) }}
          </span>
          <span class="sl-field__hint">
            {{ t("cases.governance.attribution.ownerLabel") }}: {{ ownerLabel(cluster.assignee_id) }}
          </span>
        </div>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.attribution.noteLabel") }}</span>
          <ElInput
            v-model="attributionNote"
            :placeholder="t('cases.governance.attribution.notePlaceholder')"
            data-test="attribution-confirm-note"
          />
        </label>
        <p v-if="attributionError" class="sl-form-error" role="alert">
          {{ attributionError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="confirmAttributionVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="attributionSubmitting"
          data-test="attribution-confirm-submit"
          @click="submitConfirmAttribution"
        >
          {{ t("cases.governance.attribution.confirmSubmit") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Override Attribution Dialog -->
    <ElDialog
      v-model="attributionEditVisible"
      :title="t('cases.governance.attribution.editDialogTitle')"
      width="620px"
      align-center
      :close-on-click-modal="false"
      data-test="cluster-attribution-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">{{ t("cases.governance.attribution.editDialogHint") }}</p>
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("cases.governance.attribution.categoryLabel") }}</span>
            <ElSelect
              v-model="attributionForm.root_cause_category"
              data-test="attribution-form-category"
              :empty-values="[undefined, null]"
              :placeholder="t('cases.clusters.allRootCauses')"
            >
              <ElOption value="" :label="t('cases.clusters.allRootCauses')" />
              <ElOption v-for="category in ROOT_CAUSES" :key="category" :value="category" :label="rootCauseLabel(category)" />
            </ElSelect>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("cases.governance.attribution.severityLabel") }}</span>
            <ElSelect
              v-model="attributionForm.severity"
              data-test="attribution-form-severity"
              :placeholder="t('cases.governance.attribution.severityLabel')"
            >
              <ElOption v-for="severity in SEVERITIES" :key="severity" :value="severity" :label="severityLabel(severity)" />
            </ElSelect>
          </label>
        </div>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.attribution.ownerLabel") }}</span>
          <ElSelect
            v-model="attributionForm.assignee_id"
            data-test="attribution-form-owner"
            :empty-values="[undefined, null]"
            :placeholder="t('cases.governance.attribution.ownerUnassigned')"
          >
            <ElOption value="" :label="t('cases.governance.attribution.ownerUnassigned')" />
            <ElOption v-if="attributionForm.assignee_id && !ownerOptions.some((entry) => entry.id === attributionForm.assignee_id)" :value="attributionForm.assignee_id" :label="attributionForm.assignee_id" />
            <ElOption v-for="option in ownerOptions" :key="option.id" :value="option.id" :label="option.label" />
          </ElSelect>
          <span v-if="ownerLoadFailed" class="sl-field__hint">
            {{ t("cases.governance.attribution.ownerLoadFailed") }}
          </span>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.attribution.summaryLabel") }}</span>
          <ElInput
            v-model="attributionForm.root_cause_summary"
            type="textarea"
            :rows="3"
            data-test="attribution-form-summary"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.attribution.recommendationLabel") }}</span>
          <ElInput
            v-model="attributionForm.recommendation"
            type="textarea"
            :rows="2"
            data-test="attribution-form-recommendation"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.attribution.noteLabel") }}</span>
          <ElInput
            v-model="attributionForm.note"
            :placeholder="t('cases.governance.attribution.notePlaceholder')"
            data-test="attribution-form-note"
          />
        </label>
        <p v-if="attributionError" class="sl-form-error" role="alert">
          {{ attributionError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="attributionEditVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="attributionSubmitting"
          data-test="attribution-edit-submit"
          @click="submitOverrideAttribution"
        >
          {{ t("cases.governance.attribution.editSubmit") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Create Ticket Dialog -->
    <ElDialog
      v-model="ticketDialogVisible"
      :title="t('cases.governance.routing.ticketDialogTitle')"
      width="560px"
      align-center
      :close-on-click-modal="false"
      data-test="cluster-ticket-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.routing.ticketTitleLabel") }}</span>
          <ElInput
            v-model="ticketForm.title"
            :placeholder="t('cases.governance.routing.ticketTitlePlaceholder')"
            data-test="ticket-form-title"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.routing.ticketAssigneeLabel") }}</span>
          <ElSelect
            v-model="ticketForm.assignee_id"
            data-test="ticket-form-assignee"
            :empty-values="[undefined, null]"
            :placeholder="t('cases.governance.attribution.ownerUnassigned')"
          >
            <ElOption value="" :label="t('cases.governance.attribution.ownerUnassigned')" />
            <ElOption v-if="ticketForm.assignee_id && !ownerOptions.some((entry) => entry.id === ticketForm.assignee_id)" :value="ticketForm.assignee_id" :label="ticketForm.assignee_id" />
            <ElOption v-for="option in ownerOptions" :key="option.id" :value="option.id" :label="option.label" />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.routing.ticketNoteLabel") }}</span>
          <ElInput
            v-model="ticketForm.note"
            type="textarea"
            :rows="2"
            data-test="ticket-form-note"
          />
        </label>
        <label class="sl-inline st-12">
          <input
            v-model="ticketForm.persist_query_set"
            type="checkbox"
            data-test="ticket-form-persist-queryset"
          />
          <span class="sl-field__label">{{ t("cases.governance.routing.ticketPersistQuerySet") }}</span>
        </label>
        <label v-if="ticketForm.persist_query_set" class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.routing.ticketQuerySetNameLabel") }}</span>
          <ElInput
            v-model="ticketForm.query_set_name"
            data-test="ticket-form-queryset-name"
          />
        </label>
        <p v-if="ticketError" class="sl-form-error" role="alert">{{ ticketError }}</p>
      </div>
      <template #footer>
        <ElButton @click="ticketDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="ticketSubmitting"
          data-test="ticket-form-submit"
          @click="submitTicket"
        >
          {{ t("cases.governance.routing.ticketSubmit") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Update Ticket Dialog -->
    <ElDialog
      v-model="ticketEditVisible"
      :title="t('cases.governance.routing.ticketEditTitle')"
      width="520px"
      align-center
      :close-on-click-modal="false"
      data-test="ticket-update-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.routing.ticketStatusLabel") }}</span>
          <ElSelect
            v-model="ticketEditForm.status"
            data-test="ticket-update-status"
            :placeholder="t('cases.governance.routing.ticketStatusLabel')"
          >
            <ElOption v-for="status in TICKET_STATUSES" :key="status" :value="status" :label="ticketStatusLabel(status)" />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.routing.ticketAssigneeLabel") }}</span>
          <ElSelect
            v-model="ticketEditForm.assignee_id"
            data-test="ticket-update-assignee"
            :empty-values="[undefined, null]"
            :placeholder="t('cases.governance.attribution.ownerUnassigned')"
          >
            <ElOption value="" :label="t('cases.governance.attribution.ownerUnassigned')" />
            <ElOption v-if="ticketEditForm.assignee_id && !ownerOptions.some((entry) => entry.id === ticketEditForm.assignee_id)" :value="ticketEditForm.assignee_id" :label="ticketEditForm.assignee_id" />
            <ElOption v-for="option in ownerOptions" :key="option.id" :value="option.id" :label="option.label" />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.routing.ticketExternalRefLabel") }}</span>
          <ElInput
            v-model="ticketEditForm.external_ref"
            :placeholder="t('cases.governance.routing.ticketExternalRefPlaceholder')"
            data-test="ticket-update-ref"
          />
        </label>
        <p v-if="ticketEditError" class="sl-form-error" role="alert">{{ ticketEditError }}</p>
      </div>
      <template #footer>
        <ElButton @click="ticketEditVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="ticketEditSubmitting"
          data-test="ticket-update-submit"
          @click="submitTicketEdit"
        >
          {{ t("cases.governance.routing.ticketEditAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Confirm Closure Dialog -->
    <ElDialog
      v-model="closureDialogVisible"
      :title="t('cases.governance.verification.confirmDialogTitle')"
      width="520px"
      align-center
      :close-on-click-modal="false"
      data-test="cluster-confirm-closure-dialog"
    >
      <div class="sl-stack">
        <p class="sl-card__description">
          {{ t("cases.governance.verification.confirmDialogHint") }}
        </p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.verification.closureNoteLabel") }}</span>
          <ElInput
            v-model="closureNote"
            type="textarea"
            :rows="2"
            :placeholder="t('cases.governance.verification.closureNotePlaceholder')"
            data-test="cluster-closure-note"
          />
        </label>
        <p v-if="closureError" class="sl-form-error" role="alert">{{ closureError }}</p>
      </div>
      <template #footer>
        <ElButton @click="closureDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="closureSubmitting"
          data-test="cluster-confirm-closure-confirm"
          @click="submitClosure"
        >
          {{ t("cases.governance.verification.confirmSubmit") }}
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
      :days="days"
      :project-id="cluster?.project_id"
      :has-prev="activeMemberIndex > 0"
      :has-next="activeMemberIndex >= 0 && activeMemberIndex < members.length - 1"
      @update:days="setDays"
      @created="onExpandedCreated"
      @prev="goPrevMember"
      @next="goNextMember"
    />
  </div>
</template>

<style scoped>
.st-1 {
  justify-content: space-between;
  align-items: center;
}

.st-2 {
  gap: 8px;
  align-items: center;
}

.st-3 {
  gap: 4px;
}

.st-4 {
  gap: 2px;
}

.st-5 {
  gap: 6px;
  align-items: center;
}

.st-6 {
  gap: 6px;
}

.st-7 {
  align-items: center;
}

.st-8 {
  margin: 0;
  padding: 10px;
  background: var(--surface-muted);
  border-radius: 6px;
  font-size: 12px;
  white-space: pre-wrap;
}

.st-9 {
  align-items: center;
  gap: 10px;
}

.st-10 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.st-11 {
  overflow: auto;
  margin: 6px 0 0;
  font-size: 12px;
}

.st-12 {
  align-items: center;
  gap: 8px;
}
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
.detail-window-bar {
  align-items: center;
  gap: 10px;
}
.cluster-kpi-clickable {
  position: relative;
  display: flex;
  min-width: 0;
  height: 100%;
  cursor: pointer;
  border-radius: var(--radius-md);
  transition: transform 0.15s ease;
}
.cluster-kpi-clickable__tile {
  flex: 1 1 auto;
  width: 100%;
}
.cluster-kpi-clickable:hover,
.cluster-kpi-clickable:focus-visible {
  transform: translateY(-1px);
  outline: none;
}
.cluster-kpi-clickable:hover .cluster-kpi-clickable__tile,
.cluster-kpi-clickable:focus-visible .cluster-kpi-clickable__tile {
  box-shadow: 0 0 0 1px var(--accent-line), var(--shadow-card);
}
.cluster-kpi-clickable__cta {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--accent-on-tint);
}
.cluster-aggregates {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.agg-panel {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--surface-muted);
  gap: 10px;
}
.agg-panel__title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 650;
  color: var(--text);
}
.agg-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.agg-metric {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--surface);
  border: 1px solid var(--line);
}
.cluster-provenance-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
}
.prov-block {
  gap: 4px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--surface-muted);
}
.cluster-members-section {
  transition: box-shadow 0.25s ease, border-color 0.25s ease;
}
.cluster-members-section--highlight {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}
.cases-table-scroll {
  width: 100%;
  overflow-x: auto;
}
.sl-wrap {
  flex-wrap: wrap;
  gap: 8px;
}
.brief-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-left: 3px solid var(--accent);
  border-radius: var(--radius-md);
  background: var(--surface-muted);
}
.brief-card--synced {
  background: var(--surface);
}
.brief-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.brief-card__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}
.brief-card__summary {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-secondary);
}
.brief-card__section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.brief-card__list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
  color: var(--text-secondary);
}
@media (max-width: 1100px) {
  .cluster-aggregates,
  .cluster-provenance-grid {
    grid-template-columns: 1fr;
  }
  .agg-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 960px) {
  .cluster-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
