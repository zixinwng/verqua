<script setup lang="ts">
import { ElButton, ElTooltip } from "element-plus";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { AutopilotRun } from "../../api/client";
import { useProjectStore } from "../../stores/project";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";
import {
  autopilotPipelineStages,
  autopilotRunClusterId,
  autopilotRunTitle,
  autopilotStatusLabel,
  autopilotStatusTone,
  autopilotStepNameLabel,
  autopilotStepStatusLabel,
  isApprovalSubmitted,
} from "../../utils/autopilot";

const props = defineProps<{
  run: AutopilotRun;
  clusterTitle?: string;
  rulesetName?: string;
  busy?: boolean;
  highlighted?: boolean;
  approvalSubmitted?: boolean;
}>();

const emit = defineEmits<{
  (event: "detail", run: AutopilotRun): void;
  (event: "resume", run: AutopilotRun): void;
  (event: "cancel", run: AutopilotRun): void;
}>();

const { t } = useI18n();
const projectStore = useProjectStore();
const autopilotAiEnabled = computed(() => projectStore.isAiCapabilityEnabled("autopilot"));
const autopilotDisabledTip = computed(() =>
  !projectStore.activeProjectAiCapabilities.enabled
    ? t("aiCapability.disabledMasterNotice")
    : t("aiCapability.disabledNotice", { capability: t("admin.projects.form.aiAutopilot") }),
);

const title = computed(() => autopilotRunTitle(props.run, props.clusterTitle));
const clusterId = computed(() => autopilotRunClusterId(props.run));
const stages = computed(() => autopilotPipelineStages(props.run));
const statusLabel = computed(() => autopilotStatusLabel(props.run.status, t));
const statusTone = computed(() => autopilotStatusTone(props.run.status));
const approvalSubmitted = computed(
  () => props.approvalSubmitted || isApprovalSubmitted(props.run),
);

type ProgressKind = "gate" | "approval" | "brief" | "experiment" | "working";

interface ProgressView {
  kind: ProgressKind;
  label: string;
  hint: string;
}

const progress = computed<ProgressView | null>(() => {
  const status = String(props.run.status);
  if (status === "waiting_gate") {
    return {
      kind: "gate",
      label: t("ux.autopilot.progress.gatePending"),
      hint: t("ux.autopilot.progress.gatePendingHint"),
    };
  }
  if (status === "version_created") {
    return {
      kind: "gate",
      label: t("ux.autopilot.progress.versionCreated"),
      hint: t("ux.autopilot.progress.gatePendingHint"),
    };
  }
  if (status === "gate_passed") {
    if (!approvalSubmitted.value) return null;
    return {
      kind: "approval",
      label: t("ux.autopilot.progress.approvalPending"),
      hint: t("ux.autopilot.progress.approvalPendingHint"),
    };
  }
  if (status === "model_brief_created") {
    return {
      kind: "brief",
      label: t("ux.autopilot.progress.briefCreated"),
      hint: t("ux.autopilot.progress.briefHint"),
    };
  }
  if (status === "experiment_created") {
    return {
      kind: "experiment",
      label: t("ux.autopilot.progress.experimentCreated"),
      hint: "",
    };
  }
  if (["queued", "generating", "validating", "previewing"].includes(status)) {
    return {
      kind: "working",
      label: t("ux.autopilot.progress.generating"),
      hint: "",
    };
  }
  return null;
});

const releasesLink = computed(() => {
  const link = props.run.decision_context?.links.releases;
  return typeof link === "string" && link ? link : "/rules/releases";
});

const casesLink = computed(() => {
  const fromContext = props.run.decision_context?.links.clusters;
  if (typeof fromContext === "string" && fromContext) return fromContext;
  return clusterId.value ? `/cases/clusters/${clusterId.value}` : "/cases/clusters";
});

