<script setup lang="ts">
import { ElMessage } from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import {
  ApiError,
  casesApi,
  experimentsApi,
  platformApi,
  rulesApi,
  type CaseCluster,
  type EligibleOptionsResponse,
  type ExperimentAnalysisParams,
  type ExperimentLayer,
  type ExperimentLayerOccupancy,
  type ExperimentPlanResult,
  type QuerySet,
  type QuerySetDetailResponse,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import { useTenantStore } from "../../stores/tenant";
import AdvancedJsonDisclosure from "../../ui-kit/AdvancedJsonDisclosure.vue";
import AppButton from "../../ui-kit/AppButton.vue";
import AppInput from "../../ui-kit/AppInput.vue";
import AiInsightCard from "../../ui-kit/AiInsightCard.vue";
import FormSection from "../../ui-kit/FormSection.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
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
  algorithmParams: string;
  pipelineProfile: string;
  pipelineTunables: VariantTunableDraft[];
}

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
  const structured =
    String(variant.pipelineProfile ?? "").trim() !== "" || variant.pipelineTunables.length > 0;
  if (!structured) {
    return { ok: true, value: Object.keys(value).length > 0 ? value : null };
  }
  const existingPipeline = isPlainRecord(value.pipeline) ? { ...value.pipeline } : {};
  const pipeline: Record<string, unknown> = { ...existingPipeline };
  if (String(variant.pipelineProfile ?? "").trim()) {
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

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();
const tenantStore = useTenantStore();

const ASSIGNMENT_UNITS = ["user", "session", "query", "request"] as const;

const routeProjectId =
  typeof route.query.project_id === "string" ? route.query.project_id : "";
const routeRulesetVersion =
  typeof route.query.ruleset_version === "string" ? route.query.ruleset_version : "";
const routeClusterId =
  typeof route.query.cluster_id === "string" ? route.query.cluster_id : "";
const routeQuerySetId =
  typeof route.query.query_set_id === "string" ? route.query.query_set_id.trim() : "";
const routeAutopilotRunId =
  typeof route.query.autopilot_run_id === "string" ? route.query.autopilot_run_id : "";
const routePipelineProfile =
  typeof route.query.pipeline_profile === "string" ? route.query.pipeline_profile : "";
const routePipelineVersion =
  typeof route.query.pipeline_version === "string" ? route.query.pipeline_version : "";
const routePipelineSelection =
  routePipelineProfile && routePipelineVersion
    ? `${routePipelineProfile}::${routePipelineVersion}`
    : "";
const projectOverride = ref(routeProjectId);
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
const rulesetVersion = ref(routeRulesetVersion);
const primaryMetric = ref("");
const planResult = ref<ExperimentPlanResult | null>(null);
const planning = ref(false);
const planError = ref("");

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
const querySetId = ref(routeQuerySetId);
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
    algorithmParams: "",
    pipelineProfile: "",
    pipelineTunables: [],
  },
  {
    variant_key: "treatment",
    name: t("experiments.new.defaultTreatmentName"),
    weight: "50",
    is_control: false,
    ruleset_version: routeRulesetVersion,
    algorithmParams: "",
    pipelineProfile: routePipelineSelection,
    pipelineTunables: [],
  },
]);
const creating = ref(false);
const createError = ref("");
const querySets = ref<QuerySet[]>([]);
const selectedQuerySetId = ref(routeQuerySetId);
const querySetImporting = ref(false);
const eligibleOptions = ref<EligibleOptionsResponse>({ pipelines: [], rulesets: [] });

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
  if (routePipelineProfile && routePipelineVersion) {
    const pre = `${routePipelineProfile}::${routePipelineVersion}`;
    if (!options.some((o) => o.value === pre)) {
      options.push({ value: pre, label: `${routePipelineProfile} (${routePipelineVersion})` });
    }
  }
  return options;
});

