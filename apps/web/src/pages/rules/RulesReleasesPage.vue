<script setup lang="ts">
import { ElButton, ElDialog, ElDropdown, ElDropdownItem, ElDropdownMenu, ElInput, ElMessage, ElTabPane, ElTable, ElTableColumn, ElTabs, ElSelect, ElOption } from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute } from "vue-router";
import {
  evalApi,
  platformApi,
  rulesApi,
  type ApprovalPolicyMode,
  type EvalRound,
  type PipelineStageDefinition,
  type PipelineVersion,
  type QuerySet,
  type RuleRelease,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useAuthStore } from "../../stores/auth";
import { useProjectStore } from "../../stores/project";
import PipelineSwimlane from "../../components/rules/PipelineSwimlane.vue";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import FilterBar from "../../ui-kit/FilterBar.vue";
import { formatTime, prettyJson } from "../../utils/format";
import { formatRulePayload } from "../../utils/ruleFormat";

const { t, te } = useI18n();
const route = useRoute();
const auth = useAuthStore();
const projectStore = useProjectStore();

const policyMode = computed<ApprovalPolicyMode>(
  () => projectStore.activeProject?.approval_policy?.mode ?? "dual_review",
);
const selfApproveAllowed = computed(() => policyMode.value === "self_review");
const policyLabel = computed(() => {
  if (policyMode.value === "self_review") return t("rules.releases.policySelfReview");
  if (policyMode.value === "gate_auto_admit") return t("rules.releases.policyGateAutoAdmit");
  return t("rules.releases.policyDualReview");
});
const policyHint = computed(() => {
  if (policyMode.value === "self_review") return t("rules.releases.policySelfReviewHint");
  if (policyMode.value === "gate_auto_admit") return t("rules.releases.policyGateAutoAdmitHint");
  return t("rules.releases.policyDualReviewHint");
});

const routeVersion = typeof route.query.version === "string" ? route.query.version : "";
const activeTab = ref<"pipelines" | "rulesets">(
  route.query.tab === "pipelines" ? "pipelines" : "rulesets",
);
const statusFilter = ref("");
const searchKeyword = ref(routeVersion);

const RELEASE_STATUSES = [
  "draft",
  "pending_gate",
  "pending_approval",
  "published_experiment",
  "active",
  "superseded",
  "rolled_back",
] as const;

const pipelineReleasesState = useAsyncData(
  () =>
    rulesApi.listPipelineReleases(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as PipelineVersion[],
);
const rulesetReleasesState = useAsyncData(
  () =>
    rulesApi.listReleases(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as RuleRelease[],
);

const pendingPipelineCount = computed(
  () =>
    pipelineReleasesState.data.value.filter((v) => v.status === "pending_approval").length,
);
const pendingRulesetCount = computed(
  () =>
    rulesetReleasesState.data.value.filter((r) => r.status === "pending_approval").length,
);

const filteredPipelineReleases = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase();
  return pipelineReleasesState.data.value.filter((row) => {
    if (statusFilter.value && row.status !== statusFilter.value) return false;
    if (kw) {
      const text = `${row.pipeline_version} ${row.profile_name ?? ""} ${row.slug}`.toLowerCase();
      if (!text.includes(kw)) return false;
    }
    return true;
  });
});

const filteredRulesetReleases = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase();
  return rulesetReleasesState.data.value.filter((row) => {
    if (statusFilter.value && row.status !== statusFilter.value) return false;
    if (kw) {
      const text = `${row.ruleset_version} ${row.ruleset_slug}`.toLowerCase();
      if (!text.includes(kw)) return false;
    }
    return true;
  });
});

function isSelfRequested(row: {
  approval_requested_by?: string | null;
  approval?: { requested_by?: string | null } | null;
}): boolean {
  const currentUserId = auth.user?.id;
  if (!currentUserId) return false;
  return (
    row.approval_requested_by === currentUserId ||
    row.approval?.requested_by === currentUserId
  );
}

const actionError = ref("");
const busyKey = ref("");

// Pipeline review dialog
const pipelineDetailVisible = ref(false);
const activePipelineRelease = ref<PipelineVersion | null>(null);

// Ruleset review dialog
const detailVisible = ref(false);
const activeRelease = ref<RuleRelease | null>(null);

// Decision modal
const decisionVisible = ref(false);
const decisionTargetKind = ref<"pipeline" | "ruleset">("ruleset");
const decisionMode = ref<"approve" | "reject">("approve");
const decisionVersion = ref("");
const decisionComment = ref("");
const decisionSubmitting = ref(false);
const decisionError = ref("");

// Activate confirmation modal
const activateVisible = ref(false);
const activateTargetKind = ref<"pipeline" | "ruleset">("ruleset");
const activateVersion = ref("");
const activateSubmitting = ref(false);

// Rollback modal
const rollbackVisible = ref(false);
const rollbackTargetKind = ref<"pipeline" | "ruleset">("ruleset");
const rollbackVersion = ref("");
const rollbackReason = ref("");
const rollbackSubmitting = ref(false);
const rollbackError = ref("");

// Gate modal
const baselineRounds = ref<EvalRound[]>([]);
const gateQuerySets = ref<QuerySet[]>([]);
const gateVisible = ref(false);
const gateSubmitting = ref(false);
const gateError = ref("");
const gateVersion = ref("");
const gateProjectId = ref("");
const gateForm = reactive({
  baselineRoundId: "",
  querySetId: "",
  mode: "fast_llm" as "fast_llm" | "hybrid_async",
  queriesText: "",
});

