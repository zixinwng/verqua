<script setup lang="ts">
import { ElButton } from "element-plus";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { CaseCluster, RuleSuggestion } from "../../api/client";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatRuleMatchCondition, formatRulePayload } from "../../utils/ruleFormat";
import { autopilotStatusLabel, autopilotStatusTone } from "../../utils/autopilot";

const props = withDefaults(
  defineProps<{
    suggestion: RuleSuggestion;
    cluster?: CaseCluster | null;
    clusterTitle?: string;
    rulesetName?: string;
    readonly?: boolean;
    legacy?: boolean;
  }>(),
  {
    readonly: false,
    legacy: false,
  },
);

const emit = defineEmits<{
  (event: "accept", suggestion: RuleSuggestion): void;
  (event: "dismiss", suggestion: RuleSuggestion): void;
  (event: "detail", suggestion: RuleSuggestion): void;
}>();

const { t, te } = useI18n();

const clusterCtx = computed(() => props.suggestion.cluster_context ?? props.cluster ?? null);

const targetTitle = computed(() => {
  if (props.suggestion.source_cluster_id) {
    return (
      clusterCtx.value?.title ??
      props.clusterTitle ??
      props.suggestion.source_query ??
      props.suggestion.source_cluster_id
    );
  }
  return props.suggestion.source_query ?? props.suggestion.source_case_id ?? "—";
});

const rootCauseSummary = computed(() => {
  const summary = clusterCtx.value?.root_cause_summary;
  return typeof summary === "string" && summary.trim() ? summary.trim() : "";
});

const rootCauseCategory = computed(() => {
  const cat = clusterCtx.value?.root_cause_category;
  return typeof cat === "string" && cat.trim() ? cat.trim() : null;
});

const affectedPv = computed(() => {
  const val = clusterCtx.value?.affected_pv;
  return typeof val === "number" && Number.isFinite(val) ? val : null;
});

const caseCount = computed(() => {
  const val = clusterCtx.value?.case_count;
  return typeof val === "number" && Number.isFinite(val) ? val : null;
});

const isFallback = computed(() => props.suggestion.provider === "rule-fallback");

const queryHint = computed(() => {
  if (!props.suggestion.source_cluster_id || !props.suggestion.source_query) return "";
  return props.suggestion.source_query === targetTitle.value ? "" : props.suggestion.source_query;
});

const clusterLink = computed(() =>
  props.suggestion.source_cluster_id
    ? `/cases/clusters/${props.suggestion.source_cluster_id}`
    : null,
);

const sandboxLink = computed(() => {
  const params = new URLSearchParams();
  params.set("tab", "replay");
  params.set("suggestion_id", props.suggestion.suggestion_id);
  if (props.suggestion.source_cluster_id) {
    params.set("cluster_id", props.suggestion.source_cluster_id);
  } else if (props.suggestion.source_query) {
    params.set("query", props.suggestion.source_query);
  }
  if (props.suggestion.ruleset_id) {
    params.set("ruleset_id", props.suggestion.ruleset_id);
  }
  return `/rules/sandbox?${params.toString()}`;
});

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  return te(key) ? t(key) : type;
}

function rootCauseLabel(category: string): string {
  const key = `cases.clusters.rootCause.${category}`;
  return te(key) ? t(key) : category;
}

function warningLabel(warning: string): string {
  const key = `overview.autopilot.warningLabels.${warning}`;
  return te(key) ? t(key) : warning;
}

const ruleSummaries = computed(() =>
  (props.suggestion.rules ?? []).map((rule) => {
    const confidence =
      typeof rule.confidence === "number" && Number.isFinite(rule.confidence)
        ? rule.confidence
        : null;
    const lowConfidence =
      confidence !== null ? Boolean(rule.needs_review) || confidence < 0.7 : false;
    return {
      index: rule.index,
      label: ruleTypeLabel(rule.type),
      condition: formatRuleMatchCondition(rule.match, t),
      summary: formatRulePayload(rule, t),
      reason: typeof rule.reason === "string" ? rule.reason.trim() : "",
      confidence,
      lowConfidence,
    };
  }),
);

