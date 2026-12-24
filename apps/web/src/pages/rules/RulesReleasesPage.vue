<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElDrawer,
  ElInput,
  ElMessage,
  ElTabPane,
  ElTable,
  ElTableColumn,
  ElTabs,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import {
  evalApi,
  platformApi,
  rulesApi,
  type EvalRound,
  type PipelineVersion,
  type QuerySet,
  type RuleRelease,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";

const { t } = useI18n();
const projectStore = useProjectStore();

const activeTab = ref<"pipelines" | "rulesets">("pipelines");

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

const actionError = ref("");
const busyKey = ref("");

// Pipeline detail drawer
const pipelineDetailVisible = ref(false);
const activePipelineRelease = ref<PipelineVersion | null>(null);

// Ruleset detail drawer
const detailVisible = ref(false);
const activeRelease = ref<RuleRelease | null>(null);

// Decision modal (shared for pipeline & ruleset approve/reject)
const decisionVisible = ref(false);
const decisionTargetKind = ref<"pipeline" | "ruleset">("ruleset");
const decisionMode = ref<"approve" | "reject">("approve");
const decisionVersion = ref("");
const decisionComment = ref("");
const decisionSubmitting = ref(false);
const decisionError = ref("");

// Rollback modal (shared for pipeline & ruleset)
const rollbackVisible = ref(false);
const rollbackTargetKind = ref<"pipeline" | "ruleset">("ruleset");
const rollbackVersion = ref("");
const rollbackReason = ref("");
const rollbackSubmitting = ref(false);
const rollbackError = ref("");

// Gate modal (rulesets)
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
    await reloadAll();
  } catch (error) {
    decisionError.value = `${t("rules.releases.actionFailed")}${error instanceof Error && error.message ? `: ${error.message}` : ""}`;
  } finally {
    decisionSubmitting.value = false;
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

async function activatePipeline(version: string) {
  busyKey.value = version;
  actionError.value = "";
  try {
    await rulesApi.activatePipelineVersionByVersion(version);
    ElMessage.success(t("rules.releases.activated"));
    await reloadAll();
  } catch {
    actionError.value = t("rules.releases.actionFailed");
  } finally {
    busyKey.value = "";
  }
}

async function activateRuleset(version: string) {
  busyKey.value = version;
  actionError.value = "";
  try {
    await rulesApi.activateRelease(version);
    ElMessage.success(t("rules.releases.activated"));
    await reloadAll();
  } catch {
    actionError.value = t("rules.releases.actionFailed");
  } finally {
    busyKey.value = "";
  }
}

function extractRulesQueries(release: RuleRelease | null): string[] {
  const payload = release?.compiled_payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const rules = (payload as { rules?: unknown }).rules;
  if (!Array.isArray(rules)) return [];
  const queries: string[] = [];
  for (const rule of rules) {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) continue;
    const match = (rule as { match?: unknown }).match;
    if (!match || typeof match !== "object" || Array.isArray(match)) continue;
    const pattern = typeof (match as { pattern?: unknown }).pattern === "string"
      ? (match as { pattern: string }).pattern.trim()
      : "";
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
});
</script>

