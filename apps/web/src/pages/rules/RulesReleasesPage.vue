<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElDrawer,
  ElMessage,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import {
  evalApi,
  platformApi,
  rulesApi,
  type EvalRound,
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

const state = useAsyncData(
  () =>
    rulesApi.listReleases(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as RuleRelease[],
);

const detailVisible = ref(false);
const activeRelease = ref<RuleRelease | null>(null);
const detailError = ref("");

const busyVersion = ref("");
const actionError = ref("");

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

const decisionVisible = ref(false);
const decisionMode = ref<"approve" | "reject">("approve");
const decisionVersion = ref("");
const decisionComment = ref("");
const decisionSubmitting = ref(false);
const decisionError = ref("");

const rollbackVisible = ref(false);
const rollbackVersion = ref("");
const rollbackReason = ref("");
const rollbackSubmitting = ref(false);
const rollbackError = ref("");

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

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

function gateModeLabel(mode: unknown): string {
  if (mode === "fast_llm" || mode === "hybrid_async") {
    return t(`rules.releases.modes.${mode}`);
  }
  return t("rules.releases.gateModeNone");
}

function conflictEntries(release: RuleRelease | null): Array<Record<string, unknown>> {
  const summary = release?.conflict_summary;
  if (!summary) return [];
  const entries: Array<Record<string, unknown>> = [];
  for (const group of [summary.blocking, summary.warnings, summary.conflicts]) {
    if (!Array.isArray(group)) continue;
    for (const entry of group) {
      if (isRecord(entry)) entries.push(entry);
    }
  }
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const key = `${String(entry.severity ?? "")}:${String(entry.code ?? "")}:${String(entry.rule_ids ?? "")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function conflictDetail(entry: Record<string, unknown>): string {
  if (!isRecord(entry.detail)) return "";
  const entries = Object.entries(entry.detail);
  if (entries.length === 0) return "";
  return entries
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(", ");
}

function extractRulesQueries(release: RuleRelease | null): string[] {
  if (!release || !isRecord(release.compiled_payload)) return [];
  const rules = release.compiled_payload.rules;
  if (!Array.isArray(rules)) return [];
  const queries: string[] = [];
  for (const rule of rules) {
    if (!isRecord(rule) || !isRecord(rule.match)) continue;
    const pattern = typeof rule.match.pattern === "string" ? rule.match.pattern.trim() : "";
    if (pattern && !queries.includes(pattern)) queries.push(pattern);
  }
  return queries;
}

async function refreshDetail(version: string) {
  if (!detailVisible.value || activeRelease.value?.ruleset_version !== version) return;
  try {
    activeRelease.value = await rulesApi.getRelease(version);
  } catch {
    // Keep the last rendered detail when refresh fails.
  }
}

async function reloadReleases(version?: string) {
  await state.run();
  if (version) {
    const updated = state.data.value.find((entry) => entry.ruleset_version === version);
    if (updated && detailVisible.value && activeRelease.value?.ruleset_version === version) {
      activeRelease.value = updated;
    }
    await refreshDetail(version);
  }
}

async function openDetail(row: unknown) {
  const release = row as RuleRelease;
  activeRelease.value = release;
  detailVisible.value = true;
  detailError.value = "";
  try {
    activeRelease.value = await rulesApi.getRelease(release.ruleset_version);
  } catch {
    detailError.value = t("rules.releases.detailLoadFailed");
  }
}

async function loadBaselineRounds(projectId: string) {
  if (!projectId) {
    baselineRounds.value = [];
    gateQuerySets.value = [];
    return;
  }
  try {
    const [rList, qsList] = await Promise.all([
      evalApi.listProjectRounds(projectId).catch(() => [] as EvalRound[]),
      platformApi.listQuerySets({ project_id: projectId }).catch(() => [] as QuerySet[]),
    ]);
    baselineRounds.value = rList;
    gateQuerySets.value = qsList;
  } catch {
    baselineRounds.value = [];
    gateQuerySets.value = [];
  }
}

async function openGateDialog(row: unknown) {
  const release = row as RuleRelease;
  gateVersion.value = release.ruleset_version;
  gateProjectId.value = release.project_id || projectStore.activeProjectId;
  gateForm.baselineRoundId = "";
  gateForm.querySetId = "";
  gateForm.mode = "fast_llm";
  gateForm.queriesText = extractRulesQueries(release).join("\n");
  gateError.value = "";
  baselineRounds.value = [];
  gateQuerySets.value = [];
  gateVisible.value = true;
  if (gateProjectId.value) await loadBaselineRounds(gateProjectId.value);
}

async function submitGate() {
  gateError.value = "";
  if (!gateProjectId.value) {
    gateError.value = t("rules.releases.projectRequired");
    return;
  }
  const queries = gateForm.queriesText
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!gateForm.querySetId && queries.length === 0) {
    gateError.value = t("rules.releases.queriesRequired");
    return;
  }
  const release = state.data.value.find(
    (entry) => entry.ruleset_version === gateVersion.value,
  );
  if (!release) return;
  gateSubmitting.value = true;
  try {
    const request: Record<string, unknown> = {
      idempotency_key: `rel-gate-${gateVersion.value}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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
    await reloadReleases(gateVersion.value);
  } catch {
    gateError.value = t("rules.releases.gateRequestFailed");
  } finally {
    gateSubmitting.value = false;
  }
}

function openApprove(row: unknown) {
  const release = row as RuleRelease;
  decisionVersion.value = release.ruleset_version;
  decisionMode.value = "approve";
  decisionComment.value = "";
  decisionError.value = "";
  decisionVisible.value = true;
}

function openReject(row: unknown) {
  const release = row as RuleRelease;
  decisionVersion.value = release.ruleset_version;
  decisionMode.value = "reject";
  decisionComment.value = "";
  decisionError.value = "";
  decisionVisible.value = true;
}

async function submitDecision() {
  decisionError.value = "";
  decisionSubmitting.value = true;
  try {
    const comment = decisionComment.value.trim();
    if (decisionMode.value === "approve") {
      await rulesApi.approveRelease(decisionVersion.value, comment || undefined);
      ElMessage.success(t("rules.releases.approved"));
    } else {
      await rulesApi.rejectRelease(decisionVersion.value, comment || undefined);
      ElMessage.success(t("rules.releases.rejected"));
    }
    decisionVisible.value = false;
    await reloadReleases(decisionVersion.value);
  } catch {
    decisionError.value = t("rules.releases.actionFailed");
  } finally {
    decisionSubmitting.value = false;
  }
}

async function activateRelease(row: unknown) {
  const release = row as RuleRelease;
  const version = release.ruleset_version;
  actionError.value = "";
  busyVersion.value = version;
  try {
    await rulesApi.activateRelease(version);
    ElMessage.success(t("rules.releases.activated"));
    await reloadReleases(version);
  } catch {
    actionError.value = t("rules.releases.actionFailed");
  } finally {
    busyVersion.value = "";
  }
}

function openRollback(row: unknown) {
  const release = row as RuleRelease;
  rollbackVersion.value = release.ruleset_version;
  rollbackReason.value = "";
  rollbackError.value = "";
  rollbackVisible.value = true;
}

async function submitRollback() {
  rollbackError.value = "";
  rollbackSubmitting.value = true;
  try {
    await rulesApi.rollbackRelease(
      rollbackVersion.value,
      rollbackReason.value.trim() || undefined,
    );
    rollbackVisible.value = false;
    ElMessage.success(t("rules.releases.rolledBack"));
    await reloadReleases(rollbackVersion.value);
  } catch {
    rollbackError.value = t("rules.releases.actionFailed");
  } finally {
    rollbackSubmitting.value = false;
  }
}

const decisionTitle = computed(() =>
  decisionMode.value === "approve"
    ? t("rules.releases.approveTitle")
    : t("rules.releases.rejectTitle"),
);

const activeConflicts = computed(() => conflictEntries(activeRelease.value));

watch(
  () => projectStore.activeProjectId,
  () => {
    void state.run();
  },
);

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await state.run();
});
</script>

