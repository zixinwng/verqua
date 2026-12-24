<script setup lang="ts">
import { computed } from "vue";
import type { StatusTone } from "./types";

const props = withDefaults(
  defineProps<{
    label?: string;
    value: number;
    max?: number;
    tone?: StatusTone;
    suffix?: string;
  }>(),
  {
    max: 1,
    tone: "accent",
    suffix: "",
  },
);

const percent = computed(() => {
  const denominator = props.max > 0 ? props.max : 1;
  const ratio = Number.isFinite(props.value) ? props.value / denominator : 0;
  return Math.min(100, Math.max(0, ratio * 100));
});

const display = computed(() => {
  const base = `${percent.value.toFixed(0)}%`;
  return props.suffix ? `${base} ${props.suffix}` : base;
});
</script>

<template>
  <div class="coverage-bar" :class="`coverage-bar--${props.tone}`">
    <div v-if="props.label || props.suffix" class="coverage-bar__head">
      <span v-if="props.label" class="coverage-bar__label">{{ props.label }}</span>
      <span class="coverage-bar__value">{{ display }}</span>
    </div>
    <div
      class="coverage-bar__track"
      role="progressbar"
      :aria-valuenow="Math.round(percent)"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-label="props.label"
    >
      <span class="coverage-bar__fill" :style="{ width: `${percent}%` }" />
    </div>
  </div>
</template>

<style scoped>
.coverage-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.coverage-bar__head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-muted);
}

.coverage-bar__value {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text);
}

.coverage-bar__track {
  height: 6px;
  border-radius: var(--radius-full);
  border: 1px solid var(--line);
  background: var(--surface-raised);
  overflow: hidden;
}

.coverage-bar__fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent-fill);
  transition: width var(--motion);
}

.coverage-bar--success .coverage-bar__fill {
  background: var(--success);
}

.coverage-bar--warning .coverage-bar__fill {
  background: var(--warning-fill);
}

.coverage-bar--danger .coverage-bar__fill {
  background: var(--danger-fill);
}

.coverage-bar--info .coverage-bar__fill,
.coverage-bar--neutral .coverage-bar__fill {
  background: var(--info);
}
</style>
