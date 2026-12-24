<script setup lang="ts">
import { ElButton, ElMessage, ElOption, ElSelect, ElTabPane, ElTabs } from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import {
  casesApi,
  rulesApi,
  type CaseCluster,
  type PipelineProfile,
  type RuleSet,
  type RuleSuggestion,
  type SandboxPreviewResult,
} from "../../api/client";
import { useProjectStore } from "../../stores/project";
import { useAsyncData } from "../../composables/useAsyncData";
import AiInsightCard from "../../ui-kit/AiInsightCard.vue";
import DiffPanel from "../../ui-kit/DiffPanel.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { prettyJson } from "../../utils/format";
import { formatRulePayload } from "../../utils/ruleFormat";

const { t, te } = useI18n();
const route = useRoute();
const projectStore = useProjectStore();

const routeClusterId = typeof route.query.cluster_id === "string" ? route.query.cluster_id : "";
const routePipelineProfileId =
  typeof route.query.pipeline_profile_id === "string" ? route.query.pipeline_profile_id : "";
const routePipelineMode =
  route.query.pipeline_mode === "active" ? "active" : "draft";
const routePipelineVersion =
  typeof route.query.pipeline_version === "string" ? route.query.pipeline_version : "";
const routeRulesetId = typeof route.query.ruleset_id === "string" ? route.query.ruleset_id : "";
const routeQuery = typeof route.query.query === "string" ? route.query.query : "";

const activeTab = ref<"replay" | "ai">(routeClusterId ? "ai" : "replay");
const sandboxEnv = ref<"primary" | "staging">("primary");

