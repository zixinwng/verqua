<script setup lang="ts">
import { ElDialog, ElMessage, ElTooltip } from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  ApiError,
  casesApi,
  experimentsApi,
  platformApi,
  rulesApi,
  type CaseCluster,
  type EligibleOptionsResponse,
  type ExperimentAnalysisParams,
  type ExperimentGuardrailOperator,
  type ExperimentGuardrailRule,
  type ExperimentGuardrailSeverity,
  type ExperimentLayer,
  type ExperimentLayerOccupancy,
  type ExperimentMetric,
  type ExperimentMetricTemplate,
  type ExperimentPlanResult,
  type QuerySet,
  type QuerySetDetailResponse,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import AiCapabilityNotice from "../AiCapabilityNotice.vue";
import { useProjectStore } from "../../stores/project";
import { useTenantStore } from "../../stores/tenant";
import AdvancedJsonDisclosure from "../../ui-kit/AdvancedJsonDisclosure.vue";
import AppButton from "../../ui-kit/AppButton.vue";
import AppInput from "../../ui-kit/AppInput.vue";
import AppSwitch from "../../ui-kit/AppSwitch.vue";
import FormSection from "../../ui-kit/FormSection.vue";
import PercentRangeControl from "../../ui-kit/PercentRangeControl.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { prettyJson } from "../../utils/format";
import { joinWithSeparator } from "../../utils/separator";

interface VariantTunableDraft {
  stageId: string;
  key: string;
  value: string;
}

interface VariantDraft {
  variant_key: string;
  name: string;
  weight: string;
  is_control: boolean;
  ruleset_version: string;
  overlayRulesetVersion: string;
  aiAnswerVersion: string;
  reuseOnlinePipeline: boolean;
  algorithmParams: string;
  pipelineProfile: string;
  pipelineTunables: VariantTunableDraft[];
}

type CreationMode = "ai" | "manual";
type WizardStep = 1 | 2 | 3;

const WIZARD_STEPS: ReadonlyArray<{ id: WizardStep; labelKey: string }> = [
  { id: 1, labelKey: "ux.experiments.wizard.stepBasic" },
  { id: 2, labelKey: "ux.experiments.wizard.stepVariants" },
  { id: 3, labelKey: "ux.experiments.wizard.stepGuardrails" },
];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseTunableValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function buildVariantAlgorithmParams(
  variant: VariantDraft,
):
  | { ok: true; value: Record<string, unknown> | null }
  | { ok: false; messageKey: string } {
  let value: Record<string, unknown> = {};
  if (variant.algorithmParams.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(variant.algorithmParams) as unknown;
    } catch {
      return { ok: false, messageKey: "p2.experimentNew.algorithmParamsInvalid" };
    }
    if (!isPlainRecord(parsed)) {
      return { ok: false, messageKey: "p2.experimentNew.algorithmParamsInvalid" };
    }
    value = { ...parsed };
  }
  if (variant.overlayRulesetVersion.trim()) {
    value.overlay_ruleset_version = variant.overlayRulesetVersion.trim();
  }
  if (variant.aiAnswerVersion.trim()) {
    value.ai_answer_version = variant.aiAnswerVersion.trim();
  }
  const hasExplicitPipeline =
    !variant.reuseOnlinePipeline && String(variant.pipelineProfile ?? "").trim() !== "";
  const structured = hasExplicitPipeline || variant.pipelineTunables.length > 0;
  if (!structured) {
    return { ok: true, value: Object.keys(value).length > 0 ? value : null };
  }
  const existingPipeline = isPlainRecord(value.pipeline) ? { ...value.pipeline } : {};
  const pipeline: Record<string, unknown> = { ...existingPipeline };
  if (hasExplicitPipeline) {
    const rawSelection = String(variant.pipelineProfile ?? "").trim();
    const sep = rawSelection.indexOf("::");
    if (sep >= 0) {
      pipeline.profile = rawSelection.slice(0, sep);
      pipeline.version = rawSelection.slice(sep + 2);
    } else {
      pipeline.profile = rawSelection;
      delete pipeline.version;
    }
  }
  if (variant.pipelineTunables.length > 0) {
    const tunables: Record<string, Record<string, unknown>> = {};
    if (isPlainRecord(existingPipeline.tunables)) {
      for (const [stageId, stageParams] of Object.entries(existingPipeline.tunables)) {
        if (isPlainRecord(stageParams)) tunables[stageId] = { ...stageParams };
      }
    }
    for (const row of variant.pipelineTunables) {
      const stageId = row.stageId.trim();
      const key = row.key.trim();
      const rawValue = row.value.trim();
      if (!stageId || !key || rawValue === "") {
        return { ok: false, messageKey: "experiments.new.pipelineTunableRequired" };
      }
      tunables[stageId] = {
        ...(tunables[stageId] ?? {}),
        [key]: parseTunableValue(rawValue),
      };
    }
    pipeline.tunables = tunables;
  }
  value.pipeline = pipeline;
  return { ok: true, value };
}

export interface ExperimentCreateContext {
  projectId?: string;
  rulesetVersion?: string;
  mainRulesetVersion?: string;
  overlayRulesetVersion?: string;
  clusterId?: string;
  querySetId?: string;
  autopilotRunId?: string;
  pipelineProfile?: string;
  pipelineVersion?: string;
  modelId?: string;
  modelName?: string;
  modelSlug?: string;
  endpointSlug?: string;
  aiAnswerVersion?: string;
}

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    initialContext?: ExperimentCreateContext | null;
  }>(),
  {
    initialContext: null,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  created: [experiment: { id?: string }];
}>();

const { t } = useI18n();
const projectStore = useProjectStore();
const tenantStore = useTenantStore();
const experimentAssistEnabled = computed(() =>
  projectStore.isAiCapabilityEnabled("experiment_assist"),
);
const masterAiDisabled = computed(() => !projectStore.activeProjectAiCapabilities.enabled);
const experimentAssistDisabledTip = computed(() =>
  masterAiDisabled.value
    ? t("aiCapability.disabledMasterNotice")
    : t("aiCapability.disabledNotice", {
        capability: t("admin.projects.form.aiExperimentAssist"),
      }),
);

const ASSIGNMENT_UNITS = ["user", "session", "query", "request"] as const;
const GUARDRAIL_OPERATORS: ExperimentGuardrailOperator[] = [
  "max",
  "min",
  "relative_drop_max",
  "relative_rise_max",
  "anti_siphoning",
];
const GUARDRAIL_SEVERITIES: ExperimentGuardrailSeverity[] = ["critical", "warning"];

const routeProjectId = computed(() => props.initialContext?.projectId ?? "");
const routeRulesetVersion = computed(
  () => props.initialContext?.mainRulesetVersion || props.initialContext?.rulesetVersion || "",
);
const routeOverlayRulesetVersion = computed(
  () => props.initialContext?.overlayRulesetVersion ?? "",
);
const routeClusterId = computed(() => props.initialContext?.clusterId ?? "");
const routeQuerySetId = computed(() => (props.initialContext?.querySetId ?? "").trim());
const routeAutopilotRunId = computed(() => props.initialContext?.autopilotRunId ?? "");
const routePipelineProfile = computed(() => props.initialContext?.pipelineProfile ?? "");
const routePipelineVersion = computed(() => props.initialContext?.pipelineVersion ?? "");
const routePipelineSelection = computed(() =>
  routePipelineProfile.value && routePipelineVersion.value
    ? `${routePipelineProfile.value}::${routePipelineVersion.value}`
    : "",
);
const routeModelId = computed(() => (props.initialContext?.modelId ?? "").trim());
const routeModelName = computed(() => (props.initialContext?.modelName ?? "").trim());
const routeModelSlug = computed(() => (props.initialContext?.modelSlug ?? "").trim());
const routeEndpointSlug = computed(() => (props.initialContext?.endpointSlug ?? "").trim());
const routeAiAnswerVersion = computed(() => (props.initialContext?.aiAnswerVersion ?? "").trim());
const routeModelDisplayName = computed(() => routeModelName.value || routeModelId.value);
const projectOverride = ref(routeProjectId.value);
const effectiveProjectId = computed(
  () => projectOverride.value || projectStore.activeProjectId,
);
let initializing = true;
let contextBootstrapped = false;
let skipNextProjectWatch = false;

const clusterContext = ref<CaseCluster | null>(null);
const loadedQuerySet = ref<QuerySet | null>(null);
const loadedQuerySetName = ref("");
const loadedQuerySetCount = ref<number | null>(null);

const initialQuerySet = ref<unknown | null>(null);
const importedQueryCount = computed(() => {
  const value = initialQuerySet.value;
  if (!value || typeof value !== "object") return 0;
  if (Array.isArray(value)) return value.length;
  const queries = (value as { queries?: unknown }).queries;
  return Array.isArray(queries) ? queries.length : 0;
});

const layersState = useAsyncData(
  () =>
    experimentsApi.listLayers(
      effectiveProjectId.value ? { project_id: effectiveProjectId.value } : {},
    ),
  [] as ExperimentLayer[],
);

const goal = ref("");
const rulesetVersion = ref(routeRulesetVersion.value);
const primaryMetric = ref("");
const planResult = ref<ExperimentPlanResult | null>(null);
const planning = ref(false);
const planError = ref("");

/* Metric library & scenario templates */
const metricsCatalog = ref<ExperimentMetric[]>([]);
const metricTemplates = ref<ExperimentMetricTemplate[]>([]);
const metricsAvailable = computed(() => metricsCatalog.value.length > 0);
const experimentProfile = ref<"pure_search" | "ai_answer" | "hybrid">("pure_search");
const primaryMetricId = ref("");
const secondaryMetricIds = ref<string[]>([]);
const guardrailConfigs = ref<ExperimentGuardrailRule[]>([]);
const newGuardrailMetricKey = ref("");
const aiTemplateHintVisible = ref(false);
const templateManualOverride = ref(false);

const metricOptions = computed(() => {
  const order = { core_search: 0, ai_answer: 1, custom: 2 } as const;
  return [...metricsCatalog.value].sort((left, right) => {
    if (left.source_kind !== right.source_kind) {
      return left.source_kind === "builtin" ? -1 : 1;
    }
    if (left.capability_scope !== right.capability_scope) {
      return order[left.capability_scope] - order[right.capability_scope];
    }
    return left.metric_key.localeCompare(right.metric_key);
  });
});

const aiCoreMetricOptions = computed(() =>
  metricOptions.value.filter((metric) => metric.capability_scope !== "ai_answer"),
);
const aiAnswerMetricOptions = computed(() =>
  metricOptions.value.filter((metric) => metric.capability_scope === "ai_answer"),
);
const customMetricOptionsForForm = computed(() =>
  metricOptions.value.filter((metric) => metric.capability_scope === "custom"),
);

const secondaryMetricOptions = computed(() =>
  metricOptions.value.filter((metric) => metric.metric_key !== primaryMetricId.value),
);

const addableGuardrailMetrics = computed(() => {
  const existing = new Set(guardrailConfigs.value.map((rule) => rule.metric_key));
  return metricOptions.value.filter((metric) => !existing.has(metric.metric_key));
});

const mode = ref<CreationMode>("ai");
const activeStep = ref<WizardStep>(1);
const planAppliedHint = ref(false);
const dialogVisible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

function setMode(next: CreationMode) {
  mode.value = next;
}

function goToStep(step: WizardStep) {
  activeStep.value = step;
}

function nextStep() {
  if (activeStep.value < 3) {
    activeStep.value = (activeStep.value + 1) as WizardStep;
  }
}

function prevStep() {
  if (activeStep.value > 1) {
    activeStep.value = (activeStep.value - 1) as WizardStep;
  }
}

const layerId = ref("");
const name = ref("");
const description = ref("");
const assignmentUnit = ref<(typeof ASSIGNMENT_UNITS)[number]>("user");
const rangeStart = ref("0");
const rangeEnd = ref("10000");

function clampPercentage(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isFinite(numeric)) return 0;
  return Math.min(100, Math.max(0, numeric));
}

function percentageToBucket(value: unknown): number {
  return Math.round(clampPercentage(value) * 100);
}

function bucketToPercentage(value: string | number): string {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "0";
  const pct = Math.min(100, Math.max(0, numeric / 100));
  return String(Number(pct.toFixed(2)));
}

const rangeStartPct = computed({
  get: () => Number(bucketToPercentage(rangeStart.value)),
  set: (value: number) => {
    rangeStart.value = String(percentageToBucket(value));
  },
});

const rangeEndPct = computed({
  get: () => Number(bucketToPercentage(rangeEnd.value)),
  set: (value: number) => {
    rangeEnd.value = String(percentageToBucket(value));
  },
});

const rangeConversionSummary = computed(() =>
  t("experiments.new.rangeConversionHint", {
    startPct: rangeStartPct.value,
    endPct: rangeEndPct.value,
    start: rangeStart.value,
    end: rangeEnd.value,
  }),
);

