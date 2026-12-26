<script setup lang="ts">
import { ElDialog, ElMessage, ElTable, ElTableColumn, ElSelect, ElOption } from "element-plus";;
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  ApiError,
  experimentsApi,
  type ExperimentGuardrailOperator,
  type ExperimentGuardrailRule,
  type ExperimentGuardrailSeverity,
  type ExperimentMetric,
  type ExperimentMetricCategory,
  type ExperimentMetricDirection,
  type ExperimentMetricStatType,
  type ExperimentMetricTemplate,
  type ExperimentMetricUnitScope,
  type ExperimentMetricValueFormat,
  type CustomMetricDefinition,
  type CustomMetricFilter,
} from "../../api/client";
import ExperimentsCenterTabs from "../../components/experiments/ExperimentsCenterTabs.vue";
import { useProjectStore } from "../../stores/project";
import AppButton from "../../ui-kit/AppButton.vue";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import FormSection from "../../ui-kit/FormSection.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";

const { t } = useI18n();
const projectStore = useProjectStore();

const metrics = ref<ExperimentMetric[]>([]);
const templates = ref<ExperimentMetricTemplate[]>([]);
const loading = ref(false);
const loadError = ref("");

const CATEGORIES: ExperimentMetricCategory[] = [
  "north_star",
  "quality",
  "performance",
  "cost",
  "business",
];
const STAT_TYPES: ExperimentMetricStatType[] = ["proportion", "mean", "percentile"];
const UNIT_SCOPES: ExperimentMetricUnitScope[] = ["exposure", "session", "unit"];
const DIRECTIONS: ExperimentMetricDirection[] = [
  "higher_is_better",
  "lower_is_better",
  "neutral",
];
const VALUE_FORMATS: ExperimentMetricValueFormat[] = [
  "percent",
  "number",
  "currency_usd",
  "currency_cny",
  "ms",
  "score",
];
const EVENT_NAMES = [
  "search",
  "click",
  "conversion",
  "custom",
  "zero_result",
  "error",
  "impression",
  "feedback",
  "ai_answer_impression",
  "ai_answer_citation_click",
  "ai_answer_feedback",
];
const AGGREGATIONS = [
  "count",
  "distinct_unit",
  "distinct_session",
  "sum",
  "avg",
  "p95",
  "p99",
] as const;
const DENOMINATOR_MODES = [
  "exposures",
  "sessions",
  "units",
  "event_count",
] as const;
const FILTER_OPS = ["eq", "neq", "gt", "gte", "lt", "lte", "in", "exists"] as const;
const OPERATORS: ExperimentGuardrailOperator[] = [
  "max",
  "min",
  "relative_drop_max",
  "relative_rise_max",
  "anti_siphoning",
];
const SEVERITIES: ExperimentGuardrailSeverity[] = ["critical", "warning"];

const coreMetrics = computed(() =>
  metrics.value.filter(
    (metric) => metric.source_kind === "builtin" && metric.capability_scope === "core_search",
  ),
);
const aiMetrics = computed(() =>
  metrics.value.filter(
    (metric) => metric.source_kind === "builtin" && metric.capability_scope === "ai_answer",
  ),
);
const customMetrics = computed(() =>
  metrics.value.filter((metric) => metric.source_kind === "custom"),
);
const showAiSection = computed(
  () => projectStore.isSearchAiAnswerEnabled && aiMetrics.value.length > 0,
);

async function loadMetrics() {
  loading.value = true;
  loadError.value = "";
  const query = projectStore.activeProjectId
    ? { project_id: projectStore.activeProjectId }
    : {};
  try {
    const [metricItems, templateItems] = await Promise.all([
      experimentsApi.listMetrics(query),
      experimentsApi.getMetricTemplates(query).catch(() => []),
    ]);
    metrics.value = metricItems;
    templates.value = templateItems;
  } catch {
    loadError.value = t("ux.experiments.metrics.loadFailed");
  } finally {
    loading.value = false;
  }
}

function categoryLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `ux.experiments.metrics.categories.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function statTypeLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `ux.experiments.metrics.statTypes.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function unitScopeLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `ux.experiments.metrics.unitScopes.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function directionLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `ux.experiments.metrics.directions.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function operatorLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `ux.experiments.metrics.operators.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function severityLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const key = `ux.experiments.metrics.severities.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function formatRuleThreshold(operator: string, threshold: number | null): string {
  if (threshold === null) return "—";
  if (operator === "relative_drop_max" || operator === "relative_rise_max") {
    return `${Number((threshold * 100).toFixed(2))}%`;
  }
  return String(threshold);
}

function guardrailSummary(metric: ExperimentMetric): string {
  if (!metric.is_default_guardrail || !metric.default_guardrail_config) {
    return t("ux.experiments.metrics.guardrailUnset");
  }
  const rule = metric.default_guardrail_config;
  const operator = operatorLabel(rule.operator);
  const severity = severityLabel(rule.severity);
  if (rule.threshold === null) {
    return t("ux.experiments.metrics.guardrailSummaryNoThreshold", {
      operator,
      severity,
      minSample: rule.min_sample_per_arm,
    });
  }
  return t("ux.experiments.metrics.guardrailSummary", {
    operator,
    threshold: formatRuleThreshold(rule.operator, rule.threshold),
    severity,
    minSample: rule.min_sample_per_arm,
  });
}

/* ------------------------------------------------------------------ */
/* Default guardrail dialog                                            */
/* ------------------------------------------------------------------ */

const guardrailVisible = ref(false);
const guardrailTarget = ref<ExperimentMetric | null>(null);
const guardrailSaving = ref(false);
const guardrailError = ref("");
const guardrailForm = reactive({
  enabled: false,
  operator: "max" as ExperimentGuardrailOperator,
  threshold: "",
  severity: "critical" as ExperimentGuardrailSeverity,
  minSample: "50",
});

function openGuardrailDialog(metric: ExperimentMetric) {
  guardrailTarget.value = metric;
  const rule = metric.default_guardrail_config;
  guardrailForm.enabled = metric.is_default_guardrail;
  guardrailForm.operator = rule?.operator ?? "max";
  guardrailForm.threshold =
    rule?.threshold !== null && rule?.threshold !== undefined ? String(rule.threshold) : "";
  guardrailForm.severity = rule?.severity ?? "critical";
  guardrailForm.minSample = String(rule?.min_sample_per_arm ?? 50);
  guardrailError.value = "";
  guardrailVisible.value = true;
}