function statusLabel(status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `rules.releases.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function statusTone(status: unknown): StatusTone {
  if (status === "active") return "success";
  if (status === "published_experiment" || status === "pending_approval") return "accent";
  if (status === "pending_gate" || status === "draft") return "warning";
  if (status === "rolled_back") return "danger";
  if (status === "superseded") return "neutral";
  return "info";
}

function verdictLabel(verdict: unknown): string {
  if (verdict === "pass" || verdict === "fail" || verdict === "inconclusive") {
    return t(`rules.releases.verdicts.${verdict}`);
  }
  return t("rules.releases.gateVerdictNone");
}

function verdictTone(verdict: unknown): StatusTone {
  if (verdict === "pass") return "success";
  if (verdict === "fail") return "danger";
  if (verdict === "inconclusive") return "warning";
  return "neutral";
}

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  return te(key) ? t(key) : type;
}

function matchModeLabel(mode: string): string {
  const key = `rules.matchModes.${mode}`;
  return te(key) ? t(key) : mode;
}

function stageKindLabel(kind: string): string {
  const key = `rules.pipeline.kinds.${kind}`;
  return te(key) ? t(key) : kind;
}

interface CompiledRuleEntry {
  rule_id: string;
  type: string;
  match?: { mode?: string; pattern?: string };
  priority?: number;
  payload?: Record<string, unknown>;
}

function extractCompiledRules(release: RuleRelease | null): CompiledRuleEntry[] {
  const payload = release?.compiled_payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const rules = (payload as { rules?: unknown }).rules;
  return Array.isArray(rules) ? (rules as CompiledRuleEntry[]) : [];
}

const activeRulesetDiff = computed(() => {
  const target = activeRelease.value;
  if (!target) return null;
  const baseline = rulesetReleasesState.data.value.find(
    (r) =>
      r.ruleset_id === target.ruleset_id &&
      r.status === "active" &&
      r.ruleset_version !== target.ruleset_version,
  );
  const targetRules = extractCompiledRules(target);
  if (!baseline) {
    return { hasBaseline: false, added: targetRules, removed: [] as CompiledRuleEntry[], modified: [] as CompiledRuleEntry[] };
  }
  const baseRules = extractCompiledRules(baseline);
  const keyOf = (r: CompiledRuleEntry) =>
    r.rule_id || `${r.type}:${r.match?.mode ?? ""}:${r.match?.pattern ?? ""}`;
  const baseMap = new Map(baseRules.map((r) => [keyOf(r), r]));
  const targetMap = new Map(targetRules.map((r) => [keyOf(r), r]));
  const added: CompiledRuleEntry[] = [];
  const modified: CompiledRuleEntry[] = [];
  const removed: CompiledRuleEntry[] = [];
  for (const r of targetRules) {
    const prev = baseMap.get(keyOf(r));
    if (!prev) added.push(r);
    else if (JSON.stringify(prev) !== JSON.stringify(r)) modified.push(r);
  }
  for (const r of baseRules) {
    if (!targetMap.has(keyOf(r))) removed.push(r);
  }
  return { hasBaseline: true, baselineVersion: baseline.ruleset_version, added, removed, modified };
});

const activePipelineBaselineStages = computed<PipelineStageDefinition[]>(() => {
  const target = activePipelineRelease.value;
  if (!target) return [];
  const baseline = pipelineReleasesState.data.value.find(
    (v) =>
      v.profile_id === target.profile_id &&
      v.status === "active" &&
      v.pipeline_version !== target.pipeline_version,
  );
  return baseline?.definition?.stages ?? [];
});

const activePipelineDiff = computed(() => {
  const target = activePipelineRelease.value;
  if (!target) return null;
  const baseline = pipelineReleasesState.data.value.find(
    (v) =>
      v.profile_id === target.profile_id &&
      v.status === "active" &&
      v.pipeline_version !== target.pipeline_version,
  );
  const targetStages = target.definition?.stages ?? [];
  if (!baseline) {
    return {
      hasBaseline: false,
      added: targetStages,
      removed: [] as PipelineStageDefinition[],
      modified: [] as PipelineStageDefinition[],
    };
  }
  const baseStages = baseline.definition?.stages ?? [];
  const baseMap = new Map(baseStages.map((s) => [s.stage_id, s]));
  const targetMap = new Map(targetStages.map((s) => [s.stage_id, s]));
  const added: PipelineStageDefinition[] = [];
  const modified: PipelineStageDefinition[] = [];
  const removed: PipelineStageDefinition[] = [];
  for (const s of targetStages) {
    const prev = baseMap.get(s.stage_id);
    if (!prev) added.push(s);
    else if (JSON.stringify(prev) !== JSON.stringify(s)) modified.push(s);
  }
  for (const s of baseStages) {
    if (!targetMap.has(s.stage_id)) removed.push(s);
  }
  return { hasBaseline: true, baselineVersion: baseline.pipeline_version, added, removed, modified };
});

async function reloadAll() {
  actionError.value = "";
  await Promise.all([pipelineReleasesState.run(), rulesetReleasesState.run()]);
}

function openDecision(kind: "pipeline" | "ruleset", mode: "approve" | "reject", version: string) {
  decisionTargetKind.value = kind;
  decisionMode.value = mode;
  decisionVersion.value = version;
  decisionComment.value = "";
  decisionError.value = "";
  decisionVisible.value = true;
}

async function submitDecision() {
  decisionError.value = "";
  decisionSubmitting.value = true;
  try {
    const comment = decisionComment.value.trim() || undefined;
    if (decisionTargetKind.value === "pipeline") {
      if (decisionMode.value === "approve") {
        await rulesApi.approvePipelineVersion(decisionVersion.value, comment);
      } else {
        await rulesApi.rejectPipelineVersion(decisionVersion.value, comment);
      }
    } else {
      if (decisionMode.value === "approve") {
        await rulesApi.approveRelease(decisionVersion.value, comment);
      } else {
        await rulesApi.rejectRelease(decisionVersion.value, comment);
      }
    }
    ElMessage.success(
      decisionMode.value === "approve"
        ? t("rules.releases.approved")
        : t("rules.releases.rejected"),
    );
    decisionVisible.value = false;
    pipelineDetailVisible.value = false;
    detailVisible.value = false;
    await reloadAll();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("human_approval_required") || /human/i.test(message)) {
      decisionError.value = t("rules.releases.humanApprovalRequired");
    } else if (message.includes("dual_approval_required")) {
      decisionError.value = t("rules.ia.selfApproveDisabledHint");
    } else {
      decisionError.value = `${t("rules.releases.actionFailed")}${message ? `: ${message}` : ""}`;
    }
  } finally {
    decisionSubmitting.value = false;
  }
}

function openActivateConfirm(kind: "pipeline" | "ruleset", version: string) {
  activateTargetKind.value = kind;
  activateVersion.value = version;
  activateVisible.value = true;
}

async function confirmActivate() {
  activateSubmitting.value = true;
  actionError.value = "";
  try {
    if (activateTargetKind.value === "pipeline") {
      await rulesApi.activatePipelineVersionByVersion(activateVersion.value);
    } else {
      await rulesApi.activateRelease(activateVersion.value);
    }
    ElMessage.success(t("rules.releases.activated"));
    activateVisible.value = false;
    pipelineDetailVisible.value = false;
    detailVisible.value = false;
    await reloadAll();
  } catch {
    actionError.value = t("rules.releases.actionFailed");
  } finally {
    activateSubmitting.value = false;
  }
}

function openRollback(kind: "pipeline" | "ruleset", version: string) {
  rollbackTargetKind.value = kind;
  rollbackVersion.value = version;
  rollbackReason.value = "";
  rollbackError.value = "";
  rollbackVisible.value = true;
}

async function submitRollback() {
  rollbackError.value = "";
  rollbackSubmitting.value = true;
  try {
    const reason = rollbackReason.value.trim() || undefined;
    if (rollbackTargetKind.value === "pipeline") {
      await rulesApi.rollbackPipelineVersion(rollbackVersion.value, reason);
    } else {
      await rulesApi.rollbackRelease(rollbackVersion.value, reason);
    }
    ElMessage.success(t("rules.releases.rolledBack"));
    rollbackVisible.value = false;
    await reloadAll();
  } catch {
    rollbackError.value = t("rules.releases.actionFailed");
  } finally {
    rollbackSubmitting.value = false;
  }
}

async function submitPipelineApproval(version: string) {
  busyKey.value = version;
  actionError.value = "";
  try {
    await rulesApi.submitPipelineApproval(version);
    ElMessage.success(`${t("rules.ia.releasesSubmittedPrefix")}${version}`);
    await reloadAll();
  } catch {
    actionError.value = t("rules.releases.actionFailed");
  } finally {
    busyKey.value = "";
  }
}

function extractRulesQueries(release: RuleRelease | null): string[] {
  const rules = extractCompiledRules(release);
  const queries: string[] = [];
  for (const rule of rules) {
    const pattern = typeof rule.match?.pattern === "string" ? rule.match.pattern.trim() : "";
    if (pattern && !queries.includes(pattern)) queries.push(pattern);
  }
  return queries;
}

async function openGateDialog(release: RuleRelease) {
  gateVersion.value = release.ruleset_version;
  gateProjectId.value = release.project_id || projectStore.activeProjectId;
  gateForm.baselineRoundId = "";
  gateForm.querySetId = "";
  gateForm.mode = "fast_llm";
  gateForm.queriesText = extractRulesQueries(release).join("\n");
  gateError.value = "";
  gateVisible.value = true;
  if (gateProjectId.value) {
    const [rList, qsList] = await Promise.all([
      evalApi.listProjectRounds(gateProjectId.value).catch(() => [] as EvalRound[]),
      platformApi.listQuerySets({ project_id: gateProjectId.value }).catch(() => [] as QuerySet[]),
    ]);
    baselineRounds.value = rList;
    gateQuerySets.value = qsList;
  }
}

async function submitGate() {
  gateError.value = "";
  const queries = gateForm.queriesText
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!gateForm.querySetId && queries.length === 0) {
    gateError.value = t("rules.releases.queriesRequired");
    return;
  }
  const release = rulesetReleasesState.data.value.find(
    (entry) => entry.ruleset_version === gateVersion.value,
  );
  if (!release) return;
  gateSubmitting.value = true;
  try {
    const request: Record<string, unknown> = {
      idempotency_key: `rel-gate-${gateVersion.value}-${Date.now()}`,
      mode: gateForm.mode,
      env: "primary",
      top_k: 10,
      source_ref: {
        system: "rulepilot",
        ruleset_id: release.ruleset_id,
        ruleset_version: gateVersion.value,
      },
      ...(gateForm.querySetId
        ? { query_set_id: gateForm.querySetId }
        : {
            queries: queries.map((query) => ({
              query,
              role: "target",
              baseline_items: [],
              candidate_items: [],
            })),
          }),
    };
    if (gateForm.baselineRoundId) request.baseline_round_id = gateForm.baselineRoundId;
    await rulesApi.requestGate(gateVersion.value, {
      project_id: gateProjectId.value,
      request,
    });
    gateVisible.value = false;
    ElMessage.success(t("rules.releases.gateRequested"));
    await reloadAll();
  } catch {
    gateError.value = t("rules.releases.gateRequestFailed");
  } finally {
    gateSubmitting.value = false;
  }
}

async function openRulesetDetail(release: RuleRelease) {
  activeRelease.value = release;
  detailVisible.value = true;
  try {
    activeRelease.value = await rulesApi.getRelease(release.ruleset_version);
  } catch {
    // keep cached row
  }
}

function openPipelineDetail(row: PipelineVersion) {
  activePipelineRelease.value = row;
  pipelineDetailVisible.value = true;
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void reloadAll();
  },
);

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await reloadAll();
  const focusVersion =
    typeof route.query.ruleset_version === "string" ? route.query.ruleset_version.trim() : "";
  if (focusVersion) {
    activeTab.value = "rulesets";
    const matching = rulesetReleasesState.data.value.find(
      (row) => row.ruleset_version === focusVersion,
    );
    if (matching) await openRulesetDetail(matching);
  }
});

function resetReleaseFilters() {
  statusFilter.value = "";
  searchKeyword.value = "";
}
</script>

<template>
  <div class="sl-stack" data-test="rules-releases-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('rules.releases.title')"
      :subtitle="t('rules.ia.releasesSubtitle')"
    />

    <div class="sl-card sl-inline sl-wrap" data-test="rules-releases-inbox-banner">
      <span class="sl-field__hint">{{ t("nav.sidebar.rules.inboxBanner") }}</span>
      <RouterLink to="/inbox?category=release" data-test="rules-releases-to-inbox">
        {{ t("nav.sidebar.rules.inboxBannerLink") }}
      </RouterLink>
    </div>

    <p v-if="actionError" class="sl-form-error" role="alert" data-test="release-action-error">
      {{ actionError }}
    </p>

    <section class="sl-card sl-stack">
      <div class="sl-inline sl-wrap" data-test="releases-approval-policy">
        <span class="sl-field__label">{{ t("rules.releases.policyLabel") }}</span>
        <StatusBadge :label="policyLabel" tone="info" />
        <span class="sl-field__hint">{{ policyHint }}</span>
      </div>
      <div class="sl-inline sl-between">
        <ElTabs v-model="activeTab" data-test="releases-tabs">
          <ElTabPane
            :label="`${t('rules.ia.releasesTabRulesets')}${pendingRulesetCount > 0 ? ` ${t('rules.ia.pendingApprovalSuffix', { count: pendingRulesetCount })}` : ''}`"
            name="rulesets"
          />
          <ElTabPane
            :label="`${t('rules.ia.releasesTabPipelines')}${pendingPipelineCount > 0 ? ` ${t('rules.ia.pendingApprovalSuffix', { count: pendingPipelineCount })}` : ''}`"
            name="pipelines"
          />
        </ElTabs>

        <FilterBar
          class="releases-filter-bar"
          :applied-count="(statusFilter ? 1 : 0) + (searchKeyword ? 1 : 0)"
          @reset="resetReleaseFilters"
        >
          <ElSelect
            v-model="statusFilter"
            data-test="releases-status-filter"
            size="small"
            class="sl-w-md"
            :empty-values="[undefined, null]"
            :placeholder="t('rules.ia.releasesAllStatuses')"
          >
            <ElOption value="" :label="t('rules.ia.releasesAllStatuses')" />
            <ElOption v-for="st in RELEASE_STATUSES" :key="st" :value="st" :label="statusLabel(st)" />
          </ElSelect>
          <ElInput
            v-model="searchKeyword"
            size="small"
            clearable
            class="sl-w-md"
            :placeholder="t('rules.ia.releasesSearchPlaceholder')"
            data-test="releases-search-input"
          />
        </FilterBar>
      </div>

      <!-- Pipelines Table -->
      <template v-if="activeTab === 'pipelines'">
        <ErrorState
          v-if="pipelineReleasesState.error.value"
          :title="t('common.loadingFailed')"
          :description="t('rules.releases.loadFailed')"
          :retry-label="t('common.retry')"
          @retry="reloadAll"
        />
        <ElTable
          v-else
          :data="filteredPipelineReleases"
          v-loading="pipelineReleasesState.loading.value"
          row-key="pipeline_version"
          style="width: 100%"
          data-test="pipeline-releases-table"
        >
          <ElTableColumn :label="t('rules.ia.versionLabel')" width="210">
            <template #default="{ row }">
              <code>{{ row.pipeline_version }}</code>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.ia.releasesPipelineCol')" min-width="180">
            <template #default="{ row }">
              {{ row.profile_name ?? row.slug }} ({{ row.slug }})
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.ia.statusLabel')" width="140">
            <template #default="{ row }">
              <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.ia.createdAtLabel')" width="170">
            <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.ia.actionsLabel')" min-width="300">
            <template #default="{ row }">
              <div class="sl-inline sl-wrap">
                <ElButton
                  size="small"
                  :data-test="`pipeline-release-detail-${row.pipeline_version}`"
                  @click="openPipelineDetail(row as PipelineVersion)"
                >
                  {{ t("rules.ia.detailAction") }}
                </ElButton>
                <ElButton
                  v-if="row.status === 'draft'"
                  size="small"
                  type="primary"
                  :loading="busyKey === row.pipeline_version"
                  :data-test="`pipeline-release-submit-${row.pipeline_version}`"
                  @click="submitPipelineApproval(row.pipeline_version)"
                >
                  {{ t("rules.ia.releasesSubmitApproval") }}
                </ElButton>
                <template v-if="row.status === 'pending_approval'">
                  <ElButton
                    size="small"
                    type="success"
                    :disabled="isSelfRequested(row) && !selfApproveAllowed"
                    :title="isSelfRequested(row) && !selfApproveAllowed ? t('rules.ia.selfApproveDisabledHint') : undefined"
                    :data-test="`pipeline-release-approve-${row.pipeline_version}`"
                    @click="openDecision('pipeline', 'approve', row.pipeline_version)"
                  >
                    {{ t("rules.ia.releasesApprove") }}
                  </ElButton>
                  <ElButton
                    size="small"
                    type="danger"
                    :data-test="`pipeline-release-reject-${row.pipeline_version}`"
                    @click="openDecision('pipeline', 'reject', row.pipeline_version)"
                  >
                    {{ t("rules.ia.releasesReject") }}
                  </ElButton>
                  <span v-if="isSelfRequested(row) && !selfApproveAllowed" class="sl-field__hint">
                    {{ t("rules.ia.selfSubmittedTag") }}
                  </span>
                  <span v-else-if="isSelfRequested(row)" class="sl-field__hint">
                    {{ t("rules.ia.selfApproveAllowedHint") }}
                  </span>
                </template>
                <template v-if="row.status === 'published_experiment'">
                  <ElButton
                    size="small"
                    type="primary"
                    :data-test="`pipeline-release-activate-${row.pipeline_version}`"
                    @click="openActivateConfirm('pipeline', row.pipeline_version)"
                  >
                    {{ t("rules.ia.activateFullAction") }}
                  </ElButton>
                  <ElDropdown trigger="click" placement="bottom-end">
                    <ElButton
                      size="small"
                      :data-test="`pipeline-release-more-${row.pipeline_version}`"
                    >
                      {{ t("rules.ia.moreActions") }}
                    </ElButton>
                    <template #dropdown>
                      <ElDropdownMenu>
                        <ElDropdownItem>
                          <RouterLink
                            :to="{
                              path: '/experiments/new',
                              query: {
                                pipeline_profile: row.slug,
                                pipeline_version: row.pipeline_version,
                                ...(row.project_id ? { project_id: row.project_id } : {}),
                              },
                            }"
                            :data-test="`pipeline-release-create-experiment-${row.pipeline_version}`"
                          >
                            {{ t("rules.ia.createExperimentAction") }}
                          </RouterLink>
                        </ElDropdownItem>
                        <ElDropdownItem
                          divided
                          :data-test="`pipeline-release-rollback-${row.pipeline_version}`"
                          @click="openRollback('pipeline', row.pipeline_version)"
                        >
                          {{ t("rules.ia.rollbackAction") }}
                        </ElDropdownItem>
                      </ElDropdownMenu>
                    </template>
                  </ElDropdown>
                </template>
                <ElButton
                  v-if="row.status === 'active'"
                  size="small"
                  type="danger"
                  plain
                  @click="openRollback('pipeline', row.pipeline_version)"
                >
                  {{ t("rules.ia.rollbackAction") }}
                </ElButton>
                <ElButton
                  v-if="row.status === 'superseded'"
                  size="small"
                  @click="openActivateConfirm('pipeline', row.pipeline_version)"
                >
                  {{ t("rules.ia.reactivateAction") }}
                </ElButton>
              </div>
            </template>
          </ElTableColumn>
          <template #empty>
            <EmptyState
              :title="t('rules.ia.releasesPipelineEmptyTitle')"
              :description="t('rules.ia.releasesPipelineEmptyDesc')"
            />
          </template>
        </ElTable>
      </template>

      <!-- Rulesets Table -->
      <template v-else>
        <ErrorState
          v-if="rulesetReleasesState.error.value"
          :title="t('common.loadingFailed')"
          :description="t('rules.releases.loadFailed')"
          :retry-label="t('common.retry')"
          @retry="reloadAll"
        />
        <ElTable
          v-else
          :data="filteredRulesetReleases"
          v-loading="rulesetReleasesState.loading.value"
          row-key="ruleset_version"
          style="width: 100%"
          data-test="rules-releases-table"
        >
          <ElTableColumn :label="t('rules.releases.colVersion')" width="210">
            <template #default="{ row }">
              <code>{{ row.ruleset_version }}</code>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.releases.colRuleset')" min-width="150">
            <template #default="{ row }">{{ row.ruleset_slug }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.releases.colStatus')" width="220">
            <template #default="{ row }">
              <div class="sl-inline sl-wrap">
                <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
                <StatusBadge
                  v-if="row.merge_plan?.action_type === 'absorb'"
                  :label="t('ux.rules.releases.mergeBadgeAbsorb')"
                  tone="accent"
                />
                <StatusBadge
                  v-else-if="row.merge_plan?.action_type === 'revert_batch'"
                  :label="t('ux.rules.releases.mergeBadgeRevert')"
                  tone="warning"
                />
                <StatusBadge
                  v-else-if="row.merge_plan?.action_type === 'split_edit'"
                  :label="t('ux.rules.releases.mergeBadgeSplit')"
                  tone="info"
                />
                <StatusBadge
                  v-if="row.auto_admitted"
                  :label="t('rules.releases.autoAdmittedBadge')"
                  tone="success"
                  :data-test="`release-auto-admitted-${row.ruleset_version}`"
                />
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.releases.colGateVerdict')" width="120">
            <template #default="{ row }">
              <StatusBadge :label="verdictLabel(row.gate_verdict)" :tone="verdictTone(row.gate_verdict)" />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.releases.colCreatedAt')" width="170">
            <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.releases.colActions')" min-width="320">
            <template #default="{ row }">
              <div class="sl-inline sl-wrap">
                <ElButton
                  size="small"
                  :data-test="`release-detail-${row.ruleset_version}`"
                  @click="openRulesetDetail(row as RuleRelease)"
                >
                  {{ t("rules.releases.viewDetail") }}
                </ElButton>
                <ElButton
                  v-if="row.status === 'draft'"
                  size="small"
                  type="primary"
                  :data-test="`release-request-gate-${row.ruleset_version}`"
                  @click="openGateDialog(row as RuleRelease)"
                >
                  {{ t("rules.releases.actionRequestGate") }}
                </ElButton>
                <template v-if="row.status === 'pending_approval'">
                  <ElButton
                    size="small"
                    type="success"
                    :disabled="isSelfRequested(row) && !selfApproveAllowed"
                    :title="isSelfRequested(row) && !selfApproveAllowed ? t('rules.ia.selfApproveDisabledHint') : undefined"
                    :data-test="`release-approve-${row.ruleset_version}`"
                    @click="openDecision('ruleset', 'approve', row.ruleset_version)"
                  >
                    {{ t("rules.releases.actionApprove") }}
                  </ElButton>
                  <ElButton
                    size="small"
                    type="danger"
                    :data-test="`release-reject-${row.ruleset_version}`"
                    @click="openDecision('ruleset', 'reject', row.ruleset_version)"
                  >
                    {{ t("rules.releases.actionReject") }}
                  </ElButton>
                  <span v-if="isSelfRequested(row) && !selfApproveAllowed" class="sl-field__hint">
                    {{ t("rules.ia.selfSubmittedTag") }}
                  </span>
                  <span v-else-if="isSelfRequested(row)" class="sl-field__hint">
                    {{ t("rules.ia.selfApproveAllowedHint") }}
                  </span>
                </template>
                <template v-if="row.status === 'published_experiment'">
                  <ElButton
                    size="small"
                    type="primary"
                    :data-test="`release-activate-${row.ruleset_version}`"
                    @click="openActivateConfirm('ruleset', row.ruleset_version)"
                  >
                    {{ t("rules.releases.actionActivate") }}
                  </ElButton>
                  <ElDropdown trigger="click" placement="bottom-end">
                    <ElButton
                      size="small"
                      :data-test="`release-more-${row.ruleset_version}`"
                    >
                      {{ t("rules.releases.moreActions") }}
                    </ElButton>
                    <template #dropdown>
                      <ElDropdownMenu>
                        <ElDropdownItem>
                          <RouterLink
                            :to="{
                              path: '/experiments/new',
                              query: {
                                ruleset_version: row.ruleset_version,
                                ...(row.project_id ? { project_id: row.project_id } : {}),
                              },
                            }"
                            :data-test="`release-create-experiment-${row.ruleset_version}`"
                          >
                            {{ t("rules.releases.actionCreateExperiment") }}
                          </RouterLink>
                        </ElDropdownItem>
                        <ElDropdownItem
                          divided
                          :data-test="`release-rollback-${row.ruleset_version}`"
                          @click="openRollback('ruleset', row.ruleset_version)"
                        >
                          {{ t("rules.releases.actionRollback") }}
                        </ElDropdownItem>
                      </ElDropdownMenu>
                    </template>
                  </ElDropdown>
                </template>
                <ElButton
                  v-if="row.status === 'active'"
                  size="small"
                  type="danger"
                  plain
                  :data-test="`release-rollback-${row.ruleset_version}`"
                  @click="openRollback('ruleset', row.ruleset_version)"
                >
                  {{ t("rules.releases.actionRollback") }}
                </ElButton>
                <ElButton
                  v-if="row.status === 'superseded'"
                  size="small"
                  @click="openActivateConfirm('ruleset', row.ruleset_version)"
                >
                  {{ t("rules.ia.reactivateAction") }}
                </ElButton>
              </div>
            </template>
          </ElTableColumn>
          <template #empty>
            <EmptyState
              :title="t('rules.releases.empty')"
              :description="t('rules.releases.emptyHint')"
            />
          </template>
        </ElTable>
      </template>
    </section>

    <!-- Pipeline Review Dialog (replacing Drawer) -->
    <ElDialog
      v-model="pipelineDetailVisible"
      :title="t('rules.ia.releasesPipelineDetailTitle')"
      width="860px"
      data-test="pipeline-release-detail-dialog"
    >
      <div v-if="activePipelineRelease" class="sl-stack release-dialog__body">
        <div class="sl-inline sl-wrap">
          <StatusBadge :label="activePipelineRelease.pipeline_version" tone="accent" />
          <StatusBadge
            :label="statusLabel(activePipelineRelease.status)"
            :tone="statusTone(activePipelineRelease.status)"
          />
          <span class="sl-field__hint">{{ t("rules.ia.releasesRequesterPrefix") }}{{ activePipelineRelease.approval_requested_by ?? "—" }}</span>
          <span class="sl-field__hint">{{ t("rules.ia.releasesApproverPrefix") }}{{ activePipelineRelease.approved_by ?? "—" }}</span>
        </div>
        <p v-if="activePipelineRelease.approval_comment" class="sl-field__hint">
          {{ t("rules.ia.releasesCommentPrefix") }}{{ activePipelineRelease.approval_comment }}
        </p>

        <section v-if="activePipelineDiff" class="sl-stack release-section">
          <h3 class="sl-card__title">{{ t("rules.ia.diffSectionTitle") }}</h3>
          <PipelineSwimlane
            v-if="(activePipelineRelease.definition?.stages?.length ?? 0) > 0"
            mode="diff"
            :stages="activePipelineRelease.definition?.stages ?? []"
            :baseline-stages="activePipelineBaselineStages"
            compact
          />
          <p v-if="!activePipelineDiff.hasBaseline" class="sl-field__hint">
            {{ t("rules.ia.diffNoBaseline") }}
          </p>
          <p
            v-else-if="
              activePipelineDiff.added.length === 0 &&
              activePipelineDiff.removed.length === 0 &&
              activePipelineDiff.modified.length === 0
            "
            class="sl-field__hint"
          >
            {{ t("rules.ia.diffNoChanges") }}
          </p>
          <div v-for="s in activePipelineDiff.added" :key="`padd-${s.stage_id}`" class="sl-inline sl-wrap">
            <StatusBadge :label="t('rules.ia.diffAdded')" tone="success" />
            <strong>{{ s.stage_id }}</strong>
            <span class="sl-field__hint">{{ stageKindLabel(s.kind) }}</span>
          </div>
          <div v-for="s in activePipelineDiff.modified" :key="`pmod-${s.stage_id}`" class="sl-inline sl-wrap">
            <StatusBadge :label="t('rules.ia.diffModified')" tone="warning" />
            <strong>{{ s.stage_id }}</strong>
            <span class="sl-field__hint">{{ stageKindLabel(s.kind) }}</span>
          </div>
          <div v-for="s in activePipelineDiff.removed" :key="`prem-${s.stage_id}`" class="sl-inline sl-wrap">
            <StatusBadge :label="t('rules.ia.diffRemoved')" tone="danger" />
            <strong>{{ s.stage_id }}</strong>
            <span class="sl-field__hint">{{ stageKindLabel(s.kind) }}</span>
          </div>
        </section>

        <details>
          <summary class="sl-field__label">{{ t("rules.ia.rawJsonDetails") }}</summary>
          <pre class="sl-textarea" style="margin-top: 8px; overflow: auto">{{ prettyJson(activePipelineRelease.definition) }}</pre>
        </details>
      </div>
      <template #footer>
        <div v-if="activePipelineRelease" class="sl-inline sl-wrap" style="justify-content: flex-end">
          <template v-if="activePipelineRelease.status === 'pending_approval'">
            <ElButton
              type="danger"
              @click="openDecision('pipeline', 'reject', activePipelineRelease.pipeline_version)"
            >
              {{ t("rules.ia.releasesReject") }}
            </ElButton>
            <ElButton
              type="success"
              :disabled="isSelfRequested(activePipelineRelease) && !selfApproveAllowed"
              :title="isSelfRequested(activePipelineRelease) && !selfApproveAllowed ? t('rules.ia.selfApproveDisabledHint') : undefined"
              @click="openDecision('pipeline', 'approve', activePipelineRelease.pipeline_version)"
            >
              {{ t("rules.ia.releasesApprove") }}
            </ElButton>
          </template>
          <ElButton
            v-if="activePipelineRelease.status === 'published_experiment'"
            type="primary"
            @click="openActivateConfirm('pipeline', activePipelineRelease.pipeline_version)"
          >
            {{ t("rules.ia.activateFullAction") }}
          </ElButton>
          <ElButton @click="pipelineDetailVisible = false">{{ t("common.close") }}</ElButton>
        </div>
      </template>
    </ElDialog>

    <!-- Ruleset Review Dialog (replacing Drawer) -->
    <ElDialog
      v-model="detailVisible"
      :title="t('rules.releases.detailTitle')"
      width="860px"
      data-test="release-detail-dialog"
    >
      <div v-if="activeRelease" class="sl-stack release-dialog__body">
        <div class="sl-inline sl-wrap">
          <StatusBadge :label="activeRelease.ruleset_version" tone="accent" />
          <StatusBadge :label="statusLabel(activeRelease.status)" :tone="statusTone(activeRelease.status)" />
          <StatusBadge :label="verdictLabel(activeRelease.gate_verdict)" :tone="verdictTone(activeRelease.gate_verdict)" />
          <StatusBadge
            v-if="activeRelease.auto_admitted"
            :label="t('rules.releases.autoAdmittedBadge')"
            tone="success"
            :data-test="`release-auto-admitted-detail-${activeRelease.ruleset_version}`"
          />
        </div>

        <div class="release-meta-grid">
          <section class="sl-stack" data-test="release-gate-info">
            <h3 class="sl-card__title">{{ t("rules.releases.gateInfo") }}</h3>
            <span class="sl-field__hint">{{ t("rules.releases.gateRunId") }}: {{ activeRelease.gate_run_id ?? "—" }}</span>
            <span class="sl-field__hint">{{ t("rules.releases.gateVerdict") }}: {{ verdictLabel(activeRelease.gate_verdict) }}</span>
          </section>
          <section class="sl-stack" data-test="release-approval-info">
            <h3 class="sl-card__title">{{ t("rules.releases.approvalInfo") }}</h3>
            <span class="sl-field__hint">{{ t("rules.ia.releasesRequesterPrefix") }}{{ activeRelease.approval_requested_by ?? "—" }}</span>
            <span class="sl-field__hint">{{ t("rules.ia.releasesApproverPrefix") }}{{ activeRelease.approved_by ?? "—" }}</span>
          </section>
        </div>

        <section v-if="activeRulesetDiff" class="sl-stack release-section" data-test="release-diff-section">
          <h3 class="sl-card__title">{{ t("rules.ia.diffSectionTitle") }}</h3>
          <p v-if="!activeRulesetDiff.hasBaseline" class="sl-field__hint">
            {{ t("rules.ia.diffNoBaseline") }}
          </p>
          <p
            v-else-if="
              activeRulesetDiff.added.length === 0 &&
              activeRulesetDiff.removed.length === 0 &&
              activeRulesetDiff.modified.length === 0
            "
            class="sl-field__hint"
          >
            {{ t("rules.ia.diffNoChanges") }}
          </p>
          <div v-for="r in activeRulesetDiff.added" :key="`radd-${r.rule_id}`" class="sl-inline sl-wrap">
            <StatusBadge :label="t('rules.ia.diffAdded')" tone="success" />
            <strong>{{ ruleTypeLabel(r.type) }}</strong>
            <span class="sl-field__hint">{{ matchModeLabel(r.match?.mode ?? "") }} · {{ r.match?.pattern || "*" }}</span>
            <span>{{ formatRulePayload(r, (key, params) => t(key, params ?? {})) }}</span>
          </div>
          <div v-for="r in activeRulesetDiff.modified" :key="`rmod-${r.rule_id}`" class="sl-inline sl-wrap">
            <StatusBadge :label="t('rules.ia.diffModified')" tone="warning" />
            <strong>{{ ruleTypeLabel(r.type) }}</strong>
            <span class="sl-field__hint">{{ matchModeLabel(r.match?.mode ?? "") }} · {{ r.match?.pattern || "*" }}</span>
            <span>{{ formatRulePayload(r, (key, params) => t(key, params ?? {})) }}</span>
          </div>
          <div v-for="r in activeRulesetDiff.removed" :key="`rrem-${r.rule_id}`" class="sl-inline sl-wrap">
            <StatusBadge :label="t('rules.ia.diffRemoved')" tone="danger" />
            <strong>{{ ruleTypeLabel(r.type) }}</strong>
            <span class="sl-field__hint">{{ matchModeLabel(r.match?.mode ?? "") }} · {{ r.match?.pattern || "*" }}</span>
          </div>
        </section>

        <section class="sl-stack release-section" data-test="release-conflict-summary">
          <h3 class="sl-card__title">{{ t("rules.releases.conflictSummary") }}</h3>
          <pre
            v-if="(activeRelease.conflict_summary?.blocking?.length ?? 0) + (activeRelease.conflict_summary?.warnings?.length ?? 0) + (activeRelease.conflict_summary?.conflicts?.length ?? 0) > 0"
            class="sl-textarea"
          >{{ prettyJson(activeRelease.conflict_summary) }}</pre>
          <p v-else class="sl-card__description">{{ t("rules.releases.conflictNone") }}</p>
        </section>

        <details data-test="release-compiled-payload">
          <summary class="sl-field__label">{{ t("rules.releases.compiledPayload") }}</summary>
          <pre class="sl-textarea" style="margin-top: 8px; overflow: auto">{{ prettyJson(activeRelease.compiled_payload) }}</pre>
        </details>
      </div>
      <template #footer>
        <div v-if="activeRelease" class="sl-inline sl-wrap" style="justify-content: flex-end">
          <template v-if="activeRelease.status === 'pending_approval'">
            <ElButton
              type="danger"
              @click="openDecision('ruleset', 'reject', activeRelease.ruleset_version)"
            >
              {{ t("rules.releases.actionReject") }}
            </ElButton>
            <ElButton
              type="success"
              :disabled="isSelfRequested(activeRelease) && !selfApproveAllowed"
              :title="isSelfRequested(activeRelease) && !selfApproveAllowed ? t('rules.ia.selfApproveDisabledHint') : undefined"
              @click="openDecision('ruleset', 'approve', activeRelease.ruleset_version)"
            >
              {{ t("rules.releases.actionApprove") }}
            </ElButton>
          </template>
          <ElButton
            v-if="activeRelease.status === 'published_experiment'"
            type="primary"
            @click="openActivateConfirm('ruleset', activeRelease.ruleset_version)"
          >
            {{ t("rules.releases.actionActivate") }}
          </ElButton>
          <ElButton @click="detailVisible = false">{{ t("common.close") }}</ElButton>
        </div>
      </template>
    </ElDialog>

    <!-- Gate Dialog -->
    <ElDialog
      v-model="gateVisible"
      :title="t('rules.releases.requestGateTitle')"
      width="560px"
      :close-on-click-modal="false"
      data-test="release-gate-dialog"
    >
      <div class="sl-stack">
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.releases.baselineLabel") }}</span>
            <ElSelect
              v-model="gateForm.baselineRoundId"
              data-test="release-gate-baseline"
              :empty-values="[undefined, null]"
              :placeholder="t('rules.releases.baselineNone')"
            >
              <ElOption value="" :label="t('rules.releases.baselineNone')" />
              <ElOption v-for="round in baselineRounds" :key="round.id" :value="round.id" :label="round.name" />
            </ElSelect>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.releases.modeLabel") }}</span>
            <ElSelect
              v-model="gateForm.mode"
              data-test="release-gate-mode"
              :placeholder="t('rules.releases.modeLabel')"
            >
              <ElOption value="fast_llm" :label="t('rules.releases.modes.fast_llm')" />
              <ElOption value="hybrid_async" :label="t('rules.releases.modes.hybrid_async')" />
            </ElSelect>
          </label>
        </div>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("eval.gates.querySetLabel") }}</span>
          <ElSelect
            v-model="gateForm.querySetId"
            data-test="release-gate-query-set"
            :empty-values="[undefined, null]"
            :placeholder="t('eval.gates.querySetPlaceholder')"
          >
            <ElOption value="" :label="t('eval.gates.querySetPlaceholder')" />
            <ElOption v-for="qs in gateQuerySets" :key="qs.id" :value="qs.id" :label="qs.name + ' (' + (qs.item_count ?? 0) + ')'" />
          </ElSelect>
        </label>
        <label v-if="!gateForm.querySetId" class="sl-field">
          <span class="sl-field__label">{{ t("rules.releases.queriesLabel") }}</span>
          <textarea v-model="gateForm.queriesText" class="sl-textarea" data-test="release-gate-queries" />
        </label>
        <p v-if="gateError" class="sl-form-error">{{ gateError }}</p>
      </div>
      <template #footer>
        <ElButton @click="gateVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" :loading="gateSubmitting" data-test="release-gate-submit" @click="submitGate">
          {{ t("rules.releases.actionRequestGate") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Activate Confirmation Dialog -->
    <ElDialog
      v-model="activateVisible"
      :title="t('rules.ia.activateConfirmTitle')"
      width="480px"
      :close-on-click-modal="false"
      data-test="release-activate-dialog"
    >
      <p class="sl-card__description">
        {{ t("rules.ia.activateConfirmDesc", { version: activateVersion }) }}
      </p>
      <template #footer>
        <ElButton @click="activateVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="activateSubmitting"
          data-test="release-activate-confirm"
          @click="confirmActivate"
        >
          {{ t("rules.ia.activateConfirmAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Approve/Reject Dialog -->
    <ElDialog
      v-model="decisionVisible"
      :title="decisionMode === 'approve' ? t('rules.releases.approveTitle') : t('rules.releases.rejectTitle')"
      width="480px"
      :close-on-click-modal="false"
      data-test="release-decision-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.releases.decisionCommentLabel") }}</span>
          <ElInput v-model="decisionComment" type="textarea" :rows="3" data-test="release-decision-comment" />
        </label>
        <p v-if="decisionError" class="sl-form-error">{{ decisionError }}</p>
      </div>
      <template #footer>
        <ElButton @click="decisionVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="primary" :loading="decisionSubmitting" data-test="release-decision-submit" @click="submitDecision">
          {{ t("rules.releases.decisionSubmit") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Rollback Dialog -->
    <ElDialog
      v-model="rollbackVisible"
      :title="t('rules.releases.rollbackTitle')"
      width="480px"
      :close-on-click-modal="false"
      data-test="release-rollback-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.releases.rollbackReasonLabel") }}</span>
          <ElInput v-model="rollbackReason" type="textarea" :rows="3" data-test="release-rollback-reason" />
        </label>
        <p v-if="rollbackError" class="sl-form-error">{{ rollbackError }}</p>
      </div>
      <template #footer>
        <ElButton @click="rollbackVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton type="danger" :loading="rollbackSubmitting" data-test="release-rollback-submit" @click="submitRollback">
          {{ t("rules.releases.rollbackSubmit") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.releases-filter-bar {
  margin-bottom: 0;
  flex: 1 1 auto;
}

.release-dialog__body {
  max-height: 68vh;
  overflow: auto;
  padding-right: 4px;
}
.release-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
}
.release-section {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
}
.sl-between {
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.sl-wrap {
  flex-wrap: wrap;
  gap: 6px;
}
@media (max-width: 720px) {
  .release-meta-grid {
    grid-template-columns: 1fr;
  }
}
</style>
