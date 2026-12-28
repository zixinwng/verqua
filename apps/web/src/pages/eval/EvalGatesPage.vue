<script setup lang="ts">
import { ElAlert, ElButton, ElDialog, ElInput, ElInputNumber, ElMessage, ElOption, ElRadioButton, ElRadioGroup, ElSelect, ElTable, ElTableColumn, ElTag } from "element-plus";;
import { aiAnswerApi, type AiAnswerVersionDto } from "../../api/ai-answer";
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
import { useTenantStore } from "../../stores/tenant";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import FormSection from "../../ui-kit/FormSection.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import FilterBar from "../../ui-kit/FilterBar.vue";
import { formatTime, prettyJson } from "../../utils/format";

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();
const tenant = useTenantStore();

type ThresholdPresetKey = "loose" | "standard" | "strict";

const THRESHOLD_PRESETS: Record<
  ThresholdPresetKey,
  {
    maxNdcgDrop: number;
    maxSingleQueryDrop: number;
    maxZeroResultIncrease: number;
    minImprovedRatio: number;
  }
> = {
  loose: {
    maxNdcgDrop: 0.05,
    maxSingleQueryDrop: 0.2,
    maxZeroResultIncrease: 0.1,
    minImprovedRatio: 0.4,
  },
  standard: {
    maxNdcgDrop: 0.02,
    maxSingleQueryDrop: 0.1,
    maxZeroResultIncrease: 0.05,
    minImprovedRatio: 0.6,
  },
  strict: {
    maxNdcgDrop: 0.01,
    maxSingleQueryDrop: 0.05,
    maxZeroResultIncrease: 0.02,
    minImprovedRatio: 0.8,
  },
};

const gatesState = useAsyncData(
  () =>
    evalApi.listGates(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as EvalGateRun[],
);

const thresholdPreset = ref<ThresholdPresetKey | "custom">("standard");
const searchAiAnswerEnabled = computed(() => projectStore.isSearchAiAnswerEnabled);
const gateTarget = ref<"search" | "ai_answer">("search");
const aiAnswerVersions = ref<AiAnswerVersionDto[]>([]);
const aiGateForm = reactive({
  versionId: "",
  querySetId: "",
  queriesText: "",
  minFaithfulness: 0.9,
  maxSevereHallucinations: 0,
  minRelevance: 0.7,
  maxTtftMs: 3500,
  maxCostUsd: 0.05,
});

const keywordFilter = ref("");
const visibleGates = computed(() =>
  gatesState.data.value.filter((g) => {
    if (!(searchAiAnswerEnabled.value ? true : g.mode !== "ai_answer_5dim")) return false;
    const kw = keywordFilter.value.trim().toLowerCase();
    if (!kw) return true;
    const id = String(g.gate_run_id ?? g.id ?? "").toLowerCase();
    const src = sourceSummary(g.source_ref).toLowerCase();
    return id.includes(kw) || src.includes(kw);
  }),
);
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
  maxFloorViolation: undefined as number | undefined,
  minInterPersonaDiversity: undefined as number | undefined,
  maxColdStartDrop: undefined as number | undefined,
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
  if (verdict === "pass" || verdict === "passed") return t("eval.gates.verdictPass");
  if (verdict === "fail" || verdict === "failed") return t("eval.gates.verdictFail");
  if (verdict === "inconclusive") return t("eval.gates.verdictInconclusive");
  return t("eval.gates.verdictPending");
}

function verdictTone(verdict: string | null | undefined): StatusTone {
  if (verdict === "pass" || verdict === "passed") return "success";
  if (verdict === "fail" || verdict === "failed") return "danger";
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
  if (sourceRef.kind === "ai_answer") {
    const ver = typeof sourceRef.prompt_version === "string" ? sourceRef.prompt_version : "active";
    return `AI Answer · ${ver}`;
  }
  const parts: string[] = [];
  if (typeof sourceRef.system === "string") parts.push(sourceRef.system);
  if (typeof sourceRef.ruleset_id === "string") parts.push(sourceRef.ruleset_id);
  if (typeof sourceRef.ruleset_version === "string") parts.push(`@${sourceRef.ruleset_version}`);
  return parts.length > 0 ? parts.join(" · ") : prettyJson(sourceRef);
}