async function saveGuardrailConfig() {
  const target = guardrailTarget.value;
  if (!target) return;
  guardrailError.value = "";
  let threshold: number | null = null;
  if (guardrailForm.enabled && guardrailForm.operator !== "anti_siphoning") {
    const parsed = Number(guardrailForm.threshold);
    if (guardrailForm.threshold.trim() === "" || !Number.isFinite(parsed)) {
      guardrailError.value = t("ux.experiments.metrics.guardrailDialog.thresholdRequired");
      return;
    }
    if (
      (guardrailForm.operator === "relative_drop_max" ||
        guardrailForm.operator === "relative_rise_max") &&
      !(parsed > 0 && parsed < 1)
    ) {
      guardrailError.value = t("ux.experiments.metrics.guardrailDialog.thresholdRequired");
      return;
    }
    threshold = parsed;
  }
  const minSample = Number(guardrailForm.minSample);
  if (
    guardrailForm.minSample.trim() === "" ||
    !Number.isInteger(minSample) ||
    minSample < 0
  ) {
    guardrailError.value = t("ux.experiments.metrics.guardrailDialog.minSampleInvalid");
    return;
  }
  const config: ExperimentGuardrailRule = {
    metric_key: target.metric_key,
    operator: guardrailForm.operator,
    threshold,
    severity: guardrailForm.severity,
    min_sample_per_arm: minSample,
  };
  guardrailSaving.value = true;
  try {
    const updated = await experimentsApi.updateMetric(target.id, {
      is_default_guardrail: guardrailForm.enabled,
      default_guardrail_config: guardrailForm.enabled ? config : null,
    });
    metrics.value = metrics.value.map((metric) =>
      metric.id === updated.id ? { ...metric, ...updated } : metric,
    );
    guardrailVisible.value = false;
    ElMessage.success(t("ux.experiments.metrics.guardrailDialog.saved"));
    await loadMetrics();
  } catch (error) {
    guardrailError.value =
      error instanceof ApiError && error.code === "invalid_guardrail"
        ? error.message
        : t("ux.experiments.metrics.guardrailDialog.saveFailed");
  } finally {
    guardrailSaving.value = false;
  }
}

/* ------------------------------------------------------------------ */
/* Create / edit custom metric dialog                                  */
/* ------------------------------------------------------------------ */

interface FilterDraft {
  field: string;
  op: string;
  value: string;
}

const metricDialogVisible = ref(false);
const editingMetric = ref<ExperimentMetric | null>(null);
const savingMetric = ref(false);
const metricFormError = ref("");
const metricKeyTouched = ref(false);
const metricForm = reactive({
  name: "",
  metric_key: "",
  description: "",
  category: "quality" as ExperimentMetricCategory,
  stat_type: "proportion" as ExperimentMetricStatType,
  unit_scope: "exposure" as ExperimentMetricUnitScope,
  direction: "higher_is_better" as ExperimentMetricDirection,
  value_format: "percent" as ExperimentMetricValueFormat,
  numerator_event: "click",
  numerator_custom_event_name: "",
  aggregation: "count" as (typeof AGGREGATIONS)[number],
  value_field: "",
  denominator_mode: "exposures" as (typeof DENOMINATOR_MODES)[number],
  denominator_event: "",
  winsorize_percentile: "",
  filters: [] as FilterDraft[],
  guardrail_enabled: false,
  guardrail_operator: "max" as ExperimentGuardrailOperator,
  guardrail_threshold: "",
  guardrail_severity: "critical" as ExperimentGuardrailSeverity,
  guardrail_min_sample: "50",
});

const editingTitle = computed(() =>
  editingMetric.value
    ? t("ux.experiments.metrics.dialog.editTitle")
    : t("ux.experiments.metrics.dialog.createTitle"),
);

function resetMetricForm() {
  metricForm.name = "";
  metricForm.metric_key = "";
  metricForm.description = "";
  metricForm.category = "quality";
  metricForm.stat_type = "proportion";
  metricForm.unit_scope = "exposure";
  metricForm.direction = "higher_is_better";
  metricForm.value_format = "percent";
  metricForm.numerator_event = "click";
  metricForm.numerator_custom_event_name = "";
  metricForm.aggregation = "count";
  metricForm.value_field = "";
  metricForm.denominator_mode = "exposures";
  metricForm.denominator_event = "";
  metricForm.winsorize_percentile = "";
  metricForm.filters = [];
  metricForm.guardrail_enabled = false;
  metricForm.guardrail_operator = "max";
  metricForm.guardrail_threshold = "";
  metricForm.guardrail_severity = "critical";
  metricForm.guardrail_min_sample = "50";
  metricFormError.value = "";
  metricKeyTouched.value = false;
}

function slugifyMetricKey(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .replace(/_+/gu, "_");
  if (!slug) return "";
  return /^[a-z]/u.test(slug) ? slug.slice(0, 64) : `metric_${slug}`.slice(0, 64);
}

watch(
  () => metricForm.name,
  (next) => {
    if (editingMetric.value || metricKeyTouched.value) return;
    metricForm.metric_key = slugifyMetricKey(next);
  },
);

function openCreateDialog(preset: "blank" | "top3" | "cart" = "blank") {
  editingMetric.value = null;
  resetMetricForm();
  if (preset === "top3") {
    metricForm.name = t("ux.experiments.metrics.templateTop3");
    metricForm.metric_key = "top3_ctr";
    metricKeyTouched.value = true;
    metricForm.description = t("ux.experiments.metrics.templateTop3Desc");
    metricForm.category = "quality";
    metricForm.stat_type = "proportion";
    metricForm.unit_scope = "exposure";
    metricForm.direction = "higher_is_better";
    metricForm.value_format = "percent";
    metricForm.numerator_event = "click";
    metricForm.aggregation = "count";
    metricForm.denominator_mode = "exposures";
    metricForm.filters = [{ field: "rank", op: "lte", value: "3" }];
    metricForm.guardrail_threshold = "0.05";
  } else if (preset === "cart") {
    metricForm.name = t("ux.experiments.metrics.templateCart");
    metricForm.metric_key = "add_to_cart_rate";
    metricKeyTouched.value = true;
    metricForm.description = t("ux.experiments.metrics.templateCartDesc");
    metricForm.category = "business";
    metricForm.stat_type = "proportion";
    metricForm.unit_scope = "unit";
    metricForm.direction = "higher_is_better";
    metricForm.value_format = "percent";
    metricForm.numerator_event = "custom";
    metricForm.numerator_custom_event_name = "add_to_cart";
    metricForm.aggregation = "distinct_unit";
    metricForm.denominator_mode = "units";
    metricForm.filters = [];
    metricForm.guardrail_threshold = "0.05";
  }
  metricDialogVisible.value = true;
}

