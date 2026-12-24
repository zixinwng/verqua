<script setup lang="ts">
import { ElButton } from "element-plus";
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
    :class="`decision-card--${run.status}`"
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
      <router-link
        v-if="clusterId"
        class="sl-button sl-button--secondary sl-button--sm"
        :to="`/cases/clusters/${clusterId}`"
        :data-test="`autopilot-brief-cluster-link-${run.run_id}`"
      >
        {{ t("overview.autopilot.triage.openCluster") }}
      </router-link>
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
      <template v-if="run.status === 'awaiting_adoption'">
        <ElButton
          type="primary"
          :loading="busy"
          :data-test="`autopilot-adopt-${run.run_id}`"
          @click="emit('adopt', run)"
        >
          {{ t("overview.autopilot.decision.adoptAction") }}
        </ElButton>
        <ElButton :disabled="busy" :data-test="`autopilot-tune-${run.run_id}`" @click="emit('tune', run)">
          {{ t("overview.autopilot.decision.tuneAction") }}
        </ElButton>
        <ElButton :disabled="busy" :data-test="`autopilot-dismiss-${run.run_id}`" @click="emit('dismiss', run)">
          {{ t("overview.autopilot.decision.dismissAction") }}
        </ElButton>
      </template>

      <template v-else-if="run.status === 'gate_passed'">
        <ElButton
          type="primary"
          :loading="busy"
          :data-test="`autopilot-submit-approval-${run.run_id}`"
          @click="emit('submit-approval', run)"
        >
          {{ t("overview.autopilot.decision.submitApprovalAction") }}
        </ElButton>
        <ElButton
          v-if="experimentEligible"
          :disabled="busy"
          :data-test="`autopilot-create-experiment-${run.run_id}`"
          @click="emit('experiment', run)"
        >
          {{ t("overview.autopilot.decision.createExperimentAction") }}
        </ElButton>
        <router-link
          v-else
          class="sl-button sl-button--secondary sl-button--sm"
          to="/rules/releases"
          :data-test="`autopilot-view-releases-${run.run_id}`"
        >
          {{ t("overview.autopilot.decision.approvalRequired") }}
        </router-link>
      </template>

      <template v-else-if="run.status === 'model_track_recommended'">
        <ElButton
          type="primary"
          :loading="busy"
          :data-test="`autopilot-triage-brief-${run.run_id}`"
          @click="emit('triage-brief', run)"
        >
          {{ t("overview.autopilot.triage.briefAction") }}
        </ElButton>
        <ElButton
          :disabled="busy"
          :data-test="`autopilot-triage-temporary-${run.run_id}`"
          @click="emit('triage-temporary', run)"
        >
          {{ t("overview.autopilot.triage.temporaryAction") }}
        </ElButton>
      </template>

      <router-link
        class="sl-button sl-button--secondary sl-button--sm"
        :to="sandboxLink"
        :data-test="`autopilot-sandbox-${run.run_id}`"
      >
        {{ t("overview.autopilot.decision.openSandbox") }}
      </router-link>
      <ElButton text :data-test="`autopilot-decision-detail-${run.run_id}`" @click="emit('detail', run)">
        {{ t("overview.autopilot.viewDetail") }}
      </ElButton>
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
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
</style>
