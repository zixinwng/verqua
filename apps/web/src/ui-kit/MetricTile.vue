<script setup lang="ts">
import { computed } from "vue";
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
    <span v-if="props.hint" class="metric-tile__hint">{{ props.hint }}</span>
  </div>
</template>

<style scoped>
.metric-tile {
  display: flex;
  flex-direction: column;
  gap: 5px;
  border-top: 2px solid var(--accent);
  padding: 18px 20px;
}

.metric-tile--accent {
  border-top-color: var(--accent);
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
