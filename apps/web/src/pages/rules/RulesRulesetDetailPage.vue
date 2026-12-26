<script setup lang="ts">
import { ElButton, ElDatePicker, ElDialog, ElInput, ElMessage, ElOption, ElSelect, ElSwitch, ElTabPane, ElTable, ElTableColumn, ElTabs, ElOptionGroup } from "element-plus";;
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  casesApi,
  rulesApi,
  type AbsorbPreviewResponse,
  type CaseCluster,
  type RevertBatchPreviewResponse,
  type RuleDiagnostics,
  type RuleInputBody,
  type RuleItem,
  type RuleMergeBatch,
  type RulePatchOp,
  type RuleSet,
} from "../../api/client";
import { rulesUxApi, type RuleScopeOptionsResponse } from "../../api/ux/rules";
import { useProjectStore } from "../../stores/project";
import AdvancedJsonDisclosure from "../../ui-kit/AdvancedJsonDisclosure.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import FormSection from "../../ui-kit/FormSection.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { BreadcrumbItem } from "../../ui-kit/types";
import {
  RULE_INTENT_GROUPS,
  defaultRuleTypeForIntentGroup,
  ruleIntentGroupForType,
  ruleTypesForIntentGroup,
  type RuleIntentGroup,
} from "../../utils/labels";
import { formatRulePayload } from "../../utils/ruleFormat";
import {
  RULE_CONDITION_KEYS,
  deserializeCategoryScope,
  deserializeConditions,
  deserializePins,
  deserializeShopScope,
  parseConditionsJson,
  parseLegacyPins,
  serializeCategoryScope,
  serializeConditionRows,
  serializePinRows,
  splitTriggerTerms,
  validateRuleTimeRange,
  type PinSerializeError,
  type RuleConditionRow,
  type RulePinRow,
} from "../../utils/ruleForm";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectStore = useProjectStore();

const rulesetId = computed(() => String(route.params.id ?? ""));
const highlightRuleId = ref(
  typeof route.query.highlight_rule === "string" ? route.query.highlight_rule : "",
);

watch(
  () => route.query.highlight_rule,
  (val) => {
    if (typeof val === "string") highlightRuleId.value = val;
  },
);

const RULE_HOOK_BY_TYPE: Record<string, string> = {
  rewrite: "pre_recall",
  synonym: "pre_recall",
  block: "post_recall",
  fallback: "post_recall",
  filter: "post_recall",
  boost: "score_adjust",
  bury: "score_adjust",
  pin: "finalize",
};
const RULE_TYPES = [
  "synonym",
  "rewrite",
  "boost",
  "bury",
  "pin",
  "block",
  "filter",
  "fallback",
] as const;
type RulesetRuleType = (typeof RULE_TYPES)[number];

const loading = ref(false);
const loadError = ref("");
const ruleset = ref<RuleSet | null>(null);
const rules = ref<RuleItem[]>([]);
const mainRules = ref<RuleItem[]>([]);
const mainRulesetRef = ref<RuleSet | null>(null);
const mergeBatches = ref<RuleMergeBatch[]>([]);
const activeIntentFilter = ref<"all" | RuleIntentGroup>("all");
const searchKeyword = ref("");

const isMainRuleset = computed(() => (ruleset.value?.kind ?? "overlay") === "main");
const isOverlayRuleset = computed(() => ruleset.value !== null && !isMainRuleset.value);
const isReadOnlyRuleset = computed(() => {
  const status = ruleset.value?.lifecycle_status ?? "active";
  return status === "absorbed" || status === "archived";
});

const absorbVisible = ref(false);
const absorbLoading = ref(false);
const absorbSubmitting = ref(false);
const absorbPreview = ref<AbsorbPreviewResponse | null>(null);
const absorbError = ref("");

const archiveVisible = ref(false);
const archiving = ref(false);

const batchDialogVisible = ref(false);
const activeBatch = ref<RuleMergeBatch | null>(null);
const revertPreview = ref<RevertBatchPreviewResponse | null>(null);
const revertResolutions = reactive<Record<string, "keep_current" | "restore_before">>({});
const splitDropRuleIds = ref<string[]>([]);
const batchBusy = ref(false);
const batchError = ref("");

const emptyScopeOptions = (): RuleScopeOptionsResponse => ({ shops: [], categories: [] });
const scopeOptions = ref<RuleScopeOptionsResponse>(emptyScopeOptions());

const ruleDialogVisible = ref(false);
const editingRuleId = ref<string | null>(null);
const savingRule = ref(false);
const ruleError = ref("");
const ruleForm = reactive({
  op: "add" as RulePatchOp,
  targetMainRuleId: "",
  type: "synonym" as RulesetRuleType,
  matchMode: "contains",
  pattern: "",
  triggerPackInput: "",
  extraPatterns: [] as string[],
  priority: "100",
  enabled: true,
  sourceClusterId: "",
  groupName: "",
  conditionRows: [] as RuleConditionRow[],
  conditionsRaw: "",
  startsAt: "",
  expiresAt: "",
  targetQuery: "",
  direction: "two_way",
  terms: "",
  minResults: "3",
  strategy: "fallback_query",
  itemIds: "",
  fallbackQuery: "",
  scope: "items",
  values: "",
  shopValues: [] as string[],
  parentCategory: "",
  subCategories: [] as string[],
  attrKey: "",
  rangeGte: "",
  rangeLte: "",
  weight: "1.5",
  mode: "multiply",
  applyStage: "auto" as "auto" | "recall_pushdown" | "post_rank",
  pinRows: [] as RulePinRow[],
  pinsRaw: "",
});

const clusters = ref<CaseCluster[]>([]);
const clustersLoading = ref(false);

const sourceClusterOptions = computed(() => {
  const options = clusters.value.map((cluster) => ({
    value: cluster.cluster_id,
    label: `${cluster.title} (${cluster.cluster_id})`,
  }));
  const current = ruleForm.sourceClusterId.trim();
  if (current && !options.some((option) => option.value === current)) {
    options.push({ value: current, label: current });
  }
  return options;
});

async function loadClusters() {
  clustersLoading.value = true;
  try {
    clusters.value = await casesApi.listClusters({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      limit: 100,
    });
  } catch {
    clusters.value = [];
  } finally {
    clustersLoading.value = false;
  }
}

async function loadScopeOptions() {
  try {
    const data = await rulesUxApi.getScopeOptions(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    );
    scopeOptions.value = {
      shops: Array.isArray(data?.shops) ? data.shops : [],
      categories: Array.isArray(data?.categories) ? data.categories : [],
      schema_fields: Array.isArray(data?.schema_fields) ? data.schema_fields : [],
    };
  } catch {
    scopeOptions.value = emptyScopeOptions();
  }
}

const selectedSchemaField = computed(() =>
  (scopeOptions.value.schema_fields ?? []).find(
    (field) => field.logical_name === ruleForm.attrKey.trim(),
  ) ?? null,
);

const isNumericOrDateSchemaField = computed(
  () =>
    selectedSchemaField.value?.es_type === "number" ||
    selectedSchemaField.value?.es_type === "date",
);

const isBooleanSchemaField = computed(
  () => selectedSchemaField.value?.es_type === "boolean",
);

function onSchemaFieldPick(logicalName: string) {
  ruleForm.attrKey = logicalName;
  ruleForm.rangeGte = "";
  ruleForm.rangeLte = "";
}

const shopNameById = computed(
  () => new Map(scopeOptions.value.shops.map((shop) => [shop.id, shop.name] as const)),
);

function resolveShopName(id: string): string | undefined {
  return shopNameById.value.get(id);
}

function shopDisplayName(id: string): string {
  return shopNameById.value.get(id) ?? id;
}

function formatPayload(rule: { type: string; payload?: Record<string, unknown> | null }): string {
  return formatRulePayload(rule, (key, params) => t(key, params ?? {}), {
    resolveShopName,
  });
}

function conditionKeyLabel(key: string): string {
  if (key === "device") return t("rules.rulesets.conditionKeyDevice");
  if (key === "category_l1") return t("rules.rulesets.conditionKeyCategoryL1");
  if (key === "user_segment") return t("rules.rulesets.conditionKeyUserSegment");
  return key;
}

function canonicalConditionsText(): string {
  const serialized = serializeConditionRows(ruleForm.conditionRows);
  const conditions = serialized.conditions;
  return Object.keys(conditions).length > 0 ? JSON.stringify(conditions) : "";
}

function canonicalPinsText(): string {
  return ruleForm.pinRows
    .filter((row) => row.item_id.trim() || String(row.position ?? "").trim())
    .map((row) => `${row.item_id.trim()}:${String(row.position).trim()}`)
    .join("\n");
}

watch(
  () => ruleForm.conditionRows,
  () => {
    ruleForm.conditionsRaw = canonicalConditionsText();
  },
  { deep: true },
);

watch(
  () => ruleForm.pinRows,
  () => {
    ruleForm.pinsRaw = canonicalPinsText();
  },
  { deep: true },
);

function addConditionRow() {
  ruleForm.conditionRows = [...ruleForm.conditionRows, { key: "device", values: "" }];
}

function removeConditionRow(index: number) {
  ruleForm.conditionRows = ruleForm.conditionRows.filter((_, idx) => idx !== index);
}

function addPinRow() {
  ruleForm.pinRows = [
    ...ruleForm.pinRows,
    { item_id: "", position: String(ruleForm.pinRows.length + 1) },
  ];
}

function removePinRow(index: number) {
  ruleForm.pinRows = ruleForm.pinRows.filter((_, idx) => idx !== index);
}

function pinErrorLabel(error: PinSerializeError): string {
  if (error === "pin_item_required") return t("rules.rulesets.pinItemRequired");
  if (error === "pin_position_invalid") return t("rules.rulesets.pinPositionInvalid");
  return t("rules.rulesets.pinsRequired");
}

function resolvePinPayload(): {
  pins?: Array<{ item_id: string; position: number }>;
  error?: string;
} {
  const rawTrim = ruleForm.pinsRaw.trim();
  const canonical = canonicalPinsText();
  let rows = ruleForm.pinRows;
  if (rawTrim !== "" && rawTrim !== canonical) {
    rows = parseLegacyPins(ruleForm.pinsRaw);
  }
  const serialized = serializePinRows(rows);
  if (serialized.error || !serialized.pins) {
    return { error: pinErrorLabel(serialized.error ?? "pins_required") };
  }
  return { pins: serialized.pins };
}

const togglingRuleId = ref("");

const deleteDialogVisible = ref(false);
const deleteTarget = ref<RuleItem | null>(null);
const deletingRule = ref(false);

const diagnosticsVisible = ref(false);
const diagnosticsLoading = ref(false);
const diagnosticsError = ref("");
const diagnostics = ref<RuleDiagnostics | null>(null);

const releaseVisible = ref(false);
const creatingRelease = ref(false);
const latestReleaseVersion = ref("");

const breadcrumbs = computed<BreadcrumbItem[]>(() => [
  { label: t("rules.rulesets.title"), to: "/rules/rulesets" },
  { label: ruleset.value?.name ?? t("rules.rulesets.detailFallback") },
]);

const filteredRules = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase();
  return rules.value.filter((rule) => {
    if (
      activeIntentFilter.value !== "all" &&
      ruleIntentGroupForType(rule.type) !== activeIntentFilter.value
    ) {
      return false;
    }
    if (kw) {
      const payloadText = formatPayload(rule);
      const haystack = `${rule.match?.pattern ?? ""} ${rule.group_name ?? ""} ${payloadText} ${rule.id}`.toLowerCase();
      if (!haystack.includes(kw)) return false;
    }
    return true;
  });
});

const scopeOptionsForType = computed(() => {
  const base =
    ruleForm.type === "block" || ruleForm.type === "filter"
      ? ["items", "categories", "shops", "attr"]
      : ["items", "categories", "brands", "shops", "attr"];
  return ruleForm.scope && !base.includes(ruleForm.scope)
    ? [...base, ruleForm.scope]
    : base;
});

