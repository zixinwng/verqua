<script setup lang="ts">
import {
  ElButton,
  ElDatePicker,
  ElDialog,
  ElInput,
  ElMessage,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTabPane,
  ElTable,
  ElTableColumn,
  ElTabs,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  casesApi,
  rulesApi,
  type CaseCluster,
  type RuleDiagnostics,
  type RuleInputBody,
  type RuleItem,
  type RuleSet,
} from "../../api/client";
import { useProjectStore } from "../../stores/project";
import AdvancedJsonDisclosure from "../../ui-kit/AdvancedJsonDisclosure.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import FormSection from "../../ui-kit/FormSection.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { BreadcrumbItem } from "../../ui-kit/types";
import { formatRulePayload } from "../../utils/ruleFormat";
import {
  RULE_CONDITION_KEYS,
  deserializeConditions,
  deserializePins,
  parseConditionsJson,
  parseLegacyPins,
  serializeConditionRows,
  serializePinRows,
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

const loading = ref(false);
const loadError = ref("");
const ruleset = ref<RuleSet | null>(null);
const rules = ref<RuleItem[]>([]);
const activeHookTab = ref<"all" | "pre_recall" | "post_recall" | "score_adjust" | "finalize">("all");
const searchKeyword = ref("");

const ruleDialogVisible = ref(false);
const editingRuleId = ref<string | null>(null);
const savingRule = ref(false);
const ruleError = ref("");
const ruleForm = reactive({
  type: "synonym" as (typeof RULE_TYPES)[number],
  matchMode: "contains",
  pattern: "",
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
  attrKey: "",
  weight: "1.5",
  mode: "multiply",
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
  { label: ruleset.value?.name ?? t("rules.rulesets.title") },
]);

const filteredRules = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase();
  return rules.value.filter((rule) => {
    if (activeHookTab.value !== "all" && hookForRuleType(rule.type) !== activeHookTab.value) {
      return false;
    }
    if (kw) {
      const payloadText = formatRulePayload(rule, (key, params) => t(key, params ?? {}));
      const haystack = `${rule.match?.pattern ?? ""} ${rule.group_name ?? ""} ${payloadText} ${rule.id}`.toLowerCase();
      if (!haystack.includes(kw)) return false;
    }
    return true;
  });
});

const scopeOptions = computed(() => {
  if (ruleForm.type === "block" || ruleForm.type === "filter") {
    return ["items", "categories", "shops", "attr"];
  }
  return ["items", "categories", "brands", "attr"];
});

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
  return formatRulePayload(rule, (key, params) => t(key, params ?? {}));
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
  } catch {
    loadError.value = t("rules.rulesets.detailLoadFailed");
  } finally {
    loading.value = false;
  }
}

watch(rulesetId, () => {
  void loadAll();
});

onMounted(() => {
  void loadAll();
  void loadClusters();
});

function defaultTypeForTab(): (typeof RULE_TYPES)[number] {
  if (activeHookTab.value === "post_recall") return "block";
  if (activeHookTab.value === "score_adjust") return "boost";
  if (activeHookTab.value === "finalize") return "pin";
  return "synonym";
}

function resetRuleForm(defaultType: (typeof RULE_TYPES)[number] = "synonym") {
  ruleForm.type = defaultType;
  ruleForm.matchMode = "contains";
  ruleForm.pattern = "";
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
  ruleForm.attrKey = "";
  ruleForm.weight = "1.5";
  ruleForm.mode = "multiply";
  ruleForm.pinRows = [];
  ruleForm.pinsRaw = "";
  ruleError.value = "";
  onRuleTypeChange();
}

