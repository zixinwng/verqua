<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElDrawer,
  ElInput,
  ElMessage,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  rulesApi,
  type RuleInputBody,
  type RuleDiagnostics,
  type RuleItem,
  type RuleSet,
} from "../../api/client";
import { useProjectStore } from "../../stores/project";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime, prettyJson } from "../../utils/format";

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();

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

const state = useAsyncData(
  () =>
    rulesApi.listRulesets(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as RuleSet[],
);

watch(
  () => projectStore.activeProjectId,
  () => {
    void state.run();
  },
);

const CREATE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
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

const createVisible = ref(false);
const creating = ref(false);
const createError = ref("");
const createForm = reactive({ name: "", slug: "" });

const detailVisible = ref(false);
const activeRuleset = ref<RuleSet | null>(null);
const rules = ref<RuleItem[]>([]);
const rulesLoading = ref(false);
const detailError = ref("");
const latestReleaseVersion = ref("");
const creatingRelease = ref(false);

const diagnosticsVisible = ref(false);
const diagnosticsLoading = ref(false);
const diagnosticsError = ref("");
const diagnostics = ref<RuleDiagnostics | null>(null);

const addVisible = ref(false);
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

const scopeOptions = computed(() => {
  if (ruleForm.type === "block" || ruleForm.type === "filter") {
    return ["items", "categories", "shops", "attr"];
  }
  return ["items", "categories", "brands", "attr"];
});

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

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function openCreate() {
  createForm.name = "";
  createForm.slug = "";
  createError.value = "";
  createVisible.value = true;
}

async function submitCreate() {
  createError.value = "";
  const name = createForm.name.trim();
  const slug = createForm.slug.trim().toLowerCase();
  if (!name) {
    createError.value = t("rules.rulesets.nameRequired");
    return;
  }
  if (slug && !CREATE_SLUG_PATTERN.test(slug)) {
    createError.value = t("rules.rulesets.slugInvalid");
    return;
  }
  creating.value = true;
  try {
    await rulesApi.createRuleset({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      name,
      ...(slug ? { slug } : {}),
    });
    ElMessage.success(t("rules.rulesets.createSucceeded"));
    createVisible.value = false;
    await state.run();
  } catch {
    createError.value = t("rules.rulesets.createFailed");
  } finally {
    creating.value = false;
  }
}

async function loadRules() {
  if (!activeRuleset.value) return;
  rulesLoading.value = true;
  detailError.value = "";
  try {
    rules.value = await rulesApi.listRules(activeRuleset.value.id);
  } catch {
    detailError.value = t("rules.rulesets.detailLoadFailed");
  } finally {
    rulesLoading.value = false;
  }
}

async function openDetail(row: unknown) {
  const ruleset = row as RuleSet;
  activeRuleset.value = ruleset;
  detailVisible.value = true;
  rules.value = [];
  latestReleaseVersion.value = "";
  await loadRules();
}

async function deleteRule(ruleId: string) {
  if (!activeRuleset.value) return;
  try {
    await rulesApi.deleteRule(activeRuleset.value.id, ruleId);
    ElMessage.success(t("rules.rulesets.ruleDeleted"));
    await loadRules();
  } catch {
    ElMessage.error(t("rules.rulesets.ruleDeleteFailed"));
  }
}

async function openDiagnostics() {
  if (!activeRuleset.value) return;
  diagnosticsVisible.value = true;
  diagnosticsLoading.value = true;
  diagnosticsError.value = "";
  diagnostics.value = null;
  try {
    diagnostics.value = await rulesApi.getRulesetDiagnostics(activeRuleset.value.id);
  } catch {
    diagnosticsError.value = t("p2.rules.diagnosticsLoadFailed");
  } finally {
    diagnosticsLoading.value = false;
  }
}

async function createRelease() {
  if (!activeRuleset.value) return;
  creatingRelease.value = true;
  detailError.value = "";
  try {
    const release = await rulesApi.createReleaseDraft(activeRuleset.value.id, {});
    latestReleaseVersion.value = release.ruleset_version;
    ElMessage.success(
      t("rules.rulesets.releaseCreated", { version: release.ruleset_version }),
    );
    await state.run();
  } catch {
    ElMessage.error(t("rules.rulesets.releaseCreateFailed"));
  } finally {
    creatingRelease.value = false;
  }
}

function resetRuleForm() {
  ruleForm.type = "synonym";
  ruleForm.matchMode = "contains";
  ruleForm.pattern = "";
  ruleForm.priority = "100";
  ruleForm.enabled = true;
  ruleForm.sourceClusterId = "";
  ruleForm.groupName = "";
  ruleForm.conditionsText = "";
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

function openAddRule() {
  resetRuleForm();
  addVisible.value = true;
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
    if (mode === "multiply") {
      const valid =
        type === "boost" ? weight > 1 && weight <= 10 : weight >= 0.01 && weight < 1;
      if (!valid) return { error: t("rules.rulesets.weightInvalid") };
    } else if (type === "boost") {
      if (!(weight > 0 && weight <= 1000)) return { error: t("rules.rulesets.weightInvalid") };
    }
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
  if (!activeRuleset.value) return;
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
    enabled: ruleForm.enabled,
    source_cluster_id: ruleForm.sourceClusterId.trim() || null,
  };
  savingRule.value = true;
  try {
    await rulesApi.addRule(activeRuleset.value.id, body);
    ElMessage.success(t("rules.rulesets.ruleAdded"));
    addVisible.value = false;
    await loadRules();
    await state.run();
  } catch {
    ruleError.value = t("rules.rulesets.ruleAddFailed");
  } finally {
    savingRule.value = false;
  }
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="rules-rulesets-page">
    <PageHeader
      :eyebrow="t('rules.rulesets.eyebrow')"
      :title="t('rules.rulesets.title')"
      :subtitle="t('rules.rulesets.subtitle')"
    >
      <template #actions>
        <ElButton data-test="rulesets-view-pipeline" @click="router.push('/rules/pipeline')">
          {{ t("rules.rulesets.viewPipeline") }}
        </ElButton>
        <ElButton type="primary" data-test="ruleset-create-button" @click="openCreate">
          {{ t("rules.rulesets.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('rules.rulesets.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <ElTable
      v-else
      :data="state.data.value"
      v-loading="state.loading.value"
      :empty-text="t('common.empty')"
      row-key="id"
      style="width: 100%"
      data-test="rules-rulesets-table"
    >
      <ElTableColumn :label="t('rules.rulesets.colName')" prop="name" min-width="180" />
      <ElTableColumn :label="t('rules.rulesets.colSlug')" width="150">
        <template #default="{ row }">
          <span style="font-family: var(--font-mono); font-size: 12px">{{ row.slug }}</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.rulesets.colActiveVersion')" width="170">
        <template #default="{ row }">
          <span style="font-family: var(--font-mono); font-size: 12px">
            {{ row.active_ruleset_version ?? "—" }}
          </span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.rulesets.colRuleCount')" width="100">
        <template #default="{ row }">{{ row.rule_count ?? 0 }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.rulesets.colCreatedAt')" width="180">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.rulesets.colActions')" width="140">
        <template #default="{ row }">
          <ElButton
            size="small"
            :data-test="`ruleset-detail-${row.id}`"
            @click="openDetail(row)"
          >
            {{ t("rules.rulesets.openDetail") }}
          </ElButton>
        </template>
      </ElTableColumn>
      <template #empty>
        <EmptyState
          :title="t('rules.rulesets.empty')"
          :description="t('rules.rulesets.emptyHint')"
        />
      </template>
    </ElTable>

    <ElDialog
      v-model="createVisible"
      :title="t('rules.rulesets.createTitle')"
      width="520px"
      :close-on-click-modal="false"
      data-test="ruleset-create-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.rulesets.formName") }}</span>
          <ElInput
            v-model="createForm.name"
            :placeholder="t('rules.rulesets.formNamePlaceholder')"
            data-test="ruleset-name-input"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.rulesets.formSlug") }}</span>
          <ElInput
            v-model="createForm.slug"
            :placeholder="t('rules.rulesets.formSlugPlaceholder')"
            data-test="ruleset-slug-input"
          />
        </label>
        <p v-if="createError" class="sl-form-error" role="alert" data-test="ruleset-create-error">
          {{ createError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="createVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="creating"
          data-test="ruleset-create-submit"
          @click="submitCreate"
        >
          {{ creating ? t("common.creating") : t("rules.rulesets.createAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDrawer
      v-model="detailVisible"
      :title="t('rules.rulesets.detailTitle', { name: activeRuleset?.name ?? '' })"
      size="720px"
      data-test="ruleset-detail-drawer"
    >
      <div class="sl-stack" v-if="activeRuleset">
        <div class="sl-inline" style="flex-wrap: wrap">
          <StatusBadge
            :label="`${activeRuleset.slug} · ${activeRuleset.active_ruleset_version ?? t('rules.releases.status.draft')}`"
            tone="info"
          />
          <ElButton
            type="primary"
            size="small"
            data-test="ruleset-add-rule"
            @click="openAddRule"
          >
            {{ t("rules.rulesets.addRuleAction") }}
          </ElButton>
          <ElButton
            size="small"
            :loading="diagnosticsLoading"
            data-test="ruleset-diagnostics-button"
            @click="openDiagnostics"
          >
            {{ t("p2.rules.diagnosticsAction") }}
          </ElButton>
          <ElButton
            size="small"
            :loading="creatingRelease"
            data-test="ruleset-create-release"
            @click="createRelease"
          >
            {{
              creatingRelease
                ? t("rules.rulesets.creatingRelease")
                : t("rules.rulesets.createReleaseAction")
            }}
          </ElButton>
        </div>
        <p v-if="latestReleaseVersion" class="sl-banner sl-banner--success" data-test="ruleset-release-result">
          {{ t("rules.rulesets.releaseCreated", { version: latestReleaseVersion }) }}
        </p>
        <p class="sl-card__description" data-test="ruleset-pipeline-hint">
          {{ t("rules.rulesets.hookHint") }}
        </p>
        <p v-if="detailError" class="sl-form-error" role="alert">{{ detailError }}</p>

        <h3 class="sl-card__title">{{ t("rules.rulesets.rulesTitle") }}</h3>
        <ElTable
          :data="rules"
          v-loading="rulesLoading"
          row-key="id"
          :empty-text="t('rules.rulesets.rulesEmpty')"
          style="width: 100%"
          data-test="ruleset-rules-table"
        >
          <ElTableColumn :label="t('rules.rulesets.colRuleType')" width="110">
            <template #default="{ row }">{{ typeLabel(row.type) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colHook')" width="140">
            <template #default="{ row }">
              <span :data-test="`rule-hook-${row.id}`">
                <StatusBadge
                  :label="hookLabel(hookForRuleType(row.type))"
                  :tone="hookTone(row.type)"
                />
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colMatch')" min-width="170">
            <template #default="{ row }">
              {{ matchModeLabel(row.match?.mode) }} · {{ row.match?.pattern || "*" }}
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colPriority')" prop="priority" width="90" />
          <ElTableColumn :label="t('rules.rulesets.colSourceCluster')" width="150">
            <template #default="{ row }">
              <span style="font-family: var(--font-mono); font-size: 12px">
                {{ row.source_cluster_id ?? "—" }}
              </span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('p2.rules.colGroup')" width="140">
            <template #default="{ row }">{{ row.group_name ?? "—" }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('p2.rules.colConditions')" min-width="160">
            <template #default="{ row }">
              <div
                v-if="conditionBadges(row.conditions).length > 0"
                class="sl-inline"
                style="flex-wrap: wrap; gap: 4px"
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
          <ElTableColumn :label="t('rules.rulesets.colEnabled')" width="90">
            <template #default="{ row }">
              <StatusBadge
                :label="row.enabled ? t('common.enabled') : t('common.disabled')"
                :tone="row.enabled ? 'success' : 'neutral'"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colPayload')" min-width="180">
            <template #default="{ row }">
              <code style="font-size: 11.5px; word-break: break-all">
                {{ prettyJson(row.payload).replace(/\s+/gu, " ") }}
              </code>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colActions')" width="90">
            <template #default="{ row }">
              <ElButton
                size="small"
                type="danger"
                link
                :data-test="`rule-delete-${row.id}`"
                @click="deleteRule(row.id)"
              >
                {{ t("rules.rulesets.deleteRuleAction") }}
              </ElButton>
            </template>
          </ElTableColumn>
        </ElTable>
      </div>
    </ElDrawer>

    <ElDrawer
      v-model="addVisible"
      :title="t('rules.rulesets.addRuleTitle')"
      size="560px"
      data-test="rule-add-drawer"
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
            <ElInput
              v-model="ruleForm.groupName"
              :placeholder="t('p2.rules.groupNamePlaceholder')"
              data-test="rule-form-group-name"
            />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("p2.rules.conditionsLabel") }}</span>
            <ElInput
              v-model="ruleForm.conditionsText"
              :placeholder="t('p2.rules.conditionsPlaceholder')"
              data-test="rule-form-conditions"
            />
          </label>
        </div>
        <label class="sl-inline" style="gap: 8px">
          <input v-model="ruleForm.enabled" type="checkbox" data-test="rule-form-enabled" />
          <span>{{ t("rules.rulesets.fieldEnabled") }}</span>
        </label>

        <h3 class="sl-card__title">{{ t("rules.rulesets.payloadTitle") }}</h3>

        <template v-if="ruleForm.type === 'rewrite'">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.fieldTargetQuery") }}</span>
            <ElInput
              v-model="ruleForm.targetQuery"
              :placeholder="t('rules.rulesets.fieldTargetQueryPlaceholder')"
              data-test="rule-payload-target-query"
            />
          </label>
        </template>

        <template v-else-if="ruleForm.type === 'synonym'">
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.fieldDirection") }}</span>
            <select v-model="ruleForm.direction" class="sl-select" data-test="rule-payload-direction">
              <option value="one_way">{{ t("rules.rulesets.directionOneWay") }}</option>
              <option value="two_way">{{ t("rules.rulesets.directionTwoWay") }}</option>
            </select>
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.fieldTerms") }}</span>
            <ElInput
              v-model="ruleForm.terms"
              :placeholder="t('rules.rulesets.fieldTermsPlaceholder')"
              data-test="rule-payload-terms"
            />
          </label>
        </template>

        <template v-else-if="ruleForm.type === 'fallback'">
          <div class="sl-form-grid">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldMinResults") }}</span>
              <ElInput v-model="ruleForm.minResults" data-test="rule-payload-min-results" />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldStrategy") }}</span>
              <select
                v-model="ruleForm.strategy"
                class="sl-select"
                data-test="rule-payload-strategy"
              >
                <option value="inject_items">{{ t("rules.rulesets.strategyInjectItems") }}</option>
                <option value="fallback_query">{{ t("rules.rulesets.strategyFallbackQuery") }}</option>
              </select>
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
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.fieldPins") }}</span>
            <textarea
              v-model="ruleForm.pins"
              class="sl-textarea"
              :placeholder="t('rules.rulesets.fieldPinsPlaceholder')"
              data-test="rule-payload-pins"
            />
          </label>
        </template>

        <template v-else>
          <div class="sl-form-grid">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldScope") }}</span>
              <select v-model="ruleForm.scope" class="sl-select" data-test="rule-payload-scope">
                <option v-for="scope in scopeOptions" :key="scope" :value="scope">
                  {{ t(`rules.rulesets.scopes.${scope}`) }}
                </option>
              </select>
            </label>
            <label v-if="ruleForm.type === 'boost' || ruleForm.type === 'bury'" class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldMode") }}</span>
              <select v-model="ruleForm.mode" class="sl-select" data-test="rule-payload-mode">
                <option value="multiply">{{ t("rules.rulesets.modes.multiply") }}</option>
                <option v-if="ruleForm.type === 'boost'" value="add">
                  {{ t("rules.rulesets.modes.add") }}
                </option>
                <option v-else value="demote_to_bottom">
                  {{ t("rules.rulesets.modes.demote_to_bottom") }}
                </option>
              </select>
            </label>
          </div>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("rules.rulesets.fieldValues") }}</span>
            <ElInput
              v-model="ruleForm.values"
              :placeholder="t('rules.rulesets.fieldValuesPlaceholder')"
              data-test="rule-payload-values"
            />
          </label>
          <div class="sl-form-grid">
            <label v-if="ruleForm.scope === 'attr'" class="sl-field">
              <span class="sl-field__label">{{ t("rules.rulesets.fieldAttrKey") }}</span>
              <ElInput
                v-model="ruleForm.attrKey"
                :placeholder="t('rules.rulesets.fieldAttrKeyPlaceholder')"
                data-test="rule-payload-attr-key"
              />
            </label>
            <label
              v-if="ruleForm.type === 'boost' || ruleForm.type === 'bury'"
              class="sl-field"
            >
              <span class="sl-field__label">{{ t("rules.rulesets.fieldWeight") }}</span>
              <ElInput v-model="ruleForm.weight" data-test="rule-payload-weight" />
            </label>
          </div>
        </template>

        <p v-if="ruleError" class="sl-form-error" role="alert" data-test="rule-form-error">
          {{ ruleError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="addVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="savingRule"
          data-test="rule-form-submit"
          @click="submitRule"
        >
          {{ savingRule ? t("common.saving") : t("rules.rulesets.addRuleAction") }}
        </ElButton>
      </template>
    </ElDrawer>

    <ElDrawer
      v-model="diagnosticsVisible"
      :title="t('p2.rules.diagnosticsTitle')"
      size="560px"
      data-test="ruleset-diagnostics-drawer"
    >
      <div class="sl-stack" v-loading="diagnosticsLoading">
        <p v-if="diagnosticsError" class="sl-form-error" role="alert">{{ diagnosticsError }}</p>
        <template v-if="diagnostics">
          <div class="sl-inline" style="flex-wrap: wrap">
            <StatusBadge
              :label="
                diagnostics.summary.healthy
                  ? t('p2.rules.diagnosticsHealthy')
                  : t('p2.rules.diagnosticsIssueCount', {
                      count:
                        diagnostics.summary.expired_count +
                        diagnostics.summary.shadowed_count +
                        diagnostics.summary.disabled_count,
                    })
              "
              :tone="diagnostics.summary.healthy ? 'success' : 'warning'"
            />
            <span class="sl-field__hint">
              {{ diagnostics.summary.total_rules }} rules
            </span>
          </div>
          <section class="sl-card sl-stack" data-test="diagnostics-expired">
            <h3 class="sl-card__title">
              {{ t("p2.rules.diagnosticsExpired") }} ({{ diagnostics.expired_rules.length }})
            </h3>
            <span v-if="diagnostics.expired_rules.length === 0" class="sl-field__hint">
              {{ t("p2.rules.diagnosticsEmpty") }}
            </span>
            <ul v-else class="sl-stack" style="margin: 0; padding-left: 18px">
              <li v-for="rule in diagnostics.expired_rules" :key="rule.id">
                {{ rule.type }} · {{ rule.match_mode }} · {{ rule.match_pattern }} ({{ rule.id }})
              </li>
            </ul>
          </section>
          <section class="sl-card sl-stack" data-test="diagnostics-shadowed">
            <h3 class="sl-card__title">
              {{ t("p2.rules.diagnosticsShadowed") }} ({{ diagnostics.shadowed_rules.length }})
            </h3>
            <span v-if="diagnostics.shadowed_rules.length === 0" class="sl-field__hint">
              {{ t("p2.rules.diagnosticsEmpty") }}
            </span>
            <ul v-else class="sl-stack" style="margin: 0; padding-left: 18px">
              <li v-for="rule in diagnostics.shadowed_rules" :key="rule.id">
                {{ rule.type }} · {{ rule.match_mode }} · {{ rule.match_pattern }}
                ({{ t("p2.rules.diagnosticsShadowedBy") }} {{ rule.shadowed_by }})
              </li>
            </ul>
          </section>
          <section class="sl-card sl-stack" data-test="diagnostics-disabled">
            <h3 class="sl-card__title">
              {{ t("p2.rules.diagnosticsDisabled") }} ({{ diagnostics.disabled_rules.length }})
            </h3>
            <span v-if="diagnostics.disabled_rules.length === 0" class="sl-field__hint">
              {{ t("p2.rules.diagnosticsEmpty") }}
            </span>
            <ul v-else class="sl-stack" style="margin: 0; padding-left: 18px">
              <li v-for="rule in diagnostics.disabled_rules" :key="rule.id">
                {{ rule.type }} · {{ rule.match_mode }} · {{ rule.match_pattern }} ({{ rule.id }})
              </li>
            </ul>
          </section>
        </template>
      </div>
    </ElDrawer>
  </div>
</template>
