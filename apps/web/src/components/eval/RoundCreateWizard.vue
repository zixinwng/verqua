<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElInputNumber,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  ElStep,
  ElSteps,
  ElSwitch,
  ElTabPane,
  ElTabs,
  ElTag,
} from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import {
  casesApi,
  evalApi,
  platformApi,
  rulesApi,
  type EligibleOptionsResponse,
  type EvalComparisonTarget,
  type LlmProvider,
  type QuerySet,
  type QuerySetDetailResponse,
  type EvalPersonaDto,
  personaEvalApi,
} from "../../api/client";
import { aiAnswerApi, type AiAnswerVersionDto } from "../../api/ai-answer";
import {
  buildLocalQuerySetProfile,
  evalUxApi,
  isQuerySetProfile,
  type QuerySetProfile,
  type QuerySetProfileStratumKey,
} from "../../api/ux/eval";
import AiCapabilityNotice from "../AiCapabilityNotice.vue";
import TelemetryQuerySetDialog from "./TelemetryQuerySetDialog.vue";
import { useProjectStore } from "../../stores/project";
import { parseQueryBatch } from "../../utils/evalMetrics";

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    clusterId?: string;
    prefillQueries?: string[];
    defaultName?: string;
    defaultQuerySetId?: string;
  }>(),
  {
    clusterId: "",
    prefillQueries: () => [],
    defaultName: "",
    defaultQuerySetId: "",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  created: [roundId: string];
}>();

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();
const evalAssistEnabled = computed(() => projectStore.isAiCapabilityEnabled("eval_assist"));
const masterAiDisabled = computed(() => !projectStore.activeProjectAiCapabilities.enabled);
const searchAiAnswerEnabled = computed(() => projectStore.isSearchAiAnswerEnabled);

const MODES = ["llm_cascade", "llm_panel", "llm_human", "human"] as const;
const STEP_KEYS = ["stepBasic", "stepMode", "stepReview"] as const;
const MODE_ESTIMATES: Record<
  (typeof MODES)[number],
  { minutesPerQuery: number; cost: "low" | "medium" | "high" }
> = {
  llm_cascade: { minutesPerQuery: 0.06, cost: "low" },
  llm_panel: { minutesPerQuery: 0.15, cost: "medium" },
  llm_human: { minutesPerQuery: 0.25, cost: "high" },
  human: { minutesPerQuery: 0.5, cost: "high" },
};
const LARGE_QUERY_SET_THRESHOLD = 500;

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

const step = ref(0);

const projectId = computed(() => projectStore.activeProjectId);
const roundEvalDimension = ref<"query" | "persona">("query");
const selectedPersonaIds = ref<string[]>([]);
const personaOptions = ref<EvalPersonaDto[]>([]);

watch(
  () => [props.modelValue, projectId.value] as const,
  ([open, pid]) => {
    if (!open || !pid) return;
    personaEvalApi.listPersonas(pid).then((list) => {
      personaOptions.value = list;
    }).catch(() => {
      personaOptions.value = [];
    });
  },
  { immediate: true },
);
const evalTarget = ref<"search" | "ai_answer">("search");
const aiAnswerVersions = ref<AiAnswerVersionDto[]>([]);
const aiAnswerVersionId = ref("");
const name = ref("");
const queryInputTab = ref<"query_set" | "manual">("query_set");
const rawQueries = ref("");
const mode = ref<(typeof MODES)[number]>(evalAssistEnabled.value ? "llm_cascade" : "human");
const llmProviderId = ref("");
const preannotate = ref(evalAssistEnabled.value);
const reuseGoldLabels = ref(true);
const sourceMode = ref<"connector" | "manual">("connector");
const env = ref<"primary" | "staging">("primary");
const topK = ref(10);
const providers = ref<LlmProvider[]>([]);
const submitting = ref(false);
const error = ref("");
const querySets = ref<QuerySet[]>([]);
const selectedQuerySetId = ref("");
const selectedQuerySetDetail = ref<QuerySetDetailResponse | null>(null);
const querySetLoading = ref(false);
const importFileInput = ref<HTMLInputElement | null>(null);
const telemetryVisible = ref(false);
const clusterTitle = ref("");
const eligibleOptions = ref<EligibleOptionsResponse>({ pipelines: [], rulesets: [] });
const evalTargetMode = ref<"single_target" | "compare_baseline">("single_target");
const comparisonRulesetVersion = ref("");
const comparisonPipelineKey = ref("");
const querySetProfile = ref<QuerySetProfile | null>(null);

const parseResult = computed<{ queries: ReturnType<typeof parseQueryBatch>; error: boolean }>(() => {
  try {
    return { queries: parseQueryBatch(rawQueries.value), error: false };
  } catch {
    return { queries: [], error: true };
  }
});

const selectedProject = computed(() => projectStore.activeProject);
const selectedProvider = computed(
  () => providers.value.find((provider) => provider.id === llmProviderId.value) ?? null,
);

const livePipelineLabel = computed(() => {
  const pipe = eligibleOptions.value.default_pipeline;
  if (!pipe) return t("ux.eval.comparison.liveConfigNone");
  return `${pipe.name} · ${pipe.slug}@${pipe.version}`;
});

const liveRulesetLabel = computed(() => {
  const version = eligibleOptions.value.main_active_version;
  if (!version) return t("ux.eval.comparison.liveConfigNone");
  const matched = eligibleOptions.value.rulesets.find(
    (entry) => entry.ruleset_version === version,
  );
  return matched ? `${matched.ruleset_name} · ${version}` : version;
});

const comparisonRulesetOptions = computed(() =>
  eligibleOptions.value.rulesets.map((entry) => {
    const isLive =
      Boolean(eligibleOptions.value.main_active_version) &&
      entry.ruleset_version === eligibleOptions.value.main_active_version;
    const base = `${entry.ruleset_name} · ${entry.ruleset_version}`;
    return {
      value: entry.ruleset_version,
      label: isLive ? `${base} · ${t("ux.eval.comparison.liveBadge")}` : base,
      isLive,
    };
  }),
);

const comparisonPipelineOptions = computed(() => {
  const def = eligibleOptions.value.default_pipeline;
  return eligibleOptions.value.pipelines.map((entry) => {
    const isLive = Boolean(
      def && entry.slug === def.slug && entry.version === def.version,
    );
    const base = entry.is_system_preset
      ? `${entry.name} · ${entry.version}`
      : `${entry.name} · ${entry.slug}@${entry.version}`;
    return {
      value: `${entry.slug}::${entry.version}`,
      label: isLive ? `${base} · ${t("ux.eval.comparison.liveBadge")}` : base,
      isLive,
    };
  });
});