function openEditDialog(metric: ExperimentMetric) {
  editingMetric.value = metric;
  resetMetricForm();
  metricKeyTouched.value = true;
  metricForm.name = metric.name;
  metricForm.metric_key = metric.metric_key;
  metricForm.description = metric.description ?? "";
  metricForm.category = metric.category;
  metricForm.stat_type =
    metric.stat_type === "composite" ? "proportion" : metric.stat_type;
  metricForm.unit_scope = metric.unit_scope;
  metricForm.direction = metric.direction;
  metricForm.value_format = metric.value_format;
  const definition = metric.definition as unknown as Partial<CustomMetricDefinition>;
  if (definition && typeof definition === "object") {
    metricForm.numerator_event = definition.numerator_event ?? "click";
    metricForm.numerator_custom_event_name =
      definition.numerator_custom_event_name ?? "";
    metricForm.aggregation = definition.aggregation ?? "count";
    metricForm.value_field = definition.value_field ?? "";
    metricForm.denominator_mode = definition.denominator_mode ?? "exposures";
    metricForm.denominator_event = definition.denominator_event ?? "";
    metricForm.winsorize_percentile =
      definition.winsorize_percentile !== undefined &&
      definition.winsorize_percentile !== null
        ? String(definition.winsorize_percentile)
        : "";
    metricForm.filters = (definition.numerator_filters ?? []).map((filter) => ({
      field: filter.field ?? "",
      op: filter.op ?? "eq",
      value: Array.isArray(filter.value)
        ? filter.value.join(",")
        : filter.value === undefined || filter.value === null
          ? ""
          : String(filter.value),
    }));
  }
  const rule = metric.default_guardrail_config;
  metricForm.guardrail_enabled = metric.is_default_guardrail;
  metricForm.guardrail_operator = rule?.operator ?? "max";
  metricForm.guardrail_threshold =
    rule?.threshold !== null && rule?.threshold !== undefined ? String(rule.threshold) : "";
  metricForm.guardrail_severity = rule?.severity ?? "critical";
  metricForm.guardrail_min_sample = String(rule?.min_sample_per_arm ?? 50);
  metricDialogVisible.value = true;
}

function addFilter() {
  metricForm.filters.push({ field: "rank", op: "lte", value: "" });
}

function removeFilter(index: number) {
  metricForm.filters.splice(index, 1);
}

const previewText = computed(() => {
  const eventLabel =
    metricForm.numerator_event === "custom"
      ? `custom:${metricForm.numerator_custom_event_name || "custom_event_name"}`
      : metricForm.numerator_event;
  const filterText = metricForm.filters
    .filter((filter) => filter.field.trim() !== "")
    .map((filter) => `${filter.field} ${filter.op} ${filter.value}`)
    .join(t("ux.experiments.metrics.form.filterJoiner"));
  const aggregationLabel = t(
    `ux.experiments.metrics.form.aggs.${metricForm.aggregation}`,
  );
  const denominatorLabel = t(
    `ux.experiments.metrics.form.denom.${metricForm.denominator_mode}`,
  );
  const direction = directionLabel(metricForm.direction);
  if (
    metricForm.stat_type === "mean" ||
    metricForm.stat_type === "percentile" ||
    metricForm.value_field.trim() !== ""
  ) {
    return t("ux.experiments.metrics.form.previewMeanLine", {
      aggregation: aggregationLabel,
      event: eventLabel,
      filters: filterText ? `（${filterText}）` : "",
      valueField: metricForm.value_field.trim() || "value",
      denominator: denominatorLabel,
      direction,
    });
  }
  return t("ux.experiments.metrics.form.previewLine", {
    aggregation: aggregationLabel,
    event: eventLabel,
    filters: filterText ? `（${filterText}）` : "",
    denominator: denominatorLabel,
    direction,
  });
});

function parseFilterValue(op: string, raw: string): unknown {
  const trimmed = raw.trim();
  if (op === "in") {
    return trimmed
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => (Number.isFinite(Number(entry)) ? Number(entry) : entry));
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed !== "" && Number.isFinite(Number(trimmed))) return Number(trimmed);
  return trimmed;
}

function buildFilters(filters: FilterDraft[]): CustomMetricFilter[] {
  return filters.map((filter) => ({
    field: filter.field.trim() as CustomMetricFilter["field"],
    op: filter.op as CustomMetricFilter["op"],
    ...(filter.op === "exists"
      ? { value: filter.value.trim() === "false" ? false : true }
      : { value: parseFilterValue(filter.op, filter.value) as CustomMetricFilter["value"] }),
  }));
}

function validateMetricForm(): string | null {
  if (!metricForm.name.trim()) return t("ux.experiments.metrics.createDialog.nameRequired");
  if (!/^[a-z][a-z0-9_]{0,63}$/u.test(metricForm.metric_key.trim())) {
    return t("ux.experiments.metrics.createDialog.keyInvalid");
  }
  if (
    metricForm.numerator_event === "custom" &&
    !metricForm.numerator_custom_event_name.trim()
  ) {
    return t("ux.experiments.metrics.createDialog.customEventRequired");
  }
  if (
    ["sum", "avg", "p95", "p99"].includes(metricForm.aggregation) &&
    !metricForm.value_field.trim()
  ) {
    return t("ux.experiments.metrics.createDialog.valueFieldRequired");
  }
  if (metricForm.stat_type === "percentile" && !metricForm.value_field.trim()) {
    return t("ux.experiments.metrics.createDialog.valueFieldRequired");
  }
  for (const filter of metricForm.filters) {
    if (!filter.field.trim() || !filter.op) {
      return t("ux.experiments.metrics.createDialog.filterIncomplete");
    }
    if (filter.op !== "exists" && !filter.value.trim()) {
      return t("ux.experiments.metrics.createDialog.filterIncomplete");
    }
  }
  if (metricForm.guardrail_enabled && metricForm.guardrail_operator !== "anti_siphoning") {
    const threshold = Number(metricForm.guardrail_threshold);
    if (
      metricForm.guardrail_threshold.trim() === "" ||
      !Number.isFinite(threshold) ||
      ((metricForm.guardrail_operator === "relative_drop_max" ||
        metricForm.guardrail_operator === "relative_rise_max") &&
        !(threshold > 0 && threshold < 1))
    ) {
      return t("ux.experiments.metrics.createDialog.guardrailThresholdRequired");
    }
  }
  const minSample = Number(metricForm.guardrail_min_sample);
  if (
    metricForm.guardrail_enabled &&
    (metricForm.guardrail_min_sample.trim() === "" ||
      !Number.isInteger(minSample) ||
      minSample < 0)
  ) {
    return t("ux.experiments.metrics.guardrailDialog.minSampleInvalid");
  }
  return null;
}