const guardrailZeroResultMax = ref("");
const guardrailP95LatencyMaxMs = ref("");
const guardrailCtrDropPct = ref("");
const guardrailErrorRatePct = ref("");
const guardrailAutoPause = ref(false);
const analysisParams = ref<ExperimentAnalysisParams | null>(null);
const querySetText = ref("");
const querySetId = ref(routeQuerySetId.value);
const querySetMeta = ref<{
  id: string;
  name: string;
  version: number;
  itemCount: number;
} | null>(null);
const clusterTitle = ref("");
const occupancy = ref<ExperimentLayerOccupancy | null>(null);
const occupancyLoading = ref(false);
const occupancyError = ref("");
const autoAllocateError = ref("");
const variants = ref<VariantDraft[]>([
  {
    variant_key: "control",
    name: t("experiments.new.defaultControlName"),
    weight: "50",
    is_control: true,
    ruleset_version: "",
    overlayRulesetVersion: "",
    aiAnswerVersion: "",
    reuseOnlinePipeline: true,
    algorithmParams: "",
    pipelineProfile: "",
    pipelineTunables: [],
  },
  {
    variant_key: "treatment",
    name: t("experiments.new.defaultTreatmentName"),
    weight: "50",
    is_control: false,
    ruleset_version: routeRulesetVersion.value,
    overlayRulesetVersion: routeOverlayRulesetVersion.value,
    aiAnswerVersion: routeAiAnswerVersion.value,
    reuseOnlinePipeline: !routePipelineSelection.value,
    algorithmParams: "",
    pipelineProfile: routePipelineSelection.value,
    pipelineTunables: [],
  },
]);
const creating = ref(false);
const createError = ref("");
const querySets = ref<QuerySet[]>([]);
const selectedQuerySetId = ref(routeQuerySetId.value);
const querySetImporting = ref(false);
const eligibleOptions = ref<EligibleOptionsResponse>({ pipelines: [], rulesets: [] });

const hasAiAnswerVariant = computed(() =>
  variants.value.some((variant) => variant.aiAnswerVersion.trim() !== ""),
);

let syncingLegacyGuardrails = false;

function metricDisplayName(metricKey: string): string {
  const metric = metricsCatalog.value.find((entry) => entry.metric_key === metricKey);
  return metric ? `${metric.name} (${metric.metric_key})` : metricKey;
}

function cloneRule(rule: ExperimentGuardrailRule): ExperimentGuardrailRule {
  return {
    metric_key: rule.metric_key,
    operator: rule.operator,
    threshold: rule.threshold,
    severity: rule.severity,
    min_sample_per_arm: rule.min_sample_per_arm,
  };
}

function syncLegacyFromGuardrails() {
  if (syncingLegacyGuardrails) return;
  syncingLegacyGuardrails = true;
  try {
    const findRule = (metricKey: string, operator?: ExperimentGuardrailOperator) =>
      guardrailConfigs.value.find(
        (rule) =>
          rule.metric_key === metricKey &&
          (operator === undefined || rule.operator === operator),
      );
    const zeroRule = findRule("zero_result_rate", "max");
    guardrailZeroResultMax.value =
      zeroRule && zeroRule.threshold !== null ? String(zeroRule.threshold) : "";
    const p95Rule = findRule("p95_latency_ms", "max");
    guardrailP95LatencyMaxMs.value =
      p95Rule && p95Rule.threshold !== null ? String(p95Rule.threshold) : "";
    const ctrRule = findRule("ctr", "relative_drop_max");
    guardrailCtrDropPct.value =
      ctrRule && ctrRule.threshold !== null
        ? String(Number((ctrRule.threshold * 100).toFixed(4)))
        : "";
    const errorRule = findRule("error_rate", "max");
    guardrailErrorRatePct.value =
      errorRule && errorRule.threshold !== null
        ? String(Number((errorRule.threshold * 100).toFixed(4)))
        : "";
  } finally {
    syncingLegacyGuardrails = false;
  }
}

watch(
  guardrailConfigs,
  () => {
    if (syncingLegacyGuardrails) return;
    syncLegacyFromGuardrails();
  },
  { deep: true, flush: "sync" },
);

function applyTemplate(
  profile: "pure_search" | "ai_answer",
  options: { showHint?: boolean } = {},
) {
  if (!metricsAvailable.value) return;
  const template = metricTemplates.value.find((entry) => entry.profile === profile);
  experimentProfile.value = profile;
  const visibleKeys = new Set(metricsCatalog.value.map((metric) => metric.metric_key));
  if (template) {
    primaryMetricId.value = visibleKeys.has(template.primary_metric_id)
      ? template.primary_metric_id
      : (metricOptions.value[0]?.metric_key ?? "");
    secondaryMetricIds.value = template.secondary_metric_ids.filter(
      (key) => visibleKeys.has(key) && key !== primaryMetricId.value,
    );
    guardrailConfigs.value = template.guardrail_configs
      .filter((rule) => visibleKeys.has(rule.metric_key))
      .map(cloneRule);
  } else if (profile === "ai_answer") {
    primaryMetricId.value = visibleKeys.has("session_resolution_rate")
      ? "session_resolution_rate"
      : (metricOptions.value[0]?.metric_key ?? "");
    secondaryMetricIds.value = metricOptions.value
      .filter(
        (metric) =>
          metric.capability_scope === "ai_answer" &&
          metric.metric_key !== primaryMetricId.value,
      )
      .slice(0, 4)
      .map((metric) => metric.metric_key);
    guardrailConfigs.value = metricOptions.value
      .filter(
        (metric) =>
          metric.is_default_guardrail &&
          metric.default_guardrail_config &&
          metric.capability_scope !== "core_search" ||
          (metric.is_default_guardrail &&
            metric.default_guardrail_config &&
            metric.metric_key !== "ctr" &&
            metric.capability_scope === "core_search"),
      )
      .map((metric) => cloneRule(metric.default_guardrail_config!));
  } else {
    primaryMetricId.value = visibleKeys.has("ctr")
      ? "ctr"
      : (metricOptions.value[0]?.metric_key ?? "");
    secondaryMetricIds.value = metricOptions.value
      .filter(
        (metric) =>
          metric.metric_key !== primaryMetricId.value &&
          !metric.is_default_guardrail,
      )
      .slice(0, 4)
      .map((metric) => metric.metric_key);
    guardrailConfigs.value = metricOptions.value
      .filter(
        (metric) =>
          metric.capability_scope !== "ai_answer" &&
          metric.is_default_guardrail &&
          metric.default_guardrail_config !== null,
      )
      .map((metric) => cloneRule(metric.default_guardrail_config!));
  }
  syncLegacyFromGuardrails();
  if (options.showHint !== undefined) aiTemplateHintVisible.value = options.showHint;
}

function switchToPureSearchTemplate() {
  templateManualOverride.value = true;
  applyTemplate("pure_search", { showHint: false });
}

watch(hasAiAnswerVariant, (isAi) => {
  if (!metricsAvailable.value) return;
  if (isAi && experimentProfile.value !== "ai_answer") {
    templateManualOverride.value = false;
    applyTemplate("ai_answer", { showHint: true });
  } else if (
    !isAi &&
    experimentProfile.value === "ai_answer" &&
    !templateManualOverride.value
  ) {
    applyTemplate("pure_search", { showHint: false });
  }
});

function toggleSecondaryMetric(metricKey: string) {
  if (secondaryMetricIds.value.includes(metricKey)) {
    secondaryMetricIds.value = secondaryMetricIds.value.filter((key) => key !== metricKey);
  } else {
    secondaryMetricIds.value = [...secondaryMetricIds.value, metricKey];
  }
}

function addGuardrailRule() {
  const key = newGuardrailMetricKey.value;
  if (!key || guardrailConfigs.value.some((rule) => rule.metric_key === key)) return;
  const metric = metricsCatalog.value.find((entry) => entry.metric_key === key);
  const defaultConfig = metric?.default_guardrail_config ?? null;
  if (defaultConfig) {
    guardrailConfigs.value = [...guardrailConfigs.value, cloneRule(defaultConfig)];
  } else {
    guardrailConfigs.value = [
      ...guardrailConfigs.value,
      {
        metric_key: key,
        operator: metric?.stat_type === "proportion" ? "max" : "max",
        threshold: metric?.stat_type === "proportion" ? 0.05 : 10,
        severity: "warning",
        min_sample_per_arm: 50,
      },
    ];
  }
  newGuardrailMetricKey.value = "";
}

function removeGuardrailRule(index: number) {
  guardrailConfigs.value = guardrailConfigs.value.filter((_, current) => current !== index);
}

function setGuardrailOperator(index: number, raw: string) {
  const rule = guardrailConfigs.value[index];
  if (!rule) return;
  const operator = raw as ExperimentGuardrailOperator;
  guardrailConfigs.value = guardrailConfigs.value.map((entry, current) =>
    current === index
      ? {
          ...entry,
          operator,
          threshold: operator === "anti_siphoning" ? null : entry.threshold,
        }
      : entry,
  );
}

function setGuardrailThreshold(index: number, raw: string) {
  const rule = guardrailConfigs.value[index];
  if (!rule) return;
  const parsed = raw.trim() === "" ? null : Number(raw);
  guardrailConfigs.value = guardrailConfigs.value.map((entry, current) =>
    current === index ? { ...entry, threshold: parsed } : entry,
  );
}

function setGuardrailSeverity(index: number, raw: string) {
  guardrailConfigs.value = guardrailConfigs.value.map((entry, current) =>
    current === index
      ? { ...entry, severity: raw as ExperimentGuardrailSeverity }
      : entry,
  );
}

function setGuardrailMinSample(index: number, raw: string) {
  const parsed = raw.trim() === "" ? Number.NaN : Number(raw);
  guardrailConfigs.value = guardrailConfigs.value.map((entry, current) =>
    current === index ? { ...entry, min_sample_per_arm: parsed } : entry,
  );
}

function effectiveGuardrailConfigs(): ExperimentGuardrailRule[] {
  const rules = guardrailConfigs.value.map(cloneRule);
  const upsert = (
    metricKey: string,
    operator: ExperimentGuardrailOperator,
    threshold: number | null,
    defaultMinSample = 50,
  ) => {
    const index = rules.findIndex((rule) => rule.metric_key === metricKey);
    if (index >= 0) {
      rules[index] = { ...rules[index]!, operator, threshold };
    } else {
      rules.push({
        metric_key: metricKey,
        operator,
        threshold,
        severity: "critical",
        min_sample_per_arm: defaultMinSample,
      });
    }
  };
  const remove = (metricKey: string) => {
    const index = rules.findIndex((rule) => rule.metric_key === metricKey);
    if (index >= 0) rules.splice(index, 1);
  };
  const applyLegacy = (
    metricKey: string,
    operator: ExperimentGuardrailOperator,
    raw: string,
    percent: boolean,
    defaultMinSample = 50,
  ) => {
    if (raw.trim() === "") {
      remove(metricKey);
      return;
    }
    const numeric = Number(raw);
    if (!Number.isFinite(numeric)) {
      upsert(metricKey, operator, Number.NaN, defaultMinSample);
      return;
    }
    upsert(metricKey, operator, percent ? numeric / 100 : numeric, defaultMinSample);
  };
  applyLegacy("zero_result_rate", "max", guardrailZeroResultMax.value, false, 50);
  applyLegacy("p95_latency_ms", "max", guardrailP95LatencyMaxMs.value, false, 50);
  applyLegacy("ctr", "relative_drop_max", guardrailCtrDropPct.value, true, 100);
  applyLegacy("error_rate", "max", guardrailErrorRatePct.value, true, 50);
  return rules;
}

function resolvePlanGuardrails(plan: ExperimentPlanResult["plan"]): ExperimentGuardrailRule[] {
  if (Array.isArray(plan.guardrail_configs) && plan.guardrail_configs.length > 0) {
    return plan.guardrail_configs.map(cloneRule);
  }
  const rules: ExperimentGuardrailRule[] = [];
  for (const metricKey of plan.guardrail_metric_ids ?? []) {
    const metric = metricsCatalog.value.find((entry) => entry.metric_key === metricKey);
    if (metric?.default_guardrail_config) {
      rules.push({ ...cloneRule(metric.default_guardrail_config), metric_key: metricKey });
    }
  }
  if (
    plan.guardrail_zero_result_max !== null &&
    plan.guardrail_zero_result_max !== undefined
  ) {
    const index = rules.findIndex((rule) => rule.metric_key === "zero_result_rate");
    if (index >= 0) {
      rules[index] = { ...rules[index]!, threshold: plan.guardrail_zero_result_max };
    } else {
      rules.push({
        metric_key: "zero_result_rate",
        operator: "max",
        threshold: plan.guardrail_zero_result_max,
        severity: "critical",
        min_sample_per_arm: 50,
      });
    }
  }
  return rules;
}

async function loadMetricsCatalog() {
  const query = effectiveProjectId.value ? { project_id: effectiveProjectId.value } : {};
  try {
    const [metrics, templates] = await Promise.all([
      experimentsApi.listMetrics(query),
      experimentsApi.getMetricTemplates(query).catch(() => []),
    ]);
    metricsCatalog.value = metrics;
    metricTemplates.value = templates;
  } catch {
    metricsCatalog.value = [];
    metricTemplates.value = [];
  }
  if (metricsAvailable.value) {
    const profile = hasAiAnswerVariant.value ? "ai_answer" : "pure_search";
    applyTemplate(profile, { showHint: hasAiAnswerVariant.value });
  }
}