const experimentLink = computed(() => {
  const fromContext = props.run.decision_context?.experiment?.link;
  if (typeof fromContext === "string" && fromContext) return fromContext;
  return props.run.experiment_id ? `/experiments/${props.run.experiment_id}` : "/experiments/list";
});

const errorMessage = computed(() => {
  const message = props.run.error?.message;
  if (typeof message === "string" && message) return message;
  const stepError = props.run.steps?.find((step) => step.status === "failed")?.error_message;
  return typeof stepError === "string" ? stepError : "";
});

const resumeDisabled = computed(
  () =>
    props.run.status === "completed" ||
    props.run.status === "cancelled" ||
    !autopilotAiEnabled.value,
);

const cancelDisabled = computed(
  () => props.run.status === "completed" || props.run.status === "cancelled",
);
</script>

<template>
  <article
    class="sl-card autopilot-run-card"
    :class="{ 'is-highlighted': highlighted }"
    :data-test="`autopilot-run-${run.run_id}`"
  >
    <header class="autopilot-run-card__head">
      <div class="autopilot-run-card__title">
        <strong>{{ title }}</strong>
        <span class="sl-field__hint autopilot-run-card__mono">
          {{ run.run_id }} · {{ t("overview.autopilot.colSuggestion") }} {{ run.suggestion_id ?? "—" }}
        </span>
      </div>
      <div class="sl-inline sl-wrap">
        <StatusBadge :label="statusLabel" :tone="statusTone" />
        <StatusBadge :label="autopilotStepNameLabel(run.current_step, t)" tone="info" />
        <span class="sl-field__hint">{{ rulesetName ?? run.ruleset_id ?? t("overview.autopilot.defaultRuleset") }}</span>
      </div>
    </header>

    <section
      v-if="progress"
      class="autopilot-progress"
      :class="`autopilot-progress--${progress.kind}`"
      :data-test="`autopilot-progress-${run.run_id}`"
      :data-progress-kind="progress.kind"
    >
      <div class="autopilot-progress__head">
        <strong>{{ progress.label }}</strong>
        <span v-if="progress.kind === 'approval'" class="sl-field__hint">
          {{ autopilotStatusLabel(run.status, t) }}
        </span>
      </div>
      <div
        class="autopilot-progress__track"
        role="progressbar"
        :aria-label="progress.label"
        aria-valuetext="in-progress"
      >
        <span class="autopilot-progress__bar" />
      </div>
      <p v-if="progress.hint" class="autopilot-progress__hint">{{ progress.hint }}</p>
      <div v-if="progress.kind === 'approval'" class="sl-inline sl-wrap">
        <router-link
          class="sl-button sl-button--secondary sl-button--sm"
          :to="releasesLink"
          :data-test="`autopilot-progress-releases-${run.run_id}`"
        >
          {{ t("ux.autopilot.progress.openReleases") }}
        </router-link>
      </div>
      <div v-else-if="progress.kind === 'brief'" class="sl-inline sl-wrap">
        <router-link
          class="sl-button sl-button--secondary sl-button--sm"
          :to="casesLink"
          :data-test="`autopilot-cases-brief-link-${run.run_id}`"
        >
          {{ t("ux.autopilot.progress.openCasesBrief") }}
        </router-link>
      </div>
      <div v-else-if="progress.kind === 'experiment'" class="sl-inline sl-wrap">
        <router-link
          class="sl-button sl-button--secondary sl-button--sm"
          :to="experimentLink"
          :data-test="`autopilot-progress-experiment-${run.run_id}`"
        >
          {{ t("ux.autopilot.progress.openExperiment") }}
        </router-link>
      </div>
    </section>

    <p v-if="errorMessage" class="sl-form-error" :data-test="`autopilot-run-error-${run.run_id}`">
      {{ errorMessage }}
    </p>

    <ol class="autopilot-stepper">
      <li
        v-for="stage in stages"
        :key="stage.key"
        class="autopilot-stepper__step"
        :class="`is-${stage.status}`"
        :data-test="`autopilot-stage-${stage.key}`"
      >
        <span class="autopilot-stepper__dot" aria-hidden="true" />
        <span class="autopilot-stepper__name">{{ t(stage.labelKey) }}</span>
        <span class="autopilot-stepper__status">{{ autopilotStepStatusLabel(stage.status, t) }}</span>
      </li>
    </ol>

    <footer class="autopilot-run-card__actions">
      <span class="sl-field__hint">{{ formatTime(run.updated_at) }}</span>
      <div class="sl-inline sl-wrap">
        <ElButton
          size="small"
          :data-test="`autopilot-detail-${run.run_id}`"
          @click="emit('detail', run)"
        >
          {{ t("overview.autopilot.viewDetail") }}
        </ElButton>
        <ElTooltip
          :content="autopilotDisabledTip"
          :disabled="autopilotAiEnabled"
          placement="top"
        >
          <span>
            <ElButton
              size="small"
              :loading="busy"
              :disabled="resumeDisabled"
              :data-test="`autopilot-resume-${run.run_id}`"
              @click="emit('resume', run)"
            >
              {{ busy ? t("overview.autopilot.resuming") : t("overview.autopilot.resumeAction") }}
            </ElButton>
          </span>
        </ElTooltip>
        <ElButton
          size="small"
          type="danger"
          :loading="busy"
          :disabled="cancelDisabled"
          :data-test="`autopilot-cancel-${run.run_id}`"
          @click="emit('cancel', run)"
        >
          {{ busy ? t("overview.autopilot.cancelling") : t("overview.autopilot.cancelAction") }}
        </ElButton>
      </div>
    </footer>
  </article>