<template>
  <div class="sl-stack" data-test="rules-releases-page">
    <PageHeader
      :eyebrow="t('rules.releases.eyebrow')"
      :title="t('rules.releases.title')"
      :subtitle="t('rules.releases.subtitle')"
    />
    <p v-if="actionError" class="sl-form-error" role="alert" data-test="release-action-error">
      {{ actionError }}
    </p>
    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('rules.releases.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <ElTable
      v-else
      :data="state.data.value"
      v-loading="state.loading.value"
      row-key="ruleset_version"
      :empty-text="t('common.empty')"
      style="width: 100%"
      data-test="rules-releases-table"
    >
      <ElTableColumn :label="t('rules.releases.colVersion')" width="170">
        <template #default="{ row }">
          <span style="font-family: var(--font-mono); font-size: 12px">
            {{ row.ruleset_version }}
          </span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.releases.colRuleset')" min-width="150">
        <template #default="{ row }">
          {{ row.ruleset_slug }} · {{ row.ruleset_id }}
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.releases.colTarget')" width="120">
        <template #default="{ row }">{{ row.target }}</template>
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
      <ElTableColumn :label="t('rules.releases.colCreatedAt')" width="180">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.releases.colActions')" min-width="420">
        <template #default="{ row }">
          <div class="sl-inline" style="flex-wrap: wrap">
            <ElButton
              size="small"
              :data-test="`release-detail-${row.ruleset_version}`"
              @click="openDetail(row)"
            >
              {{ t("rules.releases.viewDetail") }}
            </ElButton>
            <ElButton
              size="small"
              :data-test="`release-request-gate-${row.ruleset_version}`"
              @click="openGateDialog(row)"
            >
              {{ t("rules.releases.actionRequestGate") }}
            </ElButton>
            <ElButton
              size="small"
              type="success"
              :data-test="`release-approve-${row.ruleset_version}`"
              @click="openApprove(row)"
            >
              {{ t("rules.releases.actionApprove") }}
            </ElButton>
            <ElButton
              size="small"
              type="danger"
              :data-test="`release-reject-${row.ruleset_version}`"
              @click="openReject(row)"
            >
              {{ t("rules.releases.actionReject") }}
            </ElButton>
            <ElButton
              size="small"
              :loading="busyVersion === row.ruleset_version"
              :data-test="`release-activate-${row.ruleset_version}`"
              @click="activateRelease(row)"
            >
              {{ t("rules.releases.actionActivate") }}
            </ElButton>
            <ElButton
              size="small"
              :data-test="`release-rollback-${row.ruleset_version}`"
              @click="openRollback(row)"
            >
              {{ t("rules.releases.actionRollback") }}
            </ElButton>
            <RouterLink
              class="sl-button sl-button--secondary sl-button--sm"
              :to="{ path: '/experiments/new', query: { ruleset_version: row.ruleset_version } }"
              :data-test="`release-create-experiment-${row.ruleset_version}`"
            >
              {{ t("rules.releases.actionCreateExperiment") }}
            </RouterLink>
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

    <ElDrawer
      v-model="detailVisible"
      :title="t('rules.releases.detailTitle')"
      size="640px"
      data-test="release-detail-drawer"
    >
      <div v-if="activeRelease" class="sl-stack">
        <p v-if="detailError" class="sl-form-error" role="alert">{{ detailError }}</p>
        <div class="sl-inline" style="flex-wrap: wrap">
          <StatusBadge
            :label="activeRelease.ruleset_version"
            tone="accent"
          />
          <StatusBadge
            :label="statusLabel(activeRelease.status)"
            :tone="statusTone(activeRelease.status)"
          />
          <StatusBadge
            :label="`${t('rules.releases.targetLabel')}: ${activeRelease.target}`"
            tone="info"
          />
        </div>

        <section class="sl-stack" data-test="release-gate-info">
          <h3 class="sl-card__title">{{ t("rules.releases.gateInfo") }}</h3>
          <span>
            {{ t("rules.releases.gateRunId") }}: {{ activeRelease.gate_run_id ?? t("rules.releases.notAvailable") }}
          </span>
          <span>{{ t("rules.releases.gateMode") }}: {{ gateModeLabel(activeRelease.gate_mode) }}</span>
          <span>
            {{ t("rules.releases.gateVerdict") }}: {{ verdictLabel(activeRelease.gate_verdict) }}
          </span>
        </section>

        <section class="sl-stack" data-test="release-approval-info">
          <h3 class="sl-card__title">{{ t("rules.releases.approvalInfo") }}</h3>
          <span>
            {{ t("rules.releases.approvalStatus") }}:
            {{ activeRelease.approval_status ?? activeRelease.approval?.status ?? t("rules.releases.noApproval") }}
          </span>
          <span>
            {{ t("rules.releases.requestedBy") }}:
            {{ activeRelease.approval_requested_by ?? activeRelease.approval?.requested_by ?? t("rules.releases.notAvailable") }}
          </span>
          <span>
            {{ t("rules.releases.approver") }}:
            {{ activeRelease.approval?.approver_id ?? activeRelease.approved_by ?? t("rules.releases.notAvailable") }}
          </span>
          <span>
            {{ t("rules.releases.requestedAt") }}:
            {{ formatTime(activeRelease.approval?.requested_at) }}
          </span>
          <span>
            {{ t("rules.releases.decidedAt") }}:
            {{ formatTime(activeRelease.approval?.decided_at) }}
          </span>
          <span v-if="activeRelease.approval?.comment">
            {{ t("rules.releases.approvalComment") }}: {{ activeRelease.approval.comment }}
          </span>
          <span>
            {{ t("rules.releases.publishedBy") }}:
            {{ activeRelease.published_by ?? t("rules.releases.notAvailable") }}
          </span>
          <span>
            {{ t("rules.releases.publishedAt") }}:
            {{ formatTime(activeRelease.published_at) }}
          </span>
          <span>
            {{ t("rules.releases.rolledBackAt") }}:
            {{ formatTime(activeRelease.rolled_back_at) }}
          </span>
          <span>
            {{ t("rules.releases.linkedExperiment") }}:
            {{ activeRelease.linked_experiment_id ?? t("rules.releases.notAvailable") }}
          </span>
        </section>

        <section class="sl-stack" data-test="release-conflict-summary">
          <h3 class="sl-card__title">{{ t("rules.releases.conflictSummary") }}</h3>
          <div class="sl-inline" style="flex-wrap: wrap">
            <StatusBadge
              :label="`${t('rules.releases.conflictBlocking')}: ${activeRelease.conflict_summary?.blocking?.length ?? 0}`"
              :tone="(activeRelease.conflict_summary?.blocking?.length ?? 0) > 0 ? 'danger' : 'success'"
            />
            <StatusBadge
              :label="`${t('rules.releases.conflictWarnings')}: ${activeRelease.conflict_summary?.warnings?.length ?? 0}`"
              :tone="(activeRelease.conflict_summary?.warnings?.length ?? 0) > 0 ? 'warning' : 'success'"
            />
          </div>
          <p v-if="activeConflicts.length === 0" class="sl-card__description">
            {{ t("rules.releases.conflictNone") }}
          </p>
          <div
            v-for="(entry, index) in activeConflicts"
            :key="`${String(entry.code)}-${index}`"
            class="sl-card sl-stack"
            style="gap: 4px"
          >
            <div class="sl-inline" style="flex-wrap: wrap">
              <StatusBadge
                :label="entry.severity === 'blocking' ? t('rules.releases.conflictBlocking') : t('rules.releases.conflictWarnings')"
                :tone="entry.severity === 'blocking' ? 'danger' : 'warning'"
              />
              <code>{{ entry.code }}</code>
            </div>
            <span v-if="conflictDetail(entry)" class="sl-field__hint">
              {{ conflictDetail(entry) }}
            </span>
          </div>
        </section>

        <section class="sl-stack" data-test="release-compiled-payload">
          <h3 class="sl-card__title">{{ t("rules.releases.compiledPayload") }}</h3>
          <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(activeRelease.compiled_payload) }}</pre>
        </section>
      </div>
    </ElDrawer>

    <ElDialog
      v-model="gateVisible"
      :title="t('rules.releases.requestGateTitle')"
      width="620px"
      :close-on-click-modal="false"
      data-test="release-gate-dialog"
    >
      <div class="sl-stack">
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.releases.baselineLabel") }}</span>
            <select
              v-model="gateForm.baselineRoundId"
              class="sl-select"
              data-test="release-gate-baseline"
            >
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
          <select
            v-model="gateForm.querySetId"
            class="sl-select"
            data-test="release-gate-query-set"
          >
            <option value="">{{ t("eval.gates.querySetPlaceholder") }}</option>
            <option v-for="qs in gateQuerySets" :key="qs.id" :value="qs.id">
              {{ qs.name }} ({{ qs.item_count ?? 0 }})
            </option>
          </select>
        </label>
        <label v-if="!gateForm.querySetId" class="sl-field">
          <span class="sl-field__label">{{ t("rules.releases.queriesLabel") }}</span>
          <textarea
            v-model="gateForm.queriesText"
            class="sl-textarea"
            :placeholder="t('rules.releases.queriesPlaceholder')"
            data-test="release-gate-queries"
          />
          <span class="sl-field__hint">{{ t("rules.releases.queriesAutoHint") }}</span>
        </label>
        <p v-if="gateError" class="sl-form-error" role="alert" data-test="release-gate-error">
          {{ gateError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="gateVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="gateSubmitting"
          data-test="release-gate-submit"
          @click="submitGate"
        >
          {{ gateSubmitting ? t("common.submitting") : t("rules.releases.actionRequestGate") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="decisionVisible"
      :title="decisionTitle"
      width="480px"
      :close-on-click-modal="false"
      data-test="release-decision-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.releases.decisionCommentLabel") }}</span>
          <ElInput
            v-model="decisionComment"
            type="textarea"
            :rows="3"
            :placeholder="t('rules.releases.decisionCommentPlaceholder')"
            data-test="release-decision-comment"
          />
        </label>
        <p v-if="decisionError" class="sl-form-error" role="alert">{{ decisionError }}</p>
      </div>
      <template #footer>
        <ElButton @click="decisionVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="decisionSubmitting"
          data-test="release-decision-submit"
          @click="submitDecision"
        >
          {{ t("rules.releases.decisionSubmit") }}
        </ElButton>
      </template>
    </ElDialog>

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
          <ElInput
            v-model="rollbackReason"
            type="textarea"
            :rows="3"
            :placeholder="t('rules.releases.rollbackReasonPlaceholder')"
            data-test="release-rollback-reason"
          />
        </label>
        <p v-if="rollbackError" class="sl-form-error" role="alert">{{ rollbackError }}</p>
      </div>
      <template #footer>
        <ElButton @click="rollbackVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="rollbackSubmitting"
          data-test="release-rollback-submit"
          @click="submitRollback"
        >
          {{ t("rules.releases.rollbackSubmit") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>
