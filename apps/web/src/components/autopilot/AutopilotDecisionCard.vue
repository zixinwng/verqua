<script setup lang="ts">
import { ElButton } from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { AutopilotClusterContext, AutopilotRun } from "../../api/client";
import SerpDiffPanel from "../rules/SerpDiffPanel.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import {
  autopilotCasesRoutingLink,
  autopilotRunTrack,
  summarizeSerpDiff,
} from "../../utils/autopilot";
import { formatRuleMatchCondition, formatRulePayload } from "../../utils/ruleFormat";
import { serpQueriesFromSnapshot } from "../../utils/serpDiff";

const props = withDefaults(
  defineProps<{
    run: AutopilotRun;
    clusterTitle?: string;
    rulesetName?: string;
    busy?: boolean;
    highlighted?: boolean;
    previewExpandedDefault?: boolean;
  }>(),
  {
    previewExpandedDefault: false,
  },
);

const emit = defineEmits<{
  (event: "adopt", run: AutopilotRun): void;
  (event: "tune", run: AutopilotRun): void;
  (event: "dismiss", run: AutopilotRun): void;
  (event: "submit-approval", run: AutopilotRun): void;
  (event: "experiment", run: AutopilotRun): void;
  (event: "triage-brief", run: AutopilotRun): void;
  (event: "triage-temporary", run: AutopilotRun): void;
  (event: "detail", run: AutopilotRun): void;
  (event: "toggle-preview", expanded: boolean): void;
}>();

const { t } = useI18n();

const previewExpanded = ref(props.previewExpandedDefault);
watch(
  () => props.previewExpandedDefault,
  (next) => {
    previewExpanded.value = next;
  },
);

function togglePreview() {
  previewExpanded.value = !previewExpanded.value;
  emit("toggle-preview", previewExpanded.value);
}

const context = computed<AutopilotClusterContext>(
  () => props.run.cluster_context ?? { cluster_id: "" },
);
const clusterId = computed(() => {
  const contextId = context.value.cluster_id;
  if (typeof contextId === "string" && contextId) return contextId;
  const sourceId = props.run.source.cluster_id;
  return typeof sourceId === "string" ? sourceId : null;
});
const title = computed(() => {
  if (props.clusterTitle && props.clusterTitle !== clusterId.value) return props.clusterTitle;
  if (typeof context.value.title === "string" && context.value.title) return context.value.title;
  if (props.run.suggestion?.source_query) return props.run.suggestion.source_query;
  if (typeof props.run.source.query === "string") return props.run.source.query;
  return props.run.run_id;
});
const rootCause = computed(() => {
  const category = context.value.root_cause_category;
  return typeof category === "string" && category ? category : null;
});
const track = computed(() => autopilotRunTrack(props.run));
const guardTrack = computed(
  () =>
    props.run.status === "model_track_recommended" ||
    track.value === "model" ||
    track.value === "engineering",
);
const temporary = computed(() => props.run.triage?.temporary === true);
const isFallback = computed(() => props.run.suggestion?.provider === "rule-fallback");
const brief = computed(() => props.run.triage?.brief ?? null);
const briefSync = computed(() => props.run.triage?.brief_sync ?? null);
const decisionContext = computed(() => props.run.decision_context ?? null);
const experimentLink = computed(() => decisionContext.value?.experiment.link ?? null);
const experimentEligible = computed(
  () => decisionContext.value?.experiment.eligible === true && Boolean(experimentLink.value),
);
const casesRoutingLink = computed(() => autopilotCasesRoutingLink(props.run));
const serpQueries = computed(() =>
  serpQueriesFromSnapshot(
    props.run.preview_snapshot,
    props.run.suggestion?.source_query ??
      (typeof props.run.source.query === "string" ? props.run.source.query : ""),
  ),
);
const serpSummary = computed(() => summarizeSerpDiff(serpQueries.value));
const serpSummaryText = computed(() => {
  const stats = serpSummary.value;
  if (stats.queryCount === 0) return "";
  const key =
    stats.zeroBeforeCount > 0
      ? "ux.autopilot.decision.previewSummaryZeroToRecall"
      : "ux.autopilot.decision.previewSummary";
  return t(key, {
    queries: stats.queryCount,
    after: stats.afterCount,
    top3: stats.top3ChangedCount,
  });
});

