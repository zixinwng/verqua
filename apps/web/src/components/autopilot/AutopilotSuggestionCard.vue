<script setup lang="ts">
import { ElButton } from "element-plus";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { RuleSuggestion } from "../../api/client";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime } from "../../utils/format";
import { formatRulePayload } from "../../utils/ruleFormat";
import { autopilotStatusLabel, autopilotStatusTone } from "../../utils/autopilot";

const props = defineProps<{
  suggestion: RuleSuggestion;
  clusterTitle?: string;
  rulesetName?: string;
  readonly?: boolean;
}>();

const emit = defineEmits<{
  (event: "accept", suggestion: RuleSuggestion): void;
  (event: "dismiss", suggestion: RuleSuggestion): void;
}>();

const { t } = useI18n();

const targetTitle = computed(() => {
  if (props.suggestion.source_cluster_id) {
    return props.clusterTitle ?? props.suggestion.source_cluster_id;
  }
  return props.suggestion.source_query ?? props.suggestion.source_case_id ?? "—";
});

const queryHint = computed(() => {
  if (!props.suggestion.source_cluster_id || !props.suggestion.source_query) return "";
  return props.suggestion.source_query === targetTitle.value ? "" : props.suggestion.source_query;
});

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}

const ruleSummaries = computed(() =>
  (props.suggestion.rules ?? []).map((rule) => ({
    index: rule.index,
    label: ruleTypeLabel(rule.type),
    summary: formatRulePayload(rule, t),
    pattern: `${rule.match?.mode ?? ""}:${rule.match?.pattern ?? ""}`,
  })),
);

const statusLabel = computed(() =>
  autopilotStatusLabel(props.suggestion.status, t),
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
    <header class="autopilot-suggestion-card__head">
      <div class="autopilot-suggestion-card__title">
        <span class="autopilot-suggestion-card__eyebrow">
          {{ t("ux.autopilot.suggestion.eyebrow") }}
          <StatusBadge :label="statusLabel" :tone="statusTone" />
        </span>
        <h3>{{ targetTitle }}</h3>
        <span v-if="queryHint" class="sl-field__hint">{{ queryHint }}</span>
        <span class="sl-field__hint autopilot-suggestion-card__id">
          {{ t("ux.autopilot.suggestion.idLabel") }}: {{ suggestion.suggestion_id }}
        </span>
      </div>
      <div class="autopilot-suggestion-card__meta">
        <span>{{ t("ux.autopilot.suggestion.ruleset") }}: {{ rulesetName ?? "—" }}</span>
        <span>{{ t("ux.autopilot.suggestion.provider") }}: {{ suggestion.provider ?? "—" }}</span>
        <span>{{ t("ux.autopilot.suggestion.created") }}: {{ formatTime(suggestion.created_at) }}</span>
      </div>
    </header>

    <div v-if="ruleSummaries.length > 0" class="autopilot-suggestion-card__rules">
      <span class="sl-field__label">{{ t("ux.autopilot.suggestion.rules") }}</span>
      <div
        v-for="rule in ruleSummaries"
        :key="rule.index"
        class="sl-inline sl-wrap"
      >
        <StatusBadge :label="rule.label" tone="info" />
        <span>{{ rule.summary }}</span>
        <span class="sl-field__hint">{{ rule.pattern }}</span>
      </div>
    </div>

    <footer v-if="!readonly" class="autopilot-suggestion-card__actions">
      <div class="autopilot-suggestion-card__primary">
        <ElButton
          type="primary"
          size="small"
          :data-test="`autopilot-suggestion-accept-${suggestion.suggestion_id}`"
          @click="emit('accept', suggestion)"
        >
          {{ t("ux.autopilot.suggestion.acceptPrimary") }}
        </ElButton>
        <span class="sl-field__hint">{{ t("ux.autopilot.suggestion.acceptHint") }}</span>
      </div>
      <ElButton
        size="small"
        :data-test="`autopilot-suggestion-dismiss-${suggestion.suggestion_id}`"
        @click="emit('dismiss', suggestion)"
      >
        {{ t("ux.autopilot.suggestion.rejectSecondary") }}
      </ElButton>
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
  gap: 4px;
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

.autopilot-suggestion-card__eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.autopilot-suggestion-card__id {
  font-family: var(--font-mono);
  font-size: 11px;
}

.autopilot-suggestion-card__meta {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
  font-size: 12px;
  color: var(--text-secondary);
  text-align: right;
}

.autopilot-suggestion-card__rules {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.autopilot-suggestion-card__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.autopilot-suggestion-card__primary {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
}

@media (max-width: 720px) {
  .autopilot-suggestion-card__meta {
    align-items: flex-start;
    text-align: left;
  }
}
</style>
