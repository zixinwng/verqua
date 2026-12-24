<script setup lang="ts">
import { computed } from "vue";
import type { StatusTone } from "./types";

const props = withDefaults(
  defineProps<{
    label: string;
    value: string | number;
    hint?: string;
    hintTitle?: string;
    tone?: StatusTone;
    windowLabel?: string;
  }>(),
  {
    tone: "accent",
    hintTitle: "",
    windowLabel: "",
  },
);

const isLongText = computed(
  () => typeof props.value === "string" && props.value.length > 6,
);
</script>

<template>
  <div class="sl-card sl-metric metric-tile" :class="`metric-tile--${props.tone}`">
    <span class="sl-metric__label metric-tile__label">{{ props.label }}</span>
    <span
      class="sl-metric__value metric-tile__value"
      :class="{ 'metric-tile__value--text': isLongText }"
      >{{ props.value }}</span
    >
    <span v-if="props.windowLabel" class="metric-tile__window" data-test="metric-window">
      {{ props.windowLabel }}
    </span>
    <span
      v-if="props.hint"
      class="metric-tile__hint"
      :title="props.hintTitle || undefined"
      data-test="metric-hint"
      >{{ props.hint }}</span
    >
    <slot name="footer" />
  </div>
</template>

<style scoped>
.metric-tile {
  --tile-dot: var(--accent);
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px 18px;
}

.metric-tile__label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.metric-tile__label::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--tile-dot);
  flex: 0 0 auto;
}

.metric-tile--accent {
  --tile-dot: var(--accent);
}

.metric-tile--success {
  --tile-dot: var(--success);
}

.metric-tile--warning {
  --tile-dot: var(--warning);
}

.metric-tile--danger {
  --tile-dot: var(--danger);
}

.metric-tile--info,
.metric-tile--neutral {
  --tile-dot: var(--text-faint);
}

.metric-tile__value--text {
  font-size: 20px;
  line-height: 1.25;
  letter-spacing: -0.02em;
  overflow-wrap: anywhere;
}

.metric-tile__hint {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-faint);
}
</style>