const ruleSummaries = computed(() =>
  (props.run.suggestion?.rules ?? []).map((rule) => {
    const confidence =
      typeof rule.confidence === "number" && Number.isFinite(rule.confidence)
        ? rule.confidence
        : null;
    const lowConfidence =
      confidence !== null ? Boolean(rule.needs_review) || confidence < 0.7 : false;
    return {
      index: rule.index,
      type: rule.type,
      condition: formatRuleMatchCondition(rule.match, t),
      summary: formatRulePayload(rule, t),
      reason: typeof rule.reason === "string" ? rule.reason.trim() : "",
      confidence,
      lowConfidence,
    };
  }),
);
const sandboxLink = computed(() => {
  const params = new URLSearchParams();
  params.set("tab", "replay");
  if (clusterId.value) params.set("cluster_id", clusterId.value);
  if (props.run.ruleset_id) params.set("ruleset_id", props.run.ruleset_id);
  if (props.run.suggestion_id && props.run.status === "awaiting_adoption") {
    params.set("suggestion_id", props.run.suggestion_id);
  }
  return `/rules/sandbox?${params.toString()}`;
});

const maturityLabel = computed(() => {
  if (props.run.status === "awaiting_adoption") {
    return t("ux.autopilot.decision.maturity.previewReady");
  }
  if (props.run.status === "gate_passed") {
    return experimentEligible.value
      ? t("ux.autopilot.decision.maturity.gatePassedExperiment")
      : t("ux.autopilot.decision.maturity.gatePassedApproval");
  }
  if (props.run.status === "model_track_recommended") {
    return track.value === "engineering"
      ? t("ux.autopilot.decision.maturity.engineeringRecommended")
      : t("ux.autopilot.decision.maturity.modelRecommended");
  }
  const key = `overview.autopilot.status.${props.run.status}`;
  const translated = t(key);
  return translated === key ? props.run.status : translated;
});

const primaryLabel = computed(() => {
  switch (props.run.status) {
    case "awaiting_adoption":
      return t("ux.autopilot.decision.primaryAdopt");
    case "gate_passed":
      return experimentEligible.value
        ? t("ux.autopilot.decision.createExperiment")
        : t("ux.autopilot.decision.primarySubmitApproval");
    case "model_track_recommended":
      return track.value === "engineering"
        ? t("ux.autopilot.decision.primaryGenerateEngineeringBrief")
        : t("ux.autopilot.decision.primaryGenerateBrief");
    default:
      return "";
  }
});

const safetyHint = computed(() => {
  switch (props.run.status) {
    case "awaiting_adoption":
      return t("ux.autopilot.decision.safetyHint.adopt");
    case "gate_passed":
      return experimentEligible.value
        ? t("ux.autopilot.decision.safetyHint.experiment")
        : t("ux.autopilot.decision.safetyHint.submitApproval");
    case "model_track_recommended":
      return track.value === "engineering"
        ? t("ux.autopilot.decision.safetyHint.engineeringBrief")
        : t("ux.autopilot.decision.safetyHint.modelBrief");
    default:
      return "";
  }
});

const primaryTestId = computed(() => {
  switch (props.run.status) {
    case "awaiting_adoption":
      return `autopilot-adopt-${props.run.run_id}`;
    case "gate_passed":
      return experimentEligible.value
        ? `autopilot-create-experiment-${props.run.run_id}`
        : `autopilot-submit-approval-${props.run.run_id}`;
    case "model_track_recommended":
      return `autopilot-triage-brief-${props.run.run_id}`;
    default:
      return `autopilot-primary-${props.run.run_id}`;
  }
});