function metricFormBody(): Record<string, unknown> {
  const definition: CustomMetricDefinition = {
    numerator_event: metricForm.numerator_event,
    ...(metricForm.numerator_event === "custom"
      ? { numerator_custom_event_name: metricForm.numerator_custom_event_name.trim() }
      : {}),
    ...(metricForm.filters.length > 0
      ? { numerator_filters: buildFilters(metricForm.filters) }
      : {}),
    aggregation: metricForm.aggregation,
    ...(metricForm.value_field.trim()
      ? { value_field: metricForm.value_field.trim() as CustomMetricDefinition["value_field"] }
      : {}),
    denominator_mode: metricForm.denominator_mode,
    ...(metricForm.denominator_event.trim()
      ? { denominator_event: metricForm.denominator_event.trim() }
      : {}),
    ...(metricForm.stat_type !== "proportion"
      ? { winsorize_percentile: metricForm.winsorize_percentile.trim() ? Number(metricForm.winsorize_percentile) : null }
      : {}),
  };
  const defaultGuardrailConfig: ExperimentGuardrailRule | null = metricForm.guardrail_enabled
    ? {
        metric_key: metricForm.metric_key.trim(),
        operator: metricForm.guardrail_operator,
        threshold:
          metricForm.guardrail_operator === "anti_siphoning"
            ? null
            : Number(metricForm.guardrail_threshold),
        severity: metricForm.guardrail_severity,
        min_sample_per_arm: Number(metricForm.guardrail_min_sample),
      }
    : null;
  return {
    ...(projectStore.activeProjectId
      ? { project_id: projectStore.activeProjectId }
      : {}),
    metric_key: metricForm.metric_key.trim(),
    name: metricForm.name.trim(),
    ...(metricForm.description.trim() ? { description: metricForm.description.trim() } : {}),
    category: metricForm.category,
    stat_type: metricForm.stat_type,
    unit_scope: metricForm.unit_scope,
    direction: metricForm.direction,
    value_format: metricForm.value_format,
    definition,
    is_default_guardrail: metricForm.guardrail_enabled,
    default_guardrail_config: defaultGuardrailConfig,
  };
}

async function submitMetric() {
  metricFormError.value = "";
  const validation = validateMetricForm();
  if (validation) {
    metricFormError.value = validation;
    return;
  }
  savingMetric.value = true;
  try {
    if (
      metricForm.stat_type !== "proportion" &&
      metricForm.winsorize_percentile.trim() !== "" &&
      !(Number(metricForm.winsorize_percentile) > 0 && Number(metricForm.winsorize_percentile) < 1)
    ) {
      metricFormError.value = t("ux.experiments.metrics.createDialog.invalidDefinition");
      return;
    }
    const body = metricFormBody();
    if (editingMetric.value) {
      await experimentsApi.updateMetric(editingMetric.value.id, body);
      ElMessage.success(t("ux.experiments.metrics.createDialog.updated"));
    } else {
      await experimentsApi.createMetric(body);
      ElMessage.success(t("ux.experiments.metrics.createDialog.saved"));
    }
    metricDialogVisible.value = false;
    await loadMetrics();
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === "metric_key_exists") {
        metricFormError.value = t("ux.experiments.metrics.createDialog.duplicateKey");
      } else if (error.code === "invalid_definition") {
        metricFormError.value = t("ux.experiments.metrics.createDialog.invalidDefinition");
      } else if (error.code === "invalid_guardrail") {
        metricFormError.value = t("ux.experiments.metrics.createDialog.guardrailThresholdRequired");
      } else {
        metricFormError.value = t("ux.experiments.metrics.createDialog.saveFailed");
      }
    } else {
      metricFormError.value = t("ux.experiments.metrics.createDialog.saveFailed");
    }
  } finally {
    savingMetric.value = false;
  }
}

/* ------------------------------------------------------------------ */
/* Archive dialog                                                      */
/* ------------------------------------------------------------------ */

const archiveVisible = ref(false);
const archiveTarget = ref<ExperimentMetric | null>(null);
const archiveError = ref("");
const archiving = ref(false);

function openArchiveDialog(metric: ExperimentMetric) {
  archiveTarget.value = metric;
  archiveError.value = "";
  archiveVisible.value = true;
}

async function confirmArchive() {
  const target = archiveTarget.value;
  if (!target) return;
  archiveError.value = "";
  archiving.value = true;
  try {
    await experimentsApi.deleteMetric(target.id);
    archiveVisible.value = false;
    ElMessage.success(t("ux.experiments.metrics.archiveDialog.archived"));
    await loadMetrics();
  } catch (error) {
    archiveError.value =
      error instanceof ApiError && error.code === "metric_in_use"
        ? t("ux.experiments.metrics.archiveDialog.inUse")
        : t("ux.experiments.metrics.archiveDialog.archiveFailed");
  } finally {
    archiving.value = false;
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void loadMetrics();
  },
);

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await loadMetrics();
});
</script>