const querySetOptions = computed<QuerySet[]>(() => {
  if (!loadedQuerySet.value) return querySets.value;
  if (querySets.value.some((entry) => entry.id === loadedQuerySet.value?.id)) {
    return querySets.value;
  }
  return [loadedQuerySet.value, ...querySets.value];
});

const eligiblePipelineOptions = computed(() => {
  const options = eligibleOptions.value.pipelines.map((entry) => ({
    value: entry.is_system_preset ? entry.slug : `${entry.slug}::${entry.version}`,
    label: entry.is_system_preset
      ? t("rules.ia.expPipelineOptionPreset", { name: entry.name, slug: entry.slug })
      : t("rules.ia.expPipelineOptionVersion", {
          name: entry.name,
          version: entry.version,
          status:
            entry.status === "active"
              ? t("rules.ia.expPipelineStatusActive")
              : t("rules.ia.expPipelineStatusExperiment"),
        }),
  }));
  if (!options.some((o) => o.value === "default" || o.value.startsWith("default::"))) {
    options.unshift({ value: "default", label: t("rules.ia.systemDefaultPresetOption") });
  }
  if (routePipelineProfile.value && routePipelineVersion.value) {
    const pre = `${routePipelineProfile.value}::${routePipelineVersion.value}`;
    if (!options.some((o) => o.value === pre)) {
      options.push({
        value: pre,
        label: `${routePipelineProfile.value} (${routePipelineVersion.value})`,
      });
    }
  }
  return options;
});

const eligibleRulesetOptions = computed(() => {
  const options = eligibleOptions.value.rulesets
    .filter((entry) => entry.kind !== "overlay")
    .map((entry) => ({
      value: entry.ruleset_version,
      label: t("rules.ia.expRulesetOption", {
        name: entry.ruleset_name,
        version: entry.ruleset_version,
        status:
          entry.status === "active"
            ? t("rules.ia.expPipelineStatusActive")
            : t("rules.ia.expPipelineStatusExperiment"),
      }),
    }));
  if (
    routeRulesetVersion.value &&
    !options.some((o) => o.value === routeRulesetVersion.value)
  ) {
    options.push({
      value: routeRulesetVersion.value,
      label: routeRulesetVersion.value,
    });
  }
  return options;
});

const eligibleOverlayOptions = computed(() => {
  const options = eligibleOptions.value.rulesets
    .filter((entry) => entry.kind === "overlay")
    .map((entry) => ({
      value: entry.ruleset_version,
      label: `${entry.ruleset_name} (${entry.ruleset_version})`,
    }));
  if (
    routeOverlayRulesetVersion.value &&
    !options.some((o) => o.value === routeOverlayRulesetVersion.value)
  ) {
    options.push({
      value: routeOverlayRulesetVersion.value,
      label: routeOverlayRulesetVersion.value,
    });
  }
  return options;
});

const eligibleAiAnswerVersionOptions = computed(() => {
  const options = (eligibleOptions.value.ai_answer_versions ?? []).map((entry) => ({
    value: entry.version,
    label: `${entry.profile_slug} / ${entry.version} (${entry.status})`,
  }));
  if (
    routeAiAnswerVersion.value &&
    !options.some((o) => o.value === routeAiAnswerVersion.value)
  ) {
    options.push({
      value: routeAiAnswerVersion.value,
      label: routeAiAnswerVersion.value,
    });
  }
  return options;
});

async function loadEligibleOptions() {
  try {
    eligibleOptions.value = await rulesApi.getEligibleOptions(
      effectiveProjectId.value ? { project_id: effectiveProjectId.value } : {},
    );
  } catch {
    eligibleOptions.value = { pipelines: [], rulesets: [] };
  }
}

const parsedQuerySet = computed<{ ok: boolean; value: unknown }>(() => {
  const raw = querySetText.value.trim();
  if (!raw) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, value: null };
  }
});

const queryTags = computed<string[]>(() => {
  if (!parsedQuerySet.value.ok) return [];
  const value = parsedQuerySet.value.value;
  if (Array.isArray(value)) {
    return value
      .map((entry) =>
        typeof entry === "string"
          ? entry
          : entry && typeof entry === "object" && "query" in entry
            ? String((entry as { query?: unknown }).query ?? "")
            : "",
      )
      .filter(Boolean);
  }
  if (value && typeof value === "object") {
    const queries = (value as { queries?: unknown }).queries;
    if (Array.isArray(queries)) {
      return queries
        .map((entry) =>
          typeof entry === "string"
            ? entry
            : entry && typeof entry === "object" && "query" in entry
              ? String((entry as { query?: unknown }).query ?? "")
              : "",
        )
        .filter(Boolean);
    }
  }
  return [];
});

const plan = computed(() => planResult.value?.plan ?? null);

function planSourceLabel(source: string): string {
  return source === "llm"
    ? t("experiments.new.planSourceLlm")
    : t("experiments.new.planSourceHeuristic");
}

function planSourceTone(source: string): "accent" | "info" {
  return source === "llm" ? "accent" : "info";
}

function unitLabel(unit: string): string {
  const key = `experiments.new.units.${unit}`;
  const translated = t(key);
  return translated === key ? unit : translated;
}

function formatAnalysisValue(value: unknown): string {
  if (value === null || value === undefined) return t("experiments.new.planNotSet");
  return typeof value === "string" ? value : String(value);
}

async function generatePlan() {
  if (!experimentAssistEnabled.value) return;
  planError.value = "";
  const trimmedGoal = goal.value.trim();
  if (!trimmedGoal) {
    planError.value = t("experiments.new.goalRequired");
    return;
  }
  planning.value = true;
  try {
    const body: {
      goal: string;
      project_id?: string;
      ruleset_version?: string;
      primary_metric_id?: string;
    } = {
      goal: trimmedGoal,
      project_id: projectStore.activeProjectId || undefined,
    };
    if (rulesetVersion.value.trim()) body.ruleset_version = rulesetVersion.value.trim();
    if (primaryMetric.value.trim()) body.primary_metric_id = primaryMetric.value.trim();
    planResult.value = await experimentsApi.planExperiment(body);
  } catch {
    planError.value = t("experiments.new.planFailed");
  } finally {
    planning.value = false;
  }
}

function applyPlan() {
  const result = planResult.value;
  if (!result) return;
  const draft = result.plan;
  name.value = draft.name;
  description.value = draft.hypothesis;
  assignmentUnit.value = ASSIGNMENT_UNITS.includes(
    draft.assignment_unit as (typeof ASSIGNMENT_UNITS)[number],
  )
    ? (draft.assignment_unit as (typeof ASSIGNMENT_UNITS)[number])
    : "user";
  const share = Math.min(100, Math.max(1, draft.traffic_share));
  rangeStart.value = "0";
  rangeEnd.value = String(Math.round(share * 100));
  guardrailZeroResultMax.value =
    draft.guardrail_zero_result_max === null ? "" : String(draft.guardrail_zero_result_max);
  variants.value = draft.variants.map((variant, index) => ({
    variant_key: variant.key,
    name: variant.name,
    weight: String(variant.share),
    is_control: variant.is_control,
    ruleset_version:
      variant.ruleset_version ??
      (!variant.is_control && routeRulesetVersion.value ? routeRulesetVersion.value : ""),
    overlayRulesetVersion:
      !variant.is_control && routeOverlayRulesetVersion.value
        ? routeOverlayRulesetVersion.value
        : "",
    aiAnswerVersion: "",
    reuseOnlinePipeline: !(!variant.is_control && index > 0 && routePipelineSelection.value),
    algorithmParams: "",
    pipelineProfile:
      !variant.is_control && index > 0
        ? routePipelineSelection.value
        : "",
    pipelineTunables: [],
  }));
  analysisParams.value = {
    ...draft.analysis,
    primary_metric_id: draft.primary_metric_id ?? (primaryMetric.value.trim() || null),
  };
  if (metricsAvailable.value) {
    const isAiPlan =
      hasAiAnswerVariant.value || draft.primary_metric_id === "session_resolution_rate";
    experimentProfile.value = isAiPlan ? "ai_answer" : "pure_search";
    const adoptedPrimary =
      draft.primary_metric_id ?? (primaryMetric.value.trim() || null) ?? "ctr";
    primaryMetricId.value = adoptedPrimary;
    primaryMetric.value = adoptedPrimary;
    if (Array.isArray(draft.secondary_metric_ids) && draft.secondary_metric_ids.length > 0) {
      secondaryMetricIds.value = draft.secondary_metric_ids.filter(
        (key) => key !== adoptedPrimary,
      );
    } else {
      const template = metricTemplates.value.find(
        (entry) => entry.profile === experimentProfile.value,
      );
      secondaryMetricIds.value =
        template?.secondary_metric_ids.filter((key) => key !== adoptedPrimary) ?? [];
    }
    const resolvedRules = resolvePlanGuardrails(draft);
    if (resolvedRules.length > 0) {
      guardrailConfigs.value = resolvedRules;
    } else {
      const template = metricTemplates.value.find(
        (entry) => entry.profile === experimentProfile.value,
      );
      guardrailConfigs.value = template?.guardrail_configs.map(cloneRule) ?? [];
    }
    syncLegacyFromGuardrails();
    if (
      draft.guardrail_zero_result_max !== null &&
      draft.guardrail_zero_result_max !== undefined
    ) {
      guardrailZeroResultMax.value = String(draft.guardrail_zero_result_max);
    }
    aiTemplateHintVisible.value = isAiPlan && hasAiAnswerVariant.value;
  }
  if (!layerId.value && layersState.data.value.length > 0) {
    layerId.value = layersState.data.value[0]!.id;
  }
  if (!rulesetVersion.value) {
    const treatment = draft.variants.find((variant) => variant.ruleset_version);
    if (treatment?.ruleset_version) rulesetVersion.value = treatment.ruleset_version;
  }
  mode.value = "manual";
  activeStep.value = 3;
  planAppliedHint.value = true;
  ElMessage.success(t("experiments.new.applyPlanDone"));
}

function addVariant() {
  const nextIndex = variants.value.length + 1;
  variants.value.push({
    variant_key: `variant_${nextIndex}`,
    name: `variant_${nextIndex}`,
    weight: "0",
    is_control: false,
    ruleset_version: "",
    overlayRulesetVersion: "",
    aiAnswerVersion: "",
    reuseOnlinePipeline: true,
    algorithmParams: "",
    pipelineProfile: "",
    pipelineTunables: [],
  });
}

function addTunableRow(variant: VariantDraft) {
  variant.pipelineTunables.push({ stageId: "", key: "", value: "" });
}

function removeTunableRow(variant: VariantDraft, index: number) {
  variant.pipelineTunables.splice(index, 1);
}

function removeVariant(index: number) {
  variants.value.splice(index, 1);
}

function setControl(index: number) {
  variants.value = variants.value.map((variant, current) => ({
    ...variant,
    is_control: current === index,
  }));
}

function validateForm(): { ok: true } | { ok: false; message: string } {
  if (!name.value.trim()) {
    return { ok: false, message: t("experiments.new.validation.nameRequired") };
  }
  if (!(layerId.value ?? "").trim()) {
    return { ok: false, message: t("experiments.new.validation.layerRequired") };
  }
  const start = Number(rangeStart.value);
  const end = Number(rangeEnd.value);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > 10000 ||
    start >= end
  ) {
    return { ok: false, message: t("experiments.new.validation.rangeInvalid") };
  }
  if (rangeConflict.value) {
    return {
      ok: false,
      message: t("experiments.new.validation.bucketConflict", {
        name: rangeConflict.value.name,
      }),
    };
  }
  if (guardrailZeroResultMax.value.trim() !== "") {
    const threshold = Number(guardrailZeroResultMax.value);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
      return { ok: false, message: t("experiments.new.validation.guardrailInvalid") };
    }
  }
  if (guardrailP95LatencyMaxMs.value.trim() !== "") {
    const threshold = Number(guardrailP95LatencyMaxMs.value);
    if (!Number.isFinite(threshold) || threshold <= 0) {
      return { ok: false, message: t("experiments.new.validation.p95Invalid") };
    }
  }
  for (const value of [guardrailCtrDropPct.value, guardrailErrorRatePct.value]) {
    if (value.trim() !== "") {
      const pct = Number(value);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        return { ok: false, message: t("experiments.new.validation.percentInvalid") };
      }
    }
  }
  if (metricsAvailable.value) {
    if (!primaryMetricId.value.trim()) {
      return { ok: false, message: t("ux.experiments.wizard.primaryMetricRequired") };
    }
    const rules = effectiveGuardrailConfigs();
    for (const rule of rules) {
      if (rule.operator === "anti_siphoning") continue;
      if (rule.threshold === null || !Number.isFinite(rule.threshold)) {
        return { ok: false, message: t("ux.experiments.wizard.guardrailRuleInvalid") };
      }
      if (
        (rule.operator === "relative_drop_max" || rule.operator === "relative_rise_max") &&
        !(rule.threshold > 0 && rule.threshold < 1)
      ) {
        return { ok: false, message: t("ux.experiments.wizard.guardrailRuleInvalid") };
      }
      if (
        !Number.isInteger(rule.min_sample_per_arm) ||
        rule.min_sample_per_arm < 0 ||
        (rule.severity !== "critical" && rule.severity !== "warning")
      ) {
        return { ok: false, message: t("ux.experiments.wizard.guardrailRuleInvalid") };
      }
    }
  }
  if (!parsedQuerySet.value.ok) {
    return { ok: false, message: t("experiments.new.querySetInvalid") };
  }
  if (variants.value.length === 0) {
    return { ok: false, message: t("experiments.new.validation.variantRequired") };
  }
  const keys = new Set<string>();
  for (const variant of variants.value) {
    const key = variant.variant_key.trim();
    if (!key) {
      return { ok: false, message: t("experiments.new.validation.variantKeyRequired") };
    }
    if (keys.has(key)) {
      return { ok: false, message: t("experiments.new.validation.variantDuplicateKey") };
    }
    keys.add(key);
  }
  for (const variant of variants.value) {
    const built = buildVariantAlgorithmParams(variant);
    if (!built.ok) {
      return { ok: false, message: t(built.messageKey) };
    }
  }
  const controls = variants.value.filter((variant) => variant.is_control).length;
  if (controls !== 1) {
    return { ok: false, message: t("experiments.new.validation.variantControlRequired") };
  }
  const weights = variants.value.map((variant) =>
    variant.weight.trim() === "" ? Number.NaN : Number(variant.weight),
  );
  if (
    weights.some((weight) => !Number.isFinite(weight) || weight < 0) ||
    weights.reduce((sum, weight) => sum + weight, 0) <= 0
  ) {
    return { ok: false, message: t("experiments.new.validation.variantWeightInvalid") };
  }
  return { ok: true };
}

