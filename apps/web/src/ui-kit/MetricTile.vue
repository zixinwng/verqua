<script setup lang="ts">
import type { StatusTone } from "./types";

const props = withDefaults(
  defineProps<{
    label: string;
    value: string | number;
    hint?: string;
    tone?: StatusTone;
  }>(),
  {
    tone: "accent",
  },
);
</script>

<template>
  <div class="sl-card sl-metric metric-tile" :class="`metric-tile--${props.tone}`">
    <span class="sl-metric__label metric-tile__label">{{ props.label }}</span>
    <span class="sl-metric__value metric-tile__value">{{ props.value }}</span>
    <span v-if="props.hint" class="metric-tile__hint">{{ props.hint }}</span>
  </div>
</template>

<style scoped>
.metric-tile {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-top: 2px solid var(--accent);
}

.metric-tile--success {
  border-top-color: var(--success);
}

.metric-tile--warning {
  border-top-color: var(--warning);
}

.metric-tile--danger {
  border-top-color: var(--danger);
}

.metric-tile--info,
.metric-tile--neutral {
  border-top-color: var(--line-strong);
}

.metric-tile__hint {
  font-size: 12px;
  color: var(--text-faint);
}
</style>