function metricsSummary(metrics: EvalGateRun["metrics"]): string {
  if (!metrics) return "—";
  const m = metrics as unknown as Record<string, unknown>;
  if (typeof m.avg_faithfulness === "number") {
    const parts = [
      `Faith ${(m.avg_faithfulness * 100).toFixed(1)}%`,
      `Halluc ${String(m.severe_hallucination_count ?? 0)}`,
    ];
    if (typeof m.p95_ttft_ms === "number") parts.push(`P95 ${m.p95_ttft_ms}ms`);
    return parts.join(" ");
  }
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

function applyThresholdPreset(preset: ThresholdPresetKey) {
  thresholdPreset.value = preset;
  const values = THRESHOLD_PRESETS[preset];
  form.maxNdcgDrop = values.maxNdcgDrop;
  form.maxSingleQueryDrop = values.maxSingleQueryDrop;
  form.maxZeroResultIncrease = values.maxZeroResultIncrease;
  form.minImprovedRatio = values.minImprovedRatio;
}

function markCustomThresholds() {
  thresholdPreset.value = "custom";
}

async function openCreate() {
  gateTarget.value = "search";
  aiGateForm.versionId = "";
  aiGateForm.querySetId = "";
  aiGateForm.queriesText = "";
  aiAnswerVersions.value = [];
  form.mode = "fast_llm";
  form.baselineRoundId = "";
  form.rulesetId = "";
  form.rulesetVersion = "";
  form.querySetId = "";
  form.env = "primary";
  form.topK = 10;
  applyThresholdPreset("standard");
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
    if (searchAiAnswerEnabled.value) {
      const profs = await aiAnswerApi.listProfiles(pid).catch(() => ({ items: [] }));
      const activeProf = profs.items.find((p) => p.enabled) ?? profs.items[0];
      if (activeProf) {
        const vers = await aiAnswerApi.listVersions(pid, activeProf.id).catch(() => ({ items: [] }));
        aiAnswerVersions.value = vers.items;
      }
    }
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
  if (gateTarget.value === "ai_answer") {
    const queries = aiGateForm.queriesText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!aiGateForm.querySetId && queries.length === 0) {
      formError.value = t("eval.gates.queriesRequired");
      return;
    }
    saving.value = true;
    try {
      const res = await aiAnswerApi.runGate(activeProjectId, {
        ...(aiGateForm.versionId ? { version_id: aiGateForm.versionId } : {}),
        ...(aiGateForm.querySetId ? { query_set_id: aiGateForm.querySetId } : { queries }),
        thresholds: {
          min_faithfulness: aiGateForm.minFaithfulness,
          max_severe_hallucinations: aiGateForm.maxSevereHallucinations,
          min_relevance: aiGateForm.minRelevance,
          max_ttft_ms: aiGateForm.maxTtftMs,
          max_cost_per_query_usd: aiGateForm.maxCostUsd,
        },
      });
      dialogVisible.value = false;
      ElMessage.success(t("eval.gates.createSucceeded"));
      await gatesState.run();
      await router.push({
        name: "eval-gate-detail",
        params: { id: res.item.gate_run_id },
      });
    } catch (err) {
      formError.value = err instanceof Error ? err.message : t("eval.gates.createFailed");
    } finally {
      saving.value = false;
    }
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
        ...(form.maxFloorViolation !== undefined
          ? { max_relevance_floor_violation_rate: form.maxFloorViolation }
          : {}),
        ...(form.minInterPersonaDiversity !== undefined
          ? { min_inter_persona_diversity: form.minInterPersonaDiversity }
          : {}),
        ...(form.maxColdStartDrop !== undefined
          ? { max_cold_start_parity_drop: form.maxColdStartDrop }
          : {}),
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
      :eyebrow="t('nav.top.evaluation')"
      :title="t('eval.gates.title')"
      :subtitle="t('eval.gates.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="gate-create" @click="openCreate">
          {{ t("eval.gates.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <div class="gates-guide" data-test="gates-explainer-banner">
      <strong class="gates-guide__title">{{ t("ux.eval.gates.guideTitle") }}</strong>
      <ol class="gates-guide__steps">
        <li data-test="gates-guide-step-1">
          <span class="gates-guide__index">1</span>
          <span>{{ t("ux.eval.gates.guideStep1") }}</span>
        </li>
        <li class="gates-guide__arrow" aria-hidden="true">→</li>
        <li data-test="gates-guide-step-2">
          <span class="gates-guide__index">2</span>
          <span>{{ t("ux.eval.gates.guideStep2") }}</span>
        </li>
        <li class="gates-guide__arrow" aria-hidden="true">→</li>
        <li data-test="gates-guide-step-3">
          <span class="gates-guide__index">3</span>
          <span>{{ t("ux.eval.gates.guideStep3") }}</span>
        </li>
      </ol>
      <p class="gates-guide__path sl-field__hint" data-test="dual-defense-eval-banner">
        {{ t("nav.sidebar.evaluation.dualDefenseEval") }}
        <RouterLink
          v-if="tenant.isModuleEnabled('experiments')"
          to="/experiments/guardrails"
          data-test="dual-defense-to-guardrails"
        >
          {{ t("nav.sidebar.evaluation.dualDefenseToGuardrails") }}
        </RouterLink>
      </p>
      <p class="gates-guide__path sl-field__hint">
        {{ t("ux.eval.gates.guidePrimaryPath") }}
        <RouterLink to="/rules/releases" data-test="gates-guide-releases-link">
          {{ t("ux.eval.gates.guideReleasesLink") }}
        </RouterLink>
        ·
        <RouterLink to="/overview/autopilot" data-test="gates-guide-autopilot-link">
          {{ t("ux.eval.gates.guideAutopilotLink") }}
        </RouterLink>
      </p>
    </div>

    <FilterBar
      :applied-count="keywordFilter ? 1 : 0"
      data-test="gates-filter-bar"
      @reset="keywordFilter = ''"
    >
      <ElInput
        v-model="keywordFilter"
        size="small"
        clearable
        class="sl-w-md"
        :placeholder="t('common.search')"
        data-test="gates-keyword-filter"
      />
    </FilterBar>

    <ErrorState
      v-if="gatesState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('eval.gates.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <ElTable class="sl-w-full"
      v-else
      :data="visibleGates"
      v-loading="gatesState.loading.value"
      :empty-text="t('common.empty')"
      data-test="eval-gates-table"
    >
      <ElTableColumn :label="t('eval.gates.colId')" min-width="150">
        <template #default="{ row }">
          <span class="st-1">{{ row.gate_run_id ?? row.id }}</span>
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
      width="820px"
      :close-on-click-modal="false"
      data-test="gate-create-dialog"
    >
      <div class="sl-stack">
        <div v-if="searchAiAnswerEnabled" class="sl-inline st-2">
          <span class="sl-field__label">{{ t("aiAnswer.evalWizard.targetLabel") }}</span>
          <ElRadioGroup v-model="gateTarget" data-test="gate-target-switch">
            <ElRadioButton value="search">{{ t("aiAnswer.evalWizard.targetSearch") }}</ElRadioButton>
            <ElRadioButton value="ai_answer">{{ t("aiAnswer.evalWizard.targetAiAnswer") }}</ElRadioButton>
          </ElRadioGroup>
        </div>

        <template v-if="gateTarget === 'ai_answer'">
          <FormSection
            :title="t('aiAnswer.gates.sectionTarget')"
            :description="t('aiAnswer.gates.sectionTargetDesc')"
            :step="1"
          >
            <div class="sl-form-grid sl-form-grid--two">
              <div class="sl-field">
                <span class="sl-field__label">{{ t("aiAnswer.evalWizard.versionLabel") }}</span>
                <ElSelect class="sl-w-full" v-model="aiGateForm.versionId" clearable :placeholder="t('aiAnswer.evalWizard.versionFollowActive')">
                  <ElOption v-for="v in aiAnswerVersions" :key="v.id" :value="v.id" :label="`${v.version} (${v.status})`" />
                </ElSelect>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("eval.gates.querySetLabel") }}</span>
                <ElSelect class="sl-w-full" v-model="aiGateForm.querySetId" clearable filterable :placeholder="t('eval.gates.querySetPlaceholder')">
                  <ElOption v-for="qs in querySets" :key="qs.id" :value="qs.id" :label="`${qs.name} (${qs.item_count ?? 0})`" />
                </ElSelect>
              </div>
              <div class="sl-field sl-form-field--full">
                <span class="sl-field__label">{{ t("aiAnswer.sandbox.queriesLabel") }}</span>
                <ElInput v-model="aiGateForm.queriesText" type="textarea" :rows="3" :placeholder="t('aiAnswer.sandbox.defaultCompareQueries')" />
              </div>
            </div>
          </FormSection>
          <FormSection
            :title="t('uxStandards.eval.gateSections.thresholdsTitle')"
            :description="t('aiAnswer.gates.thresholdsDesc')"
            :step="2"
          >
            <div class="sl-form-grid sl-form-grid--two">
              <div class="sl-field">
                <span class="sl-field__label">{{ t("aiAnswer.gates.minFaithfulness") }}</span>
                <ElInputNumber class="sl-w-full" v-model="aiGateForm.minFaithfulness" :min="0" :max="1" :step="0.05" />
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("aiAnswer.gates.maxHallucinations") }}</span>
                <ElInputNumber class="sl-w-full" v-model="aiGateForm.maxSevereHallucinations" :min="0" :max="50" />
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("aiAnswer.gates.minRelevance") }}</span>
                <ElInputNumber class="sl-w-full" v-model="aiGateForm.minRelevance" :min="0" :max="1" :step="0.05" />
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("aiAnswer.gates.maxTtftMs") }}</span>
                <ElInputNumber class="sl-w-full" v-model="aiGateForm.maxTtftMs" :min="100" :max="15000" :step="100" />
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("aiAnswer.gates.maxCostUsd") }}</span>
                <ElInputNumber class="sl-w-full" v-model="aiGateForm.maxCostUsd" :min="0.001" :max="1" :step="0.005" />
              </div>
            </div>
          </FormSection>
        </template>

        <template v-else>
        <ElAlert
          v-if="form.mode === 'fast_llm' && hasPassedCalibration === false"
          type="warning"
          :title="t('eval.gates.calibrationWarning')"
          show-icon
          :closable="false"
        >
          <RouterLink to="/eval/calibration">{{ t("eval.gates.goCalibrate") }}</RouterLink>
        </ElAlert>
        <ElTag class="st-3" v-else-if="form.mode === 'fast_llm' && hasPassedCalibration === true" type="success">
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
              <ElSelect class="sl-w-full"
                v-model="form.rulesetId"
                filterable
                :placeholder="t('eval.gates.rulesetPlaceholder')"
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
              <ElSelect class="sl-w-full"
                v-model="form.rulesetVersion"
                filterable
                allow-create
                :placeholder="t('eval.gates.releasePlaceholder')"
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
              <ElSelect class="sl-w-full"
                v-model="form.querySetId"
                filterable
                :placeholder="t('eval.gates.querySetPlaceholder')"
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
          <div class="gate-mode-cards" data-test="gate-form-mode">
            <button
              type="button"
              class="gate-mode-card"
              :class="{ 'is-active': form.mode === 'fast_llm' }"
              data-test="gate-mode-fast_llm"
              @click="form.mode = 'fast_llm'"
            >
              <strong>{{ t("ux.eval.gates.mode.fast_llm.title") }}</strong>
              <span class="gate-mode-card__desc">{{ t("ux.eval.gates.mode.fast_llm.desc") }}</span>
              <span class="gate-mode-card__chip">{{ t("ux.eval.gates.mode.fast_llm.accuracy") }}</span>
            </button>
            <button
              type="button"
              class="gate-mode-card"
              :class="{ 'is-active': form.mode === 'hybrid_async' }"
              data-test="gate-mode-hybrid_async"
              @click="form.mode = 'hybrid_async'"
            >
              <strong>{{ t("ux.eval.gates.mode.hybrid_async.title") }}</strong>
              <span class="gate-mode-card__desc">{{ t("ux.eval.gates.mode.hybrid_async.desc") }}</span>
              <span class="gate-mode-card__chip">{{ t("ux.eval.gates.mode.hybrid_async.accuracy") }}</span>
            </button>
          </div>
          <div class="sl-form-grid sl-form-grid--two">
            <div class="sl-field">
              <span class="sl-field__label">{{ t("eval.gates.envLabel") }}</span>
              <ElSelect class="sl-w-full" :placeholder="t('common.ph.env')" v-model="form.env">
                <ElOption value="primary" :label="t('eval.gates.envPrimary')" />
                <ElOption value="staging" :label="t('eval.gates.envStaging')" />
              </ElSelect>
            </div>
            <div class="sl-field">
              <span class="sl-field__label">{{ t("eval.gates.topKLabel") }}</span>
              <ElInputNumber class="sl-w-full" v-model="form.topK" :min="1" :max="50" />
            </div>
            <div class="sl-field sl-form-field--full">
              <span class="sl-field__label">{{ t("eval.gates.form.baseline") }}</span>
              <ElSelect class="sl-w-full"
                v-model="form.baselineRoundId"
                clearable
                filterable
                :placeholder="t('eval.gates.form.baselineNone')"
                data-test="gate-form-baseline"
              >
                <ElOption v-for="round in baselineRounds" :key="round.id" :value="round.id" :label="round.name" />
              </ElSelect>
              <span class="sl-field__hint">{{ t("ux.eval.gates.baselineHint") }}</span>
            </div>
          </div>
        </FormSection>

        <FormSection
          :title="t('uxStandards.eval.gateSections.thresholdsTitle')"
          :description="t('uxStandards.eval.gateSections.thresholdsDesc')"
          :step="3"
          test-id="gate-section-thresholds"
        >
          <div class="sl-field">
            <span class="sl-field__label">{{ t("ux.eval.gates.thresholdsPresetLabel") }}</span>
            <div class="gate-preset-row" data-test="gate-threshold-presets">
              <button
                v-for="preset in (['loose', 'standard', 'strict'] as const)"
                :key="preset"
                type="button"
                class="gate-preset-btn"
                :class="{ 'is-active': thresholdPreset === preset }"
                :data-test="`gate-threshold-preset-${preset}`"
                @click="applyThresholdPreset(preset)"
              >
                {{ t(`ux.eval.gates.presets.${preset}`) }}
              </button>
            </div>
            <span class="sl-field__hint">
              {{
                thresholdPreset === "custom"
                  ? t("ux.eval.gates.presets.custom")
                  : t(`ux.eval.gates.presetHints.${thresholdPreset}`)
              }}
            </span>
          </div>
          <details class="gate-threshold-advanced" data-test="gate-threshold-advanced">
            <summary>
              {{ t("ux.eval.gates.advancedThresholds") }}
              <span class="sl-field__hint">
                {{ t(`ux.eval.gates.presets.${thresholdPreset}`) }}
              </span>
            </summary>
            <div class="sl-form-grid sl-form-grid--two">
              <div class="sl-field">
                <span class="sl-field__label">{{ t("eval.gates.thresholdMaxNdcgDrop") }}</span>
                <ElInputNumber class="sl-w-full"
                  v-model="form.maxNdcgDrop"
                  :min="0"
                  :max="1"
                  :step="0.01"
                  data-test="gate-threshold-max-ndcg-drop"
                  @change="markCustomThresholds"
                />
                <span class="sl-field__hint">{{ t("ux.eval.gates.thresholdHints.maxNdcgDrop") }}</span>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("personalization.eval.gateFloorLabel") }}</span>
                <ElInputNumber class="sl-w-full"
                  v-model="form.maxFloorViolation"
                  :min="0"
                  :max="1"
                  :step="0.01"
                  data-test="gate-threshold-floor-rate"
                />
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("personalization.eval.gateDiversityLabel") }}</span>
                <ElInputNumber class="sl-w-full"
                  v-model="form.minInterPersonaDiversity"
                  :min="0"
                  :max="1"
                  :step="0.05"
                  data-test="gate-threshold-diversity"
                />
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("personalization.eval.gateColdDropLabel") }}</span>
                <ElInputNumber class="sl-w-full"
                  v-model="form.maxColdStartDrop"
                  :min="0"
                  :max="1"
                  :step="0.01"
                  data-test="gate-threshold-cold-drop"
                />
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("eval.gates.thresholdMaxSingleDrop") }}</span>
                <ElInputNumber class="sl-w-full"
                  v-model="form.maxSingleQueryDrop"
                  :min="0"
                  :max="1"
                  :step="0.05"
                  data-test="gate-threshold-max-single-drop"
                  @change="markCustomThresholds"
                />
                <span class="sl-field__hint">{{ t("ux.eval.gates.thresholdHints.maxSingleDrop") }}</span>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("eval.gates.thresholdMaxZeroRate") }}</span>
                <ElInputNumber class="sl-w-full"
                  v-model="form.maxZeroResultIncrease"
                  :min="0"
                  :max="1"
                  :step="0.01"
                  data-test="gate-threshold-max-zero-rate"
                  @change="markCustomThresholds"
                />
                <span class="sl-field__hint">{{ t("ux.eval.gates.thresholdHints.maxZeroRate") }}</span>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("eval.gates.thresholdMinImproved") }}</span>
                <ElInputNumber class="sl-w-full"
                  v-model="form.minImprovedRatio"
                  :min="0"
                  :max="1"
                  :step="0.05"
                  data-test="gate-threshold-min-improved"
                  @change="markCustomThresholds"
                />
                <span class="sl-field__hint">{{ t("ux.eval.gates.thresholdHints.minImproved") }}</span>
              </div>
            </div>
          </details>
        </FormSection>
        </template>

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
.st-1 {
  font-family: var(--font-mono);
}