async function createExperiment() {
  createError.value = "";
  const validation = validateForm();
  if (!validation.ok) {
    createError.value = validation.message;
    return;
  }
  creating.value = true;
  try {
    const guardrailText = guardrailZeroResultMax.value.trim();
    const p95Text = guardrailP95LatencyMaxMs.value.trim();
    const ctrDropText = guardrailCtrDropPct.value.trim();
    const errorRateText = guardrailErrorRatePct.value.trim();
    const payload: Record<string, unknown> = {
      ...(effectiveProjectId.value ? { project_id: effectiveProjectId.value } : {}),
      layer_id: (layerId.value ?? "").trim(),
      name: name.value.trim(),
      ...(description.value.trim() ? { description: description.value.trim() } : {}),
      assignment_unit: assignmentUnit.value,
      range_start: Number(rangeStart.value),
      range_end: Number(rangeEnd.value),
      guardrail_zero_result_max: guardrailText === "" ? null : Number(guardrailText),
      guardrail_p95_latency_max_ms: p95Text === "" ? null : Number(p95Text),
      guardrail_ctr_drop_max_rel:
        ctrDropText === "" ? null : Number(ctrDropText) / 100,
      guardrail_error_rate_max:
        errorRateText === "" ? null : Number(errorRateText) / 100,
      guardrail_auto_pause: guardrailAutoPause.value,
      ...(querySetId.value ? { query_set_id: querySetId.value } : {}),
      ...(routeClusterId.value ? { cluster_ids: [routeClusterId.value] } : {}),
      ...(analysisParams.value ? { analysis_params: analysisParams.value } : {}),
      ...(parsedQuerySet.value.value !== null ? { query_set: parsedQuerySet.value.value } : {}),
      ...(metricsAvailable.value
        ? {
            experiment_profile: experimentProfile.value,
            primary_metric_id: primaryMetricId.value.trim() || null,
            secondary_metric_ids: secondaryMetricIds.value.filter(
              (key) => key !== primaryMetricId.value.trim(),
            ),
            guardrail_configs: effectiveGuardrailConfigs(),
          }
        : {}),
      variants: variants.value.map((variant) => {
        const built = buildVariantAlgorithmParams(variant);
        return {
          variant_key: variant.variant_key.trim(),
          name: variant.name.trim() || variant.variant_key.trim(),
          weight: Number(variant.weight),
          is_control: Boolean(variant.is_control),
          ruleset_version: variant.ruleset_version.trim() || null,
          ...(built.ok && built.value ? { algorithm_params: built.value } : {}),
        };
      }),
    };
    if (rulesetVersion.value.trim()) payload.ruleset_version = rulesetVersion.value.trim();
    const created = await experimentsApi.createExperiment(payload);
    if (routeAutopilotRunId.value && created?.id) {
      try {
        await rulesApi.linkAutopilotExperiment(routeAutopilotRunId.value, {
          experiment_id: created.id,
          ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
        });
      } catch {
        // Linking is best-effort; experiment creation has already succeeded.
      }
    }
    emit("created", created ?? {});
    emit("update:modelValue", false);
  } catch (error) {
    if (error instanceof ApiError && error.code === "bucket_conflict") {
      createError.value = t("experiments.new.bucketConflictError");
    } else {
      createError.value = t("experiments.new.createFailed");
    }
  } finally {
    creating.value = false;
  }
}

async function loadQuerySets() {
  try {
    querySets.value = await platformApi.listQuerySets(
      effectiveProjectId.value ? { project_id: effectiveProjectId.value } : {},
    );
  } catch {
    querySets.value = [];
  }
}

function applyQuerySetDetail(detail: QuerySetDetailResponse) {
  querySetId.value = detail.item.id;
  selectedQuerySetId.value = detail.item.id;
  querySetMeta.value = {
    id: detail.item.id,
    name: detail.item.name,
    version: detail.item.version,
    itemCount: detail.items.length,
  };
  querySetText.value = prettyJson({
    query_set_id: detail.item.id,
    name: detail.item.name,
    version: detail.item.version,
    queries: detail.items.map((item) => ({
      query: item.query,
      ...(item.category ? { category: item.category } : {}),
      ...(item.daily_pv !== null ? { daily_pv: item.daily_pv } : {}),
    })),
  });
}

async function importQuerySet() {
  const id = selectedQuerySetId.value;
  if (!id) {
    querySetId.value = "";
    querySetMeta.value = null;
    querySetText.value = "";
    return;
  }
  querySetImporting.value = true;
  try {
    const detail = await platformApi.getQuerySet(id);
    applyQuerySetDetail(detail);
  } catch {
    querySetId.value = id;
    createError.value = t("experiments.new.createFailed");
  } finally {
    querySetImporting.value = false;
  }
}

async function loadRouteQuerySet() {
  const qsId = routeQuerySetId.value;
  if (!qsId) return;
  selectedQuerySetId.value = qsId;
  querySetId.value = qsId;
  try {
    const detail = await platformApi.getQuerySet(qsId);
    if (effectiveProjectId.value && detail.item.project_id !== effectiveProjectId.value) {
      createError.value = t("experiments.new.querySetLoadFailed");
      selectedQuerySetId.value = "";
      querySetId.value = "";
      loadedQuerySet.value = null;
      loadedQuerySetName.value = "";
      loadedQuerySetCount.value = null;
      return;
    }
    loadedQuerySet.value = detail.item;
    loadedQuerySetName.value = detail.item.name;
    loadedQuerySetCount.value = detail.items.length;
    applyQuerySetDetail(detail);
  } catch {
    createError.value = t("experiments.new.querySetLoadFailed");
    loadedQuerySetName.value = qsId;
    querySetMeta.value = {
      id: qsId,
      name: qsId,
      version: 0,
      itemCount: queryTags.value.length,
    };
  }
}

async function loadClusterContext() {
  const cid = routeClusterId.value;
  if (!cid) return;
  if (!tenantStore.isModuleEnabled("cases")) return;
  try {
    const cluster = await casesApi.getCluster(cid);
    clusterContext.value = cluster;
    clusterTitle.value = cluster.title ?? "";
  } catch {
    clusterContext.value = null;
    clusterTitle.value = "";
  }
}

async function loadOccupancy() {
  const currentLayer = layerId.value;
  autoAllocateError.value = "";
  if (!currentLayer) {
    occupancy.value = null;
    occupancyError.value = "";
    return;
  }
  occupancyLoading.value = true;
  occupancyError.value = "";
  try {
    const start = Number(rangeStart.value);
    const end = Number(rangeEnd.value);
    const width =
      Number.isInteger(start) && Number.isInteger(end) && end > start
        ? Math.min(10000, end - start)
        : 2000;
    const result = await experimentsApi.getLayerOccupancy(currentLayer, {
      ...(effectiveProjectId.value ? { project_id: effectiveProjectId.value } : {}),
      width,
    });
    if (currentLayer !== layerId.value) return;
    if (result && Array.isArray(result.segments) && Array.isArray(result.free_ranges)) {
      occupancy.value = result;
    } else {
      occupancy.value = null;
    }
  } catch {
    occupancy.value = null;
    occupancyError.value = t("experiments.new.occupancyLoadFailed");
  } finally {
    occupancyLoading.value = false;
  }
}

function autoAllocateTraffic() {
  const current = occupancy.value;
  if (!current) return;
  const start = Number(rangeStart.value);
  const end = Number(rangeEnd.value);
  const desiredWidth =
    Number.isInteger(start) && Number.isInteger(end) && end > start
      ? end - start
      : 2000;
  const width = Math.min(10000, Math.max(1, desiredWidth));
  const target =
    current.free_ranges.find((range) => range.end - range.start >= width) ??
    (current.suggested_range &&
    current.suggested_range.end - current.suggested_range.start >= width
      ? current.suggested_range
      : null);
  if (!target) {
    autoAllocateError.value = t("experiments.new.noFreeRange");
    return;
  }
  autoAllocateError.value = "";
  rangeStart.value = String(target.start);
  rangeEnd.value = String(target.start + width);
}

const rangeConflict = computed(() => {
  const current = occupancy.value;
  if (!current || current.layer_id !== layerId.value) return null;
  const start = Number(rangeStart.value);
  const end = Number(rangeEnd.value);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start >= end ||
    !Array.isArray(current.experiments)
  ) {
    return null;
  }
  return (
    current.experiments.find(
      (experiment) => experiment.range_start < end && experiment.range_end > start,
    ) ?? null
  );
});

function autoSelectSoleLayer() {
  const layers = layersState.data.value;
  if (!layerId.value && layers.length === 1) {
    layerId.value = layers[0]!.id;
  } else if (layerId.value && !layers.some((layer) => layer.id === layerId.value)) {
    layerId.value = layers.length === 1 ? layers[0]!.id : "";
  }
}

const liveValidation = computed(() => validateForm());
const selectedLayerName = computed(
  () =>
    layersState.data.value.find((layer) => layer.id === layerId.value)?.name ??
    t("loop.experimentSummary.unselected"),
);

watch(layerId, () => {
  void loadOccupancy();
});

watch(
  () => projectStore.activeProjectId,
  () => {
    if (initializing) return;
    if (skipNextProjectWatch) {
      skipNextProjectWatch = false;
      return;
    }
    projectOverride.value = "";
    layerId.value = "";
    occupancy.value = null;
    selectedQuerySetId.value = "";
    querySetId.value = "";
    querySetMeta.value = null;
    querySetText.value = "";
    loadedQuerySet.value = null;
    loadedQuerySetName.value = "";
    loadedQuerySetCount.value = null;
    clusterContext.value = null;
    clusterTitle.value = "";
    primaryMetric.value = "";
    primaryMetricId.value = "";
    secondaryMetricIds.value = [];
    guardrailConfigs.value = [];
    experimentProfile.value = "pure_search";
    aiTemplateHintVisible.value = false;
    templateManualOverride.value = false;
    void (async () => {
      await layersState.run();
      autoSelectSoleLayer();
      await Promise.all([loadQuerySets(), loadEligibleOptions(), loadMetricsCatalog()]);
    })();
  },
);