const isPending = computed(() => {
  const status = String(props.suggestion.status);
  return status !== "accepted" && status !== "dismissed" && status !== "failed";
});

const statusLabel = computed(() =>
  isPending.value && !props.readonly
    ? t("ux.autopilot.decision.maturity.draft")
    : autopilotStatusLabel(props.suggestion.status, t),
);

const statusTone = computed<StatusTone>(() => {
  const tone = autopilotStatusTone(props.suggestion.status);
  if (props.suggestion.status === "ready") return "warning";
  return tone;
});
</script>

<template>
  <article
    class="sl-card autopilot-suggestion-card"
    :data-test="`autopilot-suggestion-card-${suggestion.suggestion_id}`"
  >
    <!-- Layer 1: Problem & Impact -->
    <header class="autopilot-suggestion-card__head">
      <div class="autopilot-suggestion-card__title">
        <div class="autopilot-suggestion-card__badges">
          <StatusBadge :label="statusLabel" :tone="statusTone" />
          <StatusBadge
            v-if="legacy"
            :label="t('ux.autopilot.suggestion.legacyBadge')"
            tone="neutral"
            data-test="autopilot-suggestion-legacy-badge"
          />
          <StatusBadge
            v-if="isFallback"
            :label="t('ux.autopilot.decision.fallbackBadge')"
            tone="neutral"
          />
        </div>
        <h3>{{ targetTitle }}</h3>
        <p v-if="rootCauseSummary" class="sl-card__description autopilot-suggestion-card__summary">
          {{ rootCauseSummary }}
        </p>
        <span v-else-if="queryHint" class="sl-field__hint">{{ queryHint }}</span>
      </div>
      <div class="autopilot-suggestion-card__head-links">
        <router-link
          v-if="clusterLink"
          class="sl-link autopilot-suggestion-card__link"
          :to="clusterLink"
          :data-test="`autopilot-suggestion-cluster-link-${suggestion.suggestion_id}`"
        >
          {{ t("ux.autopilot.decision.openClusterScene") }}
        </router-link>
      </div>
    </header>

    <div class="autopilot-suggestion-card__meta">
      <span v-if="affectedPv !== null" class="autopilot-suggestion-card__metric">
        {{ t("overview.autopilot.decision.affectedPv", { pv: affectedPv }) }}
      </span>
      <span v-if="caseCount !== null" class="autopilot-suggestion-card__metric">
        {{ t("overview.autopilot.decision.caseCount", { count: caseCount }) }}
      </span>
      <span v-if="rootCauseCategory">
        {{ t("overview.autopilot.decision.rootCause", { category: rootCauseLabel(rootCauseCategory) }) }}
      </span>
      <span>{{ t("ux.autopilot.suggestion.ruleset") }}: {{ rulesetName ?? "—" }}</span>
    </div>

    <!-- Layer 2: Proposed Rules, Reason, Warnings & Preview Entry -->
    <div v-if="ruleSummaries.length > 0" class="autopilot-suggestion-card__rules">
      <span class="sl-field__label">{{ t("ux.autopilot.suggestion.rules") }}</span>
      <div
        v-for="rule in ruleSummaries"
        :key="rule.index"
        class="autopilot-suggestion-card__rule-item"
      >
        <div class="sl-inline sl-wrap autopilot-suggestion-card__rule-main">
          <StatusBadge :label="rule.label" tone="info" />
          <StatusBadge
            v-if="rule.confidence !== null"
            :label="`${Math.round(rule.confidence * 100)}%${rule.lowConfidence ? ` · ${t('rules.sandbox.lowConfidence')}` : ''}`"
            :tone="rule.lowConfidence ? 'warning' : 'success'"
            :data-test="`autopilot-suggestion-confidence-${suggestion.suggestion_id}-${rule.index}`"
          />
          <span class="autopilot-suggestion-card__rule-condition">{{ rule.condition }}</span>
          <span class="autopilot-suggestion-card__rule-action">{{ rule.summary }}</span>
        </div>
        <p
          v-if="rule.reason"
          class="autopilot-suggestion-card__rule-reason"
          :data-test="`autopilot-suggestion-reason-${suggestion.suggestion_id}-${rule.index}`"
        >
          {{ t("ux.autopilot.decision.ruleReasonPrefix") }}{{ rule.reason }}
        </p>
      </div>
    </div>

    <div
      v-if="suggestion.warnings && suggestion.warnings.length > 0"
      class="sl-inline sl-wrap autopilot-suggestion-card__warnings"
      :data-test="`autopilot-suggestion-warnings-${suggestion.suggestion_id}`"
    >
      <StatusBadge
        v-for="warning in suggestion.warnings"
        :key="warning"
        :label="warningLabel(warning)"
        :title="warning"
        tone="warning"
      />
    </div>

    <div class="autopilot-suggestion-card__preview-bar">
      <span class="sl-field__hint">{{ t("ux.autopilot.decision.noPreviewHint") }}</span>
      <router-link
        class="sl-link autopilot-suggestion-card__link"
        :to="sandboxLink"
        :data-test="`autopilot-suggestion-sandbox-link-${suggestion.suggestion_id}`"
      >
        {{ t("ux.autopilot.decision.openSandboxPreview") }}
      </router-link>
    </div>

    <!-- Layer 3: Decision CTA -->
    <footer class="autopilot-suggestion-card__actions">
      <div v-if="!readonly" class="autopilot-suggestion-card__action-row">
        <ElButton
          type="primary"
          size="small"
          :data-test="`autopilot-suggestion-accept-${suggestion.suggestion_id}`"
          @click="emit('accept', suggestion)"
        >
          {{ t("ux.autopilot.suggestion.acceptPrimary") }}
        </ElButton>
        <ElButton
          size="small"
          :data-test="`autopilot-suggestion-dismiss-${suggestion.suggestion_id}`"
          @click="emit('dismiss', suggestion)"
        >
          {{ t("ux.autopilot.suggestion.rejectSecondary") }}
        </ElButton>
        <ElButton
          text
          size="small"
          :data-test="`autopilot-suggestion-detail-${suggestion.suggestion_id}`"
          @click="emit('detail', suggestion)"
        >
          {{ t("ux.autopilot.suggestion.viewTechDetails") }}
        </ElButton>
      </div>
      <div v-else class="autopilot-suggestion-card__action-row">
        <ElButton
          text
          size="small"
          :data-test="`autopilot-suggestion-detail-${suggestion.suggestion_id}`"
          @click="emit('detail', suggestion)"
        >
          {{ t("ux.autopilot.suggestion.viewTechDetails") }}
        </ElButton>
      </div>
      <p v-if="!readonly" class="autopilot-suggestion-card__safety-hint">
        {{ t("ux.autopilot.suggestion.acceptHint") }}
      </p>
    </footer>
  </article>
