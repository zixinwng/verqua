<script setup lang="ts">
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElSelect,
  ElTable,
  ElTableColumn,
  ElTag,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRouter } from "vue-router";
import {
  evalApi,
  platformApi,
  rulesApi,
  type EvalGateRun,
  type EvalRound,
  type QuerySet,
  type RuleRelease,
  type RuleSet,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import FormSection from "../../ui-kit/FormSection.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();

const gatesState = useAsyncData(
  () =>
    evalApi.listGates(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as EvalGateRun[],
);

const explainerOpen = ref(false);
const dialogVisible = ref(false);
const saving = ref(false);
const formError = ref("");
const baselineRounds = ref<EvalRound[]>([]);
const rulesets = ref<RuleSet[]>([]);
const releases = ref<RuleRelease[]>([]);
const querySets = ref<QuerySet[]>([]);
const hasPassedCalibration = ref<boolean | null>(null);

const form = reactive({
  mode: "fast_llm" as "fast_llm" | "hybrid_async",
  baselineRoundId: "",
  rulesetId: "",
  rulesetVersion: "",
  querySetId: "",
  env: "primary" as "primary" | "staging",
  topK: 10,
  maxNdcgDrop: 0.02,
  maxSingleQueryDrop: 0.1,
  maxZeroResultIncrease: 0.05,
  minImprovedRatio: 0.6,
});

const filteredReleases = computed(() => {
  if (!form.rulesetId) return releases.value;
  return releases.value.filter((rel) => rel.ruleset_id === form.rulesetId);
});

watch(
  () => projectStore.activeProjectId,
  () => {
    void gatesState.run();
  },
);

watch(
  () => form.rulesetId,
  (nextRulesetId) => {
    const firstRel = releases.value.find((rel) => rel.ruleset_id === nextRulesetId);
    form.rulesetVersion = firstRel ? firstRel.ruleset_version : "";
  },
);

function verdictLabel(verdict: string | null | undefined): string {
  if (verdict === "pass") return t("eval.gates.verdictPass");
  if (verdict === "fail") return t("eval.gates.verdictFail");
  if (verdict === "inconclusive") return t("eval.gates.verdictInconclusive");
  return t("eval.gates.verdictPending");
}

function verdictTone(verdict: string | null | undefined): StatusTone {
  if (verdict === "pass") return "success";
  if (verdict === "fail") return "danger";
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

function modeLabel(mode: unknown): string {
  if (typeof mode !== "string" || !mode) return "—";
  const key = `eval.gates.mode.${mode}`;
  const translated = t(key);
  return translated === key ? mode : translated;
}

function sourceSummary(sourceRef: Record<string, unknown> | null | undefined): string {
  if (!sourceRef || Object.keys(sourceRef).length === 0) return "—";
  const parts: string[] = [];
  if (typeof sourceRef.system === "string") parts.push(sourceRef.system);
  if (typeof sourceRef.ruleset_id === "string") parts.push(sourceRef.ruleset_id);
  if (typeof sourceRef.ruleset_version === "string") parts.push(`@${sourceRef.ruleset_version}`);
  return parts.length > 0 ? parts.join(" · ") : prettyJson(sourceRef);
}

function metricsSummary(metrics: EvalGateRun["metrics"]): string {
  if (!metrics) return "—";
  const parts: string[] = [];
  if (typeof metrics.candidate_ndcg === "number") parts.push(`NDCG ${metrics.candidate_ndcg.toFixed(3)}`);
  if (typeof metrics.baseline_ndcg === "number") parts.push(`vs ${metrics.baseline_ndcg.toFixed(3)}`);
  if (typeof metrics.ndcg_delta === "number") parts.push(`Δ ${metrics.ndcg_delta.toFixed(3)}`);
  if (typeof metrics.regressed_query_count === "number") parts.push(`regressed=${metrics.regressed_query_count}`);
  return parts.length > 0 ? parts.join(" ") : "—";
}

async function loadAll() {
  if (!projectStore.loaded) await projectStore.load();
  await gatesState.run();
}

function openGateDetail(row: unknown) {
  const gate = row as EvalGateRun;
  void router.push({
    name: "eval-gate-detail",
    params: { id: gate.gate_run_id ?? gate.id },
  });
}

async function openCreate() {
  form.mode = "fast_llm";
  form.baselineRoundId = "";
  form.rulesetId = "";
  form.rulesetVersion = "";
  form.querySetId = "";
  form.env = "primary";
  form.topK = 10;
  formError.value = "";
  dialogVisible.value = true;
  const pid = projectStore.activeProjectId;
  if (!pid) return;
  try {
    const [rList, rsList, relList, qsList, calList] = await Promise.all([
      evalApi.listProjectRounds(pid).catch(() => [] as EvalRound[]),
      rulesApi.listRulesets({ project_id: pid }).catch(() => [] as RuleSet[]),
      rulesApi.listReleases({ project_id: pid }).catch(() => [] as RuleRelease[]),
      platformApi.listQuerySets({ project_id: pid }).catch(() => [] as QuerySet[]),
      evalApi.listCalibrations(pid).catch(() => []),
    ]);
    baselineRounds.value = rList;
    rulesets.value = rsList;
    releases.value = relList;
    querySets.value = qsList;
    hasPassedCalibration.value = calList.some((c) => c.passed);
    if (rsList[0]) form.rulesetId = rsList[0].id;
    const firstRel = relList.find((r) => r.ruleset_id === form.rulesetId) ?? relList[0];
    if (firstRel) form.rulesetVersion = firstRel.ruleset_version;
    if (qsList[0]) form.querySetId = qsList[0].id;
  } catch {
    // Keep dialog usable
  }
}

async function submitGate() {
  formError.value = "";
  const activeProjectId = projectStore.activeProjectId;
  if (!activeProjectId) {
    formError.value = t("eval.gates.projectRequired");
    return;
  }
  if (!form.rulesetId.trim()) {
    formError.value = t("eval.gates.rulesetRequired");
    return;
  }
  if (!form.rulesetVersion.trim()) {
    formError.value = t("eval.gates.versionRequired");
    return;
  }
  if (!form.querySetId) {
    formError.value = t("eval.gates.queriesRequired");
    return;
  }
  saving.value = true;
  try {
    const body: Record<string, unknown> = {
      project_id: activeProjectId,
      idempotency_key: `web-gate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      mode: form.mode,
      query_set_id: form.querySetId,
      env: form.env,
      top_k: form.topK,
      thresholds: {
        max_ndcg_drop: form.maxNdcgDrop,
        max_single_query_drop: form.maxSingleQueryDrop,
        max_zero_result_rate_increase: form.maxZeroResultIncrease,
        min_improved_target_queries_ratio: form.minImprovedRatio,
      },
      source_ref: {
        system: "rulepilot",
        ruleset_id: form.rulesetId.trim(),
        ruleset_version: form.rulesetVersion.trim(),
        query_set_id: form.querySetId,
      },
    };
    if (form.baselineRoundId) body.baseline_round_id = form.baselineRoundId;
    await evalApi.createGate(activeProjectId, body);
    dialogVisible.value = false;
    ElMessage.success(t("eval.gates.createSucceeded"));
    await gatesState.run();
  } catch (err) {
    formError.value = err instanceof Error ? err.message : t("eval.gates.createFailed");
  } finally {
    saving.value = false;
  }
}

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="eval-gates-page">
    <PageHeader
      :eyebrow="t('eval.gates.eyebrow')"
      :title="t('eval.gates.title')"
      :subtitle="t('eval.gates.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="gate-create" @click="openCreate">
          {{ t("eval.gates.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <div class="gates-explainer" data-test="gates-explainer-banner">
      <div class="gates-explainer-head">
        <div class="gates-explainer-title-wrap">
          <strong>{{ t("eval.gates.explainerTitle") }}</strong>
          <span v-if="!explainerOpen" class="gates-explainer-summary">
            {{ t("eval.gates.explainerSummary") }}
          </span>
        </div>
        <ElButton link type="primary" @click="explainerOpen = !explainerOpen">
          {{ explainerOpen ? t("eval.gates.explainerCollapse") : t("eval.gates.explainerExpand") }}
        </ElButton>
      </div>
      <div v-if="explainerOpen" class="gates-explainer-body">
        <p>{{ t("eval.gates.explainerBody") }}</p>
        <p class="sl-field__hint">{{ t("eval.gates.explainerTrigger") }}</p>
      </div>
    </div>

    <ErrorState
      v-if="gatesState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('eval.gates.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <ElTable
      v-else
      :data="gatesState.data.value"
      v-loading="gatesState.loading.value"
      :empty-text="t('common.empty')"
      data-test="eval-gates-table"
      style="width: 100%"
    >
      <ElTableColumn :label="t('eval.gates.colId')" min-width="150">
        <template #default="{ row }">
          <span style="font-family: var(--font-mono)">{{ row.gate_run_id ?? row.id }}</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colMode')" width="130">
        <template #default="{ row }">{{ row.mode ? modeLabel(row.mode) : "—" }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colVerdict')" width="110">
        <template #default="{ row }">
          <StatusBadge :label="verdictLabel(row.verdict)" :tone="verdictTone(row.verdict)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colStatus')" width="110">
        <template #default="{ row }">
          <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colSource')" min-width="190">
        <template #default="{ row }">{{ sourceSummary(row.source_ref) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colMetrics')" min-width="190">
        <template #default="{ row }">{{ metricsSummary(row.metrics) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colCreatedAt')" width="160">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('eval.gates.colActions')" width="110">
        <template #default="{ row }">
          <ElButton
            size="small"
            :data-test="`gate-detail-${row.gate_run_id ?? row.id}`"
            @click="openGateDetail(row)"
          >
            {{ t("eval.gates.viewDetail") }}
          </ElButton>
        </template>
      </ElTableColumn>
      <template #empty>
        <EmptyState :title="t('eval.gates.empty')" :description="t('eval.gates.emptyHint')" />
      </template>
    </ElTable>

    <ElDialog
      v-model="dialogVisible"
      :title="t('eval.gates.form.title')"
      width="680px"
      :close-on-click-modal="false"
      data-test="gate-create-dialog"
    >
      <div class="sl-stack">
        <ElAlert
          v-if="form.mode === 'fast_llm' && hasPassedCalibration === false"
          type="warning"
          :title="t('eval.gates.calibrationWarning')"
          show-icon
          :closable="false"
        >
          <RouterLink to="/eval/calibration">{{ t("eval.gates.goCalibrate") }}</RouterLink>
        </ElAlert>
        <ElTag v-else-if="form.mode === 'fast_llm' && hasPassedCalibration === true" type="success" style="align-self: flex-start">
          {{ t("eval.gates.calibratedReady") }}
        </ElTag>

        <FormSection
          :title="t('uxStandards.eval.gateSections.targetTitle')"
          :description="t('uxStandards.eval.gateSections.targetDesc')"
          :step="1"
          test-id="gate-section-target"
        >
          <div class="sl-form-grid sl-form-grid--two">
            <div class="sl-field">
              <span class="sl-field__label">{{ t("eval.gates.rulesetLabel") }}</span>
              <ElSelect
                v-model="form.rulesetId"
                filterable
                :placeholder="t('eval.gates.rulesetPlaceholder')"
                style="width: 100%"
                data-test="gate-form-ruleset-id"
              >
                <ElOption
                  v-for="rs in rulesets"
                  :key="rs.id"
                  :value="rs.id"
                  :label="`${rs.name} (${rs.slug})`"
                />
              </ElSelect>
            </div>
            <div class="sl-field">
              <span class="sl-field__label">{{ t("eval.gates.releaseLabel") }}</span>
              <ElSelect
                v-model="form.rulesetVersion"
                filterable
                allow-create
                :placeholder="t('eval.gates.releasePlaceholder')"
                style="width: 100%"
                data-test="gate-form-ruleset-version"
              >
                <ElOption
                  v-for="rel in filteredReleases"
                  :key="rel.ruleset_version"
                  :value="rel.ruleset_version"
                  :label="`${rel.ruleset_version} (${rel.status})`"
                />
              </ElSelect>
            </div>
            <div class="sl-field sl-form-field--full">
              <span class="sl-field__label">{{ t("eval.gates.querySetLabel") }}</span>
              <ElSelect
                v-model="form.querySetId"
                filterable
                :placeholder="t('eval.gates.querySetPlaceholder')"
                style="width: 100%"
                data-test="gate-form-query-set"
              >
                <ElOption
                  v-for="qs in querySets"
                  :key="qs.id"
                  :value="qs.id"
                  :label="`${qs.name} (${qs.item_count ?? 0})`"
                />
              </ElSelect>
            </div>
          </div>
        </FormSection>

        <FormSection
          :title="t('uxStandards.eval.gateSections.methodTitle')"
          :description="t('uxStandards.eval.gateSections.methodDesc')"
          :step="2"
          test-id="gate-section-method"
        >
          <div class="sl-form-grid sl-form-grid--two">
            <div class="sl-field">
              <span class="sl-field__label">{{ t("eval.gates.form.mode") }}</span>
              <ElSelect v-model="form.mode" style="width: 100%" data-test="gate-form-mode">
                <ElOption value="fast_llm" :label="modeLabel('fast_llm')" />
                <ElOption value="hybrid_async" :label="modeLabel('hybrid_async')" />
              </ElSelect>
            </div>
            <div class="sl-field">
              <span class="sl-field__label">{{ t("eval.gates.envLabel") }}</span>
              <ElSelect v-model="form.env" style="width: 100%">
                <ElOption value="primary" :label="t('eval.gates.envPrimary')" />
                <ElOption value="staging" :label="t('eval.gates.envStaging')" />
              </ElSelect>
            </div>
            <div class="sl-field">
              <span class="sl-field__label">{{ t("eval.gates.topKLabel") }}</span>
              <ElInputNumber v-model="form.topK" :min="1" :max="50" style="width: 100%" />
            </div>
            <div class="sl-field sl-form-field--full">
              <span class="sl-field__label">{{ t("eval.gates.form.baseline") }}</span>
              <ElSelect
                v-model="form.baselineRoundId"
                clearable
                filterable
                :placeholder="t('eval.gates.form.baselineNone')"
                style="width: 100%"
                data-test="gate-form-baseline"
              >
                <ElOption v-for="round in baselineRounds" :key="round.id" :value="round.id" :label="round.name" />
              </ElSelect>
            </div>
          </div>
        </FormSection>

        <FormSection
          :title="t('uxStandards.eval.gateSections.thresholdsTitle')"
          :description="t('uxStandards.eval.gateSections.thresholdsDesc')"
          :step="3"
          test-id="gate-section-thresholds"
        >
          <div class="sl-form-grid sl-form-grid--two">
            <div class="sl-field">
              <span class="sl-field__label">{{ t("eval.gates.thresholdMaxNdcgDrop") }}</span>
              <ElInputNumber v-model="form.maxNdcgDrop" :min="0" :max="1" :step="0.01" style="width: 100%" />
            </div>
            <div class="sl-field">
              <span class="sl-field__label">{{ t("eval.gates.thresholdMaxSingleDrop") }}</span>
              <ElInputNumber v-model="form.maxSingleQueryDrop" :min="0" :max="1" :step="0.05" style="width: 100%" />
            </div>
            <div class="sl-field">
              <span class="sl-field__label">{{ t("eval.gates.thresholdMaxZeroRate") }}</span>
              <ElInputNumber v-model="form.maxZeroResultIncrease" :min="0" :max="1" :step="0.01" style="width: 100%" />
            </div>
            <div class="sl-field">
              <span class="sl-field__label">{{ t("eval.gates.thresholdMinImproved") }}</span>
              <ElInputNumber v-model="form.minImprovedRatio" :min="0" :max="1" :step="0.05" style="width: 100%" />
            </div>
          </div>
        </FormSection>

        <p v-if="formError" class="sl-form-error" role="alert" data-test="gate-form-error">
          {{ formError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="dialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="saving"
          data-test="gate-form-submit"
          @click="submitGate"
        >
          {{ saving ? t("common.saving") : t("common.submit") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.gates-explainer {
  border: 1px solid var(--line);
  background: var(--surface-raised);
  border-radius: var(--radius-md);
  padding: 10px 16px;
}
.gates-explainer-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.gates-explainer-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.gates-explainer-summary {
  font-size: 12.5px;
  color: var(--text-muted);
}
.gates-explainer-body {
  margin-top: 8px;
  font-size: 13px;
  color: var(--text-muted);
  line-height: 1.55;
}
.gates-explainer-body p {
  margin: 0 0 4px;
}
</style>