function triggerPrimary() {
  if (props.run.status === "awaiting_adoption") emit("adopt", props.run);
  else if (props.run.status === "gate_passed") {
    if (experimentEligible.value) emit("experiment", props.run);
    else emit("submit-approval", props.run);
  } else if (props.run.status === "model_track_recommended") emit("triage-brief", props.run);
}

function closeMenu(event: MouseEvent) {
  const target = event.currentTarget as HTMLElement | null;
  target?.closest("details")?.removeAttribute("open");
}

function menuAction(event: MouseEvent, action: () => void) {
  action();
  closeMenu(event);
}

function statusTone(status: string): StatusTone {
  if (status === "gate_passed" || status === "awaiting_adoption") return "warning";
  if (status === "model_track_recommended") return "accent";
  if (status === "dismissed" || status === "cancelled") return "neutral";
  if (status.endsWith("_failed")) return "danger";
  if (status === "model_brief_created" || status === "experiment_created") return "success";
  return "info";
}

function rootCauseLabel(category: string | null): string {
  if (!category) return t("overview.autopilot.triage.unknownRootCause");
  const key = `cases.clusters.rootCause.${category}`;
  const translated = t(key);
  return translated === key ? category : translated;
}

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}

function syncTone(status: string | undefined): StatusTone {
  if (status === "synced") return "success";
  if (status === "failed") return "danger";
  return "neutral";
}
</script>