<template>
  <div class="sl-stack" data-test="rules-releases-page">
    <PageHeader
      :eyebrow="t('rules.releases.eyebrow')"
      :title="t('rules.releases.title')"
      :subtitle="t('rules.ia.releasesSubtitle')"
    />

    <p v-if="actionError" class="sl-form-error" role="alert" data-test="release-action-error">
      {{ actionError }}
    </p>

    <section class="sl-card sl-stack">
      <ElTabs v-model="activeTab" data-test="releases-tabs">
        <!-- Tab 1: Pipeline Releases -->
        <ElTabPane
          :label="`${t('rules.ia.releasesTabPipelines')}${pendingPipelineCount > 0 ? ` ${t('rules.ia.pendingApprovalSuffix', { count: pendingPipelineCount })}` : ''}`"
          name="pipelines"
        >
          <ErrorState
            v-if="pipelineReleasesState.error.value"
            :title="t('common.loadingFailed')"
            :description="t('rules.releases.loadFailed')"
            :retry-label="t('common.retry')"
            @retry="reloadAll"
          />
          <ElTable
            v-else
            :data="pipelineReleasesState.data.value"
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
            <ElTableColumn :label="t('rules.ia.releasesBoundCountCol')" width="120">
              <template #default="{ row }">{{ (row.ruleset_bindings ?? []).length }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('rules.ia.createdAtLabel')" width="170">
              <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('rules.ia.actionsLabel')" min-width="300">
              <template #default="{ row }">
                <div class="sl-inline sl-wrap">
                  <ElButton size="small" @click="openPipelineDetail(row as PipelineVersion)">{{ t("rules.ia.detailAction") }}</ElButton>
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
                  </template>
                  <template v-if="row.status === 'published_experiment'">
                    <ElButton
                      size="small"
                      type="primary"
                      :loading="busyKey === row.pipeline_version"
                      @click="activatePipeline(row.pipeline_version)"
                    >
                      {{ t("rules.ia.activateFullAction") }}
                    </ElButton>
                    <RouterLink
                      class="sl-button sl-button--secondary sl-button--sm"
                      :to="{
                        path: '/experiments/new',
                        query: { pipeline_profile: row.slug, pipeline_version: row.pipeline_version },
                      }"
                    >
                      {{ t("rules.ia.createExperimentAction") }}
                    </RouterLink>
                    <ElButton
                      size="small"
                      type="danger"
                      plain
                      @click="openRollback('pipeline', row.pipeline_version)"
                    >
                      {{ t("rules.ia.rollbackAction") }}
                    </ElButton>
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
                    :loading="busyKey === row.pipeline_version"
                    @click="activatePipeline(row.pipeline_version)"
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
        </ElTabPane>

        <!-- Tab 2: Ruleset Releases -->
        <ElTabPane
          :label="`${t('rules.ia.releasesTabRulesets')}${pendingRulesetCount > 0 ? ` ${t('rules.ia.pendingApprovalSuffix', { count: pendingRulesetCount })}` : ''}`"
          name="rulesets"
        >
          <ErrorState
            v-if="rulesetReleasesState.error.value"
            :title="t('common.loadingFailed')"
            :description="t('rules.releases.loadFailed')"
            :retry-label="t('common.retry')"
            @retry="reloadAll"
          />
          <ElTable
            v-else
            :data="rulesetReleasesState.data.value"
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
            <ElTableColumn :label="t('rules.releases.colStatus')" width="130">
              <template #default="{ row }">
                <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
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
                  </template>
                  <template v-if="row.status === 'published_experiment'">
                    <ElButton
                      size="small"
                      type="primary"
                      :loading="busyKey === row.ruleset_version"
                      :data-test="`release-activate-${row.ruleset_version}`"
                      @click="activateRuleset(row.ruleset_version)"
                    >
                      {{ t("rules.releases.actionActivate") }}
                    </ElButton>
                    <RouterLink
                      class="sl-button sl-button--secondary sl-button--sm"
                      :to="{ path: '/experiments/new', query: { ruleset_version: row.ruleset_version } }"
                      :data-test="`release-create-experiment-${row.ruleset_version}`"
                    >
                      {{ t("rules.releases.actionCreateExperiment") }}
                    </RouterLink>
                    <ElButton
                      size="small"
                      type="danger"
                      plain
                      :data-test="`release-rollback-${row.ruleset_version}`"
                      @click="openRollback('ruleset', row.ruleset_version)"
                    >
                      {{ t("rules.releases.actionRollback") }}
                    </ElButton>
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
                    :loading="busyKey === row.ruleset_version"
                    @click="activateRuleset(row.ruleset_version)"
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
        </ElTabPane>
      </ElTabs>
    </section>

    <!-- Pipeline Detail Drawer -->
    <ElDrawer
      v-model="pipelineDetailVisible"
      :title="t('rules.ia.releasesPipelineDetailTitle')"
      size="580px"
      data-test="pipeline-release-detail-drawer"
    >
      <div v-if="activePipelineRelease" class="sl-stack">
        <div class="sl-inline sl-wrap">
          <StatusBadge :label="activePipelineRelease.pipeline_version" tone="accent" />
          <StatusBadge
            :label="statusLabel(activePipelineRelease.status)"
            :tone="statusTone(activePipelineRelease.status)"
          />
        </div>
        <p class="sl-field__hint">{{ t("rules.ia.releasesRequesterPrefix") }}{{ activePipelineRelease.approval_requested_by ?? "—" }}</p>
        <p class="sl-field__hint">{{ t("rules.ia.releasesApproverPrefix") }}{{ activePipelineRelease.approved_by ?? "—" }}</p>
        <p v-if="activePipelineRelease.approval_comment" class="sl-field__hint">
          {{ t("rules.ia.releasesCommentPrefix") }}{{ activePipelineRelease.approval_comment }}
        </p>
        <pre class="sl-textarea">{{ prettyJson(activePipelineRelease.definition) }}</pre>
      </div>
    </ElDrawer>

    <!-- Ruleset Detail Drawer -->
    <ElDrawer
      v-model="detailVisible"
      :title="t('rules.releases.detailTitle')"
      size="580px"
      data-test="release-detail-drawer"
    >
      <div v-if="activeRelease" class="sl-stack">
        <div class="sl-inline sl-wrap">
          <StatusBadge :label="activeRelease.ruleset_version" tone="accent" />
          <StatusBadge :label="statusLabel(activeRelease.status)" :tone="statusTone(activeRelease.status)" />
        </div>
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
        <section class="sl-stack" data-test="release-conflict-summary">
          <h3 class="sl-card__title">{{ t("rules.releases.conflictSummary") }}</h3>
          <pre v-if="(activeRelease.conflict_summary?.blocking?.length ?? 0) + (activeRelease.conflict_summary?.warnings?.length ?? 0) + (activeRelease.conflict_summary?.conflicts?.length ?? 0) > 0" class="sl-textarea">{{ prettyJson(activeRelease.conflict_summary) }}</pre>
          <p v-else class="sl-card__description">{{ t("rules.releases.conflictNone") }}</p>
        </section>
        <section class="sl-stack" data-test="release-compiled-payload">
          <h3 class="sl-card__title">{{ t("rules.releases.compiledPayload") }}</h3>
          <pre class="sl-textarea">{{ prettyJson(activeRelease.compiled_payload) }}</pre>
        </section>
      </div>
    </ElDrawer>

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
            <select v-model="gateForm.baselineRoundId" class="sl-select" data-test="release-gate-baseline">
              <option value="">{{ t("rules.releases.baselineNone") }}</option>
              <option v-for="round in baselineRounds" :key="round.id" :value="round.id">
                {{ round.name }}
              </option>
            </select>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.releases.modeLabel") }}</span>
            <select v-model="gateForm.mode" class="sl-select" data-test="release-gate-mode">
              <option value="fast_llm">{{ t("rules.releases.modes.fast_llm") }}</option>
              <option value="hybrid_async">{{ t("rules.releases.modes.hybrid_async") }}</option>
            </select>
          </label>
        </div>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("eval.gates.querySetLabel") }}</span>
          <select v-model="gateForm.querySetId" class="sl-select" data-test="release-gate-query-set">
            <option value="">{{ t("eval.gates.querySetPlaceholder") }}</option>
            <option v-for="qs in gateQuerySets" :key="qs.id" :value="qs.id">
              {{ qs.name }} ({{ qs.item_count ?? 0 }})
            </option>
          </select>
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
.sl-wrap {
  flex-wrap: wrap;
  gap: 6px;
}
</style>
