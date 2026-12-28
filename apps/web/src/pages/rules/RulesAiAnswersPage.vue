<script setup lang="ts">
import {
  ElButton,
  ElCheckbox,
  ElDialog,
  ElDropdownItem,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElSelect,
  ElTabPane,
  ElTable,
  ElTableColumn,
  ElTabs,
  ElTag,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import {
  aiAnswerApi,
  type AiAnswerBadcaseClusterDto,
  type AiAnswerCitationDto,
  type AiAnswerEvalRoundDto,
  type AiAnswerGateDto,
  type AiAnswerProfileDto,
  type AiAnswerResolutionDto,
  type AiAnswerVersionDto,
  type KnowledgeSourceDto,
  type SandboxCompareResultDto,
} from "../../api/ai-answer";
import { platformApi, type LlmProvider, type QuerySet } from "../../api/client";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import FormSection from "../../ui-kit/FormSection.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import RowActionsMenu from "../../ui-kit/RowActionsMenu.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import TimeRangeFilter from "../../ui-kit/TimeRangeFilter.vue";
import type { StatusTone } from "../../ui-kit/types";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();

const projectId = computed(() => projectStore.activeProjectId ?? "");
const optInEnabled = computed(() => projectStore.isSearchAiAnswerEnabled);

const activeTab = ref<"overview" | "versions" | "sandbox" | "eval" | "badcases">("overview");
const windowDays = ref(7);

const resolution = ref<AiAnswerResolutionDto | null>(null);
const profiles = ref<AiAnswerProfileDto[]>([]);
const sources = ref<KnowledgeSourceDto[]>([]);
const versions = ref<AiAnswerVersionDto[]>([]);
const evalRounds = ref<AiAnswerEvalRoundDto[]>([]);
const gates = ref<AiAnswerGateDto[]>([]);
const badcaseClusters = ref<AiAnswerBadcaseClusterDto[]>([]);
const llmProviders = ref<LlmProvider[]>([]);
const querySets = ref<QuerySet[]>([]);

const activeProfile = computed(() => profiles.value[0] ?? null);

// Profile edit dialog
const profileDialogOpen = ref(false);
const profileForm = reactive({
  name: t("aiAnswer.profile.defaultName"),
  slug: "main-answer",
  mode: "builtin_rag" as "builtin_rag" | "external_service",
  external_endpoint_url: "",
  rollout_pct: 100,
  max_qps: 100,
  daily_cost_budget_usd: 50,
  blocklist_terms: "",
  allowlist_terms: "",
});

// Knowledge source dialog
const sourceDialogOpen = ref(false);
const sourceForm = reactive({
  name: "",
  slug: "",
  source_type: "external_http_retriever" as
    | "serp_top_k"
    | "external_http_retriever"
    | "structured_tool_source",
  endpoint_url: "",
});

// Version create & diff dialogs (5 locked snapshot elements)
const versionDialogOpen = ref(false);
const versionForm = reactive({
  system_prompt: "",
  user_template: "",
  source_slugs: [] as string[],
  serp_top_k: 6,
  max_total_chars: 4000,
  provider_id: "",
  model: "",
  temperature: 0.2,
  max_tokens: 512,
  rollout_pct: 100,
  min_evidence_count: 1,
  verify_citations: true,
  abstain_on_insufficient_evidence: true,
  ttft_timeout_ms: 4000,
});

const diffDialogOpen = ref(false);
const diffTarget = ref<AiAnswerVersionDto | null>(null);
const diffData = ref<{
  base_version: string | null;
  target_version: string;
  changed_count: number;
  system_prompt_lines: Array<{ kind: "same" | "add" | "remove"; line: string }>;
} | null>(null);

// Streaming preview & batch sandbox
const streamQuery = ref(t("aiAnswer.sandbox.defaultQuery"));
const streamLoading = ref(false);
const streamText = ref("");
const streamAbstain = ref("");
const streamCitations = ref<AiAnswerCitationDto[]>([]);
const streamMeta = ref<{ ttft_ms?: number; trigger_reason?: string; prompt_version?: string } | null>(null);
const feedbackReason = ref("factual_error");
const feedbackSending = ref(false);

const compareSourceMode = ref<"manual" | "query_set" | "cluster">("manual");
const compareQuerySetId = ref("");
const compareClusterId = ref("");
const compareQueriesText = ref(t("aiAnswer.sandbox.defaultCompareQueries"));
const compareLeftId = ref("");
const compareRightId = ref("");
const compareLeftModel = ref("");
const compareRightModel = ref("");
const compareLeftPrompt = ref("");
const compareRightPrompt = ref("");
const compareLoading = ref(false);
const compareResult = ref<SandboxCompareResultDto | null>(null);

// Eval & patrol
const evalBusy = ref(false);
const patrolBusy = ref(false);

function fmtPct(val: number | null | undefined): string {
  if (val === null || val === undefined) return "—";
  return `${(val * 100).toFixed(1)}%`;
}

function fmtUsd(val: number | null | undefined): string {
  if (val === null || val === undefined) return "—";
  return `$${val.toFixed(4)}`;
}

function versionTone(status: string): StatusTone {
  if (status === "active") return "success";
  if (status === "approved" || status === "published_experiment") return "accent";
  if (status === "pending_approval") return "warning";
  if (status === "rejected") return "danger";
  return "neutral";
}

function sourceTypeLabel(kind: string): string {
  if (kind === "serp_top_k") return t("aiAnswer.sources.typeSerp");
  if (kind === "structured_tool_source") return t("aiAnswer.sources.typeTool");
  return t("aiAnswer.sources.typeKb");
}

async function loadAll() {
  if (!projectId.value || !optInEnabled.value) return;
  const [resM, profs, srcs, rounds, gateList, clusters, providers, qsets] = await Promise.allSettled([
    aiAnswerApi.getResolutionMetrics(projectId.value, windowDays.value),
    aiAnswerApi.listProfiles(projectId.value),
    aiAnswerApi.listSources(projectId.value),
    aiAnswerApi.listEvalRounds(projectId.value),
    aiAnswerApi.listGates(projectId.value),
    aiAnswerApi.listBadcaseClusters(projectId.value),
    platformApi.listLlmProviders(),
    platformApi.listQuerySets({ project_id: projectId.value }),
  ]);
  if (providers.status === "fulfilled") llmProviders.value = providers.value;
  if (qsets.status === "fulfilled") querySets.value = qsets.value;
  if (resM.status === "fulfilled") resolution.value = resM.value;
  if (profs.status === "fulfilled") {
    profiles.value = profs.value.items;
    if (activeProfile.value) {
      const vers = await aiAnswerApi.listVersions(projectId.value, activeProfile.value.id);
      versions.value = vers.items;
      if (!compareLeftId.value && vers.items[0]) compareLeftId.value = vers.items[0].id;
      if (!compareRightId.value && vers.items[1]) compareRightId.value = vers.items[1].id;
    }
  }
  if (srcs.status === "fulfilled") sources.value = srcs.value.items;
  if (rounds.status === "fulfilled") evalRounds.value = rounds.value.items;
  if (gateList.status === "fulfilled") gates.value = gateList.value.items;
  if (clusters.status === "fulfilled") badcaseClusters.value = clusters.value.items;
}

function openProfileDialog() {
  const p = activeProfile.value;
  if (p) {
    profileForm.name = p.name;
    profileForm.slug = p.slug;
    profileForm.mode = p.mode;
    profileForm.external_endpoint_url = p.external_endpoint_url ?? "";
    profileForm.rollout_pct = p.trigger_policy.rollout_pct ?? 100;
    profileForm.max_qps = p.trigger_policy.max_qps ?? 100;
    profileForm.daily_cost_budget_usd = p.trigger_policy.daily_cost_budget_usd ?? 50;
    profileForm.blocklist_terms = (p.trigger_policy.blocklist_terms ?? []).join(", ");
    profileForm.allowlist_terms = (p.trigger_policy.allowlist_terms ?? []).join(", ");
  }
  profileDialogOpen.value = true;
}

async function saveProfile() {
  if (!projectId.value) return;
  const payload = {
    name: profileForm.name,
    slug: profileForm.slug,
    mode: profileForm.mode,
    external_endpoint_url: profileForm.external_endpoint_url || null,
    trigger_policy: {
      rollout_pct: profileForm.rollout_pct,
      max_qps: profileForm.max_qps,
      daily_cost_budget_usd: profileForm.daily_cost_budget_usd,
      blocklist_terms: profileForm.blocklist_terms
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      allowlist_terms: profileForm.allowlist_terms
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    },
  };
  if (activeProfile.value) {
    await aiAnswerApi.updateProfile(projectId.value, activeProfile.value.id, payload);
  } else {
    await aiAnswerApi.createProfile(projectId.value, payload);
  }
  profileDialogOpen.value = false;
  ElMessage.success(t("aiAnswer.profile.saved"));
  await loadAll();
}

async function createSource() {
  if (!projectId.value || !sourceForm.name.trim()) return;
  await aiAnswerApi.createSource(projectId.value, {
    name: sourceForm.name.trim(),
    slug: sourceForm.slug.trim() || undefined,
    source_type: sourceForm.source_type,
    endpoint_url: sourceForm.endpoint_url.trim() || null,
  });
  sourceDialogOpen.value = false;
  sourceForm.name = "";
  sourceForm.slug = "";
  sourceForm.endpoint_url = "";
  ElMessage.success(t("aiAnswer.sources.created"));
  await loadAll();
}

async function testSource(src: KnowledgeSourceDto) {
  if (!projectId.value) return;
  const res = await aiAnswerApi.testSource(projectId.value, src.id, streamQuery.value);
  ElMessage.success(
    t("aiAnswer.sources.testOk", { count: res.sample_chunks.length, ms: res.latency_ms }),
  );
  await loadAll();
}

async function removeSource(src: KnowledgeSourceDto) {
  if (!projectId.value) return;
  await aiAnswerApi.deleteSource(projectId.value, src.id);
  ElMessage.success(t("aiAnswer.sources.deleted"));
  await loadAll();
}

function openCreateVersion() {
  const latest = versions.value[0];
  const ctx = (latest?.context_strategy ?? {}) as Record<string, unknown>;
  const mc = (latest?.model_config ?? {}) as Record<string, unknown>;
  versionForm.system_prompt = latest?.system_prompt ?? "";
  versionForm.user_template = latest?.user_template ?? "";
  versionForm.source_slugs = Array.isArray(ctx.source_slugs)
    ? (ctx.source_slugs as string[])
    : sources.value.map((s) => s.slug);
  versionForm.serp_top_k = typeof ctx.serp_top_k === "number" ? ctx.serp_top_k : 6;
  versionForm.max_total_chars =
    typeof ctx.max_total_chars === "number" ? ctx.max_total_chars : 4000;
  versionForm.provider_id = typeof mc.provider_id === "string" ? mc.provider_id : "";
  versionForm.model = typeof mc.model === "string" ? mc.model : "";
  versionForm.temperature = typeof mc.temperature === "number" ? mc.temperature : 0.2;
  versionForm.max_tokens = typeof mc.max_tokens === "number" ? mc.max_tokens : 512;
  versionForm.rollout_pct = activeProfile.value?.trigger_policy.rollout_pct ?? 100;
  versionForm.min_evidence_count = 1;
  versionForm.verify_citations = true;
  versionForm.abstain_on_insufficient_evidence = true;
  versionForm.ttft_timeout_ms = 4000;
  versionDialogOpen.value = true;
}

async function createVersion() {
  if (!projectId.value || !activeProfile.value) return;
  await aiAnswerApi.createVersion(projectId.value, activeProfile.value.id, {
    system_prompt: versionForm.system_prompt,
    user_template: versionForm.user_template,
    context_strategy: {
      source_slugs: versionForm.source_slugs,
      serp_top_k: versionForm.serp_top_k,
      max_total_chars: versionForm.max_total_chars,
    },
    model_config: {
      ...(versionForm.provider_id ? { provider_id: versionForm.provider_id } : {}),
      ...(versionForm.model.trim() ? { model: versionForm.model.trim() } : {}),
      temperature: versionForm.temperature,
      max_tokens: versionForm.max_tokens,
    },
    trigger_policy_snapshot: {
      rollout_pct: versionForm.rollout_pct,
      min_evidence_count: versionForm.min_evidence_count,
    },
    guardrails_snapshot: {
      verify_citations: versionForm.verify_citations,
      abstain_on_insufficient_evidence: versionForm.abstain_on_insufficient_evidence,
      ttft_timeout_ms: versionForm.ttft_timeout_ms,
    },
  });
  versionDialogOpen.value = false;
  ElMessage.success(t("aiAnswer.versions.created"));
  await loadAll();
}

async function openDiff(ver: AiAnswerVersionDto) {
  if (!projectId.value || !activeProfile.value) return;
  diffTarget.value = ver;
  diffData.value = await aiAnswerApi.diffVersion(
    projectId.value,
    activeProfile.value.id,
    ver.id,
    "active",
  );
  diffDialogOpen.value = true;
}

async function versionAction(
  ver: AiAnswerVersionDto,
  action: "submit" | "approve" | "reject" | "publish" | "rollback",
) {
  if (!projectId.value || !activeProfile.value) return;
  if (action === "submit") {
    await aiAnswerApi.submitVersion(projectId.value, activeProfile.value.id, ver.id);
    ElMessage.success(t("aiAnswer.versions.submitted"));
  } else if (action === "approve") {
    await aiAnswerApi.approveVersion(projectId.value, activeProfile.value.id, ver.id);
    ElMessage.success(t("aiAnswer.versions.approved"));
  } else if (action === "reject") {
    await aiAnswerApi.rejectVersion(projectId.value, activeProfile.value.id, ver.id);
    ElMessage.success(t("aiAnswer.versions.rejected"));
  } else if (action === "publish") {
    await aiAnswerApi.publishVersion(projectId.value, activeProfile.value.id, ver.id, "active");
    ElMessage.success(t("aiAnswer.versions.published"));
  } else if (action === "rollback") {
    await aiAnswerApi.rollbackVersion(projectId.value, activeProfile.value.id, ver.id);
    ElMessage.success(t("aiAnswer.versions.rolledBack"));
  }
  diffDialogOpen.value = false;
  await loadAll();
}

async function runStream() {
  if (!projectId.value || !streamQuery.value.trim()) return;
  streamLoading.value = true;
  streamText.value = "";
  streamAbstain.value = "";
  streamCitations.value = [];
  streamMeta.value = null;
  try {
    await aiAnswerApi.streamPreview(projectId.value, { query: streamQuery.value.trim() }, (ev) => {
      if (ev.type === "meta") {
        streamMeta.value = {
          trigger_reason: String(ev.trigger_reason ?? ""),
          prompt_version: String(ev.prompt_version ?? ""),
        };
      } else if (ev.type === "delta") {
        streamText.value += String(ev.text ?? "");
      } else if (ev.type === "citations" && Array.isArray(ev.citations)) {
        streamCitations.value = ev.citations as AiAnswerCitationDto[];
      } else if (ev.type === "abstain") {
        streamAbstain.value = String(ev.reason ?? "abstained");
      } else if (ev.type === "done") {
        streamMeta.value = {
          ...(streamMeta.value ?? {}),
          ttft_ms: Number(ev.ttft_ms ?? 0),
        };
      }
    });
  } finally {
    streamLoading.value = false;
  }
}

async function sendStreamFeedback(rating: "up" | "down") {
  if (!projectId.value || !streamQuery.value.trim()) return;
  feedbackSending.value = true;
  try {
    await aiAnswerApi.submitFeedback(projectId.value, {
      query: streamQuery.value.trim(),
      rating,
      ...(rating === "down" ? { reason: feedbackReason.value } : {}),
      ...(streamMeta.value?.prompt_version ? { prompt_version: streamMeta.value.prompt_version } : {}),
    });
    ElMessage.success(t("aiAnswer.sandbox.feedbackSaved"));
  } finally {
    feedbackSending.value = false;
  }
}

async function runCompare() {
  if (!projectId.value) return;
  const payload: Record<string, unknown> = {
    left: {
      ...(compareLeftId.value ? { version_id: compareLeftId.value } : {}),
      ...(compareLeftModel.value.trim() ? { model_override: compareLeftModel.value.trim() } : {}),
      ...(compareLeftPrompt.value.trim() ? { system_prompt: compareLeftPrompt.value.trim() } : {}),
    },
    right: {
      ...(compareRightId.value ? { version_id: compareRightId.value } : {}),
      ...(compareRightModel.value.trim() ? { model_override: compareRightModel.value.trim() } : {}),
      ...(compareRightPrompt.value.trim() ? { system_prompt: compareRightPrompt.value.trim() } : {}),
    },
  };
  if (compareSourceMode.value === "query_set" && compareQuerySetId.value) {
    payload.query_set_id = compareQuerySetId.value;
  } else if (compareSourceMode.value === "cluster" && compareClusterId.value) {
    payload.cluster_id = compareClusterId.value;
  } else {
    const queries = compareQueriesText.value
      .split("\n")
      .map((q) => q.trim())
      .filter(Boolean);
    if (queries.length === 0) return;
    payload.queries = queries;
  }
  compareLoading.value = true;
  try {
    compareResult.value = await aiAnswerApi.compareSandbox(projectId.value, payload);
  } finally {
    compareLoading.value = false;
  }
}

async function triggerEvalRound() {
  if (!projectId.value) return;
  evalBusy.value = true;
  try {
    await aiAnswerApi.createEvalRound(projectId.value, {
      queries: compareQueriesText.value
        .split("\n")
        .map((q) => q.trim())
        .filter(Boolean),
    });
    await loadAll();
  } finally {
    evalBusy.value = false;
  }
}

async function triggerGate() {
  if (!projectId.value) return;
  evalBusy.value = true;
  try {
    await aiAnswerApi.runGate(projectId.value, {
      queries: compareQueriesText.value
        .split("\n")
        .map((q) => q.trim())
        .filter(Boolean),
      version_id: versions.value[0]?.id,
    });
    await loadAll();
  } finally {
    evalBusy.value = false;
  }
}

async function pushFailed(gateId: string) {
  if (!projectId.value) return;
  const res = await aiAnswerApi.pushGateToCases(projectId.value, gateId);
  ElMessage.success(t("aiAnswer.eval.pushed", { count: res.pushed }));
}

async function runPatrol() {
  if (!projectId.value) return;
  patrolBusy.value = true;
  try {
    const res = await aiAnswerApi.patrolBadcases(projectId.value, windowDays.value);
    ElMessage.success(
      t("aiAnswer.badcases.patrolDone", {
        scanned: res.scanned_candidates,
        created: res.created_cases,
        clusters: res.clusters_updated,
      }),
    );
    await loadAll();
  } finally {
    patrolBusy.value = false;
  }
}

function jumpToSandbox(cluster: AiAnswerBadcaseClusterDto) {
  compareQueriesText.value = cluster.queries.join("\n");
  activeTab.value = "sandbox";
}

watch(
  () => [projectId.value, optInEnabled.value, windowDays.value],
  () => {
    void loadAll();
  },
);

onMounted(() => {
  const tab = route.query.tab;
  const clusterParam = route.query.cluster_id;
  if (typeof clusterParam === "string" && clusterParam.trim()) {
    compareSourceMode.value = "cluster";
    compareClusterId.value = clusterParam.trim();
    activeTab.value = "sandbox";
  } else if (
    tab === "overview" ||
    tab === "versions" ||
    tab === "sandbox" ||
    tab === "eval" ||
    tab === "badcases"
  ) {
    activeTab.value = tab;
  }
  void loadAll();
});
</script>

<template>
  <div class="sl-stack" data-test="rules-ai-answers-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('nav.sidebar.rules.aiAnswers')"
      :subtitle="t('aiAnswer.subtitle')"
    />

    <EmptyState
      v-if="!optInEnabled"
      data-test="ai-answer-opt-in-disabled"
      :title="t('aiAnswer.optInDisabledTitle')"
      :description="t('aiAnswer.optInDisabledDesc')"
    >
      <template #action>
        <ElButton type="primary" @click="router.push('/admin/projects')">
          {{ t("aiAnswer.goToProjects") }}
        </ElButton>
      </template>
    </EmptyState>

    <template v-else>
      <ElTabs v-model="activeTab" data-test="ai-answer-tabs">
        <!-- Tab 1: Policy & Sources -->
        <ElTabPane name="overview" :label="t('aiAnswer.tabs.overview')">
          <div class="sl-stack">
            <TimeRangeFilter
              v-model="windowDays"
              :presets="[7, 14, 30]"
              :format-preset="(d: number) => `${d}d`"
            />
            <div class="aa-kpi-grid">
              <MetricTile :label="t('aiAnswer.kpi.triggerRate')" :value="fmtPct(resolution?.trigger_rate)" />
              <MetricTile :label="t('aiAnswer.kpi.resolutionRate')" :value="fmtPct(resolution?.session_resolution_rate)" />
              <MetricTile :label="t('aiAnswer.kpi.reformulationRate')" :value="fmtPct(resolution?.query_reformulation_rate)" />
              <MetricTile :label="t('aiAnswer.kpi.positiveRate')" :value="fmtPct(resolution?.explicit_positive_rate)" />
              <MetricTile :label="t('aiAnswer.kpi.citationCtr')" :value="fmtPct(resolution?.citation_ctr)" />
              <MetricTile :label="t('aiAnswer.kpi.p95Ttft')" :value="resolution?.p95_ttft_ms != null ? `${resolution.p95_ttft_ms}ms` : '—'" />
              <MetricTile :label="t('aiAnswer.kpi.avgCost')" :value="fmtUsd(resolution?.avg_cost_usd)" />
            </div>

            <section class="sl-card sl-stack">
              <div class="sl-section-head">
                <h2 class="sl-card__title">{{ t("aiAnswer.profile.title") }}</h2>
                <ElButton size="small" type="primary" @click="openProfileDialog">
                  {{ t("aiAnswer.profile.edit") }}
                </ElButton>
              </div>
              <div class="aa-meta-row" v-if="activeProfile">
                <span>{{ t("aiAnswer.profile.mode") }}: <strong>{{ activeProfile.mode === 'external_service' ? t('aiAnswer.profile.modeExternal') : t('aiAnswer.profile.modeBuiltin') }}</strong></span>
                <span>{{ t("aiAnswer.profile.activeVersion") }}: <strong>{{ activeProfile.active_version || '—' }}</strong></span>
                <span>{{ t("aiAnswer.profile.rolloutPct") }}: <strong>{{ activeProfile.trigger_policy.rollout_pct ?? 100 }}%</strong></span>
                <span>{{ t("aiAnswer.profile.maxQps") }}: <strong>{{ activeProfile.trigger_policy.max_qps ?? 100 }}</strong></span>
              </div>
            </section>

            <section class="sl-card sl-stack">
              <div class="sl-section-head">
                <h2 class="sl-card__title">{{ t("aiAnswer.sources.title") }}</h2>
                <ElButton size="small" type="primary" @click="sourceDialogOpen = true">
                  {{ t("aiAnswer.sources.add") }}
                </ElButton>
              </div>
              <ElTable :data="sources" size="small" :empty-text="t('aiAnswer.sources.empty')">
                <ElTableColumn prop="name" :label="t('aiAnswer.sources.name')" min-width="160" />
                <ElTableColumn prop="slug" :label="t('aiAnswer.sources.slug')" width="140" />
                <ElTableColumn :label="t('aiAnswer.sources.type')" width="160">
                  <template #default="{ row }">{{ sourceTypeLabel(row.source_type) }}</template>
                </ElTableColumn>
                <ElTableColumn :label="t('aiAnswer.sources.health')" width="110">
                  <template #default="{ row }">
                    <StatusBadge
                      :tone="row.last_health_status === 'healthy' ? 'success' : 'neutral'"
                      :label="row.last_health_status || '—'"
                    />
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('aiAnswer.versions.actions')" width="170">
                  <template #default="{ row }">
                    <div class="sl-table-actions">
                      <ElButton link size="small" @click="testSource(row as KnowledgeSourceDto)">
                        {{ t("aiAnswer.sources.test") }}
                      </ElButton>
                      <ElButton link type="danger" size="small" @click="removeSource(row as KnowledgeSourceDto)">
                        {{ t("aiAnswer.sources.delete") }}
                      </ElButton>
                    </div>
                  </template>
                </ElTableColumn>
              </ElTable>
            </section>
          </div>
        </ElTabPane>

        <!-- Tab 2: Immutable Prompt Versions -->
        <ElTabPane name="versions" :label="t('aiAnswer.tabs.versions')">
          <section class="sl-card sl-stack">
            <div class="sl-section-head">
              <h2 class="sl-card__title">{{ t("aiAnswer.versions.title") }}</h2>
              <ElButton size="small" type="primary" :disabled="!activeProfile" @click="openCreateVersion">
                {{ t("aiAnswer.versions.create") }}
              </ElButton>
            </div>
            <ElTable :data="versions" size="small" :empty-text="t('aiAnswer.versions.empty')">
              <ElTableColumn prop="version" :label="t('aiAnswer.versions.version')" min-width="180" />
              <ElTableColumn :label="t('aiAnswer.versions.status')" width="140">
                <template #default="{ row }">
                  <StatusBadge :tone="versionTone(row.status)" :label="row.status" />
                </template>
              </ElTableColumn>
              <ElTableColumn prop="gate_status" :label="t('aiAnswer.versions.gate')" width="100" />
              <ElTableColumn :label="t('aiAnswer.versions.actions')" min-width="320">
                <template #default="{ row }">
                  <div class="sl-table-actions">
                    <ElButton link size="small" @click="openDiff(row as AiAnswerVersionDto)">{{ t("aiAnswer.versions.diff") }}</ElButton>
                    <ElButton v-if="row.status === 'draft'" link size="small" type="primary" @click="versionAction(row as AiAnswerVersionDto, 'submit')">
                      {{ t("aiAnswer.versions.submit") }}
                    </ElButton>
                    <ElButton v-else-if="row.status === 'pending_approval'" link size="small" type="success" @click="versionAction(row as AiAnswerVersionDto, 'approve')">
                      {{ t("aiAnswer.versions.approve") }}
                    </ElButton>
                    <ElButton v-else-if="row.status === 'approved'" link size="small" type="primary" @click="versionAction(row as AiAnswerVersionDto, 'publish')">
                      {{ t("aiAnswer.versions.publish") }}
                    </ElButton>
                    <ElButton
                      v-else-if="row.status === 'published_experiment' || row.status === 'active'"
                      link
                      size="small"
                      type="primary"
                      :data-test="`ai-version-launch-exp-${row.version}`"
                      @click="router.push({ path: '/experiments/list', query: { create: '1', ai_answer_version: row.version } })"
                    >
                      {{ t("aiAnswer.versions.launchExperiment") }}
                    </ElButton>
                    <RowActionsMenu
                      v-if="row.status === 'pending_approval' || row.status === 'approved' || row.status === 'published_experiment'"
                      :test-id="`ai-version-more-${row.version}`"
                    >
                      <ElDropdownItem
                        v-if="row.status === 'pending_approval'"
                        class="is-danger"
                        @click="versionAction(row as AiAnswerVersionDto, 'reject')"
                      >
                        {{ t("aiAnswer.versions.reject") }}
                      </ElDropdownItem>
                      <ElDropdownItem
                        v-if="row.status === 'approved'"
                        :data-test="`ai-version-launch-exp-${row.version}`"
                        @click="router.push({ path: '/experiments/list', query: { create: '1', ai_answer_version: row.version } })"
                      >
                        {{ t("aiAnswer.versions.launchExperiment") }}
                      </ElDropdownItem>
                      <ElDropdownItem
                        v-if="row.status === 'published_experiment'"
                        class="is-danger"
                        @click="versionAction(row as AiAnswerVersionDto, 'rollback')"
                      >
                        {{ t("aiAnswer.versions.rollback") }}
                      </ElDropdownItem>
                    </RowActionsMenu>
                  </div>
                </template>
              </ElTableColumn>
            </ElTable>
          </section>
        </ElTabPane>

        <!-- Tab 3: Live Streaming & Batch Sandbox Diff -->
        <ElTabPane name="sandbox" :label="t('aiAnswer.tabs.sandbox')">
          <div class="sl-stack">
            <section class="sl-card sl-stack">
              <h2 class="sl-card__title">{{ t("aiAnswer.sandbox.streamTitle") }}</h2>
              <div class="aa-inline">
                <ElInput v-model="streamQuery" :placeholder="t('aiAnswer.sandbox.queryPlaceholder')" />
                <ElButton type="primary" :loading="streamLoading" @click="runStream">
                  {{ t("aiAnswer.sandbox.runStream") }}
                </ElButton>
              </div>
              <div v-if="streamAbstain" class="aa-abstain">
                {{ t("aiAnswer.sandbox.abstained", { reason: streamAbstain }) }}
              </div>
              <div v-if="streamText" class="aa-answer-box">
                <div v-if="streamMeta" class="aa-meta-row">
                  <ElTag size="small">{{ streamMeta.trigger_reason }}</ElTag>
                  <span v-if="streamMeta.ttft_ms">TTFT: {{ streamMeta.ttft_ms }}ms</span>
                </div>
                <pre class="aa-pre">{{ streamText }}</pre>
                <div v-if="streamCitations.length > 0" class="aa-citations">
                  <strong>{{ t("aiAnswer.sandbox.citations") }}:</strong>
                  <div v-for="c in streamCitations" :key="c.index" class="aa-citation-row">
                    <ElTag size="small" type="info">[{{ c.index }}] {{ c.source_type }}</ElTag>
                    <span>{{ c.title }} — {{ c.snippet }}</span>
                  </div>
                </div>
                <div class="aa-inline st-1" data-test="ai-answer-feedback-bar">
                  <ElButton size="small" :loading="feedbackSending" data-test="ai-answer-feedback-up" @click="sendStreamFeedback('up')">
                    {{ t("aiAnswer.sandbox.thumbsUp") }}
                  </ElButton>
                  <ElSelect class="st-2" :placeholder="t('common.ph.feedbackReason')" v-model="feedbackReason" size="small">
                    <ElOption value="factual_error" :label="t('aiAnswer.sandbox.reasonFactual')" />
                    <ElOption value="off_topic" :label="t('aiAnswer.sandbox.reasonOffTopic')" />
                    <ElOption value="outdated" :label="t('aiAnswer.sandbox.reasonOutdated')" />
                    <ElOption value="unsolved" :label="t('aiAnswer.sandbox.reasonUnsolved')" />
                  </ElSelect>
                  <ElButton size="small" type="danger" plain :loading="feedbackSending" data-test="ai-answer-feedback-down" @click="sendStreamFeedback('down')">
                    {{ t("aiAnswer.sandbox.thumbsDown") }}
                  </ElButton>
                </div>
              </div>
            </section>

            <section class="sl-card sl-stack">
              <h2 class="sl-card__title">{{ t("aiAnswer.sandbox.compareTitle") }}</h2>
              <div class="aa-inline st-3">
                <ElSelect class="st-4" :placeholder="t('common.ph.sourceMode')" v-model="compareSourceMode" data-test="sandbox-source-mode">
                  <ElOption value="manual" :label="t('aiAnswer.sandbox.sourceManual')" />
                  <ElOption value="query_set" :label="t('aiAnswer.sandbox.sourceQuerySet')" />
                  <ElOption value="cluster" :label="t('aiAnswer.sandbox.sourceCluster')" />
                </ElSelect>
                <ElSelect class="st-5"
                  v-if="compareSourceMode === 'query_set'"
                  v-model="compareQuerySetId"
                  :placeholder="t('aiAnswer.sandbox.selectQuerySet')"
                  clearable
                >
                  <ElOption v-for="qs in querySets" :key="qs.id" :label="qs.name" :value="qs.id" />
                </ElSelect>
                <ElSelect class="st-5"
                  v-else-if="compareSourceMode === 'cluster'"
                  v-model="compareClusterId"
                  :placeholder="t('aiAnswer.sandbox.selectCluster')"
                  clearable
                >
                  <ElOption v-for="cl in badcaseClusters" :key="cl.id" :label="cl.title" :value="cl.id" />
                </ElSelect>
              </div>
              <ElInput
                v-if="compareSourceMode === 'manual'"
                v-model="compareQueriesText"
                type="textarea"
                :rows="3"
                :placeholder="t('aiAnswer.sandbox.queriesLabel')"
              />
              <div class="aa-inline st-3">
                <ElSelect class="st-6" v-model="compareLeftId" :placeholder="t('aiAnswer.sandbox.leftVersion')" clearable>
                  <ElOption v-for="v in versions" :key="v.id" :label="v.version" :value="v.id" />
                </ElSelect>
                <ElInput class="st-4" v-model="compareLeftModel" :placeholder="t('aiAnswer.sandbox.leftModelOverride')" />
                <ElSelect class="st-6" v-model="compareRightId" :placeholder="t('aiAnswer.sandbox.rightVersion')" clearable>
                  <ElOption v-for="v in versions" :key="v.id" :label="v.version" :value="v.id" />
                </ElSelect>
                <ElInput class="st-4" v-model="compareRightModel" :placeholder="t('aiAnswer.sandbox.rightModelOverride')" />
                <ElButton type="primary" :loading="compareLoading" @click="runCompare">
                  {{ t("aiAnswer.sandbox.runCompare") }}
                </ElButton>
              </div>
              <div class="sl-form-grid">
                <ElInput v-model="compareLeftPrompt" type="textarea" :rows="2" :placeholder="t('aiAnswer.sandbox.leftPromptOverride')" />
                <ElInput v-model="compareRightPrompt" type="textarea" :rows="2" :placeholder="t('aiAnswer.sandbox.rightPromptOverride')" />
              </div>
              <div v-if="compareResult" class="aa-meta-row">
                <span>{{ t("aiAnswer.sandbox.deltaOverall") }}: <strong>{{ compareResult.summary.avg_overall_delta }}</strong></span>
                <span>{{ t("aiAnswer.sandbox.deltaTtft") }}: <strong>{{ compareResult.summary.avg_ttft_delta_ms }}ms</strong></span>
                <span>{{ t("aiAnswer.sandbox.deltaCost") }}: <strong>{{ fmtUsd(compareResult.summary.avg_cost_delta_usd) }}</strong></span>
              </div>
              <ElTable
                v-if="compareResult"
                :data="compareResult.items"
                size="small"
                :empty-text="t('aiAnswer.sandbox.empty')"
              >
                <ElTableColumn prop="query" label="Query" min-width="140" />
                <ElTableColumn :label="t('aiAnswer.sandbox.winner')" width="90">
                  <template #default="{ row }">
                    <ElTag size="small">{{ row.winner }}</ElTag>
                  </template>
                </ElTableColumn>
                <ElTableColumn prop="overall_delta" :label="t('aiAnswer.sandbox.deltaOverall')" width="95" />
                <ElTableColumn prop="ttft_delta_ms" :label="t('aiAnswer.sandbox.deltaTtft')" width="95" />
                <ElTableColumn label="A" min-width="210">
                  <template #default="{ row }">
                    <div>{{ row.left.answer_text.slice(0, 120) }}</div>
                    <div class="sl-inline sl-wrap st-7">
                      <ElTag v-for="c in row.left.citations" :key="c.index" size="small" type="info">
                        [{{ c.index }}] {{ c.source_type }}
                      </ElTag>
                    </div>
                  </template>
                </ElTableColumn>
                <ElTableColumn label="B" min-width="210">
                  <template #default="{ row }">
                    <div>{{ row.right.answer_text.slice(0, 120) }}</div>
                    <div class="sl-inline sl-wrap st-7">
                      <ElTag v-for="c in row.right.citations" :key="c.index" size="small" type="info">
                        [{{ c.index }}] {{ c.source_type }}
                      </ElTag>
                    </div>
                  </template>
                </ElTableColumn>
              </ElTable>
            </section>
          </div>
        </ElTabPane>

        <!-- Tab 4: 5-Dim Eval & Regression Gates -->
        <ElTabPane name="eval" :label="t('aiAnswer.tabs.eval')">
          <div class="sl-stack">
            <section class="sl-card sl-stack">
              <div class="sl-section-head">
                <h2 class="sl-card__title">{{ t("aiAnswer.eval.title") }}</h2>
                <div class="aa-inline">
                  <ElButton size="small" :loading="evalBusy" @click="triggerEvalRound">
                    {{ t("aiAnswer.eval.runRound") }}
                  </ElButton>
                  <ElButton size="small" type="primary" :loading="evalBusy" @click="triggerGate">
                    {{ t("aiAnswer.eval.runGate") }}
                  </ElButton>
                </div>
              </div>
              <ElTable :data="evalRounds" size="small">
                <ElTableColumn prop="name" label="Name" min-width="180" />
                <ElTableColumn :label="t('aiAnswer.eval.faithfulness')" width="100">
                  <template #default="{ row }">{{ fmtPct(row.summary.avg_faithfulness) }}</template>
                </ElTableColumn>
                <ElTableColumn :label="t('aiAnswer.eval.citation')" width="100">
                  <template #default="{ row }">{{ fmtPct(row.summary.avg_citation_accuracy) }}</template>
                </ElTableColumn>
                <ElTableColumn :label="t('aiAnswer.eval.relevance')" width="100">
                  <template #default="{ row }">{{ fmtPct(row.summary.avg_relevance_completeness) }}</template>
                </ElTableColumn>
                <ElTableColumn :label="t('aiAnswer.eval.trigger')" width="100">
                  <template #default="{ row }">{{ fmtPct(row.summary.avg_trigger_appropriateness) }}</template>
                </ElTableColumn>
                <ElTableColumn :label="t('aiAnswer.eval.safety')" width="90">
                  <template #default="{ row }">{{ fmtPct(row.summary.avg_safety_tone) }}</template>
                </ElTableColumn>
                <ElTableColumn prop="summary.severe_hallucination_count" :label="t('aiAnswer.eval.hallucinations')" width="100" />
              </ElTable>
            </section>

            <section class="sl-card sl-stack">
              <h2 class="sl-card__title">{{ t("aiAnswer.eval.gatesTitle") }}</h2>
              <ElTable :data="gates" size="small">
                <ElTableColumn prop="gate_run_id" label="Gate ID" min-width="160" />
                <ElTableColumn label="Verdict" width="110">
                  <template #default="{ row }">
                    <StatusBadge :tone="row.verdict === 'passed' ? 'success' : 'danger'" :label="row.verdict || '—'" />
                  </template>
                </ElTableColumn>
                <ElTableColumn :label="t('aiAnswer.versions.actions')" width="180">
                  <template #default="{ row }">
                    <ElButton
                      v-if="row.regressed_queries?.length"
                      link
                      type="primary"
                      size="small"
                      @click="pushFailed(row.gate_run_id)"
                    >
                      {{ t("aiAnswer.eval.pushCases") }}
                    </ElButton>
                  </template>
                </ElTableColumn>
              </ElTable>
            </section>
          </div>
        </ElTabPane>

        <!-- Tab 5: 4-Track Badcase Patrol -->
        <ElTabPane name="badcases" :label="t('aiAnswer.tabs.badcases')">
          <section class="sl-card sl-stack">
            <div class="sl-section-head">
              <h2 class="sl-card__title">{{ t("aiAnswer.badcases.title") }}</h2>
              <ElButton size="small" type="primary" :loading="patrolBusy" @click="runPatrol">
                {{ t("aiAnswer.badcases.patrol") }}
              </ElButton>
            </div>
            <EmptyState
              v-if="badcaseClusters.length === 0"
              :title="t('aiAnswer.badcases.empty')"
            />
            <ElTable v-else :data="badcaseClusters" size="small">
              <ElTableColumn prop="title" label="Cluster" min-width="180" />
              <ElTableColumn :label="t('aiAnswer.badcases.track')" width="170">
                <template #default="{ row }">
                  <ElTag size="small">
                    {{ t(`aiAnswer.badcases.tracks.${row.ai_answer_brief?.track || 'data_engineering'}`) }}
                  </ElTag>
                </template>
              </ElTableColumn>
              <ElTableColumn prop="case_count" label="Cases" width="80" />
              <ElTableColumn :label="t('aiAnswer.badcases.promptDiff')" min-width="240">
                <template #default="{ row }">
                  {{ row.ai_answer_brief?.prompt_revision_diff?.after || row.ai_answer_brief?.suggested_action || '—' }}
                </template>
              </ElTableColumn>
              <ElTableColumn :label="t('aiAnswer.versions.actions')" width="140">
                <template #default="{ row }">
                  <ElButton link type="primary" size="small" @click="jumpToSandbox(row as AiAnswerBadcaseClusterDto)">
                    {{ t("aiAnswer.badcases.jumpSandbox") }}
                  </ElButton>
                </template>
              </ElTableColumn>
            </ElTable>
          </section>
        </ElTabPane>
      </ElTabs>
    </template>

    <!-- Profile Edit Dialog -->
    <ElDialog v-model="profileDialogOpen" :title="t('aiAnswer.profile.edit')" width="560px" align-center>
      <ElForm label-position="top">
        <FormSection :title="t('aiAnswer.profile.title')">
          <ElFormItem :label="t('aiAnswer.profile.mode')">
            <ElSelect :placeholder="t('common.ph.answerMode')" v-model="profileForm.mode">
              <ElOption value="builtin_rag" :label="t('aiAnswer.profile.modeBuiltin')" />
              <ElOption value="external_service" :label="t('aiAnswer.profile.modeExternal')" />
            </ElSelect>
          </ElFormItem>
          <ElFormItem v-if="profileForm.mode === 'external_service'" :label="t('aiAnswer.profile.externalUrl')">
            <ElInput v-model="profileForm.external_endpoint_url" />
          </ElFormItem>
          <ElFormItem :label="t('aiAnswer.profile.rolloutPct')">
            <ElInputNumber v-model="profileForm.rollout_pct" :min="0" :max="100" />
          </ElFormItem>
          <ElFormItem :label="t('aiAnswer.profile.maxQps')">
            <ElInputNumber v-model="profileForm.max_qps" :min="1" :max="10000" />
          </ElFormItem>
          <ElFormItem :label="t('aiAnswer.profile.dailyBudget')">
            <ElInputNumber v-model="profileForm.daily_cost_budget_usd" :min="1" :max="10000" />
          </ElFormItem>
          <ElFormItem :label="t('aiAnswer.profile.blocklist')">
            <ElInput v-model="profileForm.blocklist_terms" />
          </ElFormItem>
          <ElFormItem :label="t('aiAnswer.profile.allowlist')">
            <ElInput v-model="profileForm.allowlist_terms" />
          </ElFormItem>
        </FormSection>
      </ElForm>
      <template #footer>
        <ElButton @click="profileDialogOpen = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" @click="saveProfile">{{ t("common.save") }}</ElButton>
      </template>
    </ElDialog>

    <!-- Add Knowledge Source Dialog -->
    <ElDialog v-model="sourceDialogOpen" :title="t('aiAnswer.sources.add')" width="520px" align-center>
      <ElForm label-position="top">
        <ElFormItem :label="t('aiAnswer.sources.name')">
          <ElInput v-model="sourceForm.name" />
        </ElFormItem>
        <ElFormItem :label="t('aiAnswer.sources.slug')">
          <ElInput v-model="sourceForm.slug" />
        </ElFormItem>
        <ElFormItem :label="t('aiAnswer.sources.type')">
          <ElSelect :placeholder="t('common.ph.sourceType')" v-model="sourceForm.source_type">
            <ElOption value="serp_top_k" :label="t('aiAnswer.sources.typeSerp')" />
            <ElOption value="external_http_retriever" :label="t('aiAnswer.sources.typeKb')" />
            <ElOption value="structured_tool_source" :label="t('aiAnswer.sources.typeTool')" />
          </ElSelect>
        </ElFormItem>
        <ElFormItem :label="t('aiAnswer.sources.endpoint')">
          <ElInput v-model="sourceForm.endpoint_url" />
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton @click="sourceDialogOpen = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" @click="createSource">{{ t("common.save") }}</ElButton>
      </template>
    </ElDialog>

    <!-- Create Prompt Version Dialog (5 Locked Elements) -->
    <ElDialog v-model="versionDialogOpen" :title="t('aiAnswer.versions.create')" width="720px" align-center data-test="ai-answer-version-dialog">
      <ElForm label-position="top">
        <FormSection :title="t('aiAnswer.versions.sectionPrompt')">
          <ElFormItem :label="t('aiAnswer.versions.systemPrompt')">
            <ElInput v-model="versionForm.system_prompt" type="textarea" :rows="4" />
          </ElFormItem>
          <ElFormItem :label="t('aiAnswer.versions.userTemplate')">
            <ElInput v-model="versionForm.user_template" type="textarea" :rows="3" />
          </ElFormItem>
        </FormSection>
        <FormSection :title="t('aiAnswer.versions.sectionContext')">
          <ElFormItem :label="t('aiAnswer.versions.sourceSlugs')">
            <ElSelect class="sl-w-full" :placeholder="t('common.ph.sourceSlugs')" v-model="versionForm.source_slugs" multiple clearable>
              <ElOption v-for="s in sources" :key="s.slug" :label="`${s.name} (${s.slug})`" :value="s.slug" />
            </ElSelect>
          </ElFormItem>
          <div class="sl-form-grid">
            <ElFormItem :label="t('aiAnswer.versions.serpTopK')">
              <ElInputNumber v-model="versionForm.serp_top_k" :min="0" :max="20" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.versions.maxTotalChars')">
              <ElInputNumber v-model="versionForm.max_total_chars" :min="500" :max="20000" :step="500" />
            </ElFormItem>
          </div>
        </FormSection>
        <FormSection :title="t('aiAnswer.versions.sectionModel')">
          <div class="sl-form-grid">
            <ElFormItem :label="t('aiAnswer.versions.provider')">
              <ElSelect class="sl-w-full" :placeholder="t('common.ph.llmProvider')" v-model="versionForm.provider_id" clearable>
                <ElOption v-for="p in llmProviders" :key="p.id" :label="`${p.name} (${p.model})`" :value="p.id" />
              </ElSelect>
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.versions.modelOverride')">
              <ElInput v-model="versionForm.model" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.versions.temperature')">
              <ElInputNumber v-model="versionForm.temperature" :min="0" :max="2" :step="0.1" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.versions.maxTokens')">
              <ElInputNumber v-model="versionForm.max_tokens" :min="64" :max="4096" :step="64" />
            </ElFormItem>
          </div>
        </FormSection>
        <FormSection :title="t('aiAnswer.versions.sectionPolicy')">
          <div class="sl-form-grid">
            <ElFormItem :label="t('aiAnswer.profile.rolloutPct')">
              <ElInputNumber v-model="versionForm.rollout_pct" :min="0" :max="100" />
            </ElFormItem>
            <ElFormItem :label="t('aiAnswer.versions.minEvidence')">
              <ElInputNumber v-model="versionForm.min_evidence_count" :min="0" :max="10" />
            </ElFormItem>
          </div>
        </FormSection>
        <FormSection :title="t('aiAnswer.versions.sectionGuardrails')">
          <div class="sl-form-grid">
            <ElFormItem :label="t('aiAnswer.versions.ttftTimeoutMs')">
              <ElInputNumber v-model="versionForm.ttft_timeout_ms" :min="500" :max="15000" :step="500" />
            </ElFormItem>
            <ElFormItem>
              <ElCheckbox v-model="versionForm.verify_citations">{{ t("aiAnswer.versions.verifyCitations") }}</ElCheckbox>
              <ElCheckbox v-model="versionForm.abstain_on_insufficient_evidence">{{ t("aiAnswer.versions.abstainInsufficient") }}</ElCheckbox>
            </ElFormItem>
          </div>
        </FormSection>
      </ElForm>
      <template #footer>
        <ElButton @click="versionDialogOpen = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" @click="createVersion">{{ t("common.save") }}</ElButton>
      </template>
    </ElDialog>

    <!-- Diff & Approval Dialog -->
    <ElDialog v-model="diffDialogOpen" :title="t('aiAnswer.versions.diffTitle')" width="640px" align-center>
      <div v-if="diffData" class="sl-stack">
        <div class="aa-meta-row">
          <span>{{ diffData.base_version || '—' }} → <strong>{{ diffData.target_version }}</strong></span>
          <span>Changed: {{ diffData.changed_count }}</span>
        </div>
        <pre class="aa-diff-box"><template v-for="(line, idx) in diffData.system_prompt_lines" :key="idx"><span :class="`aa-diff--${line.kind}`">{{ line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  ' }}{{ line.line }}
</span></template></pre>
      </div>
      <template #footer>
        <ElButton @click="diffDialogOpen = false">{{ t("common.close") }}</ElButton>
        <ElButton
          v-if="diffTarget?.status === 'pending_approval'"
          type="success"
          @click="diffTarget && versionAction(diffTarget, 'approve')"
        >
          {{ t("aiAnswer.versions.approve") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.st-1 {
  margin-top: 8px;
  flex-wrap: wrap;
}

.st-2 {
  width: 150px;
}

.st-3 {
  flex-wrap: wrap;
}

.st-4 {
  width: 180px;
}

.st-5 {
  min-width: 240px;
}

.st-6 {
  min-width: 190px;
}

.st-7 {
  gap: 4px;
  margin-top: 4px;
}
.aa-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: var(--space-3);
}
.aa-meta-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4);
  font-size: 13px;
  color: var(--text-secondary);
}
.aa-inline {
  display: flex;
  gap: var(--space-2);
  align-items: center;
}
.aa-answer-box {
  background: var(--surface-muted);
  border-radius: var(--radius-md);
  padding: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.aa-pre {
  margin: 0;
  white-space: pre-wrap;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.6;
}
.aa-citations {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
}
.aa-citation-row {
  display: flex;
  gap: 8px;
  align-items: flex-start;
}
.aa-abstain {
  color: var(--text-secondary);
  font-size: 13px;
  padding: var(--space-2);
  background: var(--surface-muted);
  border-radius: var(--radius-sm);
}
.aa-diff-box {
  margin: 0;
  padding: var(--space-3);
  background: var(--surface-muted);
  border-radius: var(--radius-md);
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-x: auto;
}
.aa-diff--add {
  color: #16a34a;
}
.aa-diff--remove {
  color: #dc2626;
}
</style>