function onRuleTypeChange() {
  if (editingRuleId.value) return;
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

function openAddRule() {
  editingRuleId.value = null;
  resetRuleForm(defaultTypeForTab());
  ruleDialogVisible.value = true;
}

function openEditRule(rule: RuleItem) {
  editingRuleId.value = rule.id;
  ruleForm.type = (RULE_TYPES.includes(rule.type as (typeof RULE_TYPES)[number])
    ? rule.type
    : "synonym") as (typeof RULE_TYPES)[number];
  ruleForm.matchMode = rule.match?.mode ?? "contains";
  ruleForm.pattern = rule.match?.pattern ?? "";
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
  ruleForm.scope = typeof p.scope === "string" ? p.scope : "items";
  ruleForm.values = Array.isArray(p.values) ? p.values.join(",") : "";
  ruleForm.attrKey = typeof p.attr_key === "string" ? p.attr_key : "";
  ruleForm.weight = typeof p.weight === "number" ? String(p.weight) : "1.5";
  ruleForm.mode = typeof p.mode === "string" ? p.mode : "multiply";
  ruleForm.pinRows = deserializePins(p);
  ruleForm.pinsRaw = canonicalPinsText();
  ruleError.value = "";
  ruleDialogVisible.value = true;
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
  const scope = ruleForm.scope;
  const values = splitCsv(ruleForm.values);
  if (values.length === 0) return { error: t("rules.rulesets.valuesRequired") };
  const attrKey = ruleForm.attrKey.trim();
  if (scope === "attr" && !attrKey) return { error: t("rules.rulesets.attrKeyRequired") };
  if (type === "boost" || type === "bury") {
    const weight = Number(ruleForm.weight);
    if (!Number.isFinite(weight)) return { error: t("rules.rulesets.weightInvalid") };
    const mode =
      type === "boost"
        ? ruleForm.mode === "add"
          ? "add"
          : "multiply"
        : ruleForm.mode === "demote_to_bottom"
          ? "demote_to_bottom"
          : "multiply";
    const payload: Record<string, unknown> = {
      scope,
      values,
      mode,
      ...(scope === "attr" ? { attr_key: attrKey } : {}),
    };
    if (mode !== "demote_to_bottom") payload.weight = weight;
    return { payload };
  }
  return {
    payload: {
      scope,
      values,
      ...(scope === "attr" ? { attr_key: attrKey } : {}),
    },
  };
}

async function submitRule() {
  if (!ruleset.value) return;
  ruleError.value = "";
  if (ruleForm.matchMode !== "any" && !ruleForm.pattern.trim()) {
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
  const body: RuleInputBody = {
    type: ruleForm.type,
    match: {
      mode: ruleForm.matchMode,
      pattern: ruleForm.matchMode === "any" ? "" : ruleForm.pattern.trim(),
    },
    priority,
    payload: built.payload,
    group_name: ruleForm.groupName.trim() || null,
    conditions,
    starts_at: timeResult.starts_at,
    expires_at: timeResult.expires_at,
    enabled: ruleForm.enabled,
    source_cluster_id: ruleForm.sourceClusterId.trim() || null,
  };
  savingRule.value = true;
  try {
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
  activeHookTab.value = "all";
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
      :breadcrumbs="breadcrumbs"
      :title="ruleset?.name ?? t('rules.rulesets.title')"
      :subtitle="t('rules.rulesets.detailSubtitle')"
      @navigate="router.push"
    >
      <template v-if="ruleset" #meta>
        <StatusBadge
          :label="`${ruleset.slug} · ${ruleset.active_ruleset_version ?? t('rules.releases.status.draft')}`"
          tone="info"
        />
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
          @click="router.push({ path: '/rules/sandbox', query: { ruleset_id: ruleset?.id } })"
        >
          {{ t("rules.ia.goSandboxAction") }}
        </ElButton>
        <ElButton
          data-test="ruleset-create-release"
          @click="releaseVisible = true"
        >
          {{ t("rules.rulesets.createReleaseAction") }}
        </ElButton>
        <ElButton
          type="primary"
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
      <section
        v-if="(ruleset?.referencing_pipelines ?? []).length > 0"
        class="sl-card sl-inline sl-wrap"
        data-test="ruleset-referencing-pipelines"
      >
        <span class="sl-field__label">{{ t("rules.pipeline.referencingLabel") }}</span>
        <ElButton
          v-for="pl in ruleset?.referencing_pipelines ?? []"
          :key="pl.profile_id"
          size="small"
          @click="router.push(`/rules/pipelines/${pl.profile_id}`)"
        >
          {{ pl.name }} ({{ pl.slug }})
        </ElButton>
      </section>

      <section class="sl-card sl-stack">
        <div class="sl-inline sl-between">
          <ElTabs v-model="activeHookTab" data-test="ruleset-hook-tabs">
            <ElTabPane :label="t('rules.ia.tabAllCount', { count: rules.length })" name="all" />
            <ElTabPane :label="t('rules.ia.tabPreRecall')" name="pre_recall" />
            <ElTabPane :label="t('rules.ia.tabPostRecall')" name="post_recall" />
            <ElTabPane :label="t('rules.ia.tabScoreAdjust')" name="score_adjust" />
            <ElTabPane :label="t('rules.ia.tabFinalize')" name="finalize" />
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
          <ElTableColumn :label="t('rules.rulesets.colRuleType')" width="104">
            <template #default="{ row }">{{ typeLabel(row.type) }}</template>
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
                  :data-test="`rule-edit-${row.id}`"
                  @click="openEditRule(row as RuleItem)"
                >
                  {{ t("rules.rulesets.editRuleAction") }}
                </ElButton>
                <ElButton
                  size="small"
                  type="danger"
                  link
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
    </template>

    <!-- Add / Edit Rule Modal -->
    <ElDialog
      v-model="ruleDialogVisible"
      :title="editingRuleId ? t('rules.rulesets.editRuleTitle') : t('rules.rulesets.addRuleTitle')"
      width="620px"
      :close-on-click-modal="false"
      data-test="rule-add-dialog"
    >
      <div class="sl-stack">
        <FormSection
          :title="t('uxStandards.rules.sections.triggerTitle')"
          :description="t('uxStandards.rules.sections.triggerDesc')"
          step="1"
          test-id="rule-form-section-trigger"
        >
          <div class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.formMatchMode") }}</span>
              <select
                v-model="ruleForm.matchMode"
                class="sl-select"
                data-test="rule-form-match-mode"
              >
                <option value="exact">{{ matchModeLabel("exact") }}</option>
                <option value="contains">{{ matchModeLabel("contains") }}</option>
                <option value="regex">{{ matchModeLabel("regex") }}</option>
                <option value="any">{{ matchModeLabel("any") }}</option>
              </select>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.formPattern") }}</span>
              <ElInput
                v-model="ruleForm.pattern"
                :placeholder="t('rules.rulesets.formPatternPlaceholder')"
                data-test="rule-form-pattern"
              />
            </label>
          </div>
        </FormSection>

        <FormSection
          :title="t('uxStandards.rules.sections.actionTitle')"
          :description="t('uxStandards.rules.sections.actionDesc')"
          step="2"
          test-id="rule-form-section-action"
        >
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.formRuleType") }}</span>
            <select
              v-model="ruleForm.type"
              class="sl-select"
              data-test="rule-form-type"
              @change="onRuleTypeChange"
            >
              <option v-for="type in RULE_TYPES" :key="type" :value="type">
                {{ typeLabel(type) }}
              </option>
            </select>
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
              <select v-model="ruleForm.direction" class="sl-select" data-test="rule-payload-direction">
                <option value="two_way">{{ t("rules.rulesets.directionTwoWay") }}</option>
                <option value="one_way">{{ t("rules.rulesets.directionOneWay") }}</option>
              </select>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldTerms") }}</span>
              <ElInput v-model="ruleForm.terms" data-test="rule-payload-terms" />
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
              <select v-model="ruleForm.strategy" class="sl-select" data-test="rule-payload-strategy">
                <option value="fallback_query">{{ t("rules.rulesets.strategyFallbackQuery") }}</option>
                <option value="inject_items">{{ t("rules.rulesets.strategyInjectItems") }}</option>
              </select>
            </label>
          </div>
          <label v-if="ruleForm.strategy === 'inject_items'" class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.fieldItemIds") }}</span>
            <ElInput v-model="ruleForm.itemIds" data-test="rule-payload-item-ids" />
          </label>
          <label v-else class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.fieldFallbackQuery") }}</span>
            <ElInput v-model="ruleForm.fallbackQuery" data-test="rule-payload-fallback-query" />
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
              <select v-model="ruleForm.scope" class="sl-select" data-test="rule-payload-scope">
                <option v-for="scope in scopeOptions" :key="scope" :value="scope">
                  {{ scopeLabel(scope) }}
                </option>
              </select>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldValues") }}</span>
              <ElInput v-model="ruleForm.values" data-test="rule-payload-values" />
            </label>
          </div>
          <label v-if="ruleForm.scope === 'attr'" class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.fieldAttrKey") }}</span>
            <ElInput v-model="ruleForm.attrKey" data-test="rule-payload-attr-key" />
          </label>
          <div v-if="ruleForm.type === 'boost' || ruleForm.type === 'bury'" class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldMode") }}</span>
              <select v-model="ruleForm.mode" class="sl-select" data-test="rule-payload-mode">
                <template v-if="ruleForm.type === 'boost'">
                  <option value="multiply">{{ modeLabel("multiply") }}</option>
                  <option value="add">{{ modeLabel("add") }}</option>
                </template>
                <template v-else>
                  <option value="multiply">{{ modeLabel("multiply") }}</option>
                  <option value="demote_to_bottom">{{ modeLabel("demote_to_bottom") }}</option>
                </template>
              </select>
            </label>
            <label v-if="ruleForm.mode !== 'demote_to_bottom'" class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldWeight") }}</span>
              <ElInput v-model="ruleForm.weight" data-test="rule-payload-weight" />
            </label>
          </div>
        </template>

        </FormSection>

        <FormSection
          :title="t('uxStandards.rules.sections.advancedTitle')"
          :description="t('uxStandards.rules.sections.advancedDesc')"
          step="3"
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
                <select
                  v-model="row.key"
                  class="sl-select"
                  :data-test="`rule-condition-row-${index}-field`"
                >
                  <option v-for="key in RULE_CONDITION_KEYS" :key="key" :value="key">
                    {{ conditionKeyLabel(key) }}
                  </option>
                </select>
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

:deep(.is-highlighted) {
  background: var(--accent-soft);
}
</style>