<template>
  <article
    class="sl-card decision-card"
    :class="[`decision-card--${run.status}`, { 'is-highlighted': highlighted }]"
    :data-test="`autopilot-decision-${run.run_id}`"
  >
    <!-- Layer 1: Problem & Impact -->
    <header class="decision-card__head">
      <div class="decision-card__title">
        <div class="decision-card__badges-inline">
          <StatusBadge :label="maturityLabel" :tone="statusTone(run.status)" />
          <StatusBadge
            :label="t(`overview.autopilot.triage.trackBadge.${track}`)"
            :tone="track === 'rules' ? 'accent' : 'warning'"
          />
          <StatusBadge v-if="temporary" :label="t('overview.autopilot.triage.temporaryBadge')" tone="warning" />
          <StatusBadge
            v-if="isFallback"
            :label="t('ux.autopilot.decision.fallbackBadge')"
            tone="neutral"
          />
        </div>
        <h3>{{ title }}</h3>
        <p v-if="context.root_cause_summary" class="sl-card__description decision-card__summary">
          {{ context.root_cause_summary }}
        </p>
      </div>
      <div class="decision-card__head-links">
        <router-link
          v-if="clusterId"
          class="sl-link decision-card__cluster-link"
          :to="`/cases/clusters/${clusterId}`"
          :data-test="`autopilot-decision-cluster-link-${run.run_id}`"
        >
          {{ t("ux.autopilot.decision.openClusterScene") }}
        </router-link>
      </div>
    </header>

    <div class="decision-card__meta">
      <span class="decision-card__metric">{{ t("overview.autopilot.decision.affectedPv", { pv: context.affected_pv ?? 0 }) }}</span>
      <span class="decision-card__metric">{{ t("overview.autopilot.decision.caseCount", { count: context.case_count ?? 0 }) }}</span>
      <span>{{ t("overview.autopilot.decision.rootCause", { category: rootCauseLabel(rootCause) }) }}</span>
      <span v-if="run.ruleset_id">{{ t("overview.autopilot.decision.ruleset", { name: rulesetName ?? run.ruleset_id }) }}</span>
    </div>

    <div
      v-if="run.status === 'gate_passed'"
      class="decision-card__next-step"
      :data-test="`autopilot-next-step-${run.run_id}`"
    >
      <span class="decision-card__next-step-label">
        {{ t("ux.autopilot.decision.nextStepLabel") }}
      </span>
      <span>
        {{
          experimentEligible
            ? t("ux.autopilot.decision.nextStepExperimentEligible")
            : t("ux.autopilot.decision.nextStepGatePassed")
        }}
      </span>
    </div>

    <div
      v-if="guardTrack"
      class="sl-banner sl-banner--warning decision-card__guard"
      role="status"
      data-test="autopilot-triage-guard"
    >
      <span>{{ t("overview.autopilot.triage.guard") }}</span>
    </div>

    <!-- Layer 2: Proposed Changes & Progressive Preview -->
    <div v-if="ruleSummaries.length > 0" class="decision-card__rules">
      <span class="sl-field__label">{{ t("overview.autopilot.decision.proposedRules") }}</span>
      <div
        v-for="rule in ruleSummaries"
        :key="rule.index"
        class="decision-card__rule-item"
      >
        <div class="sl-inline sl-wrap decision-card__rule-main">
          <StatusBadge :label="ruleTypeLabel(rule.type)" tone="info" />
          <StatusBadge
            v-if="rule.confidence !== null"
            :label="`${Math.round(rule.confidence * 100)}%${rule.lowConfidence ? ` · ${t('rules.sandbox.lowConfidence')}` : ''}`"
            :tone="rule.lowConfidence ? 'warning' : 'success'"
            :data-test="`autopilot-rule-confidence-${run.run_id}-${rule.index}`"
          />
          <span class="decision-card__rule-condition">{{ rule.condition }}</span>
          <span class="decision-card__rule-action">{{ rule.summary }}</span>
        </div>
        <p v-if="rule.reason" class="decision-card__rule-reason">
          {{ t("ux.autopilot.decision.ruleReasonPrefix") }}{{ rule.reason }}
        </p>
      </div>
    </div>

    <div
      v-if="serpQueries.length > 0"
      class="decision-card__preview"
      :data-test="`autopilot-decision-preview-${run.run_id}`"
    >
      <div
        class="decision-card__preview-bar"
        :data-test="`autopilot-preview-summary-${run.run_id}`"
      >
        <span class="decision-card__preview-summary">{{ serpSummaryText }}</span>
        <ElButton
          text
          type="primary"
          size="small"
          :data-test="`autopilot-preview-toggle-${run.run_id}`"
          @click="togglePreview"
        >
          {{
            previewExpanded
              ? t("ux.autopilot.decision.collapsePreview")
              : t("ux.autopilot.decision.expandPreview")
          }}
        </ElButton>
      </div>
      <SerpDiffPanel
        v-if="previewExpanded"
        :queries="serpQueries"
        :title="t('overview.autopilot.decision.previewTitle')"
        compact
      />
    </div>

    <div v-if="brief" class="decision-card__brief" data-test="autopilot-brief-summary">
      <div class="sl-inline sl-wrap">
        <strong>{{ t("overview.autopilot.triage.briefTitle") }}</strong>
        <StatusBadge
          v-if="briefSync"
          :label="t(`overview.autopilot.triage.sync.${briefSync.status}`)"
          :tone="syncTone(briefSync.status)"
        />
        <StatusBadge :label="t(`overview.autopilot.triage.source.${brief.source}`)" tone="info" />
      </div>
      <p class="sl-card__description">{{ brief.summary }}</p>
      <ul class="decision-card__brief-actions">
        <li v-for="(action, index) in brief.recommended_actions" :key="index">{{ action }}</li>
      </ul>
      <ElButton
        v-if="clusterId"
        tag="router-link"
        size="small"
        :to="casesRoutingLink"
        :data-test="`autopilot-brief-cluster-link-${run.run_id}`"
      >
        {{ t("overview.autopilot.triage.openCluster") }}
      </ElButton>
    </div>

    <div v-if="run.suggestion?.warnings && run.suggestion.warnings.length > 0" class="decision-card__warnings">
      <StatusBadge
        v-for="warning in run.suggestion.warnings"
        :key="warning"
        :label="t(`overview.autopilot.warningLabels.${warning}`)"
        :title="warning"
        tone="warning"
      />
    </div>

    <!-- Layer 3: Decision CTA + Safety Expectation -->
    <footer class="decision-card__actions">
      <div class="decision-card__action-row">
        <ElButton
          type="primary"
          :loading="busy"
          :data-test="primaryTestId"
          @click="triggerPrimary"
        >
          {{ primaryLabel }}
        </ElButton>
        <ElButton
          :disabled="busy"
          :data-test="`autopilot-dismiss-${run.run_id}`"
          @click="emit('dismiss', run)"
        >
          {{ t("ux.autopilot.decision.secondaryReject") }}
        </ElButton>
        <details
          class="decision-card__more"
          :data-test="`autopilot-more-menu-${run.run_id}`"
        >
          <summary
            class="decision-card__more-trigger"
            :data-test="`autopilot-more-${run.run_id}`"
            :title="t('ux.autopilot.decision.moreActionsHint')"
          >
            {{ t("ux.autopilot.decision.moreActions") }} ▾
          </summary>
          <div class="decision-card__more-panel" role="menu">
            <template v-if="run.status === 'awaiting_adoption'">
              <button
                type="button"
                class="decision-card__more-item"
                role="menuitem"
                :data-test="`autopilot-tune-${run.run_id}`"
                @click="menuAction($event, () => emit('tune', run))"
              >
                <strong>{{ t("ux.autopilot.decision.tune") }}</strong>
                <span>{{ t("ux.autopilot.decision.tuneHint") }}</span>
              </button>
            </template>
            <template v-if="run.status === 'model_track_recommended'">
              <button
                type="button"
                class="decision-card__more-item"
                role="menuitem"
                :data-test="`autopilot-triage-temporary-${run.run_id}`"
                @click="menuAction($event, () => emit('triage-temporary', run))"
              >
                <strong>{{ t("ux.autopilot.decision.temporaryRule") }}</strong>
                <span>{{ t("ux.autopilot.decision.temporaryRuleHint") }}</span>
              </button>
              <template v-if="track === 'model'">
                <router-link
                  class="decision-card__more-item"
                  role="menuitem"
                  :to="clusterId ? `/rules/models?action=export&cluster_id=${encodeURIComponent(clusterId)}` : '/rules/models?action=export'"
                  :data-test="`autopilot-export-dataset-${run.run_id}`"
                  @click="closeMenu"
                >
                  <strong>{{ t("rankingModels.autopilot.exportClusterDataset") }}</strong>
                  <span>{{ t("rankingModels.autopilot.exportClusterDatasetHint") }}</span>
                </router-link>
                <router-link
                  class="decision-card__more-item"
                  role="menuitem"
                  :to="clusterId ? `/rules/models?action=train&cluster_id=${encodeURIComponent(clusterId)}` : '/rules/models?action=train'"
                  :data-test="`autopilot-train-model-${run.run_id}`"
                  @click="closeMenu"
                >
                  <strong>{{ t("rankingModels.autopilot.trainRankingModel") }}</strong>
                  <span>{{ t("rankingModels.autopilot.trainRankingModelHint") }}</span>
                </router-link>
              </template>
            </template>
            <template v-if="run.status === 'gate_passed' && !experimentEligible">
              <router-link
                class="decision-card__more-item"
                role="menuitem"
                to="/rules/releases"
                :data-test="`autopilot-view-releases-${run.run_id}`"
                @click="closeMenu"
              >
                <strong>{{ t("ux.autopilot.decision.approvalRequired") }}</strong>
                <span>{{ t("ux.autopilot.decision.approvalRequiredHint") }}</span>
              </router-link>
            </template>
            <router-link
              class="decision-card__more-item"
              role="menuitem"
              :to="sandboxLink"
              :data-test="`autopilot-sandbox-${run.run_id}`"
              @click="closeMenu"
            >
              <strong>{{ t("ux.autopilot.decision.openSandbox") }}</strong>
              <span>{{ t("ux.autopilot.decision.openSandboxHint") }}</span>
            </router-link>
            <button
              type="button"
              class="decision-card__more-item"
              role="menuitem"
              :data-test="`autopilot-decision-detail-${run.run_id}`"
              @click="menuAction($event, () => emit('detail', run))"
            >
              <strong>{{ t("ux.autopilot.decision.rawLog") }}</strong>
              <span>{{ t("ux.autopilot.decision.rawLogHint") }}</span>
            </button>
          </div>
        </details>
      </div>
      <p
        v-if="safetyHint"
        class="decision-card__safety-hint"
        :data-test="`autopilot-safety-hint-${run.run_id}`"
      >
        {{ safetyHint }}
      </p>
    </footer>
  </article>
