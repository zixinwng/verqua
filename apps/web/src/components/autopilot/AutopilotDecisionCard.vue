<script setup lang="ts">
import { ElButton } from "element-plus";;
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { AutopilotClusterContext, AutopilotRun } from "../../api/client";
import SerpDiffPanel from "../rules/SerpDiffPanel.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatRulePayload } from "../../utils/ruleFormat";
import { serpQueriesFromSnapshot } from "../../utils/serpDiff";

const props = defineProps<{
  run: AutopilotRun;
  clusterTitle?: string;
  rulesetName?: string;
  busy?: boolean;
  highlighted?: boolean;
}>();

const emit = defineEmits<{
  (event: "adopt", run: AutopilotRun): void;
  (event: "tune", run: AutopilotRun): void;
  (event: "dismiss", run: AutopilotRun): void;
  (event: "submit-approval", run: AutopilotRun): void;
  (event: "experiment", run: AutopilotRun): void;
  (event: "triage-brief", run: AutopilotRun): void;
  (event: "triage-temporary", run: AutopilotRun): void;
  (event: "detail", run: AutopilotRun): void;
}>();

const { t } = useI18n();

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
const track = computed(() => {
  const triageTrack = props.run.triage?.track;
  if (triageTrack === "model" || triageTrack === "engineering" || triageTrack === "rules") {
    return triageTrack;
  }
  if (rootCause.value === "ranking" || rootCause.value === "recall") return "model";
  if (rootCause.value === "data" || rootCause.value === "frontend") return "engineering";
  return "rules";
});
const guardTrack = computed(
  () =>
    props.run.status === "model_track_recommended" ||
    track.value === "model" ||
    track.value === "engineering",
);
const temporary = computed(() => props.run.triage?.temporary === true);
const brief = computed(() => props.run.triage?.brief ?? null);
const briefSync = computed(() => props.run.triage?.brief_sync ?? null);
const decisionContext = computed(() => props.run.decision_context ?? null);
const experimentLink = computed(() => decisionContext.value?.experiment.link ?? null);
const experimentEligible = computed(
  () => decisionContext.value?.experiment.eligible === true && Boolean(experimentLink.value),
);
const serpQueries = computed(() =>
  serpQueriesFromSnapshot(
    props.run.preview_snapshot,
    props.run.suggestion?.source_query ?? (typeof props.run.source.query === "string" ? props.run.source.query : ""),
  ),
);
const ruleSummaries = computed(() =>
  (props.run.suggestion?.rules ?? []).map((rule) => ({
    index: rule.index,
    type: rule.type,
    summary: formatRulePayload(rule, t),
    pattern: `${rule.match?.mode ?? ""}:${rule.match?.pattern ?? ""}`,
  })),
);
const sandboxLink = computed(() => {
  const params = new URLSearchParams();
  if (clusterId.value) params.set("cluster_id", clusterId.value);
  if (props.run.ruleset_id) params.set("ruleset_id", props.run.ruleset_id);
  const query = params.toString();
  return query ? `/rules/sandbox?${query}` : "/rules/sandbox";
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
      return t("ux.autopilot.decision.primaryGenerateBrief");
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

function statusLabel(status: string): string {
  const key = `overview.autopilot.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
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

function trackLabel(value: string): string {
  return t(`overview.autopilot.triage.tracks.${value}`);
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
    <header class="decision-card__head">
      <div class="decision-card__title">
        <span class="decision-card__eyebrow">
          {{ t("overview.autopilot.decision.eyebrow") }}
          <StatusBadge :label="statusLabel(run.status)" :tone="statusTone(run.status)" />
        </span>
        <h3>{{ title }}</h3>
        <p v-if="context.root_cause_summary" class="sl-card__description">
          {{ context.root_cause_summary }}
        </p>
      </div>
      <div class="decision-card__badges">
        <StatusBadge
          :label="t(`overview.autopilot.triage.trackBadge.${track}`)"
          :tone="track === 'rules' ? 'accent' : 'warning'"
        />
        <StatusBadge v-if="temporary" :label="t('overview.autopilot.triage.temporaryBadge')" tone="warning" />
      </div>
    </header>

    <div class="decision-card__meta">
      <span>{{ t("overview.autopilot.decision.affectedPv", { pv: context.affected_pv ?? 0 }) }}</span>
      <span>{{ t("overview.autopilot.decision.caseCount", { count: context.case_count ?? 0 }) }}</span>
      <span>{{ t("overview.autopilot.decision.rootCause", { category: rootCauseLabel(rootCause) }) }}</span>
      <span v-if="context.confidence !== null && context.confidence !== undefined">
        {{ t("overview.autopilot.decision.confidence", { value: Math.round(Number(context.confidence)) }) }}
      </span>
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

    <div v-if="ruleSummaries.length > 0" class="decision-card__rules">
      <span class="sl-field__label">{{ t("overview.autopilot.decision.proposedRules") }}</span>
      <div v-for="rule in ruleSummaries" :key="rule.index" class="sl-inline sl-wrap">
        <StatusBadge :label="ruleTypeLabel(rule.type)" tone="info" />
        <span>{{ rule.summary }}</span>
        <span class="sl-field__hint">{{ rule.pattern }}</span>
      </div>
    </div>

    <div
      v-if="serpQueries.length > 0"
      class="decision-card__preview"
      :data-test="`autopilot-decision-preview-${run.run_id}`"
    >
      <SerpDiffPanel :queries="serpQueries" :title="t('overview.autopilot.decision.previewTitle')" compact />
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
        tag="router-link"
        size="small"
        v-if="clusterId"
        :to="`/cases/clusters/${clusterId}`"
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
  gap: 4px;
  min-width: 0;
  flex: 1 1 280px;
}

.decision-card__title h3 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.decision-card__eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.decision-card__badges {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.decision-card__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  font-size: 12px;
  color: var(--text-secondary);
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
  gap: 6px;
}

.decision-card__preview {
  display: flex;
  flex-direction: column;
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
  gap: 8px;
}

.decision-card__action-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: flex-start;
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