const rulesetsState = useAsyncData(
  () =>
    rulesApi.listRulesets(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as RuleSet[],
);
const profilesState = useAsyncData(
  () =>
    rulesApi.listPipelineProfiles(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as PipelineProfile[],
);
const clustersState = useAsyncData(
  () =>
    casesApi.listClusters({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      limit: 100,
    }),
  [] as CaseCluster[],
);

// Pipeline & ruleset replay config
const selectedPipelineKey = ref(
  routePipelineVersion
    ? `version:${routePipelineVersion}`
    : routePipelineProfileId
      ? `profile:${routePipelineProfileId}:${routePipelineMode}`
      : "builtin:default",
);
const rulesetMode = ref<"bound" | "override" | "json">(routeRulesetId ? "override" : "bound");
const overrideRulesetIds = ref<string[]>(routeRulesetId ? [routeRulesetId] : []);
const rulesJsonText = ref("");
const liveQuery = ref(routeQuery);
const topK = ref("10");
const previewing = ref(false);
const previewError = ref("");
const previewResult = ref<SandboxPreviewResult | null>(null);
const previewedQuery = ref("");
const userSelectedRulesetMode = ref(Boolean(routeRulesetId || routePipelineProfileId || routePipelineVersion));

// AI rule suggestion state (secondary tab)
const aiClusterId = ref(routeClusterId);
const aiQuery = ref("");
const aiDescription = ref("");
const aiRulesetId = ref("");
const generating = ref(false);
const aiError = ref("");
const suggestion = ref<RuleSuggestion | null>(null);
const selectedIndexes = ref<number[]>([]);
const lowConfidenceConfirm = ref(false);
const accepting = ref(false);
const dismissing = ref(false);
const acceptedRulesetId = ref("");

interface PreviewItem {
  item_id?: unknown;
  title?: unknown;
  rank?: unknown;
  previous_rank?: unknown;
  [key: string]: unknown;
}

interface ConflictView {
  severity: "blocking" | "warning";
  code: string;
  ruleIds: string[];
  mode: string;
  pattern: string;
  explanation: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

const pipelineOptions = computed(() => {
  const options: Array<{ key: string; label: string }> = [
    { key: "builtin:default", label: t("rules.ia.systemDefaultFullOption") },
  ];
  for (const profile of profilesState.data.value) {
    options.push({
      key: `profile:${profile.id}:draft`,
      label: t("rules.ia.sandboxPipelineDraftOption", { name: profile.name, slug: profile.slug }),
    });
    if (profile.active_version) {
      options.push({
        key: `profile:${profile.id}:active`,
        label: t("rules.ia.sandboxPipelineActiveOption", {
          name: profile.name,
          slug: profile.slug,
          version: profile.active_version,
        }),
      });
    }
  }
  if (routePipelineVersion && !options.some((o) => o.key === `version:${routePipelineVersion}`)) {
    options.push({
      key: `version:${routePipelineVersion}`,
      label: t("rules.ia.sandboxPipelineVersionOption", { version: routePipelineVersion }),
    });
  }
  return options;
});

const selectedProfile = computed(() => {
  if (!selectedPipelineKey.value.startsWith("profile:")) return null;
  const parts = selectedPipelineKey.value.split(":");
  const profileId = parts[1];
  return profilesState.data.value.find((p) => p.id === profileId) ?? null;
});

async function loadBase() {
  await Promise.all([rulesetsState.run(), profilesState.run(), clustersState.run()]);
  const first = rulesetsState.data.value[0]?.id ?? "";
  if (!aiRulesetId.value && first) aiRulesetId.value = first;
  if (
    !userSelectedRulesetMode.value &&
    selectedPipelineKey.value === "builtin:default" &&
    first
  ) {
    rulesetMode.value = "override";
    overrideRulesetIds.value = [first];
  }
}

function parseRulesJson(): { rules?: Record<string, unknown>[]; error?: string } {
  const raw = rulesJsonText.value.trim();
  if (!raw) return { error: t("rules.sandbox.rulesJsonInvalid") };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { error: t("rules.sandbox.rulesJsonInvalid") };
    return { rules: parsed.filter(isRecord) };
  } catch {
    return { error: t("rules.sandbox.rulesJsonInvalid") };
  }
}

async function runPreview() {
  previewError.value = "";
  if (!liveQuery.value.trim()) {
    previewError.value = t("rules.sandbox.queryRequired");
    return;
  }
  const topKValue = Number(topK.value);
  const effectiveTopK =
    Number.isInteger(topKValue) && topKValue > 0 && topKValue <= 100 ? topKValue : 10;

  const body: Parameters<typeof rulesApi.previewSandbox>[0] = {
    ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
    env: sandboxEnv.value,
    query: liveQuery.value.trim(),
    top_k: effectiveTopK,
  };

  if (selectedPipelineKey.value.startsWith("profile:")) {
    const [, profileId, mode] = selectedPipelineKey.value.split(":");
    body.pipeline_profile_id = profileId;
    body.pipeline_mode = mode === "active" ? "active" : "draft";
  } else if (selectedPipelineKey.value.startsWith("version:")) {
    body.pipeline_version = selectedPipelineKey.value.slice("version:".length);
  } else {
    body.pipeline_version = "pl-default-v1";
  }

  if (rulesetMode.value === "json") {
    const parsed = parseRulesJson();
    if (parsed.error || !parsed.rules) {
      previewError.value = parsed.error ?? t("rules.sandbox.rulesJsonInvalid");
      return;
    }
    body.rules = parsed.rules as never;
  } else if (rulesetMode.value === "override") {
    if (overrideRulesetIds.value.length === 0) {
      previewError.value = t("rules.sandbox.rulesetRequired");
      return;
    }
    if (overrideRulesetIds.value.length === 1) {
      body.ruleset_id = overrideRulesetIds.value[0];
    } else {
      body.ruleset_ids = overrideRulesetIds.value;
    }
  }

  previewing.value = true;
  try {
    previewResult.value = await rulesApi.previewSandbox(body);
    previewedQuery.value = liveQuery.value.trim();
  } catch {
    previewError.value = t("rules.sandbox.failed");
  } finally {
    previewing.value = false;
  }
}

const previewView = computed(() => {
  const root = isRecord(previewResult.value) ? (previewResult.value as unknown as Record<string, unknown>) : null;
  if (!root) return null;
  const result = isRecord(root.result) ? root.result : null;
  if (!result) return null;

  const items = Array.isArray(result.items) ? (result.items.filter(isRecord) as PreviewItem[]) : [];
  const rawBeforeItems = Array.isArray(root.before_items)
    ? (root.before_items.filter(isRecord) as PreviewItem[])
    : [];
  const blockedIds = Array.isArray(result.blocked_item_ids)
    ? result.blocked_item_ids.filter((v): v is string => typeof v === "string")
    : [];
  const effectiveQuery = asString(result.effective_query) || previewedQuery.value;
  const expandedQueries = Array.isArray(result.expanded_queries)
    ? result.expanded_queries.filter((v): v is string => typeof v === "string")
    : [];
  const rewritten = effectiveQuery !== previewedQuery.value || expandedQueries.length > 0;
  const upItems: PreviewItem[] = [];
  const downItems: PreviewItem[] = [];
  const newItems: PreviewItem[] = [];
  for (const item of items) {
    const rank = asNumber(item.rank);
    const previous = asNumber(item.previous_rank);
    if (rank !== null && previous !== null) {
      if (rank < previous) upItems.push(item);
      else if (rank > previous) downItems.push(item);
    } else if (rewritten || item.is_new === true) {
      newItems.push(item);
    }
  }

  const beforeLines = [`${t("rules.sandbox.beforeQueryLabel")}: ${previewedQuery.value}`];
  const beforeSource =
    rawBeforeItems.length > 0
      ? rawBeforeItems
      : [...items]
          .filter((item) => asNumber(item.previous_rank) !== null)
          .sort((a, b) => (asNumber(a.previous_rank) ?? 0) - (asNumber(b.previous_rank) ?? 0));
  for (const item of beforeSource) {
    const rank = rawBeforeItems.length > 0 ? asNumber(item.rank) : asNumber(item.previous_rank);
    const title = asString(item.title) || asString(item.item_id) || "—";
    beforeLines.push(`${rank !== null ? `#${rank} ` : ""}${title}`);
  }

  const afterLines = [`${t("rules.sandbox.effectiveQuery")}: ${effectiveQuery}`];
  if (expandedQueries.length > 0) {
    afterLines.push(`${t("rules.sandbox.afterQueryLabel")}: ${expandedQueries.join(", ")}`);
  }
  for (const item of items) {
    const rank = asNumber(item.rank);
    const title = asString(item.title) || asString(item.item_id) || "—";
    afterLines.push(`${rank !== null ? `#${rank} ` : ""}${title}`);
  }

  const conflicts: ConflictView[] = [];
  const seenConflicts = new Set<string>();
  const rawConflicts = isRecord(root.conflicts) ? root.conflicts : {};
  for (const group of [rawConflicts.blocking, rawConflicts.warnings, rawConflicts.conflicts]) {
    if (!Array.isArray(group)) continue;
    for (const raw of group) {
      if (!isRecord(raw)) continue;
      const code = asString(raw.code);
      const match = isRecord(raw.match) ? raw.match : {};
      const severity: "blocking" | "warning" = raw.severity === "blocking" ? "blocking" : "warning";
      const dedupKey = `${severity}:${code}:${asString(match.mode)}:${asString(match.pattern)}`;
      if (seenConflicts.has(dedupKey)) continue;
      seenConflicts.add(dedupKey);
      conflicts.push({
        severity,
        code,
        ruleIds: Array.isArray(raw.rule_ids) ? raw.rule_ids.filter((v): v is string => typeof v === "string") : [],
        mode: asString(match.mode),
        pattern: asString(match.pattern),
        explanation: conflictLabel(code),
      });
    }
  }
  const stageTraces = Array.isArray(result.stage_traces)
    ? result.stage_traces.filter(isRecord).map((entry, index) => ({
        key: `${asString(entry.stage_id)}-${index}`,
        stageId: asString(entry.stage_id) || "—",
        kind: asString(entry.kind) || "—",
        status: asString(entry.status) || "ok",
        durationMs: asNumber(entry.duration_ms) ?? 0,
        inputCount: asNumber(entry.input_count) ?? 0,
        outputCount: asNumber(entry.output_count) ?? 0,
        warningCode: asString(entry.warning_code),
      }))
    : [];
  const appliedRulesets = Array.isArray(previewResult.value?.applied_rulesets)
    ? previewResult.value!.applied_rulesets!
    : [];

  return {
    beforeText: beforeLines.join("\n"),
    afterText: afterLines.join("\n"),
    newItems,
    upItems,
    downItems,
    blockedIds,
    conflicts,
    pipelineId: asString(result.pipeline_id),
    pipelineVersion: asString(result.pipeline_version),
    stageTraces,
    appliedRulesets,
  };
});

function stageKindLabel(kind: string): string {
  const key = `rules.pipeline.kinds.${kind}`;
  return te(key) ? t(key) : kind;
}

function warningCodeLabel(code: string): string {
  const key = `rules.sandbox.warningCodes.${code}`;
  return te(key) ? t(key) : code;
}

function stageStatusLabel(status: string): string {
  const key = `rules.sandbox.stageStatuses.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function conflictLabel(code: string): string {
  if (!code) return t("rules.sandbox.conflictUnknown");
  const key = `rules.sandbox.conflictLabels.${code}`;
  const translated = t(key);
  return translated === key ? code : translated;
}

function conflictSeverityLabel(severity: string): string {
  return severity === "blocking"
    ? t("rules.sandbox.conflictBlocking")
    : t("rules.sandbox.conflictWarning");
}

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}

function matchModeLabel(mode: string): string {
  const key = `rules.matchModes.${mode}`;
  return te(key) ? t(key) : mode;
}

function itemDisplay(item: PreviewItem): string {
  const title = asString(item.title);
  const id = asString(item.item_id);
  return title && id ? `${title} (${id})` : title || id || "—";
}

function stageStatusTone(status: string): StatusTone {
  if (status === "failed_open") return "danger";
  if (status === "skipped") return "warning";
  return "success";
}

// AI Rule Suggestion handlers
function isLowConfidence(confidence: number, needsReview: boolean): boolean {
  return needsReview || confidence < 0.7;
}

const hasLowConfidenceSuggestion = computed(() => {
  const current = suggestion.value;
  if (!current) return false;
  if (current.confidence_max < 0.7) return true;
  return current.rules.some((rule) => isLowConfidence(rule.confidence, rule.needs_review));
});

async function generateSuggestion() {
  aiError.value = "";
  acceptedRulesetId.value = "";
  if (!aiClusterId.value && !aiQuery.value.trim() && !aiDescription.value.trim()) {
    aiError.value = t("rules.sandbox.contextRequired");
    return;
  }
  generating.value = true;
  try {
    const body: Record<string, unknown> = {
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
    };
    if (aiClusterId.value) body.source_cluster_id = aiClusterId.value;
    if (aiQuery.value.trim()) body.query = aiQuery.value.trim();
    else if (aiDescription.value.trim()) body.query = aiDescription.value.trim();
    if (aiDescription.value.trim()) body.anomalies = [aiDescription.value.trim()];
    if (aiRulesetId.value) body.ruleset_id = aiRulesetId.value;
    const result = await rulesApi.generateSuggestion(body);
    suggestion.value = result;
    selectedIndexes.value = result.rules.map((rule) => rule.index);
    lowConfidenceConfirm.value = false;
    ElMessage.success(t("rules.sandbox.generationDone"));
  } catch {
    aiError.value = t("rules.sandbox.generationFailed");
  } finally {
    generating.value = false;
  }
}

function toggleRule(index: number, checked?: boolean) {
  const next = checked ?? !selectedIndexes.value.includes(index);
  if (next) {
    if (!selectedIndexes.value.includes(index)) selectedIndexes.value = [...selectedIndexes.value, index];
  } else {
    selectedIndexes.value = selectedIndexes.value.filter((entry) => entry !== index);
  }
}

async function acceptSelected() {
  aiError.value = "";
  const current = suggestion.value;
  if (!current) return;
  if (selectedIndexes.value.length === 0) {
    aiError.value = t("rules.sandbox.noRulesSelected");
    return;
  }
  if (hasLowConfidenceSuggestion.value && !lowConfidenceConfirm.value) {
    aiError.value = t("rules.sandbox.lowConfidenceRequired");
    return;
  }
  accepting.value = true;
  try {
    const targetRulesetId = aiRulesetId.value || current.ruleset_id || undefined;
    const result = await rulesApi.acceptAiSuggestion(current.suggestion_id, {
      ...(targetRulesetId ? { ruleset_id: targetRulesetId } : {}),
      accepted_indexes: [...selectedIndexes.value].sort((a, b) => a - b),
    });
    acceptedRulesetId.value = result.ruleset_id || targetRulesetId || "";
    ElMessage.success(
      result.duplicate
        ? t("rules.sandbox.acceptDuplicate")
        : t("rules.sandbox.acceptDone", {
            count: result.accepted_rule_ids.length || selectedIndexes.value.length,
          }),
    );
  } catch {
    aiError.value = t("rules.sandbox.acceptFailed");
  } finally {
    accepting.value = false;
  }
}

function jumpToReplayWithAccepted() {
  if (acceptedRulesetId.value) {
    rulesetMode.value = "override";
    overrideRulesetIds.value = [acceptedRulesetId.value];
  }
  if (suggestion.value?.source_query) {
    liveQuery.value = suggestion.value.source_query;
  }
  activeTab.value = "replay";
}

async function dismissSelected() {
  aiError.value = "";
  const current = suggestion.value;
  if (!current) return;
  dismissing.value = true;
  try {
    const updated = await rulesApi.dismissAiSuggestion(current.suggestion_id);
    suggestion.value = { ...current, ...updated, status: updated?.status ?? "dismissed" };
    ElMessage.success(t("rules.sandbox.dismissed"));
  } catch {
    aiError.value = t("rules.sandbox.dismissFailed");
  } finally {
    dismissing.value = false;
  }
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void loadBase();
  },
);

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await loadBase();
});
</script>

<template>
  <div class="sl-stack" data-test="rules-sandbox-page">
    <PageHeader
      :title="t('rules.ia.sandboxTitle')"
      :subtitle="t('rules.ia.sandboxSubtitle')"
    />

    <ElTabs v-model="activeTab" data-test="sandbox-tabs">
      <!-- Primary Tab: Pipeline Replay Workbench -->
      <ElTabPane :label="t('rules.ia.sandboxTabReplay')" name="replay">
        <div class="sl-workspace sl-workspace--split" data-test="sandbox-workspace">
          <section class="sl-card sl-stack" data-test="sandbox-live-section">
            <div class="sl-section-head">
              <div>
                <h2 class="sl-card__title">{{ t("rules.ia.sandboxConfigTitle") }}</h2>
                <p class="sl-card__description">{{ t("rules.ia.sandboxConfigDesc") }}</p>
              </div>
              <div class="sl-toolbar">
                <select v-model="sandboxEnv" class="sl-select" data-test="sandbox-env-select">
                  <option value="primary">{{ t("projectScope.envPrimary") }}</option>
                  <option value="staging">{{ t("projectScope.envStaging") }}</option>
                </select>
                <StatusBadge
                  v-if="previewResult?.connector?.name"
                  :label="previewResult.connector.name"
                  tone="info"
                  data-test="sandbox-connector-badge"
                />
              </div>
            </div>

            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.ia.sandboxPipelineLabel") }}</span>
              <ElSelect
                v-model="selectedPipelineKey"
                style="width: 100%"
                data-test="sandbox-pipeline-select"
              >
                <ElOption
                  v-for="opt in pipelineOptions"
                  :key="opt.key"
                  :label="opt.label"
                  :value="opt.key"
                />
              </ElSelect>
              <span v-if="selectedProfile" class="sl-field__hint">
                {{ t("rules.ia.sandboxBoundCount", { count: (selectedProfile.ruleset_bindings ?? []).length }) }}
              </span>
            </label>

            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.ia.sandboxRulesSourceLabel") }}</span>
              <select
                v-model="rulesetMode"
                class="sl-select"
                data-test="sandbox-ruleset-mode"
                @change="userSelectedRulesetMode = true"
              >
                <option value="bound">{{ t("rules.ia.sandboxSourceBound") }}</option>
                <option value="override">{{ t("rules.ia.sandboxSourceOverride") }}</option>
                <option value="json">{{ t("rules.ia.sandboxSourceJson") }}</option>
              </select>
            </label>

            <label v-if="rulesetMode === 'override'" class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.rulesetLabel") }}</span>
              <ElSelect
                v-model="overrideRulesetIds"
                multiple
                filterable
                style="width: 100%"
                data-test="sandbox-ruleset"
              >
                <ElOption
                  v-for="rs in rulesetsState.data.value"
                  :key="rs.id"
                  :label="`${rs.name} (${rs.slug})`"
                  :value="rs.id"
                />
              </ElSelect>
            </label>

            <label v-if="rulesetMode === 'json'" class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.rulesJsonLabel") }}</span>
              <textarea
                v-model="rulesJsonText"
                class="sl-textarea"
                rows="5"
                :placeholder="t('rules.sandbox.rulesJsonPlaceholder')"
                data-test="sandbox-rules-json"
              />
            </label>

            <div class="sl-form-grid">
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.sandbox.queryLabel") }}</span>
                <input
                  v-model="liveQuery"
                  class="sl-input"
                  :placeholder="t('rules.sandbox.queryPlaceholder')"
                  data-test="sandbox-query"
                  @keyup.enter="runPreview"
                />
              </label>
              <label class="sl-field">
                <span class="sl-field__label">{{ t("rules.sandbox.topKLabel") }}</span>
                <input
                  v-model="topK"
                  class="sl-input"
                  type="number"
                  min="1"
                  max="100"
                  data-test="sandbox-top-k"
                />
              </label>
            </div>

            <div class="sl-inline">
              <ElButton
                type="primary"
                :loading="previewing"
                data-test="sandbox-run"
                @click="runPreview"
              >
                {{ previewing ? t("rules.sandbox.previewing") : t("rules.sandbox.previewAction") }}
              </ElButton>
            </div>
            <p v-if="previewError" class="sl-form-error" role="alert" data-test="sandbox-error">
              {{ previewError }}
            </p>
          </section>

          <section class="sl-card sl-stack" data-test="sandbox-result">
            <h2 class="sl-card__title">{{ t("rules.sandbox.resultTitle") }}</h2>
            <template v-if="previewView">
              <div
                v-if="previewView.appliedRulesets.length > 0"
                class="sl-inline sl-wrap"
                data-test="sandbox-applied-rulesets"
              >
                <StatusBadge
                  v-for="rs in previewView.appliedRulesets"
                  :key="rs.ruleset_id"
                  :label="`${rs.ruleset_slug} (${rs.ruleset_version})`"
                  tone="info"
                />
              </div>

              <DiffPanel
                :title="t('rules.sandbox.diffTitle')"
                :before-label="t('rules.sandbox.beforeLabel')"
                :after-label="t('rules.sandbox.afterLabel')"
                :before="previewView.beforeText"
                :after="previewView.afterText"
              />

              <div
                v-if="previewView.newItems.length > 0 || previewView.upItems.length > 0 || previewView.downItems.length > 0"
                class="sl-stack"
              >
                <div v-if="previewView.newItems.length > 0" class="sl-inline sl-wrap">
                  <span class="sl-field__label">{{ t("rules.sandbox.newItems") }}</span>
                  <StatusBadge v-for="item in previewView.newItems" :key="`new-${asString(item.item_id)}`" :label="itemDisplay(item)" tone="info" />
                </div>
                <div v-if="previewView.upItems.length > 0" class="sl-inline sl-wrap">
                  <span class="sl-field__label">{{ t("rules.sandbox.upItems") }}</span>
                  <StatusBadge v-for="item in previewView.upItems" :key="`up-${asString(item.item_id)}`" :label="itemDisplay(item)" tone="success" />
                </div>
                <div v-if="previewView.downItems.length > 0" class="sl-inline sl-wrap">
                  <span class="sl-field__label">{{ t("rules.sandbox.downItems") }}</span>
                  <StatusBadge v-for="item in previewView.downItems" :key="`down-${asString(item.item_id)}`" :label="itemDisplay(item)" tone="warning" />
                </div>
              </div>

              <div class="sl-stack" data-test="sandbox-pipeline-trace">
                <div class="sl-inline sl-wrap">
                  <h3 class="sl-card__title">{{ t("rules.sandbox.pipelineTraceTitle") }}</h3>
                  <StatusBadge
                    :label="`${previewView.pipelineId || 'default'} · ${previewView.pipelineVersion || 'pl-default-v1'}`"
                    tone="accent"
                  />
                </div>
                <div
                  v-for="trace in previewView.stageTraces"
                  :key="trace.key"
                  class="sl-card sl-inline sl-wrap"
                  :data-test="`sandbox-stage-trace-${trace.stageId}`"
                >
                  <strong>{{ trace.stageId }}</strong>
                  <StatusBadge :label="stageKindLabel(trace.kind)" tone="info" />
                  <StatusBadge :label="stageStatusLabel(trace.status)" :tone="stageStatusTone(trace.status)" />
                  <span class="sl-field__hint">{{ trace.durationMs }}ms</span>
                  <span class="sl-field__hint">{{ trace.inputCount }} → {{ trace.outputCount }}</span>
                  <StatusBadge
                    v-if="trace.warningCode"
                    :label="warningCodeLabel(trace.warningCode)"
                    :title="trace.warningCode"
                    tone="warning"
                  />
                </div>
              </div>

              <div v-if="previewView.conflicts.length > 0" class="sl-stack" data-test="sandbox-conflicts">
                <h3 class="sl-card__title">{{ t("rules.sandbox.conflictsTitle") }}</h3>
                <div v-for="(c, idx) in previewView.conflicts" :key="idx" class="sl-inline sl-wrap" :title="c.code">
                  <StatusBadge
                    :label="conflictSeverityLabel(c.severity)"
                    :tone="c.severity === 'blocking' ? 'danger' : 'warning'"
                  />
                  <span>{{ c.explanation }}</span>
                  <span class="sl-field__hint">{{ matchModeLabel(c.mode) }} {{ c.pattern }}</span>
                </div>
              </div>

              <div v-if="previewView.blockedIds.length > 0" class="sl-inline sl-wrap">
                <span class="sl-field__label">{{ t("rules.sandbox.blockedItems") }}</span>
                <StatusBadge
                  v-for="id in previewView.blockedIds"
                  :key="id"
                  :label="id"
                  tone="danger"
                />
              </div>
            </template>
            <pre v-else-if="previewResult" class="sl-textarea">{{ prettyJson(previewResult) }}</pre>
            <p v-else class="sl-card__description">
              {{ t("rules.ia.sandboxEmptyHint") }}
            </p>
          </section>
        </div>
      </ElTabPane>

      <!-- Secondary Tab: AI Rule Suggestion -->
      <ElTabPane :label="t('rules.ia.sandboxTabAi')" name="ai">
        <section class="sl-card sl-stack" data-test="sandbox-ai-section">
          <div>
            <h2 class="sl-card__title">{{ t("rules.sandbox.aiTitle") }}</h2>
            <p class="sl-card__description">{{ t("rules.sandbox.aiSubtitle") }}</p>
          </div>
          <div class="sl-form-grid">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.clusterLabel") }}</span>
              <select v-model="aiClusterId" class="sl-select" data-test="sandbox-ai-cluster">
                <option value="">{{ t("rules.sandbox.clusterPlaceholder") }}</option>
                <option
                  v-if="
                    routeClusterId &&
                    !clustersState.data.value.some((cluster) => cluster.cluster_id === routeClusterId)
                  "
                  :value="routeClusterId"
                >
                  {{ routeClusterId }}
                </option>
                <option
                  v-for="cluster in clustersState.data.value"
                  :key="cluster.cluster_id"
                  :value="cluster.cluster_id"
                >
                  {{ cluster.title }} ({{ cluster.cluster_id }})
                </option>
              </select>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.rulesetTargetLabel") }}</span>
              <select v-model="aiRulesetId" class="sl-select" data-test="sandbox-ai-ruleset">
                <option value="">{{ t("rules.sandbox.rulesetTargetPlaceholder") }}</option>
                <option
                  v-for="ruleset in rulesetsState.data.value"
                  :key="ruleset.id"
                  :value="ruleset.id"
                >
                  {{ ruleset.name }} ({{ ruleset.slug }})
                </option>
              </select>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.queryLabel") }}</span>
              <input v-model="aiQuery" class="sl-input" data-test="sandbox-ai-query" />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("rules.sandbox.descriptionLabel") }}</span>
              <input v-model="aiDescription" class="sl-input" data-test="sandbox-ai-description" />
            </label>
          </div>
          <div class="sl-inline">
            <ElButton
              type="primary"
              :loading="generating"
              data-test="sandbox-ai-generate"
              @click="generateSuggestion"
            >
              {{ generating ? t("rules.sandbox.generating") : t("rules.sandbox.generateAction") }}
            </ElButton>
          </div>
          <p v-if="aiError" class="sl-form-error" role="alert" data-test="sandbox-ai-error">
            {{ aiError }}
          </p>

          <div v-if="suggestion" data-test="sandbox-suggestion-card">
            <AiInsightCard
              :title="t('rules.sandbox.suggestionsTitle')"
              :summary="
                t('rules.sandbox.suggestionSummary', {
                  query: suggestion.source_query || t('rules.sandbox.suggestionSourceQueryEmpty'),
                  count: suggestion.rules.length,
                })
              "
              :degradation-patterns="suggestion.warnings"
              :source="suggestion.provider === 'rule-fallback' ? 'heuristic' : suggestion.provider"
            >
              <div class="sl-stack">
                <div
                  v-for="rule in suggestion.rules"
                  :key="rule.index"
                  class="sl-card sl-stack"
                  :data-test="`sandbox-suggestion-rule-${rule.index}`"
                >
                  <div class="sl-inline sl-wrap">
                    <label class="sl-inline">
                      <input
                        type="checkbox"
                        :checked="selectedIndexes.includes(rule.index)"
                        :data-test="`sandbox-suggestion-rule-check-${rule.index}`"
                        @change="toggleRule(rule.index, ($event.target as HTMLInputElement).checked)"
                      />
                      <span>{{ t("rules.sandbox.ruleSelectLabel") }}</span>
                    </label>
                    <strong>{{ ruleTypeLabel(rule.type) }}</strong>
                    <StatusBadge
                      :label="`${Math.round(rule.confidence * 100)}%${isLowConfidence(rule.confidence, rule.needs_review) ? ` · ${t('rules.sandbox.lowConfidence')}` : ''}`"
                      :tone="isLowConfidence(rule.confidence, rule.needs_review) ? 'warning' : 'success'"
                    />
                  </div>
                  <div class="sl-field__hint">
                    {{ t("rules.ia.sandboxRuleMatchLabel") }}{{ matchModeLabel(rule.match.mode) }} · {{ rule.match.pattern || "*" }}
                  </div>
                  <div>{{ formatRulePayload(rule, (key, params) => t(key, params ?? {})) }}</div>
                  <div v-if="rule.reason" class="sl-field__hint">
                    {{ t("rules.ia.sandboxRuleReasonLabel") }}{{ rule.reason }}
                  </div>
                </div>
                <label v-if="hasLowConfidenceSuggestion" class="sl-inline">
                  <input
                    v-model="lowConfidenceConfirm"
                    type="checkbox"
                    data-test="sandbox-low-confidence-confirm"
                  />
                  <span>{{ t("rules.sandbox.lowConfidenceConfirm") }}</span>
                </label>
                <div class="sl-inline sl-wrap">
                  <ElButton
                    type="primary"
                    :loading="accepting"
                    data-test="sandbox-accept"
                    @click="acceptSelected"
                  >
                    {{ t("rules.sandbox.acceptSelected") }}
                  </ElButton>
                  <ElButton
                    v-if="acceptedRulesetId"
                    data-test="sandbox-go-replay"
                    @click="jumpToReplayWithAccepted"
                  >
                    {{ t("rules.ia.sandboxGoReplay") }}
                  </ElButton>
                  <ElButton
                    :loading="dismissing"
                    data-test="sandbox-dismiss"
                    @click="dismissSelected"
                  >
                    {{ t("rules.sandbox.dismiss") }}
                  </ElButton>
                </div>
              </div>
            </AiInsightCard>
          </div>
        </section>
      </ElTabPane>
    </ElTabs>
  </div>
</template>

<style scoped>
.sl-wrap {
  flex-wrap: wrap;
  gap: 8px;
}
</style>