</template>

<style scoped>
.decision-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  border-left: 3px solid var(--accent);
}

.decision-card.is-highlighted {
  border-color: var(--accent-line);
  box-shadow: 0 0 0 2px var(--accent-soft), var(--shadow-card);
}

.decision-card--gate_passed {
  border-left-color: var(--success);
}

.decision-card--model_track_recommended {
  border-left-color: var(--warning);
}

.decision-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.decision-card__title {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 300px;
}

.decision-card__title h3 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.decision-card__summary {
  margin: 0;
}

.decision-card__badges-inline {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.decision-card__head-links {
  display: flex;
  align-items: center;
  gap: 10px;
}

.decision-card__cluster-link {
  font-size: 12.5px;
  white-space: nowrap;
}

.decision-card__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  font-size: 12px;
  color: var(--text-secondary);
}

.decision-card__metric {
  font-weight: 600;
  color: var(--text);
}

.decision-card__next-step {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 9px 12px;
  border-radius: var(--radius-md);
  background: var(--success-soft);
  color: var(--success-on-tint);
  font-size: 12.5px;
  line-height: 1.5;
}

.decision-card__next-step-label {
  font-family: var(--font-mono);
  font-size: 10.5px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  font-weight: 600;
}

.decision-card__guard {
  align-items: center;
}

