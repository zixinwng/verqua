<script setup lang="ts">
import { ElButton, ElMessage } from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import {
  casesApi,
  rulesApi,
  type CaseCluster,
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

const { t } = useI18n();
const route = useRoute();
const projectStore = useProjectStore();
const sandboxEnv = ref<"primary" | "staging">("primary");

const rulesetsState = useAsyncData(
  () =>
    rulesApi.listRulesets(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as RuleSet[],
);
const clustersState = useAsyncData(
  () =>
    casesApi.listClusters({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      limit: 100,
    }),
  [] as CaseCluster[],
);

const routeClusterId = typeof route.query.cluster_id === "string" ? route.query.cluster_id : "";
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

const liveRulesetId = ref("");
const rulesJsonText = ref("");
const liveQuery = ref("");
const topK = ref("10");
const previewing = ref(false);
const previewError = ref("");
const previewResult = ref<SandboxPreviewResult | Record<string, unknown> | null>(null);
const previewedQuery = ref("");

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
  detailText: string;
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

function isLowConfidence(confidence: number, needsReview: boolean): boolean {
  return needsReview || confidence < 0.7;
}

const hasLowConfidenceSuggestion = computed(() => {
  const current = suggestion.value;
  if (!current) return false;
  if (current.confidence_max < 0.7) return true;
  return current.rules.some((rule) => isLowConfidence(rule.confidence, rule.needs_review));
});

function confidencePercent(value: unknown): string {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return "—";
  return `${Math.round(number * 100)}%`;
}

function confidenceBadge(rule: RuleSuggestion["rules"][number]): string {
  const low = isLowConfidence(rule.confidence, rule.needs_review);
  return `${confidencePercent(rule.confidence)} · ${
    low ? t("rules.sandbox.lowConfidence") : t("rules.sandbox.highConfidence")
  }`;
}

function confidenceTone(rule: RuleSuggestion["rules"][number]): StatusTone {
  return isLowConfidence(rule.confidence, rule.needs_review) ? "warning" : "success";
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

function conflictLabel(code: string): string {
  if (!code) return t("rules.sandbox.conflictUnknown");
  const key = `rules.sandbox.conflictLabels.${code}`;
  const translated = t(key);
  return translated === key ? code : translated;
}

function warningLabel(code: string): string {
  if (!code) return t("rules.sandbox.conflictUnknown");
  const key = `rules.sandbox.warningCodes.${code}`;
  const translated = t(key);
  return translated === key ? code : translated;
}

function detailText(detail: unknown): string {
  if (!isRecord(detail)) return "";
  const entries = Object.entries(detail).filter(
    ([, value]) => value !== undefined && value !== null && value !== "",
  );
  if (entries.length === 0) return "";
  return entries
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(", ");
}

async function loadBase() {
  await Promise.all([rulesetsState.run(), clustersState.run()]);
  const first = rulesetsState.data.value[0]?.id ?? "";
  if (!liveRulesetId.value && first) liveRulesetId.value = first;
  if (!aiRulesetId.value && first) aiRulesetId.value = first;
}

async function generateSuggestion() {
  aiError.value = "";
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
    if (!selectedIndexes.value.includes(index)) {
      selectedIndexes.value = [...selectedIndexes.value, index];
    }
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
      accepted_indexes: [...selectedIndexes.value].sort((left, right) => left - right),
    });
    if (result.duplicate) {
      ElMessage.info(t("rules.sandbox.acceptDuplicate"));
    } else {
      ElMessage.success(
        t("rules.sandbox.acceptDone", {
          count: result.accepted_rule_ids.length || selectedIndexes.value.length,
        }),
      );
    }
  } catch {
    aiError.value = t("rules.sandbox.acceptFailed");
  } finally {
    accepting.value = false;
  }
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

function parseRulesJson(): { rules?: Record<string, unknown>[]; error?: string } {
  const raw = rulesJsonText.value.trim();
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { error: t("rules.sandbox.rulesJsonInvalid") };
    }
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
  const parsedRules = parseRulesJson();
  if (parsedRules.error) {
    previewError.value = parsedRules.error;
    return;
  }
  const rules = parsedRules.rules;
  if (!rules && !liveRulesetId.value) {
    previewError.value = t("rules.sandbox.rulesetRequired");
    return;
  }
  const topKValue = Number(topK.value);
  const effectiveTopK =
    Number.isInteger(topKValue) && topKValue > 0 && topKValue <= 100 ? topKValue : 10;
  previewing.value = true;
  try {
    const body: {
      project_id?: string;
      env?: "primary" | "staging";
      query: string;
      rules?: Record<string, unknown>[];
      ruleset_id?: string;
      top_k: number;
    } = {
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      env: sandboxEnv.value,
      query: liveQuery.value.trim(),
      top_k: effectiveTopK,
    };
    if (rules && rules.length > 0) body.rules = rules;
    else if (liveRulesetId.value) body.ruleset_id = liveRulesetId.value;
    if (!body.rules && !body.ruleset_id) {
      previewError.value = t("rules.sandbox.rulesetRequired");
      return;
    }
    const result = await rulesApi.previewSandbox(
      body as Parameters<typeof rulesApi.previewSandbox>[0],
    );
    previewResult.value = result as unknown as Record<string, unknown>;
    previewedQuery.value = liveQuery.value.trim();
  } catch {
    previewError.value = t("rules.sandbox.failed");
  } finally {
    previewing.value = false;
  }
}