async function bootstrapDialog() {
  initializing = true;
  createError.value = "";
  planError.value = "";
  planAppliedHint.value = false;
  planResult.value = null;
  activeStep.value = 1;
  mode.value = experimentAssistEnabled.value ? "ai" : "manual";
  name.value = "";
  description.value = "";
  goal.value = "";
  if (routeModelId.value) {
    name.value = t("rankingModels.experimentContext.experimentName", {
      model: routeModelDisplayName.value,
    });
    goal.value = t("rankingModels.experimentContext.goal", {
      model: routeModelDisplayName.value,
    });
  }
  primaryMetric.value = "";
  primaryMetricId.value = "";
  secondaryMetricIds.value = [];
  guardrailConfigs.value = [];
  metricsCatalog.value = [];
  metricTemplates.value = [];
  experimentProfile.value = "pure_search";
  aiTemplateHintVisible.value = false;
  templateManualOverride.value = false;
  analysisParams.value = null;
  guardrailZeroResultMax.value = "";
  guardrailP95LatencyMaxMs.value = "";
  guardrailCtrDropPct.value = "";
  guardrailErrorRatePct.value = "";
  guardrailAutoPause.value = false;
  rangeStart.value = "0";
  rangeEnd.value = "10000";
  rulesetVersion.value = routeRulesetVersion.value;
  projectOverride.value = routeProjectId.value;
  selectedQuerySetId.value = routeQuerySetId.value;
  querySetId.value = routeQuerySetId.value;
  querySetMeta.value = null;
  querySetText.value = "";
  loadedQuerySet.value = null;
  loadedQuerySetName.value = "";
  loadedQuerySetCount.value = null;
  clusterContext.value = null;
  clusterTitle.value = "";
  variants.value = [
    {
      variant_key: "control",
      name: t("experiments.new.defaultControlName"),
      weight: "50",
      is_control: true,
      ruleset_version: "",
      overlayRulesetVersion: "",
      aiAnswerVersion: "",
      reuseOnlinePipeline: true,
      algorithmParams: "",
      pipelineProfile: "",
      pipelineTunables: [],
    },
    {
      variant_key: "treatment",
      name: t("experiments.new.defaultTreatmentName"),
      weight: "50",
      is_control: false,
      ruleset_version: routeRulesetVersion.value,
      overlayRulesetVersion: routeOverlayRulesetVersion.value,
      aiAnswerVersion: routeAiAnswerVersion.value,
      reuseOnlinePipeline: !routePipelineSelection.value,
      algorithmParams: "",
      pipelineProfile: routePipelineSelection.value,
      pipelineTunables: [],
    },
  ];
  if (!projectStore.loaded) await projectStore.load();
  if (routeProjectId.value) {
    const match = projectStore.projects.find(
      (project) =>
        project.id === routeProjectId.value || project.slug === routeProjectId.value,
    );
    projectOverride.value = match ? match.id : routeProjectId.value;
    if (match && projectStore.activeProjectId !== match.id) {
      skipNextProjectWatch = true;
      projectStore.setActiveProject(match.id);
    }
  }
  contextBootstrapped = true;
  if (
    rulesetVersion.value.trim() &&
    variants.value[1] &&
    !variants.value[1]!.ruleset_version
  ) {
    variants.value[1]!.ruleset_version = rulesetVersion.value.trim();
  }
  if (
    routePipelineSelection.value &&
    variants.value[1] &&
    !variants.value[1]!.pipelineProfile
  ) {
    variants.value[1]!.pipelineProfile = routePipelineSelection.value;
  }
  initializing = false;
  await Promise.all([
    layersState.run(),
    loadQuerySets(),
    loadEligibleOptions(),
    loadRouteQuerySet(),
    loadClusterContext(),
    loadMetricsCatalog(),
  ]);
  autoSelectSoleLayer();
  if (layerId.value) await loadOccupancy();
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) void bootstrapDialog();
  },
);

onMounted(async () => {
  if (props.modelValue) {
    await bootstrapDialog();
  }
});
</script>