.decision-card__rules,
.decision-card__brief,
.decision-card__warnings {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.decision-card__rule-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: var(--surface-muted);
}

.decision-card__rule-main {
  gap: 8px;
  align-items: center;
}

.decision-card__rule-condition {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.decision-card__rule-action {
  font-size: 13px;
  font-weight: 550;
  color: var(--text);
}

.decision-card__rule-reason {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.decision-card__preview {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.decision-card__preview-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-radius: var(--radius-md);
  background: var(--surface-muted);
  border: 1px solid var(--line);
}

.decision-card__preview-summary {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.decision-card__brief-actions {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.decision-card__actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.decision-card__action-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.decision-card__safety-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}

.decision-card__more {
  position: relative;
}

.decision-card__more-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  box-sizing: border-box;
  height: var(--control-sm);
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow-sm);
  font-family: var(--font-display);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  list-style: none;
  cursor: pointer;
  user-select: none;
}

.decision-card__more-trigger::-webkit-details-marker {
  display: none;
}

.decision-card__more-trigger:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.decision-card__more-panel {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 280px;
  max-width: min(360px, 90vw);
  padding: 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  box-shadow: var(--shadow-popover, var(--shadow-card));
}

.decision-card__more-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text);
  text-align: left;
  text-decoration: none;
  cursor: pointer;
  transition: background var(--motion);
}

.decision-card__more-item:hover,
.decision-card__more-item:focus-visible {
  background: var(--surface-hover);
  outline: none;
}

.decision-card__more-item strong {
  font-size: 12.5px;
  font-weight: 550;
}

.decision-card__more-item span {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-muted);
}

@media (max-width: 640px) {
  .decision-card__more-panel {
    position: static;
    margin-top: 6px;
    min-width: 0;
  }
}
</style>