const usesCategoryHierarchy = computed(
  () =>
    (ruleForm.type === "boost" || ruleForm.type === "bury") &&
    ruleForm.scope === "categories",
);

const usesShopScope = computed(() => ruleForm.scope === "shops");
const hasCatalogShops = computed(() => scopeOptions.value.shops.length > 0);

const categoryParentOptions = computed(() => {
  const names = scopeOptions.value.categories.map((category) => category.name);
  const current = ruleForm.parentCategory.trim();
  if (current && !names.includes(current)) names.push(current);
  return names;
});

const subCategoryOptions = computed(() => {
  const parent = ruleForm.parentCategory.trim();
  const found = scopeOptions.value.categories.find((category) => category.name === parent);
  const subs = found ? [...found.sub_categories] : [];
  for (const sub of ruleForm.subCategories) {
    if (!subs.includes(sub)) subs.push(sub);
  }
  return subs;
});

const shopSelectOptions = computed(() => {
  const out = scopeOptions.value.shops.map((shop) => ({
    value: shop.id,
    label: shop.name === shop.id ? shop.id : `${shop.name} (${shop.id})`,
  }));
  for (const id of ruleForm.shopValues) {
    if (!out.some((option) => option.value === id)) out.push({ value: id, label: id });
  }
  return out;
});

const selectedIntentGroup = computed<RuleIntentGroup>(
  () => ruleIntentGroupForType(ruleForm.type) ?? "semantic_recall",
);

function intentGroupLabel(group: RuleIntentGroup | null): string {
  if (!group) return "—";
  const key = `ux.rules.intent.groups.${group}`;
  const fallback = `ux.rules.intent.groups.${group}`;
  const translated = t(key);
  return translated === fallback ? group : translated;
}

function intentGroupHint(group: RuleIntentGroup): string {
  return t(`ux.rules.intent.groupHints.${group}`);
}

function intentTabLabel(group: RuleIntentGroup): string {
  const count = rules.value.filter((rule) => ruleIntentGroupForType(rule.type) === group).length;
  return t("ux.rules.intent.tabCount", { label: intentGroupLabel(group), count });
}

function selectIntentGroup(group: RuleIntentGroup) {
  if (ruleIntentGroupForType(ruleForm.type) === group) return;
  ruleForm.type = defaultRuleTypeForIntentGroup(group) as RulesetRuleType;
  onRuleTypeChange();
}

function hookForRuleType(type: unknown): string {
  return typeof type === "string" ? RULE_HOOK_BY_TYPE[type] ?? "—" : "—";
}

function hookLabel(hook: string): string {
  if (hook === "—") return hook;
  const key = `rules.hooks.${hook}`;
  const translated = t(key);
  return translated === key ? hook : translated;
}

function hookTone(type: unknown): "info" | "accent" | "warning" | "success" {
  const hook = hookForRuleType(type);
  if (hook === "pre_recall") return "info";
  if (hook === "post_recall") return "warning";
  if (hook === "score_adjust") return "accent";
  if (hook === "finalize") return "success";
  return "info";
}