</template>

<style scoped>
.autopilot-suggestion-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  border-left: 3px solid var(--line-strong);
}

.autopilot-suggestion-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.autopilot-suggestion-card__title {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 280px;
}

.autopilot-suggestion-card__title h3 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.autopilot-suggestion-card__summary {
  margin: 0;
}

.autopilot-suggestion-card__badges {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.autopilot-suggestion-card__head-links {
  display: flex;
  align-items: center;
  gap: 10px;
}

.autopilot-suggestion-card__link {
  font-size: 12.5px;
  white-space: nowrap;
}

.autopilot-suggestion-card__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  font-size: 12px;
  color: var(--text-secondary);
}

.autopilot-suggestion-card__metric {
  font-weight: 600;
  color: var(--text);
}

.autopilot-suggestion-card__rules {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.autopilot-suggestion-card__rule-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: var(--surface-muted);
}

.autopilot-suggestion-card__rule-main {
  gap: 8px;
  align-items: center;
}

.autopilot-suggestion-card__rule-condition {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.autopilot-suggestion-card__rule-action {
  font-size: 13px;
  font-weight: 550;
  color: var(--text);
}

.autopilot-suggestion-card__rule-reason {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.autopilot-suggestion-card__warnings {
  gap: 6px;
}

.autopilot-suggestion-card__preview-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-radius: var(--radius-md);
  background: var(--surface-muted);
  border: 1px dashed var(--line);
}

.autopilot-suggestion-card__actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.autopilot-suggestion-card__action-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.autopilot-suggestion-card__safety-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}
</style>