<template>
  <ElDialog
    v-model="dialogVisible"
    :title="t('ux.experiments.dialog.title')"
    width="820px"
    align-center
    :close-on-click-modal="false"
    class="experiment-new-dialog"
  >
    <div class="sl-stack experiment-new-dialog__body" data-test="experiment-new-dialog">
      <p class="sl-field__hint">{{ t("ux.experiments.dialog.subtitle") }}</p>

        <div
          class="sl-segmented experiment-new-dialog__modes"
          role="tablist"
          :aria-label="t('ux.experiments.dialog.modeLabel')"
        >
          <button
            type="button"
            role="tab"
            class="sl-segmented__item"
            :class="{ 'is-active': mode === 'ai' }"
            :aria-selected="mode === 'ai'"
            data-test="experiment-mode-ai"
            @click="setMode('ai')"
          >
            {{ t("ux.experiments.dialog.modeAi") }}
          </button>
          <button
            type="button"
            role="tab"
            class="sl-segmented__item"
            :class="{ 'is-active': mode === 'manual' }"
            :aria-selected="mode === 'manual'"
            data-test="experiment-mode-manual"
            @click="setMode('manual')"
          >
            {{ t("ux.experiments.dialog.modeManual") }}
          </button>
        </div>

        <section
          v-if="routeModelId"
          class="sl-surface-muted sl-stack"
          data-test="experiment-model-context"
        >
          <div class="sl-inline experiment-section-head-row">
            <span class="sl-field__label">{{ t("rankingModels.experimentContext.contextLabel") }}</span>
            <StatusBadge :label="routeModelId" tone="info" />
          </div>
          <strong>{{ routeModelDisplayName }}</strong>
          <span class="sl-field__hint">
            {{
              joinWithSeparator(
                [
                  routeModelSlug
                    ? `${t("rankingModels.experimentContext.slugLabel")}: ${routeModelSlug}`
                    : "",
                  routeEndpointSlug
                    ? `${t("rankingModels.experimentContext.endpointLabel")}: ${routeEndpointSlug}`
                    : "",
                  routePipelineSelection
                    ? `${t("rankingModels.experimentContext.pipelineLabel")}: ${routePipelineSelection}`
                    : "",
                ].filter(Boolean),
              )
            }}
          </span>
        </section>

        <section
          v-if="routeClusterId"
          class="sl-surface-muted sl-stack"
          data-test="experiment-cluster-context"
        >
          <div class="sl-inline experiment-section-head-row">
            <span class="sl-field__label">{{ t("ux.experiments.context.clusterLabel") }}</span>
            <StatusBadge v-if="clusterContext" :label="routeClusterId" tone="info" />
          </div>
          <template v-if="clusterContext">
            <strong>{{ clusterContext.title }}</strong>
            <span class="sl-field__hint">
              {{
                joinWithSeparator(
                  [
                    clusterContext.affected_pv !== undefined &&
                    clusterContext.case_count !== undefined
                      ? t("experiments.new.clusterResolved", {
                          pv: clusterContext.affected_pv,
                          count: clusterContext.case_count,
                        })
                      : "",
                    routeClusterId,
                  ].filter(Boolean),
                )
              }}
            </span>
          </template>
          <span v-else class="sl-field__hint">
            {{
              clusterTitle
                ? t("experiments.new.clusterContextWithTitle", {
                    id: routeClusterId,
                    title: clusterTitle,
                  })
                : t("experiments.new.clusterContext", { id: routeClusterId })
            }}
          </span>
        </section>

        <section
          v-if="initialQuerySet || querySetMeta || routeQuerySetId"
          class="sl-surface-muted sl-stack"
          data-test="experiment-query-set"
        >
          <div class="sl-inline experiment-section-head-row">
            <h3 class="experiment-subsection-title">{{ t("ux.experiments.context.querySetLabel") }}</h3>
          </div>
          <p class="sl-field__hint">
            {{
              querySetMeta
                ? t("experiments.new.querySetSelected", {
                    name: querySetMeta.name,
                    version: querySetMeta.version,
                    count: querySetMeta.itemCount,
                  })
                : loadedQuerySetName
                  ? t("experiments.new.querySetResolved", {
                      name: loadedQuerySetName,
                      count: loadedQuerySetCount ?? queryTags.length,
                    })
                  : t("experiments.new.querySetLoaded", { count: importedQueryCount })
            }}
          </p>
          <div v-if="queryTags.length > 0" class="sl-inline experiment-query-tags">
            <StatusBadge v-for="tag in queryTags" :key="tag" :label="tag" tone="info" />
          </div>
          <AdvancedJsonDisclosure
            v-if="querySetText.trim()"
            test-id="experiment-query-set-raw"
            :title="t('experiments.new.querySetRawData')"
          >
            <pre class="sl-textarea">{{ querySetText }}</pre>
          </AdvancedJsonDisclosure>
          <AdvancedJsonDisclosure
            v-if="initialQuerySet"
            test-id="experiment-query-set-preview-advanced"
            :title="t('experiments.new.querySetAdvancedSummary')"
          >
            <pre class="sl-textarea">{{ prettyJson(initialQuerySet) }}</pre>
          </AdvancedJsonDisclosure>
        </section>

        <section
          v-show="mode === 'ai'"
          class="sl-stack experiment-ai-panel"
          data-test="experiment-ai-panel"
        >
          <FormSection
            :title="t('ux.experiments.ai.title')"
            :description="t('ux.experiments.ai.hint')"
            test-id="experiment-section-ai"
          >
            <AiCapabilityNotice
              v-if="!experimentAssistEnabled"
              capability="experiment_assist"
              :master-disabled="masterAiDisabled"
              compact
            />
            <div class="sl-form-grid sl-form-grid--two">
              <label class="sl-field sl-form-field--full">
                <span class="sl-field__label">{{ t("ux.experiments.ai.goalLabel") }}</span>
                <textarea
                  v-model="goal"
                  class="sl-textarea"
                  :placeholder="t('experiments.new.goalPlaceholder')"
                  data-test="experiment-goal"
                />
              </label>
              <AppInput
                v-model="rulesetVersion"
                :label="t('ux.experiments.ai.versionLabel')"
                :placeholder="t('ux.experiments.ai.versionPlaceholder')"
                test-id="experiment-ruleset-version"
              />
              <label v-if="metricsAvailable" class="sl-field">
                <span class="sl-field__label">{{ t("ux.experiments.ai.primaryMetricLabel") }}</span>
                <select
                  v-model="primaryMetric"
                  class="sl-select"
                  data-test="experiment-primary-metric"
                >
                  <option value="">{{ t("ux.experiments.ai.primaryMetricAuto") }}</option>
                  <optgroup
                    v-if="aiCoreMetricOptions.length > 0"
                    :label="t('ux.experiments.wizard.scenarioPureSearch')"
                  >
                    <option
                      v-for="metric in aiCoreMetricOptions"
                      :key="metric.metric_key"
                      :value="metric.metric_key"
                    >
                      {{ joinWithSeparator([metric.name, metric.metric_key]) }}
                    </option>
                  </optgroup>
                  <optgroup
                    v-if="projectStore.isSearchAiAnswerEnabled && aiAnswerMetricOptions.length > 0"
                    :label="t('ux.experiments.wizard.scenarioAiAnswer')"
                  >
                    <option
                      v-for="metric in aiAnswerMetricOptions"
                      :key="metric.metric_key"
                      :value="metric.metric_key"
                    >
                      {{ joinWithSeparator([metric.name, metric.metric_key]) }}
                    </option>
                  </optgroup>
                  <optgroup
                    v-if="customMetricOptionsForForm.length > 0"
                    :label="t('ux.experiments.metrics.customTitle')"
                  >
                    <option
                      v-for="metric in customMetricOptionsForForm"
                      :key="metric.metric_key"
                      :value="metric.metric_key"
                    >
                      {{ joinWithSeparator([metric.name, metric.metric_key]) }}
                    </option>
                  </optgroup>
                </select>
              </label>
              <AppInput
                v-else
                v-model="primaryMetric"
                :label="t('ux.experiments.ai.primaryMetricLabel')"
                :placeholder="t('ux.experiments.ai.primaryMetricPlaceholder')"
                test-id="experiment-primary-metric"
              />
            </div>
            <div class="sl-inline">
              <ElTooltip
                :content="experimentAssistDisabledTip"
                :disabled="experimentAssistEnabled"
                placement="top"
              >
                <span class="experiment-tooltip-trigger">
                  <AppButton
                    variant="primary"
                    :loading="planning"
                    :disabled="!experimentAssistEnabled"
                    test-id="experiment-plan-button"
                    @click="generatePlan"
                  >
                    {{
                      planning
                        ? t("ux.experiments.ai.generating")
                        : t("ux.experiments.ai.generateAction")
                    }}
                  </AppButton>
                </span>
              </ElTooltip>
            </div>
            <p v-if="planError" class="sl-form-error" role="alert" data-test="experiment-plan-error">
              {{ planError }}
            </p>
            <div
              v-if="planResult && plan"
              class="sl-surface-muted sl-stack experiment-plan-preview"
              data-test="experiment-plan-result"
            >
              <div class="sl-inline experiment-section-head-row">
                <h3 class="experiment-subsection-title">
                  {{ t("ux.experiments.ai.planTitle") }}
                </h3>
                <StatusBadge
                  :label="joinWithSeparator([planResult.source, planSourceLabel(planResult.source)])"
                  :tone="planSourceTone(planResult.source)"
                />
              </div>
              <p class="sl-field__hint">{{ plan.hypothesis }}</p>
              <div class="sl-form-grid sl-form-grid--two">
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.new.planAssignmentUnit") }}</span>
                  <span>{{ joinWithSeparator([plan.assignment_unit, unitLabel(plan.assignment_unit)]) }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.new.planTrafficShare") }}</span>
                  <span>{{ plan.traffic_share }}%</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.new.planGuardrailZeroResult") }}</span>
                  <span>{{ formatAnalysisValue(plan.guardrail_zero_result_max) }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.new.planPrimaryMetric") }}</span>
                  <span>{{ formatAnalysisValue(plan.primary_metric_id) }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.new.planGuardrailMetrics") }}</span>
                  <span>
                    {{
                      plan.guardrail_metric_ids.length
                        ? plan.guardrail_metric_ids.join(", ")
                        : t("experiments.new.planNotSet")
                    }}
                  </span>
                </div>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("experiments.new.planVariants") }}</span>
                <div class="sl-inline experiment-wrap-row">
                  <StatusBadge
                    v-for="variant in plan.variants"
                    :key="variant.key"
                    :label="
                      joinWithSeparator([
                        variant.key,
                        variant.name,
                        `${variant.share}%`,
                        variant.is_control ? t('experiments.new.variantControlLabel') : null,
                      ])
                    "
                    :tone="variant.is_control ? 'info' : 'accent'"
                  />
                </div>
              </div>
              <div class="sl-field">
                <span class="sl-field__label">{{ t("experiments.new.planAnalysis") }}</span>
                <div class="sl-inline experiment-wrap-row">
                  <span>{{ t("experiments.new.planAlpha") }}: {{ plan.analysis.alpha }}</span>
                  <span>{{ t("experiments.new.planPower") }}: {{ plan.analysis.power }}</span>
                  <span>{{ t("experiments.new.planMde") }}: {{ plan.analysis.mde_rel }}</span>
                  <span>{{ t("experiments.new.planVarianceReduction") }}: {{ plan.analysis.variance_reduction }}</span>
                  <span>{{ t("experiments.new.planMultipleTesting") }}: {{ plan.analysis.multiple_testing }}</span>
                </div>
              </div>
              <div class="sl-form-grid sl-form-grid--two">
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.new.planRationale") }}</span>
                  <ul v-if="plan.rationale.length > 0" class="experiment-plan-list">
                    <li v-for="(item, index) in plan.rationale" :key="`rationale-${index}`">
                      {{ item }}
                    </li>
                  </ul>
                  <span v-else class="sl-field__hint">—</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.new.planRisks") }}</span>
                  <ul v-if="plan.risks.length > 0" class="experiment-plan-list">
                    <li v-for="(item, index) in plan.risks" :key="`risk-${index}`">
                      {{ item }}
                    </li>
                  </ul>
                  <span v-else class="sl-field__hint">—</span>
                </div>
              </div>
              <div class="sl-inline">
                <AppButton variant="primary" test-id="experiment-apply-plan" @click="applyPlan">
                  {{ t("ux.experiments.ai.applyAction") }}
                </AppButton>
              </div>
            </div>
          </FormSection>
        </section>

        <section
          v-show="mode === 'manual'"
          class="sl-stack experiment-manual-panel"
          data-test="experiment-manual-panel"
        >
          <p
            v-if="planAppliedHint"
            class="sl-field__hint"
            data-test="experiment-plan-applied-hint"
          >
            {{ t("ux.experiments.ai.appliedHint") }}
          </p>

          <ol
            class="experiment-wizard-steps"
            role="list"
            :aria-label="t('ux.experiments.wizard.label')"
            data-test="experiment-wizard-stepper"
          >
            <li v-for="step in WIZARD_STEPS" :key="step.id">
              <button
                type="button"
                class="experiment-wizard-step"
                :class="{
                  'is-active': activeStep === step.id,
                  'is-done': activeStep > step.id,
                }"
                :aria-current="activeStep === step.id ? 'step' : undefined"
                :data-test="`experiment-wizard-step-${step.id}`"
                @click="goToStep(step.id)"
              >
                <span class="experiment-wizard-step__index">{{ step.id }}</span>
                <span>{{ t(step.labelKey) }}</span>
              </button>
            </li>
          </ol>
          <span
            class="sl-field__hint experiment-wizard-progress"
            data-test="experiment-wizard-progress"
          >
            {{
              t("ux.experiments.wizard.stepIndicator", {
                current: activeStep,
                total: WIZARD_STEPS.length,
              })
            }}
          </span>

          <div v-show="activeStep === 1" class="sl-stack" data-test="experiment-wizard-panel-1">
            <FormSection
              :title="t('ux.experiments.wizard.basicTitle')"
              :description="t('ux.experiments.wizard.basicDesc')"
              test-id="experiment-section-basic"
            >
              <div class="sl-form-grid sl-form-grid--two">
                <AppInput
                  v-model="name"
                  :label="t('experiments.new.nameLabel')"
                  :placeholder="t('experiments.new.namePlaceholder')"
                  test-id="experiment-name"
                />
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("experiments.new.assignmentUnitLabel") }}</span>
                  <select
                    v-model="assignmentUnit"
                    class="sl-select"
                    data-test="experiment-assignment-unit"
                  >
                    <option v-for="unit in ASSIGNMENT_UNITS" :key="unit" :value="unit">
                      {{ unitLabel(unit) }} ({{ unit }})
                    </option>
                  </select>
                </label>
                <label class="sl-field sl-form-field--full">
                  <span class="sl-field__label">{{ t("experiments.new.descriptionLabel") }}</span>
                  <textarea
                    v-model="description"
                    class="sl-textarea"
                    :placeholder="t('experiments.new.descriptionPlaceholder')"
                    data-test="experiment-description"
                  />
                </label>
              </div>
            </FormSection>

            <FormSection
              :title="t('ux.experiments.wizard.trafficTitle')"
              :description="t('ux.experiments.wizard.trafficDesc')"
              test-id="experiment-section-traffic"
            >
              <label class="sl-field">
                <span class="sl-field__label">{{ t("experiments.new.layerLabel") }}</span>
                <select v-model="layerId" class="sl-select" data-test="experiment-layer">
                  <option value="">{{ t("experiments.new.layerPlaceholder") }}</option>
                  <option
                    v-for="layer in layersState.data.value"
                    :key="layer.id"
                    :value="layer.id"
                  >
                    {{ layer.name }}
                  </option>
                </select>
                <span
                  v-if="layersState.loaded.value && layersState.data.value.length === 0"
                  class="sl-field__hint"
                >
                  {{ t("experiments.new.layerEmptyHint") }}
                </span>
              </label>

              <section
                v-if="layerId"
                class="sl-surface-muted sl-stack"
                data-test="experiment-occupancy"
              >
                <div class="sl-stack experiment-occupancy-heading">
                  <h3 class="experiment-subsection-title">
                    {{ t("experiments.new.occupancyTitle") }}
                  </h3>
                  <span class="sl-field__hint">{{ t("experiments.new.occupancyHint") }}</span>
                </div>
                <span v-if="occupancyLoading" class="sl-field__hint">
                  {{ t("experiments.new.occupancyLoading") }}
                </span>
                <span v-else-if="occupancyError" class="sl-field__hint">
                  {{ occupancyError }}
                </span>
                <template v-else-if="occupancy">
                  <div
                    class="experiment-occupancy-bar"
                    role="img"
                    :aria-label="t('experiments.new.occupancyTitle')"
                  >
                    <span
                      v-for="(segment, index) in occupancy.segments"
                      :key="`${segment.start}-${segment.end}-${index}`"
                      class="experiment-occupancy-bar__segment"
                      :class="`experiment-occupancy-bar__segment--${segment.kind}`"
                      :style="{ width: `${(segment.end - segment.start) / 100}%` }"
                      :title="
                        joinWithSeparator([
                          `${(segment.end - segment.start) / 100}%`,
                          `${segment.start}-${segment.end}`,
                          segment.experiment_name,
                          segment.status,
                        ])
                      "
                    />
                  </div>
                  <div class="sl-inline experiment-occupancy-badges">
                    <StatusBadge
                      v-for="experiment in occupancy.experiments"
                      :key="experiment.id"
                      :label="
                        joinWithSeparator([
                          experiment.name,
                          `${(experiment.range_end - experiment.range_start) / 100}%`,
                          `${experiment.range_start}-${experiment.range_end}`,
                          experiment.status === 'paused'
                            ? t('experiments.list.statuses.paused')
                            : t('experiments.list.statuses.running'),
                        ])
                      "
                      :tone="experiment.status === 'paused' ? 'warning' : 'info'"
                    />
                  </div>
                  <p
                    v-if="rangeConflict"
                    class="sl-form-error"
                    role="alert"
                    data-test="experiment-occupancy-conflict"
                  >
                    {{
                      t("experiments.new.occupancyConflict", {
                        name: rangeConflict.name,
                        range: `${rangeConflict.range_start}-${rangeConflict.range_end}`,
                      })
                    }}
                  </p>
                  <p
                    v-if="autoAllocateError"
                    class="sl-form-error"
                    role="alert"
                    data-test="experiment-auto-allocate-error"
                  >
                    {{ autoAllocateError }}
                  </p>
                </template>
              </section>

              <div class="sl-stack experiment-range-group">
                <div class="sl-inline experiment-section-head-row">
                  <div class="sl-stack experiment-occupancy-heading">
                    <h3 class="experiment-subsection-title">
                      {{ t("ux.experiments.wizard.rangeControlTitle") }}
                    </h3>
                    <span class="sl-field__hint">
                      {{ t("ux.experiments.wizard.rangeControlHint") }}
                    </span>
                  </div>
                  <AppButton
                    variant="secondary"
                    size="sm"
                    test-id="experiment-auto-allocate"
                    :disabled="!occupancy || occupancyLoading"
                    @click="autoAllocateTraffic"
                  >
                    {{ t("ux.experiments.wizard.autoAllocate") }}
                  </AppButton>
                </div>
                <PercentRangeControl
                  v-model:start-pct="rangeStartPct"
                  v-model:end-pct="rangeEndPct"
                  test-id="experiment-range-percentage"
                  start-input-test-id="experiment-range-start-pct"
                  end-input-test-id="experiment-range-end-pct"
                  start-slider-test-id="experiment-range-start-slider"
                  end-slider-test-id="experiment-range-end-slider"
                  summary-test-id="experiment-range-conversion"
                  :start-label="t('experiments.new.rangeStartPctLabel')"
                  :end-label="t('experiments.new.rangeEndPctLabel')"
                  :summary="rangeConversionSummary"
                />
              </div>

              <AdvancedJsonDisclosure
                test-id="experiment-range-advanced"
                :title="t('experiments.new.rangeAdvancedSummary')"
              >
                <span class="sl-field__hint">{{ t("experiments.new.rangeAdvancedHint") }}</span>
                <div class="sl-form-grid">
                  <AppInput
                    v-model="rangeStart"
                    type="number"
                    :label="t('experiments.new.rangeStartLabel')"
                    test-id="experiment-range-start"
                  />
                  <AppInput
                    v-model="rangeEnd"
                    type="number"
                    :label="t('experiments.new.rangeEndLabel')"
                    test-id="experiment-range-end"
                  />
                </div>
              </AdvancedJsonDisclosure>
            </FormSection>
          </div>

          <div v-show="activeStep === 2" class="sl-stack" data-test="experiment-wizard-panel-2">
            <FormSection
              :title="t('ux.experiments.wizard.variantsTitle')"
              :description="t('ux.experiments.wizard.variantsDesc')"
              test-id="experiment-section-variants"
            >
              <template #actions>
                <AppButton
                  variant="secondary"
                  size="sm"
                  test-id="experiment-add-variant"
                  @click="addVariant"
                >
                  {{ t("experiments.new.addVariantAction") }}
                </AppButton>
              </template>
              <div class="sl-stack">
                <div
                  v-for="(variant, index) in variants"
                  :key="index"
                  class="sl-surface-muted sl-stack experiment-variant-block"
                  :data-test="`experiment-variant-row-${index}`"
                >
                  <div class="sl-inline experiment-section-head-row">
                    <h3 class="experiment-subsection-title">
                      {{ t("ux.experiments.wizard.variantTitle", { index: index + 1 }) }}
                    </h3>
                    <AppButton
                      variant="danger"
                      size="sm"
                      :test-id="`experiment-variant-remove-${index}`"
                      @click="removeVariant(index)"
                    >
                      {{ t("ux.experiments.wizard.removeVariant") }}
                    </AppButton>
                  </div>
                  <div class="sl-form-grid sl-form-grid--two">
                    <label class="sl-field">
                      <span class="sl-field__label">{{ t("ux.experiments.wizard.variantNameLabel") }}</span>
                      <input
                        v-model="variant.name"
                        class="sl-input"
                        :data-test="`experiment-variant-name-${index}`"
                      />
                    </label>
                    <label class="sl-field">
                      <span class="sl-field__label">{{ t("ux.experiments.wizard.variantWeightLabel") }}</span>
                      <input
                        v-model="variant.weight"
                        class="sl-input"
                        type="number"
                        :data-test="`experiment-variant-weight-${index}`"
                      />
                    </label>
                    <label class="sl-field">
                      <span class="sl-field__label">{{ t("ux.experiments.wizard.variantRulesetLabel") }}</span>
                      <select
                        v-model="variant.ruleset_version"
                        class="sl-select"
                        :data-test="`experiment-variant-ruleset-${index}`"
                      >
                        <option value="">{{ t("rules.ia.expFollowBoundRuleset") }}</option>
                        <option
                          v-for="opt in eligibleRulesetOptions"
                          :key="opt.value"
                          :value="opt.value"
                        >
                          {{ opt.label }}
                        </option>
                      </select>
                    </label>
                    <label class="sl-field">
                      <span class="sl-field__label">{{ t("ux.rules.experiments.overlayVersionLabel") }}</span>
                      <select
                        v-model="variant.overlayRulesetVersion"
                        class="sl-select"
                        :data-test="`experiment-variant-overlay-${index}`"
                      >
                        <option value="">{{ t("ux.rules.workbench.overlayNone") }}</option>
                        <option
                          v-for="opt in eligibleOverlayOptions"
                          :key="opt.value"
                          :value="opt.value"
                        >
                          {{ opt.label }}
                        </option>
                      </select>
                    </label>
                    <label
                      v-if="projectStore.isSearchAiAnswerEnabled && eligibleAiAnswerVersionOptions.length > 0"
                      class="sl-field"
                    >
                      <span class="sl-field__label">{{ t("aiAnswer.expForm.versionLabel") }}</span>
                      <select
                        v-model="variant.aiAnswerVersion"
                        class="sl-select"
                        :data-test="`experiment-variant-ai-answer-${index}`"
                      >
                        <option value="">{{ t("aiAnswer.expForm.followActive") }}</option>
                        <option
                          v-for="opt in eligibleAiAnswerVersionOptions"
                          :key="opt.value"
                          :value="opt.value"
                        >
                          {{ opt.label }}
                        </option>
                      </select>
                    </label>
                    <div
                      class="sl-field sl-form-field--full"
                      :data-test="`experiment-variant-pipeline-${index}`"
                    >
                      <label class="sl-inline experiment-control-toggle">
                        <input
                          type="checkbox"
                          :checked="!variant.reuseOnlinePipeline"
                          :data-test="`experiment-variant-override-pipeline-${index}`"
                          @change="variant.reuseOnlinePipeline = !($event.target as HTMLInputElement).checked"
                        />
                        <span>{{ t("ux.rules.experiments.overridePipeline") }}</span>
                      </label>
                      <select
                        v-if="!variant.reuseOnlinePipeline"
                        v-model="variant.pipelineProfile"
                        class="sl-select"
                        :data-test="`experiment-variant-pipeline-profile-${index}`"
                      >
                        <option value="">{{ t("rules.ia.expDefaultPipelineOption") }}</option>
                        <option
                          v-for="opt in eligiblePipelineOptions"
                          :key="opt.value"
                          :value="opt.value"
                        >
                          {{ opt.label }}
                        </option>
                      </select>
                      <span
                        v-if="!variant.reuseOnlinePipeline"
                        class="sl-field__hint"
                      >
                        {{ t("rules.ia.expEligibleHint") }}
                      </span>
                      <span v-else class="sl-field__hint">
                        {{ t("ux.rules.experiments.reuseOnlinePipelineHint") }}
                      </span>
                    </div>
                    <label class="sl-inline sl-form-field--full experiment-control-toggle">
                      <input
                        type="radio"
                        name="experiment-control-variant"
                        :checked="variant.is_control"
                        :data-test="`experiment-variant-control-${index}`"
                        @change="setControl(index)"
                      />
                      <span>{{ t("ux.experiments.wizard.variantControlLabel") }}</span>
                    </label>
                  </div>
                  <AdvancedJsonDisclosure
                    :test-id="`experiment-variant-advanced-${index}`"
                    :title="t('ux.experiments.wizard.advancedParamsTitle')"
                  >
                    <span class="sl-field__hint">{{ t("ux.experiments.wizard.advancedParamsHint") }}</span>
                    <label class="sl-field">
                      <span class="sl-field__label">{{ t("experiments.new.variantKeyLabel") }}</span>
                      <input
                        v-model="variant.variant_key"
                        class="sl-input"
                        :data-test="`experiment-variant-key-${index}`"
                      />
                    </label>
                    <label class="sl-field">
                      <span class="sl-field__label">
                        {{ t("ux.experiments.wizard.algorithmParamsLabel") }}
                      </span>
                      <textarea
                        v-model="variant.algorithmParams"
                        class="sl-textarea"
                        rows="2"
                        :placeholder="t('p2.experimentNew.algorithmParamsPlaceholder')"
                        :data-test="`experiment-variant-algorithm-params-${index}`"
                      />
                    </label>
                    <div class="sl-stack experiment-variant-pipeline">
                      <div class="sl-inline experiment-section-head-row">
                        <span class="sl-field__label">{{ t("ux.experiments.wizard.tunablesTitle") }}</span>
                        <AppButton
                          variant="secondary"
                          size="sm"
                          :test-id="`experiment-variant-add-tunable-${index}`"
                          @click="addTunableRow(variant)"
                        >
                          {{ t("ux.experiments.wizard.addTunable") }}
                        </AppButton>
                      </div>
                      <p v-if="variant.pipelineTunables.length === 0" class="sl-field__hint">
                        {{ t("ux.experiments.wizard.tunablesEmpty") }}
                      </p>
                      <div
                        v-for="(row, rowIndex) in variant.pipelineTunables"
                        :key="rowIndex"
                        class="experiment-variant-tunable-row"
                        :data-test="`experiment-variant-tunable-row-${index}-${rowIndex}`"
                      >
                        <label class="sl-field">
                          <span class="sl-field__label">{{ t("experiments.new.tunableStageLabel") }}</span>
                          <input
                            v-model="row.stageId"
                            class="sl-input"
                            :placeholder="t('experiments.new.tunableStagePlaceholder')"
                            :data-test="`experiment-variant-tunable-stage-${index}-${rowIndex}`"
                          />
                        </label>
                        <label class="sl-field">
                          <span class="sl-field__label">{{ t("experiments.new.tunableKeyLabel") }}</span>
                          <input
                            v-model="row.key"
                            class="sl-input"
                            :placeholder="t('experiments.new.tunableKeyPlaceholder')"
                            :data-test="`experiment-variant-tunable-key-${index}-${rowIndex}`"
                          />
                        </label>
                        <label class="sl-field">
                          <span class="sl-field__label">{{ t("experiments.new.tunableValueLabel") }}</span>
                          <input
                            v-model="row.value"
                            class="sl-input"
                            :placeholder="t('experiments.new.tunableValuePlaceholder')"
                            :data-test="`experiment-variant-tunable-value-${index}-${rowIndex}`"
                          />
                        </label>
                        <AppButton
                          variant="danger"
                          size="sm"
                          :test-id="`experiment-variant-remove-tunable-${index}-${rowIndex}`"
                          @click="removeTunableRow(variant, rowIndex)"
                        >
                          {{ t("ux.experiments.wizard.removeTunable") }}
                        </AppButton>
                      </div>
                    </div>
                  </AdvancedJsonDisclosure>
                </div>
              </div>
            </FormSection>
          </div>

          <div v-show="activeStep === 3" class="sl-stack" data-test="experiment-wizard-panel-3">
            <FormSection
              :title="t('ux.experiments.wizard.guardrailsTitle')"
              :description="t('ux.experiments.wizard.guardrailsDesc')"
              test-id="experiment-section-guardrails"
            >
              <div
                v-if="metricsAvailable && aiTemplateHintVisible"
                class="sl-surface-muted sl-inline experiment-template-hint"
                data-test="experiment-ai-answer-template-hint"
              >
                <span class="sl-field__hint">{{ t("ux.experiments.wizard.aiTemplateHint") }}</span>
                <AppButton
                  variant="secondary"
                  size="sm"
                  test-id="experiment-use-pure-search-template"
                  @click="switchToPureSearchTemplate"
                >
                  {{ t("ux.experiments.wizard.switchToPureSearch") }}
                </AppButton>
              </div>

              <template v-if="metricsAvailable">
                <div class="sl-form-grid sl-form-grid--two" data-test="experiment-metric-group">
                  <label class="sl-field">
                    <span class="sl-field__label">
                      {{ t("ux.experiments.wizard.primaryMetricLabel") }}
                    </span>
                    <select
                      v-model="primaryMetricId"
                      class="sl-select"
                      data-test="experiment-primary-metric-select"
                    >
                      <option value="">
                        {{ t("ux.experiments.wizard.primaryMetricPlaceholder") }}
                      </option>
                      <optgroup
                        v-if="aiCoreMetricOptions.length > 0"
                        :label="t('ux.experiments.wizard.scenarioPureSearch')"
                      >
                        <option
                          v-for="metric in aiCoreMetricOptions"
                          :key="metric.metric_key"
                          :value="metric.metric_key"
                        >
                          {{ joinWithSeparator([metric.name, metric.metric_key]) }}
                        </option>
                      </optgroup>
                      <optgroup
                        v-if="projectStore.isSearchAiAnswerEnabled && aiAnswerMetricOptions.length > 0"
                        :label="t('ux.experiments.wizard.scenarioAiAnswer')"
                      >
                        <option
                          v-for="metric in aiAnswerMetricOptions"
                          :key="metric.metric_key"
                          :value="metric.metric_key"
                        >
                          {{ joinWithSeparator([metric.name, metric.metric_key]) }}
                        </option>
                      </optgroup>
                      <optgroup
                        v-if="customMetricOptionsForForm.length > 0"
                        :label="t('ux.experiments.metrics.customTitle')"
                      >
                        <option
                          v-for="metric in customMetricOptionsForForm"
                          :key="metric.metric_key"
                          :value="metric.metric_key"
                        >
                          {{ joinWithSeparator([metric.name, metric.metric_key]) }}
                        </option>
                      </optgroup>
                    </select>
                  </label>
                  <details class="sl-advanced-json" data-test="experiment-sample-params">
                    <summary>{{ t("ux.experiments.wizard.sampleParamsTitle") }}</summary>
                    <div class="sl-stack">
                      <span class="sl-field__hint">
                        {{ t("ux.experiments.wizard.sampleParamsHint") }}
                      </span>
                      <span class="sl-field__hint">
                        {{
                          joinWithSeparator([
                            `α=${analysisParams?.alpha ?? 0.05}`,
                            `Power=${analysisParams?.power ?? 0.8}`,
                            `MDE=${analysisParams?.mde_rel ?? 0.05}`,
                          ])
                        }}
                      </span>
                    </div>
                  </details>
                </div>

                <div class="sl-stack" data-test="experiment-secondary-metrics">
                  <div class="sl-stack experiment-occupancy-heading">
                    <h3 class="experiment-subsection-title">
                      {{ t("ux.experiments.wizard.secondaryMetricsLabel") }}
                    </h3>
                    <span class="sl-field__hint">
                      {{ t("ux.experiments.wizard.secondaryMetricsHint") }}
                    </span>
                  </div>
                  <div class="sl-inline experiment-wrap-row experiment-secondary-options">
                    <label
                      v-for="metric in secondaryMetricOptions"
                      :key="metric.metric_key"
                      class="experiment-secondary-option"
                      :class="{ 'is-selected': secondaryMetricIds.includes(metric.metric_key) }"
                      :data-test="`experiment-secondary-metric-option-${metric.metric_key}`"
                    >
                      <input
                        type="checkbox"
                        :checked="secondaryMetricIds.includes(metric.metric_key)"
                        :data-test="`experiment-secondary-metric-${metric.metric_key}`"
                        @change="toggleSecondaryMetric(metric.metric_key)"
                      />
                      <span>{{ joinWithSeparator([metric.name, metric.metric_key]) }}</span>
                    </label>
                    <span
                      v-if="secondaryMetricOptions.length === 0"
                      class="sl-field__hint"
                    >
                      {{ t("ux.experiments.wizard.secondaryMetricsEmpty") }}
                    </span>
                  </div>
                </div>

                <div class="sl-stack" data-test="experiment-structured-guardrails">
                  <div class="sl-stack experiment-occupancy-heading">
                    <h3 class="experiment-subsection-title">
                      {{ t("ux.experiments.wizard.structuredGuardrailsTitle") }}
                    </h3>
                    <span class="sl-field__hint">
                      {{ t("ux.experiments.wizard.structuredGuardrailsHint") }}
                    </span>
                  </div>
                  <p
                    v-if="guardrailConfigs.length === 0"
                    class="sl-field__hint"
                    data-test="experiment-structured-guardrails-empty"
                  >
                    {{ t("ux.experiments.wizard.guardrailsEmpty") }}
                  </p>
                  <div
                    v-for="(rule, index) in guardrailConfigs"
                    :key="`${rule.metric_key}-${index}`"
                    class="sl-surface-muted sl-stack experiment-guardrail-rule"
                    :data-test="`experiment-guardrail-rule-${index}`"
                  >
                    <strong class="experiment-guardrail-rule__metric">
                      {{ metricDisplayName(rule.metric_key) }}
                    </strong>
                    <div class="sl-form-grid sl-form-grid--two">
                      <label class="sl-field">
                        <span class="sl-field__label">
                          {{ t("ux.experiments.wizard.guardrailOperatorLabel") }}
                        </span>
                        <select
                          class="sl-select"
                          :value="rule.operator"
                          :data-test="`experiment-guardrail-operator-${index}`"
                          @change="
                            setGuardrailOperator(
                              index,
                              ($event.target as HTMLSelectElement).value,
                            )
                          "
                        >
                          <option v-for="operator in GUARDRAIL_OPERATORS" :key="operator" :value="operator">
                            {{ t(`ux.experiments.metrics.operators.${operator}`) }}
                          </option>
                        </select>
                      </label>
                      <label v-if="rule.operator !== 'anti_siphoning'" class="sl-field">
                        <span class="sl-field__label">
                          {{ t("ux.experiments.wizard.guardrailThresholdLabel") }}
                        </span>
                        <input
                          class="sl-input mono-text"
                          type="number"
                          step="any"
                          :value="rule.threshold ?? ''"
                          :data-test="`experiment-guardrail-threshold-${index}`"
                          @input="
                            setGuardrailThreshold(
                              index,
                              ($event.target as HTMLInputElement).value,
                            )
                          "
                        />
                      </label>
                      <label class="sl-field">
                        <span class="sl-field__label">
                          {{ t("ux.experiments.wizard.guardrailSeverityLabel") }}
                        </span>
                        <select
                          class="sl-select"
                          :value="rule.severity"
                          :data-test="`experiment-guardrail-severity-${index}`"
                          @change="
                            setGuardrailSeverity(
                              index,
                              ($event.target as HTMLSelectElement).value,
                            )
                          "
                        >
                          <option v-for="severity in GUARDRAIL_SEVERITIES" :key="severity" :value="severity">
                            {{
                              severity === "critical"
                                ? t("ux.experiments.wizard.hardGuardrail")
                                : t("ux.experiments.wizard.softGuardrail")
                            }}
                          </option>
                        </select>
                      </label>
                      <label class="sl-field">
                        <span class="sl-field__label">
                          {{ t("ux.experiments.wizard.guardrailMinSampleLabel") }}
                        </span>
                        <input
                          class="sl-input mono-text"
                          type="number"
                          min="0"
                          :value="rule.min_sample_per_arm"
                          :data-test="`experiment-guardrail-min-sample-${index}`"
                          @input="
                            setGuardrailMinSample(
                              index,
                              ($event.target as HTMLInputElement).value,
                            )
                          "
                        />
                      </label>
                    </div>
                    <div>
                      <AppButton
                        variant="danger"
                        size="sm"
                        :test-id="`experiment-guardrail-remove-${index}`"
                        @click="removeGuardrailRule(index)"
                      >
                        {{ t("ux.experiments.wizard.removeGuardrail") }}
                      </AppButton>
                    </div>
                  </div>
                  <div class="sl-inline experiment-wrap-row experiment-add-guardrail-row">
                    <label class="sl-field">
                      <span class="sl-field__label">
                        {{ t("ux.experiments.wizard.addGuardrailMetricLabel") }}
                      </span>
                      <select
                        v-model="newGuardrailMetricKey"
                        class="sl-select"
                        data-test="experiment-add-guardrail-metric"
                      >
                        <option value="">
                          {{ t("ux.experiments.wizard.addGuardrailPlaceholder") }}
                        </option>
                        <option
                          v-for="metric in addableGuardrailMetrics"
                          :key="metric.metric_key"
                          :value="metric.metric_key"
                        >
                          {{ joinWithSeparator([metric.name, metric.metric_key]) }}
                        </option>
                      </select>
                    </label>
                    <AppButton
                      variant="secondary"
                      size="sm"
                      test-id="experiment-add-guardrail"
                      :disabled="!newGuardrailMetricKey"
                      @click="addGuardrailRule"
                    >
                      {{ t("ux.experiments.wizard.addGuardrail") }}
                    </AppButton>
                  </div>
                </div>
              </template>

              <AdvancedJsonDisclosure
                v-if="metricsAvailable"
                test-id="experiment-legacy-guardrails"
                :title="t('ux.experiments.wizard.legacyGuardrailsTitle')"
              >
                <span class="sl-field__hint">
                  {{ t("ux.experiments.wizard.legacyGuardrailsHint") }}
                </span>
                <div class="sl-form-grid sl-form-grid--two">
                  <AppInput
                    v-model="guardrailZeroResultMax"
                    :label="t('experiments.new.guardrailZeroResultMaxLabel')"
                    :placeholder="t('experiments.new.guardrailZeroResultMaxPlaceholder')"
                    test-id="experiment-guardrail-zero-result-max"
                  />
                  <AppInput
                    v-model="guardrailP95LatencyMaxMs"
                    type="number"
                    :label="t('experiments.new.guardrailP95LatencyMaxLabel')"
                    :placeholder="t('experiments.new.guardrailP95LatencyMaxPlaceholder')"
                    test-id="experiment-guardrail-p95-latency-max"
                  />
                  <AppInput
                    v-model="guardrailCtrDropPct"
                    type="number"
                    :label="t('experiments.new.guardrailCtrDropPctLabel')"
                    :placeholder="t('experiments.new.guardrailPercentPlaceholder')"
                    test-id="experiment-guardrail-ctr-drop-pct"
                  />
                  <AppInput
                    v-model="guardrailErrorRatePct"
                    type="number"
                    :label="t('experiments.new.guardrailErrorRatePctLabel')"
                    :placeholder="t('experiments.new.guardrailPercentPlaceholder')"
                    test-id="experiment-guardrail-error-rate-pct"
                  />
                </div>
              </AdvancedJsonDisclosure>
              <div v-else class="sl-form-grid sl-form-grid--two">
                <AppInput
                  v-model="guardrailZeroResultMax"
                  :label="t('experiments.new.guardrailZeroResultMaxLabel')"
                  :placeholder="t('experiments.new.guardrailZeroResultMaxPlaceholder')"
                  test-id="experiment-guardrail-zero-result-max"
                />
                <AppInput
                  v-model="guardrailP95LatencyMaxMs"
                  type="number"
                  :label="t('experiments.new.guardrailP95LatencyMaxLabel')"
                  :placeholder="t('experiments.new.guardrailP95LatencyMaxPlaceholder')"
                  test-id="experiment-guardrail-p95-latency-max"
                />
                <AppInput
                  v-model="guardrailCtrDropPct"
                  type="number"
                  :label="t('experiments.new.guardrailCtrDropPctLabel')"
                  :placeholder="t('experiments.new.guardrailPercentPlaceholder')"
                  test-id="experiment-guardrail-ctr-drop-pct"
                />
                <AppInput
                  v-model="guardrailErrorRatePct"
                  type="number"
                  :label="t('experiments.new.guardrailErrorRatePctLabel')"
                  :placeholder="t('experiments.new.guardrailPercentPlaceholder')"
                  test-id="experiment-guardrail-error-rate-pct"
                />
              </div>
              <div class="sl-inline experiment-switch-row">
                <AppSwitch
                  v-model="guardrailAutoPause"
                  :label="t('ux.experiments.wizard.autoPauseLabel')"
                  test-id="experiment-guardrail-auto-pause"
                />
              </div>

              <div class="sl-stack experiment-queryset-block">
                <div class="sl-stack experiment-occupancy-heading">
                  <h3 class="experiment-subsection-title">
                    {{ t("ux.experiments.wizard.querySetTitle") }}
                  </h3>
                  <span class="sl-field__hint">{{ t("ux.experiments.wizard.querySetHint") }}</span>
                </div>
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("experimentsNewExtra.querySetImportLabel") }}</span>
                  <select
                    v-model="selectedQuerySetId"
                    class="sl-select"
                    :disabled="querySetImporting"
                    data-test="experiment-query-set-import"
                    @change="importQuerySet"
                  >
                    <option value="">{{ t("experimentsNewExtra.querySetImportPlaceholder") }}</option>
                    <option v-for="set in querySetOptions" :key="set.id" :value="set.id">
                      {{ joinWithSeparator([set.name, `v${set.version} (${set.kind})`]) }}
                    </option>
                  </select>
                </label>
                <AdvancedJsonDisclosure
                  test-id="experiment-query-set-advanced"
                  :title="t('experiments.new.querySetAdvancedSummary')"
                >
                  <label class="sl-field">
                    <span class="sl-field__label">{{ t("experiments.new.querySetLabel") }}</span>
                    <textarea
                      v-model="querySetText"
                      class="sl-textarea"
                      :placeholder="t('experiments.new.querySetPlaceholder')"
                      data-test="experiment-query-set"
                    />
                    <span v-if="!parsedQuerySet.ok" class="sl-form-error">
                      {{ t("experiments.new.querySetInvalid") }}
                    </span>
                  </label>
                </AdvancedJsonDisclosure>
                <div v-if="queryTags.length > 0" class="sl-inline experiment-query-tags">
                  <span class="sl-field__label">{{ t("experiments.new.querySetTags") }}:</span>
                  <StatusBadge v-for="tag in queryTags" :key="tag" :label="tag" tone="info" />
                </div>
              </div>
            </FormSection>

            <div class="sl-surface-muted sl-stack" data-test="experiment-summary">
              <h3 class="experiment-subsection-title">{{ t("loop.experimentSummary.title") }}</h3>
              <div class="sl-form-grid sl-form-grid--two">
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("loop.experimentSummary.nameLabel") }}</span>
                  <span>{{ name.trim() || t("loop.experimentSummary.unnamed") }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("loop.experimentSummary.layerLabel") }}</span>
                  <span>{{ selectedLayerName }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("loop.experimentSummary.rangeLabel") }}</span>
                  <span>{{ rangeStart }} - {{ rangeEnd }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("loop.experimentSummary.guardrailLabel") }}</span>
                  <span>{{ guardrailZeroResultMax.trim() || t("loop.experimentSummary.unset") }}</span>
                </div>
                <div class="sl-field">
                  <span class="sl-field__label">{{ t("loop.experimentSummary.variantsLabel") }}</span>
                  <span>{{ variants.length }}</span>
                </div>
              </div>
              <p
                v-if="!liveValidation.ok"
                class="sl-form-error"
                role="alert"
                data-test="experiment-summary-validation"
              >
                {{ liveValidation.message }}
              </p>
            </div>
          </div>
        </section>

        <p v-if="createError" class="sl-form-error" role="alert" data-test="experiment-create-error">
          {{ createError }}
        </p>

        <div v-if="mode === 'manual'" class="sl-inline experiment-wizard-actions">
          <AppButton
            variant="secondary"
            test-id="experiment-dialog-cancel"
            @click="dialogVisible = false"
          >
            {{ t("common.cancel") }}
          </AppButton>
          <span class="experiment-wizard-actions__spacer" aria-hidden="true" />
          <AppButton
            v-show="activeStep > 1"
            variant="secondary"
            test-id="experiment-wizard-prev"
            @click="prevStep"
          >
            {{ t("ux.experiments.wizard.prevAction") }}
          </AppButton>
          <AppButton
            v-show="activeStep < 3"
            variant="primary"
            test-id="experiment-wizard-next"
            @click="nextStep"
          >
            {{ t("ux.experiments.wizard.nextAction") }}
          </AppButton>
          <AppButton
            v-show="activeStep === 3"
            variant="primary"
            :loading="creating"
            test-id="experiment-create-button"
            @click="createExperiment"
          >
            {{
              creating
                ? t("ux.experiments.wizard.creating")
                : t("ux.experiments.wizard.createAction")
            }}
          </AppButton>
        </div>
        <div v-else class="sl-inline experiment-wizard-actions">
          <AppButton
            variant="secondary"
            test-id="experiment-dialog-cancel"
            @click="dialogVisible = false"
          >
            {{ t("common.cancel") }}
          </AppButton>
        </div>
      </div>
    </ElDialog>