function typeLabel(type: unknown): string {
  if (typeof type !== "string" || !type) return "—";
  const key = `rules.ruleTypes.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}

function matchModeLabel(mode: unknown): string {
  if (typeof mode !== "string" || !mode) return "—";
  const key = `rules.matchModes.${mode}`;
  const translated = t(key);
  return translated === key ? mode : translated;
}

function scopeLabel(scope: string): string {
  const key = `rules.rulesets.scopes.${scope}`;
  const translated = t(key);
  return translated === key ? scope : translated;
}

function modeLabel(mode: string): string {
  const key = `rules.rulesets.modes.${mode}`;
  const translated = t(key);
  return translated === key ? mode : translated;
}

function rulePayloadText(rule: RuleItem): string {
  return formatPayload(rule);
}

function conditionBadges(conditions: unknown): Array<{ key: string; text: string }> {
  if (!conditions || typeof conditions !== "object" || Array.isArray(conditions)) return [];
  const badges: Array<{ key: string; text: string }> = [];
  for (const [key, rawValues] of Object.entries(conditions as Record<string, unknown>)) {
    const values = Array.isArray(rawValues)
      ? rawValues.filter((value): value is string => typeof value === "string")
      : typeof rawValues === "string"
        ? [rawValues]
        : [];
    if (values.length === 0) continue;
    badges.push({ key, text: `${key}: ${values.join(" / ")}` });
  }
  return badges;
}

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

async function loadAll() {
  if (!rulesetId.value) return;
  loading.value = true;
  loadError.value = "";
  try {
    const [detail, items] = await Promise.all([
      rulesApi.getRuleset(rulesetId.value),
      rulesApi.listRules(rulesetId.value),
    ]);
    ruleset.value = detail;
    rules.value = items;
    if ((detail.kind ?? "overlay") === "main") {
      mainRulesetRef.value = detail;
      mainRules.value = items;
      mergeBatches.value = await rulesApi.listMergeBatches(detail.id).catch(() => []);
    } else {
      mergeBatches.value = [];
      const projectId = detail.project_id ?? projectStore.activeProjectId;
      const all = await rulesApi
        .listRulesets(projectId ? { project_id: projectId, kind: "main" } : { kind: "main" })
        .catch(() => [] as RuleSet[]);
      const foundMain = all[0] ?? null;
      mainRulesetRef.value = foundMain;
      mainRules.value = foundMain
        ? await rulesApi.listRules(foundMain.id).catch(() => [])
        : [];
    }
  } catch {
    loadError.value = t("rules.rulesets.detailLoadFailed");
  } finally {
    loading.value = false;
  }
}

async function openAbsorbDialog() {
  if (!ruleset.value) return;
  absorbVisible.value = true;
  absorbLoading.value = true;
  absorbError.value = "";
  absorbPreview.value = null;
  try {
    absorbPreview.value = await rulesApi.previewAbsorbOverlay(ruleset.value.id);
  } catch {
    absorbError.value = t("rules.rulesets.detailLoadFailed");
  } finally {
    absorbLoading.value = false;
  }
}

async function submitAbsorb(submitApproval: boolean) {
  if (!ruleset.value) return;
  absorbSubmitting.value = true;
  absorbError.value = "";
  try {
    const res = await rulesApi.absorbOverlay(ruleset.value.id, {
      submit_approval: submitApproval,
    });
    ElMessage.success(
      t("ux.rules.rulesets.absorbSuccess", { version: res.release.ruleset_version }),
    );
    absorbVisible.value = false;
    await loadAll();
    await router.push(`/rules/releases?ruleset_version=${encodeURIComponent(res.release.ruleset_version)}`);
  } catch {
    absorbError.value = t("ux.rules.rulesets.absorbBlockingError");
  } finally {
    absorbSubmitting.value = false;
  }
}

async function confirmArchive() {
  if (!ruleset.value) return;
  archiving.value = true;
  try {
    await rulesApi.archiveRuleset(ruleset.value.id);
    ElMessage.success(t("ux.rules.rulesets.archiveDone"));
    archiveVisible.value = false;
    await loadAll();
  } finally {
    archiving.value = false;
  }
}

async function openBatchDialog(batch: RuleMergeBatch) {
  if (!ruleset.value) return;
  activeBatch.value = batch;
  batchDialogVisible.value = true;
  batchError.value = "";
  splitDropRuleIds.value = [];
  for (const key of Object.keys(revertResolutions)) delete revertResolutions[key];
  revertPreview.value = null;
  try {
    revertPreview.value = await rulesApi.previewRevertMergeBatch(ruleset.value.id, batch.id);
  } catch {
    batchError.value = t("rules.rulesets.detailLoadFailed");
  }
}

function batchCandidateRuleIds(batch: RuleMergeBatch | null): string[] {
  if (!batch) return [];
  const ids = new Set<string>();
  for (const entry of batch.diff_summary.added ?? []) ids.add(entry.rule_id);
  for (const entry of batch.diff_summary.overridden ?? []) ids.add(entry.rule_id);
  for (const entry of batch.diff_summary.disabled ?? []) ids.add(entry.rule_id);
  return [...ids];
}

async function submitRevertBatch() {
  if (!ruleset.value || !activeBatch.value) return;
  batchBusy.value = true;
  batchError.value = "";
  try {
    const res = await rulesApi.revertMergeBatch(ruleset.value.id, activeBatch.value.id, {
      conflict_resolutions: { ...revertResolutions },
      submit_approval: true,
    });
    ElMessage.success(
      t("ux.rules.rulesets.revertSuccess", { version: res.release.ruleset_version }),
    );
    batchDialogVisible.value = false;
    await router.push(`/rules/releases?ruleset_version=${encodeURIComponent(res.release.ruleset_version)}`);
  } catch {
    batchError.value = t("ux.rules.rulesets.revertConflictTitle");
  } finally {
    batchBusy.value = false;
  }
}

async function submitSplitBatch() {
  if (!ruleset.value || !activeBatch.value || splitDropRuleIds.value.length === 0) return;
  batchBusy.value = true;
  batchError.value = "";
  try {
    const res = await rulesApi.splitMergeBatch(ruleset.value.id, activeBatch.value.id, {
      drop_rule_ids: splitDropRuleIds.value,
      submit_approval: true,
    });
    ElMessage.success(
      t("ux.rules.rulesets.splitSuccess", { version: res.release.ruleset_version }),
    );
    batchDialogVisible.value = false;
    await router.push(`/rules/releases?ruleset_version=${encodeURIComponent(res.release.ruleset_version)}`);
  } catch {
    batchError.value = t("ux.rules.rulesets.absorbBlockingError");
  } finally {
    batchBusy.value = false;
  }
}

watch(rulesetId, () => {
  void loadAll();
});

onMounted(() => {
  void loadAll();
  void loadClusters();
  void loadScopeOptions();
});

function defaultTypeForTab(): RulesetRuleType {
  if (activeIntentFilter.value === "all") return "synonym";
  return defaultRuleTypeForIntentGroup(activeIntentFilter.value) as RulesetRuleType;
}

function resetRuleForm(defaultType: RulesetRuleType = "synonym") {
  ruleForm.op = "add";
  ruleForm.targetMainRuleId = "";
  ruleForm.type = defaultType;
  ruleForm.matchMode = "contains";
  ruleForm.pattern = "";
  ruleForm.triggerPackInput = "";
  ruleForm.extraPatterns = [];
  ruleForm.priority = "100";
  ruleForm.enabled = true;
  ruleForm.sourceClusterId = "";
  ruleForm.groupName = "";
  ruleForm.conditionRows = [];
  ruleForm.conditionsRaw = "";
  ruleForm.startsAt = "";
  ruleForm.expiresAt = "";
  ruleForm.targetQuery = "";
  ruleForm.direction = "two_way";
  ruleForm.terms = "";
  ruleForm.minResults = "3";
  ruleForm.strategy = "fallback_query";
  ruleForm.itemIds = "";
  ruleForm.fallbackQuery = "";
  ruleForm.scope = "items";
  ruleForm.values = "";
  ruleForm.shopValues = [];
  ruleForm.parentCategory = "";
  ruleForm.subCategories = [];
  ruleForm.attrKey = "";
  ruleForm.rangeGte = "";
  ruleForm.rangeLte = "";
  ruleForm.weight = "1.5";
  ruleForm.mode = "multiply";
  ruleForm.pinRows = [];
  ruleForm.pinsRaw = "";
  ruleError.value = "";
  onRuleTypeChange();
}

function onRuleTypeChange() {
  if (ruleForm.type === "boost") {
    ruleForm.mode = "multiply";
    ruleForm.weight = "1.5";
    ruleForm.scope = "categories";
  } else if (ruleForm.type === "bury") {
    ruleForm.mode = "multiply";
    ruleForm.weight = "0.5";
    ruleForm.scope = "items";
  } else if (ruleForm.type === "block" || ruleForm.type === "filter") {
    ruleForm.scope = ruleForm.type === "filter" ? "attr" : "items";
  } else if (ruleForm.type === "fallback") {
    ruleForm.strategy = "fallback_query";
    ruleForm.minResults = "3";
  } else if (ruleForm.type === "pin") {
    ruleForm.scope = "items";
  }
}

function onScopeChange() {
  if (ruleForm.scope === "shops") {
    if (ruleForm.shopValues.length === 0 && ruleForm.values.trim()) {
      ruleForm.shopValues = splitCsv(ruleForm.values);
    }
  } else if (ruleForm.shopValues.length > 0 && !ruleForm.values.trim()) {
    ruleForm.values = ruleForm.shopValues.join(",");
  }
}

function onCategoryParentChange() {
  ruleForm.subCategories = [];
}

function addTriggerPack() {
  const terms = splitTriggerTerms(ruleForm.triggerPackInput);
  if (terms.length === 0) {
    ruleError.value = t("ux.rules.form.triggerPackInvalid");
    return;
  }
  const seen = new Set(
    [ruleForm.pattern.trim(), ...ruleForm.extraPatterns].filter(Boolean),
  );
  const next = [...ruleForm.extraPatterns];
  for (const term of terms) {
    if (seen.has(term)) continue;
    seen.add(term);
    next.push(term);
  }
  ruleForm.extraPatterns = next;
  ruleForm.triggerPackInput = "";
  ruleError.value = "";
}

function removeTriggerTerm(index: number) {
  ruleForm.extraPatterns = ruleForm.extraPatterns.filter((_, idx) => idx !== index);
}

function effectiveTriggerPatterns(): string[] {
  if (ruleForm.matchMode === "any") return [""];
  const out: string[] = [];
  const primary = ruleForm.pattern.trim();
  if (primary) out.push(primary);
  for (const term of ruleForm.extraPatterns) {
    const trimmed = term.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function openAddRule() {
  editingRuleId.value = null;
  resetRuleForm(defaultTypeForTab());
  ruleDialogVisible.value = true;
}

function inferLegacyScopeValue(payload: Record<string, unknown>): {
  scope: string;
  values: string[];
} {
  const explicitScope = typeof payload.scope === "string" ? payload.scope : "";
  const arrays: Array<[string, unknown]> = [
    ["items", payload.item_ids],
    ["categories", payload.categories],
    ["brands", payload.brands],
    ["shops", payload.shops],
  ];
  if (!explicitScope) {
    for (const [scope, raw] of arrays) {
      if (Array.isArray(raw) && raw.length > 0) {
        return {
          scope,
          values: raw.filter((entry): entry is string => typeof entry === "string"),
        };
      }
    }
    if (payload.attr_match && typeof payload.attr_match === "object" && !Array.isArray(payload.attr_match)) {
      return { scope: "attr", values: [] };
    }
  }
  const rawValues = payload.values;
  const values = Array.isArray(rawValues)
    ? rawValues.filter((entry): entry is string => typeof entry === "string")
    : [];
  if (values.length > 0) return { scope: explicitScope || "items", values };
  if (explicitScope) {
    const match = arrays.find(([scope]) => scope === explicitScope);
    if (match && Array.isArray(match[1])) {
      return {
        scope: explicitScope,
        values: (match[1] as unknown[]).filter((entry): entry is string => typeof entry === "string"),
      };
    }
  }
  return { scope: explicitScope || "items", values: [] };
}

function openEditRule(rule: RuleItem) {
  editingRuleId.value = rule.id;
  ruleForm.op = rule.op ?? "add";
  ruleForm.targetMainRuleId = rule.target_main_rule_id ?? "";
  ruleForm.type = (RULE_TYPES.includes(rule.type as RulesetRuleType)
    ? rule.type
    : "synonym") as RulesetRuleType;
  ruleForm.matchMode = rule.match?.mode ?? "contains";
  ruleForm.pattern = rule.match?.pattern ?? "";
  ruleForm.triggerPackInput = "";
  ruleForm.extraPatterns = [];
  ruleForm.priority = String(rule.priority ?? 100);
  ruleForm.enabled = Boolean(rule.enabled);
  ruleForm.sourceClusterId = rule.source_cluster_id ?? "";
  ruleForm.groupName = rule.group_name ?? "";
  ruleForm.conditionRows = deserializeConditions(rule.conditions);
  ruleForm.conditionsRaw =
    rule.conditions && Object.keys(rule.conditions).length > 0
      ? JSON.stringify(rule.conditions)
      : "";
  ruleForm.startsAt = rule.starts_at ?? "";
  ruleForm.expiresAt = rule.expires_at ?? "";
  const p = rule.payload ?? {};
  ruleForm.targetQuery = typeof p.target_query === "string" ? p.target_query : "";
  ruleForm.direction = p.direction === "one_way" ? "one_way" : "two_way";
  ruleForm.terms = Array.isArray(p.terms) ? p.terms.join(",") : "";
  ruleForm.minResults = typeof p.min_results === "number" ? String(p.min_results) : "3";
  ruleForm.strategy = p.strategy === "inject_items" ? "inject_items" : "fallback_query";
  ruleForm.itemIds = Array.isArray(p.item_ids) ? p.item_ids.join(",") : "";
  ruleForm.fallbackQuery = typeof p.fallback_query === "string" ? p.fallback_query : "";
  const inferred = inferLegacyScopeValue(p);
  ruleForm.scope = inferred.scope;
  ruleForm.values =
    Array.isArray(p.values) && p.values.length > 0
      ? p.values.join(",")
      : inferred.values.join(",");
  const hierarchy = deserializeCategoryScope(p);
  ruleForm.parentCategory = hierarchy.parentCategory;
  ruleForm.subCategories = hierarchy.subCategories;
  ruleForm.shopValues = deserializeShopScope(p);
  if (ruleForm.scope === "shops" && ruleForm.shopValues.length === 0 && ruleForm.values.trim()) {
    ruleForm.shopValues = splitCsv(ruleForm.values);
  }
  ruleForm.attrKey = typeof p.attr_key === "string" ? p.attr_key : "";
  const existingFc = Array.isArray(p.field_conditions)
    ? (p.field_conditions as Array<{ field?: string; op?: string; gte?: unknown; lte?: unknown }>)
    : [];
  const rangeCond = existingFc.find((fc) => fc.op === "range");
  if (rangeCond && typeof rangeCond.field === "string" && !ruleForm.attrKey) {
    ruleForm.attrKey = rangeCond.field;
  }
  ruleForm.rangeGte =
    rangeCond?.gte !== undefined && rangeCond.gte !== null ? String(rangeCond.gte) : "";
  ruleForm.rangeLte =
    rangeCond?.lte !== undefined && rangeCond.lte !== null ? String(rangeCond.lte) : "";
  ruleForm.weight = typeof p.weight === "number" ? String(p.weight) : "1.5";
  ruleForm.mode = typeof p.mode === "string" ? p.mode : "multiply";
  ruleForm.applyStage =
    p.apply_stage === "recall_pushdown" || p.apply_stage === "post_rank"
      ? p.apply_stage
      : "auto";
  ruleForm.pinRows = deserializePins(p);
  ruleForm.pinsRaw = canonicalPinsText();
  ruleError.value = "";
  ruleDialogVisible.value = true;
}

function resolveScopeBase(): { base?: Record<string, unknown>; error?: string } {
  const scope = ruleForm.scope;
  const attrKey = ruleForm.attrKey.trim();
  if (scope === "attr" && !attrKey) {
    return { error: t("rules.rulesets.attrKeyRequired") };
  }
  if (scope === "shops") {
    const rawShops =
      ruleForm.shopValues.length > 0 ? ruleForm.shopValues : splitCsv(ruleForm.values);
    const shops = [...new Set(rawShops.map((entry) => entry.trim()).filter(Boolean))];
    if (shops.length === 0) return { error: t("rules.rulesets.valuesRequired") };
    return { base: { scope, values: shops } };
  }
  if (
    (ruleForm.type === "boost" || ruleForm.type === "bury") &&
    scope === "categories" &&
    (ruleForm.parentCategory.trim() !== "" || ruleForm.subCategories.length > 0)
  ) {
    const hierarchy = serializeCategoryScope(
      ruleForm.parentCategory,
      ruleForm.subCategories,
    );
    if ("error" in hierarchy) {
      return {
        error:
          hierarchy.error === "parent_required"
            ? t("ux.rules.form.categoryParentRequired")
            : t("ux.rules.form.categorySubsRequired"),
      };
    }
    return {
      base: {
        scope,
        parent_category: hierarchy.parent_category,
        sub_categories: hierarchy.sub_categories,
      },
    };
  }
  if (
    scope === "attr" &&
    isNumericOrDateSchemaField.value &&
    (ruleForm.rangeGte.trim() !== "" || ruleForm.rangeLte.trim() !== "")
  ) {
    const isNumber = selectedSchemaField.value?.es_type === "number";
    const gteVal =
      ruleForm.rangeGte.trim() === ""
        ? undefined
        : isNumber
          ? Number(ruleForm.rangeGte.trim())
          : ruleForm.rangeGte.trim();
    const lteVal =
      ruleForm.rangeLte.trim() === ""
        ? undefined
        : isNumber
          ? Number(ruleForm.rangeLte.trim())
          : ruleForm.rangeLte.trim();
    return {
      base: {
        field_conditions: [
          {
            field: attrKey,
            op: "range",
            ...(gteVal !== undefined && (!isNumber || Number.isFinite(gteVal))
              ? { gte: gteVal }
              : {}),
            ...(lteVal !== undefined && (!isNumber || Number.isFinite(lteVal))
              ? { lte: lteVal }
              : {}),
          },
        ],
      },
    };
  }
  const values = splitCsv(ruleForm.values);
  if (values.length === 0) return { error: t("rules.rulesets.valuesRequired") };
  return {
    base: {
      scope,
      values,
      ...(scope === "attr" ? { attr_key: attrKey } : {}),
    },
  };
}

function buildPayload(type: string): { payload?: Record<string, unknown>; error?: string } {
  if (type === "rewrite") {
    const target = ruleForm.targetQuery.trim();
    if (!target) return { error: t("rules.rulesets.targetQueryRequired") };
    return { payload: { target_query: target } };
  }
  if (type === "synonym") {
    const terms = splitCsv(ruleForm.terms);
    if (terms.length < 2) return { error: t("rules.rulesets.termsRequired") };
    return {
      payload: {
        direction: ruleForm.direction === "one_way" ? "one_way" : "two_way",
        terms,
      },
    };
  }
  if (type === "fallback") {
    const minResults = Number(ruleForm.minResults);
    const strategy = ruleForm.strategy === "inject_items" ? "inject_items" : "fallback_query";
    const base = {
      min_results: Number.isInteger(minResults) && minResults > 0 ? minResults : 1,
      strategy,
    };
    if (strategy === "inject_items") {
      const itemIds = splitCsv(ruleForm.itemIds);
      if (itemIds.length === 0) return { error: t("rules.rulesets.itemIdsRequired") };
      return { payload: { ...base, item_ids: itemIds } };
    }
    const fallbackQuery = ruleForm.fallbackQuery.trim();
    if (!fallbackQuery) return { error: t("rules.rulesets.fallbackQueryRequired") };
    return { payload: { ...base, fallback_query: fallbackQuery } };
  }
  if (type === "pin") {
    const resolved = resolvePinPayload();
    if (resolved.error || !resolved.pins) {
      return { error: resolved.error ?? t("rules.rulesets.pinsRequired") };
    }
    return { payload: { pins: resolved.pins } };
  }
  if (type === "boost" || type === "bury") {
    const resolved = resolveScopeBase();
    if (resolved.error || !resolved.base) {
      return { error: resolved.error ?? t("rules.rulesets.valuesRequired") };
    }
    const mode =
      type === "boost"
        ? ruleForm.mode === "add"
          ? "add"
          : "multiply"
        : ruleForm.mode === "demote_to_bottom"
          ? "demote_to_bottom"
          : "multiply";
    const stageExtra =
      ruleForm.applyStage && ruleForm.applyStage !== "auto"
        ? { apply_stage: ruleForm.applyStage }
        : {};
    if (mode === "demote_to_bottom") {
      return { payload: { ...resolved.base, mode, ...stageExtra } };
    }
    const weight = Number(ruleForm.weight);
    if (ruleForm.weight.trim() === "" || !Number.isFinite(weight)) {
      return { error: t("rules.rulesets.weightInvalid") };
    }
    return { payload: { ...resolved.base, mode, weight, ...stageExtra } };
  }
  const resolved = resolveScopeBase();
  if (resolved.error || !resolved.base) {
    return { error: resolved.error ?? t("rules.rulesets.valuesRequired") };
  }
  return { payload: resolved.base };
}

function previewPatternList(): string[] {
  const patterns = effectiveTriggerPatterns();
  return patterns.length > 0 ? patterns : [""];
}

function previewTrigger(): string {
  if (ruleForm.matchMode === "any") return t("ux.rules.preview.triggerAny");
  const patterns = previewPatternList();
  const join = t("ux.rules.preview.patternJoin");
  if (ruleForm.matchMode === "regex") {
    const rendered = patterns
      .map((pattern) => (pattern.trim() ? `/${pattern.trim()}/` : "/…/"))
      .join(join);
    return t("ux.rules.preview.triggerRegex", { pattern: rendered });
  }
  const rendered = patterns
    .map((pattern) =>
      t("ux.rules.preview.patternTerm", { pattern: pattern.trim() || "…" }),
    )
    .join(join);
  if (ruleForm.matchMode === "exact") {
    return t("ux.rules.preview.triggerExact", { pattern: rendered });
  }
  return t("ux.rules.preview.triggerContains", { pattern: rendered });
}

function previewScopeValues(): string[] {
  if (ruleForm.scope === "shops") {
    return ruleForm.shopValues.length > 0 ? ruleForm.shopValues : splitCsv(ruleForm.values);
  }
  return splitCsv(ruleForm.values);
}

function previewTarget(): string {
  const separator = t("ux.rules.preview.targetSeparator");
  if (
    (ruleForm.type === "boost" || ruleForm.type === "bury") &&
    ruleForm.scope === "categories" &&
    (ruleForm.parentCategory.trim() !== "" || ruleForm.subCategories.length > 0)
  ) {
    return t("ux.rules.preview.targetCategoryHierarchy", {
      parent: ruleForm.parentCategory.trim() || "…",
      subcategories: ruleForm.subCategories.length
        ? ruleForm.subCategories.join(separator)
        : "…",
    });
  }
  const scope = ruleForm.scope;
  const values = previewScopeValues();
  const joined =
    values.length > 0
      ? (scope === "shops"
          ? values.map(shopDisplayName)
          : values
        ).join(separator)
      : "…";
  if (scope === "categories") return t("ux.rules.preview.targetCategories", { values: joined });
  if (scope === "brands") return t("ux.rules.preview.targetBrands", { values: joined });
  if (scope === "shops") return t("ux.rules.preview.targetShops", { values: joined });
  if (scope === "attr") {
    return t("ux.rules.preview.targetAttr", {
      attrKey: ruleForm.attrKey.trim() || "…",
      values: joined,
    });
  }
  return t("ux.rules.preview.targetItems", { values: joined });
}

function previewAction(): string {
  const type = ruleForm.type;
  const incomplete = t("ux.rules.preview.incomplete");
  if (type === "rewrite") {
    const target = ruleForm.targetQuery.trim();
    return target ? t("ux.rules.preview.rewrite", { target }) : incomplete;
  }
  if (type === "synonym") {
    const terms = splitCsv(ruleForm.terms);
    if (terms.length < 2) return incomplete;
    return t("ux.rules.preview.synonym", {
      direction:
        ruleForm.direction === "one_way"
          ? t("rules.rulesets.directionOneWay")
          : t("rules.rulesets.directionTwoWay"),
      terms: terms.join(t("ux.rules.preview.listSeparator")),
    });
  }
  if (type === "boost" || type === "bury") {
    const built = buildPayload(type);
    if (built.error) return incomplete;
    const target = previewTarget();
    if (type === "bury" && ruleForm.mode === "demote_to_bottom") {
      return t("ux.rules.preview.demoteBottom", { target });
    }
    const weightRaw = ruleForm.weight.trim();
    const weight = Number(weightRaw);
    if (weightRaw === "" || !Number.isFinite(weight)) return incomplete;
    if (type === "boost" && ruleForm.mode === "add") {
      const delta = weight >= 0 ? `+${weight}` : String(weight);
      return t("ux.rules.preview.scoreAdd", { target, delta });
    }
    return t(
      type === "bury"
        ? "ux.rules.preview.scoreBuryMultiply"
        : "ux.rules.preview.scoreMultiply",
      { target, weight: String(weight) },
    );
  }
  if (type === "pin") {
    const built = buildPayload(type);
    if (built.error || !built.payload) return incomplete;
    const rows = Array.isArray(built.payload.pins)
      ? (built.payload.pins as Array<{ item_id: string; position: number }>)
      : [];
    if (rows.length === 0) return incomplete;
    const pins = rows
      .map((row) =>
        t("ux.rules.preview.pinEntry", { item: row.item_id, position: row.position }),
      )
      .join(t("ux.rules.preview.listSeparator"));
    return t("ux.rules.preview.pin", { pins });
  }
  if (type === "fallback") {
    const built = buildPayload(type);
    if (built.error || !built.payload) return incomplete;
    const min = built.payload.min_results;
    if (built.payload.strategy === "inject_items") {
      const ids = Array.isArray(built.payload.item_ids)
        ? (built.payload.item_ids as string[]).join(t("ux.rules.preview.targetSeparator"))
        : "";
      return t("ux.rules.preview.fallbackInject", { min, items: ids || "…" });
    }
    return t("ux.rules.preview.fallbackQuery", {
      min,
      query: String(built.payload.fallback_query ?? "…"),
    });
  }
  if (type === "block" || type === "filter") {
    const built = buildPayload(type);
    if (built.error) return incomplete;
    return t(type === "block" ? "ux.rules.preview.block" : "ux.rules.preview.filter", {
      target: previewTarget(),
    });
  }
  return incomplete;
}

const rulePreviewSentence = computed(() =>
  t("ux.rules.preview.template", {
    trigger: previewTrigger(),
    action: previewAction(),
  }),
);

const rawPayloadPreview = computed(() => {
  const built = buildPayload(ruleForm.type);
  const patterns = effectiveTriggerPatterns();
  return {
    type: ruleForm.type,
    match: {
      mode: ruleForm.matchMode,
      pattern: ruleForm.matchMode === "any" ? "" : (patterns[0] ?? ruleForm.pattern.trim()),
    },
    ...(patterns.length > 1 ? { pattern_pack: patterns } : {}),
    payload: built.payload ?? { incomplete: built.error ?? true },
    priority: Number.isFinite(Number(ruleForm.priority))
      ? Number(ruleForm.priority)
      : ruleForm.priority,
    conditions: serializeConditionRows(ruleForm.conditionRows).conditions,
    starts_at: ruleForm.startsAt || null,
    expires_at: ruleForm.expiresAt || null,
    enabled: ruleForm.enabled,
    group_name: ruleForm.groupName.trim() || null,
    source_cluster_id: ruleForm.sourceClusterId.trim() || null,
  };
});

async function submitRule() {
  if (!ruleset.value) return;
  ruleError.value = "";
  const patchOp: RulePatchOp = isOverlayRuleset.value ? ruleForm.op : "add";
  const targetMainRuleId =
    patchOp === "override" || patchOp === "disable"
      ? ruleForm.targetMainRuleId.trim()
      : null;
  if ((patchOp === "override" || patchOp === "disable") && !targetMainRuleId) {
    ruleError.value = t("ux.rules.rulesets.targetMainRuleRequired");
    return;
  }
  if (patchOp === "disable" && targetMainRuleId) {
    savingRule.value = true;
    try {
      const target = mainRules.value.find((entry) => entry.id === targetMainRuleId);
      const body: RuleInputBody = {
        op: "disable",
        target_main_rule_id: targetMainRuleId,
        type: target?.type ?? ruleForm.type,
        match: target?.match ?? { mode: "any", pattern: "" },
        priority: target?.priority ?? 0,
        payload: {},
        enabled: true,
      };
      if (editingRuleId.value) {
        await rulesApi.updateRule(ruleset.value.id, editingRuleId.value, body);
        ElMessage.success(t("rules.rulesets.ruleUpdated"));
      } else {
        await rulesApi.addRule(ruleset.value.id, body);
        ElMessage.success(t("rules.rulesets.ruleAdded"));
      }
      ruleDialogVisible.value = false;
      await loadAll();
    } catch {
      ruleError.value = t("rules.rulesets.ruleAddFailed");
    } finally {
      savingRule.value = false;
    }
    return;
  }
  const patterns = effectiveTriggerPatterns();
  if (ruleForm.matchMode !== "any" && patterns.length === 0) {
    ruleError.value = t("rules.rulesets.patternRequired");
    return;
  }
  const priority = Number(ruleForm.priority);
  if (!Number.isInteger(priority)) {
    ruleError.value = t("rules.rulesets.priorityInvalid");
    return;
  }
  const built = buildPayload(ruleForm.type);
  if (built.error || !built.payload) {
    ruleError.value = built.error ?? t("rules.rulesets.ruleAddFailed");
    return;
  }
  let conditions: Record<string, string[]> = {};
  const rawConditionsTrim = ruleForm.conditionsRaw.trim();
  const canonicalConditions = canonicalConditionsText();
  if (rawConditionsTrim !== "" && rawConditionsTrim !== canonicalConditions) {
    const parsed = parseConditionsJson(ruleForm.conditionsRaw);
    if (!parsed) {
      ruleError.value = t("rules.rulesets.conditionInvalidJson");
      return;
    }
    conditions = parsed;
  } else {
    const serializedConditions = serializeConditionRows(ruleForm.conditionRows);
    if (serializedConditions.error) {
      ruleError.value =
        serializedConditions.error === "condition_key_required"
          ? t("rules.rulesets.conditionKeyRequired")
          : t("rules.rulesets.conditionValuesRequired");
      return;
    }
    conditions = serializedConditions.conditions;
  }
  const timeResult = validateRuleTimeRange(ruleForm.startsAt, ruleForm.expiresAt);
  if (timeResult.error) {
    ruleError.value =
      timeResult.error === "expiry_before_start"
        ? t("rules.rulesets.expiryBeforeStart")
        : t("rules.rulesets.timeInvalid");
    return;
  }
  const baseBody: Omit<RuleInputBody, "match"> = {
    type: ruleForm.type,
    priority,
    payload: built.payload,
    group_name: ruleForm.groupName.trim() || null,
    conditions,
    starts_at: timeResult.starts_at,
    expires_at: timeResult.expires_at,
    enabled: ruleForm.enabled,
    op: patchOp,
    target_main_rule_id: targetMainRuleId,
    source_cluster_id: ruleForm.sourceClusterId.trim() || null,
  };
  savingRule.value = true;
  try {
    if (editingRuleId.value) {
      const pattern = ruleForm.matchMode === "any" ? "" : patterns[0] ?? "";
      await rulesApi.updateRule(ruleset.value.id, editingRuleId.value, {
        ...baseBody,
        match: { mode: ruleForm.matchMode, pattern },
      });
      ElMessage.success(t("rules.rulesets.ruleUpdated"));
    } else {
      const targets = ruleForm.matchMode === "any" ? [""] : patterns;
      for (const pattern of targets) {
        const body: RuleInputBody = {
          ...baseBody,
          match: { mode: ruleForm.matchMode, pattern },
        };
        await rulesApi.addRule(ruleset.value.id, body);
      }
      ElMessage.success(t("rules.rulesets.ruleAdded"));
    }
    ruleDialogVisible.value = false;
    await loadAll();
  } catch {
    ruleError.value = editingRuleId.value
      ? t("rules.rulesets.ruleUpdateFailed")
      : t("rules.rulesets.ruleAddFailed");
  } finally {
    savingRule.value = false;
  }
}

async function toggleRuleEnabled(rule: RuleItem, enabled: boolean) {
  if (!ruleset.value) return;
  togglingRuleId.value = rule.id;
  try {
    await rulesApi.updateRule(ruleset.value.id, rule.id, { enabled });
    rule.enabled = enabled;
    ElMessage.success(t("rules.rulesets.ruleUpdated"));
  } catch {
    ElMessage.error(t("rules.rulesets.ruleUpdateFailed"));
  } finally {
    togglingRuleId.value = "";
  }
}

function openDeleteRule(rule: RuleItem) {
  deleteTarget.value = rule;
  deleteDialogVisible.value = true;
}

async function confirmDeleteRule() {
  if (!ruleset.value || !deleteTarget.value) return;
  deletingRule.value = true;
  try {
    await rulesApi.deleteRule(ruleset.value.id, deleteTarget.value.id);
    deleteDialogVisible.value = false;
    deleteTarget.value = null;
    ElMessage.success(t("rules.rulesets.ruleDeleted"));
    await loadAll();
  } catch {
    ElMessage.error(t("rules.rulesets.ruleDeleteFailed"));
  } finally {
    deletingRule.value = false;
  }
}

async function openDiagnostics() {
  if (!ruleset.value) return;
  diagnosticsVisible.value = true;
  diagnosticsLoading.value = true;
  diagnosticsError.value = "";
  diagnostics.value = null;
  try {
    diagnostics.value = await rulesApi.getRulesetDiagnostics(ruleset.value.id);
  } catch {
    diagnosticsError.value = t("p2.rules.diagnosticsLoadFailed");
  } finally {
    diagnosticsLoading.value = false;
  }
}

function locateRuleFromDiag(ruleId: string) {
  diagnosticsVisible.value = false;
  activeIntentFilter.value = "all";
  highlightRuleId.value = ruleId;
}

async function submitRelease() {
  if (!ruleset.value) return;
  creatingRelease.value = true;
  try {
    const release = await rulesApi.createReleaseDraft(ruleset.value.id, {
      target: "trafficlab",
    });
    latestReleaseVersion.value = release.ruleset_version;
    releaseVisible.value = false;
    ElMessage.success(
      t("rules.rulesets.releaseCreated", { version: release.ruleset_version }),
    );
    await loadAll();
  } catch {
    ElMessage.error(t("rules.rulesets.releaseCreateFailed"));
  } finally {
    creatingRelease.value = false;
  }
}

function rowClassName({ row }: { row: RuleItem }): string {
  return highlightRuleId.value && row.id === highlightRuleId.value ? "is-highlighted" : "";
}
</script>

<template>
  <div class="sl-stack" data-test="rules-ruleset-detail-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :breadcrumbs="breadcrumbs"
      :title="ruleset?.name ?? t('rules.rulesets.detailFallback')"
      :subtitle="t('rules.rulesets.detailSubtitle')"
      @navigate="router.push"
    >
      <template v-if="ruleset" #meta>
        <div class="sl-inline sl-wrap">
          <StatusBadge
            :label="
              isMainRuleset
                ? t('ux.rules.rulesets.mainBadge')
                : t('ux.rules.rulesets.overlayBadge')
            "
            :tone="isMainRuleset ? 'accent' : 'info'"
          />
          <StatusBadge
            v-if="ruleset.is_ephemeral"
            :label="t('ux.rules.rulesets.ephemeralBadge')"
            tone="warning"
          />
          <StatusBadge
            :label="`${ruleset.slug} · ${ruleset.active_ruleset_version ?? t('rules.releases.status.draft')}`"
            tone="neutral"
          />
        </div>
      </template>
      <template #actions>
        <ElButton
          data-test="ruleset-diagnostics-button"
          :loading="diagnosticsLoading"
          @click="openDiagnostics"
        >
          {{ t("p2.rules.diagnosticsAction") }}
        </ElButton>
        <ElButton
          data-test="ruleset-go-sandbox"
          @click="
            router.push({
              path: '/rules/sandbox',
              query: isOverlayRuleset
                ? { overlay_ruleset_id: ruleset?.id }
                : { ruleset_id: ruleset?.id },
            })
          "
        >
          {{ t("rules.ia.goSandboxAction") }}
        </ElButton>
        <ElButton
          v-if="isOverlayRuleset && !isReadOnlyRuleset"
          data-test="ruleset-archive-button"
          @click="archiveVisible = true"
        >
          {{ t("ux.rules.rulesets.archiveAction") }}
        </ElButton>
        <ElButton
          v-if="isOverlayRuleset && !isReadOnlyRuleset"
          type="primary"
          data-test="ruleset-absorb-button"
          @click="openAbsorbDialog"
        >
          {{ t("ux.rules.rulesets.absorbAction") }}
        </ElButton>
        <ElButton
          v-if="!isReadOnlyRuleset"
          data-test="ruleset-create-release"
          @click="releaseVisible = true"
        >
          {{ t("rules.rulesets.createReleaseAction") }}
        </ElButton>
        <ElButton
          v-if="!isReadOnlyRuleset"
          :type="isMainRuleset ? 'primary' : 'default'"
          data-test="ruleset-add-rule"
          @click="openAddRule"
        >
          {{ t("rules.rulesets.addRuleAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <div
      v-if="latestReleaseVersion"
      class="sl-banner sl-banner--success sl-inline sl-between"
      data-test="ruleset-release-result"
    >
      <span>{{ t("rules.rulesets.releaseCreated", { version: latestReleaseVersion }) }}</span>
      <ElButton size="small" link @click="router.push('/rules/releases')">
        {{ t("rules.rulesets.goReleasesAction") }} →
      </ElButton>
    </div>

    <ErrorState
      v-if="loadError"
      :title="t('common.loadingFailed')"
      :description="loadError"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />

    <template v-else>
      <div
        v-if="isOverlayRuleset && ruleset?.lifecycle_status === 'absorbed'"
        class="sl-banner sl-banner--success sl-inline sl-between"
        data-test="ruleset-absorbed-banner"
      >
        <span>
          {{
            t("ux.rules.rulesets.absorbedBanner", {
              date: ruleset.absorbed_at ? ruleset.absorbed_at.slice(0, 10) : "—",
              version: ruleset.absorbed_into_version ?? "—",
            })
          }}
        </span>
        <ElButton
          size="small"
          link
          @click="router.push('/rules/rulesets')"
        >
          {{ t("ux.rules.rulesets.newOverlayFromMain") }} →
        </ElButton>
      </div>
      <div
        v-else-if="isOverlayRuleset && ruleset?.lifecycle_status === 'archived'"
        class="sl-banner sl-inline sl-between"
        data-test="ruleset-archived-banner"
      >
        <span>{{ t("ux.rules.rulesets.archivedBanner") }}</span>
        <ElButton
          size="small"
          link
          @click="router.push('/rules/rulesets')"
        >
          {{ t("ux.rules.rulesets.newOverlayFromMain") }} →
        </ElButton>
      </div>

      <section class="sl-card sl-stack">
        <div class="sl-inline sl-between">
          <ElTabs v-model="activeIntentFilter" data-test="ruleset-intent-tabs">
            <ElTabPane
              :label="t('ux.rules.intent.tabAll', { count: rules.length })"
              name="all"
            />
            <ElTabPane
              v-for="group in RULE_INTENT_GROUPS"
              :key="group"
              :label="intentTabLabel(group)"
              :name="group"
            />
          </ElTabs>
          <ElInput
            v-model="searchKeyword"
            clearable
            style="max-width: 240px"
            :placeholder="t('rules.rulesets.searchPlaceholder')"
            data-test="ruleset-search-input"
          />
        </div>

        <ElTable
          :data="filteredRules"
          v-loading="loading"
          row-key="id"
          :row-class-name="rowClassName"
          :empty-text="t('rules.rulesets.rulesEmpty')"
          style="width: 100%"
          data-test="ruleset-rules-table"
        >
          <ElTableColumn :label="t('rules.rulesets.colRuleType')" width="132">
            <template #default="{ row }">
              <div class="sl-stack rule-type-cell">
                <span>{{ typeLabel(row.type) }}</span>
                <span class="sl-field__hint" :data-test="`rule-intent-${row.id}`">
                  {{ intentGroupLabel(ruleIntentGroupForType(row.type)) }}
                </span>
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colHook')" width="112">
            <template #default="{ row }">
              <span :data-test="`rule-hook-${row.id}`">
                <StatusBadge
                  :label="hookLabel(hookForRuleType(row.type))"
                  :tone="hookTone(row.type)"
                />
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colMatch')" min-width="160">
            <template #default="{ row }">
              {{ matchModeLabel(row.match?.mode) }} · {{ row.match?.pattern || "*" }}
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colPayload')" min-width="200">
            <template #default="{ row }">
              <span>{{ rulePayloadText(row as RuleItem) }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colPriority')" prop="priority" width="84" />
          <ElTableColumn :label="t('p2.rules.colGroup')" width="120">
            <template #default="{ row }">{{ row.group_name ?? "—" }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('p2.rules.colConditions')" min-width="140">
            <template #default="{ row }">
              <div
                v-if="conditionBadges(row.conditions).length > 0"
                class="sl-inline sl-wrap"
                :data-test="`rule-conditions-${row.id}`"
              >
                <StatusBadge
                  v-for="badge in conditionBadges(row.conditions)"
                  :key="badge.key"
                  :label="badge.text"
                  tone="info"
                />
              </div>
              <span v-else>—</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colEnabled')" width="84">
            <template #default="{ row }">
              <ElSwitch
                :model-value="Boolean(row.enabled)"
                :loading="togglingRuleId === row.id"
                :data-test="`rule-toggle-${row.id}`"
                @update:model-value="(val) => toggleRuleEnabled(row as RuleItem, Boolean(val))"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colActions')" width="124">
            <template #default="{ row }">
              <div class="sl-inline">
                <ElButton
                  size="small"
                  link
                  :disabled="isReadOnlyRuleset"
                  :data-test="`rule-edit-${row.id}`"
                  @click="openEditRule(row as RuleItem)"
                >
                  {{ t("rules.rulesets.editRuleAction") }}
                </ElButton>
                <ElButton
                  size="small"
                  type="danger"
                  link
                  :disabled="isReadOnlyRuleset"
                  :data-test="`rule-delete-${row.id}`"
                  @click="openDeleteRule(row as RuleItem)"
                >
                  {{ t("rules.rulesets.deleteRuleAction") }}
                </ElButton>
              </div>
            </template>
          </ElTableColumn>
        </ElTable>
      </section>

      <section
        v-if="isMainRuleset"
        class="sl-card sl-stack"
        data-test="ruleset-merge-history"
      >
        <h2 class="sl-card__title">{{ t("ux.rules.rulesets.mergeHistoryTitle") }}</h2>
        <p v-if="mergeBatches.length === 0" class="sl-field__hint">
          {{ t("ux.rules.rulesets.mergeHistoryEmpty") }}
        </p>
        <ElTable v-else :data="mergeBatches" row-key="id" style="width: 100%" data-test="merge-batches-table">
          <ElTableColumn :label="t('rules.releases.colVersion')" width="200">
            <template #default="{ row }">
              <span class="sl-mono">{{ row.target_main_version }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.rules.rulesets.colLifecycle')" width="120">
            <template #default="{ row }">
              <StatusBadge
                :label="
                  row.action_type === 'revert_batch'
                    ? t('ux.rules.rulesets.actionRevert')
                    : row.action_type === 'split_edit'
                      ? t('ux.rules.rulesets.actionSplit')
                      : t('ux.rules.rulesets.actionAbsorb')
                "
                :tone="
                  row.action_type === 'revert_batch'
                    ? 'warning'
                    : row.action_type === 'split_edit'
                      ? 'info'
                      : 'success'
                "
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.rules.rulesets.sourceOverlayCol')" min-width="200">
            <template #default="{ row }">
              <span class="sl-mono">{{ row.source_overlay_version ?? "—" }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn label="Diff" min-width="200">
            <template #default="{ row }">
              {{
                t("ux.rules.rulesets.batchDiffSummary", {
                  added: (row.diff_summary?.added ?? []).length,
                  overridden: (row.diff_summary?.overridden ?? []).length,
                  disabled: (row.diff_summary?.disabled ?? []).length,
                })
              }}
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('common.actions')" width="120" fixed="right">
            <template #default="{ row }">
              <ElButton
                size="small"
                link
                :data-test="`merge-batch-open-${row.id}`"
                @click="openBatchDialog(row as RuleMergeBatch)"
              >
                {{ t("common.view") }}
              </ElButton>
            </template>
          </ElTableColumn>
        </ElTable>
      </section>
    </template>

    <!-- Add / Edit Rule Modal -->
    <ElDialog
      v-model="ruleDialogVisible"
      :title="editingRuleId ? t('rules.rulesets.editRuleTitle') : t('rules.rulesets.addRuleTitle')"
      width="680px"
      :close-on-click-modal="false"
      data-test="rule-add-dialog"
    >
      <div class="sl-stack">
        <div class="rule-preview-banner" data-test="rule-form-preview" aria-live="polite">
          <span class="sl-field__label">{{ t("ux.rules.form.previewLabel") }}</span>
          <p class="rule-preview-banner__text">{{ rulePreviewSentence }}</p>
        </div>

        <div v-if="isOverlayRuleset" class="sl-form-grid sl-form-grid--two" data-test="rule-form-patch-section">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("ux.rules.rulesets.patchOpLabel") }}</span>
            <ElSelect
              v-model="ruleForm.op"
              data-test="rule-form-op"
              :placeholder="t('ux.rules.rulesets.patchOpLabel')"
            >
              <ElOption value="add" :label="t('ux.rules.rulesets.patchOpAdd')" />
              <ElOption value="override" :label="t('ux.rules.rulesets.patchOpOverride')" />
              <ElOption value="disable" :label="t('ux.rules.rulesets.patchOpDisable')" />
            </ElSelect>
          </label>
          <label v-if="ruleForm.op === 'override' || ruleForm.op === 'disable'" class="sl-field">
            <span class="sl-field__label">{{ t("ux.rules.rulesets.targetMainRuleLabel") }}</span>
            <ElSelect
              v-model="ruleForm.targetMainRuleId"
              filterable
              style="width: 100%"
              :placeholder="t('ux.rules.rulesets.targetMainRulePlaceholder')"
              data-test="rule-form-target-main-rule"
            >
              <ElOption
                v-for="mRule in mainRules"
                :key="mRule.id"
                :label="`${mRule.type} · ${mRule.match?.pattern || '*'} (${mRule.id})`"
                :value="mRule.id"
              />
            </ElSelect>
          </label>
        </div>

        <FormSection
          :title="t('ux.rules.form.triggerTitle')"
          :description="t('ux.rules.form.triggerDesc')"
          step="1"
          test-id="rule-form-section-trigger"
        >
          <div class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.formMatchMode") }}</span>
              <ElSelect
                v-model="ruleForm.matchMode"
                data-test="rule-form-match-mode"
                :placeholder="t('rules.rulesets.formMatchMode')"
              >
                <ElOption value="exact" :label="matchModeLabel('exact')" />
                <ElOption value="contains" :label="matchModeLabel('contains')" />
                <ElOption value="regex" :label="matchModeLabel('regex')" />
                <ElOption value="any" :label="matchModeLabel('any')" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.formPattern") }}</span>
              <ElInput
                v-model="ruleForm.pattern"
                :disabled="ruleForm.matchMode === 'any'"
                :placeholder="t('rules.rulesets.formPatternPlaceholder')"
                data-test="rule-form-pattern"
              />
            </label>
          </div>
          <div v-if="!editingRuleId && ruleForm.matchMode !== 'any'" class="sl-field">
            <span class="sl-field__label">{{ t("ux.rules.form.triggerPackLabel") }}</span>
            <div class="sl-inline">
              <ElInput
                v-model="ruleForm.triggerPackInput"
                :placeholder="t('ux.rules.form.triggerPackPlaceholder')"
                data-test="rule-form-pattern-pack"
                @keyup.enter="addTriggerPack"
              />
              <ElButton
                size="small"
                data-test="rule-form-pattern-pack-add"
                @click="addTriggerPack"
              >
                {{ t("ux.rules.form.triggerPackAdd") }}
              </ElButton>
            </div>
            <span class="sl-field__hint">{{ t("ux.rules.form.triggerPackHint") }}</span>
            <div
              v-if="ruleForm.extraPatterns.length > 0"
              class="sl-inline sl-wrap"
              data-test="rule-form-pattern-pack-list"
            >
              <span
                v-for="(term, index) in ruleForm.extraPatterns"
                :key="`${term}-${index}`"
                class="rule-trigger-chip"
                :data-test="`rule-form-pattern-chip-${index}`"
              >
                <span>{{ term }}</span>
                <button
                  type="button"
                  class="rule-trigger-chip__remove"
                  :aria-label="t('ux.rules.form.triggerPackRemove')"
                  :data-test="`rule-form-pattern-chip-remove-${index}`"
                  @click="removeTriggerTerm(index)"
                >
                  ×
                </button>
              </span>
            </div>
            <span v-else class="sl-field__hint" data-test="rule-form-pattern-pack-empty">
              {{ t("ux.rules.form.triggerPackEmpty") }}
            </span>
          </div>
        </FormSection>

        <FormSection
          :title="t('ux.rules.form.actionTitle')"
          :description="t('ux.rules.form.actionDesc')"
          step="2"
          test-id="rule-form-section-action"
        >
          <div
            class="rule-intent-grid"
            role="radiogroup"
            :aria-label="t('ux.rules.intent.label')"
          >
            <button
              v-for="group in RULE_INTENT_GROUPS"
              :key="group"
              type="button"
              class="rule-intent-option"
              :class="{ 'is-active': selectedIntentGroup === group }"
              role="radio"
              :aria-checked="selectedIntentGroup === group"
              :data-test="`rule-intent-${group}`"
              @click="selectIntentGroup(group)"
            >
              <strong>{{ intentGroupLabel(group) }}</strong>
              <span class="sl-field__hint">{{ intentGroupHint(group) }}</span>
            </button>
          </div>

          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.formRuleType") }}</span>
            <ElSelect
              v-model="ruleForm.type"
              data-test="rule-form-type"
              @change="onRuleTypeChange"
              :placeholder="t('rules.rulesets.formRuleType')"
            >
              <ElOptionGroup v-for="group in RULE_INTENT_GROUPS" :key="group" :label="intentGroupLabel(group)">
                <ElOption v-for="type in ruleTypesForIntentGroup(group)" :key="type" :value="type" :label="typeLabel(type)" />
              </ElOptionGroup>
            </ElSelect>
          </label>

          <template v-if="ruleForm.type === 'rewrite'">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldTargetQuery") }}</span>
              <ElInput v-model="ruleForm.targetQuery" data-test="rule-payload-target-query" />
            </label>
          </template>
          <template v-else-if="ruleForm.type === 'synonym'">
            <div class="sl-form-grid sl-form-grid--two">
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.rulesets.fieldDirection") }}</span>
                <ElSelect
                  v-model="ruleForm.direction"
                  data-test="rule-payload-direction"
                  :placeholder="t('rules.rulesets.fieldDirection')"
                >
                  <ElOption value="two_way" :label="t('rules.rulesets.directionTwoWay')" />
                  <ElOption value="one_way" :label="t('rules.rulesets.directionOneWay')" />
                </ElSelect>
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.rulesets.fieldTerms") }}</span>
                <ElInput
                  v-model="ruleForm.terms"
                  :placeholder="t('rules.rulesets.fieldTermsPlaceholder')"
                  data-test="rule-payload-terms"
                />
              </label>
            </div>
          </template>
          <template v-else-if="ruleForm.type === 'fallback'">
            <div class="sl-form-grid sl-form-grid--two">
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.rulesets.fieldMinResults") }}</span>
                <ElInput v-model="ruleForm.minResults" data-test="rule-payload-min-results" />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.rulesets.fieldStrategy") }}</span>
                <ElSelect
                  v-model="ruleForm.strategy"
                  data-test="rule-payload-strategy"
                  :placeholder="t('rules.rulesets.fieldStrategy')"
                >
                  <ElOption value="fallback_query" :label="t('rules.rulesets.strategyFallbackQuery')" />
                  <ElOption value="inject_items" :label="t('rules.rulesets.strategyInjectItems')" />
                </ElSelect>
              </label>
            </div>
            <label v-if="ruleForm.strategy === 'inject_items'" class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldItemIds") }}</span>
              <ElInput
                v-model="ruleForm.itemIds"
                :placeholder="t('rules.rulesets.fieldItemIdsPlaceholder')"
                data-test="rule-payload-item-ids"
              />
            </label>
            <label v-else class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldFallbackQuery") }}</span>
              <ElInput
                v-model="ruleForm.fallbackQuery"
                :placeholder="t('rules.rulesets.fieldFallbackQueryPlaceholder')"
                data-test="rule-payload-fallback-query"
              />
            </label>
          </template>
          <template v-else-if="ruleForm.type === 'pin'">
            <div class="sl-stack" data-test="rule-pins-editor">
              <div class="sl-inline sl-between">
                <span class="sl-field__label">{{ t("rules.rulesets.pinsTitle") }}</span>
                <ElButton size="small" data-test="rule-pin-add" @click="addPinRow">
                  {{ t("rules.rulesets.pinAdd") }}
                </ElButton>
              </div>
              <div
                v-for="(row, index) in ruleForm.pinRows"
                :key="`pin-${index}`"
                class="sl-form-grid sl-form-grid--two"
              >
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("rules.rulesets.pinItemLabel") }}</span>
                  <ElInput
                    v-model="row.item_id"
                    placeholder="sku_1"
                    :data-test="`rule-pin-row-${index}-item`"
                  />
                </label>
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("rules.rulesets.pinPositionLabel") }}</span>
                  <div class="sl-inline">
                    <ElInput
                      v-model="row.position"
                      type="number"
                      min="1"
                      :data-test="`rule-pin-row-${index}-position`"
                    />
                    <ElButton
                      size="small"
                      link
                      type="danger"
                      :data-test="`rule-pin-remove-${index}`"
                      @click="removePinRow(index)"
                    >
                      {{ t("rules.rulesets.pinRemove") }}
                    </ElButton>
                  </div>
                </label>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="sl-form-grid sl-form-grid--two">
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.rulesets.fieldScope") }}</span>
                <ElSelect
                  v-model="ruleForm.scope"
                  data-test="rule-payload-scope"
                  @change="onScopeChange"
                  :placeholder="t('rules.rulesets.fieldScope')"
                >
                  <ElOption v-for="scope in scopeOptionsForType" :key="scope" :value="scope" :label="scopeLabel(scope)" />
                </ElSelect>
              </label>
              <label
                v-if="!usesShopScope && !usesCategoryHierarchy"
                class="sl-field"
              >
                <span class="sl-field__label">{{ t("rules.rulesets.fieldValues") }}</span>
                <ElInput
                  v-model="ruleForm.values"
                  :placeholder="t('rules.rulesets.fieldValuesPlaceholder')"
                  data-test="rule-payload-values"
                />
              </label>
            </div>

            <div
              v-if="usesCategoryHierarchy"
              class="sl-surface-muted sl-stack rule-category-cascade"
            >
              <div class="sl-form-grid sl-form-grid--two">
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("ux.rules.form.categoryParentLabel") }}</span>
                  <ElSelect
                    v-model="ruleForm.parentCategory"
                    filterable
                    allow-create
                    default-first-option
                    clearable
                    :placeholder="t('ux.rules.form.categoryParentPlaceholder')"
                    style="width: 100%"
                    data-test="rule-payload-category-parent"
                    @change="onCategoryParentChange"
                  >
                    <ElOption
                      v-for="name in categoryParentOptions"
                      :key="name"
                      :label="name"
                      :value="name"
                    />
                  </ElSelect>
                </label>
                <label class="sl-field">
                  <span class="sl-field__label">{{ t("ux.rules.form.categorySubsLabel") }}</span>
                  <ElSelect
                    v-model="ruleForm.subCategories"
                    multiple
                    filterable
                    allow-create
                    default-first-option
                    :disabled="!ruleForm.parentCategory.trim()"
                    :placeholder="t('ux.rules.form.categorySubsPlaceholder')"
                    style="width: 100%"
                    data-test="rule-payload-category-subs"
                  >
                    <ElOption
                      v-for="sub in subCategoryOptions"
                      :key="sub"
                      :label="sub"
                      :value="sub"
                    />
                  </ElSelect>
                </label>
              </div>
              <span class="sl-field__hint">{{ t("ux.rules.form.categoryHierarchyHint") }}</span>
              <details
                class="sl-advanced-json rule-inline-disclosure"
                data-test="rule-payload-category-flat"
              >
                <summary class="sl-advanced-json__summary">
                  {{ t("ux.rules.form.categoryFlatLabel") }}
                </summary>
                <div class="sl-advanced-json__body">
                  <span class="sl-field__hint">{{ t("ux.rules.form.categoryFlatHint") }}</span>
                  <ElInput
                    v-model="ruleForm.values"
                    :placeholder="t('rules.rulesets.fieldValuesPlaceholder')"
                    data-test="rule-payload-values"
                  />
                </div>
              </details>
            </div>

            <label v-if="usesShopScope && hasCatalogShops" class="sl-field">
              <span class="sl-field__label">{{ t("ux.rules.form.shopLabel") }}</span>
              <ElSelect
                v-model="ruleForm.shopValues"
                multiple
                filterable
                allow-create
                default-first-option
                :reserve-keyword="false"
                :placeholder="t('ux.rules.form.shopPlaceholder')"
                style="width: 100%"
                data-test="rule-payload-shops"
              >
                <ElOption
                  v-for="shop in shopSelectOptions"
                  :key="shop.value"
                  :label="shop.label"
                  :value="shop.value"
                />
              </ElSelect>
              <span class="sl-field__hint">{{ t("ux.rules.form.shopManualAdd") }}</span>
            </label>
            <label v-else-if="usesShopScope" class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldValues") }}</span>
              <ElInput
                v-model="ruleForm.values"
                :placeholder="t('ux.rules.form.shopEmptyOptions')"
                data-test="rule-payload-values"
              />
              <span class="sl-field__hint">{{ t("ux.rules.form.shopEmptyOptions") }}</span>
            </label>

            <label v-if="ruleForm.scope === 'attr'" class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldAttrKey") }}</span>
              <ElSelect
                v-if="(scopeOptions.schema_fields ?? []).length > 0"
                :model-value="ruleForm.attrKey"
                filterable
                allow-create
                clearable
                :placeholder="t('rules.rulesets.schemaFieldSelectPlaceholder')"
                style="width: 100%; margin-bottom: 6px"
                data-test="rule-payload-schema-field"
                @update:model-value="onSchemaFieldPick(String($event ?? ''))"
              >
                <ElOption
                  v-for="field in scopeOptions.schema_fields ?? []"
                  :key="field.logical_name"
                  :label="`${field.display_name || field.logical_name} (${field.es_type})`"
                  :value="field.logical_name"
                />
              </ElSelect>
              <ElInput
                v-model="ruleForm.attrKey"
                :placeholder="t('rules.rulesets.fieldAttrKeyPlaceholder')"
                data-test="rule-payload-attr-key"
              />
              <div
                v-if="isNumericOrDateSchemaField"
                class="sl-form-grid sl-form-grid--two"
                style="margin-top: 8px"
              >
                <ElInput
                  v-model="ruleForm.rangeGte"
                  :placeholder="t('rules.rulesets.rangeGtePlaceholder')"
                  data-test="rule-payload-range-gte"
                />
                <ElInput
                  v-model="ruleForm.rangeLte"
                  :placeholder="t('rules.rulesets.rangeLtePlaceholder')"
                  data-test="rule-payload-range-lte"
                />
              </div>
              <div v-else-if="isBooleanSchemaField" class="sl-inline" style="gap: 8px; margin-top: 8px">
                <ElButton size="small" @click="ruleForm.values = 'true'">true</ElButton>
                <ElButton size="small" @click="ruleForm.values = 'false'">false</ElButton>
              </div>
              <span
                v-if="(scopeOptions.schema_fields ?? []).length > 0"
                class="sl-field__hint"
              >
                {{
                  t("rules.rulesets.schemaFieldsHint", {
                    fields: (scopeOptions.schema_fields ?? [])
                      .map((f) => `${f.logical_name}(${f.es_type})`)
                      .join(", "),
                  })
                }}
              </span>
            </label>

            <div
              v-if="ruleForm.type === 'boost' || ruleForm.type === 'bury'"
              class="sl-form-grid sl-form-grid--two"
            >
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.rulesets.fieldMode") }}</span>
                <ElSelect
                  v-model="ruleForm.mode"
                  data-test="rule-payload-mode"
                  :placeholder="t('rules.rulesets.fieldMode')"
                >
                  <template v-if="ruleForm.type === 'boost'">
                    <ElOption value="multiply" :label="modeLabel('multiply')" />
                    <ElOption value="add" :label="modeLabel('add')" />
                  </template>
                  <template v-else>
                    <ElOption value="multiply" :label="modeLabel('multiply')" />
                    <ElOption value="demote_to_bottom" :label="modeLabel('demote_to_bottom')" />
                  </template>
                </ElSelect>
              </label>
              <label v-if="ruleForm.mode !== 'demote_to_bottom'" class="sl-field">
                <span class="sl-field__label">{{ t("rules.rulesets.fieldWeight") }}</span>
                <ElInput v-model="ruleForm.weight" data-test="rule-payload-weight" />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.rulesets.fieldApplyStage") }}</span>
                <ElSelect
                  v-model="ruleForm.applyStage"
                  data-test="rule-form-apply-stage"
                  :placeholder="t('rules.rulesets.fieldApplyStage')"
                >
                  <ElOption value="auto" :label="t('rules.rulesets.applyStageAuto')" />
                  <ElOption value="recall_pushdown" :label="t('rules.rulesets.applyStageRecall')" />
                  <ElOption value="post_rank" :label="t('rules.rulesets.applyStagePostRank')" />
                </ElSelect>
              </label>
            </div>
          </template>
        </FormSection>

        <FormSection
          :title="t('ux.rules.form.advancedTitle')"
          :description="t('ux.rules.form.advancedDesc')"
          step="3"
          collapsible
          test-id="rule-form-section-advanced"
        >
          <div class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.formPriority") }}</span>
              <ElInput v-model="ruleForm.priority" data-test="rule-form-priority" />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.formSourceCluster") }}</span>
              <ElSelect
                v-model="ruleForm.sourceClusterId"
                filterable
                clearable
                :loading="clustersLoading"
                :placeholder="t('rules.rulesets.sourceClusterSearchPlaceholder')"
                style="width: 100%"
                data-test="rule-form-source-cluster"
              >
                <ElOption
                  v-for="option in sourceClusterOptions"
                  :key="option.value"
                  :label="option.label"
                  :value="option.value"
                />
              </ElSelect>
            </label>
          </div>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("p2.rules.groupNameLabel") }}</span>
            <ElInput v-model="ruleForm.groupName" data-test="rule-form-group-name" />
          </label>
          <div class="sl-stack" data-test="rule-conditions-editor">
            <div class="sl-inline sl-between">
              <span class="sl-field__label">{{ t("rules.rulesets.conditionsLabel") }}</span>
              <ElButton size="small" data-test="rule-condition-add" @click="addConditionRow">
                {{ t("rules.rulesets.conditionAdd") }}
              </ElButton>
            </div>
            <div
              v-for="(row, index) in ruleForm.conditionRows"
              :key="`cond-${index}`"
              class="sl-form-grid sl-form-grid--two"
            >
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.rulesets.conditionKeyLabel") }}</span>
                <ElSelect
                  v-model="row.key"
                  :data-test="`rule-condition-row-${index}-field`"
                  :placeholder="t('rules.rulesets.conditionKeyLabel')"
                >
                  <ElOption v-for="key in RULE_CONDITION_KEYS" :key="key" :value="key" :label="conditionKeyLabel(key)" />
                </ElSelect>
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.rulesets.conditionValueLabel") }}</span>
                <div class="sl-inline">
                  <ElInput
                    v-model="row.values"
                    :placeholder="t('rules.rulesets.conditionValuePlaceholder')"
                    :data-test="`rule-condition-row-${index}-value`"
                  />
                  <ElButton
                    size="small"
                    link
                    type="danger"
                    :data-test="`rule-condition-remove-${index}`"
                    @click="removeConditionRow(index)"
                  >
                    {{ t("rules.rulesets.conditionRemove") }}
                  </ElButton>
                </div>
              </label>
            </div>
          </div>
          <div class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.formStartsAt") }}</span>
              <div data-test="rule-form-starts-at">
                <ElDatePicker
                  v-model="ruleForm.startsAt"
                  type="datetime"
                  value-format="YYYY-MM-DDTHH:mm:ssZ"
                  :placeholder="t('rules.rulesets.dateTimePlaceholder')"
                  style="width: 100%"
                />
              </div>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.formExpiresAt") }}</span>
              <div data-test="rule-form-expires-at">
                <ElDatePicker
                  v-model="ruleForm.expiresAt"
                  type="datetime"
                  value-format="YYYY-MM-DDTHH:mm:ssZ"
                  :placeholder="t('rules.rulesets.dateTimePlaceholder')"
                  style="width: 100%"
                />
              </div>
            </label>
          </div>
          <label class="sl-inline" style="gap: 8px">
            <ElSwitch v-model="ruleForm.enabled" data-test="rule-form-enabled" />
            <span class="sl-field__label">{{ t("rules.rulesets.formEnabled") }}</span>
          </label>
          <AdvancedJsonDisclosure
            :title="t('rules.rulesets.advancedFallbackTitle')"
            test-id="rule-advanced-fallback"
          >
            <p class="sl-field__hint">{{ t("rules.rulesets.advancedFallbackHint") }}</p>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("p2.rules.conditionsLabel") }}</span>
              <ElInput
                v-model="ruleForm.conditionsRaw"
                type="textarea"
                :rows="2"
                placeholder='{"device":["mobile"]}'
                data-test="rule-form-conditions"
              />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldPins") }}</span>
              <textarea
                v-model="ruleForm.pinsRaw"
                class="sl-textarea"
                rows="2"
                :placeholder="t('rules.rulesets.fieldPinsPlaceholder')"
                data-test="rule-payload-pins"
              />
            </label>
          </AdvancedJsonDisclosure>
          <AdvancedJsonDisclosure
            :title="t('ux.rules.form.rawJsonTitle')"
            test-id="rule-payload-json-preview"
            :value="rawPayloadPreview"
          />
        </FormSection>

        <p v-if="ruleError" class="sl-form-error" role="alert" data-test="rule-form-error">
          {{ ruleError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="ruleDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="savingRule"
          data-test="rule-form-submit"
          @click="submitRule"
        >
          {{ editingRuleId ? t("common.save") : t("rules.rulesets.addRuleAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Delete Rule Confirmation Dialog -->
    <ElDialog
      v-model="deleteDialogVisible"
      :title="t('rules.rulesets.deleteRuleTitle')"
      width="460px"
      :close-on-click-modal="false"
      data-test="rule-delete-dialog"
    >
      <div v-if="deleteTarget" class="sl-stack">
        <p class="sl-card__description">{{ t("rules.rulesets.deleteRuleHint") }}</p>
        <div class="sl-inline sl-wrap">
          <StatusBadge :label="typeLabel(deleteTarget.type)" tone="warning" />
          <strong>{{ matchModeLabel(deleteTarget.match?.mode) }} · {{ deleteTarget.match?.pattern || "*" }}</strong>
        </div>
        <span class="sl-field__hint">{{ rulePayloadText(deleteTarget) }}</span>
      </div>
      <template #footer>
        <ElButton @click="deleteDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="danger"
          :loading="deletingRule"
          data-test="rule-delete-confirm"
          @click="confirmDeleteRule"
        >
          {{ t("rules.rulesets.deleteRuleConfirm") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Diagnostics Modal -->
    <ElDialog
      v-model="diagnosticsVisible"
      :title="t('p2.rules.diagnosticsTitle')"
      width="580px"
      data-test="ruleset-diagnostics-dialog"
    >
      <p v-if="diagnosticsError" class="sl-form-error">{{ diagnosticsError }}</p>
      <div v-else-if="diagnostics" class="sl-stack">
        <div class="sl-inline sl-wrap">
          <StatusBadge :label="t('rules.ia.diagTotal', { count: diagnostics.summary?.total_rules ?? 0 })" tone="info" />
          <StatusBadge :label="t('rules.ia.diagExpired', { count: diagnostics.summary?.expired_count ?? diagnostics.expired_rules?.length ?? 0 })" tone="warning" />
          <StatusBadge :label="t('rules.ia.diagShadowed', { count: diagnostics.summary?.shadowed_count ?? diagnostics.shadowed_rules?.length ?? 0 })" tone="danger" />
          <StatusBadge :label="t('rules.ia.diagDisabled', { count: diagnostics.summary?.disabled_count ?? diagnostics.disabled_rules?.length ?? 0 })" tone="neutral" />
        </div>
        <div v-for="entry in diagnostics.expired_rules ?? []" :key="`exp-${entry.rule_id}`" class="sl-surface-muted sl-inline sl-between">
          <div>
            <strong>{{ entry.rule_id }}</strong> · <StatusBadge :label="t('rules.ia.diagExpiredBadge')" tone="warning" />
            <p class="sl-field__hint">{{ matchModeLabel(entry.match_mode) }} {{ entry.match_pattern || "*" }} · {{ entry.reason || entry.expires_at }}</p>
          </div>
          <ElButton size="small" link @click="locateRuleFromDiag(entry.rule_id)">
            {{ t("rules.rulesets.locateRule") }}
          </ElButton>
        </div>
        <div v-for="entry in diagnostics.shadowed_rules ?? []" :key="`shd-${entry.rule_id}`" class="sl-surface-muted sl-inline sl-between">
          <div>
            <strong>{{ entry.rule_id }}</strong> · <StatusBadge :label="t('rules.ia.diagShadowedBadge')" tone="danger" />
            <p class="sl-field__hint">{{ matchModeLabel(entry.match_mode) }} {{ entry.match_pattern || "*" }} · {{ entry.shadowed_by }}</p>
          </div>
          <ElButton size="small" link @click="locateRuleFromDiag(entry.rule_id)">
            {{ t("rules.rulesets.locateRule") }}
          </ElButton>
        </div>
        <div v-for="entry in diagnostics.disabled_rules ?? []" :key="`dis-${entry.rule_id}`" class="sl-surface-muted sl-inline sl-between">
          <div>
            <strong>{{ entry.rule_id }}</strong> · <StatusBadge :label="t('rules.ia.diagDisabledBadge')" tone="neutral" />
            <p class="sl-field__hint">{{ matchModeLabel(entry.match_mode) }} {{ entry.match_pattern || "*" }}</p>
          </div>
          <ElButton size="small" link @click="locateRuleFromDiag(entry.rule_id)">
            {{ t("rules.rulesets.locateRule") }}
          </ElButton>
        </div>
      </div>
      <template #footer>
        <ElButton @click="diagnosticsVisible = false">{{ t("rules.ia.closeAction") }}</ElButton>
      </template>
    </ElDialog>

    <!-- Create Release Modal -->
    <ElDialog
      v-model="releaseVisible"
      :title="t('rules.rulesets.createReleaseAction')"
      width="460px"
      :close-on-click-modal="false"
      data-test="ruleset-release-dialog"
    >
      <p class="sl-card__description">{{ t("rules.rulesets.detailSubtitle") }}</p>
      <template #footer>
        <ElButton @click="releaseVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="creatingRelease"
          data-test="ruleset-release-confirm"
          @click="submitRelease"
        >
          {{ t("rules.ia.confirmCreate") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Absorb Overlay into Main Modal -->
    <ElDialog
      v-model="absorbVisible"
      :title="t('ux.rules.rulesets.absorbDialogTitle')"
      width="680px"
      align-center
      :close-on-click-modal="false"
      data-test="ruleset-absorb-dialog"
    >
      <div v-loading="absorbLoading" class="sl-stack">
        <template v-if="absorbPreview">
          <div v-if="absorbPreview.drifted" class="sl-banner sl-banner--warning">
            {{
              t("ux.rules.rulesets.absorbDriftWarning", {
                base: absorbPreview.base_main_version ?? "—",
                current: absorbPreview.current_main_version ?? "—",
              })
            }}
          </div>
          <div class="sl-inline sl-wrap">
            <StatusBadge
              :label="t('ux.rules.rulesets.absorbAdded', { count: absorbPreview.diff_summary.added.length })"
              tone="success"
            />
            <StatusBadge
              :label="t('ux.rules.rulesets.absorbOverridden', { count: absorbPreview.diff_summary.overridden.length })"
              tone="info"
            />
            <StatusBadge
              :label="t('ux.rules.rulesets.absorbDisabled', { count: absorbPreview.diff_summary.disabled.length })"
              tone="warning"
            />
          </div>
          <div v-if="absorbPreview.conflicts.blocking.length > 0" class="sl-form-error">
            {{ t("ux.rules.rulesets.absorbBlockingError") }}
          </div>
          <div v-if="absorbPreview.conflicts.warnings.length > 0" class="sl-surface-muted sl-stack" style="padding: 10px 12px">
            <span
              v-for="(warn, idx) in absorbPreview.conflicts.warnings"
              :key="idx"
              class="sl-field__hint"
            >
              ⚠ {{ warn.code }} · {{ (warn.rule_ids as string[] | undefined)?.join(", ") ?? "" }}
            </span>
          </div>
        </template>
        <p v-if="absorbError" class="sl-form-error" role="alert">{{ absorbError }}</p>
      </div>
      <template #footer>
        <ElButton @click="absorbVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          :loading="absorbSubmitting"
          :disabled="!absorbPreview || absorbPreview.conflicts.blocking.length > 0"
          data-test="ruleset-absorb-draft"
          @click="submitAbsorb(false)"
        >
          {{ t("ux.rules.rulesets.absorbSaveDraft") }}
        </ElButton>
        <ElButton
          type="primary"
          :loading="absorbSubmitting"
          :disabled="!absorbPreview || absorbPreview.conflicts.blocking.length > 0"
          data-test="ruleset-absorb-submit"
          @click="submitAbsorb(true)"
        >
          {{ t("ux.rules.rulesets.absorbSubmitApproval") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Archive Overlay Confirmation Modal -->
    <ElDialog
      v-model="archiveVisible"
      :title="t('ux.rules.rulesets.archiveTitle')"
      width="440px"
      align-center
      :close-on-click-modal="false"
      data-test="ruleset-archive-dialog"
    >
      <p class="sl-card__description">
        {{ t("ux.rules.rulesets.archiveDesc", { name: ruleset?.name ?? "" }) }}
      </p>
      <template #footer>
        <ElButton @click="archiveVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="danger"
          :loading="archiving"
          data-test="ruleset-archive-confirm"
          @click="confirmArchive"
        >
          {{ t("ux.rules.rulesets.archiveAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <!-- Merge Batch Inspection, Revert & Cherry-pick Split Modal -->
    <ElDialog
      v-model="batchDialogVisible"
      :title="t('ux.rules.rulesets.batchDialogTitle', { version: activeBatch?.target_main_version ?? '' })"
      width="700px"
      align-center
      :close-on-click-modal="false"
      data-test="merge-batch-dialog"
    >
      <div v-if="activeBatch" class="sl-stack">
        <div class="sl-inline sl-wrap">
          <span class="sl-mono">{{ activeBatch.source_overlay_version ?? "—" }}</span>
          <span class="sl-field__hint">
            {{
              t("ux.rules.rulesets.batchDiffSummary", {
                added: activeBatch.diff_summary.added.length,
                overridden: activeBatch.diff_summary.overridden.length,
                disabled: activeBatch.diff_summary.disabled.length,
              })
            }}
          </span>
        </div>

        <div
          v-if="(revertPreview?.subsequent_conflicts ?? []).length > 0"
          class="sl-surface-muted sl-stack"
          style="padding: 12px"
          data-test="merge-batch-conflicts"
        >
          <span class="sl-field__label">{{ t("ux.rules.rulesets.revertConflictTitle") }}</span>
          <div
            v-for="conflict in revertPreview?.subsequent_conflicts ?? []"
            :key="conflict.rule_id"
            class="sl-inline sl-between"
          >
            <span class="sl-mono">{{ conflict.rule_id }} ({{ conflict.reason }})</span>
            <ElSelect
              v-model="revertResolutions[conflict.rule_id]"
              :placeholder="t('ux.rules.rulesets.revertConflictTitle')"
            >
              <ElOption value="keep_current" :label="t('ux.rules.rulesets.keepCurrent')" />
              <ElOption value="restore_before" :label="t('ux.rules.rulesets.restoreBefore')" />
            </ElSelect>
          </div>
        </div>

        <label class="sl-field">
          <span class="sl-field__label">{{ t("ux.rules.rulesets.selectDropPlaceholder") }}</span>
          <ElSelect
            :placeholder="t('common.ph.ruleIds')"
            v-model="splitDropRuleIds"
            multiple
            filterable
            style="width: 100%"
            data-test="merge-batch-split-select"
          >
            <ElOption
              v-for="rid in batchCandidateRuleIds(activeBatch)"
              :key="rid"
              :label="rid"
              :value="rid"
            />
          </ElSelect>
        </label>

        <p v-if="batchError" class="sl-form-error" role="alert">{{ batchError }}</p>
      </div>
      <template #footer>
        <ElButton @click="batchDialogVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          :loading="batchBusy"
          :disabled="splitDropRuleIds.length === 0"
          data-test="merge-batch-split-submit"
          @click="submitSplitBatch"
        >
          {{ t("ux.rules.rulesets.splitBatchAction") }}
        </ElButton>
        <ElButton
          type="danger"
          :loading="batchBusy"
          data-test="merge-batch-revert-submit"
          @click="submitRevertBatch"
        >
          {{ t("ux.rules.rulesets.revertBatchAction") }}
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

.sl-between {
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.rule-type-cell {
  gap: 0;
}

.rule-preview-banner {
  border-radius: var(--radius-md);
  background: var(--accent-soft);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.rule-preview-banner__text {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text);
}

.rule-intent-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.rule-intent-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  color: var(--text);
  text-align: left;
  cursor: pointer;
}

.rule-intent-option strong {
  font-size: 12.5px;
  font-weight: 600;
}

.rule-intent-option:hover {
  border-color: var(--accent-line);
}

.rule-intent-option.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.rule-trigger-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--surface-muted);
  font-size: 12px;
}

.rule-trigger-chip__remove {
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0 2px;
  font-size: 13px;
  line-height: 1;
}

.rule-trigger-chip__remove:hover {
  color: var(--danger);
}

.rule-category-cascade {
  padding: 10px 12px;
  border-radius: var(--radius-md);
}

.rule-inline-disclosure {
  border-top-style: dashed;
  padding-top: 8px;
}

@media (max-width: 560px) {
  .rule-intent-grid {
    grid-template-columns: 1fr;
  }
}

:deep(.is-highlighted) {
  background: var(--accent-soft);
}
</style>