const reviewEffectivePipeline = computed(() => {
  if (selectedPipelineKey.value) {
    const matched = comparisonPipelineOptions.value.find(
      (opt) => opt.value === selectedPipelineKey.value,
    );
    return matched?.label ?? selectedPipelineKey.value;
  }
  return `${livePipelineLabel.value} (${t("ux.eval.comparison.reviewFollowLive")})`;
});

const reviewEffectiveRuleset = computed(() => {
  if (selectedRulesetVersion.value) {
    const matched = comparisonRulesetOptions.value.find(
      (opt) => opt.value === selectedRulesetVersion.value,
    );
    return matched?.label ?? selectedRulesetVersion.value;
  }
  return `${liveRulesetLabel.value} (${t("ux.eval.comparison.reviewFollowLive")})`;
});

const selectedRulesetVersion = computed(() => (comparisonRulesetVersion.value ?? "").trim());
const selectedPipelineKey = computed(() => (comparisonPipelineKey.value ?? "").trim());
const comparisonJoint = computed(
  () => Boolean(selectedRulesetVersion.value) && Boolean(selectedPipelineKey.value),
);

function buildComparisonTarget(): EvalComparisonTarget | undefined {
  if (sourceMode.value !== "connector") return undefined;
  const rulesetVersion = selectedRulesetVersion.value;
  const pipelineKey = selectedPipelineKey.value;
  if (!rulesetVersion && !pipelineKey) return undefined;
  let rulesetPart: { ruleset_id?: string; ruleset_version: string } | null = null;
  if (rulesetVersion) {
    const matched = eligibleOptions.value.rulesets.find(
      (entry) => entry.ruleset_version === rulesetVersion,
    );
    rulesetPart = {
      ...(matched?.ruleset_id ? { ruleset_id: matched.ruleset_id } : {}),
      ruleset_version: rulesetVersion,
    };
  }
  let pipelinePart: { profile: string; version: string; profile_id?: string } | null = null;
  if (pipelineKey) {
    const [profile, version] = pipelineKey.split("::");
    const matched = eligibleOptions.value.pipelines.find(
      (entry) => `${entry.slug}::${entry.version}` === pipelineKey,
    );
    if (profile && version) {
      pipelinePart = {
        profile,
        version,
        ...(matched?.profile_id ? { profile_id: matched.profile_id } : {}),
      };
    }
  }
  if (rulesetPart && pipelinePart) {
    return { type: "combined", ...rulesetPart, pipeline: pipelinePart };
  }
  if (rulesetPart) return { type: "ruleset", ...rulesetPart };
  if (pipelinePart) return { type: "pipeline", ...pipelinePart };
  return undefined;
}

const comparisonSummary = computed(() => {
  const target = buildComparisonTarget();
  if (!target) return "";
  if (target.type === "combined") {
    return t("ux.eval.comparison.summaryCombined", {
      rulesetVersion: target.ruleset_version,
      profile: target.pipeline.profile,
      pipelineVersion: target.pipeline.version,
    });
  }
  if (target.type === "ruleset") {
    return t("ux.eval.comparison.summaryRuleset", { version: target.ruleset_version });
  }
  return t("ux.eval.comparison.summaryPipeline", {
    profile: target.profile,
    version: target.version,
  });
});

const envLabel = computed(() =>
  env.value === "primary"
    ? t("ux.eval.comparison.envPrimary")
    : t("ux.eval.comparison.envStaging"),
);

const effectiveQueryCount = computed(() => {
  if (queryInputTab.value === "query_set" && selectedQuerySetDetail.value) {
    return selectedQuerySetDetail.value.items.length;
  }
  return parseResult.value.queries.length;
});

const querySetProfileView = computed<QuerySetProfile | null>(() => {
  if (queryInputTab.value !== "query_set") return null;
  if (!selectedQuerySetDetail.value) return null;
  if (querySetProfile.value) return querySetProfile.value;
  return buildLocalQuerySetProfile(
    selectedQuerySetDetail.value.item.id,
    selectedQuerySetDetail.value.items,
  );
});

const profileHasMissingFields = computed(() => {
  const missing = querySetProfileView.value?.missing;
  if (!missing) return false;
  return missing.pv + missing.category + missing.stratum + missing.query_type > 0;
});

const visibleStrata = computed(() =>
  (querySetProfileView.value?.strata ?? []).filter((entry) => entry.count > 0),
);

const profileSampleStrata = computed(() =>
  (querySetProfileView.value?.strata ?? []).filter((entry) => entry.samples.length > 0),
);

const modeEstimate = computed(() => {
  const count = querySetProfileView.value?.total_queries ?? 0;
  const config = MODE_ESTIMATES[mode.value];
  const minutes = Math.max(1, Math.round(count * config.minutesPerQuery));
  const duration =
    minutes >= 60
      ? t("ux.eval.profile.durationHours", { hours: (minutes / 60).toFixed(1) })
      : t("ux.eval.profile.durationMinutes", { minutes });
  return { minutes, duration, cost: config.cost, count };
});

const isLargeQuerySet = computed(
  () => (querySetProfileView.value?.total_queries ?? 0) > LARGE_QUERY_SET_THRESHOLD,
);

function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

function stratumLabel(key: QuerySetProfileStratumKey): string {
  return t(`ux.eval.profile.strata.${key}`);
}

function queryTypeLabel(key: string): string {
  const known = ["brand", "category", "attribute", "scenario", "unknown"].includes(key);
  return known ? t(`ux.eval.profile.types.${key}`) : key;
}

function categoryLabel(key: string): string {
  return key === "uncategorized" ? t("ux.eval.profile.uncategorized") : key;
}

const effectivePreviewQueries = computed(() => {
  if (queryInputTab.value === "query_set" && selectedQuerySetDetail.value) {
    return selectedQuerySetDetail.value.items.slice(0, 12).map((item) => item.query);
  }
  return parseResult.value.queries.slice(0, 12).map((entry) => entry.query);
});

function stepTitle(index: number): string {
  return t(`eval.roundWizard.${STEP_KEYS[index]}`);
}

