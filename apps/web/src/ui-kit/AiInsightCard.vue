<script setup lang="ts">
import { MagicStick } from "@element-plus/icons-vue";
import { computed } from "vue";
import StatusBadge from "./StatusBadge.vue";

const props = withDefaults(
  defineProps<{
    title?: string;
    summary: string;
    degradationPatterns?: string[];
    recommendedActions?: string[];
    patternsLabel?: string;
    actionsLabel?: string;
    source?: "llm" | "heuristic" | string;
    loading?: boolean;
  }>(),
  {
    title: "AI 洞察",
    degradationPatterns: () => [],
    recommendedActions: () => [],
    patternsLabel: "退化信号",
    actionsLabel: "建议动作",
    source: "heuristic",
    loading: false,
  },
);

const sourceLabel = computed(() =>
  props.source === "llm" ? "LLM" : props.source === "heuristic" ? "启发式" : props.source,
);

const sourceTone = computed(() => (props.source === "llm" ? "accent" : "info"));
</script>

<template>
  <section class="ai-insight-card sl-card">
    <header class="ai-insight-card__head">
      <span class="ai-insight-card__icon" aria-hidden="true">
        <el-icon><MagicStick /></el-icon>
      </span>
      <h3 class="ai-insight-card__title">{{ props.title }}</h3>
      <StatusBadge :label="sourceLabel" :tone="sourceTone" />
    </header>

    <p v-if="props.loading" class="ai-insight-card__loading">…</p>
    <template v-else>
      <p class="ai-insight-card__summary">{{ props.summary }}</p>
      <div v-if="props.degradationPatterns.length > 0" class="ai-insight-card__block">
        <h4 class="ai-insight-card__subtitle">{{ props.patternsLabel }}</h4>
        <ul class="ai-insight-card__list">
          <li v-for="(pattern, index) in props.degradationPatterns" :key="`p-${index}`">
            {{ pattern }}
          </li>
        </ul>
      </div>
      <div v-if="props.recommendedActions.length > 0" class="ai-insight-card__block">
        <h4 class="ai-insight-card__subtitle">{{ props.actionsLabel }}</h4>
        <ul class="ai-insight-card__list">
          <li v-for="(action, index) in props.recommendedActions" :key="`a-${index}`">
            {{ action }}
          </li>
        </ul>
      </div>
      <slot />
    </template>
  </section>
</template>

<style scoped>
.ai-insight-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.ai-insight-card__head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.ai-insight-card__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
}

.ai-insight-card__title {
  margin: 0;
  flex: 1;
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 650;
  letter-spacing: -0.01em;
  color: var(--text);
}

.ai-insight-card__summary {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--text-muted);
}

.ai-insight-card__block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ai-insight-card__subtitle {
  margin: 0;
  font-family: var(--font-display);
  font-size: 12.5px;
  font-weight: 650;
  letter-spacing: 0.01em;
  color: var(--text-faint);
}

.ai-insight-card__list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-muted);
}

.ai-insight-card__loading {
  margin: 0;
  color: var(--text-faint);
}
</style>