</template>

<style scoped>
.autopilot-run-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.autopilot-run-card.is-highlighted {
  border-color: var(--accent-line);
  box-shadow: 0 0 0 2px var(--accent-soft), var(--shadow-card);
}

.autopilot-run-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.autopilot-run-card__title {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.autopilot-run-card__mono {
  font-family: var(--font-mono);
}

.autopilot-run-card__actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.autopilot-progress {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--surface-muted);
}

.autopilot-progress__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
}

.autopilot-progress__track {
  position: relative;
  height: 6px;
  border-radius: var(--radius-full);
  background: var(--line);
  overflow: hidden;
}

.autopilot-progress__bar {
  position: absolute;
  inset: 0 auto 0 0;
  width: 40%;
  border-radius: inherit;
  background: var(--accent);
  animation: autopilot-progress-slide 1.4s ease-in-out infinite;
}

.autopilot-progress--approval .autopilot-progress__bar,
.autopilot-progress--brief .autopilot-progress__bar,
.autopilot-progress--experiment .autopilot-progress__bar {
  width: 100%;
  animation: none;
  opacity: 0.65;
}

.autopilot-progress__hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-muted);
}

.autopilot-stepper {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.autopilot-stepper__step {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  font-size: 11.5px;
  color: var(--text-faint);
}

.autopilot-stepper__step:not(:last-child)::after {
  content: "→";
  color: var(--text-faint);
  font-size: 11px;
}

.autopilot-stepper__step.is-pending::after {
  opacity: 0.6;
}

.autopilot-stepper__status {
  font-family: var(--font-mono);
  font-size: 10.5px;
}

.autopilot-stepper__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--line-strong);
}

.autopilot-stepper__step.is-succeeded {
  border-color: var(--success-soft);
  color: var(--success-on-tint);
}

.autopilot-stepper__step.is-succeeded .autopilot-stepper__dot {
  background: var(--success);
}

.autopilot-stepper__step.is-running {
  border-color: var(--accent-line);
  color: var(--accent-on-tint);
}

.autopilot-stepper__step.is-failed {
  border-color: var(--danger-soft);
  color: var(--danger-on-tint);
}

.autopilot-stepper__step.is-failed .autopilot-stepper__dot {
  background: var(--danger);
}

@keyframes autopilot-progress-slide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(250%);
  }
}
</style>