function modeLabel(value: string): string {
  const key = `eval.rounds.mode.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

async function loadProviders() {
  try {
    providers.value = await platformApi.listLlmProviders();
  } catch {
    providers.value = [];
  }
}

async function loadEligibleOptions() {
  if (!projectId.value) {
    eligibleOptions.value = { pipelines: [], rulesets: [] };
    return;
  }
  try {
    eligibleOptions.value = await rulesApi.getEligibleOptions({
      project_id: projectId.value,
    });
  } catch {
    eligibleOptions.value = { pipelines: [], rulesets: [] };
  }
}

async function loadQuerySets() {
  try {
    querySets.value = await platformApi.listQuerySets(
      projectId.value ? { project_id: projectId.value } : {},
    );
    if (props.defaultQuerySetId && querySets.value.some((q) => q.id === props.defaultQuerySetId)) {
      selectedQuerySetId.value = props.defaultQuerySetId;
      queryInputTab.value = "query_set";
      await applyQuerySet();
    }
  } catch {
    querySets.value = [];
  }
}

async function applyQuerySet() {
  const id = selectedQuerySetId.value;
  if (!id) {
    selectedQuerySetDetail.value = null;
    querySetProfile.value = null;
    return;
  }
  querySetLoading.value = true;
  querySetProfile.value = null;
  try {
    const detail = await platformApi.getQuerySet(id);
    selectedQuerySetDetail.value = detail;
    if (!name.value.trim()) name.value = detail.item.name;
    if (projectId.value) {
      try {
        const profile = await evalUxApi.getQuerySetProfile(projectId.value, id);
        querySetProfile.value = isQuerySetProfile(profile)
          ? profile
          : buildLocalQuerySetProfile(id, detail.items);
      } catch {
        querySetProfile.value = buildLocalQuerySetProfile(id, detail.items);
      }
    } else {
      querySetProfile.value = buildLocalQuerySetProfile(id, detail.items);
    }
  } catch {
    selectedQuerySetDetail.value = null;
    querySetProfile.value = null;
    error.value = t("eval.roundWizard.parseError");
  } finally {
    querySetLoading.value = false;
  }
}

async function loadClusterQueries() {
  if (!props.clusterId) return;
  try {
    const cluster = await casesApi.getCluster(props.clusterId);
    const queries = (cluster.representative_queries ?? [])
      .map((entry) => entry.query.trim())
      .filter(Boolean);
    if (queries.length > 0 && !rawQueries.value.trim()) {
      rawQueries.value = queries.join("\n");
      queryInputTab.value = "manual";
    }
    if (cluster.title) {
      clusterTitle.value = cluster.title;
      if (!name.value.trim()) name.value = cluster.title;
    }
  } catch {
    // Optional prefill
  }
}

function applySample() {
  rawQueries.value = t("eval.roundWizard.sampleQueries");
  queryInputTab.value = "manual";
}

function triggerImportFile() {
  importFileInput.value?.click();
}

function onImportFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    rawQueries.value = String(reader.result ?? "");
    queryInputTab.value = "manual";
  };
  reader.readAsText(file);
  input.value = "";
}

function isAiMode(item: (typeof MODES)[number]): boolean {
  return item !== "human";
}

function selectMode(item: (typeof MODES)[number]) {
  if (!evalAssistEnabled.value && isAiMode(item)) return;
  mode.value = item;
}

async function loadAiAnswerVersions() {
  if (!projectId.value || !searchAiAnswerEnabled.value) {
    aiAnswerVersions.value = [];
    return;
  }
  try {
    const profs = await aiAnswerApi.listProfiles(projectId.value);
    const activeProfile = profs.items.find((p) => p.enabled) ?? profs.items[0];
    if (!activeProfile) {
      aiAnswerVersions.value = [];
      return;
    }
    const vers = await aiAnswerApi.listVersions(projectId.value, activeProfile.id);
    aiAnswerVersions.value = vers.items;
  } catch {
    aiAnswerVersions.value = [];
  }
}

function resetForm() {
  step.value = 0;
  evalTarget.value = "search";
  aiAnswerVersionId.value = "";
  aiAnswerVersions.value = [];
  name.value = props.defaultName || "";
  rawQueries.value = "";
  mode.value = evalAssistEnabled.value ? "llm_cascade" : "human";
  llmProviderId.value = "";
  preannotate.value = evalAssistEnabled.value && mode.value !== "human";
  reuseGoldLabels.value = true;
  sourceMode.value = "connector";
  env.value = "primary";
  topK.value = 10;
  selectedQuerySetId.value = "";
  selectedQuerySetDetail.value = null;
  querySetProfile.value = null;
  evalTargetMode.value = "single_target";
  comparisonRulesetVersion.value = "";
  comparisonPipelineKey.value = "";
  clusterTitle.value = "";
  queryInputTab.value = props.prefillQueries.length > 0 || props.clusterId ? "manual" : "query_set";
  querySets.value = [];
  error.value = "";
}

watch(mode, (val) => {
  preannotate.value = evalAssistEnabled.value && val !== "human";
});

watch(
  evalAssistEnabled,
  (enabled) => {
    if (!enabled && isAiMode(mode.value)) {
      mode.value = "human";
      preannotate.value = false;
    }
  },
  { immediate: true },
);

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      resetForm();
      if (props.prefillQueries.length > 0) {
        rawQueries.value = props.prefillQueries.join("\n");
        queryInputTab.value = "manual";
      } else if (props.clusterId) {
        void loadClusterQueries();
      }
      void loadProviders();
      void loadQuerySets();
      void loadEligibleOptions();
      void loadAiAnswerVersions();
    }
  },
  { immediate: true },
);

watch(searchAiAnswerEnabled, (enabled) => {
  if (!enabled && evalTarget.value === "ai_answer") {
    evalTarget.value = "search";
    aiAnswerVersionId.value = "";
  }
});

watch(projectId, () => {
  if (props.modelValue) {
    void loadQuerySets();
    void loadEligibleOptions();
    void loadAiAnswerVersions();
  }
});

watch(sourceMode, (mode) => {
  if (mode !== "connector") {
    evalTargetMode.value = "single_target";
    comparisonRulesetVersion.value = "";
    comparisonPipelineKey.value = "";
  }
});

async function onTelemetryCreated(payload: { item: QuerySet }) {
  await loadQuerySets();
  selectedQuerySetId.value = payload.item.id;
  queryInputTab.value = "query_set";
  await applyQuerySet();
}

function validateStepOne(): boolean {
  if (!projectId.value) {
    error.value = t("eval.roundWizard.projectRequired");
    return false;
  }
  if (!name.value.trim()) {
    error.value = t("eval.roundWizard.nameRequired");
    return false;
  }
  if (queryInputTab.value === "query_set") {
    if (!selectedQuerySetId.value || !selectedQuerySetDetail.value) {
      error.value = t("eval.roundWizard.queriesEmpty");
      return false;
    }
    if (selectedQuerySetDetail.value.items.length === 0) {
      error.value = t("eval.roundWizard.queriesEmpty");
      return false;
    }
  } else if (parseResult.value.error) {
    error.value = t("eval.roundWizard.parseError");
    return false;
  } else if (parseResult.value.queries.length === 0) {
    error.value = t("eval.roundWizard.queriesEmpty");
    return false;
  }
  if (
    evalTarget.value === "search" &&
    sourceMode.value === "connector" &&
    evalTargetMode.value === "compare_baseline" &&
    !buildComparisonTarget()
  ) {
    error.value = t("ux.eval.comparison.compareTargetRequired");
    return false;
  }
  return true;
}

function next() {
  error.value = "";
  if (step.value === 0 && !validateStepOne()) return;
  if (step.value < STEP_KEYS.length - 1) step.value += 1;
}

function prev() {
  error.value = "";
  if (step.value > 0) step.value -= 1;
}

async function submit() {
  error.value = "";
  if (roundEvalDimension.value === "persona" && selectedPersonaIds.value.length === 0) {
    error.value = t("personalization.eval.personasRequiredError");
    step.value = 0;
    return;
  }
  if (!validateStepOne()) {
    step.value = 0;
    return;
  }
  submitting.value = true;
  try {
    const useQuerySet = queryInputTab.value === "query_set" && Boolean(selectedQuerySetId.value);
    if (evalTarget.value === "ai_answer") {
      const res = await aiAnswerApi.createEvalRound(projectId.value, {
        name: name.value.trim(),
        ...(aiAnswerVersionId.value ? { version_id: aiAnswerVersionId.value } : {}),
        ...(llmProviderId.value ? { judge_provider_id: llmProviderId.value } : {}),
        ...(useQuerySet
          ? { query_set_id: selectedQuerySetId.value }
          : { queries: parseResult.value.queries.map((entry) => entry.query) }),
      });
      const roundId = res.item.round_id;
      emit("created", roundId);
      visible.value = false;
      await router.push(`/eval/rounds/${roundId}`);
      return;
    }
    const config: Record<string, unknown> = {};
    if (llmProviderId.value) config.llm_config_id = llmProviderId.value;
    const targetOverride = buildComparisonTarget();
    const isCompareMode =
      sourceMode.value === "connector" && evalTargetMode.value === "compare_baseline";
    const detail = await evalApi.createRound(projectId.value, {
      name: name.value.trim(),
      mode: roundEvalDimension.value === "persona" ? "human" : mode.value,
      ...(roundEvalDimension.value === "persona"
        ? { eval_mode: "persona" as const, persona_ids: [...selectedPersonaIds.value] }
        : {}),
      source_mode: sourceMode.value,
      reuse_gold_labels: reuseGoldLabels.value,
      ...(sourceMode.value === "connector" ? { env: env.value, top_k: topK.value } : {}),
      ...(targetOverride
        ? isCompareMode
          ? { comparison_target: targetOverride }
          : { execution_target: targetOverride }
        : {}),
      ...(useQuerySet ? { query_set_id: selectedQuerySetId.value } : {}),
      config,
      queries: useQuerySet
        ? undefined
        : sourceMode.value === "connector"
          ? parseResult.value.queries.map((entry) => ({
              query: entry.query,
              ...(entry.category !== undefined ? { category: entry.category } : {}),
              ...(entry.daily_pv !== undefined ? { daily_pv: entry.daily_pv } : {}),
            }))
          : parseResult.value.queries.map((entry) => ({
              query: entry.query,
              ...(entry.category !== undefined ? { category: entry.category } : {}),
              ...(entry.daily_pv !== undefined ? { daily_pv: entry.daily_pv } : {}),
              items: entry.items ?? [],
            })),
    });
    const roundId = detail.round.id;
    if (evalAssistEnabled.value && preannotate.value && mode.value !== "human") {
      try {
        await evalApi.preannotateRound(
          roundId,
          llmProviderId.value ? { llm_config_id: llmProviderId.value } : {},
        );
      } catch {
        // Round already exists; detail page can retry
      }
    }
    emit("created", roundId);
    visible.value = false;
    await router.push(`/eval/rounds/${roundId}`);
  } catch {
    error.value = t("eval.roundWizard.createFailed");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <ElDialog
    v-model="visible"
    :title="t('eval.roundWizard.title')"
    width="840px"
    :close-on-click-modal="false"
    data-test="round-wizard-dialog"
  >
    <div class="sl-stack">
      <ElSteps :active="step" finish-status="success" align-center>
        <ElStep v-for="(key, index) in STEP_KEYS" :key="key" :title="stepTitle(index)" />
      </ElSteps>

      <template v-if="step === 0">
        <div v-if="evalTarget === 'search'" class="sl-field" style="margin-bottom: 12px">
          <span class="sl-field__label">{{ t("personalization.eval.roundEvalModeLabel") }}</span>
          <ElRadioGroup v-model="roundEvalDimension" data-test="round-eval-dimension">
            <ElRadioButton value="query">{{ t("personalization.eval.modeQueryOnly") }}</ElRadioButton>
            <ElRadioButton value="persona">{{ t("personalization.eval.modeQueryPersona") }}</ElRadioButton>
          </ElRadioGroup>
        </div>
        <div v-if="evalTarget === 'search' && roundEvalDimension === 'persona'" class="sl-field" style="margin-bottom: 12px">
          <span class="sl-field__label">{{ t("personalization.eval.personasSelectLabel") }}</span>
          <ElSelect
            v-model="selectedPersonaIds"
            multiple
            filterable
            :placeholder="t('personalization.eval.personasSelectPlaceholder')"
            data-test="round-personas-select"
          >
            <ElOption
              v-for="p in personaOptions"
              :key="p.id"
              :label="p.name"
              :value="p.id"
            />
          </ElSelect>
        </div>
        <div v-if="searchAiAnswerEnabled" class="rw-source-bar">
          <span class="sl-field__label">{{ t("aiAnswer.evalWizard.targetLabel") }}</span>
          <ElRadioGroup v-model="evalTarget" data-test="wizard-eval-target">
            <ElRadioButton value="search">{{ t("aiAnswer.evalWizard.targetSearch") }}</ElRadioButton>
            <ElRadioButton value="ai_answer">{{ t("aiAnswer.evalWizard.targetAiAnswer") }}</ElRadioButton>
          </ElRadioGroup>
        </div>

        <div v-if="evalTarget === 'ai_answer'" class="sl-field" data-test="wizard-ai-answer-version-field">
          <span class="sl-field__label">{{ t("aiAnswer.evalWizard.versionLabel") }}</span>
          <ElSelect
            v-model="aiAnswerVersionId"
            clearable
            :placeholder="t('aiAnswer.evalWizard.versionFollowActive')"
            style="width: 100%"
            data-test="wizard-ai-answer-version"
          >
            <ElOption
              v-for="ver in aiAnswerVersions"
              :key="ver.id"
              :value="ver.id"
              :label="`${ver.version} (${ver.status})`"
            />
          </ElSelect>
          <span class="sl-field__hint">{{ t("aiAnswer.evalWizard.versionHint") }}</span>
        </div>

        <div v-if="evalTarget === 'search'" class="rw-source-bar">
          <ElRadioGroup v-model="sourceMode" data-test="wizard-source-mode">
            <ElRadioButton value="connector">{{ t("projectScope.sourceModeConnector") }}</ElRadioButton>
            <ElRadioButton value="manual">{{ t("projectScope.sourceModeManual") }}</ElRadioButton>
          </ElRadioGroup>
          <ElTag v-if="sourceMode === 'connector'" type="success" size="small">
            {{ t("eval.roundsExt.wizardConnectorBadge") }}
          </ElTag>
        </div>

        <div v-if="evalTarget === 'search' && sourceMode === 'connector'" class="rw-two-col" data-test="wizard-connector-options">
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.envLabel") }}</span>
            <ElSelect :placeholder="t('common.ph.env')" v-model="env" style="width: 100%" data-test="wizard-connector-env">
              <ElOption value="primary" :label="t('eval.gates.envPrimary')" />
              <ElOption value="staging" :label="t('eval.gates.envStaging')" />
            </ElSelect>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.gates.topKLabel") }}</span>
            <ElInputNumber v-model="topK" :min="1" :max="50" style="width: 100%" data-test="wizard-connector-topk" />
          </div>
        </div>

        <section
          v-if="evalTarget === 'search' && sourceMode === 'connector'"
          class="sl-card sl-stack rw-target-card"
          data-test="wizard-comparison-section"
        >
          <div>
            <h3 class="sl-card__title">{{ t("ux.eval.comparison.title") }}</h3>
            <p class="sl-card__description">{{ t("ux.eval.comparison.hint") }}</p>
          </div>

          <div class="rw-live-config" data-test="wizard-live-config">
            <span class="rw-live-config__title">{{ t("ux.eval.comparison.liveConfigTitle") }}</span>
            <div class="rw-live-config__items">
              <span class="sl-field__hint">
                {{ t("ux.eval.comparison.liveConfigPipeline") }}:
                <strong>{{ livePipelineLabel }}</strong>
              </span>
              <span class="sl-field__hint">
                {{ t("ux.eval.comparison.liveConfigRuleset") }}:
                <strong>{{ liveRulesetLabel }}</strong>
              </span>
            </div>
          </div>

          <div class="sl-field">
            <span class="sl-field__label">{{ t("ux.eval.comparison.evalModeLabel") }}</span>
            <ElRadioGroup v-model="evalTargetMode" data-test="wizard-eval-mode">
              <ElRadioButton value="single_target">
                {{ t("ux.eval.comparison.evalModeSingle") }}
              </ElRadioButton>
              <ElRadioButton value="compare_baseline">
                {{ t("ux.eval.comparison.evalModeCompare") }}
              </ElRadioButton>
            </ElRadioGroup>
            <span class="sl-field__hint">
              {{
                evalTargetMode === "compare_baseline"
                  ? t("ux.eval.comparison.evalModeCompareHint")
                  : t("ux.eval.comparison.evalModeSingleHint")
              }}
            </span>
          </div>

          <div
            v-if="evalTargetMode === 'compare_baseline'"
            class="rw-baseline-box"
            data-test="wizard-comparison-baseline"
          >
            <strong>{{ t("ux.eval.comparison.baselineTitle") }}</strong>
            <span class="sl-field__hint">
              {{ t("ux.eval.comparison.baselineDesc", { env: envLabel }) }}
            </span>
          </div>

          <div class="rw-two-col">
            <div class="sl-field">
              <span class="sl-field__label">{{ t("ux.eval.comparison.pipelineLabel") }}</span>
              <ElSelect
                v-model="comparisonPipelineKey"
                clearable
                filterable
                :placeholder="t('ux.eval.comparison.pipelinePlaceholder')"
                style="width: 100%"
                data-test="wizard-comparison-pipeline"
              >
                <ElOption
                  v-for="opt in comparisonPipelineOptions"
                  :key="opt.value"
                  :value="opt.value"
                  :label="opt.label"
                />
              </ElSelect>
              <span v-if="comparisonPipelineOptions.length === 0" class="sl-field__hint">
                {{ t("ux.eval.comparison.pipelineNoOptions") }}
              </span>
            </div>
            <div class="sl-field">
              <span class="sl-field__label">{{ t("ux.eval.comparison.rulesetLabel") }}</span>
              <ElSelect
                v-model="comparisonRulesetVersion"
                clearable
                filterable
                :placeholder="t('ux.eval.comparison.rulesetPlaceholder')"
                style="width: 100%"
                data-test="wizard-comparison-ruleset"
              >
                <ElOption
                  v-for="opt in comparisonRulesetOptions"
                  :key="opt.value"
                  :value="opt.value"
                  :label="opt.label"
                />
              </ElSelect>
              <span v-if="comparisonRulesetOptions.length === 0" class="sl-field__hint">
                {{ t("ux.eval.comparison.rulesetNoOptions") }}
              </span>
            </div>
          </div>

          <div
            v-if="comparisonJoint"
            class="rw-comparison-joint"
            role="status"
            data-test="wizard-comparison-joint-hint"
          >
            <ElTag size="small" type="warning">{{ t("ux.eval.comparison.jointBadge") }}</ElTag>
            <span>{{ t("ux.eval.comparison.jointHint") }}</span>
          </div>
        </section>

        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.roundWizard.name") }}</span>
          <ElInput
            v-model="name"
            :placeholder="t('eval.roundWizard.namePlaceholder')"
            data-test="wizard-name"
          />
        </div>

        <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
          <span class="sl-field__label">{{ t("eval.roundWizard.queriesSectionLabel") }}</span>
          <ElButton
            size="small"
            type="primary"
            plain
            data-test="wizard-telemetry-query-set"
            @click="telemetryVisible = true"
          >
            {{ t("eval.querySetsExt.createFromTelemetry") }}
          </ElButton>
        </div>

        <ElTabs v-model="queryInputTab">
          <ElTabPane :label="t('eval.roundsExt.wizardQuerySetTab')" name="query_set">
            <div class="sl-stack">
              <ElSelect
                v-model="selectedQuerySetId"
                filterable
                clearable
                :loading="querySetLoading"
                :placeholder="t('roundWizardExtra.querySetPlaceholder')"
                style="width: 100%"
                data-test="wizard-query-set"
                @change="applyQuerySet"
              >
                <ElOption
                  v-for="set in querySets"
                  :key="set.id"
                  :label="`${set.name} · v${set.version} (${set.item_count ?? 0})`"
                  :value="set.id"
                />
              </ElSelect>
              <div v-if="selectedQuerySetDetail" class="rw-preview-card" data-test="wizard-qs-preview">
                <div class="rw-preview-head">
                  <strong>{{ selectedQuerySetDetail.item.name }}</strong>
                  <ElTag size="small" type="info">
                    {{
                      t("ux.eval.profile.badgeCount", {
                        count: querySetProfileView?.total_queries ?? selectedQuerySetDetail.items.length,
                        method: t(`eval.querySetsExt.methods.${selectedQuerySetDetail.item.method ?? 'manual'}`),
                      })
                    }}
                  </ElTag>
                </div>
                <div
                  v-if="querySetProfileView"
                  class="rw-profile"
                  data-test="wizard-qs-profile"
                >
                  <div class="rw-profile-stats">
                    <div class="rw-profile-stat" data-test="qs-profile-total">
                      <span class="rw-profile-stat__label">{{ t("ux.eval.profile.totalQueries") }}</span>
                      <span class="rw-profile-stat__value">{{ formatNumber(querySetProfileView.total_queries) }}</span>
                    </div>
                    <div class="rw-profile-stat" data-test="qs-profile-pv">
                      <span class="rw-profile-stat__label">{{ t("ux.eval.profile.totalDailyPv") }}</span>
                      <span class="rw-profile-stat__value">{{ formatNumber(querySetProfileView.total_daily_pv) }}</span>
                    </div>
                    <div class="rw-profile-stat" data-test="qs-profile-share">
                      <span class="rw-profile-stat__label">{{ t("ux.eval.profile.trafficShare") }}</span>
                      <span class="rw-profile-stat__value">
                        {{
                          querySetProfileView.traffic_share === null
                            ? "—"
                            : formatPercent(querySetProfileView.traffic_share)
                        }}
                      </span>
                    </div>
                    <div class="rw-profile-stat" data-test="qs-profile-coverage">
                      <span class="rw-profile-stat__label">{{ t("ux.eval.profile.pvCoverage") }}</span>
                      <span class="rw-profile-stat__value">
                        {{ formatPercent(querySetProfileView.pv_coverage_ratio) }}
                      </span>
                      <span class="rw-profile-stat__hint">
                        {{
                          t("ux.eval.profile.pvCoverageValue", {
                            known: querySetProfileView.pv_known_count,
                            total: querySetProfileView.total_queries,
                          })
                        }}
                      </span>
                    </div>
                  </div>

                  <div
                    v-if="isLargeQuerySet"
                    class="rw-profile-warning"
                    role="status"
                    data-test="qs-profile-large-warning"
                  >
                    {{
                      t("ux.eval.profile.largeWarning", {
                        count: querySetProfileView.total_queries,
                        mode: modeLabel(mode),
                        duration: modeEstimate.duration,
                        cost: t(`ux.eval.profile.cost.${modeEstimate.cost}`),
                      })
                    }}
                  </div>

                  <div class="rw-profile-block" data-test="qs-profile-strata">
                    <span class="rw-profile-label">{{ t("ux.eval.profile.strataTitle") }}</span>
                    <div class="rw-profile-bar" aria-hidden="true">
                      <span
                        v-for="stratum in visibleStrata"
                        :key="stratum.key"
                        class="rw-profile-seg"
                        :class="`is-${stratum.key}`"
                        :style="{ width: `${Math.max(stratum.ratio * 100, 2)}%` }"
                      />
                    </div>
                    <div class="rw-profile-legend">
                      <span
                        v-for="stratum in visibleStrata"
                        :key="stratum.key"
                        class="rw-profile-legend__item"
                      >
                        {{ stratumLabel(stratum.key) }}
                        {{ formatPercent(stratum.ratio) }}（{{ stratum.count }}）
                      </span>
                    </div>
                  </div>

                  <div class="rw-profile-two-col">
                    <div class="rw-profile-block" data-test="qs-profile-categories">
                      <span class="rw-profile-label">{{ t("ux.eval.profile.categoryTitle") }}</span>
                      <span
                        v-if="querySetProfileView.categories.length === 0"
                        class="sl-field__hint"
                      >
                        {{ t("ux.eval.profile.categoryEmpty") }}
                      </span>
                      <div
                        v-for="bucket in querySetProfileView.categories"
                        :key="bucket.key"
                        class="rw-profile-row"
                      >
                        <span class="rw-profile-row__name">{{ categoryLabel(bucket.key) }}</span>
                        <span class="rw-profile-row__value">
                          {{ formatPercent(bucket.ratio) }}（{{ bucket.count }}）
                        </span>
                      </div>
                    </div>
                    <div class="rw-profile-block" data-test="qs-profile-types">
                      <span class="rw-profile-label">{{ t("ux.eval.profile.typeTitle") }}</span>
                      <div
                        v-for="bucket in querySetProfileView.query_types"
                        :key="bucket.key"
                        class="rw-profile-row"
                      >
                        <span class="rw-profile-row__name">{{ queryTypeLabel(bucket.key) }}</span>
                        <span class="rw-profile-row__value">
                          {{ formatPercent(bucket.ratio) }}（{{ bucket.count }}）
                        </span>
                      </div>
                    </div>
                  </div>

                  <div class="rw-profile-block" data-test="qs-profile-samples">
                    <span class="rw-profile-label">{{ t("ux.eval.profile.samplesTitle") }}</span>
                    <span v-if="profileSampleStrata.length === 0" class="sl-field__hint">
                      {{ t("ux.eval.profile.samplesEmpty") }}
                    </span>
                    <div
                      v-for="stratum in profileSampleStrata"
                      :key="stratum.key"
                      class="rw-profile-sample-row"
                    >
                      <span class="rw-profile-sample-key">{{ stratumLabel(stratum.key) }}</span>
                      <div class="rw-chip-list">
                        <ElTag
                          v-for="sample in stratum.samples"
                          :key="sample"
                          size="small"
                          type="info"
                        >
                          {{ sample }}
                        </ElTag>
                      </div>
                    </div>
                  </div>

                  <span
                    v-if="profileHasMissingFields"
                    class="sl-field__hint"
                    data-test="qs-profile-missing-hint"
                  >
                    {{ t("ux.eval.profile.missingHint") }}
                  </span>
                </div>
              </div>
            </div>
          </ElTabPane>

          <ElTabPane :label="t('eval.roundsExt.wizardManualTab')" name="manual">
            <div class="sl-stack">
              <div class="sl-inline" style="justify-content: space-between; flex-wrap: wrap">
                <ElButton size="small" @click="triggerImportFile">
                  {{ t("eval.roundsExt.wizardImportResults") }}
                </ElButton>
                <input
                  ref="importFileInput"
                  type="file"
                  accept=".csv,.jsonl,.json,.txt"
                  style="display: none"
                  @change="onImportFile"
                />
                <ElButton size="small" data-test="wizard-preset-sample" @click="applySample">
                  {{ t("eval.roundWizard.presetSample") }}
                </ElButton>
              </div>
              <ElInput
                v-model="rawQueries"
                type="textarea"
                :rows="5"
                :placeholder="t('eval.roundWizard.queriesPlaceholder')"
                data-test="wizard-queries"
              />
            </div>
          </ElTabPane>
        </ElTabs>

        <span class="sl-field__hint" data-test="wizard-query-count">
          {{ t("eval.roundWizard.parsedCount", { count: effectiveQueryCount }) }}
        </span>
      </template>

      <template v-else-if="step === 1">
        <template v-if="evalTarget === 'ai_answer'">
          <div class="rw-preview-card" data-test="wizard-ai-answer-rubric">
            <strong>{{ t("aiAnswer.evalWizard.rubricTitle") }}</strong>
            <span class="sl-field__hint">{{ t("aiAnswer.evalWizard.rubricHint") }}</span>
            <ul style="margin: 4px 0 0; padding-left: 18px; font-size: 13px; color: var(--text-muted)">
              <li>{{ t("aiAnswer.evalWizard.dimFaithfulness") }}</li>
              <li>{{ t("aiAnswer.evalWizard.dimCitation") }}</li>
              <li>{{ t("aiAnswer.evalWizard.dimRelevance") }}</li>
              <li>{{ t("aiAnswer.evalWizard.dimTrigger") }}</li>
              <li>{{ t("aiAnswer.evalWizard.dimSafety") }}</li>
            </ul>
          </div>

          <div class="sl-field">
            <span class="sl-field__label">{{ t("eval.roundWizard.llmProvider") }}</span>
            <ElSelect
              v-model="llmProviderId"
              clearable
              :placeholder="t('eval.roundWizard.llmProviderPlaceholder')"
              style="width: 100%"
              data-test="wizard-llm-provider"
            >
              <ElOption
                v-for="provider in providers"
                :key="provider.id"
                :label="`${provider.name} · ${provider.model}`"
                :value="provider.id"
              />
            </ElSelect>
          </div>
        </template>
        <template v-else>
        <AiCapabilityNotice
          v-if="!evalAssistEnabled"
          capability="eval_assist"
          :master-disabled="masterAiDisabled"
          compact
        />
        <div class="rw-mode-grid" data-test="wizard-mode-cards">
          <button
            v-for="item in MODES"
            :key="item"
            type="button"
            class="rw-mode-card"
            :class="{
              'is-active': mode === item,
              'is-disabled': !evalAssistEnabled && isAiMode(item),
            }"
            :disabled="!evalAssistEnabled && isAiMode(item)"
            :data-test="`wizard-mode-${item}`"
            @click="selectMode(item)"
          >
            <div class="rw-mode-title" :data-test="`wizard-mode-title-${item}`">{{ modeLabel(item) }}</div>
            <div class="rw-mode-scenario" :data-test="`wizard-mode-scenario-${item}`">
              {{ t(`eval.roundWizard.modeInfo.${item}.scenario`) }}
            </div>
            <div class="rw-mode-chips">
              <span class="rw-mode-chip" :data-test="`wizard-mode-participation-${item}`">
                {{ t(`eval.roundWizard.modeInfo.${item}.participation`) }}
              </span>
              <span class="rw-mode-chip" :data-test="`wizard-mode-cost-${item}`">
                {{ t(`eval.roundWizard.modeInfo.${item}.cost`) }}
              </span>
              <span class="rw-mode-chip" :data-test="`wizard-mode-time-${item}`">
                {{ t(`eval.roundWizard.modeInfo.${item}.time`) }}
              </span>
            </div>
          </button>
        </div>

        <div class="sl-field">
          <span class="sl-field__label">{{ t("eval.roundWizard.llmProvider") }}</span>
          <ElSelect
            v-model="llmProviderId"
            clearable
            :placeholder="t('eval.roundWizard.llmProviderPlaceholder')"
            style="width: 100%"
            data-test="wizard-llm-provider"
          >
            <ElOption
              v-for="provider in providers"
              :key="provider.id"
              :label="`${provider.name} · ${provider.model}`"
              :value="provider.id"
            />
          </ElSelect>
        </div>

        <div class="rw-switch-row">
          <div>
            <div class="rw-switch-label">{{ t("eval.roundsExt.reuseGoldLabel") }}</div>
            <div class="sl-field__hint">{{ t("eval.roundsExt.reuseGoldHint") }}</div>
          </div>
          <ElSwitch v-model="reuseGoldLabels" data-test="wizard-reuse-gold" />
        </div>
        </template>
      </template>

      <template v-else>
        <section class="sl-card sl-stack" data-test="wizard-review">
          <h3 class="sl-card__title">{{ t("eval.roundWizard.reviewTitle") }}</h3>
          <div class="sl-stack">
            <span>{{ t("eval.roundWizard.projectLabel") }}: {{ selectedProject?.name ?? "—" }}</span>
            <span>{{ t("eval.roundWizard.nameLabel") }}: {{ name }}</span>
            <span>{{ t("eval.roundWizard.queryCountLabel") }}: {{ effectiveQueryCount }}</span>
            <template v-if="evalTarget === 'ai_answer'">
              <span>{{ t("aiAnswer.evalWizard.targetLabel") }}: {{ t("aiAnswer.evalWizard.reviewTarget") }}</span>
              <span>
                {{ t("aiAnswer.evalWizard.versionLabel") }}: {{
                  aiAnswerVersions.find((v) => v.id === aiAnswerVersionId)?.version || t("aiAnswer.evalWizard.versionFollowActive")
                }}
              </span>
              <span>
                {{ t("eval.roundWizard.providerLabel") }}: {{
                  selectedProvider ? `${selectedProvider.name} · ${selectedProvider.model}` : "—"
                }}
              </span>
            </template>
            <template v-else>
            <span>{{ t("eval.roundWizard.modeLabel") }}: {{ modeLabel(mode) }}</span>
            <span>
              {{ t("eval.roundWizard.providerLabel") }}: {{
                selectedProvider ? `${selectedProvider.name} · ${selectedProvider.model}` : "—"
              }}
            </span>
            <template v-if="sourceMode === 'connector'">
              <span data-test="wizard-review-source">
                {{ t("ux.eval.comparison.reviewSourceEnv") }}: {{ envLabel }} · Top {{ topK }}
              </span>
              <span data-test="wizard-review-eval-mode">
                {{ t("ux.eval.comparison.reviewEvalMode") }}:
                {{
                  evalTargetMode === "compare_baseline"
                    ? t("ux.eval.comparison.evalModeCompare")
                    : t("ux.eval.comparison.evalModeSingle")
                }}
              </span>
              <span data-test="wizard-review-pipeline">
                {{ t("ux.eval.comparison.reviewPipeline") }}: {{ reviewEffectivePipeline }}
              </span>
              <span data-test="wizard-review-ruleset">
                {{ t("ux.eval.comparison.reviewRuleset") }}: {{ reviewEffectiveRuleset }}
              </span>
              <span
                v-if="evalTargetMode === 'compare_baseline'"
                class="sl-field__hint"
                data-test="wizard-review-baseline"
              >
                {{ t("ux.eval.comparison.reviewBaseline") }}
              </span>
              <span v-if="comparisonSummary" data-test="wizard-review-comparison">
                {{ t("ux.eval.comparison.reviewLabel") }}: {{ comparisonSummary }}
              </span>
            </template>
            </template>
          </div>
          <div class="rw-chip-list">
            <ElTag v-for="(q, idx) in effectivePreviewQueries" :key="`${q}-${idx}`" size="small">
              {{ q }}
            </ElTag>
          </div>
        </section>

        <template v-if="evalTarget === 'search'">
        <p class="sl-card__description">{{ t("eval.roundWizard.submitHint") }}</p>
        <div class="rw-switch-row">
          <span>{{ t("eval.roundWizard.preannotate") }}</span>
          <ElSwitch
            v-model="preannotate"
            :disabled="mode === 'human' || !evalAssistEnabled"
            data-test="wizard-preannotate"
          />
        </div>
        </template>
      </template>

      <p v-if="error" class="sl-form-error" role="alert" data-test="wizard-error">
        {{ error }}
      </p>
    </div>

    <template #footer>
      <ElButton @click="visible = false">{{ t("common.cancel") }}</ElButton>
      <ElButton v-if="step > 0" data-test="wizard-prev" @click="prev">
        {{ t("eval.roundWizard.prev") }}
      </ElButton>
      <ElButton v-if="step < 2" type="primary" data-test="wizard-next" @click="next">
        {{ t("eval.roundWizard.next") }}
      </ElButton>
      <ElButton
        v-else
        type="primary"
        :loading="submitting"
        data-test="wizard-submit"
        @click="submit"
      >
        {{ submitting ? t("eval.roundWizard.submitting") : t("eval.roundWizard.submit") }}
      </ElButton>
    </template>
  </ElDialog>

  <TelemetryQuerySetDialog
    v-model="telemetryVisible"
    :project-id="projectId"
    :cluster-id="clusterId"
    :cluster-title="clusterTitle"
    @created="onTelemetryCreated"
  />
</template>

<style scoped>
.rw-source-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.rw-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.rw-preview-card {
  border: 1px solid var(--line);
  background: var(--surface-raised);
  border-radius: var(--radius-sm);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.rw-preview-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.rw-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.rw-profile {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.rw-profile-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.rw-profile-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--surface-muted);
}
.rw-profile-stat__label {
  font-size: 11.5px;
  color: var(--text-faint);
}
.rw-profile-stat__value {
  font-size: 16px;
  font-weight: 600;
  color: var(--text);
}
.rw-profile-stat__hint {
  font-size: 11px;
  color: var(--text-faint);
}
.rw-profile-warning {
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--warning);
  background: var(--warning-soft);
  color: var(--warning-on-tint);
  font-size: 12.5px;
  line-height: 1.5;
}
.rw-profile-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rw-profile-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
}
.rw-profile-bar {
  display: flex;
  height: 8px;
  border-radius: var(--radius-full);
  overflow: hidden;
  background: var(--surface-muted);
}
.rw-profile-seg {
  height: 100%;
}
.rw-profile-seg.is-head {
  background: var(--accent);
}
.rw-profile-seg.is-mid {
  background: #6b8afd;
}
.rw-profile-seg.is-tail {
  background: #b3c2f2;
}
.rw-profile-seg.is-zero_result {
  background: var(--danger);
}
.rw-profile-seg.is-unknown {
  background: var(--text-faint);
}
.rw-profile-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 11.5px;
  color: var(--text-muted);
}
.rw-profile-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.rw-profile-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text);
}
.rw-profile-row__value {
  color: var(--text-muted);
  white-space: nowrap;
}
.rw-profile-sample-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.rw-profile-sample-key {
  flex: 0 0 64px;
  font-size: 11.5px;
  color: var(--text-muted);
  padding-top: 2px;
}
.rw-target-card {
  padding: 12px 14px;
}
.rw-live-config {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--line);
  background: var(--surface-muted);
}
.rw-live-config__title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}
.rw-live-config__items {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
}
.rw-baseline-box {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--surface-muted);
  font-size: 12.5px;
}
.rw-comparison-joint {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--warning);
  background: var(--warning-soft);
  color: var(--warning-on-tint);
  font-size: 12.5px;
  line-height: 1.5;
}
.rw-mode-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
}
.rw-mode-card {
  text-align: left;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--line-strong);
  background: var(--surface);
  cursor: pointer;
  transition: border-color var(--motion), background-color var(--motion), box-shadow var(--motion);
}
.rw-mode-card:hover {
  border-color: var(--accent);
  background: var(--surface-raised);
}
.rw-mode-card:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}
.rw-mode-card.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.rw-mode-card.is-active .rw-mode-title {
  color: var(--accent-on-tint);
}
.rw-mode-card.is-disabled,
.rw-mode-card:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.rw-mode-card:disabled:hover {
  border-color: var(--line-strong);
  background: var(--surface);
}
.rw-mode-title {
  font-weight: 600;
  color: var(--text);
}
.rw-mode-scenario {
  font-size: 12.5px;
  color: var(--text-muted);
  margin-top: 4px;
  line-height: 1.45;
}
.rw-mode-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.rw-mode-chip {
  font-size: 11.5px;
  color: var(--text-muted);
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  padding: 2px 8px;
  background: var(--surface-raised);
}
.rw-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
  border-radius: var(--radius-sm);
}
.rw-switch-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
</style>