<template>
  <div class="sl-stack" data-test="experiments-metrics-page">
    <PageHeader
      :eyebrow="t('nav.top.evaluation')"
      :title="t('ux.experiments.metrics.title')"
      :subtitle="t('ux.experiments.metrics.subtitle')"
    >
      <template #actions>
        <AppButton
          variant="primary"
          test-id="metrics-create-button"
          @click="openCreateDialog('blank')"
        >
          {{ t("ux.experiments.metrics.createAction") }}
        </AppButton>
      </template>
    </PageHeader>

    <ExperimentsCenterTabs />

    <ErrorState
      v-if="loadError"
      :title="t('common.retry')"
      :description="loadError"
      :retry-label="t('common.retry')"
      @retry="loadMetrics"
    />

    <div v-else class="sl-stack" :aria-busy="loading ? 'true' : undefined">
      <section class="sl-card sl-stack" data-test="metrics-core-section">
        <div class="sl-stack metrics-section-heading">
          <h2 class="sl-card__title">{{ t("ux.experiments.metrics.coreTitle") }}</h2>
          <p class="sl-card__description">{{ t("ux.experiments.metrics.coreDesc") }}</p>
        </div>
        <ElTable
          :data="coreMetrics"
          :empty-text="t('common.empty')"
          data-test="metrics-core-table"
          style="width: 100%"
        >
          <ElTableColumn :label="t('ux.experiments.metrics.colName')" min-width="200">
            <template #default="{ row }">
              <div class="metrics-name-cell">
                <strong>{{ row.name }}</strong>
                <span class="mono-text sl-field__hint">{{ row.metric_key }}</span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colCategory')" width="100">
            <template #default="{ row }">{{ categoryLabel(row.category) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colStatType')" width="110">
            <template #default="{ row }">{{ statTypeLabel(row.stat_type) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colUnitScope')" width="130">
            <template #default="{ row }">{{ unitScopeLabel(row.unit_scope) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colDirection')" width="110">
            <template #default="{ row }">{{ directionLabel(row.direction) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colGuardrail')" min-width="220">
            <template #default="{ row }">
              <div class="sl-inline metrics-guardrail-cell">
                <StatusBadge
                  :label="
                    row.is_default_guardrail
                      ? t('ux.experiments.metrics.guardrailOn')
                      : t('ux.experiments.metrics.guardrailOff')
                  "
                  :tone="row.is_default_guardrail ? 'success' : 'neutral'"
                />
                <span class="sl-field__hint">{{ guardrailSummary(row as ExperimentMetric) }}</span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colActions')" width="170">
            <template #default="{ row }">
              <AppButton
                variant="secondary"
                size="sm"
                :test-id="`metric-configure-guardrail-${row.metric_key}`"
                @click="openGuardrailDialog(row as ExperimentMetric)"
              >
                {{ t("ux.experiments.metrics.configureGuardrail") }}
              </AppButton>
            </template>
          </ElTableColumn>
        </ElTable>
      </section>

      <section
        v-if="showAiSection"
        class="sl-card sl-stack"
        data-test="metrics-ai-section"
      >
        <div class="sl-stack metrics-section-heading">
          <h2 class="sl-card__title">{{ t("ux.experiments.metrics.aiTitle") }}</h2>
          <p class="sl-card__description">{{ t("ux.experiments.metrics.aiDesc") }}</p>
        </div>
        <ElTable
          :data="aiMetrics"
          :empty-text="t('common.empty')"
          data-test="metrics-ai-table"
          style="width: 100%"
        >
          <ElTableColumn :label="t('ux.experiments.metrics.colName')" min-width="210">
            <template #default="{ row }">
              <div class="metrics-name-cell">
                <strong>{{ row.name }}</strong>
                <span class="mono-text sl-field__hint">{{ row.metric_key }}</span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colCategory')" width="100">
            <template #default="{ row }">{{ categoryLabel(row.category) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colStatType')" width="110">
            <template #default="{ row }">{{ statTypeLabel(row.stat_type) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colUnitScope')" width="130">
            <template #default="{ row }">{{ unitScopeLabel(row.unit_scope) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colDirection')" width="110">
            <template #default="{ row }">{{ directionLabel(row.direction) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colGuardrail')" min-width="230">
            <template #default="{ row }">
              <div class="sl-inline metrics-guardrail-cell">
                <StatusBadge
                  :label="
                    row.is_default_guardrail
                      ? t('ux.experiments.metrics.guardrailOn')
                      : t('ux.experiments.metrics.guardrailOff')
                  "
                  :tone="row.is_default_guardrail ? 'success' : 'neutral'"
                />
                <span class="sl-field__hint">{{ guardrailSummary(row as ExperimentMetric) }}</span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.experiments.metrics.colActions')" width="170">
            <template #default="{ row }">
              <AppButton
                variant="secondary"
                size="sm"
                :test-id="`metric-configure-guardrail-${row.metric_key}`"
                @click="openGuardrailDialog(row as ExperimentMetric)"
              >
                {{ t("ux.experiments.metrics.configureGuardrail") }}
              </AppButton>
            </template>
          </ElTableColumn>
        </ElTable>
      </section>

      <section class="sl-card sl-stack" data-test="metrics-custom-section">
        <div class="sl-stack metrics-section-heading">
          <h2 class="sl-card__title">{{ t("ux.experiments.metrics.customTitle") }}</h2>
          <p class="sl-card__description">{{ t("ux.experiments.metrics.customDesc") }}</p>
        </div>

        <div v-if="customMetrics.length === 0" class="sl-stack" data-test="metrics-custom-empty">
          <EmptyState
            :title="t('ux.experiments.metrics.customEmpty')"
            :description="t('ux.experiments.metrics.customEmptyHint')"
          />
          <div class="metrics-template-grid">
            <button
              type="button"
              class="metrics-template-card"
              data-test="metric-template-top3"
              @click="openCreateDialog('top3')"
            >
              <strong>{{ t("ux.experiments.metrics.templateTop3") }}</strong>
              <span class="sl-field__hint">{{ t("ux.experiments.metrics.templateTop3Desc") }}</span>
            </button>
            <button
              type="button"
              class="metrics-template-card"
              data-test="metric-template-cart"
              @click="openCreateDialog('cart')"
            >
              <strong>{{ t("ux.experiments.metrics.templateCart") }}</strong>
              <span class="sl-field__hint">{{ t("ux.experiments.metrics.templateCartDesc") }}</span>
            </button>
          </div>
        </div>

        <template v-else>
          <ElTable
            :data="customMetrics"
            :empty-text="t('common.empty')"
            data-test="metrics-custom-table"
            style="width: 100%"
          >
            <ElTableColumn :label="t('ux.experiments.metrics.colName')" min-width="200">
              <template #default="{ row }">
                <div class="metrics-name-cell">
                  <strong>{{ row.name }}</strong>
                  <span class="mono-text sl-field__hint">{{ row.metric_key }}</span>
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.experiments.metrics.colCategory')" width="100">
              <template #default="{ row }">{{ categoryLabel(row.category) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.experiments.metrics.colStatType')" width="110">
              <template #default="{ row }">{{ statTypeLabel(row.stat_type) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.experiments.metrics.colUnitScope')" width="130">
              <template #default="{ row }">{{ unitScopeLabel(row.unit_scope) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.experiments.metrics.colDirection')" width="110">
              <template #default="{ row }">{{ directionLabel(row.direction) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.experiments.metrics.colGuardrail')" min-width="210">
              <template #default="{ row }">
                <div class="sl-inline metrics-guardrail-cell">
                  <StatusBadge
                    :label="
                      row.is_default_guardrail
                        ? t('ux.experiments.metrics.guardrailOn')
                        : t('ux.experiments.metrics.guardrailOff')
                    "
                    :tone="row.is_default_guardrail ? 'success' : 'neutral'"
                  />
                  <span class="sl-field__hint">{{ guardrailSummary(row as ExperimentMetric) }}</span>
                </div>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('ux.experiments.metrics.colActions')" width="260">
              <template #default="{ row }">
                <div class="sl-inline metrics-row-actions">
                  <AppButton
                    variant="secondary"
                    size="sm"
                    :test-id="`metric-edit-${row.metric_key}`"
                    @click="openEditDialog(row as ExperimentMetric)"
                  >
                    {{ t("ux.experiments.metrics.editAction") }}
                  </AppButton>
                  <AppButton
                    variant="secondary"
                    size="sm"
                    :test-id="`metric-configure-guardrail-${row.metric_key}`"
                    @click="openGuardrailDialog(row as ExperimentMetric)"
                  >
                    {{ t("ux.experiments.metrics.configureGuardrail") }}
                  </AppButton>
                  <AppButton
                    variant="danger"
                    size="sm"
                    :test-id="`metric-archive-${row.metric_key}`"
                    @click="openArchiveDialog(row as ExperimentMetric)"
                  >
                    {{ t("ux.experiments.metrics.archiveAction") }}
                  </AppButton>
                </div>
              </template>
            </ElTableColumn>
          </ElTable>
          <div class="metrics-template-grid">
            <button
              type="button"
              class="metrics-template-card"
              data-test="metric-template-top3"
              @click="openCreateDialog('top3')"
            >
              <strong>{{ t("ux.experiments.metrics.templateTop3") }}</strong>
              <span class="sl-field__hint">{{ t("ux.experiments.metrics.templateTop3Desc") }}</span>
            </button>
            <button
              type="button"
              class="metrics-template-card"
              data-test="metric-template-cart"
              @click="openCreateDialog('cart')"
            >
              <strong>{{ t("ux.experiments.metrics.templateCart") }}</strong>
              <span class="sl-field__hint">{{ t("ux.experiments.metrics.templateCartDesc") }}</span>
            </button>
          </div>
        </template>
      </section>
    </div>

    <ElDialog
      v-model="metricDialogVisible"
      :title="editingTitle"
      width="820px"
      align-center
      :close-on-click-modal="false"
    >
      <div class="sl-stack metrics-dialog-body" data-test="metric-form-dialog">
        <p class="sl-field__hint">{{ t("ux.experiments.metrics.dialog.subtitle") }}</p>
        <FormSection
          :title="t('ux.experiments.metrics.dialog.basicTitle')"
          :description="t('ux.experiments.metrics.dialog.basicDesc')"
          test-id="metric-form-section-basic"
        >
          <div class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("ux.experiments.metrics.form.name") }}</span>
              <input
                v-model="metricForm.name"
                class="sl-input"
                :placeholder="t('ux.experiments.metrics.form.namePlaceholder')"
                data-test="metric-name"
              />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("ux.experiments.metrics.form.metricKey") }}</span>
              <input
                v-model="metricForm.metric_key"
                class="sl-input mono-text"
                :placeholder="t('ux.experiments.metrics.form.metricKeyPlaceholder')"
                data-test="metric-key"
                @input="metricKeyTouched = true"
              />
            </label>
            <label class="sl-field sl-form-field--full">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.description") }}
              </span>
              <textarea
                v-model="metricForm.description"
                class="sl-textarea"
                :placeholder="t('ux.experiments.metrics.form.descriptionPlaceholder')"
                data-test="metric-description"
              />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("ux.experiments.metrics.form.category") }}</span>
              <ElSelect
                v-model="metricForm.category"
                data-test="metric-category"
                :placeholder="t('ux.experiments.metrics.form.category')"
              >
                <ElOption v-for="item in CATEGORIES" :key="item" :value="item" :label="categoryLabel(item)" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("ux.experiments.metrics.form.statType") }}</span>
              <ElSelect
                v-model="metricForm.stat_type"
                data-test="metric-stat-type"
                :placeholder="t('ux.experiments.metrics.form.statType')"
              >
                <ElOption v-for="item in STAT_TYPES" :key="item" :value="item" :label="t(`ux.experiments.metrics.statTypeOptions.${item}`)" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.unitScope") }}
              </span>
              <ElSelect
                v-model="metricForm.unit_scope"
                data-test="metric-unit-scope"
                :placeholder="t('ux.experiments.metrics.form.unitScope')"
              >
                <ElOption v-for="item in UNIT_SCOPES" :key="item" :value="item" :label="unitScopeLabel(item)" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.direction") }}
              </span>
              <ElSelect
                v-model="metricForm.direction"
                data-test="metric-direction"
                :placeholder="t('ux.experiments.metrics.form.direction')"
              >
                <ElOption v-for="item in DIRECTIONS" :key="item" :value="item" :label="directionLabel(item)" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.valueFormat") }}
              </span>
              <ElSelect
                v-model="metricForm.value_format"
                data-test="metric-value-format"
                :placeholder="t('ux.experiments.metrics.form.valueFormat')"
              >
                <ElOption v-for="item in VALUE_FORMATS" :key="item" :value="item" :label="t(`ux.experiments.metrics.valueFormats.${item}`)" />
              </ElSelect>
            </label>
          </div>
        </FormSection>

        <FormSection
          :title="t('ux.experiments.metrics.dialog.definitionTitle')"
          :description="t('ux.experiments.metrics.dialog.definitionDesc')"
          test-id="metric-form-section-definition"
        >
          <div class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.numeratorEvent") }}
              </span>
              <ElSelect
                v-model="metricForm.numerator_event"
                data-test="metric-numerator-event"
                :placeholder="t('ux.experiments.metrics.form.numeratorEvent')"
              >
                <ElOption v-for="item in EVENT_NAMES" :key="item" :value="item" :label="t(`ux.experiments.metrics.form.events.${item}`)" />
              </ElSelect>
            </label>
            <label
              v-if="metricForm.numerator_event === 'custom'"
              class="sl-field"
            >
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.numeratorCustomEventName") }}
              </span>
              <input
                v-model="metricForm.numerator_custom_event_name"
                class="sl-input mono-text"
                :placeholder="t('ux.experiments.metrics.form.numeratorCustomEventPlaceholder')"
                data-test="metric-custom-event-name"
              />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.aggregation") }}
              </span>
              <ElSelect
                v-model="metricForm.aggregation"
                data-test="metric-aggregation"
                :placeholder="t('ux.experiments.metrics.form.aggregation')"
              >
                <ElOption v-for="item in AGGREGATIONS" :key="item" :value="item" :label="t(`ux.experiments.metrics.form.aggs.${item}`)" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.valueField") }}
              </span>
              <input
                v-model="metricForm.value_field"
                class="sl-input mono-text"
                :placeholder="t('ux.experiments.metrics.form.valueFieldPlaceholder')"
                data-test="metric-value-field"
              />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.denominatorMode") }}
              </span>
              <ElSelect
                v-model="metricForm.denominator_mode"
                data-test="metric-denominator-mode"
                :placeholder="t('ux.experiments.metrics.form.denominatorMode')"
              >
                <ElOption v-for="item in DENOMINATOR_MODES" :key="item" :value="item" :label="t(`ux.experiments.metrics.form.denom.${item}`)" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.denominatorEvent") }}
              </span>
              <ElSelect
                v-model="metricForm.denominator_event"
                data-test="metric-denominator-event"
                :empty-values="[undefined, null]"
                :placeholder="t('common.none')"
              >
                <ElOption value="" :label="t('common.none')" />
                <ElOption v-for="item in EVENT_NAMES" :key="item" :value="item" :label="t(`ux.experiments.metrics.form.events.${item}`)" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.winsorizePercentile") }}
              </span>
              <input
                v-model="metricForm.winsorize_percentile"
                class="sl-input mono-text"
                type="number"
                step="0.01"
                placeholder="0.99"
                data-test="metric-winsorize"
              />
            </label>
          </div>

          <div class="sl-stack" data-test="metric-filters">
            <div class="sl-inline metrics-filters-head">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.form.filtersTitle") }}
              </span>
              <AppButton
                variant="secondary"
                size="sm"
                test-id="metric-add-filter"
                @click="addFilter"
              >
                {{ t("ux.experiments.metrics.form.addFilter") }}
              </AppButton>
            </div>
            <p v-if="metricForm.filters.length === 0" class="sl-field__hint">
              {{ t("common.none") }}
            </p>
            <div
              v-for="(filter, index) in metricForm.filters"
              :key="index"
              class="metrics-filter-row"
              :data-test="`metric-filter-row-${index}`"
            >
              <input
                v-model="filter.field"
                class="sl-input mono-text"
                list="metric-filter-field-options"
                :placeholder="t('ux.experiments.metrics.form.filterField')"
                :data-test="`metric-filter-field-${index}`"
              />
              <ElSelect
                v-model="filter.op"
                :data-test="`metric-filter-op-${index}`"
                :placeholder="t('ux.experiments.metrics.guardrailDialog.operator')"
              >
                <ElOption v-for="op in FILTER_OPS" :key="op" :value="op" :label="op" />
              </ElSelect>
              <input
                v-model="filter.value"
                class="sl-input mono-text"
                :placeholder="t('ux.experiments.metrics.form.filterValuePlaceholder')"
                :data-test="`metric-filter-value-${index}`"
              />
              <AppButton
                variant="danger"
                size="sm"
                :test-id="`metric-filter-remove-${index}`"
                @click="removeFilter(index)"
              >
                {{ t("ux.experiments.metrics.form.removeFilter") }}
              </AppButton>
            </div>
            <datalist id="metric-filter-field-options">
              <option value="rank" />
              <option value="result_count" />
              <option value="dwell_ms" />
              <option value="latency_ms" />
              <option value="value" />
              <option value="props.qu_filtered" />
              <option value="props.rewritten" />
              <option value="props.category" />
              <option value="props.rating" />
            </datalist>
          </div>

          <div class="sl-surface-muted sl-stack" data-test="metric-definition-preview">
            <span class="sl-field__label">
              {{ t("ux.experiments.metrics.form.previewTitle") }}
            </span>
            <span>{{ previewText }}</span>
          </div>
        </FormSection>

        <FormSection
          :title="t('ux.experiments.metrics.dialog.guardrailTitle')"
          :description="t('ux.experiments.metrics.dialog.guardrailDesc')"
          test-id="metric-guardrail-section"
          collapsible
          :default-open="metricForm.guardrail_enabled"
        >
          <label class="sl-inline metrics-checkbox-row">
            <input
              v-model="metricForm.guardrail_enabled"
              type="checkbox"
              data-test="metric-default-guardrail-enabled"
            />
            <span>{{ t("ux.experiments.metrics.guardrailDialog.enabled") }}</span>
          </label>
          <div v-if="metricForm.guardrail_enabled" class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.guardrailDialog.operator") }}
              </span>
              <ElSelect
                v-model="metricForm.guardrail_operator"
                data-test="metric-guardrail-operator"
                :placeholder="t('ux.experiments.metrics.guardrailDialog.operator')"
              >
                <ElOption v-for="item in OPERATORS" :key="item" :value="item" :label="operatorLabel(item)" />
              </ElSelect>
            </label>
            <label
              v-if="metricForm.guardrail_operator !== 'anti_siphoning'"
              class="sl-field"
            >
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.guardrailDialog.threshold") }}
              </span>
              <input
                v-model="metricForm.guardrail_threshold"
                class="sl-input mono-text"
                :placeholder="t('ux.experiments.metrics.guardrailDialog.thresholdPlaceholder')"
                data-test="metric-guardrail-threshold"
              />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.guardrailDialog.severity") }}
              </span>
              <ElSelect
                v-model="metricForm.guardrail_severity"
                data-test="metric-guardrail-severity"
                :placeholder="t('ux.experiments.metrics.guardrailDialog.severity')"
              >
                <ElOption v-for="item in SEVERITIES" :key="item" :value="item" :label="severityLabel(item)" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">
                {{ t("ux.experiments.metrics.guardrailDialog.minSample") }}
              </span>
              <input
                v-model="metricForm.guardrail_min_sample"
                class="sl-input mono-text"
                type="number"
                min="0"
                data-test="metric-guardrail-min-sample"
              />
            </label>
          </div>
        </FormSection>

        <p v-if="metricFormError" class="sl-form-error" role="alert" data-test="metric-form-error">
          {{ metricFormError }}
        </p>
        <div class="sl-inline metrics-dialog-actions">
          <AppButton
            variant="secondary"
            test-id="metric-form-cancel"
            @click="metricDialogVisible = false"
          >
            {{ t("ux.experiments.metrics.createDialog.cancel") }}
          </AppButton>
          <AppButton
            variant="primary"
            :loading="savingMetric"
            test-id="metric-form-submit"
            @click="submitMetric"
          >
            {{
              savingMetric
                ? t("ux.experiments.metrics.createDialog.saving")
                : t("ux.experiments.metrics.createDialog.saveAction")
            }}
          </AppButton>
        </div>
      </div>
    </ElDialog>

    <ElDialog
      v-model="guardrailVisible"
      :title="t('ux.experiments.metrics.guardrailDialog.title')"
      width="560px"
      align-center
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="metric-guardrail-dialog">
        <p v-if="guardrailTarget" class="sl-field__hint">
          {{
            t("ux.experiments.metrics.guardrailDialog.hint", {
              name: guardrailTarget.name,
            })
          }}
        </p>
        <label class="sl-inline metrics-checkbox-row">
          <input
            v-model="guardrailForm.enabled"
            type="checkbox"
            data-test="guardrail-enabled"
          />
          <span>{{ t("ux.experiments.metrics.guardrailDialog.enabled") }}</span>
        </label>
        <div v-if="guardrailForm.enabled" class="sl-form-grid sl-form-grid--two">
          <label class="sl-field">
            <span class="sl-field__label">
              {{ t("ux.experiments.metrics.guardrailDialog.operator") }}
            </span>
            <ElSelect
              v-model="guardrailForm.operator"
              data-test="guardrail-operator"
              :placeholder="t('ux.experiments.metrics.guardrailDialog.operator')"
            >
              <ElOption v-for="item in OPERATORS" :key="item" :value="item" :label="operatorLabel(item)" />
            </ElSelect>
          </label>
          <label v-if="guardrailForm.operator !== 'anti_siphoning'" class="sl-field">
            <span class="sl-field__label">
              {{ t("ux.experiments.metrics.guardrailDialog.threshold") }}
            </span>
            <input
              v-model="guardrailForm.threshold"
              class="sl-input mono-text"
              :placeholder="t('ux.experiments.metrics.guardrailDialog.thresholdPlaceholder')"
              data-test="guardrail-threshold"
            />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">
              {{ t("ux.experiments.metrics.guardrailDialog.severity") }}
            </span>
            <ElSelect
              v-model="guardrailForm.severity"
              data-test="guardrail-severity"
              :placeholder="t('ux.experiments.metrics.guardrailDialog.severity')"
            >
              <ElOption v-for="item in SEVERITIES" :key="item" :value="item" :label="severityLabel(item)" />
            </ElSelect>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">
              {{ t("ux.experiments.metrics.guardrailDialog.minSample") }}
            </span>
            <input
              v-model="guardrailForm.minSample"
              class="sl-input mono-text"
              type="number"
              min="0"
              data-test="guardrail-min-sample"
            />
          </label>
        </div>
        <p v-if="guardrailError" class="sl-form-error" role="alert" data-test="guardrail-error">
          {{ guardrailError }}
        </p>
        <div class="sl-inline metrics-dialog-actions">
          <AppButton
            variant="secondary"
            test-id="guardrail-cancel"
            @click="guardrailVisible = false"
          >
            {{ t("common.cancel") }}
          </AppButton>
          <AppButton
            variant="primary"
            :loading="guardrailSaving"
            test-id="guardrail-save"
            @click="saveGuardrailConfig"
          >
            {{
              guardrailSaving
                ? t("ux.experiments.metrics.guardrailDialog.saving")
                : t("ux.experiments.metrics.guardrailDialog.save")
            }}
          </AppButton>
        </div>
      </div>
    </ElDialog>

    <ElDialog
      v-model="archiveVisible"
      :title="t('ux.experiments.metrics.archiveDialog.title')"
      width="500px"
      align-center
      :close-on-click-modal="false"
    >
      <div class="sl-stack" data-test="metric-archive-dialog">
        <p>
          {{
            t("ux.experiments.metrics.archiveDialog.message", {
              name: archiveTarget?.name ?? "",
            })
          }}
        </p>
        <p v-if="archiveError" class="sl-form-error" role="alert" data-test="metric-archive-error">
          {{ archiveError }}
        </p>
        <div class="sl-inline metrics-dialog-actions">
          <AppButton
            variant="secondary"
            test-id="metric-archive-cancel"
            @click="archiveVisible = false"
          >
            {{ t("common.cancel") }}
          </AppButton>
          <AppButton
            variant="danger"
            :loading="archiving"
            test-id="metric-archive-confirm"
            @click="confirmArchive"
          >
            {{
              archiving
                ? t("ux.experiments.metrics.archiveDialog.archiving")
                : t("ux.experiments.metrics.archiveDialog.confirm")
            }}
          </AppButton>
        </div>
      </div>
    </ElDialog>
  </div>
</template>

<style scoped>
.metrics-section-heading {
  gap: 4px;
}

.metrics-name-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.metrics-guardrail-cell {
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.metrics-row-actions {
  flex-wrap: wrap;
  gap: 6px;
}

.metrics-template-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--space-3);
}

.metrics-template-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border: 1px dashed var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
  color: var(--text);
  text-align: left;
  cursor: pointer;
  transition: border-color var(--motion), background var(--motion);
}

.metrics-template-card:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.metrics-dialog-body {
  max-height: 76vh;
  overflow-y: auto;
  padding-right: 2px;
}

.metrics-dialog-actions {
  justify-content: flex-end;
  gap: 8px;
}

.metrics-filters-head {
  justify-content: space-between;
  align-items: center;
}

.metrics-filter-row {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) 110px minmax(0, 1fr) auto;
  gap: var(--space-2);
  align-items: center;
}

.metrics-checkbox-row {
  gap: 8px;
  align-items: center;
  font-size: 13px;
  color: var(--text);
}
</style>