</template>

<style scoped>
.experiment-new-dialog__body {
  max-height: 74vh;
  overflow-y: auto;
  padding-right: 2px;
}

.experiment-new-dialog__modes {
  align-self: flex-start;
}

.experiment-tooltip-trigger {
  display: inline-flex;
}

.experiment-section-head-row {
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
}

.experiment-subsection-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--text);
}

.experiment-occupancy-heading {
  gap: 4px;
}

.experiment-wrap-row {
  flex-wrap: wrap;
}

.experiment-occupancy-badges,
.experiment-query-tags {
  flex-wrap: wrap;
  gap: 12px;
}

.experiment-plan-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-muted);
}

.experiment-wizard-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.experiment-wizard-step {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  background: var(--surface);
  color: var(--text-muted);
  font-family: var(--font-display);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--motion), border-color var(--motion), color var(--motion);
}

.experiment-wizard-step:hover {
  color: var(--text);
}

.experiment-wizard-step.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--text);
  font-weight: 600;
}

.experiment-wizard-step.is-done {
  color: var(--text);
}

.experiment-wizard-step__index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--surface-muted);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
}

.experiment-wizard-step.is-active .experiment-wizard-step__index {
  background: var(--accent);
  color: var(--on-accent, #ffffff);
}

.experiment-wizard-progress {
  margin-top: -6px;
}

.experiment-control-toggle {
  gap: 8px;
  align-items: center;
  font-size: 13px;
  color: var(--text);
}

.experiment-switch-row {
  padding: 2px 0;
}

.experiment-queryset-block {
  border-top: 1px solid var(--line);
  padding-top: 14px;
}

.experiment-variant-pipeline {
  gap: 8px;
}

.experiment-variant-tunable-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr)) auto;
  align-items: end;
  gap: var(--space-3);
}

.experiment-wizard-actions {
  justify-content: flex-end;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  border-top: 1px solid var(--line);
  padding-top: 14px;
}

.experiment-wizard-actions__spacer {
  flex: 1 1 auto;
}

.experiment-occupancy-bar {
  display: flex;
  width: 100%;
  height: 14px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--line);
}

.experiment-occupancy-bar__segment {
  display: block;
  height: 100%;
}

.experiment-occupancy-bar__segment--occupied {
  background: var(--warning, #f59e0b);
}

.experiment-occupancy-bar__segment--free {
  background: var(--success, #10b981);
}
</style>
