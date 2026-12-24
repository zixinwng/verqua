<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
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
  rulesApi,
  type RuleDiagnostics,
  type RuleInputBody,
  type RuleItem,
  type RuleSet,
} from "../../api/client";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { BreadcrumbItem } from "../../ui-kit/types";
import { formatRulePayload } from "../../utils/ruleFormat";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();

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
  conditionsText: "",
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
  pins: "",
});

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

onMounted(loadAll);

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
  ruleForm.conditionsText = "";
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
  ruleForm.pins = "";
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
  ruleForm.conditionsText =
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
  ruleForm.pins = Array.isArray(p.pins)
    ? p.pins
        .map((entry) => {
          const rec = entry as Record<string, unknown>;
          return rec?.item_id && rec?.position ? `${rec.item_id}:${rec.position}` : "";
        })
        .filter(Boolean)
        .join("\n")
    : "";
  ruleError.value = "";
  ruleDialogVisible.value = true;
}

function parsePins(raw: string): Array<{ item_id: string; position: number }> {
  const pins: Array<{ item_id: string; position: number }> = [];
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(.+?)[:,]\s*(\d+)$/u);
    if (!match) continue;
    const itemId = match[1]!.trim();
    const position = Number(match[2]);
    if (!itemId || !Number.isInteger(position) || position < 1) continue;
    pins.push({ item_id: itemId, position });
  }
  return pins;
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
    const pins = parsePins(ruleForm.pins);
    if (pins.length === 0) return { error: t("rules.rulesets.pinsRequired") };
    return { payload: { pins } };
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
  if (ruleForm.conditionsText.trim()) {
    try {
      const parsed = JSON.parse(ruleForm.conditionsText) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        ruleError.value = t("p2.rules.conditionsInvalid");
        return;
      }
      conditions = parsed as Record<string, string[]>;
    } catch {
      ruleError.value = t("p2.rules.conditionsInvalid");
      return;
    }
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
    starts_at: ruleForm.startsAt.trim() || null,
    expires_at: ruleForm.expiresAt.trim() || null,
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
        <div class="sl-form-grid">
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
        </div>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.rulesets.formPattern") }}</span>
          <ElInput
            v-model="ruleForm.pattern"
            :placeholder="t('rules.rulesets.formPatternPlaceholder')"
            data-test="rule-form-pattern"
          />
        </label>
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.formPriority") }}</span>
            <ElInput v-model="ruleForm.priority" data-test="rule-form-priority" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.formSourceCluster") }}</span>
            <ElInput
              v-model="ruleForm.sourceClusterId"
              :placeholder="t('rules.rulesets.formSourceClusterPlaceholder')"
              data-test="rule-form-source-cluster"
            />
          </label>
        </div>
        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("p2.rules.groupNameLabel") }}</span>
            <ElInput v-model="ruleForm.groupName" data-test="rule-form-group-name" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("p2.rules.conditionsLabel") }}</span>
            <ElInput
              v-model="ruleForm.conditionsText"
              placeholder='{"device":["mobile"]}'
              data-test="rule-form-conditions"
            />
          </label>
        </div>

        <template v-if="ruleForm.type === 'rewrite'">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.fieldTargetQuery") }}</span>
            <ElInput v-model="ruleForm.targetQuery" data-test="rule-payload-target-query" />
          </label>
        </template>
        <template v-else-if="ruleForm.type === 'synonym'">
          <div class="sl-form-grid">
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
          <div class="sl-form-grid">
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
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.fieldPins") }}</span>
            <ElInput v-model="ruleForm.pins" type="textarea" :rows="3" data-test="rule-payload-pins" />
          </label>
        </template>
        <template v-else>
          <div class="sl-form-grid">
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
          <div v-if="ruleForm.type === 'boost' || ruleForm.type === 'bury'" class="sl-form-grid">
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

        <div class="sl-form-grid">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.formStartsAt") }}</span>
            <ElInput v-model="ruleForm.startsAt" placeholder="2026-12-01T00:00:00Z" />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.formExpiresAt") }}</span>
            <ElInput v-model="ruleForm.expiresAt" placeholder="2027-01-01T00:00:00Z" />
          </label>
        </div>

        <label class="sl-inline" style="gap: 8px">
          <ElSwitch v-model="ruleForm.enabled" data-test="rule-form-enabled" />
          <span class="sl-field__label">{{ t("rules.rulesets.formEnabled") }}</span>
        </label>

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
        <div v-for="entry in diagnostics.expired_rules ?? []" :key="`exp-${entry.rule_id}`" class="sl-card sl-inline sl-between">
          <div>
            <strong>{{ entry.rule_id }}</strong> · <StatusBadge :label="t('rules.ia.diagExpiredBadge')" tone="warning" />
            <p class="sl-field__hint">{{ matchModeLabel(entry.match_mode) }} {{ entry.match_pattern || "*" }} · {{ entry.reason || entry.expires_at }}</p>
          </div>
          <ElButton size="small" link @click="locateRuleFromDiag(entry.rule_id)">
            {{ t("rules.rulesets.locateRule") }}
          </ElButton>
        </div>
        <div v-for="entry in diagnostics.shadowed_rules ?? []" :key="`shd-${entry.rule_id}`" class="sl-card sl-inline sl-between">
          <div>
            <strong>{{ entry.rule_id }}</strong> · <StatusBadge :label="t('rules.ia.diagShadowedBadge')" tone="danger" />
            <p class="sl-field__hint">{{ matchModeLabel(entry.match_mode) }} {{ entry.match_pattern || "*" }} · {{ entry.shadowed_by }}</p>
          </div>
          <ElButton size="small" link @click="locateRuleFromDiag(entry.rule_id)">
            {{ t("rules.rulesets.locateRule") }}
          </ElButton>
        </div>
        <div v-for="entry in diagnostics.disabled_rules ?? []" :key="`dis-${entry.rule_id}`" class="sl-card sl-inline sl-between">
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