.st-2 {
  justify-content: space-between;
  flex-wrap: wrap;
}

.st-3 {
  align-self: flex-start;
}
.gates-guide {
  border: 1px solid var(--line);
  background: var(--surface-raised);
  border-radius: var(--radius-md);
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.gates-guide__title {
  font-size: 13px;
  color: var(--text);
}
.gates-guide__steps {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 12.5px;
  color: var(--text-muted);
}
.gates-guide__steps li {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.gates-guide__index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  font-size: 11px;
  font-weight: 600;
}
.gates-guide__arrow {
  color: var(--text-faint);
}
.gates-guide__path {
  margin: 0;
}
.gate-mode-cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.gate-mode-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  text-align: left;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--line-strong);
  background: var(--surface);
  cursor: pointer;
  transition: border-color var(--motion), background-color var(--motion), box-shadow var(--motion);
}
.gate-mode-card:hover {
  border-color: var(--accent);
}
.gate-mode-card:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}
.gate-mode-card.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.gate-mode-card__desc {
  font-size: 12.5px;
  color: var(--text-muted);
  line-height: 1.5;
}
.gate-mode-card__chip {
  align-self: flex-start;
  font-size: 11.5px;
  color: var(--text-muted);
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  padding: 2px 8px;
  background: var(--surface-raised);
}
.gate-preset-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.gate-preset-btn {
  padding: 5px 14px;
  border-radius: var(--radius-full);
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text-muted);
  font-size: 12.5px;
  cursor: pointer;
}
.gate-preset-btn:hover {
  border-color: var(--accent);
  color: var(--text);
}
.gate-preset-btn.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  font-weight: 600;
}
.gate-threshold-advanced {
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: 8px 12px;
  background: var(--surface-muted);
}
.gate-threshold-advanced > summary {
  cursor: pointer;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 8px;
}
.gate-threshold-advanced[open] > summary {
  margin-bottom: 10px;
}
@media (max-width: 720px) {
  .gate-mode-cards {
    grid-template-columns: 1fr;
  }
}
</style>