const eligibleRulesetOptions = computed(() => {
  const options = eligibleOptions.value.rulesets.map((entry) => ({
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
  if (routeRulesetVersion && !options.some((o) => o.value === routeRulesetVersion)) {
    options.push({ value: routeRulesetVersion, label: routeRulesetVersion });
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
  planError.value = "";
  const trimmedGoal = goal.value.trim();
  if (!trimmedGoal) {
    planError.value = t("experiments.new.goalRequired");
    return;
  }
  planning.value = true;
  try {
    const body: { goal: string; ruleset_version?: string; primary_metric_id?: string } = {
      goal: trimmedGoal,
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
      (!variant.is_control && routeRulesetVersion ? routeRulesetVersion : ""),
    algorithmParams: "",
    pipelineProfile:
      !variant.is_control && index > 0
        ? routePipelineSelection
        : "",
    pipelineTunables: [],
  }));
  analysisParams.value = {
    ...draft.analysis,
    primary_metric_id: draft.primary_metric_id ?? (primaryMetric.value.trim() || null),
  };
  if (!layerId.value && layersState.data.value.length > 0) {
    layerId.value = layersState.data.value[0]!.id;
  }
  if (!rulesetVersion.value) {
    const treatment = draft.variants.find((variant) => variant.ruleset_version);
    if (treatment?.ruleset_version) rulesetVersion.value = treatment.ruleset_version;
  }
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
      ...(routeClusterId ? { cluster_ids: [routeClusterId] } : {}),
      ...(analysisParams.value ? { analysis_params: analysisParams.value } : {}),
      ...(parsedQuerySet.value.value !== null ? { query_set: parsedQuerySet.value.value } : {}),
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
    if (routeAutopilotRunId && created?.id) {
      try {
        await rulesApi.linkAutopilotExperiment(routeAutopilotRunId, {
          experiment_id: created.id,
          ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
        });
      } catch {
        // Linking is best-effort; experiment creation has already succeeded.
      }
    }
    await router.push("/experiments/list");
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
  if (!routeQuerySetId) return;
  selectedQuerySetId.value = routeQuerySetId;
  querySetId.value = routeQuerySetId;
  try {
    const detail = await platformApi.getQuerySet(routeQuerySetId);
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
    loadedQuerySetName.value = routeQuerySetId;
    querySetMeta.value = {
      id: routeQuerySetId,
      name: routeQuerySetId,
      version: 0,
      itemCount: queryTags.value.length,
    };
  }
}

async function loadClusterContext() {
  if (!routeClusterId) return;
  if (!tenantStore.isModuleEnabled("cases")) return;
  try {
    const cluster = await casesApi.getCluster(routeClusterId);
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
  () => layersState.data.value.find((layer) => layer.id === layerId.value)?.name ?? t("loop.experimentSummary.unselected"),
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
    void (async () => {
      await layersState.run();
      autoSelectSoleLayer();
      await Promise.all([loadQuerySets(), loadEligibleOptions()]);
    })();
  },
);

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  if (routeProjectId) {
    const match = projectStore.projects.find(
      (project) => project.id === routeProjectId || project.slug === routeProjectId,
    );
    projectOverride.value = match ? match.id : routeProjectId;
    if (match && projectStore.activeProjectId !== match.id) {
      skipNextProjectWatch = true;
      projectStore.setActiveProject(match.id);
    }
  }
  if (!contextBootstrapped) {
    contextBootstrapped = true;
    if (rulesetVersion.value.trim() && variants.value[1] && !variants.value[1]!.ruleset_version) {
      variants.value[1]!.ruleset_version = rulesetVersion.value.trim();
    }
    if (routePipelineSelection && variants.value[1] && !variants.value[1]!.pipelineProfile) {
      variants.value[1]!.pipelineProfile = routePipelineSelection;
    }
  }
  initializing = false;
  await Promise.all([
    layersState.run(),
    loadQuerySets(),
    loadEligibleOptions(),
    loadRouteQuerySet(),
    loadClusterContext(),
  ]);
  autoSelectSoleLayer();
  if (layerId.value) await loadOccupancy();
});
</script>

<template>
  <div class="sl-stack" data-test="experiments-new-page">
    <PageHeader
      :eyebrow="t('experiments.new.eyebrow')"
      :title="t('experiments.new.title')"
      :subtitle="t('experiments.new.subtitle')"
    />

    <div class="sl-workspace">
      <div class="sl-workspace__main">
    <section v-if="routeClusterId" class="sl-card sl-stack" data-test="experiment-cluster-context">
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
      class="sl-card sl-stack"
      data-test="experiment-query-set"
    >
      <h2 class="sl-card__title">{{ t("experiments.new.querySetTitle") }}</h2>
      <p class="sl-card__description">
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
      <div v-if="queryTags.length > 0" class="sl-toolbar">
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

    <section class="sl-card sl-stack">
      <h2 class="sl-card__title">{{ t("experiments.new.planPlannerTitle") }}</h2>
      <p class="sl-card__description">{{ t("experiments.new.hint") }}</p>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("experiments.new.goalLabel") }}</span>
        <textarea
          v-model="goal"
          class="sl-textarea"
          :placeholder="t('experiments.new.goalPlaceholder')"
          data-test="experiment-goal"
        />
      </label>
      <div class="sl-form-grid">
        <AppInput
          v-model="rulesetVersion"
          :label="t('experiments.new.rulesetVersionLabel')"
          :placeholder="t('experiments.new.rulesetVersionPlaceholder')"
          test-id="experiment-ruleset-version"
        />
        <AppInput
          v-model="primaryMetric"
          :label="t('experiments.new.primaryMetricLabel')"
          :placeholder="t('experiments.new.primaryMetricPlaceholder')"
          test-id="experiment-primary-metric"
        />
      </div>
      <div class="sl-inline">
        <AppButton
          variant="secondary"
          :loading="planning"
          test-id="experiment-plan-button"
          @click="generatePlan"
        >
          {{ planning ? t("experiments.new.planning") : t("experiments.new.planAction") }}
        </AppButton>
      </div>
      <p v-if="planError" class="sl-form-error" role="alert" data-test="experiment-plan-error">
        {{ planError }}
      </p>
      <div v-if="planResult && plan" class="sl-stack" data-test="experiment-plan-result">
        <AiInsightCard
          :title="t('experiments.new.planTitle')"
          :summary="plan.hypothesis"
          :degradation-patterns="plan.risks"
          :recommended-actions="plan.rationale"
          :source="planResult.source"
        >
          <div class="sl-form-grid">
            <div class="sl-field">
              <span class="sl-field__label">{{ t("experiments.new.planSource") }}</span>
              <div class="sl-inline">
                <StatusBadge
                  :label="joinWithSeparator([planResult.source, planSourceLabel(planResult.source)])"
                  :tone="planSourceTone(planResult.source)"
                />
              </div>
            </div>
            <div class="sl-field">
              <span class="sl-field__label">{{ t("experiments.new.planHypothesis") }}</span>
              <span>{{ plan.hypothesis }}</span>
            </div>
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
              <span>{{ plan.guardrail_metric_ids.length ? plan.guardrail_metric_ids.join(", ") : t("experiments.new.planNotSet") }}</span>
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
        </AiInsightCard>
        <div class="sl-inline">
          <AppButton
            variant="primary"
            test-id="experiment-apply-plan"
            @click="applyPlan"
          >
            {{ t("experiments.new.applyPlanAction") }}
          </AppButton>
        </div>
      </div>
    </section>

    <section class="sl-card sl-stack" data-test="experiment-form-card">
      <FormSection
        :title="t('uxStandards.experiments.sections.basicTitle')"
        :description="t('uxStandards.experiments.sections.basicDesc')"
        step="1"
        test-id="experiment-section-basic"
      >
        <div class="sl-form-grid sl-form-grid--two">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("experiments.new.layerLabel") }}</span>
            <select v-model="layerId" class="sl-select" data-test="experiment-layer">
              <option value="">{{ t("experiments.new.layerPlaceholder") }}</option>
              <option v-for="layer in layersState.data.value" :key="layer.id" :value="layer.id">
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
          <AppInput
            v-model="name"
            :label="t('experiments.new.nameLabel')"
            :placeholder="t('experiments.new.namePlaceholder')"
            test-id="experiment-name"
          />
          <label class="sl-field sl-form-field--full">
            <span class="sl-field__label">{{ t("experiments.new.descriptionLabel") }}</span>
            <textarea
              v-model="description"
              class="sl-textarea"
              :placeholder="t('experiments.new.descriptionPlaceholder')"
              data-test="experiment-description"
            />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("experiments.new.assignmentUnitLabel") }}</span>
            <select v-model="assignmentUnit" class="sl-select" data-test="experiment-assignment-unit">
              <option v-for="unit in ASSIGNMENT_UNITS" :key="unit" :value="unit">
                {{ unitLabel(unit) }} ({{ unit }})
              </option>
            </select>
          </label>
        </div>
      </FormSection>

      <FormSection
        :title="t('uxStandards.experiments.sections.trafficTitle')"
        :description="t('uxStandards.experiments.sections.trafficDesc')"
        step="2"
        test-id="experiment-section-traffic"
      >
        <section
          v-if="layerId"
          class="sl-surface-muted sl-stack"
          data-test="experiment-occupancy"
        >
          <div class="sl-inline experiment-section-head-row">
            <div class="sl-stack experiment-occupancy-heading">
              <h3 class="experiment-subsection-title">{{ t("experiments.new.occupancyTitle") }}</h3>
              <span class="sl-field__hint">{{ t("experiments.new.occupancyHint") }}</span>
            </div>
            <AppButton
              variant="secondary"
              size="sm"
              test-id="experiment-auto-allocate"
              :disabled="!occupancy || occupancyLoading"
              @click="autoAllocateTraffic"
            >
              {{ t("experiments.new.autoAllocateAction") }}
            </AppButton>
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

      <FormSection
        :title="t('uxStandards.experiments.sections.variantsTitle')"
        :description="t('uxStandards.experiments.sections.variantsDesc')"
        step="3"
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
            class="sl-surface-muted sl-stack"
            :data-test="`experiment-variant-row-${index}`"
          >
            <div class="sl-form-grid">
              <label class="sl-field">
                <span class="sl-field__label">{{ t("experiments.new.variantKeyLabel") }}</span>
                <input
                  v-model="variant.variant_key"
                  class="sl-input"
                  :data-test="`experiment-variant-key-${index}`"
                />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("experiments.new.variantNameLabel") }}</span>
                <input
                  v-model="variant.name"
                  class="sl-input"
                  :data-test="`experiment-variant-name-${index}`"
                />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("experiments.new.variantWeightLabel") }}</span>
                <input
                  v-model="variant.weight"
                  class="sl-input"
                  type="number"
                  :data-test="`experiment-variant-weight-${index}`"
                />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("experiments.new.variantRulesetLabel") }}</span>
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
              <label class="sl-inline">
                <input
                  type="radio"
                  name="experiment-control-variant"
                  :checked="variant.is_control"
                  :data-test="`experiment-variant-control-${index}`"
                  @change="setControl(index)"
                />
                <span>{{ t("experiments.new.variantControlLabel") }}</span>
              </label>
            </div>
            <AdvancedJsonDisclosure
              :test-id="`experiment-variant-advanced-${index}`"
              :title="t('experiments.new.variantAdvancedSummary')"
            >
              <label class="sl-field">
                <span class="sl-field__label">{{ t("p2.experimentNew.algorithmParamsLabel") }}</span>
                <textarea
                  v-model="variant.algorithmParams"
                  class="sl-textarea"
                  rows="2"
                  :placeholder="t('p2.experimentNew.algorithmParamsPlaceholder')"
                  :data-test="`experiment-variant-algorithm-params-${index}`"
                />
              </label>
            </AdvancedJsonDisclosure>
            <div
              class="sl-stack experiment-variant-pipeline"
              :data-test="`experiment-variant-pipeline-${index}`"
            >
              <div class="sl-inline experiment-section-head-row">
                <span class="sl-field__label">{{ t("experiments.new.pipelineBindingTitle") }}</span>
                <AppButton
                  variant="secondary"
                  size="sm"
                  :test-id="`experiment-variant-add-tunable-${index}`"
                  @click="addTunableRow(variant)"
                >
                  {{ t("experiments.new.addTunableAction") }}
                </AppButton>
              </div>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("experiments.new.pipelineProfileLabel") }}</span>
                <select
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
                <span class="sl-field__hint">{{ t("rules.ia.expEligibleHint") }}</span>
              </label>
              <p v-if="variant.pipelineTunables.length === 0" class="sl-field__hint">
                {{ t("experiments.new.pipelineTunablesEmpty") }}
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
                  {{ t("experiments.new.removeTunableAction") }}
                </AppButton>
              </div>
            </div>
            <div class="sl-inline">
              <AppButton
                variant="danger"
                size="sm"
                :test-id="`experiment-variant-remove-${index}`"
                @click="removeVariant(index)"
              >
                {{ t("experiments.new.removeVariantAction") }}
              </AppButton>
            </div>
          </div>
        </div>
      </FormSection>

      <FormSection
        :title="t('uxStandards.experiments.sections.guardrailsTitle')"
        :description="t('uxStandards.experiments.sections.guardrailsDesc')"
        step="4"
        test-id="experiment-section-guardrails"
      >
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
          <label class="sl-inline sl-form-field--full">
            <input
              v-model="guardrailAutoPause"
              type="checkbox"
              data-test="experiment-guardrail-auto-pause"
            />
            <span>{{ t("experiments.new.guardrailAutoPauseLabel") }}</span>
          </label>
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
      </FormSection>

      <p v-if="createError" class="sl-form-error" role="alert" data-test="experiment-create-error">
        {{ createError }}
      </p>
      <div class="sl-inline">
        <AppButton
          variant="primary"
          :loading="creating"
          test-id="experiment-create-button"
          @click="createExperiment"
        >
          {{ creating ? t("experiments.new.creating") : t("experiments.new.createAction") }}
        </AppButton>
      </div>
    </section>
      </div>

      <aside class="sl-workspace__rail">
        <section class="sl-card sl-stack" data-test="experiment-summary-rail">
          <div class="sl-section-head">
            <h2 class="sl-section-head__title">{{ t("loop.experimentSummary.title") }}</h2>
          </div>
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
          <p
            v-if="!liveValidation.ok"
            class="sl-form-error"
            data-test="experiment-summary-validation"
          >
            {{ liveValidation.message }}
          </p>
          <AppButton
            variant="primary"
            :loading="creating"
            test-id="experiment-summary-create-button"
            @click="createExperiment"
          >
            {{ creating ? t("experiments.new.creating") : t("experiments.new.createAction") }}
          </AppButton>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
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

.experiment-variant-pipeline {
  gap: 8px;
}

.experiment-variant-tunable-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr)) auto;
  align-items: end;
  gap: var(--space-3);
}

.experiment-occupancy-bar {
  display: flex;
  width: 100%;
  height: 14px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--surface-muted);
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