function itemLabel(item: Record<string, unknown>): string {
  const title = asString(item.title);
  const id = asString(item.item_id);
  const rank = asNumber(item.rank);
  const identity = title && id ? `${title} (${id})` : title || id || "—";
  return rank !== null
    ? `${t("rules.sandbox.itemRank", { rank })} · ${identity}`
    : identity;
}

function itemScore(item: Record<string, unknown>): string {
  const score = asNumber(item.score);
  return score === null ? "" : t("rules.sandbox.itemScore", { score });
}

const previewView = computed(() => {
  const root = isRecord(previewResult.value) ? previewResult.value : null;
  if (!root) return null;
  const result = isRecord(root.result) ? root.result : null;
  if (!result) return null;

  const items = Array.isArray(result.items)
    ? (result.items.filter(isRecord) as PreviewItem[])
    : [];
  const blockedIds = Array.isArray(result.blocked_item_ids)
    ? result.blocked_item_ids.filter((value): value is string => typeof value === "string")
    : [];
  const effectiveQuery = asString(result.effective_query) || previewedQuery.value;
  const expandedQueries = Array.isArray(result.expanded_queries)
    ? result.expanded_queries.filter((value): value is string => typeof value === "string")
    : [];
  const rewritten = effectiveQuery !== previewedQuery.value || expandedQueries.length > 0;

  const upItems: PreviewItem[] = [];
  const downItems: PreviewItem[] = [];
  const newItems: PreviewItem[] = [];
  const unchanged: PreviewItem[] = [];
  for (const item of items) {
    const rank = asNumber(item.rank);
    const previous = asNumber(item.previous_rank);
    if (rank !== null && previous !== null) {
      if (rank < previous) upItems.push(item);
      else if (rank > previous) downItems.push(item);
      else unchanged.push(item);
    } else if (rewritten || item.is_new === true) {
      newItems.push(item);
    } else {
      unchanged.push(item);
    }
  }
  const listLines = items
    .map((item) => {
      const score = itemScore(item);
      return `${itemLabel(item)}${score ? ` · ${score}` : ""}`;
    })
    .join("\n");
  const beforeText = `${t("rules.sandbox.beforeQueryLabel")}: ${previewedQuery.value}`;
  const afterLines = [`${t("rules.sandbox.effectiveQuery")}: ${effectiveQuery}`];
  if (expandedQueries.length > 0) {
    afterLines.push(`${t("rules.sandbox.afterQueryLabel")}: ${expandedQueries.join(", ")}`);
  }
  if (listLines) afterLines.push(listLines);
  const afterText = afterLines.join("\n");

  const conflicts: ConflictView[] = [];
  const rawConflicts = isRecord(root.conflicts) ? root.conflicts : {};
  const seen = new Set<string>();
  const groups = [
    Array.isArray(rawConflicts.blocking) ? rawConflicts.blocking : [],
    Array.isArray(rawConflicts.warnings) ? rawConflicts.warnings : [],
    Array.isArray(rawConflicts.conflicts) ? rawConflicts.conflicts : [],
  ];
  for (const group of groups) {
    for (const raw of group) {
      if (!isRecord(raw)) continue;
      const code = asString(raw.code);
      const match = isRecord(raw.match) ? raw.match : {};
      const mode = asString(match.mode);
      const pattern = asString(match.pattern);
      const ruleIds = Array.isArray(raw.rule_ids)
        ? raw.rule_ids.filter((value): value is string => typeof value === "string")
        : [];
      const severity: "blocking" | "warning" =
        raw.severity === "blocking" ? "blocking" : "warning";
      const key = `${severity}:${code}:${ruleIds.join(",")}:${mode}:${pattern}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const detail = detailText(raw.detail);
      const baseExplanation = conflictLabel(code);
      conflicts.push({
        severity,
        code,
        ruleIds,
        mode,
        pattern,
        explanation: detail ? `${baseExplanation} · ${detail}` : baseExplanation,
        detailText: detail,
      });
    }
  }

  const runtimeWarnings = Array.isArray(result.warnings)
    ? result.warnings.filter(isRecord).map((entry) => {
        const code = asString(entry.code);
        const detail = detailText(entry.detail);
        return {
          code,
          label: warningLabel(code),
          detail,
          itemId: asString(entry.item_id),
        };
      })
    : [];

  const pipelineId = asString(result.pipeline_id);
  const pipelineVersion = asString(result.pipeline_version);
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

  return {
    effectiveQuery,
    expandedQueries,
    beforeText,
    afterText,
    newItems,
    upItems,
    downItems,
    unchanged,
    blockedIds,
    listLines,
    conflicts,
    runtimeWarnings,
    pipelineId,
    pipelineVersion,
    stageTraces,
    items,
    rawResult: result,
  };
});

function stageStatusLabel(status: string): string {
  const key = `rules.sandbox.stageStatuses.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

function stageStatusTone(status: string): StatusTone {
  if (status === "failed_open") return "danger";
  if (status === "skipped") return "warning";
  return "success";
}

function conflictTone(severity: string): StatusTone {
  return severity === "blocking" ? "danger" : "warning";
}

function conflictSeverityLabel(severity: string): string {
  return severity === "blocking"
    ? t("rules.sandbox.conflictBlocking")
    : t("rules.sandbox.conflictWarning");
}

watch(
  () => projectStore.activeProjectId,
  () => {
    liveRulesetId.value = "";
    aiRulesetId.value = "";
    if (!routeClusterId) aiClusterId.value = "";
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
      :eyebrow="t('rules.sandbox.eyebrow')"
      :title="t('rules.sandbox.title')"
      :subtitle="t('rules.sandbox.subtitle')"
    />

    <div class="sl-workspace sl-workspace--split" data-test="sandbox-workspace">
    <section class="sl-card sl-stack" data-test="sandbox-ai-section">
      <div class="sl-stack">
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
          <input
            v-model="aiQuery"
            class="sl-input"
            :placeholder="t('rules.sandbox.queryPlaceholder')"
            data-test="sandbox-ai-query"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.sandbox.descriptionLabel") }}</span>
          <input
            v-model="aiDescription"
            class="sl-input"
            :placeholder="t('rules.sandbox.descriptionPlaceholder')"
            data-test="sandbox-ai-description"
          />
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
            <div class="sl-inline" style="flex-wrap: wrap">
              <StatusBadge :label="suggestion.provider" tone="info" />
              <StatusBadge :label="`${confidencePercent(suggestion.confidence_max)}`" tone="accent" />
              <StatusBadge
                :label="suggestion.status"
                :tone="suggestion.status === 'accepted' ? 'success' : suggestion.status === 'dismissed' ? 'neutral' : 'warning'"
              />
              <span v-if="suggestion.source_cluster_id" class="sl-field__hint">
                {{ suggestion.source_cluster_id }}
              </span>
            </div>
            <div
              v-for="rule in suggestion.rules"
              :key="rule.index"
              class="sl-card sl-stack"
              style="gap: 6px"
              :data-test="`sandbox-suggestion-rule-${rule.index}`"
            >
              <div class="sl-inline" style="flex-wrap: wrap">
                <label class="sl-inline" style="gap: 6px">
                  <input
                    type="checkbox"
                    :checked="selectedIndexes.includes(rule.index)"
                    :data-test="`sandbox-suggestion-rule-check-${rule.index}`"
                    @change="
                      toggleRule(
                        rule.index,
                        ($event.target as HTMLInputElement).checked,
                      )
                    "
                  />
                  <span>{{ t("rules.sandbox.ruleSelectLabel") }}</span>
                </label>
                <strong>{{ t("rules.sandbox.ruleIndex", { index: rule.index + 1 }) }}</strong>
                <StatusBadge :label="typeLabel(rule.type)" tone="accent" />
                <StatusBadge
                  :label="confidenceBadge(rule)"
                  :tone="confidenceTone(rule)"
                />
                <StatusBadge
                  v-if="rule.needs_review"
                  :label="t('rules.sandbox.needsReview')"
                  tone="warning"
                />
              </div>
              <span class="sl-field__hint">
                {{ matchModeLabel(rule.match.mode) }} · {{ rule.match.pattern || "*" }} · #
                {{ rule.priority }}
              </span>
              <code style="font-size: 11.5px; word-break: break-all">
                {{ prettyJson(rule.payload).replace(/\s+/gu, " ") }}
              </code>
              <span class="sl-field__hint">
                {{ t("rules.sandbox.ruleReason") }}: {{ rule.reason }}
              </span>
            </div>
            <label v-if="hasLowConfidenceSuggestion" class="sl-inline" style="gap: 8px">
              <input
                v-model="lowConfidenceConfirm"
                type="checkbox"
                data-test="sandbox-low-confidence-confirm"
              />
              <span>{{ t("rules.sandbox.lowConfidenceConfirm") }}</span>
            </label>
            <div class="sl-inline">
              <ElButton
                type="primary"
                :loading="accepting"
                data-test="sandbox-accept"
                @click="acceptSelected"
              >
                {{ accepting ? t("rules.sandbox.accepting") : t("rules.sandbox.acceptSelected") }}
              </ElButton>
              <ElButton
                :loading="dismissing"
                data-test="sandbox-dismiss"
                @click="dismissSelected"
              >
                {{ dismissing ? t("rules.sandbox.dismissing") : t("rules.sandbox.dismiss") }}
              </ElButton>
            </div>
          </div>
        </AiInsightCard>
      </div>
      <p v-else class="sl-card__description" data-test="sandbox-suggestions-empty">
        {{ t("rules.sandbox.suggestionsEmpty") }}
      </p>
    </section>

    <section class="sl-card sl-stack" data-test="sandbox-live-section">
      <div class="sl-section-head">
        <div>
          <h2 class="sl-card__title">{{ t("rules.sandbox.liveTitle") }}</h2>
          <p class="sl-card__description">{{ t("rules.sandbox.liveSubtitle") }}</p>
        </div>
        <div class="sl-toolbar">
          <select v-model="sandboxEnv" class="sl-select" data-test="sandbox-env-select">
            <option value="primary">{{ t("projectScope.envPrimary") }}</option>
            <option value="staging">{{ t("projectScope.envStaging") }}</option>
          </select>
          <StatusBadge
            v-if="(previewResult?.connector as { name?: string } | undefined)?.name"
            :label="(previewResult!.connector as { name: string }).name"
            tone="info"
            data-test="sandbox-connector-badge"
          />
        </div>
      </div>
      <div class="sl-form-grid">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.sandbox.rulesetLabel") }}</span>
          <select v-model="liveRulesetId" class="sl-select" data-test="sandbox-ruleset">
            <option value="">{{ t("rules.sandbox.rulesetPlaceholder") }}</option>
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
          <input
            v-model="liveQuery"
            class="sl-input"
            :placeholder="t('rules.sandbox.queryPlaceholder')"
            data-test="sandbox-query"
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
            :placeholder="t('rules.sandbox.topKPlaceholder')"
            data-test="sandbox-top-k"
          />
        </label>
      </div>
      <label class="sl-field">
        <span class="sl-field__label">{{ t("rules.sandbox.rulesJsonLabel") }}</span>
        <textarea
          v-model="rulesJsonText"
          class="sl-textarea"
          :placeholder="t('rules.sandbox.rulesJsonPlaceholder')"
          data-test="sandbox-rules-json"
        />
      </label>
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
      <template v-if="previewResult">
        <template v-if="previewView">
          <DiffPanel
            :title="t('rules.sandbox.diffTitle')"
            :before-label="t('rules.sandbox.beforeLabel')"
            :after-label="t('rules.sandbox.afterLabel')"
            :before="previewView.beforeText"
            :after="previewView.afterText"
          />

          <div class="sl-card sl-stack" style="gap: 6px" data-test="sandbox-pipeline-trace">
            <h3 class="sl-card__title">{{ t("rules.sandbox.pipelineTraceTitle") }}</h3>
            <div class="sl-inline" style="flex-wrap: wrap">
              <span class="sl-field__label">{{ t("rules.sandbox.pipelineLabel") }}</span>
              <StatusBadge
                :label="
                  previewView.pipelineId
                    ? `${previewView.pipelineId} · ${previewView.pipelineVersion || '—'}`
                    : '—'
                "
                tone="info"
              />
            </div>
            <p v-if="previewView.stageTraces.length === 0" class="sl-field__hint">
              {{ t("rules.sandbox.pipelineTraceEmpty") }}
            </p>
            <div
              v-for="(trace, index) in previewView.stageTraces"
              :key="trace.key"
              class="sl-inline"
              style="flex-wrap: wrap; gap: 6px"
              :data-test="`sandbox-stage-trace-${trace.stageId}`"
            >
              <StatusBadge :label="`${index + 1} ${trace.stageId}`" tone="info" />
              <StatusBadge
                :label="stageStatusLabel(trace.status)"
                :tone="stageStatusTone(trace.status)"
              />
              <span class="sl-field__hint">
                {{ trace.kind }} · {{ trace.durationMs }}ms ·
                {{ t("rules.sandbox.stageCounts", { input: trace.inputCount, output: trace.outputCount }) }}
                <template v-if="trace.warningCode"> · {{ trace.warningCode }}</template>
              </span>
            </div>
          </div>

          <div class="sl-stack" style="gap: 6px">
            <span class="sl-field__label">{{ t("rules.sandbox.effectiveQuery") }}</span>
            <div class="sl-inline" style="flex-wrap: wrap">
              <StatusBadge :label="previewView.effectiveQuery || '—'" tone="accent" />
              <StatusBadge
                v-for="expanded in previewView.expandedQueries"
                :key="expanded"
                :label="expanded"
                tone="info"
              />
            </div>
          </div>

          <div
            class="sl-grid"
            style="grid-template-columns: repeat(4, minmax(0, 1fr))"
          >
            <div class="sl-card sl-stack" style="gap: 6px" data-test="sandbox-diff-new">
              <span class="sl-field__label">{{ t("rules.sandbox.newItems") }}</span>
              <span v-if="previewView.newItems.length === 0" class="sl-field__hint">
                {{ t("rules.sandbox.noChanges") }}
              </span>
              <ul v-else class="sl-stack" style="margin: 0; padding-left: 16px; font-size: 12.5px">
                <li v-for="item in previewView.newItems" :key="String(item.item_id)">
                  {{ itemLabel(item) }}
                </li>
              </ul>
            </div>
            <div class="sl-card sl-stack" style="gap: 6px" data-test="sandbox-diff-up">
              <span class="sl-field__label">{{ t("rules.sandbox.upItems") }}</span>
              <span v-if="previewView.upItems.length === 0" class="sl-field__hint">
                {{ t("rules.sandbox.noChanges") }}
              </span>
              <ul v-else class="sl-stack" style="margin: 0; padding-left: 16px; font-size: 12.5px">
                <li v-for="item in previewView.upItems" :key="String(item.item_id)">
                  {{ itemLabel(item) }}
                </li>
              </ul>
            </div>
            <div class="sl-card sl-stack" style="gap: 6px" data-test="sandbox-diff-down">
              <span class="sl-field__label">{{ t("rules.sandbox.downItems") }}</span>
              <span v-if="previewView.downItems.length === 0" class="sl-field__hint">
                {{ t("rules.sandbox.noChanges") }}
              </span>
              <ul v-else class="sl-stack" style="margin: 0; padding-left: 16px; font-size: 12.5px">
                <li v-for="item in previewView.downItems" :key="String(item.item_id)">
                  {{ itemLabel(item) }}
                </li>
              </ul>
            </div>
            <div class="sl-card sl-stack" style="gap: 6px" data-test="sandbox-diff-blocked">
              <span class="sl-field__label">{{ t("rules.sandbox.blockedItems") }}</span>
              <span v-if="previewView.blockedIds.length === 0" class="sl-field__hint">
                {{ t("rules.sandbox.noChanges") }}
              </span>
              <ul v-else class="sl-stack" style="margin: 0; padding-left: 16px; font-size: 12.5px">
                <li v-for="id in previewView.blockedIds" :key="id">{{ id }}</li>
              </ul>
            </div>
          </div>

          <div class="sl-stack" style="gap: 8px" data-test="sandbox-conflicts">
            <h3 class="sl-card__title">{{ t("rules.sandbox.conflictsTitle") }}</h3>
            <p v-if="previewView.conflicts.length === 0" class="sl-card__description">
              {{ t("rules.sandbox.noConflicts") }}
            </p>
            <div
              v-for="(conflict, index) in previewView.conflicts"
              :key="`${conflict.code}-${index}`"
              class="sl-card sl-stack"
              style="gap: 6px"
            >
              <div class="sl-inline" style="flex-wrap: wrap">
                <StatusBadge
                  :label="conflictSeverityLabel(conflict.severity)"
                  :tone="conflictTone(conflict.severity)"
                />
                <span>{{ conflict.explanation }}</span>
              </div>
              <span class="sl-field__hint">
                {{ conflict.code }}
                <template v-if="conflict.mode || conflict.pattern">
                  · {{ t("rules.sandbox.conflictMatch", { mode: conflict.mode, pattern: conflict.pattern }) }}
                </template>
              </span>
              <span v-if="conflict.ruleIds.length > 0" class="sl-field__hint">
                {{ t("rules.sandbox.conflictRuleIds", { ids: conflict.ruleIds.join(", ") }) }}
              </span>
            </div>
          </div>

          <div v-if="previewView.runtimeWarnings.length > 0" class="sl-stack" style="gap: 8px">
            <h3 class="sl-card__title">{{ t("rules.sandbox.runtimeWarningsTitle") }}</h3>
            <div
              v-for="(warning, index) in previewView.runtimeWarnings"
              :key="`${warning.code}-${index}`"
              class="sl-inline" style="flex-wrap: wrap"
            >
              <StatusBadge :label="warning.label" tone="warning" />
              <span class="sl-field__hint">
                {{ warning.code }}<template v-if="warning.itemId"> · {{ warning.itemId }}</template>
                <template v-if="warning.detail"> · {{ warning.detail }}</template>
              </span>
            </div>
          </div>
        </template>

        <div class="sl-stack">
          <span class="sl-field__label">{{ t("rules.sandbox.rawResultTitle") }}</span>
          <pre class="sl-textarea">{{ prettyJson(previewResult) }}</pre>
        </div>
      </template>
      <p v-else class="sl-card__description">{{ t("rules.sandbox.resultEmpty") }}</p>
    </section>
    </div>
  </div>
</template>
